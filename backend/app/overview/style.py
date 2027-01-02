"""What each product of a project looks like, read out of coord.

Plan ``2027-01-01-every-ui-project-keeps-style-and-media-in-one-layout-and-the-overview-shows-it``
Phase 4. An app keeps its look in its own repository (``design/compiled.json``,
written by qontinui-design-kit); coord reads that file and the media it names
from its mirror and serves them to the tenant that owns the repository
(qontinui-coord ``crates/coord/src/project_style/doors.rs``). This module reads
those doors, types the answers, and keeps a copy of the files in the object store.

**Four answers stay apart**, because the page says something different for each:
nothing is recorded, it could not be read, it is still being read, and it is
not shared with you. The first two are a product's ``state`` in a 200; a request
that has no answer at all is a :class:`StyleRefusal` with its own code.

**A file is served only while it is named.** Being in the store is not enough:
:meth:`StyleService.file` first reads the product's ``compiled.json`` as coord
serves it now (at most :data:`APP_TTL_SECONDS` old) for the caller's tenant, and
looks in the store only when that file names the hash. The store's key carries
the tenant, so one tenant's copy is never another's.

**The store is only a copy.** coord keeps the files on its own disk. Whatever the
store cannot do, or not soon enough, coord is asked instead, and no reader hears
of it.

**What a file is comes from its bytes.** :func:`kind_of` reads them before they
are stored; the kind is part of the key, and the key gives the content type. A
file whose bytes contradict the name its manifest gives it is refused.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import re
import threading
import time
from collections.abc import Callable, Coroutine
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime
from typing import Annotated, Any, BinaryIO, Literal, Protocol
from uuid import UUID
from weakref import WeakValueDictionary

import httpx
import structlog
from fastapi import HTTPException
from pydantic import AfterValidator, BaseModel, ValidationError

from app.overview.coord_schedule import (
    CoordNotFound,
    CoordReadError,
    CoordStillReading,
    DeviceSource,
    OperatorSource,
)
from app.services.storage import content_addressed_key, object_storage

logger = structlog.get_logger(__name__)

#: Where the files are kept in the object store.
STORE_PREFIX = "project-style"
#: How old the ``compiled.json`` that decides about a file may be. One page asks
#: for many files at once; coord itself reads a repository every ten minutes.
APP_TTL_SECONDS = 20.0
#: Products kept in that memory.
APP_CACHE_MAX = 256
#: How long a request waits for a file that is being fetched before it says so.
FILE_WAIT_SECONDS = 20.0
#: When to ask again for a file that is being fetched.
FILE_RETRY_AFTER_SECONDS = 3
#: coord's reason for what it has no memory for now. It reads that again by
#: itself, so this is a wait and no refusal.
NO_ROOM = "no_room"
NO_ROOM_RETRY_AFTER_SECONDS = 60
#: How long the readers after a fetch hear why it brought no file, before coord
#: is asked again: long enough for the readers of one page, short enough that
#: nobody waits for it.
REFUSAL_TTL_SECONDS = 5.0
#: File answers read and held in memory at one time, over all products. One is at
#: most about 22 MB of base64.
FILE_READS_AT_ONCE = 3
#: How many of those one project may have, so that another project's file never
#: waits behind a whole page.
FILE_READS_PER_PROJECT = 2
#: How long a reader waits for the store to say whether it has the file.
STORE_LOOK_SECONDS = 1.0
#: Files being stored at one time. A thread holds the bytes of each until the
#: store lets go of them.
STORES_AT_ONCE = 8
#: coord answers a file request with up to 16 MiB of bytes, so it gets longer
#: than the 5 s of a small JSON read.
FILE_TIMEOUT = httpx.Timeout(20.0, connect=5.0)
#: The longest a whole read may take. httpx limits each wait for more bytes, so
#: an answer that trickles would hold a reader, or one of the few file reads, for
#: as long as it likes.
READ_SECONDS = 10.0
FILE_READ_SECONDS = 30.0
#: The largest JSON that is parsed to see whether it is an animation. Parsing
#: holds the interpreter, so 16 MB of it would stop every other request.
ANIMATION_MAX_BYTES = 2 * 1024 * 1024
#: How far into a file an SVG's root element is looked for.
SVG_HEAD_BYTES = 256 * 1024

#: What an answer of an unknown shape raises while it is read.
_UNPARSEABLE = (KeyError, TypeError, ValueError, AttributeError)

_APP_ID = re.compile(r"[A-Za-z0-9_-]{1,400}")
_SHA256 = re.compile(r"[0-9a-f]{64}")


# ---------------------------------------------------------------------------
# Refusals
# ---------------------------------------------------------------------------

StyleErrorCode = Literal[
    "style_product_not_found",
    "style_not_recorded",
    "style_could_not_read",
    "style_still_reading",
    "style_file_not_named",
    "style_file_not_shown",
    "style_file_still_loading",
]


class StyleRefusal(Exception):
    """A style request that has no answer, and why."""

    def __init__(
        self,
        status: int,
        error: StyleErrorCode,
        message: str,
        *,
        reason: str | None = None,
        retry_after_seconds: int | None = None,
    ) -> None:
        super().__init__(f"{error}: {reason or message}")
        self.status = status
        self.error = error
        self.message = message
        self.reason = reason
        self.retry_after_seconds = retry_after_seconds

    def again(self) -> StyleRefusal:
        """The same answer for another reader. A raised exception keeps the frames
        it came through, and with them a whole coord answer or a reader's bearer."""
        return StyleRefusal(
            self.status,
            self.error,
            self.message,
            reason=self.reason,
            retry_after_seconds=self.retry_after_seconds,
        )

    def http(self) -> HTTPException:
        detail: dict[str, Any] = {"error": self.error, "message": self.message}
        if self.reason is not None:
            detail["reason"] = self.reason
        headers: dict[str, str] = {}
        if self.retry_after_seconds is not None:
            detail["retry_after_seconds"] = self.retry_after_seconds
            headers["Retry-After"] = str(self.retry_after_seconds)
        return HTTPException(self.status, detail=detail, headers=headers or None)


