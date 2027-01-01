"""``/api/v1/overview/spend/*`` — the spend read, the ingest door, import
tokens and the caller's alert preference.

Tenant-scoped like every overview route: a session's project is the one
:func:`get_overview_caller` resolves (``X-Qontinui-Active-Tenant``, checked
against the caller's coord memberships). A member reads; a project admin
writes (``require_edit("spend_admin")``, which a paired device acting for an
admin of the project may also exercise; every write names its device in
``overview.change_log``). The ingest door also accepts an
``overview.import_tokens`` bearer, which is how a script (the fleet importer)
posts without a browser session; an import token's project is the token's
own, and nothing the request names can move it. The ingest door and its
read-only twin ``GET /ingest/{connector}/freshness`` (one vendor's freshness,
no money, no alerts — what the importer needs to know where to start) are the
ONLY routes that accept an import token; every other read here is a member's.

Wire shapes are pinned by the session's API contract; money is integer micros
and an UNKNOWN figure is ``null``, never 0.
"""

from __future__ import annotations

import hashlib
import json
import secrets
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import UUID

import anyio
import structlog
from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    HTTPException,
    Query,
    Request,
    Response,
)
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_async_db
from app.core.refusal import NextActionKind, RefusalCode, refusal_error
from app.models.overview import ImportToken, SpendAlertPreference, Vendor
from app.models.user import User as UserModel
from app.overview import change_log
from app.overview.permissions import (
    OverviewAccess,
    OverviewPrincipal,
    get_overview_access,
    get_overview_caller,
    not_shared_refusal,
    require_edit,
    resolve_overview_access,
)
from app.spend import credentials
from app.spend.collect import secret_arm_recorded
from app.spend.connectors import CONNECTORS, CredentialRejected, IngestQuery
from app.spend.ingest import ingest_payload
from app.spend.ledger import SpendView
from app.spend.summary import (
    GroupBy,
    RenewalsRead,
    SpendSummary,
    build_renewals,
    build_summary,
)
from app.spend.vendors import vendor_for_reference

logger = structlog.get_logger(__name__)

router = APIRouter(prefix="/spend", tags=["overview:spend"])

#: The largest raw payload the ingest door reads (plan Phase 1).
MAX_INGEST_BYTES = 2 * 1024 * 1024

#: Every import token starts with this, so the door can tell one from a
#: Cognito JWT without asking anybody — and never sends it to coord or Cognito.
IMPORT_TOKEN_PREFIX = "qsit_"

#: The ``overview.change_log`` resource name import-token mints and revokes are
#: recorded under. Not a registry resource (tokens have no generic CRUD), so
#: ``GET /change-log`` does not serve it; the rows are the durable audit.
IMPORT_TOKEN_RESOURCE = "spend_import_tokens"

#: The change-log ``resource`` a credential link/unlink is recorded under —
#: that it happened and by whom, never what was linked. The collector reads
#: the link rows back (the arm recorded at link time), so it lives beside the
#: vault code.
CREDENTIAL_RESOURCE = credentials.CHANGE_LOG_RESOURCE


def _now() -> datetime:
    return datetime.now(UTC)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


# ---------------------------------------------------------------------------
# Reads
# ---------------------------------------------------------------------------


@router.get("/summary", response_model=SpendSummary)
async def read_summary(
    from_: date | None = Query(default=None, alias="from"),
    to: date | None = Query(default=None),
    vendor: UUID | None = Query(default=None),
    group_by: GroupBy = Query(default="day"),
    view: SpendView = Query(default="charged"),
    access: OverviewAccess = Depends(get_overview_access),
    db: AsyncSession = Depends(get_async_db),
) -> SpendSummary:
    """Per-vendor freshness and figures, the unattributed Costs-ledger
    bucket, the series, totals and alerts. ``view=amortized`` spreads a
    recurring cost longer than a month over the months it covers."""
    now = _now()
    end = to or now.date()
    start = from_ or (end - timedelta(days=59))
    _check_range(start, end)
    summary = await build_summary(
        db,
        access.tenant_id,
        start=start,
        end=end,
        vendor_id=vendor,
        group_by=group_by,
        now=now,
        view=view,
    )
    return summary


