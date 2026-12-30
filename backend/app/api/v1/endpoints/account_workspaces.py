"""Account workspaces — which workspaces may use the signed-in user's computers.

Plan ``2026-11-07-pair-a-runner-once-to-the-account-and-reach-every-tenant``
Phase 3. Two routes under ``/api/v1/operations``, proxying coord's account
consent doors (qontinui-coord ``account_consent.rs``):

* ``GET /coord/me/tenant-consents`` — every tenant the caller is a member of,
  whether the caller accepted it for their own computers, and how each of those
  computers stands there;
* ``PUT /coord/me/tenant-consents/{tenant_id}`` — body ``{"accepted": bool}``:
  accept the tenant for all of the caller's computers, or withdraw.

**Who may call.** Any active signed-in user, through
``get_current_active_user_async`` alone. Consent is the account's own act about
its own computers, so a tenant-admin gate would be wrong twice: it would refuse
the invited member the door exists for, and being an admin gives nobody a say in
another account's computers.

**Whose consent.** Coord takes the operator from the forwarded Cognito bearer
and from nothing else. This route has no operator, user or device field to
forward: an unknown body key is a 422 before any coord call, and query
parameters are not passed on. The Project selector's header is deliberately not
forwarded either: the account's consents do not depend on which project the page
is showing.

**What comes back.**

* Coord's typed refusal (a JSON object with a string ``error``) keeps its status
  and body.
* A coord that predates the routes is ``503 account_consent_route_missing``.
* An answer that is not coord's documented one (a gateway's page, a 2xx that does
  not parse) is ``502 coord_answer_unreadable``.
* Coord not answering is ``502``/``504`` ``coord_unreachable`` when nothing was
  sent, ``coord_answer_lost`` when something may have been.

None of these is ever an empty list: they all mean the state is UNKNOWN.

**``outcome`` on a failed PUT.** ``not_applied`` when coord cannot have acted,
``unknown`` when it may have (its answer was lost or unreadable, or it failed
with a 5xx that does not say nothing was written). That includes its ``503
account_consent_outcome_unknown``: the COMMIT itself failed. ``outcome`` is absent
from coord's own 4xx refusals and from its ``503 account_consent_unavailable``,
which it answers only for a failure before the COMMIT, so nothing was changed.

**A coord 401 stays a 401.** The web client then refreshes a stale token and
replays the request. That is safe for the PUT: coord's sign-in layer answers 401
before the handler runs, so a refused PUT wrote nothing. (``fleet_device_bindings``
hides coord's 401 because its batch may have acted on earlier ids; this route
makes one call.)

A sibling module of the ``operations`` package for the reason
``fleet_device_bindings`` gives; the coord call is made here because the shared
helpers collapse a request that was never sent and an answer that was lost.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

import httpx
import structlog
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, StrictBool, ValidationError

from app.api.coord_proxy import _coord_error_detail, _extract_caller_token
from app.api.deps import get_current_active_user_async
from app.core.config import settings
from app.models.user import User

logger = structlog.get_logger(__name__)

router = APIRouter()

_COORD_PATH = "/coord/me/tenant-consents"

#: An accept or a withdraw waits for coord's per-tenant lock and touches every
#: computer the account owns, so it gets longer than the shared 5 s read budget.
#: Reaching coord at all must still fail fast.
_TIMEOUT = httpx.Timeout(20.0, connect=5.0)

#: Coord's typed failure before the COMMIT: nothing was changed. Every other 5xx
#: on a PUT, ``account_consent_outcome_unknown`` included, may have been applied.
_CONSENT_UNAVAILABLE = "account_consent_unavailable"

#: httpx failures raised before the request left: coord cannot have acted.
_NEVER_SENT = (
    httpx.ConnectError,
    httpx.ConnectTimeout,
    httpx.PoolTimeout,
    httpx.UnsupportedProtocol,
    httpx.ProxyError,
)

Outcome = Literal["not_applied", "unknown"]


class AccountWorkspaceDevice(BaseModel):
    """One of the caller's own computers, as it stands in one workspace."""

    device_id: UUID
    name: str
    #: Signed in to the caller's account now. A computer that once was stays
    #: listed, because the workspace may still reach it.
    paired: bool
    bound: bool
    #: The workspace can reach it: bound there, or homed there and not cut off.
    connected: bool
    #: ``operator_unbind`` | ``owner_declined`` | ``owner_withdrew``, or null.
    #: A plain string so a reason a newer coord adds is shown, not refused.
    unbound_reason: str | None
    bindable: bool
    #: The computer's own preference: ``account`` | ``off``.
    autobind: str


class AccountWorkspace(BaseModel):
    """One workspace that is, or may still be, connected to the caller."""

    tenant_id: UUID
    slug: str
    display_name: str | None
    #: ``live`` | ``awaiting_acceptance`` | ``withdrawn`` | ``lapsed`` |
    #: ``membership_start_unknown`` | ``membership_ended`` (no longer a member,
    #: listed until the caller withdraws and nothing is connected).
    state: str
    accepted_at: datetime | None
    accepted_via: str | None
    withdrawn_at: datetime | None
    devices: list[AccountWorkspaceDevice]


class AccountWorkspacesResponse(BaseModel):
    """The caller's workspaces, and those they left that are not cut off yet."""

    tenants: list[AccountWorkspace]