def product_not_found() -> StyleRefusal:
    return StyleRefusal(
        404, "style_product_not_found", "This project has no such product."
    )


def not_recorded(reason: str | None) -> StyleRefusal:
    return StyleRefusal(
        404,
        "style_not_recorded",
        "No style is recorded for this product yet, so it names no file.",
        reason=reason,
    )


def could_not_read(reason: str) -> StyleRefusal:
    """Nobody knows the answer: coord did not give one, or gave one that cannot
    be used. Never "nothing is recorded"."""
    return StyleRefusal(
        503, "style_could_not_read", "This could not be read right now.", reason=reason
    )


def still_reading(retry_after_seconds: int) -> StyleRefusal:
    return StyleRefusal(
        503,
        "style_still_reading",
        "This is still being collected. Try again in a minute.",
        retry_after_seconds=retry_after_seconds,
    )


def _unread_because(reason: str) -> StyleRefusal:
    """For a file of a product whose style coord could not read."""
    if reason == NO_ROOM:
        return still_reading(NO_ROOM_RETRY_AFTER_SECONDS)
    return could_not_read(reason)


def file_not_named() -> StyleRefusal:
    return StyleRefusal(
        404, "style_file_not_named", "This product names no such file today."
    )


def file_not_shown(reason: str) -> StyleRefusal:
    """The product names the file, and its bytes may not or cannot be served.
    ``reason`` is coord's word (``hash_mismatch``, ``lfs_pointer``, ...), or
    ``unusable_hash`` where the product's own record names no possible hash."""
    return StyleRefusal(
        404, "style_file_not_shown", "This file could not be shown.", reason=reason
    )


def file_still_loading() -> StyleRefusal:
    return StyleRefusal(
        503,
        "style_file_still_loading",
        "This file is still loading.",
        retry_after_seconds=FILE_RETRY_AFTER_SECONDS,
    )


# ---------------------------------------------------------------------------
# The answers
# ---------------------------------------------------------------------------

#: design-kit's ``LOOK_STATES``: ``in_use`` ships and nobody decided it,
#: ``undecided`` has no value, ``none`` is a part the product does not have.
LookState = Literal["decided", "in_use", "undecided", "none"]
LookPartId = Literal[
    "logo", "main_colours", "typeface", "interface_colours", "code_typeface"
]
#: ``recorded``: ``look`` is there. ``not_recorded``: the product has screens and
#: no usable style. ``unreadable`` and ``no_mirror``: something is or may be
#: recorded, and it could not be read.
AppState = Literal["recorded", "not_recorded", "unreadable", "no_mirror"]
#: ``outdated``: the last reading found no product, and it was not of the newest
#: commit. ``reason`` says why; ``behind`` is normal for some minutes after a push.
UnreadState = Literal["reading", "unreadable", "no_mirror", "outdated"]
Placement = Literal["media_root", "sources", "framework_placed", "managed_elsewhere"]
MediaCategory = Literal["brand", "icons", "images", "video", "fonts"]
MediaType = Literal["picture", "icon_container", "video", "animation", "font"]
MediaOrigin = Literal["created", "generated", "licensed", "vendored", "unknown"]