def _check_range(start: date, end: date) -> None:
    """The range rules every spend read applies to ``from``/``to``."""
    if start > end:
        raise refusal_error(
            422,
            RefusalCode.invalid_request,
            NextActionKind.fix_request,
            "The range start (from) is after its end (to).",
            discriminator="spend_range_inverted",
        )
    if (end - start).days > 800:
        raise refusal_error(
            422,
            RefusalCode.invalid_request,
            NextActionKind.fix_request,
            "The requested range is longer than 800 days.",
            discriminator="spend_range_too_long",
        )


@router.get("/renewals", response_model=RenewalsRead)
async def read_renewals(
    days: int = Query(default=60, ge=1, le=400),
    access: OverviewAccess = Depends(get_overview_access),
    db: AsyncSession = Depends(get_async_db),
) -> RenewalsRead:
    return RenewalsRead(
        renewals=await build_renewals(db, access.tenant_id, days=days, now=_now())
    )


# ---------------------------------------------------------------------------
# Ingest
# ---------------------------------------------------------------------------


class IngestQueryBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    year: int = Field(ge=2000, le=2100)
    month: int = Field(ge=1, le=12)
    day: int | None = Field(default=None, ge=1, le=31)


class IngestBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    vendor_id: UUID
    query: IngestQueryBody
    #: The provider's response, verbatim.
    raw: Any


@dataclass(frozen=True)
class IngestPrincipal:
    tenant_id: UUID
    #: ``import_token:<name>`` or ``session:<actor>`` — recorded on the run.
    source: str
    #: A vendor-scoped token may ingest for that vendor only.
    vendor_id: UUID | None = None
    #: The import token used, for :func:`_stamp_token_use`.
    token_id: UUID | None = None


def _bearer(request: Request) -> str | None:
    header = request.headers.get("authorization") or ""
    scheme, _, value = header.partition(" ")
    if scheme.lower() != "bearer" or not value.strip():
        return None
    return value.strip()


async def _resolve_session_user(token: str, db: AsyncSession) -> UserModel | None:
    """The browser session's user, through the single Cognito path."""
    from app.auth.cognito_user import (
        CognitoAuthError,
        verify_cognito_token_and_resolve_user,
    )

    try:
        user = await verify_cognito_token_and_resolve_user(token, db)
    except CognitoAuthError:
        return None
    return user if user is not None and user.is_active else None


async def _stamp_token_use(db: AsyncSession, principal: IngestPrincipal) -> None:
    """Record that the principal's import token was used.

    Not part of :func:`_ingest_principal`: a vendor delete locks the vendor and
    then, by cascade, its tokens, so an ingest must hold the vendor before it
    writes the token. A token that delete has removed matches no row, which is
    not an error."""
    if principal.token_id is None:
        return
    await db.execute(
        update(ImportToken)
        .where(ImportToken.id == principal.token_id)
        .values(last_used_at=_now())
    )