class AccountWorkspaceConsentRequest(BaseModel):
    """Closed body: the choice, and nothing that could name a subject."""

    model_config = ConfigDict(extra="forbid")

    accepted: StrictBool


class AccountWorkspaceConsentResponse(BaseModel):
    """The consent as it now reads and, on a withdraw, what it disconnected."""

    tenant_id: UUID
    state: str
    accepted_at: datetime | None
    accepted_via: str | None
    withdrawn_at: datetime | None
    unbound_device_ids: list[UUID]
    #: Computers still listed in the workspace after a withdraw, because it is
    #: their home and they had no other one to move to.
    still_home_device_ids: list[UUID]


def _failure(
    status: int,
    error: str,
    message: str,
    *,
    outcome: Outcome | None,
    coord_status: int | None = None,
) -> HTTPException:
    detail: dict[str, Any] = {"error": error, "message": message}
    if coord_status is not None:
        detail["coord_status"] = coord_status
    if outcome is not None:
        detail["outcome"] = outcome
    return HTTPException(status_code=status, detail=detail)


async def _call_coord(
    request: Request, method: Literal["GET", "PUT"], path: str, body: Any = None
) -> httpx.Response:
    """Send one request to coord as the caller, or raise what is known."""
    writing = method == "PUT"
    token = _extract_caller_token(request)
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    try:
        async with httpx.AsyncClient(timeout=_TIMEOUT) as client:
            return await client.request(
                method, f"{settings.COORD_URL}{path}", headers=headers, json=body
            )
    except _NEVER_SENT as exc:
        logger.warning("account_workspaces_unreachable", error_type=type(exc).__name__)
        timed_out = isinstance(exc, httpx.TimeoutException)
        raise _failure(
            504 if timed_out else 502,
            "coord_unreachable",
            "The workspace service could not be reached.",
            outcome="not_applied" if writing else None,
        ) from exc
    except httpx.HTTPError as exc:
        logger.warning("account_workspaces_lost", error_type=type(exc).__name__)
        timed_out = isinstance(exc, httpx.TimeoutException)
        raise _failure(
            504 if timed_out else 502,
            "coord_answer_lost",
            "The workspace service did not answer.",
            outcome="unknown" if writing else None,
        ) from exc


def _raise_unless_success(resp: httpx.Response, *, writing: bool) -> None:
    """Raise for every coord answer that is not a 2xx."""
    status = resp.status_code
    if 200 <= status < 300:
        return
    if status in (404, 405):
        # Neither door answers these, so the route itself is not there.
        raise _failure(
            503,
            "account_consent_route_missing",
            "The workspace service does not offer this yet.",
            outcome="not_applied" if writing else None,
            coord_status=status,
        )
    detail = _coord_error_detail(resp)
    if isinstance(detail, dict) and isinstance(detail.get("error"), str):
        if writing and status >= 500 and detail["error"] != _CONSENT_UNAVAILABLE:
            detail = {**detail, "outcome": "unknown"}
        raise HTTPException(status_code=status, detail=detail)
    if status == 401:
        # A bare 401 is still "sign in again", and wrote nothing.
        raise HTTPException(status_code=401, detail="not_authenticated")
    logger.warning("account_workspaces_unreadable", coord_status=status)
    raise _unreadable(status, writing=writing)


def _unreadable(status: int, *, writing: bool) -> HTTPException:
    return _failure(
        502,
        "coord_answer_unreadable",
        "The workspace service gave an answer that could not be read.",
        outcome="unknown" if writing else None,
        coord_status=status,
    )


def _parse[M: BaseModel](resp: httpx.Response, model: type[M], *, writing: bool) -> M:
    """Coord's documented 2xx body, or UNKNOWN. Never a default."""
    try:
        return model.model_validate(resp.json())
    except (ValueError, ValidationError) as exc:
        logger.warning(
            "account_workspaces_unreadable",
            coord_status=resp.status_code,
            error_type=type(exc).__name__,
        )
        raise _unreadable(resp.status_code, writing=writing) from exc


@router.get("/coord/me/tenant-consents")
async def get_account_workspaces(
    request: Request,
    _user: User = Depends(get_current_active_user_async),
) -> AccountWorkspacesResponse:
    """The caller's workspaces, and how each of their computers stands there."""
    resp = await _call_coord(request, "GET", _COORD_PATH)
    _raise_unless_success(resp, writing=False)
    return _parse(resp, AccountWorkspacesResponse, writing=False)


@router.put("/coord/me/tenant-consents/{tenant_id}")
async def put_account_workspace_consent(
    tenant_id: UUID,
    body: AccountWorkspaceConsentRequest,
    request: Request,
    _user: User = Depends(get_current_active_user_async),
) -> AccountWorkspaceConsentResponse:
    """Accept one workspace for all of the caller's computers, or withdraw."""
    resp = await _call_coord(
        request, "PUT", f"{_COORD_PATH}/{tenant_id}", {"accepted": body.accepted}
    )
    _raise_unless_success(resp, writing=True)
    written = _parse(resp, AccountWorkspaceConsentResponse, writing=True)
    if written.tenant_id != tenant_id:
        logger.warning("account_workspaces_wrong_tenant", tenant_id=str(tenant_id))
        raise _unreadable(resp.status_code, writing=True)
    return written