#: As coord reads it: a hash written in capital letters is the same hash.
Sha256 = Annotated[str, AfterValidator(str.lower)]


class StyleLookPart(BaseModel):
    part: LookPartId
    name: str
    state: LookState
    values: list[str]
    leaves: list[str]
    stands_in: str | None = None
    reason: str | None = None


class StyleMainColour(BaseModel):
    path: str
    name: str
    used_for: str
    state: LookState
    value: str | None = None


class StyleTypeface(BaseModel):
    path: str
    part: Literal["typeface", "code_typeface"]
    state: LookState
    family: str | None = None
    value: str | None = None
    #: The font files the product ships for it, by path. Empty with no
    #: ``library`` means it is used only where the device has it.
    files: list[str]
    library: str | None = None
    stands_in: str | None = None


class StyleLook(BaseModel):
    parts: list[StyleLookPart]
    main_colours: list[StyleMainColour]
    typefaces: list[StyleTypeface]


class StyleLogo(BaseModel):
    path: str
    placement: Placement | None = None
    sha256: Sha256
    content_type: str | None = None
    bytes: int | None = None
    alt: str | None = None


class StyleMirror(BaseModel):
    """``state`` is ``current`` when coord knows this is the newest version."""

    state: str
    fetched_seconds_ago: int | None = None


class StyleApp(BaseModel):
    """One product. coord makes ``app_id``; nothing else builds one."""

    app_id: str
    repo: str
    root: str | None = None
    name: str
    name_source: Literal["declared", "repository"]
    state: AppState
    reason: str | None = None
    detail: str | None = None
    commit: str | None = None
    commit_time: datetime | None = None
    mirror: StyleMirror
    look: StyleLook | None = None
    logo: StyleLogo | None = None


class StyleRepoCounts(BaseModel):
    owned: int
    read: int
    without_app: int


class StyleUnreadRepo(BaseModel):
    """A repository that could not say whether it holds a product."""

    repo: str
    state: UnreadState
    reason: str | None = None
    detail: str | None = None
    retry_after_seconds: int | None = None


class StyleList(BaseModel):
    tenant_id: UUID
    as_of: datetime
    apps: list[StyleApp]
    repos: StyleRepoCounts
    unread: list[StyleUnreadRepo]


class StyleLeaf(BaseModel):
    """One recorded value as ``css``. The raw ``value`` beside it may be any JSON,
    nested deeper than an answer can be written, and nothing shows it."""

    path: str
    group: str
    type: str | None = None
    state: LookState
    css: str | None = None
    stands_in: str | None = None
    reason: str | None = None


class StyleMedia(BaseModel):
    path: str
    placement: Placement
    category: MediaCategory
    type: MediaType
    content_type: str
    sha256: Sha256
    bytes: int
    title: str | None = None
    used_for: str | None = None
    alt: str | None = None
    decorative: bool
    origin: MediaOrigin
    licence: str
    licence_note: str | None = None
    ai_generated: bool | None = None
    role: str | None = None
    family: str | None = None


class StyleLibrary(BaseModel):
    kind: Literal["icons", "font"]
    name: str
    used_for: str | None = None
    origin: MediaOrigin
    licence: str
    licence_note: str | None = None
    ai_generated: bool | None = None
    family: str | None = None
    #: Who hosts a font, ``google-fonts`` for one. Any word is passed on, so a
    #: newer design-kit's does not make the product unreadable.
    provider: str | None = None


class StyleExclusion(BaseModel):
    reason: str
    files: int


class StyleCompiled(BaseModel):
    """design-kit's ``CompiledStyle``, without the fields the page never shows."""

    name: str
    title: str | None = None
    framework: str | None = None
    #: False: nobody wrote down the files, so an empty ``media`` is not "none".
    media_recorded: bool
    look: StyleLook
    leaves: list[StyleLeaf]
    media: list[StyleMedia]
    libraries: list[StyleLibrary]
    excluded: list[StyleExclusion]


