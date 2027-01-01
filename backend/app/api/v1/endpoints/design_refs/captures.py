"""Uploads, captures, and the stored source copies and replay bundles.

Source copies and replay bundles stream through
``GET /captures/{id}/source/{part}`` and ``GET /captures/{id}/bundle`` to an
operator session or a device credential minted by pairing
(``_deps.get_source_reader``). No storage URL is ever returned for these blobs,
and the bytes are never rendered on this origin: they are served as an
``application/octet-stream`` attachment under
``Content-Security-Policy: sandbox; default-src 'none'``. A confirmed holdout's
copies and bundle are hidden from a paired device, as its page is.
"""

import asyncio
import base64
import hashlib
import os
import re
import tempfile
from collections.abc import Iterator
from typing import Annotated, Any, BinaryIO, Final, Literal
from uuid import UUID

import structlog
from fastapi import APIRouter, HTTPException, Path, Request, status
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.strict_query import StrictQueryRoute
from app.api.v1.endpoints.design_refs._deps import (
    Db,
    Principal,
    SourceReader,
    Storage,
    _owned,
    _page_and_site,
    _require_blobs,
)
from app.models.design_refs import Blob, Capture, CaptureSource, ReplayBundle
from app.schemas.design_refs import (
    BlobOut,
    CaptureCreate,
    CaptureOut,
    CaptureSourceCreate,
    CaptureSourceOut,
    ReplayBundleCreate,
    ReplayBundleOut,
    UploadIntent,
    UploadTicket,
    UploadVerify,
)
from app.services.design_refs.access import _not_found, _refusal
from app.services.design_refs.blobs import ParsedKey, blob_key, parse_blob_key
from app.services.memory_principal import MemoryPrincipal
from app.services.storage import ObjectStorageService, S3Backend

router = APIRouter(route_class=StrictQueryRoute)


logger = structlog.get_logger(__name__)


API_ROOT: Final = "/api/v1/design-refs"


#: The largest blob one streaming upload accepts. A replay bundle's own
#: default ceiling is 250 MB (``bundle.max_page_mb``); ``0`` there means
#: unlimited, so this is the backend's backstop, not the policy.
MAX_BLOB_BYTES: Final = 4 * 1024 * 1024 * 1024


_CHUNK: Final = 1024 * 1024


PRESIGNED_PUT_SECONDS: Final = 900


Tier = Literal["private", "public"]


def _stream_path(tier: str, sha256: str, ext: str) -> str:
    return f"{API_ROOT}/blobs/{tier}/{sha256}{ext}"


def _blob_tier(purpose: str, tier: Tier) -> Tier:
    """Source copies and bundles are ``private/`` whatever the record's tier."""
    return "private" if purpose in ("source", "bundle") else tier


@router.post("/uploads", response_model=UploadTicket, summary="Ask where to put a blob")
async def create_upload(
    body: UploadIntent, principal: Principal, db: Db, storage: Storage
) -> UploadTicket:
    if body.size > MAX_BLOB_BYTES:
        raise _refusal(
            status.HTTP_413_CONTENT_TOO_LARGE,
            "blob_too_large",
            f"A blob is at most {MAX_BLOB_BYTES} bytes.",
            max_bytes=MAX_BLOB_BYTES,
        )
    if body.purpose == "bundle" and body.ext != ".zip":
        raise _refusal(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "bundle_ext",
            "A replay bundle is a .zip.",
        )
    tier = _blob_tier(body.purpose, body.tier)
    key = blob_key(tier, principal.tenant_id, body.sha256, body.ext)
    held = (
        await db.execute(
            select(Blob).where(Blob.tenant_id == principal.tenant_id, Blob.key == key)
        )
    ).scalar_one_or_none()
    stream_path = _stream_path(tier, body.sha256, body.ext)
    if held is not None:
        return UploadTicket(
            key=key,
            tier=tier,
            already_stored=True,
            method="stream",
            stream_path=stream_path,
        )
    if isinstance(storage.backend, S3Backend):
        backend = storage.backend
        # Pin the object's SHA-256: S3 refuses a PUT whose bytes do not hash
        # to it, so the presigned URL can only ever write THESE bytes.
        checksum = base64.b64encode(bytes.fromhex(body.sha256)).decode()
        url = await asyncio.to_thread(
            backend.client.generate_presigned_url,
            "put_object",
            Params={
                "Bucket": backend.bucket_name,
                "Key": key,
                "ChecksumSHA256": checksum,
            },
            ExpiresIn=PRESIGNED_PUT_SECONDS,
        )
        return UploadTicket(
            key=key,
            tier=tier,
            already_stored=False,
            method="presigned_put",
            stream_path=stream_path,
            presigned_url=url,
            required_headers={"x-amz-checksum-sha256": checksum},
            verify_path=f"{API_ROOT}/uploads/verify",
        )
    return UploadTicket(
        key=key,
        tier=tier,
        already_stored=False,
        method="stream",
        stream_path=stream_path,
    )


