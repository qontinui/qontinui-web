"""
Operations API — Fleet & cross-machine monitoring.

Renamed from ``dev_dashboard.py``. The route prefix moves from
``/dev-dashboard`` to ``/operations`` and the endpoints become
user-authenticated (premium-feature material). The `runners` list now
uses the canonical `Runner` wire shape (``derived_status``, etc.) so
consumers don't need a separate mental model for fleet vs runners.

Note: the ``/operations/heartbeat`` and ``/operations/claude-sessions``
ingestion endpoints stay unauthenticated (LAN-only) — they are the
cross-machine beacon path. Phase 5 cleanup may collapse them into the
new ``runners`` table.
"""

import asyncio
import contextvars
import hashlib
import json
import re
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal, NoReturn
from urllib.parse import quote
from uuid import UUID

import httpx
import structlog
import websockets
import websockets.exceptions
from fastapi import (
    APIRouter,
    Body,
    Depends,
    HTTPException,
    Path,
    Query,
    Request,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    ValidationError,
    field_validator,
    model_validator,
)
from qontinui_schemas.generated.per_type.memory_restore_request import (
    MemoryRestoreRequest,
)

# Canonical wire-format DTOs for `/operations/memory/*` proxy routes —
# promoted to qontinui-schemas in plan
# ``2026-05-22-memories-on-coord-cross-machine.md`` Phase 6 so coord,
# runner-side memory bridge, and qontinui-web all share one shape.
from qontinui_schemas.generated.per_type.memory_upsert_request import (
    MemoryUpsertRequest,
)
from sqlalchemy import delete, select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.websockets import WebSocketState

# websockets.connect IS a top-level export in 16.x (verified via
# `dir(websockets)`), but it's a lazy import the mypy stubs don't
# resolve. The explicit re-import below is the type-checker affordance;
# at runtime the symbol is identical to `websockets.connect`.
from websockets.asyncio.client import connect as websockets_connect  # noqa: E402

from app.api.admin_deps import require_admin
from app.api.deps import (
    accept_ws,
    current_active_user_optional,
    get_async_db,
    get_audit_actor_user_optional,
    get_current_active_user_async,
    get_current_user_from_ws,
    resolve_ws_bearer,
)
from app.api.v1.endpoints.devices import _recent_crash_from, devices_to_wire
from app.core import bounded_read
from app.core.config import settings
from app.core.refusal import (
    GlossaryTerm,
    NextActionKind,
    RefusalCode,
    RefusalHTTPException,
    refusal_error,
)
from app.crud import runner_crud
from app.middleware.rate_limit import (
    get_authorization_identifier,
    refusal_headers,
    user_limiter,
)
from app.middleware.upstream_refusal import (
    upstream_http_exception,
    upstream_json_response,
)
from app.models.machine_display_name import MachineDisplayName
from app.models.user import User as UserModel
from app.schemas.dev_dashboard import (
    AggregatedTaskRuns,
    ClaudeSessionReport,
    RegisteredRunner,
    RunnerHeartbeat,
    RunnerTaskRun,
)
from app.services import cognito_admin
from app.services.cognito_admin import (
    CognitoAdminError,
    CognitoAmbiguousEmailError,
    CognitoConfigurationError,
    CognitoGroupExistsError,
    CognitoInvalidParameterError,
    CognitoResourceNotFoundError,
    CognitoThrottledError,
    CognitoUserExistsError,
    CognitoUserNotFoundError,
)
from app.services.coord_device_status import (
    COORD_EVENTS_KEEPALIVE_FRAME,
    COORD_EVENTS_KEEPALIVE_INTERVAL_S,
    COORD_EVENTS_SUBSCRIPTIONS,
    CoordDeviceStatusDisabledError,
    CoordDeviceStatusMintFailedError,
    build_coord_events_ws_url,
    build_device_status_ws_url,
    channel_in_family,
    envelope_channel,
    fetch_device_status,
    mint_device_status_token,
)
from app.services.coord_identity import (
    CoordIdentity,
    get_coord_identity,
    get_coord_identity_for_token,
)
from app.services.dev_dashboard_service import (
    CoLocatedRunnerRefused,
    get_fleet_registry,
)
from app.services.email import (
    EmailTemplateService,
    EmailTransportService,
    MemberAddedNoticeComposer,
)
from app.services.plan_body_signal import (
    PLAN_CAPTURE_DOMAIN,
    CaptureDial,
    derive_body_provenance,
    resolve_body_knowledge,
)
from app.websockets.auth_failure import classify_ws_auth_failure
from app.websockets.safe_send import safe_close, safe_send_json

# Timeout for coord proxy reads. The merge queue is a small JSON payload
# served from PG; if coord takes longer than 5s something is wrong.
_COORD_TIMEOUT = httpx.Timeout(5.0)

# Timeout for the open-PR LISTING (``GET /pr-merge/prs`` without
# ``include_merged``), the fleet pipeline's hot poll. It is not a small JSON
# payload either: coord builds every open PR's row through several batched
# passes (CI lifecycle, conflict clock, base verdicts) and answers with
# 100-500 rows. Measured straight to coord (``curl -w %{time_total}`` with a
# device JWT) after qontinui-coord#2414 removed the pr_events re-scan that was
# hitting coord's 60s statement timeout: 2.9-12.3s over 5 calls on 2026-09-23
# (coord finding 685356b1), 2.3-5.7s over 6 calls on 2026-10-01 (finding
# addc9526). 3 of 5 and 1 of 6 of those would have answered 504 at
# ``_COORD_TIMEOUT``, and the page kept showing the previous rows with nothing
# on screen saying they were stale. 20s clears the observed ceiling (12.3s)
# with headroom and stays under the merged read's budget. The frontend polls
# it single-flight every 15s, so a slow read stretches the gap rather than
# stacking. Connect stays short, as below.
#
# COST: ``/operations/pr-merge/prs`` holds no backend DB session across the
# coord call (``get_tenant_id`` resolves identity without one). Its
# ``/admin-dev/prs`` mirror does: the active-user dependency's session stays
# checked out until teardown, so each of its reads now pins one pooled
# connection for coord's real latency instead of at most 5s. That page polls
# single-flight every 45s, so this is a longer hold, not more requests.
_COORD_PR_LIST_TIMEOUT = httpx.Timeout(20.0, connect=5.0)

#: The owner policy copy writes a whole policy corpus in one transaction, and
#: an answer that is cut off leaves the operator not knowing whether it did.
_COORD_POLICY_COPY_TIMEOUT = httpx.Timeout(45.0, connect=5.0)

# Timeout for the slowest coord read: the recently-merged ROWS
# (``GET /pr-merge/prs?include_merged=<hours>``). coord resolves a deploy
# surface per repo and runs a git-ancestry probe per merged PR, so it is slow
# by construction. Measured against prod on 2026-09-19
# straight to coord with this proxy's own call shape: a 1h window 1.7s, 12h
# 3.0s, 18h 4.2s, and 24h/48h 14-21s (varying run to run) — so at
# ``_COORD_TIMEOUT`` every window past roughly 18h answered 504 and the
# dashboard's Merged tab fell back to the open-PR list's dateless landed rows.
# 45s clears the observed ceiling (21s) with headroom. A 2026-07-21 comment in
# the frontend's useMergePipelineData.ts reports coord answering 500 at a 30s
# gateway under load; that is UNVERIFIED here (no such layer was found in
# coord's source), and if it is real, a slow answer comes back through the
# normal non-2xx path below rather than as a timeout. The connect phase stays
# at the short default: an unreachable coord should still fail fast.
#
# COST: on ``/operations/pr-merge/prs`` this read holds no backend DB session
# (``get_tenant_id`` stopped depending on the active-user session in
# ``d77d79072``, 2026-07-26), so its cost is coord's: 14-21s of coord work per
# read. On the ``/admin-dev/prs`` mirror it also pins one pooled connection for
# that long (see ``_COORD_PR_LIST_TIMEOUT``). The pipeline hook
# (useMergePipelineData.ts) therefore polls it single-flight, never retries it,
# and skips hidden tabs (its load-discipline note).
_COORD_MERGED_READ_TIMEOUT = httpx.Timeout(45.0, connect=5.0)

# Timeout for coord's project-state synthesis door (``GET /coord/project-state``,
# the operator's one screen). coord budgets that door per SUB-READ, not as a
# whole: each sub-read runs under ``SUB_READ_TIMEOUT`` (10s, qontinui-coord
# ``crates/coord/src/project_state.rs``), and one that runs out degrades only
# its own block to ``could_not_read`` while the door still answers 200 (coord's
# doc: the door "must not become the allocation-budget door that times out as
# a whole"). The longest chain is ``on_track``: the initiative and the
# dependency frontier run concurrently, and THEN the work-unit classification
# runs as a second sub-read, so it can take 2 x 10s = 20s. The other blocks run
# concurrently with it, each under the same 10s (the degradations train-health
# fan-out shares a 9s deadline inside its own sub-read). 25s is those 20s plus
# 5s for coord's assembly and the transport. At ``_COORD_TIMEOUT`` every answer
# between 5s and coord's budget was a 504 here, and the page rendered EVERY
# block as unknown instead of the one block coord had degraded. Connect stays
# short: an unreachable coord should still fail fast.
#
# COST: this route resolves its tenant with ``get_tenant_id``, which holds no
# backend DB session across the coord call, so a slow answer costs coord's
# time and no pooled connection. Neither reader multiplies it:
# ``/admin/coord/home`` polls single-flight every 60s with no retries, and the
# ``/overview`` progress panel's one-shot read never retries a 504.
_COORD_PROJECT_STATE_TIMEOUT = httpx.Timeout(25.0, connect=5.0)

# Phase T2b — the legacy ``X-Qontinui-Tenant-Id`` email-bridge header is no
# longer sent to coord. Coord resolves the operator/tenant from the
# forwarded Cognito bearer (``resolve_operator_optional`` middleware,
# enforced in ``qontinui-coord/src/tenant_scope.rs``). ``_tenant_headers``
# now forwards only ``Authorization: Bearer``.

logger = structlog.get_logger(__name__)
router = APIRouter()

# The transport failures the coord proxy helpers raise THEMSELVES (not coord's
# body). Callers that scrub coord's own 5xx text (``fleet_targets``) match on
# these to keep web's own, safe messages, so ``_proxy_coord_post`` and
# ``_proxy_coord_delete`` raise exactly these constants.
COORD_UNREACHABLE_DETAIL = "coord is not reachable"
COORD_TIMEOUT_DETAIL = "timeout waiting for coord"


# ---- Tenant resolution dependency ---------------------------------------
#
# Every dashboard endpoint that proxies to coord depends on this. It
# replaces the old ``require_admin`` posture — instead of "must be a
# superuser," the new rule is "any authenticated user, scoped to their
# resolved tenant." The dependency resolves the user → operator →
# tenant_id chain and returns the UUID. As of Phase T2b the tenant_id is
# NOT forwarded as a header; coord resolves it from the forwarded Cognito
# bearer instead (the UUID is still used by web-side authz / query params).
#
# The operator-management surfaces (``/admin/coord/operators/*``,
# ``/admin/coord/audit/*``) — when they land — will stay
# `require_role("admin")`-gated, not this dependency. They live in a
# different file and aren't part of the operations dashboard.


# Phase T2b — the caller's raw Cognito token, captured per-request by
# ``get_tenant_id`` and forwarded to coord by ``_tenant_headers`` so coord
# authorizes on the token's operator identity (its ``sub``) and resolves the
# tenant from it. The legacy ``X-Qontinui-Tenant-Id`` email-bridge header is
# no longer sent (removed in T2b once token-forwarding went live in T3).
# ContextVar is task-local, so each request sees only its own token (no
# cross-request leakage).
_caller_bearer: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "coord_caller_bearer", default=None
)

# The dashboard tenant-switcher selection. qontinui-web forwards the
# operator's chosen tenant to coord as ``X-Qontinui-Active-Tenant``; coord
# re-scopes the operator's context to it ONLY IF the operator holds a role
# in that tenant (validated coord-side — see qontinui-coord
# ``auth::apply_active_tenant_override``). Absent/invalid/non-member → coord
# keeps the operator's home tenant. Captured per-request alongside the
# bearer and forwarded by ``_tenant_headers``.
ACTIVE_TENANT_HEADER = "X-Qontinui-Active-Tenant"

_caller_active_tenant: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "coord_caller_active_tenant", default=None
)


def _extract_caller_token(request: Request) -> str | None:
    """Pull the caller's bearer token from the ``access_token`` cookie or
    the ``Authorization`` header — the same two sources the backend's own
    ``CookieOrBearerScheme`` reads. A Cognito-authenticated session carries
    a Cognito token here; a legacy local-login session carries a local JWT
    (which coord's verifier rejects and falls back to the header for, until
    Phase T3 removes local login)."""
    cookie = request.cookies.get("access_token")
    if cookie:
        return cookie
    auth = request.headers.get("Authorization")
    if auth and auth.lower().startswith("bearer "):
        token = auth[7:].strip()
        if token:
            return token
    return None


def forwarded_identity_digest() -> str | None:
    """A digest of exactly what :func:`_tenant_headers` would send coord.

    The key for caching a coord answer in this process: coord decides what a
    caller may see from these headers alone (the bearer, plus the operator's
    active-tenant selection), so two requests share an answer only when coord
    could not have told them apart. ``None`` when no bearer was captured —
    there is then no identity to key on, and nothing may be cached.

    A digest rather than the headers, so no credential sits in a cache key.
    """
    headers = _tenant_headers(None)
    if "Authorization" not in headers:
        return None
    material = "\n".join(f"{name}:{headers[name]}" for name in sorted(headers))
    return hashlib.sha256(material.encode()).hexdigest()


def capture_caller_bearer(request: Request) -> None:
    """Capture the caller's bearer + tenant-switcher selection for coord.

    THE side effect the coord proxies depend on: ``_tenant_headers`` reads
    both ContextVars, and a request that never runs this forwards coord a
    header dict with no ``Authorization`` at all — so every
    ``forward_bearer=True`` read answers 401 no matter which door it targets.

    It is deliberately separate from :func:`get_tenant_id`. That dependency
    *also* resolves the operator's identity over HTTP, which a caller holding
    a coord DEVICE JWT can never do — coord's ``/admin/coord/me`` is an
    operator door. Such a caller still needs the capture, so it has to be
    reachable without paying for a resolution that is structurally certain to
    fail (``plan_library._soft_tenant_id``). Sharing one implementation is
    also what keeps the ordering invariant below from drifting between the
    dependencies that need it.
    """
    _caller_bearer.set(_extract_caller_token(request))
    _caller_active_tenant.set(request.headers.get(ACTIVE_TENANT_HEADER))


async def get_tenant_id(
    request: Request,
) -> UUID:
    """Dependency: resolve the caller's EFFECTIVE coord tenant_id (UUID).

    The effective tenant is the Project-selector choice when the request
    carries ``X-Qontinui-Active-Tenant`` naming a tenant the operator is a
    member of, and the operator's home tenant otherwise (no header, a
    malformed one, or a non-member selection — coord never widens access and
    never 403s the override). It is NOT always "home": ``get_coord_identity``
    forwards the header to coord's ``GET /admin/coord/me``, whose
    ``home_tenant_id`` field is ``ctx.tenant_id`` of the POST-override
    ``OperatorContext`` (qontinui-coord ``routes_phase3.rs::get_me``, after
    ``auth::apply_active_tenant_override``). Reading this value as "home" is
    how whole families went unscoped: the frontend attaches the header only to
    ``ACTIVE_TENANT_URL_PREFIXES`` (``frontend/src/services/http-client.ts``),
    so a new route depending on this must be covered there —
    ``tests/test_active_tenant_prefix_drift_guard.py`` fails until it is.

    Identity is sourced from coord's ``GET /admin/coord/me`` over the HTTP
    boundary (no cross-schema read). Coord 403s an operator that isn't a
    linked tenant member, surfaced here as 403 ``tenant_not_resolved`` —
    the same fail-closed gate the old ``coord_operator_resolver`` provided.

    Side effect (Phase T2): captures the caller's bearer token into a
    request-scoped ContextVar so ``_tenant_headers`` can forward it to
    coord for token-based authorization.

    Ordering invariant (Phase 2): the bearer capture runs BEFORE — and
    independent of — identity resolution, so the forwarded bearer survives
    even if resolution raises. Coord authorizes on the bearer, not on the
    web-returned tenant (``_tenant_headers`` no longer puts the tenant on
    the wire), so this capture must never be coupled to the resolver
    outcome.

    The returned UUID is retained for call-site compatibility (handlers
    still pass it to ``_proxy_coord_get(..., tenant_id=...)`` to trigger
    bearer forwarding) but no longer goes on the wire.
    """
    capture_caller_bearer(request)
    identity = await get_coord_identity(request)
    if identity.home_tenant_id is None:
        raise HTTPException(status_code=403, detail="tenant_not_resolved")
    return identity.home_tenant_id


async def require_coord_tenant_admin(
    request: Request,
    current_user: UserModel = Depends(get_current_active_user_async),
) -> UUID:
    """Resolve the caller's EFFECTIVE coord tenant AND require admin on it.

    Returns the same effective tenant_id as :func:`get_tenant_id` (coord's
    ``/me`` ``home_tenant_id`` is post-override). Raises 403
    ``not_coord_tenant_admin`` when the operator holds no admin role in that
    tenant (per-tenant roles, below) and is not a qontinui superuser.

    Web-side gate posture (plan Phase 1 #4): the ``is_admin`` flag from
    coord is the source; the web-side gate is kept so the proxied
    settings-write route is not silently opened. Coord-side enforcement on
    the write route is a noted follow-up, not this PR.
    """
    active = request.headers.get(ACTIVE_TENANT_HEADER)
    capture_caller_bearer(request)
    identity = await get_coord_identity(request)
    if identity.home_tenant_id is None:
        raise HTTPException(status_code=403, detail="tenant_not_resolved")
    # Admin is checked IN THE EFFECTIVE TENANT — the active selection when the
    # operator is a member of it, otherwise the home tenant — using the
    # PER-TENANT roles from `identity.tenants`, NOT a union across every tenant.
    # An operator who is Administrator of tenant A but only Developer of tenant
    # B is correctly denied admin writes after switching to B. (`is_admin`
    # remains a union and would wrongly pass.) This resolves web-side and does
    # not depend on coord re-scoping the top-level `roles`; coord re-validates
    # the override server-side too (defense-in-depth). qontinui superusers
    # (staff) keep full access.
    effective_roles = _effective_tenant_roles(identity, active)
    is_active_tenant_admin = "admin" in effective_roles
    if not is_active_tenant_admin and not current_user.is_superuser:
        raise HTTPException(status_code=403, detail="not_coord_tenant_admin")
    return identity.home_tenant_id


def _effective_tenant_roles(
    identity: CoordIdentity, active_tenant: str | None
) -> tuple[str, ...]:
    """Roles the operator holds in the EFFECTIVE tenant.

    The effective tenant is the active-switcher selection when the operator is
    a member of it, otherwise the home tenant. Returns that tenant's per-tenant
    ``roles`` from ``identity.tenants`` — never a union across all tenants. The
    selection header carries the tenant id (matched against ``tenant_id``); a
    slug is also accepted defensively. Falls back to the top-level
    ``identity.roles`` only when the membership list lacks the effective tenant
    (coord normally always includes home)."""
    selection = (active_tenant or "").strip()
    if selection:
        for t in identity.tenants:
            if str(t.tenant_id) == selection or t.slug == selection:
                return t.roles
    # No selection, or the selection is not a tenant the operator belongs to
    # → fall back to the home tenant's per-tenant roles.
    if identity.home_tenant_id is not None:
        for t in identity.tenants:
            if t.tenant_id == identity.home_tenant_id:
                return t.roles
    return identity.roles


def _selected_member_tenant_id(
    identity: CoordIdentity, active_tenant: str | None
) -> UUID | None:
    """The tenant ``active_tenant`` names, when the operator is a member of it
    (matched against ``identity.tenants`` by id, or slug defensively)."""
    selection = (active_tenant or "").strip()
    if selection:
        for t in identity.tenants:
            if str(t.tenant_id) == selection or t.slug == selection:
                return t.tenant_id
    return None


def _effective_tenant_id(
    identity: CoordIdentity, active_tenant: str | None
) -> UUID | None:
    """The operator's EFFECTIVE tenant id: the active-switcher selection when
    the operator is a member of it, else the home tenant.

    The WS bridges use this: a browser ``WebSocket`` cannot send the
    ``X-Qontinui-Active-Tenant`` header, so the selection rides a query
    param and is membership-validated here — mirroring coord's
    ``auth::apply_active_tenant_override`` (non-member selection degrades
    to home, never widens)."""
    return _selected_member_tenant_id(identity, active_tenant) or (
        identity.home_tenant_id
    )


async def require_coord_tenant_admin_target(
    request: Request,
    home_tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> UUID:
    """The tenant a tenant-admin write LANDS IN — the EFFECTIVE tenant.

    :func:`require_coord_tenant_admin` checks admin in the effective tenant
    (the switcher selection when the operator is a member of it, else home)
    and returns whatever coord's ``/me`` reports as ``home_tenant_id`` —
    post-override, so the effective tenant too. This dependency resolves the
    effective tenant explicitly, web-side, from the same membership list the
    admin check used, so the tenant a body NAMES never rests on that coord
    behaviour. Were the two to diverge, a pass-through proxy would not care:
    nothing names a tenant, and coord re-scopes the operator on the
    forwarded ``X-Qontinui-Active-Tenant`` header. For a route that NAMES the
    target tenant in a body it writes, it is not — an operator viewing tenant
    B would be admin-checked in B and then written into A, which is either a
    silent grant in the wrong tenant (when they are admin of both) or a coord
    ``not_admin_in_target_tenant`` 403 about a tenant they never chose.

    Adds no coord round-trip: ``get_coord_identity`` memoizes the parsed
    ``/admin/coord/me`` payload on ``request.state``, and the gate above has
    already paid for it.
    """
    identity = await get_coord_identity(request)
    effective = _effective_tenant_id(
        identity, request.headers.get(ACTIVE_TENANT_HEADER)
    )
    return effective if effective is not None else home_tenant_id


def _tenant_headers(tenant_id: UUID | None) -> dict[str, str]:
    """Build the request-headers dict forwarded to coord.

    Phase T2b — forwards ONLY the caller's Cognito bearer
    (``Authorization: Bearer <token>``) when present. After T3 every caller
    presents a Cognito token and coord resolves the operator/tenant from it
    (the ``resolve_operator_optional`` middleware), so the legacy
    ``X-Qontinui-Tenant-Id`` email-bridge header is no longer sent. The
    ``tenant_id`` arg is retained for call-site compatibility (callers still
    resolve + pass it) but no longer goes on the wire — so ``None`` is
    accepted (the ``forward_bearer`` path forwards the bearer without a
    resolved tenant).
    """
    headers: dict[str, str] = {}
    token = _caller_bearer.get()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    # Forward the dashboard tenant-switcher selection so coord re-scopes the
    # operator's context to the chosen tenant (membership-validated coord-side).
    active = _caller_active_tenant.get()
    if active:
        headers[ACTIVE_TENANT_HEADER] = active
    return headers


# ---- Cross-machine beacon (unauth, LAN-only — kept verbatim) -------------


@router.post("/heartbeat", response_model=RegisteredRunner)
async def runner_heartbeat(heartbeat: RunnerHeartbeat) -> RegisteredRunner:
    """Receive heartbeat from a runner (cross-machine beacon)."""
    registry = get_fleet_registry()
    runner = await registry.register_heartbeat(heartbeat)
    logger.debug(
        "runner_heartbeat",
        runner_id=runner.id,
        tasks=runner.running_task_count,
    )
    return runner


@router.post("/claude-sessions")
async def report_claude_sessions(report: ClaudeSessionReport) -> dict:
    """Receive Claude Code session report from a machine."""
    registry = get_fleet_registry()
    await registry.report_claude_sessions(report)
    return {
        "status": "ok",
        "hostname": report.hostname,
        "session_count": len(report.sessions),
    }


# ---- Operations dashboard endpoints (auth, user-scoped) ------------------


#: The fleet-row keys for a runner whose UI-thread liveness is not known.
_UI_THREAD_UNKNOWN: dict[str, Any] = {
    "uiThread": None,
    "uiThreadSource": None,
    "uiThreadObservedAt": None,
}


def _beacon_recent_crash_wire(beacon: RegisteredRunner) -> dict[str, Any] | None:
    """The ``recentCrash`` wire value for a beacon-only fleet row.

    The beacon carries the runner's snake_case ``HeartbeatRecentCrash``; it is
    read through the same ``_recent_crash_from`` a paired row's
    ``coord.devices.recent_crash`` uses, so both rows render one shape.
    ``None`` means the runner reported no fresh dump, or predates the field.
    """
    if beacon.recent_crash is None:
        return None
    crash = _recent_crash_from(beacon.recent_crash.model_dump())
    return None if crash is None else crash.model_dump(mode="json")


def _ui_thread_wire(beacon: RegisteredRunner) -> dict[str, Any]:
    """The fleet-row keys for the UI-thread block an in-memory beacon carries.

    A beacon with no block (a runner predating it) yields the UNKNOWN keys.
    """
    if beacon.ui_thread is None:
        return dict(_UI_THREAD_UNKNOWN)
    return {
        "uiThread": beacon.ui_thread.model_dump(mode="json"),
        "uiThreadSource": "beacon_unauthenticated",
        "uiThreadObservedAt": beacon.last_heartbeat.isoformat(),
    }


@router.get("/fleet")
async def get_fleet_status(
    *,
    db: AsyncSession = Depends(get_async_db),
    current_user: UserModel = Depends(get_current_active_user_async),
) -> dict[str, Any]:
    """Return the user's fleet (runners + cross-machine Claude sessions).

    Response shape:
        ``{ "runners": list[Runner], "claude_sessions": dict[hostname, list[ClaudeSession]],
        "total_runners": int, "total_healthy": int, "total_running_tasks": int,
        "total_claude_sessions": int }``

    The ``runners`` list uses the canonical wire shape (with
    ``derived_status``, ``ws_connected``, ...). The ``claude_sessions``
    section comes from the in-memory cross-machine fleet registry.

    The ``total_*`` aggregates feed the FleetOverview stat row
    (``frontend/src/components/operations/FleetOverview.tsx`` reads
    ``total_runners`` / ``total_healthy`` / ``total_running_tasks``):

    * ``total_runners`` — every **workstation** in the merged list (DB-paired
      + heartbeat-only beacons). Self-hosted CI runners are excluded; they
      are counted by ``total_ci_runners`` instead.
    * ``total_healthy`` — merged-list entries whose ``derivedStatus`` is
      ``"healthy"`` (same staleness-gated derivation the list itself uses).
    * ``total_ci_runners`` — self-hosted CI runners, categorised by
      :attr:`app.models.device.Device.is_ci_runner`. These are live
      infrastructure (registered by coord's ``ci_runner_registrar``), not
      clutter and not workstations.
    * ``total_running_tasks`` — heartbeat-reported running-task counts from
      the beacon registry (no live fan-out to runners on this poll path;
      ``GET /fleet/tasks`` remains the live-fetch surface).
    """
    all_devices = await runner_crud.list_runners(db, current_user.id)

    # CI-runner categorisation. Self-hosted GitHub Actions runners are live
    # infrastructure, not workstations — they are registered programmatically
    # by coord's ``ci_runner_registrar`` and never paired to a human. Splitting
    # them out here is what keeps them from inflating the workstation counts
    # (``total_runners`` / ``total_healthy``) that the FleetOverview stat row
    # renders. ``Device.is_ci_runner`` is the single definition of the
    # predicate — do not re-derive it inline.
    runners = [d for d in all_devices if not d.is_ci_runner]
    ci_devices = [d for d in all_devices if d.is_ci_runner]

    wire_runners = [
        w.model_dump(mode="json") for w in await devices_to_wire(db, runners)
    ]

    registry = get_fleet_registry()
    fleet_status = await registry.get_fleet_status()

    # Merge heartbeat-only runners (not yet paired/registered in the DB)
    # so they appear on the Operations page alongside paired devices.
    #
    # SCOPING GUARD (cross-tenant leak fix): the fleet registry is a single
    # process-global dict and the POST /heartbeat beacon endpoint is
    # unauthenticated, so a beacon carries NO owner/tenant identity. Without a
    # guard, every authenticated caller saw — and had ``current_user.id``
    # stamped onto — every *other* tenant's beaconing runner. Restrict the
    # merge to beacons whose hostname matches a device this caller already
    # owns: a runner beaconing from a machine the caller has no paired device
    # on is not theirs to see. This is a hostname-match heuristic; the durable
    # fix is to stamp an authenticated owner on the heartbeat itself and scope
    # the registry by it (see follow-up bug note).
    # Ownership guard spans ALL the caller's devices, CI runners included: the
    # categorisation above decides how a device is *presented*, never whether
    # the caller owns the host. Narrowing this to workstations would stop a
    # beacon on a CI-runner host from resolving as the caller's own.
    db_keys = {((r.hostname or "").lower(), r.port) for r in all_devices}
    owned_hostnames = {r.hostname.lower() for r in all_devices if r.hostname}

    # Native UI-thread liveness (plan
    # ``2026-09-09-the-runner-ui-thread-liveness-block-is-emitted-to-three-sinks-and-read-by-none``).
    # The block rides the beacon heartbeat, but a PAIRED runner's row above is
    # built from its ``coord.devices`` row and the beacon for it is skipped by
    # the ``db_keys`` check below — so without this overlay the fleet view
    # would carry ``ui_thread`` only for unpaired beacons, i.e. almost never.
    #
    # Every row carries three keys:
    #   * ``uiThread`` — the block, or ``None`` = UNKNOWN, never "not wedged";
    #   * ``uiThreadSource`` — where it came from. ``"beacon_unauthenticated"``
    #     is the in-memory registry fed by the UNAUTHENTICATED
    #     ``POST /heartbeat``, keyed only by ``(hostname, port)``: any host that
    #     can reach that route can write it, and two tenants whose runners share
    #     a hostname and port overwrite each other. A consumer must weigh it
    #     accordingly — it is a diagnostic hint, not a device-attested fact;
    #   * ``uiThreadObservedAt`` — when that reading was taken, because a paired
    #     row's own ``lastHeartbeat`` describes the device, not the beacon.
    #
    # A paired row takes the beacon's block only while that beacon is healthy
    # (heartbeated within 90 s): an aged reading beside a fresh device
    # heartbeat would read as current. Beacon-only rows keep their last-known
    # block, because there the row's own ``derivedStatus: "stale"`` and
    # ``lastHeartbeat`` already describe its age. Hostnames match
    # case-insensitively, like ``owned_hostnames`` below.
    # Registry keys are case-sensitive, so two case variants of one host can
    # both be present; the most recently heard one wins.
    beacon_by_key: dict[tuple[str, int], RegisteredRunner] = {}
    for b in fleet_status.runners:
        key = ((b.hostname or "").lower(), b.port)
        seen = beacon_by_key.get(key)
        if seen is None or b.last_heartbeat > seen.last_heartbeat:
            beacon_by_key[key] = b
    for wire in wire_runners:
        beacon = beacon_by_key.get(
            (str(wire.get("hostname") or "").lower(), wire.get("port") or 0)
        )
        if beacon is not None and beacon.is_healthy:
            wire.update(_ui_thread_wire(beacon))
        else:
            wire.update(_UI_THREAD_UNKNOWN)
    for beacon in fleet_status.runners:
        if ((beacon.hostname or "").lower(), beacon.port) in db_keys:
            continue
        if not beacon.hostname or beacon.hostname.lower() not in owned_hostnames:
            # Beacon from a host this caller owns no device on → not theirs.
            continue
        wire_runners.append(
            {
                "id": beacon.id,
                "userId": str(current_user.id),
                "name": beacon.instance_name or "primary",
                "hostname": beacon.hostname,
                "ipAddress": beacon.ip,
                # None = runner predates the field (assume reachable);
                # False = the advertised LAN ip is loopback-bound/dead.
                "lanReachable": beacon.lan_reachable,
                "port": beacon.port,
                "os": beacon.os,
                "osVersion": beacon.os_version,
                "capabilities": [],
                "derivedStatus": "healthy" if beacon.is_healthy else "stale",
                "lastHeartbeat": beacon.last_heartbeat.isoformat(),
                "wsConnected": False,
                "uiError": None,
                # The beacon's own crash report: a beacon-only runner has no
                # coord.devices row to carry one, so this is the only place
                # its crash dump (and the crashed process's pid) is visible.
                "recentCrash": _beacon_recent_crash_wire(beacon),
                # Last-reported native UI-thread liveness; None = UNKNOWN.
                **_ui_thread_wire(beacon),
                "createdAt": beacon.last_heartbeat.isoformat(),
                # A heartbeat-only beacon has no device WebSocket, so no
                # instance is connected through this backend — an honest
                # empty list, and the key the Runner wire type requires.
                "instances": [],
            }
        )

    # Build per-hostname CI runner display info (Phase 4c self-hosted CI
    # runners).
    #
    # NOTE this is deliberately a WIDER predicate than the categorisation
    # above, because it answers a different question. ``is_ci_runner`` decides
    # "is this row infrastructure or a workstation" — which list it belongs in.
    # This map decides "does this host have CI capability worth showing" — the
    # per-machine CI badge. A workstation that ALSO hosts a CI runner is still
    # a workstation (so it stays in ``runners``), but it should keep its badge,
    # which is why the two predicates must not be collapsed into one.
    #
    # It keys on ``ci_runner_labels`` rather than the retired
    # ``ci_runner_status is not None``: the status column is nullable *with*
    # ``DEFAULT 'offline'``, so it can be non-NULL on a device that has no CI
    # runner at all. Labels only exist if GitHub registered one.
    ci_runners: dict[str, dict[str, Any]] = {}
    for device in all_devices:
        if device.ci_runner_labels is not None and device.hostname:
            ci_runners[device.hostname] = {
                "status": device.ci_runner_status,
                "labels": list(device.ci_runner_labels or []),
                "lastJobAt": (
                    device.ci_runner_last_job_at.isoformat()
                    if device.ci_runner_last_job_at
                    else None
                ),
            }

    # Same cross-tenant guard as the runner merge above: claude-session reports
    # and the task/session totals come from the global registry keyed by
    # hostname, so restrict them to hostnames this caller owns a device on.
    # Otherwise the counts — and the session prompts/ids — leak across tenants.
    owned_claude_sessions = {
        hostname: [s.model_dump(mode="json") for s in sessions]
        for hostname, sessions in fleet_status.claude_sessions.items()
        if hostname and hostname.lower() in owned_hostnames
    }
    owned_running_tasks = sum(
        beacon.running_task_count
        for beacon in fleet_status.runners
        if beacon.hostname and beacon.hostname.lower() in owned_hostnames
    )

    # Per-user friendly machine display names (hostname -> name). Folded
    # into the fleet read so the frontend can render names without a
    # second round-trip; `{}` when the user has saved none.
    name_rows = await db.execute(
        select(MachineDisplayName.hostname, MachineDisplayName.name).where(
            MachineDisplayName.user_id == current_user.id
        )
    )
    machine_display_names: dict[str, str] = dict(name_rows.tuples().all())

    result: dict[str, Any] = {
        "runners": wire_runners,
        "claude_sessions": owned_claude_sessions,
        "total_runners": len(wire_runners),
        "total_healthy": sum(
            1 for r in wire_runners if r.get("derivedStatus") == "healthy"
        ),
        "total_running_tasks": owned_running_tasks,
        "total_claude_sessions": sum(len(s) for s in owned_claude_sessions.values()),
        # CI infrastructure is counted separately from workstations — the
        # total_runners/total_healthy pair above now describes workstations
        # only, which is the point of the categorisation.
        "total_ci_runners": len(ci_devices),
        "machine_display_names": machine_display_names,
    }

    if ci_runners:
        result["ci_runners"] = ci_runners

    return result


# Max length for a user-assigned machine display name. Trimmed names
# longer than this are rejected (the frontend should mirror this limit).
_MACHINE_NAME_MAX_LEN = 100


class MachineRenameRequest(BaseModel):
    """Body for ``PATCH /fleet/machines/{hostname}``.

    ``name`` is the desired friendly display name. A non-empty (after
    trim) string upserts the name; an empty/whitespace-only string or
    ``null`` clears it (reverting the machine to its raw hostname).
    """

    name: str | None = None


@router.patch("/fleet/machines/{hostname}")
async def rename_machine(
    hostname: str,
    body: MachineRenameRequest,
    *,
    db: AsyncSession = Depends(get_async_db),
    current_user: UserModel = Depends(get_current_active_user_async),
) -> dict[str, Any]:
    """Set or clear the current user's friendly display name for a machine.

    * Non-empty ``name`` (after trim, max ``100`` chars): UPSERT the row
      for ``(current_user.id, hostname)``.
    * Empty/whitespace-only ``name`` or ``null``: DELETE the row (clearing
      reverts the machine to showing its raw hostname).

    The ``hostname`` need NOT exist in the fleet (a user may rename a
    machine that's briefly offline) — the name is stored regardless.

    Response: ``{ "hostname": <hostname>, "name": <name> | null }`` (``name``
    is ``null`` after a clear).
    """
    name = (body.name or "").strip()

    if not name:
        await db.execute(
            delete(MachineDisplayName).where(
                MachineDisplayName.user_id == current_user.id,
                MachineDisplayName.hostname == hostname,
            )
        )
        await db.commit()
        return {"hostname": hostname, "name": None}

    if len(name) > _MACHINE_NAME_MAX_LEN:
        raise HTTPException(
            status_code=422,
            detail=f"name must be at most {_MACHINE_NAME_MAX_LEN} characters",
        )

    stmt = (
        pg_insert(MachineDisplayName)
        .values(user_id=current_user.id, hostname=hostname, name=name)
        .on_conflict_do_update(
            index_elements=[
                MachineDisplayName.user_id,
                MachineDisplayName.hostname,
            ],
            set_={"name": name, "updated_at": datetime.now(UTC)},
        )
    )
    await db.execute(stmt)
    await db.commit()
    return {"hostname": hostname, "name": name}


@router.get("/fleet/tasks", response_model=AggregatedTaskRuns)
async def get_all_tasks(
    *,
    db: AsyncSession = Depends(get_async_db),
    current_user: UserModel = Depends(get_current_active_user_async),
) -> AggregatedTaskRuns:
    """Get all running tasks across all runners (cross-machine beacon).

    Scoped to the caller's own devices: the fleet registry is process-global
    and the beacon path is unauthenticated, so only runners on a hostname the
    caller owns a device on are dialled — the same cross-tenant guard applied
    by ``GET /fleet``. Without it, every caller saw every tenant's running-task
    prompts and ids. A beacon naming this backend's own host is dialled for a
    platform admin only.
    """
    runners = await runner_crud.list_runners(db, current_user.id)
    owned_hostnames = {r.hostname.lower() for r in runners if r.hostname}
    registry = get_fleet_registry()
    found = await registry.get_all_running_tasks(
        hostnames=owned_hostnames, may_reach_co_located=current_user.is_superuser
    )
    return AggregatedTaskRuns(
        task_runs=[RunnerTaskRun(**t) for t in found.tasks],
        total=len(found.tasks),
        withheld_co_located=found.withheld_co_located,
    )


async def _caller_owns_runner_host(
    db: AsyncSession, user_id: Any, runner_id: str
) -> bool:
    """Whether the caller owns a device on the host encoded in ``runner_id``.

    Beacon runner ids are ``hostname:port`` and the fleet registry is a single
    process-global, unauthenticated store. The per-runner proxy/remove
    endpoints below must therefore verify the caller owns the target host
    before acting on it — otherwise any authenticated user could read another
    tenant's task output/workflow-state or delete their runner (cross-tenant
    IDOR). Returns False when the caller owns no device on that hostname.
    """
    host = runner_id.rsplit(":", 1)[0].lower()
    runners = await runner_crud.list_runners(db, user_id)
    return any((r.hostname or "").lower() == host for r in runners)


#: Why a per-runner proxy refused a caller who is not a platform admin. Owning a
#: device on the hostname proves nothing about the address: the beacon takes no
#: credential, so a loopback address reaches whichever runner listens here with
#: full local trust, the runner ``device_bridge_ws.runner_proxy`` keeps for
#: platform admins. Binding a beacon to a proven device is the lasting fix (coord
#: finding ``e66c681f-ee4a-4056-aaa7-0212814aafcc``); this holds until then.
_CO_LOCATED_BEACON_ADMIN_ONLY = (
    "this runner's beacon names this server's own address, and tasks at that "
    "address are limited to platform administrators"
)


async def _proxy_beacon_runner(
    current_user: UserModel,
    runner_id: str,
    path: str,
    params: dict[str, Any] | None = None,
) -> Any:
    """GET ``path`` from a beacon's address, as ``current_user`` may."""
    try:
        return await get_fleet_registry().proxy_runner_request(
            runner_id, path, params, may_reach_co_located=current_user.is_superuser
        )
    except CoLocatedRunnerRefused as exc:
        raise refusal_error(
            403,
            RefusalCode.permission_denied,
            NextActionKind.none_terminal,
            _CO_LOCATED_BEACON_ADMIN_ONLY,
            discriminator="co_located_beacon_admin_only",
        ) from exc


#: A runner task-run id, as the two per-runner proxies below take it.
#:
#: The id is spliced into the path those proxies GET from the runner
#: (``/task-runs/{id}/output``), and httpx resolves ``.`` and ``..`` segments
#: and honours a ``?`` or ``#`` it finds in that path. A free string therefore
#: let the caller choose ANY runner GET: ``../../apps#`` sent ``GET /apps`` (the
#: app registry, every build and start command included) to whatever address
#: the unauthenticated beacon registry holds for a host the caller owns a
#: device on. The runner mints its ids as UUIDs or as ``-``-joined composites
#: of words, UUIDs, timestamps, numbers and workflow ids, and it gives every
#: saved workflow a UUID (``trigger-<workflow>-<ms>-<u8>``,
#: ``<id>-replay-<uuid>``), so letters, digits, ``-`` and ``_`` are the
#: characters a minted id carries. Anything else is a 422 naming this rule,
#: before the runner is contacted. The length bound is a bound, not a format.
#: The longest bases the runner mints are 67 characters
#: (``trigger-<uuid>-<ms>-<u8>`` and ``unified-workflow-<uuid>-<ms>``), and a
#: replay appends ``-replay-<uuid>`` (44 more), so a replay of a replay of one
#: is 155 characters. Four levels (243) fit; five (287) do not.
_TaskRunIdQuery = Annotated[
    str,
    Query(
        max_length=256,
        pattern=r"^[A-Za-z0-9_-]+$",
        description="A runner task-run id: letters, digits, '-' and '_' only.",
    ),
]


@router.get("/fleet/runners/{runner_id}/output")
async def get_runner_task_output(
    runner_id: str,
    task_run_id: _TaskRunIdQuery,
    tail_chars: int = Query(default=5000),
    db: AsyncSession = Depends(get_async_db),
    current_user: UserModel = Depends(get_current_active_user_async),
) -> dict:
    """Proxy to a specific runner to get task output."""
    if not await _caller_owns_runner_host(db, current_user.id, runner_id):
        raise HTTPException(
            status_code=404, detail=f"Runner {runner_id} not found or unreachable"
        )
    result = await _proxy_beacon_runner(
        current_user,
        runner_id,
        f"/task-runs/{task_run_id}/output",
        params={"tail_chars": tail_chars},
    )
    if result is None:
        raise HTTPException(
            status_code=404,
            detail=f"Runner {runner_id} not found or unreachable",
        )
    return dict(result)


@router.get("/fleet/runners/{runner_id}/workflow-state")
async def get_runner_workflow_state(
    runner_id: str,
    task_run_id: _TaskRunIdQuery,
    db: AsyncSession = Depends(get_async_db),
    current_user: UserModel = Depends(get_current_active_user_async),
) -> dict:
    """Proxy to a specific runner to get workflow state."""
    if not await _caller_owns_runner_host(db, current_user.id, runner_id):
        raise HTTPException(
            status_code=404, detail=f"Runner {runner_id} not found or unreachable"
        )
    result = await _proxy_beacon_runner(
        current_user,
        runner_id,
        f"/task-runs/{task_run_id}/workflow-state",
    )
    if result is None:
        raise HTTPException(
            status_code=404,
            detail=f"Runner {runner_id} not found or unreachable",
        )
    return dict(result)


@router.delete("/fleet/runners/{runner_id}")
async def remove_runner(
    runner_id: str,
    db: AsyncSession = Depends(get_async_db),
    current_user: UserModel = Depends(get_current_active_user_async),
) -> dict:
    """Manually remove a runner from the cross-machine beacon registry."""
    if not await _caller_owns_runner_host(db, current_user.id, runner_id):
        raise HTTPException(status_code=404, detail=f"Runner {runner_id} not found")
    registry = get_fleet_registry()
    removed = await registry.remove_runner(runner_id)
    if not removed:
        raise HTTPException(
            status_code=404,
            detail=f"Runner {runner_id} not found",
        )
    return {"status": "removed", "runner_id": runner_id}


# ---- Coord merge-queue proxy (operations dashboard) ----------------------
#
# The Next.js frontend at `qontinui.io` renders the merge-train
# section on /operations.
# Coord lives at a different origin and has no CORS layer, so the
# browser can't reach coord directly. These endpoints proxy
# read-only merge state through the web backend, which already shares
# the user's auth context. No mutating coord routes are exposed —
# proposal creation / cancellation / land still go agent → coord
# directly, which is the right boundary.
#
# Per plans/2026-05-18-coordination-layer-demos.md §5.2.1.


class CoordTransportUnavailable(RefusalHTTPException):
    """The request to coord never completed — so its status is OURS, not coord's.

    :func:`_proxy_coord_get` invents a 502 for a connect error and a 504 for a
    timeout. Both are qontinui-web's own numbers; coord was never reached and
    gave no answer. A caller that reports a status to an operator must be able
    to tell those from a status coord genuinely returned, and every
    string-based way of telling is forgeable: ``_proxy_coord_get`` passes
    coord's ``resp.text`` straight through as the detail, so a coord 5xx whose
    body happens to read "coord is not reachable" is indistinguishable by
    detail alone. Chained ``__context__`` does not work either — a genuine
    coord error is raised OUTSIDE any ``except`` block, so its context is
    ``None`` and every genuine answer falls through to whatever the fallback
    is, making the fallback the only arm that ever runs.

    A subclass is unforgeable by a response body, survives a re-raise or a
    retry loop, and covers any future transport conversion that uses it
    without a second edit. It is transparent to every other caller of the
    proxies: it IS an ``HTTPException``, with the same status and detail.

    It is also a refusal (:class:`RefusalHTTPException`), built by
    :func:`_coord_unreachable` / :func:`_coord_timeout` like every other
    transport failure in this module.
    """


def _coord_unreachable(
    exc_type: type[RefusalHTTPException] = RefusalHTTPException,
) -> RefusalHTTPException:
    """The 502 for a connect error: coord never saw the request, so nothing
    changed and the same request later is safe."""
    return refusal_error(
        502,
        RefusalCode.upstream_unavailable,
        NextActionKind.retry_later,
        COORD_UNREACHABLE_DETAIL,
        discriminator="coord_unreachable",
        glossary_terms=[GlossaryTerm.coord],
        exc_type=exc_type,
    )


def _coord_timeout(
    exc_type: type[RefusalHTTPException] = RefusalHTTPException,
    *,
    write: bool,
) -> RefusalHTTPException:
    """The 504 for a timeout: coord may have acted.

    ``write`` decides what "retry later" means. A timed-out READ is safe to
    repeat. A timed-out WRITE may already have been applied, so a blind retry
    can apply it twice: its next action names the re-read that must come
    first, and its discriminator lets a reader refuse to render a bare Retry
    button for it.
    """
    return refusal_error(
        504,
        RefusalCode.upstream_timeout,
        NextActionKind.retry_later,
        # The detail is the same constant for a read and a write (callers
        # recognise web's own transport refusals by their class,
        # ``RefusalHTTPException``, not by this text). The write's re-read
        # lives in ``next_action.target``, which ``Refusal::render`` states since
        # qontinui-schemas#204 ("... but first check "<target>": the earlier
        # attempt may already have taken effect"), as does the web reader's
        # mirror of it (frontend ``lib/errors/refusal.ts``).
        COORD_TIMEOUT_DETAIL,
        discriminator="coord_write_timeout" if write else "coord_timeout",
        target=_REREAD_BEFORE_RETRY if write else None,
        glossary_terms=[GlossaryTerm.coord],
        exc_type=exc_type,
    )


#: The ``next_action.target`` of every refusal whose write may have landed.
#: On ``retry_later`` the target names WHAT to re-check before retrying
#: (qontinui-schemas#204), so ``Refusal::render`` reads: "Try again later, but
#: first check "whether the change was applied": the earlier attempt may
#: already have taken effect".
_REREAD_BEFORE_RETRY = "whether the change was applied"


def _coord_answer_lost(detail: str, *, not_json: bool) -> RefusalHTTPException:
    """The 504 for a write whose answer did not arrive intact. The change may
    have been applied; only a re-read can tell.

    Two causes, told apart by ``code``: a transport error after the request
    was sent is ``upstream_timeout`` (``answer_lost``); a 2xx whose body is
    not JSON is an answer this backend cannot classify, so ``unknown``
    (``answer_not_json``) rather than a timeout it was not.
    """
    return refusal_error(
        504,
        RefusalCode.unknown if not_json else RefusalCode.upstream_timeout,
        NextActionKind.retry_later,
        detail,
        discriminator="answer_not_json" if not_json else "answer_lost",
        target=_REREAD_BEFORE_RETRY,
        glossary_terms=[GlossaryTerm.coord],
    )


def _coord_answer_lost_in_transit(exc: httpx.HTTPError) -> RefusalHTTPException:
    """The 504 for a WRITE whose transport failed with something other than a
    connect error or a timeout (``ReadError``, ``RemoteProtocolError``, ...).
    Treated as after-send: coord may have received and committed it, so the
    outcome is unknown. For the rare failure before anything was sent
    (``LocalProtocolError``, ``UnsupportedProtocol``) this over-reports "may
    have been applied", which is the safe direction. Shared by
    ``_proxy_coord_write``, ``_proxy_coord_post`` and ``_proxy_coord_verbatim``
    so they cannot drift."""
    return _coord_answer_lost(
        f"coord's answer was lost in transit ({type(exc).__name__}); the "
        "outcome is unknown and the change may have been applied, so re-read "
        "the current state before retrying",
        not_json=False,
    )


async def _proxy_coord_get(
    path: str,
    *,
    params: dict[str, Any] | None = None,
    tenant_id: UUID | None = None,
    forward_bearer: bool = False,
    headers: dict[str, str] | None = None,
    timeout: httpx.Timeout | None = None,
    structured_errors: bool = False,
    client: httpx.AsyncClient | None = None,
) -> Any:
    """Proxy a GET request to coord and return the JSON body.

    ``params`` is forwarded as the query string when set — the merge
    queue endpoint takes none, but the claims dashboard endpoints
    (Phase 5 of plan 2026-05-18-agent-spawn-coordination.md) take
    ``kind``, ``prefix``, ``limit``, ``since`` filters.

    A **list** value expresses a REPEATED key: ``{"kind": ["a", "b"]}``
    goes on the wire as ``?kind=a&kind=b``. This is httpx's own encoding
    (``httpx.QueryParams`` treats a sequence value as repeated keys), so
    the dict is handed to ``client.get(params=...)`` verbatim — never
    pre-stringified, which would send the literal ``['a', 'b']``. The
    alerts proxy relies on this for its multi-select ``kind`` /
    ``severity`` filters.

    ``tenant_id`` — when set, the caller's Cognito bearer is forwarded
    (via :func:`_tenant_headers`) so coord can authenticate the operator
    and scope its SQL. Tenant-scoped dashboard endpoints pass their
    resolved tenant. Fleet-wide endpoints (``/merge/queue``,
    ``/pr-merge/prs``) ALSO pass it now — not to scope (they stay
    fleet-wide) but to forward the bearer so coord requires an
    authenticated operator.

    NOTE: this kwarg puts NOTHING on the wire itself (the legacy
    ``X-Qontinui-Tenant-Id`` header was retired in fleet-auth T2b) — it
    only triggers bearer-forwarding. An endpoint that needs coord to
    *assert* the tenant (the claims read paths,
    plan 2026-05-24-symbol-claim-tenant-scoping) must ALSO put
    ``tenant_id`` in ``params`` so it rides the query string.

    ``forward_bearer`` — forward the captured caller bearer EVEN WHEN
    ``tenant_id is None``. The bearer/tenant coupling exists only because
    historically every proxy resolved a tenant first (which also captured
    the bearer). A fleet-wide endpoint that must keep forwarding the
    operator bearer while tolerating coord-down identity resolution (so
    total outage degrades to a banner rather than 502ing in the
    dependency, ``/admin-dev/overview``) sets this True and passes its
    best-effort ``tenant_id`` (possibly ``None``). Default False preserves
    the prior behavior exactly: no bearer is forwarded unless a tenant was
    resolved.

    ``headers`` — extra request headers merged ON TOP of the bearer/tenant
    headers (extra keys win on collision). Used by the onboarding
    precondition proxy to forward ``X-Qontinui-User-Id`` so coord can
    compute the caller's ``paired_elsewhere`` device list (plan
    2026-07-02-multi-tenant-device-pairing-reconsideration Phase 1b).
    Default ``None`` puts nothing extra on the wire.

    ``timeout`` — override :data:`_COORD_TIMEOUT` for a read that is slow by
    construction (the open-PR listing, :data:`_COORD_PR_LIST_TIMEOUT`, the
    recently-merged rows, :data:`_COORD_MERGED_READ_TIMEOUT`, and the
    project-state door, :data:`_COORD_PROJECT_STATE_TIMEOUT`). Default ``None``
    keeps the 5s fail-fast for every other proxy: coord answering a small JSON
    read slower than that means something is wrong, and that is worth surfacing.

    ``structured_errors`` — when True, a coord ≥400 body that parses to a JSON
    OBJECT becomes the ``HTTPException.detail`` verbatim (via
    :func:`_coord_error_detail`) instead of ``resp.text``, so coord's typed
    refusal (``{"error": "repo_not_in_caller_tenant", "repo": …}``) reaches the
    browser as structured fields rather than an escaped string. Opt-in per
    route for the same reason as ``_proxy_coord_post``'s flag of the same name:
    a dict detail changes the production error envelope
    (``http_exception_handler`` splices it to the top level), which is a
    contract change for every caller that renders ``detail`` as a string.
    Default False keeps ``detail=resp.text`` exactly.

    ``client`` — an open client to send on, for a caller that makes MANY coord
    reads in one request. Default ``None`` opens and closes one per call, which
    costs a TLS context build (about 10 ms of event-loop CPU) plus a handshake
    each time. The caller owns the client's lifetime; the timeout is still this
    function's.
    """
    url = f"{settings.COORD_URL}{path}"
    request_headers: dict[str, str] | None
    if tenant_id is not None or forward_bearer:
        request_headers = _tenant_headers(tenant_id)
    else:
        request_headers = None
    if headers:
        request_headers = {**(request_headers or {}), **headers}
    effective_timeout = timeout or _COORD_TIMEOUT
    try:
        if client is not None:
            resp = await client.get(
                url, params=params, headers=request_headers, timeout=effective_timeout
            )
        else:
            async with httpx.AsyncClient(timeout=effective_timeout) as own_client:
                resp = await own_client.get(url, params=params, headers=request_headers)
    except httpx.ConnectError as exc:
        raise _coord_unreachable(CoordTransportUnavailable) from exc
    except httpx.TimeoutException as exc:
        raise _coord_timeout(CoordTransportUnavailable, write=False) from exc
    if resp.status_code >= 400:
        raise upstream_http_exception(
            resp,
            upstream="coord",
            detail=_coord_error_detail(resp) if structured_errors else resp.text,
        )
    return resp.json()


@router.get("/merge/queue")
async def get_merge_queue(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return the in-flight merge proposals from coord (fleet-wide).

    Forwards the operator bearer so coord can require an authenticated
    operator — retires the pilot-anonymous posture (operator decision
    2026-05-31). The endpoint stays fleet-wide; ``tenant_id`` is resolved
    only to trigger bearer-forwarding, not to scope the query."""
    return await _proxy_coord_get("/merge/queue", tenant_id=tenant_id)


@router.get("/merge/{proposal_id}")
async def get_merge_proposal(
    proposal_id: str,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return a single merge proposal's detail from coord (fleet-wide;
    bearer forwarded so coord requires an authenticated operator)."""
    return await _proxy_coord_get(f"/merge/{proposal_id}", tenant_id=tenant_id)


@router.get("/pr-merge/prs")
async def get_pr_merge_prs(
    include_merged: int = Query(
        default=0,
        ge=0,
        le=24 * 30,
        description="When >0, ask coord to ALSO return PRs merged within the "
        "last N hours (each carrying the merge stamp + per-PR deploy_state), "
        "not just open ones. 0 (default) preserves the open-PRs-only "
        "behavior. Backs the fleet pipeline's 'Merged' tab.",
    ),
    merged_count_hours: int = Query(
        default=0,
        ge=0,
        le=24 * 30,
        description="When >0, ask coord to add `merged_recent_count` (how many "
        "PRs landed in the last N hours) to the envelope. This is the CHEAP "
        "half of `include_merged`: a single count over the partial index "
        "`idx_repo_branches_merged_at`, with none of the per-PR deploy "
        "classification, so the fleet pipeline can label its 'Merged' tab "
        "without paying for the rows. Independent of `include_merged`.",
    ),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """PR Merge Orchestrator Phase 1 D1.6 + D1.7 -- proxy coord's
    ``GET /pr-merge/prs`` (read-only list of all open PRs joined to
    per-(repo, head_sha) CI lifecycle).

    Fleet-wide. Forwards the operator bearer so coord requires an
    authenticated operator — retires the pilot-anonymous posture
    (operator decision 2026-05-31), mirroring ``/merge/queue``.

    ``include_merged`` and ``merged_count_hours`` are forwarded ONLY when
    set, so the default request is byte-for-byte the legacy call (same
    convention as ``/admin-dev/prs``). coord's response is returned verbatim
    — no field whitelist — so the merged-row enrichment and the
    ``merged_recent_count`` field pass through unchanged. A coord deploy that
    predates either param simply ignores it and omits the field.
    """
    params: dict[str, Any] = {}
    if include_merged > 0:
        params["include_merged"] = include_merged
    if merged_count_hours > 0:
        params["merged_count_hours"] = merged_count_hours
    return await _proxy_coord_get(
        "/pr-merge/prs",
        params=params or None,
        tenant_id=tenant_id,
        # The merged ROWS are the slow read. The plain listing is cheaper but
        # still measured past 5s (see ``_COORD_PR_LIST_TIMEOUT``);
        # ``merged_count_hours`` adds only one indexed count to it.
        timeout=(
            _COORD_MERGED_READ_TIMEOUT if include_merged > 0 else _COORD_PR_LIST_TIMEOUT
        ),
    )


# Body keys the hold proxy forwards to coord. coord's ``HoldBody`` is
# ``deny_unknown_fields``, so anything else would be a 400 there; dropping it
# here keeps the wire body exactly coord's contract.
_PR_HOLD_FORWARDED_KEYS: tuple[str, ...] = ("held", "reason", "kind", "gate_id")


@router.post("/prs/{owner}/{repo}/{number}/hold")
async def set_pr_hold(
    owner: str,
    repo: str,
    number: int,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Place or release a coord hold on a PR (the operator's hold control).

    Proxies coord's ``POST /coord/repos/{owner}/{repo}/pull-requests/{number}/hold``
    (plan 2026-10-04-coord-pr-hold-without-github-drafts, Phase 4). It replaced
    the ``/draft-state`` proxy: a coord hold is coord state (``coord.pr_holds``),
    so it works on private repos on GitHub Free, which have no draft PRs.

    Body: ``{"held": bool, "reason"?: str, "kind"?: str, "gate_id"?: str}``.
    ``held: true`` places a hold and coord REQUIRES a non-blank ``reason``;
    ``held: false`` releases. Release authority is coord's: the holder, or an
    admin-role operator for any hold; a ``security_tier`` hold is the
    operator's alone.

    Auth mirrors the gate-action stack: the operator's Cognito bearer is
    forwarded (``require_coord_tenant_admin`` → ``tenant_id=``) and coord
    derives the tenant, role and repo authority server-side. Only the four
    contract keys are forwarded.

    ``structured_errors=True``: coord's typed refusal object (``{"error",
    "message"}``) becomes the ``HTTPException.detail`` dict, which the app's
    ``http_exception_handler`` splices into the top level of its envelope, so
    the browser receives ``error`` as coord's code (400 invalid_input,
    403 not_holder / security_tier_operator_only, 404 not_found,
    500 internal) rather than a JSON string inside ``message``. A coord error
    body that is not a JSON object still falls back to its text.
    """
    held = body.get("held")
    if not isinstance(held, bool):
        raise refusal_error(
            400,
            RefusalCode.invalid_request,
            NextActionKind.fix_request,
            "hold body requires a boolean `held` field",
            discriminator="pr_hold_held_not_bool",
        )
    forwarded: dict[str, Any] = {"held": held}
    for key in _PR_HOLD_FORWARDED_KEYS[1:]:
        value = body.get(key)
        if value is None:
            continue
        if not isinstance(value, str):
            raise refusal_error(
                400,
                RefusalCode.invalid_request,
                NextActionKind.fix_request,
                f"hold body field `{key}` must be a string",
                discriminator="pr_hold_field_not_string",
            )
        forwarded[key] = value
    return await _proxy_coord_post(
        f"/coord/repos/{owner}/{repo}/pull-requests/{number}/hold",
        forwarded,
        tenant_id=tenant_id,
        structured_errors=True,
    )


# Coord path for the CI-duration-aware severity economics read
# (``coord_query_merge_economics``): ``GET /pr-merge/economics``, registered in
# qontinui-coord ``crates/coord/src/routes.rs:4287`` (handler
# ``pr_merge/economics.rs``).
#
# This constant was born as ``/pr-merge/merge-economics`` — a path coord has
# NEVER served. coord answered it 401/404, the graceful fallback in the handler
# below turned that into ``{}``, and the Pipeline page's ``economicsByRepo``
# was an empty map for the whole life of the feature while every test stayed
# green (plan 2026-07-27-coord-green-candidates-discarded-always-zero, F3).
# ``test_operations_merge_economics_proxy.py`` now pins the PATH, because the
# fallback is precisely what let the wrong one pass. The WEB route below keeps
# its ``/pr-merge/merge-economics`` spelling: that is the public shape the
# frontend and the OpenAPI snapshot bind, and only this coord-side path was
# wrong.
_COORD_MERGE_ECONOMICS_PATH = "/pr-merge/economics"


@router.get("/pr-merge/merge-economics")
async def get_pr_merge_merge_economics(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Per-repo merge economics for the fleet page's CI-duration-aware PR
    severity model (plan 2026-07-17-fleet-ci-duration-aware-severity).

    Proxies coord's ``coord_query_merge_economics`` read — ``GET
    /pr-merge/economics`` (``_COORD_MERGE_ECONOMICS_PATH``): per-repo
    candidate-CI p90, land rate, a suggested stuck-threshold, queue depth,
    per-open-PR already-landed flags, and the candidate-CI churn counters
    (``green_candidates_discarded``, ``in_progress_candidates_discarded``,
    ``base_mismatch_discards``, ``lands_in_window``,
    ``candidate_ci_minutes_per_land``) with their ``*_basis`` /
    ``coverage_note`` strings. The fleet page uses candidate-CI duration +
    queue proximity to decide whether a merge conflict is "act now" (RED) or
    "resolve just-before-merge" (AMBER), and renders the churn counters on
    the health strip and the Train tab.

    Without ``?repo=`` coord returns the per-repo ARRAY of ``{repo, ...}``;
    the frontend normalizes object / ``{repos}`` / array shapes. The counters
    are ``Option<u64>`` on coord and arrive as JSON ``null`` when coord could
    not measure them — passed through verbatim, because null is UNKNOWN and
    the page must never render it as 0.

    GRACEFUL FALLBACK (required): a 404 — or a transient coord outage
    (502/503/504) — degrades to an empty ``{}`` rather than erroring. The
    frontend then falls back to its hardcoded thresholds + repo-name hint and
    renders the churn counters as unknown. Fleet-wide; ``tenant_id`` is
    resolved only to forward the operator bearer (same posture as
    ``/merge/queue`` and ``/pr-merge/prs``).
    """
    try:
        return await _proxy_coord_get(_COORD_MERGE_ECONOMICS_PATH, tenant_id=tenant_id)
    except HTTPException as exc:
        if exc.status_code in (404, 502, 503, 504):
            return {}
        raise


@router.get("/pr-merge/health")
async def get_pr_merge_health(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Merge-train liveness — proxies coord's ``GET /pr-merge/health``.

    Backs the fleet pipeline's "Train" tab, which answers "what is the merge
    train doing per repo, and why is it pausing". This read carries the three
    signals that per-PR data CANNOT explain, because they are properties of
    the train itself rather than of any one PR:

    - ``last_merged_at`` — the pause clock. A frozen value with an ADVANCING
      ``last_predicate_eval_at`` is the signature of a suppressed train
      (the engine is evaluating; nothing is landing).
    - ``leader`` — the ``coord.leader_lease`` row. ``lease_fresh=false`` means
      leadership is lapsing, which stalls every repo at once.
    - ``dry_run`` — a LEGACY WIRE KEY: repos where merging is suppressed
      (coord issue #776). Coord computes it from ``merge_permitted()`` now,
      not from the retired ``rollout_state`` tri-state; the key kept its old
      name so renaming it could not silently zero the detector. A silently
      frozen tenant merges nothing and, before this field existed, produced no
      signal at all.

    It also returns ``ready_unmerged.prs[]`` — green + CLEAN + unlanded PRs
    with a readiness-onset age and the latest proposal's ``status``/``error``
    at the PR's CURRENT head. That per-repo backlog is the direct answer to
    "why has nothing merged for the last hour".

    GRACEFUL FALLBACK (required): mirrors the economics proxy above (coord's
    ``/pr-merge/economics``) — a 404 (coord deploy predating the route) or a
    transient coord outage (502/503/504) degrades to ``{}`` rather than
    erroring, so the Train tab
    still renders whatever it can derive from ``/merge/queue`` +
    ``/pr-merge/prs`` and simply omits the fleet-level banner.

    Tenant note: UNLIKE the fleet-wide ``/merge/queue`` and ``/pr-merge/prs``,
    coord scopes this route's ``ready_unmerged`` and ``dry_run`` sections to
    the bearer's tenant (its handler takes ``TenantId``, not
    ``FleetPrincipal``). ``tenant_id`` is still resolved only to trigger
    bearer-forwarding; coord derives the scope from the bearer itself.
    """
    try:
        return await _proxy_coord_get("/pr-merge/health", tenant_id=tenant_id)
    except HTTPException as exc:
        if exc.status_code in (404, 502, 503, 504):
            return {}
        raise


# Marker key the plan-of-attack proxy answers with when coord 404s the route.
# Mirrored by ``PLAN_OF_ATTACK_UNAVAILABLE_KEY`` in the frontend's
# ``lib/api/operations/prMerge.ts``.
_PLAN_OF_ATTACK_UNAVAILABLE_KEY = "plan_of_attack_unavailable"


@router.get("/pr-merge/plan-of-attack")
async def get_pr_merge_plan_of_attack(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """coord's tenant-wide ranked work list — proxies coord's
    ``GET /pr-merge/plan-of-attack`` (plan
    2026-12-21-coord-derives-each-prs-next-step-and-a-plan-of-attack, D2).

    Backs the pipeline page's "Plan of attack" panel: fleet blockers, ranked
    work items (shared-cause check clusters and single PRs), the ``claimed``
    sub-list, and the no-action tallies. coord's body is returned verbatim.

    A 404 from coord — a build that predates the route — is answered with
    ``{"plan_of_attack_unavailable": true, "reason": "coord_route_absent"}``,
    which the panel renders as "coord does not serve a plan of attack yet".
    It is deliberately NOT ``{}``: an empty body would read as an empty plan,
    i.e. "nothing to do", which is the opposite of what an absent route means.
    Every other failure (a coord outage, a timeout) is raised, so the panel
    can say the read failed rather than guess. Like ``/pr-merge/prs`` this is
    a list read over every open PR, so it gets that read's timeout.
    """
    try:
        return await _proxy_coord_get(
            "/pr-merge/plan-of-attack",
            tenant_id=tenant_id,
            timeout=_COORD_PR_LIST_TIMEOUT,
        )
    except HTTPException as exc:
        if exc.status_code == 404:
            return {
                _PLAN_OF_ATTACK_UNAVAILABLE_KEY: True,
                "reason": "coord_route_absent",
            }
        raise


# The census is ONE SQL read on coord, so it gets a budget of its own rather
# than inheriting whatever the slowest console read needs.
_COORD_CROSS_TENANT_CENSUS_TIMEOUT = httpx.Timeout(4.0, connect=2.0)
_CROSS_TENANT_CENSUS_FIELDS = ("cross_tenant_repos", "cross_tenant_repos_error")


@router.get("/pr-merge/cross-tenant-repos")
async def get_pr_merge_cross_tenant_repos(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """coord's cross-tenant enrollment census alone — proxies coord's
    ``GET /pr-merge/cross-tenant-repos``.

    Backs the onboarding page's "Held here, governed elsewhere" card. That
    card used to read the census out of ``/pr-merge/health``, which assembles
    a dozen other reads before it, and on a loaded coord the whole assembly
    overran this proxy's 5 s timeout: on 2026-12-21 the card rendered UNKNOWN
    on 4 of 4 loads (coord finding f4bd6ae6; prod web logs show the health
    read ending at the 5 s timeout) while the census it needed is one query.

    Body: ``cross_tenant_repos`` (a list; ``[]`` is the measured empty set),
    or ``cross_tenant_repos: null`` plus ``cross_tenant_repos_error`` when
    coord's read failed. Both are passed through verbatim — the card renders
    the second as UNKNOWN, never as "nothing held elsewhere".

    NO ``{}`` FALLBACK, unlike ``/pr-merge/health``: a coord timeout or outage
    is raised so the card can say which status it saw. The one exception is a
    404 from a coord build that predates the route, which falls back to the
    census fields of ``/pr-merge/health`` on that route's usual 5 s budget —
    i.e. the OLD behaviour, slow read included, until coord ships the route.
    That keeps the web and coord deploys order-independent; it does not make
    the card fast before coord's half is live.
    """
    try:
        return await _proxy_coord_get(
            "/pr-merge/cross-tenant-repos",
            tenant_id=tenant_id,
            timeout=_COORD_CROSS_TENANT_CENSUS_TIMEOUT,
        )
    except HTTPException as exc:
        if exc.status_code != 404:
            raise
    health = await _proxy_coord_get(
        "/pr-merge/health", tenant_id=tenant_id, timeout=_COORD_TIMEOUT
    )
    if not isinstance(health, dict):
        return {}
    return {k: health[k] for k in _CROSS_TENANT_CENSUS_FIELDS if k in health}


@router.get("/pr-merge/prs/{repo:path}/{pr_number}/checks")
async def get_pr_merge_pr_checks(
    repo: str,
    pr_number: int,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Per-check detail for one PR — proxy coord's
    ``GET /coord/pr/:repo/:pr_number/state``.

    Returns coord's per-PR state envelope whose ``checks[]`` carries one
    row per check (``name`` / ``status`` / ``conclusion`` /
    ``completed_at`` / ``details_url``), read from coord's deduped
    ``pr_check_runs_latest`` view. Fetched lazily by the fleet page when
    an operator expands a PR row to see WHICH checks failed — the bulk
    ``/pr-merge/prs`` list stays summary-only.

    ``repo`` is the ``owner/name`` form; the ``:path`` converter accepts
    the ``/`` inline (same as ``/pr-merge/repos/{repo:path}/profile``).
    UNLIKE that route, coord's pr-state ``:repo`` param is a single
    path-encoded segment, so the repo is re-encoded here
    (``qontinui/qontinui-runner`` → ``qontinui%2Fqontinui-runner``).

    Fleet-wide read; ``tenant_id`` is resolved only to forward the
    operator bearer so coord requires an authenticated operator (same
    posture as ``/merge/queue`` and ``/pr-merge/prs``).
    """
    return await _proxy_coord_get(
        f"/coord/pr/{quote(repo, safe='')}/{pr_number}/state",
        tenant_id=tenant_id,
    )


@router.get("/migrations/queue")
async def get_migrations_queue(
    repo: str,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Proxy coord's ``GET /coord/migrations/queue?repo=<owner/repo>``.

    The coord-authoritative migration-reservation queue read-side: the
    ordered live set (``queued`` / ``pr_bound``, each carrying its 1-based
    ``position``). Backs the Operations dashboard's Migration Queue tile.

    ``repo`` is required — coord 400s without it, since the queue is
    per-repo. Fleet-wide read; ``tenant_id`` is resolved only to forward the
    operator bearer so coord requires an authenticated operator (same posture
    as ``/merge/queue`` and ``/pr-merge/prs``).
    """
    return await _proxy_coord_get(
        "/coord/migrations/queue",
        params={"repo": repo},
        tenant_id=tenant_id,
    )


# ---- PR Merge Orchestrator Phase 2 D2.4 — per-tenant settings ------------
#
# Five endpoints, each tenant-scoped via ``get_tenant_id``. The
# ``X-Qontinui-Tenant-Id`` header propagates to coord; the coord-side
# TenantId extractor (``src/tenant_scope.rs``) parses it into a UUID
# and feeds every SELECT/UPDATE in ``src/pr_merge/settings_routes.rs``.
#
# Coord-side endpoints are anonymous (pilot posture, same as
# ``/pr-merge/prs``); the web side enforces authentication +
# tenant resolution before forwarding.


async def _proxy_coord_write(
    method: Literal["patch", "put"],
    path: str,
    body: Any,
    *,
    headers: dict[str, str] | None,
    structured_errors: bool = False,
) -> Any:
    """Send one PATCH/PUT to coord and say honestly what came back.

    The single implementation behind ``_proxy_coord_patch`` and
    ``_proxy_coord_put``, so the two cannot drift. Both are WRITES, so the
    status has to say whether coord may have applied the change:

    * ``ConnectError`` → **502** ``coord is not reachable``: no connection was
      made, so coord never saw the request. The only arm that is safe to
      report as "nothing changed".
    * a timeout, any other ``httpx.HTTPError`` (``ReadError``,
      ``RemoteProtocolError`` — a load balancer cutting the response — treated
      as after-send; see ``_coord_answer_lost_in_transit``), or a 2xx whose
      body is PRESENT but not JSON → **504**:
      coord may well have committed, and only a re-read can tell. Each is
      logged, because a 504 the operator retries is otherwise invisible.
    * a coord ≥400 → coord's own status with ``detail=resp.text`` — or, with
      ``structured_errors``, coord's typed JSON refusal object verbatim (same
      opt-in contract as ``_proxy_coord_post``'s flag of the same name).
    * a 204, or any 2xx with an empty body → ``None``: a success that carries
      nothing to return is still a success.
    """
    url = f"{settings.COORD_URL}{path}"
    event = f"coord_{method}_answer_lost"
    async with httpx.AsyncClient(timeout=_COORD_TIMEOUT) as client:
        send = client.patch if method == "patch" else client.put
        try:
            resp = await send(url, json=body, headers=headers)
        except httpx.ConnectError:
            raise _coord_unreachable()
        except httpx.TimeoutException as exc:
            logger.warning(event, path=path, exc_type=type(exc).__name__)
            raise _coord_timeout(write=True) from exc
        except httpx.HTTPError as exc:
            logger.warning(event, path=path, exc_type=type(exc).__name__)
            raise _coord_answer_lost_in_transit(exc) from exc
    if resp.status_code >= 400:
        raise upstream_http_exception(
            resp,
            upstream="coord",
            detail=_coord_error_detail(resp) if structured_errors else resp.text,
        )
    if resp.status_code == 204 or not resp.content:
        return None
    try:
        return resp.json()
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        logger.warning(
            event,
            path=path,
            exc_type=type(exc).__name__,
            status=resp.status_code,
            # `getattr`: a log line on an error path must never raise itself.
            content_type=getattr(resp, "headers", {}).get("content-type"),
        )
        raise _coord_answer_lost(
            f"coord answered {resp.status_code} with a body that is not "
            "JSON; the change may have been applied, so re-read the current "
            "state before retrying",
            not_json=True,
        ) from exc


async def _proxy_coord_patch(
    path: str,
    body: Any,
    *,
    tenant_id: UUID | None = None,
    forward_bearer: bool = False,
    structured_errors: bool = False,
) -> Any:
    """Proxy a PATCH request to coord. Returns the JSON body (``None`` for an
    empty 2xx).

    Used by the PR Merge Orchestrator Phase 2 settings endpoints
    (``PATCH /pr-merge/settings`` + ``PATCH /pr-merge/repos/:repo/profile``)
    and every other PATCH proxy here. Same posture as ``_proxy_coord_post`` —
    tenant header, timeout/connect-error mapping; the status contract (502 is
    "not applied", 504 is "unknown") is ``_proxy_coord_write``'s.

    ``forward_bearer`` — forward the captured caller bearer EVEN WHEN
    ``tenant_id is None``, exactly as on ``_proxy_coord_post``. The tenant
    rename (``PATCH /tenants/{tenant_id}``) authorizes on the operator's
    own identity coord-side and resolves no home tenant web-side, so it
    needs the bearer without the resolution. Default False preserves the
    prior behavior exactly.

    ``structured_errors`` — pass coord's typed JSON refusal object through
    verbatim on a ≥400, the same opt-in as ``_proxy_coord_put``'s flag (and
    ``_proxy_coord_post``'s, whose docstring says why it is per route). Default
    False keeps ``detail=resp.text`` exactly.
    """
    headers = (
        _tenant_headers(tenant_id) if tenant_id is not None or forward_bearer else None
    )
    return await _proxy_coord_write(
        "patch", path, body, headers=headers, structured_errors=structured_errors
    )


async def _proxy_coord_put(
    path: str,
    body: Any,
    *,
    tenant_id: UUID | None = None,
    structured_errors: bool = False,
) -> Any:
    """Proxy a PUT request to coord. Returns the JSON body (``None`` for an
    empty 2xx).

    The PUT twin of ``_proxy_coord_patch`` — same ``_proxy_coord_write``, so
    the two cannot drift. Used by the decision-engine next-step-settings
    endpoint (§5.3 of plan ``2026-05-30-decision-engine-tenant-ui.md``) where
    coord expects a full-replacement PUT rather than a partial PATCH.
    """
    headers = _tenant_headers(tenant_id) if tenant_id is not None else None
    return await _proxy_coord_write(
        "put", path, body, headers=headers, structured_errors=structured_errors
    )


@router.get("/pr-merge/settings")
async def get_pr_merge_settings(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Tenant-scoped read of the per-tenant merge settings. Returns the
    resolved EffectiveProfile (global → tenant tier, no per-repo
    overrides applied)."""
    return await _proxy_coord_get("/pr-merge/settings", tenant_id=tenant_id)


@router.patch("/pr-merge/settings")
async def patch_pr_merge_settings(
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """UPSERT the tenant-level merge settings. Coord audits the change
    + publishes a Redis pubsub invalidation. Returns the post-write
    EffectiveProfile."""
    return await _proxy_coord_patch("/pr-merge/settings", body, tenant_id=tenant_id)


@router.get("/pr-merge/repos")
async def get_pr_merge_repos(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """List the tenant's repos with framework-signal chips +
    profile_source provenance. Drives the per-repo override-card list
    on the Merge Orchestration → Settings page."""
    return await _proxy_coord_get("/pr-merge/repos", tenant_id=tenant_id)


# ---- Runner "clone from GitHub" — reuse the tenant's GitHub App install ----
#
# The runner's setup wizard lets a user clone one of their GitHub repos during
# onboarding, reusing the GitHub App connection they already made (NOT a local
# `gh` login or a pasted PAT). Both endpoints are thin proxies to new coord
# routes (coord owns the App private key); ``get_tenant_id`` resolves the
# operator from the runner's forwarded Cognito bearer and coord scopes to that
# tenant's bound installation(s).


class CloneCredentialRequest(BaseModel):
    """Body for ``POST /operations/github/clone-credential`` — the ``owner/name``
    of the repo the runner wants a scoped clone token for."""

    repo: str


@router.get("/github/repos")
async def get_github_installation_repos(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """List repositories the caller's connected GitHub App installation(s) can
    access, for the runner setup-wizard clone picker. Proxies coord
    ``GET /coord/onboarding/installations/repositories``. Returns
    ``{connected: bool, repos: [...]}`` — ``connected: false`` (with an empty
    list) when the tenant hasn't installed the GitHub App yet, so the runner can
    show a "connect your GitHub org" CTA instead of an error."""
    return await _proxy_coord_get(
        "/coord/onboarding/installations/repositories", tenant_id=tenant_id
    )


@router.post("/github/clone-credential")
async def post_github_clone_credential(
    body: CloneCredentialRequest,
    tenant_id: UUID = Depends(get_tenant_id),
) -> JSONResponse:
    """Mint a repo-scoped, short-TTL, contents:read clone token for a single
    repo. Proxies coord ``POST /coord/onboarding/installations/clone-credential``.

    Passes coord's status + JSON body through verbatim (like the onboarding
    claim proxy) so the runner sees a clean ``403`` when the caller's tenant does
    not govern the repo: ``repo_bound_to_another_tenant`` when it owns the repo's
    org but a per-repo binding hands the repo to another tenant, otherwise
    ``repo_owner_not_connected``. A failed governing read is
    ``500 governing_tenant_unknown``.
    """
    url = f"{settings.COORD_URL}/coord/onboarding/installations/clone-credential"
    headers = _tenant_headers(tenant_id)
    async with httpx.AsyncClient(timeout=_COORD_TIMEOUT) as client:
        try:
            resp = await client.post(url, json={"repo": body.repo}, headers=headers)
        except httpx.ConnectError:
            raise _coord_unreachable()
        except httpx.TimeoutException:
            raise _coord_timeout(write=True)
    try:
        content = resp.json()
    except ValueError:
        content = {"detail": resp.text}
    return upstream_json_response(resp, upstream="coord", content=content)


# ---- GitHub repo provisioning (new-project initiation) ---------------------
#
# Five thin proxies backing the runner's "start a new project" flow (plan
# ``new-project-initiation-2026-07-18``, PR-C). Coord owns the GitHub App
# credentials and performs the actual GitHub API calls; these routes only
# authenticate the operator (``get_tenant_id`` → bearer forwarded via
# ``_tenant_headers``) and pass coord's status code + JSON body through
# VERBATIM — like the clone-credential proxy above. What the runner reads
# (qontinui-runner ``src-tauri/src/commands/new_project.rs``):
#
# - ``create_remote_repo`` substring-matches the forwarded error body for
#   exactly two codes: ``user_authorization_required`` (reading its
#   ``authorize_url``) and ``name_taken``.
# - ``check_name_remote`` relays the check-name ``status`` as a plain string,
#   so ``owner_unbound`` and ``repo_bound_to_another_tenant`` reach it as the
#   200 body's ``status``, not as an ``error``.
# - Any other coord refusal reaches the runner through ``backend_error``,
#   which shows the first of ``message``, ``detail``, ``error`` it finds (for
#   a body with no ``message`` that is ``error``, sometimes the code itself),
#   so the runner never branches on those codes. The repo-provisioning codes are
#   ``provision_error_response`` in qontinui-coord ``repo_provision.rs``;
#   tenant and principal refusals and the oauth-status route answer from
#   elsewhere in coord.
#
# Collapsing a coord 4xx into an ``HTTPException`` ``detail`` string would
# drop ``authorize_url``, and would keep the two matched codes matching only
# if the detail text happened to contain them.


async def _proxy_coord_verbatim(
    method: str,
    path: str,
    *,
    tenant_id: UUID,
    params: dict[str, Any] | None = None,
    json_body: dict[str, Any] | None = None,
    timeout: httpx.Timeout = _COORD_TIMEOUT,
) -> JSONResponse:
    """Forward a request to coord, passing status + JSON body through verbatim.

    The shared transport for the repo-provisioning proxies below (the same
    posture ``post_github_clone_credential`` and the onboarding claim proxy
    open-code): operator bearer forwarded via ``_tenant_headers``, httpx
    transport errors mapped like the raising helpers (ConnectError → 502,
    TimeoutException → 504, and any other ``httpx.HTTPError`` —
    ``ReadError``, ``RemoteProtocolError``, treated as after-send — → the 504
    ``answer_lost`` for a write, whose outcome is unknown
    (``_coord_answer_lost_in_transit``, shared with ``_proxy_coord_write``),
    or a 502 ``coord_read_answer_lost`` for a GET, which changed nothing),
    and coord's response — success OR error —
    echoed to the caller with its original status code and JSON body. A
    non-JSON coord payload is wrapped as ``{"detail": <text>}``. Coord's
    ``Retry-After`` (a ``503`` that says when to come back, e.g. the bind
    door's ``schema_settling``) is echoed too; no other upstream header is.
    ``timeout`` defaults to the small-read budget; a write that does more work
    before it answers passes its own (see ``_COORD_REPO_BINDING_WRITE_TIMEOUT``).
    """
    url = f"{settings.COORD_URL}{path}"
    headers = _tenant_headers(tenant_id)
    write = method.upper() != "GET"
    async with httpx.AsyncClient(timeout=timeout) as client:
        try:
            resp = await client.request(
                method, url, params=params, json=json_body, headers=headers
            )
        except httpx.ConnectError:
            raise _coord_unreachable()
        except httpx.TimeoutException:
            raise _coord_timeout(write=write)
        except httpx.HTTPError as exc:
            # Any other transport failure (a load balancer cutting the
            # response, a dropped connection mid-read) is treated as after
            # coord received the request. Uncaught, it would be a bare 500
            # that says nothing about whether a write applied.
            logger.warning(
                "coord_verbatim_answer_lost",
                path=path,
                method=method.upper(),
                exc_type=type(exc).__name__,
            )
            if write:
                raise _coord_answer_lost_in_transit(exc) from exc
            raise refusal_error(
                502,
                RefusalCode.upstream_unavailable,
                NextActionKind.retry_later,
                f"coord's answer was lost in transit ({type(exc).__name__}); "
                "a read changes nothing, so retrying is safe",
                discriminator="coord_read_answer_lost",
                glossary_terms=[GlossaryTerm.coord],
            ) from exc
    try:
        content = resp.json()
    except ValueError:
        content = {"detail": resp.text}
    # Only a real header string is echoed: anything else is no header at all.
    retry_after = resp.headers.get("retry-after")
    return upstream_json_response(
        resp,
        upstream="coord",
        content=content,
        headers={"Retry-After": retry_after}
        if isinstance(retry_after, str) and retry_after.strip()
        else None,
    )


class RepoNameCheckRequest(BaseModel):
    """Body for ``POST /operations/github/check-name`` — the GitHub account
    login and the candidate repository name to check."""

    owner: str
    name: str


class RepoNameCheckResponse(BaseModel):
    """Success body for ``POST /operations/github/check-name`` (forwarded
    verbatim from coord's ``GET /coord/repos/availability``)."""

    status: Literal[
        "available", "taken", "invalid", "owner_unbound", "repo_bound_to_another_tenant"
    ]
    reason: str | None = None
    # Null when coord rejects the owner or the name before normalizing it.
    normalized_name: str | None = None
    # True when normalizing changed the requested name (coord always sends it).
    normalized_changed: bool = False


class RepoCreateRequest(BaseModel):
    """Body for ``POST /operations/github/create-repo``."""

    owner: str
    name: str
    private: bool = True
    description: str | None = None


class RepoCreateResponse(BaseModel):
    """201 body for ``POST /operations/github/create-repo`` (forwarded
    verbatim from coord's ``POST /coord/repos``)."""

    full_name: str
    clone_url: str
    html_url: str
    default_branch: str


class RepoRefRequest(BaseModel):
    """Body naming an existing repo by ``owner`` + ``name`` — shared by the
    push-credential and enroll-repo proxies."""

    owner: str
    name: str


class RepoPushCredentialResponse(BaseModel):
    """Success body for ``POST /operations/github/push-credential`` — a
    short-TTL installation token scoped to one repo."""

    token: str
    expires_at: str


class GithubOauthStatusResponse(BaseModel):
    """Success body for ``GET /operations/github/oauth-status``."""

    authorized: bool
    authorize_url: str | None = None


@router.post("/github/check-name", response_model=RepoNameCheckResponse)
async def post_github_check_name(
    body: RepoNameCheckRequest,
    tenant_id: UUID = Depends(get_tenant_id),
) -> JSONResponse:
    """Check whether ``owner/name`` is available for a new repository.

    Proxies coord ``GET /coord/repos/availability?owner=&name=`` and forwards
    the JSON verbatim: ``{status: "available"|"taken"|"invalid"|
    "owner_unbound"|"repo_bound_to_another_tenant", reason, normalized_name,
    normalized_changed}``. ``reason`` is set only for ``invalid``;
    ``normalized_name`` is null when the owner or the name is invalid, and
    ``normalized_changed`` says whether normalizing changed the requested name.
    ``repo_bound_to_another_tenant`` answers the tenant that owns the org when a
    per-repo binding hands this name to another tenant. A failed governing read
    is ``500 governing_tenant_unknown``. POST (despite the read
    semantics) so the runner's provisioning flow talks one verb to this
    surface; the upstream coord call is the GET.
    """
    return await _proxy_coord_verbatim(
        "GET",
        "/coord/repos/availability",
        params={"owner": body.owner, "name": body.name},
        tenant_id=tenant_id,
    )


@router.post("/github/create-repo", response_model=RepoCreateResponse)
async def post_github_create_repo(
    body: RepoCreateRequest,
    tenant_id: UUID = Depends(get_tenant_id),
) -> JSONResponse:
    """Create a new GitHub repository under a connected account.

    Proxies coord ``POST /coord/repos``. Success is coord's ``201
    {full_name, clone_url, html_url, default_branch}``; coord's error
    statuses + bodies pass through VERBATIM — ``409 name_taken``,
    ``403 owner_unbound``, ``403 repo_bound_to_another_tenant``,
    ``500 governing_tenant_unknown``, ``409 user_authorization_required`` (whose body
    carries the ``authorize_url`` the runner must surface), and
    ``503 app_unconfigured``.

    ``description`` is omitted from the forwarded body when unset so coord
    sees an honest wire shape (mirrors the onboarding claim proxy).
    """
    payload: dict[str, Any] = {
        "owner": body.owner,
        "name": body.name,
        "private": body.private,
    }
    if body.description is not None:
        payload["description"] = body.description
    return await _proxy_coord_verbatim(
        "POST",
        "/coord/repos",
        json_body=payload,
        tenant_id=tenant_id,
    )


@router.post("/github/push-credential", response_model=RepoPushCredentialResponse)
async def post_github_push_credential(
    body: RepoRefRequest,
    tenant_id: UUID = Depends(get_tenant_id),
) -> JSONResponse:
    """Mint a repo-scoped, short-TTL push token for ``owner/name``.

    Proxies coord ``POST /coord/repos/{owner}/{name}/push-credential`` →
    ``{token, expires_at}``. The write-scoped sibling of the contents:read
    clone-credential proxy above; coord enforces that the caller's tenant
    governs the repo: a per-repo binding, else the owner's binding. A failed
    governing read is ``500 governing_tenant_unknown``.
    """
    return await _proxy_coord_verbatim(
        "POST",
        f"/coord/repos/{quote(body.owner, safe='')}"
        f"/{quote(body.name, safe='')}/push-credential",
        json_body={},
        tenant_id=tenant_id,
    )


@router.post("/github/enroll-repo")
async def post_github_enroll_repo(
    body: RepoRefRequest,
    tenant_id: UUID = Depends(get_tenant_id),
) -> JSONResponse:
    """Enroll ``owner/name`` into coord's PR-merge orchestration.

    Proxies coord ``POST /coord/repos/{owner}/{name}/enroll`` and forwards
    coord's response verbatim (status + body).
    """
    return await _proxy_coord_verbatim(
        "POST",
        f"/coord/repos/{quote(body.owner, safe='')}/{quote(body.name, safe='')}/enroll",
        json_body={},
        tenant_id=tenant_id,
    )


@router.get("/github/oauth-status", response_model=GithubOauthStatusResponse)
async def get_github_oauth_status(
    owner: str = Query(..., description="GitHub account login to check."),
    tenant_id: UUID = Depends(get_tenant_id),
) -> JSONResponse:
    """Whether the calling operator has user-authorized the GitHub App for
    ``owner``, for the create-repo pre-flight.

    Proxies coord ``GET /coord/github/oauth/status?account=<owner>`` →
    ``{authorized, authorize_url?}`` (``authorize_url`` present when the
    operator still needs to complete the user-authorization flow).
    """
    return await _proxy_coord_verbatim(
        "GET",
        "/coord/github/oauth/status",
        params={"account": owner},
        tenant_id=tenant_id,
    )


@router.get("/pr-merge/repos/{repo:path}/profile")
async def get_pr_merge_repo_profile(
    repo: str,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Resolved per-(tenant, repo) settings — three-tier
    (global → tenant → repo) layered.

    ``repo`` is the ``owner/name`` form and the ``:path`` converter lets
    FastAPI accept the ``/`` inline. Coord's ``:repo`` param is a SINGLE
    path segment, though, so the slug is re-encoded on the way out
    (``qontinui/qontinui-runner`` → ``qontinui%2Fqontinui-runner``) —
    same as ``/pr-merge/prs/{repo}/{pr}/checks`` above. Forwarding the
    raw ``/`` makes coord see four path segments, match no route, and
    return 404, which surfaces in the Merge Settings per-repo card as a
    bare ``HTTP 404`` where the resolved profile should be."""
    return await _proxy_coord_get(
        f"/pr-merge/repos/{quote(repo, safe='')}/profile", tenant_id=tenant_id
    )


@router.patch("/pr-merge/repos/{repo:path}/profile")
async def patch_pr_merge_repo_profile(
    repo: str,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """UPSERT the per-repo override row. Coord stamps
    ``profile_source='user_edit'``, audits the change, and publishes
    invalidation. Returns the post-write EffectiveProfile.

    Same single-segment re-encoding as the GET above — without it the
    PATCH 404s too, so "Save override" in the Merge Settings card
    silently fails to write."""
    return await _proxy_coord_patch(
        f"/pr-merge/repos/{quote(repo, safe='')}/profile", body, tenant_id=tenant_id
    )


@router.get("/pr-merge/graph")
async def get_pr_merge_graph(
    repo: str,
    pr: int,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """PR Merge Orchestrator Phase 5 D5.2 — cross-repo dependency
    graph for a PR's connected component, tenant-scoped.

    Coord returns ``{nodes, edges, topo_order, cycle_detected,
    cycle_members}`` — the frontend renders this as a DAG via dagre
    + the `@xyflow/react` workspace dep already present in
    ``frontend/package.json``.

    Tenant scoping is coord's: it resolves the tenant from the caller's
    forwarded credential (``tenant_id`` here only triggers bearer
    forwarding — the legacy ``X-Qontinui-Tenant-Id`` header is retired), never
    traverses a cross-tenant edge, and answers ``404 {"error":
    "repo_not_in_caller_tenant", "caller_tenant_id": …, "repo": …}`` for a
    repo that tenant does not own. ``structured_errors=True`` keeps that
    refusal a JSON object end to end so the graph can render a readable
    sentence instead of an escaped string.
    """
    return await _proxy_coord_get(
        "/pr-merge/graph",
        params={"repo": repo, "pr": pr},
        tenant_id=tenant_id,
        structured_errors=True,
    )


# ---- Coordination-transparency: gate-decision reads ----------------------
#
# Plan 2026-06-07-coordination-transparency-surfaces.md T2 — surface the
# blast-radius merge gate's *decisions* (held PRs + reason + evidence +
# coverage) to the affected developer, not just to operators. These two
# proxies back the "Gate decisions" section of MergeTrain.
#
# Auth: ``get_tenant_id`` (ANY authenticated tenant member), deliberately
# NOT ``require_coord_tenant_admin``. The whole point of the transparency
# surface is that the developer whose PR was held can see *why* — coverage,
# the removed export, and who references it — without needing operator
# rights. These are read-only reads. Coord resolves the tenant from the
# forwarded Cognito bearer (``_tenant_headers``) and scopes its SQL via the
# ``TenantId`` extractor, exactly like the sibling read routes above.


@router.get("/pr-merge/blast-radius-blocks")
async def get_pr_merge_blast_radius_blocks(
    repo: str | None = None,
    limit: int = 50,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Tenant-scoped list of recent blast-radius gate blocks.

    Proxies coord's ``GET /pr-merge/blast-radius-blocks``
    (``pr_merge/blast_radius_monitor.rs::list_blocks``). Each row carries
    the PR identity, the ``BlockReason`` ``code`` (e.g.
    ``removes-referenced-export``), the per-reason evidence payload
    (removed export ``name``/``file`` + the ``referenced_by [{file,line}]``
    list), the ``coverage``/``graph_available`` honesty fields, and the
    resulting outer-state. Optional ``repo`` (``owner/name``) + ``limit``
    filters are forwarded.

    Read-only + ``get_tenant_id``-gated (any tenant member) so the affected
    developer — not only an operator — can see why their PR was held.
    """
    params: dict[str, Any] = {"limit": limit}
    if repo is not None:
        params["repo"] = repo
    return await _proxy_coord_get(
        "/pr-merge/blast-radius-blocks",
        params=params,
        tenant_id=tenant_id,
    )


@router.get("/pr-merge/decisions/{owner}/{name}/{pr}")
async def get_pr_merge_decisions(
    owner: str,
    name: str,
    pr: int,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Tenant-scoped decision history for a single PR.

    Proxies coord's ``GET /pr-merge/decisions/:owner/:name/:pr``
    (``specialist_query::get_decisions``) — the per-PR gate-evaluation
    trail (verdict, block reason, coverage/graph-availability). Backs the
    deep-link from a PR's check run / the gate-decisions row into the
    detail view.

    ``get_tenant_id``-gated (any tenant member, read-only): the affected
    developer sees their own PR's decision trail. Coord scopes the query to
    the bearer's tenant.
    """
    return await _proxy_coord_get(
        f"/pr-merge/decisions/{owner}/{name}/{pr}",
        tenant_id=tenant_id,
    )


# ---- PR Merge Orchestrator Phase 8 D8.0 + D8.2 + D8.3 — onboarding --------
#
# Five proxies. precondition-status drives the wizard's polling loop on
# step 2 ("Sign into Claude Code"); audit dispatches the repo-auditor
# (async, returns 202); audit-status is polled for the STARTER_PROFILE;
# accept persists the (possibly hand-edited) profile; profile-callback is
# the auditor-agent's write-back surface.


@router.get("/pr-merge/onboarding/precondition-status")
async def get_pr_merge_onboarding_precondition(
    tenant_id: UUID = Depends(get_tenant_id),
    current_user: UserModel = Depends(get_current_active_user_async),
) -> Any:
    """Return ``{paired, claude_code_available, ready, paired_elsewhere}``
    for the calling tenant. Drives the onboarding wizard's polling loop on
    step 2 (the "Sign into Claude Code on your device" verification step).

    ``X-Qontinui-User-Id`` is forwarded (same attribution header as the
    pair paths in ``devices.py``) so coord can compute
    ``paired_elsewhere`` — devices the CALLING USER has paired to a
    DIFFERENT tenant, which a re-pair here would silently steal. Older
    coord ignores the header and omits the field; the wizard treats a
    missing ``paired_elsewhere`` as ``[]`` (plan
    2026-07-02-multi-tenant-device-pairing-reconsideration Phase 1b).
    """
    return await _proxy_coord_get(
        "/pr-merge/onboarding/precondition-status",
        tenant_id=tenant_id,
        headers={"X-Qontinui-User-Id": str(current_user.id)},
    )


@router.post("/pr-merge/onboarding/audit")
async def post_pr_merge_onboarding_audit(
    body: dict[str, Any],
    tenant_id: UUID = Depends(get_tenant_id),
) -> JSONResponse:
    """Dispatch the repo-auditor subagent for the named repo (async).

    Coord now fire-and-forgets the auditor and immediately returns
    ``202 {agent_id, repo, status: "running"}`` — the browser polls
    ``/pr-merge/onboarding/audit-status`` for the STARTER_PROFILE instead of
    blocking the connection for the audit's (multi-minute) duration. On a
    precondition miss (no audit-capable device) coord returns 409 with body
    ``{"error": "no_audit_capable_device", "next_step": "pair_device"}`` —
    the dashboard surfaces this as a redirect back to the pairing wizard.

    The proxy MUST pass coord's status code through: a bare JSON return would
    be wrapped by FastAPI as ``200``, hiding the 202/running contract from
    the browser. ``return_status=True`` surfaces ``(body, status)`` so we can
    echo coord's 202 verbatim. Uses the default 5s timeout (the POST is now
    fast — the slow audit work happens off-connection).
    """
    coord_body, status_code = await _proxy_coord_post(
        "/pr-merge/onboarding/audit",
        body,
        tenant_id=tenant_id,
        return_status=True,
    )
    return JSONResponse(content=coord_body, status_code=status_code)


@router.get("/pr-merge/onboarding/audit-status")
async def get_pr_merge_onboarding_audit_status(
    agent_id: str,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Poll the async repo-audit's status for the given ``agent_id``.

    Coord runs ``poll_starter_profile_once(agent_id)`` once (stateless, no DB
    writes) and returns ``{status: "running", agent_id}`` until the auditor
    subagent writes back its STARTER_PROFILE, then
    ``{status: "ready", agent_id, starter_profile, audit_confidence}`` (or
    ``{status: "failed", agent_id, error}`` on a terminal error). The wizard
    polls this every ~4s after receiving the 202 from the audit POST.
    """
    return await _proxy_coord_get(
        "/pr-merge/onboarding/audit-status",
        params={"agent_id": agent_id},
        tenant_id=tenant_id,
    )


# The alternative shape for accept — async, with an ``accept-status`` poll the
# way ``audit`` → ``audit-status`` works — was considered and REJECTED. It
# reopens a window in which ``coord.tenant_repo_profiles`` has a row and
# ``coord.canonical_repos`` does not: the two tables disagreeing about whether
# the tenant took the repo on, which is exactly the state this phase removes.
# Accept stays synchronous, and pays for it with a long-held connection.
#
# What the BROWSER receives on a refusal is one step past the ``HTTPException``
# raised here, and is worth stating because the route's own tests (a bare
# ``FastAPI()``, no handlers) cannot show it: ``app/main.py`` registers
# ``app.middleware.error_handler.http_exception_handler`` over FastAPI's
# default, and for a dict detail carrying an ``error`` key that handler SPLICES
# the dict into the top level of its standardized envelope. The wire shape is
# therefore ``{"error": "repo_has_no_remote", "message": …, "timestamp": …,
# "path": …, "repo": …, "hint": …}`` — coord's keys as siblings of the
# envelope's, with NO ``detail`` key at all. The wizard's decoder
# (``MergeOrchestrationOnboarding.tsx`` ``parseCoordError``) handles that shape
# first; do not "simplify" it to read ``detail``.
@router.post("/pr-merge/onboarding/accept")
async def post_pr_merge_onboarding_accept(
    body: dict[str, Any],
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """UPSERT ``coord.tenant_repo_profiles`` with ``profile_source='audit'``
    + the (possibly hand-edited) starter profile, then REGISTER the repo into
    ``coord.canonical_repos`` and provision it. Stamps ``coord.operator_audit``
    + publishes settings cache invalidation.

    Provisioning is a bare ``git init``, a full mirror clone of
    ``github_remote``, and a synchronous reconcile — the work that stops
    ``POST /agents/allocate`` answering ``409 repo_not_registered`` for a repo
    the tenant has just onboarded. Coord requires ``github_remote`` here and
    will not synthesize one.

    Success adds ``provisioning`` (per-step outcomes) and
    ``worktree_allocation`` (``enabled`` | ``blocked_no_remote`` |
    ``pending_first_reconcile``) to the response. Refusals are coord's typed
    codes: ``repo_not_in_tenant`` 403, ``repo_has_no_remote`` 422,
    ``repo_registered_to_another_tenant`` 409, ``repo_unenrolled`` 409 — passed
    through as a STRUCTURED detail (``structured_errors``) so the wizard can
    branch on ``error`` and render coord's ``hint``.
    """
    return await _proxy_coord_post(
        "/pr-merge/onboarding/accept",
        body,
        tenant_id=tenant_id,
        # NOT the module-wide 5s ``_COORD_TIMEOUT``: no read deadline, 5s to
        # connect. **Do not delete this override.** A mirror clone of any real
        # repository takes longer than five seconds, so the default turns every
        # SUCCESSFUL accept into a 504 and the operator never sees the
        # provisioning result. Same idiom as the SSE proxies below.
        timeout=httpx.Timeout(None, connect=5.0),
        structured_errors=True,
    )


# ---- Zero-touch onboarding doctor (P4 status page) ------------------------
#
# Coord's upstream path for the onboarding-doctor read. Kept in ONE constant
# so a coord-side path choice (`/coord/onboarding/doctor` was the alternate
# spelling under discussion) is a one-line fix here.
COORD_ONBOARDING_DOCTOR_PATH = "/pr-merge/onboarding/doctor"

# `owner/name` — exactly one slash, both segments non-empty and drawn from
# GitHub's slug alphabet. Rejects path traversal / query smuggling before the
# value rides coord's query string.
_OWNER_REPO_RE = re.compile(
    r"^[A-Za-z0-9](?:[A-Za-z0-9._-]*)/[A-Za-z0-9](?:[A-Za-z0-9._-]*)$"
)


@router.get("/pr-merge/onboarding/doctor")
async def get_pr_merge_onboarding_doctor(
    repo: str = Query(..., description="Repository as owner/name."),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Zero-touch onboarding checklist for one repo (tenant-scoped).

    Proxies coord's onboarding doctor (path in
    :data:`COORD_ONBOARDING_DOCTOR_PATH`). Response envelope (frozen
    contract, P4 zero-touch onboarding):

    ``{"repo": "owner/name", "checks": [{"id", "label", "status",
    "detail", "remediation"}], "summary": {"pass", "warn", "fail",
    "skip", "ready_to_land"}}``

    with coord's 11-check vocabulary ``tenant_mapped / repo_enrolled /
    repo_archived / profile_present / merge_enabled / config_yaml /
    bootstrap_pr / ci_workflow / ruleset_bypass / preset_covers_manifests /
    config_yml_current`` (ids are stable and append-only, but NOT positional
    -- key on ``id``, never on index) and ``status`` in
    ``pass|warn|fail|skip``. ``ready_to_land`` is the conjunction of 7 of
    them passing: ``tenant_mapped / repo_enrolled / profile_present /
    merge_enabled / bootstrap_pr / ci_workflow / ruleset_bypass``
    (``repo_archived``, ``config_yaml``, ``preset_covers_manifests`` and
    ``config_yml_current`` are not part of it). Backs the ``/admin/coord/onboarding-status``
    page (the GitHub App's post-install Setup URL target). Operator
    bearer forwarded; coord scopes by the bearer's tenant.
    """
    if not _OWNER_REPO_RE.match(repo):
        raise HTTPException(
            status_code=422,
            detail="repo must be in owner/name form",
        )
    return await _proxy_coord_get(
        COORD_ONBOARDING_DOCTOR_PATH,
        params={"repo": repo},
        tenant_id=tenant_id,
    )


# ---- Zero-touch onboarding: connected GitHub accounts summary -------------
#
# The account-level read backing the onboarding-status page's "Connected
# organizations" summary (the bare visit — no ``?code``, no ``?repo``). Coord
# returns every GitHub account bound to the operator's tenant with its enrolled
# repos (``merge_enabled`` + ``profile_source`` per repo), so a freshly-connected
# org with an empty ``repos`` list reads as success ("connected · no repositories
# enrolled yet") rather than a dead end. Kept in one constant so a coord-side
# path change is a one-line fix here.
COORD_ONBOARDING_ACCOUNTS_PATH = "/coord/onboarding/github-accounts"


@router.get("/pr-merge/onboarding/accounts")
async def get_pr_merge_onboarding_accounts(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """List the GitHub accounts connected to the caller's tenant (+ enrolled repos).

    Proxies coord's ``GET /coord/onboarding/github-accounts`` (TenantId-gated).
    Response envelope (coord-owned):

    ``{"accounts": [{"account_login", "account_type", "installation_id",
    "repos": [{"repo", "state", "merge_enabled", "merge_enabled_resolved",
    "merge_posture", "profile_source", "unenrolled_at", "unenrolled_by",
    "unenroll_reason"}]}]}``

    ``repos`` may be ``[]`` for a freshly-connected org. Per repo row (plan
    ``2026-09-05-tenant-onboarding-friction-and-multi-tenant-device-visibility``
    P2/P3):

      * ``state`` — ``"enrolled"`` (a live ``tenant_repos`` row) or
        ``"unenrolled"`` (only a ``tenant_repo_unenrollments`` tombstone
        remains; the enroll path skips it until it is restored).
      * ``merge_enabled`` — the RAW per-repo pin: ``true``/``false`` = pinned,
        ``null`` = inheriting. NOT the resolved verdict.
      * ``merge_enabled_resolved`` — the resolved verdict coord's own
        ``resolve_merge_enabled`` computes (tenant pause, then the pin, then the
        default) AND-ed with the tenant's ``auto_merge_enabled``; ``null`` on an
        unenrolled row.
      * ``merge_posture`` — the tier that decided it: ``"default"`` /
        ``"pinned_on"`` / ``"pinned_off"`` / ``"tenant_paused"`` /
        ``"auto_merge_off"``; ``null`` on an unenrolled row or an older coord.
      * ``unenrolled_at`` / ``unenrolled_by`` / ``unenroll_reason`` — the
        tombstone's who/when/why; all ``null`` on an enrolled row.

    Reuses the onboarding-doctor proxy's auth
    exactly: ``get_tenant_id`` resolves the operator and captures the caller's
    bearer, which ``_tenant_headers`` forwards so coord scopes the read to the
    operator's own tenant. ``_proxy_coord_get`` passes coord's status code
    through (a coord 4xx/5xx re-raises as an ``HTTPException`` with the same
    status).
    """
    return await _proxy_coord_get(COORD_ONBOARDING_ACCOUNTS_PATH, tenant_id=tenant_id)


# ---- Pending (installed-but-unbound) GitHub App installation lookup --------
#
# `coord.pending_installations` is written when the App is installed on an
# account no tenant owns yet (`github_accounts.rs` module doc: "record a
# pending_installations row and STOP"). The table has NO tenant column — a row
# is pending precisely because nobody owns it — so coord serves a KEYED read
# rather than a tenant-wide list: the caller names the installation id GitHub
# put in its Setup-URL redirect, or the org login it typed. `repo_count`, not
# the repo list, so a guessed key learns only "this org installed the App and
# when", which GitHub already shows any org member. Plan
# `2026-09-05-tenant-onboarding-friction-and-multi-tenant-device-visibility` P1.
COORD_ONBOARDING_PENDING_PATH = "/coord/onboarding/pending-installations"


@router.get("/pr-merge/onboarding/pending-installation")
async def get_pr_merge_onboarding_pending_installation(
    installation_id: int | None = None,
    account_login: str | None = None,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Look up ONE pending (installed-but-unbound) GitHub App installation.

    Proxies coord's ``GET /coord/onboarding/pending-installations`` keyed by
    EXACTLY ONE of ``installation_id`` / ``account_login`` (the query param is
    forwarded under the same name). Zero or both keys is a
    ``400 {"error": "exactly_one_key_required"}`` — answered here, with coord's
    own error shape, so the round-trip is not spent on a request coord would
    refuse identically. A blank ``account_login`` counts as absent.

    Response envelope (coord-owned)::

        {"pending": bool | null, "installation_id": int | null,
         "account_login": str | null, "account_type": str | null,
         "repo_count": int | null, "received_at": rfc3339 | null,
         "claimed_at": rfc3339 | null, "reason"?: str}

    Three readings, and the frontend keeps them apart:

      * ``pending: true`` — coord saw the install and no tenant has claimed it.
      * ``pending: false`` — either a row whose ``claimed_at`` is set (already
        connected) or no row at all (every other field ``null``: coord has not
        seen an install for that key).
      * ``pending: null`` — UNKNOWN: the ``pending_installations`` table is
        absent on this coord (``reason: "pending_installations_table_absent"``).
        Never rendered as "not installed".

    Same auth as the accounts read: ``get_tenant_id`` captures the caller's
    bearer, ``_tenant_headers`` forwards it, ``_proxy_coord_get`` passes coord's
    status through (a coord 4xx/5xx re-raises with the same status).
    """
    login = account_login.strip() if account_login is not None else None
    if not login:
        login = None
    if (installation_id is None) == (login is None):
        return JSONResponse(
            content={"error": "exactly_one_key_required"}, status_code=400
        )
    params: dict[str, Any] = (
        {"installation_id": installation_id}
        if installation_id is not None
        else {"account_login": login}
    )
    return await _proxy_coord_get(
        COORD_ONBOARDING_PENDING_PATH, params=params, tenant_id=tenant_id
    )


# ---- GitHub App public identity (for the user-authorization URL) ----------
#
# Backs the "already installed but unbound" connect path. GitHub issues a
# Setup-URL `code` only on a FRESH install, so an org that already has the App
# installed dead-ends: the claim's install-access gate needs a code and none is
# ever issued. The `login/oauth/authorize` endpoint issues a code regardless of
# install state, but the browser needs the App's `client_id` to build that URL.
# Coord already holds `GITHUB_APP_CLIENT_ID`, so we proxy it rather than adding
# a second copy of the config here (one source of truth; no new deploy env).
# The client_id is public by design — it rides in every OAuth URL. The SECRET
# never leaves coord.
COORD_ONBOARDING_GITHUB_APP_PATH = "/coord/onboarding/github-app"


@router.get("/pr-merge/onboarding/github-app")
async def get_pr_merge_onboarding_github_app(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """The GitHub App's public identity, for building an authorize URL.

    Proxies coord's ``GET /coord/onboarding/github-app``. Response envelope
    (coord-owned): ``{"app_slug", "client_id", "oauth_configured"}``, where
    ``client_id`` may be null and ``oauth_configured`` is false when coord has
    no OAuth creds — the UI hides the connect action rather than sending users
    into a flow that would 500 ``oauth_not_configured``.

    Returns no tenant-scoped data, but stays ``get_tenant_id``-gated like its
    onboarding siblings so the App's identity isn't served to anonymous callers.
    """
    return await _proxy_coord_get(
        COORD_ONBOARDING_GITHUB_APP_PATH,
        tenant_id=tenant_id,
    )


# ---- Zero-touch onboarding claim (Setup-URL OAuth code exchange) ----------
#
# The browser is redirected here post-install by GitHub's App Setup URL with
# ``?code=&installation_id=&setup_action=install``. The onboarding-status page
# POSTs the ``code`` + ``installation_id`` to this proxy, which forwards to
# coord's ``POST /coord/onboarding/github-accounts/claim`` (coord PR #901).
# Coord runs the GitHub OAuth code-exchange, verifies the operator can REACH
# the installation (its own `/user/installations` lists it), binds the account
# to the operator's Cognito tenant, and enrolls the installation's repos. That
# check proves MEMBERSHIP, not AUTHORITY — `/user/installations` carries no role
# field, so an ordinary org member passes it (plan
# `2026-08-01-onboarding-bind-requires-org-admin`, F8). Coord returns
# ``{ok, account_login, installation_id, tenant_id, enrolled}`` on success.
#
# This proxy uses the SAME operator auth + tenant/bearer propagation as the
# doctor GET above (``get_tenant_id`` → bearer forwarded via ``_tenant_headers``)
# so coord scopes the bind to the operator's own tenant. It PASSES coord's
# status code + JSON body straight through — a 403 ``installation_not_
# administered`` / 409 ``account_already_bound`` / 400 ``code_exchange_failed``
# / 500 ``oauth_not_configured`` must surface to the browser with its own
# status so the page can render the right message, NOT be collapsed to 500.
COORD_ONBOARDING_CLAIM_PATH = "/coord/onboarding/github-accounts/claim"

# ---- Connect-state mint (tenant-binds the connect flow before GitHub) ------
#
# Plan `2026-07-26-coord-onboarding-claim-caller-tenant-binding`. The claim
# above binds the GitHub account to the CALLER's bearer tenant, while the
# install-access check runs against whoever authorized the OAuth code — two
# values that were never cross-checked. The fix makes the destination tenant an
# intrinsic property of the connect flow: before sending the browser to
# GitHub, the initiating page mints a single-use, tenant-bound token from
# coord and rides it through GitHub's `state` round-trip; the claim forwards
# it back and coord binds to the TOKEN's tenant.
#
# This proxy is the only way the browser (and, later, the runner) can reach
# coord's mint: coord's `TenantId` extractor resolves solely from an operator
# Cognito context, so a device/agent JWT cannot call it directly — it has to
# come through here with the operator's bearer forwarded by `_tenant_headers`.
#
# Coord returns `{connect_state, expires_at}` with the plaintext token exactly
# once (only its sha256 is stored). Status + JSON body pass through verbatim,
# same as the claim proxy, so the page can distinguish "coord is down" from
# "you aren't allowed to mint".
COORD_ONBOARDING_CONNECT_STATE_PATH = "/coord/onboarding/connect-state"


class OnboardingConnectStateRequest(BaseModel):
    """Body for ``POST /pr-merge/onboarding/connect-state``.

    None of these fields selects a tenant — that still comes solely from the
    caller's auth. They pin what the *flow* is allowed to do, so the decision
    stops being a free parameter of the later claim.

    ``flow`` — ``connect`` (merge-orchestrator onboarding: bind + enroll) or
    ``runner-clone`` (clone-only: bind, no enrollment, no bootstrap PRs). Coord
    records it on the minted row and derives the claim's ``bind_only`` from it,
    rejecting a claim body that disagrees. Without it ``bind_only`` is chosen by
    whoever POSTs the claim (plan
    ``2026-07-26-coord-onboarding-claim-caller-tenant-binding`` §7.5 F2).

    **REQUIRED here, even though coord's own mint accepts it as optional.**
    Coord keeps it optional so a caller predating the field is not broken; this
    proxy is the ONLY door to that mint (coord's ``TenantId`` resolves solely
    from an operator Cognito context, so nothing reaches it except through
    here), so requiring it at the door is what makes "every minted row records
    a flow" true in practice rather than aspirational. Leaving it optional
    would hand the F2 attacker — by definition someone hand-crafting the
    request, not someone using the UI — a one-key bypass: POST ``{}``, get a
    flow-less row, then choose ``bind_only`` on the claim after all. There is
    no compatibility cost: the mint route ships in the same release as its only
    callers, so no deployed client posts a flow-less body.

    ``target_login`` / ``target_installation_id`` — which org/installation the
    token authorises, when that is known BEFORE the GitHub hop. It is known on
    the authorize (already-installed) path, where the user typed the org; it is
    NOT known on the fresh-install path, where GitHub names the installation
    only in its post-install redirect. Callers send nothing there rather than
    guess, and coord skips the target assertion for a row that records none.

    Both target fields are bounded here for the same fail-early reason as
    ``flow``: the browser validates them before the mint, but this route is
    directly reachable, and an out-of-range value should fail as a typed 422
    rather than as an opaque coord 400. For ``target_login`` that means a
    length + charset check — in particular excluding the ``~`` that delimits
    the GitHub ``state`` wire format. For ``target_installation_id`` it means
    an ``i64`` range check, because Python ints are unbounded and coord
    deserializes into ``i64``.

    The ``target_login`` pattern is deliberately looser than GitHub's own login
    rule — it permits consecutive hyphens and a trailing hyphen, neither of
    which is a real login. Coord and GitHub remain the authoritative check;
    this only excludes values that cannot be a login at all. (No lookahead, so
    it compiles under pydantic's default rust-regex engine, whose ``$`` is
    end-of-haystack — a trailing newline is rejected rather than tolerated.)
    """

    flow: Literal["connect", "runner-clone"]
    target_login: str | None = Field(
        default=None, max_length=39, pattern=r"^[A-Za-z0-9][A-Za-z0-9-]{0,38}$"
    )
    target_installation_id: int | None = Field(default=None, gt=0, le=2**63 - 1)


@router.post("/pr-merge/onboarding/connect-state")
async def post_pr_merge_onboarding_connect_state(
    body: OnboardingConnectStateRequest,
    tenant_id: UUID = Depends(get_tenant_id),
) -> JSONResponse:
    """Mint a single-use, tenant-bound connect-state token for a GitHub connect.

    Proxies coord's ``POST /coord/onboarding/connect-state``. The tenant is
    NEVER taken from the body: ``get_tenant_id`` resolves the caller and
    ``_tenant_headers`` forwards the operator's bearer, so coord records the
    row against *that* tenant and later binds the claim to it. The body only
    narrows what the flow may go on to do — see
    :class:`OnboardingConnectStateRequest`.

    Passes coord's status code and JSON body through verbatim (like the claim
    proxy, not the raising ``_proxy_coord_post`` helper) so the connect UI can
    surface a retryable, honest failure instead of a blank navigation to a
    stateless GitHub URL. httpx transport errors mirror the shared helpers
    (ConnectError → 502, TimeoutException → 504).
    """
    url = f"{settings.COORD_URL}{COORD_ONBOARDING_CONNECT_STATE_PATH}"
    headers = _tenant_headers(tenant_id)
    # `flow` is required, so it always rides. The target is forwarded only when
    # the caller actually supplied one — matching the claim proxy below, and
    # keeping "this flow named no target" (coord skips the assertion) cleanly
    # distinct from "this flow named a target" (coord asserts it).
    payload: dict[str, Any] = {"flow": body.flow}
    if body.target_login:
        payload["target_login"] = body.target_login
    if body.target_installation_id is not None:
        payload["target_installation_id"] = body.target_installation_id
    async with httpx.AsyncClient(timeout=_COORD_TIMEOUT) as client:
        try:
            resp = await client.post(url, json=payload, headers=headers)
        except httpx.ConnectError:
            raise _coord_unreachable()
        except httpx.TimeoutException:
            raise _coord_timeout(write=True)
    try:
        content = resp.json()
    except ValueError:
        content = {"detail": resp.text}
    return upstream_json_response(resp, upstream="coord", content=content)


class OnboardingClaimRequest(BaseModel):
    """Body for ``POST /pr-merge/onboarding/claim``.

    ``code`` — the short-lived GitHub OAuth code. Comes from EITHER the
    Setup-URL post-install redirect (fresh install) OR the
    ``login/oauth/authorize`` user-authorization callback (the only way to get
    a code for an org whose App is ALREADY installed — GitHub issues no
    Setup-URL code on a re-visit).

    ``installation_id`` / ``account_login`` — which installation to claim. The
    Setup-URL redirect carries ``installation_id``; the authorize callback
    carries neither, so that path names the org via ``account_login`` and coord
    resolves the id from the caller's own ``/user/installations``. Exactly one
    is required (coord 400s ``target_required`` otherwise); ``installation_id``
    wins if both are sent. NEITHER selects a tenant — the tenant always comes
    from the caller's auth — and coord 403s ``installation_not_administered``
    for an installation the caller cannot REACH, whichever key is used. That
    gate proves MEMBERSHIP, not AUTHORITY: ``/user/installations`` lists every
    install the caller can reach and carries no role field, so an ordinary org
    member passes it (plan ``2026-08-01-onboarding-bind-requires-org-admin``,
    F8). The wire code keeps its historical spelling.

    ``bind_only`` — when true, coord binds the account WITHOUT enrolling its
    repos (no bootstrap PRs); for the clone-only path. Defaults false =
    bind + enroll (today's behavior).

    ``connect_state`` — the single-use token minted by
    ``POST /pr-merge/onboarding/connect-state`` before the browser was sent to
    GitHub, round-tripped through GitHub's ``state`` param. Coord binds to
    the TOKEN's tenant (and requires the caller's own tenant to match), which
    is what stops a caller from binding an org into a tenant that never
    initiated the flow. Optional on this wire during the transition: coord
    enforces it behind ``COORD_REQUIRE_CONNECT_STATE`` (default off), so a web
    build that forwards it to a coord that predates the feature is simply
    ignored rather than rejected.

    Why ``account_login`` and ``connect_state`` are bounded here
    -----------------------------------------------------------

    Same fail-early reason as :class:`OnboardingConnectStateRequest`: the
    browser validates both before it ever POSTs, but this route is directly
    reachable, and an out-of-range value should fail as a typed 422 rather than
    as an opaque coord 400 (or, worse, ride through to coord unexamined).

    ``account_login`` gets the SAME bound + charset as its counterpart
    ``target_login`` — the two name the same kind of thing (a GitHub org/user
    login) and coord compares them, so a reader must not have to wonder which
    of the pair is checked. Like ``target_login`` the pattern is deliberately
    looser than GitHub's real login rule (it permits consecutive and trailing
    hyphens); coord and GitHub stay the authoritative check, and this only
    excludes values that cannot be a login at all — in particular the ``~``
    that delimits the GitHub ``state`` wire format.

    ``connect_state`` is the bearer-equivalent token on this body, and it was
    the more glaring of the two omissions: the *frontend* already asserts a
    charset on it (``WIRE_SAFE_TOKEN_RE = /^[A-Za-z0-9._-]+$/`` in
    ``lib/onboarding-connect-state.ts``), so the browser was stricter than the
    server-side proxy it posts to, which is backwards. The charset here mirrors
    that regex exactly — the two must agree, or a token the browser is willing
    to send would 422 here. The length cap is deliberately far above what coord
    can legitimately produce: coord stores a lowercase sha256 hex (64 chars, see
    ``hash_connect_state``), so 256 leaves room for a future token format
    without ever admitting an unbounded blob into a proxied request body.

    Neither pattern uses a lookahead, so both compile under pydantic's default
    rust-regex engine, whose ``$`` is end-of-haystack — a trailing newline is
    rejected rather than tolerated.
    """

    code: str
    installation_id: int | None = None
    account_login: str | None = Field(
        default=None, max_length=39, pattern=r"^[A-Za-z0-9][A-Za-z0-9-]{0,38}$"
    )
    bind_only: bool = False
    connect_state: str | None = Field(
        default=None, max_length=256, pattern=r"^[A-Za-z0-9._-]+$"
    )


@router.post("/pr-merge/onboarding/claim")
async def post_pr_merge_onboarding_claim(
    body: OnboardingClaimRequest,
    tenant_id: UUID = Depends(get_tenant_id),
) -> JSONResponse:
    """Self-serve onboarding: exchange the GitHub OAuth code + bind/enroll.

    Proxies coord's ``POST /coord/onboarding/github-accounts/claim`` (coord
    PR #901). Reuses the doctor proxy's auth exactly: ``get_tenant_id``
    resolves the operator and captures the caller's bearer, which
    ``_tenant_headers`` forwards to coord so coord binds the GitHub account
    to the operator's own Cognito tenant.

    Unlike the raising ``_proxy_coord_post`` helper (which collapses a coord
    4xx/5xx into an ``HTTPException`` whose body is a stringified ``detail``),
    this handler passes coord's status code AND JSON body through verbatim so
    the onboarding-status page can render a status-specific message:
    ``400 code_exchange_failed`` / ``400 target_required`` /
    ``403 installation_not_administered`` / ``409 account_already_bound`` /
    ``500 oauth_not_configured``. httpx transport errors mirror the shared
    helpers (ConnectError → 502, TimeoutException → 504).
    """
    url = f"{settings.COORD_URL}{COORD_ONBOARDING_CLAIM_PATH}"
    headers = _tenant_headers(tenant_id)
    # Send only the target key the caller actually supplied. Coord treats a
    # present-but-null `installation_id` as absent, but omitting it keeps the
    # wire shape honest about which flow ran and lets coord's `target_required`
    # 400 fire on a genuinely empty body.
    payload: dict[str, Any] = {
        "code": body.code,
        "bind_only": body.bind_only,
    }
    if body.installation_id is not None:
        payload["installation_id"] = body.installation_id
    if body.account_login:
        payload["account_login"] = body.account_login
    # Omit rather than send null when the caller has no token: coord's
    # `COORD_REQUIRE_CONNECT_STATE` distinguishes "absent" from "present but
    # unresolvable", and an explicit null would blur the two.
    if body.connect_state:
        payload["connect_state"] = body.connect_state
    async with httpx.AsyncClient(timeout=_COORD_TIMEOUT) as client:
        try:
            resp = await client.post(url, json=payload, headers=headers)
        except httpx.ConnectError:
            raise _coord_unreachable()
        except httpx.TimeoutException:
            raise _coord_timeout(write=True)
    # Pass coord's status code + JSON body straight through. Fall back to a
    # wrapped raw body if coord ever returns a non-JSON payload.
    try:
        content = resp.json()
    except ValueError:
        content = {"detail": resp.text}
    return upstream_json_response(resp, upstream="coord", content=content)


# ---- Zero-touch onboarding: enroll an already-connected installation ------
#
# The "Enroll / Sync repositories" button on the Connected Organizations card.
# The claim path (above) only fires for a FRESH GitHub App install (the Setup-URL
# `?code=` redirect), so an org whose App is already installed has no UI trigger
# to enroll its repos — it dead-ends at "connected · no repositories enrolled
# yet". This proxy fronts coord's already-existing enroll endpoint so that org
# can be enrolled (or re-synced to pick up newly-added repos) in one click.
#
# Coord's `POST /coord/onboarding/installations/:installation_id/enroll` runs its
# authorization prologue SYNCHRONOUSLY (it verifies the installation is mapped to
# the caller's active tenant BEFORE any side effect — fail-closed), then
# `tokio::spawn`s the per-repo enrollment (signature probes, dry-run profile
# writes, `tenant_repos` upserts, the one-time "🍕 Enable qontinui" bootstrap PR
# — all idempotent) and returns `202 {"enrolled": "spawned", "tenant_id", "installation_id"}`
# IMMEDIATELY. There is deliberately NO `repos` array — the list isn't known at
# response time; the UI re-polls the accounts endpoint to learn the enrolled
# repos. Error shapes surface with their own status: `403 installation_not_
# owned_by_tenant`, `404 installation_not_mapped`, `500`.
COORD_ENROLL_PATH = "/coord/onboarding/installations/{installation_id}/enroll"


@router.post("/pr-merge/onboarding/installations/{installation_id}/enroll")
async def post_pr_merge_onboarding_enroll(
    installation_id: int,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> JSONResponse:
    """Enroll (or re-sync) an already-connected GitHub App installation's repos.

    Proxies coord's ``POST /coord/onboarding/installations/{installation_id}/enroll``,
    substituting ``installation_id`` into the coord path. Backs the
    "Enroll / Sync repositories" button on the Connected Organizations card,
    which closes the "connected · no repositories enrolled yet" dead end for an
    org whose App is already installed (the Setup-URL ``?code=`` claim can never
    fire for it) and doubles as a manual re-sync to pick up newly-added repos.

    Authz — ``require_coord_tenant_admin`` (admin in the ACTIVE tenant), NOT the
    looser ``get_tenant_id``: enrolling opens bootstrap PRs and writes repo
    profiles, a consequential write, matching the settings-write posture. coord
    re-validates the active-tenant override server-side (defense-in-depth).

    Contract — coord's authz prologue runs synchronously, then it spawns the
    per-repo enrollment and returns immediately, so this handler keeps the
    default 5s ``_COORD_TIMEOUT`` (no per-route bump — the slow per-repo GitHub
    round-trips happen off-connection):
      * ``202 {"enrolled": "spawned", "tenant_id", "installation_id"}`` — spawned;
        the UI re-polls ``GET /pr-merge/onboarding/accounts`` to see the repos.
        There is NO ``repos`` array in this response.
      * ``403 installation_not_owned_by_tenant`` — the installation is bound to a
        different tenant.
      * ``404 installation_not_mapped`` — the installation isn't bound to any
        tenant (connect it first).
      * ``500`` — coord-side failure.

    Like the claim proxy, this passes coord's status code AND JSON body through
    VERBATIM (not via ``_proxy_coord_post``, which stringifies a ≥400 body into
    ``HTTPException.detail`` and would rewrite the ``202`` to ``200``) so the
    frontend can render coord's ``error`` code and keep the ``202`` distinct.
    httpx transport errors mirror the shared helpers (ConnectError → 502,
    TimeoutException → 504).
    """
    url = (
        f"{settings.COORD_URL}"
        f"{COORD_ENROLL_PATH.format(installation_id=installation_id)}"
    )
    headers = _tenant_headers(tenant_id)
    async with httpx.AsyncClient(timeout=_COORD_TIMEOUT) as client:
        try:
            resp = await client.post(url, headers=headers)
        except httpx.ConnectError:
            raise _coord_unreachable()
        except httpx.TimeoutException:
            raise _coord_timeout(write=True)
    # Pass coord's status code + JSON body straight through. Fall back to a
    # wrapped raw body if coord ever returns a non-JSON payload.
    try:
        content = resp.json()
    except ValueError:
        content = {"detail": resp.text}
    return upstream_json_response(resp, upstream="coord", content=content)


# ---- Re-enroll (restore) a deliberately un-enrolled repo --------------------
#
# Un-enrolling a repo deletes its `tenant_repos` row and leaves a
# `coord.tenant_repo_unenrollments` tombstone; while the tombstone stands the
# installation enroll path SKIPS the repo (logged coord-side, omitted from the
# result — the enroll route's `202` cannot report it). Coord's
# `POST /coord/onboarding/repos/{owner/name}/restore` clears the tombstone and
# re-runs the installation enroll for that repo — the two steps MCP
# `coord_onboard_unenroll_repo {restore: true}` + `coord_onboard_enroll_installation`
# perform. Plan
# `2026-09-05-tenant-onboarding-friction-and-multi-tenant-device-visibility` P3.
COORD_RESTORE_REPO_PATH = "/coord/onboarding/repos/{repo}/restore"

# `owner/name` — one slash, both halves non-empty, GitHub's own character set.
# Anything else is refused here rather than forwarded into coord's path.
_RESTORE_REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")


@router.post("/pr-merge/onboarding/repos/{repo:path}/restore")
async def post_pr_merge_onboarding_restore_repo(
    repo: str,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> JSONResponse:
    """Clear a repo's un-enrollment tombstone and re-enroll it.

    Proxies coord's ``POST /coord/onboarding/repos/{owner/name}/restore``
    (body-less), substituting the ``owner/name`` path param verbatim — it is a
    ``{repo:path}`` here because it carries a slash. Backs the "Re-enroll"
    action on an un-enrolled row of the Connected Organizations card.

    Authz — ``require_coord_tenant_admin``, exactly like the enroll proxy: a
    restore re-opens enrollment (profile writes, a possible bootstrap PR), a
    consequential write.

    Contract — coord clears the tombstone synchronously, spawns the enroll, and
    answers immediately (default ``_COORD_TIMEOUT``):
      * ``202 {"restored": bool, "enrolled": "spawned", "installation_id", "repo"}``
        — the UI re-polls ``GET /pr-merge/onboarding/accounts`` until the row
        flips from ``state: "unenrolled"`` to ``"enrolled"``.
      * ``404 {"error": "no_installation_for_owner", "owner", "restored": bool}``
        — no App installation is bound to the repo's owner (``restored`` says
        whether the tombstone was cleared anyway).
      * ``400 {"error": "invalid_repo"}`` — answered HERE for a path that is
        not ``owner/name``; nothing reaches coord.

    Coord's status code AND JSON body pass through VERBATIM (not via
    ``_proxy_coord_post``, which would stringify a ≥400 body and rewrite the
    ``202`` to ``200``). Transport errors mirror the shared helpers
    (ConnectError → 502, TimeoutException → 504).
    """
    if not _RESTORE_REPO_RE.match(repo):
        return JSONResponse(content={"error": "invalid_repo"}, status_code=400)
    url = f"{settings.COORD_URL}{COORD_RESTORE_REPO_PATH.format(repo=repo)}"
    headers = _tenant_headers(tenant_id)
    async with httpx.AsyncClient(timeout=_COORD_TIMEOUT) as client:
        try:
            resp = await client.post(url, headers=headers)
        except httpx.ConnectError:
            raise _coord_unreachable()
        except httpx.TimeoutException:
            raise _coord_timeout(write=True)
    try:
        content = resp.json()
    except ValueError:
        content = {"detail": resp.text}
    return upstream_json_response(resp, upstream="coord", content=content)


# ---- Un-enroll ("stop governing") an enrolled repo --------------------------
#
# The inverse of the restore above, on the same card: the "Stop governing"
# control on an ENROLLED row of the Connected Organizations card (plan
# `2026-11-08-coord-keeps-governing-repos-a-narrowed-installation-dropped`
# Phase 8, D6). Coord's one HTTP removal door is `DELETE
# /coord/canonical-repos?repo=` (`canonical_repos::delete_deregister`, a thin
# transport over `pr_merge::unenroll::unenroll_repo`): it deletes the caller
# tenant's governance rows for the repo and writes the
# `coord.tenant_repo_unenrollments` tombstone that keeps the installation
# enroll path from putting the repo straight back. Coord gates it on
# `strategy_admin` (an operator's `admin` role in the tenant coord resolves).
# The same plan's Phase 7 gives that door an optional `reason` query parameter,
# recorded on the tombstone; a coord that predates it ignores the parameter,
# and its tombstone then records no reason.
#
# The tenant is the one the operator is LOOKING AT. `_tenant_headers` forwards
# the bearer and `X-Qontinui-Active-Tenant`, so the write lands in the selected
# tenant; the 2026-11-08 cleanup that called coord without that header wrote 35
# tombstones into the operator's HOME tenant instead (plan, Why).
COORD_CANONICAL_REPOS_PATH = "/coord/canonical-repos"

#: The longest un-enrollment reason this proxy forwards, counted after
#: trimming. Coord stores the tombstone's ``reason`` as free text with no
#: bound of its own; the cap is a TRANSPORT bound, because the reason travels
#: to coord in the query string (the parameter plan Phase 7 adds): 500
#: characters stay under an 8 KiB request line even when every character is a
#: 4-byte one, percent-encoded. The frontend input carries the same cap
#: (``ConnectedOrgsUnenroll.tsx``).
UNENROLL_REASON_MAX = 500

#: Timeout for the un-enroll write. Coord answers only after the removal's
#: transaction commits, and that transaction first waits for the
#: per-(tenant, repo) advisory lock an enrollment of the same repo also takes
#: (``pr_merge::unenroll::lock_key``) — and, once plan Phase 7 lands, for the
#: per-repo tenancy key ahead of it. At the 5s small-read budget the "may have
#: landed" 504 would be an ordinary outcome of that contention rather than an
#: exceptional one. 30s stays under the frontend's 60s request default, so the
#: proxy's own 504 envelope still reaches the page.
_COORD_UNENROLL_WRITE_TIMEOUT = httpx.Timeout(30.0, connect=5.0)

#: The ``reason`` query parameter as the schema publishes it: REQUIRED, because
#: the route never runs without one. FastAPI is told the parameter is optional
#: (and to leave it out of the schema) only so that a missing reason reaches the
#: handler's ``400 reason_required`` instead of FastAPI's own 422; this entry,
#: merged in through ``openapi_extra``, is what the snapshots and the generated
#: types read.
_UNENROLL_REASON_PARAMETER: dict[str, Any] = {
    "name": "reason",
    "in": "query",
    "required": True,
    "description": (
        "Why coord stops governing the repository, recorded on the "
        "un-enrollment tombstone. Required and non-blank; at most "
        f"{UNENROLL_REASON_MAX} characters after trimming."
    ),
    "schema": {"type": "string", "minLength": 1, "title": "Reason"},
}


@router.delete(
    "/pr-merge/onboarding/repos/{repo:path}",
    status_code=204,
    openapi_extra={"parameters": [_UNENROLL_REASON_PARAMETER]},
)
async def delete_pr_merge_onboarding_repo(
    repo: str,
    reason: str | None = Query(None, include_in_schema=False),
    tenant_id: UUID = Depends(require_coord_tenant_admin_target),
) -> Response:
    """Stop governing an enrolled repo: un-enroll it with a recorded reason.

    Proxies coord's ``DELETE /coord/canonical-repos?repo=<owner/name>``, the
    door ``coord_onboard_unenroll_repo`` shares one core with, and sends the
    reason beside it as ``reason`` (read by coord from plan Phase 7 on). The
    ``owner/name`` path param carries a slash, so it is a ``{repo:path}`` here
    (the restore route's shape); it travels to coord as the ``repo`` query
    parameter. Backs the "Stop governing" action on an enrolled row of the
    Connected Organizations card; the row's undo is Re-enroll (the restore
    route above), on the same card.

    Authz — ``require_coord_tenant_admin_target``: admin IN THE ACTIVE TENANT,
    the tenant the write lands in. Coord re-checks its own, stricter bar
    (``strategy_admin``) on the forwarded bearer and refuses with ``403
    strategy_admin_required``.

    Refused HERE, with nothing sent to coord:
      * ``400 {"error": "invalid_repo"}`` — the path is not ``owner/name``;
      * ``400 {"error": "reason_required"}`` — no reason, or only whitespace.
        Un-enrolling is sticky and silent (the repo stops appearing wherever
        coord lists governed repos), so the WHY is required at this door, where
        coord itself treats it as optional (``coord_onboard_unenroll_repo``
        today, the HTTP door's ``reason`` from plan Phase 7);
      * ``400 {"error": "reason_too_long", "max_length": <cap>}`` — over
        :data:`UNENROLL_REASON_MAX` after trimming.

    Coord's answers:
      * ``204`` — the tenant's governance rows were removed and the tombstone
        written. Answered here as a BODILESS ``204``: not through
        ``_proxy_coord_delete``, which turns a ``204`` into ``200 {"status":
        "ok"}``, and not as the JSON response the verbatim helper builds for
        it (``_proxy_coord_verbatim`` wraps coord's empty body as ``{"detail":
        ""}``, a recorded oddity of that helper's characterization suite,
        ``tests/test_coord_proxy_contract.py``), because a 204 carries no
        content;
      * ``404 {"error": "repo not found: <repo>", "tombstoned": bool, "note":
        str}`` — nothing of the caller tenant's was removed. ``tombstoned``
        says whether a suppression was written anyway and ``note`` says what
        that means for the tenant; both pass through VERBATIM, whatever coord
        sends, because their meaning moves with coord (plan Phase 7 answers
        ``tombstoned: false`` for a tenant that does not govern the repo);
      * any other refusal (``403 strategy_admin_required``, ``400``, ``500``)
        — status and body verbatim.

    Transport failures are the web's own refusals (``_proxy_coord_verbatim``):
    ``502 coord_unreachable`` (coord never saw the request), ``504
    coord_write_timeout`` / ``answer_lost`` (the removal may have been
    applied — re-read before retrying).
    """
    if not _RESTORE_REPO_RE.match(repo):
        return JSONResponse(content={"error": "invalid_repo"}, status_code=400)
    text = (reason or "").strip()
    if not text:
        return JSONResponse(content={"error": "reason_required"}, status_code=400)
    if len(text) > UNENROLL_REASON_MAX:
        return JSONResponse(
            content={"error": "reason_too_long", "max_length": UNENROLL_REASON_MAX},
            status_code=400,
        )
    resp = await _proxy_coord_verbatim(
        "DELETE",
        COORD_CANONICAL_REPOS_PATH,
        tenant_id=tenant_id,
        params={"repo": repo, "reason": text},
        timeout=_COORD_UNENROLL_WRITE_TIMEOUT,
    )
    if resp.status_code == 204:
        return Response(status_code=204)
    return resp


# ---- Per-repo tenant bindings (list / bind / unbind) ------------------------
#
# A binding makes one repo governed by a tenant other than its GitHub org's
# tenant (plan `2026-10-17-per-repo-tenant-binding-overrides-the-org-tenant`,
# Phase 7, D8). Coord owns the table and every authorization decision: the
# operator arm `GET/POST/DELETE /coord/onboarding/repo-bindings` resolves the
# ACTIVE tenant from the forwarded bearer + `X-Qontinui-Active-Tenant`, lists
# only bindings where that tenant is the bound tenant or the org's tenant, and
# re-checks admin in BOTH tenants for a bind (D4 O4) and in the bound OR the
# org tenant for an unbind (D4 rule 2). This proxy adds the web-side
# active-tenant admin gate and nothing else.
#
# Every coord answer passes through with its status and body unchanged (and,
# for `503 schema_settling`, its `Retry-After` header), so the page can name
# the code and read its extras. The contract is qontinui-coord#3522's
# `BindingError` (`repo_tenant_binding/mod.rs`): `400 invalid_repo` /
# `invalid_reason` / `invalid_decision_ref` / `invalid_target_tenant`; `403
# caller_tenant_not_a_party`, `not_admin_in_both_tenants` (+ `failed_side`,
# `failed_tenant`), `not_admin_in_bound_or_org_tenant`; `404
# tenant_not_found` (+ `tenant_id`) / `binding_not_found` (+ `repo`); `409
# in_flight_merge_proposals` (+ `proposal_ids`) / `tenancy_changed`; `422
# org_unbound` (+ `org`, `remedy`); `500 authz_lookup_failed` /
# `repo_binding_read_failed` / `repo_binding_write_failed` (the transaction
# failed before its commit and rolled back; its body carries `"rolled_back":
# true`, the marker the page reads as "nothing was written") /
# `repo_binding_commit_unknown` (the commit failed, so the write may have
# landed — re-read before retrying; never `rolled_back`); `503
# migration_pending` (+ `missing`) /
# `schema_settling` (bind only: + `retry_after_secs`, `live_replicas`,
# `not_ready_replicas`) / `coord_db_unavailable`. Coord's operator-layer
# refusals before the core (no operator context, the `admin` role gate,
# `operator_principal_required`) pass through the same way. The web's own
# transport refusals (`_proxy_coord_verbatim`) sit beside them.
COORD_REPO_BINDINGS_PATH = "/coord/onboarding/repo-bindings"

#: Timeout for a bind / unbind. Neither is a small read: before answering,
#: coord runs the fleet census, a tenancy read, up to three admin lookups and a
#: target-exists read, then a row-locking move across three tables plus audit
#: and notification rows (and possibly an enrollment spawn). At the 5s read
#: budget the "may have landed" 504 would be an ordinary outcome rather than an
#: exceptional one. 30s stays under the frontend's 60s request default, so the
#: proxy's own 504 envelope still reaches the page.
_COORD_REPO_BINDING_WRITE_TIMEOUT = httpx.Timeout(30.0, connect=5.0)


#: Length caps on the binding bodies. Like :class:`OnboardingClaimRequest`'s,
#: they only keep an unbounded blob out of a proxied request body — coord stays
#: the authoritative check on every value, so nothing here is a pattern, and no
#: cap is tighter than coord's own. ``repo`` admits every spelling coord
#: normalizes (``owner/name``, a ``.git`` suffix, a github.com URL: GitHub's
#: 39-char login + ``/`` + its 100-char name + the URL prefix and suffix).
#: ``reason`` and ``decision_ref`` are coord's 2000 characters AFTER trimming
#: (``MAX_TEXT_CHARS``), so they are stripped before the cap is applied.
#: ``target_tenant`` is a uuid string, capped generously. The frontend form
#: accepts ``owner/name`` only, with its own caps (``RepoTenantBindings.tsx``).
REPO_BINDING_REPO_MAX = 256
REPO_BINDING_TEXT_MAX = 2000
REPO_BINDING_TENANT_MAX = 64

#: Coord's ``reason`` / ``decision_ref`` bound: whitespace is trimmed first,
#: then at most 2000 characters (coord ``repo_tenant_binding::reason_text``).
_RepoBindingText = Annotated[
    str, StringConstraints(strip_whitespace=True, max_length=REPO_BINDING_TEXT_MAX)
]


class RepoBindRequest(BaseModel):
    """Body for ``POST /pr-merge/onboarding/repo-bindings`` (coord ``BindRequest``).

    ``repo`` is ``owner/name`` (a ``.git`` suffix or a github.com URL is
    accepted too); coord normalizes it to its lowercase key and answers ``400
    invalid_repo`` for anything else. ``target_tenant`` is the tenant uuid the
    repo is bound to; it is a plain string here so a malformed value reaches
    coord and comes back as coord's own ``400 invalid_target_tenant`` rather
    than a web-side validation shape. ``reason`` (required, non-blank — coord
    decides blankness) is recorded on the binding and in the audit rows coord
    writes per affected tenant; ``decision_ref`` is optional free text, and
    coord reads a blank one as absent. Each field is length-capped (see
    ``REPO_BINDING_*_MAX``) no tighter than coord: an over-long value is a
    web-side 422, never forwarded.
    """

    repo: str = Field(max_length=REPO_BINDING_REPO_MAX)
    target_tenant: str = Field(max_length=REPO_BINDING_TENANT_MAX)
    reason: _RepoBindingText
    decision_ref: _RepoBindingText | None = None


class RepoUnbindRequest(BaseModel):
    """Body for ``DELETE /pr-merge/onboarding/repo-bindings`` (coord ``UnbindRequest``).

    Unbinding returns governance to the org's tenant. ``reason`` is required
    and must be non-blank; coord enforces that and records it in the audit.
    Both fields carry the bind body's length caps.
    """

    repo: str = Field(max_length=REPO_BINDING_REPO_MAX)
    reason: _RepoBindingText


@router.get("/pr-merge/onboarding/repo-bindings")
async def get_pr_merge_onboarding_repo_bindings(
    repo: str | None = Query(
        None, description="Narrow the list to one `owner/name` repository."
    ),
    tenant_id: UUID = Depends(require_coord_tenant_admin_target),
) -> JSONResponse:
    """List the repo-tenant bindings visible to the active tenant.

    Proxies coord's ``GET /coord/onboarding/repo-bindings[?repo=]``. The 200
    body is ``{"bindings": [...], "measured_at": <rfc3339>}``; each binding
    carries ``caller_side: "bound" | "org"`` — whether the active tenant is the
    tenant the repo is bound TO, or the tenant of the org it was bound AWAY
    from. ``repo`` is forwarded only when supplied. Status + body verbatim.
    """
    params = {"repo": repo} if repo is not None else None
    return await _proxy_coord_verbatim(
        "GET", COORD_REPO_BINDINGS_PATH, tenant_id=tenant_id, params=params
    )


@router.post("/pr-merge/onboarding/repo-bindings")
async def post_pr_merge_onboarding_repo_binding(
    body: RepoBindRequest,
    tenant_id: UUID = Depends(require_coord_tenant_admin_target),
) -> JSONResponse:
    """Bind a repo to a tenant (or rebind it to another one).

    Proxies coord's ``POST /coord/onboarding/repo-bindings``. Coord moves the
    repo's ``tenant_repos`` / profile / canonical rows, writes the binding, one
    audit row per affected tenant and an operator notification, and answers
    ``{repo, from_tenant, to_tenant, governed_by: "binding", moved:
    {tenant_repos, profile, canonical}, binding_written, binding_deleted,
    tombstone_cleared, audit_ids, notified, idempotent, enrollment_spawned}``;
    a repeated bind answers ``idempotent: true`` with nothing written.
    ``decision_ref`` is omitted from the wire when absent. Status, body and
    ``Retry-After`` verbatim (``503 schema_settling`` is a bind-only refusal).
    """
    return await _proxy_coord_verbatim(
        "POST",
        COORD_REPO_BINDINGS_PATH,
        tenant_id=tenant_id,
        timeout=_COORD_REPO_BINDING_WRITE_TIMEOUT,
        json_body=body.model_dump(exclude_none=True),
    )


@router.delete("/pr-merge/onboarding/repo-bindings")
async def delete_pr_merge_onboarding_repo_binding(
    body: RepoUnbindRequest,
    tenant_id: UUID = Depends(require_coord_tenant_admin_target),
) -> JSONResponse:
    """Unbind a repo, returning its governance to the org's tenant.

    Proxies coord's ``DELETE /coord/onboarding/repo-bindings`` with the body
    ``{repo, reason}``. An admin of either the bound tenant (release) or the
    org's tenant (reclaim) may unbind; coord decides. The 200 body has the
    bind response's shape with ``governed_by: "org"`` and ``binding_deleted:
    true``; ``404 binding_not_found`` when there is no binding visible to the
    active tenant. Status + body verbatim.
    """
    return await _proxy_coord_verbatim(
        "DELETE",
        COORD_REPO_BINDINGS_PATH,
        tenant_id=tenant_id,
        timeout=_COORD_REPO_BINDING_WRITE_TIMEOUT,
        json_body=body.model_dump(),
    )


# ---- Coord device pairing — Step 1 of the onboarding wizard -------------
#
# The wizard's Pair Device step (``MergeOrchestrationOnboarding.tsx``,
# ``startPairing``) fires this route. Coord's ``POST /coord/devices/pair-start``
# (``qontinui-coord/crates/coord/src/routes_phase3.rs::post_pair_start``) is
# a PUBLIC route whose ``PairStartRequest`` struct requires ``tenant_id`` in
# the BODY at deserialization time. This proxy resolves the operator's home
# tenant from the authenticated bearer chain and injects it into the body
# BEFORE forwarding, so the frontend never has to know or pass the
# tenant_id. This is the only existing operations proxy that mutates the
# body instead of forwarding it verbatim.
#
# That injected tenant is a REQUEST, not the enforcement point: pair-start
# is anonymous on coord (the runner bootstrap), so coord proves membership
# at ``pair-complete`` against the caller it verified there
# (``pairing_auth`` — plan
# ``2026-09-04-pair-complete-mints-a-device-jwt-for-any-caller``).
#
# Note: there is intentionally NO ``pair-complete`` proxy HERE. The browser
# flow completes through ``devices.py::pair_confirm`` (the ``/connect-runner``
# page posts there), which sends coord the web service token +
# ``X-Qontinui-User-Id``. The runner never calls ``pair-complete`` itself
# (``qontinui-runner/src-tauri/src/pair.rs::pair_via_browser`` reads the JWT
# off the callback redirect); the wizard never invokes it either.


@router.post("/coord/devices/pair-start")
async def post_coord_devices_pair_start(
    body: dict[str, Any],
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Proxy POST /coord/devices/pair-start with server-injected tenant_id.

    Coord's pair-start is a public route whose PairStartRequest requires
    tenant_id in the body (``routes_phase3.rs::PairStartRequest``). This
    proxy resolves the operator's home tenant via get_tenant_id and
    injects it into the body before forwarding, so the frontend never has
    to know or pass the tenant_id. Coord treats it as a request and proves
    the completing user's membership at pair-complete.
    """
    body["tenant_id"] = str(tenant_id)
    return await _proxy_coord_post(
        "/coord/devices/pair-start",
        body,
        tenant_id=tenant_id,
    )


# ---- PR Merge Orchestrator Phase 8 D8.6 — Suggestions inbox ------------


@router.get("/pr-merge/suggestions")
async def get_pr_merge_suggestions(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """List pending drift-suggestion + audit-stale alerts for the
    calling tenant. Drives the MergeTrain "Suggestions" section.
    """
    return await _proxy_coord_get(
        "/pr-merge/suggestions",
        tenant_id=tenant_id,
    )


@router.post("/pr-merge/suggestions/{alert_id}/accept")
async def post_pr_merge_suggestion_accept(
    alert_id: int,
    body: dict[str, Any] | None = None,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Apply the suggestion's ``proposed_diff`` to settings + resolve
    the alert + write a ``drift_suggestion_accepted`` user_override
    row (closes the feedback loop).
    """
    return await _proxy_coord_post(
        f"/pr-merge/suggestions/{alert_id}/accept",
        body or {},
        tenant_id=tenant_id,
    )


@router.post("/pr-merge/suggestions/{alert_id}/reject")
async def post_pr_merge_suggestion_reject(
    alert_id: int,
    body: dict[str, Any] | None = None,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Resolve the alert with ``resolution_action='rejected'`` + write
    a ``drift_suggestion_rejected`` user_override row (signal: don't
    re-propose this kind for N days).
    """
    return await _proxy_coord_post(
        f"/pr-merge/suggestions/{alert_id}/reject",
        body or {},
        tenant_id=tenant_id,
    )


@router.post("/pr-merge/suggestions/{alert_id}/mute")
async def post_pr_merge_suggestion_mute(
    alert_id: int,
    body: dict[str, Any] | None = None,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Mute the suggestion kind for ``body.days`` days (default 30).
    Stored in ``coord.tenant_merge_settings.suggestion_mutes`` JSONB.
    """
    return await _proxy_coord_post(
        f"/pr-merge/suggestions/{alert_id}/mute",
        body or {},
        tenant_id=tenant_id,
    )


# ---- Merge-enablement substrate proxies ------------------------------------
#
# Two endpoints proxying the coord-side ``src/pr_merge/rollout_routes.rs``
# (merge-enablement + kill-switch) + ``src/pr_merge/slo_routes.rs`` (SLO
# dashboard). Both tenant-scoped via the ``X-Qontinui-Tenant-Id`` header.
#
# The substrate underneath is a BOOLEAN, not the retired ``rollout_state``
# tri-state (plan `2026-07-29-retire-merge-rollout-tristate-and-fix-the-dead-
# kill-switch`):
#
# - ``coord.tenant_repo_profiles.merge_enabled`` — per-repo pin, default
#   ``true``. ``NULL`` means "not pinned" (inherit).
# - ``coord.tenant_merge_settings.merge_paused`` — a tenant-wide latch that
#   DOMINATES every per-repo value. This is what the kill switch sets, and
#   what makes it work: the old kill switch wrote a tenant-tier
#   ``rollout_state`` that every per-repo row outranked, so it reported
#   success and stopped nothing.
#
# ``dry_run`` / ``shadow`` / ``live`` no longer exist anywhere on this wire.


@router.post("/pr-merge/kill-switch")
async def post_pr_merge_kill_switch(
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Emergency-stop: latch ``merge_paused`` so nothing real-pushes.

    Body shape (unchanged — ``reason`` is REQUIRED and must be non-blank)::

        {
            "scope": "tenant" | "repo:<owner/name>",
            "reason": "<operator's stated reason>"
        }

    Coord:
    1. Verifies the tenant owns the repo (when scope=repo).
    2. Sets ``coord.tenant_merge_settings.merge_paused=true`` (scope=tenant)
       or ``coord.tenant_repo_profiles.merge_enabled=false`` (scope=repo).
       The tenant-wide pause DOMINATES every per-repo pin, so it cannot be
       outranked the way the retired tenant-tier ``rollout_state`` was.
    3. Invalidates the settings cache (process-local + Redis pubsub).
    4. INSERTs a ``coord.user_overrides(override_kind=
       'kill_switch_activated')`` row.
    5. INSERTs a ``coord.alerts(kind='kill_switch_fired',
       severity='warning')`` row.
    6. Stamps ``auth_sso::audit_mutation``.

    Returns the same body as ``/pr-merge/merge-enabled``:
    ``{ "scope", "previous_merge_enabled", "merge_enabled",
    "affected_repos" }``.
    """
    return await _proxy_coord_post(
        "/pr-merge/kill-switch",
        body,
        tenant_id=tenant_id,
    )


@router.post("/pr-merge/merge-enabled")
async def post_pr_merge_merge_enabled(
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Pin (or clear) merge enablement for the tenant or one repo.

    Body shape::

        {
            "scope": "tenant" | "repo:<owner/name>",   # optional, default tenant
            "enabled": true | false | null,            # REQUIRED key
            "reason": "<operator's stated reason>"     # optional
        }

    ``enabled`` is a REQUIRED key — omitting it is a 400, so "I forgot to
    send it" can never read as "clear the pin". ``true``/``false`` pin the
    value; ``null`` clears the pin back to inherit and is accepted at
    **repo scope only** (``scope="tenant"`` with ``enabled=null`` is a 400 —
    there is no tier above the tenant to inherit from).

    Coord:
    1. Verifies the tenant owns the repo (when scope=repo).
    2. UPSERTs the per-tenant or per-repo ``merge_enabled`` (a
       never-configured repo is created rather than no-op'd), or NULLs it
       for the clear form.
    3. Invalidates the settings cache + writes a
       ``coord.user_overrides`` audit row.

    Coord additionally rejects non-interactive bearers on this mutation
    (``403 non_interactive_write_forbidden``) — enabling merges is reserved
    for a logged-in dashboard session, which is exactly what this proxy
    forwards.

    Returns ``{ "scope", "previous_merge_enabled", "merge_enabled",
    "affected_repos" }``.
    """
    return await _proxy_coord_post(
        "/pr-merge/merge-enabled",
        body,
        tenant_id=tenant_id,
    )


@router.get("/pr-merge/slo")
async def get_pr_merge_slo(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Per-tenant SLO dashboard — per-(tenant, repo) metrics over the
    last 7/30 days.

    Returns ``{ "tenant_id", "repos": [...], "kill_switch_history_last_30d":
    [...], "generated_at" }`` where each repo carries ``merge_enabled`` (the
    RESOLVED boolean) + ``merge_enabled_override`` (the RAW per-repo pin:
    ``true``/``false`` = pinned, ``null`` = inheriting) + 7/30 day windows of
    ``auto_merge_success_rate``, ``escalation_rate``,
    ``operator_override_rate``, ``total_decisions``.

    ``current_rollout_state`` / ``shadow_vs_live_agreement_rate`` /
    ``shadow_decisions`` were REMOVED from coord's payload by plan
    ``2026-07-29-retire-merge-rollout-tristate-and-fix-the-dead-kill-switch``
    Phase 5, along with the ``rollout_state`` column and the ``shadow`` state
    the last two existed to justify exiting.

    Plan ``2026-08-27-operator-touch-read-and-surface`` C3 adds two TENANT-level
    fields (touches carry no repo): ``operator_touch`` ``{last_7d, last_30d}``
    — each window's ``measurement`` is ``measured`` | ``not_yet_measured`` |
    ``unreadable`` — and ``structurally_zero``, the per-repo window fields
    with no live writer (``operator_override_rate``, ``escalation_rate``).
    This proxy returns coord's JSON as-is (no response model reshapes it), so
    both reach the frontend without a change here.

    Drives MergeOrchestrationSettings.tsx's SLO Dashboard section.
    """
    return await _proxy_coord_get(
        "/pr-merge/slo",
        tenant_id=tenant_id,
    )


# ---- Tenant self-service merge recovery ----------------------------------
#
# Plan `2026-07-30-coord-tenant-self-service-merge-recovery.md` Phase 4.
#
# coord already DETECTS a wedged PR and already NOTIFIES its author
# (`GET /pr-merge/:repo/stuck-nudges`); what it never exposed to the party who
# owns the PR is a door. These four routes are that door's web half: two reads
# that say WHY a PR is wedged, and the two Tier-2 writes that clear it.
#
# Authorization: ``get_tenant_id`` (any authenticated member of the tenant), NOT
# ``require_coord_tenant_admin``. Per the plan's product decision, remediation
# is TENANT-scoped rather than author-scoped — a tenant is a group working on
# one project and any member may clear its wedges. The real floor is coord's:
# every one of these routes re-checks ``tenant_owns_repo`` server-side and
# answers 404 (never 403) for a row outside the caller's tenant, so a web-side
# bug cannot widen the scope.
#
# Error posture: these use ``_proxy_coord_passthrough`` rather than
# ``_proxy_coord_post``/``_proxy_coord_get``. The generic helpers re-raise
# coord's failures as ``HTTPException(detail=resp.text)``, which double-wraps
# coord's JSON body inside FastAPI's ``{"detail": "<json text>"}`` envelope —
# the browser then has to parse JSON out of a string to find out WHICH refusal
# it hit. Every refusal on this surface is load-bearing UI (`land_in_flight`
# reads as "already landing, nothing to cancel"; `batch_in_flight` as "it will
# land with its batch"; `*_not_found_in_tenant_scope` as NOT FOUND and never as
# forbidden), so the passthrough forwards coord's status code and parsed JSON
# body verbatim instead.


async def _proxy_coord_passthrough(
    method: str,
    path: str,
    *,
    tenant_id: UUID,
    body: Any = None,
    params: dict[str, Any] | None = None,
) -> JSONResponse:
    """Proxy to coord, forwarding its status code and JSON body VERBATIM.

    ``params`` is the query string of a GET (ignored for a POST, whose input
    is its ``body``). ``None`` puts nothing on the wire — callers build it
    from their declared ``Query`` parameters and omit the unset ones, so an
    absent filter reaches coord as absent rather than as an empty value.

    Unlike :func:`_proxy_coord_get` / :func:`_proxy_coord_post`, a coord 4xx is
    NOT re-raised as an ``HTTPException`` — it is returned as-is. That keeps
    coord's machine-readable error contract (``{"error": "land_in_flight",
    "detail": …, "proposal_id": …, "status": …}``) intact all the way to the
    browser, which is what lets the recovery card render each refusal
    specifically rather than as a generic failure.

    The caller's Cognito bearer is always forwarded (``_tenant_headers``), so
    coord authorizes on the caller's real identity and applies its own
    tenant-ownership floor. ``tenant_id`` is required — it is what marks this
    call as tenant-scoped and triggers bearer forwarding — but, as everywhere
    else on this surface, it does not itself go on the wire.

    Only transport failures become web-originated errors: coord unreachable is
    a 502 and a coord timeout a 504, exactly as the generic helpers do, because
    those are the web's own failures to report rather than coord's answers.
    """
    url = f"{settings.COORD_URL}{path}"
    headers = _tenant_headers(tenant_id)
    # One normalised verb decides both the call made and whether a timeout
    # may have written, so the two can never disagree.
    is_get = method.upper() == "GET"
    async with httpx.AsyncClient(timeout=_COORD_TIMEOUT) as client:
        try:
            if is_get:
                resp = await client.get(url, params=params, headers=headers)
            else:
                resp = await client.post(url, json=body or {}, headers=headers)
        except httpx.ConnectError:
            raise _coord_unreachable()
        except httpx.TimeoutException:
            raise _coord_timeout(write=not is_get)
    try:
        payload: Any = resp.json()
    except ValueError:
        if 200 <= resp.status_code < 300:
            # A SUCCESS status over a body that is not JSON is not an answer
            # any caller can use, and relaying it as `200 {"error": ...}` made
            # it look like one: a dashboard poll would parse that as a payload
            # (plan 2026-09-25-fleet-worktree-slots-hang-mechanism-and-safe-
            # reland, Phase 4 review). It is a broken upstream answer, so it
            # is the web's 502 to report. None of this helper's coord routes
            # answers 204 by contract.
            raise HTTPException(
                status_code=502,
                detail=(
                    f"coord answered HTTP {resp.status_code} with a body that "
                    "is not JSON"
                ),
            )
        # A coord ERROR whose body isn't JSON (a proxy error page). Report that
        # honestly in coord's own `error` key, under coord's own status, rather
        # than inventing a shape the caller would mis-read as a coord code.
        payload = {"error": resp.text or f"coord returned HTTP {resp.status_code}"}
    return upstream_json_response(resp, upstream="coord", content=payload)


@router.get("/pr-merge/{repo:path}/stuck-nudges")
async def get_pr_merge_stuck_nudges(
    repo: str,
    tenant_id: UUID = Depends(get_tenant_id),
) -> JSONResponse:
    """coord's "your PR is stuck" nudges for one repo.

    Proxies coord's ``GET /pr-merge/:repo/stuck-nudges`` — the alarm coord
    already raises for a wedged PR's author. This is the read the self-service
    recovery card is built on: it converts an alarm nobody could act on into a
    surface that carries the remediation.

    ``repo`` is ``owner/name``, captured inline via ``{repo:path}`` (the same
    shape as ``/pr-merge/repos/:repo/profile``). coord resolves the tenant FROM
    THE REPO and 404s a repo no tenant owns.

    Returns ``{"repo", "enabled", "cooldown_secs", "max_nudges", "nudges": [
    {"pr_number", "reason", "first_nudged_at", "last_nudged_at", "nudge_count",
    "last_outcome"} ], "stuck_now": [{"pr_number", "reason"}]}``, where
    ``stuck_now`` is coord's LIVE classification and ``nudges`` the history.
    """
    return await _proxy_coord_passthrough(
        "GET",
        f"/pr-merge/{repo}/stuck-nudges",
        tenant_id=tenant_id,
    )


@router.get("/pr-merge/verdict/{owner}/{name}/{pr_number}")
async def get_pr_merge_verdict(
    owner: str,
    name: str,
    pr_number: int,
    tenant_id: UUID = Depends(get_tenant_id),
) -> JSONResponse:
    """coord's merge verdict for one PR, including its live merge proposal.

    Proxies coord's ``GET /pr-merge/verdict/:owner/:name/:pr_number``. The
    recovery card needs this for exactly one thing the PR list does not carry:
    ``proposal.proposal_id``. ``GET /pr-merge/repo/:repo/prs`` hard-codes every
    proposal field to null, and the fleet-wide ``/pr-merge/prs`` carries
    ``proposal_status`` but no id — and a cancel has to be addressed to an id.

    The ``proposal`` key is OMITTED when coord has no proposal cut at the PR's
    current head; when present it carries ``{proposal_id, status, age_seconds,
    seconds_since_update, candidate_ref, error, updated_at,
    had_rebase_conflict}``. Terminal rows are included on purpose — a terminal
    prior at the current head is precisely what blocks a re-enqueue, so it is
    the diagnosis, not noise.
    """
    return await _proxy_coord_passthrough(
        "GET",
        f"/pr-merge/verdict/{quote(owner, safe='')}/{quote(name, safe='')}/{pr_number}",
        tenant_id=tenant_id,
    )


class CancelProposalBody(BaseModel):
    """Body for ``POST /pr-merge/proposals/{proposal_id}/cancel``.

    Mirrors coord's ``CancelProposalRequest`` exactly. ``unblock`` is the whole
    point of the pair and is NOT a modifier on one action — it selects between
    two actions that do opposite things:

    - ``unblock=False`` (default) — **STOP.** The proposal flips to
      ``cancelled`` and STAYS on record at this head, which is itself what
      blocks coord re-enqueueing the PR at the same commit.
    - ``unblock=True`` — **RETRY.** Clears the stuck attempt and lets coord
      queue a fresh one at the same commit.

    The web surface renders these as two separately-labelled buttons for that
    reason; they must never be collapsed into one "Cancel".
    """

    model_config = ConfigDict(extra="forbid")

    reason: str | None = Field(
        default=None,
        description="Free-text justification, stamped into the proposal's "
        "error column and the PR comment.",
    )
    unblock: bool = Field(
        default=False,
        description="False = stop (cancelled prior keeps blocking this "
        "commit); True = clear the block and re-queue a fresh attempt.",
    )


@router.post("/pr-merge/proposals/{proposal_id}/cancel")
async def post_pr_merge_proposal_cancel(
    proposal_id: str,
    body: CancelProposalBody,
    tenant_id: UUID = Depends(get_tenant_id),
) -> JSONResponse:
    """Cancel a stuck merge proposal — the lever that clears today's wedge.

    Proxies coord's ``POST /pr-merge/proposals/:proposal_id/cancel``, the same
    route coord's own MCP cancel tool drives, so the web and agent paths land
    on one core and cannot diverge in effect.

    DESTRUCTIVE-SHAPED: coord deletes the merge-candidate ref and comments on
    the linked PR. The web card states both before the click.

    Coord's answers, all forwarded verbatim (status + body):

    - ``200 {"proposal_id", "previous_status", "status": "cancelled"}``
    - ``409 {"error": "land_in_flight", …}`` — a ``landing`` row's
      fast-forward push may already be executing; coord refuses rather than
      risk a half-landed merge.
    - ``409 {"error": "batch_in_flight", …}`` — the commits are already in a
      batch's combined tip, so a "cancelled" member would land anyway.
    - ``409 {"error": "proposal already in terminal status: <s>", …}`` — the
      idempotence answer. A second cancel is a 409, never a double effect.
    - ``404 {"error": "proposal_not_found_in_tenant_scope", …}`` — unknown OR
      cross-tenant. Deliberately 404 and not 403 so it cannot leak whether the
      row exists; it must surface as "not found", never as "forbidden".
    """
    # Target the TIER-2 path, not the same-named admin one.
    #
    # coord serves proposal-cancel on two distinct paths because the two tiers
    # hold genuinely different capabilities, and axum forbids two handlers on
    # one path:
    #
    #   POST /pr-merge/proposals/:id/cancel          -- Tier 3, admin-gated.
    #       Passes RemediationActor::Operator, which is the ONLY thing that
    #       unlocks the terminal reap-hardcap unblock and skips the per-tenant
    #       rate limit. It is the escalation door of last resort.
    #   POST /pr-merge/tenant/proposals/:id/cancel   -- Tier 2.
    #       Passes RemediationActor::Tenant. Authorized by the tenant-ownership
    #       floor over EVERY repo of the proposal, rate-limited, and refuses the
    #       hardcap breaker.
    #
    # This surface is tenant self-service (`get_tenant_id`, not
    # `require_coord_tenant_admin`), so it must use the Tier-2 door. Pointing it
    # at the admin path 403s every non-admin tenant member — which is the exact
    # "only a fleet admin can fix it" problem this whole feature exists to
    # remove.
    return await _proxy_coord_passthrough(
        "POST",
        f"/pr-merge/tenant/proposals/{quote(proposal_id, safe='')}/cancel",
        tenant_id=tenant_id,
        body=body.model_dump(exclude_none=True),
    )


@router.post("/pr-merge/prs/{owner}/{name}/{pr_number}/reevaluate")
async def post_pr_merge_reevaluate(
    owner: str,
    name: str,
    pr_number: int,
    tenant_id: UUID = Depends(get_tenant_id),
) -> JSONResponse:
    """Re-run coord's merge decision for one PR against fresh GitHub truth.

    Proxies coord's ``POST /pr-merge/prs/:owner/:name/:pr_number/reevaluate``.
    Takes NO body — coord force-refreshes PR state (GraphQL hydrate + merge
    state heal) and then re-evaluates. Read-then-decide: it never pushes,
    deletes a ref, or comments, which is why the card offers it unconditionally
    while gating cancel.

    Coord's answers, forwarded verbatim:

    - ``200 {"repo", "pr_number", "evaluated": true, "result": "pass"|"block",
      "outer_state", "block_reason_code", "block_payload"}``
    - ``404 {"error": "pr_not_found_in_tenant_scope", "repo", "pr_number"}`` —
      the PR is not evaluable, was never ingested, OR belongs to another
      tenant. 404-not-403 for the same non-leaking reason as cancel.
    """
    return await _proxy_coord_passthrough(
        "POST",
        f"/pr-merge/prs/{quote(owner, safe='')}/{quote(name, safe='')}"
        f"/{pr_number}/reevaluate",
        tenant_id=tenant_id,
    )


async def _proxy_coord_post(
    path: str,
    body: Any,
    *,
    tenant_id: UUID | None = None,
    forward_bearer: bool = False,
    timeout: httpx.Timeout | None = None,
    return_status: bool = False,
    structured_errors: bool = False,
    non_json_success_as_empty: bool = False,
) -> Any:
    """Proxy a POST request to coord and return the JSON body.

    ``tenant_id`` — see ``_proxy_coord_get``.
    ``forward_bearer`` — forward the captured caller bearer EVEN WHEN
    ``tenant_id is None`` (mirrors ``_proxy_coord_get``). A fleet-wide
    mutation that must forward the operator bearer without resolving a
    tenant (e.g. ``/admin-dev/gates/doctor/sweep`` → coord's admin-role
    gate-doctor sweep) sets this True so coord authorizes on the
    operator's real identity. Default False preserves the prior behavior
    exactly: no bearer is forwarded unless a tenant was resolved.
    ``timeout`` — optional per-route override. Defaults to ``_COORD_TIMEOUT``
    (5s) which is appropriate for short JSON-from-PG endpoints. Endpoints
    that dispatch device-side work (e.g., onboarding audit) must pass an
    explicit longer timeout that outlasts coord's own in-handler deadline.
    ``return_status`` — when True, return ``(json_body, status_code)`` instead
    of just the JSON body, so the caller can surface coord's status code to
    the browser (e.g. the async onboarding audit returns ``202`` and the
    proxy must pass that through — FastAPI would otherwise wrap the bare JSON
    body as ``200``). Coord 4xx/5xx still raise ``HTTPException`` either way;
    this only distinguishes the <400 success codes. Default False preserves
    the prior behavior exactly (returns just the JSON body).
    ``structured_errors`` — when True, a coord ≥400 body that parses to a JSON
    OBJECT becomes the ``HTTPException.detail`` VERBATIM instead of being
    stringified into ``detail=resp.text``. That is what lets a caller branch on
    coord's machine-readable ``{"error": "...", "repo": ..., "hint": ...}``
    contract rather than re-parsing JSON out of a string. Anything that is not
    a JSON object (a bare string, a list, an HTML 502 page from an
    intermediary, an empty body) still falls back to ``resp.text``, so the
    error is never lost. Default False because most callers on this surface
    render ``detail`` as a message string; opting in is per-route (see
    ``post_pr_merge_onboarding_accept``).

    ``structured_errors`` is deliberately opt-in rather than the default for
    all ~45 callers of this helper. Flipping the default is not a no-op at the
    wire: ``app.middleware.error_handler.http_exception_handler`` splices a
    dict detail into the top level of its envelope, which moves ``error`` from
    the status-derived code to coord's own, turns ``message`` into the dict's
    own ``message`` or ``error`` string rather than coord's verbatim JSON
    text, and lets coord's remaining keys collide with the envelope's. That is a real contract change
    for every other route, invisible to their tests (which run against a bare
    ``FastAPI()`` with no handlers registered), so each route opts in
    knowingly.

    ``non_json_success_as_empty`` — when True, a coord 2xx whose body is not
    JSON (an empty ``202``, or text) is returned as ``{}`` instead of raising
    out of ``resp.json()`` as a 500. A success is still a success: the write
    was accepted, and turning that into a server error would tell the operator
    it failed. Default False preserves the prior behavior exactly.

    Any other transport failure (``ReadError``, ``RemoteProtocolError`` — a
    load balancer cutting the response) is treated as after-send, exactly as
    ``_proxy_coord_write`` treats it: coord may have committed the POST, so it
    is the **504** ``answer_lost`` refusal ("the outcome is unknown"), never an
    unhandled 500 that reads as "refused". For a spawn that difference is the
    difference between "try again" and "check before trying again, or you may
    get two".
    """
    url = f"{settings.COORD_URL}{path}"
    headers = (
        _tenant_headers(tenant_id) if tenant_id is not None or forward_bearer else None
    )
    async with httpx.AsyncClient(timeout=timeout or _COORD_TIMEOUT) as client:
        try:
            resp = await client.post(url, json=body, headers=headers)
        except httpx.ConnectError:
            raise _coord_unreachable()
        except httpx.TimeoutException:
            raise _coord_timeout(write=True)
        except httpx.HTTPError as exc:
            logger.warning(
                "coord_post_answer_lost", path=path, exc_type=type(exc).__name__
            )
            raise _coord_answer_lost_in_transit(exc) from exc
    if resp.status_code >= 400:
        raise upstream_http_exception(
            resp,
            upstream="coord",
            detail=_coord_error_detail(resp) if structured_errors else resp.text,
        )
    try:
        body = resp.json()
    except ValueError:
        if not non_json_success_as_empty:
            raise
        body = {}
    if return_status:
        return body, resp.status_code
    return body


def _coord_error_detail(resp: httpx.Response) -> Any:
    """Coord's ≥400 body as a structured object when it is one, else its text.

    Coord's typed refusals are JSON objects (``{"error": "repo_has_no_remote",
    "repo": …, "hint": …}``). Handing that dict to ``HTTPException(detail=…)``
    keeps the contract machine-readable end to end — FastAPI serializes it as
    ``{"detail": {"error": …}}`` rather than ``{"detail": "{\\"error\\": …}"}``,
    which the browser would have to JSON-parse a second time.

    Only a JSON OBJECT is passed through. A JSON scalar or array is not coord's
    error contract, and a non-JSON body (an HTML error page from a proxy in
    front of coord, or an empty one) must not be swallowed — both fall back to
    the raw text, exactly as before.
    """
    try:
        parsed = resp.json()
    except ValueError:
        return resp.text
    if isinstance(parsed, dict):
        return parsed
    return resp.text


@router.post("/agents/allocate")
async def post_agents_allocate(
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Proxy `POST /agents/allocate` to coord.

    Used by the demo-control page (§5.2.3 of the coordination-layer
    demo plan) to spawn agents on PC + MSI with one click. Body
    shape matches coord's `AllocateRequest` (machine_id, repos,
    optional intent). Coord's response — including the agent's JWT
    — passes through; the operator's browser doesn't consume the
    JWT itself, but the receiving runner picks up the allocation
    via the `events.agent.allocated` event coord fans out.

    fleet-auth P2/D6: forwards the operator bearer (via ``get_tenant_id``
    → ``tenant_id=``), mirroring the sibling ``/agents/spawn`` proxy.
    """
    return await _proxy_coord_post("/agents/allocate", body, tenant_id=tenant_id)


# ---- Coord claims-dashboard proxy ---------------------------------------
#
# Plan `2026-05-18-agent-spawn-coordination.md` Phase 5 — the
# `/admin/agent-claims` dashboard backend. Four read-only proxy
# endpoints that forward to coord:
#
# - `/operations/claims/list`             → coord `/coord/claims/list`
# - `/operations/claims/recent-conflicts` → coord `/coord/claims/recent-conflicts`
# - `/operations/claims/recent-expirations` → coord `/coord/claims/recent-expirations`
# - `/operations/claims/steals`           → coord `/coord/claims/steals`
#
# A fifth, `/operations/claims/alerts` (the `claim-` slice of `/coord/alerts`),
# was deleted with the dashboard's stale-claim alerts section by plan
# `2026-09-18-notifications-are-agent-actions-and-alerts-are-agent-work`
# Phase 8: raw alert rows are agents' work, not an operator surface.
#
# Same proxy posture as the merge endpoints above — read-only, no
# mutating coord routes exposed through this surface. Steal +
# acquire stay agent → coord directly (correct auth boundary).


@router.get("/claims/list")
async def get_claims_list(
    kind: str,
    prefix: str = "",
    limit: int | None = None,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """List active claims by kind + resource_key prefix, tenant-scoped.

    Coord's ``/coord/claims/list`` tenant-scopes optionally (plan
    2026-05-24-symbol-claim-tenant-scoping, qontinui-coord#528): the
    forwarded operator bearer (``tenant_id=`` kwarg → fleet-auth P2/D6)
    already derives the scope server-side; the explicit ``tenant_id``
    QUERY param on top makes coord assert param == bearer home tenant,
    so a web bug forwarding the wrong tenant is rejected 403 instead of
    silently widening the view. Mirrors the symbol-claims proxy (#559).
    """
    params: dict[str, Any] = {
        "kind": kind,
        "prefix": prefix,
        "tenant_id": str(tenant_id),
    }
    if limit is not None:
        params["limit"] = limit
    return await _proxy_coord_get(
        "/coord/claims/list", params=params, tenant_id=tenant_id
    )


# ---- Coord agent-status proxy (coord-native MCP coordination surface) ----
#
# Plan `coord-native-coordination-mcp` Phase 2 (dashboard-render half).
# Proxies coord's `GET /coord/agent-status` — the work-unit-grain agent
# status read backed by `coord.agent_status` (the MCP coordination surface
# `coord_report_status` / `coord_orient` write into this table). The
# operator dashboard renders it as a *dual-read*: it prefers these
# structured rows and falls back to `/claims/list` metadata when the tenant
# has no agent_status rows yet (cutover robustness).
#
# Tenant scope differs from coord's claims proxy: coord's /coord/agent-status
# reads `tenant_id` as a *query param* (the table's tenant_id is NOT NULL),
# not the `X-Qontinui-Tenant-Id` header. We resolve the caller's tenant via
# `get_tenant_id` and forward it as the query param.


@router.get("/agent-status")
async def get_agent_status(
    correlation_topic: str | None = None,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """List active (non-expired) agent_status rows for the caller's tenant.

    Optional ``correlation_topic`` narrows to a single topic. The response
    envelope mirrors coord: ``{"agents": [...], "count": N}``.
    """
    # coord derives the tenant from the forwarded Cognito bearer
    # (fail-closed `OperatorContext`); we no longer send the
    # web-computed tenant_id param. The bearer is forwarded by passing
    # ``tenant_id=`` to ``_proxy_coord_get`` (triggers ``_tenant_headers``,
    # which emits only ``Authorization: Bearer``).
    params: dict[str, Any] = {}
    if correlation_topic is not None:
        params["correlation_topic"] = correlation_topic
    return await _proxy_coord_get(
        "/coord/agent-status", params=params or None, tenant_id=tenant_id
    )


# ---- Coord gates-dashboard proxy ------------------------------------------
#
# Plan `2026-05-18-agent-spawn-coordination.md` Phase 5 — first-class
# gates dashboard. Three proxy endpoints:
#
# - GET  /operations/gates/list              → coord `/coord/gates`
# - POST /operations/gates/{gate_id}/approve → coord `/coord/gates/{gate_id}/approve`
# - POST /operations/gates/{gate_id}/reject  → coord `/coord/gates/{gate_id}/reject`


@router.get("/gates/list")
async def get_gates_list(
    verdict: str | None = None,
    claim_kind: str | None = None,
    resource_key: str | None = None,
    limit: int | None = None,
    exclude_orphans: str | None = None,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """List gates, optionally filtered by verdict.

    Forwards the operator bearer (fleet-auth P2/D6)."""
    params: dict[str, Any] = {}
    if verdict is not None:
        params["verdict"] = verdict
    if claim_kind is not None:
        params["claim_kind"] = claim_kind
    if resource_key is not None:
        params["resource_key"] = resource_key
    if limit is not None:
        params["limit"] = limit
    if exclude_orphans is not None:
        params["exclude_orphans"] = exclude_orphans
    return await _proxy_coord_get("/coord/gates", params=params, tenant_id=tenant_id)


@router.post("/gates/{gate_id}/approve")
async def approve_gate(
    gate_id: str,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Approve an OperatorApproval gate (operator bearer forwarded —
    fleet-auth P2/D6)."""
    return await _proxy_coord_post(
        f"/coord/gates/{gate_id}/approve", {}, tenant_id=tenant_id
    )


@router.post("/gates/{gate_id}/reopen")
async def reopen_gate(
    gate_id: str,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Reopen a cleared/failed gate by server-side cloning it into a new open
    gate (undo-by-reopen; operator bearer forwarded — fleet-auth P2/D6).

    Mirrors the approve proxy exactly: tenant derived server-side by coord's
    ``TenantId`` extractor from the forwarded bearer — never a client-supplied
    tenant. The coord route ``POST /coord/gates/{id}/reopen`` lands in the
    parallel coord PR; proxying to a not-yet-deployed route is fine — the
    upstream error passes through."""
    return await _proxy_coord_post(
        f"/coord/gates/{gate_id}/reopen", {}, tenant_id=tenant_id
    )


class GateRejectRequest(BaseModel):
    """Optional JSON body of ``POST /gates/{gate_id}/reject``."""

    reason: str | None = None


# ``reason`` was once a bare handler parameter, which FastAPI binds to the
# QUERY string, so the reason the web client sends in the JSON body was
# silently dropped and every rejection reached coord without one. It is now a
# body model. The reason is stripped before forwarding because coord stores a
# whitespace-only reason literally.
@router.post("/gates/{gate_id}/reject")
async def reject_gate(
    gate_id: str,
    body: GateRejectRequest | None = None,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Reject an OperatorApproval gate (operator bearer forwarded —
    fleet-auth P2/D6).

    The optional JSON body ``{"reason": ...}`` carries the reason. It is
    forwarded to coord stripped, and only when non-blank; an absent body or a
    blank reason forwards ``{}``."""
    reject_body: dict[str, Any] = {}
    reason = body.reason.strip() if body is not None and body.reason else ""
    if reason:
        reject_body["reason"] = reason
    return await _proxy_coord_post(
        f"/coord/gates/{gate_id}/reject", reject_body, tenant_id=tenant_id
    )


# Mute / snooze are the gates panel's reversible "quiet this gate" actions
# (plan 2026-06-05-plan-gate-web-surface-and-productization, Phase 2). They
# mirror the approve/reject proxies' shape exactly: operator bearer forwarded
# via ``get_tenant_id`` → ``tenant_id=`` (fleet-auth P2/D6), tenant derived
# server-side by coord's ``TenantId`` extractor from that bearer — NEVER a
# client-supplied tenant_id. The coord routes
# (``POST /coord/gates/{id}/mute``·``/unmute``·``/snooze``) land in the
# parallel coord PR ``feat/gate-observation-predicates``; proxying to a
# not-yet-deployed route is fine — the upstream error passes through.


@router.post("/gates/{gate_id}/mute")
async def mute_gate(
    gate_id: str,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Mute a gate so the sweep skips it (reversible — operator bearer
    forwarded, fleet-auth P2/D6)."""
    return await _proxy_coord_post(
        f"/coord/gates/{gate_id}/mute", {}, tenant_id=tenant_id
    )


@router.post("/gates/{gate_id}/unmute")
async def unmute_gate(
    gate_id: str,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Unmute a previously-muted gate (operator bearer forwarded —
    fleet-auth P2/D6)."""
    return await _proxy_coord_post(
        f"/coord/gates/{gate_id}/unmute", {}, tenant_id=tenant_id
    )


@router.post("/gates/{gate_id}/snooze")
async def snooze_gate(
    gate_id: str,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Snooze a gate until ``body["until"]`` (rfc3339) — the sweep skips it
    while ``snoozed_until`` is in the future (reversible; operator bearer
    forwarded, fleet-auth P2/D6).

    The ``until`` field is forwarded verbatim to coord, which owns
    validation of the timestamp."""
    snooze_body: dict[str, Any] = {}
    until = body.get("until")
    if until is not None:
        snooze_body["until"] = until
    return await _proxy_coord_post(
        f"/coord/gates/{gate_id}/snooze", snooze_body, tenant_id=tenant_id
    )


# Force-clear / continuation-cancel / audience are the operator-console gate
# management verbs (admin gates dashboard, `/admin/coord/gates`). They mirror
# the approve/reject/mute/snooze proxies' shape exactly: operator bearer +
# tenant-switcher selection forwarded via `require_coord_tenant_admin` →
# `tenant_id=` (fleet-auth P2/D6), tenant derived server-side by coord's
# `TenantId` extractor from that bearer — NEVER a client-supplied tenant_id.
# The coord routes (`POST /coord/gates/{id}/force-clear`·`/continuation-cancel`,
# `PATCH /coord/gates/{id}/audience`) already exist on coord main; proxying to a
# not-yet-deployed route is fine either way — the upstream error passes through.


@router.post("/gates/{gate_id}/force-clear")
async def force_clear_gate(
    gate_id: str,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Force-clear a gate regardless of its predicate (DESTRUCTIVE — clears an
    open gate that has NOT met its condition; operator bearer forwarded,
    fleet-auth P2/D6).

    ``body["reason"]`` is REQUIRED by coord (the audit records why the operator
    overrode the predicate). It is forwarded verbatim; coord owns validation and
    rejects an empty/absent reason."""
    clear_body: dict[str, Any] = {}
    reason = body.get("reason")
    if reason is not None:
        clear_body["reason"] = reason
    return await _proxy_coord_post(
        f"/coord/gates/{gate_id}/force-clear", clear_body, tenant_id=tenant_id
    )


@router.post("/gates/{gate_id}/continuation-cancel")
async def continuation_cancel_gate(
    gate_id: str,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Cancel a gate's armed/dispatched continuation so clearing it no longer
    spawns the follow-up session (operator bearer forwarded, fleet-auth P2/D6).

    ``body["cancelled_by"]`` (audit actor) and ``body["reason"]`` are forwarded
    verbatim; coord owns validation."""
    cancel_body: dict[str, Any] = {}
    cancelled_by = body.get("cancelled_by")
    if cancelled_by is not None:
        cancel_body["cancelled_by"] = cancelled_by
    reason = body.get("reason")
    if reason is not None:
        cancel_body["reason"] = reason
    return await _proxy_coord_post(
        f"/coord/gates/{gate_id}/continuation-cancel",
        cancel_body,
        tenant_id=tenant_id,
    )


@router.patch("/gates/{gate_id}/audience")
async def set_gate_audience(
    gate_id: str,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Re-classify a gate's ``clearance_audience`` (``operator`` vs ``agent``;
    operator bearer forwarded, fleet-auth P2/D6).

    ``body["audience"]`` is forwarded verbatim; coord owns validation of the
    allowed values."""
    audience_body: dict[str, Any] = {}
    audience = body.get("audience")
    if audience is not None:
        audience_body["audience"] = audience
    return await _proxy_coord_patch(
        f"/coord/gates/{gate_id}/audience", audience_body, tenant_id=tenant_id
    )


@router.get("/claims/recent-conflicts")
async def get_recent_conflicts(
    limit: int | None = None,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return the recent-conflicts ring buffer from coord (operator
    bearer forwarded — fleet-auth P2/D6)."""
    params: dict[str, Any] = {}
    if limit is not None:
        params["limit"] = limit
    return await _proxy_coord_get(
        "/coord/claims/recent-conflicts", params=params, tenant_id=tenant_id
    )


@router.get("/claims/recent-expirations")
async def get_recent_expirations(
    limit: int | None = None,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return the recent-expirations ring buffer from coord (operator
    bearer forwarded — fleet-auth P2/D6)."""
    params: dict[str, Any] = {}
    if limit is not None:
        params["limit"] = limit
    return await _proxy_coord_get(
        "/coord/claims/recent-expirations", params=params, tenant_id=tenant_id
    )


@router.get("/claims/steals")
async def get_claims_steals(
    since: str | None = None,
    limit: int | None = None,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return recent admin_stolen audit rows from coord (operator bearer
    forwarded — fleet-auth P2/D6)."""
    params: dict[str, Any] = {}
    if since is not None:
        params["since"] = since
    if limit is not None:
        params["limit"] = limit
    return await _proxy_coord_get(
        "/coord/claims/steals", params=params, tenant_id=tenant_id
    )


# ---- Coord dev-action ledger proxy ----------------------------------------
#
# Plan ``2026-06-07-twin-dev-event-cause-effect-ledger.md``. Surfaces the
# dev-action ledger (`coord.dev_action_snapshots`) on the operator/fleet
# dashboard. Two read-only proxies mirroring the claims-proxy posture:
#
# - GET /operations/dev-actions/recent       → coord `/coord/dev-actions/recent`
# - GET /operations/dev-actions/{action_id}  → coord `/coord/dev-actions/{id}`
#
# The coord routes are public (no auth) in the pilot, but we still depend on
# ``get_tenant_id`` to forward the operator bearer — same posture as the
# symbol-claims / gates proxies. This keeps the dashboard surface
# consistently authenticated web-side and lets coord scope by the bearer's
# tenant once it gates these routes, without a wire-shape change here.


@router.get("/dev-actions/recent")
async def get_dev_actions_recent(
    limit: int | None = None,
    kind: str | None = None,
    device_id: str | None = None,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """List recent dev actions from coord's ledger.

    Forwards ``limit`` / ``kind`` / ``device_id`` filters verbatim. The
    response envelope mirrors coord: ``{"actions": [...], "count": N}``.
    Operator bearer forwarded (consistent with the other dashboard
    proxies); coord owns the actual scoping.
    """
    params: dict[str, Any] = {}
    if limit is not None:
        params["limit"] = limit
    if kind is not None:
        params["kind"] = kind
    if device_id is not None:
        params["device_id"] = device_id
    return await _proxy_coord_get(
        "/coord/dev-actions/recent", params=params or None, tenant_id=tenant_id
    )


@router.get("/dev-actions/{action_id}")
async def get_dev_action_detail(
    action_id: str,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return a single dev action + its outcome signatures from coord.

    Response shape mirrors coord:
    ``{"action": {...}, "outcomes": [{"signature", "observed_at", "late"}]}``.
    Operator bearer forwarded (consistent with the recent-list proxy).
    """
    return await _proxy_coord_get(
        f"/coord/dev-actions/{action_id}", tenant_id=tenant_id
    )


# ---- Coord readiness dashboard proxy (Wave 2 — tenant-scoped) ------------
#
# Plan ``2026-05-19-coordinator-production-readiness.md`` Phase 2. Adds
# the browser-side operator console at ``/admin/coord/*``. ALL endpoints
# in this section are tenant-scoped via ``get_tenant_id`` (resolves
# the current user's coord operator row → home tenant_id, injects
# ``X-Qontinui-Tenant-Id`` on the coord call so coord-side handlers
# filter every SQL query). Replaces the prior ``require_admin`` gate;
# the dashboard is now usable by any authenticated qontinui user against
# their own tenant. The operator-management surfaces (when they land at
# ``/admin/coord/operators/*`` + ``/admin/coord/audit/*``) keep a separate
# admin-role gate — they're qontinui-staff fleet-wide views, not the
# user-scoped dashboard.
#
# Routes (read-only unless noted):
#
# - GET    /operations/plans                            — list coord.work_units
# - GET    /operations/plans/overview                    — corpus status tally
# - GET    /operations/plans/{slug}                      — single work-unit
# - GET    /operations/plans/{slug}/history              — status history
# - GET    /operations/plans/{slug}/attribution          — shipped-by session
#                                                          names (operator)
# - POST   /operations/plans/{slug}/transition           — set work-unit status
# - PATCH  /operations/plans/{slug}/schedule-metadata    — set phases / phase links
# - POST|DELETE /operations/plans/{slug}/phase-attestations — attest / retract a phase
# - POST|DELETE /operations/plans/{slug}/citations       — cite / uncite a PR
# - GET    /operations/trees/by-device/{device_id}       — primary trees
# - GET    /operations/trees/contention                  — overlap view
# - GET    /operations/alerts                            — full alert rollup
# - GET    /operations/alerts/fault-to-visibility        — onset→visible p50/p90
# - GET    /operations/notifications                     — append-only event feed
# - POST   /operations/notifications/mark-read           — per-principal read state
# - GET    /operations/fleet/health                      — fleet rollup
# - GET    /operations/domain-cost                       — autonomy-domain
#                                                          cost ledger
# - GET    /operations/project-state                     — operator one-screen
#                                                          synthesis
# - GET    /operations/fleet/drain                       — active machine drains
# - POST   /operations/fleet/drain                       — drain a machine (admin)
# - POST   /operations/fleet/undrain                     — release one (admin)
# - GET    /operations/fleet/dispatch-roles              — machine dispatch roles
# - PUT    /operations/fleet/dispatch-role               — set one (admin)
# - GET    /operations/fleet/worktree-cap                — per-device worktree caps
# - POST   /operations/fleet/worktree-cap                — set one (admin)
# - POST   /operations/fleet/worktree-cap/clear          — remove one (admin)
# - GET    /operations/fleet/machines                    — machines + CI-host joins
# - *      /operations/fleet/machines/{id}/ci-hosts      — link/unlink a CI host
# - *      /operations/fleet/maintenance-window[/{id}…]  — maintenance windows
# - GET    /operations/claude-accounts                   — per-device Claude
#                                                          account roster
# - GET    /operations/fleet/volumes                     — free space, all devices
# - GET    /operations/coord/dependency-advisories       — fleet Rust advisory
#                                                          census per repo
# - GET    /operations/devices/{device_id}/volumes       — free space, one device
# - GET    /operations/agent-questions/pending           — Wave-3 prep
# - GET    /operations/agent-questions/{id}              — Wave-3a single lookup
# - GET    /operations/agent-questions/by-session/{sid}  — Wave-3a by-session
# - POST   /operations/agent-questions/{id}/respond      — Wave-3 prep
# - POST   /operations/agent-questions/{id}/policy-void/respond
#                                                        — answer the policy void (admin)
# - GET    /operations/agent-logs/by-agent/{agent_id}    — Wave-3 prep
# - GET    /operations/agent-logs/by-session/{session_id} — Wave 3b
# - GET    /operations/agent-logs/recent                 — Wave 3b
# - GET    /operations/memory/list                       — Wave-3 prep
# - GET    /operations/memory/{name}                     — Wave-3 prep
# - GET    /operations/memory/{name}/version/{version}    — Wave-3c
# - POST   /operations/memory/upsert                      — Wave-3c
# - DELETE /operations/memory/{name}                      — Wave-3c (soft-delete)
# - POST   /operations/memory/{name}/restore              — Wave-3c


# ---- Plans (now backed by coord.work_units — the generic work-unit
# primitive that GENERALIZES the retired coord.plans registry) ------------
#
# The operator UX is still "Plans" (operators author markdown plans), but
# coord stores them as generic, slug-keyed work-units (``coord.work_units``
# + ``coord.work_unit_status_history``). These web routes keep their
# ``/plans*`` paths so the frontend API client doesn't churn; only the
# coord UPSTREAM path moves to the operator-readable ``/coord/work-units*``
# surface (operator TenantId/Cognito auth — same bearer forwarding).
#
# ...and that framing is exactly the defect plan
# ``2026-09-02-bodyless-work-units-are-listed-and-spawnable-as-plans`` closes.
# A work unit has no body. The UX asserted a document the data layer never
# carried, so an operator could one-click Spawn on a row for a plan that does
# not exist. These two read routes are the ONLY place in the fleet that can
# see both layers — coord's work units and qontinui-web's own
# ``agent.work_artifacts`` — so they stop being verbatim pass-throughs and
# start SHAPING the response with two body signals. The derivation itself,
# and the reason the verdict is three-valued, live in
# :mod:`app.services.plan_body_signal`; this module owns only the two reads it
# needs (coord's ``plan_capture`` dial, and the work-unit page itself).


def _capture_dial_from_policy(payload: Any) -> CaptureDial:
    """Project coord's fleet-policy body onto the body-signal's dial view.

    Reuses :func:`_fleet_policy_view` rather than re-reading coord's keys:
    that projection is where this module already encodes which of coord's
    fields belong to the asked-for domain, and a second reading of the same
    body is a second thing to keep in step.
    """
    view = _fleet_policy_view(payload, domain=PLAN_CAPTURE_DOMAIN, can_edit=False)
    return CaptureDial(
        level=view.effective_level,
        resolved_scope=view.resolved_scope,
        readable=True,
    )


async def _read_plan_capture_dial(tenant_id: UUID) -> CaptureDial:
    """Read the tenant's ``plan_capture`` dial, or report it UNREADABLE.

    A failed read is never "off". The dial is the thing that says whether an
    absent plan document is evidence at all, so answering "off" for a read we
    could not make would convert a coord blip into a page of accusations —
    the exact inversion the tri-state exists to prevent. The exception is
    swallowed into :meth:`CaptureDial.unreadable` rather than raised because
    this is a SIGNAL on a list route, not the list itself: coord being slow
    must not take the operator's Plans page down with it.
    """
    try:
        payload = await _proxy_coord_get(
            "/coord/fleet-policy",
            params={"domain": PLAN_CAPTURE_DOMAIN},
            tenant_id=tenant_id,
        )
    except Exception as exc:  # noqa: BLE001 — UNKNOWN is the answer, not a 502
        logger.warning(
            "plans.capture_dial_unreadable",
            error=str(exc),
            detail="body-signal misses will report unknown, never false",
        )
        return CaptureDial.unreadable()
    return _capture_dial_from_policy(payload)


async def _apply_body_signals(
    rows: list[dict[str, Any]],
    *,
    db: AsyncSession,
    user: UserModel | None,
    tenant_id: UUID,
) -> dict[str, Any]:
    """Stamp the two body signals onto ``rows``; return the page-level block.

    Per row, additive and never replacing an existing field:

    * ``body_provenance`` — ``scanned`` | ``scanned_locally`` |
      ``never_scanned``. Derived from ``metadata.source_path`` alone, so it
      costs no query and is available even when everything else is unknown.
      It is a **screen**, not a verdict (27.6% precision on the one device it
      was measured on); the console states that in the marker's tooltip.
    * ``has_body`` — ``true`` | ``false`` | ``"unknown"``, plus
      ``body_unknown_reason`` naming which arm produced an unknown.

    ``body_provenance`` is stamped for EVERY row including terminal ones. A
    ``shipped`` work unit that never had a document is not a defect
    (``plan-discipline``: with no plan files, citing the PRs and stamping the
    status ARE the ritual), so the console suppresses the badge there — but
    suppressing the FIELD would block any later consumer that wants it, and a
    render decision does not belong in a wire contract.
    """
    for row in rows:
        row["body_provenance"] = derive_body_provenance(row.get("metadata"))

    capture = await _read_plan_capture_dial(tenant_id)
    knowledge = await resolve_body_knowledge(
        db,
        user,
        slugs=[slug for row in rows if isinstance(slug := row.get("slug"), str)],
        capture=capture,
    )
    for row in rows:
        slug = row.get("slug")
        row["has_body"] = knowledge.has_body(slug if isinstance(slug, str) else None)
        row["body_unknown_reason"] = knowledge.unknown_reason(
            slug if isinstance(slug, str) else None
        )
    return knowledge.as_signal_block()


@router.get("/plans")
async def list_coord_plans(
    status: str | None = Query(default=None, description="Filter by status."),
    slug_prefix: str | None = Query(
        default=None,
        min_length=1,
        description="LIKE-prefix filter on the work-unit slug.",
    ),
    exclude_slug_prefix: str | None = Query(
        default=None,
        min_length=1,
        description=(
            "Drop work-units whose slug starts with this prefix. Ignored by a "
            "coord that predates it (see the note below) — an optimisation, "
            "never a contract."
        ),
    ),
    limit: int | None = Query(default=None, ge=1, le=500),
    offset: int | None = Query(default=None, ge=0),
    order: Literal["authored_desc", "updated_desc"] | None = Query(
        default=None,
        description=(
            "Server-side order. ``authored_desc`` walks the corpus by "
            "authoring date (keyset cursor below); ``updated_desc`` (coord's "
            "default when absent) is the mutation-time order. Ignored by a "
            "coord that predates it."
        ),
    ),
    after_authored_at: str | None = Query(
        default=None,
        min_length=1,
        description=(
            "Keyset cursor half: the ``after_authored_at`` of the previous "
            "page's ``next_cursor``. Omitted while walking the NULL-authored "
            "tail (the cursor's value is null there)."
        ),
    ),
    after_slug: str | None = Query(
        default=None,
        min_length=1,
        description="Keyset cursor half: the previous page's ``next_cursor.after_slug``.",
    ),
    include_live_sessions: bool | None = Query(
        default=None,
        description=(
            "Attach each unit's non-expired ``live_sessions`` (coord's "
            "agent-status join). Absent from a row = UNKNOWN; ``[]`` "
            "is a real zero. A session drops out within STATUS_TTL of its last "
            "heartbeat, not when it ends — compare ``expires_at``."
        ),
    ),
    resolve_session_names: bool | None = Query(
        default=None,
        description=(
            "With ``include_live_sessions``: attach coord's ``custody`` object "
            "(``sole`` + ``session_name`` / ``ambiguous`` + "
            "``live_session_count`` / ``unresolved`` / ``declared`` + "
            "``session_id`` + ``session_name``) to every live session. "
            "coord echoes ``resolve_session_names: true`` only when it "
            "resolved them; no echo means an older coord (UNKNOWN)."
        ),
    ),
    tenant_id: UUID = Depends(get_tenant_id),
    db: AsyncSession = Depends(get_async_db),
    # OPTIONAL, and that is deliberate: this route is gated by
    # `get_tenant_id` (a coord-resolvable bearer), which is a WIDER door than
    # the plan library's dual-auth tree. Depending on the strict variant would
    # newly 401 callers whose bearer coord resolves but that tree does not —
    # narrowing a route's auth as a side effect of adding a signal to it. A
    # `None` principal reports `has_body: unknown`, never an empty scope.
    actor: UserModel | None = Depends(get_audit_actor_user_optional),
) -> Any:
    """List work-units from coord, annotated with the two body signals.

    Proxies coord ``GET /coord/work-units``; the response envelope is
    ``{"work_units": [...], "limit": N, "offset": N}`` — plus, when the page
    holds rows, a ``body_signal`` block, and per row ``body_provenance``,
    ``has_body`` and ``body_unknown_reason``. See :func:`_apply_body_signals`
    and :mod:`app.services.plan_body_signal`.

    This used to ``return await _proxy_coord_get(...)`` verbatim. It cannot:
    coord's list already carries ``metadata`` per row, but a verbatim
    pass-through has no derivation hook, and the alternative — deriving in the
    React components — is one rule implemented three times (list, detail,
    spawn guard) that would disagree with itself the first time a value was
    added to it.

    The signals are computed only when there are rows to annotate. An empty
    page has nothing to explain, and paying a coord round trip plus two
    queries to say so about no rows is waste, not honesty.

    coord's ``ListQuery`` has always accepted ``slug_prefix`` and ``offset``;
    this proxy simply never forwarded them, so the console could neither page
    past the first window nor ask for a slug subset. Forwarding them needs no
    coord change.

    ``exclude_slug_prefix`` is the one genuinely new parameter, and it ships
    ahead of its coord half deliberately. ``ListQuery`` is
    ``#[derive(Debug, Deserialize, Default)]`` with ``#[serde(default)]`` on
    every field and no ``deny_unknown_fields``, so a coord that does not know
    the parameter **ignores** it and returns the unfiltered page rather than
    erroring. Callers must therefore treat the exclusion as best-effort until
    coord's half deploys — a page that renders shepherd rows is a coord that
    has not caught up, not a bug here. (coord's side now documents that
    permissiveness as a contract rather than leaving it an accident; drop this
    paragraph once that build is deployed everywhere.)

    Both prefix filters take ``min_length=1``. An empty ``exclude_slug_prefix``
    would reach coord as ``slug NOT LIKE '' || '%'`` — i.e. ``NOT LIKE '%'``,
    which excludes EVERY row. A console that forwarded an empty input box would
    then render a blank list, and the paragraph above tells the operator to
    read an unexpected page as "coord has not caught up". Rejecting the empty
    string here is the honest failure; coord normalizes it as well, so neither
    side depends on the other for this.

    ``include_live_sessions`` / ``resolve_session_names`` are forwarded only
    when given (plan
    ``2026-09-19-plan-library-cannot-answer-what-to-work-on-next`` Phase 0c):
    coord then attaches ``live_sessions`` per row and, under both, a
    ``custody`` object per session plus a top-level
    ``resolve_session_names: true`` echo. A coord that predates either ignores
    it (its ``ListQuery`` is permissive), so a missing key is UNKNOWN.

    ``order`` / ``after_authored_at`` / ``after_slug`` are the corpus walk
    (plan ``2026-09-12-admin-coord-plans-shows-a-rotating-3-minute-slice-so-plans-get-lost``
    Phase 1). ``order=authored_desc`` makes coord answer in
    ``authored_at DESC NULLS LAST, slug`` order with a ``next_cursor`` the
    console follows until it is null, so no work unit can fall past a 500-row
    cap. Like ``exclude_slug_prefix`` they ship ahead of coord safely: an older
    coord ignores all three and returns its ``updated_at``-ordered page with no
    ``order`` echo and no ``next_cursor``, which is how the console tells the
    two apart. ``order`` is a ``Literal`` so a junk value is a 422 here rather
    than a silently-ignored parameter upstream; the cursor halves take
    ``min_length=1`` so an empty box never reaches coord as a cursor.

    The body signals and the walk compose per PAGE, and deliberately so: every
    page of a walk is a full request, so each one carries its own rows
    annotated and its own ``body_signal`` block. That block describes the reads
    THIS request made — the capture dial and the artifact surface are read once
    per page, not once per walk — so two pages of one walk can legitimately
    disagree when a dial read fails mid-walk. Folding them is the console's
    job (``planBodySignal.ts`` ``foldBodySignalBlocks``), because only the
    caller knows which pages belong to one answer; a proxy that cached the
    dial across requests to make them agree would be inventing an agreement it
    did not measure.
    """
    params: dict[str, Any] = {}
    if status is not None:
        params["status"] = status
    if slug_prefix is not None:
        params["slug_prefix"] = slug_prefix
    if exclude_slug_prefix is not None:
        params["exclude_slug_prefix"] = exclude_slug_prefix
    if limit is not None:
        params["limit"] = limit
    if offset is not None:
        params["offset"] = offset
    if order is not None:
        params["order"] = order
    if after_authored_at is not None:
        params["after_authored_at"] = after_authored_at
    if after_slug is not None:
        params["after_slug"] = after_slug
    # Spelled ``true``/``false`` — the value both of coord's flag grammars
    # (the permissive ``truthy_query_flag`` and a strict ``bool``) accept.
    if include_live_sessions is not None:
        params["include_live_sessions"] = "true" if include_live_sessions else "false"
    if resolve_session_names is not None:
        params["resolve_session_names"] = "true" if resolve_session_names else "false"
    payload = await _proxy_coord_get(
        "/coord/work-units", params=params or None, tenant_id=tenant_id
    )
    if not isinstance(payload, dict):
        # A shape this proxy has no envelope for. Forward it unchanged rather
        # than wrapping coord's answer in an envelope of our own invention.
        return payload
    raw_rows = payload.get("work_units")
    rows = (
        [row for row in raw_rows if isinstance(row, dict)]
        if isinstance(raw_rows, list)
        else []
    )
    if rows:
        payload["body_signal"] = await _apply_body_signals(
            rows, db=db, user=actor, tenant_id=tenant_id
        )
    return payload


# Declared BEFORE ``/plans/{slug}`` on purpose: FastAPI matches in declaration
# order, so after it the static ``overview`` segment would be captured as a
# slug and proxied to ``/coord/work-units/overview`` by the wrong handler.
@router.get("/plans/overview")
async def get_coord_plans_overview(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return coord's CORPUS-wide work-unit status tally (tenant-scoped).

    Proxies coord ``GET /coord/work-units/overview``: ``{"row_count": N,
    "distinct_status_count": N, "facets": {"by_status_class": {...},
    "by_status": {...}, "by_status_truncated": bool, "by_status_omitted": N},
    "corpus_complete": bool}``. It takes no filters by coord's design (a
    filtered overview would move its denominator), so ``row_count`` counts
    EVERY unit — including the ``shepherd-*`` rows. The work-units list
    (``/admin/coord/work-units``) includes those rows by default and excludes
    them only when the operator asks (``exclude_slug_prefix``); under that
    exclusion the console states the difference rather than comparing unlike
    totals.

    The body is passed through UNMODELLED, so fields coord adds reach the
    console without a change here — notably ``derive_mode``
    (``"shadow"`` | ``"live"``, the deployment-wide decay-detection posture).
    An overview without it is an older coord: render the mode UNKNOWN, never
    as live.
    """
    return await _proxy_coord_get("/coord/work-units/overview", tenant_id=tenant_id)


# Declared BEFORE ``/plans/{slug}`` for the same reason ``/plans/overview`` is.
@router.get("/plans/throughput")
async def get_coord_plans_throughput(
    since: str = Query(
        ...,
        min_length=1,
        max_length=64,
        description=(
            "REQUIRED window start: an RFC 3339 timestamp "
            "(``2026-09-01T00:00:00Z``) or a UTC date (``2026-09-01``), at most "
            "366 days back. coord validates the grammar and bound and answers "
            "``400 invalid_throughput_window`` naming the parameter."
        ),
    ),
    until: str | None = Query(
        default=None,
        min_length=1,
        max_length=64,
        description="Exclusive window end, same grammar; coord defaults it to now.",
    ),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return coord's day-bucketed work-unit throughput (tenant-scoped).

    Proxies coord ``GET /coord/work-units/throughput`` (plan
    ``2026-09-19-plan-library-cannot-answer-what-to-work-on-next`` Phase 0b):
    ``{"since", "until", "bucket": "day", "timezone": "UTC", "statuses":
    ["in_progress", "shipped"], "count": N, "buckets": [{"day", "to_status",
    "count"}]}``, passed through unchanged. A day with no transition into a
    status is ABSENT from ``buckets`` by construction; do not backfill it as
    zero client-side. Read the window from the ``since``/``until`` echo rather
    than inferring it.

    ``since`` is required here as well as in coord so an unbounded scan is a
    422 at this door instead of a round trip. The value grammar and the
    366-day bound are coord's to enforce; its 400 body is forwarded.
    """
    params: dict[str, Any] = {"since": since}
    if until is not None:
        params["until"] = until
    return await _proxy_coord_get(
        "/coord/work-units/throughput", params=params, tenant_id=tenant_id
    )


@router.get("/plans/{slug}")
async def get_coord_plan(
    slug: str,
    # Opt-in, forwarded as coord's own `?with_citations=1`: the unit's PR
    # citations and its derived `delivery` view (phases delivered, attested and
    # who attested when). Absent keeps the payload byte-identical.
    with_citations: bool = Query(default=False),
    tenant_id: UUID = Depends(get_tenant_id),
    db: AsyncSession = Depends(get_async_db),
    # Optional for the same reason the list route's is — see there.
    actor: UserModel | None = Depends(get_audit_actor_user_optional),
) -> Any:
    """Return a single work-unit from coord, annotated with the body signals.

    Proxies coord ``GET /coord/work-units/{slug}``; the response envelope
    is ``{"work_unit": {...}, "recent_history": [...], "citations": [...]}``.

    The same annotation the list route applies, through the same helper and
    over a one-row page: the detail surface must not be able to disagree with
    the row the operator clicked to reach it.
    """
    payload = await _proxy_coord_get(
        f"/coord/work-units/{slug}",
        tenant_id=tenant_id,
        params={"with_citations": "1"} if with_citations else None,
    )
    if isinstance(payload, dict) and isinstance(payload.get("work_unit"), dict):
        payload["body_signal"] = await _apply_body_signals(
            [payload["work_unit"]], db=db, user=actor, tenant_id=tenant_id
        )
    return payload


@router.get("/plans/{slug}/history")
async def get_coord_plan_history(
    slug: str,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return the status-transition history for a work-unit (tenant-scoped).

    Proxies coord ``GET /coord/work-units/{slug}/history``.
    """
    return await _proxy_coord_get(
        f"/coord/work-units/{slug}/history", tenant_id=tenant_id
    )


#: A work-unit slug as coord mints them (dated or opaque stems): it starts with
#: an alphanumeric, so ``.``/``..`` can never reach the proxied path as a
#: segment and re-point the forwarded operator bearer at another coord route.
_ATTRIBUTION_SLUG_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9._-]*$"


@router.get("/plans/{slug}/attribution")
async def get_coord_plan_attribution(
    slug: str = Path(
        ..., min_length=1, max_length=255, pattern=_ATTRIBUTION_SLUG_PATTERN
    ),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return who shipped a work unit, as session DISPLAY NAMES (operator only).

    Proxies coord's admin-console-only ``GET /coord/work-units/{slug}/attribution``
    (plan ``2026-09-19-plan-library-cannot-answer-what-to-work-on-next`` Phase
    0d / Phase 7, ``work_unit_attribution.rs``): ``{"slug",
    "attribution_available", "shipped_by": [{"session_name", "pr_refs":
    [{"repo", "pr_number", "merged", "attribution_is_single_session"}]}],
    "unnamed_session_count", "unverified_session_count",
    "unattributed_pr_count"}`` — or, when coord cannot tenant-confine the
    attribution, ``attribution_available: false`` with ``unavailable_reason``,
    ``unavailable_detail`` and every count ``null``. A coord that predates
    ``unverified_session_count`` omits it; the console reads that as "not
    reported", never as zero. Passed through UNMODELLED;
    coord never puts a raw session id on this body, and nothing here adds one.

    Operator tier ONLY, mechanically: :func:`get_tenant_id` resolves the
    caller through coord's operator ``/admin/coord/me`` door, which a device
    or agent JWT can never pass, and the forwarded Cognito bearer is what coord
    authorizes on. There is deliberately no device/agent twin of this route.

    A foreign slug and a nonexistent one are the same coord 404, forwarded.
    """
    return await _proxy_coord_get(
        f"/coord/work-units/{slug}/attribution", tenant_id=tenant_id
    )


@router.post("/plans/{slug}/transition")
async def post_coord_plan_transition(
    slug: str,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Transition a work-unit to a new status (tenant-scoped, admin-gated).

    The dashboard sends ``{"status": "<new>", "note": "<optional>"}``. The
    coord ``POST /coord/work-units/{slug}/operator-transition`` route expects
    ``{"to_status": "<new>", "by_actor": "<who>", "reason": "<optional>"}``
    (``to_status`` + ``by_actor`` both required, non-empty) — the SAME wire
    shape the retired ``/coord/plans/{slug}/transition`` used. Remap the
    operator-friendly body onto that contract here so the dashboard control
    stays unchanged. ``by_actor`` is stamped with the operator marker (this
    surface is an admin lever audited via the history ``by_actor`` column).
    """
    to_status = body.get("status") or body.get("to_status")
    # `by_actor` is sent for compatibility with the currently-deployed coord,
    # whose operator-transition still requires a non-empty body actor. A coord
    # follow-up (work-units audit-actor fix) derives the actor server-side from
    # the authenticated operator and IGNORES this field; once that is deployed
    # this line can be dropped.
    transition_body: dict[str, Any] = {
        "to_status": to_status,
        "by_actor": body.get("by_actor") or "operator:web-admin",
    }
    note = body.get("note") if body.get("note") is not None else body.get("reason")
    if note is not None:
        transition_body["reason"] = note
    from_status = body.get("from_status")
    if from_status is not None:
        transition_body["from_status"] = from_status
    return await _proxy_coord_post(
        f"/coord/work-units/{slug}/operator-transition",
        transition_body,
        tenant_id=tenant_id,
    )


# A work-unit slug as it is interpolated into a coord path: constrained so a
# decoded `?` or `#` cannot redirect a write to a different coord route, and a
# dot-only slug (`.`, `..`) cannot be normalized away as a path segment.
PlanSlug = Annotated[str, Path(pattern=r"^\.*[A-Za-z0-9_-][A-Za-z0-9._-]*$")]


def _operator_actor_label(actor: UserModel | None) -> str:
    """The audit label an operator write carries to coord: ``operator:<email>``.

    Coord's operator doors take the actor as a body field (an operator bearer
    carries no device identity), so the web names the authenticated operator
    here rather than stamping the same literal for everyone. Falls back to the
    generic marker only when no authenticated user resolved.
    """
    email = getattr(actor, "email", None) if actor is not None else None
    return f"operator:{email}" if email else "operator:web-admin"


@router.patch("/plans/{slug}/schedule-metadata")
async def patch_coord_plan_schedule_metadata(
    slug: PlanSlug,
    body: dict[str, Any] = Body(...),
    tenant_id: UUID = Depends(require_coord_tenant_admin),
    actor: UserModel | None = Depends(get_audit_actor_user_optional),
) -> Any:
    """Write a work-unit's SCHEDULE metadata (tenant-scoped, admin-gated).

    Plan ``2026-11-25-overview-timeline-and-milestones-derive-from-coord``
    Phase 5: the Project Overview derives its phases, phase-to-unit links and
    milestone links from a unit's ``metadata`` and shows nothing a person
    cannot correct in coord, so this is the person's door for exactly those
    keys. The dashboard sends ``{"metadata_patch": {...}, "from_updated_at"?}``;
    coord's ``POST /coord/work-units/{slug}/operator-schedule-metadata`` owns
    the closed key set (``phases``, ``phase_units``, ``parent``,
    ``parent_phase``, ``intent_initiative``) and every validation, and its typed
    422 (``{"error": "metadata_key_not_allowed", "key": ...}``) is forwarded
    verbatim. ``by_actor`` is the authenticated operator, never the browser's.
    """
    patch = body.get("metadata_patch")
    if not isinstance(patch, dict):
        raise refusal_error(
            422,
            RefusalCode.invalid_request,
            NextActionKind.fix_request,
            "metadata_patch must be a JSON object",
            discriminator="schedule_metadata_patch_not_object",
        )
    coord_body: dict[str, Any] = {
        "metadata_patch": patch,
        "by_actor": _operator_actor_label(actor),
    }
    if body.get("from_updated_at") is not None:
        coord_body["from_updated_at"] = body["from_updated_at"]
    return await _proxy_coord_post(
        f"/coord/work-units/{slug}/operator-schedule-metadata",
        coord_body,
        tenant_id=tenant_id,
        structured_errors=True,
    )


def _evidence_body(
    body: dict[str, Any],
    allowed: tuple[str, ...],
    required: tuple[str, ...],
    actor: UserModel | None,
) -> dict[str, Any]:
    """Assemble a closed coord body: only ``allowed`` keys of the browser's
    body, ``required`` ones present, plus the authenticated operator as
    ``by_actor`` (never the browser's)."""
    missing = [k for k in required if body.get(k) is None]
    if missing:
        raise refusal_error(
            422,
            RefusalCode.invalid_request,
            NextActionKind.fix_request,
            f"missing required field(s): {', '.join(missing)}",
            discriminator="evidence_body_missing_required",
        )
    out = {k: body[k] for k in allowed if body.get(k) is not None}
    out["by_actor"] = _operator_actor_label(actor)
    return out


@router.post("/plans/{slug}/phase-attestations")
async def post_coord_plan_phase_attestation(
    slug: PlanSlug,
    body: dict[str, Any] = Body(...),
    tenant_id: UUID = Depends(require_coord_tenant_admin),
    actor: UserModel | None = Depends(get_audit_actor_user_optional),
) -> Any:
    """Record a phase attestation on a work unit (tenant-scoped, admin-gated).

    Plan ``2026-11-25-overview-timeline-and-milestones-derive-from-coord``
    Phase 6: the person's door for "this phase is done and here is the
    evidence", which the Project Overview shows as ``Confirmed done on <date>``.
    Proxies coord ``POST /coord/work-units/{slug}/operator-phase-attestations``;
    coord resolves the evidence (a finding or prompt-document id) within the
    caller's tenant at write time. ``by_actor`` is the authenticated operator.
    """
    return await _proxy_coord_post(
        f"/coord/work-units/{slug}/operator-phase-attestations",
        _evidence_body(
            body,
            (
                "phase_index",
                "evidence_kind",
                "evidence_ref",
                "evidence_min_version",
                "note",
            ),
            ("phase_index", "evidence_kind", "evidence_ref"),
            actor,
        ),
        tenant_id=tenant_id,
        structured_errors=True,
    )


@router.delete("/plans/{slug}/phase-attestations")
async def delete_coord_plan_phase_attestation(
    slug: PlanSlug,
    body: dict[str, Any] = Body(...),
    tenant_id: UUID = Depends(require_coord_tenant_admin),
    actor: UserModel | None = Depends(get_audit_actor_user_optional),
) -> Any:
    """Retract a phase attestation (the row stays, marked retracted)."""
    return await _proxy_coord_delete(
        f"/coord/work-units/{slug}/operator-phase-attestations",
        body=_evidence_body(
            body,
            ("phase_index", "evidence_kind", "evidence_ref", "retraction_reason"),
            ("phase_index", "evidence_kind", "evidence_ref"),
            actor,
        ),
        tenant_id=tenant_id,
        structured_errors=True,
    )


@router.post("/plans/{slug}/citations")
async def post_coord_plan_citation(
    slug: PlanSlug,
    body: dict[str, Any] = Body(...),
    tenant_id: UUID = Depends(require_coord_tenant_admin),
    actor: UserModel | None = Depends(get_audit_actor_user_optional),
) -> Any:
    """Cite a PR as delivery evidence for a work unit (admin-gated).

    Proxies coord ``POST /coord/work-units/{slug}/operator-citations``. A
    citation only FEEDS coord's delivery check, which reads whether the PR
    actually landed, so citing one cannot mark a unit shipped.
    """
    return await _proxy_coord_post(
        f"/coord/work-units/{slug}/operator-citations",
        _evidence_body(
            body, ("repo", "pr_number", "source"), ("repo", "pr_number"), actor
        ),
        tenant_id=tenant_id,
        structured_errors=True,
    )


@router.delete("/plans/{slug}/citations")
async def delete_coord_plan_citation(
    slug: PlanSlug,
    body: dict[str, Any] = Body(...),
    tenant_id: UUID = Depends(require_coord_tenant_admin),
    actor: UserModel | None = Depends(get_audit_actor_user_optional),
) -> Any:
    """Retract a manually recorded PR citation (coord-authored ones stay)."""
    return await _proxy_coord_delete(
        f"/coord/work-units/{slug}/operator-citations",
        body=_evidence_body(body, ("repo", "pr_number"), ("repo", "pr_number"), actor),
        tenant_id=tenant_id,
        structured_errors=True,
    )


# ---- Primary trees (Phase 1 substrate) -----------------------------------


@router.get("/trees/by-device/{device_id}")
async def get_trees_by_device(
    device_id: str,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return primary-tree rows for a device (tenant-scoped)."""
    return await _proxy_coord_get(
        f"/coord/trees/by-device/{device_id}", tenant_id=tenant_id
    )


@router.get("/trees/contention")
async def get_trees_contention(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return primary-tree contention view across the fleet (tenant-scoped)."""
    return await _proxy_coord_get("/coord/trees/contention", tenant_id=tenant_id)


# ---- Pull-decision audit feed (repo_pull domain) -------------------------
#
# Plan ``2026-05-30-coord-pull-decision-ui.md`` Phase 2 (Feature A). Verbatim
# proxy of coord's ``GET /coord/policies/resolutions`` filtered to the
# ``repo_pull`` decision domain — the audit feed for the autonomous
# "is now a safe moment to pull origin/main?" judgment. Coord parses each
# ``coord.policy_rule_resolutions`` row into a clean ``PullDecisionRow`` DTO
# server-side, so this proxy forwards the JSON untouched (same posture as
# ``get_trees_by_device``). Tenant-scoped: coord derives the tenant from the
# forwarded Cognito bearer (post-T2b — no ``X-Qontinui-Tenant-Id`` header).


@router.get("/coord/pull-decisions")
async def get_pull_decisions(
    device_id: str | None = Query(default=None),
    repo: str | None = Query(default=None),
    limit: int | None = Query(default=None, ge=1, le=500),
    since: str | None = Query(default=None),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return the ``repo_pull`` decision audit feed from coord (tenant-scoped).

    Forwards to coord's ``GET /coord/policies/resolutions`` with
    ``decision_domain=repo_pull`` always pinned, plus the optional
    ``device_id`` / ``repo`` / ``limit`` / ``since`` filters. Drives the
    ``/admin/coord/pull-decisions`` activity page.
    """
    params: dict[str, Any] = {"decision_domain": "repo_pull"}
    if device_id:
        params["device_id"] = device_id
    if repo:
        params["repo"] = repo
    if limit:
        params["limit"] = limit
    if since:
        params["since"] = since
    return await _proxy_coord_get(
        "/coord/policies/resolutions", tenant_id=tenant_id, params=params
    )


# ---- Operator touches (the operator-touch read + constraint verdict) -----
#
# Plan ``2026-08-27-operator-touch-read-and-surface`` Phase C3 (C3a item 3).
# coord's ``GET /coord/operator-touches`` is the FIRST read door over
# ``coord.operator_touches``: one payload carrying the window aggregate
# (per-disposition totals, reason classes ranked by share), a keyset page of
# touches, and the constraint verdict — computed once in coord and served on
# both routes below so the ``/admin/coord/operator-touches`` health strip is
# DERIVED from the page's own payload rather than separately fetched (C3c).
#
# Error posture: ``_proxy_coord_passthrough``, not ``_proxy_coord_get``. coord
# answers an unreadable store with a typed ``503 {"error":
# "schema_migration_pending"|"db_unavailable", "detail"}`` and a bad query
# with ``400 {"error": "bad_request", "detail"}``; the page renders those as
# "unknown", never as an empty-but-healthy store, so the browser needs coord's
# ``error`` key intact rather than folded into this module's generic envelope.
#
# Every query parameter is forwarded EXPLICITLY, unchanged, and only when set;
# this edge adds no validation of its own. coord answers a bad query in two
# shapes, and both pass through verbatim:
#
# * a VALUE error it validates itself — ``window_days`` not 7|30, an unknown
#   ``disposition``, a malformed ``before`` cursor — is its typed
#   ``400 {"error": "bad_request", "detail"}``; ``limit`` out of range is
#   clamped, not refused;
# * a TYPE error caught by axum's plain ``Query<...>`` extractor before coord's
#   handler runs — ``window_days=abc``, ``open_only=yes``, a ``limit`` that
#   overflows ``i64`` — is axum's PLAIN-TEXT 400, which
#   ``_proxy_coord_passthrough`` wraps as ``{"error": "<axum's text>"}``.
#
# Typing the params here would instead answer a FastAPI 422 of a third shape,
# which the page would misattribute to coord.


@router.get("/coord/operator-touches")
async def get_operator_touches(
    window_days: str | None = Query(default=None),
    disposition: str | None = Query(default=None),
    open_only: str | None = Query(default=None),
    actionable_only: str | None = Query(default=None),
    limit: str | None = Query(default=None),
    before: str | None = Query(default=None),
    tenant_id: UUID = Depends(get_tenant_id),
) -> JSONResponse:
    """Proxy coord's ``GET /coord/operator-touches`` (tenant-scoped).

    Response shape is coord-authored and passed through untouched —
    ``measurement`` (``measured`` | ``not_yet_measured``), ``window_days``,
    ``aggregate_included`` (``false`` on a ``before`` page, where every
    aggregate field and ``constraint_verdict`` are ``null``),
    ``measured_since``, ``covered_days``, ``totals``, ``agent_absorbed_rate``,
    ``unknown_share``, ``policy_authorized_split``, ``reason_classes``,
    ``touches``, ``next_cursor`` and ``constraint_verdict``.

    Every parameter is declared as a STRING and forwarded unchanged. coord
    clamps ``limit`` to ``1..200``, answers a VALUE error with its typed
    ``400 {"error": "bad_request", "detail"}``, and a TYPE error (``abc`` for
    an integer, ``yes`` for a boolean) with axum's plain-text 400, which the
    passthrough wraps as ``{"error": "<text>"}`` — see the section note.
    Typing them here would answer a FastAPI ``422 {detail: [...]}`` instead,
    which the page would misattribute to coord. A ``not_yet_measured`` store is coord's
    answer, not a failure; coord's 400/503 bodies pass through verbatim.
    """
    candidates = {
        "window_days": window_days,
        "disposition": disposition,
        "open_only": open_only,
        "actionable_only": actionable_only,
        "limit": limit,
        "before": before,
    }
    params: dict[str, Any] = {k: v for k, v in candidates.items() if v}
    return await _proxy_coord_passthrough(
        "GET",
        "/coord/operator-touches",
        tenant_id=tenant_id,
        params=params or None,
    )


@router.get("/coord/operator-touches/constraint-verdict")
async def get_operator_touch_constraint_verdict(
    window_days: str | None = Query(default=None),
    tenant_id: UUID = Depends(get_tenant_id),
) -> JSONResponse:
    """Proxy coord's ``GET /coord/operator-touches/constraint-verdict``.

    The standalone form of the ``constraint_verdict`` object the touch read
    carries inline: ``{verdict: "operator"|"machines"|"tokens"|"unknown",
    reason, inputs, unknown_inputs, computed_at}``. ``unknown`` is a permitted
    verdict, never a default. Error bodies pass through verbatim.
    """
    params: dict[str, Any] | None = (
        {"window_days": window_days} if window_days else None
    )
    return await _proxy_coord_passthrough(
        "GET",
        "/coord/operator-touches/constraint-verdict",
        tenant_id=tenant_id,
        params=params,
    )


# ---- Overlord session flow (the pass-ledger reads) ------------------------
#
# Plan ``2026-10-23-the-overlord-keeps-no-record-of-session-flow-so-its-
# development-runs-on-anecdote`` Phase 4. coord's ``coord.overlord_passes`` /
# ``coord.overlord_pass_rows`` hold one row per ``/triage-sessions`` pass and
# one per terminal it screened; ``GET /coord/overlord/flow`` derives the flow
# metrics (time-to-close, nudge→progress, nudge→finished, unchanged sessions,
# UNKNOWN share, the per-pass verdict series) over a window of them, and the
# two ``passes`` routes read the ledger itself. These proxies feed the
# ``/admin/coord/overlord/flow`` page.
#
# Error posture is the operator-touch section's, for the same reason:
# ``_proxy_coord_passthrough``. coord answers a ledger the web revision has not
# provisioned with a typed ``503 {"error": "schema_migration_pending"}``, a
# query it refuses with a typed ``422`` naming the field
# (``invalid_vocabulary`` / ``invalid_shape``), and an absent pass with
# ``404 {"error": "pass_not_found"}``. The page renders a failed read as
# UNKNOWN and needs coord's ``error`` key intact to say why.
#
# Every QUERY parameter is declared as a string and forwarded EXPLICITLY,
# unchanged, and only when set. coord owns their bounds (``window_hours`` max
# 2160, ``unchanged_min_passes`` min 2, ``limit`` max 200, …); restating them
# here would answer a FastAPI ``422 {detail: [...]}`` of a third shape — which
# the page would misattribute to coord — and would drift from coord's own
# numbers. What this edge DOES validate is the one input it splices into a URL
# PATH: ``pass_id`` is typed ``UUID``, so ``..`` or an encoded separator can
# never re-address a different coord route, and the canonical form is what
# goes on the wire. A parameter the contract does not name is not declared,
# so FastAPI drops it rather than forwarding it.


@router.get("/coord/overlord/flow")
async def get_overlord_flow(
    window_hours: str | None = Query(default=None),
    device_id: str | None = Query(default=None),
    runner_port: str | None = Query(default=None),
    unchanged_min_passes: str | None = Query(default=None),
    nudge_window_passes: str | None = Query(default=None),
    group_by: str | None = Query(default=None),
    tenant_id: UUID = Depends(get_tenant_id),
) -> JSONResponse:
    """Proxy coord's ``GET /coord/overlord/flow`` (tenant-scoped).

    Response shape is coord-authored and passed through untouched —
    ``window``, ``truncated``, ``passes_considered``,
    ``full_passes_considered``, ``time_to_close`` (``median_secs`` /
    ``p90_secs`` are ``null`` when ``count == 0``), ``nudge`` (rates ``null``
    when ``nudged == 0``), ``unchanged``, ``unknown_share`` (``share`` ``null``
    over an empty pass), ``verdict_series`` and, with
    ``group_by=overlord_version``, ``groups``. A ``null`` is coord saying
    "not measurable", and must reach the page as ``null`` — never a ``0``.

    Every parameter is a STRING forwarded unchanged; coord's typed 422/503
    bodies pass through verbatim — see the section note.
    """
    candidates = {
        "window_hours": window_hours,
        "device_id": device_id,
        "runner_port": runner_port,
        "unchanged_min_passes": unchanged_min_passes,
        "nudge_window_passes": nudge_window_passes,
        "group_by": group_by,
    }
    params: dict[str, Any] = {k: v for k, v in candidates.items() if v}
    return await _proxy_coord_passthrough(
        "GET",
        "/coord/overlord/flow",
        tenant_id=tenant_id,
        params=params or None,
    )


@router.get("/coord/overlord/passes")
async def list_overlord_passes(
    device_id: str | None = Query(default=None),
    runner_port: str | None = Query(default=None),
    scope: str | None = Query(default=None),
    mode: str | None = Query(default=None),
    since: str | None = Query(default=None),
    limit: str | None = Query(default=None),
    offset: str | None = Query(default=None),
    tenant_id: UUID = Depends(get_tenant_id),
) -> JSONResponse:
    """Proxy coord's ``GET /coord/overlord/passes`` (tenant-scoped list).

    Answers ``{ok, passes, total_matching, truncated, limit, offset}``, newest
    ``started_at`` first, each pass WITHOUT its rows. Filters are strings
    forwarded unchanged (``scope`` ``full|filtered``, ``mode``
    ``report|act``, ``since`` RFC 3339, ``limit`` ≤ 200 — coord validates);
    error bodies pass through verbatim.
    """
    candidates = {
        "device_id": device_id,
        "runner_port": runner_port,
        "scope": scope,
        "mode": mode,
        "since": since,
        "limit": limit,
        "offset": offset,
    }
    params: dict[str, Any] = {k: v for k, v in candidates.items() if v}
    return await _proxy_coord_passthrough(
        "GET",
        "/coord/overlord/passes",
        tenant_id=tenant_id,
        params=params or None,
    )


@router.get("/coord/overlord/passes/{pass_id}")
async def get_overlord_pass(
    pass_id: UUID,
    tenant_id: UUID = Depends(get_tenant_id),
) -> JSONResponse:
    """Proxy coord's ``GET /coord/overlord/passes/{pass_id}`` (tenant-scoped).

    Answers ``{ok, pass: {<pass fields>, rows: [...]}}``; a pass absent in the
    caller's tenant is coord's ``404 {"error": "pass_not_found"}``, passed
    through verbatim. ``pass_id`` is typed ``UUID`` because it is spliced into
    the coord URL path — see the section note.
    """
    return await _proxy_coord_passthrough(
        "GET",
        f"/coord/overlord/passes/{pass_id}",
        tenant_id=tenant_id,
    )


# ---- Alerts (full rollup; read API for agents and the red-main banner) ---


def _nonblank(values: list[str] | None) -> list[str] | None:
    """Drop blank entries from a repeatable query param.

    ``?severity=`` arrives as ``[""]`` (truthy!), and a bare
    ``?severity=&severity=critical`` as ``["", "critical"]``. Forwarding
    the blank turns a "no filter" intent into a filter that matches
    nothing. Returns ``None`` when nothing survives so the caller can
    omit the param rather than send an empty list.
    """
    if not values:
        return None
    kept = [v.strip() for v in values if v and v.strip()]
    return kept or None


@router.get("/alerts")
async def get_coord_alerts(
    include_resolved: bool = Query(default=False),
    severity: list[str] | None = Query(default=None),
    kind: list[str] | None = Query(default=None),
    limit: int | None = Query(default=None, ge=1, le=1000),
    cursor: str | None = Query(default=None),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return the full ``coord.alerts`` rollup with optional filters.

    Exposes ALL alert kinds. Its operator PAGE is gone (plan
    ``2026-09-18-notifications-are-agent-actions-and-alerts-are-agent-work``
    D7), but the read API stays for its consumers: the console's
    ``RedMainBanner`` (``?kind=red_main&kind=deploy_red``, reading each
    row's ``claimed`` / ``claim`` fields, and on a ``deploy_red`` row coord's
    live ``detail.blocks_merging`` plus ``detail.blocking_workflows`` — the
    workflow(s) a blocking row is on) and agent tooling. The kind
    vocabulary is **served by the API** — coord returns the distinct kind
    list in the response, so neither this proxy nor a caller hardcodes it
    (an enumeration here went stale the moment a new watcher shipped).

    ``severity`` and ``kind`` are REPEATABLE
    (``?kind=stale_wip&kind=red_main``) so the UI can multi-select; they
    ride the wire as repeated query keys, which is what coord parses.
    ``limit`` / ``cursor`` page the result; the response carries
    ``total_count`` (the unpaged, filter-applied count) so a caller that
    asks for ``?limit=1`` can still render an honest badge. ``limit`` is
    bounded ``1..1000`` at the edge (coord's stated hard max) so a
    nonsense value 422s here rather than relying on coord's clamp.

    The coord response is passed through **untouched** — no re-wrapping,
    no re-keying — so ``total_count``, the kind list, and any field coord
    adds later reach the frontend without a change here.

    Tenant-scoped — the underlying ``coord.alerts`` rollup is fleet-wide
    today but the tenant header lets coord-side enforcement filter once
    the alert producer stamps a tenant_id per row.
    """
    params: dict[str, Any] = {"include_resolved": include_resolved}
    # Lists are forwarded AS LISTS: httpx encodes a sequence value as
    # repeated keys (`kind=a&kind=b`). Stringifying them here would put
    # the literal `['a', 'b']` on the wire and coord would silently match
    # nothing.
    #
    # Blank values are dropped, not forwarded: FastAPI yields `[""]` for
    # an explicitly-empty `?severity=`, which is truthy. Forwarding it
    # would ask coord for the alerts whose severity is the empty string —
    # zero rows — instead of "no severity filter". Absent, empty, or
    # all-blank → the param is omitted entirely.
    severity = _nonblank(severity)
    kind = _nonblank(kind)
    if severity:
        params["severity"] = severity
    if kind:
        params["kind"] = kind
    if limit is not None:
        params["limit"] = limit
    if cursor is not None:
        params["cursor"] = cursor
    return await _proxy_coord_get("/coord/alerts", params=params, tenant_id=tenant_id)


@router.get("/alerts/fault-to-visibility")
async def get_coord_alerts_fault_to_visibility(
    window: str | None = Query(default=None),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return coord's fault-to-visibility interval per alert kind.

    Proxies coord ``GET /coord/alerts/fault-to-visibility`` (plan
    ``2026-09-20-the-second-ratchet-domain-is-operations-and-its-cost-is-compared-to-the-first``
    Phase 4, G1). The interval is ``visible_at - onset_at`` over
    ``coord.alerts`` episodes: how long a fault existed before anyone who can
    act on it could see it. p50/p90 are computed per kind **only over
    episodes whose onset is known**, and coord ships ``onset_known_n`` beside
    ``episodes_n`` so that share is read as the headline next to the
    percentile, never dropped. An episode whose ``onset_basis`` is ``none``
    counts in ``episodes_n`` and not in the percentile — its onset is
    UNKNOWN, and ``first_seen_at`` is never substituted for it (that would
    report a zero interval for exactly the faults this read exists to find).
    A ``null`` percentile is "no known-onset episode", not zero seconds.

    ``window`` is forwarded verbatim when set; coord owns its grammar and its
    default, and a value it cannot parse comes back as coord's own 4xx rather
    than being re-validated (and eventually mis-validated) here. The body is
    passed through untouched — no ``response_model`` — so a field coord adds
    reaches the console without a change in this module.
    """
    params: dict[str, Any] = {}
    if window is not None:
        params["window"] = window
    return await _proxy_coord_get(
        "/coord/alerts/fault-to-visibility",
        params=params or None,
        tenant_id=tenant_id,
    )


# ---- Notifications (append-only event feed; sibling of /alerts) ----------
#
# Plan ``2026-08-05-coord-notifications-type-and-tab.md`` Change 4.
#
# `coord.notifications` is the EVENT type, the deliberate counterpart to
# `coord.alerts` (the CONDITION type): append-only, never resolves, one row
# per occurrence, with per-principal read state. It answers "what happened
# while I was away?" where alerts answer "what is wrong right now?".
#
# - `/operations/notifications`           → coord `GET  /coord/notifications`
# - `/operations/notifications/mark-read` → coord `POST /coord/notifications/mark-read`
#
# Both back `/admin/coord/notifications` and the `CoordNav` unread badge.
# Until the `coord.notifications` alembic revision deploys, coord answers
# both with ``503 {"error": "schema_migration_pending"}`` (its best-effort
# schema-readiness degrade); that status passes through this proxy verbatim
# and BOTH frontend surfaces treat it as "nothing to show", never an error.
#
# The GET forwards its params verbatim and validates nothing (coord clamps).
# The POST is the opposite and deliberately so: it is the only DESTRUCTIVE,
# UNDOABLE-BY-NOBODY operation on this surface, so its body is typed and
# arm-checked here as well as in coord. See `NotificationsMarkReadBody`.


@router.get("/notifications")
async def get_coord_notifications(
    limit: int | None = Query(
        default=None,
        description="Page size. Forwarded verbatim — coord owns the default and the clamp.",
    ),
    cursor: str | None = Query(
        default=None,
        description="Opaque keyset cursor from a prior response's ``next_cursor``.",
    ),
    kind: str | None = Query(default=None, description="Filter by notification kind."),
    unread_only: bool | None = Query(
        default=None,
        description="Restrict to notifications the calling principal has not read.",
    ),
    via: str | None = Query(
        default=None,
        description="Filter on the coord-stamped ``detail.via`` — ``agent_evidence`` "
        "is every agent escalate clearance. Coord owns the vocabulary and "
        "answers 400 ``unknown_via`` for anything else.",
    ),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return the ``coord.notifications`` feed for the calling principal.

    Response envelope mirrors coord:
    ``{"notifications": [...], "next_cursor": str|null, "total": N,
    "unread_count": N}``. ``total`` and ``unread_count`` are server-computed
    scalars distinct from the page — consumers (notably the ``CoordNav``
    badge) MUST read those and never derive a count from
    ``notifications.length``, which is the page size.

    Every paging/filter param is forwarded **verbatim** and only when the
    caller set it: a proxy that swallowed ``limit`` would re-create, one
    layer up, exactly the ignored-paging defect this plan exists to fix.
    Bounds live in coord (single clamp, single place); this hop adds none.

    Tenant-scoped and operator-bearer-forwarding, same posture as the
    sibling ``/operations/alerts`` rollup — coord derives the read-state
    principal (``operator:<uuid>`` / ``device:<uuid>``) from that bearer.
    """
    params: dict[str, Any] = {}
    if limit is not None:
        params["limit"] = limit
    if cursor is not None:
        params["cursor"] = cursor
    if kind is not None:
        params["kind"] = kind
    if unread_only is not None:
        params["unread_only"] = unread_only
    if via is not None:
        params["via"] = via
    return await _proxy_coord_get(
        "/coord/notifications", params=params or None, tenant_id=tenant_id
    )


class NotificationsMarkReadBody(BaseModel):
    """Body for ``POST /operations/notifications/mark-read``.

    Mirrors coord's ``MarkReadRequest``. **Coord remains the authority** — this
    model is defence in depth at the boundary, not a second source of truth, so
    it must be kept in lockstep and must never accept something coord rejects.

    The shape exists in this exact form because of a defect found in coord
    review 2026-08-15. Coord took ``Option<Json<MarkReadRequest>>``, and axum
    maps **every** deserialization failure to ``None`` — a wrong
    ``Content-Type``, a non-UUID id, or the natural TypeScript spelling
    ``{"notificationIds": [...]}`` all arrived as ``None``, which the SQL then
    read as *mark the entire tenant read*. Ninety days of read state, destroyed
    by a typo, with no mark-UNREAD anywhere in the API to undo it.

    So the two operations are DISJOINT and both EXPLICIT:

    - ``{"notification_ids": ["<uuid>", ...]}`` — mark exactly those rows. An
      empty list marks nothing, which is a legitimate no-op.
    - ``{"all": true}`` — mark everything unread for this principal.

    Setting both, setting neither, or spelling ``all`` as anything but ``true``
    is rejected. Absent/``null`` no longer means "all"; that overload is
    precisely what made the bug reachable, and the fix is worth nothing if this
    hop quietly re-introduces it.

    ``extra="forbid"`` is the other half: a misspelled field is a loud reject
    here rather than a silently-ignored key that leaves the request looking
    like the dangerous empty body.
    """

    model_config = ConfigDict(extra="forbid")

    notification_ids: list[UUID] | None = Field(
        default=None,
        description="Mark exactly these notifications read. Empty list = no-op. "
        "Mutually exclusive with `all`.",
    )
    all: bool | None = Field(
        default=None,
        description="Must be `true` when present: mark every unread "
        "notification for the calling principal. Mutually exclusive with "
        "`notification_ids`. There is no undo.",
    )


@router.post("/notifications/mark-read")
async def post_coord_notifications_mark_read(
    body: NotificationsMarkReadBody,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Mark notifications read for the calling principal.

    Exactly one of two disjoint, explicit operations — see
    :class:`NotificationsMarkReadBody` for why the "absent body means mark
    everything" spelling was removed rather than merely discouraged:

    - ``{"notification_ids": ["<uuid>", ...]}`` → mark those rows.
    - ``{"all": true}`` → mark every unread row for this principal.

    Anything else — both arms, neither arm, ``{"all": false}``, an unknown or
    misspelled field, a non-UUID id — is rejected here and never reaches coord.
    The arm-selection rule answers ``400`` to match coord's own status for it;
    type/shape violations answer FastAPI's standard ``422``. Both are hard
    rejects, and neither can degrade into a mark-all.

    Coord answers ``{"marked": N, "unread_count": N}``.

    Gated on ``get_tenant_id`` rather than ``require_coord_tenant_admin``:
    read state is **per-principal** (coord derives ``actor_key`` solely from
    the forwarded bearer, and no body field can influence it), so this mutates
    only the caller's own view and is not an administrative action. Marking
    read is idempotent coord-side — ``ON CONFLICT DO NOTHING``, so re-marking
    never moves an existing ``read_at``.
    """
    provided = body.model_fields_set
    has_ids = "notification_ids" in provided and body.notification_ids is not None
    has_all = "all" in provided and body.all is not None
    if has_ids and has_all:
        raise HTTPException(
            status_code=400,
            detail="Send either `notification_ids` or `all: true`, not both.",
        )
    if not has_ids and not has_all:
        raise HTTPException(
            status_code=400,
            detail="Send `notification_ids: [...]` to mark specific rows, or "
            "`all: true` to mark everything. An absent or null selection is "
            "not a way to say `all`.",
        )
    if has_all and body.all is not True:
        raise HTTPException(
            status_code=400,
            detail="`all` must be `true` when present. To mark nothing, send "
            "`notification_ids: []`.",
        )
    # ``mode="json"`` renders the parsed UUIDs back to strings (httpx cannot
    # serialize UUID objects); ``exclude_none`` keeps the unused arm off the
    # wire entirely, which coord's `deny_unknown_fields` tolerates but which
    # would otherwise re-send the very `null` this route exists to reject.
    return await _proxy_coord_post(
        "/coord/notifications/mark-read",
        body.model_dump(mode="json", exclude_none=True),
        tenant_id=tenant_id,
    )


# ---- Operator action items (owed operator to-dos; pushed to the phone) ---
#
# Plan ``2026-10-12-operator-action-items-pushed-to-the-phone`` Phase 3.
#
# `coord.operator_action_items` holds a to-do the OPERATOR owes — created when
# a gate with a `notify_operator` continuation clears, or when an agent posts
# one — with an `open -> done | dismissed` lifecycle and a push-delivery state
# coord records on the row. It is neither a notification (append-only, no
# lifecycle) nor an agent question (a decision with a blocked asker).
#
# - `/operations/action-items`         -> coord `GET  /coord/operator-action-items`
# - `/operations/action-items/resolve` -> coord `POST /coord/operator-action-items/resolve`
#
# Both back `/admin/coord/action-items`. Until the `coord.operator_action_items`
# alembic revision deploys, coord answers ``503 {"error":
# "schema_migration_pending"}``; that passes through verbatim and the page
# reads it as "nothing to show yet", never as an error.
#
# Both proxies pass ``structured_errors=True`` so coord's typed refusal
# (``schema_migration_pending``, ``already_resolved``) reaches the browser as
# the envelope's top-level ``error`` rather than as JSON text inside
# ``message`` — the page branches on that code, never on a substring.


@router.get("/action-items")
async def get_coord_operator_action_items(
    status: str | None = Query(
        default=None,
        description="`open` (coord's default) | `done` | `dismissed` | `all`. "
        "Forwarded verbatim — coord owns the vocabulary and answers 400 otherwise.",
    ),
    limit: int | None = Query(
        default=None,
        description="Page size. Forwarded verbatim — coord owns the default and the clamp.",
    ),
    cursor: str | None = Query(
        default=None,
        description="Opaque keyset cursor from a prior response's ``next_cursor``.",
    ),
    item_id: str | None = Query(
        default=None,
        description="Return at most this one item (any status).",
    ),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return the tenant's operator action items.

    Response envelope mirrors coord:
    ``{"items": [...], "next_cursor": str|null,
    "counts": {"open": N, "done": N, "dismissed": N}}``. ``counts`` are
    server-computed over the whole tenant, not the page — consumers read them
    rather than counting ``items``.

    Every param is forwarded **verbatim** and only when the caller set it;
    bounds live in coord (one clamp, one place). Tenant-scoped and
    operator-bearer-forwarding, same posture as ``/operations/notifications``.
    """
    params: dict[str, Any] = {}
    if status is not None:
        params["status"] = status
    if limit is not None:
        params["limit"] = limit
    if cursor is not None:
        params["cursor"] = cursor
    if item_id is not None:
        params["item_id"] = item_id
    return await _proxy_coord_get(
        "/coord/operator-action-items",
        params=params or None,
        tenant_id=tenant_id,
        structured_errors=True,
    )


class ActionItemResolveBody(BaseModel):
    """Body for ``POST /operations/action-items/resolve``.

    Mirrors coord's resolve request. **Coord remains the authority** — this is
    defence in depth at the boundary and must never accept something coord
    rejects. ``extra="forbid"`` makes a misspelled field a loud 422 here
    instead of a silently dropped key.
    """

    model_config = ConfigDict(extra="forbid")

    item_id: UUID = Field(description="The action item to resolve.")
    status: Literal["done", "dismissed"] = Field(
        description="Terminal status. Re-sending the same one is idempotent; "
        "a different one answers coord's 409 `already_resolved`."
    )
    note: str | None = Field(
        default=None,
        max_length=1000,
        description="Optional resolution note, at most 1000 characters.",
    )


@router.post("/action-items/resolve")
async def post_coord_operator_action_items_resolve(
    body: ActionItemResolveBody,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Resolve an action item as ``done`` or ``dismissed``.

    Coord answers ``{"item": {...}}``; ``resolved_by`` is the principal coord
    derives from the forwarded bearer, never a body field. Coord's 404 (an item
    outside the caller's tenant) and 409 ``already_resolved`` pass through with
    coord's status.
    """
    return await _proxy_coord_post(
        "/coord/operator-action-items/resolve",
        body.model_dump(mode="json", exclude_none=True),
        tenant_id=tenant_id,
        structured_errors=True,
    )


# ---- Fleet health --------------------------------------------------------


@router.get("/fleet/health")
async def get_fleet_health(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return the fleet-health rollup from coord (tenant-scoped).

    The body is coord's ``get_fleet_health`` envelope, passed through
    untouched: ``devices`` (the per-machine
    ``DeviceHealthSnapshot`` roster), ``count``, ``by_state``,
    ``liveness``, ``excluded`` / ``excluded_error``, ``alerts``,
    ``kv_bucket`` and ``as_of``. This route declares no
    ``response_model``, so nothing here filters a field coord adds.

    Coord also serves ``alerts_scrape_up`` (beside the ``alerts``
    severity rollup, for API consumers), ``credential_dark_scrape_up``,
    ``pageout`` (the page-out sink's posture) and — since plan
    ``2026-09-18-notifications-are-agent-actions-and-alerts-are-agent-work``
    Phase 7 — the ``conditions`` block. The web app reads
    ``credential_dark_scrape_up`` and ``conditions``; it no longer reads
    ``alerts`` / ``alerts_scrape_up`` or ``pageout`` (the severity badges and
    the pageout-sink note they fed were replaced by the Dev Ops Conditions
    panel in Phase 8).

    ``conditions`` answers "is anything degraded that no agent is
    handling?", computed under the same visibility predicate as
    ``/coord/alerts``: ``open`` / ``claimed`` / ``unclaimed`` (agent work by
    lease state), ``unclaimed_oldest_age_secs``, ``unclaimed_by_domain``,
    ``awaiting_operator`` + ``awaiting_operator_question_ids`` (open
    operator questions; the id list is capped, the count exact),
    ``awaiting_operator_alerts`` (open operator-responder alerts — NOT
    comparable with ``awaiting_operator`` by subtraction, because an
    answered alert that has not yet cleared is never re-asked),
    ``awaiting_operator_unasked`` (open operator alerts with no question at
    all) and ``awaiting_operator_answered_uncleared`` (answered, still open)
    — the two exact counts the panel reads, absent on an older coord,
    ``settings_in_effect`` (capped list of ``{alert_id, kind, since,
    summary}``) + ``settings_in_effect_count``, and ``scrape_up``. On a
    failed read coord sends ``scrape_up: false`` with every count ``null``
    and an ``unavailable_reason`` — never zeros. The block is ABSENT on a
    coord predating Phase 7, which callers render as UNKNOWN, not as
    "nothing unhandled". This route synthesises none of it.

    The contract is written down because the sibling resource-samples
    route learned the lesson first: this
    docstring is what FastAPI renders into ``openapi-schema.json`` /
    ``openapi-schema.base.json``, which are committed and drift-gated by
    ``backend-ci.yml``, so it is this repo's contract of record for the
    route. Until now it described none of a wire its own browser reads
    on a 10s poll (``useFleetHealth.ts``, ``useFleetAlarmBadge.ts``,
    ``SpawnModal.tsx``).

    The fields that make the surface honest rather than merely working:

    * ``devices[].state`` is coord's ``DeviceState``, serde-lowercase:
      ``healthy | degraded | stale | partitioned | abandoned``, plus
      ``unknown`` when the stored string did not parse. It is
      non-optional in coord's snapshot, so today's coord always sends
      it; callers still treat an absent one as *unknown* rather than
      healthy, which is the rule the whole surface rests on. Read the
      vocabulary as OPEN: a state a newer coord adds must render
      *unknown*, not fail to parse, so nothing on this path may narrow
      it to a closed union.
    * ``stale`` is the newest value and the only DERIVED one — computed
      at read time and never persisted (coord's ``devices_state_chk``
      admits only the other four). It means **the heartbeat is fine and
      the resource SAMPLER has gone quiet**, which is deliberately not
      ``partitioned``: on 2026-08-27 this read said ``{healthy: 4}``
      beside a WSL-lane sample 22 minutes old, and calling that a
      network partition would have sent an operator to debug the wrong
      layer.
    * ``devices[].heartbeat_state`` is the machine's PERSISTED ladder
      state, before the freshness overlay — carried so that the overlay
      **loses nothing**. It is the difference between "this box is
      unreachable" and "this box is fine and its publisher is quiet",
      and a caller that renders ``state`` alone cannot tell an operator
      which. A spawn picker is the case that bites: ``stale`` is a
      perfectly spawnable machine and ``partitioned`` is not.
    * ``devices[].state_raw`` is present **only** when the stored state
      failed to parse (``state`` is then ``"unknown"``); it carries what
      the row actually said. Omitted entirely in the common case, so its
      presence is the anomaly marker — do not default it in.
    * ``devices[].newest_sample_age_secs`` is seconds since that
      device's newest resource sample on ANY lane, and
      ``devices[].sample_stale_after_secs`` is the freshness threshold.
      **Freshness is graded on the STALEST expected lane, not the newest
      one** (plan
      ``2026-11-04-devops-a-silent-wsl-lane-reads-healthy-because-freshness-is-graded-on-the-newest-lane``):
      a lane is expected iff it published inside coord's lookback, and
      ``devices[].stalest_sample_age_secs`` is the age ``state`` was
      graded on. So a heartbeat-healthy device with a fresh ``host``
      lane and a silent ``wsl`` lane reads ``stale`` while
      ``newest_sample_age_secs`` sits well inside the threshold, which is
      exactly the box the old newest-lane grade called ``healthy`` on
      2026-11-04. (The ``stale`` overlay applies only to a device whose
      heartbeat state is ``healthy``. ``stale_lanes`` is filled whatever
      the heartbeat state.)
      ``devices[].stale_lanes`` names the lane(s) that crossed it, each
      ``{lane, lane_instance, age_secs}``. ``[]`` means the freshness
      read succeeded and nothing is stale. ``null`` means the read
      FAILED, and coord never sends ``[]`` then. Absent means a coord
      predating the field. Both of the last two are UNKNOWN, never "no
      stale lanes". **The threshold is NOT the configured cadence**: coord
      computes ``sample_interval_secs × SAMPLE_STALE_INTERVALS`` with
      that multiplier pinned at 4, falling back to a 30s interval where
      the tenant set none — so the default threshold is 120s, not 30s.
      **The threshold rides the wire for the same reason the resource
      strip's floors do** — so the client keeps no constant of its own
      and cannot disagree with coord about where stale begins, which is
      exactly the disagreement a client re-deriving "4 × the interval"
      would eventually ship. ``null`` on any of the two ages or the
      threshold is UNKNOWN: not zero, and not "fresh". They are also
      independently nullable: a device with no sample in the lookback
      arrives with null ages and a POPULATED threshold.
    * ``devices[].within_dispatch_window`` says whether coord would
      actually expect this machine to answer. The roster stopped
      dropping out-of-window devices and ships the answer instead, so
      *listed* no longer implies *reachable*; the ``liveness`` block
      (``within_dispatch_window`` / ``outside_dispatch_window`` /
      ``heartbeat_ttl_secs``) is the same split rolled up.
    * ``excluded`` is ``null`` when coord did not MEASURE the exclusion
      set — see ``excluded_error`` — and never means "none excluded".

    **The one caveat a caller must not read as an all-clear**, stated
    precisely because the imprecise version is worse than none. A
    Postgres outage is NOT this case: the roster query acquires the pool
    first and its failure returns 500, which this proxy raises rather
    than passing off as an empty fleet. The caveat is the narrower
    **mid-request** one — the roster succeeded and a LATER acquire did
    not (pool exhaustion, an acquire timeout). coord then logs *"no
    freshness overlay, no alert rollup this tick"* and still answers
    200, serving ``alerts`` as ``{critical: 0, warning: 0, info: 0}``,
    indistinguishable from a genuinely quiet fleet, with every device's
    ``newest_sample_age_secs`` left ``null`` and **no device OVERLAID to
    ``stale``** (a persisted ``'stale'`` string would still decode —
    coord parses the value so such a row is not silently dropped — but
    the CHECK is what makes that improbable, not this path).

    coord ships no flag distinguishing that tick from a healthy one, so
    zeros here are not evidence of quiet and an absent ``stale`` is not
    evidence of a live publisher
    (``[policy: silent-empty-is-unknown]``).
    """
    return await _proxy_coord_get("/coord/fleet/health", tenant_id=tenant_id)


# ---- Domain cost (autonomy-domain cost ledger) ----------------------------


@router.get("/domain-cost")
async def get_domain_cost(
    as_of: str | None = Query(default=None),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return coord's per-autonomy-domain cost ledger.

    Proxies coord ``GET /coord/domain-cost`` (plan
    ``2026-09-20-the-second-ratchet-domain-is-operations-and-its-cost-is-compared-to-the-first``
    Phase 2), the read the ``/overview`` Intent section's "Domain cost" card
    renders. Per domain in the tenant's autonomy-domain roster (a
    ``steering/autonomy-domains.toml`` coord reads from its repo mirror,
    named in the response's ``roster_source``) and for ``shared``, coord
    reports work units by
    status class, wall-clock, PRs, sessions, operator touches and tokens, each
    in the ``{value, coverage_n, population_n, basis}`` shape. Then
    ``comparisons``: one entry per ordered pair the roster's ``compare``
    declares, in that order, each with the marginal cost ratio ``R`` per
    dimension, its coverage floor and a ``verdict`` (``[]`` with
    ``comparisons_reason: "no_compare_declared"`` when the roster declares no
    pair). Beside them: ``unmapped_areas``, ``unattributed_units_n``,
    ``roster_source`` and ``computed_at``.

    Unknown is first-class on this wire and the proxy preserves it: a
    dimension with no producer arrives as ``value: null`` with a ``reason``
    (``tokens`` and the session-trailer arm ship ``"no_producer"``, and
    ``sessions`` ships ``"allocations_pruned"`` because coord prunes the
    allocation rows it would count), a ratio below its coverage floor arrives
    as ``R: null``, and an unreadable roster arrives as HTTP 200 with
    ``roster: null`` plus ``roster_error``, ``domains`` and ``comparisons``
    null and ``comparisons_reason: "roster_unavailable"`` — never an empty
    domain list. A database failure is coord's typed error, raised here,
    never zeros.

    ``as_of`` is forwarded verbatim when set; coord owns its grammar. The body
    is passed through untouched — no ``response_model`` — so a field coord
    adds reaches the card without a change in this module.
    """
    params: dict[str, Any] = {}
    if as_of is not None:
        params["as_of"] = as_of
    return await _proxy_coord_get(
        "/coord/domain-cost", params=params or None, tenant_id=tenant_id
    )


# ---- Project state (the operator's one screen) ---------------------------


@router.get("/project-state")
async def get_project_state(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return coord's project-state synthesis for the operator's tenant.

    Plan
    ``2026-09-20-what-is-the-state-of-my-projects-and-what-needs-me-is-answerable-from-one-screen``
    Phase 4. A plain pass-through of coord's operator route
    ``GET /coord/project-state`` — the same shared core that serves the
    ``coord_project_state`` MCP tool and its device/agent twin
    ``GET /coord/agent-project-state``, so the page and every agent read one
    answer. No composition and no reshaping here: ``/admin/coord/home`` and
    the ``/overview`` progress panel render coord's bytes.

    The wire, as coord serves it (``schema: 1``): ``generated_at``,
    ``tenant_id``, ``scope`` (``"operator"``, the one built scope), and four
    blocks — ``on_track``, ``correctness``, ``needs_me``, ``degradations`` —
    each carrying a ``state`` in ``read | could_not_read | stale |
    not_implemented | unknown`` that is DISTINCT from its counts. A block
    whose state is not ``read`` carries no counts, and a caller must render
    it as unknown rather than as zero (``[policy: silent-empty-is-unknown]``)
    — with ONE exception: a ``stale`` ``degradations`` block still carries its
    ``open`` / ``declared`` / ``recently_cleared`` ROWS, because a known fault
    stays true behind a lagging watcher. Those rows are real but are not known
    to be all of them, so no count may be taken from them.
    ``does_not_know`` lists every source the door read or tried to read,
    plus a ``watcher:<name>`` row for each feeding watcher that is not
    fresh, each with ``state``, ``as_of``, ``freshness_bound_secs``, rows
    considered / excluded and why, and its ``error``. On a watcher row,
    ``as_of`` is the watcher's last successful run and
    ``freshness_bound_secs`` the threshold its freshness verdict applies,
    not the age of any data.

    ``on_track.totals`` is ``{row_count, classes, excluded}``. ``classes``
    is a closed, exhaustive-with-zeros class set (``shipped``,
    ``in_flight``, ``stalled``, ``blocked_on_dependency``,
    ``waiting_on_gate``, ``not_started``, ``closed_other``,
    ``off_vocabulary``, ``unset``) whose sum coord asserts equals
    ``row_count``. ``excluded`` is ``{merge_shepherd_bookkeeping}``: coord's
    own merge-shepherd bookkeeping units, left out of ``row_count`` and
    every class, and counted in ``excluded`` (and in ``does_not_know``'s
    ``work_units`` row as ``rows_excluded``); the ``/overview`` panel states
    that count. ``stalled`` is a MECHANICAL absence-of-recorded-change class
    (``stall_rule`` / ``stall_window_secs`` ride the wire); it is not a
    verdict and the page does not render the word.

    Declares no ``response_model``, so nothing here filters a field coord
    adds. This docstring is what FastAPI renders into the committed,
    drift-gated OpenAPI snapshots, so it is this repo's contract of record
    for the route.
    """
    # coord's door, not this module's 5s default: see
    # ``_COORD_PROJECT_STATE_TIMEOUT`` for why it is slower by design.
    return await _proxy_coord_get(
        "/coord/project-state",
        tenant_id=tenant_id,
        timeout=_COORD_PROJECT_STATE_TIMEOUT,
    )


# ---- Machine drain / undrain --------------------------------------------
#
# Plan ``2026-09-01-device-drain-does-not-reach-agent-session-spawning``
# Phase 4b. Three routes proxying coord's §D2 drain surface so the Dev Ops
# console can render, set and release a machine's drain — the operator lever
# for quiescing a box before a rebuild.
#
# A drain stops coord sending a machine **new** work: CI jobs, builds, and
# (this plan's Phases 1-3) agent-session spawns and continuation dispatch. It
# does not stop work already running there. It is the ONE deliberate hard
# filter in a ladder that otherwise only deprioritises, which is safe for two
# reasons coord's ``fleet_drain.rs`` states and this proxy preserves: it is an
# explicit operator action, and it carries a MANDATORY expiry.
#
# Auth posture, mirroring coord's own:
#   GET  — any authenticated user whose tenant resolves. Reading which
#          machines are out of the fleet is exactly the transparency the
#          console exists for, and coord re-checks on its own layer.
#   POST — coord-tenant ADMIN (``require_coord_tenant_admin``). Coord ALSO
#          gates twice: ``rbac::is_tenant_admin`` in the operator's own
#          tenant, and a ``coord.tenant_devices`` ownership floor, because a
#          drain's EFFECT is fleet-wide across every tenant sharing the
#          machine. The web-side gate is a UX/defence-in-depth layer, never
#          the enforcement.
#
# Two wire facts about coord encoded ONCE here, so no caller rediscovers them:
#
# 1. ``DrainRequest`` and ``UndrainRequest`` are ``#[serde(deny_unknown_fields)]``.
#    One extra JSON key is a 422 for the whole write, so the body is assembled
#    HERE from a closed model rather than forwarded verbatim from the browser.
# 2. There is no ``drained_by`` on either body, and there must never be one.
#    Coord stamps the author from its authenticated ``OperatorContext``; an
#    audit trail with a client-asserted author is not an audit trail.

#: Coord's ceiling on a drain deadline (``fleet_drain::MAX_DRAIN_DAYS``).
#: Pinned here so a too-far-out deadline is a local 422 rather than a round
#: trip that comes back as a Rust string. A maintenance window reuses it —
#: coord caps ``until`` on both with the same constant.
_MAX_DRAIN_DAYS = 30

#: A drain LANE (``fleet_drain::DrainLane``, plan
#: ``2026-09-28-machine-maintenance-pause-ci-and-drain-in-one-place`` §D3).
#: ``agent`` holds agent-session spawns and gate continuations; ``ci`` holds
#: coord's CI-node dispatch, build dispatch and the merge-capacity count.
DrainLane = Literal["agent", "ci"]


def _validate_future_deadline(v: datetime, *, what: str) -> datetime:
    """The two bounds coord's ``validate_drain`` puts on every fleet hold.

    Shared by the drain and the maintenance window because coord applies the
    same check to both: a deadline in the past would be a no-op reported as a
    success, and one further out than ``_MAX_DRAIN_DAYS`` is a permanent
    removal wearing an expiry's clothes. A naive datetime is read as UTC — the
    browser sends an offset-bearing RFC 3339 string, and a client that does
    not is far likelier to mean UTC than the server's local zone.
    """
    if v.tzinfo is None:
        v = v.replace(tzinfo=UTC)
    now = datetime.now(UTC)
    if v <= now:
        raise ValueError(
            f"until must be in the future (a {what} that has already "
            "expired would be a no-op reported as a success)"
        )
    if v > now + timedelta(days=_MAX_DRAIN_DAYS):
        raise ValueError(
            f"until must be within {_MAX_DRAIN_DAYS} days — a longer "
            "deadline is a permanent removal wearing an expiry's clothes; "
            f"re-open the {what} instead"
        )
    return v


def _validate_lanes(v: list[DrainLane] | None) -> list[DrainLane] | None:
    """An explicit lane set is non-empty and de-duplicated, order kept.

    ``None`` (absent) means BOTH lanes on coord's side, so an empty list is
    not a spelling of "both" — it would be a drain that holds nothing, which
    coord refuses. Naming it here keeps that refusal local and legible.
    """
    if v is None:
        return None
    if not v:
        raise ValueError("lanes must name at least one lane; omit it to hold both")
    return list(dict.fromkeys(v))


class DrainRequestBody(BaseModel):
    """Closed body for ``POST /operations/fleet/drain``.

    ``extra="forbid"`` is not decoration — coord's struct is
    ``deny_unknown_fields``, so a stray key would return a 422 carrying a
    serde message. Rejecting it here makes it a local, legible 422 and keeps
    the wire body exactly the shape coord accepts.

    ``until`` is REQUIRED and is the whole point of §D2: *a drain with no
    deadline is how a machine silently leaves the fleet forever.* It is not
    ``| None``, it has no default, and nothing in this module may grow one.
    """

    model_config = ConfigDict(extra="forbid")

    device_id: UUID
    #: RFC 3339 deadline. Validated below against the same two bounds
    #: coord's ``validate_drain`` applies, so the common mistakes do not
    #: need a round trip to be named.
    until: datetime
    reason: str = Field(..., min_length=1, max_length=2000)
    #: Which lanes to hold (§D3). Absent means both — every existing caller
    #: keeps its meaning — and is left OFF the wire rather than sent as a
    #: default, so a coord that predates lanes still accepts the body.
    lanes: list[DrainLane] | None = None

    @field_validator("lanes")
    @classmethod
    def _lanes_non_empty(cls, v: list[DrainLane] | None) -> list[DrainLane] | None:
        return _validate_lanes(v)

    @field_validator("reason")
    @classmethod
    def _reason_not_blank(cls, v: str) -> str:
        """Reject a whitespace-only reason.

        ``min_length`` alone admits ``"   "``, which coord then refuses with
        ``reason: required, non-blank``. The reason is what the audit row and
        the other operators' alert will say, so a blank one defeats the
        record the write exists to leave.
        """
        if not v.strip():
            raise ValueError("reason must not be blank")
        return v.strip()

    @field_validator("until")
    @classmethod
    def _until_is_a_near_future_deadline(cls, v: datetime) -> datetime:
        """Mirror coord's ``validate_drain`` bounds.

        A deadline in the past would be a no-op reported as a success, and one
        further out than ``_MAX_DRAIN_DAYS`` is a permanent removal wearing an
        expiry's clothes — which is precisely what the mandatory deadline
        exists to prevent. Coord rejects both; naming them here turns a 400
        with a Rust message into a typed 422 at the door.

        A naive datetime is read as UTC rather than rejected: the browser
        sends an offset-bearing RFC 3339 string, and a client that does not is
        far likelier to mean UTC than to mean the server's local zone.
        """
        return _validate_future_deadline(v, what="drain")


class UndrainRequestBody(BaseModel):
    """Closed body for ``POST /operations/fleet/undrain``.

    A reason is required here too, and for the same purpose: releasing a
    machine early is as much an operator decision as holding it, and coord
    records both.
    """

    model_config = ConfigDict(extra="forbid")

    device_id: UUID
    reason: str = Field(..., min_length=1, max_length=2000)
    #: Release only these lanes (§D3); absent releases the whole drain. Left
    #: off the wire when absent, for the same reason as on the drain body.
    lanes: list[DrainLane] | None = None

    @field_validator("lanes")
    @classmethod
    def _lanes_non_empty(cls, v: list[DrainLane] | None) -> list[DrainLane] | None:
        return _validate_lanes(v)

    @field_validator("reason")
    @classmethod
    def _reason_not_blank(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("reason must not be blank")
        return v.strip()


@router.get("/fleet/drain")
async def get_fleet_drain(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return which machines coord is currently holding out of the fleet.

    Proxies coord's ``GET /coord/fleet/drain``, body passed through untouched
    — this route declares no ``response_model``, so nothing here filters a
    field coord adds.

    The body carries the ACTIVE drain entries keyed by device UUID, each with
    ``until``, ``reason``, ``drained_by`` and ``drained_at``. Expiry is
    evaluated by coord on READ (there is no sweeper and no expiry job), so an
    entry that has lapsed simply stops appearing; a caller holding a response
    across the deadline must re-read rather than assume.

    ``drained_by`` may come back as coord's ``[redacted]`` placeholder for a
    principal that may not see operator identities. That is a value, not an
    absence — "someone drained this and you are not being told who" is a
    different fact from "nobody is recorded", and a caller that renders the
    placeholder as blank reports the second.

    **The one thing a caller must not do with a failure here.** Coord keeps
    ``DrainSet::Known(vec![])`` and ``DrainSet::Unknown`` apart on purpose, and
    so must every hop after it: a 404 (this coord predates the read route), a
    502/504 from the transport, or a body in an unrecognised shape is UNKNOWN,
    never "no machine is drained" (``[policy: silent-empty-is-unknown]``,
    ``[policy: unknown-must-not-render-as-a-default]``). The browser client
    (`useFleetDrain.ts`) is written to that rule and renders UNKNOWN on each
    of them; the 404 arm in particular is the EXPECTED reading during the
    window where this console is a deploy ahead of coord.
    """
    return await _proxy_coord_get("/coord/fleet/drain", tenant_id=tenant_id)


@router.post("/fleet/drain")
async def post_fleet_drain(
    body: DrainRequestBody,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Stop coord sending one machine new work until ``until``.

    Body is assembled from the closed model above — never forwarded verbatim
    — because coord's ``DrainRequest`` is ``deny_unknown_fields``. ``until``
    is serialised as RFC 3339; ``device_id`` as its canonical UUID string.

    Coord's refusals are typed and mean different things:
    ``admin_required`` (not an admin in your own tenant),
    ``device_not_in_tenant`` (the drain reaches every tenant that shares the
    machine, so the caller must be one of them), and a 400 from
    ``validate_drain``. They pass through with coord's own status code so the
    console can tell them apart rather than rendering one "failed".

    This does NOT stop work already running on the machine, and nothing on
    this path may imply that it does.
    """
    wire: dict[str, Any] = {
        "device_id": str(body.device_id),
        "until": body.until.isoformat(),
        "reason": body.reason,
    }
    if body.lanes is not None:
        wire["lanes"] = body.lanes
    return await _proxy_coord_post(
        "/coord/fleet/drain",
        wire,
        tenant_id=tenant_id,
        structured_errors=True,
    )


@router.post("/fleet/undrain")
async def post_fleet_undrain(
    body: UndrainRequestBody,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Release one machine back into the fleet before its drain expires.

    Coord answers with ``changed: false`` when the request altered nothing —
    an undrain of a machine that was not held. That is passed through rather
    than dressed up as a successful release: "I released it" and "it was not
    held" are different outcomes and the operator is entitled to tell them
    apart.
    """
    wire: dict[str, Any] = {"device_id": str(body.device_id), "reason": body.reason}
    if body.lanes is not None:
        wire["lanes"] = body.lanes
    return await _proxy_coord_post(
        "/coord/fleet/undrain",
        wire,
        tenant_id=tenant_id,
        structured_errors=True,
    )


# ---- Machine dispatch roles (plan 2026-10-02 fleet machine roles, Phase 6) --
#
# The operator door for a machine's standing DISPATCH ROLE — which kind of work
# coord may send it (§D1): ``workhorse`` (CI + agent sessions), ``testbed``
# (nothing — the machine kept for hand-driven UI testing; formerly ``bench``,
# plan Amendment 2026-10-10 A2) or ``ci_node`` (CI only). Same three shapes as
# the drain pair above, and the same auth path: the read rides
# ``get_tenant_id`` (bearer forwarded so coord scopes it), the write rides
# ``require_coord_tenant_admin`` and coord re-checks with its own operator-only
# gate (§D9). A role is NOT a drain: it is a standing fact with no expiry, and
# the two compose (§D2) — coord serves each lane's state with WHICH of the two
# closed it, and this hop forwards that untouched.
#
# Wire facts encoded ONCE here:
#
# 1. The write body is CLOSED and assembled here, never forwarded verbatim.
#    Exactly one of ``device_id`` / ``ci_host_name`` names the machine (the
#    table's own one-key CHECK, ``mdroles_01``), and there is no ``set_by``:
#    coord stamps the author from its authenticated operator context.
# 2. Coord's guards come back as typed refusals — ``last_open_lane`` (the
#    change would leave no machine with that lane open; ``force: true`` lifts
#    it, audited) and ``no_agent_host`` (``workhorse`` on a host with no
#    runner to place a session on, §D4). They pass through STRUCTURED, with
#    coord's own status, so the console renders a sentence and offers Force
#    only for the refusal that admits it — never a raw error string.

#: The three roles, plus ``bench``: the pre-rename spelling of ``testbed`` (plan
#: Amendment 2026-10-10 A2). The table's CHECK admits all four (``mdroles_02``).
#: Pinned here so a typo is a local 422 rather than a coord round trip.
#:
#: Both spellings are forwarded VERBATIM, never rewritten here: during the
#: rename coord is the authority on spelling. A coord predating it parses and
#: stores only ``bench`` and refuses ``testbed`` with a 422; a coord carrying it
#: parses both as one role. Drop ``bench`` from this Literal at the plan's
#: contract step, when coord stops parsing it.
DispatchRoleName = Literal["workhorse", "testbed", "ci_node", "bench"]

#: The character class ``mdroles_01`` CHECKs ``ci_host_name`` against: printable
#: ASCII with no whitespace. Mirrored so a pasted name with a trailing newline is
#: a legible local 422, not a Postgres constraint name echoed back from coord.
_CI_HOST_NAME_RE = re.compile(r"^[\x21-\x7e]+$")


class DispatchRoleRequestBody(BaseModel):
    """Closed body for ``PUT /operations/fleet/dispatch-role``.

    ``extra="forbid"`` keeps a client-asserted author (``set_by``,
    ``updated_by``) off the wire, and keeps the body exactly the shape coord
    declares.
    """

    model_config = ConfigDict(extra="forbid")

    device_id: UUID | None = None
    ci_host_name: str | None = Field(default=None, min_length=1, max_length=255)
    dispatch_role: DispatchRoleName
    reason: str = Field(..., min_length=1, max_length=2000)
    #: Lifts coord's ``last_open_lane`` guard, and nothing else. Coord audits a
    #: forced change; it never lifts ``no_agent_host``, which is a fact about
    #: the machine rather than a judgement about the fleet.
    force: bool = False

    @field_validator("reason")
    @classmethod
    def _reason_not_blank(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("reason must not be blank")
        return v.strip()

    @field_validator("ci_host_name")
    @classmethod
    def _host_name_is_printable_ascii(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = v.strip()
        if not _CI_HOST_NAME_RE.fullmatch(v):
            raise ValueError(
                "ci_host_name must be printable ASCII with no whitespace "
                "(the GitHub runner host name, e.g. dell-2020)"
            )
        # Coord names a CI host by the BARE runner name — its registrar strips
        # `gh-runner-` (`host_of_hostname`) — so a row keyed on the prefixed
        # spelling would never attach to a registration.
        if v.lower().startswith("gh-runner-"):
            raise ValueError(
                "ci_host_name is the runner name without the gh-runner- prefix "
                f"(e.g. {v[len('gh-runner-') :]})"
            )
        return v

    @model_validator(mode="after")
    def _exactly_one_machine_key(self) -> "DispatchRoleRequestBody":
        if (self.device_id is None) == (self.ci_host_name is None):
            raise ValueError(
                "name the machine by exactly one of device_id or ci_host_name"
            )
        return self


#: Roles that OPEN the ``ci`` lane (plan ``2026-10-02-fleet-machine-roles-
#: workhorse-bench-ci-node`` §D1, Amendments A2/A6): only ``workhorse`` and
#: ``ci_node``. An ALLOW-list on purpose: ``bench`` is being renamed
#: ``testbed`` and any other role name coord may add closes the lane until it
#: is listed here. An unassigned machine (no role row) stays open — it
#: behaves as it did before roles.
_CI_OPENING_ROLES = frozenset({"workhorse", "ci_node"})


class DispatchRoleUnreadable(Exception):
    """The machine's dispatch role could not be established.

    Callers deciding whether to ALLOW something (``enabled: true``) fail
    closed on this, never read it as "role open".
    """


class DispatchRoleNotInRoster(DispatchRoleUnreadable):
    """Coord answered, and the device is not in its dispatch-roles roster."""


def _device_ids_of(machine: dict[str, Any]) -> set[str]:
    out: set[str] = set()
    if isinstance(machine.get("device_id"), str):
        out.add(machine["device_id"].lower())
    listed = machine.get("device_ids")
    if isinstance(listed, list):
        for item in listed:
            if isinstance(item, str):
                out.add(item.lower())
            elif isinstance(item, dict) and isinstance(item.get("device_id"), str):
                out.add(item["device_id"].lower())
    return out


def dispatch_role_closes_ci(role_name: str | None) -> bool:
    """True when a role NAME closes the ``ci`` lane (``None`` = unassigned)."""
    return role_name is not None and role_name not in _CI_OPENING_ROLES


async def read_ci_lane_closed_by_role(
    device_id: UUID, *, bearer: str | None, request: Request
) -> bool:
    """Does this device's dispatch role close the ``ci`` lane?

    Reads coord's ``GET /coord/fleet/dispatch-roles`` through
    :func:`_proxy_coord_get` — the same read the console's Roles panel uses —
    and raises :class:`DispatchRoleUnreadable` for every shape that does not
    prove an answer (coord down, a non-``known`` body, the device absent from
    a roster that may be incomplete). ``bearer`` is the caller's token, passed
    explicitly because the devenv routes do not run ``get_tenant_id``.

    The tenant-switcher selection is read off ``request`` HERE, beside the hop
    that forwards it, as ``_tenant_headers`` does for every other proxy: coord
    re-scopes an OPERATOR to it only when they are a member of that tenant
    (``auth::apply_active_tenant_override``), and ignores it for a device
    token, whose tenant is its own claim.
    """
    headers: dict[str, str] = {}
    if bearer:
        headers["Authorization"] = f"Bearer {bearer}"
    active = request.headers.get(ACTIVE_TENANT_HEADER)
    if active:
        headers[ACTIVE_TENANT_HEADER] = active
    try:
        body = await _proxy_coord_get(
            "/coord/fleet/dispatch-roles", headers=headers or None
        )
    except HTTPException as exc:
        raise DispatchRoleUnreadable(
            f"coord answered {exc.status_code} to the dispatch-roles read"
        ) from exc
    except Exception as exc:  # noqa: BLE001 - any failure is UNKNOWN, not "open"
        raise DispatchRoleUnreadable(f"dispatch-roles read failed: {exc}") from exc
    if not isinstance(body, dict) or body.get("state") != "known":
        raise DispatchRoleUnreadable("coord did not serve a known dispatch-roles read")
    machines = body.get("machines")
    if not isinstance(machines, list):
        raise DispatchRoleUnreadable("dispatch-roles read carried no machine roster")
    wanted = str(device_id).lower()
    matched = False
    for m in machines:
        if not isinstance(m, dict) or wanted not in _device_ids_of(m):
            continue
        matched = True
        role = m.get("role")
        name = role.get("dispatch_role") if isinstance(role, dict) else None
        if dispatch_role_closes_ci(name):
            return True
    if not matched:
        if _roster_is_complete(body):
            raise DispatchRoleNotInRoster(
                "device is not in coord's dispatch-roles roster for this project"
            )
        # Coord leaves out a machine that has no role and has not been seen
        # for 30 days (``ROSTER_WINDOW_DAYS``), and cuts the device read at a
        # row cap. Either may be why this device is absent, so its absence
        # proves nothing about which project it is in.
        raise DispatchRoleUnreadable(
            "this machine is absent from coord's dispatch-roles roster, which "
            "leaves out a machine that has no role and has not been seen for "
            "30 days; bring the machine online so the coordinator sees it, "
            "then try again"
        )
    return False


def _roster_is_complete(body: dict[str, Any]) -> bool:
    """True only when coord says its roster left NO machine out.

    ``older_machines_omitted`` and ``roster_truncated`` are how coord says it
    did. A field that is absent or not of its type (a coord predating it) is
    UNKNOWN, never "complete".
    """
    omitted = body.get("older_machines_omitted")
    return (
        isinstance(omitted, int)
        and not isinstance(omitted, bool)
        and omitted == 0
        and body.get("roster_truncated") is False
    )


@router.get("/fleet/dispatch-roles")
async def get_fleet_dispatch_roles(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Every machine of the caller's tenant with its dispatch role.

    Proxies coord's ``GET /coord/fleet/dispatch-roles`` with the body passed
    through untouched (no ``response_model``): role or ``unassigned``, the RAM
    suggestion for an unassigned machine, and each lane's state with role and
    drain kept apart.

    A 404 (coord predates the route), a 502/504, or an unrecognised body is
    UNKNOWN to the browser — never "every machine is unassigned", which would
    read as "every machine is a workhorse" (``[policy:
    unknown-must-not-render-as-a-default]``). The status is what lets it tell.
    """
    return await _proxy_coord_get("/coord/fleet/dispatch-roles", tenant_id=tenant_id)


@router.put("/fleet/dispatch-role")
async def put_fleet_dispatch_role(
    body: DispatchRoleRequestBody,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
    db: AsyncSession = Depends(get_async_db),
) -> Any:
    """Set one machine's dispatch role (operator-only).

    Affects NEW dispatch only: sessions and CI jobs already placed on the
    machine run to their end (§D9). The GitHub-label effect is coord's.

    The CI-node switch is derived from the role (§D8): coord holds no copy of
    the desired CI-node config, so after coord's PUT succeeds THIS hop
    re-publishes the STORED ``ci_node_config`` through the existing
    ``/devenv/ci-node-dispatch`` path — ``enabled`` forced false when the new
    role closes ``ci``, unchanged when it opens it. The stored row is never
    modified, so the operator's allowlist survives any number of role changes.
    A failed re-publish never hides the successful role write: it is returned
    as ``ci_node_republish`` on the (200) response.
    """
    wire: dict[str, Any] = {
        "dispatch_role": body.dispatch_role,
        "reason": body.reason,
        "force": body.force,
    }
    if body.device_id is not None:
        wire["device_id"] = str(body.device_id)
    else:
        wire["ci_host_name"] = body.ci_host_name
    result = await _proxy_coord_put(
        "/coord/fleet/dispatch-role",
        wire,
        tenant_id=tenant_id,
        structured_errors=True,
    )
    republish = await _republish_ci_node_config_for_role(body, db)
    if isinstance(result, dict):
        return {**result, "ci_node_republish": republish}
    return {"coord": result, "ci_node_republish": republish}


async def _republish_ci_node_config_for_role(
    body: DispatchRoleRequestBody, db: AsyncSession
) -> dict[str, Any]:
    """Re-publish the stored CI-node config after a role write; never raises."""
    # Lazy: ``devenv`` is a sibling endpoint module and must not be imported at
    # this module's load.
    from app.api.v1.endpoints import devenv as devenv_endpoint

    if body.device_id is None:
        # A CI-host role is keyed on a runner host name, not a device; the
        # devenv machine row is keyed on the device, so there is no stored
        # config to find from here. Said, not silently skipped.
        return {"status": "skipped", "reason": "ci_host_role_not_device_keyed"}
    try:
        machine = await db.scalar(
            select(devenv_endpoint.Machine).where(
                devenv_endpoint.Machine.coord_device_id == body.device_id,
                devenv_endpoint.Machine.revoked_at.is_(None),
            )
        )
        if machine is None:
            return {"status": "skipped", "reason": "no_machine_for_device"}
        return await devenv_endpoint.republish_stored_ci_node_config(
            machine,
            # The same headers the role write was forwarded with: the bearer
            # and the tenant-switcher selection it was written in.
            coord_headers=_tenant_headers(None),
            force_disabled=dispatch_role_closes_ci(body.dispatch_role),
        )
    except Exception as exc:  # noqa: BLE001 - must not mask the role write
        logger.warning(
            "ci_node_republish_failed",
            device_id=str(body.device_id),
            exc_type=type(exc).__name__,
        )
        return {"status": "failed", "reason": "republish_error"}


# ---- Machines, CI-host joins and maintenance windows ---------------------
#
# Plan ``2026-09-28-machine-maintenance-pause-ci-and-drain-in-one-place``
# Phase 6. Proxies for coord's machine / maintenance-window surface (§D1-§D6),
# which backs ``/admin/coord/machine-maintenance``:
#
# - GET    /operations/fleet/machines                          — machines + un-linked CI hosts
# - GET    /operations/fleet/machines/{device_id}/ci-hosts     — one machine's declared hosts
# - POST   /operations/fleet/machines/{device_id}/ci-hosts     — link a host (admin)
# - DELETE /operations/fleet/machines/{device_id}/ci-hosts/{h} — unlink it (admin)
# - GET    /operations/fleet/maintenance-window                — list windows
# - POST   /operations/fleet/maintenance-window                — open one (admin)
# - PATCH  /operations/fleet/maintenance-window/{id}           — hold/release one lever (admin)
# - POST   /operations/fleet/maintenance-window/{id}/close     — return to service (admin)
# - GET    /operations/fleet/maintenance-window/{id}/readiness — the restart verdict
#
# ## What a maintenance window is, in one paragraph
#
# One expiring record on a MACHINE (a workstation runner device and the
# GitHub runner names declared to be the same box) saying which of two levers
# are held: ``agent_work`` (a drain on the workstation device's ``agent``
# lane) and ``ci`` (the device's ``ci`` lane, a ``drain-host`` on the host's
# registrations, AND the host's routing labels removed at GitHub). Coord owns
# the composite, so the page and agents get identical semantics; this module
# only carries it.
#
# ## Auth — admin on every route, because that is what coord enforces
#
# Coord authorizes every one of these exactly like
# ``POST /coord/fleet/ci-runner/label``: ``OperatorContext`` plus
# ``require_tenant_admin``, reads included. Gating here with
# ``require_coord_tenant_admin`` keeps each door's posture equal to the route
# it fronts (the same reasoning as ``/fleet/ci-runners``). A non-admin
# console viewer therefore reads the machines list as UNAVAILABLE, and the
# page renders that as UNKNOWN — never as "no machine is in maintenance".
#
# ## Wire facts encoded once here
#
# 1. Every coord request body is ``deny_unknown_fields``, so each write is
#    assembled from a CLOSED model, never forwarded from the browser.
#    ``opened_by`` / ``closed_by`` do not exist on any request: coord stamps
#    the author from its authenticated operator, and an audit trail with a
#    client-asserted author is not one.
# 2. Coord's refusals are typed ``{"error": "<code>", "message": "<prose>"}``
#    objects (``window_already_open``, ``last_matching_host``,
#    ``ci_host_linked_elsewhere``, ``device_not_in_tenant`` …). Every write
#    passes them through STRUCTURED with coord's own status, because the page
#    branches on the code: a ``last_matching_host`` 409 is not a failure, it
#    is the question "pause anyway, and let CI queue at GitHub?".
# 3. ``ci_host`` is the BARE GitHub self-hosted runner name — what
#    ``drain-host`` and the label route take — never a synthetic
#    ``gh-runner-*@repo`` hostname. The validator below refuses the two
#    characters that give the synthetic form away.
# 4. Every read is passed through untouched (no ``response_model``), so a
#    coord that grows a field serves it without a change here — and a 404
#    from a coord that predates the surface arrives as a 404, which the page
#    renders as UNKNOWN rather than as an empty fleet.

#: A maintenance-window lever (§D3).
MaintenanceLever = Literal["agent_work", "ci"]

#: The longest GitHub runner name coord will be asked about. GitHub's own
#: limit is well under this; the bound exists so an absurd value is a local
#: 422 rather than a round trip.
_CI_HOST_MAX_LENGTH = 255


def _validate_ci_host(v: str) -> str:
    """A bare GitHub runner name: non-blank, one token, not the synthetic form.

    ``@`` and ``/`` are refused because they appear only in coord's synthetic
    ``gh-runner-<name>@<owner>/<repo>`` hostnames — the one mistake that would
    silently name a registration rather than a host. Coord checks ownership
    and existence itself; this only keeps an obviously wrong key off the wire.
    """
    v = v.strip()
    if not v:
        raise ValueError("ci_host must not be blank")
    if any(ch.isspace() for ch in v):
        raise ValueError("ci_host is one GitHub runner name and has no whitespace")
    if "@" in v or "/" in v:
        raise ValueError(
            "ci_host is the bare GitHub runner name (e.g. `my-runner`), not a "
            "synthetic `gh-runner-*@owner/repo` hostname"
        )
    return v


def _reason_required(v: str) -> str:
    """A reason is what the audit row and the other operators' alert say."""
    if not v.strip():
        raise ValueError("reason must not be blank")
    return v.strip()


class MachineCiHostLinkBody(BaseModel):
    """Closed body for ``POST /operations/fleet/machines/{device_id}/ci-hosts``.

    The link is a DECLARATION that a GitHub runner name is this machine
    (§D2) — never inferred from names, because a wrong guess pauses the wrong
    box.
    """

    model_config = ConfigDict(extra="forbid")

    ci_host: str = Field(..., min_length=1, max_length=_CI_HOST_MAX_LENGTH)

    @field_validator("ci_host")
    @classmethod
    def _ci_host_is_bare(cls, v: str) -> str:
        return _validate_ci_host(v)


class MaintenanceWindowOpenBody(BaseModel):
    """Closed body for ``POST /operations/fleet/maintenance-window``.

    ``until`` and ``reason`` are REQUIRED for the same reason a drain's are: a
    window is a fleet hold, and a hold with no deadline is how a machine — or,
    here, a GitHub label — silently leaves the fleet forever (§D5).

    ``accept_ci_queueing`` is always sent. It is the operator's explicit
    answer to coord's ``last_matching_host`` refusal (§D4): pausing CI on the
    last host that matches ``[self-hosted, qontinui]`` makes CI jobs queue at
    GitHub until the window ends. It defaults to ``False`` so that question is
    only ever answered by a deliberate second request.
    """

    model_config = ConfigDict(extra="forbid")

    machine_device_id: UUID | None = None
    #: Omitted with a machine given → coord uses the machine's linked host(s).
    ci_host: str | None = Field(default=None, max_length=_CI_HOST_MAX_LENGTH)
    levers: list[MaintenanceLever] = Field(..., min_length=1)
    until: datetime
    reason: str = Field(..., min_length=1, max_length=2000)
    accept_ci_queueing: bool = False

    @field_validator("ci_host")
    @classmethod
    def _ci_host_is_bare(cls, v: str | None) -> str | None:
        return None if v is None else _validate_ci_host(v)

    @field_validator("levers")
    @classmethod
    def _levers_deduplicated(cls, v: list[MaintenanceLever]) -> list[MaintenanceLever]:
        return list(dict.fromkeys(v))

    @field_validator("until")
    @classmethod
    def _until_is_a_near_future_deadline(cls, v: datetime) -> datetime:
        return _validate_future_deadline(v, what="maintenance window")

    @field_validator("reason")
    @classmethod
    def _reason_not_blank(cls, v: str) -> str:
        return _reason_required(v)

    @model_validator(mode="after")
    def _names_a_target(self) -> "MaintenanceWindowOpenBody":
        """At least one of the machine and the host — coord's CHECK says so too."""
        if self.machine_device_id is None and self.ci_host is None:
            raise ValueError(
                "a maintenance window needs a machine_device_id, a ci_host, or both"
            )
        return self


class MaintenanceWindowLeverBody(BaseModel):
    """Closed body for ``PATCH /operations/fleet/maintenance-window/{id}``.

    One lever, held or released. ``accept_ci_queueing`` is sent only when the
    caller set it: it answers a ``last_matching_host`` refusal on re-holding
    the ``ci`` lever, and an absent answer must stay absent rather than become
    an explicit "no".
    """

    model_config = ConfigDict(extra="forbid")

    lever: MaintenanceLever
    held: bool
    accept_ci_queueing: bool | None = None


class MaintenanceWindowCloseBody(BaseModel):
    """Closed body for ``POST /operations/fleet/maintenance-window/{id}/close``.

    Returning a machine to service early is as much an operator decision as
    taking it out, and coord records both.
    """

    model_config = ConfigDict(extra="forbid")

    reason: str = Field(..., min_length=1, max_length=2000)

    @field_validator("reason")
    @classmethod
    def _reason_not_blank(cls, v: str) -> str:
        return _reason_required(v)


@router.get("/fleet/machines")
async def get_fleet_machines(
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Return coord's machines and the CI hosts no machine has claimed.

    Coord answers ``{"machines": [...], "unlinked_ci_hosts": [...]}``: each
    machine is a workstation runner device (``device_id``, coord's own
    ``hostname`` — never the display alias — ``state``, its declared
    ``ci_hosts`` and its ``open_window``), and each un-linked host is a GitHub
    runner name with ``ci_runner`` rows in this tenant and no declared join,
    listed as a machine of its own so it can still be paused (§D2).

    Passed through untouched. An empty ``ci_hosts`` means "no CI host linked",
    which the page renders as exactly that and never as "CI not paused".
    """
    return await _proxy_coord_get(
        "/coord/fleet/machines", tenant_id=tenant_id, structured_errors=True
    )


@router.get("/fleet/machines/{device_id}/ci-hosts")
async def get_machine_ci_hosts(
    device_id: UUID,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Return the GitHub runner names declared to be this machine."""
    return await _proxy_coord_get(
        f"/coord/fleet/machines/{device_id}/ci-hosts",
        tenant_id=tenant_id,
        structured_errors=True,
    )


@router.post("/fleet/machines/{device_id}/ci-hosts")
async def post_machine_ci_host(
    device_id: UUID,
    body: MachineCiHostLinkBody,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Declare that a GitHub runner name is this machine.

    Coord's status is echoed: ``201`` for a new link, ``200`` when it was
    already linked (the write is idempotent), and a structured ``409
    ci_host_linked_elsewhere`` when another machine holds the host — which the
    page must show by name, because the fix is to unlink it THERE.
    """
    coord_body, status_code = await _proxy_coord_post(
        f"/coord/fleet/machines/{device_id}/ci-hosts",
        {"ci_host": body.ci_host},
        tenant_id=tenant_id,
        return_status=True,
        structured_errors=True,
    )
    return JSONResponse(content=coord_body, status_code=status_code)


@router.delete("/fleet/machines/{device_id}/ci-hosts/{ci_host}")
async def delete_machine_ci_host(
    device_id: UUID,
    ci_host: str = Path(..., min_length=1, max_length=_CI_HOST_MAX_LENGTH),
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Remove one declared machine ↔ host join.

    ``ci_host`` is validated like the link body and percent-encoded onto
    coord's path, so a runner name can never be read as a second path segment.
    """
    try:
        host = _validate_ci_host(ci_host)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return await _proxy_coord_delete(
        f"/coord/fleet/machines/{device_id}/ci-hosts/{quote(host, safe='')}",
        tenant_id=tenant_id,
        structured_errors=True,
    )


@router.get("/fleet/maintenance-window")
async def get_maintenance_windows(
    machine: UUID | None = Query(
        default=None, description="Only windows on this workstation device."
    ),
    ci_host: str | None = Query(
        default=None,
        max_length=_CI_HOST_MAX_LENGTH,
        description="Only windows on this bare GitHub runner name.",
    ),
    include_closed: bool = Query(
        default=False,
        description="Include closed and expired windows (newest first).",
    ),
    limit: int = Query(default=20, ge=1, le=200),
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """List maintenance windows, open ones only unless ``include_closed``.

    Coord answers ``{"windows": [MaintenanceWindow]}``, passed through. Only
    the filters the caller set go on the wire, so coord's defaults stay
    coord's.
    """
    params: dict[str, Any] = {
        "include_closed": "true" if include_closed else "false",
        "limit": limit,
    }
    if machine is not None:
        params["machine"] = str(machine)
    if ci_host is not None:
        try:
            params["ci_host"] = _validate_ci_host(ci_host)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
    return await _proxy_coord_get(
        "/coord/fleet/maintenance-window",
        params=params,
        tenant_id=tenant_id,
        structured_errors=True,
    )


@router.post("/fleet/maintenance-window")
async def post_maintenance_window(
    body: MaintenanceWindowOpenBody,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Open a maintenance window: hold the named levers until ``until``.

    Coord's ``201`` is echoed with the created ``MaintenanceWindow``, whose
    per-lever and per-``(label, repo)`` outcomes are the truth about what was
    held — a window can open with the CI lever ``partial`` or ``failed``, and
    the page renders each outcome rather than one "opened".

    Two refusals the page branches on, passed through structured:
    ``window_already_open`` (409 — the machine already has one; act on that
    window), and ``last_matching_host`` (409 — resend with
    ``accept_ci_queueing: true`` only after the operator confirms CI will queue
    at GitHub until ``until``).
    """
    wire: dict[str, Any] = {
        "machine_device_id": (
            str(body.machine_device_id) if body.machine_device_id is not None else None
        ),
        "ci_host": body.ci_host,
        "levers": body.levers,
        "until": body.until.isoformat(),
        "reason": body.reason,
        "accept_ci_queueing": body.accept_ci_queueing,
    }
    coord_body, status_code = await _proxy_coord_post(
        "/coord/fleet/maintenance-window",
        wire,
        tenant_id=tenant_id,
        return_status=True,
        structured_errors=True,
    )
    return JSONResponse(content=coord_body, status_code=status_code)


@router.patch("/fleet/maintenance-window/{window_id}")
async def patch_maintenance_window(
    window_id: UUID,
    body: MaintenanceWindowLeverBody,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Hold or release ONE lever of an open window; returns the window."""
    wire: dict[str, Any] = {"lever": body.lever, "held": body.held}
    if body.accept_ci_queueing is not None:
        wire["accept_ci_queueing"] = body.accept_ci_queueing
    return await _proxy_coord_patch(
        f"/coord/fleet/maintenance-window/{window_id}",
        wire,
        tenant_id=tenant_id,
        structured_errors=True,
    )


@router.post("/fleet/maintenance-window/{window_id}/close")
async def post_maintenance_window_close(
    window_id: UUID,
    body: MaintenanceWindowCloseBody,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Return the machine to service: release every held lever of the window.

    The returned window carries the per-lever release outcome. A release that
    could not restore a label reads ``restore_failed`` on that ``(label,
    repo)`` and coord's reconciler keeps retrying — the page shows it rather
    than reporting the machine back in service.
    """
    return await _proxy_coord_post(
        f"/coord/fleet/maintenance-window/{window_id}/close",
        {"reason": body.reason},
        tenant_id=tenant_id,
        structured_errors=True,
    )


@router.get("/fleet/maintenance-window/{window_id}/readiness")
async def get_maintenance_window_readiness(
    window_id: UUID,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Return the window's restart verdict: ``safe | not_yet | unknown``.

    Built by coord from three planes (agent, GitHub CI, coord CI-node), each
    with its own age (§D6). Passed through untouched — the verdict is coord's,
    and a 404 or transport failure here is UNKNOWN for the caller, never a
    verdict of its own.
    """
    return await _proxy_coord_get(
        f"/coord/fleet/maintenance-window/{window_id}/readiness",
        tenant_id=tenant_id,
        structured_errors=True,
    )


# ---- Per-device worktree cap (plan 2026-09-18 amendment A3) ---------------
#
# The operator door for the override that beats coord's derived worktree cap on
# ONE machine. Same three shapes as the drain pair above, and deliberately so:
# the two are the same KIND of act — an operator changing what one machine will
# accept — and coord runs them through one admission test.
#
# The one thing that differs, and it is the reason this is not a drain: there is
# NO deadline. A drain is a temporary hold and coord requires an expiry because
# a drain without one is how a machine silently leaves the fleet forever. A cap
# is a standing decision about capacity; an expiry would make it revert at a
# moment nobody chose. It is removed explicitly, through the clear route.

#: The floor plan A3 specifies, which coord's write door will enforce once the
#: coord half of A3 lands. Pinned here so a zero is a local 422 naming the trap,
#: rather than a round trip that comes back as a Rust string.
_MIN_WORKTREE_CAP = 1

#: Coord's ``max_worktrees`` is an ``i64``. A value past this is a serde
#: deserialize failure over there, so it is refused here where the message can
#: say it is a RANGE and not a policy bound. The browser never reaches it
#: (``validateWorktreeCap`` stops at ``Number.isSafeInteger``); a direct API
#: caller does.
_MAX_I64 = 2**63 - 1


class WorktreeCapRequestBody(BaseModel):
    """Closed body for ``POST /operations/fleet/worktree-cap``.

    ``extra="forbid"`` is not decoration — coord's struct is
    ``deny_unknown_fields``, so a stray key would return a 422 carrying a serde
    message. There is deliberately no ``set_by``: coord stamps the author from
    the authenticated operator context, and an audit trail with a
    client-asserted author is not an audit trail.
    """

    model_config = ConfigDict(extra="forbid")

    device_id: UUID
    #: Worktrees coord will allow on this device.
    #:
    #: The FLOOR is published here and enforced in ``_at_least_one`` below,
    #: which is not a redundancy — it is the only arrangement that gives a
    #: direct API caller both. ``json_schema_extra`` rather than ``ge=``: a
    #: pydantic field constraint is part of the core schema and runs BEFORE an
    #: ``after``-mode ``field_validator``, so ``ge=1`` would answer "Input should
    #: be greater than or equal to 1" and the validator's sentence about being
    #: locked out of undoing a zero would become unreachable. The whole point of
    #: that message is that a restated bound does not say what a zero DOES. So
    #: the schema carries the number for a generated client, and the validator
    #: keeps the prose for the human reading the 422.
    #:
    #: The ``i64`` range is deliberately NOT published as a ``maximum``, and the
    #: reason is lossiness rather than taste: emitted through JSON Schema's
    #: number type, ``2**63 - 1`` round-trips as ``9.223372036854776e+18``, which
    #: is ``2**63`` — strictly ABOVE the largest value this door accepts. A
    #: published maximum that admits a value the validator refuses is worse than
    #: no published maximum, so the range stays where it can be stated exactly:
    #: in ``_at_least_one``'s message. There is no policy ceiling to publish
    #: either way.
    max_worktrees: int = Field(
        ...,
        json_schema_extra={"minimum": _MIN_WORKTREE_CAP},
    )
    reason: str = Field(..., min_length=1, max_length=2000)

    @field_validator("reason")
    @classmethod
    def _reason_not_blank(cls, v: str) -> str:
        """Reject a whitespace-only reason.

        ``min_length`` alone admits ``"   "``. The reason is what every refusal
        this cap produces will say, so a blank one defeats the record the write
        exists to leave.
        """
        if not v.strip():
            raise ValueError("reason must not be blank")
        return v.strip()

    @field_validator("max_worktrees")
    @classmethod
    def _at_least_one(cls, v: int) -> int:
        """Mirror the floor plan A3 specifies, and say WHY.

        A cap of 0 refuses every allocation on that device — including the
        worktree an operator would need in order to set it back. (No repo is
        named here on purpose: `test_fleet_nouns_ratchet` forbids this fleet's
        own layout nouns in backend app code, and the point does not need one.)
        Coord's write door will reject it too; naming it here turns a 400
        carrying a Rust string into a typed 422 at this door. There is
        deliberately NO upper bound on the CAP: a no-build worktree costs disk
        rather than RAM, and disk is carried by coord's own disk gate, so a
        ceiling invented here would be a second policy nobody decided.

        The ``i64`` guard below is a different thing and is NOT that ceiling: it
        is coord's integer RANGE. A value past it is a serde deserialize failure
        on coord's side — precisely the "400 with a Rust message" this validator
        exists to convert into something an operator can read.
        """
        if v < _MIN_WORKTREE_CAP:
            # The REQUESTED value, not a hardcoded ``0``. This route's audience
            # is a direct API caller (see the i64 note below), and a message
            # that says "a cap of 0" to somebody who sent ``-4`` describes a
            # mistake they did not make — which sends them looking for a
            # different one. The frontend's ``belowFloorMessage`` interpolates
            # the typed value for exactly this reason; this is the same rule
            # applied to the only caller that can reach this door directly.
            raise ValueError(
                f"max_worktrees must be >= {_MIN_WORKTREE_CAP}. A cap of {v} "
                "refuses EVERY allocation on that device, including the "
                "worktree you would need in order to set it back. To stop "
                "sending a machine work, drain it instead — a drain carries a "
                "mandatory deadline and this does not."
            )
        if v > _MAX_I64:
            raise ValueError(
                "max_worktrees is larger than coord's i64 field can hold. That "
                "is coord's integer range, not a policy ceiling — there is "
                "deliberately no upper bound on the cap itself."
            )
        return v


class WorktreeCapClearRequestBody(BaseModel):
    """Closed body for ``POST /operations/fleet/worktree-cap/clear``.

    A reason is required here too, and for the same purpose: removing a cap is
    as much an operator decision as setting one, and coord records both.
    """

    model_config = ConfigDict(extra="forbid")

    device_id: UUID
    reason: str = Field(..., min_length=1, max_length=2000)

    @field_validator("reason")
    @classmethod
    def _reason_not_blank(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("reason must not be blank")
        return v.strip()


@router.get("/fleet/worktree-cap")
async def get_fleet_worktree_cap(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return which devices carry a per-device worktree-cap override.

    Proxies coord's ``GET /coord/fleet/worktree-cap``, body passed through
    untouched — this route declares no ``response_model``, so nothing here
    filters a field coord adds.

    **The one thing a caller must not do with a failure here.** Coord keeps
    "the read succeeded and no device is capped" and "coord could not find out"
    apart on purpose, in a ``state`` field, and so must every hop after it: a
    404 (this coord predates the route), a 502/504 from the transport, or a body
    in an unrecognised shape is UNKNOWN, never "no device is capped"
    (``[policy: silent-empty-is-unknown]``,
    ``[policy: unknown-must-not-render-as-a-default]``). The 404 arm in
    particular is the EXPECTED reading during the window where this console is a
    deploy ahead of coord, which for this feature is guaranteed to exist: the
    alembic revision lands first, this console second, coord third.
    """
    return await _proxy_coord_get("/coord/fleet/worktree-cap", tenant_id=tenant_id)


@router.post("/fleet/worktree-cap")
async def post_fleet_worktree_cap(
    body: WorktreeCapRequestBody,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Set how many agent worktrees coord will allow on ONE device.

    Body is assembled from the closed model above — never forwarded verbatim —
    because coord's request struct is ``deny_unknown_fields``.

    Coord's refusals are typed and mean different things: ``admin_required``
    (not an admin in your own tenant), ``device_not_in_tenant`` (a cap governs
    what a shared MACHINE accepts, so the caller must be one of the tenants that
    uses it), ``schema_pending`` (the qontinui-web alembic revision adding the
    override column has not been APPLIED yet — nothing was written, and nothing
    is being reported as capped; that revision is
    ``wtcap_01_max_worktrees_by_device``, added by qontinui-web#1596, which at
    the time of writing is open and not yet on ``main``), and a 400 from coord's
    own floor check. They pass through with coord's own status code so the
    console can tell them apart rather than rendering one "failed".

    This does NOT stop work already running on the machine, and nothing on this
    path may imply that it does. It is not a drain: it has no deadline and it
    does not remove the device from dispatch.
    """
    return await _proxy_coord_post(
        "/coord/fleet/worktree-cap",
        {
            "device_id": str(body.device_id),
            "max_worktrees": body.max_worktrees,
            "reason": body.reason,
        },
        tenant_id=tenant_id,
        structured_errors=True,
    )


@router.post("/fleet/worktree-cap/clear")
async def post_fleet_worktree_cap_clear(
    body: WorktreeCapClearRequestBody,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Remove one device's override, so coord derives its cap again.

    Coord answers with ``changed: false`` when the request altered nothing — a
    clear of a device that carried no override. That is passed through rather
    than dressed up as a successful removal: "I removed it" and "there was
    nothing to remove" are different outcomes and the operator is entitled to
    tell them apart.
    """
    return await _proxy_coord_post(
        "/coord/fleet/worktree-cap/clear",
        {"device_id": str(body.device_id), "reason": body.reason},
        tenant_id=tenant_id,
        structured_errors=True,
    )


# ---- CI-runner label mirror ----------------------------------------------
#
# Plan `2026-08-20-fleet-page-runner-enable-disable-switch` Phase 2, and a
# DATA-PATH phase only: `CiRunnerBadge.tsx` has rendered label chips since the
# self-hosted CI runners plan. What was missing is the data reaching it.
#
# ## Why this route exists instead of a widened device read
#
# The GitHub-side runners ARE in `coord.devices` — coord's
# `ci_runner_registrar` UPSERTs one row per GitHub runner through the same
# `device_state::register_device` a Tauri runner uses, and already parses and
# persists GitHub's `labels[]` into `coord.devices.ci_runner_labels`. But those
# rows are STRUCTURALLY INVISIBLE to this service's own device read: the
# registrar registers with `user_id = None` and no `capability_user_paired`,
# while `device_crud.list_devices` requires
# `user_id == current_user.id AND capability_user_paired IS TRUE`
# (`device_crud.py`). So `GET /operations/fleet`'s `ci_runners` map is dead
# surface for the GitHub fleet, and the `CI Runners x/y` stat reads 0/0.
#
# Loosening that filter was the tempting fix and is the wrong one: the filter
# is doing real work for user-paired devices — it is what keeps one tenant's
# workstations out of another's fleet list. A read route on coord, which owns
# the rows and can scope them itself, is the smaller and safer change.
#
# ## What this shows is a MIRROR, and the UI must say so
#
# Nothing here reads GitHub. Coord's registrar polls
# `GET /repos/{repo}/actions/runners` on a ~60 s cadence and the page reads
# what that poll last wrote — so the label set can be up to a poll stale, and
# `freshness_secs` / `as_of` are on the wire precisely so the console can label
# it rather than imply live truth (plan §5 Q2).
#
# ## Auth — admin, because that is what coord enforces
#
# `require_coord_tenant_admin`. Most GET proxies in this file use
# `get_tenant_id` and let coord scope the read, and this one was written that
# way first, on the reasoning that the Dev Ops page is viewable by the
# Developer tier and admin-gating telemetry would blank a read-only fact for
# those viewers. **Coord does not implement that posture**:
# `fleet_ci_runners::get_fleet_ci_runners` calls
# `rbac::is_tenant_admin` before it queries anything, so a
# Developer-tier caller gets a 403 from coord regardless. Matching the gate here
# keeps this door's posture equal to the route it fronts and stops the comment
# describing a behaviour the system does not have. The console degrades
# honestly either way — the hook lands on `unavailable`, which renders as
# "label state unknown", never as a host with no labels.


@router.get("/fleet/ci-runners")
async def get_fleet_ci_runners(
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Return coord's mirror of the self-hosted CI runners and their labels.

    Coord answers::

        {
          "runners": [
            {
              "device_id": "<uuid>",
              "hostname": "<str>",
              "ci_runner_status": "<str|null>",
              "ci_runner_labels": ["self-hosted", "qontinui", ...],
              "last_seen_at": "<rfc3339|null>"
            }
          ],
          "as_of": "<rfc3339>",
          "freshness_secs": <int>
        }

    ``ci_runner_labels`` is the set coord's registrar last mirrored from
    GitHub's `actions/runners` listing — the same set GitHub matches a job's
    `runs-on` against. A host missing the custom `qontinui` label draws no
    `[self-hosted, qontinui]` job, which is what makes this read worth
    surfacing: it is the only place the console can see routing eligibility.

    ``as_of`` / ``freshness_secs`` describe the READ, not GitHub, and
    ``freshness_secs`` is coord's SELECTION WINDOW — not an age. Coord's own
    words: "the freshness window the query was executed under, in seconds",
    sourced from ``merge_scheduler::ci_runner_freshness_secs()``
    (``COORD_CI_RUNNER_FRESHNESS_SECS``, a configured constant, default 180).
    The rows are those coord saw in ``(as_of - freshness_secs, as_of]``. A
    consumer that renders it as "N seconds old" prints a constant as if it were
    a measurement; the real per-row age is ``as_of - last_seen_at``, which is
    why ``last_seen_at`` is on the wire. All three pass through untouched.

    Forwarded verbatim — this proxy adds no shape of its own, so a coord that
    grows a field serves it to the console without a change here.
    """
    return await _proxy_coord_get("/coord/fleet/ci-runners", tenant_id=tenant_id)


# ---- Operator audit feed -------------------------------------------------
#
# Plan `2026-08-20-fleet-page-runner-enable-disable-switch` Phase 5, and it
# closes that plan's §7 metric rather than adding a feature.
#
# The metric reads: *"the action is auditable — who, when, which repos, and how
# to reverse it"*. Coord has WRITTEN `coord.operator_audit` all along and mounts
# `GET /admin/coord/audit/recent` behind its own admin router — and qontinui-web
# had no proxy, so the table was written and **unreadable from the console**.
# The plan's own §1 makes the case: the 2026-08-20 delabel of `msi-wsl` was
# undone at some later point and *nothing anywhere records who did it or when*.
# An audit trail no operator can read is the same as none.
#
# ## Auth: admin, matching coord's own gate
#
# `require_coord_tenant_admin`. Coord mounts this route on its
# `rbac::require_role(admin)` + `require_sso` router (`routes.rs`), so a
# non-administrator gets a 403 from coord regardless; asking here first turns a
# two-service round trip into one clean answer, and keeps this door's posture
# equal to the route it fronts — the same posture, for the same reason, as
# `/fleet/ci-runners` above.
#
# ## Tenant scoping is coord's, and is NOT a parameter
#
# Coord derives the tenant from the caller's own `OperatorContext` and never
# from a query param, so there is no scope to widen from this side and none is
# offered. The filters below are exactly coord's: `action` / `resource_kind` /
# `resource_key` (each exact, or a prefix match when it ends in `*`), `since` /
# `before` (RFC 3339 on `occurred_at`), and `limit` (coord clamps to
# `[1, 1000]`, default 200).


@router.get("/coord/audit/recent")
async def get_coord_audit_recent(
    action: str | None = Query(
        default=None,
        description="Filter by action. A trailing `*` is a PREFIX match "
        "(`fleet.*` catches `fleet.drain.set` and `fleet.drain.clear`); "
        "anything else is an exact match. Forwarded to coord verbatim — the "
        "prefix grammar is coord's, not this proxy's.",
    ),
    resource_kind: str | None = Query(
        default=None,
        # The example is deliberately NOT schema-qualified:
        # `test_coord_schema_boundary_guard` reads every non-docstring literal,
        # and a `Field`/`Query` description is executable even though it is
        # prose (the same lesson as the drain `reason` field).
        description="Filter by resource_kind — the table/object class a "
        "handler-stamped row names (e.g. the fleet runtime policy table). Same "
        "exact-or-trailing-`*` grammar as `action`. `require_role` stamps "
        "`http.route` on every authorized request, GETs included, so "
        "`resource_kind=http.route` selects exactly that authorization-check "
        "class rather than a real write.",
    ),
    resource_key: str | None = Query(
        default=None,
        description="Filter by resource_key — WHICH resource of that kind "
        "(a device id, an operator id, a tenant slug). Same grammar as "
        "`action`. This is how 'who touched THIS host' is answered without "
        "pulling an action family and scanning client-side for a row that "
        "may have scrolled past `limit`.",
    ),
    since: str | None = Query(
        default=None,
        description="RFC 3339. Restrict to rows where `occurred_at >= since`.",
    ),
    before: str | None = Query(
        default=None,
        description="RFC 3339. Restrict to rows where `occurred_at < before`.",
    ),
    limit: int | None = Query(
        default=None,
        ge=1,
        description="Max rows. Coord clamps to `[1, 1000]` and defaults to 200.",
    ),
    via: str | None = Query(
        default=None,
        description="Filter on `metadata.via` — the writer of an escalate-path "
        "clearance: `agent_evidence` (an agent, on evidence) or `service` (the "
        "operator escape hatch). Coord owns the vocabulary and answers 400 "
        "`unknown_via` for anything else.",
    ),
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Return recent ``coord.operator_audit`` rows for the caller's tenant.

    Coord answers ``{"audit": [...], "count": <n>}`` ordered
    ``occurred_at DESC``, each row carrying ``audit_id``, ``operator_id``,
    ``action``, ``resource_kind``, ``resource_key``, ``metadata`` and
    ``occurred_at``.

    **``metadata`` is where the blast radius lives**, and it is per-action
    rather than a fixed schema — `operator_disable.rs` computes
    ``affected_tenant_ids`` before stamping, the kill switch stamps
    ``affected_repos``, and ``fleet.drain.set`` stamps ``device_id`` / ``until``
    / ``drained`` / ``version``. It is forwarded UNTOUCHED: a proxy that
    normalised it into a fixed shape would silently drop whatever the next
    writer computes, which is the one field an operator reading this feed
    actually needs.

    ``operator_id`` is the acting operator coord resolved from the bearer. A
    row reading ``00000000-0000-0000-0000-000000000000`` is the nil-UUID
    signature of a coord writer that used ``resolve_operator_id(&headers)``
    instead of ``ctx.operator_id`` — the header it reads is one this service
    never sends. That is a coord-side defect to report, not a real operator,
    and the console labels it as such rather than rendering a plausible id.
    """
    params: dict[str, Any] = {}
    if action:
        params["action"] = action
    if resource_kind:
        params["resource_kind"] = resource_kind
    if resource_key:
        params["resource_key"] = resource_key
    if since:
        params["since"] = since
    if before:
        params["before"] = before
    if limit is not None:
        params["limit"] = limit
    if via:
        params["via"] = via
    return await _proxy_coord_get(
        "/admin/coord/audit/recent",
        params=params or None,
        tenant_id=tenant_id,
    )


# ---- Claude account roster (per device) ---------------------------------
#
# Plan `2026-08-25-general-purpose-session-spawn-machine-account-prompt`
# Phase 2: before an operator can PICK an account for a spawn, they have to
# be able to SEE what the machine has and which rule it uses.
#
# The feed itself already ships end to end and is NOT built here: every
# runner device-auth-POSTs a per-account snapshot to coord's
# `POST /coord/claude-accounts/usage` on its ~10-minute usage refresh, one
# row per (tenant, device, account_label), read back with a computed
# `stale` flag. The gap this route closes is that coord's read side was
# reachable ONLY through the MCP tool `coord_query_account_usage` — and
# qontinui-web's frontend reaches coord over HTTP through `/operations/*`,
# so the spawn modal could not see the roster at all.
#
# Account identity on the wire is the config-dir BASENAME (`.claude-gmail`),
# never a full local path. That is a deliberate contract of the ingest side;
# nothing here should ever surface a path.

COORD_CLAUDE_ACCOUNTS_PATH = "/coord/claude-accounts/usage"
# The USER-scoped twin of the feed above: every account on every device the
# logged-in user owns, independent of tenant. Plan
# `2026-09-16-user-scoped-account-usage-and-mobile-tenant-selector` Phase 2.
COORD_CLAUDE_ACCOUNTS_MINE_PATH = "/coord/claude-accounts/usage/mine"


@router.get("/claude-accounts")
async def get_claude_accounts(
    device_id: UUID | None = Query(
        default=None,
        description=(
            "Narrow the roster to one device. Applied HERE, client-side, on "
            "top of coord's tenant scoping — coord's read route is "
            "tenant-scoped and takes no device filter, so forwarding an "
            "unknown query parameter would be a guess about its behaviour."
        ),
    ),
    tenant_id: UUID = Depends(get_tenant_id),
) -> dict[str, Any]:
    """Return the per-device Claude account roster from coord (tenant-scoped).

    Proxies coord ``GET /coord/claude-accounts/usage``. Response envelope::

        {
          "accounts": [
            {
              "device_id": "<uuid>",
              "account_label": ".claude-gmail",
              "weekly_utilization": 0.34,   // null = NO READING (probe failed)
              "weekly_resets_at": "<iso8601|null>",
              "session_utilization": 0.11,
              "session_resets_at": "<iso8601|null>",
              "model_limits": [{"model": "...", "utilization": 0.2, ...}],
              "exhausted": false,
              "source": "...",
              "error": false,
              "stale": false,
              "is_active": true,       // null until the device's runner reports it
              "account_selection_mode": "least_usage"  // manual | least_usage | null
            }
          ],
          "prepaid": [
            {
              "device_id": "<uuid>",
              "provider": "deepseek",
              "label": "DeepSeek",
              "currency": "USD",
              "balance_micros": 19280000,   // 1e-6 units; null = NOT REPORTED
              "granted_micros": 5000000,
              "topped_up_micros": 14280000,
              "is_available": true,
              "error": null,               // provider message when the probe failed
              "stale": false,
              "updated_at": "<rfc3339>"
            }
          ],
          "table_provisioned": true,
          "columns_provisioned": true,
          "prepaid_table_provisioned": true
        }

    ``prepaid`` is a **different object family** from ``accounts`` and lives in
    its own ``coord.prepaid_balances`` table, keyed ``(tenant, device,
    provider)``. It rides this feed rather than a route of its own so the fleet
    keeps one reporting cadence and one staleness model for a machine's AI
    account posture — plan
    ``2026-09-12-prepaid-balance-is-a-fleet-fact-with-no-ingest``, which also
    records why these are NOT two extra columns on ``claude_account_usage``
    (a prepaid row there would read as a Claude account, not a balance).

    **A ``null`` ``weekly_utilization`` is NOT zero either.** Since alembic
    ``coord_claude_acct_usage_03`` the column is nullable: ``null`` means the
    device's probe failed and there is NO READING for that account — plan
    ``2026-10-07-mobile-account-usage-stale-tenant-feed-remediation`` #6. Rows
    are forwarded untouched, so a null reaches the client as null; consumers
    must render it as unknown, never coerce it to 0% or 100%. (Rows written by
    a runner predating that plan still carry a placeholder ``0.0``/``1.0`` with
    ``error: true`` and a null ``weekly_resets_at`` — the same "not a reading"
    predicate applies to them.)

    **A ``null`` money field is NOT zero.** It means the device's runner build
    predates the report, or its probe errored — UNKNOWN. A real ``0`` means the
    account is out of credit, which is a very different thing to show an
    operator. ``error IS NOT NULL`` is the "these numbers are not a reading"
    predicate.

    **An absent roster is UNKNOWN, not "no accounts".** Three distinct
    states have to stay distinguishable, because a false "this machine has
    no Claude accounts" is worse than an honest unknown — it would tell an
    operator a machine cannot run an agent when it can:

    * ``table_provisioned: false`` — coord's ``coord.claude_account_usage``
      does not exist yet on that deployment. Nothing has been observed.
    * ``columns_provisioned: false`` — the table exists but predates the
      ``is_active`` / ``account_selection_mode`` columns (alembic
      ``coord_claude_acct_usage_02``). Usage is real; the *selection* half is
      unknown, and ``is_active`` / ``account_selection_mode`` will be null.
    * both true with ``accounts: []`` — genuinely no account has reported
      for this tenant.

    So the two flags are passed THROUGH rather than flattened into an empty
    list. When coord omits them entirely (a build predating its own read
    route's flags) they are surfaced as ``None`` — unknown — and never
    defaulted to ``true``, which would assert provisioning we did not observe.
    Consumers must render null as "unknown", not as ``false`` and not as the
    ``least_usage`` default.

    ``stale`` is coord's own computed freshness verdict (30 minutes since the
    last report); it is forwarded untouched, not recomputed here.
    """
    payload = await _proxy_coord_get(COORD_CLAUDE_ACCOUNTS_PATH, tenant_id=tenant_id)
    if not isinstance(payload, dict):
        # A non-object body is a coord contract break, not an empty roster.
        raise HTTPException(
            status_code=502,
            detail="coord returned an unexpected claude-accounts payload",
        )

    accounts = payload.get("accounts")
    accounts = list(accounts) if isinstance(accounts, list) else []

    # Prepaid (pay-as-you-go) provider balances ride the SAME coord feed rather
    # than a second route — see plan
    # `2026-09-12-prepaid-balance-is-a-fleet-fact-with-no-ingest`. They are a
    # DIFFERENT object family from `accounts` (keyed by provider, e.g.
    # `deepseek`, with a money balance instead of a utilization fraction) and
    # live in their own `coord.prepaid_balances` table, so they are surfaced as
    # their own key with their own provisioning flag. Filtered by `device_id`
    # here with the same client-side rule as `accounts`, for the same reason:
    # coord's read route is tenant-scoped and takes no device filter.
    prepaid = payload.get("prepaid")
    prepaid = list(prepaid) if isinstance(prepaid, list) else []

    if device_id is not None:
        wanted = str(device_id)
        accounts = [
            row
            for row in accounts
            if isinstance(row, dict) and str(row.get("device_id")) == wanted
        ]
        prepaid = [
            row
            for row in prepaid
            if isinstance(row, dict) and str(row.get("device_id")) == wanted
        ]

    return {
        "accounts": accounts,
        "prepaid": prepaid,
        # `.get` with no default: absent stays None (unknown), never True.
        "table_provisioned": payload.get("table_provisioned"),
        "columns_provisioned": payload.get("columns_provisioned"),
        # Same three-state contract as `table_provisioned`, one table over:
        # `False` means `coord.prepaid_balances` does not exist on this
        # deployment (alembic `coord_prepaid_balances_01` unapplied), `None`
        # means coord itself predates the field and we observed nothing. An
        # empty `prepaid` with the flag `True` is the only "genuinely no
        # prepaid provider is configured" reading. Consumers must not render
        # `None` as `False`.
        "prepaid_table_provisioned": payload.get("prepaid_table_provisioned"),
    }


@router.get("/claude-accounts/mine")
async def get_my_claude_accounts(
    request: Request,
    current_user: UserModel = Depends(get_current_active_user_async),
) -> dict[str, Any]:
    """Return the Claude account roster for the CALLER's own devices (user-scoped).

    Proxies coord ``GET /coord/claude-accounts/usage/mine`` — plan
    ``2026-09-16-user-scoped-account-usage-and-mobile-tenant-selector``
    Phase 2. "My accounts" is a fact about the PERSON, not about a tenant: the
    roster is every account reported by every device the logged-in user owns
    (``coord.devices.user_id`` with ``capability_user_paired = true``),
    whichever tenant — if any — each device is currently paired to. So this
    route deliberately resolves NO tenant: ``get_tenant_id`` is not a
    dependency, and a caller whose tenant cannot be resolved still gets their
    own roster. The tenant-scoped :func:`get_claude_accounts` is untouched and
    remains the tenant-admin view of the whole tenant's devices.

    **Web never tells coord who is asking.** Coord derives the caller's
    ``auth.users.id`` itself from the verified bearer (``web_user_id_for_operator``
    over the SSO ``OperatorContext``), so ``current_user.id`` is NOT forwarded —
    a client-supplied user id would be a new, weaker trust boundary. Web's only
    job is to capture and forward the bearer (``forward_bearer=True``, since
    there is no ``tenant_id`` to trigger it); ``current_user`` exists solely to
    require a logged-in session before anything reaches coord.

    Response envelope — :func:`get_claude_accounts`'s ``accounts`` rows, with
    the same two provisioning flags::

        {
          "accounts": [ { "device_id": "<uuid>", "account_label": ".claude-gmail", ... } ],
          "table_provisioned": true,
          "columns_provisioned": true
        }

    **No ``prepaid`` keys.** Prepaid balances are keyed ``(tenant, device,
    provider)`` — a tenant fact, not a per-person account fact — so they stay
    on the tenant feed, and coord's ``/mine`` emits none.

    The flags follow the same absence-is-not-zero contract as the tenant route:
    bare ``.get()`` with no default, so a flag coord omits surfaces as ``None``
    (unknown) and is never defaulted to ``true``. ``accounts: []`` with both
    flags ``true`` means genuinely no paired device of this user has reported.

    Coord's refusals propagate with coord's STATUS through
    :func:`_proxy_coord_get` (``HTTPException(status, detail=resp.text)``), so
    a client can tell them apart rather than reading a generic 500:

    - ``403 user_not_resolved`` — the bearer maps to no ``auth.users`` row;
    - ``403 user_email_ambiguous`` — more than one ``auth.users`` row matches,
      so nothing can pick the right one;
    - ``500 user_lookup_failed`` — the identity bridge itself errored;
    - ``500 usage_read_failed`` — the roster read errored.

    **Where a client finds coord's code.** ``detail`` is coord's raw body as a
    STRING, so the app's shared ``http_exception_handler``
    (``app/middleware/error_handler.py``) renders it with web's GENERIC code
    for the status in ``error`` (``FORBIDDEN`` / ``INTERNAL_SERVER_ERROR``) and
    coord's body, as JSON text, in ``message``. For example a coord 403
    ``user_email_ambiguous`` arrives as (``message`` is a STRING whose content
    is coord's body ``{"error":"user_email_ambiguous"}``)::

        {"error": "FORBIDDEN",
         "message": <string: {"error":"user_email_ambiguous"}>,
         "timestamp": <float>, "path": "<request url>"}

    So coord's code is ``JSON.parse(body.message).error`` — never
    ``body.error``, which only ever names the HTTP status class.

    A ``502`` is web's own verdict that coord broke the contract: a body that
    is not a JSON object, or an ``accounts`` that is not a list. Neither is
    coerced to an empty roster, which would be indistinguishable from "no
    paired device of this user has reported".
    """
    # Captured INLINE, deliberately NOT as ``Depends(capture_caller_bearer)``
    # — see the same comment in ``create_user_tenant``: a sync dependency runs
    # in a threadpool with a COPIED context, the ContextVar never reaches this
    # coroutine, and coord would answer 403 ``user_not_resolved`` for everyone.
    capture_caller_bearer(request)
    payload = await _proxy_coord_get(
        COORD_CLAUDE_ACCOUNTS_MINE_PATH, forward_bearer=True
    )
    if not isinstance(payload, dict):
        # A non-object body is a coord contract break, not an empty roster.
        raise HTTPException(
            status_code=502,
            detail="coord returned an unexpected claude-accounts payload",
        )

    accounts = payload.get("accounts")
    if not isinstance(accounts, list):
        # Same contract break as a non-object body. Coercing it to `[]` would
        # read as "no paired device reported" — a false zero, not an unknown.
        raise HTTPException(
            status_code=502,
            detail="coord returned a claude-accounts payload with no accounts list",
        )
    return {
        "accounts": accounts,
        # `.get` with no default: absent stays None (unknown), never True.
        "table_provisioned": payload.get("table_provisioned"),
        "columns_provisioned": payload.get("columns_provisioned"),
    }


# ---- Fleet resource samples (§C0/§C2) -----------------------------------
#
# Plan: `2026-08-02-fleet-resource-telemetry-and-ci-allocation` §C0 (the
# coord read route), §C2 (reuse the existing transport).
#
# Backs the per-machine resource strip + sparklines on
# `/admin/coord/fleet`. Read-only, tenant-scoped, and — critically —
# routed through THIS backend rather than called from the browser.
# `DeviceStatusTile` records what happened the last time a coord read was
# made directly through the `/coord-api/*` Next rewrite with
# ``credentials: "omit"``: coord went operator-auth fail-closed and the
# tile silently emptied. `_proxy_coord_get` forwards the operator bearer
# and keeps tenant scoping server-side.


@router.get("/fleet/resource-samples")
async def get_fleet_resource_samples(
    device_id: UUID | None = Query(
        default=None,
        description="Narrow to one device. Tenant scoping still applies on top.",
    ),
    lane: str | None = Query(
        default=None,
        description="Narrow to one lane: host | wsl | container.",
    ),
    window_secs: float | None = Query(
        default=None,
        description=(
            "Sparkline window in seconds. Coord CLAMPS this (24h ceiling) and "
            "echoes the effective value back; it is deliberately NOT validated "
            "here."
        ),
    ),
    history_points: int | None = Query(
        default=None,
        description=(
            "Points per (device, lane, lane_instance) anchor. Coord clamps to "
            "its own ceiling and echoes the effective value."
        ),
    ),
    history: bool | None = Query(
        default=None,
        description="false skips the history query entirely (strip-only render).",
    ),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Proxy coord's ``GET /coord/devices/resource-samples`` (tenant-scoped).

    Response shape (coord-authored — this proxy adds and removes
    nothing)::

        {
          "latest": [ResourceSampleRow, ...],   # newest per anchor
          "count": <int>,
          "history": [HistorySeries, ...],      # bounded sparkline window
          "window_secs": <float>,               # EFFECTIVE, post-clamp
          "latest_lookback_secs": <float>,
          "history_points_per_anchor": <int>,
          "history_truncated": <bool>,
          "schema_pending": <bool>
        }

    Each ``ResourceSampleRow`` carries a **server-computed** ``pressure``
    (``{ratio, basis}``, or ``null`` for "no opinion"), ``age_secs``, and
    the admission fields ``floor`` / ``disk_floor``
    (``{basis, bytes, source, verdict, reject_bytes, reject_source}``),
    ``pressure_floor``
    (``{basis, ratio, source, verdict, reject_ratio, reject_source}``),
    ``saturation`` (``{ratio, basis}``), ``saturation_floor``
    (the same shape as ``pressure_floor``) and ``headroom``
    (``ok | warn | breach | unknown``). All are passed through untouched
    on purpose:

    * ``pressure`` is the ONE lane-pressure definition that coord's CI
      ranker also reads. Recomputing it here (or in the browser) is
      exactly the dashboard/dispatcher drift §C0 exists to prevent.
    * ``age_secs`` is computed by Postgres in the same statement as the
      row, so a browser never subtracts its own clock from a server
      timestamp.
    * ``headroom`` is the VERDICT coord's admission acts on, and the
      strip colours rows from it rather than from a client-side band
      over ``pressure`` — the two could otherwise disagree exactly at
      the boundary. It is not defaultable here: a row arriving without
      these fields (a coord that predates them) must reach the browser
      without them, which renders as *unknown*, never as healthy. Note
      ``floor.basis`` — the floor is on a different column from the
      ratio's divisors, so it cannot be collapsed into a pressure
      threshold anywhere along this path.
    * ``reject_bytes`` is the SECOND enforcer on the same column: a
      column can be guarded twice with deliberately different numbers
      (host commit — supervisor defers at 5 GiB, ``ci_node`` rejects at
      4 GiB), and the rejecting one sits lower so the recoverable wait
      trips first. ``null`` means no rejecting enforcer governs the
      column and must not be defaulted to ``bytes`` or to zero; absent
      means an older coord. The envelope's ``headroom_warn_margin``
      travels the same way — the client reads the amber margin off the
      response rather than naming one.
    * ``pressure_floor`` is a threshold on the RATIO axis, not the byte
      axis, and the two run in opposite directions: a byte floor is
      crossed going down, a pressure ceiling going up. The Linux lanes
      have no byte memory floor at all (nothing in the fleet floors
      ``mem_available_bytes``) — their only guard is ``ci_node``'s
      swap-ratio defer — so dropping this field would render a WSL row
      under an active guard as unguarded. ``null`` on the Windows host
      lane, whose guards are byte-based, is a fact about that lane and
      is not the same as the field being absent.
    * A ``verdict`` of ``null`` means a threshold coord reports and
      NOTHING enforces (``min_free_mem_bytes_wsl`` is exactly that: a
      §D1 control that validates and versions with no consumer). It must
      reach the browser as null so it can render "set, not enforced"
      instead of inheriting a verb it does not have.
    * The **saturation** fields — ``threads_max``, ``threads_used``,
      ``pids_max``, ``pids_used`` and ``saturation_source`` (alembic
      ``fleet_res_tel_04``, qontinui-web#1104) — are a THIRD axis, and
      the only one that is instrumentally independent of memory. On
      2026-08-27 a container sat at 190,840 of a 192,146 kernel thread
      ceiling (99.3%), no ``fork()`` on the box could succeed, and every
      memory and disk figure this route returned was green *and
      accurate*: they were all measuring a resource that had not run
      out. Passed through untouched like everything else here, and with
      the same rule doing more work than usual — **NULL must stay NULL**.
      A fabricated ``0`` does not merely misreport on this axis, it
      inverts the reading: ``threads_used = 0`` renders as *perfectly
      idle* on the one column built to catch a saturated box, and a
      ``NULLS LAST`` ranking would then promote the blind machine to the
      front of the dispatch queue.
    * ``saturation_source`` (``cgroup`` | ``proc`` | ``job_object`` |
      null) is not bookkeeping and must not be dropped as a label: a
      cgroup counts **tasks (threads)** and ``/proc`` counts
      **thread-group leaders**, which coord's own ``process_health.rs``
      records as "different quantities" — they can differ by an order of
      magnitude. A publisher that probes the cgroup, fails, and falls
      back to ``/proc`` emits a number whose meaning changed with
      nothing else in the row saying so. It carries no CHECK in the
      schema (an unrecognised provenance label would otherwise fail the
      whole INSERT and discard the memory and disk metrics on the same
      row), so an unexpected value reaches the browser and renders as an
      explicit unknown rather than being coerced here.
    * ``saturation`` and ``saturation_floor`` are the SERVER-COMPUTED
      half of that axis, and the half the browser actually renders — the
      five raw columns above only caption it. ``saturation`` is
      ``{ratio, basis}`` with ``basis: "threads"``, computed as
      ``threads_used / threads_max`` and falling back to the ``pids_*``
      pair where a cgroup or job-object ceiling is the binding one;
      ``saturation_floor`` is ``pressure_floor``'s shape on
      ``basis: "thread_ratio"``. **The threshold travels on the wire for
      the same reason the ratio does.** coord's dispatch ranking reads
      this floor, so a client that named its own number could render
      amber while the ranker had already stopped electing the machine —
      §C1's defect, one axis over. Both are optional and independently
      nullable, and the caller reads the difference: keys **absent** is a
      coord that predates the axis, ``null`` on every count is a
      publisher whose runner predates the probe, and a count without its
      ceiling is a probe that FAILED. All three render *unknown* — never
      healthy, and never ``0``.
    * ``headroom`` composes all three axes, not two: coord grades the
      worst of memory, disk and task saturation into the one verdict the
      strip colours from. That is why the saturation ratio must not be
      banded client-side — the composition is coord's, and a second one
      in the browser would disagree with it exactly at the boundary. A
      coord predating the axis sends no saturation fields, and the row's
      ``headroom`` is then the worst of the two axes it does send; the
      caller renders the third as *unreported* rather than inferring that
      it is clear.
    * The **spawn-capacity** fields — ``thread_count`` and
      ``active_terminal_sessions`` (alembic ``lasac_01``) — are a FOURTH
      axis and, unlike ``threads_used``, are scoped to the *publishing
      process* rather than to the lane. That distinction is the whole
      point: on 2026-08-29 the primary runner wedged carrying 540 OS
      threads against tokio's 512-slot blocking pool, 119 of them parked
      mid-``CreateProcess``, so new spawns silently stopped while the box
      sat at a few percent of its kernel thread ceiling and every memory,
      commit and disk figure on this row read healthy *and accurate*. A
      lane-wide saturation number cannot see that; a per-process thread
      count is the direct proxy for it. Passed through untouched, with
      the same NULL rule doing the same extra work: a fabricated ``0``
      inverts rather than under-reports, since a live process cannot have
      zero threads and zero renders as *maximally idle* on the one column
      built to catch a saturated one.
    * ``active_terminal_sessions`` is the EXPLANATORY half and is never a
      trip condition on its own — a machine can carry N sessions
      comfortably or N sessions each leaking a stuck ``spawn_blocking``
      call, and only the thread count separates those. It travels beside
      ``thread_count`` for the same reason ``EffectiveFloor`` carries both
      the threshold and the raw value: a verdict that prints only the
      number it tripped on leaves the next incident's forensics unable to
      ask whether it was work or a leak.
    * The **readiness** fields (plan
      ``2026-09-13-drained-runner-never-reaches-idle`` D8) —
      ``readiness_safe``, ``readiness_reason``, ``readiness_blocking``,
      ``readiness_finished``, ``wind_down_candidates``,
      ``wind_down_exit_stuck``, the bounded ``wind_down_sessions`` array
      (with ``wind_down_sessions_truncated`` when coord cut it), and, on the
      NEWEST sample per device, the server-computed ``readiness_age_secs`` and
      ``readiness_state`` (``fresh | stale | absent``). This is the device's
      restart-readiness verdict, pushed by the runner on the same 30 s sample
      rather than read through a relay into the runner. There is deliberately
      no separate readiness route: ``/admin/coord/machine-maintenance`` reads
      it here with ``device_id`` and ``history=false``. Passed through untouched, with the
      NULL rule once more doing real work — ``readiness_safe: null`` is "the
      runner could not decide", and ``readiness_state`` is coord's freshness
      verdict so no browser subtracts its own clock from ``sampled_at``. A
      ``stale`` or ``absent`` row renders UNKNOWN, never the last verdict.
    * The **commit-attribution** fields (plan
      ``2026-11-05-devops-a-host-commit-climb-to-99-7-percent-names-no-consumer-and-reads-ok-two-minutes-out``
      D1-D4), all OPTIONAL and on host-lane ``latest`` rows.
      ``top_consumers`` (alembic ``topcons_01``) is
      ``{entries: [{pid, name, private_bytes, started_at}], scanned,
      unreadable, attributed_private_bytes}``: at most 5 entries by
      per-process private bytes (the commit charge) descending, plus the
      completeness counts without which a top-5 that misses the real
      consumer reads the same as one that names it. ``name`` is the image
      name only — command lines carry secrets and are never published.
      ``commit_floor_eta_secs`` is coord's least-squares time until free
      commit reaches the row's served ``floor.bytes``, fitted over the RAW
      trailing 300 s of samples and confirmed over the trailing 600 s
      window (never over ``history``): both must be covered and falling,
      and the LATER of the two projections is served. It is null for a
      stale lane, and observed and alerted on but never ranks or filters
      dispatch. ``commit_floor_eta_state`` says what that number (or its
      null) means: ``falling`` (the ETA is set), ``not_falling``,
      ``at_or_below_floor``, or the UNKNOWN readings ``sparse`` (too few
      points, coverage or span), ``stale`` (the newest sample is older
      than the stale window) and ``degraded`` (coord could not read the
      raw window); ``null`` is a lane with no commit floor. Passed through
      untouched, and once more **NULL must stay NULL**: ``top_consumers:
      null`` is a publisher that predates the field or a read that failed,
      and a key **absent** is a coord that predates it. Every UNKNOWN
      reading renders UNKNOWN — never "no consumers", and never "safe";
      only ``not_falling`` may render as nothing.

    ``schema_pending: true`` means the sibling alembic migration
    (qontinui-web#949) has not reached coord's database yet — coord
    degrades to an empty set rather than 500ing, and the caller must
    render that as **unknown**, never as healthy.

    Query params are forwarded verbatim WITHOUT local range validation:
    coord clamps out-of-range values and echoes the effective bounds, and
    a 422 here would turn a slightly-greedy render into a blank panel.
    """
    params: dict[str, Any] = {}
    if device_id is not None:
        params["device_id"] = str(device_id)
    if lane is not None:
        params["lane"] = lane
    if window_secs is not None:
        params["window_secs"] = window_secs
    if history_points is not None:
        params["history_points"] = history_points
    if history is not None:
        params["history"] = history
    return await _proxy_coord_get(
        "/coord/devices/resource-samples",
        params=params or None,
        tenant_id=tenant_id,
    )


# ---- Fleet pressure stops (Dev Ops "Pressure stops" table) ---------------
#
# Plan: `2026-11-24-pressure-stops-record-box-stats-in-coord` Phase 4. Backs
# the "Pressure stops" table on `/admin/coord/devops`.
#
# Each row is one runner resource-guard refusal or deferral (coord table
# `coord.resource_pressure_stop_events`, authored by alembic revision
# `pressure_stops_01_resource_pressure_stop_events`). Web never reads that
# table directly (`test_coord_schema_boundary_guard.py`); the rows come over
# coord HTTP, routed through THIS backend so the operator bearer is forwarded
# and tenant scoping stays server-side.
#
# **Honesty.** Coord answers `table_present: false` when the relation does
# not exist yet, and an EMPTY `stops` list then means UNKNOWN, not "no
# stops". Every nullable stat (session counts, CI runners) is null for
# UNKNOWN, never 0. This proxy adds no defaults and fills no zeroes.


@router.get("/fleet/resource-stops")
async def get_fleet_resource_stops(
    device_id: UUID | None = Query(
        default=None,
        description="Narrow to one device. Tenant scoping still applies on top.",
    ),
    lane: str | None = Query(
        default=None,
        description="Narrow to one metric lane: memory_free_commit | thread_pressure.",
    ),
    guard_lane: str | None = Query(
        default=None,
        description="Narrow to the pool that refused: host | wsl | threads.",
    ),
    since: str | None = Query(
        default=None,
        description="RFC 3339 instant or UTC date; inclusive lower bound.",
    ),
    limit: int | None = Query(
        default=None,
        description="Page size. Coord clamps it and echoes `limit_clamped`.",
    ),
    summary: bool | None = Query(
        default=None,
        description="true adds coord's per-device roll-up.",
    ),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Proxy coord's ``GET /coord/devices/resource-stops`` (tenant-scoped).

    Response shape is coord-authored and passed through untouched::

        {"table_present": <bool>, "count": <int>, "stops": [StopRow, ...],
         "bounded": <bool>, "limit": <int>, "limit_clamped": <bool>,
         "summary": <object | null>}

    ``table_present: false`` means the coord table does not exist yet — an
    empty ``stops`` list is then UNKNOWN, never "no stops". ``bounded`` is
    true when ``limit`` truncated the page. A ``StopRow`` carries
    ``stop_kind``, ``lane`` (metric class), ``guard_lane`` (the pool that
    refused), ``severity``, ``what_class``, ``observed`` / ``limit_value``,
    the nullable stats ``session_count_terminal``,
    ``session_count_live_claude``, ``active_ci_runners`` and
    ``ci_jobs_queued`` (null is UNKNOWN, never 0), and the ``calibration`` /
    ``fleet_calibration`` objects as the runner recorded them.

    Query params are forwarded verbatim WITHOUT local validation: coord
    refuses a value outside its vocabulary (422) and clamps ``limit``, and a
    local rewrite here would turn a refusal into a different, wider read.
    """
    params: dict[str, Any] = {}
    if device_id is not None:
        params["device_id"] = str(device_id)
    if lane is not None:
        params["lane"] = lane
    if guard_lane is not None:
        params["guard_lane"] = guard_lane
    if since is not None:
        params["since"] = since
    if limit is not None:
        params["limit"] = limit
    if summary is not None:
        params["summary"] = summary
    return await _proxy_coord_get(
        "/coord/devices/resource-stops",
        params=params or None,
        tenant_id=tenant_id,
    )


# ---- Volume free space (disk monitoring, Phase 1) ------------------------
#
# Plan: `2026-08-07-product-disk-monitoring-and-cleanup.md` Phase 1 steps
# 8-9. Backs the per-machine free-space rows on `/admin/coord/fleet`.
#
# **No alembic migration ships with these routes.** The storage they read,
# the `worktree_volume` table in coord's schema, already exists (alembic
# `twin_07_coord_worktree_census.py:139-141`), so this phase adds ZERO DDL
# and therefore carries none of the deploy-ordering hazard that
# `production-and-cost` `alembic-sole-authorship` governs.
#
# **Read boundary.** Web NEVER reads coord's Postgres schema directly
# (`backend/tests/test_coord_schema_boundary_guard.py`), so the volume rows
# come over coord HTTP through `_proxy_coord_get` — the same posture as
# `/fleet/resource-samples` above. The coord-side routes are Phase 1 steps
# 4-5 (`GET /coord/devices/:device_id/volumes`, `GET /coord/fleet/volumes`).
#
# **Honesty (plan D10 / INV-D1).** Coord returns `observed_at` unmodified
# and never synthesises a row: a device that has never reported produces NO
# entry, and the browser must render that as UNKNOWN — never as `0` bytes
# free and never as healthy. This proxy therefore adds no defaults, fills no
# zeroes, and does not turn an upstream failure into an empty list: a coord
# error stays an error (502/504/upstream status) so the UI can say "could
# not read" instead of "nothing reported".


@router.get("/devices/{device_id}/volumes")
async def get_device_volumes(
    device_id: UUID,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Proxy coord's ``GET /coord/devices/{device_id}/volumes`` (tenant-scoped).

    Returns the latest capacity snapshot per volume for ONE device — the
    ``DISTINCT ON (volume)`` head of coord's append-only volume oplog.
    Response shape is coord-authored and passed through untouched::

        {"device_id": "<uuid>", "volumes": [
            {"volume": "D:", "total_bytes": 4000787030016,
             "free_bytes": 98923937792, "observed_at": "<rfc3339>"}, ...]}

    A device with no telemetry yields an EMPTY ``volumes`` list, which the
    caller renders as UNKNOWN (plan D10). This route never invents a row and
    never zero-fills — "never reported" and "reported 0 bytes free" are
    different facts and must not render the same.

    NOTE: intentionally unwired in Phase 1 — the fleet read covers every
    machine card, so no frontend caller exists yet. Phase 2 (per-device
    drill-down) is its first consumer; this is not an accidentally-dead route.
    """
    return await _proxy_coord_get(
        f"/coord/devices/{device_id}/volumes", tenant_id=tenant_id
    )


@router.get("/fleet/volumes")
async def get_fleet_volumes(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Proxy coord's ``GET /coord/fleet/volumes`` (tenant-scoped).

    The fleet-wide sibling of :func:`get_device_volumes`: the latest
    capacity snapshot per ``(device, volume)`` across every device in the
    caller's tenant, so the fleet dashboard can render one machine card per
    device without N per-device requests. Response shape is coord-authored::

        {"devices": [{"device_id": "<uuid>", "volumes": [VolumeRow, ...]},
                     ...], "count": <int>}

    Devices absent from the payload have NEVER reported volume telemetry.
    That is UNKNOWN, not zero — see the section note above.

    Coord's error answers pass through with their status AND JSON body
    verbatim (:func:`_proxy_coord_passthrough`), not re-wrapped as an
    ``HTTPException`` detail string. The dashboard branches on two of them
    (plan ``2026-09-25-fleet-worktree-slots-hang-mechanism-and-safe-reland``
    D2/D4): ``503 {"error":"deadline","budget_ms":N}`` renders UNKNOWN naming
    the budget, and ``404 {"error":"route_disabled"}`` renders "disabled by
    operator". Wrapped, the browser saw this module's generic error envelope
    with coord's body flattened into a ``message`` string.
    """
    return await _proxy_coord_passthrough(
        "GET", "/coord/fleet/volumes", tenant_id=tenant_id
    )


# ---- Worktree allocation slots (Dev Ops dashboard) ------------------------
#
# Plan: `2026-09-21-worktree-slots-devops-dashboard-view.md` Phase 2. Backs
# the "Worktree slots" section on `/admin/coord/devops`.
#
# **Why this is a new route rather than a fan-out of the existing per-device
# allocation-budget door.** `GET /coord/agent-worktrees/allocation-budget/:id`
# reads a 24h-windowed census scan that measured 11-15s (sometimes timing
# out) per call — see plan
# `2026-09-20-allocation-budget-door-reads-the-whole-census-to-compute-three-scalars-so-it-times-out`.
# Against this module's 5s ``_COORD_TIMEOUT`` that door would 504 on
# essentially every call, independent of how many devices are fanned out
# over. `/coord/fleet/worktree-slots` is a cheap, batched, indexed route that
# reuses only the fast half of that door's data (the ledger/census LATERAL
# join within the narrow ``building_ttl_secs()`` window, not the slow 24h
# scan) — see the plan's Design decision.
#
# **Honesty.** `census_recent_rows == 0` means coord has no recent census hit
# for that device within the narrow window, so `active_worktrees` for that
# device could not be corroborated as live and MUST be rendered UNKNOWN by
# the caller — never as an idle/empty machine and never as a healthy `0/<max>`.
# This is a different, narrower-windowed field from the per-device door's
# `census_rows_observed` (24h) and must not be confused with it.


@router.get("/fleet/worktree-slots")
async def get_fleet_worktree_slots(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Proxy coord's ``GET /coord/fleet/worktree-slots`` (tenant-scoped).

    Fleet-wide worktree-allocation-slot occupancy: how many of each device's
    ``max_worktrees`` slots are occupied, and by what. Response shape
    is coord-authored and passed through untouched::

        {"tenant_id": "<uuid>", "device_count": <int>, "truncated": false,
         "device_cap": 100, "census_window_secs": 900,
         "devices": [{"device_id": "<uuid>", "hostname": "<string>|null",
             "active_worktrees": <int>, "max_worktrees": <int>,
             "census_recent_rows": <int>,
             "occupants": {"shown": 0, "total": 0, "truncated": false,
                            "rows": []}}]}

    ``census_recent_rows == 0`` means coord has no recent census hit for
    that device within the narrow (``census_window_secs``, default 900s)
    window, so ``active_worktrees`` for that device could not be
    corroborated as live and the caller MUST render that row UNKNOWN — never
    an idle/empty machine and never a healthy ``0/<max>`` — see the frontend
    hook and `FleetResourceStrip`'s existing honesty rules.

    Error answers pass through verbatim, status and JSON body, for the same
    reason as :func:`get_fleet_volumes`: the section renders coord's
    ``503 deadline`` and ``404 route_disabled`` bodies specifically.
    """
    return await _proxy_coord_passthrough(
        "GET", "/coord/fleet/worktree-slots", tenant_id=tenant_id
    )


# ---- Dependency advisories (the fleet Rust advisory census) ---------------
#
# Plan ``2026-11-02-rust-advisories-have-no-fleet-consumer`` Phase 5. Backs
# the "Rust advisories" section on ``/admin/coord/devops``: one census row per
# repo (sha, advisory-DB commit, observed_at, state) with its open advisories.


@router.get("/coord/dependency-advisories")
async def get_coord_dependency_advisories(
    repo: str | None = Query(default=None),
    include_resolved: bool = Query(default=False),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Proxy coord's ``GET /coord/dependency-advisories`` (tenant-scoped).

    Response shape is coord-authored and passed through untouched::

        {"available": true,
         "census": [{"repo", "ecosystem", "sha", "db_commit",
                     "state": "clean|vulnerable|not_applicable|unknown",
                     "reason", "advisory_count", "observed_at", "age_secs",
                     "advisories": [{"advisory_id", "package", "version",
                                     "patched": [...], "severity", "ignored",
                                     "first_seen_at", "last_seen_at",
                                     "resolved_at"}]}],
         "truncated": bool}

    ``truncated`` is true when coord capped the census list, so it holds more
    census rows than it sent. A repo with no census row is ABSENT from ``census`` — the caller renders
    an empty list as "no census recorded yet" (UNKNOWN), never as clean.

    Error answers pass through verbatim, status and JSON body, for the same
    reason as :func:`get_fleet_worktree_slots`. Coord's companion route lands
    after this one: a coord build without it answers 404, and the route is
    specified to answer
    ``503 {"error": "dependency_advisories_surface_unavailable", ...}`` until
    its migration applies, which the section names specifically rather than as
    a generic proxy failure. ``repo`` is forwarded only when set,
    so an absent filter reaches coord as absent.
    """
    params: dict[str, Any] = {"include_resolved": include_resolved}
    if repo:
        params["repo"] = repo
    return await _proxy_coord_passthrough(
        "GET",
        "/coord/dependency-advisories",
        tenant_id=tenant_id,
        params=params,
    )


# ---- Computers (the physical/virtual machine as a coord entity) -----------
#
# Plan `2026-09-30-the-fleet-machine-is-not-a-first-class-coord-entity-and-
# coord-has-no-resource-model` Phase 5. Backs `/admin/coord/computers` and its
# `[computerId]` drill-down. The coord-side reads are that plan's Phase 3.2
# (`GET /coord/computers`, `GET /coord/computers/:computer_id`), tenant-scoped
# by coord through `coord.tenant_devices -> coord.devices.computer_id`.
#
# **Passthrough, not the generic helpers.** Both reads carry load-bearing
# refusal and absence states the console renders specifically: a 404 from a
# coord that predates Phase 3 (route not deployed), a 404 for a computer
# outside the caller's tenant, and a `schema_pending` answer while the
# qontinui-web migration has not reached the database coord reads. All three
# must reach the browser with coord's status and JSON body intact — wrapped in
# `HTTPException(detail=resp.text)` they collapse into one opaque error string
# and the page can no longer render them as UNKNOWN rather than as a failure.
#
# **Admin-gated, like ``/fleet/ci-runners``.** Both payloads carry the
# registrar's CI-runner rows (the same data ``get_fleet_ci_runners`` serves
# only to a tenant admin) and each computer's ``access`` facts (tailnet name,
# address, SSH user). A Developer-tier member must not read either through a
# second, looser door, so both routes depend on ``require_coord_tenant_admin``
# rather than ``get_tenant_id`` — a door is only as strict as its loosest twin.
#
# **Honesty (plan §3.5).** Coord computes `freshness.state` and never
# synthesises a sample, a service row or a capacity figure. This proxy adds no
# defaults and zero-fills nothing: a computer with no measured PSI axis stays
# `null`/`not_supported`, and an upstream failure stays an error (502/504/
# coord's status) rather than an empty computer list.


@router.get("/computers")
async def get_computers(
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> JSONResponse:
    """Proxy coord's ``GET /coord/computers`` (tenant-scoped).

    The fleet list: per computer its identity (no raw OS ids), capacity,
    ``freshness {last_report_at, age_secs, state, stale_after_secs}``, every
    known lane's newest sample (``lanes``, ``samples_state``,
    ``lanes_truncated``), ``services_reported`` / ``services_failed``,
    ``last_event``, ``devices[]`` and ``ci_runners``. At list level:
    ``unattributed_ci_runners`` (registrar rows no computer claims),
    ``ambiguous_ci_runners`` (rows two or more computers claim, each with
    ``claimed_by``), ``registrar_read_ok``, and ``unreported_devices`` (live
    devices of the tenant no computer carries, e.g. a runner build predating
    computer reporting) with ``unreported_read_ok``. ``count`` covers
    reporting computers only, not machines in the fleet.

    When ``unreported_read_ok`` is false, ``unreported_devices`` is ``null``:
    UNKNOWN, never "no unreported devices".

    When ``registrar_read_ok`` is false coord's registrar read failed, and
    every registrar-derived list — each computer's ``ci_runners``,
    ``unattributed_ci_runners`` and ``ambiguous_ci_runners`` — is ``null``:
    UNKNOWN, never "no runners". Response shape is coord-authored and passed
    through untouched; this proxy adds no defaults.
    """
    return await _proxy_coord_passthrough(
        "GET", "/coord/computers", tenant_id=tenant_id
    )


@router.get("/computers/{computer_id}")
async def get_computer(
    computer_id: UUID,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> JSONResponse:
    """Proxy coord's ``GET /coord/computers/{computer_id}`` (tenant-scoped).

    One computer's whole answer to "how is this machine": the list fields
    plus ``services[]``, ``events`` (7 d, newest first), per-lane sample
    ``history`` (6 h), ``workloads`` and ``divergence[]``. ``computer_id``
    is validated as a UUID here so a malformed id is a 422 at the web edge
    and never reaches coord as an arbitrary path segment.
    """
    return await _proxy_coord_passthrough(
        "GET", f"/coord/computers/{computer_id}", tenant_id=tenant_id
    )


# ---- Wave-3 prep (decision queue + agent-logs + memory) ------------------
#
# These endpoints are added now so the Wave-3 frontend (decision queue
# inbox, per-agent log tail, memory browser) doesn't need to re-touch
# operations.py. Backed by the Phase 3/5/6 coord routes — the substrate
# is shipped; the operator UI for them lands in Wave-3.


@router.get("/agent-questions/pending")
async def get_pending_agent_questions(
    gap: bool | None = Query(default=None),
    limit: int | None = Query(default=None, ge=1, le=500),
    offset: int | None = Query(default=None, ge=0),
    audience: Literal["operator", "agent"] | None = Query(
        default=None,
        description=(
            "Audience filter, forwarded to coord. ``operator`` is the human "
            "inbox; ``agent`` is the agent tier. Closed two-value set — the "
            "same authorization boundary the ``audience`` column in coord's "
            "schema carries a CHECK constraint for — so anything else is a 422 here "
            "rather than a filter coord silently ignores. Absent = no "
            "audience filter (coord's own default, which is every audience)."
        ),
    ),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return pending agent questions awaiting an operator response.

    ``gap`` (Phase 3 of plan 2026-07-18-policy-clause-schema-web-data-model):
    when set, forwarded to coord as the POLICY_GAP filter —
    ``gap=true`` returns only gap-marked rows, ``gap=false`` only non-gap rows.
    Backs the Gaps tab on the questions inbox.

    ``limit`` / ``offset`` / ``audience`` (plan
    2026-09-12-a-correctly-escalated-question-is-unreachable-in-the-operator-inbox).
    Until these were declared here the proxy took ``gap`` alone, and FastAPI
    drops an undeclared query param on the floor — so a caller asking for
    ``?limit=500&audience=operator`` reached coord with NEITHER, and any
    frontend-side limit change was a **no-op it could not observe**. Declaring
    them is the whole fix on this side; the forwarding below is mechanical.

    Why it mattered: measured 2026-09-12, ``coord.agent_questions`` held
    ~23,700 pending rows, 23,258 of them ``pr_fix`` with ``audience='agent'``
    and only ~442 with ``audience='operator'``. Coord's default page is 100
    rows newest-first, so a correctly-escalated operator question sank out of
    reach behind the agent tier's volume and was unanswerable for 10 days.
    ``audience=operator`` is what makes the operator's own 442 addressable;
    ``limit``/``offset`` are what make the rest of them reachable.

    ``limit`` is validated exactly as the ANSWERED proxy below validates its
    own (``ge=1, le=500``) rather than with a second convention. ``offset`` is
    ``ge=0`` — the answered proxy has no offset to copy, and the work-units
    proxy's ``offset: int | None = Query(default=None, ge=0)`` is the house
    form.

    ``audience`` and ``offset`` are **ignored by a DEPLOYED coord that predates
    the sibling change**, and "deployed" is the load-bearing word. Coord's
    source on ``main`` now DOES parse both — ``PendingQuery``
    (``agent_questions.rs``:387) carries ``agent_id``, ``agent_session_id``,
    ``limit``, ``gap``, ``audience`` and ``offset`` as of the sibling commit in
    this same change set — so a grep of that source is not grounds for deleting
    the degrade path here: what governs is the build answering this box, and it
    lags ``main``. The struct is plain serde with no ``deny_unknown_fields``,
    so on an older build an unknown query key is dropped rather than refused.
    Forwarding them is therefore safe in both directions, but a 200 is never
    proof the filter was applied — the frontend reads the echoed ``limit`` and
    ``offset`` back and says which parameter went nowhere. ``limit`` coord has
    always honoured (default 100, hard max 500), which is the bound the defect
    below ran into.

    The response envelope is **unchanged** and deliberately untranslated:
    :func:`_proxy_coord_get` returns coord's JSON body verbatim, and coord
    already ships ``{questions, count, limit, shown, offset}`` plus ``total``
    and ``truncated`` — so the paging metadata the frontend needs arrives
    without a re-wrap here.

    ⚠️ **``total`` and ``truncated`` are OMITTED — the key absent — when coord
    could not observe the count**, which is precisely why nothing here
    re-wraps the body. ``total`` is a ``COUNT(*) OVER ()`` riding on the
    returned rows, so an ``offset`` past the end of the match set returns zero
    rows and no count with them; a ``0`` in its place would be a fabrication,
    and the operator console turns a pending ``0`` into "No agent is waiting on
    an answer". Any future re-wrap here MUST preserve the absence — a
    ``body.get("total", 0)`` anywhere in this path recreates the defect.
    """
    params: dict[str, Any] = {}
    if gap is not None:
        params["gap"] = gap
    if limit is not None:
        params["limit"] = limit
    if offset is not None:
        params["offset"] = offset
    if audience is not None:
        params["audience"] = audience
    return await _proxy_coord_get(
        "/coord/agent-questions/pending",
        params=params or None,
        tenant_id=tenant_id,
    )


@router.get("/agent-questions/answered")
async def get_answered_agent_questions(
    limit: int | None = Query(default=None, ge=1, le=500),
    offset: int | None = Query(default=None, ge=0),
    gap: bool | None = Query(default=None),
    audience: Literal["operator", "agent"] | None = Query(
        default=None,
        description=(
            "Audience filter, forwarded to coord. ``operator`` is the human "
            "inbox; ``agent`` is the agent tier. Closed two-value set — the "
            "same authorization boundary the ``audience`` column in coord's "
            "schema carries a CHECK constraint for — so anything else is a 422 here "
            "rather than a filter coord silently ignores. Absent = no "
            "audience filter (coord's own default, which is every audience)."
        ),
    ),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return recently-answered agent questions.

    Wave 3a — surfaces the "answered" tab on the questions inbox so
    operators can audit prior decisions without leaving the page.

    ``gap`` (Phase 3): forwarded to coord as the POLICY_GAP filter so the
    Gaps tab can list pre-answered (non-blocking) gap reports.

    ``offset`` / ``audience``: coord's ``fetch_answered`` takes the SAME
    ``PendingQuery`` and ``AudienceFilter`` as the pending reader, so both
    reach it — but only if they are declared HERE. Until they were, this
    handler declared ``limit`` and ``gap`` alone and **FastAPI dropped the
    rest on the floor**: a caller asking for ``?offset=50&audience=operator``
    reached coord with neither, and got page 1 of every audience with a 200
    in front of it. That is the exact failure the pending docstring above
    describes in its own words, still live one handler down — no visible
    defect only because nothing pages the answered tab yet, which makes the
    next answered pager a silent no-op its author cannot observe. Validated
    identically to the pending handler (``limit`` ``ge=1, le=500``,
    ``offset`` ``ge=0``, ``audience`` a closed two-value set), rather than
    with a second convention.

    The envelope is coord's, verbatim, with the same absence contract the
    pending docstring sets out: ``total``/``truncated`` are OMITTED when coord
    could not observe the count, and an absent key is UNKNOWN, never zero.
    """
    params: dict[str, Any] = {}
    if limit is not None:
        params["limit"] = limit
    if offset is not None:
        params["offset"] = offset
    if gap is not None:
        params["gap"] = gap
    if audience is not None:
        params["audience"] = audience
    return await _proxy_coord_get(
        "/coord/agent-questions/answered",
        params=params or None,
        tenant_id=tenant_id,
    )


@router.get("/agent-questions/by-session/{session_id}")
async def get_agent_questions_by_session(
    session_id: str,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return all questions tied to a single ``agent_session_id``.

    Cross-link target from ``/admin/agent-sessions/{session_id}``. Returns
    pending + answered rows so the session-lineage view can show the
    operator-decision arm in line with the other UNION arms.
    """
    return await _proxy_coord_get(
        f"/coord/agent-questions/by-session/{session_id}", tenant_id=tenant_id
    )


@router.get("/agent-questions/{question_id}")
async def get_agent_question(
    question_id: str,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return a single agent-question row (pending or answered).

    Backs the ``/admin/coord/questions/[id]`` detail page so the operator
    can render the full question + context + options without first
    fetching the pending list.
    """
    return await _proxy_coord_get(
        f"/coord/agent-questions/{question_id}", tenant_id=tenant_id
    )


#: ``effect_kind`` values that mean "an ordinary question". A row from a coord
#: build that predates the column omits it entirely, which reads as ``None``.
#: Matching is EXACT and case-sensitive: ``"NONE"`` or ``" none "`` is not in
#: this set, so it is treated as an effect and requires tenant admin.
_NO_EFFECT_KINDS: frozenset[str | None] = frozenset({None, "", "none"})


def _question_effect_kind(row: Any, question_id: UUID) -> str | None:
    """The row's ``effect_kind`` verbatim; ``None`` when absent or null.

    The row must POSITIVELY identify itself as the requested question: a JSON
    object whose ``question_id`` equals ``question_id`` (compared as lowercased
    strings). A wrapper body (``{"question": {...}}``), an empty object or a
    different id would otherwise read as "no ``effect_kind``" — i.e. an
    ordinary row — and skip the admin gate.

    Raises ``TypeError`` for a row that is not a JSON object or an
    ``effect_kind`` that is not a string, and ``ValueError`` for a row whose
    ``question_id`` is missing or does not match — the caller treats each as an
    unreadable row and fails closed.
    """
    if not isinstance(row, dict):
        raise TypeError("agent question row is not a JSON object")
    row_id = row.get("question_id")
    if not isinstance(row_id, str) or row_id.lower() != str(question_id).lower():
        raise ValueError("agent question row does not identify the requested id")
    kind = row.get("effect_kind")
    if kind is None:
        return None
    if not isinstance(kind, str):
        raise TypeError("effect_kind is not a string")
    return kind


_UNREADABLE_DETAIL = (
    "agent_question_unreadable: could not read the question from coord to "
    "decide whether answering it requires tenant admin; refusing to answer"
)


@router.post("/agent-questions/{question_id}/respond")
async def post_agent_question_response(
    question_id: UUID,
    body: dict[str, Any],
    request: Request,
    tenant_id: UUID = Depends(get_tenant_id),
    current_user: UserModel | None = Depends(current_active_user_optional),
) -> Any:
    """A tenant member (Developer or Administrator) answers an agent question.

    An ORDINARY question (``effect_kind`` absent, null or ``'none'``) is
    intentionally NOT admin-gated: a Developer must be able to answer their own
    running agent's questions. Coord scopes the respond route to the caller's
    tenant, so this stays within the shared account. Its auth is exactly what
    it always was — ``get_tenant_id`` alone; the web user is resolved
    OPTIONALLY and is not required for it.

    A DECISION-EFFECT row (plan
    ``2026-09-12-one-decision-row-one-inbox-clause-model-is-the-home-for-proposed-policy``)
    is different: coord routes its answer through the effect's own core —
    ``operator_approval`` gate approve/reject, proposal ``decide_core`` — so
    answering it IS clearing a gate or applying a policy edit. Those doors
    (:func:`approve_gate`, :func:`approve_prompt_document_proposal`) require
    :func:`require_coord_tenant_admin`, and this door must not be a way around
    them. So the row is read from coord first and, for any effect other than
    ``none`` (including a kind this build does not recognise), an active web
    user is required (403 ``inactive_or_unknown_user`` when absent — not 401,
    which the frontend reads as session expiry) and the same admin check runs
    here. ``effect_kind`` matching is exact: only absent, null, ``''`` and
    ``'none'`` are ordinary.

    The optional current-user dependency runs on EVERY request, so this route
    now touches the web DB (the user lookup) even for an ordinary row whose
    answer does not need it. That is the price of deciding the gate from the
    row rather than the path; it is deliberate, not an oversight.

    Fail-closed: nothing is POSTed unless the row was read and positively
    identified — a JSON object whose ``question_id`` equals the requested id
    (lowercased). A coord 4xx on the read (401 expired session, 403
    ``tenant_not_resolved``, 404) is re-raised unchanged (a malformed id never
    reaches coord: the ``UUID`` path parameter answers FastAPI's 422 first),
    since it is coord's own answer about the request. A coord 5xx, an
    unreachable coord, a non-JSON or non-object body, any other transport
    error, a row that does not carry the requested ``question_id`` (a wrapper
    body, ``{}``, a different id), or a malformed ``effect_kind`` is a 503
    ``agent_question_unreadable``: whether admin is required is exactly what
    could not be decided.

    Attribution: for an effect row the recorded ``responded_by_operator`` is
    the AUTHENTICATED web user (:func:`_editor_identity`), never the
    client-supplied value — the gate / proposal decision it drives is an audit
    record, as it is on those doors (where coord stamps the decider from the
    forwarded bearer). An ordinary row keeps the body's value, as before.
    """
    path_id = str(question_id)
    try:
        row = await _proxy_coord_get(
            f"/coord/agent-questions/{path_id}", tenant_id=tenant_id
        )
        effect_kind = _question_effect_kind(row, question_id)
    except CoordTransportUnavailable as exc:
        raise HTTPException(status_code=503, detail=_UNREADABLE_DETAIL) from exc
    except HTTPException as exc:
        if 400 <= exc.status_code < 500:
            raise
        raise HTTPException(status_code=503, detail=_UNREADABLE_DETAIL) from exc
    except (TypeError, ValueError, httpx.HTTPError) as exc:
        # ValueError: a 2xx whose body is not JSON (``resp.json()``), or a
        # row that does not carry the requested ``question_id``.
        # httpx.HTTPError: a transport failure ``_proxy_coord_get`` does not
        # translate (it maps only connect errors and timeouts).
        # TypeError: a non-object row or a non-string ``effect_kind``.
        raise HTTPException(
            status_code=503,
            detail=f"{_UNREADABLE_DETAIL} ({type(exc).__name__})",
        ) from exc

    forwarded = body
    if effect_kind not in _NO_EFFECT_KINDS:
        if current_user is None:
            # 403, not 401: the frontend httpClient reads any 401 as session
            # expiry and signs the operator out, and the request DID carry a
            # tenant credential — it just resolved to no active web user.
            raise HTTPException(status_code=403, detail="inactive_or_unknown_user")
        # Same dependency semantics as the gate / proposal approve routes —
        # admin in the EFFECTIVE tenant, superusers pass. Called directly
        # because whether it applies depends on the row just read.
        await require_coord_tenant_admin(request, current_user)
        forwarded = {**body, "responded_by_operator": _editor_identity(current_user)}

    return await _proxy_coord_post(
        f"/coord/agent-questions/{path_id}/respond",
        forwarded,
        tenant_id=tenant_id,
    )


class PolicyVoidResponseRequest(BaseModel):
    """Body of ``POST /agent-questions/{id}/policy-void/respond``.

    ``choice`` is ``"none"`` (do nothing with policy) or a suggestion's index
    as a string; coord decides whether the index exists (422 otherwise).
    ``extra="forbid"``: ``responded_by_operator`` is stamped from the
    authenticated user, so a body carrying it — or any other key — is a 422
    here rather than a value silently dropped.
    """

    model_config = ConfigDict(extra="forbid")

    choice: str = Field(min_length=1, description='"none" or a suggestion index')
    note: str | None = None

    @field_validator("choice")
    @classmethod
    def _choice_not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("choice must not be blank")
        return value


@router.post("/agent-questions/{question_id}/policy-void/respond")
async def post_agent_question_policy_void_response(
    question_id: UUID,
    body: PolicyVoidResponseRequest,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
    current_user: UserModel = Depends(get_current_active_user_async),
) -> Any:
    """The operator answers a question's POLICY VOID. Tenant-admin only.

    Plan ``2026-12-02-operator-questions-carry-a-policy-void-and-the-question-page-answers-it``
    (D4). A question that reaches the operator carries the asker's statement of
    why served fleet policy could not answer it, plus 0..N suggested clauses
    that would fill the void. Answering the void is independent of answering
    the question:

    * ``choice: "none"`` (the default) records that nothing changes in policy;
    * ``choice: "<index>"`` makes coord open a PENDING
      ``coord.prompt_document_proposals`` row for that suggestion. Policy is
      NOT edited until the operator approves the proposal on its own page.

    Gated on tenant admin unconditionally — unlike the question ``/respond``
    door, every non-``none`` answer here authors a policy proposal, and the
    proposal doors already require :func:`require_coord_tenant_admin`. Gating
    by choice would make the gate depend on a client-supplied field.

    The body is :class:`PolicyVoidResponseRequest` (``choice`` + optional
    ``note``, nothing else — an unknown key is a 422 before coord is reached);
    ``responded_by_operator`` is ALWAYS the authenticated web user
    (:func:`_editor_identity`) — the record is an audit trail.
    ``question_id`` is a ``UUID`` path parameter, so a malformed id is
    FastAPI's 422 and never reaches coord.

    The coord side is the qontinui-coord change's DESIGN (in flight, not
    landed): ``choice: "none"`` is accepted on any row; a NON-``"none"`` choice
    on a row without a ``policy_void`` is a 422, as is an index with no such
    suggestion; an unknown id is a 404 and a second answer a 409. Each of
    those passes through verbatim.
    """
    forwarded: dict[str, Any] = {
        "choice": body.choice,
        "responded_by_operator": _editor_identity(current_user),
    }
    if body.note is not None:
        forwarded["note"] = body.note
    return await _proxy_coord_post(
        f"/coord/agent-questions/{question_id}/policy-void/respond",
        forwarded,
        tenant_id=tenant_id,
    )


@router.get("/agent-logs/by-agent/{agent_id}")
async def get_agent_logs_by_agent(
    agent_id: str,
    limit: int | None = Query(default=None, ge=1, le=2000),
    since: str | None = Query(default=None),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return ``coord.agent_logs`` rows for a single agent_id."""
    params: dict[str, Any] = {}
    if limit is not None:
        params["limit"] = limit
    if since is not None:
        params["since"] = since
    return await _proxy_coord_get(
        f"/coord/agent-logs/by-agent/{agent_id}",
        params=params or None,
        tenant_id=tenant_id,
    )


@router.get("/agent-logs/by-session/{session_id}")
async def get_agent_logs_by_session(
    session_id: str,
    limit: int | None = Query(default=None, ge=1, le=2000),
    since: str | None = Query(default=None),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return ``coord.agent_logs`` rows for a single agent_session_id.

    Wave 3b — backs the per-agent live view's cross-link to the
    session-lineage page. Coord routes the request to its
    ``/coord/agent-logs/by-session/{session_id}`` handler, which selects
    on the ``agent_session_id`` column rather than ``agent_id``.
    """
    params: dict[str, Any] = {}
    if limit is not None:
        params["limit"] = limit
    if since is not None:
        params["since"] = since
    return await _proxy_coord_get(
        f"/coord/agent-logs/by-session/{session_id}",
        params=params or None,
        tenant_id=tenant_id,
    )


@router.get("/agent-logs/recent")
async def get_agent_logs_recent(
    limit: int | None = Query(default=None, ge=1, le=2000),
    since: str | None = Query(default=None),
    level: str | None = Query(default=None, description="Filter by min level."),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return the fleet-wide recent agent_logs timeline.

    Wave 3b — backs the ``/admin/coord/agents`` landing timeline.
    Optional ``level`` filters to a minimum severity (trace/debug/info/
    warn/error). Coord owns the ordering + level-rollup semantics; this
    endpoint is a transparent proxy.
    """
    params: dict[str, Any] = {}
    if limit is not None:
        params["limit"] = limit
    if since is not None:
        params["since"] = since
    if level is not None:
        params["level"] = level
    return await _proxy_coord_get(
        "/coord/agent-logs/recent",
        params=params or None,
        tenant_id=tenant_id,
    )


@router.get("/memory/list")
async def get_memory_list(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """List entries from the canonical memory substrate."""
    return await _proxy_coord_get("/coord/memory/list", tenant_id=tenant_id)


@router.get("/memory/{name}")
async def get_memory_entry(
    name: str,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return a single memory entry (latest version) by name."""
    return await _proxy_coord_get(f"/coord/memory/{name}", tenant_id=tenant_id)


# ---- Wave 4 — Spawn-from-Plan ---------------------------------------------
#
# Plan ``2026-05-19-coordinator-production-readiness.md`` Phase 4 (Wave 4).
# The operator authoring path: pick a plan + phase, pick a device, pick
# repos + intent + declared_overlap_paths, write an initial prompt, hit
# Submit. Coord owns claim acquisition + agent allocation + first-tick
# prompt delivery; this surface is a thin proxy.
#
# Sibling of ``POST /agents/allocate``. Both are admin-gated on
# ``require_coord_tenant_admin`` — pinned for allocate by
# ``test_operations_tenant_gate.py::TestAdminGateStillEnforced``, which
# asserts a 403 ``not_coord_tenant_admin`` for a non-admin caller. This
# comment used to say allocate
# "stays user-auth (legacy demo entrypoint)" — wrong on both counts now:
# the allocate proxy carries the same admin dependency (see its handler),
# and its original caller, the `/demo-control` page, was deleted when the
# three `2026-05-18-coordination-layer-demos-feature-*` plans it
# dispatched against went SUPERSEDED. Allocate is a generic proxy over an
# opaque caller-supplied ``intent``, with no in-repo caller left.
#
# Wire shape (request) — dictated by coord's ``SpawnRequest``, which axum
# extracts with strict serde, so a mismatch is a hard 422 before any
# handler logic runs:
#   ``{ "target_device_id": str (uuid, REQUIRED),
#       "repos": list[{"repo": str, "parent_sha": str | None}] (REQUIRED),
#       "initial_prompt": str (REQUIRED),
#       "work_unit_slug": str | None, "plan_phase": int | None,
#       "intent": str | None,
#       "declared_overlap_paths": list[str] | None }``
#
# This comment previously documented ``device_id``, ``repos: list[str]``
# and a string ``plan_phase`` — none of which coord accepts. That drift
# was live in the /admin/coord/spawn modal (fixed alongside this note).
#
# ``work_unit_slug`` was spelled ``plan_slug`` until Stage 4a of plan
# ``2026-07-28-coord-post-plan-slug-surfaces-rename``; the value always
# named a work-unit slug. Coord still accepts the old name as a
# deprecated serde alias (Stage 2, coord#1332) and drops it in Stage 4b,
# so this proxy must not reintroduce it. Send one spelling or the other,
# never both — coord treats the alias as the same field and rejects a
# body carrying both as a ``duplicate field`` error.
#
# This route forwards ``body`` verbatim, so it imposes no shape of its
# own; the note above documents what the ``/admin/coord/spawn`` page
# sends and what coord accepts.
#
# Wire shape (response): coord's spawn payload passes through — at
# minimum ``{ "agent_id": str, "agent_session_id": str, ...}``.


@router.post("/agents/spawn")
async def post_agents_spawn(
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Proxy ``POST /agents/spawn`` to coord (Wave 4 spawn-from-plan).

    Operator-driven spawn from the ``/admin/coord/spawn`` page. Coord
    handles claim acquisition, device pinning, agent JWT mint, and
    first-tick initial-prompt delivery. The browser doesn't consume
    the agent JWT directly — the receiving runner picks up the new
    agent through the ``events.agent.spawned`` event coord publishes.
    """
    # The body is forwarded VERBATIM, so this proxy has no opinion on coord's
    # ``SpawnRequest``. Once qontinui-coord#2403 is deployed,
    # ``target_device_id`` is optional (absent -> coord places the session)
    # and ``required_capabilities`` / ``override_drain`` ride along
    # unchanged; the success body, including ``placed_by``, passes through
    # untouched.
    #
    # ``structured_errors=True`` because the spawn modal BRANCHES on coord's
    # refusal codes (``pin_ineligible`` + ``reason``, ``no_eligible_device``
    # + ``outcome``, ``device_drained``, ``drain_unreadable`` once #2403 is
    # deployed): coord's JSON object reaches the browser as data rather than
    # as a string inside ``message``. Plan
    # ``2026-09-20-runner-selector-drives-a-transport-not-a-target`` Phase 5.
    return await _proxy_coord_post(
        "/agents/spawn", body, tenant_id=tenant_id, structured_errors=True
    )


@router.get("/agents/{agent_id}")
async def get_agent(
    agent_id: str,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return a single spawned agent's status row from coord.

    Backs the spawn-confirmation surface so the operator can see
    "spawn succeeded; agent X is now allocated to device Y" without
    leaving the page. Read-only — mutating routes (steal, kill, ...)
    stay agent→coord direct.
    """
    return await _proxy_coord_get(f"/agents/{agent_id}", tenant_id=tenant_id)


# ---- Subprojects ------------------------------------------------------------
#
# Plan ``2026-11-08-subprojects-group-sessions-gates-and-plans-and-say-why-one-stalled``
# Phase 5. A subproject groups the sessions, work units, gates and PRs of one
# piece of work, and carries coord's verdict on whether anything is still
# moving it (D1, D6). coord owns all of it, so these six routes are thin
# proxies over coord's ``/coord/subprojects*`` doors and every body passes
# through VERBATIM in both directions — no field whitelist and no reshaping, so
# a field coord adds reaches the page without a web deploy.
#
# Auth, per the plan:
#
# * the two reads are any tenant member (``get_tenant_id``), like every other
#   coord read on this router;
# * the four writes are coord tenant ADMIN (``require_coord_tenant_admin``) —
#   the gate ``POST /agents/spawn`` uses — because coord serves them on its
#   ``operator_admin_writes`` router, and Continue (``…/spawn``) IS an operator
#   spawn: it places the session through ``/agents/spawn``'s own placement.
#
# ``structured_errors=True`` on every route: coord's typed refusals
# (``schema_migration_pending`` before the alembic revision applies, the
# spawn's capacity and pin refusals, ``subproject_has_no_repo``,
# ``invalid_effort``, a members ``action`` coord refuses) reach the browser as
# data the page branches on rather than as text inside ``message``. Nothing
# else reads these routes, so the opt-in changes no existing envelope (see
# ``_proxy_coord_post``'s docstring for why the flag is per route).
#
# The id is typed ``UUID``: coord keys subprojects by uuid, so anything else
# names no subproject, and a typed segment cannot carry a ``..`` that would
# re-aim the forwarded path at another coord route under the operator's bearer.

# Budget for the three subproject routes that make coord aggregate: the detail
# door computes the verdict LIVE (D1 — "the detail door recomputes on every
# read"), Continue composes its brief from the same next steps (D7, D8), and
# the list serves the tick's cached verdicts but counts each row's sessions and
# work units and classifies the unattached units beside them — none of which
# is part of the cached verdict. The plan has coord bound the live computation
# per SOURCE (its D6 and its "Verdict cost" risk): each member session's
# obligations read under its own deadline (`VERDICT_DEADLINE`), gate recursion
# depth-capped, and a source that runs out served as ``could_not_read`` while
# the door still answers 200. That is the same kind of synthesis as the
# project-state door, so it gets that door's budget (see
# ``_COORD_PROJECT_STATE_TIMEOUT``). UNMEASURED: coord's doors are being built
# alongside this proxy, so this is sized by analogy, not by a sampled latency.
# At ``_COORD_TIMEOUT`` an answer coord gave in 6s would be a 504 here: the
# detail page would render every section unknown, and Continue would have to
# say the spawn may or may not have landed. Connect stays short: an
# unreachable coord should still fail fast.
#
# COST: the reads resolve their tenant with ``get_tenant_id``, which holds no
# backend DB session across the coord call. Continue's admin gate does hold one
# (``get_current_active_user_async``) for the length of the spawn, once per
# operator click; the list page and the home count line poll single-flight.
_COORD_SUBPROJECTS_TIMEOUT = httpx.Timeout(25.0, connect=5.0)


@router.get("/subprojects")
async def get_subprojects(
    status: str | None = Query(
        default=None,
        description="Lifecycle filter, forwarded as sent: `open` (coord's "
        "default), `done`, `archived` or `all`.",
    ),
    headline: str | None = Query(
        default=None,
        description="Verdict filter, forwarded as sent: one of `needs_you`, "
        "`stalled`, `working`, `waiting`, `done` or `unknown` (coord's "
        "vocabulary), or several comma-separated (`needs_you,stalled`).",
    ),
    exclude_headline: str | None = Query(
        default=None,
        description="Verdicts to leave out, forwarded as sent, comma-separated "
        "like `headline` — `done` lists every subproject that is not done in "
        "one read. A coord that predates the parameter refuses it (400 "
        "`unknown_query_parameter`, passed through) or ignores it (its answer "
        "then still holds done subprojects); a caller tells which.",
    ),
    origin: str | None = Query(
        default=None,
        description="Origin filter, forwarded as sent (`operator_prompt`, "
        "`autonomous`, `scheduled`, ...).",
    ),
    limit: int | None = Query(default=None, ge=1, le=200),
    cursor: str | None = Query(
        default=None,
        description="coord's opaque `next_cursor` from the previous page.",
    ),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """List the tenant's subprojects — proxy coord's ``GET /coord/subprojects``.

    Each item is a ``SubprojectSummary`` whose ``headline`` and ``top_reason``
    come from the verdict coord's reconciler tick cached, with its
    ``verdict_as_of``; the envelope carries ``next_cursor``, ``truncated``,
    ``total``, ``unattached_units`` and ``counts`` — every headline's count and
    the folded one-off / scheduled / merged counts over the same status and
    origin filter, or ``null`` when coord could not take them. The filters
    (``status``, ``headline``, ``exclude_headline``, ``origin``, ``limit``,
    ``cursor``) are forwarded only when set, as sent: coord owns the
    vocabulary and refuses a value — or a parameter — it does not know, so this
    route does not keep a second copy of it to drift. Every filter coord takes
    has to be declared here: this router does not refuse an undeclared query
    parameter, it drops it, so an undeclared filter would never reach coord.
    A coord whose migration has not applied answers ``503 {"error":
    "schema_migration_pending"}``, which reaches the browser as that object.
    """
    params: dict[str, Any] = {}
    for key, value in (
        ("status", status),
        ("headline", headline),
        ("exclude_headline", exclude_headline),
        ("origin", origin),
        ("limit", limit),
        ("cursor", cursor),
    ):
        if value is not None:
            params[key] = value
    return await _proxy_coord_get(
        "/coord/subprojects",
        params=params or None,
        tenant_id=tenant_id,
        timeout=_COORD_SUBPROJECTS_TIMEOUT,
        structured_errors=True,
    )


#: coord's bound on one ``by-sessions`` lookup (the contract's "max 200").
_SUBPROJECT_LOOKUP_MAX_IDS = 200


# Declared BEFORE ``/subprojects/{subproject_id}``: Starlette matches routes in
# order and converts path parameters only after a match, so with the ``{id}``
# route first, ``by-sessions`` would be taken for an id and refused 422.
@router.get("/subprojects/by-sessions")
async def get_subprojects_by_sessions(
    ids: str = Query(
        ...,
        description="Comma-separated harness (Claude Code) session ids, at "
        "most 200 — one page of session rows.",
    ),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Which subproject each session belongs to — proxy coord's
    ``GET /coord/subprojects/by-sessions``.

    One batched read per page of session rows (the sessions console's
    subproject chip). coord answers ``{"items": {<session id>: {"id",
    "title", "headline"}}, "missing": [<ids with no live membership>]}``,
    verbatim; a pending membership is reported under ``missing``. The ids are
    forwarded as sent; only their COUNT is checked here, so a page that would
    exceed coord's bound is refused before the call rather than after it.
    """
    count = len([part for part in ids.split(",") if part.strip()])
    if count == 0 or count > _SUBPROJECT_LOOKUP_MAX_IDS:
        raise HTTPException(
            status_code=422,
            detail={
                "error": "invalid_session_ids",
                "message": (
                    f"ids must name between 1 and {_SUBPROJECT_LOOKUP_MAX_IDS} "
                    f"sessions; got {count}"
                ),
            },
        )
    return await _proxy_coord_get(
        "/coord/subprojects/by-sessions",
        params={"ids": ids},
        tenant_id=tenant_id,
        structured_errors=True,
    )


@router.get("/subprojects/{subproject_id}")
async def get_subproject(
    subproject_id: UUID,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """One subproject with its verdict computed live — proxy coord's
    ``GET /coord/subprojects/{id}``.

    The body is coord's verbatim: the summary plus the note fields, the LIVE
    ``verdict`` (headline, reasons and per-source read states), ``next_steps``,
    the member ``sessions`` (open AND closed), ``work_units``, ``gates`` (each
    with its mover), ``prs`` and ``history``. A merged id resolves to the
    subproject it was merged into, and the body then carries ``resolved_from``.
    coord answers 404 for an id that is unknown in the caller's tenant.
    """
    return await _proxy_coord_get(
        f"/coord/subprojects/{subproject_id}",
        tenant_id=tenant_id,
        timeout=_COORD_SUBPROJECTS_TIMEOUT,
        structured_errors=True,
    )


@router.patch("/subprojects/{subproject_id}")
async def patch_subproject(
    subproject_id: UUID,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Rename a subproject, set its goal or next-steps note, or mark it done /
    reopen it — proxy coord's ``PATCH /coord/subprojects/{id}``.

    The body (``{"title"?, "goal"?, "next_steps_note"?, "status"?}``) is
    forwarded verbatim; coord answers the updated ``SubprojectSummary``. Coord
    tenant admin, like every subproject write (D11).
    """
    return await _proxy_coord_patch(
        f"/coord/subprojects/{subproject_id}",
        body,
        tenant_id=tenant_id,
        structured_errors=True,
    )


@router.post("/subprojects/{subproject_id}/merge")
async def post_subproject_merge(
    subproject_id: UUID,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Merge this subproject INTO another — proxy coord's
    ``POST /coord/subprojects/{id}/merge``.

    The body (``{"into_id": <uuid>}``) is forwarded verbatim. coord moves the
    members, records ``merged_into`` and answers
    ``{"merged_into", "moved_members"}``; the merged id resolves to its target
    from then on (D11).
    """
    return await _proxy_coord_post(
        f"/coord/subprojects/{subproject_id}/merge",
        body,
        tenant_id=tenant_id,
        structured_errors=True,
    )


@router.post("/subprojects/{subproject_id}/members")
async def post_subproject_members(
    subproject_id: UUID,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Attach, move or remove one member session or work unit — proxy coord's
    ``POST /coord/subprojects/{id}/members``.

    The body (``{"action", "member_kind", "agent_session_id"?,
    "work_unit_id"?, "work_unit_slug"?}``) is forwarded verbatim; coord
    resolves a harness session id through its identity card in the caller's
    tenant and answers ``{"member": {...}}`` (D11).
    """
    return await _proxy_coord_post(
        f"/coord/subprojects/{subproject_id}/members",
        body,
        tenant_id=tenant_id,
        structured_errors=True,
    )


@router.post("/subprojects/{subproject_id}/spawn")
async def post_subproject_spawn(
    subproject_id: UUID,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Continue a subproject: spawn a session to work on it — proxy coord's
    ``POST /coord/subprojects/{id}/spawn`` (D8).

    The body (``{"effort", "ultracode"?, "prompt_addendum"?,
    "target_device_id"?, "account"?, "repos"?}``) is forwarded verbatim. coord
    derives the repos when none are sent, composes the brief from the
    subproject's next steps, writes the pending allocation membership and
    places the session through ``/agents/spawn``'s placement: a hard pin on a
    named device, coord's pool otherwise. It answers the allocation id, where
    the session went (``placement``) and the effort it was ASKED for — never the
    effort applied, which no runner reports yet.

    Mirrors ``post_agents_spawn``: coord's refusals pass through as objects
    (``structured_errors=True``) — the capacity and pin 409s ``/agents/spawn``
    already returns, ``422 {"error": "subproject_has_no_repo"}`` and
    ``422 {"error": "invalid_effort"}`` — because the Continue dialog branches
    on them. It uses ``_COORD_SUBPROJECTS_TIMEOUT``, not ``_COORD_TIMEOUT``:
    the brief is built from the verdict the detail door computes, and a spawn
    that times out here is one whose outcome is unknown, so the timeout must
    outlast coord's own work rather than cut it off.
    """
    return await _proxy_coord_post(
        f"/coord/subprojects/{subproject_id}/spawn",
        body,
        tenant_id=tenant_id,
        timeout=_COORD_SUBPROJECTS_TIMEOUT,
        structured_errors=True,
    )


# ---- Topics ------------------------------------------------------------------
#
# Plan ``2026-11-16-subproject-topics-agents-and-coord-group-subprojects-into-topics-without-the-operator``
# Phase 8 (pages). A topic groups the subprojects that serve one goal, and its
# headline rolls up its CONFIRMED members' cached subproject verdicts (D7, as
# amended B9). coord owns all of it, so these two operator reads are thin
# proxies over coord's ``GET /coord/topics`` and ``GET /coord/topics/{id}`` —
# served on the same router family as ``GET /coord/subprojects`` — and every
# body passes through VERBATIM, exactly like the subproject reads above.
#
# Auth: any tenant member (``get_tenant_id``), like every coord read on this
# router. The operator WRITES (``POST /coord/topics*``) are not proxied: no page
# calls them yet, and a proxy no caller reaches is dead surface
# (operations-proxy checklist §3).
#
# ``structured_errors=True``: coord's ``503 {"error":
# "schema_migration_pending"}`` before the ``coord_topics_01`` revision applies
# reaches the browser as that object, and the page says "topics not available
# yet (migration pending)" instead of an error string.
#
# The id is typed ``UUID`` for the reason the subproject id is: a typed segment
# cannot carry a ``..`` that re-aims the forwarded path at another coord route.
# The budget is the subprojects one: the detail door reads every member's
# cached verdict and its basis, the same kind of aggregation.


@router.get("/topics")
async def get_topics(
    status: str | None = Query(
        default=None,
        description="Lifecycle filter, forwarded as sent: `proposed`, "
        "`active`, `dormant`, `retired` (coord's vocabulary; coord decides "
        "the default).",
    ),
    limit: int | None = Query(default=None, ge=1, le=500),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """List the tenant's topics — proxy coord's ``GET /coord/topics``.

    coord answers ``{"as_of", "tables_ready", "unassigned_subprojects",
    "topics": [...]}``; each topic carries its cached rollup (``headline``,
    ``top_reason``, ``subprojects_total``, ``subprojects_working``,
    ``unknown_members``, ``last_activity_at``, ``last_rollup_as_of``), any of
    which may be ``null`` — unknown, never zero. ``status`` and ``limit`` are
    forwarded only when set. A coord whose migration has not applied answers
    ``503 {"error": "schema_migration_pending"}``, which reaches the browser as
    that object.
    """
    params: dict[str, Any] = {}
    for key, value in (("status", status), ("limit", limit)):
        if value is not None:
            params[key] = value
    return await _proxy_coord_get(
        "/coord/topics",
        params=params or None,
        tenant_id=tenant_id,
        timeout=_COORD_SUBPROJECTS_TIMEOUT,
        structured_errors=True,
    )


@router.get("/topics/{topic_id}")
async def get_topic(
    topic_id: UUID,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """One topic with its members — proxy coord's ``GET /coord/topics/{id}``.

    The body is coord's verbatim: ``topic`` (the list fields plus
    ``next_steps``, ``intent_ref``, ``aliases``, ``created_by`` and
    ``merged_into``), ``members`` (each subproject with its ``weight``,
    ``state``, ``decided_by`` and the ``basis`` entries that put it there),
    ``children`` and ``history``. coord answers 404 for an id that is unknown
    in the caller's tenant, and 503 ``schema_migration_pending`` before its
    migration applies; both pass through as objects.
    """
    return await _proxy_coord_get(
        f"/coord/topics/{topic_id}",
        tenant_id=tenant_id,
        timeout=_COORD_SUBPROJECTS_TIMEOUT,
        structured_errors=True,
    )


# ---- Wave-3c memory browser (mutation surface) ---------------------------
#
# Plan ``2026-05-19-coordinator-production-readiness.md`` Phase 6.
# Resolved decision Q3 — event-sourced LWW with full version history.
# Resolved decision Q8 — dual-write + 30-day reversible window
# (coord is the canonical store, per-machine FS is the backup).
#
# All endpoints below mutate or read historical memory state and are
# admin-gated.


async def _proxy_coord_delete(
    path: str,
    *,
    params: dict[str, Any] | None = None,
    body: Any | None = None,
    tenant_id: UUID | None = None,
    structured_errors: bool = False,
) -> Any:
    """Proxy a DELETE request to coord and return the JSON body.

    Mirrors ``_proxy_coord_get`` / ``_proxy_coord_post`` for the
    tombstone-soft-delete path (coord retains the row + version history;
    DELETE only sets a tombstone marker per Q3's event-sourced shape).

    ``params`` is forwarded as the query string when set.

    ``body`` — when set, a JSON body is sent on the DELETE (coord's
    ``DELETE /admin/coord/operators/{id}/roles`` and
    ``DELETE /admin/coord/group-tenant-roles`` both take a JSON body
    naming the role to remove). ``httpx`` supports a body on DELETE via
    ``client.request("DELETE", ..., json=body)``; ``client.delete`` does
    not accept ``json=``, so this branches. The bearer header is attached
    on both paths.

    ``structured_errors`` — pass coord's typed JSON refusal object through
    verbatim on a ≥400, the same opt-in as ``_proxy_coord_put``'s flag.
    """
    url = f"{settings.COORD_URL}{path}"
    headers = _tenant_headers(tenant_id) if tenant_id is not None else None
    async with httpx.AsyncClient(timeout=_COORD_TIMEOUT) as client:
        try:
            if body is not None:
                resp = await client.request(
                    "DELETE", url, params=params, json=body, headers=headers
                )
            else:
                resp = await client.delete(url, params=params, headers=headers)
        except httpx.ConnectError:
            raise _coord_unreachable()
        except httpx.TimeoutException:
            raise _coord_timeout(write=True)
    if resp.status_code >= 400:
        raise upstream_http_exception(
            resp,
            upstream="coord",
            detail=_coord_error_detail(resp) if structured_errors else resp.text,
        )
    # Coord may return 204 No Content for delete; tolerate empty bodies.
    if resp.status_code == 204 or not resp.content:
        return {"status": "ok"}
    return resp.json()


@router.get("/memory/{name}/version/{version}")
async def get_memory_version(
    name: str,
    version: int,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return a specific historical version of a memory entry.

    Per Q3, every write appends an immutable new version row; the
    dashboard's version-history dropdown drives this endpoint to render
    older content (read-only).
    """
    return await _proxy_coord_get(
        f"/coord/memory/{name}/version/{version}", tenant_id=tenant_id
    )


@router.post("/memory/upsert")
async def post_memory_upsert(
    body: MemoryUpsertRequest,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Upsert a memory entry (creates a new immutable version row).

    Body shape (coord): ``{"name", "content", "type"?, "description"?,
    "written_by_agent"?, "written_by_device"?}``. Coord stamps the
    monotonic version number + ``written_at``. Validated against the
    canonical wire-format schema
    (`qontinui_schemas.generated.per_type.memory_upsert_request`)
    promoted in plan
    ``2026-05-22-memories-on-coord-cross-machine.md`` Phase 6.
    """
    return await _proxy_coord_post(
        "/coord/memory/upsert",
        body.model_dump(exclude_none=True),
        tenant_id=tenant_id,
    )


@router.delete("/memory/{name}")
async def delete_memory_entry(
    name: str,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Soft-delete (tombstone) a memory entry.

    Per Q3 the row + version history is retained; coord only sets a
    tombstone marker so reads filter the entry out but ``restore`` can
    revive it.
    """
    return await _proxy_coord_delete(f"/coord/memory/{name}", tenant_id=tenant_id)


@router.post("/memory/{name}/restore")
async def post_memory_restore(
    name: str,
    body: MemoryRestoreRequest,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Restore a memory entry to a previous version.

    Body shape: ``{"version": <int>, "written_by_agent"?, "written_by_device"?}``.
    Coord copies the selected version's content into a fresh write (new
    version number), so the history line stays append-only. Validated
    against the canonical wire-format schema
    (`qontinui_schemas.generated.per_type.memory_restore_request`).
    """
    return await _proxy_coord_post(
        f"/coord/memory/{name}/restore",
        body.model_dump(exclude_none=True),
        tenant_id=tenant_id,
    )


# ---- Memory federation reports proxy ------------------------------------
#
# Plan `2026-05-22-memories-on-coord-cross-machine.md` Phase 2 — the
# `/admin/coord/federation` dashboard backend. Two read-only proxy
# endpoints that forward to coord:
#
# - `/operations/federation/reports`           → coord `/coord/federation/reports`
# - `/operations/federation/reports/{report_id}` → coord `/coord/federation/reports/{report_id}`
#
# Reports are submitted by the runner's memory bridge directly to coord;
# these proxies only serve the dashboard read path.


@router.get("/federation/reports")
async def get_federation_reports(
    device_id: UUID | None = None,
    session_id: UUID | None = None,
    has_failures: bool | None = None,
    since: str | None = None,
    limit: int = Query(default=50, le=200),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """List memory federation reports from coord (paginated, filterable)."""
    params: dict[str, str] = {}
    if device_id:
        params["device_id"] = str(device_id)
    if session_id:
        params["session_id"] = str(session_id)
    if has_failures is not None:
        params["has_failures"] = str(has_failures).lower()
    if since:
        params["since"] = since
    params["limit"] = str(limit)
    return await _proxy_coord_get(
        "/coord/federation/reports", tenant_id=tenant_id, params=params
    )


@router.get("/federation/reports/{report_id}")
async def get_federation_report_detail(
    report_id: UUID,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Single memory federation report detail from coord."""
    return await _proxy_coord_get(
        f"/coord/federation/reports/{report_id}", tenant_id=tenant_id
    )


# ---- GitOp federation feed proxy ----------------------------------------
#
# Plan `2026-05-24-federation-verify-and-gitop.md` Phase 7 — the
# `/admin/coord/git-ops` dashboard backend. Three read-only proxy
# endpoints that forward to coord's git-ops feed:
#
# - `/operations/git-ops/list`                  → coord `/coord/git-ops/list`
# - `/operations/git-ops/by-session/{session_id}` → coord `/coord/git-ops/by-session/{session_id}`
# - `/operations/git-ops/branches`              → coord `/coord/git-ops/branches`
#
# Git ops (commit/checkout/branch_create/merge/rebase/push/…) are
# observed by the runner's GitOpBridge (notify-watch + the pre-push hook)
# and submitted to coord directly; these proxies only serve the
# dashboard read path. Tenant resolution + the `X-Qontinui-Tenant-Id`
# header forwarding are identical to the memory-federation block above —
# `get_tenant_id` resolves the caller's tenant and `_proxy_coord_get`
# injects the header so coord scopes every SQL query on `coord.git_ops`.


@router.get("/git-ops/list")
async def get_git_ops_list(
    repo: str | None = None,
    branch: str | None = None,
    since: str | None = None,
    limit: int = Query(default=50, le=200),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """List GitOp records from coord (paginated, filterable).

    Forwards the optional ``repo`` / ``branch`` / ``since`` filters and
    the ``limit`` cap to coord, which scopes the query to the caller's
    tenant via the injected ``X-Qontinui-Tenant-Id`` header.
    """
    params: dict[str, str] = {}
    if repo:
        params["repo"] = repo
    if branch:
        params["branch"] = branch
    if since:
        params["since"] = since
    params["limit"] = str(limit)
    return await _proxy_coord_get(
        "/coord/git-ops/list", tenant_id=tenant_id, params=params
    )


@router.get("/git-ops/by-session/{session_id}")
async def get_git_ops_by_session(
    session_id: str,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return the GitOp records for a single runner session from coord."""
    return await _proxy_coord_get(
        f"/coord/git-ops/by-session/{session_id}", tenant_id=tenant_id
    )


@router.get("/git-ops/branches")
async def get_git_ops_branches(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return the current branch-per-device summary from coord."""
    return await _proxy_coord_get("/coord/git-ops/branches", tenant_id=tenant_id)


# ---- Push/Land effect-signatures proxy ----------------------------------
#
# Plan `2026-05-31-push-land-action-effect-signatures-plan.md` Phase 4 —
# the `/admin/coord/lands` operator dashboard backend. Read-only proxy
# endpoints that forward to coord's land-signatures surface, and one write
# (`/lands/outcome`, described at its handler):
#
# - `/operations/lands`           → coord `/coord/lands`           (recent declared lands + verifications)
# - `/operations/lands/preview`   → coord `/coord/lands/preview`   (pre-land PredictedLandEffect + risk verdict)
# - `/operations/lands/precision` → coord `/coord/lands/precision` (per-dimension TP/FP/TN/FN + precision/recall)
# - `/operations/lands/outcome`   → coord `/coord/lands/outcome`   (POST: what a signed-in user says happened)
#
# Land signatures are declared/verified entirely server-side by the merge
# scheduler + cascade observer; these proxies only serve the dashboard
# read path. The operator bearer is forwarded (via `_proxy_coord_get`'s
# `tenant_id` → `_tenant_headers`) so coord requires an authenticated
# operator, mirroring the merge-queue posture above. Coord's own 404
# (PR not found) and 422 (bad params) status codes pass straight through
# `_proxy_coord_get` so the dashboard can render them as inline messages.


@router.get("/lands")
async def get_lands(
    repo: str | None = None,
    limit: int = Query(default=25, le=200),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """List recent declared lands + their verifications from coord.

    Forwards the optional ``repo`` filter and ``limit`` cap to coord."""
    params: dict[str, str] = {}
    if repo:
        params["repo"] = repo
    params["limit"] = str(limit)
    return await _proxy_coord_get("/coord/lands", tenant_id=tenant_id, params=params)


@router.get("/lands/preview")
async def get_lands_preview(
    repo: str,
    pr: int,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return the pre-land PredictedLandEffect + risk verdict for a PR.

    ``repo`` (owner/name) and ``pr`` (PR number) are required. Coord
    returns 422 on bad params and 404 when the PR is not found; both
    propagate through ``_proxy_coord_get`` unchanged."""
    return await _proxy_coord_get(
        "/coord/lands/preview",
        tenant_id=tenant_id,
        params={"repo": repo, "pr": str(pr)},
    )


@router.get("/lands/verifications")
async def get_lands_verifications(
    correlation_id: UUID,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return composed cross-repo restack verifications for a correlation.

    ``correlation_id`` (the cascade correlation UUID) is required. Coord
    returns 422 on bad params; it propagates through ``_proxy_coord_get``
    unchanged. The empty case is ``{"composed":{"repo_count":0,...},
    "repos":[]}``."""
    return await _proxy_coord_get(
        "/coord/restacks/verifications",
        tenant_id=tenant_id,
        params={"correlation_id": str(correlation_id)},
    )


@router.get("/lands/precision")
async def get_lands_precision(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return per-dimension land-predictor precision/recall from coord."""
    return await _proxy_coord_get("/coord/lands/precision", tenant_id=tenant_id)


# coord bounds each of this write's database steps (tenant, role, land read,
# insert) at 5s on its own. The default 5s budget would call a slow success lost.
_COORD_LAND_OUTCOME_TIMEOUT = httpx.Timeout(25.0, connect=5.0)


@router.post("/lands/outcome")
async def post_lands_outcome(
    body: dict[str, Any],
    tenant_id: UUID = Depends(get_tenant_id),
) -> JSONResponse:
    """Record what a signed-in user says happened with a landed change.

    Forwards ``{repo, pr_number, outcome}`` to coord's ``POST
    /coord/lands/outcome`` unread. coord decides whose report it is from the
    credential, so this must carry the caller's OWN bearer: never swap it for a
    service, device or acting-user token, which coord records as an agent's
    report. coord also owns the validation: its status and ``{error, message}``
    come back as it sent them. Sending a report again is safe."""
    return await _proxy_coord_verbatim(
        "POST",
        "/coord/lands/outcome",
        tenant_id=tenant_id,
        json_body=body,
        timeout=_COORD_LAND_OUTCOME_TIMEOUT,
    )


# ---- Deploy effect-signatures proxy --------------------------------------
#
# Plan `2026-05-31-deploy-action-effect-signatures` — the
# `/admin/coord/deploys` operator dashboard backend. Three read-only proxy
# endpoints forwarding to coord's deploy-signatures surface:
#
# - `/operations/deploys`                          → coord `/coord/deploys`
# - `/operations/deploys/{id}`                     → coord `/coord/deploys/{id}`
# - `/operations/deploys/{id}/rollback-proposal`   → coord `/coord/deploys/{id}/rollback-proposal`
#
# Deploy signatures are declared/verified by the CI deploy pipelines
# (deploy-coord.yml / deploy-web.yml §3.6 wiring); these proxies only serve
# the dashboard read path. Coord's deploy read routes are
# FleetPrincipal-gated (operator OIDC bearer or device-JWT, fail-closed
# 403) — the forwarded operator bearer (`_tenant_headers`) IS the
# credential, exactly the lands posture above. Coord's 404 (signature not
# found / no rollback-justified verification) passes straight through so
# the dashboard renders it as an inline message.


@router.get("/deploys")
async def get_deploys(
    service: str | None = None,
    environment: str | None = None,
    limit: int = Query(default=25, le=200),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """List recent declared deploys + their latest verification from coord.

    Forwards the optional ``service`` / ``environment`` filters and the
    ``limit`` cap to coord."""
    params: dict[str, str] = {"limit": str(limit)}
    if service:
        params["service"] = service
    if environment:
        params["environment"] = environment
    return await _proxy_coord_get("/coord/deploys", tenant_id=tenant_id, params=params)


@router.get("/deploys/{deploy_id}")
async def get_deploy(
    deploy_id: UUID,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return a single deploy signature + its latest verification."""
    return await _proxy_coord_get(f"/coord/deploys/{deploy_id}", tenant_id=tenant_id)


@router.get("/deploys/{deploy_id}/rollback-proposal")
async def get_deploy_rollback_proposal(
    deploy_id: UUID,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return coord's rollback proposal for a failed deploy signature.

    Coord 404s unless the latest verification is a settled hard terminal
    with a clean, targeted rollback — the dashboard renders the 404 as an
    honest "no rollback proposed" message."""
    return await _proxy_coord_get(
        f"/coord/deploys/{deploy_id}/rollback-proposal", tenant_id=tenant_id
    )


# ---- Release (Ξ_Release / GitHub-Releases) surface proxy -----------------
#
# Plan `twin-runner-release-surface` Phase 2 — the `/admin/coord/releases`
# operator dashboard backend. Two read-only proxies over coord's release
# HISTORY surface, the runner-publishing (GitHub Releases) surface of the
# existing Ξ_Release sub-space (siblings of ECS/Vercel/npm):
#
# - `/operations/releases`        → coord `/coord/twin/release/history`
# - `/operations/releases/{tag}`  → the same list, filtered to one tag
#
# Release observations are produced entirely server-side by coord's release
# observer (GitHub `release`/`workflow_run` webhooks + poll); these proxies
# only serve the dashboard read path. The operator bearer is forwarded (via
# `_proxy_coord_get`'s `tenant_id` → `_tenant_headers`) so coord requires an
# authenticated operator, mirroring the deploys/lands posture above. Coord's
# `502 release_history_read_failed` passes straight through `_proxy_coord_get`
# so the dashboard can render it as an inline message.
#
# Coord returns the full history list (no single-tag route), so `/{tag}`
# filters server-side. Repo defaulting also lives coord-side
# (`qontinui/qontinui-runner`); `repo` is forwarded only when the caller sets
# it, keeping the multi-repo config list authoritative in coord.


@router.get("/releases")
async def get_releases(
    repo: str | None = None,
    limit: int = Query(default=100, ge=1, le=500),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """List recent runner release observations (newest-first) from coord.

    Proxies coord ``GET /coord/twin/release/history``. ``repo`` (``owner/name``;
    default coord's ``qontinui/qontinui-runner``) selects the observed surface;
    ``limit`` (1–500, coord-clamped too) caps the history window. Returns
    coord's ``{surface, repo, target, count, history:[...]}`` envelope
    verbatim."""
    params: dict[str, str] = {"limit": str(limit)}
    if repo:
        params["repo"] = repo
    return await _proxy_coord_get(
        "/coord/twin/release/history", tenant_id=tenant_id, params=params
    )


@router.get("/releases/{tag}")
async def get_release(
    tag: str,
    repo: str | None = None,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return the single release observation matching ``tag``.

    Coord's history endpoint returns the full list (it has no single-tag
    route), so this fetches the list and filters server-side — matching ``tag``
    against each entry's ``tag`` / ``version`` / ``published_tag``. The window
    is fetched at coord's max (500) so a tag is not missed behind the default
    page. Raises ``404 release_tag_not_found`` when no entry matches."""
    params: dict[str, str] = {"limit": "500"}
    if repo:
        params["repo"] = repo
    body = await _proxy_coord_get(
        "/coord/twin/release/history", tenant_id=tenant_id, params=params
    )
    history = body.get("history", []) if isinstance(body, dict) else []
    for entry in history:
        if not isinstance(entry, dict):
            continue
        if tag in (entry.get("tag"), entry.get("version"), entry.get("published_tag")):
            return entry
    raise HTTPException(status_code=404, detail="release_tag_not_found")


# ---- Symbol-claims surface (Phase 4.4) ----------------------------------
#
# Plan: `2026-05-21-coordination-improvements`
# Phase 4.4. Drives the "currently editing" sub-line on each
# `MachineCard`. The tree-sitter `symbol_watcher` daemon (Phase 4.1,
# qontinui-supervisor) posts `ClaimKind::Symbol` claims as agents edit
# local files; coord stores them in Redis with a 300s default TTL.
#
# This endpoint is a thin proxy to coord's `/coord/claims/list` with
# `kind=symbol` pinned. Optional `?machine_id` filter is forwarded so a
# future per-machine view can fan out without changing the proxy.
#
# Tenant-scoped (plan `2026-05-24-symbol-claim-tenant-scoping.md` Phase 2):
# the operator's resolved tenant rides BOTH channels —
#
#   1. the forwarded Cognito bearer (fleet-auth P2/D6; coord derives the
#      home tenant from the `OperatorContext`), and
#   2. an explicit `?tenant_id=` query param, which coord's
#      `resolve_optional_tenant_scope` asserts against the bearer's home
#      tenant (defense-in-depth: a mismatch is rejected 403, so a web bug
#      forwarding the wrong tenant can't widen the view).
#
# NOTE the param must ride the `params` dict (coord reads it from the
# query string), NOT `_proxy_coord_get`'s `tenant_id=` kwarg alone — that
# kwarg only triggers bearer-forwarding and puts nothing on the wire.
# Coord drops holders whose device belongs to another tenant; holders
# gain a resolved `tenant_id` field (surfaced in `SymbolClaim`).


@router.get("/symbol-claims")
async def get_symbol_claims(
    machine_id: str | None = Query(
        default=None,
        description="When set, return only claims held by this machine_id (UUID).",
    ),
    limit: int | None = Query(default=None, ge=1, le=500),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Proxy ``GET /coord/claims/list?kind=symbol`` for the dashboard.

    Response shape (coord ``ListResponse``):

        {
            "kind": "symbol",
            "prefix": "<echo>",
            "holders": [
                {
                    "kind": "symbol",
                    "resource_key": "<repo>:<file>:<symbol>",
                    "machine_id": "<uuid>",
                    "ttl_seconds": <int>
                },
                ...
            ],
            "truncated": <bool>
        }

    Optional ``machine_id`` filter is applied client-side after coord
    returns (coord's ``/coord/claims/list`` doesn't accept a machine
    filter directly — prefix matches on resource_key, not on holder).
    The dashboard groups client-side anyway; this filter is for
    targeted CLI / curl consumers.
    """
    params: dict[str, Any] = {
        "kind": "symbol",
        "prefix": "",
        # Explicit tenant scope — coord asserts this matches the forwarded
        # bearer's home tenant and filters holders to the tenant's devices
        # (plan 2026-05-24-symbol-claim-tenant-scoping Phase 2).
        "tenant_id": str(tenant_id),
    }
    if limit is not None:
        params["limit"] = limit
    # Operator bearer forwarded (fleet-auth P2/D6).
    payload = await _proxy_coord_get(
        "/coord/claims/list", params=params, tenant_id=tenant_id
    )

    if machine_id is not None and isinstance(payload, dict):
        holders = payload.get("holders", [])
        if isinstance(holders, list):
            payload = {
                **payload,
                "holders": [
                    h
                    for h in holders
                    if isinstance(h, dict)
                    and str(h.get("machine_id", "")) == machine_id
                ],
            }
    return payload


# ---- Device-status surface (Phase 1.3) ----------------------------------
#
# Plan: `2026-05-21-coordination-improvements`
# Phase 1.3. Two endpoints back the live `currentActivity` sub-line on
# each `MachineCard` in the operations dashboard:
#
#   1. `GET /operations/device-status`       — tenant-scoped REST proxy.
#                                               Used for the initial
#                                               seed and as a polling
#                                               fallback when the WS
#                                               is offline.
#   2. `WS  /operations/device-status/ws`    — bridges browser to
#                                               coord's per-tenant
#                                               typed `/ws/device-status`.
#
# The WS bridge mints a coord service JWT carrying the operator's
# resolved tenant_id (see `app.services.coord_device_status`), opens
# the upstream WS, subscribes to `device_status:<tenant_uuid>`, and
# forwards `device_status.changed` frames to the browser.


@router.get("/device-status")
async def get_device_status(
    since: str | None = Query(
        default=None,
        description="RFC 3339 timestamp; only rows updated at-or-after are returned.",
    ),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return live ``coord.device_status`` rows scoped to the caller's tenant.

    Response shape::

        { "devices": [StatusRow, ...], "count": <int> }

    The list is unsorted from coord; clients render in arbitrary order
    (the `MachineCard` consumer keys on hostname). When the caller's
    tenant has no devices reporting, ``devices`` is an empty list and
    ``count`` is zero — never 4xx.

    The operator bearer is forwarded (``_tenant_headers``) — coord's
    ``GET /coord/status`` is operator-auth fail-closed (fleet-auth P4)
    and 403s ``tenant_not_resolved`` on anonymous calls, which is what
    this proxy used to send.
    """
    try:
        return await fetch_device_status(
            tenant_id=tenant_id, since=since, headers=_tenant_headers(tenant_id)
        )
    except httpx.ConnectError as exc:
        raise _coord_unreachable() from exc
    except httpx.TimeoutException as exc:
        raise _coord_timeout(write=False) from exc
    except httpx.HTTPStatusError as exc:
        raise upstream_http_exception(
            exc.response,
            upstream="coord",
            detail=exc.response.text,
        ) from exc


@router.websocket("/device-status/ws")
async def websocket_device_status(
    websocket: WebSocket,
) -> None:
    """Bridge browser ↔ coord's typed `/ws/device-status` channel.

    Per-connection flow:

    1. Browser opens `WS /api/v1/operations/device-status/ws?token=<jwt>`.
       Auth: the same JWT used elsewhere on the operations surface
       (cookie-based session token; mirrors `runner_status_ws.py`).
    2. We resolve the caller's tenant_id (same path as
       `/operations/device-status`).
    3. We mint a tenant-scoped coord service JWT via
       `POST /coord/auth/service-token` (admin-secret-gated).
    4. We open the upstream WS at `wss://<coord>/ws/device-status?token=<minted>`
       and subscribe to `device_status:<tenant_id>`.
    5. Every `{"kind":"device_status.changed","row":...}` frame from
       coord is forwarded verbatim to the browser.

    Disconnect / failure handling:

    - Login or tenant refused → 1008; could not be checked → 1013 with the
      typed reason (`app.websockets.auth_failure`).
    - Browser drops → close upstream, exit.
    - Coord upstream drops → close browser with 1011 so the browser-
      side hook can reconnect; client-side handles exponential backoff
      (see `useDeviceStatusStream` on the frontend).
    - Mint or upstream connect failed after the tenant lookup → close
      browser with 1011 + an error frame so the frontend can fall back to
      polling.
    """
    token, _carrier = resolve_ws_bearer(websocket)
    await accept_ws(websocket)

    # --- Browser-side auth ------------------------------------------------
    if not token:
        await safe_send_json(
            websocket, {"type": "error", "error": "Missing authentication token"}
        )
        await safe_close(websocket, 1008, reason="Missing authentication token")
        return

    try:
        user = await get_current_user_from_ws(token)
    except Exception as exc:  # noqa: BLE001 — auth diagnostics live in deps
        if failure := classify_ws_auth_failure(exc):
            logger.error("device_status_ws_auth_failed", **failure.log_fields)
            await safe_send_json(websocket, {"type": "error", "error": failure.message})
            await safe_close(websocket, failure.code, reason=failure.reason)
            return
        logger.warning("device_status_ws_auth_failed", error=str(exc))
        await safe_send_json(
            websocket, {"type": "error", "error": "Authentication failed"}
        )
        await safe_close(websocket, 1008, reason="Authentication failed")
        return

    # --- Tenant resolution + token mint ----------------------------------
    # Source identity from coord's `/admin/coord/me` over the HTTP boundary
    # (forwarding the WS-auth bearer), then resolve the EFFECTIVE tenant:
    # the dashboard tenant-switcher selection rides the `active_tenant`
    # query param (a browser WebSocket cannot send custom headers) and is
    # membership-validated by `_effective_tenant_id`; a non-member or
    # absent selection degrades to the home tenant, never widens. This
    # keeps the live stream consistent with the REST seed, which forwards
    # X-Qontinui-Active-Tenant to coord.
    try:
        identity = await get_coord_identity_for_token(token)
        tenant_id = _effective_tenant_id(
            identity, websocket.query_params.get("active_tenant")
        )
        if tenant_id is None:
            raise HTTPException(status_code=403, detail="tenant_not_resolved")
    except Exception as exc:  # noqa: BLE001
        if failure := classify_ws_auth_failure(exc):
            logger.error("device_status_ws_tenant_lookup_failed", **failure.log_fields)
            await safe_send_json(websocket, {"type": "error", "error": failure.message})
            await safe_close(websocket, failure.code, reason=failure.reason)
            return
        detail = getattr(exc, "detail", None)
        await safe_send_json(websocket, {"type": "error", "error": detail})
        await safe_close(websocket, 1008, reason=str(detail))
        return

    try:
        coord_token = await mint_device_status_token(tenant_id=tenant_id)
    except CoordDeviceStatusDisabledError as exc:
        logger.warning(
            "device_status_ws_disabled",
            user_id=str(user.id),
            reason=str(exc),
        )
        await safe_send_json(
            websocket,
            {
                "type": "error",
                "error": "Coord integration disabled — fall back to REST polling.",
            },
        )
        await safe_close(websocket, 1011, reason="Coord integration disabled")
        return
    except CoordDeviceStatusMintFailedError as exc:
        logger.error(
            "device_status_ws_mint_failed",
            user_id=str(user.id),
            error=str(exc),
        )
        await safe_send_json(websocket, {"type": "error", "error": "Token mint failed"})
        await safe_close(websocket, 1011, reason="Token mint failed")
        return

    upstream_url = build_device_status_ws_url(coord_token)
    subscribe_topic = f"device_status:{tenant_id}"

    # --- Upstream bridge --------------------------------------------------
    upstream: Any = None
    try:
        try:
            upstream = await websockets_connect(upstream_url, open_timeout=10)
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "device_status_ws_upstream_connect_failed",
                user_id=str(user.id),
                error=str(exc),
            )
            await safe_send_json(
                websocket, {"type": "error", "error": "Upstream coord WS unreachable"}
            )
            await safe_close(websocket, 1011, reason="Upstream WS unreachable")
            return

        # Send the typed subscribe message (coord won't push diffs
        # until it receives this).
        await upstream.send(
            json.dumps({"action": "subscribe", "topic": subscribe_topic})
        )

        # Forward both directions: upstream → browser is the hot path
        # (device_status.changed frames). Browser → upstream stays open
        # only so close-frames propagate; we don't forward arbitrary
        # browser payloads (the subscription is fixed per-connection).
        async def pump_upstream_to_browser() -> None:
            try:
                async for message in upstream:
                    if websocket.client_state != WebSocketState.CONNECTED:
                        break
                    # Coord sends Text frames; the websockets lib gives
                    # us str directly. Forward verbatim — the browser
                    # parses the JSON.
                    if isinstance(message, bytes):
                        message = message.decode("utf-8")
                    await websocket.send_text(message)
            except websockets.exceptions.ConnectionClosed:
                pass
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "device_status_ws_upstream_pump_error",
                    user_id=str(user.id),
                    error=str(exc),
                )

        async def pump_browser_to_upstream() -> None:
            try:
                while True:
                    # We only need to detect disconnect; the subscription
                    # is fixed so any received frame is informational
                    # (likely a ping/pong from a JS WS lib).
                    await websocket.receive_text()
            except WebSocketDisconnect:
                pass
            except Exception as exc:  # noqa: BLE001
                logger.debug(
                    "device_status_ws_browser_pump_exit",
                    user_id=str(user.id),
                    error=str(exc),
                )

        # Race the two pumps — whichever side closes first ends the
        # bridge. asyncio.wait+FIRST_COMPLETED + cancel the rest.
        upstream_task = asyncio.create_task(pump_upstream_to_browser())
        browser_task = asyncio.create_task(pump_browser_to_upstream())
        done, pending = await asyncio.wait(
            {upstream_task, browser_task},
            return_when=asyncio.FIRST_COMPLETED,
        )
        for task in pending:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
            except Exception as exc:  # noqa: BLE001
                logger.debug(
                    "device_status_ws_task_cancel_exception",
                    user_id=str(user.id),
                    error=str(exc),
                )
    finally:
        if upstream is not None:
            try:
                await upstream.close()
            except Exception as exc:  # noqa: BLE001
                logger.debug("device_status_ws_upstream_close_failed", error=str(exc))
        if websocket.client_state == WebSocketState.CONNECTED:
            try:
                await websocket.close()
            except Exception as exc:  # noqa: BLE001
                logger.debug("device_status_ws_close_failed", error=str(exc))


# ---- Coord events bridge (generic authenticated `/ws` fan-out) ----------
#
# Plan: `2026-09-13-coord-publishes-agent-jwts-on-a-redis-channel-fronted-
# by-an-unauthenticated-ws-firehose`, Phase 2 (qontinui-web half).
#
#   WS /operations/coord-events/ws?subscribe=<name>
#
# Coord's generic `/ws` used to be anonymous and took a caller-supplied
# Redis glob (`?pattern=`). Two browser hooks dialled it directly on
# `NEXT_PUBLIC_COORD_WS_URL` (`useStrategyWebSocket`,
# `useMergePipelineData`). Phase 2 makes `/ws` verify a credential at the
# upgrade and replaces the glob with a CLOSED set of named subscriptions,
# so a browser — which holds no coord credential — can no longer reach it.
# This bridge is the re-homing: the backend authenticates the operator the
# way the device-status bridge does, mints the same tenant-scoped coord
# service token, opens `wss://<coord>/ws?token=<minted>&subscribe=<name>`,
# and relays each `{"channel","payload"}` text frame verbatim. The
# subscription is fixed per connection and validated against
# `COORD_EVENTS_SUBSCRIPTIONS` BEFORE any auth, mint or connect — a name
# outside the set (including the runner-only `device` / `device_ci`) is
# refused at the door and never reaches coord.
#
# Unlike `/ws/device-status`, coord's generic `/ws` takes its subscription
# in the query string and expects NO in-band subscribe message, so the
# bridge sends nothing upstream; the browser→upstream pump exists only so
# a browser close propagates.


@router.websocket("/coord-events/ws")
async def websocket_coord_events(
    websocket: WebSocket,
) -> None:
    """Bridge browser ↔ coord's authenticated generic `/ws`.

    Per-connection flow:

    1. Browser opens
       `WS /api/v1/operations/coord-events/ws?subscribe=<name>&token=<jwt>`
       (`active_tenant` optional, as on the device-status bridge).
    2. `subscribe` is checked against `COORD_EVENTS_SUBSCRIPTIONS`
       (`merge` | `claims` | `branches`); anything else closes
       1008 `unknown_subscription` before the token is even verified.
    3. Auth + effective-tenant resolution, exactly as
       :func:`websocket_device_status`.
    4. Mint the tenant-scoped coord service JWT (same mint as the
       device-status bridge — `mint_device_status_token`).
    5. Open `wss://<coord>/ws?token=<minted>&subscribe=<name>`; coord
       verifies the token and resolves the name to its fixed pattern
       server-side (`merge` → `events.merge.*`, `claims` →
       `events.claims`, …).
    6. Every `{"channel": "...", "payload": "<json string>"}` frame whose
       `channel` is in the subscription's FAMILY (`channel_in_family`:
       `merge` → `events.merge.*`,
       `claims` → exactly `events.claims`, `branches` → exactly
       `events.branches`) is forwarded verbatim; the browser parses it
       (`payload` is a JSON STRING, per coord's `ws.rs`). Anything else is
       DROPPED and counted, never relayed — the subscription is enforced
       here as well as at coord's upgrade, because a coord that predates
       `?subscribe=` ignores the param and PSUBSCRIBEs `events.*`, which
       would otherwise hand every operator browser the whole bus,
       spawn-request JWTs included.
    7. Independently of upstream traffic, the bridge sends the browser a
       channel-less `{"type":"keepalive"}` text frame every
       `COORD_EVENTS_KEEPALIVE_INTERVAL_S`. Finding 67329129: the
       backend<->coord leg already survives an idle upstream via
       `websockets`' 20s ping, but nothing kept the browser<->backend leg
       alive, so an idle-timing proxy on THAT leg reconnects the browser on
       its own clock instead of disappearing. `useMergePipelineData`
       recognizes it explicitly (`isKeepaliveFrame`) because it otherwise
       treats every message as "something changed, refetch".

    Disconnect / failure handling matches the device-status bridge:
    browser drop → close upstream (browser gets the normal 1000); coord
    drop → close browser 1011 `Upstream coord WS closed` so the hook
    reconnects with backoff; mint / connect failure → 1011 + an error
    frame. An upstream that REFUSES the upgrade (coord answering 401/403
    to the minted token, or 403 `unknown_subscription` for a name coord
    does not map) is reported with its HTTP status rather than as
    "unreachable", because those are two different remediations.
    """
    token, _carrier = resolve_ws_bearer(websocket)
    await accept_ws(websocket)

    # --- Subscription allowlist -------------------------------------------
    # First, and before auth: the set is static and public, so refusing an
    # unknown name costs nothing and leaks nothing, and it keeps a bad
    # caller from spending a coord identity lookup + mint on a request
    # that can only end in an upstream 403.
    subscribe = websocket.query_params.get("subscribe") or ""
    if subscribe not in COORD_EVENTS_SUBSCRIPTIONS:
        logger.warning("coord_events_ws_unknown_subscription", subscribe=subscribe)
        await safe_send_json(
            websocket,
            {
                "type": "error",
                "error": "unknown_subscription",
                "subscribe": subscribe,
                "allowed": sorted(COORD_EVENTS_SUBSCRIPTIONS),
            },
        )
        await safe_close(websocket, 1008, reason="unknown_subscription")
        return

    # --- Browser-side auth ------------------------------------------------
    if not token:
        await safe_send_json(
            websocket, {"type": "error", "error": "Missing authentication token"}
        )
        await safe_close(websocket, 1008, reason="Missing authentication token")
        return

    try:
        user = await get_current_user_from_ws(token)
    except Exception as exc:  # noqa: BLE001 — auth diagnostics live in deps
        if failure := classify_ws_auth_failure(exc):
            logger.error("coord_events_ws_auth_failed", **failure.log_fields)
            await safe_send_json(websocket, {"type": "error", "error": failure.message})
            await safe_close(websocket, failure.code, reason=failure.reason)
            return
        logger.warning("coord_events_ws_auth_failed", error=str(exc))
        await safe_send_json(
            websocket, {"type": "error", "error": "Authentication failed"}
        )
        await safe_close(websocket, 1008, reason="Authentication failed")
        return

    # --- Tenant resolution + token mint ----------------------------------
    # Same path as the device-status bridge: identity from coord's
    # `/admin/coord/me` over HTTP (forwarding the WS-auth bearer), then the
    # EFFECTIVE tenant from the membership-validated `active_tenant` query
    # param, degrading to the home tenant and never widening.
    try:
        identity = await get_coord_identity_for_token(token)
        tenant_id = _effective_tenant_id(
            identity, websocket.query_params.get("active_tenant")
        )
        if tenant_id is None:
            raise HTTPException(status_code=403, detail="tenant_not_resolved")
    except Exception as exc:  # noqa: BLE001
        if failure := classify_ws_auth_failure(exc):
            logger.error("coord_events_ws_tenant_lookup_failed", **failure.log_fields)
            await safe_send_json(websocket, {"type": "error", "error": failure.message})
            await safe_close(websocket, failure.code, reason=failure.reason)
            return
        detail = getattr(exc, "detail", None)
        await safe_send_json(websocket, {"type": "error", "error": detail})
        await safe_close(websocket, 1008, reason=str(detail))
        return

    try:
        coord_token = await mint_device_status_token(tenant_id=tenant_id)
    except CoordDeviceStatusDisabledError as exc:
        logger.warning(
            "coord_events_ws_disabled",
            user_id=str(user.id),
            subscribe=subscribe,
            reason=str(exc),
        )
        await safe_send_json(
            websocket,
            {
                "type": "error",
                "error": "Coord integration disabled — fall back to REST polling.",
            },
        )
        await safe_close(websocket, 1011, reason="Coord integration disabled")
        return
    except CoordDeviceStatusMintFailedError as exc:
        logger.error(
            "coord_events_ws_mint_failed",
            user_id=str(user.id),
            subscribe=subscribe,
            error=str(exc),
        )
        await safe_send_json(websocket, {"type": "error", "error": "Token mint failed"})
        await safe_close(websocket, 1011, reason="Token mint failed")
        return

    upstream_url = build_coord_events_ws_url(coord_token, subscribe)

    # --- Upstream bridge --------------------------------------------------
    upstream: Any = None
    # What the browser is closed with when the bridge ends: a browser-
    # initiated end is the normal 1000; an upstream-initiated one is 1011.
    close_code, close_reason = 1000, ""
    try:
        try:
            upstream = await websockets_connect(upstream_url, open_timeout=10)
        except websockets.exceptions.InvalidStatus as exc:
            # Coord answered the upgrade with a plain HTTP response: 401
            # (token refused) or 403 (subscription not admitted for this
            # principal / not in coord's map). Name the status — a
            # rejected upgrade is not an unreachable host.
            upstream_status = exc.response.status_code
            logger.warning(
                "coord_events_ws_upstream_refused",
                user_id=str(user.id),
                subscribe=subscribe,
                status=upstream_status,
            )
            await safe_send_json(
                websocket,
                {
                    "type": "error",
                    "error": "Upstream coord WS refused the upgrade",
                    "upstream_status": upstream_status,
                },
            )
            await safe_close(websocket, 1011, reason="Upstream WS refused")
            return
        except Exception as exc:  # noqa: BLE001
            # `type(exc).__name__` and the query-stripped URL only — never
            # `str(exc)`: `websockets.exceptions.InvalidURI.__str__` embeds
            # the full URI, `?token=<minted>` included.
            logger.warning(
                "coord_events_ws_upstream_connect_failed",
                user_id=str(user.id),
                subscribe=subscribe,
                error_type=type(exc).__name__,
                upstream=upstream_url.split("?", 1)[0],
            )
            await safe_send_json(
                websocket, {"type": "error", "error": "Upstream coord WS unreachable"}
            )
            await safe_close(websocket, 1011, reason="Upstream WS unreachable")
            return

        # No in-band subscribe: coord's generic `/ws` took the subscription
        # from the query string at the upgrade and starts relaying at once.

        # Frames outside the subscription's family. Counted per connection
        # and logged ONCE at WARN (with the channel, never the payload): a
        # non-zero count is the signature of an upstream that ignored
        # `?subscribe=` and is fanning out the whole bus.
        dropped = 0

        # `pump_upstream_to_browser` and `send_keepalive` are two independent
        # tasks that can each call `websocket.send_text` — the keepalive
        # ticker fires on a wall-clock timer, not gated on upstream traffic.
        # Starlette's `WebSocket.send` has no internal mutex, and interleaved
        # sends from two tasks on one ASGI WebSocket are only as safe as the
        # server's own write ordering happens to be — not a documented
        # guarantee. Serialize both send sites through this lock rather than
        # rely on that.
        send_lock = asyncio.Lock()

        async def pump_upstream_to_browser() -> None:
            nonlocal dropped
            try:
                async for message in upstream:
                    if websocket.client_state != WebSocketState.CONNECTED:
                        break
                    if isinstance(message, bytes):
                        message = message.decode("utf-8")
                    channel = envelope_channel(message)
                    if channel is None or not channel_in_family(subscribe, channel):
                        dropped += 1
                        if dropped == 1:
                            logger.warning(
                                "coord_events_ws_frame_outside_subscription",
                                user_id=str(user.id),
                                subscribe=subscribe,
                                channel=channel,
                            )
                        continue
                    # Coord sends Text frames; forward verbatim — the
                    # browser parses the `{"channel","payload"}` envelope.
                    async with send_lock:
                        await websocket.send_text(message)
            except websockets.exceptions.ConnectionClosed:
                pass
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "coord_events_ws_upstream_pump_error",
                    user_id=str(user.id),
                    subscribe=subscribe,
                    error=str(exc),
                )

        async def pump_browser_to_upstream() -> None:
            try:
                while True:
                    # Detect disconnect only; the subscription is fixed per
                    # connection, so nothing the browser sends is forwarded.
                    await websocket.receive_text()
            except WebSocketDisconnect:
                pass
            except Exception as exc:  # noqa: BLE001
                logger.debug(
                    "coord_events_ws_browser_pump_exit",
                    user_id=str(user.id),
                    error=str(exc),
                )

        async def send_keepalive() -> None:
            # Runs for the life of the bridge, independent of upstream
            # traffic — an idle `claims` subscription can go
            # minutes between real frames, and that idle gap is exactly when
            # a proxy on the browser<->backend leg times the socket out
            # (finding 67329129). Ends only via cancellation (the other pump
            # finished) or a send failing because the browser is already
            # gone — never treated as the bridge's own close reason.
            try:
                while True:
                    await asyncio.sleep(COORD_EVENTS_KEEPALIVE_INTERVAL_S)
                    if websocket.client_state != WebSocketState.CONNECTED:
                        return
                    async with send_lock:
                        await websocket.send_text(COORD_EVENTS_KEEPALIVE_FRAME)
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001
                logger.debug(
                    "coord_events_ws_keepalive_send_failed",
                    user_id=str(user.id),
                    error=str(exc),
                )

        # Race the two pumps plus the keepalive ticker — whichever finishes
        # first ends the bridge. asyncio.wait+FIRST_COMPLETED + cancel the
        # rest. The keepalive task loops until cancelled or the browser is
        # already gone, so in practice it is always among `pending`.
        upstream_task = asyncio.create_task(pump_upstream_to_browser())
        browser_task = asyncio.create_task(pump_browser_to_upstream())
        keepalive_task = asyncio.create_task(send_keepalive())
        done, pending = await asyncio.wait(
            {upstream_task, browser_task, keepalive_task},
            return_when=asyncio.FIRST_COMPLETED,
        )
        for task in pending:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
            except Exception as exc:  # noqa: BLE001
                logger.debug(
                    "coord_events_ws_task_cancel_exception",
                    user_id=str(user.id),
                    error=str(exc),
                )
        if upstream_task in done:
            # Coord ended the stream (or its pump died) while the browser
            # is still here: 1011, so the hook reconnects on its backoff
            # ladder instead of reading a clean 1000 as "done".
            close_code, close_reason = 1011, "Upstream coord WS closed"
        if dropped:
            logger.warning(
                "coord_events_ws_frames_dropped",
                user_id=str(user.id),
                subscribe=subscribe,
                dropped=dropped,
            )
    finally:
        if upstream is not None:
            try:
                await upstream.close()
            except Exception as exc:  # noqa: BLE001
                logger.debug("coord_events_ws_upstream_close_failed", error=str(exc))
        if websocket.client_state == WebSocketState.CONNECTED:
            try:
                await websocket.close(code=close_code, reason=close_reason)
            except Exception as exc:  # noqa: BLE001
                logger.debug("coord_events_ws_close_failed", error=str(exc))


# ---- CI Status Dashboard surface (Phase 3 + Phase 5) --------------------
#
# Plan: `2026-05-25-ci-status-dashboard-plan`
# Phases 3 + 5. Three endpoints back the per-tenant CI status panel on
# the operations dashboard:
#
#   1. `GET  /operations/ci-status`                  — tenant-scoped REST
#                                                      proxy (seed + the
#                                                      polling fallback).
#   2. `WS   /operations/ci-status/ws`               — bridges browser to
#                                                      coord's typed
#                                                      `/ws/device-status`
#                                                      channel, subscribing
#                                                      to the
#                                                      `ci_status:<tenant>`
#                                                      topic family.
#   3. `POST /operations/ci-status/notify-when-green` — register a
#                                                      `CiGreen` gate so an
#                                                      agent is informed
#                                                      when the repo goes
#                                                      green at a given SHA.
#
# The WS bridge reuses the same coord service-JWT mint + upstream WS URL
# as the device-status bridge (`app.services.coord_device_status`) —
# coord multiplexes its `/ws/device-status` channel by topic prefix, so
# the only difference from the device-status bridge is the subscribe
# topic (`ci_status:<tenant>`) and the relayed frame kind
# (`ci_status.changed`).


class RepoCiRow(BaseModel):
    """One repo's CI status, mirroring coord's ``RepoCiRow`` wire shape.

    ``main_verdict`` is coord's ``MainCiStatus`` rendering (``green`` /
    ``red`` / ``unknown`` / ``vacuously_green`` / ``deploy_red``); any amber
    tone is a frontend derivation from ``open_pr_checks`` counts, not a backend
    value. ``deploy_red`` means main is green FOR MERGING while a push-only
    deploy workflow is red, so it does NOT block merges; the field stays a
    plain string so a token coord adds later is not refused here.
    ``vacuously_green`` is coord's zero-baseline arm — no required check has
    ever reported on main, so "green" is an absence of evidence, not a pass.

    The two ``*_observed_at`` stamps are the freshness of the facts the row
    carries (plan ``2026-10-04-ci-dashboard-in-the-dev-ops-console`` Phase 3):
    ``main_verdict_observed_at`` is ``max(updated_at)`` over the
    ``ci_baselines`` rows coord's verdict read, and ``pr_checks_observed_at``
    is the newest ``pr_check_runs`` row counted. They MUST be declared here:
    ``response_model`` filtering drops every undeclared key, so an undeclared
    stamp would leave the page an unbounded read of "the latest observation"
    with no way to say how old it is. ``None`` is coord saying it has no
    observation to date the value by (the vacuously-green / memo arms, or no
    checks at all) — and also an older coord that sends no stamp; both read
    as UNKNOWN freshness on the page, never as "just now".

    The stamps are ``str`` pass-through, not ``datetime``: coord's RFC 3339
    text reaches the page byte-for-byte (no re-serialisation that rewrites
    the offset or the precision), and a value this model cannot parse is
    still delivered rather than 500-ing the whole read.
    """

    repo: str
    main_verdict: str = Field(
        ...,
        description='"green" | "red" | "unknown" | "vacuously_green" | "deploy_red"',
    )
    open_pr_checks: dict[str, int] = Field(
        ..., description="counts keyed by 'success' | 'failure' | 'pending'"
    )
    latest_details_url: str | None = None
    main_head_sha: str | None = None
    main_verdict_observed_at: str | None = Field(
        default=None,
        description=(
            "max(updated_at) over the ci_baselines rows main_verdict was read "
            "from; null when no baseline backs the verdict"
        ),
    )
    pr_checks_observed_at: str | None = Field(
        default=None,
        description="newest pr_check_runs row counted; null when none",
    )


class CiStatusResponse(BaseModel):
    """Response wrapper for ``GET /operations/ci-status``.

    ``as_of`` is coord's read time. It is optional rather than required so a
    web deploy that lands before the coord half (Phase 2) keeps serving the
    page instead of failing response validation with a 500 — an absent
    ``as_of`` renders as UNKNOWN freshness, never as current.
    """

    as_of: str | None = Field(
        default=None, description="when coord composed this response (RFC 3339)"
    )
    repos: list[RepoCiRow]


class NotifyWhenGreenRequest(BaseModel):
    """Body for ``POST /operations/ci-status/notify-when-green``.

    Registers a ``CiGreen`` gate bound to ``(repo, head_sha)``. The
    optional ``continuation_prompt`` becomes the gate's continuation
    spawn ``initial_prompt`` so the gate engine can hand a follow-up
    prompt to an agent when the repo goes green.

    ``gate_class`` is coord's freeform gate-classification string
    (recommended vocabulary: ``security-surface`` / ``routine-review`` /
    ``ops-confirm``). Coord's per-tenant ``gate_clearance`` policy matrix
    keys off it to decide who may clear the resulting gate, so dropping
    it silently would silently change an authorization outcome.

    ``extra="forbid"`` is deliberate: before ``gate_class`` was declared
    here, a caller that sent it had the field swallowed at validation —
    no 400, no log line, and a gate registered under the wrong clearance
    rules. Rejecting unknown keys makes the NEXT such drift a typed 422
    instead of another silent swallow. The only in-tree caller
    (``CiRepoStrip.tsx``) sends exactly ``repo`` + ``head_sha``.

    A BLANK ``gate_class`` is rejected rather than forwarded. Coord's
    ``normalize_gate_class`` trims and empty-filters it back to ``None``,
    so ``""`` / ``"   "`` would register an UNCLASSIFIED gate under the
    default clearance authority with no 4xx and no warning — the same
    silent-authorization-downgrade this model exists to close, just moved
    one layer down. Coord calls a blank class "an authoring accident, not
    a class"; this rejects it at the edge, where the caller can see it.
    """

    model_config = ConfigDict(extra="forbid")

    repo: str
    head_sha: str
    continuation_prompt: str | None = None
    gate_class: str | None = None

    @field_validator("gate_class")
    @classmethod
    def _gate_class_not_blank(cls, v: str | None) -> str | None:
        """Reject a blank class; normalize a good one by stripping it."""
        if v is None:
            return None
        stripped = v.strip()
        if not stripped:
            raise ValueError(
                "gate_class must be non-blank when supplied "
                "(omit the field entirely for an unclassified gate)"
            )
        return stripped


class NotifyWhenGreenResponse(BaseModel):
    """Response for ``POST /operations/ci-status/notify-when-green``.

    ``warnings`` carries coord's ``RegisterGateOutcome.warnings`` through
    verbatim. This endpoint is the fleet's only caller-supplied
    ``gate_class`` producer, so it is also the only transport that can
    surface coord's warning that a requested ``gate_class`` was NOT
    stored (coord's gate-insert cascade narrows to a shape without the
    column when the column is missing). Declaring it here keeps that
    signal reachable instead of having FastAPI filter it away.

    ``initial_verdict`` / ``initial_verdict_reason`` carry coord's
    compose-time one-shot evaluation (``gate_routes.rs`` register
    responses emit them next to ``gate_id``/``warnings``). They are the
    difference between "armed, waiting" and "this gate will never fire":

    * ``open`` — the normal armed case; the sweep will evaluate it.
    * ``cleared`` — the predicate was ALREADY satisfied at registration,
      i.e. the repo is green at that SHA right now. The caller is not
      waiting for anything and no notification is coming.
    * ``failed`` / ``misconfigured`` — the gate is terminal or unusable.

    Undeclared, ``response_model`` filtering dropped all three, so the UI
    reported every 200 as a successfully armed gate. That is the same
    defect class this model's ``warnings`` field was added to close, on
    the same coord response object — a caller with a false model of
    whether its gate is live.

    ``None`` means coord did not report a verdict (an older coord, or a
    response shape without the key). It is deliberately NOT defaulted to
    ``"open"``: claiming "armed" on absent evidence is the false-success
    this field exists to prevent.

    coord's ``steer`` is intentionally NOT declared. It is a *duplicate*
    of an entry already in ``warnings`` (``gates.rs`` pushes the steer
    string into ``warnings`` and then stores it in ``steer`` — "the
    dedicated steer string when one applies (also in ``warnings``)"), so
    declaring it would add a field whose only content is a second copy of
    something the caller already renders.
    """

    gate_id: UUID
    warnings: list[str] = Field(default_factory=list)
    initial_verdict: str | None = None
    initial_verdict_reason: str | None = None


@router.get("/ci-status", response_model=CiStatusResponse)
async def get_ci_status(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return per-repo CI status for the caller's tenant.

    Proxies coord's ``GET /coord/ci/status`` with the
    ``X-Qontinui-Tenant-Id`` header. Coord derives the repo set from
    ``coord.tenant_repos`` for the tenant, so an operator with no
    registered repos gets ``{"repos": []}`` — never 4xx.

    Wire shape (coord ``CiStatusResponse``)::

        { "as_of": "<rfc3339>", "repos": [RepoCiRow, ...] }
    """
    return await _proxy_coord_get("/coord/ci/status", tenant_id=tenant_id)


@router.get("/ci/overview")
async def get_ci_overview(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Per-pool CI capacity/queue state and per-repo job-outcome split.

    Proxies coord's ``GET /coord/ci/overview`` (plan
    ``2026-10-04-ci-dashboard-in-the-dev-ops-console`` Phases 2-3), the
    durable read behind ``/admin/coord/ci``. Coord serves it from
    ``coord.ci_pool_observations`` (written by the leader each queue-wait /
    eligibility pass) plus tenant-scoped ``ci_job_observations`` counts, so
    every replica answers the same rows.

    Passed through VERBATIM — deliberately no ``response_model``. Every
    count on this wire is nullable and every row carries a ``state``
    (``measured`` / ``stale`` / ``never_observed`` / ``unknown``) plus its
    ``observed_at`` / ``stale_after_secs``; a declared model that lagged the
    coord shape would silently drop exactly the fields that let the page
    say "UNKNOWN" instead of "0" (the ``/ci-status`` freshness bug this same
    plan had to fix in ``RepoCiRow``).

    Wire shape (coord)::

        {
          "as_of": "<rfc3339>", "coverage_note": "...", "note": "...|null",
          "pools": [{repo, pool, state, state_reason, observed_at, ...}],
          "repos": [{repo, window_hours, state, outcomes, hosted, ...}]
        }

    ``hosted`` (Phase 5a) is ``{state: observed|none_observed|unknown,
    hosted_refused, last_refused_at, billing_refusal, note}`` —
    ``hosted_refused`` counts hosted jobs GitHub never started (INFRA, never
    content_fail; a floor, null unless ``observed``), and ``billing_refusal``
    is the repo's open ``ci_billing_refused`` alert. An older coord sends
    ``{state: not_measured, note}``. Pass-through is what keeps these new
    fields reaching the page without a web change.

    No graceful fallback: a coord predating the route answers 404 and the
    page renders that as an explicit UNKNOWN, never as an empty fleet.
    """
    return await _proxy_coord_get("/coord/ci/overview", tenant_id=tenant_id)


@router.post("/ci-status/notify-when-green", response_model=NotifyWhenGreenResponse)
async def post_ci_status_notify_when_green(
    body: NotifyWhenGreenRequest,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Register a ``CiGreen`` gate for ``(repo, head_sha)``.

    Builds coord's ``RegisterGateRequest`` (``gate_routes.rs``) with a
    claim anchor (``claim_kind="ci_notify"``,
    ``resource_key="ci-notify:<repo>"``) and the snake-case-tagged
    ``CiGreen`` predicate (``{"kind":"ci_green","repo":...,
    "head_sha":...}``). When ``continuation_prompt`` is set, it is
    carried as the continuation spawn's ``initial_prompt`` — coord's
    ``spawn_continuation`` reads that key (best-effort; it also wants a
    ``target_device_id`` which the dashboard does not supply today, so
    the prompt rides along for when a target is bound).

    When ``gate_class`` is set it is forwarded verbatim — coord's gate
    register door accepts it as a freeform string and its per-tenant
    ``gate_clearance`` matrix uses it to decide who may clear the gate.
    Omitted (rather than sent as an explicit ``null``) when unset, matching
    the ``continuation_spawn`` convention above and the other optional-field
    proxies in this module.

    Proxies to coord ``POST /coord/gates/register`` with the operator's
    forwarded bearer and returns ``{"gate_id": <uuid>, "warnings": [...],
    "initial_verdict": ..., "initial_verdict_reason": ...}`` — coord's
    registration outcome, minus the ``steer`` duplicate (see
    ``NotifyWhenGreenResponse``).
    (The ``X-Qontinui-Tenant-Id`` header was retired in fleet-auth T2b —
    ``_tenant_headers`` forwards the bearer plus the optional active-tenant
    switcher selection, and coord resolves the tenant server-side.)
    """
    register_body: dict[str, Any] = {
        "claim_kind": "ci_notify",
        "resource_key": f"ci-notify:{body.repo}",
        "predicate": {
            "kind": "ci_green",
            "repo": body.repo,
            "head_sha": body.head_sha,
        },
    }
    if body.continuation_prompt is not None:
        register_body["continuation_spawn"] = {
            "initial_prompt": body.continuation_prompt,
        }
    if body.gate_class is not None:
        register_body["gate_class"] = body.gate_class
    return await _proxy_coord_post(
        "/coord/gates/register", register_body, tenant_id=tenant_id
    )


# ---- Register a decision gate (project Overview, Phase 8) -----------------
#
# Plan `2026-11-25-overview-timeline-and-milestones-derive-from-coord`
# Phase 8. The project Overview is DERIVED ONLY from coord (D5), so a decision
# gate it shows must be enterable in coord, on the page that already holds
# gates: `/admin/coord/gates`. The verdict is entered with the existing
# approve / reject / reopen controls; this route only REGISTERS the gate.
#
# Coord's operator route `POST /coord/gates/register` (`gate_routes.rs`
# `register_gate`, on `operator_or_service_writes`) already accepts an
# `operator_approval` predicate anchored `(work_unit_id, phase_name)` and takes
# the unit by id, so this proxy resolves the slug first. Two coord facts the
# body below is shaped around:
#   * coord DERIVES `gate_class = security-surface` for EVERY `operator_approval`
#     gate that supplies none (`derive_gate_class`), and the Overview hides that
#     class (D3). Explicit supply always wins, so this route sends
#     `routine-review`. It is never client-selectable: an operator-chosen
#     `security-surface` / `ops-confirm` would make the gate vanish from the
#     very page it was registered for.
#   * `register_gate_core` refuses another tenant's unit with
#     `WorkUnitNotInTenant`; the slug read here is tenant-scoped too, so a
#     foreign slug is refused by coord and never reaches the register call.

DECISION_GATE_CLASS = "routine-review"
_DECISION_SLUG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$")


class DecisionGateRequest(BaseModel):
    """Body for ``POST /operations/gates/decision``.

    ``extra="forbid"``: ``gate_class`` is deliberately not accepted (see above),
    so a caller that sends it gets a typed 422 instead of a silent drop.
    """

    model_config = ConfigDict(extra="forbid")

    work_unit_slug: str
    phase_name: str
    prompt: str
    clearance_audience: Literal["operator", "agent"] = "operator"

    @field_validator("work_unit_slug", "phase_name", "prompt")
    @classmethod
    def _non_blank(cls, v: str) -> str:
        stripped = v.strip()
        if not stripped:
            raise ValueError("must not be blank")
        if len(stripped) > 500:
            raise ValueError("must be at most 500 characters")
        return stripped

    @field_validator("work_unit_slug")
    @classmethod
    def _slug_shape(cls, v: str) -> str:
        if not _DECISION_SLUG_RE.fullmatch(v):
            raise ValueError("work_unit_slug is not a valid work unit slug")
        return v


@router.post("/gates/decision", response_model=NotifyWhenGreenResponse)
async def post_register_decision_gate(
    body: DecisionGateRequest,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Register a decision gate: ``operator_approval`` anchored on a work unit.

    1. ``GET /coord/work-units/{slug}`` (operator bearer, active tenant) for the
       unit id. A slug coord does not know in this tenant is coord's own error,
       passed through.
    2. ``POST /coord/gates/register`` with the predicate
       ``{"kind": "operator_approval", "prompt": ...}``, anchor
       ``(work_unit_id, phase_name)``, ``clearance_audience`` from the form and
       the fixed ``gate_class`` above.

    Returns coord's registration outcome (``gate_id``, ``warnings``, ...).
    """
    detail = await _proxy_coord_get(
        f"/coord/work-units/{quote(body.work_unit_slug, safe='')}",
        tenant_id=tenant_id,
    )
    unit = detail.get("work_unit") if isinstance(detail, dict) else None
    unit_id = unit.get("id") if isinstance(unit, dict) else None
    if not isinstance(unit_id, str) or not unit_id:
        # A 2xx that does not name the unit is UNKNOWN, never a guess at an id.
        raise refusal_error(
            502,
            RefusalCode.upstream_unavailable,
            NextActionKind.retry_later,
            "coord did not return a work unit id for that slug",
            discriminator="coord_work_unit_id_missing",
            glossary_terms=[GlossaryTerm.coord],
        )
    register_body: dict[str, Any] = {
        "work_unit_id": unit_id,
        "phase_name": body.phase_name,
        "predicate": {"kind": "operator_approval", "prompt": body.prompt},
        "clearance_audience": body.clearance_audience,
        "gate_class": DECISION_GATE_CLASS,
    }
    return await _proxy_coord_post(
        "/coord/gates/register", register_body, tenant_id=tenant_id
    )


@router.websocket("/ci-status/ws")
async def websocket_ci_status(
    websocket: WebSocket,
) -> None:
    """Bridge browser ↔ coord's typed `/ws/device-status` channel for CI.

    Mirrors :func:`websocket_device_status` exactly — coord multiplexes
    its WS by topic prefix, so the same minted service JWT + upstream WS
    URL are reused. The only differences are the subscribe topic
    (``ci_status:<tenant>`` instead of ``device_status:<tenant>``) and
    the frame kind relayed (``ci_status.changed``). Frames are forwarded
    verbatim; the browser parses the JSON.

    Per-connection flow:

    1. Browser opens `WS /api/v1/operations/ci-status/ws?token=<jwt>`.
    2. We resolve the caller's tenant_id (same path as `/ci-status`).
    3. We mint a tenant-scoped coord service JWT.
    4. We open coord's `/ws/device-status` and subscribe to
       `ci_status:<tenant_id>`.
    5. Every `{"kind":"ci_status.changed","row":...}` frame is forwarded
       to the browser.

    Disconnect / failure handling matches the device-status bridge:
    browser drop → close upstream; coord drop → close browser 1011 so
    the hook reconnects; mint/connect failure → 1011 + error frame so
    the frontend falls back to polling.
    """
    token, _carrier = resolve_ws_bearer(websocket)
    await accept_ws(websocket)

    # --- Browser-side auth ------------------------------------------------
    if not token:
        await safe_send_json(
            websocket, {"type": "error", "error": "Missing authentication token"}
        )
        await safe_close(websocket, 1008, reason="Missing authentication token")
        return

    try:
        user = await get_current_user_from_ws(token)
    except Exception as exc:  # noqa: BLE001 — auth diagnostics live in deps
        if failure := classify_ws_auth_failure(exc):
            logger.error("ci_status_ws_auth_failed", **failure.log_fields)
            await safe_send_json(websocket, {"type": "error", "error": failure.message})
            await safe_close(websocket, failure.code, reason=failure.reason)
            return
        logger.warning("ci_status_ws_auth_failed", error=str(exc))
        await safe_send_json(
            websocket, {"type": "error", "error": "Authentication failed"}
        )
        await safe_close(websocket, 1008, reason="Authentication failed")
        return

    # --- Tenant resolution + token mint ----------------------------------
    # Source identity from coord's `/admin/coord/me` over the HTTP boundary
    # (forwarding the WS-auth bearer), then resolve the EFFECTIVE tenant:
    # the dashboard tenant-switcher selection rides the `active_tenant`
    # query param (a browser WebSocket cannot send custom headers) and is
    # membership-validated by `_effective_tenant_id`; a non-member or
    # absent selection degrades to the home tenant, never widens. This
    # keeps the live stream consistent with the REST seed, which forwards
    # X-Qontinui-Active-Tenant to coord.
    try:
        identity = await get_coord_identity_for_token(token)
        tenant_id = _effective_tenant_id(
            identity, websocket.query_params.get("active_tenant")
        )
        if tenant_id is None:
            raise HTTPException(status_code=403, detail="tenant_not_resolved")
    except Exception as exc:  # noqa: BLE001
        if failure := classify_ws_auth_failure(exc):
            logger.error("ci_status_ws_tenant_lookup_failed", **failure.log_fields)
            await safe_send_json(websocket, {"type": "error", "error": failure.message})
            await safe_close(websocket, failure.code, reason=failure.reason)
            return
        detail = getattr(exc, "detail", None)
        await safe_send_json(websocket, {"type": "error", "error": detail})
        await safe_close(websocket, 1008, reason=str(detail))
        return

    try:
        coord_token = await mint_device_status_token(tenant_id=tenant_id)
    except CoordDeviceStatusDisabledError as exc:
        logger.warning(
            "ci_status_ws_disabled",
            user_id=str(user.id),
            reason=str(exc),
        )
        await safe_send_json(
            websocket,
            {
                "type": "error",
                "error": "Coord integration disabled — fall back to REST polling.",
            },
        )
        await safe_close(websocket, 1011, reason="Coord integration disabled")
        return
    except CoordDeviceStatusMintFailedError as exc:
        logger.error(
            "ci_status_ws_mint_failed",
            user_id=str(user.id),
            error=str(exc),
        )
        await safe_send_json(websocket, {"type": "error", "error": "Token mint failed"})
        await safe_close(websocket, 1011, reason="Token mint failed")
        return

    upstream_url = build_device_status_ws_url(coord_token)
    subscribe_topic = f"ci_status:{tenant_id}"

    # --- Upstream bridge --------------------------------------------------
    upstream: Any = None
    try:
        try:
            upstream = await websockets_connect(upstream_url, open_timeout=10)
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "ci_status_ws_upstream_connect_failed",
                user_id=str(user.id),
                error=str(exc),
            )
            await safe_send_json(
                websocket, {"type": "error", "error": "Upstream coord WS unreachable"}
            )
            await safe_close(websocket, 1011, reason="Upstream WS unreachable")
            return

        # Send the typed subscribe message (coord won't push diffs
        # until it receives this).
        await upstream.send(
            json.dumps({"action": "subscribe", "topic": subscribe_topic})
        )

        # Forward both directions: upstream → browser is the hot path
        # (ci_status.changed frames). Browser → upstream stays open only
        # so close-frames propagate; we don't forward arbitrary browser
        # payloads (the subscription is fixed per-connection).
        async def pump_upstream_to_browser() -> None:
            try:
                async for message in upstream:
                    if websocket.client_state != WebSocketState.CONNECTED:
                        break
                    # Coord sends Text frames; the websockets lib gives
                    # us str directly. Forward verbatim — the browser
                    # parses the JSON.
                    if isinstance(message, bytes):
                        message = message.decode("utf-8")
                    await websocket.send_text(message)
            except websockets.exceptions.ConnectionClosed:
                pass
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "ci_status_ws_upstream_pump_error",
                    user_id=str(user.id),
                    error=str(exc),
                )

        async def pump_browser_to_upstream() -> None:
            try:
                while True:
                    # We only need to detect disconnect; the subscription
                    # is fixed so any received frame is informational
                    # (likely a ping/pong from a JS WS lib).
                    await websocket.receive_text()
            except WebSocketDisconnect:
                pass
            except Exception as exc:  # noqa: BLE001
                logger.debug(
                    "ci_status_ws_browser_pump_exit",
                    user_id=str(user.id),
                    error=str(exc),
                )

        # Race the two pumps — whichever side closes first ends the
        # bridge. asyncio.wait+FIRST_COMPLETED + cancel the rest.
        upstream_task = asyncio.create_task(pump_upstream_to_browser())
        browser_task = asyncio.create_task(pump_browser_to_upstream())
        done, pending = await asyncio.wait(
            {upstream_task, browser_task},
            return_when=asyncio.FIRST_COMPLETED,
        )
        for task in pending:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
            except Exception as exc:  # noqa: BLE001
                logger.debug(
                    "ci_status_ws_task_cancel_exception",
                    user_id=str(user.id),
                    error=str(exc),
                )
    finally:
        if upstream is not None:
            try:
                await upstream.close()
            except Exception as exc:  # noqa: BLE001
                logger.debug("ci_status_ws_upstream_close_failed", error=str(exc))
        if websocket.client_state == WebSocketState.CONNECTED:
            try:
                await websocket.close()
            except Exception as exc:  # noqa: BLE001
                logger.debug("ci_status_ws_close_failed", error=str(exc))


# ---- Coord-Native Session Coordination — Phase 5 ------------------------
#
# Plan: `2026-05-22-coord-native-session-coordination`
# Phase 5. The dashboard `/sessions` panel reads from coord's
# `/sessions` REST + SSE surface (Phase 1 SHIPPED, LIVE at
# `coord.qontinui.io`).
#
# We proxy from the web backend so the browser gets:
#   1. Same-origin requests (no CORS to coord required).
#   2. Tenant scoping via the resolved operator → tenant_id (the
#      header-driven dependency below).
#   3. A future hook for RBAC + audit if Phase 5/7 grows teeth.
#
# Endpoints:
#   GET    /api/v1/operations/sessions[?scope=active|all&since=...]
#   GET    /api/v1/operations/sessions/{id}
#   GET    /api/v1/operations/sessions/{id}/events                 (SSE)
#   POST   /api/v1/operations/sessions/{id}/steal { reason, machine_id }
#   DELETE /api/v1/operations/sessions/{id}
#   GET    /api/v1/operations/tenants                              (list)
#   POST   /api/v1/operations/tenants { display_name }             (create)
#
# `GET /sessions/.../events` is an SSE proxy; the upstream coord stream
# is open until the browser disconnects. The proxy must NOT buffer —
# we use httpx streaming + StreamingResponse to keep the byte path
# tight.


# ---- The consolidated sessions list (D1) --------------------------------
#
# Plan `2026-08-26-sessions-console-consolidation.md` Phase 1, D1.
#
# ## The boundary this does NOT cross
#
# `2026-05-30-web-coord-schema-boundary-decoupling.md` Phase 2 removed
# every direct read of `coord.*` from this backend, and that decision
# stands: the join below is assembled in PYTHON over TWO coord HTTP reads
# (`GET /sessions` and `GET /coord/agent-sessions`), not in SQL over
# coord's schema. Web owns presentation and authz; coord owns its tables.
#
# The consequence is stated rather than hidden: this is an
# application-level join, so it is bounded by what each coord route
# returns (`/sessions` stops at coord's own `LIMIT 500`, and
# `/coord/agent-sessions` caps at 500 rows) and it cannot see a row
# either route filtered out. Everything below that cannot be
# established is reported as UNKNOWN (`row_class: null`), never as an
# answer, and each half of the response says which side of its cap it
# landed on (`lifecycle_half` / `agent_half` `bound`): an `agent_only`
# row is a set difference over the lifecycle rows coord SERVED, so it is
# established only while the lifecycle half is complete. A SQL join
# coord-side would be strictly better and is a coord-repo change; it is
# deliberately out of this phase's scope (Phases 1-4 are qontinui-web
# only).
#
# ## The three row classes (D1) and the fourth answer (D2)
#
# | `row_class`      | what it means |
# |------------------|---------------|
# | `linked`         | a `coord.sessions` row bridged to a `coord.agent_sessions` row |
# | `lifecycle_only` | a `coord.sessions` row with `claude_code_session_id IS NULL` — no Claude session id exists, so no `agent_sessions` row CAN exist |
# | `agent_only`     | a `coord.agent_sessions` row no `coord.sessions` row bridges (`POST /agents/allocate` writes one and never the other) |
# | `null`           | **UNKNOWN** — the agent half did not answer, or it answered without the bridged row |
#
# `null` is the whole point of D2. A bridged session whose agent row is
# simply not in the (capped, filtered) agent payload has NOT been shown
# to have no agent row, and calling that `lifecycle_only` would be the
# `silent-empty-is-unknown` mistake with a discriminant attached — the
# same class of error `coord`'s own
# `crates/coord/tests/session_liveness_id_space.rs` exists to pin, where
# a join miss manufactured a confident `owner_live = Some(false)` and fed
# it to a reclaim engine armed in production.
#
# ## The non-unique bridge (trap 2 / trap 9)
#
# `coord.sessions.claude_code_session_id` carries only a **NON-unique
# partial index** (`coord_session_identity_01.py`), and `create_session`
# is `ON CONFLICT (id) DO NOTHING` keyed on `id` alone — so a session
# that re-registers produces a SECOND `coord.sessions` row sharing one
# `claude_code_session_id`. Coord's two shipped precedents are
# `worktree_observer.rs:1716` (`EXISTS`, because it projects nothing from
# the session side) and `session_worktrees.rs:710`
# (`ORDER BY started_at DESC, id DESC LIMIT 1`, because it does).
#
# This surface projects the agent half onto the row, so it takes the
# second: :func:`_bridge_owners` picks exactly ONE `coord.sessions` row
# per `claude_code_session_id` — the newest by `(started_at, id)` — and
# every OTHER row sharing that bridge is reported UNKNOWN rather than
# being handed a lineage that may belong to a different incarnation. The
# `id` tiebreak makes the pick total, so the result is deterministic as
# well as single-valued.
#
# Note the direction that CANNOT fan out and why it still matters:
# `coord.agent_sessions.id` is that table's PRIMARY KEY, so at most one
# agent row answers any one bridge value. The fan-out lives entirely on
# the `coord.sessions` side, which is the side this bounds.

#: The `?shape=` value that selects the consolidated projection.
#:
#: The DEFAULT (no `shape`) is coord's payload passed through byte-for-byte,
#: exactly as before. This is not a feature flag hiding incomplete work — both
#: arms are complete — it is a projection selector on a route with two live
#: consumers during a staged migration: `/sessions`' shipped fat-card list
#: (`SessionsList.tsx`) and the new console. Phase 1 deliberately keeps the old
#: pages reachable so the two can be compared on a live fleet; Phase 3 deletes
#: the old surface and with it this selector.
_SESSIONS_SHAPE_CONSOLIDATED = "consolidated"

#: `?status=` vocabulary. Deliberately coord's OWN agent-session lifecycle
#: words (`routes_phase3.rs::agent_session_status`) rather than a fourth
#: spelling, because `/admin/agent-sessions?status=` already speaks it and
#: the §3 redirect table maps `?live=` onto `?status=live`.
_SESSIONS_STATUS_VALUES = ("live", "stale", "closed")

#: `coord.sessions.state` values that each `?status=` word covers. `active`
#: is live; `stale` and `pending_resolution` are both "coord thinks this has
#: stopped talking"; `closed` is terminal.
_STATE_BY_STATUS: dict[str, frozenset[str]] = {
    "live": frozenset({"active"}),
    "stale": frozenset({"stale", "pending_resolution"}),
    "closed": frozenset({"closed"}),
}

#: Rows to ask `/coord/agent-sessions` for when assembling the join. Coord
#: clamps to its own `[1, 500]` ceiling (`AGENT_SESSIONS_LIST_MAX_LIMIT`), so
#: this is that ceiling spelled out rather than a number web invented. Above
#: it the join is INCOMPLETE, not wrong: a bridged row coord truncated off the
#: end lands in the UNKNOWN class, which is the whole reason that class exists.
_AGENT_SESSIONS_JOIN_LIMIT = 500

#: coord's own ceiling on `GET /sessions`, which the consolidated read cannot
#: lift: `list_sessions` in qontinui-coord `crates/coord/src/sessions.rs` ends
#: its statement `ORDER BY started_at DESC NULLS LAST LIMIT 500` — hardcoded,
#: and the route takes no `limit`, so web sends none. Spelled here only so the
#: lifecycle half can say when coord's answer REACHED it: 500 rows back are the
#: 500 most recently started sessions, and nothing in the payload says whether
#: older ones exist. It mirrors a number coord owns, so it moves when coord's
#: does — lowered there and not here, a full page would read as `complete`.
_COORD_SESSIONS_LIST_LIMIT = 500

#: Lifecycle-row fields the `?q=` needle is matched against.
#:
#: coord's `/sessions` route has no search parameter, so this half is filtered
#: here while the agent half is searched coord-side (full-text over
#: `label` / `derived_name` / `search_text`). The two are therefore not the
#: same search, and the difference is disclosed rather than smoothed over: a
#: `q` that matches an agent session's activity text will not match its
#: lifecycle twin's `intent.purpose` unless the words happen to coincide —
#: which is why :func:`list_coord_sessions` ALSO keeps every lifecycle row
#: whose bridge names an agent row coord's search returned.
#:
#: ``claude_code_session_id`` is here so a pasted commit ``Session-Id:``
#: trailer (the Claude Code session uuid, which the console strips to the bare
#: id client-side) finds the lifecycle half directly — plan
#: `2026-10-19-session-lookup-by-name-shows-claude-account-in-web` Phase 3.
#: Without it the uuid matches only ``coord.sessions.id``, which is a
#: DIFFERENT id space, so the lifecycle twin of the session the operator named
#: would be filtered out of its own search.
_SESSION_QUERY_FIELDS = (
    "id",
    "claude_code_session_id",
    "repo",
    "branch",
    "session_kind",
    "provider",
    "device_id",
)


def _session_matches_query(row: dict[str, Any], needle: str) -> bool:
    """Case-insensitive substring match over a lifecycle row's readable fields.

    ``needle`` is expected already lowercased and stripped by the caller.
    """
    for field in _SESSION_QUERY_FIELDS:
        value = row.get(field)
        if value and needle in str(value).lower():
            return True
    intent = row.get("intent")
    if isinstance(intent, dict):
        for value in intent.values():
            if isinstance(value, str) and needle in value.lower():
                return True
    return False


def _sort_key_newest_first(row: dict[str, Any]) -> tuple[str, str]:
    """`(started_at, id)` as sortable strings, newest LAST under `sorted()`.

    RFC3339 timestamps from coord sort correctly as strings (fixed-width,
    zero-padded, UTC `Z`). A missing `started_at` sorts oldest, which is the
    conservative pick: a row that never recorded a start must not win the
    bridge from one that did.
    """
    started = row.get("started_at") or ""
    return (str(started), str(row.get("id") or ""))


def _bridge_owners(lifecycle: list[dict[str, Any]]) -> dict[str, str]:
    """Map each `claude_code_session_id` to the ONE `coord.sessions.id` that
    owns it — the newest by `(started_at, id)`.

    This is the Python spelling of coord's
    `ORDER BY sess.started_at DESC, sess.id DESC LIMIT 1`
    (`session_worktrees.rs:710`). See the module block above for why the
    bound is mandatory rather than defensive.
    """
    owners: dict[str, dict[str, Any]] = {}
    for row in lifecycle:
        bridge = row.get("claude_code_session_id")
        if not bridge:
            continue
        key = str(bridge)
        current = owners.get(key)
        if current is None or _sort_key_newest_first(row) > _sort_key_newest_first(
            current
        ):
            owners[key] = row
    return {bridge: str(row.get("id") or "") for bridge, row in owners.items()}


def _consolidate_sessions(
    lifecycle: list[dict[str, Any]],
    agents: list[dict[str, Any]] | None,
    *,
    filtered_out_bridges: frozenset[str] = frozenset(),
) -> tuple[list[dict[str, Any]], int]:
    """Join the lifecycle half to the agent half and emit D1's row classes.

    Returns ``(rows, withheld_by_filter)``.

    ``agents is None`` means the agent read did NOT land. Every row then
    carries ``row_class: null`` — UNKNOWN — including the rows whose bridge
    column is null and which we could otherwise classify: with no agent
    payload there is also no ``agent_only`` half, so a list that silently
    dropped those rows while confidently classifying the rest would be
    describing a fleet it did not read. One failed read, one honest answer.

    ``filtered_out_bridges`` are the bridge values of lifecycle rows coord DID
    serve but the presentation filters (``device`` / ``status``) removed. An
    agent row bridged by one of them is the agent half of a session the
    caller's filter excluded, so it is dropped with its lifecycle twin rather
    than emitted as ``agent_only`` — which would assert "no ``coord.sessions``
    row bridges this", the opposite of what coord served.

    Dropped, but never SILENTLY: such a row is a session coord's own (agent
    half) filter matched while its lifecycle half did not — the two halves
    disagree on status or device — so it is counted in ``withheld_by_filter``
    and the console says "N matches hidden by this filter" rather than
    letting the session vanish from every narrowed tab with nothing to show
    for it.
    """
    if agents is None:
        return (
            [{**row, "row_class": None, "agent_session": None} for row in lifecycle],
            0,
        )

    agents_by_id: dict[str, dict[str, Any]] = {}
    for agent in agents:
        agent_id = agent.get("id")
        if agent_id:
            # `coord.agent_sessions.id` is the PRIMARY KEY, so this cannot
            # collide; the guard is against a malformed payload, not a fan-out.
            agents_by_id.setdefault(str(agent_id), agent)

    owners = _bridge_owners(lifecycle)
    consumed: set[str] = set()
    out: list[dict[str, Any]] = []
    withheld = 0

    for row in lifecycle:
        bridge = row.get("claude_code_session_id")
        if not bridge:
            # Structural, not observational: a `terminal_shell` / `workflow` /
            # `automation` / `debug` session has no Claude session id at all
            # (plan §2.2), so no `agent_sessions` row CAN exist for it. This is
            # the one absence this function is entitled to call an answer.
            out.append({**row, "row_class": "lifecycle_only", "agent_session": None})
            continue
        key = str(bridge)
        # Deliberately NOT named `agent`: the loops above and below bind that
        # name to a `dict[str, Any]` element, so reusing it here for a
        # `.get()` result — which is `dict[str, Any] | None` — is a real type
        # collision, not a lint nit (mypy [assignment]).
        agent_half = agents_by_id.get(key)
        if agent_half is None or owners.get(key) != str(row.get("id") or ""):
            # Either the agent half did not carry the bridged row (capped or
            # filtered out), or this is an OLDER `coord.sessions` row sharing
            # the bridge and the newest one owns it. Both are UNKNOWN: we have
            # not shown this row has no agent half, and we will not hand it one
            # that may belong to a different incarnation.
            out.append({**row, "row_class": None, "agent_session": None})
            continue
        consumed.add(key)
        out.append({**row, "row_class": "linked", "agent_session": agent_half})

    for agent in agents:
        agent_id = agent.get("id")
        if not agent_id or str(agent_id) in consumed:
            continue
        if str(agent_id) in owners:
            # Bridged by SOME lifecycle row, just not one that claimed it above
            # (the owner was filtered out of this response). Emitting it as
            # `agent_only` would assert an absence we did not observe.
            continue
        if str(agent_id) in filtered_out_bridges:
            # Its lifecycle twin was served and then removed by the caller's
            # `device` / `status` filter. Same reasoning — not `agent_only` —
            # but COUNTED, because coord's agent-side filter did match it.
            withheld += 1
            continue
        out.append(
            {
                # The lifecycle keys — `state`, `session_kind`, `intent`,
                # `started_at`, `last_heartbeat_at`, `closed_at`, `provider` —
                # are ABSENT, not null. There is no `coord.sessions` row, so
                # there is no value to report; a `null` here would read as
                # "coord wrote null", which is a different claim. The renderer
                # keys on `row_class` and prints `–`.
                "id": str(agent_id),
                "device_id": agent.get("device_id"),
                "row_class": "agent_only",
                "agent_session": agent,
            }
        )

    return out, withheld


def _half_bound(served: Any, limit: int) -> dict[str, Any]:
    """The bounded-read envelope for one half of the consolidated read, as the
    JSON it is served as — every key, ``null`` included, never
    ``exclude_none`` (:mod:`app.core.bounded_read`).

    ``served`` is the ``sessions`` value coord answered that half with, taken
    BEFORE any narrowing this route applies, and ``limit`` is that read's
    ceiling:

    * fewer rows than the ceiling — coord's ``LIMIT`` did not bind, so the half
      holds every row the read matched: ``complete``.
    * a full page — coord fetched no extra row, so whether more exist did not
      resolve: ``unknown``, with ``truncated`` / ``total`` null. Never ``true``
      (nothing beyond the page was seen) and never ``false`` (nothing proves
      the page is everything).
    * no list at all — nothing countable was served, so the bound did not
      resolve either: ``unknown`` over zero rows, never a ``complete`` empty.
    """
    if not isinstance(served, list):
        meta = bounded_read.unknown(0, limit)
    elif len(served) < limit:
        meta = bounded_read.complete(len(served), limit)
    else:
        meta = bounded_read.unknown(len(served), limit)
    return meta.model_dump(mode="json")


@router.get("/sessions")
async def list_coord_sessions(
    request: Request,
    scope: str | None = Query(
        default=None,
        description="`active` (default) | `all` — session-state filter, "
        "passthrough to coord. Orthogonal to `tenant_scope`. Ignored when "
        "`shape=consolidated`, which always reads `all` (see below).",
    ),
    tenant_scope: str | None = Query(
        default=None,
        description="`active` (default — caller's active tenant only) | "
        "`all` (union across every tenant the caller is a member of). "
        "Distinct axis from `scope`: this controls tenant breadth, "
        "`scope` controls session-state breadth.",
    ),
    since: str | None = Query(
        default=None,
        description="RFC 3339 timestamp; only rows updated at-or-after are returned.",
    ),
    shape: str | None = Query(
        default=None,
        description="Omitted (default) — coord's `/sessions` payload passed "
        "through unchanged. `consolidated` — the D1 join+union across "
        "coord's `sessions` and `agent_sessions` with a first-class "
        "`row_class` discriminant. See the block comment above.",
    ),
    device: UUID | None = Query(
        default=None,
        description="Restrict to sessions on this coord device. "
        "`shape=consolidated` only. Spelled `device` (not `device_id`) "
        "because `/environments/sessions?device=` already builds exactly this "
        "deep link and the Phase 3 redirect preserves it verbatim.",
    ),
    q: str | None = Query(
        default=None,
        description="Free-text filter. `shape=consolidated` only. The agent "
        "half is searched coord-side (full-text over label / derived_name / "
        "activity); the lifecycle half is matched here over the fields coord's "
        "`/sessions` route exposes (which carries no search parameter), "
        "including `claude_code_session_id` so a pasted `Session-Id:` uuid "
        "matches it. A lifecycle row whose bridge names an agent row coord's "
        "search returned is kept too, so matching either half finds the "
        "session.",
    ),
    status: Literal["live", "stale", "closed"] | None = Query(
        default=None,
        description="Lifecycle filter. `shape=consolidated` only. coord's own "
        "agent-session vocabulary, so `/admin/agent-sessions?status=` maps 1:1; "
        "`live` also covers coord's `sessions.state='active'`, `stale` covers "
        "`stale` + `pending_resolution`, `closed` covers `closed`.",
    ),
    # `get_tenant_id` captures the caller's Cognito bearer into the
    # request-scoped ContextVar so `_proxy_coord_get(..., tenant_id=...)`
    # forwards it — coord derives the home tenant from it on the
    # single-tenant path. The returned UUID is otherwise unused on the
    # wire here (the `scope=all` path computes its own `tenant_ids`).
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """List active (default) or all sessions across one or all tenants
    the caller belongs to.

    `scope` (session-state) and `tenant_scope` (tenant breadth) are
    independent axes — see plan
    `2026-05-28-cross-org-tenant-membership-and-session-filter-split.md`.

    Wire shape from coord (the default, `shape` omitted)::

        { "count": <int>, "scope": "<active|all>", "sessions": [SessionRow, ...] }

    Where ``SessionRow`` matches ``qontinui-coord/src/sessions.rs::SessionRow``.

    With ``shape=consolidated`` the envelope gains five fields and every
    row gains two (plan `2026-08-26-sessions-console-consolidation` D1)::

        { "count": <int>, "scope": "all", "shape": "consolidated",
          "sessions": [ { ...SessionRow,
                          "row_class": "linked"|"lifecycle_only"|"agent_only"|null,
                          "agent_session": {...}|null }, ... ],
          "row_class_counts": {"linked": n, "lifecycle_only": n,
                               "agent_only": n, "unknown": n},
          "withheld_by_filter": n,
          "lifecycle_half": {"read": "ok", "bound": BoundedReadMeta},
          "agent_half": {"read": "ok", "bound": BoundedReadMeta}
                        | {"read": "failed", "detail": "..."} }

    ``bound`` is the shared bounded-read envelope (``BoundedReadMeta``, every
    key always present, ``null`` a value) describing the coord READ behind
    that half — plan
    `2026-11-08-sessions-console-hides-its-columns-and-paints-a-green-empty-fleet-before-the-first-read`
    Phase 3. Both reads stop at 500 rows: the lifecycle half at coord's own
    ``LIMIT 500`` on ``/sessions`` (the most recently started sessions), the
    agent half at the 500 it asks ``/coord/agent-sessions`` for (the most
    recently seen). ``bound`` comes in three arms:

    * below its ceiling — ``bound_kind: "complete"`` with ``truncated:
      false``: the half holds every row the read matched;
    * a FULL half, ``shown >= limit`` — ``"unknown"`` with ``truncated`` and
      ``total`` null: more rows may exist, and nothing coord sent says
      whether they do, so a count over it is a floor;
    * a 200 whose body carries no ``sessions`` list — ``"unknown"`` over
      ``shown: 0``: nothing countable was served, so the half's SIZE is
      unknown. ``shown < limit`` is what tells it from a full half, and no
      count over it is a total or a floor — not even a floor of zero.

    ``shown`` counts the rows coord SERVED, before this route's own
    ``device`` / ``status`` / ``q`` narrowing, so it need not equal
    ``count``. A failed agent read carries no ``bound`` — there is no page to
    bound.

    ``agent_only`` is a set difference against the lifecycle rows coord
    served, so it is established only while ``lifecycle_half.bound.truncated``
    is ``false``. Beyond the ceiling it means "no ``coord.sessions`` row among
    the ones served" — one may exist past it — and the row keeps its real
    agent half either way.

    ``withheld_by_filter`` counts sessions the ``device`` / ``status`` filter
    hid although their agent half matched it — the two halves disagree (e.g.
    lifecycle ``active``, agent ``stale``). They are not rows of any class, so
    they sit beside ``row_class_counts`` rather than in it (its values still
    sum to ``count``).

    ``row_class: null`` is UNKNOWN and is load-bearing — see the block
    comment above :data:`_SESSIONS_SHAPE_CONSOLIDATED`.

    **Tenant scoping is coord's and is unchanged** (trap 7). Both reads
    forward the caller's bearer and coord scopes by device→tenant; the
    `device` / `q` / `status` filtering applied web-side below is a
    PRESENTATION narrowing of rows coord already authorised, never the
    security boundary. Removing it could only ever show the caller MORE of
    their own tenant's rows, never another tenant's.
    """
    consolidated = (shape or "").strip().lower() == _SESSIONS_SHAPE_CONSOLIDATED

    params: dict[str, Any] = {}
    if tenant_scope == "all":
        # Multi-tenant: coord's single-tenant `OperatorContext` cannot
        # reproduce the operator's full membership set, so we still
        # compute + send the explicit `tenant_ids`. The membership set is
        # sourced from coord's `/admin/coord/me` over the HTTP boundary
        # (cached per-request by `get_tenant_id`'s prior call). Coord
        # trusts the resolved set (see
        # `qontinui-coord/src/sessions.rs::get_list` —
        # `scope=all`/`tenant_ids` membership path preserved verbatim).
        identity = await get_coord_identity(request)
        tenant_ids = identity.tenant_ids()
        params["tenant_ids"] = ",".join(str(t) for t in tenant_ids)
    # Default + explicit `active` (single-tenant home): send NEITHER
    # param — coord derives the home tenant fail-closed from the
    # forwarded Cognito bearer's `OperatorContext`.
    if consolidated:
        # `all`, always, and not because the caller asked. The `agent_only`
        # class is a SET DIFFERENCE against the bridged ids, so it is only
        # sound over the complete lifecycle set: read `scope=active` and every
        # closed session's bridge disappears, promoting its perfectly-linked
        # agent row to a fabricated `agent_only`. The `status` filter below
        # then narrows the result, which is the same view the caller asked for
        # and a sound one.
        params["scope"] = "all"
    elif scope is not None:
        params["scope"] = scope
    if since is not None:
        params["since"] = since

    payload = await _proxy_coord_get(
        "/sessions", params=params or None, tenant_id=tenant_id
    )
    if not consolidated:
        return payload

    served_lifecycle = payload.get("sessions") if isinstance(payload, dict) else None
    lifecycle = [row for row in served_lifecycle or [] if isinstance(row, dict)]
    # Bounded on what coord SERVED, before the `device` / `status` / `q`
    # narrowing below: counted after it, a Live tab keeping 40 of a full 500
    # would read as a complete fleet of 40.
    lifecycle_half: dict[str, Any] = {
        "read": "ok",
        "bound": _half_bound(served_lifecycle, _COORD_SESSIONS_LIST_LIMIT),
    }

    # ---- the agent half -------------------------------------------------
    #
    # A failure here degrades to UNKNOWN rather than 502ing the whole list:
    # the lifecycle half IS an answer and the operator should see it. What it
    # must never do is degrade to "these rows have no agent session", which is
    # why `_consolidate_sessions` takes `None` (not `[]`) for a failed read.
    agent_params: dict[str, Any] = {"limit": _AGENT_SESSIONS_JOIN_LIMIT}
    if device is not None:
        agent_params["device_id"] = str(device)
    if q:
        agent_params["q"] = q
    if status is not None:
        agent_params["status"] = status
    agents: list[dict[str, Any]] | None
    agent_half: dict[str, Any]
    try:
        agent_payload = await _proxy_coord_get(
            "/coord/agent-sessions", params=agent_params, tenant_id=tenant_id
        )
        served_agents = (
            agent_payload.get("sessions") if isinstance(agent_payload, dict) else None
        )
        agents = [row for row in served_agents or [] if isinstance(row, dict)]
        agent_half = {
            "read": "ok",
            "bound": _half_bound(served_agents, _AGENT_SESSIONS_JOIN_LIMIT),
        }
    except HTTPException as exc:
        # `CoordTransportUnavailable` (a 502/504 web invented because coord was
        # never reached) and a status coord genuinely returned are both here,
        # and the detail names which — see that class's docstring.
        agents = None
        agent_half = {
            "read": "failed",
            "detail": f"{exc.status_code}: {exc.detail}",
        }
        logger.warning(
            "sessions_consolidated_agent_half_failed",
            status=exc.status_code,
            transport_failure=isinstance(exc, CoordTransportUnavailable),
        )

    # ---- presentation filters (NOT the security boundary — trap 7) ------
    served_bridges = {
        str(row["claude_code_session_id"])
        for row in lifecycle
        if row.get("claude_code_session_id")
    }
    if device is not None:
        lifecycle = [
            row for row in lifecycle if str(row.get("device_id") or "") == str(device)
        ]
    if status is not None:
        wanted = _STATE_BY_STATUS[status]
        lifecycle = [row for row in lifecycle if str(row.get("state") or "") in wanted]
    if q:
        needle = q.strip().lower()
        if needle:
            # Matching EITHER half finds the session. coord searched the agent
            # half (its names, and once the session-identity stamp lands, the
            # account-reporter's registry/tag names and the session uuid), and
            # those words are not on the lifecycle row — so a lifecycle row is
            # kept when its bridge names an agent row coord's search returned.
            # Dropping it instead would leave that agent row with no owner and
            # emit it as `agent_only`: a fabricated "no coord.sessions row".
            matched_agent_ids = {
                str(agent["id"]) for agent in agents or [] if agent.get("id")
            }
            lifecycle = [
                row
                for row in lifecycle
                if _session_matches_query(row, needle)
                or str(row.get("claude_code_session_id") or "") in matched_agent_ids
            ]
    kept_bridges = {
        str(row["claude_code_session_id"])
        for row in lifecycle
        if row.get("claude_code_session_id")
    }

    rows, withheld_by_filter = _consolidate_sessions(
        lifecycle,
        agents,
        filtered_out_bridges=frozenset(served_bridges - kept_bridges),
    )
    counts = {"linked": 0, "lifecycle_only": 0, "agent_only": 0, "unknown": 0}
    for row in rows:
        counts[row.get("row_class") or "unknown"] += 1
    return {
        "count": len(rows),
        "scope": "all",
        "shape": _SESSIONS_SHAPE_CONSOLIDATED,
        "sessions": rows,
        "row_class_counts": counts,
        "withheld_by_filter": withheld_by_filter,
        "lifecycle_half": lifecycle_half,
        "agent_half": agent_half,
    }


# ---- Per-device session census + operator session control ----------------
#
# Plan `2026-09-13-drained-runner-never-reaches-idle` Phase 8 (D9, D10). Both
# routes back the session wind-down on `/admin/coord/machine-maintenance` (plan
# `2026-09-28-machine-maintenance-pause-ci-and-drain-in-one-place`): pause a
# machine, watch its readiness, and wind down the sessions that keep it from
# being restartable.
#
# **Declared ABOVE ``/sessions/{session_id}`` on purpose.** FastAPI matches in
# declaration order, and ``fleet`` is a perfectly good path segment for a
# ``{session_id}`` parameter: declared below it, ``GET /sessions/fleet`` would
# reach the single-session route and come back as a 422 on a non-UUID id —
# a dead read with nothing failing at build time.
#
# The readiness half of that page is NOT a route here. It rides the existing
# ``GET /fleet/resource-samples?device_id=`` proxy, which passes coord's rows
# through untouched — the readiness fields coord adds to them reach the
# browser with no change on this side (plan D8: "extend that sample, do not
# add a table or a route").


@router.get("/sessions/fleet")
async def get_coord_sessions_fleet(
    device_id: UUID | None = Query(
        default=None,
        description="Restrict to one coord device. Applied in coord's SQL.",
    ),
    state: str | None = Query(
        default=None,
        description="Restrict to one coord session state (e.g. active, closed). Forwarded verbatim.",
    ),
    include_closed: bool | None = Query(
        default=None,
        description="Include closed sessions. Coord defaults to false.",
    ),
    limit: int | None = Query(
        default=None,
        description=(
            "Page size. Coord CLAMPS this and echoes the applied value as "
            "`limit`; deliberately not range-validated here."
        ),
    ),
    cursor: str | None = Query(
        default=None,
        description="An opaque `nextCursor` from a previous page of the same scope.",
    ),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Proxy coord's ``GET /coord/sessions/fleet`` (tenant-scoped).

    The body is coord's ``FleetSessionsResponse``, passed through untouched,
    and it is **camelCase** — ``sessionId``, ``claudeCodeSessionId``,
    ``sessionStatus``, ``startedAt``, ``nextCursor`` and the three
    ``…ColumnPresent`` capability flags. Plan D7 adds ``spawnOrigin``,
    ``continuationGateId`` and ``dispatchSource`` to each row in the same
    casing. No ``response_model`` is declared, so nothing here filters a
    field coord adds, and a coord predating D7 simply omits the three keys —
    which the page renders as an unknown origin, never as a default one.

    ``nextCursor != null`` is coord's statement that more rows match this
    scope than it served. The caller must say so rather than present the page
    as the device's whole census.

    A failure passes through with coord's status (``_proxy_coord_get`` raises
    on ≥400, and a transport failure is a 502/504). It is never degraded to an
    empty list here: "coord could not tell us" and "this device runs no
    sessions" call for opposite next steps.
    """
    params: dict[str, Any] = {}
    if device_id is not None:
        params["device_id"] = str(device_id)
    if state is not None:
        params["state"] = state
    if include_closed is not None:
        params["include_closed"] = include_closed
    if limit is not None:
        params["limit"] = limit
    if cursor is not None:
        params["cursor"] = cursor
    return await _proxy_coord_get(
        "/coord/sessions/fleet", params=params or None, tenant_id=tenant_id
    )


class SessionControlRequestBody(BaseModel):
    """Closed body for ``POST /operations/sessions/{session_id}/control``.

    Assembled into coord's wire body field by field rather than forwarded
    verbatim, for the same reason the drain body is: the operator's browser
    never gets to put a key on this write that the contract does not name.
    In particular there is no ``requested_by`` — coord stamps the author from
    its authenticated operator context, and an audit row with a
    client-asserted author is not an audit row.

    ``action`` is a closed vocabulary. ``finish_and_close`` declares the
    session finished and asks the runner to close it once it is idle (D4/D9 —
    the operator's click IS the declaration a runner never infers).
    ``stop_at_boundary`` asks a loop or steward session to stop at its next
    iteration boundary (D6). Anything else is a local 422 before coord is
    asked.
    """

    model_config = ConfigDict(extra="forbid")

    action: Literal["finish_and_close", "stop_at_boundary"]
    reason: str | None = Field(default=None, max_length=2000)

    @field_validator("reason")
    @classmethod
    def _blank_reason_is_no_reason(cls, v: str | None) -> str | None:
        """A whitespace-only reason is dropped rather than recorded.

        The reason is optional on this write, so a blank one is not a refusal
        — but it must not reach the audit row as ``"   "`` either, which
        reads as "the operator wrote something" when they did not.
        """
        if v is None:
            return None
        stripped = v.strip()
        return stripped or None


@router.post("/sessions/{session_id}/control")
async def post_coord_session_control(
    session_id: UUID,
    body: SessionControlRequestBody,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Ask the runner holding a session to finish-and-close it, or to stop it
    at its next iteration boundary.

    Proxies coord's ``POST /coord/sessions/{session_id}/control``. Coord
    records the request as a durable ``control_request`` session event and
    publishes it to the device, so a runner that is offline right now still
    receives it on its next catch-up read (plan D9). The runner acts only on
    a ``claude_code_session_id`` present in its OWN lifecycle store; nothing
    here, and nothing in coord, forces a process kill.

    Coord answers ``202`` with ``{event_id, session_id, device_id, action}``
    and that status is echoed verbatim — a bare JSON return would be wrapped
    as ``200`` and hide that the request was ACCEPTED, not carried out. A 2xx
    whose body is not JSON comes back as ``{}`` with coord's status, never as
    a 500.

    Refusals are typed and pass through with coord's status and body
    (``structured_errors=True``): ``404 session_not_found``,
    ``409 session_closed`` and a ``422`` for an action coord does not know.
    They mean different things — "no such session", "already over" and "this
    coord predates the action" — and the console tells them apart rather than
    rendering one "failed".

    Admin-gated here (``require_coord_tenant_admin``) as a UX and
    defence-in-depth layer; coord re-checks on its own.
    """
    wire: dict[str, Any] = {"action": body.action}
    if body.reason is not None:
        wire["reason"] = body.reason
    coord_body, status_code = await _proxy_coord_post(
        f"/coord/sessions/{session_id}/control",
        wire,
        tenant_id=tenant_id,
        return_status=True,
        structured_errors=True,
        # An accepted request whose body does not parse is still accepted.
        non_json_success_as_empty=True,
    )
    return JSONResponse(content=coord_body, status_code=status_code)


@router.get("/sessions/{session_id}")
async def get_coord_session(
    session_id: UUID,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Fetch a single session row by id (read-only).

    Coord's `GET /sessions/:id` is not separately exposed today; we
    derive the row from `GET /sessions?scope=all` (session-state
    breadth — NOT a multi-tenant `tenant_ids` set) and filter
    client-side. coord scopes to the caller's home tenant fail-closed
    from the forwarded Cognito bearer; we no longer send the
    web-computed `tenant_id` param. Cheap because the row set is small
    in pilot.
    """
    payload = await _proxy_coord_get(
        "/sessions",
        params={"scope": "all"},
        tenant_id=tenant_id,
    )
    sessions = payload.get("sessions", []) if isinstance(payload, dict) else []
    for row in sessions:
        if isinstance(row, dict) and str(row.get("id", "")) == str(session_id):
            return row
    raise HTTPException(status_code=404, detail="session not found")


@router.get("/sessions/{session_id}/output")
async def get_coord_session_output(
    session_id: UUID,
    tier: str | None = Query(
        default=None,
        description="`warm` (default) | `cold` — passthrough to coord.",
    ),
    stream: str | None = Query(
        default=None,
        description=(
            "`pty` (default) | `transcript` — output stream selector, "
            "passthrough to coord (plan "
            "`2026-07-09-runner-session-history-cloud-sync` Phase 2)."
        ),
    ),
    limit: int | None = Query(
        default=None,
        description="Max warm-tier chunks to return (warm tier only).",
    ),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Fetch a session's recorded output (Phase 8 read-only pane).

    Bridges to coord's
    ``GET /sessions/:id/output[?tier=warm|cold][&stream=pty|transcript][&limit=N]``.
    The response envelope is::

        {
          "session_id": "<uuid>",
          "tier": "warm" | "cold",
          "chunks": [ { "chunk_offset": <i64>, "payload_b64": "<base64>" }, ... ],
          "count": <int>
        }

    Each chunk's ``payload_b64`` decodes to raw PTY bytes (already redacted
    runner-side when the session opted into redaction). The dashboard fetches
    the ``warm`` tier for the xterm bootstrap window then live-tails the
    ``/sessions/:id/events`` SSE stream (``output_chunk`` frames carry the
    same ``chunk_offset`` + ``payload_b64`` shape), de-duping by
    ``chunk_offset``.

    Gated on coord serving the Phase 8 output endpoints (PR #130). Until
    those are deployed, coord returns an error for this path and the pane
    renders its empty / unavailable state.
    """
    params: dict[str, Any] = {}
    if tier is not None:
        params["tier"] = tier
    if stream is not None:
        params["stream"] = stream
    if limit is not None:
        params["limit"] = limit
    return await _proxy_coord_get(
        f"/sessions/{session_id}/output",
        params=params or None,
        tenant_id=tenant_id,
    )


@router.get("/sessions/{session_id}/events")
async def stream_coord_session_events(
    session_id: UUID,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Stream session events as Server-Sent Events.

    Bridges to coord's `GET /sessions/:id/events` (SSE). The upstream
    stream emits a replay of the last 100 events followed by a
    JetStream live-tail subscription for the same session.

    Tenant scoping: tenant_id is resolved server-side; coord ignores
    `X-Qontinui-Tenant-Id` on this route today (sessions endpoints
    are anonymous in pilot) but the header is forwarded for the
    Phase 6 hardening pass.
    """
    url = f"{settings.COORD_URL}/sessions/{session_id}/events"
    headers = _tenant_headers(tenant_id)

    async def _proxy() -> Any:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(None, connect=5.0),
        ) as client:
            async with client.stream("GET", url, headers=headers) as upstream:
                if upstream.status_code >= 400:
                    body = await upstream.aread()
                    raise upstream_http_exception(
                        upstream,
                        upstream="coord",
                        detail=body.decode("utf-8", "ignore"),
                    )
                async for chunk in upstream.aiter_raw():
                    yield chunk

    return StreamingResponse(
        _proxy(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("/sessions/{session_id}/restore-record")
async def get_coord_session_restore_record(
    session_id: UUID,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return the session's latest ``restore-record`` event (plus the
    latest ``handoff_request``), derived from coord's events read.

    Phase 4 of plan ``2026-07-09-runner-session-history-cloud-sync``:
    runners mirror each restore-registry record to coord as a
    ``coord.session_events`` row with ``event_kind='restore-record'`` and
    payload ``{provider, authoritative_session_id, cwd, launch_command,
    restore_tier, machine_id}``. The newest such event tells the dashboard
    how resumable the session is (``restore_tier``: ``full`` restores the
    conversation via the provider's authoritative id; ``terminal_only``
    restores terminal+cwd+command with a fresh conversation).

    Coord exposes session events ONLY as the SSE stream
    (``GET /sessions/:id/events`` — replay of the last 100 rows tagged
    ``event: replay``, then a JetStream live-tail tagged ``event: live``).
    There is no JSON events read to pass through, so this endpoint
    consumes just the replay phase of that stream and reduces it: it
    keeps the highest-``seq`` ``restore-record`` and ``handoff_request``
    rows, stopping at the first ``live`` frame or after a short idle gap
    (the replay is emitted in one eager burst at connect; coord's
    keep-alive ping cadence is 15s, well above the idle window).

    Honesty note: the replay window is coord's last 100 events. A session
    whose restore-record was pushed out of that window reads as "no
    restore-record" here — the same answer a resuming runner would get
    from the same surface.

    Response::

        {
          "session_id": "<uuid>",
          "restore_record":  <SessionEventRow | null>,
          "handoff_request": <SessionEventRow | null>
        }
    """
    url = f"{settings.COORD_URL}/sessions/{session_id}/events"
    headers = _tenant_headers(tenant_id)

    # Highest-seq row per event kind we care about.
    latest: dict[str, dict[str, Any]] = {}

    def _consider(row: Any) -> None:
        if not isinstance(row, dict):
            return
        kind = row.get("event_kind")
        if kind not in ("restore-record", "handoff_request"):
            return
        prev = latest.get(kind)
        seq = row.get("seq")
        prev_seq = prev.get("seq") if prev else None
        if (
            prev is None
            or not isinstance(prev_seq, int)
            or (isinstance(seq, int) and seq >= prev_seq)
        ):
            latest[kind] = row

    # Two-tier idle windows. The FIRST line can lag behind connect (coord
    # queries the replay rows before emitting anything), so it gets a
    # generous deadline; once lines are flowing, the replay burst is
    # back-to-back, so a short inter-line gap means the replay is over
    # (a live-tailing stream emits nothing until a new event or the 15s
    # keep-alive ping).
    first_line_timeout_s = 5.0
    idle_timeout_s = 1.0

    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(None, connect=5.0),
        ) as client:
            async with client.stream("GET", url, headers=headers) as upstream:
                if upstream.status_code >= 400:
                    body = await upstream.aread()
                    raise upstream_http_exception(
                        upstream,
                        upstream="coord",
                        detail=body.decode("utf-8", "ignore"),
                    )
                lines = upstream.aiter_lines()
                event_name = ""
                data_lines: list[str] = []
                received_any_line = False
                while True:
                    try:
                        line = await asyncio.wait_for(
                            anext(lines),
                            timeout=(
                                idle_timeout_s
                                if received_any_line
                                else first_line_timeout_s
                            ),
                        )
                    except (TimeoutError, StopAsyncIteration):
                        break
                    received_any_line = True
                    if line.startswith(":"):
                        continue  # SSE keep-alive comment
                    if line == "":
                        # Frame boundary — reduce the completed frame.
                        if event_name == "replay" and data_lines:
                            try:
                                _consider(json.loads("\n".join(data_lines)))
                            except ValueError:
                                pass
                        event_name = ""
                        data_lines = []
                        continue
                    if line.startswith("event:"):
                        event_name = line[6:].strip()
                        if event_name == "live":
                            # Replay frames always precede live frames —
                            # everything we need has been seen.
                            break
                    elif line.startswith("data:"):
                        data_lines.append(line[5:].removeprefix(" "))
    except httpx.ConnectError:
        raise _coord_unreachable()
    except httpx.TimeoutException:
        raise _coord_timeout(write=False)

    return {
        "session_id": str(session_id),
        "restore_record": latest.get("restore-record"),
        "handoff_request": latest.get("handoff_request"),
    }


@router.post("/sessions/{session_id}/steal")
async def steal_coord_session(
    session_id: UUID,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Steal a session's claim (Phase 6 wires the dashboard UI; the
    proxy lives here so the byte-paths are stable from Phase 5)."""
    return await _proxy_coord_post(
        f"/sessions/{session_id}/steal", body, tenant_id=tenant_id
    )


@router.delete("/sessions/{session_id}")
async def close_coord_session(
    session_id: UUID,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Close a session (DELETE → `state='closed'`, releases claim)."""
    return await _proxy_coord_delete(f"/sessions/{session_id}", tenant_id=tenant_id)


@router.post("/sessions/{session_id}/handoff")
async def handoff_coord_session(
    session_id: UUID,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Hand a session off to another machine ("Continue elsewhere").

    Plan ``2026-05-23-coord-native-sessions-phase-7-10.md`` §Phase 7.
    Proxies coord's ``POST /sessions/:id/handoff {target_device_id}``,
    which records a durable ``handoff_request`` event on the source
    session and publishes the JetStream handoff subject scoped to the
    target machine. The target runner's receiver loop materializes a
    child session (``parent_session_id = source``) and closes this one —
    a one-way move (no live mirror; that's Phase 8).

    Body: ``{ "target_device_id": "<uuid>" }``.
    """
    return await _proxy_coord_post(
        f"/sessions/{session_id}/handoff", body, tenant_id=tenant_id
    )


# Canonical claim kinds — mirrors ``qontinui-coord/src/claims.rs::ClaimKind``
# (the ``as_str`` snake-case forms). coord's ``GET /coord/claims/list``
# REQUIRES a ``kind`` query param and rejects a bare call with HTTP 400
# ("missing field kind"); it also has no ``machine_id`` filter — it lists
# every active holder of the given kind. So to surface "all locks held by
# one device across kinds" we fan out one list call per kind and filter the
# holders by ``machine_id`` here.
_CLAIM_KINDS: tuple[str, ...] = (
    "alembic_revision",
    "branch_name",
    "file_glob",
    "phase",
    "worktree",
    "ci_wait",
    "symbol",
    "session",
    "repo_branch",
    "main_merge",
)


@router.get("/sessions/{session_id}/claims")
async def get_session_claims(
    session_id: UUID,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return active claims held by the device owning this session.

    Resolves the session's ``device_id`` from the sessions list, then
    aggregates that device's active claims across every claim kind.

    coord's ``GET /coord/claims/list`` (``claims_admin_routes.rs``)
    REQUIRES a ``kind`` field (a bare call returns HTTP 400 "missing
    field kind") and exposes no ``machine_id`` filter — it lists all
    active holders of one kind. We therefore fan out one list call per
    kind in :data:`_CLAIM_KINDS` (concurrently), keep the holders whose
    ``machine_id`` matches this session's device, and normalize coord's
    ``ClaimHolder`` rows into the ``{claims, count}`` envelope the
    dashboard's "N files locked" badge + claim list consume
    (``frontend/src/components/sessions/types.ts::SessionClaimsResponse``).

    coord's per-holder shape is
    ``{kind, resource_key, machine_id, ttl_seconds, status_text?,
    blocked_on?}`` — no claim ``id`` / ``acquired_at`` / ``expires_at``.
    We synthesize a stable ``id`` (``<kind>:<resource_key>``), derive
    ``expires_at`` from ``ttl_seconds`` (now + ttl), and leave
    ``acquired_at`` as the observation time (best-effort — the list
    endpoint doesn't expose acquire time).
    """
    session = await _resolve_session_row(session_id, tenant_id)
    device_id = session.get("device_id")
    if not device_id:
        return {"claims": [], "count": 0}
    device_str = str(device_id)

    results = await asyncio.gather(
        *(
            _proxy_coord_get(
                "/coord/claims/list",
                params={"kind": kind},
                tenant_id=tenant_id,
            )
            for kind in _CLAIM_KINDS
        ),
        return_exceptions=True,
    )

    now = datetime.now(UTC)
    now_iso = now.isoformat()
    claims: list[dict[str, Any]] = []
    for kind, result in zip(_CLAIM_KINDS, results, strict=True):
        if isinstance(result, BaseException):
            # A single kind failing (e.g. coord transient error) must not
            # blank the whole badge — degrade to the kinds that answered.
            logger.warning(
                "session_claims_kind_fetch_failed",
                session_id=str(session_id),
                kind=kind,
                error=str(result),
            )
            continue
        holders = result.get("holders", []) if isinstance(result, dict) else []
        for holder in holders:
            if not isinstance(holder, dict):
                continue
            if str(holder.get("machine_id", "")) != device_str:
                continue
            resource_key = str(holder.get("resource_key", ""))
            ttl_seconds = holder.get("ttl_seconds")
            expires_at: str | None = None
            if isinstance(ttl_seconds, (int, float)) and ttl_seconds > 0:
                expires_at = (now + timedelta(seconds=ttl_seconds)).isoformat()
            metadata: dict[str, Any] = {}
            if holder.get("status_text") is not None:
                metadata["status_text"] = holder["status_text"]
            if holder.get("blocked_on") is not None:
                metadata["blocked_on"] = holder["blocked_on"]
            claims.append(
                {
                    "id": f"{kind}:{resource_key}",
                    "kind": kind,
                    "resource_key": resource_key,
                    "machine_id": device_str,
                    "acquired_at": now_iso,
                    "expires_at": expires_at,
                    "metadata": metadata,
                }
            )

    return {"claims": claims, "count": len(claims)}


@router.get("/sessions/{session_id}/agent-status")
async def get_session_agent_status(
    session_id: UUID,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return agent_status rows for the device owning this session.

    Resolves the session's ``device_id`` then proxies
    ``GET /coord/agent-status?device_id=<device_id>``. coord derives the
    tenant fail-closed from the forwarded Cognito bearer's
    ``OperatorContext``; we no longer send the web-computed ``tenant_id``
    param (the bearer is forwarded via ``tenant_id=``). The dashboard
    renders agent coordination state (status_text, blocked_on,
    intent_globs, correlation_topic) on the session detail view.
    """
    session = await _resolve_session_row(session_id, tenant_id)
    device_id = session.get("device_id")
    if not device_id:
        return {"agents": [], "count": 0}
    return await _proxy_coord_get(
        "/coord/agent-status",
        params={"device_id": str(device_id)},
        tenant_id=tenant_id,
    )


@router.get("/sessions/{session_id}/lineage")
async def get_session_lineage(
    session_id: UUID,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return the agent-session lineage (worktree/claim/build/merge timeline).

    Proxies coord ``GET /coord/agent-sessions/{session_id}/lineage`` and
    returns its ``{session_id, actions:[{kind, handle, occurred_at}]}``
    envelope verbatim — the same UNION ALL timeline the admin
    ``/admin/agent-sessions`` dashboard renders, folded into the
    per-session drill-down so ``/sessions`` is the canonical fleet view.

    Auth: user-authenticated via ``get_tenant_id`` (NOT admin); the
    operator's Cognito bearer is forwarded so coord derives the tenant
    fail-closed from its ``OperatorContext``.
    """
    return await _proxy_coord_get(
        f"/coord/agent-sessions/{session_id}/lineage",
        tenant_id=tenant_id,
    )


# ---------------------------------------------------------------------------
# Commit lineage — "which Claude Code session produced which commit"
#
# Proxies coord's `coord.commit_lineage`-backed read endpoints so the web
# dashboard's /commits page renders the same feed the dev-only supervisor
# Lineage tab showed. Coord's lineage reads are FleetPrincipal-gated; the
# operator's Cognito bearer is forwarded via ``tenant_id=`` (same pattern as
# ``get_session_lineage`` above) so coord authenticates the operator and
# scopes the query. The coord routes return enveloped bodies
# (``{rows,count,limit}`` / ``{commits,count,...}``); we forward them verbatim
# and let the frontend unwrap.
# ---------------------------------------------------------------------------


@router.get("/lineage/recent")
async def get_lineage_recent(
    limit: int = 100,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Newest commit-lineage rows (default 100, coord caps at 500).

    Proxies coord ``GET /coord/lineage/recent?limit=N`` and returns its
    ``{rows, count, limit}`` envelope verbatim.
    """
    return await _proxy_coord_get(
        "/coord/lineage/recent",
        params={"limit": limit},
        tenant_id=tenant_id,
    )


@router.get("/lineage/stats")
async def get_lineage_stats(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Aggregate commit-lineage census (totals + by_source + top_sessions).

    Proxies coord ``GET /coord/lineage/stats`` verbatim.
    """
    return await _proxy_coord_get(
        "/coord/lineage/stats",
        tenant_id=tenant_id,
    )


@router.get("/lineage/sessions/{session_id}/commits")
async def get_lineage_session_commits(
    session_id: UUID,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Every commit attributed to a single session.

    Proxies coord ``GET /coord/sessions/{session_id}/commits`` and returns
    its ``{session_id, commits, count}`` envelope verbatim — backs the
    /commits page's per-session drill-down drawer.
    """
    return await _proxy_coord_get(
        f"/coord/sessions/{session_id}/commits",
        tenant_id=tenant_id,
    )


async def _resolve_session_row(session_id: UUID, tenant_id: UUID) -> dict[str, Any]:
    """Look up a single session row from coord's session list.

    Reuses the same list-and-filter approach as ``get_coord_session``:
    coord scopes to the caller's home tenant fail-closed from the
    forwarded bearer, so we send no web-computed `tenant_id` param
    (only forward the bearer via ``tenant_id=``).
    """
    payload = await _proxy_coord_get(
        "/sessions",
        params={"scope": "all"},
        tenant_id=tenant_id,
    )
    sessions = payload.get("sessions", []) if isinstance(payload, dict) else []
    for row in sessions:
        if isinstance(row, dict) and str(row.get("id", "")) == str(session_id):
            return row
    raise HTTPException(status_code=404, detail="session not found")


@router.get("/tenants")
async def list_user_tenants(
    request: Request,
    current_user: UserModel = Depends(get_current_active_user_async),
) -> dict[str, Any]:
    """Return the tenants the current operator belongs to.

    Sourced from coord's ``GET /admin/coord/me`` over the HTTP boundary
    (no cross-schema read): an operator with rows in N tenants comes back
    with N entries; single-tenant operators come back with one. The
    ``active_tenant_id`` field is the operator's home tenant — the natural
    default for first-load selection; the frontend persists subsequent
    switches in localStorage (`tenant-context.tsx`).

    Coord returns ``tenants[]`` home-tenant-first (slug-asc otherwise);
    ``CoordIdentity.tenant_ids()`` re-confirms the home-first ordering so
    the first entry is the active default. A coord 403 for an unlinked
    operator propagates as ``tenant_not_resolved``.

    The per-tenant ``name`` is coord's ``display_name`` — the human-chosen
    "Project" name a user typed into ``POST /tenants``. It is optional on
    the ``/me`` wire (absent on a coord that predates it, and null for the
    SSO auto-provisioned tenants that only ever got a slug), so ``name``
    falls back to the slug. The dashboard tenant chip renders whichever
    it gets.

    Wire shape::

        { "tenants": [ { "id": "<uuid>", "slug": "<str>", "name": "<str>",
                         "roles": ["<role>", ...] } ],
          "active_tenant_id": "<uuid>" }
    """
    identity = await get_coord_identity(request)
    ordered_ids = identity.tenant_ids()
    if not ordered_ids:
        raise HTTPException(status_code=403, detail="tenant_not_resolved")

    by_id = {t.tenant_id: t for t in identity.tenants}
    tenants_out: list[dict[str, Any]] = []
    for tid in ordered_ids:
        member = by_id.get(tid)
        slug = member.slug if member is not None else ""
        display_name = member.display_name if member is not None else None
        tenants_out.append(
            {
                "id": str(tid),
                "slug": slug,
                # The typed "Project" name when coord has one for this
                # tenant; the slug otherwise (older coord, or an
                # SSO-auto-provisioned tenant that never got a name).
                "name": display_name or slug,
                # The caller's roles IN THIS tenant (coord's per-tenant
                # `tenants[].roles`, never a union across tenants). The UI
                # gates per-tenant controls on it — the Rename action
                # renders only where this contains exactly `admin`, which
                # is what coord's `is_tenant_admin` accepts.
                "roles": list(member.roles) if member is not None else [],
            }
        )
    return {
        "tenants": tenants_out,
        "active_tenant_id": str(ordered_ids[0]),
    }


class TenantCreateIn(BaseModel):
    """Body for ``POST /operations/tenants`` — the user-typed project name.

    Only the display name crosses the wire: coord derives the slug itself
    (``slugify_user_tenant_name``) and REJECTS a name that does not survive
    slugification rather than mangling it, so web must not pre-slugify or
    pre-sanitize here — doing so would silently change what the user typed
    and hide coord's ``invalid_name`` answer.

    The bounds below are a cheap client-side courtesy, not the security
    control: coord validates the name, enforces the reserved-slug denylist
    and the per-operator creation cap. They are deliberately WIDER than
    coord's 3..=63 *slug* bound, since a display name of "Joe's Café ☕"
    slugifies shorter than it reads.
    """

    display_name: str = Field(min_length=1, max_length=120)
    policies: Literal["current", "published"] | None = Field(
        default=None,
        description=(
            "What the project starts with: `current` copies the owner's "
            "policies as they are now and follows them, `published` is the "
            "published edition. Coord honours `current` only for an "
            "administrator of the project the policies come from, and reports "
            "what it did as `policies` in its answer. Absent means "
            "`published`."
        ),
    )


class OwnerPolicyCopyIn(BaseModel):
    """Body for ``POST /coord/prompt-document-owner-copy``."""

    preview_token: str = Field(
        min_length=1,
        max_length=128,
        description="The `preview_token` of the status the operator confirmed.",
    )


#: Coord's canonical slug shape (``slugify_user_tenant_name``'s output):
#: ``[a-z0-9-]``, starting and ending alphanumeric, no doubled hyphen. The
#: 3..=63 length bound rides ``Field`` below. Checked with Python ``re``
#: rather than ``Field(pattern=)`` because pydantic-core's Rust regex engine
#: has no lookahead.
_TENANT_SLUG_RE = re.compile(r"^[a-z0-9](?:[a-z0-9]|-(?!-))*[a-z0-9]$")


class TenantRenameIn(BaseModel):
    """Body for ``PATCH /operations/tenants/{tenant_id}`` — a partial rename.

    Both fields are optional and at least one must be present (a body with
    neither is a 422 here, before any coord round-trip; coord would answer
    ``400 empty_patch``). Only the fields the caller sent are forwarded, so a
    display-name-only rename never pays coord's slug validation.

    Unlike ``TenantCreateIn`` the slug IS supplied by the caller, and it is
    canonical-or-refused (plan ``2026-09-17-tenant-rename`` D4): these bounds
    mirror coord's so an obviously malformed slug costs no round-trip, but
    coord stays the authority — it also runs the reserved-name, historical,
    pinned and group-mapped checks nothing here can mirror.
    """

    display_name: str | None = Field(default=None, min_length=1, max_length=200)
    slug: str | None = Field(default=None, min_length=3, max_length=63)

    @field_validator("slug")
    @classmethod
    def _slug_is_canonical(cls, value: str | None) -> str | None:
        if value is not None and not _TENANT_SLUG_RE.fullmatch(value):
            raise ValueError(
                "slug must be lowercase letters, digits and single hyphens, "
                "starting and ending with a letter or digit"
            )
        return value

    @model_validator(mode="after")
    def _at_least_one_field(self) -> "TenantRenameIn":
        if self.display_name is None and self.slug is None:
            raise ValueError("empty_patch: send display_name, slug, or both")
        return self


@router.post("/tenants")
async def create_user_tenant(
    request: Request,
    body: TenantCreateIn,
    current_user: UserModel = Depends(get_current_active_user_async),
) -> Any:
    """Create a new tenant ("Project") owned by the calling operator.

    A thin authenticated proxy to coord's ``POST /coord/tenants`` (plan
    ``2026-08-25-self-service-tenant-project-creation`` Phase 1). Coord
    creates the tenant, seeds its ``tenant_policies`` row, and grants the
    caller ``admin`` in it — all in one transaction — then returns::

        { "tenant_id": "<uuid>", "slug": "<str>", "display_name": "<str>" }

    That body is forwarded VERBATIM rather than through a ``response_model``:
    coord's create is the transaction of record, so re-validating its answer
    web-side could only turn a tenant that WAS created into a 500 the caller
    reads as failure — and then retries into a ``409``.

    ``forward_bearer=True`` forwards the caller's Cognito bearer WITHOUT
    resolving a tenant: this call creates one, so there is nothing to
    resolve, and authorization is coord's (``require_sso`` +
    ``require_role("operator")``, the role floor — any authenticated
    operator). Web adds no auth logic of its own beyond requiring a
    logged-in user.

    Coord's 4xx answers propagate verbatim through ``_proxy_coord_post``
    (see its ``raise HTTPException(status_code=resp.status_code, ...)``),
    so the browser sees the real reason rather than a generic 500:

    - ``400 invalid_name`` — the name does not slugify to a usable slug,
      or hits the reserved-slug denylist;
    - ``409 slug_taken`` — the derived slug already exists. Deliberately a
      rejection, never a join: attaching a caller to a stranger's tenant on
      a name collision is the hijack vector coord's plain-INSERT closes;
    - ``429``/``403`` — the per-operator creation cap
      (``COORD_SELF_SERVICE_TENANT_CAP``).

    Runner pairing is NOT blocked for a self-service project, contrary to a
    note that used to sit here (and a paragraph in the create dialog; both
    deleted by plan
    ``2026-08-28-tenant-creation-followup-defects-from-the-preemptive-sweep``
    Phase 2). The new tenant is an ADDITIONAL membership rather than the
    creator's home, and ``mint_pair_code_endpoint`` does burn
    ``identity.home_tenant_id`` — but that identity is already re-scoped to
    the operator's SELECTED tenant: ``/api/v1/devices/pair-codes`` is in the
    frontend's ``ACTIVE_TENANT_URL_PREFIXES``, so the browser attaches
    ``X-Qontinui-Active-Tenant``; ``get_coord_identity`` forwards it to
    coord's ``/me``; coord re-scopes and returns the active tenant as
    ``home_tenant_id``. Switching to the new project mints codes for it.
    """
    # Captured INLINE, deliberately NOT as ``Depends(capture_caller_bearer)``.
    # ``capture_caller_bearer`` is a sync ``def``; FastAPI runs sync
    # dependencies in a threadpool with a COPIED context, so the
    # ``ContextVar.set()`` never propagates back to this coroutine — the
    # forwarded headers would carry no ``Authorization`` and coord would
    # answer ``401 missing operator Bearer token``. Measured against this
    # project's pinned fastapi/starlette/anyio. Every other call site does
    # the same (``get_tenant_id``, ``require_coord_tenant_admin``,
    # ``plan_library``, ``agent_registry``) — do not "tidy" it into a Depends.
    capture_caller_bearer(request)
    return await _proxy_coord_post(
        "/coord/tenants", body.model_dump(exclude_none=True), forward_bearer=True
    )


@router.get("/tenants/policy-source")
async def get_tenant_policy_source(
    request: Request,
    current_user: UserModel = Depends(get_current_active_user_async),
) -> Any:
    """May the caller's new project start with the owner's current policies?

    Asked by the "New project" dialog before it shows the switch (plan
    ``2026-12-29-a-new-project-starts-with-the-owners-current-policies``).
    Coord answers ``{eligible, source_name?, policy_count?}`` from the
    caller's own roles. Like the create itself it resolves no tenant: a caller
    with no project yet may ask.
    """
    # Inline for the reason ``create_user_tenant`` gives.
    capture_caller_bearer(request)
    return await _proxy_coord_get("/coord/tenants/policy-source", forward_bearer=True)


# ---- Repo management proxy (canonical-repos on coord) ----------------------


@router.get("/repos")
async def list_repos(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """List registered canonical repositories for the caller's tenant."""
    return await _proxy_coord_get("/coord/canonical-repos", tenant_id=tenant_id)


@router.post("/repos")
async def register_repo(
    body: dict[str, Any],
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Register a new canonical repository.

    Body: ``{"repo": "owner/name"}``.
    """
    return await _proxy_coord_post("/coord/canonical-repos", body, tenant_id=tenant_id)


@router.delete("/repos")
async def deregister_repo(
    repo: str = Query(..., description="Repository slug (owner/name)"),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Deregister a canonical repository."""
    return await _proxy_coord_delete(
        "/coord/canonical-repos",
        params={"repo": repo},
        tenant_id=tenant_id,
    )


# ---- Decision-engine next-step-settings proxy (§5.3 + §7) ---------------
#
# Plan ``2026-05-30-decision-engine-tenant-ui.md`` §5.3 + §7.
#
# Three endpoints exposing the coord "next-step-settings" façade so the
# cloud-control UI can render and mutate per-tenant autonomy levels without
# the browser hitting coord cross-origin.
#
# Auth posture:
#   GET  (per-tenant) — any authenticated user whose tenant resolves.
#                       Response carries ``can_edit: bool`` so the UI can
#                       gate the Save button without a separate authz call.
#   PUT  (per-tenant) — coord-tenant ADMIN only (``require_coord_tenant_admin``
#                       dependency).  NOT gated on cloud-control org ownership
#                       or ``is_superuser`` — the setting scopes to a coord
#                       tenant, and the authoritative RBAC is
#                       ``coord.operator_roles``.
#   GET  /fleet        — ``is_superuser`` staff view (``require_admin``).
#                       No tenant header — intentionally tenant-blind.


@router.get("/coord/next-step-settings")
async def get_next_step_settings(
    request: Request,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Per-tenant read of the decision-engine autonomy settings.

    Returns the coord payload (``master_enabled``, ``domains`` list with
    ``decision_domain``, ``label``, ``description``, ``autonomy_level``,
    ``default_autonomy_level``, ``mode``, ``resolved_from``,
    ``requires_master``, ``effective``) plus a synthesised ``can_edit``
    field so the UI can enable/disable the Save controls without a
    separate authz round-trip.
    """
    body = await _proxy_coord_get("/coord/next-step-settings", tenant_id=tenant_id)
    # Honesty signal: tell the UI whether save controls should be enabled.
    # Sourced from coord's `/admin/coord/me` `is_admin` (cached per-request
    # by `get_tenant_id`'s prior call) — UI gating only; coord remains the
    # authority on the PUT route.
    identity = await get_coord_identity(request)
    body["can_edit"] = identity.is_admin
    return body


@router.put("/coord/next-step-settings")
async def put_next_step_settings(
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Overwrite the tenant's per-domain autonomy levels.

    Requires coord-tenant ADMIN role (``require_coord_tenant_admin``).
    Body: ``{"domains": [{"decision_domain": "<str>",
    "autonomy_level": "always_escalate"|"guidance_only"|"auto_decide"}]}``.
    Returns the same shape as the GET (post-write view from coord).
    Body-supplied tenant is never trusted — the tenant is resolved from
    the caller's credential exclusively.
    """
    return await _proxy_coord_put(
        "/coord/next-step-settings", body, tenant_id=tenant_id
    )


@router.get("/coord/next-step-settings/fleet")
async def get_next_step_settings_fleet(
    request: Request,
    current_user: UserModel = Depends(require_admin),  # is_superuser staff view
) -> Any:
    """Fleet/staff read of autonomy settings across all tenants.

    No tenant scope is sent — coord returns the full multi-tenant view
    (``master_enabled``, ``tenants`` list with ``tenant_id``, ``slug``,
    ``autonomy_level``, ``effective``, ``updated_at``). Read-only;
    mutations stay per-tenant.

    Requires ``is_superuser`` (``require_admin``).

    fleet-auth P2/D6: the caller's Cognito bearer is forwarded so coord
    can authenticate the operator once it gates this route. This endpoint
    uses ``require_admin`` (not ``get_tenant_id``), so the bearer is
    captured here explicitly. ``_tenant_headers`` forwards only the
    bearer — never a tenant header — so the view stays tenant-blind. The
    ``tenant_id`` arg below is just the forwarding trigger; its value is
    never sent on the wire.
    """
    _caller_bearer.set(_extract_caller_token(request))
    _caller_active_tenant.set(request.headers.get(ACTIVE_TENANT_HEADER))
    return await _proxy_coord_get(
        "/coord/next-step-settings/fleet", tenant_id=current_user.id
    )


# ---- Fleet runtime policy proxy (generic domain toggle) ------------------
#
# Plan ``2026-08-10-plan-and-prompt-library-in-web`` Phase 5 (D4).
#
# ``coord.fleet_runtime_policy`` is a generic
# ``(tenant, domain, scope_band, scope_key) → level + master_enabled`` store.
# qontinui-web is already the **alembic author** of that table, so this proxy is
# deliberately a thin pass-through onto coord's own HTTP routes rather than a
# second, divergent notion of fleet policy living in web.
#
# Auth posture, mirroring coord's own:
#   GET — any authenticated user whose tenant resolves. Coord's GET accepts an
#         operator bearer or a device JWT; the response carries ``can_edit`` so
#         the UI can gate the write control without a second authz call.
#   PUT — coord-tenant ADMIN (``require_coord_tenant_admin``). Coord re-checks
#         with ``rbac::is_tenant_admin`` and 403s ``admin_required`` otherwise.
#
# Two wire facts about coord that this module exists to encode ONCE, so no
# caller has to rediscover them:
#
# 1. ``PutFleetPolicyRequest`` is ``#[serde(deny_unknown_fields)]``. An extra
#    JSON key is a **422**, not a silently-ignored field. The body is therefore
#    assembled HERE from a closed model — the browser never hands us a dict we
#    forward verbatim, because one stray key would 422 the whole write.
# 2. Coord's GET answers with the asked-for domain's ``effective_level`` /
#    ``master_enabled`` / ``resolved_scope`` — and ALSO with
#    ``controls`` / ``controls_available`` / ``current_version`` / ``drain`` /
#    ``drain_effective`` blocks, and the capacity-model dial resolved beside
#    them (``capacity_controls_available`` / ``capacity_model_available`` /
#    ``capacity_model``), all read from the UNRELATED ``fleet_resources``
#    controls row (coord's ``read_controls`` deliberately reads that row
#    "regardless of which domain the caller asked about"). Rendering those as
#    the asked-for domain's own values is a real misreport, so this proxy
#    strips them and NAMES what it stripped in ``keys_not_shown`` rather than
#    dropping them silently. ``keys_not_shown_source`` says whether they came
#    from the unrelated row or (for ``fleet_resources`` itself) from the
#    asked-for domain — dropping them is unconditional either way, because
#    ``FleetPolicyView`` has no field to carry them.

#: The one domain those control blocks actually belong to. Asking about it is
#: the only case where they are NOT another domain's data.
_FLEET_POLICY_CONTROLS_DOMAIN = "fleet_resources"

#: Keys coord's ``GET /coord/fleet-policy`` returns from the
#: ``fleet_resources`` controls row rather than from the requested domain.
_FLEET_POLICY_CONTROL_KEYS = (
    "controls",
    "controls_available",
    "current_version",
    "drain",
    "drain_effective",
    # The capacity-model dial (plan
    # 2026-11-05-one-free-resource-model-places-sessions-builds-and-ci D9).
    "capacity_controls_available",
    "capacity_model_available",
    "capacity_model",
)


class FleetPolicyRepoOverride(BaseModel):
    """One repo-band row that overrides the tenant band for its repo.

    Mirrors one entry of coord's ``repo_overrides``
    (``fleet_policy_repo_band::RepoOverride``). ``effective_level`` is what a
    reader of that repo resolves from the row: ``level``, or ``off`` when the
    row's ``master_enabled`` is false. ``level`` is opaque here, as it is on
    the write: a level this console does not recognise is the page's to name,
    never this proxy's to drop.
    """

    #: The row's ``scope_key`` as coord stored it (``owner/name`` for the
    #: domains keyed that way).
    repo: str
    level: str
    master_enabled: bool
    effective_level: str


class FleetPolicyView(BaseModel):
    """The requested domain's resolved policy — and ONLY that domain's.

    ``effective_level`` is what a device actually resolves, which is not the
    same as the level that was last written: coord folds ``master_enabled``
    in (a disabled master resolves ``off`` whatever ``level`` says), and a
    tenant with no row at all resolves the domain's declared no-row default
    with ``resolved_scope: "none"`` — ``off`` unless coord's
    ``domain_default_level`` declares another for that domain. That last case
    is why ``resolved_scope`` is surfaced: "set because nobody ever wrote a
    row" and "set because someone chose it" are different facts about the
    fleet and the operator is entitled to tell them apart.
    """

    domain: str
    effective_level: str
    master_enabled: bool
    #: ``"repo" | "tenant" | "system"``, or ``"none"`` when NO row matched.
    resolved_scope: str
    #: Whether the caller may write. Computed from the operator's roles **in
    #: the EFFECTIVE tenant**, exactly as ``require_coord_tenant_admin``
    #: computes them for the PUT — NOT from ``identity.is_admin``, which is a
    #: union across every tenant and would light the button for an operator
    #: the write is about to 403. UI gating only; coord re-checks.
    can_edit: bool
    #: Control blocks coord returned that this view does not carry. Named, not
    #: silently dropped — a reader who wonders where ``controls`` went gets an
    #: answer instead of a mystery. ALWAYS populated when coord sent them,
    #: including for ``fleet_resources`` (where they are that domain's own
    #: values but still not rendered here); ``keys_not_shown_source`` is what
    #: distinguishes the two cases.
    keys_not_shown: list[str] = Field(default_factory=list)
    #: ``"fleet_resources_row"`` — the blocks belong to a DIFFERENT domain's
    #: row and must never be read as this domain's. ``"this_domain"`` — the
    #: caller asked about ``fleet_resources`` itself, so they are its own.
    #: ``None`` when coord sent none.
    keys_not_shown_source: Literal["fleet_resources_row", "this_domain"] | None = None
    #: Every repo-band row of THIS domain that overrides the tenant band —
    #: coord's ``repo_overrides``, ordered by repo. An ``inherit`` row clears an
    #: override and is not listed. ``None`` is UNKNOWN, never "no overrides":
    #: coord sent no list (a coord predating it), or sent one this proxy could
    #: not read whole — a list missing one entry would claim to be complete
    #: while hiding an override that is in force.
    repo_overrides: list[FleetPolicyRepoOverride] | None = None
    #: Where a NO-ROW answer's level came from, as coord reports it:
    #: ``"deployment_profile"`` (a self-hosted coord's egress default) or
    #: ``"product"`` (the product's own per-domain default). ``None`` when a row
    #: decided (``resolved_scope`` is a real band) or when coord predates the
    #: field. Declared here because pydantic drops an undeclared key, and without
    #: it the console could never tell a deployment default from a product
    #: default (plan ``2026-10-10-spec-front-end-phase-9-generic-boundary``
    #: Phase 8).
    default_source: str | None = None


class FleetPolicyPut(BaseModel):
    """Closed body for the fleet-policy write.

    ``extra="forbid"`` is not decoration: coord's own struct is
    ``deny_unknown_fields``, so a stray key would come back as a 422 from
    coord with a Rust serde message. Rejecting it here turns that into a
    local, legible 422 and keeps the wire body exactly the shape coord
    accepts.

    Deliberately absent:

    * ``updated_by`` — coord stamps the author from its authenticated
      ``OperatorContext``. An audit trail with a client-asserted author is not
      an audit trail, and coord's wire shape has no such field to spoof.
    * ``controls`` — optional on coord's side, but ``#[serde(default)]`` on a
      NON-``Option`` field, so omitting it and sending ``{}`` are the SAME
      value to coord and sending ``null`` is a 422. It is omitted because this
      door has no business authoring control values — and because omission is
      indistinguishable from a default, ``fleet_resources`` is refused outright
      below rather than trusted to a comment.
    * ``tenant_id`` — resolved from the caller's credential, never the body.
    """

    model_config = ConfigDict(extra="forbid")

    domain: str = Field(..., min_length=1, max_length=128)
    #: Coord validates this against ``system|tenant|repo`` and 400s otherwise;
    #: pinning it here makes a typo a 422 before the round trip.
    scope_band: Literal["system", "tenant", "repo"] = "tenant"
    #: Required by coord ONLY for the ``repo`` band.
    scope_key: str | None = None
    #: Domain-specific vocabulary — ``off``/``record`` for ``plan_capture``.
    #: Opaque here on purpose: the store's whole design is that a new domain
    #: (and its levels) is data, not schema.
    level: str = Field(..., min_length=1, max_length=64)
    master_enabled: bool = True
    change_note: str | None = Field(None, max_length=2000)

    @field_validator("domain")
    @classmethod
    def _reject_the_controls_domain(cls, v: str) -> str:
        """Normalise the domain, then refuse ``fleet_resources`` outright.

        That row carries the §D1 control values (memory floors, CI job caps,
        retention) and the §D2 drain map. This body cannot express them —
        ``controls`` is omitted, which coord cannot distinguish from an
        explicit default — so a write here would silently reset a tenant's
        fleet-resource controls to defaults as a side effect of setting a
        level. A generic proxy must not hand callers that footgun; the
        controls have their own surface.

        The STRIPPED value is what is returned. Comparing ``v.strip()`` while
        forwarding the raw ``v`` meant ``"  plan_capture  "`` cleared the
        guard and then wrote a *distinct* coord row — the domain is a bare
        string key on coord's side, so the padded and unpadded forms are two
        different policies that render identically in the UI. Normalising
        here makes the guard and the write agree on what the domain is.
        """
        v = v.strip()
        if not v:
            raise ValueError("domain must not be blank")
        if v == _FLEET_POLICY_CONTROLS_DOMAIN:
            raise ValueError(
                f"domain '{_FLEET_POLICY_CONTROLS_DOMAIN}' is not writable "
                "through this proxy: its row carries control and drain values "
                "that this body cannot express, so the write would reset them "
                "to defaults. Use the fleet-resources surface instead."
            )
        return v

    @field_validator("scope_key")
    @classmethod
    def _blank_scope_key_is_none(cls, v: str | None) -> str | None:
        """Fold ``""`` onto ``None``.

        Coord's functional unique index is on ``COALESCE(scope_key, '')``, so
        the two spellings are the SAME row — but its ``repo``-band validation
        rejects both. Normalising here means a form that submits an empty
        string cannot accidentally write a row the read side then misses.
        """
        return v or None


class FleetPolicyWriteResult(BaseModel):
    """What the write did, and — separately — what devices now resolve.

    The two halves are kept apart deliberately. ``written_level`` is coord's
    echo of the write; ``effective`` is a SECOND, fresh read of the same
    domain. They can legitimately differ (a more specific scope band wins, or
    ``master_enabled`` is false), and the operator needs the resolved value,
    not the hopeful one.

    When the read-back itself fails, ``effective`` is ``None`` and
    ``readback_error`` says why. That is UNKNOWN — it is NOT "the write took
    effect"; assuming the written value is what devices resolve is exactly the
    assertion this field exists to refuse.
    """

    ok: bool
    domain: str
    written_level: str | None = None
    written_master_enabled: bool | None = None
    #: ``False`` means coord recorded the write WITHOUT a version snapshot
    #: (the pre-migration window). Never omitted — a caller that cannot tell a
    #: versioned write from an unversioned one will assume the former.
    versioned: bool | None = None
    version: int | None = None
    updated_by: str | None = None
    effective: FleetPolicyView | None = None
    readback_error: str | None = None


def _fleet_policy_repo_overrides(raw: Any) -> list[FleetPolicyRepoOverride] | None:
    """Coord's ``repo_overrides``, or ``None`` (UNKNOWN) unless it reads WHOLE.

    All or nothing: one malformed entry makes the whole list unknown. A list
    with that entry dropped would read as "these are every override", while an
    override the operator cannot see is still in force for its repo.
    """
    if not isinstance(raw, list):
        return None
    overrides: list[FleetPolicyRepoOverride] = []
    for entry in raw:
        if not isinstance(entry, dict):
            return None
        repo = entry.get("repo")
        level = entry.get("level")
        master = entry.get("master_enabled")
        effective = entry.get("effective_level")
        if not (
            isinstance(repo, str)
            and isinstance(level, str)
            and isinstance(master, bool)
            and isinstance(effective, str)
        ):
            return None
        overrides.append(
            FleetPolicyRepoOverride(
                repo=repo,
                level=level,
                master_enabled=master,
                effective_level=effective,
            )
        )
    return overrides


def _fleet_policy_view(payload: Any, *, domain: str, can_edit: bool) -> FleetPolicyView:
    """Project coord's GET body onto the requested domain's OWN fields."""
    body = payload if isinstance(payload, dict) else {}
    # Dropped unconditionally — this view has no field for them. What VARIES is
    # whose data they are, and that is reported rather than assumed.
    not_shown = [k for k in _FLEET_POLICY_CONTROL_KEYS if k in body]
    source: Literal["fleet_resources_row", "this_domain"] | None = None
    if not_shown:
        source = (
            "this_domain"
            if domain == _FLEET_POLICY_CONTROLS_DOMAIN
            else "fleet_resources_row"
        )
    level = body.get("effective_level")
    scope = body.get("resolved_scope")
    master = body.get("master_enabled")
    default_source = body.get("default_source")
    return FleetPolicyView(
        # Echo the domain we ASKED for, not the one coord echoed: they are the
        # same today, and pinning it means a future coord that echoes the
        # controls row's domain cannot mislabel this block.
        domain=domain,
        # A coord that answers without the field has told us nothing, and the
        # fail-safe reading of "nothing" for a capability toggle is `off` —
        # the same floor the runner's poller applies before its first poll.
        effective_level=level if isinstance(level, str) else "off",
        master_enabled=master if isinstance(master, bool) else False,
        resolved_scope=scope if isinstance(scope, str) else "none",
        can_edit=can_edit,
        keys_not_shown=not_shown,
        keys_not_shown_source=source,
        repo_overrides=_fleet_policy_repo_overrides(body.get("repo_overrides")),
        default_source=default_source if isinstance(default_source, str) else None,
    )


@router.get("/fleet-policy", response_model=FleetPolicyView)
async def get_fleet_policy(
    request: Request,
    domain: str = Query(..., min_length=1, description="Policy domain to read"),
    repo: str | None = Query(
        None,
        description="Resolve as this repo would (only affects repo-band rows).",
    ),
    tenant_id: UUID = Depends(get_tenant_id),
    current_user: UserModel = Depends(get_current_active_user_async),
) -> FleetPolicyView:
    """Read one fleet-policy domain's RESOLVED value for the caller's tenant.

    Returns what devices actually resolve, not the last thing written. See
    :class:`FleetPolicyView` for why ``resolved_scope`` matters and the module
    comment above for the ``fleet_resources`` blocks this strips.

    ``can_edit`` is computed with the SAME rule
    ``require_coord_tenant_admin`` applies to the PUT — the operator's roles in
    the EFFECTIVE tenant, plus the superuser bypass. Using
    ``identity.is_admin`` here (as some older proxies do) would be wrong in
    both directions: it is a union across every tenant, so an Administrator of
    tenant A who is a Developer of the active tenant B would get an enabled
    button and a 403, and a qontinui superuser who is not a coord tenant admin
    would get a disabled button for a write that would have succeeded.
    """
    params: dict[str, Any] = {"domain": domain}
    if repo:
        params["repo"] = repo
    payload = await _proxy_coord_get(
        "/coord/fleet-policy", params=params, tenant_id=tenant_id
    )
    identity = await get_coord_identity(request)
    active = request.headers.get(ACTIVE_TENANT_HEADER)
    can_edit = (
        "admin" in _effective_tenant_roles(identity, active)
        or current_user.is_superuser
    )
    return _fleet_policy_view(payload, domain=domain, can_edit=can_edit)


@router.put("/fleet-policy", response_model=FleetPolicyWriteResult)
async def put_fleet_policy(
    body: FleetPolicyPut,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> FleetPolicyWriteResult:
    """Write one fleet-policy domain, then READ BACK what devices resolve.

    Tenant-admin gated web-side; coord re-checks with ``rbac::is_tenant_admin``
    and answers 403 ``admin_required`` otherwise, which passes through
    verbatim.

    The read-back is a separate GET rather than a reuse of the PUT's own echo.
    A write that lands is not the same fact as a value that resolves — a
    more specific repo-band row, a false ``master_enabled``, or a stale replica
    all break the equivalence — and the operator asked what the fleet sees.
    """
    written = await _proxy_coord_put(
        "/coord/fleet-policy",
        body.model_dump(exclude_none=False),
        tenant_id=tenant_id,
    )
    echo = written if isinstance(written, dict) else {}

    # The read-back must ask coord the SAME question the write answered.
    # Coord's GET matches repo-band rows only when `?repo=` is supplied (its
    # query struct is `{domain, repo}` — there is no `scope_key` param), so
    # omitting it after a repo-band write would resolve a DIFFERENT question
    # and then report the answer as this write's confirmed effect.
    readback_params: dict[str, Any] = {"domain": body.domain}
    if body.scope_band == "repo" and body.scope_key:
        readback_params["repo"] = body.scope_key

    effective: FleetPolicyView | None = None
    readback_error: str | None = None
    try:
        payload = await _proxy_coord_get(
            "/coord/fleet-policy", params=readback_params, tenant_id=tenant_id
        )
        # The caller passed `require_coord_tenant_admin`, so `can_edit` is
        # settled without a third round trip to `/admin/coord/me`.
        effective = _fleet_policy_view(payload, domain=body.domain, can_edit=True)
    except HTTPException as exc:
        readback_error = f"read-back failed: coord returned {exc.status_code}"
    except Exception as exc:  # noqa: BLE001 — the WRITE succeeded; don't lose it
        readback_error = f"read-back failed: {exc}"

    if readback_error is not None:
        logger.warning(
            "fleet_policy.readback_failed",
            domain=body.domain,
            detail=readback_error,
        )

    version = echo.get("version")
    versioned = echo.get("versioned")
    updated_by = echo.get("updated_by")
    return FleetPolicyWriteResult(
        ok=bool(echo.get("ok", True)),
        domain=body.domain,
        # The level we WROTE — deliberately not coord's `effective_level` echo,
        # which is already the resolved value and belongs in `effective`.
        # Sourcing both halves from the same field would collapse the very
        # distinction this response exists to keep.
        written_level=body.level,
        written_master_enabled=body.master_enabled,
        versioned=versioned if isinstance(versioned, bool) else None,
        version=version if isinstance(version, int) else None,
        updated_by=updated_by if isinstance(updated_by, str) else None,
        effective=effective,
        readback_error=readback_error,
    )


# ---- Fleet capacity model (read + D9 dial) ---------------------------------
#
# Plan ``2026-11-05-one-free-resource-model-places-sessions-builds-and-ci``
# Phase 11: the Dev Ops page's Capacity panel.
#
# * ``GET /fleet/capacity`` passes coord's per-device capacity read through
#   verbatim. Coord serves it to operators on ``/coord/fleet/capacity/operator``
#   (its ``/coord/fleet/capacity`` twin is a device/agent ``require_jwt`` door
#   that refuses this proxy's Cognito bearer). Every UNKNOWN in it is a typed
#   ``{"state": "unknown", "reason": …}`` and stays one: nothing here reads,
#   floors or defaults a value.
# * ``GET`` / ``PUT /fleet/capacity-model`` read and write the D9 dial,
#   ``capacity_model_mode`` and ``capacity_model_off_consumers``. Both columns
#   live on the tenant's ``fleet_resources`` controls row, which the generic
#   ``PUT /fleet-policy`` above refuses because its body cannot express the
#   row's other controls. This door can be narrower than that: coord merges a
#   controls PUT field by field (``apply_policy_edit_tx``: an absent field
#   keeps its stored value), so a body naming ONLY the two dial fields leaves
#   the memory floors, CI caps, session bounds and drain map exactly as stored.

#: ``level`` / ``master_enabled`` of the controls row. The level/master axis is
#: meaningless for that domain; coord writes the same pair (``CONTROLS_LEVEL``)
#: when it creates the row.
_CONTROLS_ROW_LEVEL = "controls"

#: The dial's two modes (coord ``CapacityModelMode``; web ``capmodel_01``'s CHECK).
CapacityModelMode = Literal["off", "enforce"]


class CapacityModelDial(BaseModel):
    """The D9 dial as coord resolves it (``CapacityModelDial::view``).

    ``mode_source`` is ``"default"`` when the row stores NULL, which D9 reads
    as ``enforce``; ``"stored"`` otherwise. ``consumers`` is every consumer
    this coord build knows — the vocabulary the off list may name.
    """

    mode: CapacityModelMode
    mode_source: Literal["default", "stored"]
    off_consumers: list[str]
    ignored_off_consumers: list[str]
    permitted_consumers: list[str]
    consumers: list[str]


class CapacityModelView(BaseModel):
    """The dial, or why it is UNKNOWN.

    ``dial is None`` is UNKNOWN, never ``enforce``: D9 forbids resolving an
    unread dial to NULL's default. ``unknown_reason`` names which read failed
    to produce it.
    """

    dial: CapacityModelDial | None
    unknown_reason: str | None = None
    #: The tenant-admin rule ``require_coord_tenant_admin`` applies to the PUT.
    can_edit: bool


class CapacityModelPut(BaseModel):
    """Closed body for the dial write. ``extra="forbid"``: coord's PUT is
    ``deny_unknown_fields``, so a stray key is refused here, legibly."""

    model_config = ConfigDict(extra="forbid")

    mode: CapacityModelMode
    #: Coord refuses a name outside its consumer vocabulary, or a duplicate,
    #: with a typed 400 that passes through as structured ``detail``.
    off_consumers: list[str] = Field(..., max_length=64)
    change_note: str | None = Field(None, max_length=2000)


class CapacityModelWriteResult(BaseModel):
    """What the write did, and the dial as a SEPARATE read now resolves it.

    ``effective is None`` with ``readback_error`` set is UNKNOWN — the write
    may well have landed, and the written values are not what devices read
    until a read says so.
    """

    ok: bool
    version: int | None = None
    versioned: bool | None = None
    effective: CapacityModelView | None = None
    readback_error: str | None = None


def _capacity_model_view(payload: Any, *, can_edit: bool) -> CapacityModelView:
    """Project coord's ``GET /coord/fleet-policy?domain=fleet_resources`` onto
    the dial. A block coord did not send, or sent in a shape this proxy cannot
    read whole, is UNKNOWN with its reason — never a default."""
    body = payload if isinstance(payload, dict) else {}
    if body.get("controls_available") is False:
        reason = "coord cannot read the fleet-resource controls row"
    elif body.get("capacity_controls_available") is False:
        reason = "coord's controls read did not project the capacity-model columns"
    elif "capacity_model" not in body:
        reason = "this coord build serves no capacity-model dial"
    elif body.get("capacity_model") is None:
        reason = "coord read the row but could not resolve the dial (a stored mode outside the vocabulary)"
    else:
        try:
            dial = CapacityModelDial.model_validate(body["capacity_model"])
        except ValidationError as exc:
            return CapacityModelView(
                dial=None,
                unknown_reason=f"coord's capacity_model block did not parse: {exc.error_count()} error(s)",
                can_edit=can_edit,
            )
        return CapacityModelView(dial=dial, can_edit=can_edit)
    return CapacityModelView(dial=None, unknown_reason=reason, can_edit=can_edit)


@router.get("/fleet/capacity")
async def get_fleet_capacity(
    device_id: UUID | None = Query(None, description="Only this device"),
    tenant_id: UUID = Depends(get_tenant_id),
) -> JSONResponse:
    """Coord's per-device capacity read, status and body verbatim."""
    params = {"device_id": str(device_id)} if device_id is not None else None
    return await _proxy_coord_passthrough(
        "GET",
        "/coord/fleet/capacity/operator",
        tenant_id=tenant_id,
        params=params,
    )


@router.get("/fleet/capacity-model", response_model=CapacityModelView)
async def get_fleet_capacity_model(
    request: Request,
    tenant_id: UUID = Depends(get_tenant_id),
    current_user: UserModel = Depends(get_current_active_user_async),
) -> CapacityModelView:
    """The D9 dial as coord resolves it, plus whether the caller may edit it
    (the same effective-tenant rule :func:`get_fleet_policy` uses)."""
    payload = await _proxy_coord_get(
        "/coord/fleet-policy",
        params={"domain": _FLEET_POLICY_CONTROLS_DOMAIN},
        tenant_id=tenant_id,
    )
    identity = await get_coord_identity(request)
    active = request.headers.get(ACTIVE_TENANT_HEADER)
    can_edit = (
        "admin" in _effective_tenant_roles(identity, active)
        or current_user.is_superuser
    )
    return _capacity_model_view(payload, can_edit=can_edit)


@router.put("/fleet/capacity-model", response_model=CapacityModelWriteResult)
async def put_fleet_capacity_model(
    body: CapacityModelPut,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> CapacityModelWriteResult:
    """Write the D9 dial, then READ BACK what coord resolves.

    Tenant-admin gated here; coord re-checks with ``rbac::is_tenant_admin``.
    Coord's typed vocabulary refusal (``invalid_capacity_model_mode``,
    ``unknown_capacity_model_consumer``, ``duplicate_capacity_model_consumer``)
    reaches the browser as a structured ``detail``.
    """
    written = await _proxy_coord_put(
        "/coord/fleet-policy",
        {
            "domain": _FLEET_POLICY_CONTROLS_DOMAIN,
            "scope_band": "tenant",
            "scope_key": None,
            "level": _CONTROLS_ROW_LEVEL,
            "master_enabled": True,
            "controls": {
                "capacity_model_mode": body.mode,
                "capacity_model_off_consumers": body.off_consumers,
            },
            "change_note": body.change_note
            or "Dev Ops capacity panel: capacity-model dial",
        },
        tenant_id=tenant_id,
        structured_errors=True,
    )
    echo = written if isinstance(written, dict) else {}

    effective: CapacityModelView | None = None
    readback_error: str | None = None
    try:
        payload = await _proxy_coord_get(
            "/coord/fleet-policy",
            params={"domain": _FLEET_POLICY_CONTROLS_DOMAIN},
            tenant_id=tenant_id,
        )
        effective = _capacity_model_view(payload, can_edit=True)
    except HTTPException as exc:
        readback_error = f"read-back failed: coord returned {exc.status_code}"
    except Exception as exc:  # noqa: BLE001 — the WRITE succeeded; don't lose it
        readback_error = f"read-back failed: {exc}"
    if readback_error is not None:
        logger.warning("capacity_model.readback_failed", detail=readback_error)

    version = echo.get("version")
    versioned = echo.get("versioned")
    return CapacityModelWriteResult(
        ok=bool(echo.get("ok", True)),
        version=version if isinstance(version, int) else None,
        versioned=versioned if isinstance(versioned, bool) else None,
        effective=effective,
        readback_error=readback_error,
    )


# ---- GitHub-hosted CI read proxy -----------------------------------------
#
# Plan ``2026-10-04-github-hosted-ci-is-a-per-tenant-dev-ops-setting`` Phase 3
# (D7). Proxies coord's ``GET /coord/ci-hosting/effective`` — the tenant
# default plus one entry per repo the tenant owns, each with its RESOLVED
# ``github_hosted_ci`` level and the band it came from. Writes do NOT get a
# route here: they reuse ``PUT /fleet-policy`` above with
# ``domain="github_hosted_ci"`` (``scope_band`` ``tenant`` | ``repo``, repo key
# ``owner/name``, ``level: "inherit"`` clearing a repo override).
#
# The one property this projection holds: **``level: null`` is UNKNOWN and
# stays null.** Coord's typed read returns ``Unknown(reason)`` rather than
# collapsing to a level, because this domain has two opposite "safe" sides
# (``off`` is safe for spend, ``on`` is safe for a tenant with no self-hosted
# runners — plan D5). So unlike :func:`_fleet_policy_view`, which floors a
# missing level to ``off``, nothing here is floored: a malformed or missing
# level reads ``None`` with an ``unknown_reason`` naming why.
#
# An older coord without the route answers 404, which passes through as a 404
# so the panel can say "this coord build does not serve the hosted-CI read
# yet" — never a value.

#: The two levels coord resolves this domain to. Anything else is UNKNOWN.
_HOSTED_CI_LEVELS = ("on", "off")

#: Coord's 404 code for a ``?repo=`` the caller's tenant does not own.
_CI_HOSTING_REPO_NOT_IN_TENANT = "repo_not_in_tenant"


class CiHostingReading(BaseModel):
    """One resolved ``github_hosted_ci`` reading. ``level is None`` ⇒ UNKNOWN."""

    level: Literal["on", "off"] | None
    #: ``"none" | "repo" | "tenant" | "system"`` — the band that answered.
    #: ``"none"`` means no row matched and the domain default (``on``) applies.
    resolved_scope: str
    #: Set when ``level`` is ``None``: a read failure,
    #: ``repo_not_in_tenant`` for a ``?repo=`` this tenant does not own, or
    #: ``malformed_level`` when coord answered with a level this proxy does not
    #: recognise.
    unknown_reason: str | None = None


class CiHostingRepoReading(CiHostingReading):
    #: ``owner/name`` — the repo-band ``scope_key`` spelling.
    repo: str
    #: Whether coord's hosted-job detector polls this repo. ``None`` when
    #: coord does not report it (an older build) — never read as ``False``.
    watched: bool | None = None


class CiHostingView(BaseModel):
    domain: str = "github_hosted_ci"
    tenant_default: CiHostingReading
    repos: list[CiHostingRepoReading] = Field(default_factory=list)
    #: Set when coord could not LIST the tenant's repos (or sent no list): the
    #: empty ``repos`` is then UNKNOWN, never "this tenant has no repos".
    repos_unknown_reason: str | None = None
    #: Same effective-tenant rule as ``GET /fleet-policy``'s ``can_edit``.
    can_edit: bool


def _ci_hosting_reading(raw: Any) -> dict[str, Any]:
    body = raw if isinstance(raw, dict) else {}
    level = body.get("level")
    scope = body.get("resolved_scope")
    reason = body.get("unknown_reason")
    reason = reason if isinstance(reason, str) and reason else None
    if level is not None and level not in _HOSTED_CI_LEVELS:
        # Coord said something this build cannot read as on/off. That is
        # ignorance, not a value — render it as UNKNOWN and say why.
        reason = reason or f"malformed_level:{level}"
        level = None
    elif level is None and reason is None:
        reason = "no_level_reported" if isinstance(raw, dict) else "missing"
    return {
        "level": level,
        "resolved_scope": scope if isinstance(scope, str) else "none",
        "unknown_reason": reason,
    }


def _ci_hosting_view(payload: Any, *, can_edit: bool) -> CiHostingView:
    body = payload if isinstance(payload, dict) else {}
    repos_raw = body.get("repos")
    repos: list[CiHostingRepoReading] = []
    if isinstance(repos_raw, list):
        for entry in repos_raw:
            if not isinstance(entry, dict):
                continue
            repo = entry.get("repo")
            if not isinstance(repo, str) or not repo:
                continue
            watched = entry.get("watched")
            repos.append(
                CiHostingRepoReading(
                    repo=repo,
                    watched=watched if isinstance(watched, bool) else None,
                    **_ci_hosting_reading(entry),
                )
            )
    raw_reason = body.get("repos_unknown_reason")
    repos_unknown_reason = (
        raw_reason if isinstance(raw_reason, str) and raw_reason else None
    )
    if repos_unknown_reason is None and not isinstance(repos_raw, list):
        # No list at all is not an empty list.
        repos_unknown_reason = "no_repos_reported"
    return CiHostingView(
        tenant_default=CiHostingReading(
            **_ci_hosting_reading(body.get("tenant_default"))
        ),
        repos=repos,
        repos_unknown_reason=repos_unknown_reason,
        can_edit=can_edit,
    )


@router.get("/ci-hosting", response_model=CiHostingView)
async def get_ci_hosting(
    request: Request,
    repo: str | None = Query(
        None,
        description="Resolve only this repo (owner/name).",
    ),
    tenant_id: UUID = Depends(get_tenant_id),
    current_user: UserModel = Depends(get_current_active_user_async),
) -> CiHostingView:
    """Read the tenant's resolved GitHub-hosted CI setting, per repo.

    ``can_edit`` follows :func:`get_fleet_policy` exactly — the operator's
    roles in the EFFECTIVE tenant plus the superuser bypass — because the
    writes this panel makes go through ``PUT /fleet-policy``, which is gated on
    ``require_coord_tenant_admin``.
    """
    params: dict[str, Any] = {}
    if repo:
        params["repo"] = repo
    try:
        payload = await _proxy_coord_get(
            "/coord/ci-hosting/effective", params=params or None, tenant_id=tenant_id
        )
    except HTTPException as exc:
        # Coord scopes `?repo=` to the caller's own tenant and answers 404
        # `repo_not_in_tenant` for a repo it does not own. That is a typed
        # UNKNOWN for THAT repo, not "this coord has no such route" — which
        # is the other 404, and still passes through.
        if not (
            repo
            and exc.status_code == 404
            and _CI_HOSTING_REPO_NOT_IN_TENANT in str(exc.detail)
        ):
            raise
        payload = {
            "tenant_default": {
                "level": None,
                "resolved_scope": "none",
                "unknown_reason": "not_read",
            },
            "repos": [
                {
                    "repo": repo,
                    "level": None,
                    "resolved_scope": "none",
                    "unknown_reason": _CI_HOSTING_REPO_NOT_IN_TENANT,
                }
            ],
        }
    identity = await get_coord_identity(request)
    active = request.headers.get(ACTIVE_TENANT_HEADER)
    can_edit = (
        "admin" in _effective_tenant_roles(identity, active)
        or current_user.is_superuser
    )
    return _ci_hosting_view(payload, can_edit=can_edit)


# ---- Secrets broker device (fleet-policy column) ---------------------------
#
# Plan ``2026-10-20-secrets-broker-agents-act-on-secrets-never-see-them``
# Phase 3. The tenant's designated secrets-broker device lives in the typed,
# versioned column ``coord.fleet_runtime_policy.secrets_broker_device_id``
# (alembic ``secrets_broker_01``), on the TENANT-band row of the
# ``secrets_broker`` domain. coord admits a broker report on
# ``POST /coord/secrets-broker/events`` only from a device JWT whose
# ``device_id`` equals it, so setting it is an authorization decision and an
# operator action.
#
# This is a dedicated door onto a dedicated coord route, rather than a field on
# the generic ``PUT /fleet-policy`` above, because the value is a DEVICE, not a
# level: it is proven bound to the tenant before it is written (below), and the
# write must touch NOTHING but the device column. The generic PUT writes a whole
# row (level, master_enabled, controls), and any door that re-sends a level it
# read first is a read-then-overwrite race and, worse, freezes the system band
# into a copy on the tenant row. So this door never reads, sends or preserves a
# level.
#
# Coord wire contract this encodes (the qontinui-coord half of Phase 3):
#
# * ``PUT /coord/fleet-policy/secrets-broker-device`` with exactly
#   ``{"device_id": <uuid | null>}`` (``null`` clears). coord re-checks the
#   device's tenant binding and writes ONLY the ``secrets_broker_device_id``
#   column of the tenant-band ``secrets_broker`` row. It never touches
#   ``level`` or ``master_enabled``. When no tenant row exists it creates one
#   whose level does not govern, so the system band (or the domain's no-row
#   default) still does. The schema has no NULL level (``level`` and
#   ``master_enabled`` are NOT NULL), so "inherit" is spelled the way the store
#   already spells it for the repo band: ``level = 'inherit'``, which coord's
#   resolver must then also skip at the tenant band. It answers 503
#   ``column_not_present`` while ``secrets_broker_01`` has not reached its
#   database.
# * ``GET /coord/fleet-policy?domain=secrets_broker`` answers, beside the usual
#   resolved fields, ``secrets_broker_device_id``: the TENANT-band row's value
#   (a UUID string) or ``null``. A coord whose answer carries NO such key
#   predates the column's reader: UNKNOWN, never "no broker".
#
# Until that coord route is deployed, coord answers this door 404 or 405. That
# is surfaced as 502 ``coord_secrets_broker_device_route_missing``, never as
# written.

#: The fleet-policy domain whose tenant-band row carries the broker device.
SECRETS_BROKER_DOMAIN = "secrets_broker"
#: coord's device-only write route (writes the device column and nothing else).
_SECRETS_BROKER_DEVICE_ROUTE = "/coord/fleet-policy/secrets-broker-device"
#: The key coord's fleet-policy GET carries the device under.
_SECRETS_BROKER_DEVICE_KEY = "secrets_broker_device_id"


class SecretsBrokerDeviceView(BaseModel):
    """The tenant's designated secrets-broker device, as coord resolves it."""

    #: The designated device, or ``None`` when none is designated, in which
    #: case coord refuses every broker report for this tenant. Meaningful only
    #: when ``reported`` is true.
    device_id: UUID | None = None
    #: ``False`` when coord's answer carried no ``secrets_broker_device_id`` key
    #: at all (a coord predating the column's reader) or carried one this proxy
    #: could not parse. That is UNKNOWN, never "no broker designated".
    reported: bool
    #: The ``secrets_broker`` domain's resolved level (``off`` under a disabled
    #: master), and the band it came from (``"none"`` when no row exists).
    effective_level: str
    master_enabled: bool
    resolved_scope: str
    #: Whether the caller may write: the SAME effective-tenant rule
    #: ``require_coord_tenant_admin`` applies to the PUT. UI gating only;
    #: coord re-checks with ``rbac::is_tenant_admin``.
    can_edit: bool


class SecretsBrokerDevicePut(BaseModel):
    """Closed body for the broker-device write.

    ``device_id: null`` clears the designation (every broker report is then
    refused). The field is REQUIRED, so an empty body is a 422 rather than a
    silent clear.
    """

    model_config = ConfigDict(extra="forbid")

    device_id: UUID | None


class SecretsBrokerDeviceWriteResult(BaseModel):
    """What was written, and, separately, what coord now resolves.

    ``effective`` is ``None`` with ``readback_error`` set when the write landed
    but the re-read failed. That is UNKNOWN, not "applied".
    """

    ok: bool
    written_device_id: UUID | None
    versioned: bool | None = None
    version: int | None = None
    updated_by: str | None = None
    effective: SecretsBrokerDeviceView | None = None
    readback_error: str | None = None


def _secrets_broker_device_view(
    payload: Any, *, can_edit: bool
) -> SecretsBrokerDeviceView:
    """Project coord's ``secrets_broker`` fleet-policy body onto the device view."""
    body = payload if isinstance(payload, dict) else {}
    view = _fleet_policy_view(body, domain=SECRETS_BROKER_DOMAIN, can_edit=can_edit)
    reported = _SECRETS_BROKER_DEVICE_KEY in body
    device_id: UUID | None = None
    raw = body.get(_SECRETS_BROKER_DEVICE_KEY)
    if raw is not None:
        try:
            device_id = UUID(str(raw))
        except (TypeError, ValueError):
            # An unparseable device is not "none designated": it is UNKNOWN.
            reported = False
    return SecretsBrokerDeviceView(
        device_id=device_id,
        reported=reported,
        effective_level=view.effective_level,
        master_enabled=view.master_enabled,
        resolved_scope=view.resolved_scope,
        can_edit=can_edit,
    )


def _secrets_broker_refusal(status_code: int, code: str, message: str) -> HTTPException:
    return HTTPException(
        status_code=status_code,
        detail={"error": code, "code": code, "message": message},
    )


async def _require_device_bound_to_tenant(device_id: UUID, tenant_id: UUID) -> None:
    """Refuse unless coord PROVES ``device_id`` is bound to ``tenant_id``.

    Reads coord's single-device ``GET /coord/devices/:id/state`` on the
    operator's bearer (coord's ``FleetPrincipal`` accepts it). That read
    HYDRATES ``tenant_ids`` from ``coord.tenant_devices``, and its tri-state is
    the point: ``null`` is "coord could not read the binding set" (UNKNOWN), so
    the write is refused rather than trusted. Designating a broker is an
    authorization, and an unproven one fails closed. ``[]`` and a list without
    this tenant are a proven "not bound".
    """
    try:
        row = await _proxy_coord_get(
            f"/coord/devices/{device_id}/state", tenant_id=tenant_id
        )
    except HTTPException as exc:
        if exc.status_code == 404:
            raise _secrets_broker_refusal(
                422,
                "device_not_found",
                "Coord knows no device with this id.",
            ) from exc
        raise
    body = row if isinstance(row, dict) else {}
    if str(body.get("device_id")) != str(device_id):
        raise _secrets_broker_refusal(
            502,
            "coord_device_state_malformed",
            "Coord answered for a different device.",
        )
    bindings = body.get("tenant_ids")
    if not isinstance(bindings, list):
        raise _secrets_broker_refusal(
            503,
            "device_binding_unknown",
            "Coord could not say which tenants this device is bound to, so the "
            "designation was not written. Retry once coord answers.",
        )
    if str(tenant_id) not in {str(t) for t in bindings}:
        raise _secrets_broker_refusal(
            422,
            "device_not_in_tenant",
            "This device is not bound to this tenant, so it cannot be its "
            "secrets broker.",
        )


@router.get("/secrets-broker/device", response_model=SecretsBrokerDeviceView)
async def get_secrets_broker_device(
    request: Request,
    tenant_id: UUID = Depends(get_tenant_id),
    current_user: UserModel = Depends(get_current_active_user_async),
) -> SecretsBrokerDeviceView:
    """Read the tenant's designated secrets-broker device.

    ``can_edit`` is the operator's admin role in the EFFECTIVE tenant (plus the
    superuser bypass), the same rule ``require_coord_tenant_admin`` applies to
    this door's PUT, which writes through coord's device-only
    ``PUT /coord/fleet-policy/secrets-broker-device`` (coord re-checks admin).
    ``GET /fleet-policy``'s docstring says why ``identity.is_admin`` would be
    wrong.
    """
    payload = await _proxy_coord_get(
        "/coord/fleet-policy",
        params={"domain": SECRETS_BROKER_DOMAIN},
        tenant_id=tenant_id,
    )
    identity = await get_coord_identity(request)
    active = request.headers.get(ACTIVE_TENANT_HEADER)
    can_edit = (
        "admin" in _effective_tenant_roles(identity, active)
        or current_user.is_superuser
    )
    return _secrets_broker_device_view(payload, can_edit=can_edit)


@router.put("/secrets-broker/device", response_model=SecretsBrokerDeviceWriteResult)
async def put_secrets_broker_device(
    body: SecretsBrokerDevicePut,
    tenant_id: UUID = Depends(require_coord_tenant_admin_target),
) -> SecretsBrokerDeviceWriteResult:
    """Designate (or clear) the tenant's secrets-broker device, then READ BACK.

    Tenant-admin gated web-side; coord re-checks admin and the device's tenant
    binding. The order is: prove the binding, write the device column alone,
    re-read. A failed proof writes nothing; nothing but the device is ever
    sent, so no level is read, carried or overwritten. A coord without the
    route (404/405) is an error, never "written". A failed re-read after a
    landed write is UNKNOWN (``readback_error``), not "applied".
    """
    if body.device_id is not None:
        await _require_device_bound_to_tenant(body.device_id, tenant_id)

    device = str(body.device_id) if body.device_id is not None else None
    try:
        written = await _proxy_coord_put(
            _SECRETS_BROKER_DEVICE_ROUTE,
            {"device_id": device},
            tenant_id=tenant_id,
            structured_errors=True,
        )
    except HTTPException as exc:
        if exc.status_code in (404, 405):
            raise _secrets_broker_refusal(
                502,
                "coord_secrets_broker_device_route_missing",
                "This coord does not serve the secrets-broker device route yet, "
                "so nothing was written.",
            ) from exc
        raise
    echo = written if isinstance(written, dict) else {}

    effective: SecretsBrokerDeviceView | None = None
    readback_error: str | None = None
    try:
        payload = await _proxy_coord_get(
            "/coord/fleet-policy",
            params={"domain": SECRETS_BROKER_DOMAIN},
            tenant_id=tenant_id,
        )
        effective = _secrets_broker_device_view(payload, can_edit=True)
    except HTTPException as exc:
        readback_error = f"read-back failed: coord returned {exc.status_code}"
    except Exception as exc:  # noqa: BLE001 — the WRITE succeeded; don't lose it
        readback_error = f"read-back failed: {exc}"

    if readback_error is not None:
        logger.warning("secrets_broker_device.readback_failed", detail=readback_error)

    version = echo.get("version")
    versioned = echo.get("versioned")
    updated_by = echo.get("updated_by")
    return SecretsBrokerDeviceWriteResult(
        ok=bool(echo.get("ok", True)),
        written_device_id=body.device_id,
        versioned=versioned if isinstance(versioned, bool) else None,
        version=version if isinstance(version, int) else None,
        updated_by=updated_by if isinstance(updated_by, str) else None,
        effective=effective,
        readback_error=readback_error,
    )


# ---- Tenant GitHub host proxy -------------------------------------------
#
# Plan ``2026-10-10-spec-front-end-phase-9-generic-boundary`` Phase 3 (parent
# ``2026-10-09-spec-front-end-of-the-software-factory`` Phase 9 item 4): the
# console's door onto coord's ``/coord/tenant/github-host``, which reads and
# writes the caller's tenant's row in ``coord.tenant_github_hosts`` (qontinui-web
# alembic ``coord_tenant_github_hosts_01``). No row means github.com.
#
# Coord authorizes on the operator bearer (``RequiredOperatorContext``) and
# re-checks tenant admin on the PUT; its typed refusals —
# ``invalid_github_host`` (400), ``admin_required`` (403),
# ``repos_registered_on_another_host`` (409, with the offending ``repos``) and
# ``schema_migration_pending`` (503) — pass through as structured ``detail``
# objects so the panel can name them.


class TenantGithubHostView(BaseModel):
    """The tenant's effective GitHub host, as coord resolves it.

    ``configured`` is ``None`` when coord's answer did not carry it — UNKNOWN,
    never "the github.com default". The bases are ``None`` on the same terms.
    """

    api_base: str | None
    web_base: str | None
    graphql_url: str | None
    configured: bool | None
    #: Same effective-tenant rule as ``GET /fleet-policy``'s ``can_edit``.
    can_edit: bool


class TenantGithubHostPut(BaseModel):
    """Body of ``PUT /tenant/github-host`` — coord's ``PutGithubHostRequest``.

    Coord validates the shape (https, a host, no credentials, query, fragment;
    ``web_base`` an origin) and that the host is public; the console does not
    pre-judge either, so coord's ``invalid_github_host`` detail is the one
    message the operator sees.

    ``extra="forbid"`` mirrors coord's ``deny_unknown_fields``: a misspelled key
    is a 422 here rather than silently dropped by ``model_dump()``.
    """

    model_config = ConfigDict(extra="forbid")

    api_base: str = Field(..., min_length=1)
    web_base: str = Field(..., min_length=1)


def _tenant_github_host_view(payload: Any, *, can_edit: bool) -> TenantGithubHostView:
    body = payload if isinstance(payload, dict) else {}

    def _text(key: str) -> str | None:
        value = body.get(key)
        return value if isinstance(value, str) and value else None

    configured = body.get("configured")
    return TenantGithubHostView(
        api_base=_text("api_base"),
        web_base=_text("web_base"),
        graphql_url=_text("graphql_url"),
        configured=configured if isinstance(configured, bool) else None,
        can_edit=can_edit,
    )


@router.get("/tenant/github-host", response_model=TenantGithubHostView)
async def get_tenant_github_host(
    request: Request,
    tenant_id: UUID = Depends(get_tenant_id),
    current_user: UserModel = Depends(get_current_active_user_async),
) -> TenantGithubHostView:
    """Read the tenant's effective GitHub host (github.com when unconfigured).

    ``can_edit`` follows :func:`get_fleet_policy` exactly — the operator's
    roles in the EFFECTIVE tenant plus the superuser bypass — because the
    writes go through ``require_coord_tenant_admin``.
    """
    payload = await _proxy_coord_get("/coord/tenant/github-host", tenant_id=tenant_id)
    identity = await get_coord_identity(request)
    active = request.headers.get(ACTIVE_TENANT_HEADER)
    can_edit = (
        "admin" in _effective_tenant_roles(identity, active)
        or current_user.is_superuser
    )
    return _tenant_github_host_view(payload, can_edit=can_edit)


@router.put("/tenant/github-host", response_model=TenantGithubHostView)
async def put_tenant_github_host(
    body: TenantGithubHostPut,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> TenantGithubHostView:
    """Set the tenant's GitHub host (GitHub Enterprise Server or GHE.com).

    Tenant-admin gated web-side; coord re-checks and answers the typed
    refusals listed above, which pass through as structured ``detail``.
    Coord's echo is the stored row, so it is returned rather than re-read.
    """
    written = await _proxy_coord_put(
        "/coord/tenant/github-host",
        body.model_dump(),
        tenant_id=tenant_id,
        structured_errors=True,
    )
    return _tenant_github_host_view(written, can_edit=True)


@router.delete("/tenant/github-host", response_model=TenantGithubHostView)
async def delete_tenant_github_host(
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> TenantGithubHostView:
    """Return the tenant to github.com. Idempotent.

    Coord refuses with ``repos_registered_on_another_host`` (409) while the
    tenant still has repos enrolled on the configured host.
    """
    reset = await _proxy_coord_delete(
        "/coord/tenant/github-host", tenant_id=tenant_id, structured_errors=True
    )
    return _tenant_github_host_view(reset, can_edit=True)


# ---- Unfinished sessions + auto-resume toggle proxy ---------------------
#
# Plan ``2026-10-06-closed-sessions-whose-work-is-unfinished-are-found-fleet-wide-and-resumed``
# Phase 7. The console's door onto coord's fleet-wide "closed but never
# finished" census (``GET /coord/sessions/unfinished``), its dismiss door
# (``POST /coord/sessions/unfinished/:claude_session_id/finish``), the existing
# respawn door (``POST /sessions/:id/respawn``) and the tenant's
# ``resume_unfinished_enabled`` flag.
#
# Paths are ``/unfinished-sessions...`` rather than ``/sessions/unfinished`` so
# they cannot be shadowed by ``GET /sessions/{session_id}`` (declared earlier,
# UUID-typed: ``unfinished`` would 422 there).
#
# Honesty rules this encodes once:
#
# 1. Coord answers ``{"state": "unknown", "sessions": null}`` when it cannot
#    read the census. That is passed through as UNKNOWN. A malformed answer is
#    ALSO unknown -- never coerced to an empty list ("nothing unfinished").
# 2. ``resume_unfinished_enabled`` is ``None`` unless coord reported a JSON
#    boolean. A coord that predates the flag therefore reads UNKNOWN, never ON.


class UnfinishedSessionsView(BaseModel):
    """Coord's unfinished-sessions census, normalised to a closed state set."""

    #: ``ok`` | ``unknown``. Anything else coord might say is ``unknown``.
    state: Literal["ok", "unknown"]
    #: Set when ``state == "unknown"`` (coord's own reason, or ours).
    reason: str | None = None
    detail: str | None = None
    #: ``None`` iff ``state == "unknown"`` -- never an empty list standing in
    #: for "could not read".
    sessions: list[dict[str, Any]] | None = None
    truncated: bool = False


def _unfinished_view(payload: Any) -> UnfinishedSessionsView:
    body = payload if isinstance(payload, dict) else None
    if body is None:
        return UnfinishedSessionsView(
            state="unknown", reason="malformed_response", sessions=None
        )
    sessions = body.get("sessions")
    if body.get("state") == "ok" and isinstance(sessions, list):
        return UnfinishedSessionsView(
            state="ok",
            sessions=[r for r in sessions if isinstance(r, dict)],
            truncated=body.get("truncated") is True,
        )
    reason = body.get("reason")
    detail = body.get("detail")
    return UnfinishedSessionsView(
        state="unknown",
        reason=reason if isinstance(reason, str) else "malformed_response",
        detail=detail if isinstance(detail, str) else None,
        sessions=None,
    )


@router.get("/unfinished-sessions", response_model=UnfinishedSessionsView)
async def get_unfinished_sessions(
    device_id: UUID | None = None,
    limit: int | None = Query(default=None, ge=1, le=500),
    tenant_id: UUID = Depends(get_tenant_id),
) -> UnfinishedSessionsView:
    """Closed sessions whose work was never declared finished, fleet-wide."""
    params: dict[str, Any] = {}
    if device_id is not None:
        params["device_id"] = str(device_id)
    if limit is not None:
        params["limit"] = limit
    payload = await _proxy_coord_get(
        "/coord/sessions/unfinished", params=params or None, tenant_id=tenant_id
    )
    return _unfinished_view(payload)


@router.post("/unfinished-sessions/{claude_session_id}/dismiss")
async def post_dismiss_unfinished_session(
    claude_session_id: UUID,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Dismiss an unfinished session: coord's finish door with reason
    ``dismissed``. Coord's typed refusals (404 no such session, 400) pass
    through verbatim."""
    return await _proxy_coord_post(
        f"/coord/sessions/unfinished/{claude_session_id}/finish",
        {"reason": "dismissed"},
        tenant_id=tenant_id,
        structured_errors=True,
    )


class UnfinishedResumeBody(BaseModel):
    """Where to resume. The row's own device and account label by default."""

    model_config = ConfigDict(extra="forbid")

    target_device_id: UUID
    account: str | None = Field(default=None, max_length=200)

    @field_validator("account")
    @classmethod
    def _blank_account_is_absent(cls, v: str | None) -> str | None:
        if v is None:
            return None
        stripped = v.strip()
        return stripped or None


@router.post("/unfinished-sessions/{coord_session_id}/resume")
async def post_resume_unfinished_session(
    coord_session_id: UUID,
    body: UnfinishedResumeBody,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Resume a closed session: coord's respawn door. Coord answers 202 with the
    recorded request, echoed verbatim; refusals (404, drained-device 409, 400
    bad account pin) pass through typed."""
    wire: dict[str, Any] = {"target_device_id": str(body.target_device_id)}
    if body.account is not None:
        wire["account"] = body.account
    coord_body, status_code = await _proxy_coord_post(
        f"/sessions/{coord_session_id}/respawn",
        wire,
        tenant_id=tenant_id,
        return_status=True,
        structured_errors=True,
        non_json_success_as_empty=True,
    )
    return JSONResponse(content=coord_body, status_code=status_code)


class TenantResumeUnfinishedView(BaseModel):
    """The tenant's automatic-resume consent, as coord resolves it."""

    #: ``None`` unless coord reported a boolean: UNKNOWN, never ON.
    resume_unfinished_enabled: bool | None
    can_edit: bool


class TenantResumeUnfinishedPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    resume_unfinished_enabled: bool


class TenantResumeUnfinishedWriteResult(BaseModel):
    written: bool
    effective: TenantResumeUnfinishedView | None = None
    readback_error: str | None = None


def _resume_unfinished_view(
    payload: Any, *, can_edit: bool
) -> TenantResumeUnfinishedView:
    body = payload if isinstance(payload, dict) else {}
    enabled = body.get("resume_unfinished_enabled")
    return TenantResumeUnfinishedView(
        resume_unfinished_enabled=enabled if isinstance(enabled, bool) else None,
        can_edit=can_edit,
    )


@router.get(
    "/tenant-policy/resume-unfinished", response_model=TenantResumeUnfinishedView
)
async def get_tenant_resume_unfinished(
    request: Request,
    home_tenant_id: UUID = Depends(get_tenant_id),
) -> TenantResumeUnfinishedView:
    """Read the tenant's automatic-resume flag, for the EFFECTIVE tenant (the
    switched-to tenant when the caller holds a role there, else the home
    tenant) -- the tenant coord's ``GET /tenant-policy`` is asked about."""
    identity = await get_coord_identity(request)
    active = request.headers.get(ACTIVE_TENANT_HEADER)
    effective = _effective_tenant_id(identity, active) or home_tenant_id
    payload = await _proxy_coord_get(
        "/tenant-policy",
        params={"tenant_id": str(effective)},
        tenant_id=effective,
    )
    can_edit = "admin" in _effective_tenant_roles(identity, active)
    return _resume_unfinished_view(payload, can_edit=can_edit)


@router.patch(
    "/tenant-policy/resume-unfinished",
    response_model=TenantResumeUnfinishedWriteResult,
)
async def patch_tenant_resume_unfinished(
    body: TenantResumeUnfinishedPatch,
    tenant_id: UUID = Depends(require_coord_tenant_admin_target),
) -> TenantResumeUnfinishedWriteResult:
    """Turn automatic resume on or off for the caller's effective tenant."""
    answer = await _proxy_coord_patch(
        "/tenant-policy", body.model_dump(), tenant_id=tenant_id
    )
    if isinstance(answer, dict) and isinstance(
        answer.get("resume_unfinished_enabled"), bool
    ):
        return TenantResumeUnfinishedWriteResult(
            written=True, effective=_resume_unfinished_view(answer, can_edit=True)
        )
    readback_error = "coord accepted the write but did not return the policy it re-read"
    logger.warning("tenant_policy.resume_readback_failed", detail=readback_error)
    return TenantResumeUnfinishedWriteResult(
        written=True, readback_error=readback_error
    )


# ---- Priority-sets + composition-rules CRUD proxy -----------------------
#
# Plan ``2026-05-15-priority-sets-write-path-and-implementation-set.md``
# Phase P2 — forward coord's priority-set / composition-rule CRUD through
# the web backend so the cloud-control tenant-settings UI can manage them
# without the browser hitting coord cross-origin.
#
# Auth posture: this is a tenant-admin settings surface, so EVERY route
# (reads and writes) is gated by ``require_coord_tenant_admin`` — coord's
# ``/admin/coord/me`` ``is_admin`` is the source of truth; the web-side
# gate keeps the surface from being silently opened. ``require_coord_tenant_admin``
# resolves the caller's home tenant AND captures the caller's bearer in the
# request-scoped ContextVar, so ``_proxy_coord_*`` forwards only the bearer
# (never a tenant header — coord derives the tenant from the bearer; Phase
# T2b semantics).
#
# Coord error bodies (403 ``admin_required``, 409 ``duplicate_set_name``,
# 404, ...) pass through verbatim via the ``_proxy_coord_*`` helpers, which
# mirror the upstream status + body rather than collapsing to a 500.


@router.get("/coord/priority-sets")
async def list_priority_sets(
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """List the tenant's priority sets. Tenant-admin only."""
    return await _proxy_coord_get("/coord/priority-sets", tenant_id=tenant_id)


@router.post("/coord/priority-sets")
async def create_priority_set(
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Create a priority set. Body forwarded verbatim. Tenant-admin only.

    Coord's 409 ``duplicate_set_name`` (and any other 4xx) passes through.
    """
    return await _proxy_coord_post("/coord/priority-sets", body, tenant_id=tenant_id)


@router.patch("/coord/priority-sets/{priority_set_id}")
async def update_priority_set(
    priority_set_id: str,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Update a priority set. Body forwarded verbatim. Tenant-admin only."""
    return await _proxy_coord_patch(
        f"/coord/priority-sets/{priority_set_id}", body, tenant_id=tenant_id
    )


@router.delete("/coord/priority-sets/{priority_set_id}")
async def delete_priority_set(
    priority_set_id: str,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Delete a priority set. Tenant-admin only."""
    return await _proxy_coord_delete(
        f"/coord/priority-sets/{priority_set_id}", tenant_id=tenant_id
    )


# Plan ``2026-06-13-unified-automation-rule-framework.md`` — Phase 5c.
# Forward coord's unified automation-rule (policy) CRUD through the web backend
# so the Admin Coord Console authoring UI manages tenant-scoped rules without
# the browser hitting coord cross-origin. Replaces the org-scoped #580
# auto-response store (deleted in Phase 5a). Coord owns the kind→storage
# mapping; the UI sends the typed ``kind`` and coord persists it.
#
# Auth posture is READ/WRITE split for policies and composition-rules: the GET
# (list) reads are gated by ``get_tenant_id`` (any authenticated tenant member,
# tenant-scoped) because coord's GET routes gate on tenant MEMBERSHIP only
# (their ``TenantId`` extractor), not the admin role — so the console read view
# is visible to developers. The POST/PATCH/DELETE writes stay on
# ``require_coord_tenant_admin`` (coord's ``/admin/coord/me`` ``is_admin`` is the
# source of truth; the web-side gate keeps the write surface from being silently
# opened). Both
# dependencies capture the caller's bearer so ``_proxy_coord_*`` forwards only
# the bearer (coord derives the tenant). Coord 4xx error bodies pass through
# verbatim via the ``_proxy_coord_*`` helpers.
#
# Coord re-checks admin on every write in this family, by mechanisms that
# DIFFER per route — worth naming, because this comment previously said only
# ``caller_is_admin``, which was true of one half and FALSE of the other:
#
# * ``/coord/composition-rules`` + ``/coord/priority-sets`` — an in-handler
#   ``caller_is_admin`` helper (coord ``src/policies/priority_sets_routes.rs``)
#   asking the TENANT-SCOPED question: is this operator admin *in the tenant the
#   write lands in* (``operator_id`` AND ``tenant_id`` AND ``role='admin'``).
# * ``/coord/policies`` — TWO layers, and both matter. OUTER: the
#   ``require_role("admin")`` layer on coord's ``operator_admin_writes``
#   sub-router, which rejects anonymous/device callers before any handler runs.
#   INNER: a per-handler tenant-scoped check, the same question the siblings
#   ask. The outer layer alone is NOT equivalent — it reads the operator's roles
#   UNION across every tenant they belong to, so an admin of tenant B who is a
#   plain member of their home tenant A would pass it while writing into A.
#
# Both are recent: coord#1327 (2026-08-03) added the outer layer, and its
# follow-up added the inner tenant-scoped one. Before #1327 the
# ``/coord/policies`` writes sat on coord's base router behind the ``TenantId``
# extractor alone — so the ``require_coord_tenant_admin`` gate BELOW was the
# ONLY admin enforcement anywhere in the path, and a non-admin tenant member
# calling coord's HTTP API directly bypassed it entirely.
#
# Two lessons the old wording encodes. First: do not describe a downstream
# control from memory of a sibling route. Second: "an admin gate is mounted" is
# not the same claim as "an admin gate scoped to THIS tenant is mounted" — the
# union-vs-tenant distinction is exactly what the first fix missed.
# ``/coord/policies`` authors the rules the runner edge matcher executes (a
# ``terminal_regex_match`` -> ``submit_prompt`` rule is typed into live agent
# terminals fleet-wide), so it is the worst possible place to be vague.


@router.get("/coord/policies")
async def list_coord_policies(
    kind: str | None = Query(default=None),
    repo: str | None = Query(default=None),
    enabled: bool | None = Query(default=None),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """List the tenant's automation policies (rules).

    Read-only, any authenticated tenant member (``get_tenant_id``, NOT
    ``require_coord_tenant_admin``): coord's ``GET /coord/policies`` gates on
    tenant MEMBERSHIP only (its ``TenantId`` extractor), not the admin role,
    and scopes the list to the caller's tenant — so the console's read view is
    visible to developers. Writes below stay admin-gated.

    ``kind`` / ``repo`` / ``enabled`` are coord's own ``ListPoliciesQuery``
    filters (coord ``policies/routes.rs::ListPoliciesQuery``), forwarded when
    PRESENT.

    For the two STRING filters that includes an empty string, which is a real
    filter to coord and not a synonym for "unfiltered" (``?repo=`` selects the
    degenerate empty-repo rows; ``?kind=`` earns coord's 400 for an unknown
    kind, which is a better answer than silently listing everything).
    ``enabled`` is the exception and is NOT reachable that way: it is a
    ``bool``, so FastAPI rejects ``?enabled=`` with a 422 before this function
    runs (measured — ``?repo=`` and ``?kind=`` reach the handler as ``""``;
    ``?enabled=`` does not reach it at all). Only ``?enabled=true`` /
    ``?enabled=false`` are expressible, which costs nothing: an empty
    ``enabled`` has no meaning to coord, whose own field is an
    ``Option<bool>``. Until this route
    accepted them no query string reached coord at all, so coord applied its ``enabled`` default of ``true`` on every call and
    a tenant's DISABLED rules were **not listable from the console** — the
    ``/admin/coord/automation-rules`` enable/disable switch could therefore
    write a row it could never read back, and the row was unrecoverable through
    the product.

    ``enabled`` is an EQUALITY filter server-side, not a "show everything"
    switch: coord's resolver binds it as ``AND enabled = $2`` against the
    tenant's own rules. ``enabled=false`` therefore lists the DISABLED rules
    only. A caller wanting both states issues both requests and unions them by
    ``policy_id`` — coord's system built-ins come back on BOTH arms (its
    system-band query hardcodes ``enabled = true``), so the union must dedupe.
    """
    params: dict[str, Any] = {}
    if kind is not None:
        params["kind"] = kind
    if repo is not None:
        params["repo"] = repo
    if enabled is not None:
        params["enabled"] = enabled
    return await _proxy_coord_get(
        "/coord/policies", tenant_id=tenant_id, params=params or None
    )


@router.post("/coord/policies")
async def create_coord_policy(
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Create an automation policy. Body forwarded verbatim. Tenant-admin only.

    The body carries the typed ``kind`` (e.g. ``terminal_auto_response``) plus
    ``condition``/``action`` sub-objects; coord maps the kind to storage and
    returns its 4xx (validation, duplicate) verbatim.
    """
    return await _proxy_coord_post("/coord/policies", body, tenant_id=tenant_id)


@router.patch("/coord/policies/{policy_id}")
async def update_coord_policy(
    policy_id: str,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Update an automation policy. Body forwarded verbatim. Tenant-admin only."""
    return await _proxy_coord_patch(
        f"/coord/policies/{policy_id}", body, tenant_id=tenant_id
    )


@router.delete("/coord/policies/{policy_id}")
async def delete_coord_policy(
    policy_id: str,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Delete an automation policy. Tenant-admin only."""
    return await _proxy_coord_delete(
        f"/coord/policies/{policy_id}", tenant_id=tenant_id
    )


@router.post("/coord/policies/{policy_id}/restore-default")
async def restore_coord_policy_default(
    policy_id: str,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Re-seed a policy rule's action/payload from its ``default_source`` code
    default (agent Q&A meta-answer). Tenant-admin only.

    Only rows carrying a ``default_source`` (e.g. the catch-all meta-answer rule
    stamped ``agent_meta_answer/v1``) can be restored; coord 4xx (no default,
    unknown rule) passes through. No request body — coord derives the default
    from the row's own ``default_source``.
    """
    return await _proxy_coord_post(
        f"/coord/policies/{policy_id}/restore-default", {}, tenant_id=tenant_id
    )


# Prompt documents (plan ``2026-07-17-session-autonomy-fabric.md`` Phase 9).
#
# Coord owns the ``coord.prompt_documents`` store — the generalization of the
# former ``coord.policy_documents`` (this proxy set replaces the
# ``/coord/policy-documents`` surface it superseded; those rows migrated in as
# ``kind='policy'``). ONE versioned store for every prompt-shaped document coord
# serves, addressed by ``(kind, name)`` over thirteen kinds in two families.
#
# BEHAVIOR — how a session must act: ``policy`` (the meta-answer's
# ``{{policy:<name>}}`` bodies), ``response_prompt`` (the agent Q&A meta-answer
# template), ``continuation_rules`` (the Stop-hook continuation umbrella
# prompt), ``agent_playbook`` (e.g. the merge-shepherd playbook),
# ``prompt_template`` (the runner terminal ``/prompt`` library),
# ``session_briefing`` (the briefing the runner appends to the system prompt of
# every session it hosts), and ``claude_settings`` (the fleet's Claude Code
# settings baseline a machine renders into its own ``.claude/settings.json``).
#
# INTENT — what the TENANT'S OWN product is for, added by plan
# ``2026-08-21-project-intent-documents-and-the-selection-loop``:
# ``product_intent``, ``initiative``, ``success_metric``, ``domain_spec``,
# ``audience_profile`` and ``decision_record``.
#
# The forwarders below are deliberately kind-GENERIC — every one takes
# ``kind: str`` with no enum or allowlist, so coord's own ``unknown kind`` 400 is
# the single authority on which kinds exist. Adding a kind therefore needs the
# alembic CHECK widening and coord's ``KINDS``, and nothing here; keep it that
# way rather than mirroring the list into a validator that would have to be
# re-deployed in lockstep.
#
# Every PATCH creates an immutable version snapshot coord-side and bumps
# ``current_version`` — edits never silently overwrite, and the versions routes
# below serve the history the admin editor renders.
#
# Auth posture: the same READ/WRITE split as ``/coord/policies`` above. GET reads
# gate on tenant MEMBERSHIP (``get_tenant_id``) so the console read view is
# visible to developers; PATCH/restore writes stay on
# ``require_coord_tenant_admin`` (coord re-checks admin on every write). Both
# dependencies capture the caller's bearer so ``_proxy_coord_*`` forwards only
# the bearer (coord derives the tenant). Coord 4xx error bodies — including its
# 400 ``unknown kind`` and the ``degraded`` 404 it returns while the store is not
# yet provisioned (D1 deploy-ordering window) — pass through verbatim via the
# ``_proxy_coord_*`` helpers rather than collapsing to a 500.
#
# Write attribution: ``updated_by`` is stamped SERVER-SIDE from the authenticated
# web session (never taken from the request body), so every version row is
# honestly tagged with the human who made the edit.


def _editor_identity(current_user: UserModel) -> str:
    """The ``updated_by`` tag stamped on a prompt-document edit.

    Sourced from the authenticated web session — the caller's email when set,
    else the stable user id. A client-supplied ``updated_by`` is always
    overwritten with this: the version history is an audit trail, so the editor
    tag must be the session's identity rather than anything the browser claims.
    """
    return current_user.email or f"user:{current_user.id}"


@router.get("/coord/prompt-documents")
async def list_prompt_documents(
    kind: str | None = None,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """List the tenant's prompt documents (no bodies), optionally filtered to a
    single ``kind``. Any authenticated tenant member.

    Coord's list route seeds the canonical documents on first touch, so a fresh
    tenant sees the full set immediately. An unknown ``kind`` is coord's 400.
    """
    params = {"kind": kind} if kind is not None else None
    return await _proxy_coord_get(
        "/coord/prompt-documents", params=params, tenant_id=tenant_id
    )


# ---------------------------------------------------------------------------
# Publish-all and the auto-publish status read
# ---------------------------------------------------------------------------
#
# Plan ``2026-09-19-policy-publish-all-and-auto-publish`` D1/D4.
#
# **These two are registered HERE, ahead of the ``{kind}/{name}`` routes, and
# that placement is load-bearing.** FastAPI matches in registration order, and
# both of these are literal paths that the parameterised siblings below would
# otherwise swallow whole:
#
# * ``POST /coord/prompt-documents/publish-all`` is one segment, so
#   :func:`create_prompt_document` (``POST /coord/prompt-documents/{kind}``)
#   would match it first with ``kind="publish-all"`` and try to create a
#   document;
# * ``GET /coord/prompt-documents/auto-publish/status`` is two segments, so
#   :func:`get_prompt_document` (``GET /coord/prompt-documents/{kind}/{name}``)
#   would match it first with ``kind="auto-publish"``, ``name="status"``.
#
# Either shadowing fails as a coord 400/404 rather than as a routing error, so
# it would read as "coord does not carry the route yet" — the one refusal this
# console's publish surface latches and hides the controls for. Registering
# them first is the only thing that prevents it.
#
# Neither route carries a dynamic path segment, so there is nothing to
# re-encode with ``quote(x, safe='')``: the ``(kind, name)`` pairs publish-all
# addresses travel in the JSON body, where escaping is the encoder's job.


@router.post("/coord/prompt-documents/publish-all")
async def publish_all_prompt_documents(
    body: dict[str, Any] | None = None,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Publish every changed document into the fleet channel in one call.
    Tenant-admin only.

    Plan ``2026-09-19-policy-publish-all-and-auto-publish`` D1. Only the SYSTEM
    tenant may publish; coord is the authority on that and answers
    ``not_system_tenant`` otherwise, which passes through — exactly as the
    single-document :func:`publish_prompt_document` proxy does, and for the same
    reason: nothing on the prompt-documents wire tells a browser whether the
    tenant it is looking at carries the system marker.

    Body: ``{release_note?, items?, dry_run?}``.

    * ``dry_run`` defaults to ``true`` SERVER-SIDE, which is the OPPOSITE of
      the single-document ``/publish`` default. It is forwarded only when the
      caller names it, so the safe default stays coord's rather than a second
      copy here that could drift the other way — and note that an explicit
      ``false`` IS forwarded: the guard below is ``is not None``, not a
      truthiness test, because ``dry_run: false`` is the whole armed run and a
      falsy-drop would turn every publication into a silent preview.
    * ``items`` is the armed run's list, ``[{kind, name, expected_version}]``.
      Each ``expected_version`` is the optimistic-lock guard, and it must be the
      version the DRY RUN returned: a document edited between the preview and
      the click then fails ``version_conflict`` instead of publishing a body
      nobody has seen. That is the same guarantee single-document publishing
      gives, applied per item.

    The allowlist is deliberate, and it is two levels deep — the same posture
    the ``/publish`` proxy takes with ``release_note``/``expected_version``.
    ``published_by`` is NOT forwarded and is never taken from the browser: coord
    stamps the publisher from its own authenticated ``OperatorContext``. A
    per-item allowlist is what stops a browser smuggling one in under an item,
    where a wholesale ``{**body}`` forward would carry it through unseen.
    """
    payload: dict[str, Any] = {}
    for field in ("release_note", "dry_run"):
        value = (body or {}).get(field)
        if value is not None:
            payload[field] = value

    raw_items = (body or {}).get("items")
    if isinstance(raw_items, list):
        items: list[dict[str, Any]] = []
        for raw in raw_items:
            if not isinstance(raw, dict):
                continue
            item = {
                key: raw[key]
                for key in ("kind", "name", "expected_version")
                if raw.get(key) is not None
            }
            if item:
                items.append(item)
        payload["items"] = items

    return await _proxy_coord_post(
        "/coord/prompt-documents/publish-all",
        payload,
        tenant_id=tenant_id,
    )


@router.get("/coord/prompt-document-owner-copy")
async def get_owner_policy_copy_status(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Does this project follow its owner's policies, and which do not?

    Plan ``2026-12-29-a-new-project-starts-with-the-owners-current-policies``.
    A read for any tenant member. Coord decides who is told what: a caller who
    does not administer the source learns nothing about a project that does not
    follow it.
    """
    return await _proxy_coord_get(
        "/coord/prompt-document-owner-copy", tenant_id=tenant_id
    )


@router.post("/coord/prompt-document-owner-copy")
async def copy_policies_from_owner(
    body: OwnerPolicyCopyIn,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Replace this project's policies with the owner's current ones, and
    follow them from now on. Tenant-admin only.

    Coord also requires the caller to administer the project the policies come
    from (``source_admin_required``), refuses while people outside it can read
    this project's policies (``outside_readers``), and refuses a
    ``preview_token`` that no longer describes what is there
    (``preview_moved``). Each passes through.
    """
    return await _proxy_coord_post(
        "/coord/prompt-document-owner-copy",
        body.model_dump(),
        tenant_id=tenant_id,
        timeout=_COORD_POLICY_COPY_TIMEOUT,
    )


@router.get("/coord/prompt-documents/auto-publish/status")
async def get_prompt_document_auto_publish_status(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """What the auto-publisher would do next, per candidate document.

    Plan ``2026-09-19-policy-publish-all-and-auto-publish`` D4. A READ, so it
    gates on tenant MEMBERSHIP like every sibling document read — the point of
    the route is that a pending publication is *visible before it happens*
    (``decision_record/notification-not-permission``), and a view only an admin
    can open is a view most of the fleet never sees.

    Each candidate reports ``publish_mode``, ``direction`` (``loosening`` or
    ``other``), ``settles_at``, ``held`` plus the held lint tokens, and the
    document versions the pending publication would include. Coord computes all
    of it — including what it WOULD do while the D5 kill switch is off — so
    nothing here re-derives a settle time or a hold from the document list.
    """
    return await _proxy_coord_get(
        "/coord/prompt-documents/auto-publish/status", tenant_id=tenant_id
    )


@router.get("/coord/prompt-documents/{kind}/{name}")
async def get_prompt_document(
    kind: str,
    name: str,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Fetch one prompt document (with body) by ``(kind, name)``. Any
    authenticated tenant member."""
    return await _proxy_coord_get(
        f"/coord/prompt-documents/{kind}/{name}", tenant_id=tenant_id
    )


@router.patch("/coord/prompt-documents/{kind}/{name}")
async def update_prompt_document(
    kind: str,
    name: str,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
    current_user: UserModel = Depends(get_current_active_user_async),
) -> Any:
    """Edit a prompt document's description/body/attrs/authorship tier/publish
    mode. Tenant-admin only.

    The body is forwarded as ``{description?, body?, attrs?, agent_write_tier?,
    agent_writable?, publish_mode?,
    change_description?}`` with ``updated_by`` stamped from the authenticated
    session (see :func:`_editor_identity`) — a body-supplied ``updated_by`` is
    ignored, so the version snapshot coord writes carries the real editor. Coord
    creates a new immutable version on every successful description/body edit;
    nothing is overwritten in place. A supplied ``attrs`` REPLACES the stored
    attrs object wholesale (the client merges before sending), and an attrs-only
    edit is document configuration, not content — coord updates it in place
    without creating a version.

    ``agent_write_tier`` is the per-document authorship setting — one of
    ``deny``, ``allow``, ``allow_with_notification``. ``agent_writable`` is
    coord's LEGACY two-state spelling of the same setting, kept on the wire for
    a client that predates the tier; coord resolves a legacy ``true`` as "at
    least allow", so a stored ``allow_with_notification`` survives it, and a
    legacy ``false`` is an unambiguous ``deny``. Send the tier when the caller
    can name one — only an explicit tier can move a document ONTO, or DOWN off,
    the notification tier. Both are forwarded verbatim; neither is synthesised
    from the other here, because collapsing them at this hop would strip a
    precondition the operator set with no error and no audit signal.

    Either field is deliberately NOT attrs-shaped: supplying one takes coord's
    **versioning** path even when nothing else changes, because who may write a
    policy document is authority rather than configuration and the record of who
    changed it has to outlive the next agent append (which overwrites the
    parent row's mutable ``updated_by``).

    Omitting them leaves the current setting alone. There is no wire
    representation for clearing it back to "no operator opinion" — coord has
    none either.

    ``publish_mode`` is the per-document distribution judgement (plan
    ``2026-09-19-policy-publish-all-and-auto-publish`` D2) — one of ``auto``
    (the auto-publisher publishes a settled version on its own), ``manual``
    (only a click publishes it; it still appears in publish-all) or ``never``
    (publish-all leaves it out). Absent/``null`` is UNDECIDED, which coord's
    first worker pass rules on rather than a state this console can write.
    Meaningful only on system-tenant rows, and refused by coord on a
    non-publishable kind.

    It takes the **versioning** path for the same reason ``agent_write_tier``
    does, stated the same way: whether a document distributes itself to every
    tenant with no human in the loop is authority, not configuration, and an
    authority flip with no immutable record is what the version table exists to
    prevent. This proxy needs no code for it — the forward below is wholesale —
    but the field list above is the only place a reader of this module learns
    the key exists, so it is named here rather than left to coord's schema.
    """
    return await _proxy_coord_patch(
        f"/coord/prompt-documents/{kind}/{name}",
        {**body, "updated_by": _editor_identity(current_user)},
        tenant_id=tenant_id,
    )


@router.post("/coord/prompt-documents/{kind}")
async def create_prompt_document(
    kind: str,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
    current_user: UserModel = Depends(get_current_active_user_async),
) -> JSONResponse:
    """Create a new hand-authored prompt document under ``kind``. Tenant-admin only.

    The body is forwarded as ``{name, description?, body, format?}`` with
    ``updated_by`` stamped from the authenticated session (see
    :func:`_editor_identity`) — a body-supplied ``updated_by`` is ignored, so the
    version-1 snapshot coord writes carries the real author. Coord validates the
    kebab-case ``name`` and non-empty ``body`` (its 400 passes through) and
    answers 409 when ``(tenant, kind, name)`` already exists; coord's 201 status
    is echoed to the browser verbatim.
    """
    coord_body, status_code = await _proxy_coord_post(
        f"/coord/prompt-documents/{kind}",
        {**body, "updated_by": _editor_identity(current_user)},
        tenant_id=tenant_id,
        return_status=True,
    )
    return JSONResponse(content=coord_body, status_code=status_code)


@router.get("/coord/prompt-documents/{kind}/{name}/versions")
async def list_prompt_document_versions(
    kind: str,
    name: str,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Version-history metadata for one prompt document (newest first, no
    bodies). Any authenticated tenant member."""
    return await _proxy_coord_get(
        f"/coord/prompt-documents/{kind}/{name}/versions", tenant_id=tenant_id
    )


@router.get("/coord/prompt-documents/{kind}/{name}/versions/{version}")
async def get_prompt_document_version(
    kind: str,
    name: str,
    version: int,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """One immutable version snapshot (with body) of a prompt document — the
    left-hand side of the editor's diff view. Any authenticated tenant member."""
    return await _proxy_coord_get(
        f"/coord/prompt-documents/{kind}/{name}/versions/{version}",
        tenant_id=tenant_id,
    )


@router.post("/coord/prompt-documents/{kind}/{name}/restore-default")
async def restore_prompt_document_default(
    kind: str,
    name: str,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Re-seed a prompt document's body from its code default. Tenant-admin only.

    Only documents carrying a ``default_source`` can be restored; coord 4xx (no
    default, unknown document) passes through. The restore is itself an edit —
    coord snapshots a new version — so it is reversible from the history view.
    No request body.
    """
    return await _proxy_coord_post(
        f"/coord/prompt-documents/{kind}/{name}/restore-default",
        {},
        tenant_id=tenant_id,
    )


@router.post("/coord/prompt-documents/{kind}/{name}/versions/{version}/restore")
async def restore_prompt_document_version(
    kind: str,
    name: str,
    version: int,
    body: dict[str, Any] | None = None,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Roll a prompt document back to an earlier version. Tenant-admin only.

    Plan ``2026-07-30-session-compliance-report-enforcement.md`` §B1. Distinct
    from :func:`restore_prompt_document_default`, which re-seeds the *code*
    default named by ``default_source``: this restores an arbitrary prior
    SNAPSHOT, which is what "undo that edit" actually means.

    The restore is an ordinary versioning edit — coord copies version
    ``version``'s body forward as a NEW snapshot and bumps ``current_version``.
    **History is never rewritten**, so the restore is itself reversible from the
    same history view, and the version being restored FROM stays readable.

    Body: ``{change_note?}`` — the note recorded on the new snapshot (the UI
    defaults it to "Restored from version N"). Only ``change_note`` is
    forwarded: unlike the PATCH proxy above, ``updated_by`` is NOT stamped here
    and is never taken from the browser. Coord derives the editor from its own
    authenticated ``OperatorContext`` on this route, so forwarding a client
    claim would only add a seventh client-asserted-provenance site to the ones
    plan ``2026-07-27-prompt-document-writes-operator-gated`` exists to remove.

    Coord 4xx (unknown document, unknown version, non-admin) passes through.
    """
    change_note = (body or {}).get("change_note")
    payload: dict[str, Any] = {}
    if change_note is not None:
        payload["change_note"] = change_note
    # FastAPI hands these back URL-DECODED, so they are re-encoded before going
    # onto the wire to coord. A document name carrying a `/` or `?` would
    # otherwise reshape the upstream path rather than address the document.
    return await _proxy_coord_post(
        f"/coord/prompt-documents/{quote(kind, safe='')}/{quote(name, safe='')}"
        f"/versions/{version}/restore",
        payload,
        tenant_id=tenant_id,
    )


@router.post("/coord/prompt-documents/{kind}/{name}/withdraw")
async def withdraw_prompt_document(
    kind: str,
    name: str,
    body: dict[str, Any] | None = None,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Withdraw a decision record. Tenant-admin only.

    Plan ``2026-09-13-decision-records-are-agent-writable-but-policy-says-they-are-not``
    §7 (3.1-3.3). The undo for a CREATED record: a v1 has no earlier body, so
    neither the landed-write feed's Undo (a PATCH of the prior version) nor
    :func:`restore_prompt_document_version` can reverse it. Coord answers by
    writing a NEW version that rewrites only the frontmatter ``status`` (to
    ``withdrawn``) and ``withdrawn_reason`` keys and keeps the body below the
    fence byte-for-byte. Nothing is deleted — the row and its history remain,
    and the feed's ordinary head-version Undo reinstates it.

    Only valid for kind ``decision_record``; coord is the authority on that and
    its 4xx passes through, as do unknown-document and non-admin refusals.

    Body: ``{reason, expected_version?}``. Only those two are forwarded. The
    withdrawer is NOT stamped here and never taken from the browser: coord
    derives it from its own authenticated ``OperatorContext``, for the same
    reason the version-restore proxy above declines to stamp ``updated_by``.
    Whether a reason is required (and what counts as blank) is coord's rule, not
    a second copy of it here.

    ``expected_version`` is the ``current_version`` the feed re-read before
    posting. Coord compares it under its row lock and answers ``409
    withdraw_stale`` (passed through) when the record moved in between, so the
    re-read→POST window is closed rather than narrowed — on a coord that
    carries that check. An older coord ignores the unknown key, and the window
    is then only narrowed, as before. Its type is coord's to validate, like
    ``reason``'s.
    """
    payload: dict[str, Any] = {}
    reason = (body or {}).get("reason")
    if reason is not None:
        payload["reason"] = reason
    expected_version = (body or {}).get("expected_version")
    if expected_version is not None:
        payload["expected_version"] = expected_version
    # Re-encoded for the same reason as the restore proxy: FastAPI hands the
    # path segments back URL-decoded.
    return await _proxy_coord_post(
        f"/coord/prompt-documents/{quote(kind, safe='')}/{quote(name, safe='')}"
        "/withdraw",
        payload,
        tenant_id=tenant_id,
    )


# ---------------------------------------------------------------------------
# Per-KIND prompt-document authorship tier
# ---------------------------------------------------------------------------
#
# The sibling lever to the per-document ``agent_write_tier`` on the PATCH
# above, and the only one that can be expressed for a document that does not
# exist yet. ``agent_write_tier`` is a column on a document ROW, so it can only
# be set on a document that already exists; the intent kinds are denied
# kind-wide over an OPEN name space, so the first agent write to a NEW name is
# refused and there is nothing to flip.
#
# Coord serves these on a SIBLING path (``/coord/prompt-document-kind-tiers``)
# rather than nested under ``/coord/prompt-documents/``, because that surface
# already owns the ``{kind}/{name}`` two-segment shape. The proxy mirrors coord
# verbatim rather than inventing a nicer local shape — the same discipline the
# clause proxies keep.


@router.post("/coord/prompt-documents/{kind}/{name}/publish")
async def publish_prompt_document(
    kind: str,
    name: str,
    body: dict[str, Any] | None = None,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Publish this document into the fleet-wide distribution channel.

    Plan ``2026-09-04-cross-tenant-policy-publishing`` D1/D2. Only the SYSTEM
    tenant may publish; coord is the authority on that and answers
    ``not_system_tenant`` otherwise, which passes through — the console cannot
    pre-gate it, because nothing on the prompt-documents wire says whether the
    caller is the system tenant.

    A publication is IMMUTABLE and is distributed on save: there is deliberately
    no withdraw route, because a downstream tenant may already have adopted it.
    A mistake is corrected by publishing again.

    Body: ``{release_note?, expected_version}``. ``expected_version`` is the
    optimistic-lock guard — coord answers ``version_conflict`` with the actual
    version if the document moved under the operator, which is why it is
    forwarded rather than re-derived here. ``published_by`` is NOT forwarded and
    is never taken from the browser: coord derives the publisher from its own
    authenticated ``OperatorContext``, for the same reason the version-restore
    proxy above declines to stamp ``updated_by``.
    """
    payload: dict[str, Any] = {}
    for field in ("release_note", "expected_version"):
        value = (body or {}).get(field)
        if value is not None:
            payload[field] = value
    return await _proxy_coord_post(
        f"/coord/prompt-documents/{quote(kind, safe='')}/{quote(name, safe='')}/publish",
        payload,
        tenant_id=tenant_id,
    )


@router.get("/coord/prompt-document-publications")
async def list_prompt_document_publications(
    kind: str | None = None,
    name: str | None = None,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """The publication channel, optionally filtered by ``kind`` and ``name``.

    Readable by ANY authenticated tenant member, not just an admin: this is the
    distribution channel itself (plan ``2026-09-04-cross-tenant-policy-publishing``
    D1), and a tenant must be able to see what it is being offered. The rows are
    tenant-agnostic by construction — ``source_tenant_id`` is audit-only and is
    never a read key — so serving them across tenants is the design, not a leak.
    """
    params = {k: v for k, v in (("kind", kind), ("name", name)) if v is not None}
    return await _proxy_coord_get(
        "/coord/prompt-document-publications",
        params=params or None,
        tenant_id=tenant_id,
    )


@router.get("/coord/prompt-document-publications/{kind}/{name}/{version}")
async def get_prompt_document_publication(
    kind: str,
    name: str,
    version: int,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """One immutable publication, with body — the upstream side of the console's
    three-way upstream diff. Any authenticated tenant member, for the same
    reason the list route above is."""
    return await _proxy_coord_get(
        f"/coord/prompt-document-publications/{quote(kind, safe='')}"
        f"/{quote(name, safe='')}/{version}",
        tenant_id=tenant_id,
    )


# The MODIFIED-tenant decisions (plan ``2026-09-04-cross-tenant-policy-publishing``
# D4 and Phase 7). A document whose body diverged from the publication it tracks
# is never overwritten by the fan-out; the operator resolves it from the upstream
# dialog with one of three acts, each proxied verbatim to coord's tenant-scoped
# route. All three are WRITES into the caller's own tenant and gate on
# ``require_coord_tenant_admin`` like every other prompt-document mutation
# (coord re-checks admin on every write). The merge PREVIEW is a read and gates
# on tenant membership, matching the clause list beside it.
#
# Every one of these needs the D3 columns provisioned; coord answers ``503
# schema_migration_pending`` otherwise, which passes through — a decision coord
# cannot record must not look like one it took.


@router.post("/coord/prompt-documents/{kind}/{name}/upstream-adopt")
async def adopt_upstream_prompt_document(
    kind: str,
    name: str,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """``Adopt upstream``: replace this tenant's body with a publication and
    advance the tracked version, in one coord transaction. Tenant-admin only.

    Body: ``{publication_version, expected_version?}``. ``publication_version``
    is REQUIRED — the operator reviewed a specific body, and "the latest" may
    have moved since the dialog loaded it. ``expected_version`` is the
    optimistic-lock guard; coord answers ``409 document_moved`` if the document
    changed underneath. ``409 already_current`` when the document already IS
    that publication. The local edits stay recoverable from version history.
    """
    return await _proxy_coord_post(
        f"/coord/prompt-documents/{quote(kind, safe='')}/{quote(name, safe='')}"
        "/upstream-adopt",
        body,
        tenant_id=tenant_id,
    )


@router.post("/coord/prompt-documents/{kind}/{name}/upstream-keep")
async def keep_local_prompt_document(
    kind: str,
    name: str,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """``Keep mine``: record "reviewed publication N, declined" — advance the
    tracked version WITHOUT changing the body. Tenant-admin only.

    Not a no-op, and the plan is explicit about why: this is the mechanism that
    clears the ``update available`` badge for a tenant that means to keep its
    edits; without it the badge nags forever. Same body shape as the adopt
    route. Coord answers ``409 already_reviewed`` when the tracked version is
    already at or past ``publication_version`` — the pointer only moves
    forward.
    """
    return await _proxy_coord_post(
        f"/coord/prompt-documents/{quote(kind, safe='')}/{quote(name, safe='')}"
        "/upstream-keep",
        body,
        tenant_id=tenant_id,
    )


@router.get("/coord/prompt-documents/{kind}/{name}/upstream-merge")
async def preview_upstream_merge(
    kind: str,
    name: str,
    publication_version: int | None = None,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """The clause-grained three-way merge PREVIEW for a ``policy`` document
    (Phase 7). Read-only: it decides nothing and writes nothing. Any tenant
    member.

    Coord answers ``mode: "clauses"`` with one entry per clause name — the
    decision, ``requires_choice``, and the ``base`` / ``local`` / ``upstream``
    sides for a three-column diff — or ``mode: "whole_body"`` with the reason a
    clause merge is not defined for this pair (no clause blocks on one side,
    duplicate clause names, or prose before the first clause header that a
    clause recompile could not reconstruct). ``publication_version`` absent
    means the latest. Coord's own ``400`` for a non-``policy`` kind passes
    through.
    """
    params = (
        {"publication_version": publication_version}
        if publication_version is not None
        else None
    )
    return await _proxy_coord_get(
        f"/coord/prompt-documents/{quote(kind, safe='')}/{quote(name, safe='')}"
        "/upstream-merge",
        params=params,
        tenant_id=tenant_id,
    )


@router.post("/coord/prompt-documents/{kind}/{name}/upstream-merge")
async def apply_upstream_merge(
    kind: str,
    name: str,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """``Merge clauses``: land a reviewed clause-grained merge (Phase 7).
    Tenant-admin only.

    Body: ``{publication_version, expected_version?, resolutions?}``.
    ``resolutions`` maps each CONFLICTED clause name to ``"local"`` or
    ``"upstream"``; a conflicted clause missing from it is ``409
    unresolved_conflicts`` naming the clauses — coord never picks a side. The
    other ``409`` codes are ``document_moved``, ``whole_body_fallback`` (use
    Adopt / Keep instead) and ``nothing_to_merge``. Forwarded verbatim; the
    per-clause choices are the operator's and this proxy adds none.
    """
    return await _proxy_coord_post(
        f"/coord/prompt-documents/{quote(kind, safe='')}/{quote(name, safe='')}"
        "/upstream-merge",
        body,
        tenant_id=tenant_id,
    )


@router.get("/coord/prompt-document-kind-tiers")
async def list_prompt_document_kind_tiers(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """This tenant's per-kind agent authorship tiers. Any tenant member.

    One row per KIND, not one per stored row: "no row" is a meaningful state
    (coord's compile-time default answers instead), and the fact that matters
    most — ``builtin_default_tier``, the TIER that default lands on — is not in
    coord's table at all.

    It used to be two facts, ``floor`` and ``builtin_default_denies``. Coord
    removed the unliftable kind-wide FLOOR level from its resolver, so ``floor``
    and its ``settable`` twin are gone; and the surviving one became
    tier-valued, because the six intent kinds now default to
    ``allow_with_notification``, which a boolean cannot hold.

    Read-only for any tenant member, matching the sibling document reads; the
    PUT/DELETE below are tenant-admin-gated and coord re-checks.

    Coord answers **503** rather than an empty list when the store is not
    provisioned, and that distinction is load-bearing: an empty list reads as
    "no kind has a setting", which is a claim about the operator's
    configuration nothing has evidence for. The 503 passes through.
    """
    return await _proxy_coord_get(
        "/coord/prompt-document-kind-tiers", tenant_id=tenant_id
    )


@router.put("/coord/prompt-document-kind-tiers/{kind}")
async def set_prompt_document_kind_tier(
    kind: str,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Set this tenant's authorship tier for every document of ``kind``.
    Tenant-admin only.

    Body: ``{tier}`` — one of ``deny``, ``allow``, ``allow_with_notification``.
    Only ``tier`` is forwarded: coord stamps ``updated_by`` from its own
    authenticated ``OperatorContext`` on this route, so forwarding a client
    claim would add another client-asserted-provenance site of the kind plan
    ``2026-07-27-prompt-document-writes-operator-gated`` exists to remove.

    ⚠️ **``allow_with_notification`` currently behaves exactly as ``allow``.**
    Coord resolves the tier but does not yet enforce the notification
    precondition (Phase 2 of plan
    ``2026-08-27-tenant-level-agent-authorable-stores``). Coord's response
    carries ``notification_enforced: false`` and a prose ``warning`` saying so
    on every call, and the UI must surface it — a control whose NAME promises
    more than the deployed build delivers, in the permissive direction, is
    worse than no control.

    Coord 4xx passes through: 400 for an unknown kind or an unrecognized tier
    (naming the vocabulary), and **409 for a kind that is an unliftable
    FLOOR** — ``claude_settings``, whose documents a machine copies into its own
    harness configuration. That one is refused rather than stored-and-ignored,
    so the store's contents and its meaning stay the same thing.
    """
    # Only `tier`, and only when the body CARRIED one. `{"tier": None}` is
    # exactly the payload the DELETE docstring below says carries no meaning
    # (JSON null is indistinguishable from omission on the way through), and
    # synthesising it from an absent key would mean a typo'd key name reaching
    # coord as an explicit null rather than as a missing field. Same shape as
    # :func:`restore_prompt_document_version`, which inserts its optional field
    # only when it is not None; coord's 400 then names the vocabulary.
    payload: dict[str, Any] = {}
    if body.get("tier") is not None:
        payload["tier"] = body["tier"]
    return await _proxy_coord_put(
        f"/coord/prompt-document-kind-tiers/{quote(kind, safe='')}",
        payload,
        tenant_id=tenant_id,
    )


@router.delete("/coord/prompt-document-kind-tiers/{kind}")
async def clear_prompt_document_kind_tier(
    kind: str,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Clear this tenant's per-kind tier for ``kind``, returning it to "no
    operator opinion" so coord's compile-time default answers again.
    Tenant-admin only.

    A separate verb rather than a nullable ``tier`` on the PUT: JSON ``null``
    is indistinguishable from omission on the way through, so a nullable field
    cannot express a clear at all.

    Idempotent — coord answers 200 for a kind that held no row, because "this
    kind holds no tenant setting" is the state being requested and it is
    equally true either way. A caller reconciling state must not read a
    successful no-op as a failure.
    """
    return await _proxy_coord_delete(
        f"/coord/prompt-document-kind-tiers/{quote(kind, safe='')}",
        tenant_id=tenant_id,
    )


# Session compliance enforcement (plan
# ``2026-07-30-session-compliance-report-enforcement.md`` Part B).
#
# Three components, three homes: the RUNNER executes the check (a turn-end hook
# bundled in the runner binary), COORD configures it and reconciles what the
# emitted POLICY_COMPLIANCE block CLAIMS against what coord independently
# observed (PRs landed, gates open), storing a verdict per session in
# ``coord.session_compliance``, and QONTINUI-WEB controls it — these proxies are
# that control surface: the enforcement switch, its version history, the
# per-session verdicts, and the outstanding-work ledger.
#
# Coverage is bounded by who executes: the runner sees only the sessions IT
# spawned. Sessions started by hand in an external terminal, on another machine,
# or under a different runner instance are outside the check entirely. The UI
# states that as a static bound rather than deriving it from any runner metric,
# which is computed over the runner's own process subtree and would therefore
# report full coverage of a partial world.
#
# Applicability is DERIVED, never configured: coord answers ``applicable`` +
# ``applicability_reason`` by checking whether ``enforced_clause_ref`` is present
# in the ACTIVE version of the prompt document it names. Enforcement therefore
# self-inerts when the clause is edited out, instead of drifting into enforcing
# a rule the fleet is no longer served.
#
# Auth posture matches the prompt-document proxies above: GET reads gate on
# tenant MEMBERSHIP (``get_tenant_id``) so the console read view is visible to
# developers; the config PUT gates on ``require_coord_tenant_admin`` (coord
# re-checks admin). Coord 4xx bodies — including the ``degraded`` answer while
# ``coord.session_compliance`` is not yet migrated — pass through verbatim.

#: Keys the config PUT forwards to coord. An allowlist rather than a
#: blocklist, so no future client-supplied field (``updated_by`` above all)
#: can ride along: coord stamps the editor from its authenticated
#: ``OperatorContext``, and web-asserted provenance would be unverifiable.
_SESSION_COMPLIANCE_CONFIG_FIELDS = (
    "enabled",
    "mode",
    "enforced_clause_ref",
    "max_attempts",
    "change_note",
)


@router.get("/coord/session-compliance/config")
async def get_session_compliance_config(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Read the tenant's session-compliance enforcement config.

    Returns ``{enabled, mode, max_attempts, enforced_clause_ref, applicable,
    applicability_reason, prompt_document_version, current_version}``.

    ``applicable``/``applicability_reason`` are coord-DERIVED, not stored
    settings: ``applicable`` (enforcing), ``enforcement_disabled`` (switched
    off), ``clause_absent`` (the named clause is not in the active version of
    its document, so enforcement is inert), ``document_missing`` (the document
    itself is gone). ``prompt_document_version`` is the document version that
    derivation was made against; ``current_version`` is the config row's own
    version. Any authenticated tenant member.
    """
    return await _proxy_coord_get(
        "/coord/session-compliance/config", tenant_id=tenant_id
    )


@router.put("/coord/session-compliance/config")
async def put_session_compliance_config(
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Update the enforcement config. Tenant-admin only.

    Body: ``{enabled?, mode?, enforced_clause_ref?, max_attempts?,
    change_note?}`` — filtered to that allowlist
    (``_SESSION_COMPLIANCE_CONFIG_FIELDS``) before forwarding. ``updated_by`` is
    deliberately NOT among them: coord takes the editor from its authenticated
    ``OperatorContext``, and a client-asserted editor on a behaviour-changing
    setting would be unverifiable audit trail.

    ``applicable`` is not writable either — it is derived from the clause, so
    accepting it would let the stored value drift from the truth it summarises.
    Coord versions the row on every change; the versions route below serves that
    history. Returns coord's post-write config view (same shape as the GET).

    **Contract note — partial bodies.** Every field is optional, so coord MUST
    treat an omitted key as "leave unchanged" rather than as a reset. This is a
    PUT for coord-route-shape reasons, not full-replacement semantics; the two
    are easy to conflate and the failure mode is invisible in manual testing,
    because the admin UI always sends all four fields together. A client that
    sent only ``{"enabled": false}`` against replace-semantics would silently
    wipe the mode, attempt limit, and enforced clause.
    """
    payload = {k: v for k, v in body.items() if k in _SESSION_COMPLIANCE_CONFIG_FIELDS}
    return await _proxy_coord_put(
        "/coord/session-compliance/config", payload, tenant_id=tenant_id
    )


@router.get("/coord/session-compliance/config/versions")
async def list_session_compliance_config_versions(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Version history of the enforcement config, newest first.

    Enforcement config changes fleet behaviour, so it is versioned like a
    prompt document rather than patched in place — this route is what makes
    "who turned this off, and when" answerable. Any authenticated tenant member.
    """
    return await _proxy_coord_get(
        "/coord/session-compliance/config/versions", tenant_id=tenant_id
    )


@router.get("/coord/session-compliance/sessions")
async def list_session_compliance_sessions(
    limit: int | None = None,
    # Constrained to the three real verdicts: there is no fourth, so a fourth
    # should be a 422 here rather than a filter coord has to reject (or,
    # worse, silently match nothing and render as "none of these exist").
    verdict: Literal["verified", "unverified", "not_applicable"] | None = None,
    cursor: str | None = None,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Recent per-session compliance verdicts, newest first.

    Three verdicts and only three: ``verified`` (block present and every
    checkable claim reconciled), ``unverified`` (block present but ≥1 claim
    unconfirmed or contradicted — and ALSO the case where no block was emitted
    at all, carrying reason ``absent``), ``not_applicable`` (enforcement off or
    the clause absent). A missing report is deliberately not a fourth state.

    ``limit``/``verdict``/``cursor`` are forwarded when set; coord owns the
    page size default and the cursor grammar. Any authenticated tenant member.
    """
    params: dict[str, Any] = {}
    if limit is not None:
        params["limit"] = limit
    if verdict is not None:
        params["verdict"] = verdict
    if cursor is not None:
        params["cursor"] = cursor
    return await _proxy_coord_get(
        "/coord/session-compliance/sessions",
        params=params or None,
        tenant_id=tenant_id,
    )


@router.get("/coord/session-compliance/outstanding")
async def list_session_compliance_outstanding(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """The outstanding-work ledger: every ``deferred``/``gated`` item across
    all stored session reports, each with its gate or its stated reason.

    This is the fleet's unfinished work made queryable — it otherwise exists
    only scattered through plan files. Read-only and honest by construction:
    the items are what sessions REPORTED, carrying coord's reconciliation
    verdict alongside, not an independent inventory of everything undone. Any
    authenticated tenant member.
    """
    return await _proxy_coord_get(
        "/coord/session-compliance/outstanding", tenant_id=tenant_id
    )


# Structured policy clauses (plan
# ``2026-07-18-policy-clause-schema-web-data-model.md`` Phase 2).
#
# A ``policy`` prompt document can additionally be edited as a list of structured
# clauses (``coord.policy_clauses`` — one row per clause, ordered by ``position``)
# rather than as a single prose blob. Coord owns validation (kebab-case
# ``clause_id``, status/tier enums, ``category == name``, UNIQUE ``clause_id`` per
# doc → 409) and the seed importer that parses clause blocks out of the doc body.
#
# These proxy the coord clause routes under
# ``/coord/prompt-documents/:kind/:name/clauses`` verbatim, mirroring the
# READ/WRITE auth split of the prompt-document proxies above: GET reads gate on
# tenant MEMBERSHIP (``get_tenant_id``); every mutating route gates on
# ``require_coord_tenant_admin`` (coord re-checks admin on every write). Coord's
# 4xx bodies (kebab-case violation, bad enum, ``category != name``, UNIQUE 409,
# unknown clause 404) pass through verbatim via the ``_proxy_coord_*`` helpers.
# ``kind`` must be ``policy``; coord returns its own 400 for any other kind.


@router.get("/coord/prompt-documents/{kind}/{name}/clauses")
async def list_prompt_document_clauses(
    kind: str,
    name: str,
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """List the structured clauses of a policy document, ordered by ``position``.
    Any authenticated tenant member."""
    return await _proxy_coord_get(
        f"/coord/prompt-documents/{kind}/{name}/clauses", tenant_id=tenant_id
    )


@router.post("/coord/prompt-documents/{kind}/{name}/clauses")
async def create_prompt_document_clause(
    kind: str,
    name: str,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Create one clause on a policy document. Tenant-admin only.

    Body is forwarded verbatim as the clause shape (``clause_id``, ``category``,
    ``status``, ``tier``, ``trigger``, ``action``, ``bounds``, ``escalate_if``,
    ``anti_triggers``, ``depends_on``, ``links``, …). Coord validates kebab-case
    ``clause_id``, the status/tier enums, and ``category == name``, and returns a
    409 on a duplicate ``clause_id`` — all passed through verbatim.
    """
    return await _proxy_coord_post(
        f"/coord/prompt-documents/{kind}/{name}/clauses", body, tenant_id=tenant_id
    )


@router.patch("/coord/prompt-documents/{kind}/{name}/clauses/{clause_id}")
async def update_prompt_document_clause(
    kind: str,
    name: str,
    clause_id: str,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Partially update one clause. Tenant-admin only. Body forwarded verbatim;
    coord validates changed fields and returns 404 for an unknown clause."""
    return await _proxy_coord_patch(
        f"/coord/prompt-documents/{kind}/{name}/clauses/{clause_id}",
        body,
        tenant_id=tenant_id,
    )


@router.delete("/coord/prompt-documents/{kind}/{name}/clauses/{clause_id}")
async def delete_prompt_document_clause(
    kind: str,
    name: str,
    clause_id: str,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Delete one clause. Tenant-admin only. Coord 404 for an unknown clause
    passes through."""
    return await _proxy_coord_delete(
        f"/coord/prompt-documents/{kind}/{name}/clauses/{clause_id}",
        tenant_id=tenant_id,
    )


@router.post("/coord/prompt-documents/{kind}/{name}/clauses/reorder")
async def reorder_prompt_document_clauses(
    kind: str,
    name: str,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Set clause ``position`` from an ordered list of ``clause_id`` values.
    Tenant-admin only. Body is ``{"clause_ids": [...]}`` (an ordered list),
    forwarded verbatim."""
    return await _proxy_coord_post(
        f"/coord/prompt-documents/{kind}/{name}/clauses/reorder",
        body,
        tenant_id=tenant_id,
    )


@router.post("/coord/prompt-documents/{kind}/{name}/clauses/import")
async def import_prompt_document_clauses(
    kind: str,
    name: str,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Seed the clause table for a policy document by parsing clause blocks out of
    its body. Tenant-admin only. Body forwarded verbatim (coord's seed importer
    reads the doc body itself); returns the created clause rows."""
    return await _proxy_coord_post(
        f"/coord/prompt-documents/{kind}/{name}/clauses/import",
        body,
        tenant_id=tenant_id,
    )


# Policy-edit proposal queue + landed-write feed (plan
# ``2026-07-28-migrate-claude-md-into-qontinui.md`` Phase 5).
#
# Coord's ``coord_write_prompt_document`` MCP tool lets an agent append clauses to
# a served policy document. Phase 5 adds a DIRECTION comparator on top of it: an
# agent-authored edit that LOWERS a clause's autonomy tier or widens authority
# (and, fail-closed, any edit the comparator cannot classify) does NOT land — it
# is re-routed into ``coord.prompt_document_proposals`` (web migration
# ``prompt_doc_proposals_01``) as a pending proposal for operator review.
# Tier-raising and additive edits keep landing immediately and show up in the
# landed-write feed below instead.
#
# This is a review QUEUE, not a gate: nothing blocks on the operator reading it.
# The page therefore has two halves —
#
#   1. pending proposals  → the three ``/coord/prompt-document-proposals`` routes
#   2. landed writes      → :func:`list_prompt_document_writes`, an aggregation
#      over the EXISTING per-document versions route (no new coord surface), with
#      one-click revert done by the browser as an ordinary PATCH of an older
#      version's body through :func:`update_prompt_document`.
#
# Auth posture matches the prompt-document proxies above: GET reads gate on tenant
# MEMBERSHIP (``get_tenant_id``); approve/reject gate on
# ``require_coord_tenant_admin`` and coord re-checks. ``decided_by`` is stamped
# SERVER-SIDE from the authenticated session (see :func:`_editor_identity`) and
# the client body is reduced to ``decision_note`` alone — a browser can never
# choose who a decision is attributed to, nor smuggle ``status``/``tenant_id``.
#
# DEPLOY ORDERING: coord's Phase 5 half ships after this. Until it does, coord
# answers 404 on the proposals routes. The READ route degrades to an explicit
# ``unavailable`` note (an honest "cannot see", never a confident empty queue);
# approve/reject deliberately do NOT degrade — a decision that silently no-ops
# would be worse than an error.
#
# DB SESSIONS, precisely: the two GET routes take none — ``get_tenant_id``
# resolves identity over HTTP via ``get_coord_identity``, so no database
# connection is pinned across their outbound coord calls (the failure mode that
# produced CORS-looking 504s on ``/operations/*``). Approve/reject DO hold one:
# ``get_current_active_user_async`` is a fastapi-users yield dependency whose
# ``AsyncSession`` stays open for the whole request. That is unavoidable for an
# authenticated write and is exactly what every neighbouring prompt-document
# write proxy above does — but it is a real pin, so do not read this block as
# "these routes never hold a connection".

_COORD_PROPOSALS_PATH = "/coord/prompt-document-proposals"

# Coord statuses that mean "this surface is not answering" rather than "coord
# answered no". 404 covers the pre-deploy window (route not registered yet) and
# coord's own ``degraded`` 404 (store not provisioned); 5xx covers unreachable /
# timed out, which ``_proxy_coord_get`` already maps to 502/504.
_COORD_ABSENT_STATUSES = frozenset({404, 501, 502, 503, 504})

# The landed-write feed fans out one versions read per document, over ONE shared
# client bounded by a semaphore (rather than a client per document).
#
# There is deliberately NO "newest N documents" cap. The tempting invariant —
# "a document's ``updated_at`` is >= its newest version's ``created_at``, so a
# document outside the cap cannot own a newer write" — does NOT hold: coord's
# attrs-only PATCH branch bumps ``updated_at`` WITHOUT inserting a version, and
# it is reachable from the sibling prompt-documents editor. So documents whose
# only recent activity was an attrs edit could evict a document owning a
# genuinely newer write, and it would vanish from the feed silently. The ceiling
# below is a pure safety bound, and crossing it is REPORTED (``truncated``)
# rather than applied quietly.
_WRITE_FEED_DOCUMENT_CEILING = 200

# Concurrent in-flight version reads during the fan-out.
_WRITE_FEED_CONCURRENCY = 10

# Wall-clock bound on the whole fan-out. Without it the worst case is
# ``ceil(ceiling / concurrency)`` waves of ``_COORD_TIMEOUT`` each — 20 waves ×
# 5s with the constants above — pinning an ASGI worker for the duration. Coord's
# ``list_versions`` also has no LIMIT, so a document with deep history is not a
# cheap read. A slow coord must degrade this feed, not hang the page.
_WRITE_FEED_DEADLINE_SECONDS = 20.0


def _coord_unavailable(exc: HTTPException) -> tuple[str, str]:
    """One honest line for an unreadable coord surface, plus its KIND.

    The kind matters to the page, not just the prose: ``not_deployed`` is the
    expected, benign pre-deploy window and renders muted, while ``unreachable``
    means coord is actually failing and must not be dressed in the calmest style
    on the page.
    """
    if exc.status_code == 404:
        return (
            "coord has no proposal queue yet — its Phase 5 direction-enforcement "
            "deploy has not landed. Pending proposals cannot be listed, which is "
            "not the same as there being none.",
            "not_deployed",
        )
    return (
        f"coord did not answer the proposal queue (HTTP {exc.status_code}).",
        "unreachable",
    )


def _plural(count: int, noun: str) -> str:
    """``"1 document"`` / ``"3 documents"`` — these strings are read by humans."""
    return f"{count} {noun}" if count == 1 else f"{count} {noun}s"


def _parse_iso(value: Any) -> datetime:
    """Best-effort ISO-8601 parse for feed ordering; unparseable sorts oldest."""
    if not isinstance(value, str):
        return datetime.min.replace(tzinfo=UTC)
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return datetime.min.replace(tzinfo=UTC)
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


# The two OPTIONAL per-write annotations coord serves on a version row
# (``list_versions`` / ``get_version``), mapped to the JSON types the shipped
# frontend declares for them (``PromptDocumentWrite.loosening?: boolean | null``,
# ``notification_ref?: string | null``).
#
# THE WIRE VOCABULARY IS ``true`` / ``false`` / ABSENT — there is no fourth
# state, and nothing here should imply one. coord holds `loosening` as
# ``Option<bool>`` with ``skip_serializing_if = "Option::is_none"``, so it emits
# ``true``, ``false``, or the key not at all; it never emits ``null``. ``None``
# is nevertheless admissible below and is forwarded verbatim, because a proxy
# does not re-encode its upstream's vocabulary — but that branch is
# defensiveness against a future producer, NOT a state with a meaning today: no
# current producer emits it, and no current consumer distinguishes it from an
# absent key (``looseningClassificationPresent`` counts ``=== true`` and
# ``=== false`` only, and ``notificationHref`` maps ``null``, blank and absent
# alike to "no link").
#
# The type guard is ``isinstance``, and ``isinstance(1, bool)`` is False — so a
# JSON ``1`` is correctly NOT accepted as a ``loosening`` verdict, the reverse
# of the usual "bool is a subclass of int" trap.
_WRITE_ANNOTATIONS: tuple[tuple[str, tuple[type, ...]], ...] = (
    ("loosening", (bool,)),
    ("notification_ref", (str,)),
)


# The DOCUMENT-level withdrawal state coord serves on a ``decision_record`` row
# (plan ``2026-09-13-decision-records-are-agent-writable-but-policy-says-they-are-not``
# §7 3.1), keyed by coord's field name → the name it takes on a write row.
#
# Renamed on the way through because a write row is a VERSION and these describe
# the document's CURRENT state: an unprefixed ``withdrawn`` on v1 would read as
# "this version was withdrawn", when what is true is that the document it belongs
# to is withdrawn now (by a later version). Same membership rule as
# ``_WRITE_ANNOTATIONS``: a coord build that predates the state omits the keys,
# and so does this feed — never ``false``, which would assert every record is
# live on a server that cannot say.
_DOCUMENT_STATE_ANNOTATIONS: tuple[tuple[str, str, tuple[type, ...]], ...] = (
    ("withdrawn", "document_withdrawn", (bool,)),
    ("withdrawn_reason", "document_withdrawn_reason", (str,)),
)


def _document_state_annotations(doc: dict[str, Any]) -> dict[str, Any]:
    """The withdrawal keys coord actually served on this document's list row.

    Membership, not ``.get`` — see :func:`_write_annotations` for why a key built
    with ``.get`` cannot say "not served". A value of the wrong type is dropped
    and logged rather than forwarded, because the frontend's contract cannot hold
    it and a numeric ``withdrawn`` would otherwise be truthy-rendered as a
    withdrawal coord never recorded.
    """
    out: dict[str, Any] = {}
    for source, target, admissible in _DOCUMENT_STATE_ANNOTATIONS:
        if source not in doc:
            continue
        value = doc[source]
        if value is None or isinstance(value, admissible):
            out[target] = value
            continue
        logger.warning(
            "prompt_document_state_annotation_wrong_type",
            kind=doc.get("kind"),
            name=doc.get("name"),
            annotation=source,
            got=type(value).__name__,
        )
    return out


def _write_annotations(version: dict[str, Any], doc: dict[str, Any]) -> dict[str, Any]:
    """The annotation keys coord actually served on this version row.

    **ABSENT MUST STAY ABSENT, and this function is the only place that decides
    it.** The write dict is otherwise a fixed literal built with ``.get``, and a
    key built that way is ALWAYS present in the output — ``.get`` cannot tell an
    unserved key from a served value, so every row in the feed would carry a
    ``loosening`` this proxy invented rather than one coord sent. Membership
    makes that unrepresentable, and it is the same rule that keeps ``edited_by``
    verbatim: a proxy reports its upstream, it does not fill in for it.

    What the two served values mean, so nothing infers a third:

    * ``false`` — the direction classifier RAN on this write and found no
      widening. This is a real verdict and must survive as ``false``; it is what
      ``looseningClassificationPresent`` (``_lib/writes.ts``) counts, and it is
      the whole basis of the page saying "nothing here is flagged".
    * absent — no verdict exists. Several causes, and the surface treats them
      alike because none of them is a statement about the write: no classifier
      ran for it (coord's own ``None`` — an operator PATCH, a clause recompile,
      a seed rewrite), a coord build predating the classification, or coord
      degrading its own read when the columns are missing
      (``pg_error::is_missing_schema_object``, 42703/42P01).

    So ``false`` and absent are genuinely different facts, and the one thing this
    function must never do is emit ``false`` for an unserved key — that would
    invent a verdict coord never gave, on every historical write at once.

    The same membership rule reaches ``notification_ref``. Nothing renders
    differently for an absent ref than for a ``null`` one — ``notificationHref``
    maps both to no link — so the reason is not a rendering bug it averts, it is
    that the feed's job is to report what coord holds.

    Values are passed through unmodified — this proxy does not re-encode coord's
    vocabulary any more than it re-encodes ``edited_by``. The one thing it does
    do is refuse a value of a type the frontend's declared contract cannot hold
    (a numeric ``notification_ref``, say, on which ``notificationHref``'s
    ``.trim()`` would throw and take the page down). Such a value is dropped and
    logged with the document address, so a coord-side type defect is greppable
    instead of silent — and it is deliberately NOT counted as a failed document
    read: the document's history WAS returned, so inflating ``partial`` here
    would misreport a well-formed feed as a partial one.
    """
    out: dict[str, Any] = {}
    for key, admissible in _WRITE_ANNOTATIONS:
        if key not in version:
            continue
        value = version[key]
        if value is None or isinstance(value, admissible):
            out[key] = value
            continue
        logger.warning(
            "prompt_document_write_annotation_wrong_type",
            kind=doc.get("kind"),
            name=doc.get("name"),
            version_number=version.get("version_number"),
            annotation=key,
            got=type(value).__name__,
        )
    return out


def _is_flagged(write: dict[str, Any]) -> bool:
    """Did coord POSITIVELY classify this write as widening agent authority?

    ``is True``, never truthiness, and never ``.get(...) or False``. The key has
    three admissible states out of :func:`_write_annotations` — absent (no
    verdict exists), ``False`` (the classifier ran and found no widening) and
    ``True`` — plus a ``None`` this proxy forwards verbatim for a future
    producer. Only the last of those is a loosening.

    This is deliberately the SAME rule as the frontend's ``isLoosening``
    (``_lib/writes.ts``: ``write.loosening === true``). The two predicates decide
    the same question on the two sides of one wire — the server decides which
    writes survive the page slice, the client decides which get the badge — and
    a drift between them would show a badge on a row the server had not
    prioritised, or worse, silently drop a row the client would have badged.
    """
    return write.get("loosening") is True


def _has_verdict(write: dict[str, Any]) -> bool:
    """Did the direction classifier RUN on this write, either way?

    The discriminator between "coord classified these and none was a loosening"
    and "coord never classified them" — two facts a single count would collapse.
    Mirrors the client's ``hasLooseningVerdict`` exactly
    (``=== true || === false``) — its per-write twin, and what that side's
    ``looseningClassificationPresent`` and ``countLooseningVerdicts`` are both
    built from. Deliberately NOT ``"loosening" in write``:
    membership is right for :func:`_write_annotations`, which forwards what coord
    sent, and wrong here, because a forwarded ``None`` is not a verdict.
    """
    return write.get("loosening") is True or write.get("loosening") is False


def _promote_flagged(writes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Classified loosenings first, everything else after, recency preserved
    inside each group.

    **This exists so the page slice below cannot drop the writes the feed is
    for.** ``writes`` arrives sorted newest-first and is then cut to ``limit``.
    Without this, a loosening older than the newest ``limit`` writes is dropped
    server-side and never reaches the client at all — while the client's own
    ``sortWritesForFeed`` promotes flagged rows to the top *of what it received*
    and the page tells the operator those writes are "marked and sorted to the
    top". That promotion is decorative if the row is not in the payload, and the
    operator has no way to reach it: the page requests a fixed ``?limit=40`` and
    offers no paging control. An edit that widened what agents may do would then
    be invisible on the one surface built to show it.

    A stable PARTITION, not a comparator — the same construction, and the same
    reason, as the client's ``sortWritesForFeed``: the recency order is already
    established above and re-deriving it on a timestamp here would shuffle rows
    whose ``created_at`` is unparseable (``_parse_iso`` maps those to
    ``datetime.min``) into an arbitrary place. Partitioning touches only the one
    axis this function is about.

    Applied unconditionally rather than only when the slice bites, so there is
    one ordering in the response rather than two that differ by corpus size.
    Below ``limit`` it is a pure reorder the client re-derives identically, so
    nothing on screen changes.
    """
    flagged: list[dict[str, Any]] = []
    rest: list[dict[str, Any]] = []
    for write in writes:
        (flagged if _is_flagged(write) else rest).append(write)
    return flagged + rest


def _limited_caveat(
    writes: list[dict[str, Any]], page: list[dict[str, Any]], limit: int
) -> str:
    """What the ``limit`` slice dropped, said in a sentence an operator can act on.

    The old text — *"Showing the 40 most recent writes of 137."* — is true and
    answers the wrong question. This surface exists so that an edit widening
    agent authority is seen; a count of dropped rows does not say whether one of
    them was such an edit, and the operator cannot look (fixed ``?limit=40``, no
    paging). So the caveat now reports the classification across the WHOLE read
    corpus, not just the page.

    Two questions decide the sentence, and they are NOT the same question:
    *what is the page made of* (which fixes the shape), and *what did the slice
    drop* (which fixes the trailing clause). Keying the whole thing on the
    second is the bug this docstring exists to prevent — see below.

    * **The page is entirely loosenings.** Every unflagged write was cut, so
      there is no "rest" to promise. Reached at ``flagged_total >= limit``, and
      the ``dropped`` count only chooses which second sentence follows.
    * **Some loosenings, and unflagged writes too.** The page carries all of
      them, which :func:`_promote_flagged` makes a guarantee rather than a hope.
    * **None flagged, every write carries a verdict** — "none of the 137, shown
      or not" is a real reassurance and worth stating.
    * **None flagged, only SOME writes carry a verdict** — the ordinary state
      the day the classifier deploys. The reassurance is then scoped to the
      writes coord actually classified, and the unclassified remainder is
      counted rather than absorbed into it.
    * **No verdict anywhere** — the pre-classification coord build. Say
      **nothing** about direction: there is no verdict to report.

    **Why the shape is keyed on the PAGE and not on ``dropped``.** The obvious
    spelling — ``if dropped > 0`` for the all-flagged arm — is wrong at exactly
    one input, ``flagged_total == limit``: nothing flagged is dropped, yet the
    page is still 100% loosenings. It would fall through to the second arm,
    whose "then the most recent of the rest" names rows that are not on the
    page, and which never mentions that the unflagged writes were cut at all.
    ``flagged_shown == len(page)`` asks what the page IS, which is what the
    sentence describes.

    **Why "none of them" is scoped, twice.** A corpus-wide reassurance drawn
    from a single classified row is the same unknown-as-fact failure one layer
    up: "None of the 137 … is classified as widening" reads as a verdict on 137
    writes when coord may have classified one of them. Mixed classification is
    not an edge case — it is what a partially-rolled-out classifier looks like,
    and one document's history can span both states. So the count in the
    sentence is the number of writes that carry a VERDICT, never ``len(writes)``,
    unless the two coincide.

    **This paragraph used to end by excusing the client from the same rule** —
    "the client's equivalent line says 'on this page' and is computed over what
    is on screen; this one reaches further, so it has to qualify further rather
    than less." That is wrong, and it stood unchallenged from ``60c889a9``,
    which wrote it, through ``f1674578``, which reviewed this exact line of
    reasoning and read it as settled. "On this page" scopes the SET OF WRITES;
    it does not scope the set of VERDICTS, and the unclassified rows are on that
    page too. Reaching further is why this sentence needs bigger numbers, not
    why it is the only one that needs qualifying. The client now picks between
    the same two arms over its own visible rows
    (``LandedWriteFeed``'s ``silentCount``), built on ``countLooseningVerdicts``
    — this function's ``_has_verdict`` in the other language.

    **And "a verdict exists" is not "the key is present" — they come apart on
    ``None``.** :func:`_write_annotations` decides what to FORWARD and correctly
    uses membership there: a proxy reports its upstream verbatim, so a served
    ``None`` is passed on. But forwarding a value and counting it as a verdict
    are different questions, and ``None`` is explicitly not a verdict. A corpus
    whose rows all carried ``loosening: null`` would, under a membership test
    here, be reported as classified-and-clean — the unknown-as-fact failure
    again, arriving through the one spelling that looks like it agrees with the
    layer below. So ``_has_verdict`` mirrors the CLIENT's
    ``looseningClassificationPresent`` (``=== true || === false``) rather than
    ``_write_annotations``' membership.

    ``shown`` is ``len(page)`` rather than ``limit``. They are equal at the only
    call site (which guards on ``len(writes) > limit``), but the honest value is
    the one the function was handed.
    """
    flagged_total = sum(1 for w in writes if _is_flagged(w))
    flagged_shown = sum(1 for w in page if _is_flagged(w))
    dropped = flagged_total - flagged_shown
    shown = len(page)
    recent = f"Showing the {_plural(shown, 'most recent write')} of {len(writes)}."

    if flagged_shown and flagged_shown == shown:
        head = (
            f"Showing {shown} of {len(writes)} writes, every one of them classified "
            "as widening what agents may do."
        )
        if dropped:
            return (
                f"{head} {_plural(dropped, 'further such write')} "
                f"{'is' if dropped == 1 else 'are'} not shown, and neither is any "
                "write that was not so classified."
            )
        # dropped == 0 with a full page of loosenings forces
        # flagged_total == shown < len(writes), so unflagged writes exist and
        # every one of them was cut.
        return f"{head} No write that was not so classified is shown."

    if flagged_shown:
        # The scoping matters: this feed can be short of writes it never read
        # (`truncated`, `partial`), so the guarantee is over what it DID read.
        # Without that, "whatever their age" over-reads as "and none exists".
        kept = (
            "the one write this feed read that coord classified as widening what "
            "agents may do, whatever its age"
            if flagged_shown == 1
            else (
                f"all {flagged_shown} writes this feed read that coord classified "
                "as widening what agents may do, whatever their age"
            )
        )
        return (
            f"Showing {shown} of {len(writes)} writes: {kept}, then the most "
            "recent of the rest."
        )

    verdicts = sum(1 for w in writes if _has_verdict(w))
    if verdicts == len(writes):
        return (
            f"{recent} None of the {len(writes)} this feed read, shown or not, is "
            "classified as widening what agents may do."
        )
    if verdicts:
        silent = len(writes) - verdicts
        return (
            f"{recent} None of the {_plural(verdicts, 'write')} coord classified is "
            f"a widening, but {_plural(silent, 'write')} in this feed "
            f"{'carries' if silent == 1 else 'carry'} no verdict either way."
        )
    return recent


async def _fetch_versions_bulk(
    documents: list[dict[str, Any]], tenant_id: UUID
) -> list[Any]:
    """Read ``/versions`` for every document, positionally aligned with input.

    Deliberately does NOT reuse :func:`_proxy_coord_get` per document: that
    builds a fresh ``httpx.AsyncClient`` (and therefore a fresh connection pool
    and TLS handshake) per call, which for this route's fan-out means one pool
    per document on every page load. Here ONE client serves the whole fan-out,
    bounded by a semaphore.

    A document whose read fails yields ``None`` in its slot AND a
    ``prompt_document_versions_fetch_failed`` warning naming the tenant and the
    document — the caller turns the ``None`` into the operator-facing ``partial``
    count, and the log is what makes that count diagnosable.

    Failure handling is TOTAL: ``_one`` names the expected exception classes so
    it can log a precise reason, and the per-task ``exception()`` check below
    catches everything else. One unanticipated exception must degrade one
    document, never blank the whole feed.

    The whole fan-out is additionally bounded by
    ``_WRITE_FEED_DEADLINE_SECONDS``: with a per-request timeout and a
    concurrency limit, a large document set could otherwise pin a worker for
    concurrency-limited waves of it. The deadline uses :func:`asyncio.wait`
    rather than wrapping a gather in :func:`asyncio.timeout`, specifically so
    the documents that DID answer before the deadline are kept — cancelling the
    gather would throw their results away and make the feed emptier than the
    truth. Only the stragglers become ``None``, and they are reported through
    the same ``partial`` path as any other failure.

    An empty ``documents`` returns ``[]`` before touching :func:`asyncio.wait`,
    which raises ``ValueError`` on an empty set — and empty is ORDINARY here: a
    tenant with no documents yet, and coord's store-unprovisioned ``degraded``
    answer, both land on it. That path must render its caveat, not 500.
    """
    # `asyncio.wait` raises ValueError on an empty set, and no-documents is a
    # routine state (fresh tenant; coord's `degraded` store-unprovisioned
    # answer) — not an error worth a 500.
    if not documents:
        return []

    headers = _tenant_headers(tenant_id)
    semaphore = asyncio.Semaphore(_WRITE_FEED_CONCURRENCY)

    def _failed(kind: str, name: str, error: str) -> None:
        logger.warning(
            "prompt_document_versions_fetch_failed",
            tenant_id=str(tenant_id),
            kind=kind,
            name=name,
            error=error,
        )

    async with httpx.AsyncClient(timeout=_COORD_TIMEOUT) as client:

        async def _one(doc: dict[str, Any]) -> Any:
            kind = str(doc.get("kind", ""))
            name = str(doc.get("name", ""))
            url = (
                f"{settings.COORD_URL}/coord/prompt-documents/"
                f"{quote(kind, safe='')}/{quote(name, safe='')}/versions"
            )
            async with semaphore:
                try:
                    resp = await client.get(url, headers=headers)
                except httpx.HTTPError as exc:
                    _failed(kind, name, str(exc))
                    return None
            if resp.status_code >= 400:
                _failed(kind, name, f"HTTP {resp.status_code}")
                return None
            try:
                return resp.json()
            except ValueError as exc:
                _failed(kind, name, f"non-JSON body: {exc}")
                return None

        tasks = [asyncio.create_task(_one(doc)) for doc in documents]
        _, pending = await asyncio.wait(tasks, timeout=_WRITE_FEED_DEADLINE_SECONDS)
        if pending:
            logger.warning(
                "prompt_document_versions_fetch_deadline",
                tenant_id=str(tenant_id),
                documents=len(documents),
                unanswered=len(pending),
                deadline_seconds=_WRITE_FEED_DEADLINE_SECONDS,
            )
            for task in pending:
                task.cancel()
            # Let the cancellations settle INSIDE the client's context manager;
            # closing the client out from under in-flight requests is what
            # produces spurious teardown errors.
            await asyncio.gather(*pending, return_exceptions=True)

    out: list[Any] = []
    for doc, task in zip(documents, tasks, strict=True):
        kind = str(doc.get("kind", ""))
        name = str(doc.get("name", ""))
        if task.cancelled():
            _failed(kind, name, "did not answer before the fan-out deadline")
            out.append(None)
            continue
        # `_one` handles the expected failures itself and returns None; this
        # arm is the total backstop for everything it did not anticipate
        # (`httpx.InvalidURL` and `httpx.StreamError` are notably NOT
        # `HTTPError` subclasses). One surprise degrades one document.
        exc = task.exception()
        if exc is not None:
            _failed(kind, name, f"unexpected {type(exc).__name__}: {exc}")
            out.append(None)
        else:
            out.append(task.result())
    return out


@router.get("/coord/prompt-document-proposals")
async def list_prompt_document_proposals(
    status: str = "pending",
    limit: int = Query(default=100, ge=1, le=500),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """List the tenant's policy-edit proposals, newest first. Any tenant member.

    ``status`` is forwarded verbatim (coord owns the ``pending`` | ``approved`` |
    ``rejected`` | ``stale`` vocabulary — the web tier deliberately does not
    re-encode it, so a coord-side vocabulary addition needs no web change).
    Coord returns ``{"proposals": [...]}``.

    ``stale`` is coord's TERMINAL self-retirement: coord closes a pending
    proposal inside the same transaction that bumps its target document's
    version, stamping ``decided_by='system:proposal-staleness'`` and a
    ``decision_note`` (plan
    ``2026-09-13-policy-proposals-agent-decidable-dial-driven-self-retiring``).
    It was added to this sentence, and to nothing else, on purpose: forwarding
    verbatim is what made the vocabulary addition a docstring change rather than
    a code one, and re-encoding the set here would turn every future one into a
    deploy-ordered edit.

    A coord older than that change rejects ``?status=stale`` with ``400 invalid
    status``, which passes through unaltered — the console reads that as "the
    retired section is unavailable" and leaves the pending queue alone, so the
    two tiers have no deploy-order dependency in either direction.

    ``limit`` IS declared, unlike ``status``'s vocabulary — because an
    undeclared query parameter is not forwarded, it is DISCARDED. FastAPI only
    binds what the signature names, so a caller's ``?limit=20`` used to vanish
    here and coord fell back to its own ``unwrap_or(100)`` — five times the
    bound the caller asked for, while the caller's own constant documented 20 as
    honoured. Declaring it is safe in both deploy directions: coord has accepted
    ``limit`` on this route since before the proposal console existed, and the
    default is coord's own ``100``, so the pending queue's behaviour is
    unchanged. The collapsed sections that DO pass a smaller bound (the retired
    and recently-decided reads) now get the page size they ask for.

    Degrades rather than 502s while coord's Phase 5 half is undeployed: the
    response then carries an empty list plus an ``unavailable`` note (and its
    ``unavailable_kind``, so the page can style a benign pre-deploy window
    differently from coord actually being down), so an unreadable queue is never
    displayed as an empty one.
    """
    try:
        return await _proxy_coord_get(
            _COORD_PROPOSALS_PATH,
            params={"status": status, "limit": limit},
            tenant_id=tenant_id,
        )
    except HTTPException as exc:
        if exc.status_code in _COORD_ABSENT_STATUSES:
            note, kind = _coord_unavailable(exc)
            return {
                "proposals": [],
                "total": 0,
                "unavailable": note,
                "unavailable_kind": kind,
            }
        raise


@router.post("/coord/prompt-document-proposals/{policy_proposal_id}/approve")
async def approve_prompt_document_proposal(
    policy_proposal_id: str,
    body: dict[str, Any] | None = None,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
    # Retained deliberately though its value is now unused: the dependency is
    # what enforces an authenticated ACTIVE user on this route. Removing it as
    # "dead" would weaken auth, not tidy the signature.
    current_user: UserModel = Depends(get_current_active_user_async),
) -> Any:
    """Approve a pending proposal — coord applies the edit and returns the new
    document version. Tenant-admin only.

    Only ``decision_note`` is forwarded. Coord's ``DecisionRequest`` accepts
    THAT FIELD ALONE and denies unknown fields, and coord stamps ``decided_by``
    itself from the operator context the request already carries — so sending it
    from here is not a redundant belt-and-braces, it is a hard ``400``:
    ``invalid body: unknown field `decided_by`, expected `decision_note```.
    That is what this endpoint did until 2026-09-04, which made **every** approve
    and reject click fail. Do not reintroduce it: identity is coord's to derive,
    exactly as it is on the agent-notifications door.

    Coord's 4xx (already decided, stale ``base_version``, unknown id) passes
    through verbatim — including the 404 you get before coord's Phase 5 deploy,
    which must stay visible rather than silently no-op.
    """
    return await _proxy_coord_post(
        f"{_COORD_PROPOSALS_PATH}/{quote(policy_proposal_id, safe='')}/approve",
        {"decision_note": (body or {}).get("decision_note")},
        tenant_id=tenant_id,
    )


@router.post("/coord/prompt-document-proposals/{policy_proposal_id}/reject")
async def reject_prompt_document_proposal(
    policy_proposal_id: str,
    body: dict[str, Any] | None = None,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
    # Retained for the same reason as on approve: this dependency is the
    # active-user auth check, not a value the handler reads.
    current_user: UserModel = Depends(get_current_active_user_async),
) -> Any:
    """Reject a pending proposal — the edit is never applied. Tenant-admin only.

    Same body reduction as :func:`approve_prompt_document_proposal`, and the
    same reason for it: ``decision_note`` is the only field coord's
    ``DecisionRequest`` accepts, and ``decided_by`` is coord's to stamp from the
    operator context. Sending it is a ``400``, not a courtesy.
    """
    return await _proxy_coord_post(
        f"{_COORD_PROPOSALS_PATH}/{quote(policy_proposal_id, safe='')}/reject",
        {"decision_note": (body or {}).get("decision_note")},
        tenant_id=tenant_id,
    )


@router.get("/coord/prompt-document-writes")
async def list_prompt_document_writes(
    limit: int = Query(default=40, ge=1, le=200),
    tenant_id: UUID = Depends(get_tenant_id),
) -> dict[str, Any]:
    """Recently landed prompt-document writes across the tenant, newest first —
    except that classified loosenings are never cut by the page slice.

    **Ordering, precisely.** Writes are sorted newest-first, then every write
    coord classified as widening what agents may do is lifted above the rest as
    a stable partition, and the ``limit`` slice is taken from THAT. So the page
    is "every loosening, then the most recent of the remainder" rather than
    "the most recent N". Recency order survives inside each group, and the
    client re-derives the identical partition (``_lib/writes.ts``
    ``sortWritesForFeed``), so this changes what is IN the page, not how it is
    laid out. Below the limit it is a pure reorder with no visible effect.

    The reason is not tidiness. The client promotes flagged rows to the top of
    what it received and the page tells the operator they are "marked and sorted
    to the top"; the page requests a fixed ``?limit=40`` and offers no paging.
    A loosening older than the newest forty writes would therefore be dropped
    here, promoted by nobody, and unreachable — invisible on the one surface
    built to show it. ``limited`` reports the direction of what the slice did
    drop, not only how many.

    An AGGREGATION over routes that already exist — the document list plus one
    ``/versions`` read per document — rather than a new coord surface, so it
    works against today's deployed coord and needs nothing from coord's Phase 5
    half. Each item carries ``current_version`` so the page can offer one-click
    revert (a PATCH of the older version's body through
    :func:`update_prompt_document`, which coord records as a NEW version —
    history is never rewritten).

    Writes are returned unfiltered, with ``edited_by`` verbatim, and that is
    still deliberate — but **not for the reason this docstring used to give.** It
    said the provenance tag coord stamps "is not fixed until its Phase 5 half
    lands", so filtering on a guessed prefix would silently hide writes. The
    spellings are no longer a guess: ``frontend/…/prompt-document-proposals/_lib/
    authorship.ts`` (qontinui-web#1101) pins them as a positive ALLOWLIST over
    ``session:`` / ``agent:`` / ``device:``, matching coord's own
    ``notifications::human_identity``, and classifies everything else as
    ``operator`` / ``system`` / ``unknown`` rather than folding it into either
    side. The reason the filter is absent HERE is now about where it belongs, not
    about what it would have to guess: it runs on the client over rows already on
    screen, it is off by default, and when it is on the feed states how many rows
    it hides and in which class — so a hidden write stays a counted write. A
    server-side filter can offer none of that, and its drops would be invisible.

    Two OPTIONAL per-write annotations are carried through from coord's version
    rows: ``loosening`` (the direction verdict for a write that LANDED) and
    ``notification_ref`` (the finding id that carries the author's reasoning).
    Plan ``2026-08-27-tenant-level-agent-authorable-stores.md``, Phases 2-4.
    **A key coord did not send is OMITTED here, never sent as ``null`` and never
    as ``false``** — see :func:`_write_annotations`.

    Honest partial results: a per-document versions read that fails is skipped and
    reported in ``partial`` rather than failing the whole feed, so one bad
    document cannot blank the page — and every skip is logged, so "3 of 20
    documents did not return their history" is greppable rather than a dead end.
    An absent annotation is NOT such a failure: it is the ordinary shape of a
    coord build that predates the classification, and must never push a document
    into ``failed``.
    """
    try:
        listing = await _proxy_coord_get("/coord/prompt-documents", tenant_id=tenant_id)
    except HTTPException as exc:
        if exc.status_code in _COORD_ABSENT_STATUSES:
            return {
                "writes": [],
                "total": 0,
                "unavailable": (
                    f"coord did not answer the document list (HTTP {exc.status_code})."
                ),
                # The document list ships in today's coord, so a 404 here is not
                # the benign pre-deploy window the proposals route sees — every
                # failure of this read means coord is genuinely not answering.
                "unavailable_kind": "unreachable",
            }
        raise

    documents: list[dict[str, Any]] = []
    degraded: str | None = None
    if isinstance(listing, dict):
        raw = listing.get("documents")
        documents = (
            [d for d in raw if isinstance(d, dict)] if isinstance(raw, list) else []
        )
        note = listing.get("degraded")
        degraded = note if isinstance(note, str) else None

    documents.sort(key=lambda d: _parse_iso(d.get("updated_at")), reverse=True)
    truncated = len(documents) - _WRITE_FEED_DOCUMENT_CEILING
    if truncated > 0:
        documents = documents[:_WRITE_FEED_DOCUMENT_CEILING]

    results = await _fetch_versions_bulk(documents, tenant_id)

    writes: list[dict[str, Any]] = []
    failed = 0
    for doc, result in zip(documents, results, strict=True):
        if not isinstance(result, dict):
            failed += 1
            continue
        current_version = result.get("current_version")
        label = doc.get("description") or doc.get("name")
        # Computed once per document: it is the document's state, identical on
        # every one of its write rows.
        doc_state = _document_state_annotations(doc)
        for version in result.get("versions") or []:
            if not isinstance(version, dict):
                continue
            writes.append(
                {
                    "kind": doc.get("kind"),
                    "name": doc.get("name"),
                    "label": label,
                    "version_number": version.get("version_number"),
                    "change_note": version.get("description"),
                    "edited_by": version.get("edited_by"),
                    "created_at": version.get("created_at"),
                    "current_version": current_version,
                    # Spread LAST and built by membership, not by `.get` — the
                    # fixed literal above is exactly the shape that cannot
                    # express "this key was not served".
                    **_write_annotations(version, doc),
                    **doc_state,
                }
            )

    writes.sort(key=lambda w: _parse_iso(w.get("created_at")), reverse=True)
    # Newest-first, then classified loosenings lifted above it as a stable
    # partition, and only THEN sliced — so the page cut cannot drop the writes
    # this feed exists to show. See :func:`_promote_flagged`.
    page = _promote_flagged(writes)[:limit]
    response: dict[str, Any] = {"writes": page, "total": len(writes)}
    if degraded:
        response["degraded"] = degraded
    if failed:
        # Denominator is the documents actually READ (post-ceiling), which is
        # what the ratio describes; the ``truncated`` caveat below owns the ones
        # that were never attempted.
        response["partial"] = (
            f"{failed} of the {_plural(len(documents), 'document')} read did not "
            "return their history; their writes are missing from this feed."
        )
    if truncated > 0:
        response["truncated"] = (
            f"{_plural(truncated, 'document')} beyond the "
            f"{_WRITE_FEED_DOCUMENT_CEILING}-document ceiling {'were' if truncated != 1 else 'was'} "
            "not read; writes belonging to them are missing from this feed."
        )
    # The limit slice drops writes too, and a silent drop here would be
    # indistinguishable from the ceiling case that gets a banner. What it drops
    # is now reported by DIRECTION as well as by count — see
    # :func:`_limited_caveat`.
    if len(writes) > limit:
        response["limited"] = _limited_caveat(writes, page, limit)
    return response


# ---------------------------------------------------------------------------
# Findings — `GET /operations/coord/findings` → coord `GET /coord/findings`
#
# Backs `/admin/coord/findings`, the reader the landed-write feed's
# `finding_only` reasoning reference links into. A document CREATE (v1) never
# emits a notification — coord's `notify_document_version_change` says why — so
# its `notification_ref` is a coord finding id with no notice to open, and
# before this route the console could only print the uuid.
#
# Plan `2026-09-15-the-console-names-a-finding-it-cannot-open`, Phase 2.
#
# **Verbatim forward, and the refusal is coord's.** Every one of coord's six
# accepted keys — `finding_id`, `resource_keys`, `topic`, `kind`, `limit`,
# `triaged` — is declared here and forwarded ONLY when the caller set it, the
# shape `get_coord_notifications` established. The id and the string filters
# are NOT re-validated at this hop: coord answers an unknown key with a typed
# `400 {"error": "unknown_query_parameter", "unknown": [...], "accepted": [...]}`
# and a malformed id with `invalid_query_parameter`, and a second validator here
# would either shadow that message with a duller one or drift from it. The two
# TYPED params are the exception, exactly as on the notifications sibling:
# FastAPI parses `limit` as an int and `triaged` as a bool, so `limit=abc` is a
# 422 here, and coord's third triage spelling `any` is expressed by OMITTING the
# key (coord's own default) rather than by sending it. FastAPI
# ignores query keys it does not declare, so an unknown key never reaches coord
# through this route — which is why the page sends none.
#
# `resource_keys` is a LIST so a repeated key stays repeated on the wire
# (`httpx.QueryParams` encodes a sequence as `?resource_keys=a&resource_keys=b`,
# the same property the alerts proxy relies on). A single comma-joined value
# arrives as one element and is forwarded byte-identically, so both spellings
# reach coord exactly as the caller sent them.
# ---------------------------------------------------------------------------


@router.get("/coord/findings")
async def get_coord_findings(
    finding_id: str | None = Query(
        default=None,
        description=(
            "Read ONE finding by id. Coord serves the row even when it is past "
            "``expires_at`` — expiry is a fact about the row, not a reason to "
            "hide it — and answers another tenant's id, or no such id, with an "
            "EMPTY PAGE rather than a 404."
        ),
    ),
    resource_keys: list[str] | None = Query(
        default=None,
        description="Repeatable. Restrict to findings tagged with these resource keys.",
    ),
    topic: str | None = Query(default=None, description="Filter by finding topic."),
    kind: str | None = Query(default=None, description="Filter by finding kind."),
    limit: int | None = Query(
        default=None,
        description=(
            "Page size. Forwarded verbatim — coord owns the default and the clamp."
        ),
    ),
    triaged: bool | None = Query(
        default=None,
        description=(
            "Restrict to findings that have (``true``) or have not (``false``) "
            "been triaged. ``false`` deliberately excludes durable dossier heads "
            "and fleet-infrastructure rows, so a count under it is NARROWER than "
            "the unfiltered total by design."
        ),
    ),
    cursor: str | None = Query(
        default=None,
        description=(
            "Resume a keyset walk: pass the previous response's ``next_cursor`` "
            "back verbatim, under the SAME filters. Forwarded verbatim — coord "
            "owns the codec, and a malformed or foreign cursor is coord's typed "
            "400 ``invalid_query_parameter`` naming ``cursor``."
        ),
    ),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return ``coord.findings`` rows for the calling operator's tenant.

    Every answer is a PAGE of the corpus, never the corpus: coord's envelope
    carries ``truncated`` / ``bound_kind`` / ``next_cursor``, and the response's
    ``next_cursor`` feeds this route's ``cursor`` parameter to fetch the next
    page (a malformed one is coord's 400, re-raised verbatim). Without that
    pass-through a client following ``next_cursor`` would be served page 1
    forever.

    Response envelope mirrors coord's:
    ``{"available", "count", "findings": [...], "finding_id_applied",
    "kind_applied", "limit", "resource_keys_applied" (a COUNT),
    "resource_keys_truncated", "triaged_applied" ("any" | "false" | "true")}``,
    plus ``kind_excluded`` / ``scope_restricted`` on a ``triaged=false`` read.
    The ``*_applied`` echoes are what let the page say which filter coord
    actually honoured rather than which one it was asked for — a filter coord
    dropped is otherwise invisible.

    **There is no ``expired`` boolean.** Expiry is derived client-side from
    ``expires_at``, and it has to be: a ``kind=dossier`` row is a durable
    dossier head carrying a 100-year TTL, so a server-side "expiring" flag
    would be true of every row that never expires in practice.

    Degrade rather than 502. coord's ``/coord/findings`` route is on coord's
    ``main`` (since 2026-09-20), so a 404 here means the DEPLOYED coord predates
    it or a routing fault, and must read as "not answering", never as an empty
    findings store. Same ``unavailable`` / ``unavailable_kind`` pair the
    landed-write feed uses.

    coord ALSO answers ``200 {"available": false}`` when ``coord.findings`` is
    not provisioned, and says that must read as UNKNOWN. The page branches on
    ``unavailable`` alone, so that answer is given the same degrade pair here
    (``unavailable_kind: "unprovisioned"``) — otherwise a store coord just said
    it cannot read would render as "0 findings".
    """
    params: dict[str, Any] = {}
    if finding_id is not None:
        params["finding_id"] = finding_id
    if resource_keys:
        params["resource_keys"] = resource_keys
    if topic is not None:
        params["topic"] = topic
    if kind is not None:
        params["kind"] = kind
    if limit is not None:
        params["limit"] = limit
    if triaged is not None:
        params["triaged"] = triaged
    if cursor is not None:
        params["cursor"] = cursor
    try:
        body = await _proxy_coord_get(
            "/coord/findings", params=params or None, tenant_id=tenant_id
        )
    except HTTPException as exc:
        if exc.status_code in _COORD_ABSENT_STATUSES:
            return {
                "available": False,
                "count": 0,
                "findings": [],
                # The bounded-read envelope coord serves on every answer,
                # spelled as UNKNOWN: an absent key would read as falsy, and
                # `truncated` missing reads as "complete" to a careless client.
                "truncated": None,
                "bound_kind": "unknown",
                "next_cursor": None,
                "total": None,
                "shown": 0,
                # null, not the caller's request: `limit` means the cap coord
                # APPLIED, and no page was read here, so no cap was applied.
                # Echoing the request (or clamping it locally) would state a cap
                # coord never used, and a local clamp would copy coord's range.
                "limit": None,
                "filter_narrowed": None,
                "enumerate_via": None,
                "unavailable": (
                    "coord's findings reader is not answering — its "
                    "`/coord/findings` route returned 404, so the deployed "
                    "coord predates it or the route is misrouted. Findings "
                    "cannot be listed, which is not the same as there being none."
                    if exc.status_code == 404
                    else (
                        "coord did not answer the findings store "
                        f"(HTTP {exc.status_code})."
                    )
                ),
                "unavailable_kind": (
                    "not_deployed" if exc.status_code == 404 else "unreachable"
                ),
            }
        raise
    if (
        isinstance(body, dict)
        and body.get("available") is False
        and not body.get("unavailable")
    ):
        return {
            **body,
            "unavailable": (
                "coord reports its findings store is not provisioned "
                "(`available: false`). Findings cannot be listed, which is not "
                "the same as there being none."
            ),
            "unavailable_kind": "unprovisioned",
        }
    return body


# ---------------------------------------------------------------------------
# Dossiers — `GET /operations/coord/dossiers` → coord `GET /coord/dossiers`
#
# Backs `/admin/coord/dossiers`, the list of every dossier head: filter by
# readiness, live remediation-plan state, recurrence, dates and slug; sort;
# page with a keyset cursor. Plan
# `2026-10-03-dossier-query-door-filters-sort-cursor`, Phase 5. coord's door is
# `findings::dossiers::get_dossiers` (qontinui-coord#3421), the operator twin of
# the agent door `GET /coord/agent-dossiers` and the MCP tool
# `coord_list_dossiers`; all three run one `dossiers_answer`.
#
# **Verbatim forward, and the refusal is coord's** — the same contract as the
# findings proxy above. Every one of coord's eighteen accepted keys
# (`DOSSIER_QUERY_KEYS`) is declared here and forwarded ONLY when the caller set
# it. The string and date values are not re-validated at this hop: coord answers
# a malformed value with a typed `400 invalid_query_parameter` and a foreign or
# stale cursor with `400 cursor_malformed`, and a second validator here would
# drift from coord's. The typed params (`limit`, `recurrence_min/max`,
# `has_open_remediation`, `include_body`) are parsed by FastAPI, so a
# non-integer `limit` is a 422 here. `readiness` and `remediation_state` are
# LISTS, so a repeated key stays repeated on the wire, which coord accepts as
# well as a comma-joined value.
#
# Degrade rather than 502, exactly as the findings proxy: a coord that predates
# the door answers 404, and that must read as "not answering", never as an
# empty dossier list. coord's own `200 {"available": false}` (store not
# provisioned) gets the same degrade pair.
# ---------------------------------------------------------------------------

_COORD_DOSSIERS_PATH = "/coord/dossiers"


@router.get("/coord/dossiers")
async def get_coord_dossiers(
    readiness: list[str] | None = Query(
        default=None,
        description=(
            "Repeatable (or comma-separated). Exact readiness match; ``none`` "
            "selects heads whose readiness is NULL (UNKNOWN)."
        ),
    ),
    slug: str | None = Query(default=None, description="Exact dossier slug."),
    q: str | None = Query(
        default=None,
        description="Case-insensitive substring over slug and title.",
    ),
    recurrence_min: int | None = Query(
        default=None,
        description="Inclusive lower bound on ``recurrence_count``.",
    ),
    recurrence_max: int | None = Query(
        default=None,
        description="Inclusive upper bound on ``recurrence_count``.",
    ),
    last_seen_since: str | None = Query(default=None, description="ISO date."),
    last_seen_until: str | None = Query(default=None, description="ISO date."),
    first_seen_since: str | None = Query(default=None, description="ISO date."),
    first_seen_until: str | None = Query(default=None, description="ISO date."),
    updated_since: str | None = Query(default=None, description="ISO date."),
    updated_until: str | None = Query(default=None, description="ISO date."),
    has_open_remediation: bool | None = Query(
        default=None,
        description=(
            "Ledger-derived (free text, lags the plan); ``remediation_state`` "
            "is the live one."
        ),
    ),
    remediation_state: list[str] | None = Query(
        default=None,
        description=(
            "Repeatable. The LIVE roll-up of the dossier's remediation plans "
            "against coord's work units: none | draft | vetted | in_progress | "
            "shipped | closed | unknown."
        ),
    ),
    sort: str | None = Query(
        default=None,
        description=(
            "last_seen (coord's default) | first_seen | updated | "
            "recurrence_count | slug."
        ),
    ),
    order: str | None = Query(default=None, description="desc (default) | asc."),
    limit: int | None = Query(
        default=None,
        description=(
            "Page size. Forwarded verbatim — coord owns the default and the clamp."
        ),
    ),
    cursor: str | None = Query(
        default=None,
        description=(
            "The previous answer's ``next_cursor``, verbatim, under the SAME "
            "filters and sort. A foreign or stale one is coord's typed 400."
        ),
    ),
    include_body: bool | None = Query(
        default=None,
        description="``true`` adds each head's body (coord caps the page at 20).",
    ),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return one page of dossier heads for the calling operator's tenant.

    The body is coord's, verbatim: ``{"dossiers": [...], "facets":
    {"readiness", "remediation_state"}, "facets_scope", "dedup",
    "*_applied" echoes, ...}`` plus the bounded-read envelope (``available``,
    ``count``, ``truncated``, ``bound_kind``, ``next_cursor``, ``total``,
    ``shown``, ``limit``, ``filter_narrowed``, ``enumerate_via``). The tenant
    is coord's to resolve from the forwarded bearer; nothing in the request
    names it.

    Degraded answers carry every envelope key as UNKNOWN (``null``), ``facets``
    as ``null`` and ``dossiers`` empty, plus ``unavailable`` /
    ``unavailable_kind`` — a page reading that body must say "could not read",
    never "no dossiers".
    """
    params: dict[str, Any] = {}
    if readiness:
        params["readiness"] = readiness
    if slug is not None:
        params["slug"] = slug
    if q is not None:
        params["q"] = q
    if recurrence_min is not None:
        params["recurrence_min"] = recurrence_min
    if recurrence_max is not None:
        params["recurrence_max"] = recurrence_max
    for key, value in (
        ("last_seen_since", last_seen_since),
        ("last_seen_until", last_seen_until),
        ("first_seen_since", first_seen_since),
        ("first_seen_until", first_seen_until),
        ("updated_since", updated_since),
        ("updated_until", updated_until),
    ):
        if value is not None:
            params[key] = value
    if has_open_remediation is not None:
        params["has_open_remediation"] = has_open_remediation
    if remediation_state:
        params["remediation_state"] = remediation_state
    if sort is not None:
        params["sort"] = sort
    if order is not None:
        params["order"] = order
    if limit is not None:
        params["limit"] = limit
    if cursor is not None:
        params["cursor"] = cursor
    if include_body is not None:
        params["include_body"] = include_body
    try:
        body = await _proxy_coord_get(
            _COORD_DOSSIERS_PATH, params=params or None, tenant_id=tenant_id
        )
    except HTTPException as exc:
        if exc.status_code in _COORD_ABSENT_STATUSES:
            return {
                "available": False,
                # null, not 0: nothing was counted.
                "count": None,
                "dossiers": [],
                # UNKNOWN, not zero: no facet was counted.
                "facets": None,
                "truncated": None,
                "bound_kind": "unknown",
                "next_cursor": None,
                "total": None,
                "shown": 0,
                # null, not the caller's request: no page was read, so no cap
                # was applied (the findings proxy's reasoning).
                "limit": None,
                "filter_narrowed": None,
                "enumerate_via": None,
                "unavailable": (
                    "coord's dossier door is not answering — its "
                    "`/coord/dossiers` route returned 404, so the deployed "
                    "coord predates it or the route is misrouted. Dossiers "
                    "cannot be listed, which is not the same as there being none."
                    if exc.status_code == 404
                    else (
                        "coord did not answer the dossier door "
                        f"(HTTP {exc.status_code})."
                    )
                ),
                "unavailable_kind": (
                    "not_deployed" if exc.status_code == 404 else "unreachable"
                ),
            }
        raise
    if (
        isinstance(body, dict)
        and body.get("available") is False
        and not body.get("unavailable")
    ):
        return {
            **body,
            "unavailable": (
                "coord reports its findings store is not provisioned "
                "(`available: false`). Dossiers cannot be listed, which is not "
                "the same as there being none."
            ),
            "unavailable_kind": "unprovisioned",
        }
    return body


# ---------------------------------------------------------------------------
# Verification metrics — `GET /operations/coord/verification/metrics`
#                      → coord `GET /coord/verification/metrics`
#
# Backs the overview's "Can I trust 'done'?" tile and its drill-down at
# `/admin/coord/verification`. Plan
# `2026-09-20-trust-calibration-and-independent-verification-coverage-are-measured-continuously`,
# Phase 5 (web half).
#
# **A pass-through that never manufactures an answer.** coord's body is ONE
# object — trust calibration (Wilson+fpc), independent-verification coverage,
# unknowns, the pre-land review record beside coverage, the sampling posture,
# the lane's freshness and a 12-week series — and its "could not look" answer
# is already a body of its own (`200 {"degraded": true, "reason", …}` with
# every number `null`). Both are forwarded byte-for-byte. Every NON-2xx is an
# error here too, never a `200` with an empty or zeroed body: a tile that read
# `{}` as "no verifications" would render the stale-green this surface exists
# to rule out. That is the opposite of the findings proxy above, which
# converts an absent coord into a `200` degrade envelope; this page renders
# its own "could not look" from the error instead, so no envelope is needed
# and none can be mistaken for data.
#
# One status IS rewritten: coord's `401` / `403`. The web backend forwards the
# operator's Cognito bearer, and qontinui-coord 3088dc5d mounted this door on
# a `require_jwt` sub-router (device / agent JWT only), which refuses that
# bearer. Passed through as a `401`, the frontend http client would treat it
# as a spent session and run its token-refresh branch on every tile read. It
# is re-raised as a `502` whose detail names the refusal, so the page says
# "could not look — coord refused the operator's credential" and nothing about
# the user's own session changes.
# ---------------------------------------------------------------------------

_COORD_VERIFICATION_METRICS_PATH = "/coord/verification/metrics"


@router.get("/coord/verification/metrics")
async def get_coord_verification_metrics(
    window: str | None = Query(
        default=None,
        description=(
            "``<days>d`` (e.g. ``28d``), 1..=365. Forwarded verbatim — coord "
            "owns the default (28d) and answers a malformed value with a "
            "typed 422, which is passed through."
        ),
    ),
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """Return coord's verification metrics object for the operator's tenant.

    The tenant is coord's to resolve from the forwarded bearer; nothing from
    the request names it. The body is coord's, verbatim — including the
    ``degraded: true`` answer, which the page renders as "could not look".
    """
    params = {"window": window} if window is not None else None
    try:
        return await _proxy_coord_get(
            _COORD_VERIFICATION_METRICS_PATH, params=params, tenant_id=tenant_id
        )
    except CoordTransportUnavailable:
        raise
    except HTTPException as exc:
        if exc.status_code in (401, 403):
            raise refusal_error(
                502,
                RefusalCode.credential_rejected,
                NextActionKind.report_defect,
                (
                    f"coord refused the operator's credential on "
                    f"{_COORD_VERIFICATION_METRICS_PATH} (HTTP {exc.status_code}): "
                    f"{exc.detail}"
                ),
                discriminator="coord_verification_metrics_credential_refused",
                glossary_terms=[GlossaryTerm.coord],
            ) from exc
        raise


# ---------------------------------------------------------------------------
# Operator verdict labels — two doors behind the drill-down's one-click
# "Did this hold up? Yes · No · Can't tell":
#
#   `GET  /operations/coord/verification/label-sample`
#        → coord `GET  /coord/verification/label-sample`
#   `POST /operations/coord/verification/labels`
#        → coord `POST /coord/verification/labels`
#
# Plan
# `2026-10-11-reverify-verdicts-are-source-bound-tree-checked-and-judge-agreement-is-measured`,
# Phase 4 (web half). What coord does behind both doors is the label-door
# contract of that plan's Phases 3–4, stated here as the contract this proxy is
# written against — not as a description of a deployed coord:
#
# - the SAMPLE door answers a fixed, server-chosen weekly sample of up to three
#   verdicts of both polarities, each with any operator label it already
#   carries, and answers an unreadable store with `503 label_sample_unreadable`
#   rather than an empty list;
# - the LABEL door derives `labelled_by` and the tenant from the authenticated
#   identity, accepts an `operator` label only from an operator principal
#   (`403 operator_principal_required`), copies the verifier's verdict from the
#   referenced row, and answers `201` with the row, `409 duplicate_label`
#   (naming the existing row's `id`), `404 verification_not_found` or `422`.
#
# What this proxy itself guarantees:
#
# - **The operator's own principal is what labels.** The operator's Cognito
#   bearer is forwarded (`_tenant_headers`), exactly as the metrics proxy
#   does. Nothing in either request names a tenant or a labeller.
# - **The label body is pinned to the operator source.** `label_source` must
#   be `"operator"` and the model forbids every other field, so this door
#   cannot write a `seeded` or `consequence` case: only `{label_source,
#   verification_id, truth}` reaches coord.
# - **coord's answer passes through with its status** (`_proxy_coord_verbatim`)
#   — including a `404` from a coord that predates a door, which the page
#   renders as "unavailable", never as "nothing to label". The one rewrite is
#   the metrics proxy's: a coord `401` (coord refused the operator's
#   credential) is re-raised as a named `502` rather than a `401` that would
#   send the frontend into its session-refresh branch.
# ---------------------------------------------------------------------------

_COORD_VERIFICATION_LABELS_PATH = "/coord/verification/labels"
_COORD_VERIFICATION_LABEL_SAMPLE_PATH = "/coord/verification/label-sample"


def _reraise_coord_credential_refusal(resp: JSONResponse, path: str) -> None:
    """A coord ``401`` on a label door becomes the named ``502`` (see above)."""
    if resp.status_code != 401:
        return
    raise refusal_error(
        502,
        RefusalCode.credential_rejected,
        NextActionKind.report_defect,
        (
            f"coord refused the operator's credential on {path} (HTTP 401): "
            f"{bytes(resp.body).decode(errors='replace')}"
        ),
        discriminator="coord_verification_label_credential_refused",
        glossary_terms=[GlossaryTerm.coord],
    )


@router.get("/coord/verification/label-sample")
async def get_coord_verification_label_sample(
    tenant_id: UUID = Depends(get_tenant_id),
) -> JSONResponse:
    """Return this week's verdicts for the operator to label.

    coord's body is forwarded verbatim with its status: ``{iso_week,
    population_cutoff, verdicts: [...]}``, or its typed refusal.
    """
    resp = await _proxy_coord_verbatim(
        "GET", _COORD_VERIFICATION_LABEL_SAMPLE_PATH, tenant_id=tenant_id
    )
    _reraise_coord_credential_refusal(resp, _COORD_VERIFICATION_LABEL_SAMPLE_PATH)
    return resp


class OperatorVerificationLabelRequest(BaseModel):
    """Body for ``POST /operations/coord/verification/labels``.

    ``truth`` is the operator's answer to "Did this hold up?": ``holds``
    (Yes), ``fails`` (No) or ``cannot_tell`` (Can't tell). ``verification_id``
    names the verdict row (``coord.work_unit_verifications.id``) being judged.
    """

    model_config = ConfigDict(extra="forbid")

    label_source: Literal["operator"]
    verification_id: UUID
    truth: Literal["holds", "fails", "cannot_tell"]


@router.post("/coord/verification/labels", status_code=201)
async def post_coord_verification_label(
    body: OperatorVerificationLabelRequest,
    tenant_id: UUID = Depends(get_tenant_id),
) -> JSONResponse:
    """Record the operator's label on one verification verdict.

    Forwards ``{label_source: "operator", verification_id, truth}`` with the
    operator's bearer; coord's status and body come back verbatim (see the
    section comment), except a coord ``401``.
    """
    resp = await _proxy_coord_verbatim(
        "POST",
        _COORD_VERIFICATION_LABELS_PATH,
        tenant_id=tenant_id,
        json_body={
            "label_source": body.label_source,
            "verification_id": str(body.verification_id),
            "truth": body.truth,
        },
    )
    _reraise_coord_credential_refusal(resp, _COORD_VERIFICATION_LABELS_PATH)
    return resp


@router.put("/coord/policies/system/{system_rule_id}/override")
async def put_coord_policy_override(
    system_rule_id: str,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Upsert this tenant's override of a system built-in rule (disable or
    customize). Tenant-admin only.

    Body is either ``{"disabled": true|false}`` (toggle the built-in for this
    tenant) or a full customized policy body (``name``/``kind``/``condition``/
    ``action`` + optional ``priority``/``rationale``). Coord derives the tenant
    from the bearer and returns its 4xx (validation, not-a-built-in) verbatim.
    """
    return await _proxy_coord_put(
        f"/coord/policies/system/{system_rule_id}/override",
        body,
        tenant_id=tenant_id,
    )


@router.delete("/coord/policies/system/{system_rule_id}/override")
async def delete_coord_policy_override(
    system_rule_id: str,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Revert this tenant's override of a system built-in rule. Tenant-admin only."""
    return await _proxy_coord_delete(
        f"/coord/policies/system/{system_rule_id}/override", tenant_id=tenant_id
    )


@router.get("/coord/composition-rules")
async def list_composition_rules(
    tenant_id: UUID = Depends(get_tenant_id),
) -> Any:
    """List the tenant's composition rules.

    Read-only, any authenticated tenant member (``get_tenant_id``, NOT
    ``require_coord_tenant_admin``): coord's ``GET /coord/composition-rules``
    gates on tenant MEMBERSHIP only (its ``TenantId`` extractor), not the admin
    role, and scopes the list to the caller's tenant — so the automation-rules
    read view is visible to developers. Writes below stay admin-gated.
    """
    return await _proxy_coord_get("/coord/composition-rules", tenant_id=tenant_id)


@router.post("/coord/composition-rules")
async def create_composition_rule(
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Create a composition rule. Body forwarded verbatim. Tenant-admin only.

    Coord's 4xx error bodies (e.g. 409 conflicts) pass through.
    """
    return await _proxy_coord_post(
        "/coord/composition-rules", body, tenant_id=tenant_id
    )


@router.patch("/coord/composition-rules/{composition_rule_id}")
async def update_composition_rule(
    composition_rule_id: str,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Update a composition rule. Body forwarded verbatim. Tenant-admin only."""
    return await _proxy_coord_patch(
        f"/coord/composition-rules/{composition_rule_id}",
        body,
        tenant_id=tenant_id,
    )


@router.delete("/coord/composition-rules/{composition_rule_id}")
async def delete_composition_rule(
    composition_rule_id: str,
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Delete a composition rule. Tenant-admin only."""
    return await _proxy_coord_delete(
        f"/coord/composition-rules/{composition_rule_id}", tenant_id=tenant_id
    )


# ---- Coord tenant-member management (admin-proxy) -------------------------
#
# Lets an authenticated coordination ADMIN manage coord tenant members +
# roles from the dashboard, forwarding their OWN Cognito bearer to coord
# (no separate service token). These proxy coord's ``/admin/coord/*``
# operator/group-role endpoints (``qontinui-coord/src/routes_phase3.rs``).
#
# Gate: ``require_coord_tenant_admin``. Coord's ``GET /admin/coord/me``
# computes ``is_admin`` as true iff the operator holds an admin/owner role
# in ANY of their tenants (routes_phase3.rs:2170-2194 — it folds every
# ``tenants[]`` row, not just the home tenant). So a Pizzeria-tenant admin
# whose HOME tenant is different is NOT wrongly 403'd at this web gate. The
# precise per-target authorization is coord's own re-check: the role
# write/delete handlers call ``caller_is_admin_in_tenant`` against the
# (possibly ``target_tenant_id``-named) target tenant and 403
# ``not_admin_in_target_tenant`` if the caller lacks admin THERE. Web gate
# (ANY-tenant admin) + coord per-target re-check is the correct pairing —
# the web layer keeps the routes from being silently open while coord
# enforces the exact target-tenant grant. Bodies pass through as
# ``dict[str, Any]``; coord validates shape + role enum and its 4xx errors
# surface verbatim.


@router.get("/coord/members")
async def get_coord_members(
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """List the caller's-tenant operators with their roles.

    Proxies coord ``GET /admin/coord/operators`` →
    ``{operators: [{operator_id, email, display_name, sso_provider,
    last_login_at, created_at, roles: [str]}]}`` (scoped to the caller's
    tenant by coord)."""
    return await _proxy_coord_get("/admin/coord/operators", tenant_id=tenant_id)


@router.post("/coord/members/{operator_id}/roles")
async def post_coord_member_role(
    operator_id: str,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Grant a role to an operator.

    Proxies coord ``POST /admin/coord/operators/{operator_id}/roles``. Body:
    ``{role, target_tenant_id?}`` (role ∈
    ``operator|agent_supervisor|admin|owner``; ``target_tenant_id`` for a
    cross-tenant grant, which coord re-checks admin-in-target for) →
    ``{ok: true}``."""
    return await _proxy_coord_post(
        f"/admin/coord/operators/{operator_id}/roles", body, tenant_id=tenant_id
    )


@router.delete("/coord/members/{operator_id}/roles")
async def delete_coord_member_role(
    operator_id: str,
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Revoke a role from an operator.

    Proxies coord ``DELETE /admin/coord/operators/{operator_id}/roles`` with
    a JSON body ``{role}`` → ``{ok: true}``. The body is forwarded on the
    DELETE via ``_proxy_coord_delete(body=...)`` (httpx ``request("DELETE",
    json=...)``); the role name is NOT dropped."""
    return await _proxy_coord_delete(
        f"/admin/coord/operators/{operator_id}/roles",
        body=body,
        tenant_id=tenant_id,
    )


# ---- Add a tenant member BY EMAIL ---------------------------------------
#
# A tenant admin adding one colleague has no way to know that colleague's
# Cognito ``sub`` + ``sso_provider`` — hand-typing one is not a workflow, it
# is a lookup the server can do. This route is that lookup plus the grant,
# so the dashboard asks for an email and a role and nothing else.
#
# The old raw proxy (``POST /coord/members``, taking a caller-chosen
# ``sso_subject``/``sso_provider`` and forwarding it untyped to coord's
# ``POST /admin/coord/operators``) is deleted, not deprecated: after this
# route shipped, nothing called it (grep over ``frontend/src`` finds only
# the GET and the role grant/revoke), and a live route where a client picks
# which Cognito identity a tenant grant lands on — bypassing this route's
# ``extra="forbid"`` — is the exact defect this route exists to close.
# coord finding 130b6938.


class _TenantMemberAddBody(BaseModel):
    """Body for ``POST /coord/tenant-members``: an email and a role. Period.

    ``extra="forbid"`` is load-bearing, not tidiness. The whole point of this
    route is that the CALLER never supplies identity-provider fields — the
    server resolves them. Accepting an ``sso_subject`` or ``sso_provider``
    here (even ignored) would re-open the surface where a client decides
    which Cognito identity a tenant grant lands on, which is exactly the
    defect this route exists to remove. A body carrying either is a 422.

    ``role`` is the two-value set a tenant admin actually grants. Coord's
    role enum is wider (``operator|agent_supervisor|admin|owner``); the extra
    two are fleet/ownership concerns that do not belong on a "add my
    colleague" form, and coord re-validates whatever is sent regardless.

    ``email`` is a plain string rather than ``EmailStr`` on purpose: Cognito
    is the authority on what its own pool accepts, and it answers a filter it
    cannot parse with an ``InvalidParameterException`` that
    ``_invalid_parameter_http`` turns into a 400 carrying AWS's real reason.
    A pydantic pre-validation would replace that specific answer with a
    generic one, and would reject addresses Cognito accepts.
    """

    model_config = ConfigDict(extra="forbid")

    email: str = Field(..., min_length=1)
    role: Literal["admin", "operator"]


def _rate_limiting_disabled() -> bool:
    """Honour the ``RATE_LIMIT_ENABLED`` kill switch on these decorators.

    ``user_limiter`` is built without ``enabled=`` (unlike ``auth_limiter``
    / ``api_limiter``), so it does not read the switch itself. Reading it
    here — per request, not at import — keeps these routes the same
    operational off-ramp every other limited route in this app has.

    Defined here rather than beside the Cognito-group limits further down
    because a decorator is evaluated at IMPORT time, in file order, and the
    route below is the first limited one in this module.
    """
    return not settings.RATE_LIMIT_ENABLED


#: Pace ceiling for ``POST /coord/tenant-members`` — the same 30/min the two
#: Cognito group member-by-email routes carry (``_GROUP_MEMBER_RATE_LIMIT``,
#: whose reasoning block sizes every limit in this module), and the same
#: reason: one call here resolves an email through ``ListUsers``, which walks
#: up to ``cognito_admin._LIST_USERS_MAX_PAGES`` (25) sequential AWS
#: round-trips inside a worker thread. Onboarding a team by hand is a dozen
#: calls; a loop is hundreds.
#:
#: Two things make it MORE load-bearing here than on those siblings, not
#: less, which is why it is not an optional nicety on a route that "only"
#: composes two coord writes:
#:
#:  * they are ``require_admin`` (platform superuser); this one is gated on
#:    tenant admin, so the caller population is every tenant's administrator
#:    rather than fleet staff;
#:  * its two answers differ on whether the email EXISTS in the pool
#:    (``added`` vs ``invite_required``), so an unbounded caller can walk an
#:    address list and read membership of the whole Cognito pool out of it.
#:
#: Its own ``scope`` for the reason the block below spells out: ``shared_limit``
#: buckets per named scope, and sharing one with the group routes would let an
#: operator's legitimate group-member work throttle their member adds (and vice
#: versa) for no reason — they are different routes with different limits to
#: reason about.
_TENANT_MEMBER_ADD_RATE_LIMIT = "30 per minute"


def _readable_coord_refusal(exc: HTTPException) -> HTTPException:
    """A structured coord refusal, with a ``message`` a human can read.

    ``structured_errors=True`` hands coord's typed body through as the
    ``HTTPException`` detail — ``{"error": "not_admin_in_target_tenant"}``.
    That is the right thing for a machine and, in PRODUCTION, bare to a
    person: ``app/main.py`` registers
    ``app.middleware.error_handler.http_exception_handler`` for every
    ``StarletteHTTPException``, and with no ``message`` key in coord's body
    it fills ``message`` with the bare ``error`` code
    (``not_admin_in_target_tenant``) — in the one field the dashboard shows
    the operator, with no sentence around it. (An older handler put a Python
    ``repr`` of the dict there.)

    So compose one. The error CODE stays the sentence's subject because it is
    the diagnostic an operator quotes; a coord ``hint``/``reason``/``detail``
    string is appended when there is one. Coord's own ``message`` is never
    overwritten — a coord that grew one is more specific than anything
    composed here.

    Scoped to this route rather than folded into ``_coord_error_detail``
    deliberately: that helper's contract is "coord's body, verbatim", and
    several suites pin the passed-through dict by exact equality.
    """
    detail = exc.detail
    if not isinstance(detail, dict):
        return exc
    existing = detail.get("message")
    if isinstance(existing, str) and existing.strip():
        return exc
    error = detail.get("error")
    if not isinstance(error, str) or not error:
        return exc
    sentence = f"coord refused this ({exc.status_code}): {error}"
    for key in ("hint", "reason", "detail"):
        extra = detail.get(key)
        if isinstance(extra, str) and extra.strip():
            sentence = f"{sentence} — {extra.strip()}"
            break
    return HTTPException(
        status_code=exc.status_code,
        detail={**detail, "message": sentence},
        headers=exc.headers,
    )


async def _proxy_coord_post_readable(
    path: str, body: dict[str, Any], *, tenant_id: UUID
) -> Any:
    """``_proxy_coord_post(structured_errors=True)`` whose refusals carry a
    sentence — see :func:`_readable_coord_refusal`."""
    try:
        return await _proxy_coord_post(
            path, body, tenant_id=tenant_id, structured_errors=True
        )
    except HTTPException as exc:
        raise _readable_coord_refusal(exc) from exc


@router.post("/coord/tenant-members")
@user_limiter.shared_limit(
    _TENANT_MEMBER_ADD_RATE_LIMIT,
    scope="coord-tenant-member-add",
    key_func=get_authorization_identifier,
    exempt_when=_rate_limiting_disabled,
)
async def post_coord_tenant_member(
    request: Request,
    body: _TenantMemberAddBody,
    tenant_id: UUID = Depends(require_coord_tenant_admin_target),
    current_user: UserModel = Depends(get_current_active_user_async),
) -> dict[str, Any]:
    """Add a person to the caller's tenant by EMAIL — no IdP fields.

    Resolves the email against the Cognito pool, then composes coord's two
    existing operator writes:

    1. ``POST /admin/coord/operators`` with the resolved ``sub`` — an upsert
       on ``(sso_provider, sso_subject)`` that never touches ``tenant_id`` on
       conflict, so it is safe for somebody who already exists in another
       tenant. It is sent with NO ``roles``: the upsert guarantees the row
       exists, it does not grant.
    2. ``POST /admin/coord/operators/{id}/roles`` with the requested role and
       an explicit ``target_tenant_id``, which coord re-checks the caller is
       admin in (``403 not_admin_in_target_tenant``).

    Answers:

    * ``{"status": "added", "operator_id", "role", "notice"}`` — they had an
      account and now hold ``role`` in this tenant. ``notice`` reports the
      "you have been given access" email, which is attempted on THIS arm
      only, and takes one of three values:

      - ``sent`` — the email reached a transport.
      - ``not_sent`` — nothing was sent and the admin should pass the news
        on themselves. Covers both a failed send and an unreadable
        prior-access check.
      - ``not_needed`` — they ALREADY had access to this tenant, so this
        grant told them nothing new and no email was sent.

      See :func:`_member_had_prior_access` for why the third value exists
      (it is what stops this route being an email-sending primitive) and
      :func:`_send_member_added_notice` for why a failed send does not fail
      the grant.
    * ``{"status": "invited", "operator_id", "role"}`` — SUPERUSER ONLY. They
      had no account (or an unaccepted invitation): the account is created
      with nothing sent, the grant is made, and only then is the invitation
      emailed. Re-adding a pending invitee re-sends it, which is how an admin
      recovers a lost or expired one.
    * ``{"status": "invitation_pending", "operator_id", "role"}`` — a tenant
      admin added somebody holding an invitation they have not accepted. The
      grant is made; nothing is sent, since sending is a superuser act. No
      ``notice`` either: a person who cannot sign in yet is owed the
      invitation, not a note about a team they cannot reach, and sending one
      would route around the superuser rule above.
    * ``{"status": "invite_required"}`` — a tenant admin named an email with
      no account. NOTHING is written or sent.
    * ``409`` — more than one account matches the email, so picking one
      would be guessing which human gets access.

    **Why creating an account is superuser-only.** Qontinui is invite-only:
    self sign-up is disabled on the pool and its PreSignUp trigger enforces an
    allowlist — for every trigger EXCEPT ``AdminCreateUser``. Every signed-in
    user is admin of their own personal tenant, so letting any tenant admin
    reach ``AdminCreateUser`` would let anybody already inside hand out
    accounts to arbitrary addresses, and send email from the product's sender
    identity to them. Operator decision, 2026-09-17: tenant admins add people
    who already have an account; creating one is a platform admin's act.

    A grant that landed without its email is a ``502`` whose ``message`` says
    exactly that, and a retry converges: the account then resolves as a
    pending invitation, the grant is idempotent, and the email is re-sent.

    Rate-limited per caller — see ``_TENANT_MEMBER_ADD_RATE_LIMIT``.
    """
    email = body.email.strip()
    if not email:
        raise HTTPException(status_code=400, detail="email must not be blank")
    may_invite = getattr(current_user, "is_superuser", False) is True

    identity = await _resolve_member_identity(email)
    if identity is None:
        if not may_invite:
            logger.info("tenant_member_add_invite_required", tenant_id=str(tenant_id))
            return {"status": "invite_required"}
        # New accounts are stored lowercase, and coord gets the same form.
        email = email.lower()
        identity = await _create_invited_identity(email)
    # Decided by the account's STATE, not by which branch produced it: a
    # raced create can hand back a colleague who has already accepted, and
    # Cognito refuses to re-send to them.
    pending = identity.status == cognito_admin.INVITATION_PENDING_STATUS

    # No cleanup if this fails after a create. A pending account with no
    # grant is inert — nobody knows its password, and the autolink only
    # targets CONFIRMED accounts — and a retry converges on it. Deleting it
    # instead could remove an account a concurrent request had just invited,
    # or orphan a grant coord committed before its response was lost.
    operator_id = await _upsert_tenant_operator(
        email=email, sub=identity.sub, tenant_id=tenant_id
    )
    # BEFORE the grant, while the question is still answerable: coord's own
    # write is what makes "did they already have access?" unanswerable
    # afterwards. Read it here and carry the answer past the grant.
    #
    # Skipped ONLY on the one arm that can never reach `added`: a pending
    # account the caller may not invite ends `invitation_pending`, always.
    # (A pending account the caller MAY invite can still end `added` —
    # `_send_member_invitation` returns it when the invitee accepts between
    # the lookup and the send — so that arm keeps the read.) Reading it on the
    # dead arm made a failed read log `tenant_member_prior_access_unreadable`
    # at ERROR for a request that went fine.
    had_access = (
        None
        if pending and not may_invite
        else await _member_had_prior_access(
            tenant_id=tenant_id, sso_subject=identity.sub
        )
    )
    await _grant_tenant_member_role(
        operator_id=operator_id, role=body.role, tenant_id=tenant_id
    )

    status = "added"
    if pending and not may_invite:
        status = "invitation_pending"
    elif pending:
        status = await _send_member_invitation(
            email=email,
            username=identity.username,
            tenant_id=tenant_id,
            operator_id=operator_id,
        )

    result: dict[str, Any] = {
        "status": status,
        "operator_id": operator_id,
        "role": body.role,
    }

    # The grant is already true here, and nothing below can change that — so
    # this line is logged BEFORE the notice rather than after it. Putting it
    # after made a record of a completed grant reachable only once an email
    # round-trip had returned, so a slow or wedged transport delayed (and a
    # crash inside the notice erased) the log line for work that had in fact
    # succeeded.
    logger.info(
        "tenant_member_add_ok",
        tenant_id=str(tenant_id),
        operator_id=operator_id,
        role=body.role,
        outcome=status,
    )

    # ONLY the `added` arm, and only when this grant actually gave them
    # something they did not already have. `invited` already emails (Cognito
    # sends the invitation with the temporary password); `invitation_pending`
    # is deliberately silent; and a re-add of somebody who already had access
    # must not claim to have given it to them again — see
    # `_member_had_prior_access` for why that is a safety property and not
    # only a copy one.
    if status == "added":
        if had_access is False:
            result["notice"] = await _send_member_added_notice(
                request=request,
                email=email,
                role=body.role,
                tenant_id=tenant_id,
                operator_id=operator_id,
                actor_id=getattr(current_user, "id", None),
            )
        elif had_access is True:
            result["notice"] = "not_needed"
        else:
            # UNKNOWN. Nothing was sent, and the honest thing to tell the
            # admin is the same as a failed send: pass the news on yourself.
            # WARNING, not ERROR: the unreadable read already logged its own
            # ERROR (`tenant_member_prior_access_unreadable`); this line is the
            # consequence of that one event, not a second fault.
            logger.warning(
                "tenant_member_added_notice_skipped_unknown_prior_access",
                tenant_id=str(tenant_id),
                operator_id=operator_id,
            )
            result["notice"] = "not_sent"
        logger.info(
            "tenant_member_add_notice",
            tenant_id=str(tenant_id),
            operator_id=operator_id,
            notice=result["notice"],
        )
    return result


async def _resolve_member_identity(email: str) -> cognito_admin.CognitoIdentity | None:
    """The one account for ``email``, or ``None``; more than one is a ``409``.

    Case needs no second lookup: measured 2026-09-17 against the live pool,
    the ``ListUsers`` ``email =`` filter matched a stored lowercase address
    queried in upper case. A case-variant twin therefore surfaces here as two
    matches — ambiguity — rather than as a miss that would create a duplicate.
    (Only that direction was measurable: no stored address had mixed case.)
    """
    try:
        return await asyncio.to_thread(cognito_admin.resolve_identity_for_email, email)
    except CognitoAmbiguousEmailError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except CognitoInvalidParameterError as exc:
        # Ordering is load-bearing — see `_invalid_parameter_http`.
        raise _invalid_parameter_http(exc) from exc
    except CognitoAdminError as exc:
        raise _cognito_http_error(
            exc,
            log_event="tenant_member_email_resolve_failed",
            fallback_detail="Could not resolve user by email.",
            email=email,
        ) from exc


async def _create_invited_identity(email: str) -> cognito_admin.CognitoIdentity:
    """Create the account for an email nobody holds — sending nothing.

    ``email`` arrives lowercased: this pool predates Cognito's
    case-insensitive usernames, so one stored form keeps a later exact
    username lookup predictable.

    A ``UsernameExistsException`` means a concurrent request created the
    account between the lookup and the create, so it is resolved again
    rather than reported as a failure.
    """
    try:
        try:
            return await asyncio.to_thread(cognito_admin.create_invited_user, email)
        except CognitoUserExistsError:
            raced = await asyncio.to_thread(
                cognito_admin.resolve_identity_for_email, email
            )
            if raced is None:
                raise CognitoAdminError(
                    "Cognito reported the account exists but no account "
                    f"carries the email {email}"
                ) from None
            return raced
    except CognitoAmbiguousEmailError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except CognitoInvalidParameterError as exc:
        raise _invalid_parameter_http(exc) from exc
    except CognitoAdminError as exc:
        raise _cognito_http_error(
            exc,
            log_event="tenant_member_invite_create_failed",
            fallback_detail="Could not create the invited account.",
            email=email,
        ) from exc


async def _upsert_tenant_operator(*, email: str, sub: str, tenant_id: UUID) -> str:
    """Coord's operator upsert; returns the ``operator_id``. Grants nothing.

    Split out of the old ``_grant_tenant_member`` so the caller has the
    ``operator_id`` — which only this call mints — BEFORE the role grant
    happens. :func:`_member_had_prior_access` needs both, and needs to run
    while "did they already have access?" is still answerable.
    """
    created = await _proxy_coord_post_readable(
        "/admin/coord/operators",
        {"email": email, "sso_subject": sub, "sso_provider": "cognito"},
        tenant_id=tenant_id,
    )
    operator_id = created.get("operator_id") if isinstance(created, dict) else None
    if not isinstance(operator_id, str) or not operator_id:
        logger.error("tenant_member_add_no_operator_id", response=created)
        raise HTTPException(
            status_code=502,
            detail="coord accepted the operator upsert but returned no operator_id",
        )
    return operator_id


async def _grant_tenant_member_role(
    *, operator_id: str, role: str, tenant_id: UUID
) -> None:
    """Coord's role grant, with the explicit target tenant it re-checks."""
    await _proxy_coord_post_readable(
        f"/admin/coord/operators/{quote(operator_id, safe='')}/roles",
        {"role": role, "target_tenant_id": str(tenant_id)},
        tenant_id=tenant_id,
    )


async def _member_had_prior_access(*, tenant_id: UUID, sso_subject: str) -> bool | None:
    """Did this person already have access to this tenant BEFORE this call?

    ``True`` they did, ``False`` this grant is their first, ``None`` we could
    not establish it. The caller sends the notice ONLY on ``False``.

    **Why it exists.** Coord's role grant answers a bare ``{"ok": true}``:
    ``insert_operator_role`` upserts and ``post_operator_grant_role`` reports
    nothing about whether a row appeared, so the response cannot distinguish
    a grant that changed state from one that was already true. Without this
    the notice fires on EVERY submit and tells somebody who has had access
    since June that they have just been given it.

    **Why it is an HTTP read and not a SQL one.** An earlier version of this
    helper answered the same question with two ``EXISTS`` against
    ``coord.operator_roles`` and ``coord.operator_audit`` over this request's
    own database session. That is a breach of an architectural invariant this
    repo enforces in CI: web makes ZERO direct reads of coord's Postgres
    schema, everything it reads from coord comes over coord's HTTP API, and
    ``tests/test_coord_schema_boundary_guard.py`` keeps
    ``READ_BOUNDARY_CLOSED`` EMPTY precisely so that emptiness is the
    invariant. The fix is this function, not an allowlist entry — widening a
    closed boundary to make its guard pass is the exact failure the guard is
    built to prevent.

    **The read.** ``GET /admin/coord/operators?sso_subject=…`` through the
    same proxy helper every other coord interaction in this module uses.
    Narrowing by the subject Cognito already resolved keeps it to one row
    rather than the whole tenant, and the subject is the right key: it is
    IdP-issued and unique on ``(sso_provider, sso_subject)``, whereas
    ``coord.operators.email`` is neither unique nor immutable.

    **How it degrades, and in which direction.** Coord's route was once
    scoped ``WHERE o.tenant_id = $1`` — the operator's HOME tenant — so a
    colleague homed in a DIFFERENT tenant was not listed even while holding a
    role here, and this check under-reported for exactly that population. That
    widening has LANDED and is deployed: coord ``main`` carries it as
    ``653cb37``, and the members route was verified against production on
    2026-09-24 returning a cross-home role-holder. This text used to name
    coord PR 2224 as the pending fix; that PR was CLOSED rather than merged
    and the work reached main through the route-around in coord PR 2409, so
    do not go looking for 2224 in the merge history.

    The one-sided property is kept deliberately, because it holds for ANY
    reason a row is missing rather than only for the one that is now fixed: a
    row absent from the answer can cost a duplicate notice to somebody who
    already had access, and can never wrongly SUPPRESS one, because only a
    listed row carrying a role is read as positive evidence.

    **What this is worth, stated honestly.** "They do not currently hold a
    role in this tenant." That collapses the repeated-add case, which is the
    product requirement. It does NOT survive a revoke: revoke then re-add
    sends again, where the earlier audit-table version would have stayed
    silent. It is also read-then-act with no atomicity, so concurrent
    submits can all read ``False`` and all send — which the SQL version did
    not fix either. Treat it as "collapses the repeated add", not as an
    exactly-once guarantee.

    ``None`` on any failure, and the caller treats it as "do not send". That
    is the safe direction: a missed courtesy email costs one sentence telling
    the admin to pass the news on themselves, while sending on an
    unestablished check restores the unbounded behaviour.
    """
    try:
        payload = await _proxy_coord_get(
            "/admin/coord/operators",
            params={"sso_subject": sso_subject},
            tenant_id=tenant_id,
        )
    except Exception as exc:  # noqa: BLE001 - an unreadable check is UNKNOWN
        logger.error(
            "tenant_member_prior_access_unreadable",
            tenant_id=str(tenant_id),
            error=str(exc),
            error_type=type(exc).__name__,
        )
        return None

    operators = payload.get("operators") if isinstance(payload, dict) else None
    if not isinstance(operators, list):
        # A 200 whose body is not the documented shape is UNKNOWN, never an
        # empty membership: reading a missing list as "they are new here"
        # would send on every call the moment coord's response shape drifted.
        logger.error(
            "tenant_member_prior_access_unreadable",
            tenant_id=str(tenant_id),
            error="coord returned no operators list",
        )
        return None

    for operator in operators:
        if not isinstance(operator, dict):
            continue
        if operator.get("sso_subject") != sso_subject:
            # Coord filters server-side; this only guards against a build
            # that ignores the parameter and answers with the whole tenant.
            continue
        roles = operator.get("roles")
        # ANY role means they already had access to this team. A colleague
        # being promoted from Developer to Administrator has already been
        # told about it, so this must not narrow by the role being granted.
        return bool(isinstance(roles, list) and roles)
    return False


async def _send_member_invitation(
    *, email: str, username: str, tenant_id: UUID, operator_id: str
) -> str:
    """Send the invitation for a granted, pending account; return the status.

    ``added`` when Cognito says the invitation was accepted between the
    lookup and the send — the person is in, and telling the admin otherwise
    would send them chasing an email nobody needs.
    """
    try:
        await asyncio.to_thread(cognito_admin.send_invitation, username)
    except CognitoAdminError as exc:
        if exc.aws_error_code == "UnsupportedUserStateException":
            logger.info(
                "tenant_member_invitation_already_accepted", operator_id=operator_id
            )
            return "added"
        logger.error(
            "tenant_member_invitation_not_sent",
            tenant_id=str(tenant_id),
            operator_id=operator_id,
            error=str(exc),
        )
        raise HTTPException(
            status_code=502,
            detail={
                "error": "invitation_not_sent",
                "message": (
                    f"{email} was given access, but the invitation email "
                    "could not be sent, so they have no way to sign in "
                    "yet. Add them again to retry sending it."
                ),
            },
        ) from exc
    return "invited"


async def _member_tenant_display_name(request: Request, tenant_id: UUID) -> str | None:
    """The tenant's human-readable name, or ``None`` if there isn't one.

    Cheap by construction: ``get_coord_identity`` memoizes the parsed
    ``/admin/coord/me`` payload on ``request.state``, and
    :func:`require_coord_tenant_admin_target` has already paid for it on this
    request — so this adds no coord round-trip.

    ``None`` on every failure, including a name that is really an identifier.
    The composer renders that as "a team", which is the point: a UUID in front
    of a person is not a name, and an email that shows one reads like a
    phishing attempt rather than like a colleague adding them to a project.
    """
    try:
        identity = await get_coord_identity(request)
    except Exception as exc:  # noqa: BLE001 - a name is a nicety, never a failure
        logger.info("tenant_member_notice_name_unresolved", error=str(exc))
        return None
    for tenant in identity.tenants:
        if tenant.tenant_id != tenant_id:
            continue
        # `display_name` is the tenant's human-chosen name and is `None` on a
        # coord that predates the field or a tenant that never got one, so the
        # slug is the documented fallback (see `CoordTenant`).
        name = (tenant.display_name or tenant.slug or "").strip()
        if not name:
            return None
        try:
            UUID(name)
        except (ValueError, AttributeError, TypeError):
            return name
        return None
    return None


_member_added_composer_cache: MemberAddedNoticeComposer | None = None


def _member_added_notice_composer() -> MemberAddedNoticeComposer:
    """The one composer for this process — and the one seam tests patch.

    Cached because ``EmailTransportService()`` builds a boto3 SES client, and
    building one per request is both wasteful and a per-request chance to pay
    credential-resolution latency on a path that is already waiting on a
    network send.

    Only a HEALTHY composer is cached. ``EmailTransportService.__init__``
    swallows a failed SES client build and leaves ``ses_client = None``, so an
    unconditional cache (the ``lru_cache`` this replaced) pinned one transient
    failure for the life of the process: every later notice fell to SMTP or
    ``not_sent`` until a restart. A composer whose SES client did not build is
    returned for this request and rebuilt on the next one.

    It is a FACTORY rather than a construction at the call site for a reason
    that only shows up in tests: Python evaluates arguments before it calls
    anything, so patching ``MemberAddedNoticeComposer`` does NOT stop
    ``MemberAddedNoticeComposer(EmailTemplateService(), EmailTransportService())``
    from constructing a real transport — and therefore a real boto3 client —
    on every test that drives the ``added`` arm. Patching this function stops
    all of it, because the construction lives inside the thing being
    replaced.

    ``get_feedback_composer`` in ``app/api/v1/endpoints/feedback.py`` shares
    the "a factory owns the construction" half and NOT the caching: it is a
    plain FastAPI dependency and builds a fresh composer, transport and
    boto3 client on every request.
    """
    global _member_added_composer_cache
    if _member_added_composer_cache is not None:
        return _member_added_composer_cache
    transport = EmailTransportService()
    composer = MemberAddedNoticeComposer(EmailTemplateService(), transport)
    if not settings.USE_SES_API or transport.ses_client is not None:
        _member_added_composer_cache = composer
    return composer


async def _send_member_added_notice(
    *,
    request: Request,
    email: str,
    role: str,
    tenant_id: UUID,
    operator_id: str,
    actor_id: Any,
) -> str:
    """Tell an EXISTING account holder they were granted access. Never raises.

    Returns ``"sent"`` or ``"not_sent"``, which the route puts on the response
    as ``notice``.

    **Why this cannot fail the grant, when
    :func:`_send_member_invitation` correctly does.** There, a grant without
    its email leaves somebody who literally cannot sign in, so the 502 is the
    honest answer and the retry re-sends. Here the person already has a
    working account and the grant is already true coord-side: undoing it, or
    reporting it as a failure, would destroy a correct outcome over a courtesy
    message. So the send is reported, not enforced.

    **And it must not read as success either.** A silent failure here is
    exactly the defect this notice exists to fix — an administrator saw
    "added", the colleague was told nothing, and nobody knew. So a failure is
    logged at ERROR with the tenant and the acting operator, and is reported
    to the caller in the response so the dashboard can say "tell them
    yourself".

    ``EmailTransportService.send_email`` reports a failure by RETURNING
    ``False``, not by raising — an unconfigured transport, a refused SES call
    and an unverified sender identity all land there — so ``not sent`` is a
    value to be read, never an exception to be caught. Both shapes are
    handled here anyway: a composer that raises is the same outcome to the
    person who was not told.

    The send goes through that shared transport rather than a second boto3
    client, and that is a constraint as well as a style: the web task role
    holds ``ses:SendEmail`` (the API ``_send_via_ses_api`` calls) and NOT
    ``ses:SendRawEmail``, so a hand-rolled raw-MIME path would be refused at
    IAM.
    """
    try:
        tenant_name = await _member_tenant_display_name(request, tenant_id)
        sent = await _member_added_notice_composer().send(
            email=email, role=role, tenant_name=tenant_name
        )
    except Exception as exc:  # noqa: BLE001 - a notice never fails a grant
        logger.error(
            "tenant_member_added_notice_failed",
            tenant_id=str(tenant_id),
            operator_id=operator_id,
            actor_id=str(actor_id) if actor_id is not None else None,
            error=str(exc),
            error_type=type(exc).__name__,
        )
        return "not_sent"
    if not sent:
        logger.error(
            "tenant_member_added_notice_not_sent",
            tenant_id=str(tenant_id),
            operator_id=operator_id,
            actor_id=str(actor_id) if actor_id is not None else None,
            reason="transport reported the email was not sent",
        )
        return "not_sent"
    logger.info(
        "tenant_member_added_notice_sent",
        tenant_id=str(tenant_id),
        operator_id=operator_id,
    )
    return "sent"


@router.get("/coord/group-tenant-roles")
async def get_coord_group_tenant_roles(
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """List SSO-group → tenant → role mappings.

    Proxies coord ``GET /admin/coord/group-tenant-roles`` →
    ``{group_tenant_roles: [{group_id, tenant_slug, role, auto_create_tenant,
    created_at, tenant_id, current_slug, historical_slug}]}``.
    ``historical_slug`` is true when the stored ``tenant_slug`` is one the
    tenant was renamed away from, and ``current_slug`` is its slug today
    (qontinui-coord#2473; older coord builds omit both)."""
    return await _proxy_coord_get(
        "/admin/coord/group-tenant-roles", tenant_id=tenant_id
    )


@router.post("/coord/group-tenant-roles")
async def post_coord_group_tenant_role(
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Create an SSO-group → tenant → role mapping.

    Proxies coord ``POST /admin/coord/group-tenant-roles``. Body:
    ``{group_id, tenant_slug, role, auto_create_tenant}`` → mapping echo.
    Coord re-checks admin-in-target-tenant (or requires
    ``auto_create_tenant`` for an unresolved slug)."""
    return await _proxy_coord_post(
        "/admin/coord/group-tenant-roles", body, tenant_id=tenant_id
    )


@router.delete("/coord/group-tenant-roles")
async def delete_coord_group_tenant_role(
    body: dict[str, Any],
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Delete an SSO-group → tenant → role mapping.

    Proxies coord ``DELETE /admin/coord/group-tenant-roles`` with a JSON
    body ``{group_id, tenant_slug, role}`` → ``{ok, deleted}``. The body is
    forwarded on the DELETE via ``_proxy_coord_delete(body=...)``."""
    return await _proxy_coord_delete(
        "/admin/coord/group-tenant-roles",
        body=body,
        tenant_id=tenant_id,
    )


@router.get("/coord/my-tenants")
async def get_coord_my_tenants(
    tenant_id: UUID = Depends(require_coord_tenant_admin),
) -> Any:
    """Return the caller's home tenant + all tenant memberships + per-tenant
    roles.

    Proxies coord ``GET /admin/coord/me``. Backs a tenant-switcher /
    cross-tenant role-grant picker in the member-management UI."""
    return await _proxy_coord_get("/admin/coord/me", tenant_id=tenant_id)


# ---- Cognito GROUP administration (superuser-gated) ----------------------
#
# Pool-wide Cognito group CRUD + membership management, completing fully
# in-dashboard provisioning: a superuser can create the SSO groups that
# coord's ``/admin/coord/group-tenant-roles`` mappings (above) reference,
# and add/remove members by email — all without leaving the dashboard or
# touching the AWS console. The web + coord share the SAME pool
# (``us-east-1_rgTB9dbZ1``), so a group created here flows straight into
# coord's ``cognito:groups`` token claim.
#
# Gated on ``require_admin`` (``is_superuser``), NOT the per-tenant
# ``require_coord_tenant_admin``: these are pool-wide operations that affect
# every tenant keyed off the shared pool, so they deserve the higher bar.
#
# The synchronous boto3 calls in ``cognito_admin`` are offloaded to a
# worker thread via ``asyncio.to_thread`` so they never block the event
# loop (same pattern as ``auth/identities.py``). Module exceptions map to
# HTTP codes here; boto3 ``ResourceNotFoundException`` (e.g. an unknown
# group) is detected in the error text and mapped to 404.


#: Cognito's own cap on ``GroupType.Description``. Without it a longer
#: description spent an AWS round-trip only to come back as
#: ``InvalidParameterException`` — which the endpoint turned into a 502
#: blaming AWS for the caller's over-long text. Rejecting it at the schema
#: makes it a 422 that names the field, before anything leaves the process.
_COGNITO_GROUP_DESCRIPTION_MAX = 2048


class _CreateGroupBody(BaseModel):
    """Body for ``POST /coord/cognito/groups``."""

    group_name: str = Field(..., min_length=1)
    description: str | None = Field(
        default=None, max_length=_COGNITO_GROUP_DESCRIPTION_MAX
    )


class _GroupMemberBody(BaseModel):
    """Body for add/remove group-member by email."""

    email: str = Field(..., min_length=1)


# ---- Rate limits on the mutating pool-wide routes ------------------------
#
# ``operations.py`` carried no limiter at all, and this app installs no
# ``SlowAPIMiddleware``, so ``Limiter.default_limits`` never apply either:
# slowapi here is **per-decorator only** (``app.state.limiter`` in
# ``main.py`` wires the 429 handler, not enforcement). Nothing therefore
# throttled a scripted loop that walked the pool deleting every group —
# ``require_admin`` bounds who may call these, and until now nothing bounded
# how fast.
#
# The numbers are sized against how these routes are actually driven. Pool
# provisioning is a hand operation: an operator creates a group, maps it in
# coord, adds a few people. That is single digits per minute. A loop is
# hundreds. Every limit below sits far above the first and far below the
# second, so the cap is invisible to real use and immediate to a script.
#
#   * DELETE group  — 5/min. The lowest, because it is the only irreversible
#     one: Cognito has no undelete and the Phase 2 guards can only refuse
#     the deletes they can prove are harmful.
#   * POST group    — 10/min. Creation is recoverable (delete it again), so
#     the limit exists to bound noise rather than damage.
#   * add/remove member — 30/min. Onboarding a team by hand is a legitimate
#     burst of a dozen or so calls; 30 leaves room for it while still
#     stopping a membership-stripping loop within seconds.
#
# Keyed per caller (``get_authorization_identifier``) rather than per IP:
# behind Vercel/ALB an IP key would collapse every operator into one bucket.
#
# ``shared_limit`` with an explicit scope, NOT ``limit`` — and that is not a
# style choice. slowapi's default ``key_style`` is ``"url"``, so a plain
# ``@limiter.limit`` on a route with a PATH PARAMETER buckets per URL:
# ``DELETE .../groups/a`` and ``DELETE .../groups/b`` would count
# separately, and the scripted loop this exists to stop — one call per
# group name — would never share a bucket with itself. ``users.py`` gets
# away with ``limit`` because ``PUT /me`` has no path parameter. Naming the
# scope pins one bucket per ROUTE per caller.
#
# Deliberately NOT done here: installing ``SlowAPIMiddleware`` globally.
# That would switch on ``default_limits`` for every route in the app at
# once — a fleet-wide behaviour change, and not this plan's to make.
_DELETE_GROUP_RATE_LIMIT = "5 per minute"
_CREATE_GROUP_RATE_LIMIT = "10 per minute"
_GROUP_MEMBER_RATE_LIMIT = "30 per minute"

# ``_rate_limiting_disabled`` — the ``RATE_LIMIT_ENABLED`` kill switch these
# decorators share — is defined ABOVE, with the tenant-member add route: a
# decorator is evaluated at import time in file order, and that route is the
# first limited one in this module.


# ---- Group-name validation on the PATH parameter -------------------------


def validated_group_name(
    group_name: str = Path(
        ...,
        description="Cognito group name.",
    ),
) -> str:
    """A path ``group_name`` that can exist in Cognito, or a 400 saying why.

    ``cognito_admin.invalid_group_name_reason`` is the single definition of
    Cognito's ``groupName`` constraint (it landed with the create route,
    which validates its *body* field with it). Lifting it to a dependency
    applies the same rule to every route that takes the name in the PATH
    (four when it landed; the blast-radius preview made it five) — until
    then a malformed name there travelled all the way to AWS, came back
    ``InvalidParameterException``, and was reported as **502**: the endpoint
    telling the operator that AWS is broken when the only thing wrong was a
    space in what they typed.

    A dependency rather than a call at the top of each handler so another
    route cannot be added past it, and so the check runs before the
    handler's own work — the delete route and its blast-radius preview in
    particular read coord first, and there is no point spending that
    round-trip on a name Cognito could never have held.

    **It must be declared AFTER ``current_user`` in every signature.**
    FastAPI solves dependencies in signature order, so declaring it first
    made an unauthenticated caller get a 400 about their group name instead
    of a 401 — processing caller-controlled input on a superuser-gated
    route before deciding whether the caller is anybody at all, and letting
    the status code depend on that input pre-authentication. Nothing leaks
    (the rule is public), but authenticate first is not a property to
    rediscover per route. ``test_the_validator_does_not_run_before_the_admin_gate``
    pins it.

    ``create_cognito_group`` is NOT one of these: its name arrives in
    ``_CreateGroupBody``, and ``cognito_admin.create_group`` already runs
    the same check on it. Re-validating there would be a second, drifting
    copy of one rule.
    """
    reason = cognito_admin.invalid_group_name_reason(group_name)
    if reason is not None:
        raise HTTPException(status_code=400, detail=f"group_name {reason}")
    return group_name


# ---- Mapping a Cognito failure onto the status that is TRUE of it --------


def _is_resource_not_found(exc: CognitoAdminError) -> bool:
    """True when a wrapped boto3 error denotes a missing AWS *group*.

    Types first: ``cognito_admin`` now classifies boto3's ``Error.Code``
    into subclasses, so the ordinary path does no string matching at all.
    The text arm remains for a ``CognitoAdminError`` raised outside that
    classifier.

    ``CognitoConfigurationError`` is excluded explicitly. It IS a
    ``ResourceNotFoundException`` — the one AWS returns for a pool id that
    names nothing — so the old text test matched it and reported a server
    misconfiguration as ``404 No such group``.
    """
    if isinstance(exc, CognitoConfigurationError):
        return False
    if isinstance(exc, CognitoResourceNotFoundError):
        return True
    message = str(exc)
    return "ResourceNotFoundException" in message or "not found" in message.lower()


def _cognito_http_error(
    exc: CognitoAdminError,
    *,
    log_event: str,
    fallback_detail: str,
    group_name: str | None = None,
    email: str | None = None,
    **log_context: Any,
) -> HTTPException:
    """The ``HTTPException`` that tells the truth about ``exc``.

    One mapper for all six group routes, so a status is decided once rather
    than six times with five different sets of string tests. 502 keeps its
    meaning — *the upstream is genuinely broken* — which is the only thing
    that makes it a useful signal in a log.

    The arms, in the order they are tried:

    * throttled          → **429**, with ``Retry-After``. AWS is healthy.
    * pool misconfigured → **500**. A server fault, never "no such group".
    * bad parameter      → **400**. The caller's input, carrying AWS's reason.
    * user not found     → **404** naming the email, not the group.
    * group not found    → **404** naming the group.
    * anything else      → 502 with ``fallback_detail``.
    """
    if isinstance(exc, CognitoThrottledError):
        logger.warning(log_event, reason="throttled", error=str(exc), **log_context)
        return HTTPException(
            status_code=429,
            detail={
                "error": "cognito_throttled",
                "message": (
                    "Cognito is rate-limiting this pool's admin API. Nothing "
                    "was changed; retry in a few seconds."
                ),
            },
            # AWS's own hint when it sent one; 5s only when it did not. A
            # number we invented would be a guess presented as the service's
            # answer. The lane is the pool's admin API quota, which every
            # group route shares, so it names no route.
            headers=refusal_headers(
                "cognito:admin-api",
                "upstream",
                retry_after=exc.retry_after or "5",
            ),
        )
    if isinstance(exc, CognitoConfigurationError):
        logger.error(
            log_event, reason="pool_misconfigured", error=str(exc), **log_context
        )
        return HTTPException(
            status_code=500,
            detail={
                "error": "cognito_pool_misconfigured",
                "message": (
                    "This server's Cognito user pool is absent or "
                    "misconfigured (COGNITO_USER_POOL_ID), so the request "
                    "resolved against no pool at all. That is a SERVER "
                    "configuration fault — it does not mean the group or "
                    "user you named is missing."
                ),
            },
        )
    if isinstance(exc, CognitoInvalidParameterError):
        # AWS rejected an argument as malformed. That is the caller's error
        # and self-explaining, so it carries AWS's message rather than the
        # generic 502 that would claim the upstream is broken. Item 11's
        # validator covers the group NAME before the wire; this covers every
        # other argument, including a malformed username on the membership
        # routes.
        logger.info(
            log_event, reason="invalid_parameter", error=str(exc), **log_context
        )
        return HTTPException(status_code=400, detail=str(exc))
    if isinstance(exc, CognitoUserNotFoundError):
        logger.info(log_event, reason="user_not_found", error=str(exc), **log_context)
        return HTTPException(
            status_code=404,
            detail=(
                f"No such Cognito user: {email}" if email else "No such Cognito user."
            ),
        )
    if group_name is not None and _is_resource_not_found(exc):
        logger.info(log_event, reason="group_not_found", error=str(exc), **log_context)
        return HTTPException(status_code=404, detail=f"No such group: {group_name}")
    logger.error(log_event, error=str(exc), **log_context)
    return HTTPException(status_code=502, detail=fallback_detail)


# ---- Audit: who did what to the shared pool ------------------------------
#
# All six routes bound ``current_user`` via ``require_admin`` and then never
# referenced it, so the only trace a pool-wide group had been deleted was a
# service-layer structlog line carrying no actor at all. These are the
# highest-blast-radius operations in the dashboard; "someone deleted it" is
# not an answer anybody can act on.
#
# Shape mirrors ``auth/identities.py`` ``_write_audit``: core SQL against a
# dedicated audit table rather than an ORM model, keeping the audit surface
# decoupled from the User mapper. That precedent covers a strictly
# LOWER-privilege operation (a user linking their own identity), which is
# the argument for having it here too.

#: Actions written to ``auth.cognito_group_admin_events``. Mirrors that
#: table's CHECK constraint — a value added here without the matching
#: migration would make every audit write fail.
_COGNITO_AUDIT_ACTIONS = frozenset(
    {"create_group", "delete_group", "add_user_to_group", "remove_user_from_group"}
)


async def _write_cognito_group_audit(
    db: AsyncSession | None,
    *,
    actor_user_id: Any,
    action: str,
    group_name: str,
    target_email: str | None = None,
    target_username: str | None = None,
    details: dict[str, Any] | None = None,
) -> None:
    """Insert one ``auth.cognito_group_admin_events`` row.

    Called only AFTER the AWS call succeeded, and best-effort ON PURPOSE.
    By the time we get here the pool has already changed and Cognito has no
    undelete, so raising would report a failure that did not happen and
    invite the operator to retry a delete that already landed — strictly
    worse than an audit gap. The failure is logged at ``error`` with the
    whole row (``target_email`` included: that row is the only thing the log
    line is FOR, and a redacted one could not be replayed), so it is
    recoverable from the application log rather than silently dropped.

    The ``INSERT`` runs inside a **SAVEPOINT**. A failed statement otherwise
    poisons the whole session — and ``get_async_db`` commits on teardown, so
    an audit-table problem would turn a successful mutation into a 500 after
    the fact. A savepoint rolls back only this statement, which also matters
    because ``db`` is the SAME session ``require_admin`` loaded
    ``current_user`` from: a session-wide ``rollback()`` would expire that
    instance and make any later attribute read re-query.

    What this does NOT cover, deliberately, is a failure raised by the
    teardown ``commit()`` itself (a dropped connection, a deferred
    constraint). Nothing at this layer can: the commit happens after the
    response is already decided.
    """
    payload: dict[str, Any] = {
        "actor_user_id": str(actor_user_id),
        "action": action,
        "group_name": group_name,
        "target_email": target_email,
        "target_username": target_username,
        "details": json.dumps(details or {}),
    }
    try:
        if db is None:
            raise RuntimeError("no database session was provided")
        async with db.begin_nested():
            await db.execute(
                text(
                    """
                    INSERT INTO auth.cognito_group_admin_events
                        (actor_user_id, action, group_name, target_email,
                         target_username, details)
                    VALUES
                        (:actor_user_id, :action, :group_name, :target_email,
                         :target_username, CAST(:details AS JSONB))
                    """
                ),
                payload,
            )
    except Exception as exc:  # noqa: BLE001 - audit must never fail the request
        logger.error(
            "cognito_group_audit_write_failed",
            error=str(exc),
            actor_user_id=payload["actor_user_id"],
            action=action,
            group_name=group_name,
            target_email=target_email,
            target_username=target_username,
        )


def _invalid_parameter_http(exc: CognitoInvalidParameterError) -> HTTPException:
    """400 carrying the malformed argument's real reason.

    ``CognitoInvalidParameterError`` is a SUBCLASS of ``CognitoAdminError``,
    so every ``except CognitoInvalidParameterError`` arm below must sit
    BEFORE that route's generic arm — otherwise the generic one swallows it
    and answers 502, telling the operator AWS is broken when the input was
    simply invalid. 502 stays reserved for a genuinely broken upstream, which
    is the only thing that makes it a useful signal.

    Redundant with ``_cognito_http_error``'s own ``CognitoInvalidParameterError``
    branch for any route that only catches the generic ``CognitoAdminError``
    (``validated_group_name`` already keeps a malformed PATH group name from
    ever reaching AWS on the four membership routes) — kept as an explicit,
    load-bearing arm anyway so a caller that raises this type is answered
    correctly even if a future edit reorders or drops that branch.
    """
    return HTTPException(status_code=400, detail=str(exc))


@router.get("/coord/cognito/groups")
async def list_cognito_groups(
    current_user: UserModel = Depends(require_admin),
) -> dict[str, Any]:
    """List every Cognito group in the shared pool. Superuser-gated.

    Read-only: no audit row and no rate limit (it changes nothing and the
    dashboard polls it), but it shares the error mapper so a throttle reads
    429 and a bad pool id reads 500 rather than both reading 502.
    """
    try:
        groups = await asyncio.to_thread(cognito_admin.list_groups)
    except CognitoAdminError as exc:
        raise _cognito_http_error(
            exc,
            log_event="cognito_groups_list_failed",
            fallback_detail="Could not list Cognito groups.",
        ) from exc
    return {"groups": groups}


@router.post("/coord/cognito/groups")
@user_limiter.shared_limit(
    _CREATE_GROUP_RATE_LIMIT,
    scope="cognito-group-create",
    key_func=get_authorization_identifier,
    exempt_when=_rate_limiting_disabled,
)
async def create_cognito_group(
    request: Request,
    body: _CreateGroupBody,
    current_user: UserModel = Depends(require_admin),
    db: AsyncSession = Depends(get_async_db),
) -> dict[str, Any]:
    """Create a Cognito group. 409 if a group with that name already
    exists, 400 if the name cannot satisfy Cognito's ``groupName``
    constraint. Superuser-gated, rate-limited, audited.

    ``request`` is here because slowapi requires it on a limited endpoint,
    not because the handler reads it.
    """
    try:
        group = await asyncio.to_thread(
            cognito_admin.create_group, body.group_name, body.description
        )
    except CognitoGroupExistsError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except CognitoInvalidParameterError as exc:
        # Ordering is load-bearing — see `_invalid_parameter_http`.
        raise _invalid_parameter_http(exc) from exc
    except CognitoAdminError as exc:
        raise _cognito_http_error(
            exc,
            log_event="cognito_group_create_failed",
            fallback_detail="Could not create Cognito group.",
            # No group 404 arm: the group being created cannot be "missing",
            # so a ResourceNotFoundException here can only be about the pool.
            group_name=None,
            group=body.group_name,
        ) from exc
    await _write_cognito_group_audit(
        db,
        actor_user_id=current_user.id,
        action="create_group",
        group_name=body.group_name,
        details={"description": body.description},
    )
    return group


# ---- Blast-radius guards for the pool-wide group DELETE ------------------
#
# ``DELETE /coord/cognito/groups/{group_name}`` removes a group from the
# SHARED Cognito pool. It is irreversible (Cognito has no undelete), it is
# not scoped to a tenant, and until plan
# ``2026-08-27-members-page-delete-paths-authorization-and-blast-radius``
# Phase 2 it went straight to AWS on one click. ``require_admin`` bounds
# WHO may call it; the guards below bound WHAT it does.
#
# Three guards, in the order they prevent harm:
#
#  1. ``group_is_mapped`` — coord's ``coord.group_tenant_roles`` maps this
#     group to one or more tenants. Deleting the group silently kills those
#     mappings' only input (the ``cognito:groups`` token claim). Refused 409
#     naming the tenants. There is deliberately NO foreign key backing this
#     (``group_id`` is bare TEXT in
#     ``alembic/versions/coord_group_claim_provisioning.py`` while the
#     sibling table in the SAME migration does use an FK), so the check has
#     to be explicit here.
#  2. ``home_group_requires_override`` — a ``<slug>-home`` group pins an
#     operator's home tenant (coord ``auth_sso::HOME_GROUP_SUFFIX``).
#     Refused 409 unless ``allow_home_group=true``.
#  3. ``last_admin_mapping`` — deleting this group would leave a tenant with
#     no OTHER admin-conferring mapping. Refused 409 with **no override**:
#     the repair route (coord ``POST /admin/coord/group-tenant-roles``)
#     itself requires an admin *in the tenant you just stranded*
#     (``routes_phase3::caller_is_admin_in_tenant``), so there is no way
#     back through the product — recovery needs the AWS console.
#
# Guard 1 has an ``allow_mapped`` escape hatch and guard 2 an
# ``allow_home_group`` one; guard 3 has none, which is what makes it the
# backstop rather than a duplicate of guard 1. The dashboard sends neither
# override for the mapped case on purpose — "delete the mapping first" is
# the ordering the guard is there to impose.
#
# Guards 1 and 3 are derived ENTIRELY from what
# ``_coord_group_blast_radius`` returns, so an unreadable or under-reported
# answer makes both of them vacuous and the AWS delete proceeds. That is why
# the reader refuses instead of returning a zeroed verdict: on an HTTP failure
# (``mapping_check_unavailable``), and on an answer whose body is not the
# verdict (``mapping_check_unreadable``). "Nothing mapped" must mean coord SAID
# nothing mapped.
#
# WHY A DEDICATED COORD ROUTE, and not the mappings LIST.
#
# Until 2026-08-28 these guards read coord's
# ``GET /admin/coord/group-tenant-roles`` — the mappings LIST — through a
# reader whose docstring claimed "every ``coord.group_tenant_roles`` row". It
# was not. That route is TENANT-SCOPED and INNER-joined
# (``routes_phase3::get_group_tenant_roles``:
# ``JOIN coord.tenants … WHERE t.tenant_id = $1``), so it returned only the
# caller's OWN tenant's mappings, and dropped any mapping whose ``tenant_slug``
# has no ``coord.tenants`` row — i.e. exactly an ``auto_create_tenant``
# onboarding mapping, which is the row this page's own workflow creates.
#
# Two consequences, both fail-OPEN:
#   * a group mapped into ANOTHER tenant read as "mapped nowhere", so guard 1
#     never fired and the pool-wide delete proceeded;
#   * guard 3 — the one with NO override — could not fire for any tenant but
#     the caller's own, because both its stranded-candidate set and its
#     cover set came from the same scoped rows.
#
# None of that was detectable here. Coord answered a well-formed 200 carrying a
# well-formed list of well-formed rows: every envelope and row check below
# passed, because it was not a malformed answer to the right question, it was a
# correct answer to the WRONG one. NO amount of response-shape validation can
# catch that class, which is why the fix was a different QUESTION rather than a
# stricter parser.
#
# The tenant-scoped list is CORRECT for what it is — an admin list surface, and
# deliberately scoped (its own doc comment forbids growing it an ``?all=true``).
# The mismatch was deriving a DESTRUCTIVE, POOL-WIDE guard from it. A Cognito
# group is a pool object; its blast radius is pool-wide; so the guard now asks a
# pool-wide question, at
# ``GET /admin/coord/group-tenant-roles/blast-radius?group_id=…``.
#
# That route returns a VERDICT, not rows, and names no tenant but the caller's
# own — every other tenant is an integer. Two reasons, and the second is why
# there is less code here than there used to be:
#   * coord cannot verify this endpoint's ``require_admin`` (it sees a Cognito
#     bearer holding ``admin`` in SOME tenant), so it must not hand another
#     tenant's configuration over; and it already classifies pool-wide,
#     row-level group→tenant data as posture-sensitive, withholding it from
#     non-operator principals on its MCP surface.
#   * "what confers admin" is coord's own predicate (``rbac::is_tenant_admin``).
#     Keeping a Python mirror of it here is what produced the case-folding and
#     ``owner``-widening defects this module's history records. The verdict now
#     comes from the process that owns the predicate.
#
# ⚠️ If you ever need more detail than the verdict carries, add it to the
# blast-radius route. Do NOT reach back to the mappings list: it is scoped, and
# it will lie to you exactly as convincingly as it did before.
#
# The dashboard's confirmation dialog reads the SAME verdict, through
# ``GET /coord/cognito/groups/{group_name}/blast-radius`` below, which runs
# ``_coord_group_blast_radius`` and nothing else. It used to derive its
# preview from the mappings list and so under-reported exactly as the guards
# once did — the preview said "no coord tenant mappings reference this group"
# and the delete then 409'd. One reader for both is what keeps the preview and
# the refusal from disagreeing.
#
# NOT an immediate sweep. Deleting the Cognito group does NOT trip coord's
# 300s ``reconcile_home_tenant_drift``: that sweep reads ``claimed_groups``
# from ``coord.operator_membership_sync``, whose only non-test writer is
# ``reconcile_group_memberships`` ← ``lookup_or_provision_operator`` — the
# LOGIN path. A group deletion writes none of its inputs. The damage is
# deferred and per-person: it lands at each affected operator's NEXT LOGIN,
# when their token no longer carries the group and their roles/home
# re-resolve. That is harder to operate than an immediate sweep, not
# easier — unbounded in time and arriving one person at a time — so the
# refusal messages say so rather than implying anything fires now.

#: Suffix marking an explicit "this is my home tenant" group. Mirrors coord
#: ``crates/coord/src/auth_sso.rs`` ``HOME_GROUP_SUFFIX`` (exact,
#: case-sensitive — tenant slugs are lowercase ASCII).
HOME_GROUP_SUFFIX = "-home"

# `_is_attributable` below names the shape of a value these guards may compare
# or display. The blast-radius verdict carries far fewer strings than the old
# row table did, but the ones it does carry still matter: the echoed `group_id`
# is COMPARED (`_verdict_is_about`), and the caller's own tenant slugs are
# DISPLAYED in a refusal message. A value carrying a ZWSP reads as a real
# identifier to a human and is a different string to Python.


def _is_attributable(value: Any) -> bool:
    """True when a row's identity field can be compared to a real identifier.

    Written as ONE predicate on purpose. Two earlier rounds of this fix put a
    *different* normalization in the check than in the readers that consumed
    its output (``bool()``, then ``str.strip()``, against a bare
    ``str(x or "")``), and the gap between two normalizations IS the
    vulnerability: a value that satisfies the check but not the comparison
    attributes to nothing, so one guard sees nothing mapped while another
    counts the same value as cover -- silencing guard 3, the guard with no
    override. Narrowing the gap keeps leaving a smaller one; the fix is to
    have no gap, which is why every string that arrives FROM COORD and reaches
    a comparison or an operator-facing message passes through here and is
    compared unchanged.

    ``group_name`` itself does NOT pass through here, deliberately: it is the
    caller's own path parameter, and the identical string is what goes to coord
    (``params={"group_id": group_name}``), what the echo is compared against,
    and what is handed to ``delete_group``. Normalising it would make the guard
    and the delete disagree about which group is which, which is worse than any
    lookalike it could reject.

    The three clauses, and the shape each one exists for:

    * ``v == v.strip()`` — ``" acme-devs "`` is a legal, distinct row in
      ``coord.group_tenant_roles`` (bare ``TEXT NOT NULL``, no CHECK, and
      coord's writer validates ``trim().is_empty()`` without ever trimming
      what it stores), and it is one mis-pasted space away from a real
      mapping. It does NOT equal ``"acme-devs"``, so on its own — with no
      override flag at all — it blinds both derived guards.
    * ``v.strip() != ""`` — blank in the sense coord itself means.
    * ``v.isprintable()`` — ``False`` for the whole ``Cf`` category, i.e. the
      invisible characters ``str.strip()`` does NOT remove and Rust's
      ``trim`` does not either: ZWSP, BOM, ZWNJ, word joiner, soft hyphen.
      Every one of them makes a value that looks identical to a real
      identifier and compares unequal to it.

    Nothing coord's VALIDATED writer produces is refused: group names are drawn from
    ``\\p{L}\\p{M}\\p{S}\\p{N}\\p{P}`` (all printable, no surrounding space),
    coord's ``tenant_slug`` must match ``^[a-z0-9][a-z0-9-]{0,63}$``, and its
    ``role`` is checked against a known vocabulary.

    Its BOOTSTRAP SEEDER does not (``auth_sso::seed_bootstrap_group_mappings``
    inserts ``COORD_SSO_BOOTSTRAP_GROUP_MAPPINGS`` verbatim, and the column
    carries no CHECK), so a stray space in that environment variable seeds a
    row this refuses. The blast radius of that is much smaller than it used to
    be: this check no longer runs over the whole table, only over the caller's
    OWN tenant's slugs for the ONE group being deleted, so a malformed row in
    a foreign tenant blocks nothing here. Fail-closed is still the right
    direction for an irreversible operation and the refusal names the offending
    key, but it is called out because there is no override and the next move is
    otherwise not obvious.
    """
    return (
        isinstance(value, str)
        and value == value.strip()
        and value.strip() != ""
        and value.isprintable()
    )


# The 502 / 504 :func:`_proxy_coord_get` invents when the request never
# completed are **qontinui-web's own codes, not coord's** — reporting them as
# "coord answered 502" names an answer coord never gave, the same dishonesty
# :func:`_raise_mapping_check_unreadable` avoids by carrying no status at all.
#
# They are told apart by the ``CoordTransportUnavailable`` TYPE, never by the
# detail STRING. This comment used to say the opposite ("matched on the detail
# rather than the number"), which argued for the exact defect the type exists
# to close: ``_proxy_coord_get`` passes coord's ``resp.text`` straight through
# as the detail, so a genuine coord 5xx whose body happens to read like our
# transport text would be demoted to "coord never answered".
def _raise_mapping_check_unreadable(reason: str) -> NoReturn:
    """Refuse: *coord answered without an error status, but not with the
    mapping table*.

    Logs and raises in one place, so the warning cannot be emitted without the
    refusal it describes actually happening. ``NoReturn`` documents that and
    keeps a future "build it, forget to raise it" a type error — it buys no
    narrowing here, since everything downstream of the read is ``Any``.

    ``reason`` names the ACTUAL cause — which key or which type was wrong —
    because the operator's next move differs by cause and "malformed
    response" alone would not tell them whether to look at coord, at a proxy
    in front of it, or at their own session.

    The status is deliberately NOT reported. ``_proxy_coord_get`` treats every
    status below 400 as success and discards the response, so this arm cannot
    observe whether it was a 200, a 204, or a 302 from something in front of
    coord — and a 3xx is one of the realistic causes here. Naming a status we
    did not see would point the operator at coord's handler when the fault is
    the hop before it; the sibling ``mapping_check_unavailable`` carries
    ``coord_status`` only because it genuinely has one.
    """
    logger.warning("cognito_group_delete_mapping_check_unreadable", reason=reason)
    raise HTTPException(
        status_code=502,
        detail={
            "error": "mapping_check_unreadable",
            "reason": reason,
            "message": (
                "Refused: coord answered without an error status, but the body "
                "is not its group blast-radius verdict "
                f"({reason}), so there is no way to tell what this delete "
                "would break. Nothing was deleted. An unreadable answer is "
                "UNKNOWN, not 'this group has no mappings' — treating it as "
                "the latter would let the delete through with every guard "
                "unchecked. Something answered where coord should have, so "
                "check coord's route AND anything proxying it."
            ),
        },
    )


@dataclass(frozen=True)
class _BlastRadius:
    """What deleting one Cognito group would take down, POOL-WIDE.

    Coord's verdict, parsed and re-validated. Slugs appear only for the
    caller's OWN tenant -- exactly the scope coord's tenant-scoped mappings
    list already discloses to this caller; every other tenant is an integer.
    See the module comment above :data:`HOME_GROUP_SUFFIX` for why the verdict
    is computed in coord rather than derived from rows here.

    Frozen because a guard must not be able to talk itself out of a refusal by
    mutating the evidence.
    """

    #: ROW count, pool-wide. The honest size of the blast radius, and the
    #: left-hand side of the sum invariant.
    mapped_total: int
    #: One slug per own-tenant ROW — **not** deduplicated, because
    #: `len()` of this is a term in the sum invariant and coord emits one entry
    #: per row (`(group_id, tenant_slug, role)` is its PK, so one group can
    #: carry several rows in one tenant). Deduplication happens at RENDER time
    #: in :func:`_display_slugs`; keeping the two apart is what lets the count
    #: stay honest while the message stays readable.
    mapped_own_tenant_slugs: tuple[str, ...]
    #: ROWS in tenants the caller does not administer — see coord's own field
    #: doc. A message that calls these "tenants" is wrong; :func:`_render_affected`
    #: takes a `unit` for exactly this reason.
    mapped_other_tenant_rows: int
    #: ROWS whose tenant is not materialised yet, possibly spanning several
    #: distinct pending slugs.
    mapped_unmaterialized_rows: int
    #: Own-tenant slugs that would be STRANDED. Deduplicated by coord already
    #: (stranding is a property of a tenant, not of a row), and at most one
    #: element under coord's current classifier — but parsed and rendered as N,
    #: because this process cannot check that property of the producer.
    strands_own_tenant: tuple[str, ...]
    #: Distinct OTHER TENANTS that would be stranded. A tenant count, unlike
    #: the two `*_rows` fields above.
    strands_other_tenant_count: int

    @property
    def strands_total(self) -> int:
        return len(self.strands_own_tenant) + self.strands_other_tenant_count


#: Integer fields of the verdict. Every one is REQUIRED -- a missing count is
#: not a zero, it is an answer we cannot read (see :func:`_verdict_count`).
_BLAST_RADIUS_COUNT_KEYS = (
    "mapped_total",
    "mapped_other_tenant_rows",
    "mapped_unmaterialized_rows",
    "strands_other_tenant_count",
)

#: List fields of the verdict.
#: List fields, and the entry type each one carries. ``mapped_own_tenant`` is
#: a list of row objects; ``strands_own_tenant`` a list of bare slug strings.
#: Pinned per key rather than accepting either everywhere: a parser looser than
#: the contract it validates is the wrong direction for this module, and an
#: object arriving where a string belongs means the two sides disagree about
#: the shape, which is worth refusing while it is still cheap to notice.
_BLAST_RADIUS_LIST_KEYS: dict[str, type] = {
    "mapped_own_tenant": dict,
    "strands_own_tenant": str,
}


def _verdict_is_about(payload: dict[str, Any], group_name: str) -> None:
    """Refuse unless coord's verdict is about the group we asked about.

    Coord echoes the requested group back as ``group_id``. Checking it is the
    ONE refusal property the row-shaped reader had for free and this one has to
    make explicit: that reader re-attributed every row client-side
    (``_row_group_id(r) == group_name``), so a table about some other group
    yielded an empty mapped set for THIS group. A verdict is pre-aggregated —
    there is nothing left to re-attribute — so an answer about the wrong group
    is well-formed, sum-consistent, and, if it happens to be all zeros,
    indistinguishable from "this group breaks nothing".

    The realistic channel is not a malicious coord: it is any cache or proxy
    between here and coord that keys on path and ignores the query string (the
    group rides in ``params``), or a future coord regression binding the wrong
    parameter. Both produce a clean bill of health for a group nobody asked
    about, in front of an irreversible pool-wide delete.

    Compared byte-exactly and through :func:`_is_attributable`, for the same
    reason every other identifier here is: an echo carrying an invisible
    character renders identically to the group name and is a different string.
    """
    echoed = payload.get("group_id")
    if not _is_attributable(echoed):
        _raise_mapping_check_unreadable("the body carries no usable group_id")
    if echoed != group_name:
        _raise_mapping_check_unreadable(
            f"the verdict is about {echoed!r}, not {group_name!r}"
        )


def _verdict_count(payload: dict[str, Any], key: str) -> int:
    """One non-negative integer field of coord's verdict, or refuse.

    ``bool`` is rejected explicitly. ``isinstance(True, int)`` is ``True`` in
    Python, so a plain ``isinstance(v, int)`` accepts ``True`` and then
    ``mapped_total = True`` compares equal to ``1`` -- a verdict that reads as
    "one mapping" when coord sent a boolean. That is precisely the
    complete-looking-but-wrong shape this module exists to refuse, so it is
    refused rather than coerced.

    A NEGATIVE count is refused for the same reason: it cannot be produced by
    counting anything, so its presence means the body is not the verdict. It
    matters more than it looks -- ``strands_total`` sums two fields, and a
    negative on either side could cancel a real strand out to zero and silence
    the one guard that has no override.
    """
    if key not in payload:
        _raise_mapping_check_unreadable(f"the body carries no {key}")
    value = payload[key]
    # TWO checks, not one `or`. Both spellings reject the same inputs, but the
    # `or` form leaves `value` as ``Any`` for the type checker — so the `return`
    # trips `warn_return_any` and, worse, no static check would notice if the
    # narrowing later stopped being sound. Split, mypy narrows to ``int``
    # (`_raise_mapping_check_unreadable` is ``NoReturn``), and each arm gets to
    # name its own cause.
    if isinstance(value, bool):
        _raise_mapping_check_unreadable(f"{key} is a boolean, not an integer")
    if not isinstance(value, int):
        _raise_mapping_check_unreadable(
            f"{key} is {type(value).__name__}, not an integer"
        )
    if value < 0:
        _raise_mapping_check_unreadable(f"{key} is negative ({value})")
    return value


def _verdict_slugs(
    payload: dict[str, Any], key: str, entry_type: type
) -> tuple[str, ...]:
    """One list-of-tenant-slugs field of coord's verdict, or refuse.

    ``mapped_own_tenant`` arrives as a list of row objects and
    ``strands_own_tenant`` as a list of bare slug strings; both are reduced to
    slugs here, and every slug must pass :func:`_is_attributable` -- these
    strings reach a refusal message and a length comparison, and one carrying
    an invisible character looks identical to a real slug while being a
    different value.

    Entries are never dropped. Dropping one would silently narrow the guard's
    input, and the entry dropped could be the one that makes this delete strand
    a tenant -- the same fail-open the row-shaped reader before it refused.
    """
    if key not in payload:
        _raise_mapping_check_unreadable(f"the body carries no {key}")
    entries = payload[key]
    if not isinstance(entries, list):
        _raise_mapping_check_unreadable(
            f"{key} is {type(entries).__name__}, not a list"
        )
    slugs: list[str] = []
    for entry in entries:
        slug: Any
        if not isinstance(entry, entry_type) or isinstance(entry, bool):
            # `bool` excluded explicitly: it is a subclass of `int`, and while
            # neither expected type is `int` today, the exclusion costs nothing
            # and this module's history is full of a subclass slipping through
            # an `isinstance`.
            _raise_mapping_check_unreadable(
                f"a {key} entry is {type(entry).__name__}, not a {entry_type.__name__}"
            )
        slug = entry.get("tenant_slug") if isinstance(entry, dict) else entry
        if not _is_attributable(slug):
            _raise_mapping_check_unreadable(
                f"a {key} entry carries no usable tenant_slug"
            )
        slugs.append(str(slug))
    return tuple(slugs)


async def _coord_group_blast_radius(group_name: str) -> _BlastRadius:
    r"""What deleting ``group_name`` from the shared Cognito pool would break.

    Reads coord's ``GET /admin/coord/group-tenant-roles/blast-radius``, which
    answers the POOL-WIDE question. It deliberately does NOT read the mappings
    list (``/admin/coord/group-tenant-roles``): that route is tenant-scoped and
    INNER-joined, so it under-reports the blast radius while looking complete
    -- see the module comment above :data:`HOME_GROUP_SUFFIX`.

    ``group_name`` rides in ``params``, never interpolated into the path.
    Cognito group names are drawn from ``\p{L}\p{M}\p{S}\p{N}\p{P}``, which
    includes ``/``, ``?`` and ``#``; httpx percent-encodes a query value, while
    a path-interpolated one would silently address a DIFFERENT route and the
    guard would be answered about a group nobody asked about.

    ``forward_bearer=True`` with no resolved tenant is what puts the caller's
    Cognito bearer on the wire (the group routes are ``require_admin``-gated
    and resolve no coord tenant of their own), so the caller must have run
    :func:`capture_caller_bearer` first.

    EVERY failure of the read -- transport, timeout, or a coord 4xx/5xx -- is
    re-raised as **502 ``mapping_check_unavailable``**, carrying coord's own
    status where there is one and ``None`` where coord never completed an
    answer. That takes two arms, not one: ``_proxy_coord_get`` converts only
    ``ConnectError`` and ``TimeoutException`` into an ``HTTPException``, so the
    rest of ``httpx.HTTPError`` is caught here rather than escaping as a bare
    500. One meaning either way: *the check could not be completed, so nothing
    was deleted.* An unreadable blast radius is UNKNOWN, not "this group breaks
    nothing", and the one thing this endpoint must never do is treat a failed
    read as a clean bill of health.

    **A 404 is in that set on purpose.** It is what a coord deployment
    PREDATING this route returns, so a web release that reaches production
    ahead of coord's refuses group deletes rather than failing open, and
    self-heals the moment coord deploys. Same for a coord rollback.

    **A 200 whose BODY is not the verdict is the same UNKNOWN**, raised as 502
    ``mapping_check_unreadable`` -- a distinct code so the operator can tell
    "coord never answered" from "coord answered with something that is not the
    verdict", which is a coord/proxy defect worth chasing rather than an outage
    to wait out.

    Validation reaches every field, not just the envelope, and ends with the
    SUM INVARIANT. Checking the fields alone would leave the original defect
    one layer down: a well-formed verdict whose buckets do not add up to
    ``mapped_total`` means a bucket went missing between coord's SQL and this
    parse -- and a missing bucket is exactly how "mapped in another tenant"
    became "mapped nowhere" in the first place.

    A well-formed all-zero verdict stays a legitimate "this group breaks
    nothing" and still deletes: refusing that would make the guard a blanket
    denial, which is its own failure.
    """
    try:
        payload = await _proxy_coord_get(
            "/admin/coord/group-tenant-roles/blast-radius",
            params={"group_id": group_name},
            tenant_id=None,
            forward_bearer=True,
        )
    except HTTPException as exc:
        # `_proxy_coord_get` raises with coord's OWN status for a coord
        # 4xx/5xx, but with a status IT invented (502 / 504) when the request
        # never completed. Only the first is coord's answer, so only the first
        # is reported as one.
        # The TYPE is the discriminator -- see `CoordTransportUnavailable`.
        # Matching the detail string instead demotes a genuine coord 5xx whose
        # body happens to be that literal (`_proxy_coord_get` passes
        # `resp.text` through as the detail), and matching `__context__`
        # silently never fires, because a genuine coord error is raised
        # outside any `except` block and so carries no context at all.
        synthesized = isinstance(exc, CoordTransportUnavailable)
        coord_status = None if synthesized else exc.status_code
        logger.warning(
            "cognito_group_delete_mapping_check_failed",
            coord_status=coord_status,
        )
        cause = (
            f"{exc.detail} -- coord never completed an answer"
            if synthesized
            else f"coord answered {exc.status_code}"
        )
        raise HTTPException(
            status_code=502,
            detail={
                "error": "mapping_check_unavailable",
                "coord_status": coord_status,
                "message": (
                    "Refused: coord could not tell us what deleting this group "
                    f"would break ({cause}), so there is no way to know. "
                    "Nothing was deleted. A 403 here means the caller holds no "
                    "coord admin role; a 404 means coord has not yet deployed "
                    "the blast-radius read; anything else means coord is "
                    "unreachable."
                ),
            },
        ) from exc
    except httpx.HTTPError as exc:
        # ``_proxy_coord_get`` maps only ``ConnectError`` and
        # ``TimeoutException`` to an ``HTTPException``; every other httpx
        # transport failure -- ``RemoteProtocolError`` from a load balancer
        # cutting the response, ``ReadError``, ``ProxyError`` -- escapes it and
        # would otherwise surface as a bare 500. Safe (nothing was deleted) but
        # undiagnosable, and it would make the "EVERY failure of the read"
        # contract above untrue. No status: coord never completed an answer.
        logger.warning(
            "cognito_group_delete_mapping_check_failed",
            coord_status=None,
            error=type(exc).__name__,
        )
        raise HTTPException(
            status_code=502,
            detail={
                "error": "mapping_check_unavailable",
                "coord_status": None,
                "message": (
                    "Refused: coord could not tell us what deleting this group "
                    f"would break ({type(exc).__name__} -- coord never "
                    "completed an answer), so there is no way to know. Nothing "
                    "was deleted."
                ),
            },
        ) from exc
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        # ``_proxy_coord_get`` ends in ``resp.json()`` -> ``jsonlib.loads``,
        # whose only realistic failures are these two -- an HTML error page
        # from a proxy in front of coord, or a mis-encoded body. Uncaught this
        # became a bare 500; it is the same UNKNOWN as every other unreadable
        # answer.
        #
        # Deliberately NOT the wider ``ValueError`` these both subclass: that
        # would also catch a ``ValueError`` raised BEFORE the response exists
        # (a malformed ``COORD_URL``, say) and report it as "the body is not
        # JSON" under a message asserting coord answered -- naming a cause that
        # is not the actual one, which is the thing this refusal exists to
        # avoid.
        _raise_mapping_check_unreadable(f"the body is not JSON ({exc})")

    if not isinstance(payload, dict):
        _raise_mapping_check_unreadable(
            f"the body is {type(payload).__name__}, not an object"
        )

    # Before any field is read: is this verdict even about our group?
    _verdict_is_about(payload, group_name)

    counts = {key: _verdict_count(payload, key) for key in _BLAST_RADIUS_COUNT_KEYS}
    lists = {
        key: _verdict_slugs(payload, key, entry_type)
        for key, entry_type in _BLAST_RADIUS_LIST_KEYS.items()
    }

    verdict = _BlastRadius(
        mapped_total=counts["mapped_total"],
        mapped_own_tenant_slugs=lists["mapped_own_tenant"],
        mapped_other_tenant_rows=counts["mapped_other_tenant_rows"],
        mapped_unmaterialized_rows=counts["mapped_unmaterialized_rows"],
        strands_own_tenant=lists["strands_own_tenant"],
        strands_other_tenant_count=counts["strands_other_tenant_count"],
    )

    parts = (
        len(verdict.mapped_own_tenant_slugs)
        + verdict.mapped_other_tenant_rows
        + verdict.mapped_unmaterialized_rows
    )
    if verdict.mapped_total != parts:
        _raise_mapping_check_unreadable(
            f"mapped_total ({verdict.mapped_total}) is not the sum of its "
            f"buckets ({parts})"
        )
    return verdict


def _display_slugs(slugs: tuple[str, ...]) -> tuple[str, ...]:
    """Sorted, DEDUPLICATED tenant slugs, for naming in a refusal.

    Coord emits one `mapped_own_tenant` entry per ROW and
    `(group_id, tenant_slug, role)` is its PK, so one group legitimately holds
    several rows in one tenant. Rendered raw that reads "mapped to acme, acme".
    The COUNT beside it (`mapped_total` / `strands_total`) stays the honest
    size; this only decides what may be NAMED.
    """
    return tuple(sorted(set(slugs)))


def _render_affected(
    named: tuple[str, ...], other: int, *, unit: str, unmaterialized: int = 0
) -> str:
    """Render a partly-disclosable set of tenants for an operator message.

    Names what may be named and COUNTS the rest, and says plainly that the rest
    exist. Coord cannot verify this endpoint's superuser gate, so it returns
    another tenant's slug to nobody -- but a refusal that silently omitted the
    tenants it could not name would be a refusal the operator cannot act on,
    and would read as a smaller blast radius than the one that stopped them.
    """
    parts: list[str] = []
    if named:
        parts.append(", ".join(named))
    if other:
        # `unit` is REQUIRED and keyword-only because the two guards count
        # different things and share this renderer. Guard 1's bucket is a ROW
        # count -- `(group_id, tenant_slug, role)` is coord's PK, so one group
        # holds several rows in one tenant, and "3 other tenants" would be a
        # false statement in the one sentence the operator acts on. Guard 3's
        # is a distinct-TENANT count, because stranding is a property of a
        # tenant. Over-reporting is the safe direction for the REFUSAL; it is
        # not a licence to over-report in the prose.
        plural = "s" if other != 1 else ""
        # "further" only when something was actually named before it -- with no
        # named tenant, "mapped to 1 further mapping" reads as a fragment.
        more = "further " if named else ""
        if unit == "mapping":
            parts.append(
                f"{other} {more}mapping{plural} in tenants you do not administer"
            )
        else:
            parts.append(f"{other} {more}tenant{plural} you do not administer")
    if unmaterialized:
        # Also rows, and they may span several distinct pending slugs — hence
        # "tenants", plural-agnostic, never "a tenant".
        parts.append(
            f"{unmaterialized} mapping{'s' if unmaterialized != 1 else ''} into "
            "tenants that do not exist yet"
        )
    return " and ".join(parts) if parts else "a tenant"


@router.delete("/coord/cognito/groups/{group_name}")
@user_limiter.shared_limit(
    _DELETE_GROUP_RATE_LIMIT,
    scope="cognito-group-delete",
    key_func=get_authorization_identifier,
    exempt_when=_rate_limiting_disabled,
)
async def delete_cognito_group(
    request: Request,
    # ``current_user`` FIRST: FastAPI solves in signature order, so the
    # superuser gate has to precede the input validator (see
    # :func:`validated_group_name`).
    current_user: UserModel = Depends(require_admin),
    group_name: str = Depends(validated_group_name),
    allow_mapped: bool = Query(
        False,
        description=(
            "Delete even though coord maps this group to one or more "
            "tenants. The last-admin guard still applies and has no "
            "override."
        ),
    ),
    allow_home_group: bool = Query(
        False,
        description=(
            "Delete even though this is a `<slug>-home` group that pins "
            "operators' home tenant."
        ),
    ),
    db: AsyncSession = Depends(get_async_db),
) -> dict[str, Any]:
    """Delete a Cognito group. 404 if no such group, 400 if the name cannot
    satisfy Cognito's ``groupName`` constraint (``validated_group_name``).
    Superuser-gated, rate-limited (the lowest limit of the four — this is
    the only irreversible one), and audited with the acting superuser.

    Refuses **409** before touching AWS when the delete would take
    something else down with it — see the module comment above
    :data:`HOME_GROUP_SUFFIX` for the three guards, their overrides, and
    why the harm is deferred to each operator's next login rather than
    swept immediately.
    """
    # No handler-level name check needed here: `group_name` already came
    # through the `validated_group_name` dependency above, which runs BEFORE
    # this body — and so before the guards below ever spend a coord
    # round-trip on a name Cognito could never have held. Without that
    # ordering, `my tenant-home` would trip Guard 2 and ask the operator to
    # `allow_home_group` their way past a group that cannot exist.
    # The bearer is what authenticates the coord read below; `require_admin`
    # resolves no coord tenant and so never captures it.
    capture_caller_bearer(request)
    radius = await _coord_group_blast_radius(group_name)

    # -- Guard 1: coord maps this group ------------------------------------
    if radius.mapped_total and not allow_mapped:
        raise HTTPException(
            status_code=409,
            detail={
                "error": "group_is_mapped",
                "group_name": group_name,
                # The tenants this caller may be told about. PARTIAL BY
                # DESIGN, and `mapped_total` beside it is the honest size --
                # coord names no tenant this caller does not administer, so a
                # list alone would understate the blast radius. Anything
                # reading `tenants` as exhaustive is reading it wrong.
                "tenants": list(_display_slugs(radius.mapped_own_tenant_slugs)),
                "mapped_total": radius.mapped_total,
                "other_tenant_rows": radius.mapped_other_tenant_rows,
                "unmaterialized_rows": radius.mapped_unmaterialized_rows,
                "message": (
                    f"{group_name} is mapped to "
                    + _render_affected(
                        _display_slugs(radius.mapped_own_tenant_slugs),
                        radius.mapped_other_tenant_rows,
                        unit="mapping",
                        unmaterialized=radius.mapped_unmaterialized_rows,
                    )
                    + " in coord's group -> tenant -> role table "
                    f"({radius.mapped_total} mapping"
                    f"{'s' if radius.mapped_total != 1 else ''} in all). "
                    "Deleting the group would leave those mappings with no "
                    "input: each affected operator loses the roles they grant "
                    "at their NEXT LOGIN, one person at a time, with nothing "
                    "to correlate it back to. Remove the mapping first, then "
                    "delete the group."
                ),
            },
        )

    # -- Guard 2: `<slug>-home` pins a home tenant -------------------------
    if group_name.endswith(HOME_GROUP_SUFFIX) and not allow_home_group:
        slug = group_name[: -len(HOME_GROUP_SUFFIX)]
        raise HTTPException(
            status_code=409,
            detail={
                "error": "home_group_requires_override",
                "group_name": group_name,
                "tenant_slug": slug,
                "message": (
                    f"{group_name} pins its members' home tenant to "
                    f"'{slug}'. Deleting it does not re-home anyone now — "
                    "coord's home-drift sweep reads the login path's own "
                    "records, not Cognito — so the effect is DEFERRED: each "
                    "member's home re-resolves at their next login, "
                    "whenever that is. Pass allow_home_group=true to "
                    "proceed anyway."
                ),
            },
        )

    # -- Guard 3: last admin-conferring mapping (NO override) --------------
    #
    # "Stranded" is coord's verdict, not a re-derivation here: a tenant is
    # stranded when no OTHER group confers admin on it AND no
    # `coord.operator_roles` admin grant survives the delete. Both halves need
    # pool-wide data this process does not have and must not be given, and the
    # second half needs `rbac::is_tenant_admin`'s own vocabulary -- which is
    # exactly what a Python mirror of it kept getting wrong.
    if radius.strands_total:
        raise HTTPException(
            status_code=409,
            detail={
                "error": "last_admin_mapping",
                "group_name": group_name,
                # Same partiality as guard 1, same reason. `strands_total` is
                # the honest size.
                "tenants": list(_display_slugs(radius.strands_own_tenant)),
                "strands_total": radius.strands_total,
                "other_tenant_count": radius.strands_other_tenant_count,
                "message": (
                    f"{group_name} is the only thing conferring admin on "
                    + _render_affected(
                        _display_slugs(radius.strands_own_tenant),
                        radius.strands_other_tenant_count,
                        unit="tenant",
                    )
                    + f" ({radius.strands_total} tenant"
                    f"{'s' if radius.strands_total != 1 else ''} in all). "
                    "Deleting it would leave nobody able to re-create the "
                    "mapping, because that route requires an admin in the very "
                    "tenant this would strand -- recovery would need the AWS "
                    "console. Grant another group admin on it first. This "
                    "guard has no override."
                ),
            },
        )

    try:
        await asyncio.to_thread(cognito_admin.delete_group, group_name)
    except CognitoInvalidParameterError as exc:
        # Ordering is load-bearing — see `_invalid_parameter_http`.
        raise _invalid_parameter_http(exc) from exc
    except CognitoAdminError as exc:
        raise _cognito_http_error(
            exc,
            log_event="cognito_group_delete_failed",
            fallback_detail="Could not delete Cognito group.",
            group_name=group_name,
        ) from exc
    logger.info(
        "cognito_group_deleted",
        group_name=group_name,
        allow_mapped=allow_mapped,
        allow_home_group=allow_home_group,
        actor_user_id=str(current_user.id),
    )
    # The overrides go into the audit row because they are the record of a
    # guard being consciously stepped over — the one thing a reviewer of an
    # irreversible pool-wide delete most needs to see.
    await _write_cognito_group_audit(
        db,
        actor_user_id=current_user.id,
        action="delete_group",
        group_name=group_name,
        details={
            "allow_mapped": allow_mapped,
            "allow_home_group": allow_home_group,
        },
    )
    return {"ok": True}


@router.get("/coord/cognito/groups/{group_name}/blast-radius")
async def get_cognito_group_blast_radius(
    request: Request,
    # ``current_user`` FIRST, for the same signature-order reason as the
    # delete (see :func:`validated_group_name`).
    current_user: UserModel = Depends(require_admin),
    group_name: str = Depends(validated_group_name),
) -> dict[str, Any]:
    """What deleting this group would take down — the DELETE's own verdict,
    read ahead of time so the confirmation dialog shows it BEFORE the click.

    Superuser-gated like the delete it previews. Read-only, so no audit row
    and no rate limit, matching the sibling ``…/users`` read.

    This exists because the dashboard's pre-delete preview used to be derived
    from coord's tenant-scoped mappings LIST — the same read the guards
    themselves were derived from until 2026-08-28, and wrong in the same way
    (see the module comment above :data:`HOME_GROUP_SUFFIX`). After the guards
    moved to the pool-wide verdict the backend could see MORE than the dialog:
    the dialog said "no coord tenant mappings reference this group" and the
    delete then 409'd. Nothing was destroyed, but a preview that contradicts
    the guard it previews is one an operator learns to ignore. The dialog now
    reads THIS route, which is the SAME reader the delete runs
    (:func:`_coord_group_blast_radius`), so the two cannot disagree except by
    the state changing between the read and the click — and the delete still
    re-runs the check itself.

    Same fail-closed contract as the delete: a coord failure is a **502**
    ``mapping_check_unavailable`` / ``mapping_check_unreadable``, never a
    zeroed verdict. The caller renders that as UNKNOWN. The response is the
    parsed verdict with the same partial disclosure the 409 details carry —
    own-tenant slugs named (sorted, deduplicated, via :func:`_display_slugs`),
    every other tenant an integer — plus the two totals, so nothing here
    can be read as "the list is the whole blast radius".
    """
    capture_caller_bearer(request)
    # The reader's log events keep their ``cognito_group_delete_*`` names --
    # they are the delete's, and renaming them per caller would split what a
    # log reader greps for. This line, emitted BEFORE the read, is what says
    # the failure that may follow belongs to a preview and not to a delete.
    logger.info("cognito_group_blast_radius_preview", group_name=group_name)
    radius = await _coord_group_blast_radius(group_name)
    return {
        "group_name": group_name,
        "mapped_total": radius.mapped_total,
        # PARTIAL BY DESIGN — `mapped_total` beside it is the honest size.
        "mapped_own_tenant": list(_display_slugs(radius.mapped_own_tenant_slugs)),
        "mapped_other_tenant_rows": radius.mapped_other_tenant_rows,
        "mapped_unmaterialized_rows": radius.mapped_unmaterialized_rows,
        "strands_total": radius.strands_total,
        "strands_own_tenant": list(_display_slugs(radius.strands_own_tenant)),
        "strands_other_tenant_count": radius.strands_other_tenant_count,
    }


@router.get("/coord/cognito/groups/{group_name}/users")
async def list_cognito_group_users(
    current_user: UserModel = Depends(require_admin),
    group_name: str = Depends(validated_group_name),
) -> dict[str, Any]:
    """List the members of a Cognito group. 404 if no such group.
    Superuser-gated.

    Read-only, so no audit row and no rate limit — but it does take the
    group name in the path, so it gets the 400 validator like its three
    mutating siblings.
    """
    try:
        users = await asyncio.to_thread(cognito_admin.list_users_in_group, group_name)
    except CognitoInvalidParameterError as exc:
        # Ordering is load-bearing — see `_invalid_parameter_http`.
        raise _invalid_parameter_http(exc) from exc
    except CognitoAdminError as exc:
        raise _cognito_http_error(
            exc,
            log_event="cognito_group_users_list_failed",
            fallback_detail="Could not list group members.",
            group_name=group_name,
        ) from exc
    return {"users": users}


@router.post("/coord/cognito/groups/{group_name}/users")
@user_limiter.shared_limit(
    _GROUP_MEMBER_RATE_LIMIT,
    scope="cognito-group-add-member",
    key_func=get_authorization_identifier,
    exempt_when=_rate_limiting_disabled,
)
async def add_cognito_group_user(
    request: Request,
    body: _GroupMemberBody,
    current_user: UserModel = Depends(require_admin),
    group_name: str = Depends(validated_group_name),
    db: AsyncSession = Depends(get_async_db),
) -> dict[str, Any]:
    """Add a user (resolved by email) to a Cognito group. Superuser-gated,
    rate-limited, audited.

    404 if no user has that email; 409 if the email is ambiguous (>1 match);
    400 if the email or the group name is one Cognito rejects as malformed.
    """
    try:
        username = await asyncio.to_thread(
            cognito_admin.resolve_username_for_email, body.email
        )
    except CognitoAmbiguousEmailError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except CognitoInvalidParameterError as exc:
        # Ordering is load-bearing — see `_invalid_parameter_http`. An email
        # Cognito will not accept in a `ListUsers` filter is the caller's
        # typo, not a broken pool.
        raise _invalid_parameter_http(exc) from exc
    except CognitoAdminError as exc:
        raise _cognito_http_error(
            exc,
            log_event="cognito_email_resolve_failed",
            fallback_detail="Could not resolve user by email.",
            email=body.email,
        ) from exc
    if not username:
        raise HTTPException(status_code=404, detail=f"No user with email: {body.email}")

    try:
        await asyncio.to_thread(cognito_admin.add_user_to_group, username, group_name)
    except CognitoInvalidParameterError as exc:
        # Ordering is load-bearing — see `_invalid_parameter_http`.
        raise _invalid_parameter_http(exc) from exc
    except CognitoAdminError as exc:
        raise _cognito_http_error(
            exc,
            log_event="cognito_group_add_user_failed",
            fallback_detail="Could not add user to group.",
            group_name=group_name,
            email=body.email,
        ) from exc
    await _write_cognito_group_audit(
        db,
        actor_user_id=current_user.id,
        action="add_user_to_group",
        group_name=group_name,
        target_email=body.email,
        target_username=username,
    )
    return {"ok": True, "username": username}


@router.delete("/coord/cognito/groups/{group_name}/users")
@user_limiter.shared_limit(
    _GROUP_MEMBER_RATE_LIMIT,
    scope="cognito-group-remove-member",
    key_func=get_authorization_identifier,
    exempt_when=_rate_limiting_disabled,
)
async def remove_cognito_group_user(
    request: Request,
    body: _GroupMemberBody,
    current_user: UserModel = Depends(require_admin),
    group_name: str = Depends(validated_group_name),
    db: AsyncSession = Depends(get_async_db),
) -> dict[str, Any]:
    """Remove a user (resolved by email) from a Cognito group.
    Superuser-gated, rate-limited, audited.

    404 if no user has that email; 409 if the email is ambiguous (>1 match);
    400 if the email or the group name is one Cognito rejects as malformed.
    """
    try:
        username = await asyncio.to_thread(
            cognito_admin.resolve_username_for_email, body.email
        )
    except CognitoAmbiguousEmailError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except CognitoInvalidParameterError as exc:
        # Ordering is load-bearing — see `_invalid_parameter_http`. An email
        # Cognito will not accept in a `ListUsers` filter is the caller's
        # typo, not a broken pool.
        raise _invalid_parameter_http(exc) from exc
    except CognitoAdminError as exc:
        raise _cognito_http_error(
            exc,
            log_event="cognito_email_resolve_failed",
            fallback_detail="Could not resolve user by email.",
            email=body.email,
        ) from exc
    if not username:
        raise HTTPException(status_code=404, detail=f"No user with email: {body.email}")

    try:
        await asyncio.to_thread(
            cognito_admin.remove_user_from_group, username, group_name
        )
    except CognitoInvalidParameterError as exc:
        # Ordering is load-bearing — see `_invalid_parameter_http`.
        raise _invalid_parameter_http(exc) from exc
    except CognitoAdminError as exc:
        raise _cognito_http_error(
            exc,
            log_event="cognito_group_remove_user_failed",
            fallback_detail="Could not remove user from group.",
            group_name=group_name,
            email=body.email,
        ) from exc
    await _write_cognito_group_audit(
        db,
        actor_user_id=current_user.id,
        action="remove_user_from_group",
        group_name=group_name,
        target_email=body.email,
        target_username=username,
    )
    return {"ok": True, "username": username}


# ---- Tenant RENAME (plan 2026-09-17-tenant-rename, Phases C + D5) --------
#
# Defined HERE, at the end of the module, rather than beside
# ``create_user_tenant``: the route is rate-limited with the same
# ``user_limiter.shared_limit`` wrapper the Cognito group routes carry, and a
# decorator is evaluated at import time in file order — so it must sit below
# ``_rate_limiting_disabled`` and ``_CREATE_GROUP_RATE_LIMIT``. Its body model,
# ``TenantRenameIn``, stays beside ``TenantCreateIn``.

#: One rename can CREATE a Cognito group and add every member of the old home
#: group to it (the D5 follow-through below), so it is paced like the group
#: create route it may perform — never looser than the most expensive thing it
#: can do.
_TENANT_RENAME_RATE_LIMIT = _CREATE_GROUP_RATE_LIMIT

# How long the post-rename home-group migration may spend copying members
# before it stops and REPORTS a partial. Sized under the frontend's own
# request ceiling so the answer still reaches the operator: see the loop in
# `_migrate_home_group` for why an unreported partial is the failure mode
# worth spending a constant on.
_HOME_GROUP_MIGRATION_BUDGET_SECONDS = 25

HomeGroupMigrationStatus = Literal[
    "migrated",
    # Some members copied, then the budget ran out. Distinct from "failed":
    # nothing went wrong, the work was simply larger than one request, and
    # the count in `members_copied` is what the operator needs to finish it.
    "partial",
    "requires_superuser",
    "target_exists",
    "target_mapped",
    "absent",
    "failed",
]


def _home_group_outcome(
    status: HomeGroupMigrationStatus,
    detail: str,
    *,
    old_group: str,
    new_group: str,
    members_copied: int = 0,
    new_group_created: bool = False,
) -> dict[str, Any]:
    return {
        "status": status,
        "detail": detail,
        "old_group": old_group,
        "new_group": new_group,
        "members_copied": members_copied,
        # True whenever THIS call created `new_group` — including on `failed`,
        # where a half-populated group now exists in the shared pool and the
        # operator has to know it is there.
        "new_group_created": new_group_created,
    }


async def _migrate_home_group(
    db: AsyncSession | None,
    *,
    current_user: UserModel,
    old_group: str,
    new_group: str,
    expected_old_group: str | None,
) -> dict[str, Any]:
    """Carry ``<old>-home`` to ``<new>-home`` after a coord slug rename (D5).

    Never raises and never rolls the coord rename back: the rename is already
    committed coord-side, and coord's slug history makes a stale home group
    harmless (it still resolves to the renamed tenant), so this is hygiene
    whose outcome is REPORTED rather than enforced. Every failure — a Cognito
    error, an unreadable mapping check, or anything unexpected — becomes
    ``failed`` with "the rename is complete" wording, never a 500 the caller
    would read as "the rename failed" and retry.

    The rules, each a refusal to widen what a tenant admin can do:

    * **Coord's answer must be self-consistent.** ``home_group_to_migrate``
      must be ``<previous slug>-home``; anything else means the response is not
      what this code understands, and no AWS write is made on its say-so.
    * **Superuser only.** Web's Cognito group routes are ``require_admin``
      (``is_superuser``); a tenant-admin rename must not side-step that gate by
      reaching the same pool through this route. A non-superuser gets
      ``requires_superuser`` and no AWS call is made at all.
    * **Never delete ``<old>-home``.** Delete is the one irreversible Cognito
      act (no undelete) and has its own blast-radius guards on its own route.
    * **Never touch an existing ``<new>-home``.** The pool is SHARED; a group
      by that name may already belong to someone else — ``target_exists``.
    * **Never create a ``<new>-home`` coord already maps.** A mapping naming a
      group that does not exist yet is live the moment the group appears:
      creating it and copying members in would grant them whatever roles that
      mapping carries, in whichever tenant it points at — ``target_mapped``.
      Checked with ``_coord_group_blast_radius``, the pool-wide read the delete
      route's guard uses; an unreadable answer is UNKNOWN and refuses.
    * **Through the same audited helpers** the group routes use: every
      ``create_group`` / ``add_user_to_group`` that lands writes its
      ``auth.cognito_group_admin_events`` row via
      ``_write_cognito_group_audit``.
    """
    if old_group != expected_old_group:
        logger.warning(
            "tenant_rename_home_group_mismatch",
            home_group_to_migrate=old_group,
            expected=expected_old_group,
        )
        return _home_group_outcome(
            "failed",
            f"Coord named “{old_group}” as the home group to move, but the "
            "previous short id implies "
            f"“{expected_old_group or 'unknown'}”. Nothing was changed in "
            "Cognito. The rename itself is complete.",
            old_group=old_group,
            new_group=new_group,
        )

    if not getattr(current_user, "is_superuser", False):
        return _home_group_outcome(
            "requires_superuser",
            f"Cognito group “{old_group}” was not moved: moving a home group "
            "needs a platform superuser. The rename is complete and the old "
            "group still resolves to this tenant.",
            old_group=old_group,
            new_group=new_group,
        )

    created = False
    copied = 0
    total: int | None = None

    def _partial() -> str:
        if not created:
            return f"“{new_group}” was not created."
        of_total = f" of {total}" if total is not None else ""
        return (
            f"“{new_group}” WAS created and holds {copied}{of_total} member(s) "
            f"of “{old_group}” — finish or delete it from the Cognito groups "
            "panel."
        )

    try:
        groups = await asyncio.to_thread(cognito_admin.list_groups)
        names = {g.get("group_name") for g in groups}
        if old_group not in names:
            return _home_group_outcome(
                "absent",
                f"No Cognito group “{old_group}” exists, so there was nothing to move.",
                old_group=old_group,
                new_group=new_group,
            )
        if new_group in names:
            return _home_group_outcome(
                "target_exists",
                f"Cognito group “{new_group}” already exists, so it was left "
                f"untouched and “{old_group}” was not copied into it.",
                old_group=old_group,
                new_group=new_group,
            )
        try:
            radius = await _coord_group_blast_radius(new_group)
        except HTTPException as exc:
            logger.warning(
                "tenant_rename_home_group_mapping_check_failed",
                new_group=new_group,
                status=exc.status_code,
            )
            return _home_group_outcome(
                "failed",
                f"Could not check whether coord already maps “{new_group}”, so "
                "it was not created. The rename itself is complete; "
                f"“{old_group}” was not deleted.",
                old_group=old_group,
                new_group=new_group,
            )
        if radius.mapped_total > 0:
            return _home_group_outcome(
                "target_mapped",
                f"Coord already has {radius.mapped_total} SSO group mapping(s) "
                f"naming “{new_group}”, so creating it would grant its members "
                "those roles. It was not created and nothing was copied. The "
                "rename itself is complete.",
                old_group=old_group,
                new_group=new_group,
            )
        try:
            await asyncio.to_thread(
                cognito_admin.create_group,
                new_group,
                f"Home group (moved from {old_group} by a tenant rename)",
            )
        except CognitoGroupExistsError:
            # Created between the list and the create — somebody else's now.
            return _home_group_outcome(
                "target_exists",
                f"Cognito group “{new_group}” was created by someone else "
                "while this rename ran, so it was left untouched.",
                old_group=old_group,
                new_group=new_group,
            )
        created = True
        await _write_cognito_group_audit(
            db,
            actor_user_id=current_user.id,
            action="create_group",
            group_name=new_group,
            details={"reason": "tenant_rename_home_group", "from": old_group},
        )
        users = await asyncio.to_thread(cognito_admin.list_users_in_group, old_group)
        members = [u for u in users if u.get("username")]
        total = len(members)
        # A WALL-CLOCK BUDGET, because this loop is the only unbounded work in
        # the request and its outcome lives ONLY in the response body.
        #
        # Each member costs one `AdminAddUserToGroup` plus one audit INSERT,
        # sequentially, and `list_users_in_group` paginates without a cap — so
        # a home group with hundreds of members runs for minutes. Nothing
        # cancels it when the caller gives up: the browser's own 60s ceiling
        # fires first, the operator is told the outcome is unknown, and the
        # record that a half-populated group now exists in the SHARED Cognito
        # pool dies with the response nobody received.
        #
        # Stopping at the budget converts that into a reported partial: the
        # same `_partial()` sentence the failure arms already carry, with the
        # count, while the answer can still be delivered. Deliberately smaller
        # than the client ceiling so the response wins the race.
        deadline = time.monotonic() + _HOME_GROUP_MIGRATION_BUDGET_SECONDS
        for user in members:
            if time.monotonic() >= deadline:
                logger.warning(
                    "tenant_rename_home_group_migration_budget_exhausted",
                    old_group=old_group,
                    new_group=new_group,
                    members_copied=copied,
                    members_total=total,
                    budget_seconds=_HOME_GROUP_MIGRATION_BUDGET_SECONDS,
                )
                return _home_group_outcome(
                    "partial",
                    f"Moving “{old_group}” to “{new_group}” ran out of time after "
                    f"{_HOME_GROUP_MIGRATION_BUDGET_SECONDS}s. {_partial()} "
                    f"The rename itself is complete; “{old_group}” was not deleted.",
                    old_group=old_group,
                    new_group=new_group,
                    members_copied=copied,
                    new_group_created=created,
                )
            username = user["username"]
            await asyncio.to_thread(
                cognito_admin.add_user_to_group, username, new_group
            )
            copied += 1
            await _write_cognito_group_audit(
                db,
                actor_user_id=current_user.id,
                action="add_user_to_group",
                group_name=new_group,
                target_email=user.get("email"),
                target_username=username,
                details={"reason": "tenant_rename_home_group", "from": old_group},
            )
    except CognitoAdminError as exc:
        logger.warning(
            "tenant_rename_home_group_migration_failed",
            old_group=old_group,
            new_group=new_group,
            new_group_created=created,
            members_copied=copied,
            error=str(exc),
        )
        return _home_group_outcome(
            "failed",
            f"Moving “{old_group}” to “{new_group}” failed: {exc}. {_partial()} "
            f"The rename itself is complete; “{old_group}” was not deleted.",
            old_group=old_group,
            new_group=new_group,
            members_copied=copied,
            new_group_created=created,
        )
    except Exception as exc:  # noqa: BLE001 - coord already committed the rename
        # Anything else (a non-Cognito bug, a malformed helper answer) must not
        # become a 500: coord has committed, and a 500 reads as "not renamed".
        logger.exception(
            "tenant_rename_home_group_migration_crashed",
            old_group=old_group,
            new_group=new_group,
            new_group_created=created,
            members_copied=copied,
        )
        return _home_group_outcome(
            "failed",
            f"Moving “{old_group}” to “{new_group}” hit an unexpected error "
            f"({type(exc).__name__}). {_partial()} The rename itself is "
            f"complete; “{old_group}” was not deleted.",
            old_group=old_group,
            new_group=new_group,
            members_copied=copied,
            new_group_created=created,
        )
    return _home_group_outcome(
        "migrated",
        f"Created “{new_group}” and copied {copied} member(s) from "
        f"“{old_group}”. “{old_group}” was kept — delete it from the Cognito "
        "groups panel once nothing depends on it.",
        old_group=old_group,
        new_group=new_group,
        members_copied=copied,
        new_group_created=True,
    )


@router.patch("/tenants/{tenant_id}")
@user_limiter.shared_limit(
    _TENANT_RENAME_RATE_LIMIT,
    scope="tenant-rename",
    key_func=get_authorization_identifier,
    exempt_when=_rate_limiting_disabled,
)
async def rename_user_tenant(
    request: Request,
    tenant_id: UUID,
    body: TenantRenameIn,
    current_user: UserModel = Depends(get_current_active_user_async),
    db: AsyncSession = Depends(get_async_db),
) -> Any:
    """Rename a tenant ("Project") — its display name, its slug, or both.

    A thin bearer-forwarding proxy to coord's ``PATCH /coord/tenants/:tenant_id``
    (plan ``2026-09-17-tenant-rename`` D1), plus the D5 home-group
    follow-through. Authorization is coord's, and two-layer there: the admin
    SSO router's ``require_role("admin")`` for the ACTIVE tenant, then
    ``path tenant_id == active tenant`` and ``is_tenant_admin`` under the row
    lock. So the active-tenant header is set to the PATH tenant here — the
    operator is renaming that tenant, whatever the switcher currently shows.

    Only the fields the caller sent cross the wire. Coord answers::

        { "tenant_id", "slug", "display_name",
          "previous": {"slug", "display_name"}, "changed",
          "group_mappings_moved", "home_group_to_migrate" }

    forwarded verbatim, with ``home_group_migration`` merged in whenever coord
    names a ``home_group_to_migrate`` (see ``_migrate_home_group``). Coord's
    4xx answers pass through with coord's body as ``detail``:
    ``400 empty_patch|invalid_name|invalid_slug|reserved_name``,
    ``403 tenant_mismatch|admin_required``,
    ``404 tenant_not_found``,
    ``409 slug_taken|slug_pinned|concurrent_group_mapping``; ``502`` when coord
    is unreachable.

    ``request`` is also required by the slowapi limiter.
    """
    # Captured INLINE, deliberately NOT as ``Depends(capture_caller_bearer)``
    # — the same trap ``create_user_tenant`` documents: FastAPI runs a sync
    # dependency in a threadpool with a COPIED context, so its
    # ``ContextVar.set()`` never reaches this coroutine and coord would answer
    # ``401 missing operator Bearer token``. Do not "tidy" it into a Depends.
    capture_caller_bearer(request)
    # The rename targets the PATH tenant, so coord's role check must evaluate
    # that tenant rather than whatever the switcher header carried. Set after
    # the capture, which would otherwise overwrite it with the header value.
    _caller_active_tenant.set(str(tenant_id))
    result = await _proxy_coord_patch(
        f"/coord/tenants/{tenant_id}",
        body.model_dump(exclude_none=True),
        forward_bearer=True,
    )

    if isinstance(result, dict):
        old_home = result.get("home_group_to_migrate")
        new_slug = result.get("slug")
        previous = result.get("previous")
        prev_slug = previous.get("slug") if isinstance(previous, dict) else None
        if isinstance(old_home, str) and old_home and isinstance(new_slug, str):
            result["home_group_migration"] = await _migrate_home_group(
                db,
                current_user=current_user,
                old_group=old_home,
                new_group=f"{new_slug}-home",
                expected_old_group=(
                    f"{prev_slug}-home" if isinstance(prev_slug, str) else None
                ),
            )
    return result