class StyleProduct(BaseModel):
    tenant_id: UUID
    app: StyleApp
    #: Set exactly when ``app.state`` is ``recorded``.
    compiled: StyleCompiled | None = None


def _unusable(raw: dict[str, Any], reason: str) -> StyleApp:
    """A product whose answer this reader does not understand: still listed, as
    one that could not be read, with every fact about it that is understood."""
    known = {
        key: raw[key]
        for key in (
            "app_id",
            "repo",
            "root",
            "name",
            "name_source",
            "commit",
            "commit_time",
            "mirror",
        )
        if key in raw
    } | {"state": "unreadable", "reason": reason}
    try:
        return StyleApp.model_validate(known)
    except ValidationError as exc:
        odd = {error["loc"][0] for error in exc.errors()}
    # Without an id or a repository there is no product to list: that raises.
    instead: dict[str, Any] = {
        "root": None,
        "name": str(raw["repo"]).rpartition("/")[2],
        "name_source": "repository" if "name" in odd else "declared",
        "commit": None,
        "commit_time": None,
        # Not known to be the newest version.
        "mirror": {"state": "unknown"},
    }
    if "name" in odd:
        odd.add("name_source")
    return StyleApp.model_validate(
        known | {key: value for key, value in instead.items() if key in odd}
    )


def _app(raw: dict[str, Any]) -> StyleApp:
    try:
        app = StyleApp.model_validate(raw)
    except ValidationError as exc:
        logger.warning(
            "overview_style_app_unparseable",
            app_id=raw.get("app_id"),
            errors=exc.error_count(),
            first=exc.errors(include_url=False, include_input=False)[0],
        )
        return _unusable(raw, "unparseable")
    if app.state == "recorded" and app.look is None:
        return _unusable(raw, "unparseable")
    return app


def _product(raw: dict[str, Any]) -> StyleProduct:
    tenant_id, app, compiled = raw["tenant_id"], _app(raw["app"]), raw.get("compiled")
    if app.state != "recorded":
        return StyleProduct(tenant_id=tenant_id, app=app)
    try:
        return StyleProduct(
            tenant_id=tenant_id,
            app=app,
            compiled=StyleCompiled.model_validate(compiled),
        )
    except ValidationError as exc:
        logger.warning(
            "overview_style_compiled_unparseable",
            app_id=app.app_id,
            errors=exc.error_count(),
            first=exc.errors(include_url=False, include_input=False)[0],
        )
        return StyleProduct(
            tenant_id=tenant_id, app=_unusable(raw["app"], "unparseable")
        )


def _unread(raw: dict[str, Any]) -> StyleUnreadRepo:
    try:
        return StyleUnreadRepo.model_validate(raw)
    except ValidationError:
        logger.warning("overview_style_unread_repo_unparseable", repo=raw["repo"])
        return StyleUnreadRepo(
            repo=raw["repo"], state="unreadable", reason="unparseable"
        )


# ---------------------------------------------------------------------------
# coord's doors
# ---------------------------------------------------------------------------


class CoordStyleSource(Protocol):
    """coord's three style reads, its JSON as-is."""

    door: Literal["operator", "device"]

    async def apps(self) -> dict[str, Any]: ...

    async def app(self, app_id: str) -> dict[str, Any]: ...

    async def file(self, app_id: str, sha256: str) -> dict[str, Any]: ...


class OperatorStyleSource(OperatorSource):
    """A person's door (``/coord/project-style``), their own bearer."""

    async def apps(self) -> dict[str, Any]:
        return await self._get("/coord/project-style", structured_errors=True)

    async def app(self, app_id: str) -> dict[str, Any]:
        return await self._get(
            "/coord/project-style/app", {"app_id": app_id}, structured_errors=True
        )

    async def file(self, app_id: str, sha256: str) -> dict[str, Any]:
        return await self._get(
            "/coord/project-style/files",
            {"app_id": app_id, "sha256": sha256},
            structured_errors=True,
            timeout=FILE_TIMEOUT,
        )