def _hash_stream(source: BinaryIO, limit: int) -> tuple[str, int]:
    digest = hashlib.sha256()
    size = 0
    while chunk := source.read(_CHUNK):
        size += len(chunk)
        if size > limit:
            break
        digest.update(chunk)
    return digest.hexdigest(), size


async def _record_blob(
    db: AsyncSession,
    tenant_id: UUID,
    key: str,
    parsed: ParsedKey,
    size: int,
    content_type: str | None,
) -> Blob:
    existing = await db.get(Blob, key)
    if existing is not None:
        return existing
    row = Blob(
        key=key,
        tenant_id=tenant_id,
        tier=parsed.tier,
        sha256=parsed.sha256,
        size=size,
        content_type=content_type,
    )
    db.add(row)
    await db.flush()
    return row


@router.put(
    "/blobs/{tier}/{filename}",
    response_model=BlobOut,
    summary="Stream one blob's bytes (verified before it is recorded)",
)
async def put_blob(
    tier: Literal["private", "public"],
    filename: Annotated[str, Path(pattern=r"^[0-9a-f]{64}\.[a-z0-9]{1,10}$")],
    request: Request,
    principal: Principal,
    db: Db,
    storage: Storage,
) -> BlobOut:
    """The streaming upload: the body goes to a temporary file chunk by chunk
    (never held whole in memory), its SHA-256 and size are checked against the
    key it names, and only then is it stored and recorded."""
    sha256, ext = filename[:64], filename[64:]
    key = blob_key(tier, principal.tenant_id, sha256, ext)
    parsed = parse_blob_key(key)
    assert parsed is not None
    declared = request.headers.get("content-length")
    if declared is not None and declared.isdigit() and int(declared) > MAX_BLOB_BYTES:
        raise _refusal(
            status.HTTP_413_CONTENT_TOO_LARGE,
            "blob_too_large",
            f"A blob is at most {MAX_BLOB_BYTES} bytes.",
            max_bytes=MAX_BLOB_BYTES,
        )
    digest = hashlib.sha256()
    size = 0
    fd, tmp_path = tempfile.mkstemp(prefix="design-refs-", suffix=".part")
    try:
        with os.fdopen(fd, "wb") as sink:
            async for chunk in request.stream():
                size += len(chunk)
                if size > MAX_BLOB_BYTES:
                    raise _refusal(
                        status.HTTP_413_CONTENT_TOO_LARGE,
                        "blob_too_large",
                        f"A blob is at most {MAX_BLOB_BYTES} bytes.",
                        max_bytes=MAX_BLOB_BYTES,
                    )
                digest.update(chunk)
                sink.write(chunk)
        if digest.hexdigest() != sha256:
            raise _refusal(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                "blob_digest_mismatch",
                "The bytes do not hash to the sha256 the path names; nothing was stored.",
                expected=sha256,
                actual=digest.hexdigest(),
            )
        content_type = request.headers.get("content-type")
        recorded = await db.get(Blob, key) is not None

        def _store() -> None:
            with open(tmp_path, "rb") as source:
                storage.backend.upload_file(
                    file_obj=source, key=key, content_type=content_type
                )
            with storage.open_stream(key) as stored:
                stored_sha, stored_size = _hash_stream(stored, MAX_BLOB_BYTES)
            if stored_sha != sha256 or stored_size != size:
                if not recorded:
                    storage.delete_file(key)
                raise _refusal(
                    status.HTTP_502_BAD_GATEWAY,
                    "blob_store_verify_failed",
                    "The stored object did not read back as the bytes sent.",
                )

        def _ensure_stored() -> None:
            """An object already at the key is trusted only once its bytes
            hash to the key; otherwise it is replaced by the verified ones."""
            if storage.file_exists(key):
                with storage.open_stream(key) as existing:
                    held_sha, held_size = _hash_stream(existing, MAX_BLOB_BYTES)
                if held_sha == sha256 and held_size == size:
                    return
                logger.warning("design_refs_blob_replaced_unverified_object", key=key)
            _store()

        await asyncio.to_thread(_ensure_stored)
        row = await _record_blob(
            db, principal.tenant_id, key, parsed, size, content_type
        )
        await db.commit()
        return BlobOut.model_validate(row)
    finally:
        try:
            os.unlink(tmp_path)
        except FileNotFoundError:
            pass


