"""User-JWT management API for the ``devenv`` digital-twin feature.

Every route is authenticated with the user JWT
(:func:`get_current_active_user_async`).

Access model (P4 org sharing): Applications/Environments are either personal
(``organization_id`` NULL → owner-only) or org-shared (visible to the owner
AND all non-``helper`` members of that org; ``owner``/``admin``/``member``
may edit, ``viewer`` is read-only). Machines stay strictly owner-scoped, but
an org-shared ENVIRONMENT's machine-derived reads (drift, canonical history,
the machines listed inside drift) are authorized through the environment's
accessibility. Ids the caller cannot even VIEW resolve to a **404 not-found**
(NOT a 403) so existence is never leaked; a caller who CAN view but not edit
gets an honest **403 read_only_access**. Sharing/unsharing (changing
``organization_id``) is reserved to the resource OWNER.

Mounted under ``/api/v1/devenv``. Endpoints:

* CRUD ``/applications``
* CRUD ``/machines`` (+ ``POST /machines/{id}/regenerate-enrollment``,
  ``POST /machines/{id}/revoke``)
* ``GET``/``PUT /machines/{id}/ci-node`` — the machine's desired CI-node
  configuration (the runner's ``CiNodeSettings``). The PUT saves and then
  dispatches through coord to the paired runner; see the section comment above
  those handlers for why that is the only write path. These two are the
  module's exception to the user-JWT rule above: they also admit a coord
  device JWT carrying ``user_id`` (``get_audit_actor_principal``), acting as
  that device's owning user.
* ``GET``/``PUT /auto-enroll-policy`` — the owner's connect-time
  auto-enrollment policy (may new boxes self-enroll, and into which
  environment). Owner-scoped; an absent row reads as enabled.
* CRUD ``/environments``
* ``PUT /environments/{id}/canonical`` — atomically set the canonical
  machine (validated owned + has a config row for the env)
* ``GET /environments/{id}/drift`` and
  ``GET /environments/{id}/drift/{machine_id}`` — drift vs canonical
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

import httpx
import structlog
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from qontinui_schemas.common import utc_now
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.coord_proxy import _extract_caller_token
from app.api.deps import (
    ActorPrincipal,
    get_async_db,
    get_audit_actor_principal,
    get_current_active_user_async,
)
from app.config.redis_config import get_redis
from app.core.config import settings
from app.core.refusal import NextActionKind, RefusalCode, refusal_error
from app.crud import devenv_machine_crud
from app.models.devenv import AutoEnrollPolicy, Environment, Machine
from app.models.device import Device
from app.models.user import User
from app.repositories.devenv import (
    application_repo,
    can_edit,
    canonical_log_repo,
    config_history_repo,
    config_repo,
    edit_org_ids,
    environment_repo,
    machine_repo,
)
from app.schemas.devenv import (
    ApplicationCreate,
    ApplicationResponse,
    ApplicationUpdate,
    AutoEnrollPolicyResponse,
    AutoEnrollPolicyUpdate,
    CanonicalChangeResponse,
    CiNodeConfig,
    CiNodeConfigResponse,
    CiNodeReachabilityT,
    ConfigHistoryDiffResponse,
    ConfigHistoryEntry,
    DispatchEnrollRequest,
    DispatchEnrollResponse,
    EnvironmentCreate,
    EnvironmentDriftResponse,
    EnvironmentResponse,
    EnvironmentUpdate,
    MachineCreate,
    MachineCreatedResponse,
    MachineDriftReport,
    MachineResponse,
    MachineUpdate,
    ReposApplyDispatchRequest,
    ReposApplyDispatchResponse,
    SetCanonicalRequest,
    SetMachineEnvironmentRequest,
)
from app.services import coord_device, devenv_drift
from app.services.coord_proxy import post_to_coord
from app.services.devenv_auto_enroll import resolve_target_environment
from app.services.runner_websocket_manager import get_runner_websocket_manager

logger = structlog.get_logger(__name__)

router = APIRouter()

# The tenant-switcher header the frontend sends; captured best-effort onto the
# canonical audit trail (tenants are a coord concept, resolving them
# authoritatively would add a coord round-trip + failure mode to the write).
_ACTIVE_TENANT_HEADER = "X-Qontinui-Active-Tenant"


def _best_effort_tenant_id(request: Request) -> UUID | None:
    """Parse the active-tenant header as a UUID, or ``None`` (never raises)."""
    raw = request.headers.get(_ACTIVE_TENANT_HEADER)
    if not raw:
        return None
    try:
        return UUID(raw.strip())
    except (ValueError, AttributeError):
        return None


# ---------------------------------------------------------------------------
# Shared error helpers
# ---------------------------------------------------------------------------


def _not_found(resource: str) -> HTTPException:
    """Build a 404 — used for both missing and cross-owner ids."""
    return HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail={"code": f"{resource}_not_found", "message": f"{resource} not found."},
    )


def _conflict(code: str, message: str) -> HTTPException:
    """Build a 409 conflict."""
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail={"code": code, "message": message},
    )


def _read_only(resource: str) -> HTTPException:
    """Build the 403 for a VIEWER who can see a shared resource but not edit it.

    Unlike the never-leak 404 for non-members, a viewer legitimately sees the
    resource — telling them "read-only" is honest UX rather than a leak.
    """
    return HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail={
            "code": "read_only_access",
            "message": f"You have read-only access to this {resource}.",
        },
    )


def _forbidden(code: str, message: str) -> HTTPException:
    """Build a 403 with an explicit code."""
    return HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail={"code": code, "message": message},
    )


async def _require_org_edit_membership(
    db: AsyncSession, user_id: UUID, organization_id: UUID | None
) -> None:
    """403 unless the user holds an edit-capable role in ``organization_id``.

    Used when SETTING a share target: sharing a resource into an org requires
    the sharer to be an owner/admin/member of that org (a viewer/helper/
    non-member cannot pull resources into an org). ``None`` (personal) always
    passes.
    """
    if organization_id is None:
        return
    if organization_id not in await edit_org_ids(db, user_id):
        raise _forbidden(
            "organization_access_denied",
            "You are not a member with edit rights in that organization.",
        )


async def _get_editable_environment(
    db: AsyncSession, user_id: UUID, env_id: UUID
) -> Environment:
    """Resolve an environment for an EDIT route: 404 non-member, 403 viewer."""
    env = await environment_repo.get_viewable(db, user_id=user_id, env_id=env_id)
    if env is None:
        raise _not_found("environment")
    if not await can_edit(db, user_id, resource=env):
        raise _read_only("environment")
    return env


# ---------------------------------------------------------------------------
# Applications
# ---------------------------------------------------------------------------


@router.post(
    "/applications",
    response_model=ApplicationResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_application(
    payload: ApplicationCreate,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> ApplicationResponse:
    """Create an application (slug unique per owner).

    ``organization_id`` shares it from birth — the caller must hold an
    edit-capable role in that org.
    """
    if await application_repo.slug_exists(
        db, owner_id=current_user.id, slug=payload.slug
    ):
        raise _conflict("application_slug_taken", "Slug already in use.")
    await _require_org_edit_membership(db, current_user.id, payload.organization_id)
    app = await application_repo.create(
        db,
        owner_id=current_user.id,
        name=payload.name,
        slug=payload.slug,
        description=payload.description,
        organization_id=payload.organization_id,
    )
    await db.commit()
    return ApplicationResponse.model_validate(app)


@router.get("/applications", response_model=list[ApplicationResponse])
async def list_applications(
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> list[ApplicationResponse]:
    """List the applications the caller can view (owned + org-shared)."""
    apps = await application_repo.list_accessible(db, user_id=current_user.id)
    return [ApplicationResponse.model_validate(a) for a in apps]


@router.get("/applications/{application_id}", response_model=ApplicationResponse)
async def get_application(
    application_id: UUID,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> ApplicationResponse:
    """Get one application (owned or org-shared)."""
    app = await application_repo.get_viewable(
        db, user_id=current_user.id, app_id=application_id
    )
    if app is None:
        raise _not_found("application")
    return ApplicationResponse.model_validate(app)


@router.patch("/applications/{application_id}", response_model=ApplicationResponse)
async def update_application(
    application_id: UUID,
    payload: ApplicationUpdate,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> ApplicationResponse:
    """Partially update an application (edit access; sharing is owner-only)."""
    app = await application_repo.get_viewable(
        db, user_id=current_user.id, app_id=application_id
    )
    if app is None:
        raise _not_found("application")
    if not await can_edit(db, current_user.id, resource=app):
        raise _read_only("application")
    fields = payload.model_dump(exclude_unset=True)
    if "organization_id" in fields:
        # Sharing/unsharing is the OWNER's call — an org member with edit
        # rights may change content, but not move the resource between orgs.
        if app.owner_user_id != current_user.id:
            raise _forbidden(
                "owner_only_operation",
                "Only the owner can share or unshare an application.",
            )
        # Sharing INTO an org requires the owner to hold an edit-capable
        # role there; unsharing (null) is always allowed for the owner.
        await _require_org_edit_membership(
            db, current_user.id, fields["organization_id"]
        )
    if "slug" in fields and await application_repo.slug_exists(
        db,
        owner_id=app.owner_user_id,
        slug=fields["slug"],
        exclude_id=application_id,
    ):
        raise _conflict("application_slug_taken", "Slug already in use.")
    app = await application_repo.update(db, app=app, fields=fields)
    await db.commit()
    return ApplicationResponse.model_validate(app)


@router.delete("/applications/{application_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_application(
    application_id: UUID,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> None:
    """Delete an application (edit access)."""
    app = await application_repo.get_viewable(
        db, user_id=current_user.id, app_id=application_id
    )
    if app is None:
        raise _not_found("application")
    if not await can_edit(db, current_user.id, resource=app):
        raise _read_only("application")
    await application_repo.delete(db, app=app)
    await db.commit()


# ---------------------------------------------------------------------------
# Machines
# ---------------------------------------------------------------------------


@router.post(
    "/machines",
    response_model=MachineCreatedResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_machine(
    payload: MachineCreate,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> MachineCreatedResponse:
    """Register a machine and mint its one-time enrollment code."""
    if await machine_repo.name_exists(db, owner_id=current_user.id, name=payload.name):
        raise _conflict("machine_name_taken", "Machine name already in use.")
    # Validate the optional environment binding is EDITABLE by the caller
    # (owned, or org-shared with an edit-capable role). Non-viewable ids
    # resolve to 404 per the module convention; a viewer gets the honest 403.
    if payload.environment_id is not None:
        await _get_editable_environment(db, current_user.id, payload.environment_id)
    machine = await machine_repo.create(
        db,
        owner_id=current_user.id,
        name=payload.name,
        hostname=payload.hostname,
        description=payload.description,
        environment_id=payload.environment_id,
    )
    # Stamp provenance at the writer so new rows are honest from day one. Rows
    # created before devenv_09 keep NULL (= origin unknown) and are never
    # backfilled with a guess.
    machine.enrollment_origin = "manual"
    devenv_machine_crud.mint_enrollment_code(machine)
    await db.flush()
    await db.refresh(machine)
    await db.commit()
    return MachineCreatedResponse.from_model(machine)


@router.post(
    "/machines/dispatch-enroll",
    response_model=DispatchEnrollResponse,
    status_code=status.HTTP_201_CREATED,
)
async def dispatch_enroll(
    payload: DispatchEnrollRequest,
    request: Request,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> DispatchEnrollResponse:
    """Create a machine + dispatch an enroll directive to a paired runner.

    Phase 3 (dispatched self-enroll): the operator picks an already-paired
    coord device in the dashboard; the server mints the machine + one-time
    code, binds it to the chosen device, then asks coord to publish an enroll
    directive to that device's runner. The runner enrolls itself — no terminal,
    no copy-paste.

    Once the request is ACCEPTED, the machine + code are always created and
    returned even if the dispatch itself is rejected (device offline, coord
    unreachable, coord refuses), so the UI can fall back to the copy-paste
    command (Phase 1(b)). Coord's admin-gated route resolves the operator from
    the forwarded Cognito bearer.

    Two refusals happen BEFORE any of that, and neither creates a machine or a
    code:

    * **404 ``device_not_found``** — ``target_device_id`` is not a device this
      caller owns (or does not exist; the two are deliberately indistinguishable).
    * **409 ``device_already_has_machine``** — the device already has a live
      machine row, so binding another would breach
      ``uq_devenv_machine_active_coord_device``. With connect-time
      auto-enrollment on this is an ordinary outcome, not an edge case: the
      engine enrolls a box the moment it connects, while the dashboard picker
      still offers it. The remedy is the caller's — revoke or delete the
      existing machine first — which is why it is a typed code and not a 500.

    Two transports, tried in order. When the device is connected, the directive
    goes down the authenticated device WebSocket web already holds; otherwise
    (or if that send does not land) it falls back to the coord hop exactly as
    it shipped. ``dispatched`` means the same thing on both paths, so no caller
    changes.

    AUTHORIZATION LIVES HERE, not in either transport. This route used to be
    authorized only by the transport it happened to use: coord's
    ``POST /devenv/enroll-dispatch`` sits behind ``require_role(admin)``, so
    only an operator could reach a device through it. The socket transport has
    no such gate — web holds the device's socket directly — so with the socket
    tried first, a non-admin who named ANY connected device would have had a
    machine row of their own bound to someone else's box, and would then have
    received that box's environment captures.

    So the caller's ownership of ``target_device_id`` is checked ONCE, up
    front, and both transports are downstream of it. A device that is not the
    caller's own resolves to 404 exactly like every other cross-owner id in
    this module (existence is never leaked), and nothing is created before the
    check passes.
    """
    # The gate — before the name check, so a non-owner cannot even probe which
    # of their own names are free against someone else's device, and long
    # before any row exists.
    owned_device = await db.scalar(
        select(Device.device_id).where(
            Device.device_id == payload.target_device_id,
            Device.user_id == current_user.id,
        )
    )
    if owned_device is None:
        raise _not_found("device")

    if await machine_repo.name_exists(db, owner_id=current_user.id, name=payload.name):
        raise _conflict("machine_name_taken", "Machine name already in use.")
    if payload.environment_id is not None:
        await _get_editable_environment(db, current_user.id, payload.environment_id)
    # devenv_10 pre-check: the device may already have a live machine row (the
    # connect-time engine creates one the moment a paired box comes online).
    # Without this the bind below trips ``uq_devenv_machine_active_coord_device``
    # at flush time — an untyped 500 on a poisoned transaction, in place of the
    # documented "machine + code are ALWAYS created and returned" contract.
    existing = await devenv_machine_crud.live_machine_for_device(
        db, coord_device_id=payload.target_device_id
    )
    if existing is not None:
        raise _conflict(
            devenv_machine_crud.DEVICE_ALREADY_HAS_MACHINE_CODE,
            devenv_machine_crud.DEVICE_ALREADY_HAS_MACHINE_MESSAGE,
        )

    machine = await machine_repo.create(
        db,
        owner_id=current_user.id,
        name=payload.name,
        hostname=payload.hostname,
        description=payload.description,
        environment_id=payload.environment_id,
    )
    # Bind the machine to the chosen coord device up front (the dispatch flow
    # knows the device; the copy-paste flow learns it only at enroll-consume).
    machine.coord_device_id = payload.target_device_id
    # Operator-pushed, on either transport below — the origin describes who
    # asked for the machine, not which wire carried the directive.
    machine.enrollment_origin = "dispatched"
    devenv_machine_crud.mint_enrollment_code(machine)
    try:
        await db.flush()
        await db.refresh(machine)
        await db.commit()
    except IntegrityError:
        # The pre-check above is not the guarantee — the index is, and a
        # connect-time auto-enrollment can land between the two. Roll back
        # (the transaction is poisoned) and answer with the SAME typed 409 the
        # pre-check does, so a caller never has to tell the two apart.
        await db.rollback()
        raise _conflict(
            devenv_machine_crud.DEVICE_ALREADY_HAS_MACHINE_CODE,
            devenv_machine_crud.DEVICE_ALREADY_HAS_MACHINE_MESSAGE,
        ) from None

    created = MachineCreatedResponse.from_model(machine)

    # Prefer the device socket web is already holding (plan
    # ``2026-08-05-devenv-auto-enrollment-on-connection``, decision 1B). The
    # coord hop below is fire-and-forget onto a DIFFERENT socket that may be
    # down (it no-ops without a coord URL and backs off to 60s); this one we
    # can confirm is up before we use it, and the runner acks on it.
    #
    # ``dispatched`` keeps exactly its existing meaning — "the directive was
    # handed off" — so the dashboard and the copy-paste fallback are unchanged
    # either way. Any failure here falls through to the shipped coord path
    # rather than failing the request: the machine + code are already created
    # and returned regardless.
    socket_payload: dict[str, object] = {
        "enrollment_code": created.enrollment_code,
        "machine_id": str(machine.id),
    }
    if machine.environment_id is not None:
        socket_payload["environment_id"] = str(machine.environment_id)

    try:
        redis = await get_redis()
        manager = await get_runner_websocket_manager(redis)
        # Cross-process Redis state, not the in-process registry: this HTTP
        # request may land on a replica that does not hold the device's socket,
        # where the memory-only check would say "offline" about a live device.
        # The send then publishes via Redis pub/sub
        # (``require_local_connection=False``) so it reaches whichever replica
        # does own the socket.
        if await manager.is_connected_redis(payload.target_device_id):
            sent = await manager.send_devenv_enroll(
                payload.target_device_id,
                socket_payload,
                require_local_connection=False,
            )
            if sent:
                logger.info(
                    "devenv_dispatch_enroll_via_socket",
                    machine_id=str(machine.id),
                    target_device_id=str(payload.target_device_id),
                )
                return DispatchEnrollResponse(machine=created, dispatched=True)
    except Exception as exc:
        # Redis unavailable / manager unresolvable is not a reason to fail an
        # operator's dispatch — the coord path is still there and unchanged.
        logger.warning(
            "devenv_dispatch_enroll_socket_failed",
            machine_id=str(machine.id),
            target_device_id=str(payload.target_device_id),
            error=str(exc),
            error_type=type(exc).__name__,
        )

    # Dispatch the enroll directive to the device's runner via coord. Best-effort:
    # a rejection/timeout does NOT undo the machine — the operator falls back to
    # the copy-paste command. `backend` is omitted so the runner resolves its web
    # base from its own paired profile.
    coord_body: dict[str, object] = {
        "target_device_id": str(payload.target_device_id),
        "enrollment_code": created.enrollment_code,
        "machine_id": str(machine.id),
    }
    if machine.environment_id is not None:
        coord_body["environment_id"] = str(machine.environment_id)

    token = _extract_caller_token(request)
    headers = {"Authorization": f"Bearer {token}"} if token else {}

    try:
        resp = await post_to_coord(
            "/devenv/enroll-dispatch",
            headers=headers,
            json_body=coord_body,
            log_event="devenv_dispatch_enroll",
            machine_id=str(machine.id),
            target_device_id=str(payload.target_device_id),
        )
    except HTTPException as exc:
        # Coord unreachable/timeout — the machine is valid; surface a soft
        # failure so the UI offers the copy-paste fallback.
        detail = exc.detail if isinstance(exc.detail, str) else "coord dispatch failed"
        return DispatchEnrollResponse(
            machine=created, dispatched=False, detail=str(detail)
        )

    if resp.status_code >= 400:
        return DispatchEnrollResponse(
            machine=created,
            dispatched=False,
            detail=f"coord rejected the dispatch (HTTP {resp.status_code})",
        )
    return DispatchEnrollResponse(machine=created, dispatched=True)


@router.post(
    "/machines/{machine_id}/repos-apply-dispatch",
    response_model=ReposApplyDispatchResponse,
)
async def dispatch_repos_apply(
    machine_id: UUID,
    payload: ReposApplyDispatchRequest,
    request: Request,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> ReposApplyDispatchResponse:
    """Ask this machine's runner to reconcile its cloned repositories.

    The server REQUESTS; the box DECIDES. Coord publishes a directive on
    ``events.devenv.repos_apply_requested.<device_id>``; the target's own runner
    runs its local apply and re-captures. Nothing here executes a clone.

    ``dispatched: true`` means coord accepted the directive — not that the box
    acted on it. The runner may legitimately decline (no workspace root
    resolved, canonical and this box on incomparable scopes, free disk below the
    floor), and the outcome shows up as ordinary drift on the next capture.

    Plan ``2026-08-06-devenv-repos-section``, P4.
    """
    machine = await machine_repo.get(
        db, owner_id=current_user.id, machine_id=machine_id
    )
    if machine is None:
        raise _not_found("machine")
    # A machine with no bound coord device has no runner to ask. That is a
    # precondition failure, not a soft dispatch failure: retrying cannot fix it,
    # so say so rather than returning `dispatched: false` and inviting a retry.
    if machine.coord_device_id is None:
        raise _conflict(
            "machine_not_paired",
            "This machine is not bound to a coord device, so there is no runner "
            "to ask. Enroll it from the device first.",
        )

    token = _extract_caller_token(request)
    headers = {"Authorization": f"Bearer {token}"} if token else {}

    try:
        resp = await post_to_coord(
            "/devenv/repos-apply-dispatch",
            headers=headers,
            json_body={
                "target_device_id": str(machine.coord_device_id),
                "confirm": payload.confirm,
            },
            log_event="devenv_dispatch_repos_apply",
            machine_id=str(machine.id),
            target_device_id=str(machine.coord_device_id),
        )
    except HTTPException as exc:
        detail = exc.detail if isinstance(exc.detail, str) else "coord dispatch failed"
        return ReposApplyDispatchResponse(
            dispatched=False, confirm=payload.confirm, detail=str(detail)
        )

    if resp.status_code >= 400:
        return ReposApplyDispatchResponse(
            dispatched=False,
            confirm=payload.confirm,
            detail=f"coord rejected the dispatch (HTTP {resp.status_code})",
        )
    return ReposApplyDispatchResponse(dispatched=True, confirm=payload.confirm)


@router.get("/machines", response_model=list[MachineResponse])
async def list_machines(
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> list[MachineResponse]:
    """List the owner's machines (never exposes key material)."""
    machines = await machine_repo.list(db, owner_id=current_user.id)
    return [MachineResponse.from_model(m) for m in machines]