class DeviceStyleSource(DeviceSource):
    """A device's twin of the same reads, the device bearer. coord takes the
    tenant from the token, so every answer's ``tenant_id`` is compared with the
    caller's (:func:`_read`)."""

    async def apps(self) -> dict[str, Any]:
        return await self._get("/coord/agent-project-style", structured_errors=True)

    async def app(self, app_id: str) -> dict[str, Any]:
        return await self._get(
            "/coord/agent-project-style/app",
            {"app_id": app_id},
            structured_errors=True,
        )

    async def file(self, app_id: str, sha256: str) -> dict[str, Any]:
        return await self._get(
            "/coord/agent-project-style/files",
            {"app_id": app_id, "sha256": sha256},
            structured_errors=True,
            timeout=FILE_TIMEOUT,
        )


async def _read(
    read: Coroutine[Any, Any, dict[str, Any]],
    tenant_id: UUID,
    *,
    seconds: float | None = None,
) -> dict[str, Any]:
    """One coord answer for ``tenant_id``, or the :class:`StyleRefusal` it is."""
    try:
        async with asyncio.timeout(READ_SECONDS if seconds is None else seconds):
            answer = await read
    except TimeoutError as exc:
        logger.warning("overview_style_read_too_slow")
        raise could_not_read("coord_unreachable") from exc
    except CoordStillReading as exc:
        raise still_reading(exc.retry_after_seconds) from exc
    except CoordNotFound as exc:
        if (exc.answer or {}).get("error") == "app_not_found":
            raise product_not_found() from exc
        # A 404 that does not say so is a coord without this route.
        raise could_not_read("coord_unreachable") from exc
    except CoordReadError as exc:
        logger.warning("overview_style_read_failed", detail=str(exc))
        raise could_not_read(exc.reason) from exc
    except RecursionError as exc:
        logger.warning("overview_style_read_too_deep")
        raise could_not_read("unparseable") from exc
    if str(answer.get("tenant_id")).lower() != str(tenant_id).lower():
        logger.warning("overview_style_tenant_mismatch", tenant_id=str(tenant_id))
        raise could_not_read("tenant_mismatch")
    return answer


async def read_list(source: CoordStyleSource, tenant_id: UUID) -> StyleList:
    """Every product of the project, and every repository that could not say."""
    answer = await _read(source.apps(), tenant_id)
    try:
        return StyleList.model_validate(
            {
                **answer,
                "apps": [_app(raw).model_dump() for raw in answer["apps"]],
                "unread": [_unread(raw).model_dump() for raw in answer["unread"]],
            }
        )
    except _UNPARSEABLE as exc:
        logger.warning("overview_style_list_unparseable", error=type(exc).__name__)
        raise could_not_read("unparseable") from exc


# ---------------------------------------------------------------------------
# What a file is, by its bytes
# ---------------------------------------------------------------------------

#: The closed media list (qontinui-design-kit ``schema/media-types.json``), by
#: the one extension each kind is stored under.
CONTENT_TYPES: dict[str, str] = {
    "png": "image/png",
    "jpg": "image/jpeg",
    "webp": "image/webp",
    "avif": "image/avif",
    "gif": "image/gif",
    "svg": "image/svg+xml",
    "ico": "image/x-icon",
    "icns": "image/icns",
    "mp4": "video/mp4",
    "webm": "video/webm",
    "json": "application/json",
    "woff2": "font/woff2",
    "woff": "font/woff",
    "ttf": "font/ttf",
    "otf": "font/otf",
}

_SIGNATURES: tuple[tuple[bytes, str], ...] = (
    (b"\x89PNG\r\n\x1a\n", "png"),
    (b"\xff\xd8\xff", "jpg"),
    (b"GIF87a", "gif"),
    (b"GIF89a", "gif"),
    (b"\x00\x00\x01\x00", "ico"),
    (b"icns", "icns"),
    (b"wOF2", "woff2"),
    (b"wOFF", "woff"),
    (b"\x00\x01\x00\x00", "ttf"),
    (b"true", "ttf"),
    (b"OTTO", "otf"),
)
_AVIF_BRANDS = {b"avif", b"avis"}
#: ISO media brands that are a picture or QuickTime, not MP4.
_NOT_MP4 = {b"mif1", b"msf1", b"heic", b"heix", b"hevc", b"hevx", b"qt  "}
#: Whatever may stand before an SVG's root element.
_BEFORE_ROOT = re.compile(
    r"\s*(?:<\?.*?\?>|<!--.*?-->|<!DOCTYPE[^>\[]*(?:\[.*?\]\s*)?>)",
    re.IGNORECASE | re.DOTALL,
)
_SVG_ROOT = re.compile(r"\s*<(?:[A-Za-z_][\w.-]*:)?svg(?=[\s/>])")