async def _ingest_principal(request: Request, db: AsyncSession) -> IngestPrincipal:
    bearer = _bearer(request)
    if bearer is None:
        raise refusal_error(
            401,
            RefusalCode.authentication_required,
            NextActionKind.sign_in,
            "Sign in, or present an import token, to use this route.",
            discriminator="not_authenticated",
        )
    if bearer.startswith(IMPORT_TOKEN_PREFIX):
        row = await db.scalar(
            select(ImportToken).where(
                ImportToken.token_hash == hash_token(bearer),
                ImportToken.revoked_at.is_(None),
            )
        )
        if row is None:
            raise refusal_error(
                401,
                RefusalCode.credential_rejected,
                NextActionKind.sign_in,
                "The import token is unknown or has been revoked.",
                discriminator="import_token_invalid",
            )
        # An import token is valid for its own tenant only, and that tenant is
        # the one it writes to. The request's project selection is not read:
        # it is a client value no coord membership check has validated here
        # (a token carries no coord identity to check it against), so it can
        # neither widen nor redirect the token.
        return IngestPrincipal(
            tenant_id=row.tenant_id,
            source=f"import_token:{row.name}",
            vendor_id=row.vendor_id,
            token_id=row.id,
        )

    user = await _resolve_session_user(bearer, db)
    if user is None:
        raise refusal_error(
            401,
            RefusalCode.authentication_required,
            NextActionKind.sign_in,
            "Sign in, or present an import token, to use this route.",
            discriminator="not_authenticated",
        )
    # The same resolution every overview route makes, called directly because
    # this door cannot declare it as a dependency (an import token would be
    # refused by it before the token could be read).
    principal = OverviewPrincipal(kind="user", user=user)
    caller = await get_overview_caller(request, principal)
    access = await resolve_overview_access(caller, principal, db)
    if not access.team_role:
        raise not_shared_refusal()
    if not access.can_edit("spend_admin"):
        raise HTTPException(
            status_code=403,
            detail={
                "error": "not_permitted",
                "message": "Only a project administrator may import spend.",
            },
        )
    return IngestPrincipal(
        tenant_id=access.tenant_id, source=f"session:{access.actor or user.id}"
    )


async def after_ingest(tenant_id: UUID) -> None:
    """Evaluate the tenant's rules once a successful ingest has committed."""
    from app.spend.evaluate import evaluate_and_deliver_tenant

    try:
        await evaluate_and_deliver_tenant(tenant_id)
    except Exception:  # noqa: BLE001 — the hourly tick retries
        logger.exception("spend_after_ingest_evaluate_failed", tenant_id=str(tenant_id))


@router.post("/ingest/{connector}", status_code=201)
async def ingest(
    connector: str,
    request: Request,
    background: BackgroundTasks,
    db: AsyncSession = Depends(get_async_db),
) -> Any:
    """Normalise a raw provider payload and upsert its entries.

    201 with the run on success; 422 (with the ``failed`` run written) when
    the normaliser rejects the payload.
    """
    # Authenticate BEFORE reading the body, then read it with a running cap,
    # so an unauthenticated (or chunked, length-less) caller cannot make the
    # server buffer an arbitrary payload.
    principal = await _ingest_principal(request, db)
    declared = request.headers.get("content-length")
    if declared is not None and declared.isdigit() and int(declared) > MAX_INGEST_BYTES:
        raise refusal_error(
            413,
            RefusalCode.invalid_request,
            NextActionKind.fix_request,
            "The ingest payload is larger than the accepted maximum.",
            discriminator="payload_too_large",
        )
    chunks: list[bytes] = []
    size = 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > MAX_INGEST_BYTES:
            raise refusal_error(
                413,
                RefusalCode.invalid_request,
                NextActionKind.fix_request,
                "The ingest payload is larger than the accepted maximum.",
                discriminator="payload_too_large",
            )
        chunks.append(chunk)
    raw_body = b"".join(chunks)
    if connector not in CONNECTORS:
        raise refusal_error(
            404,
            RefusalCode.not_found,
            NextActionKind.fix_request,
            "No spend connector has that name.",
            discriminator="unknown_connector",
        )
    try:
        body = IngestBody.model_validate(json.loads(raw_body or b"null"))
    except (ValueError, ValidationError) as exc:
        detail = exc.errors() if isinstance(exc, ValidationError) else "invalid JSON"
        raise HTTPException(status_code=422, detail=detail) from exc

    if principal.vendor_id is not None and principal.vendor_id != body.vendor_id:
        raise refusal_error(
            403,
            RefusalCode.permission_denied,
            NextActionKind.fix_request,
            "This import token is scoped to a different vendor.",
            discriminator="import_token_wrong_vendor",
        )
    vendor = await vendor_for_reference(
        db, tenant_id=principal.tenant_id, vendor_id=body.vendor_id
    )
    if vendor is None:
        raise refusal_error(
            404,
            RefusalCode.not_found,
            NextActionKind.fix_request,
            "No vendor with that id exists in this project.",
            discriminator="unknown_vendor",
        )
    if vendor.connector != connector:
        raise HTTPException(
            status_code=409,
            detail={
                "error": "connector_mismatch",
                "message": f"That vendor's connector is {vendor.connector!r}.",
            },
        )
    await _stamp_token_use(db, principal)

    result = await ingest_payload(
        db,
        tenant_id=principal.tenant_id,
        vendor=vendor,
        connector=connector,
        query=IngestQuery(body.query.year, body.query.month, body.query.day),
        raw=body.raw,
        source=principal.source,
    )
    await db.commit()
    payload = {
        "import_run_id": str(result.run_id),
        "status": result.status,
        "rows_upserted": result.rows_upserted,
        "items_seen": result.items_seen,
        "reconcile_delta_micros": result.reconcile_delta_micros,
    }
    if result.status != "ok":
        payload["error"] = result.error
        # The failed run is committed above either way. A payload the
        # normaliser rejects is the caller's to fix (422); a failure to store
        # it is this server's (500), and the caller should retry.
        code = 422 if result.failure == "rejected" else 500
        return JSONResponse(status_code=code, content=payload)
    background.add_task(after_ingest, principal.tenant_id)
    return payload