@router.get("/machines/{machine_id}", response_model=MachineResponse)
async def get_machine(
    machine_id: UUID,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> MachineResponse:
    """Get one machine."""
    machine = await machine_repo.get(
        db, owner_id=current_user.id, machine_id=machine_id
    )
    if machine is None:
        raise _not_found("machine")
    return MachineResponse.from_model(machine)


@router.patch("/machines/{machine_id}", response_model=MachineResponse)
async def update_machine(
    machine_id: UUID,
    payload: MachineUpdate,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> MachineResponse:
    """Partially update a machine's descriptive fields."""
    machine = await machine_repo.get(
        db, owner_id=current_user.id, machine_id=machine_id
    )
    if machine is None:
        raise _not_found("machine")
    fields = payload.model_dump(exclude_unset=True)
    if "name" in fields and await machine_repo.name_exists(
        db, owner_id=current_user.id, name=fields["name"], exclude_id=machine_id
    ):
        raise _conflict("machine_name_taken", "Machine name already in use.")
    machine = await machine_repo.update(db, machine=machine, fields=fields)
    await db.commit()
    return MachineResponse.from_model(machine)


@router.delete("/machines/{machine_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_machine(
    machine_id: UUID,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> None:
    """Delete a machine."""
    machine = await machine_repo.get(
        db, owner_id=current_user.id, machine_id=machine_id
    )
    if machine is None:
        raise _not_found("machine")
    await machine_repo.delete(db, machine=machine)
    await db.commit()


@router.post(
    "/machines/{machine_id}/regenerate-enrollment",
    response_model=MachineCreatedResponse,
)
async def regenerate_enrollment(
    machine_id: UUID,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> MachineCreatedResponse:
    """Mint a fresh one-time enrollment code for a machine.

    Re-enrolling a machine that already has a key rotates its credential:
    the agent must re-enroll with the new code to obtain a new key.

    Clearing ``revoked_at`` un-revokes the row, and that is what makes this the
    sharpest of the three devenv_10 writers: revoke-then-regenerate is the
    reversibility story the whole auto-enrollment default rests on. If the
    device acquired a NEW live machine row while this one was revoked — exactly
    what the connect-time engine does, since the partial index deliberately
    leaves a revoked row out of the way — un-revoking would produce two live
    rows for one device. That is a typed 409, not a 500.
    """
    machine = await machine_repo.get(
        db, owner_id=current_user.id, machine_id=machine_id
    )
    if machine is None:
        raise _not_found("machine")
    if machine.revoked_at is not None and machine.coord_device_id is not None:
        successor = await devenv_machine_crud.live_machine_for_device(
            db,
            coord_device_id=machine.coord_device_id,
            exclude_machine_id=machine.id,
        )
        if successor is not None:
            raise _conflict(
                devenv_machine_crud.DEVICE_ALREADY_HAS_MACHINE_CODE,
                devenv_machine_crud.DEVICE_ALREADY_HAS_MACHINE_MESSAGE,
            )
    devenv_machine_crud.mint_enrollment_code(machine)
    # A fresh enrollment supersedes any prior key — clear it so the old
    # credential stops authenticating once re-enrollment is requested.
    machine.key_hash = None
    machine.enrolled_at = None
    machine.revoked_at = None
    try:
        await db.flush()
        await db.refresh(machine)
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise _conflict(
            devenv_machine_crud.DEVICE_ALREADY_HAS_MACHINE_CODE,
            devenv_machine_crud.DEVICE_ALREADY_HAS_MACHINE_MESSAGE,
        ) from None
    return MachineCreatedResponse.from_model(machine)


@router.post("/machines/{machine_id}/revoke", response_model=MachineResponse)
async def revoke_machine(
    machine_id: UUID,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> MachineResponse:
    """Revoke a machine's key — all future agent calls are rejected."""
    machine = await machine_repo.get(
        db, owner_id=current_user.id, machine_id=machine_id
    )
    if machine is None:
        raise _not_found("machine")
    await devenv_machine_crud.revoke_machine(db, machine)
    await db.commit()
    await db.refresh(machine)
    return MachineResponse.from_model(machine)


@router.put("/machines/{machine_id}/environment", response_model=MachineResponse)
async def set_machine_environment(
    machine_id: UUID,
    payload: SetMachineEnvironmentRequest,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> MachineResponse:
    """Bind (or unbind, with ``environment_id: null``) a machine to an
    environment. Phase 2 P1: the explicit binding that enroll honors, so a
    machine can join a chosen environment even when several exist."""
    machine = await machine_repo.get(
        db, owner_id=current_user.id, machine_id=machine_id
    )
    if machine is None:
        raise _not_found("machine")
    if payload.environment_id is not None:
        await _get_editable_environment(db, current_user.id, payload.environment_id)
    machine = await machine_repo.update(
        db, machine=machine, fields={"environment_id": payload.environment_id}
    )
    await db.commit()
    return MachineResponse.from_model(machine)


# ---------------------------------------------------------------------------
# Auto-enrollment policy (plan 2026-08-05, Phase 5)
#
# The owner's control over the connect-time enrollment engine: may new boxes
# enroll themselves, and where do they land. This pair of routes is what makes
# Phase 4 visible and reversible — shipping the engine without them would leave
# its no-ops exactly as unobservable as the gap the plan set out to close.
#
# Owner-scoped, deliberately, and NOT org-shared like applications and
# environments. The policy keys on ``owner_user_id`` and the engine resolves it
# from the device's verified owner, so there is no second reader for whom an
# org-shared view would mean anything.
# ---------------------------------------------------------------------------


async def _policy_view(
    db: AsyncSession, *, user_id: UUID, policy: AutoEnrollPolicy | None
) -> AutoEnrollPolicyResponse:
    """Render a policy row (or its absence) plus what it actually resolves to.

    An ABSENT row is reported as ``enabled=True, configured=False`` — the
    column default, and the rule the engine follows (decision 3). We do NOT
    materialise a row to read one: an owner who has never opened this surface
    should not acquire state by being looked at, and the default has to keep
    working for the owners who never will.

    ``globally_enabled`` carries the deployment flag alongside the owner's
    setting. Both halves, never one: during the rollout the flag is false
    everywhere and the owner's ``enabled`` is true by default, so reporting
    only the second would describe an engine that is doing nothing as healthy.
    """
    env_count = (
        await db.scalar(
            select(func.count())
            .select_from(Environment)
            .where(Environment.owner_user_id == user_id)
        )
    ) or 0
    effective = await resolve_target_environment(db, user_id=user_id, policy=policy)
    return AutoEnrollPolicyResponse(
        enabled=policy.enabled if policy is not None else True,
        globally_enabled=bool(settings.DEVENV_AUTO_ENROLL_ENABLED),
        target_environment_id=(
            policy.target_environment_id if policy is not None else None
        ),
        configured=policy is not None,
        effective_environment_id=effective,
        environment_count=int(env_count),
        updated_at=policy.updated_at if policy is not None else None,
    )


@router.get("/auto-enroll-policy", response_model=AutoEnrollPolicyResponse)
async def get_auto_enroll_policy(
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> AutoEnrollPolicyResponse:
    """Read the caller's auto-enrollment policy.

    Never creates the row. A missing row reads as enabled with no target, which
    is what the engine does with it.
    """
    policy = await db.scalar(
        select(AutoEnrollPolicy).where(
            AutoEnrollPolicy.owner_user_id == current_user.id
        )
    )
    return await _policy_view(db, user_id=current_user.id, policy=policy)


@router.put("/auto-enroll-policy", response_model=AutoEnrollPolicyResponse)
async def set_auto_enroll_policy(
    payload: AutoEnrollPolicyUpdate,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> AutoEnrollPolicyResponse:
    """Set the caller's auto-enrollment policy, creating the row on first write.

    ``target_environment_id`` must be an environment the caller OWNS. The
    column carries no FK (it is a soft reference, matching
    ``machines.environment_id``), so nothing at the database level stops a
    foreign or dangling id from being stored — and the engine already treats
    one defensively, falling back to the single-environment rule. That defence
    is a backstop for rows written before this route existed, not a licence to
    write bad ones: a stored id that silently never resolves is exactly the
    quiet no-op this phase exists to eliminate, so it is rejected here.

    Cross-owner ids resolve to 404, not 403, so this route cannot be used to
    probe which environment ids exist.
    """
    if payload.target_environment_id is not None:
        owned = await db.scalar(
            select(Environment.id).where(
                Environment.id == payload.target_environment_id,
                Environment.owner_user_id == current_user.id,
            )
        )
        if owned is None:
            raise _not_found("environment")

    policy = await db.scalar(
        select(AutoEnrollPolicy).where(
            AutoEnrollPolicy.owner_user_id == current_user.id
        )
    )
    if policy is None:
        policy = AutoEnrollPolicy(owner_user_id=current_user.id)
        db.add(policy)
    policy.enabled = payload.enabled
    policy.target_environment_id = payload.target_environment_id
    policy.updated_at = utc_now()
    await db.flush()
    await db.commit()
    await db.refresh(policy)
    logger.info(
        "devenv_auto_enroll_policy_set",
        user_id=str(current_user.id),
        enabled=policy.enabled,
        target_environment_id=(
            str(policy.target_environment_id)
            if policy.target_environment_id is not None
            else None
        ),
    )
    return await _policy_view(db, user_id=current_user.id, policy=policy)


# ---------------------------------------------------------------------------
# CI-node configuration (plan 2026-08-07, Phase 4)
#
# THE WRITE PATH, AND WHY THERE IS ONLY ONE.
#
# The runner owns its settings file; nothing in qontinui-web can write it
# directly. There were two candidate doors and one of them already existed:
#
#   (a) coord's `/ws` fanout. The runner's CI-node subscription
#       (`ci_node/subscription.rs`) already holds a socket on the Redis glob
#       `events.ci.*.<device_id>` — a WILDCARD over the whole CI channel family,
#       not a per-channel subscription. A settings directive published on
#       `events.ci.settings_requested.<device_id>` therefore arrives on a socket
#       the device already has open, needing no new connection, no new pattern,
#       and no polling loop. Coord already routes exactly this shape for
#       devenv's own dispatched self-enroll: `POST /devenv/enroll-dispatch`
#       publishes `events.devenv.enroll_requested.<device_id>`, which
#       `dispatch_enroll` above reaches through `post_to_coord`.
#
#   (b) a new pull endpoint on web that the runner polls.
#
# (a) wins and (b) is not built. Adding a poll would mean a second write path
# for the same struct, a second thing to keep in sync with `CiNodeSettings`,
# and a second failure mode — while (a) reuses a transport, an auth model and a
# call helper that are all already load-bearing in this very module. DO NOT ADD
# A POLL PATH LATER: if this door needs to change, change it here.
#
# WHAT WEB HONESTLY KNOWS, AND WHAT IT DOES NOT.
#
# Coord's fanout is fire-and-forget and the runner sends no acknowledgement for
# settings. So the strongest true statement web can make is "coord accepted the
# directive for delivery" — never "the runner applied it". These endpoints
# therefore report three separate facts and never collapse them: what was
# REQUESTED, when it was DISPATCHED, and how REACHABLE the device is according
# to coord's own WS session state. A UI that renders a saved-but-undeliverable
# config as though it were live would be lying, and this shape makes that lie
# require effort.
#
# AND WHEN THE DISPATCH IS REFUSED, WHOSE WORDS THE USER GETS.
#
# The same honesty applies to failures. coord refuses for genuinely different
# reasons, and only some of them are the user's to fix: a `*` in the allowlist
# is a 400 with an explanation they can act on in this form, while a device
# that is not registered to their tenant is a 404 they cannot do anything about
# here. Rendering both as "coord rejected the dispatch (HTTP 4xx)" — which is
# what this endpoint used to do — tells them a number and hides the one thing
# they needed.
#
# So coord's status and its parsed body are forwarded into the response
# (`dispatch_status` / `dispatch_error` / `dispatch_detail`) rather than
# collapsed, in the shape `operations.py::_proxy_coord_passthrough` uses for
# the tenant merge-remediation surface. What is NOT copied from that helper is
# returning coord's status as the endpoint's own: this PUT has already
# committed the save, so a 400 here would report the save as failed. The PUT
# stays 200 with `dispatched=False`, and the refusal rides the body.
# ---------------------------------------------------------------------------

# Coord's route for the CI-node settings directive, the sibling of
# `/devenv/enroll-dispatch`. Coord validates the target device and publishes
# `events.ci.settings_requested.<device_id>` on the family the runner's CI
# socket already subscribes to.
_COORD_CI_NODE_DISPATCH_PATH = "/devenv/ci-node-dispatch"
# Its agent-authed twin (plan
# 2026-09-27-ci-node-shadow-dispatch-never-passes-checkout-race-lost-leases-unfiltered-selection,
# Phase 0). Each coord door rejects the other tier's credential, so the
# forwarded bearer must go to the door matching the arm that authenticated it
# here — a Cognito bearer to the operator door, a coord device JWT to this one.
# The twin derives the tenant from the token and refuses any body key outside
# ``target_device_id`` / ``machine_id`` / ``ci_node`` — ``400 unknown_field``,
# or ``400 tenant_in_body_refused`` for a ``tenant``/``tenant_id`` key — so the
# body below must stay that exact shape for both doors.
_COORD_AGENT_CI_NODE_DISPATCH_PATH = "/devenv/agent-ci-node-dispatch"

#: Where an operator changes a machine's dispatch role (the console's Roles
#: panel), named by the refusal that sends them there.
_ROLES_PANEL_PATH = "/admin/coord/devops"


def _ci_node_dispatch_path(principal: ActorPrincipal) -> str:
    """The coord door for ``principal``'s credential — never sniffed from the
    token: ``kind`` is the decision the auth dependency already made."""
    if principal.kind == "device":
        return _COORD_AGENT_CI_NODE_DISPATCH_PATH
    return _COORD_CI_NODE_DISPATCH_PATH


def _ci_node_forward_token(request: Request, principal: ActorPrincipal) -> str | None:
    """The bearer to forward to coord: the one that PROVED ``principal``.

    The operator arm keeps ``_extract_caller_token``'s cookie-then-header
    order (the browser sends its session as the cookie only). The device arm
    was proven by the ``Authorization`` header alone — ``_resolve_actor_principal``
    verifies ``HTTPBearer`` credentials — so it forwards that header and never
    a stray ``access_token`` cookie, which would send coord's agent door a
    token other than the one this backend verified.
    """
    if principal.kind != "device":
        return _extract_caller_token(request)
    auth = request.headers.get("Authorization", "")
    scheme, _, token = auth.partition(" ")
    token = token.strip()
    return token if scheme.lower() == "bearer" and token else None


#: The ``post_to_coord`` transport status after which coord MAY have
#: processed the request: 504 is its single-attempt read/write timeout ("the
#: operation may not have completed"). Its 503 is NOT ambiguous: it is raised
#: only once every attempt failed to connect ("provably not sent") or got a
#: gateway status ("the application never saw the request").
_AMBIGUOUS_TRANSPORT_STATUS = 504

#: Appended to a device-arm answer that saved nothing.
_DEVICE_ARM_NOT_SAVED = (
    " Nothing was saved: an agent's change is kept only once the coordinator "
    "accepts it."
)

#: The device arm's own wording for a prose-less coord status whose
#: operator-arm sentence would be wrong for a device (it says the BROWSER
#: session was missing; for a device, coord refused the device's own bearer).
_DEVICE_STATUS_FALLBACKS: dict[int, str] = {
    401: (
        "The coordinator did not accept this device's credential, so nothing was sent."
    ),
}

# What to say when coord refuses WITHOUT prose. Keyed by status because the
# status is the only thing we know in that case; each sentence claims exactly
# that much and no more.
#
# The 404 wording matters: coord answers 404 for "no such device" AND for
# "device in another tenant" deliberately, so that a caller cannot use the
# difference to enumerate another tenant's fleet. This copy must therefore not
# resolve that ambiguity either — it says the machine is not one this account
# can send to, which is true of both.
_COORD_STATUS_FALLBACKS: dict[int, str] = {
    400: ("These settings were not accepted. Check the values above and try again."),
    401: (
        "qontinui.io was not signed in to the coordinator, so nothing was sent. "
        "Reload and try again."
    ),
    403: (
        "Your account is not allowed to send settings to this machine. The "
        "settings are saved here."
    ),
    404: (
        "The coordinator does not have this machine registered to your account, "
        "so there was nothing to send to. The settings are saved here."
    ),
    409: "The coordinator could not apply these settings right now.",
}


async def _ci_node_reachability(
    request: Request,
    principal: ActorPrincipal,
    coord_device_id: UUID | None,
) -> CiNodeReachabilityT:
    """Ask coord whether the paired device could receive a directive at all.

    Degrades honestly: a coord that cannot be reached yields ``"unknown"``
    rather than ``"offline"``, because "we could not ask" and "it is not there"
    are different claims and only one of them is evidence.

    A DEVICE caller gets ``"unknown"`` without asking: coord's routing read
    (``/coord/devices/:id/routing``) is an SSO-only door, so forwarding a device
    JWT there could only be refused — and would hand coord a credential that
    door never accepts. "We could not ask" is the true answer for that arm.
    """
    if coord_device_id is None:
        return "unlinked"
    if principal.kind == "device":
        return "unknown"
    try:
        routing = await coord_device.get_device_routing(
            coord_device_id,
            bearer=coord_device.extract_bearer(request),
            user_id=str(principal.user.id),
        )
    except HTTPException:
        # 502/504 from the coord client, or coord's own error status. The
        # machine page must still render; it just may not claim reachability.
        return "unknown"
    if routing is None:
        # Coord's 404: it does not know this device as owned by this user, so
        # there is nothing to deliver to.
        return "unlinked"
    return "online" if routing.get("ws_session_id") is not None else "offline"


def _coord_transport_detail(exc: HTTPException, *, saved: bool = True) -> str:
    """Human sentence for a `post_to_coord` transport failure.

    ``post_to_coord`` raises with ``detail`` as either a plain string
    (``"Coord unreachable."``) or the ``{"error", "message"}`` envelope it uses
    for the 503/504 degrades. The previous code kept only the string arm and
    flattened the envelope to ``"coord dispatch failed"`` — throwing away the
    one sentence written for a human ("Coord is temporarily unavailable (likely
    a rolling deploy); retry shortly."), which is precisely the case where
    telling the user to retry is the correct advice.
    """
    detail = exc.detail
    if isinstance(detail, str) and detail:
        return detail
    if isinstance(detail, dict):
        message = detail.get("message")
        if isinstance(message, str) and message:
            return message
    if not saved:
        return (
            "qontinui.io could not reach the coordinator, so the settings were "
            "not sent. Try again shortly."
        )
    return (
        "qontinui.io could not reach the coordinator, so the settings were not "
        "sent. They are saved here — try again shortly."
    )


#: ``dispatch_error`` when coord accepted the directive but its ``applied``
#: echo — a well-formed object — does not carry the ``model_access`` this save
#: sent: a coord that predates ``CiNodeDirective.model_access`` drops the
#: unknown key with a 2xx.
CI_NODE_MODEL_ACCESS_NOT_RELAYED = "coord_predates_model_access"
#: ``dispatch_error`` when coord's 2xx body could not be read, or carried no
#: ``applied`` object, so whether ``model_access`` travelled cannot be told.
#: That is NOT evidence of an older coord, and is not reported as one.
CI_NODE_MODEL_ACCESS_UNCONFIRMED = "model_access_unconfirmed"
#: ``dispatch_error`` when coord's ``applied`` echo CARRIES ``model_access``
#: but with a different value than this save sent: that coord knows the field,
#: so calling it older would misname it.
CI_NODE_MODEL_ACCESS_ECHO_MISMATCH = "model_access_echo_mismatch"
#: The same three outcomes for the canonical-convergence grant (plan
#: ``2026-11-28-a-coord-relayed-ci-node-directive-revokes-the-canonical-convergence-grant``
#: Phase 3): a coord predating ``CiNodeDirective.canonical_converge`` drops the
#: key with a 2xx, an answer that cannot be read confirms nothing, and an echo
#: carrying another value contradicts this save.
CI_NODE_CANONICAL_CONVERGE_NOT_RELAYED = "coord_predates_canonical_converge"
CI_NODE_CANONICAL_CONVERGE_UNCONFIRMED = "canonical_converge_unconfirmed"
CI_NODE_CANONICAL_CONVERGE_ECHO_MISMATCH = "canonical_converge_echo_mismatch"

#: What a directive WITHOUT the grant does on a runner built before that plan's
#: Phase 1: its ``CiSettingsDirective::canonical_converge`` is a plain ``bool``
#: with ``#[serde(default)]``, so a missing key reads as ``false`` and the
#: settings that did arrive revoked the grant. Said whenever the grant may have
#: been dropped, because "it did not reach the machine" alone would hide that.
_CANONICAL_CONVERGE_NOT_RELAYED_NOTE = (
    "A runner that does not yet keep a toolchain-convergence grant nothing was "
    "sent for reads its absence as a revoke, so on such a runner the settings "
    "that did arrive turned toolchain convergence off."
)
_CANONICAL_CONVERGE_UNCONFIRMED_NOTE = (
    "If it was dropped, a runner that does not yet keep a toolchain-convergence "
    "grant nothing was sent for read its absence as a revoke and turned "
    "toolchain convergence off."
)


@dataclass(frozen=True)
class _ConsentRelayField:
    """A ``CiNodeConfig`` field whose explicit value is a consent or a grant,
    so a save that set it counts as delivered only once coord's ``applied``
    echo carries the same value back."""

    field: str
    #: How a ``dispatch_detail`` sentence names it, article included.
    noun: str
    #: ``dispatch_error`` when coord's ``applied`` object lacks the key.
    not_relayed: str
    #: ``dispatch_error`` when coord's answer could not confirm it either way.
    unconfirmed: str
    #: ``dispatch_error`` when ``applied`` carries the key with another value.
    echo_mismatch: str
    #: What the directive that DID arrive did to this choice on a runner that
    #: reads a missing key as a value, when the key was dropped / may have been.
    #: ``None`` when a missing key leaves the runner's value alone.
    not_relayed_note: str | None = None
    unconfirmed_note: str | None = None


#: Checked in this order, which is also the order ``dispatch_error`` reports
#: them in when more than one is unconfirmed (see ``_consent_relay_problem``).
_CONSENT_RELAY_FIELDS: tuple[_ConsentRelayField, ...] = (
    _ConsentRelayField(
        field="model_access",
        noun="the model-access choice",
        not_relayed=CI_NODE_MODEL_ACCESS_NOT_RELAYED,
        unconfirmed=CI_NODE_MODEL_ACCESS_UNCONFIRMED,
        echo_mismatch=CI_NODE_MODEL_ACCESS_ECHO_MISMATCH,
    ),
    _ConsentRelayField(
        field="canonical_converge",
        noun="the toolchain-convergence grant",
        not_relayed=CI_NODE_CANONICAL_CONVERGE_NOT_RELAYED,
        unconfirmed=CI_NODE_CANONICAL_CONVERGE_UNCONFIRMED,
        echo_mismatch=CI_NODE_CANONICAL_CONVERGE_ECHO_MISMATCH,
        not_relayed_note=_CANONICAL_CONVERGE_NOT_RELAYED_NOTE,
        unconfirmed_note=_CANONICAL_CONVERGE_UNCONFIRMED_NOTE,
    ),
)


@dataclass(frozen=True)
class _ConsentRelayProblem:
    """Why a save's consent/grant choices cannot be counted as delivered."""

    #: The FIRST problem's code, in ``_CONSENT_RELAY_FIELDS`` order — what
    #: ``dispatch_error`` carries.
    code: str
    #: Every problem's code, in the same order; ``codes[0] == code``.
    codes: list[str]
    #: One sentence group naming every choice that did not arrive as chosen.
    detail: str


def _relay_nouns(fields: list[_ConsentRelayField]) -> str:
    return " and ".join(f.noun for f in fields)


def _saved_here(count: int, retry: str) -> str:
    return f"{'It is' if count == 1 else 'They are'} saved here; apply again {retry}."


def _unconfirmed_detail(fields: list[_ConsentRelayField]) -> str:
    parts = [
        "The coordinator accepted the settings, but its answer did not say what it "
        f"sent, so whether {_relay_nouns(fields)} reached the machine is unknown."
    ]
    parts += [f.unconfirmed_note for f in fields if f.unconfirmed_note]
    parts.append(_saved_here(len(fields), "to retry"))
    return " ".join(parts)


def _echo_detail(
    dropped: list[_ConsentRelayField], mismatched: list[_ConsentRelayField]
) -> str:
    parts: list[str] = []
    if dropped:
        parts.append(
            "The coordinator accepted the other settings, but it does not yet carry "
            f"{_relay_nouns(dropped)}, so "
            f"{'that choice' if len(dropped) == 1 else 'those choices'} did not "
            "reach the machine."
        )
        parts += [f.not_relayed_note for f in dropped if f.not_relayed_note]
    if mismatched:
        lead = (
            "Its answer also carried"
            if dropped
            else "The coordinator accepted the settings, but its answer carried"
        )
        parts.append(
            f"{lead} {_relay_nouns(mismatched)} with a different value than this "
            "save sent, so the machine may hold "
            f"{'a choice' if len(mismatched) == 1 else 'choices'} you did not make."
        )
    parts.append(_echo_closing(dropped, mismatched))
    return " ".join(parts)


def _echo_closing(
    dropped: list[_ConsentRelayField], mismatched: list[_ConsentRelayField]
) -> str:
    """The closing advice, per kind of problem.

    A DROPPED choice waits on the coordinator learning the field, so it says
    to apply again once the coordinator is updated. A MISMATCHED choice is one
    the coordinator already carries but changed, so updating it is not the
    remedy: it says to apply again, and that a choice which still differs is
    being changed by the coordinator and should be reported to support — no
    page here shows what the coordinator published for this machine, so the
    advice names only what the owner can do. A save with both kinds gets both pieces of advice, each naming its
    own choice.
    """
    count = len(dropped) + len(mismatched)
    if not mismatched:
        return _saved_here(count, "once the coordinator is updated")
    saved = "It is saved here" if count == 1 else "They are saved here"
    one = len(mismatched) == 1
    changed = (
        f"but changed {'it' if one else 'them'}, so apply again; if "
        f"{'it still differs' if one else 'they still differ'}, the coordinator is "
        f"changing {'it' if one else 'them'} — report this to support@qontinui.io."
    )
    if not dropped:
        choice = "that choice" if one else "those choices"
        return f"{saved}; the coordinator carries {choice} {changed}"
    return (
        f"{saved}. Apply again for {_relay_nouns(dropped)} once the coordinator is "
        f"updated; the coordinator carries {_relay_nouns(mismatched)} {changed}"
    )


def _consent_relay_problem(
    payload: CiNodeConfig, resp: httpx.Response
) -> _ConsentRelayProblem | None:
    """Why this save's consent/grant choices cannot be counted as delivered,
    or None when every one that was sent is confirmed.

    Coord's 2xx body echoes what it published as ``applied``. For each field
    in ``_CONSENT_RELAY_FIELDS`` that this save SET (not ``None``):

    * ``applied`` is an object carrying the same value — delivered.
    * ``applied`` is an object WITHOUT the key — the coord predates the field
      (serde ignores unknown keys): the field's ``not_relayed`` code.
    * ``applied`` carries the key with ANOTHER value — the coord knows the
      field but published something else: the field's ``echo_mismatch`` code.
    * the body is unparseable or has no ``applied`` object — nothing can be
      told either way: the field's ``unconfirmed`` code. That verdict is about
      the whole answer, so it covers every field the save set.

    A field the save left unset has nothing to confirm.

    **One code slot, every field named.** ``dispatch_error`` is a single
    machine code the panel matches exactly, so it carries the FIRST problem in
    ``_CONSENT_RELAY_FIELDS`` order — a join would break that match for the
    codes clients already key on. The others are not dropped: ``codes`` (the
    response's ``consent_relay_errors``) lists every one, and the detail
    sentence, which the panel and its toast show the owner, names every
    choice that did not arrive as chosen.
    """
    sent = [f for f in _CONSENT_RELAY_FIELDS if getattr(payload, f.field) is not None]
    if not sent:
        return None
    try:
        body = resp.json()
    except ValueError:
        body = None
    applied = body.get("applied") if isinstance(body, dict) else None
    if not isinstance(applied, dict):
        codes = [f.unconfirmed for f in sent]
        return _ConsentRelayProblem(codes[0], codes, _unconfirmed_detail(sent))
    dropped: list[_ConsentRelayField] = []
    mismatched: list[_ConsentRelayField] = []
    codes = []
    for f in sent:
        if f.field not in applied:
            dropped.append(f)
            codes.append(f.not_relayed)
        elif applied[f.field] is not getattr(payload, f.field):
            mismatched.append(f)
            codes.append(f.echo_mismatch)
    if not codes:
        return None
    return _ConsentRelayProblem(codes[0], codes, _echo_detail(dropped, mismatched))


#: ``dispatch_error`` when coord STORED the directive but could not publish it.
#: Web-owned, like the consent-relay codes above, so a client can tell this
#: outcome from coord's ``directive_publish_failed`` refusal without reading
#: prose.
CI_NODE_STORED_FOR_NEXT_CONNECT = "stored_for_next_connect"
#: ``dispatch_detail`` when a device-arm write reached coord but another save
#: landed on the row first. Only the row's order is known here, not the order
#: coord received the two directives in, so this says no more than that.
CI_NODE_DEVICE_SAVE_LOST_DETAIL = (
    "Another change to these settings was saved here while this one was being "
    "sent. This one was sent to the coordinator but is not recorded here; "
    "apply it again if it should be the one in force."
)
#: ``dispatch_detail`` for that outcome. Plan
#: ``2026-11-22-ci-node-directive-replays-on-connect`` Phase 2 makes coord keep
#: the latest accepted directive per device, written before it publishes, and
#: Phase 3 makes the runner fetch it whenever its CI socket (re)connects. So a
#: stored directive is not lost: it reaches a runner carrying Phase 3 on its next
#: connect. An older runner never fetches it, which the detail says too.
CI_NODE_STORED_FOR_NEXT_CONNECT_DETAIL = (
    "A runner that fetches saved settings on connect receives them the next "
    "time it connects; otherwise apply them again once it is connected."
)


#: ``dispatch_error`` when coord answered 2xx but published nothing for THIS
#: request: a concurrent, newer directive for the same device won coord's store
#: race (``dispatched: false, superseded_by_newer: true``). Coord says only that
#: the newer one was STORED and the device converges on it, not that it was
#: sent, so neither do we. Web-owned, like the codes above.
CI_NODE_SUPERSEDED_BY_NEWER = "superseded_by_newer"
#: ``dispatch_detail`` for that outcome. It does NOT point the owner at this
#: page's saved settings: those are web's copy of THIS save, and the newer
#: directive may have come from another writer (coord's agent door), so they
#: can be exactly what the machine was not sent.
CI_NODE_SUPERSEDED_BY_NEWER_DETAIL = (
    "The coordinator already holds a newer settings change for this machine "
    "and will use it instead of this one, so the settings saved here may not "
    "be what the machine is using."
)
#: ``dispatch_error`` when coord answered 2xx with ``dispatched: false`` and
#: no reason this backend recognises. Nothing was published, so it is not
#: reported as delivered, and no reason is invented for it.
CI_NODE_NOT_DISPATCHED = "coord_not_dispatched"
CI_NODE_NOT_DISPATCHED_DETAIL = (
    "The coordinator accepted these settings but did not send them to the machine."
)


def _coord_declined_dispatch(resp: httpx.Response) -> str | None:
    """The ``dispatch_error`` for a 2xx whose body says ``dispatched`` is
    exactly ``false``, else None.

    Coord answers 200 with ``dispatched: false, superseded_by_newer: true``
    when a newer directive for the same device superseded this one, so nothing
    was published for THIS request. ``dispatched: false`` without that reason
    is still not a delivery, under a generic code. An absent ``dispatched``, a
    non-boolean, or an unparseable or non-object body is None and keeps the
    2xx-means-delivered reading a coord predating the field relies on.
    """
    try:
        body = resp.json()
    except ValueError:
        return None
    if not isinstance(body, dict) or body.get("dispatched") is not False:
        return None
    if body.get("superseded_by_newer") is True:
        return CI_NODE_SUPERSEDED_BY_NEWER
    return CI_NODE_NOT_DISPATCHED


def _coord_stored_directive(resp: httpx.Response) -> bool:
    """True only for coord's ``directive_publish_failed`` 502 carrying
    ``stored: true``.

    Under plan Phase 2, coord writes the directive to its per-device store
    before it publishes, and a publish that fails after the store answers 502
    with ``stored: true``. That is not a refusal: the device applies it on its
    next connect. Anything else is False and keeps today's refusal reading
    unchanged: any other status (a ``stored`` key beside a 4xx is not trusted
    to override a refusal), an absent field (a coord predating the store),
    ``false``, a non-boolean, an unparseable or non-object body.
    """
    if resp.status_code != 502:
        return False
    try:
        body = resp.json()
    except ValueError:
        return False
    return (
        isinstance(body, dict)
        and body.get("error") == "directive_publish_failed"
        and body.get("stored") is True
    )


def _coord_dispatch_refusal(
    resp: httpx.Response, *, saved: bool = True, device: bool = False
) -> tuple[str | None, str]:
    """Turn coord's non-2xx answer into ``(machine code, human sentence)``.

    This is the passthrough shape that ``operations.py``'s
    ``_proxy_coord_passthrough`` uses on the tenant merge-remediation surface,
    adapted to a route that cannot simply forward coord's status: the PUT has
    ALREADY saved the config, so answering with coord's 400/404 would report
    the save as failed. So coord's status and parsed body ride the response
    BODY instead — ``dispatch_status`` / ``dispatch_error`` /
    ``dispatch_detail`` — while the PUT itself stays 200 with
    ``dispatched=False``.

    What this replaces: ``f"coord rejected the dispatch (HTTP {status})"``,
    which rendered a validation refusal the user could fix (a ``*`` in the
    allowlist) and an authorization refusal they cannot (the device is not
    theirs) as the same bare number.

    coord's refusal envelope on this route is uniform — ``{"error": <code>,
    "message": <prose>}`` — so the parse is one rule: ``error`` is always a
    code, ``message`` is always prose. Anything else (a proxy's HTML error
    page, an empty body, a non-object JSON) degrades to a status-derived
    sentence rather than to an invented code, because reporting "we do not
    know why" is honest and inventing a code is not.
    """
    payload: object
    try:
        payload = resp.json()
    except ValueError:
        payload = None

    code: str | None = None
    message: str | None = None
    if isinstance(payload, dict):
        raw_code = payload.get("error")
        if isinstance(raw_code, str) and raw_code:
            code = raw_code
        raw_message = payload.get("message")
        if isinstance(raw_message, str) and raw_message:
            message = raw_message

    if message is None:
        # No prose from coord. Say what we actually know — the status and, when
        # there is one, the code — instead of dressing it up.
        fallbacks = (
            {**_COORD_STATUS_FALLBACKS, **_DEVICE_STATUS_FALLBACKS}
            if device
            else _COORD_STATUS_FALLBACKS
        )
        message = fallbacks.get(
            resp.status_code,
            f"The coordinator refused to send these settings (HTTP {resp.status_code}).",
        )
        if not saved:
            # The fallbacks are written for the save-first operator arm; a
            # device-arm refusal saved nothing, so the claim must not ride.
            message = message.replace(" The settings are saved here.", "")
        if code is not None:
            message = f"{message} (coordinator said: {code})"
    return code, message


async def _ci_lane_closed_by_role(
    machine: Machine, request: Request, principal: ActorPrincipal
) -> bool:
    """Does the machine's dispatch role close the ``ci`` lane?

    ``False`` for a machine with no paired device (no role can apply yet).
    Raises ``DispatchRoleUnreadable`` when the role cannot be established —
    callers allowing something fail closed on it.

    The role is read AS THE CALLER: the forwarded bearer is the one that
    proved ``principal`` (:func:`_ci_node_forward_token`), so an operator
    reads their project's roster and a device its own token's.
    """
    if machine.coord_device_id is None:
        return False
    # Lazy: the operations package is a sibling endpoint module.
    from app.api.v1.endpoints.operations import read_ci_lane_closed_by_role

    return await read_ci_lane_closed_by_role(
        machine.coord_device_id,
        bearer=_ci_node_forward_token(request, principal),
        request=request,
    )


async def _ci_role_gate(
    machine: Machine, request: Request, principal: ActorPrincipal
) -> bool:
    """The role check a PUT asking for ``enabled: true`` must pass.

    Returns whether the machine's role closes the ``ci`` lane; the caller then
    publishes ``enabled: false`` whatever it stores. Raises a refusal, before
    anything is saved or sent, when:

    * the role cannot be established — fail CLOSED: a role that is not known
      must not let ``enabled: true`` through;
    * the role closes the lane and the stored config is not already on.
      Keeping a stored ``true`` unchanged is not a new enabling (the panel
      preserves it while the role is closed, so reopening the role restores
      the owner's choice); turning CI ON under a closing role is.
    """
    # Lazy: the operations package is a sibling endpoint module.
    from app.api.v1.endpoints.operations import (
        DispatchRoleNotInRoster,
        DispatchRoleUnreadable,
    )

    try:
        closed = await _ci_lane_closed_by_role(machine, request, principal)
    except DispatchRoleNotInRoster as exc:
        raise refusal_error(
            status.HTTP_409_CONFLICT,
            RefusalCode.conflict,
            NextActionKind.set_setting,
            "This machine is not in the coordinator's machine roster for the "
            "project this request was made in, so its dispatch role cannot be "
            "read and CI cannot be switched on. Make the request in the "
            "project this machine belongs to.",
            discriminator="role_not_in_roster",
            target="the project selector",
        ) from exc
    except DispatchRoleUnreadable as exc:
        raise refusal_error(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            RefusalCode.upstream_unavailable,
            NextActionKind.retry_later,
            f"This machine's dispatch role could not be established ({exc}), "
            "so CI cannot be switched on: a role that is not known is treated "
            "as one that does not run CI.",
            discriminator="role_unreadable",
        ) from exc
    already_on = bool((machine.ci_node_config or {}).get("enabled"))
    if closed and not already_on:
        raise refusal_error(
            status.HTTP_409_CONFLICT,
            RefusalCode.conflict,
            NextActionKind.open_page,
            "This machine's dispatch role does not run CI, so the CI-node "
            "switch cannot be turned on here. Change the machine's role in "
            "the dev-ops Roles panel first.",
            discriminator="role_closes_ci_lane",
            target=_ROLES_PANEL_PATH,
        )
    return closed


async def republish_stored_ci_node_config(
    machine: Machine,
    *,
    coord_headers: dict[str, str],
    force_disabled: bool,
) -> dict[str, object]:
    """Re-publish the STORED CI-node config (plan fleet-machine-roles D8).

    Used by the role-write proxy after a dispatch role changes. Publishes the
    stored row through the same ``/devenv/ci-node-dispatch`` path as
    :func:`set_ci_node_config`, with ``enabled`` forced false when
    ``force_disabled`` (the new role closes ``ci``) and as stored otherwise.
    NEVER writes the row (no ``ci_node_config`` / ``ci_node_dispatched_at``
    update), so the operator's allowlist survives any number of role changes.
    Returns a typed outcome rather than raising: ``published``,
    ``stored_unpublished`` (coord stored it for the device's next connect),
    ``declined`` (coord answered 2xx with ``dispatched: false``), ``failed`` or
    ``skipped``.

    ``coord_headers`` are the headers the role write itself was forwarded
    with (operations' ``_tenant_headers``: the caller's bearer and its
    tenant-switcher selection). The role was written in that tenant (coord
    re-scopes an operator to a tenant they are a member of), so the re-publish
    is sent in it too; without the selection coord would prove the device
    against the operator's HOME tenant instead.
    """
    stored = machine.ci_node_config
    if not stored:
        return {"status": "skipped", "reason": "no_stored_config"}
    if machine.coord_device_id is None:
        return {"status": "skipped", "reason": "machine_not_paired"}
    cfg = CiNodeConfig.model_validate(stored)
    if force_disabled:
        cfg = cfg.model_copy(update={"enabled": False})
    coord_body: dict[str, object] = {
        "target_device_id": str(machine.coord_device_id),
        "machine_id": str(machine.id),
        "ci_node": cfg.coord_payload(),
    }
    outcome: dict[str, object] = {"enabled_published": cfg.enabled}
    try:
        resp = await post_to_coord(
            _COORD_CI_NODE_DISPATCH_PATH,
            headers=dict(coord_headers),
            json_body=coord_body,
            log_event="devenv_ci_node_role_republish",
            accept_gateway_status=_coord_stored_directive,
            machine_id=str(machine.id),
            target_device_id=str(machine.coord_device_id),
        )
    except HTTPException as exc:
        return {
            **outcome,
            "status": "failed",
            "reason": "coord_unreachable",
            "detail": _coord_transport_detail(exc),
        }
    if resp.status_code >= 400:
        if _coord_stored_directive(resp):
            return {**outcome, "status": "stored_unpublished"}
        code, message = _coord_dispatch_refusal(resp)
        return {
            **outcome,
            "status": "failed",
            "reason": code or "coord_refused",
            "coord_status": resp.status_code,
            "detail": message,
        }
    declined = _coord_declined_dispatch(resp)
    if declined is not None:
        # A 2xx with ``dispatched: false`` published nothing for THIS request.
        return {**outcome, "status": "declined", "reason": declined}
    return {**outcome, "status": "published"}


def _ci_node_response(
    machine: Machine,
    reachability: CiNodeReachabilityT,
    *,
    dispatched: bool | None = None,
    dispatch_status: int | None = None,
    dispatch_error: str | None = None,
    dispatch_detail: str | None = None,
    consent_relay_errors: list[str] | None = None,
) -> CiNodeConfigResponse:
    """Build the response from a machine row + a reachability verdict.

    ``dispatched is None`` is the READ path (a PUT always passes True or
    False): there the three dispatch fields come from the machine row, which
    holds the verdict of the last save's dispatch, and ``dispatched`` stays
    ``None`` because this request attempted nothing. A PUT response is never
    filled from the row; it carries its own in-hand verdict.
    """
    stored = machine.ci_node_config
    if dispatched is None:
        dispatch_status = machine.ci_node_dispatch_status
        dispatch_error = machine.ci_node_dispatch_error
        dispatch_detail = machine.ci_node_dispatch_detail
    return CiNodeConfigResponse(
        machine_id=machine.id,
        coord_device_id=machine.coord_device_id,
        # A never-configured machine round-trips as the RUNNER's defaults
        # (off, empty allowlist), never as a friendlier posture.
        requested=CiNodeConfig.model_validate(stored) if stored else CiNodeConfig(),
        configured=stored is not None,
        requested_at=machine.ci_node_requested_at,
        dispatched_at=machine.ci_node_dispatched_at,
        reachability=reachability,
        dispatched=dispatched,
        dispatch_status=dispatch_status,
        dispatch_error=dispatch_error,
        dispatch_detail=dispatch_detail,
        consent_relay_errors=consent_relay_errors,
    )


@router.get("/machines/{machine_id}/ci-node", response_model=CiNodeConfigResponse)
async def get_ci_node_config(
    machine_id: UUID,
    request: Request,
    db: AsyncSession = Depends(get_async_db),
    principal: ActorPrincipal = Depends(get_audit_actor_principal),
) -> CiNodeConfigResponse:
    """Read the machine's desired CI-node config + its delivery state.

    ``dispatched`` is always ``None`` here: a read attempts no delivery, and a
    client must not be able to mistake a GET for a successful push. The
    ``dispatch_status`` / ``dispatch_error`` / ``dispatch_detail`` fields are
    the stored verdict of the LAST save's dispatch (e.g. ``superseded_by_newer``
    or coord's refusal), so a reload shows what the PUT showed. All three NULL
    means no verdict was recorded for that save (delivered, never attempted,
    coord unreachable, or not paired), never "delivered" on its own;
    ``dispatched_at`` against ``requested_at`` says what was handed off.

    Admits an operator session or a coord device JWT carrying ``user_id``; a
    device acts as its owning user, so it sees exactly that user's machines.
    """
    machine = await machine_repo.get(
        db, owner_id=principal.user.id, machine_id=machine_id
    )
    if machine is None:
        raise _not_found("machine")
    reachability = await _ci_node_reachability(
        request, principal, machine.coord_device_id
    )
    response = _ci_node_response(machine, reachability)
    # ``None`` = UNKNOWN (coord could not say), never "open": the panel must
    # not render a role-closed machine as freely switchable by guessing.
    closed: bool | None
    try:
        closed = await _ci_lane_closed_by_role(machine, request, principal)
    except Exception as exc:  # noqa: BLE001 - any failure to read is UNKNOWN
        logger.warning(
            "devenv_ci_node_role_read_failed",
            machine_id=str(machine.id),
            exc_type=type(exc).__name__,
            error=str(exc),
        )
        closed = None
    return response.model_copy(update={"role_closes_ci_lane": closed})


@router.put("/machines/{machine_id}/ci-node", response_model=CiNodeConfigResponse)
async def set_ci_node_config(
    machine_id: UUID,
    payload: CiNodeConfig,
    request: Request,
    db: AsyncSession = Depends(get_async_db),
    principal: ActorPrincipal = Depends(get_audit_actor_principal),
) -> CiNodeConfigResponse:
    """Save the desired CI-node config and dispatch it to the paired runner.

    Two credentials reach it (plan
    ``2026-09-27-ci-node-shadow-dispatch-never-passes-checkout-race-lost-leases-unfiltered-selection``
    Phase 0b): an operator's session, and a coord device JWT carrying
    ``user_id`` — an agent that must enable, probe and DISABLE ci_node itself.
    Either way the caller acts as one user (a device as its owning user), the
    machine is looked up under that user, and the caller's bearer is forwarded
    to the coord door matching its credential (:func:`_ci_node_dispatch_path`).
    The tenant is never sent: coord derives it from the forwarded token. The
    durable record is ``devenv.machines.ci_node_config`` on both arms, so the
    panel never shows a config an agent changed behind it.

    **The two arms order save and dispatch differently, on purpose.**

    * OPERATOR — save first, dispatch best-effort, exactly like
      ``dispatch_enroll``: an owner who curates an allowlist while their
      machine is asleep must not lose the work, and a silent "saved but never
      sent" is precisely the state the response's ``dispatched`` /
      ``dispatched_at`` / ``reachability`` triple exists to make visible.
    * DEVICE — dispatch first, save only once coord ACCEPTED (a 2xx, or the
      stored-for-next-connect answer). This backend admits any coord-signed
      JWT carrying ``user_id``, while coord's agent door is narrower (it
      refuses service, acting-user and bootstrap-class presenters, and tokens
      with no tenant) and is where the operator notification for an agent
      write is recorded. Saving first would let a credential coord refuses
      rewrite the operator's desired config with no notification at all. So a
      refused, declined, unreachable or unpaired device-arm write changes
      nothing here, and says so. A timeout (504) is the exception: coord may
      have applied it, so it is recorded as requested, not as sent. And the
      device-arm save is conditional: if another save landed on the row while
      its dispatch was in flight, that save is kept and this one is not.

    Once saved, both arms record the dispatch verdict the same way, keyed on
    that save's ``ci_node_requested_at``.
    """
    machine = await machine_repo.get(
        db, owner_id=principal.user.id, machine_id=machine_id
    )
    if machine is None:
        raise _not_found("machine")
    save_first = principal.kind != "device"
    not_saved = "" if save_first else _DEVICE_ARM_NOT_SAVED
    # The key of this save's verdict slot; set by ``_save``.
    saved_at: datetime | None = None
    # What the device arm's conditional save compares against: the save that
    # was current when this request read the row, before its dispatch.
    read_requested_at = machine.ci_node_requested_at

    # The dispatch role is the authority for whether a machine runs CI (plan
    # 2026-10-02-fleet-machine-roles-workhorse-bench-ci-node, D8), so it is
    # read BEFORE either arm saves or dispatches anything; a refusal here
    # leaves the row exactly as it was. Only a request that asks for CI on can
    # be refused by the role: switching it off is always allowed.
    role_closed = (
        await _ci_role_gate(machine, request, principal) if payload.enabled else False
    )

    async def _save() -> bool:
        """Save this request's config; False when a newer save won the row.

        The operator arm saves unconditionally, before its dispatch. The
        device arm saves after coord accepted, and only if no other save
        landed on the row meanwhile, so an operator save made while the
        device's dispatch was in flight is not overwritten by it. This orders
        saves by the ROW, not by coord's arrival order: two writers whose
        dispatches interleave can still leave the row naming the config coord
        received first (a coord-issued directive sequence would close that).
        """
        nonlocal saved_at
        if save_first:
            await machine_repo.update(
                db,
                machine=machine,
                fields={
                    "ci_node_config": payload.model_dump(mode="json"),
                    "ci_node_requested_at": utc_now(),
                    # The previous save's verdict is about a different config:
                    # clear it in the SAME write, so a crash before the
                    # dispatch leaves "saved, verdict unknown", never a stale
                    # verdict on new settings.
                    "ci_node_dispatch_status": None,
                    "ci_node_dispatch_error": None,
                    "ci_node_dispatch_detail": None,
                },
            )
            await db.commit()
        else:
            won = await machine_repo.save_ci_node_config_if_unchanged(
                db,
                machine_id=machine.id,
                expected_requested_at=read_requested_at,
                config=payload.model_dump(mode="json"),
                requested_at=utc_now(),
            )
            await db.commit()
            if not won:
                logger.info(
                    "devenv_ci_node_device_save_lost_to_newer_save",
                    machine_id=str(machine.id),
                )
                # Answer with the save that stands, not the stale read.
                await db.refresh(machine)
                return False
        await db.refresh(machine)
        # Read back from the row (never the stamped value) so the
        # compare-and-set matches the stored value exactly.
        saved_at = machine.ci_node_requested_at
        if saved_at is None:  # the save above always stamps it
            raise refusal_error(
                status.HTTP_500_INTERNAL_SERVER_ERROR,
                RefusalCode.internal_error,
                NextActionKind.report_defect,
                "CI-node save did not record its time",
                discriminator="ci_node_save_time_unrecorded",
            )
        return True

    def _lost_to_newer_save(
        reachability: CiNodeReachabilityT, coord_status: int | None
    ) -> CiNodeConfigResponse:
        """The device arm's answer when another save won the row.

        ``coord_status`` is coord's own answer to THIS request (None after a
        timeout), so an agent can tell its directive was sent even though the
        row does not record it.
        """
        return _ci_node_response(
            machine,
            reachability,
            dispatched=False,
            dispatch_status=coord_status,
            dispatch_detail=CI_NODE_DEVICE_SAVE_LOST_DETAIL,
        )

    if save_first:
        await _save()

    async def _record_verdict(
        status: int | None,
        error: str | None,
        detail: str | None,
        dispatched_at: datetime | None = None,
    ) -> None:
        """Persist this save's verdict unless a newer save owns the slot."""
        if saved_at is None:  # every caller has saved first
            raise RuntimeError("CI-node verdict recorded before the save")
        matched = await machine_repo.record_ci_node_dispatch_verdict(
            db,
            machine_id=machine.id,
            saved_at=saved_at,
            status=status,
            error=error,
            detail=detail,
            dispatched_at=dispatched_at,
        )
        await db.commit()
        if matched:
            await db.refresh(machine)
        else:
            # A newer save owns the row now. Do not refresh: this response
            # describes THIS save, so it keeps this save's settings beside
            # this save's verdict rather than the newer save's settings.
            logger.info(
                "devenv_ci_node_verdict_superseded_by_newer_save",
                machine_id=str(machine.id),
                dispatch_error=error,
            )

    reachability = await _ci_node_reachability(
        request, principal, machine.coord_device_id
    )
    if machine.coord_device_id is None:
        return _ci_node_response(
            machine,
            reachability,
            dispatched=False,
            dispatch_detail=(
                "This machine is not paired with a runner, so there is nothing "
                "to send the settings to."
                + (
                    " They are saved and will be sent the next time you apply "
                    "them after pairing."
                    if save_first
                    else not_saved
                )
            ),
        )

    token = _ci_node_forward_token(request, principal)
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    coord_body: dict[str, object] = {
        "target_device_id": str(machine.coord_device_id),
        "machine_id": str(machine.id),
        # NOT ``model_dump``: an unset capacity is omitted rather than sent as
        # ``null``, which a coord predating the Option-typed relay would refuse.
        # A closed role is never published as enabled, whatever is stored.
        "ci_node": (
            payload.model_copy(update={"enabled": False}) if role_closed else payload
        ).coord_payload(),
    }
    try:
        resp = await post_to_coord(
            _ci_node_dispatch_path(principal),
            headers=headers,
            json_body=coord_body,
            log_event="devenv_ci_node_dispatch",
            # Coord's stored-but-unpublished 502 is an application answer,
            # not a gateway failure: without this, post_to_coord re-POSTs it
            # twice more and then reports coord as unreachable.
            accept_gateway_status=_coord_stored_directive,
            machine_id=str(machine.id),
            target_device_id=str(machine.coord_device_id),
            principal_kind=principal.kind,
        )
    except HTTPException as exc:
        # A TRANSPORT failure, raised by `post_to_coord` itself (coord
        # unreachable / timed out / still deploying). Distinct from a refusal:
        # coord never answered, so there is no coord status or code to forward
        # and both stay None. `dispatch_error` is left None on purpose — an
        # invented code here would be indistinguishable from one coord sent.
        if not save_first and exc.status_code == _AMBIGUOUS_TRANSPORT_STATUS:
            # The device arm saves only on acceptance, but a timeout (504) may
            # have reached coord and been APPLIED — an agent's disable
            # included. Saving nothing would leave the operator's record
            # claiming the old config while the runner runs the new one, and
            # the next panel apply would revert it. So record the request
            # (``dispatched_at`` stays put: delivery is not known) and say the
            # outcome is unknown.
            if not await _save():
                return _lost_to_newer_save(reachability, None)
            return _ci_node_response(
                machine,
                reachability,
                dispatched=False,
                dispatch_detail=(
                    _coord_transport_detail(exc, saved=False)
                    + " The coordinator may already have applied this change, "
                    "so it is recorded here as requested but not as sent; "
                    "apply it again to confirm."
                ),
            )
        detail = _coord_transport_detail(exc, saved=save_first)
        return _ci_node_response(
            machine,
            reachability,
            dispatched=False,
            dispatch_detail=detail + not_saved,
        )

    if resp.status_code >= 400:
        if _coord_stored_directive(resp):
            # The proxy no longer logs this as a gateway failure, so say here
            # that coord could not publish: a publish outage stays visible.
            logger.warning(
                "devenv_ci_node_dispatch_stored_unpublished",
                machine_id=str(machine.id),
                target_device_id=str(machine.coord_device_id),
                status=resp.status_code,
            )
            # STORED BUT NOT PUBLISHED: coord kept the directive and the runner
            # fetches it on its next connect, so this is not a refusal. Still
            # ``dispatched=False`` (nothing reached the machine now), and
            # ``dispatched_at`` does not move — it would render as "sent".
            # Coord kept it, so a device-arm write is accepted: save it now.
            if not save_first and not await _save():
                return _lost_to_newer_save(reachability, resp.status_code)
            await _record_verdict(
                resp.status_code,
                CI_NODE_STORED_FOR_NEXT_CONNECT,
                CI_NODE_STORED_FOR_NEXT_CONNECT_DETAIL,
            )
            return _ci_node_response(
                machine,
                reachability,
                dispatched=False,
                dispatch_status=resp.status_code,
                dispatch_error=CI_NODE_STORED_FOR_NEXT_CONNECT,
                dispatch_detail=CI_NODE_STORED_FOR_NEXT_CONNECT_DETAIL,
            )
        # A REFUSAL: coord answered, with a reason. Forward its status and its
        # parsed body so the panel can say which class of refusal this was — a
        # value the user can fix here, or a device that is not theirs.
        # A device-arm refusal saved nothing, so there is no verdict slot.
        code, message = _coord_dispatch_refusal(
            resp, saved=save_first, device=not save_first
        )
        if save_first:
            await _record_verdict(resp.status_code, code, message)
        return _ci_node_response(
            machine,
            reachability,
            dispatched=False,
            dispatch_status=resp.status_code,
            dispatch_error=code,
            dispatch_detail=message + not_saved,
        )

    declined = _coord_declined_dispatch(resp)
    if declined is not None and not save_first:
        # Coord answered but sent nothing for this request (typically a newer
        # directive won), so the device arm's change was not accepted: keep
        # nothing, and leave the stored config and its verdict as they are.
        device_declined_detail = (
            "The coordinator already holds a newer settings change for this "
            "machine and will use it instead of this one."
            if declined == CI_NODE_SUPERSEDED_BY_NEWER
            else CI_NODE_NOT_DISPATCHED_DETAIL
        )
        return _ci_node_response(
            machine,
            reachability,
            dispatched=False,
            dispatch_status=resp.status_code,
            dispatch_error=declined,
            dispatch_detail=device_declined_detail + not_saved,
        )
    # Coord published it: a device-arm write is kept from here on.
    if not save_first and not await _save():
        return _lost_to_newer_save(reachability, resp.status_code)
    if declined is not None:
        logger.info(
            "devenv_ci_node_dispatch_declined",
            machine_id=str(machine.id),
            target_device_id=str(machine.coord_device_id),
            status=resp.status_code,
            dispatch_error=declined,
        )
        # NOT PUBLISHED: coord accepted the call but sent nothing for it,
        # typically because a newer directive for this device won. Checked
        # before the consent relay check, whose "unconfirmed" reading
        # would otherwise mislabel it. ``dispatched_at`` does not move: this
        # request's settings never reached the machine.
        declined_detail = (
            CI_NODE_SUPERSEDED_BY_NEWER_DETAIL
            if declined == CI_NODE_SUPERSEDED_BY_NEWER
            else CI_NODE_NOT_DISPATCHED_DETAIL
        )
        await _record_verdict(resp.status_code, declined, declined_detail)
        return _ci_node_response(
            machine,
            reachability,
            dispatched=False,
            dispatch_status=resp.status_code,
            dispatch_error=declined,
            dispatch_detail=declined_detail,
        )

    relay_problem = _consent_relay_problem(payload, resp)
    # Published either way, so ``dispatched_at`` moves — in the same
    # compare-and-set as the verdict, so a stale request cannot move it past a
    # newer save. A clean delivery stores all-NULL: no refusal to remember.
    if relay_problem is None:
        await _record_verdict(None, None, None, dispatched_at=utc_now())
    else:
        await _record_verdict(
            resp.status_code,
            relay_problem.code,
            relay_problem.detail,
            dispatched_at=utc_now(),
        )
    if relay_problem is not None:
        # Coord accepted and published the directive — so the other settings
        # were handed off and ``dispatched_at`` moves — but the owner's
        # model-access or toolchain-convergence choice is not confirmed.
        # Reporting that as delivered would hide exactly the switch this save
        # was most likely made for.
        return _ci_node_response(
            machine,
            reachability,
            dispatched=False,
            dispatch_status=resp.status_code,
            dispatch_error=relay_problem.code,
            dispatch_detail=relay_problem.detail,
            consent_relay_errors=relay_problem.codes,
        )
    return _ci_node_response(machine, reachability, dispatched=True)


# ---------------------------------------------------------------------------
# Environments
# ---------------------------------------------------------------------------


async def _resolve_application_or_404(
    db: AsyncSession, env_owner_id: UUID, application_id: UUID | None
) -> None:
    """Validate an optional application_id is viewable by the ENV's owner.

    Keyed on the environment's ``owner_user_id`` (the caller, on create) —
    NOT the editing member: otherwise an edit-capable member could bind a
    shared environment to their own private application, leaving the env
    owner unable to even fetch it.
    """
    if application_id is None:
        return
    app = await application_repo.get_viewable(
        db, user_id=env_owner_id, app_id=application_id
    )
    if app is None:
        raise _not_found("application")


@router.post(
    "/environments",
    response_model=EnvironmentResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_environment(
    payload: EnvironmentCreate,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> EnvironmentResponse:
    """Create an environment, optionally bound to a viewable application.

    ``organization_id`` shares it from birth — the caller must hold an
    edit-capable role in that org.
    """
    if await environment_repo.name_exists(
        db, owner_id=current_user.id, name=payload.name
    ):
        raise _conflict("environment_name_taken", "Environment name already in use.")
    await _resolve_application_or_404(db, current_user.id, payload.application_id)
    await _require_org_edit_membership(db, current_user.id, payload.organization_id)
    env = await environment_repo.create(
        db,
        owner_id=current_user.id,
        name=payload.name,
        description=payload.description,
        application_id=payload.application_id,
        organization_id=payload.organization_id,
    )
    await db.commit()
    return EnvironmentResponse.model_validate(env)


@router.get("/environments", response_model=list[EnvironmentResponse])
async def list_environments(
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> list[EnvironmentResponse]:
    """List the environments the caller can view (owned + org-shared)."""
    envs = await environment_repo.list_accessible(db, user_id=current_user.id)
    return [EnvironmentResponse.model_validate(e) for e in envs]


@router.get("/environments/{environment_id}", response_model=EnvironmentResponse)
async def get_environment(
    environment_id: UUID,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> EnvironmentResponse:
    """Get one environment (owned or org-shared)."""
    env = await environment_repo.get_viewable(
        db, user_id=current_user.id, env_id=environment_id
    )
    if env is None:
        raise _not_found("environment")
    return EnvironmentResponse.model_validate(env)


@router.patch("/environments/{environment_id}", response_model=EnvironmentResponse)
async def update_environment(
    environment_id: UUID,
    payload: EnvironmentUpdate,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> EnvironmentResponse:
    """Partially update an environment (edit access; sharing is owner-only)."""
    env = await environment_repo.get_viewable(
        db, user_id=current_user.id, env_id=environment_id
    )
    if env is None:
        raise _not_found("environment")
    if not await can_edit(db, current_user.id, resource=env):
        raise _read_only("environment")
    fields = payload.model_dump(exclude_unset=True)
    if "organization_id" in fields:
        # Sharing/unsharing is the OWNER's call — an org member with edit
        # rights may change content, but not move the resource between orgs.
        if env.owner_user_id != current_user.id:
            raise _forbidden(
                "owner_only_operation",
                "Only the owner can share or unshare an environment.",
            )
        # Sharing INTO an org requires the owner to hold an edit-capable
        # role there; unsharing (null) is always allowed for the owner.
        await _require_org_edit_membership(
            db, current_user.id, fields["organization_id"]
        )
    # Name uniqueness is per resource OWNER (uq_devenv_env_owner_name), which
    # may differ from the editing member.
    if "name" in fields and await environment_repo.name_exists(
        db, owner_id=env.owner_user_id, name=fields["name"], exclude_id=environment_id
    ):
        raise _conflict("environment_name_taken", "Environment name already in use.")
    if "application_id" in fields:
        # Keyed on the ENV owner, not the (possibly member) caller — see helper.
        await _resolve_application_or_404(
            db, env.owner_user_id, fields["application_id"]
        )
    env = await environment_repo.update(db, env=env, fields=fields)
    await db.commit()
    return EnvironmentResponse.model_validate(env)


@router.delete("/environments/{environment_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_environment(
    environment_id: UUID,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> None:
    """Delete an environment (edit access)."""
    env = await _get_editable_environment(db, current_user.id, environment_id)
    await environment_repo.delete(db, env=env)
    await db.commit()


@router.put(
    "/environments/{environment_id}/canonical", response_model=EnvironmentResponse
)
async def set_canonical_machine(
    environment_id: UUID,
    payload: SetCanonicalRequest,
    request: Request,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> EnvironmentResponse:
    """Designate a machine as the canonical source of truth for an env.

    Requires EDIT access to the environment. On an org-shared environment
    the machine may belong to ANY user, but must have reported a config row
    for this environment (a machine with no config can't be a useful source
    of truth — and the config row is what ties a foreign machine to the env;
    a foreign machine WITHOUT one resolves 404 so existence never leaks).
    Atomic single-column update, plus an append to the
    ``canonical_change_log`` audit trail (who/when/from->to, plus the
    optional ``note`` explaining why) — the team-sync model requires every
    canonical change to be attributable; that audit is the safety mechanism
    for "any developer can re-designate canonical". A no-op change
    (re-designating the machine that is already canonical) is not recorded,
    and neither is its note: there is no change for it to annotate.
    """
    env = await _get_editable_environment(db, current_user.id, environment_id)
    machine = await machine_repo.get_by_id(db, machine_id=payload.machine_id)
    if machine is None:
        raise _not_found("machine")
    has_config = await config_repo.exists(
        db, environment_id=environment_id, machine_id=payload.machine_id
    )
    if not has_config:
        # A foreign machine with no config row for this env is indistinguishable
        # from a nonexistent one to this caller — 404, never leak existence.
        if machine.owner_user_id != current_user.id:
            raise _not_found("machine")
        raise _conflict(
            "machine_has_no_config",
            "Machine has not reported a config for this environment yet.",
        )
    prior_canonical_id = env.canonical_machine_id
    env = await environment_repo.set_canonical(
        db, env=env, machine_id=payload.machine_id
    )
    # Audit the change (skip a no-op re-designation of the same machine).
    if prior_canonical_id != payload.machine_id:
        await canonical_log_repo.record(
            db,
            environment_id=environment_id,
            from_machine_id=prior_canonical_id,
            to_machine_id=payload.machine_id,
            changed_by_user_id=current_user.id,
            tenant_id=_best_effort_tenant_id(request),
            note=payload.note,
        )
    await db.commit()
    return EnvironmentResponse.model_validate(env)


@router.get(
    "/environments/{environment_id}/canonical-history",
    response_model=list[CanonicalChangeResponse],
)
async def get_canonical_history(
    environment_id: UUID,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> list[CanonicalChangeResponse]:
    """List the environment's canonical-designation changes, newest first.

    Answers "who made this the canonical environment, when, and why."
    Visible to anyone who can VIEW the environment (non-viewable env id -> 404).

    Paged with the same ``limit``/``offset`` contract as the config-history
    timeline, so a client can page BACK through an audit trail longer than one
    page instead of silently presenting the first page as the whole history.

    Display names (actor email, from/to machine names) are resolved by the
    repository in the same query; each is ``None`` when the referenced row is
    gone, which is expected — the audit outlives machine/user deletion.
    """
    env = await environment_repo.get_viewable(
        db, user_id=current_user.id, env_id=environment_id
    )
    if env is None:
        raise _not_found("environment")
    rows = await canonical_log_repo.list_for_environment(
        db, environment_id=environment_id, limit=limit, offset=offset
    )
    return [
        CanonicalChangeResponse.model_validate(r.log).model_copy(
            update={
                "changed_by_email": r.changed_by_email,
                "from_machine_name": r.from_machine_name,
                "to_machine_name": r.to_machine_name,
            }
        )
        for r in rows
    ]


# ---------------------------------------------------------------------------
# Drift
# ---------------------------------------------------------------------------


def _attach_machine_identity(
    report: MachineDriftReport, machine: Machine
) -> MachineDriftReport:
    """Fill machine identity fields on a drift report."""
    report.machine_id = machine.id  # type: ignore[assignment]
    report.machine_name = machine.name
    return report


async def _build_machine_report(
    db: AsyncSession,
    *,
    env: Environment,
    canonical_config: dict,
    target_machine: Machine,
) -> MachineDriftReport:
    """Build a drift report for one target machine vs the canonical config."""
    target_cfg_row = await config_repo.get(
        db, environment_id=env.id, machine_id=target_machine.id
    )
    if target_cfg_row is None:
        report = devenv_drift.missing_config_report()
    else:
        report = devenv_drift.diff_envelopes(canonical_config, target_cfg_row.config)
    return _attach_machine_identity(report, target_machine)


@router.get(
    "/environments/{environment_id}/drift",
    response_model=EnvironmentDriftResponse,
)
async def get_environment_drift(
    environment_id: UUID,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> EnvironmentDriftResponse:
    """Drift of every non-canonical machine vs the canonical machine.

    Access is resolved through the ENVIRONMENT: anyone who can view it sees
    the drift of every machine that reported a config for it, regardless of
    which user owns those machines (machines themselves stay owner-scoped
    elsewhere). 422 when no canonical machine is set (drift is undefined
    without a source of truth).
    """
    env = await environment_repo.get_viewable(
        db, user_id=current_user.id, env_id=environment_id
    )
    if env is None:
        raise _not_found("environment")
    if env.canonical_machine_id is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail={
                "code": "no_canonical_machine",
                "message": "No canonical machine set for this environment.",
            },
        )
    canonical_machine = await machine_repo.get_by_id(
        db, machine_id=env.canonical_machine_id
    )
    canonical_cfg_row = await config_repo.get(
        db, environment_id=env.id, machine_id=env.canonical_machine_id
    )
    canonical_config = canonical_cfg_row.config if canonical_cfg_row else {}

    config_rows = await config_repo.list_for_environment(db, environment_id=env.id)
    reports: list[MachineDriftReport] = []
    for row in config_rows:
        if row.machine_id == env.canonical_machine_id:
            continue
        # The config row ties the machine to this (already-authorized) env,
        # so the lookup is deliberately not caller-owner-scoped.
        target_machine = await machine_repo.get_by_id(db, machine_id=row.machine_id)
        if target_machine is None:
            continue
        report = devenv_drift.diff_envelopes(canonical_config, row.config)
        reports.append(_attach_machine_identity(report, target_machine))

    return devenv_drift.rollup_environment(
        environment_id=env.id,
        canonical_machine_id=env.canonical_machine_id,
        canonical_machine_name=(canonical_machine.name if canonical_machine else None),
        reports=reports,
    )


@router.get(
    "/environments/{environment_id}/drift/{machine_id}",
    response_model=MachineDriftReport,
)
async def get_machine_drift(
    environment_id: UUID,
    machine_id: UUID,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> MachineDriftReport:
    """Drift of a single target machine vs the canonical machine.

    Access is resolved through the ENVIRONMENT (view). A machine that is
    neither the caller's own nor tied to this env by a config row resolves
    404 — env visibility must not leak unrelated machines.
    """
    env = await environment_repo.get_viewable(
        db, user_id=current_user.id, env_id=environment_id
    )
    if env is None:
        raise _not_found("environment")
    if env.canonical_machine_id is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail={
                "code": "no_canonical_machine",
                "message": "No canonical machine set for this environment.",
            },
        )
    target_machine = await machine_repo.get_by_id(db, machine_id=machine_id)
    if target_machine is None:
        raise _not_found("machine")
    if target_machine.owner_user_id != current_user.id and not await config_repo.exists(
        db, environment_id=env.id, machine_id=machine_id
    ):
        raise _not_found("machine")

    canonical_cfg_row = await config_repo.get(
        db, environment_id=env.id, machine_id=env.canonical_machine_id
    )
    canonical_config = canonical_cfg_row.config if canonical_cfg_row else {}

    return await _build_machine_report(
        db,
        env=env,
        canonical_config=canonical_config,
        target_machine=target_machine,
    )


# ---------------------------------------------------------------------------
# Config history (P2 — drift over time)
# ---------------------------------------------------------------------------


async def _resolve_env_machine_or_404(
    db: AsyncSession, *, user_id: UUID, environment_id: UUID, machine_id: UUID
) -> tuple[Environment, Machine]:
    """Resolve a viewable (environment, machine) pair, 404-ing like siblings.

    Access is resolved through the ENVIRONMENT (view), matching the drift
    routes: on an org-shared environment the machine may belong to ANY user,
    but one that is neither the caller's own nor tied to this env by a config
    row resolves 404 — env visibility must not leak unrelated machines.
    """
    env = await environment_repo.get_viewable(
        db, user_id=user_id, env_id=environment_id
    )
    if env is None:
        raise _not_found("environment")
    machine = await machine_repo.get_by_id(db, machine_id=machine_id)
    if machine is None:
        raise _not_found("machine")
    if machine.owner_user_id != user_id and not await config_repo.exists(
        db, environment_id=env.id, machine_id=machine_id
    ):
        raise _not_found("machine")
    return env, machine


@router.get(
    "/environments/{environment_id}/machines/{machine_id}/config-history",
    response_model=list[ConfigHistoryEntry],
)
async def get_config_history(
    environment_id: UUID,
    machine_id: UUID,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> list[ConfigHistoryEntry]:
    """A machine's config-capture timeline for an environment, newest first.

    Metadata only (no config bodies) — a long timeline stays a small payload.
    Owner-scoped like every sibling route (cross-owner env/machine → 404).
    Distinct-captures only: the agent write path dedups consecutive
    identical envelopes, so each entry is an actual change point.
    """
    await _resolve_env_machine_or_404(
        db,
        user_id=current_user.id,
        environment_id=environment_id,
        machine_id=machine_id,
    )
    rows = await config_history_repo.list_for_machine(
        db,
        environment_id=environment_id,
        machine_id=machine_id,
        limit=limit,
        offset=offset,
    )
    return [ConfigHistoryEntry.model_validate(r) for r in rows]


@router.get(
    "/environments/{environment_id}/machines/{machine_id}/config-history/diff",
    response_model=ConfigHistoryDiffResponse,
)
async def get_config_history_diff(
    environment_id: UUID,
    machine_id: UUID,
    from_id: UUID = Query(),
    to_id: UUID = Query(),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> ConfigHistoryDiffResponse:
    """SELF-drift between two captures of the same machine over time.

    Distinct from the vs-canonical drift endpoints: both envelopes belong to
    the SAME (environment, machine), and the report reads as "what changed
    going from ``from_id`` to ``to_id``" (``from`` fills the expected slot,
    ``to`` the actual). A ``from_id``/``to_id`` that is missing OR belongs to
    a different (environment, machine) pair → 404, mirroring the module's
    never-leak-existence convention.
    """
    _env, machine = await _resolve_env_machine_or_404(
        db,
        user_id=current_user.id,
        environment_id=environment_id,
        machine_id=machine_id,
    )
    from_row = await config_history_repo.get(
        db, history_id=from_id, environment_id=environment_id, machine_id=machine_id
    )
    if from_row is None:
        raise _not_found("config_history_entry")
    to_row = await config_history_repo.get(
        db, history_id=to_id, environment_id=environment_id, machine_id=machine_id
    )
    if to_row is None:
        raise _not_found("config_history_entry")

    # ``temporal``: these two envelopes are two captures of the SAME machine, so
    # ``in_sync`` here means "nothing changed between them" — a different
    # question from the vs-canonical endpoints' "do these two boxes agree?". The
    # installed-inventory rules are only valid for the second one: they exist so
    # two boxes that both measured nothing cannot be called equal, but two
    # captures of one box that measured nothing genuinely ARE unchanged, and
    # asserting otherwise badges every consecutive pair on a box with a broken
    # Python (and would do it for ``from_id == to_id``).
    report = devenv_drift.diff_envelopes(from_row.config, to_row.config, temporal=True)
    report = _attach_machine_identity(report, machine)
    return ConfigHistoryDiffResponse(
        **report.model_dump(),
        from_id=from_row.id,
        to_id=to_row.id,
        from_captured_at=from_row.captured_at,
        to_captured_at=to_row.captured_at,
    )