def _is_svg(data: bytes) -> bool:
    text = data[:SVG_HEAD_BYTES].decode("utf-8", "replace").removeprefix("\ufeff")
    at = 0
    while skipped := _BEFORE_ROOT.match(text, at):
        at = skipped.end()
    return _SVG_ROOT.match(text, at) is not None


def _is_lottie(data: bytes) -> bool:
    if len(data) > ANIMATION_MAX_BYTES:
        return False
    try:
        value = json.loads(data)
    except (ValueError, RecursionError):
        return False
    return (
        isinstance(value, dict)
        and "v" in value
        and isinstance(value.get("layers"), list)
    )


def kind_of(data: bytes) -> str | None:
    """Which kind of media these bytes are (a key of :data:`CONTENT_TYPES`), or
    ``None``. The rules are design-kit's ``src/assets/recognise.ts`` and coord's
    ``project_style/blobs.rs``, asked without a name."""
    for signature, kind in _SIGNATURES:
        if data.startswith(signature):
            return kind
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "webp"
    if data[4:8] == b"ftyp" and len(data) >= 12:
        end = min(int.from_bytes(data[:4], "big"), len(data))
        brands = [data[8:12]] + [data[i : i + 4] for i in range(16, end - 3, 4)]
        if _AVIF_BRANDS.intersection(brands):
            return "avif"
        return None if brands[0] in _NOT_MP4 else "mp4"
    if data.startswith(b"\x1a\x45\xdf\xa3"):
        return "webm" if b"webm" in data[:64] else None
    if _is_svg(data):
        return "svg"
    return "json" if _is_lottie(data) else None


def kinds_for(path: str) -> tuple[str, ...]:
    """The kinds a file of this name may turn out to be. ``.otf`` is the one name
    with two: it may hold TrueType outlines, whose signature is ``.ttf``'s."""
    stem, _, extension = path.rpartition("/")[2].rpartition(".")
    if not stem:
        return ()
    extension = extension.lower()
    if extension == "jpeg":
        return ("jpg",)
    if extension == "otf":
        return ("otf", "ttf")
    return (extension,) if extension in CONTENT_TYPES else ()


# ---------------------------------------------------------------------------
# The service: one product's answer for a few seconds, and its files
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class StyleFile:
    """One file for a reader: the bytes that were fetched, or its stored copy,
    opened."""

    #: A key of :data:`CONTENT_TYPES`.
    kind: str
    size: int
    #: The path the product names it by.
    path: str
    body: bytes | BinaryIO = field(repr=False)


@dataclass
class _Named:
    """One file the product names: under which paths, and of what size."""

    paths: list[str] = field(default_factory=list)
    sizes: set[int] = field(default_factory=set)


Key = tuple[UUID, str, str]
#: A tenant's product, the version of it that names the file, and its hash.
FileKey = tuple[UUID, str, str | None, str]
Outcome = StyleFile | StyleRefusal


#: Looks into the store have threads of their own: a store that hangs must not
#: take those of every other request.
_LOOKS = ThreadPoolExecutor(8, thread_name_prefix="overview-style-look")