class VendorFreshness(BaseModel):
    """One vendor's freshness, as the summary states it — and nothing else:
    no money figure, no alert. What an import token may read.

    ``status_reason`` is the summary's own sentence, so for a vendor with
    money in another currency it says such money exists (never how much);
    that is the token's own vendor, and the importer reads it as a reason."""

    id: str
    name: str
    connector: str | None
    status: str
    status_reason: str | None
    newest_complete_day: date | None
    last_ok_at: datetime | None
    uncovered_days: list[date] | None
    oldest_covered_day: date | None
    expected_lag_hours: int | None


class FreshnessRead(BaseModel):
    #: The one vendor asked for; a list so a reader of the summary's
    #: ``vendors[]`` reads this unchanged.
    vendors: list[VendorFreshness]


#: How far back the default freshness window reaches: the 1st of the month
#: this many days ago, so ``uncovered_days`` spans an importer's whole range.
FRESHNESS_DEFAULT_LOOKBACK_DAYS = 35


@router.get("/ingest/{connector}/freshness", response_model=FreshnessRead)
async def read_ingest_freshness(
    connector: str,
    request: Request,
    vendor_id: UUID = Query(),
    from_: date | None = Query(default=None, alias="from"),
    to: date | None = Query(default=None),
    db: AsyncSession = Depends(get_async_db),
) -> FreshnessRead:
    """The ingest door's read-only twin: where the store already is for one
    vendor, under the same credentials as the ingest (an import token, or a
    project admin's session) and the same refusals."""
    principal = await _ingest_principal(request, db)
    if connector not in CONNECTORS:
        raise refusal_error(
            404,
            RefusalCode.not_found,
            NextActionKind.fix_request,
            "No spend connector has that name.",
            discriminator="unknown_connector",
        )
    if principal.vendor_id is not None and principal.vendor_id != vendor_id:
        raise refusal_error(
            403,
            RefusalCode.permission_denied,
            NextActionKind.fix_request,
            "This import token is scoped to a different vendor.",
            discriminator="import_token_wrong_vendor",
        )
    vendor = await db.scalar(
        select(Vendor).where(
            Vendor.id == vendor_id, Vendor.tenant_id == principal.tenant_id
        )
    )
    if vendor is None:
        raise refusal_error(
            404,
            RefusalCode.not_found,
            NextActionKind.fix_request,
            "No vendor with that id exists in this project.",
            discriminator="unknown_vendor",
        )
    if vendor.connector != connector:
        raise HTTPException(
            status_code=409,
            detail={
                "error": "connector_mismatch",
                "message": f"That vendor's connector is {vendor.connector!r}.",
            },
        )
    await _stamp_token_use(db, principal)
    now = _now()
    end = to or now.date()
    start = from_ or (end - timedelta(days=FRESHNESS_DEFAULT_LOOKBACK_DAYS)).replace(
        day=1
    )
    _check_range(start, end)
    summary = await build_summary(
        db,
        principal.tenant_id,
        start=start,
        end=end,
        vendor_id=vendor.id,
        group_by="day",
        now=now,
    )
    return FreshnessRead(
        vendors=[
            VendorFreshness(
                **{name: getattr(v, name) for name in VendorFreshness.model_fields}
            )
            for v in summary.vendors
            if v.id == str(vendor.id)
        ]
    )