@router.post(
    "/uploads/verify",
    response_model=BlobOut,
    summary="Verify an object written by presigned PUT, then record it",
)
async def verify_upload(
    body: UploadVerify, principal: Principal, db: Db, storage: Storage
) -> BlobOut:
    parsed = parse_blob_key(body.key)
    if parsed is None or parsed.tenant_id != principal.tenant_id:
        raise _refusal(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "blob_key_refused",
            "key is not a design-refs key of this tenant.",
        )
    if not await asyncio.to_thread(storage.file_exists, body.key):
        raise _refusal(
            status.HTTP_404_NOT_FOUND,
            "blob_object_missing",
            "No object is stored at that key yet.",
        )

    def _read() -> tuple[str, int]:
        with storage.open_stream(body.key) as source:
            return _hash_stream(source, MAX_BLOB_BYTES)

    sha, size = await asyncio.to_thread(_read)
    recorded = await db.get(Blob, body.key)
    if sha != parsed.sha256:
        if recorded is not None:
            # A recorded blob's object is never deleted here: records name it.
            logger.error("design_refs_recorded_blob_corrupt", key=body.key)
            raise _refusal(
                status.HTTP_409_CONFLICT,
                "blob_object_corrupt",
                "The stored object no longer hashes to its key; it is recorded, "
                "so it was left in place for the operator.",
            )
        await asyncio.to_thread(storage.delete_file, body.key)
        raise _refusal(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "blob_digest_mismatch",
            "The stored object does not hash to its key; it was removed.",
        )
    row = await _record_blob(db, principal.tenant_id, body.key, parsed, size, None)
    await db.commit()
    return BlobOut.model_validate(row)


@router.post(
    "/captures", response_model=CaptureOut, status_code=status.HTTP_201_CREATED
)
async def create_capture(
    body: CaptureCreate, principal: Principal, db: Db
) -> CaptureOut:
    page, _site = await _page_and_site(db, principal, body.page_id)
    keys = {
        name: getattr(body, name)
        for name in ("screenshot_key", "structure_key", "styles_key", "a11y_key")
    }
    for name, key in keys.items():
        if key is not None:
            await _require_blobs(
                db, principal.tenant_id, [key], tier=page.tier, field=name
            )
    capture = Capture(
        tenant_id=principal.tenant_id, tier=page.tier, **body.model_dump()
    )
    db.add(capture)
    await db.commit()
    await db.refresh(capture)
    return CaptureOut.model_validate(capture)


@router.get("/captures", response_model=list[CaptureOut])
async def list_captures(
    page_id: UUID, principal: Principal, db: Db
) -> list[CaptureOut]:
    await _page_and_site(db, principal, page_id)
    rows = await db.execute(
        select(Capture)
        .where(Capture.tenant_id == principal.tenant_id, Capture.page_id == page_id)
        .order_by(Capture.created_at)
    )
    return [CaptureOut.model_validate(row) for row in rows.scalars()]


@router.get("/captures/{capture_id}", response_model=CaptureOut)
async def get_capture(capture_id: UUID, principal: Principal, db: Db) -> CaptureOut:
    capture = await _owned(db, Capture, principal.tenant_id, capture_id)
    if capture is None:
        raise _not_found("capture")
    await _page_and_site(db, principal, capture.page_id)
    return CaptureOut.model_validate(capture)