class StyleService:
    """Per backend instance. Two things are shared between requests, and both
    are keyed by tenant:

    * a product's answer, for :data:`APP_TTL_SECONDS`, because a page with forty
      pictures asks forty times which files the product names;
    * the fetch of a file that is not in the store. Every reader who asks while
      it runs waits for the same one. It hands them the bytes, gives the store a
      copy, and is gone; only why a file could not be had is kept, for
      :data:`REFUSAL_TTL_SECONDS`, so that the next readers do not ask coord again.
    """

    def __init__(
        self,
        *,
        clock: Callable[[], float] = time.monotonic,
        file_wait_seconds: float = FILE_WAIT_SECONDS,
    ) -> None:
        self._clock = clock
        self._file_wait = file_wait_seconds
        self._apps: dict[Key, tuple[float, StyleProduct]] = {}
        self._reads: dict[Key, asyncio.Future[StyleProduct]] = {}
        self._fetches: dict[FileKey, asyncio.Task[Outcome]] = {}
        #: Why there is no file, and until when that is told.
        self._refused: dict[FileKey, tuple[float, StyleRefusal]] = {}
        self._file_reads = asyncio.Semaphore(FILE_READS_AT_ONCE)
        #: The same for each project, for as long as one of its files is waiting.
        self._turns: WeakValueDictionary[UUID, asyncio.Semaphore] = (
            WeakValueDictionary()
        )
        self._storing: set[threading.Thread] = set()

    # -- a product ----------------------------------------------------------

    async def product(
        self, source: CoordStyleSource, tenant_id: UUID, app_id: str
    ) -> StyleProduct:
        """One product as coord serves it. Only an answer is remembered, never a
        refusal."""
        if _APP_ID.fullmatch(app_id) is None:
            raise product_not_found()
        key = (tenant_id, source.door, app_id)
        kept = self._apps.get(key)
        if kept is not None and self._clock() - kept[0] < APP_TTL_SECONDS:
            return kept[1]
        reading = self._reads.get(key)
        if reading is None:
            reading = asyncio.ensure_future(self._read_product(source, key))
            self._reads[key] = reading
            reading.add_done_callback(lambda _: self._reads.pop(key, None))
        # shield: one reader who leaves must not cancel the read of the others.
        return await asyncio.shield(reading)

    async def _read_product(self, source: CoordStyleSource, key: Key) -> StyleProduct:
        tenant_id, _, app_id = key
        began = self._clock()
        answer = await _read(source.app(app_id), tenant_id)
        try:
            product = _product(answer)
        except _UNPARSEABLE as exc:
            logger.warning("overview_style_unparseable", error=type(exc).__name__)
            raise could_not_read("unparseable") from exc
        self._apps.pop(key, None)
        while len(self._apps) >= APP_CACHE_MAX:
            self._apps.pop(next(iter(self._apps)))  # the oldest read
        self._apps[key] = (began, product)
        return product

    # -- a file -------------------------------------------------------------

    async def file(
        self, source: CoordStyleSource, tenant_id: UUID, app_id: str, sha256: str
    ) -> StyleFile:
        """The file ``sha256`` of a product that names it today."""
        product = await self.product(source, tenant_id, app_id)
        if product.compiled is None:
            if product.app.state == "not_recorded":
                raise not_recorded(product.app.reason)
            raise _unread_because(product.app.reason or product.app.state)
        named = _Named()
        for media in product.compiled.media:
            if media.sha256 == sha256:
                named.paths.append(media.path)
                named.sizes.add(media.bytes)
        if not named.paths:
            raise file_not_named()
        if _SHA256.fullmatch(sha256) is None:
            # The product names the file, by something no file can be found by.
            raise file_not_shown("unusable_hash")
        key = (tenant_id, app_id, product.app.commit, sha256)
        if key not in self._fetches:
            stored = await self._look(tenant_id, sha256, named)
            if stored is not None:
                return stored
            until, refusal = self._refused.get(key, (0.0, None))
            if refusal is not None and self._clock() < until:
                raise refusal.again()
        fetch = self._fetches.get(key)
        if fetch is None:
            fetch = asyncio.create_task(self._fetch(source, key, named))
            self._fetches[key] = fetch
            fetch.add_done_callback(lambda _: self._fetches.pop(key))
        done, _ = await asyncio.wait({fetch}, timeout=self._file_wait)
        if not done:
            raise file_still_loading()
        outcome = fetch.result()
        if isinstance(outcome, StyleRefusal):
            raise outcome.again()
        return outcome

    async def _look(
        self, tenant_id: UUID, sha256: str, named: _Named
    ) -> StyleFile | None:
        """The stored copy, or ``None``: there is none, or the store does not say
        so in time."""
        try:
            looking = asyncio.get_running_loop().run_in_executor(
                _LOOKS, _stored, tenant_id, sha256, named
            )
            return await asyncio.wait_for(looking, STORE_LOOK_SECONDS)
        except Exception as exc:  # noqa: BLE001
            # Every store raises its own.
            logger.warning("overview_style_store_look_failed", error=repr(exc))
            return None

    async def _fetch(
        self, source: CoordStyleSource, key: FileKey, named: _Named
    ) -> Outcome:
        outcome: Outcome
        try:
            outcome = await self._read_file(source, key, named)
        except StyleRefusal as refusal:
            outcome = refusal.again()
        except Exception:  # noqa: BLE001
            logger.exception("overview_style_fetch_failed", app_id=key[1])
            outcome = could_not_read("unparseable")
        if isinstance(outcome, StyleRefusal):
            if outcome.reason == "coord_denied":
                # It is about this reader's own token, and not about the file.
                return outcome
            now = self._clock()
            self._refused = {k: v for k, v in self._refused.items() if v[0] > now}
            self._refused[key] = (now + REFUSAL_TTL_SECONDS, outcome)
        elif isinstance(outcome.body, bytes):
            self._store(key[0], outcome.kind, outcome.body)
        return outcome

    async def _read_file(
        self, source: CoordStyleSource, key: FileKey, named: _Named
    ) -> Outcome:
        """The file out of coord. Its answer may be 22 MB: it lives in this call
        alone, inside one of the few reads."""
        tenant_id, app_id, commit, sha256 = key
        turns = self._turns.setdefault(
            tenant_id, asyncio.Semaphore(FILE_READS_PER_PROJECT)
        )
        async with turns, self._file_reads:
            answer = await _read(
                source.file(app_id, sha256), tenant_id, seconds=FILE_READ_SECONDS
            )
            app: dict[str, Any] = answer["app"]
            if app["state"] != "recorded":
                # Another coord server than the one that read the product: this
                # one could not, so it does not know what the product names.
                raise _unread_because(str(app.get("reason") or app["state"]))
            return await asyncio.to_thread(
                _outcome,
                sha256,
                named,
                answer["files"][sha256],
                app.get("commit") == commit,
            )

    def _store(self, tenant_id: UUID, kind: str, data: bytes) -> None:
        """Give the store a copy for the readers after these. Nobody waits for
        it or hears of it: a file that is not stored is asked of coord again."""
        if len(self._storing) >= STORES_AT_ONCE:
            return

        def put() -> None:
            try:
                object_storage.put_content_addressed(
                    data,
                    f".{kind}",
                    STORE_PREFIX,
                    tenant_id=tenant_id,
                    content_type=CONTENT_TYPES[kind],
                )
            except Exception:  # noqa: BLE001
                logger.exception("overview_style_store_failed")
            finally:
                self._storing.discard(threading.current_thread())

        # A thread of its own, because it starts with nothing of the reader: a
        # task or the shared threads would keep the reader's bearer with them.
        thread = threading.Thread(target=put, name="overview-style-store", daemon=True)
        self._storing.add(thread)
        try:
            thread.start()
        except Exception:  # noqa: BLE001
            logger.exception("overview_style_store_failed")
            self._storing.discard(thread)