# ---------------------------------------------------------------------------
# Import tokens
# ---------------------------------------------------------------------------


class ImportTokenCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=200)
    vendor_id: UUID | None = None


class ImportTokenRead(BaseModel):
    id: str
    name: str
    vendor_id: str | None
    created_at: datetime
    created_by: str | None
    last_used_at: datetime | None
    revoked_at: datetime | None


def _token_read(row: ImportToken) -> ImportTokenRead:
    return ImportTokenRead(
        id=str(row.id),
        name=row.name,
        vendor_id=str(row.vendor_id) if row.vendor_id else None,
        created_at=row.created_at,
        created_by=row.created_by,
        last_used_at=row.last_used_at,
        revoked_at=row.revoked_at,
    )


@router.post("/import-tokens", status_code=201)
async def create_import_token(
    payload: ImportTokenCreate,
    request: Request,
    access: OverviewAccess = Depends(require_edit("spend_admin")),
    db: AsyncSession = Depends(get_async_db),
) -> dict[str, str]:
    """Mint a token. Its value is in THIS response only; only its hash is kept."""
    if payload.vendor_id is not None:
        vendor = await vendor_for_reference(
            db, tenant_id=access.tenant_id, vendor_id=payload.vendor_id
        )
        if vendor is None:
            raise refusal_error(
                422,
                RefusalCode.invalid_request,
                NextActionKind.fix_request,
                "No vendor with that id exists in this project.",
                discriminator="unknown_vendor",
            )
    token = IMPORT_TOKEN_PREFIX + secrets.token_urlsafe(32)
    row = ImportToken(
        tenant_id=access.tenant_id,
        vendor_id=payload.vendor_id,
        name=payload.name,
        token_hash=hash_token(token),
        created_by=access.actor,
        updated_by=access.actor,
    )
    db.add(row)
    await db.flush()
    # Audited like every spend write, the device included. The token's VALUE
    # is never in the row: only what ``_token_read`` serves.
    await change_log.record(
        db,
        tenant_id=access.tenant_id,
        resource=IMPORT_TOKEN_RESOURCE,
        record_id=str(row.id),
        action="create",
        source=change_log.change_source(request),
        before=None,
        after=_token_read(row),
        **change_log.attribution(access, request),
    )
    await db.commit()
    return {"id": str(row.id), "token": token}


@router.get("/import-tokens")
async def list_import_tokens(
    access: OverviewAccess = Depends(require_edit("spend_admin")),
    db: AsyncSession = Depends(get_async_db),
) -> dict[str, Any]:
    rows = (
        await db.execute(
            select(ImportToken)
            .where(ImportToken.tenant_id == access.tenant_id)
            .order_by(ImportToken.created_at.desc())
        )
    ).scalars()
    return {"tokens": [_token_read(r).model_dump(mode="json") for r in rows]}