@router.post(
    "/capture-sources",
    response_model=CaptureSourceOut,
    status_code=status.HTTP_201_CREATED,
)
async def create_capture_source(
    body: CaptureSourceCreate, principal: Principal, db: Db
) -> CaptureSourceOut:
    page, _site = await _page_and_site(db, principal, body.page_id)
    for name, part in body.parts.items():
        await _require_blobs(
            db, principal.tenant_id, [part.key], tier="private", field=f"parts.{name}"
        )
    parts: dict[str, Any] = {}
    for name, part in body.parts.items():
        blob = await db.get(Blob, part.key)
        assert blob is not None
        parts[name] = {
            **part.model_dump(exclude_none=True),
            "sha256": blob.sha256,
            "size": blob.size,
        }
    row = CaptureSource(
        tenant_id=principal.tenant_id,
        tier=page.tier,
        page_id=page.id,
        run_id=body.run_id,
        viewport=body.viewport,
        parts=parts,
        missing=body.missing,
        logged_in=body.logged_in,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return CaptureSourceOut.model_validate(row)


@router.post(
    "/replay-bundles",
    response_model=ReplayBundleOut,
    status_code=status.HTTP_201_CREATED,
)
async def create_replay_bundle(
    body: ReplayBundleCreate, principal: Principal, db: Db
) -> ReplayBundleOut:
    page, _site = await _page_and_site(db, principal, body.page_id)
    if not body.bundle_key.endswith(".zip"):
        raise _refusal(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "bundle_ext",
            "A replay bundle is a .zip.",
        )
    await _require_blobs(
        db, principal.tenant_id, [body.bundle_key], tier="private", field="bundle_key"
    )
    row = ReplayBundle(
        tenant_id=principal.tenant_id, tier=page.tier, **body.model_dump()
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return ReplayBundleOut.model_validate(row)


_RANGE_RE: Final = re.compile(r"\Abytes=(\d*)-(\d*)\Z")


def _parse_range(header: str | None, size: int) -> tuple[int, int] | None:
    """``(start, end)`` inclusive for one satisfiable byte range, else None
    (no header). An unsatisfiable or multi-range header is a 416."""
    if not header:
        return None
    match = _RANGE_RE.match(header.strip())
    if match is None or (not match[1] and not match[2]):
        raise _refusal(
            status.HTTP_416_RANGE_NOT_SATISFIABLE,
            "range_not_satisfiable",
            "One byte range (bytes=a-b, bytes=a- or bytes=-n) is accepted.",
        )
    if not match[1]:
        length = int(match[2])
        if length == 0:
            raise _refusal(
                status.HTTP_416_RANGE_NOT_SATISFIABLE,
                "range_not_satisfiable",
                "An empty suffix range selects nothing.",
            )
        start, end = max(0, size - length), size - 1
    else:
        start = int(match[1])
        end = int(match[2]) if match[2] else size - 1
        end = min(end, size - 1)
    if start > end or start >= size:
        raise _refusal(
            status.HTTP_416_RANGE_NOT_SATISFIABLE,
            "range_not_satisfiable",
            f"The object is {size} bytes.",
        )
    return start, end


def _open_range(
    storage: ObjectStorageService, key: str, start: int, end: int
) -> BinaryIO:
    backend = storage.backend
    if isinstance(backend, S3Backend):
        response = backend.client.get_object(
            Bucket=backend.bucket_name, Key=key, Range=f"bytes={start}-{end}"
        )
        body: BinaryIO = response["Body"]
        return body
    stream = storage.open_stream(key)
    stream.seek(start)
    return stream


#: Captured third-party bytes (HTML, scripts, styles) are NEVER rendered on
#: this origin: they are served as an opaque download under a sandboxing
#: policy, mirroring the overview file download.
_CAPTURED_BYTES_CSP: Final = "sandbox; default-src 'none'"


async def _stream_blob(
    request: Request,
    storage: ObjectStorageService,
    blob: Blob,
    *,
    filename: str,
    original_type: str | None,
) -> StreamingResponse:
    """A tenant-scoped, Range-capable read of one captured blob, served as
    ``application/octet-stream`` with ``Content-Disposition: attachment`` and
    a sandboxing CSP — the captured content type is reported in
    ``X-Original-Content-Type`` for the client, never used to render."""
    byte_range = _parse_range(request.headers.get("range"), blob.size)
    start, end = byte_range if byte_range is not None else (0, max(blob.size - 1, 0))
    length = 0 if blob.size == 0 else end - start + 1
    try:
        source = await asyncio.to_thread(_open_range, storage, blob.key, start, end)
    except HTTPException as exc:
        if exc.status_code != status.HTTP_404_NOT_FOUND:
            raise
        raise _refusal(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            "blob_object_missing",
            "The blob's record exists but its stored bytes do not.",
        ) from exc

    def chunks() -> Iterator[bytes]:
        remaining = length
        try:
            while remaining > 0:
                chunk = source.read(min(_CHUNK, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
                yield chunk
        finally:
            source.close()

    headers = {
        "Accept-Ranges": "bytes",
        "Content-Length": str(length),
        "Cache-Control": "private, no-store",
        "ETag": f'"{blob.sha256}"',
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": f'attachment; filename="{_safe_filename(filename)}"',
        "Content-Security-Policy": _CAPTURED_BYTES_CSP,
    }
    if original_type:
        headers["X-Original-Content-Type"] = _safe_header(original_type)
    code = status.HTTP_200_OK
    if byte_range is not None:
        code = status.HTTP_206_PARTIAL_CONTENT
        headers["Content-Range"] = f"bytes {start}-{end}/{blob.size}"
    return StreamingResponse(
        chunks(),
        status_code=code,
        media_type="application/octet-stream",
        headers=headers,
    )


def _safe_filename(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]", "_", name)[:200]


def _safe_header(value: str) -> str:
    return re.sub(r"[^ -~]", "", value)[:200]


async def _capture_for_reader(
    db: AsyncSession, principal: MemoryPrincipal, capture_id: UUID
) -> Capture:
    """A capture whose site this reader may see: an assigned holdout's
    source copies and bundle are hidden from every non-operator."""
    capture = await _owned(db, Capture, principal.tenant_id, capture_id)
    if capture is None:
        raise _not_found("capture")
    await _page_and_site(db, principal, capture.page_id)
    return capture


@router.get(
    "/captures/{capture_id}/source/{part}",
    response_class=StreamingResponse,
    summary="Stream one source part (operator or paired device only)",
)
async def get_capture_source(
    capture_id: UUID,
    part: Annotated[str, Path(pattern=r"^[a-z0-9][a-z0-9_-]{0,63}$")],
    request: Request,
    reader: SourceReader,
    db: Db,
    storage: Storage,
) -> StreamingResponse:
    capture = await _capture_for_reader(db, reader, capture_id)
    source = (
        await db.execute(
            select(CaptureSource).where(
                CaptureSource.tenant_id == reader.tenant_id,
                CaptureSource.page_id == capture.page_id,
                CaptureSource.run_id == capture.run_id,
                CaptureSource.viewport == capture.viewport,
            )
        )
    ).scalar_one_or_none()
    entry = (source.parts or {}).get(part) if source is not None else None
    if not isinstance(entry, dict) or not entry.get("key"):
        raise _refusal(
            status.HTTP_404_NOT_FOUND,
            "source_part_not_found",
            "This capture's viewport context has no such source part.",
            available=sorted((source.parts or {}).keys()) if source else [],
        )
    blob = await db.get(Blob, entry["key"])
    if blob is None or blob.tenant_id != reader.tenant_id:
        raise _not_found("source_part")
    return await _stream_blob(
        request,
        storage,
        blob,
        filename=f"{capture.id}-{part}",
        original_type=entry.get("content_type") or blob.content_type,
    )


@router.get(
    "/captures/{capture_id}/bundle",
    response_class=StreamingResponse,
    summary="Stream the capture run's replay bundle (operator or paired device only)",
)
async def get_capture_bundle(
    capture_id: UUID,
    request: Request,
    reader: SourceReader,
    db: Db,
    storage: Storage,
) -> StreamingResponse:
    capture = await _capture_for_reader(db, reader, capture_id)
    bundle = (
        await db.execute(
            select(ReplayBundle).where(
                ReplayBundle.tenant_id == reader.tenant_id,
                ReplayBundle.page_id == capture.page_id,
                ReplayBundle.run_id == capture.run_id,
            )
        )
    ).scalar_one_or_none()
    if bundle is None:
        raise _not_found("replay_bundle")
    blob = await db.get(Blob, bundle.bundle_key)
    if blob is None or blob.tenant_id != reader.tenant_id:
        raise _not_found("replay_bundle")
    return await _stream_blob(
        request,
        storage,
        blob,
        filename=f"{capture.id}-bundle.zip",
        original_type="application/zip",
    )