def _stored(tenant_id: UUID, sha256: str, named: _Named) -> StyleFile | None:
    """The stored copy of a file the product names, if there is a whole one. A
    copy of another size is damaged: it is fetched again and replaced."""
    for path in named.paths:
        for kind in kinds_for(path):
            key = content_addressed_key(STORE_PREFIX, tenant_id, sha256, f".{kind}")
            if not object_storage.file_exists(key):
                continue
            size = int(object_storage.get_file_metadata(key)["size"])
            if size in named.sizes:
                return StyleFile(kind, size, path, object_storage.open_stream(key))
    return None


def _outcome(
    sha256: str, named: _Named, answer: dict[str, Any], same_version: bool
) -> Outcome:
    """The file in coord's answer, checked, or why there is none."""
    encoded = answer.get("base64")
    if encoded is None:
        reason = str(answer["reason"])
        if reason == NO_ROOM:
            return still_reading(NO_ROOM_RETRY_AFTER_SECONDS)
        if not same_version:
            # Said about another version than the one that names this file.
            return could_not_read("other_version")
        return file_not_named() if reason == "not_declared" else file_not_shown(reason)
    data = base64.b64decode(encoded, validate=True)
    if hashlib.sha256(data).hexdigest() != sha256 or len(data) not in named.sizes:
        return file_not_shown("hash_mismatch")
    kinds = {kind for path in named.paths for kind in kinds_for(path)}
    if kinds == {"json"} and len(data) > ANIMATION_MAX_BYTES:
        return file_not_shown("too_large")
    kind = kind_of(data)
    if kind is None or kind not in kinds:
        return file_not_shown("not_media")
    path = next(path for path in named.paths if kind in kinds_for(path))
    return StyleFile(kind, len(data), path, data)