@router.delete("/import-tokens/{token_id}", status_code=204)
async def revoke_import_token(
    token_id: UUID,
    request: Request,
    access: OverviewAccess = Depends(require_edit("spend_admin")),
    db: AsyncSession = Depends(get_async_db),
) -> Response:
    before = await db.scalar(
        select(ImportToken).where(
            ImportToken.id == token_id,
            ImportToken.tenant_id == access.tenant_id,
            ImportToken.revoked_at.is_(None),
        )
    )
    before_read = _token_read(before) if before is not None else None
    result = await db.execute(
        update(ImportToken)
        .where(
            ImportToken.id == token_id,
            ImportToken.tenant_id == access.tenant_id,
            ImportToken.revoked_at.is_(None),
        )
        .values(revoked_at=_now(), updated_by=access.actor)
    )
    if result.rowcount == 0:  # type: ignore[attr-defined]
        exists = await db.scalar(
            select(ImportToken.id).where(
                ImportToken.id == token_id, ImportToken.tenant_id == access.tenant_id
            )
        )
        if exists is None:
            raise refusal_error(
                404,
                RefusalCode.not_found,
                NextActionKind.none_terminal,
                "No import token with that id exists in this project.",
                discriminator="import_token_not_found",
            )
    else:
        # A match is always audited. The pre-read is unlocked, so in the
        # (today unreachable) case it missed the row, the row is still
        # recorded, with no before shape, rather than skipped.
        await change_log.record(
            db,
            tenant_id=access.tenant_id,
            resource=IMPORT_TOKEN_RESOURCE,
            record_id=str(token_id),
            action="delete",
            source=change_log.change_source(request),
            before=before_read,
            after=None,
            **change_log.attribution(access, request),
        )
    await db.commit()
    return Response(status_code=204)


# ---------------------------------------------------------------------------
# Connectors and their linked credentials (Phase 7)
# ---------------------------------------------------------------------------


@router.get("/connectors")
async def list_connectors(
    access: OverviewAccess = Depends(get_overview_access),
) -> dict[str, Any]:
    """Every connector, the fields its "Link account" form asks for, and the
    exact scope to grant. No credential state and no values.

    ``issued`` carries the values qontinui issues this project (the AWS
    ExternalId) to a project administrator only. It is ``null`` when the
    caller is not a project administrator (withheld; says nothing about
    whether anything is issued), and, for an administrator, ``{}`` when the
    connector issues nothing."""
    show_issued = access.can_edit("project_admin")
    return {
        "connectors": [
            {
                "key": spec.key,
                "provider": spec.provider,
                "produces_money": spec.produces_money,
                "expected_lag_hours": spec.expected_lag_hours,
                "linkable": spec.validate is not None and bool(spec.credential_fields),
                "pulled_by_server": spec.fetch is not None,
                "help": spec.credential_help,
                # Values qontinui ISSUES this project (the AWS ExternalId) —
                # not secrets, shown so the tenant's administrator can
                # configure its side. Least privilege: ``None`` (withheld,
                # whether or not anything is issued) for anyone else, never
                # ``{}`` (which tells an administrator nothing is issued).
                "issued": (
                    (
                        spec.issued_fields(access.tenant_id)
                        if spec.issued_fields is not None
                        else {}
                    )
                    if show_issued
                    else None
                ),
                "fields": [
                    {
                        "name": f.name,
                        "label": f.label,
                        "secret": f.secret,
                        "required": f.required,
                        "help": f.help,
                    }
                    for f in spec.credential_fields
                ],
            }
            for spec in sorted(CONNECTORS.values(), key=lambda c: c.key)
        ]
    }


def _known_connector(connector: str) -> str:
    if connector not in CONNECTORS:
        raise refusal_error(
            404,
            RefusalCode.not_found,
            NextActionKind.fix_request,
            "No spend connector has that key; list them at GET /connectors.",
            discriminator="unknown_connector",
        )
    return connector


@router.get("/connectors/{connector}/credential")
async def read_credential_status(
    connector: str,
    access: OverviewAccess = Depends(require_edit("project_admin")),
) -> dict[str, Any]:
    """``linked`` | ``not_linked`` | ``error:<reason>`` — the status ONLY."""
    _known_connector(connector)
    return (await credentials.status(access.tenant_id, connector)).wire(connector)


@router.put("/connectors/{connector}/credential")
async def link_credential(
    connector: str,
    request: Request,
    access: OverviewAccess = Depends(require_edit("project_admin")),
    db: AsyncSession = Depends(get_async_db),
) -> Any:
    """Validate the credential with one live provider call, then store it in
    the vault. Body: ``{"credential": {<the connector's fields>}}``.

    The body is parsed by hand, not by a pydantic model: a validation error
    echoes its input, and the input here is the secret. Every refusal names a
    field or a typed reason, never a value. A rejected credential stores
    nothing.
    """
    _known_connector(connector)
    raw = await request.body()
    if len(raw) > 64 * 1024:
        raise refusal_error(
            413,
            RefusalCode.invalid_request,
            NextActionKind.fix_request,
            "The credential body is larger than 64 KiB.",
            discriminator="payload_too_large",
        )
    try:
        body = json.loads(raw or b"null")
    except ValueError:
        body = None
    if not isinstance(body, dict) or not isinstance(body.get("credential"), dict):
        raise HTTPException(
            status_code=422,
            detail={"error": "invalid_body", "message": 'Send {"credential": {...}}.'},
        )
    vendor = await db.scalar(
        select(Vendor)
        .where(Vendor.tenant_id == access.tenant_id, Vendor.connector == connector)
        .order_by(Vendor.created_at)
        .limit(1)
    )
    config = dict(vendor.connector_config or {}) if vendor is not None else {}
    # Only `submitted` holds the value from here on, and only until link()
    # returns: no later frame (a change-log write, a commit) can carry it.
    submitted: Any = body.pop("credential")
    body = None
    raw = b""
    # Fresh: the change log's create/update label must come from the vault,
    # not from a cached answer another replica's link may have outdated.
    before = await credentials.status(access.tenant_id, connector, fresh=True)
    # Whether this is a relink, decided from the same record the collector
    # reads (not the per-process vault cache) and BEFORE the vault put: a
    # database that cannot answer fails the route while nothing is stored.
    had_secret = await secret_arm_recorded(db, access.tenant_id, connector)
    try:
        result = await credentials.link(access.tenant_id, connector, submitted, config)
    except CredentialRejected as exc:
        return JSONResponse(
            status_code=422,
            content={
                "error": "credential_rejected",
                "reason": exc.reason,
                "message": exc.detail or exc.reason,
            },
        )
    except credentials.StoreUnavailable as exc:
        return JSONResponse(
            status_code=503,
            content={"error": "credential_store_unavailable", "reason": exc.reason},
        )
    except Exception as exc:  # noqa: BLE001 — handled here, never re-raised with the value
        logger.warning(
            "spend_credential_link_failed",
            connector=connector,
            error_type=type(exc).__name__,
        )
        return JSONResponse(
            status_code=500,
            content={"error": "credential_link_failed", "reason": type(exc).__name__},
        )
    finally:
        submitted = None
    # The collector reads this row as the arm chosen at link time (a vault
    # outage never falls back past it). A FIRST link whose record failed must
    # not leave its secret behind, so it is taken back out of the vault. A
    # RELINK is left in place: the newest row already says ``secret`` for the
    # earlier role, the new value is validated, and deleting it would leave
    # nothing stored under a ``secret`` record (the collector also refuses to
    # read in that state, but the tenant would have lost a working link).
    try:
        await change_log.record(
            db,
            tenant_id=access.tenant_id,
            resource=CREDENTIAL_RESOURCE,
            record_id=connector,
            action="update" if before.status == "linked" else "create",
            source=change_log.change_source(request),
            actor=access.actor,
            actor_user_id=access.user_id,
            before=before.wire(connector) if before.status == "linked" else None,
            after=result.wire(connector),
            via_device=access.via_device,
            via_session=change_log.reported_session(request),
        )
        await db.commit()
    except BaseException as exc:
        undo = "kept_relink" if had_secret else "undone"
        # Shielded: under a cancel scope a cancellation is re-delivered at
        # every await, which would otherwise skip the undo.
        with anyio.CancelScope(shield=True):
            try:
                await db.rollback()
            except Exception:  # noqa: BLE001 — the undo below must still run
                pass
            if not had_secret:
                try:
                    await credentials.unlink(access.tenant_id, connector)
                except Exception as undo_exc:  # noqa: BLE001 — logged by type only
                    undo = f"undo_failed:{type(undo_exc).__name__}"
        logger.error(
            "spend_credential_link_unrecorded",
            connector=connector,
            error_type=type(exc).__name__,
            undo=undo,
        )
        if not isinstance(exc, Exception):
            raise  # a cancellation (or exit) still propagates, after the undo
        return JSONResponse(
            status_code=500,
            content={"error": "credential_link_failed", "reason": type(exc).__name__},
        )
    return result.wire(connector)


@router.delete("/connectors/{connector}/credential")
async def unlink_credential(
    connector: str,
    request: Request,
    access: OverviewAccess = Depends(require_edit("project_admin")),
    db: AsyncSession = Depends(get_async_db),
) -> Any:
    """Delete the stored credential. Answers the status after."""
    _known_connector(connector)
    try:
        removed = await credentials.unlink(access.tenant_id, connector)
    except credentials.StoreUnavailable as exc:
        return JSONResponse(
            status_code=503,
            content={"error": "credential_store_unavailable", "reason": exc.reason},
        )
    after = await credentials.status(access.tenant_id, connector)
    # A secret record over an already-empty vault (a lost or removed secret)
    # makes the collector skip the vendor; recording the unlink is the
    # tenant's way back to the task role, so it is recorded even when the
    # vault had nothing left to remove.
    if removed or await secret_arm_recorded(db, access.tenant_id, connector):
        await change_log.record(
            db,
            tenant_id=access.tenant_id,
            resource=CREDENTIAL_RESOURCE,
            record_id=connector,
            action="delete",
            source=change_log.change_source(request),
            actor=access.actor,
            actor_user_id=access.user_id,
            before={"connector": connector, "status": "linked", "arm": "secret"},
            after=None,
            via_device=access.via_device,
            via_session=change_log.reported_session(request),
        )
        await db.commit()
    return after.wire(connector)


# ---------------------------------------------------------------------------
# The caller's own alert preference
# ---------------------------------------------------------------------------


class AlertPreferences(BaseModel):
    model_config = ConfigDict(extra="forbid")

    muted: bool


def _user_id(access: OverviewAccess) -> UUID:
    if access.user_id is None:
        raise refusal_error(
            401,
            RefusalCode.authentication_required,
            NextActionKind.sign_in,
            "Sign in, or present an import token, to use this route.",
            discriminator="not_authenticated",
        )
    return access.user_id


@router.get("/alert-preferences", response_model=AlertPreferences)
async def read_alert_preferences(
    access: OverviewAccess = Depends(get_overview_access),
    db: AsyncSession = Depends(get_async_db),
) -> AlertPreferences:
    row = await db.get(SpendAlertPreference, (access.tenant_id, _user_id(access)))
    return AlertPreferences(muted=bool(row.muted) if row else False)


@router.put("/alert-preferences", response_model=AlertPreferences)
async def write_alert_preferences(
    payload: AlertPreferences,
    access: OverviewAccess = Depends(get_overview_access),
    db: AsyncSession = Depends(get_async_db),
) -> AlertPreferences:
    """Any member sets their OWN switch; nobody sets another's."""
    user_id = _user_id(access)
    row = await db.get(SpendAlertPreference, (access.tenant_id, user_id))
    if row is None:
        row = SpendAlertPreference(
            tenant_id=access.tenant_id,
            user_id=user_id,
            muted=payload.muted,
            created_by=access.actor,
            updated_by=access.actor,
        )
        db.add(row)
    else:
        row.muted = payload.muted
        row.updated_by = access.actor
    await db.commit()
    return AlertPreferences(muted=payload.muted)
