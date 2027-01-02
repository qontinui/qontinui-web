"""Who may edit what, for the project being viewed — one answer, two uses.

Plan ``2026-09-20-overview-authoring-layer`` §1 and §4a. The same function
decides whether a write is allowed AND what every read tells the UI about
editing, so a control can never be shown for a write the API will refuse.

Why this module exists: the frontend's ``isCoordAdmin`` is a UNION across
every tenant the operator belongs to. Administer project A and you saw edit
controls on project B, only to have the save refused. The server gate was
right; the affordance lied. Every overview surface now renders its controls
from :class:`OverviewAccess`, resolved for the ACTIVE tenant only.

Four rules, chosen by what a resource is and where it is stored:

* ``editing_roles`` — web-owned content. The tenant's
  ``overview.settings.editing_roles`` (default ``{admin}``) names the coord
  roles that may write; a qontinui superuser may always write, as on every
  other web-owned admin surface.
* ``project_admin`` — web-owned AUTHORITY, i.e. the settings that say who may
  edit. An admin of the tenant (or a superuser) only: a setting that widens
  access must not be writable by the people it widens it to.
* ``spend_admin`` — the project's spend configuration: vendors, spend alert
  rules and spend import tokens. As narrow as ``project_admin`` for a person
  (an admin of the tenant, or a superuser), and ``editing_roles`` does not
  widen it either; but a paired DEVICE acting for an admin of the tenant may
  exercise it too. These records say what the project pays and when to
  alert, never who may edit anything, so an agent writing them cannot widen
  access — and every such write names its device in ``overview.change_log``
  (plan ``2026-10-03-provider-reported-spend-collection-alerts-and-mobile``,
  coord finding 548c4034-ec90-46a1-8378-4de2be102487). A device acting for a
  superuser gets no staff bypass here, as on every rule.
* ``coord_admin`` — a resource stored somewhere that enforces its OWN rule.
  Coord's prompt documents accept a write only from an admin of the tenant,
  so that is the only honest answer here: promising a member an edit that
  coord will refuse is the defect this module closes. ``editing_roles`` does
  not widen it and a superuser flag does not bypass it — coord knows neither.

Two kinds of caller (plan ``2026-10-07-agents-publish-documents-to-the-project-overview``
D1). A Cognito user resolves exactly as before. A coord DEVICE JWT acts as the
device's owning user, with that user's roles, but only in a project the device
is bound to and names explicitly — never a degrade to a home project. Two rules
refuse a device outright, reads included (:data:`DEVICE_REFUSALS`): a
``coord_admin`` resource, because coord stores those behind operator routes
that reject a device JWT; and ``project_admin``, because those settings decide
who else may edit, and a device acts for its user with nobody watching.

Who may READ: a team role, or a resource that declared it (plan
``2026-11-26-questions-only-another-party-can-answer-have-no-queue-no-answerer-and-no-visibility``
Phase 5, D5). A caller whose roles in this tenant hold a TEAM role
(:data:`TEAM_ROLES`, coord ``rbac.rs``'s operator hierarchy) or who is qontinui
staff reads every resource, as before. Anyone else — a member holding only an
outside role — is refused with 403 ``not_shared_with_you``
(:data:`NOT_SHARED_WITH_YOU`) on every overview read, unless the resource
declares ``outside_read="marked"`` on its :class:`ResourceSpec`, and then the
store serves only what is marked for them. It fails CLOSED by construction:
:func:`get_overview_access` refuses such a caller, so a route added later
refuses them too until it opts in through :func:`resolve_overview_access`.

Today no such caller reaches this module in production: web resolves a person
through coord ``/admin/coord/me``, which refuses a member without the
``operator`` role (``tenant_not_resolved``). The rule is built now so the
stakeholder role (that plan's Phases 10–11) meets it, and it is proved with
injected roles (``tests/test_overview_outside_read.py``).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal
from uuid import UUID

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from app.api import deps as api_deps
from app.api.deps import DeviceTokenContext, current_active_user_optional, get_async_db
from app.api.v1.endpoints.operations import (
    ACTIVE_TENANT_HEADER,
    _effective_tenant_id,
    _selected_member_tenant_id,
    capture_caller_bearer,
)
from app.core.refusal import (
    NextActionKind,
    RefusalCode,
    RefusalHTTPException,
    refusal_error,
)
from app.models.overview import OverviewSettings
from app.models.user import User as UserModel
from app.services.coord_device_memberships import get_device_memberships
from app.services.coord_identity import get_coord_identity
from app.services.coord_jwks import kid_outside_coord_family

PermissionRule = Literal["editing_roles", "project_admin", "spend_admin", "coord_admin"]

#: How a caller WITHOUT a team role reads a resource. ``none`` — not at all
#: (403 :data:`NOT_SHARED_WITH_YOU`); the default, so a resource that never
#: declared one fails closed. ``marked`` — only the records marked for them;
#: the store filters (``intent_documents`` serves only ``visibility: shared``).
OutsideRead = Literal["none", "marked"]

#: Coord's operator hierarchy (coord ``crates/coord/src/rbac.rs``): the roles
#: of the operator's TEAM, plus ``owner``: coord counts owner as admin-class
#: (``principal_headers.rs`` ADMIN_ROLES), and qontinui-coord PR #4627 (open,
#: not yet on coord's main) admits owner at its ``TenantId`` team-role floor.
#: Any other role a tenant grants
#: (``helper`` today, ``stakeholder`` once it ships) is an OUTSIDE role.
TEAM_ROLES: frozenset[str] = frozenset(
    {"operator", "agent_supervisor", "admin", "owner"}
)

#: Which credential proved the caller. ``user`` — a Cognito user JWT (a person
#: in a browser, or anything holding their token). ``device`` — a coord device
#: JWT, acting as the device's owning user (plan
#: ``2026-10-07-agents-publish-documents-to-the-project-overview`` D1).
PrincipalKind = Literal["user", "device"]

#: The refusal codes this module raises. The CODE strings are the contract
#: the publish tool and the frontend read (plan contract C2).
TENANT_NOT_BOUND = "tenant_not_bound"
DEVICE_NOT_SUPPORTED_FOR_COORD_BACKED = "device_not_supported_for_coord_backed_resource"
DEVICE_NOT_SUPPORTED_FOR_PROJECT_ADMIN = "device_not_supported_for_project_admin"
NOT_A_DEVICE_PRINCIPAL = "not_a_device_principal"
#: A caller without a team role asked for something not shared with them.
NOT_SHARED_WITH_YOU = "not_shared_with_you"


def holds_team_role(roles: tuple[str, ...] | list[str], *, staff: bool) -> bool:
    """True when ``roles`` (the caller's roles in ONE tenant) include a team
    role, or the caller is qontinui staff. An empty or unknown role set is not
    a team role: an unknown answer must not widen a read."""
    return staff or any(role in TEAM_ROLES for role in roles)


def not_shared_refusal() -> HTTPException:
    """The 403 every overview read gives a caller without a team role when
    nothing there is marked for them. Says nothing about what exists."""
    return _refusal(
        403,
        NOT_SHARED_WITH_YOU,
        "This part of the project's overview has not been shared with you.",
    )


#: The rules a device principal is refused on OUTRIGHT, reads as well as
#: writes and before any store runs, with the code and message each refusal
#: carries. Every other rule treats a device exactly as its user.
#:
#: * ``coord_admin`` — coord stores these behind its operator-only routes,
#:   which reject a device JWT, and a device bearer is never forwarded to one.
#: * ``project_admin`` — the settings, ``editing_roles`` among them, that
#:   decide who else may edit. A device acts for its user unattended, so an
#:   agent must not be able to widen who may write — "a setting that widens
#:   access must not be writable by the people it widens it to", above.
#:   Decided as a security-surface fork at the pre-PR review of this plan's
#:   adoption (coord finding e45abfce-c462-4a91-9f67-38fffc329fb8).
DEVICE_REFUSALS: dict[PermissionRule, tuple[str, str]] = {
    "coord_admin": (
        DEVICE_NOT_SUPPORTED_FOR_COORD_BACKED,
        "This resource is stored in coord behind operator-only routes; sign in "
        "as a person to read or edit it.",
    ),
    "project_admin": (
        DEVICE_NOT_SUPPORTED_FOR_PROJECT_ADMIN,
        "Project settings decide who may edit this project, so only a person "
        "signed in as a project administrator may change them or read their "
        "history.",
    ),
}


def _refusal(status_code: int, code: str, message: str) -> HTTPException:
    """The overview's refusal envelope: ``error`` is the router's existing
    key; ``code`` carries the same string for readers keyed on it."""
    return HTTPException(
        status_code=status_code,
        detail={"error": code, "code": code, "message": message},
    )


@dataclass(frozen=True)
class OverviewPrincipal:
    """Who proved themselves on this request, and with which credential.

    Resolved ONCE per request by :func:`get_overview_principal` (FastAPI
    caches a dependency within a request, so every consumer shares this one
    object and a device JWT is verified exactly once).

    Deliberately not :class:`app.api.deps.ActorPrincipal`: that type is the
    narrow "which arm" answer and forbids carrying claims, while a device
    principal here needs its claims (``device_id`` for attribution) and its
    verified bearer (forwarded to the closed list of coord doors on
    :attr:`token`, and nowhere else).
    """

    kind: PrincipalKind
    user: UserModel
    #: The verified device JWT's ``device_id`` claim; ``None`` for a user.
    device_id: UUID | None = None
    #: The verified device JWT's claim set; ``None`` for a user.
    claims: dict[str, Any] | None = None
    #: The verified device bearer itself; ``None`` for a user. Sent to a CLOSED
    #: list of coord doors, and nowhere else (plan
    #: ``2026-11-25-overview-timeline-and-milestones-derive-from-coord`` D1
    #: widened this from the single memberships door):
    #:
    #: * ``/coord/devices/me/memberships`` (:func:`device_caller`);
    #: * ``/coord/agent-work-units``, ``/coord/agent-gates`` and
    #:   ``/coord/agent-prompt-documents`` (``app.overview.coord_schedule``
    #:   ``DEVICE_READ_DOORS``, reached only by ``GET /overview/schedule``);
    #: * ``/coord/agent-project-style`` (in the same ``DEVICE_READ_DOORS``,
    #:   reached only by the ``GET /overview/style`` routes, plan
    #:   ``2027-01-01-every-ui-project-keeps-style-and-media-in-one-layout-and-the-overview-shows-it``
    #:   Phase 4);
    #: * ``/coord/build-record-products`` (GET, and PUT of one product) and GET
    #:   ``/coord/build-records/{slug}`` (``app.api.v1.endpoints.build_records``
    #:   ``DEVICE_COORD_DOORS``, reached only by its tenant-admin writes, after
    #:   the token's tenant and the user's admin role were checked).
    #:
    #: The one write is that product PUT, and it is never forwarded to an
    #: operator route. ``tests/test_overview_schedule.py`` and
    #: ``tests/test_build_records_device.py`` pin the list: a new door is a
    #: visible change to those tests and to this comment.
    #: The device source puts it in an explicit ``Authorization`` header; it
    #: never goes through ``capture_caller_bearer``'s ContextVars, which are the
    #: operator door's. Kept out of ``repr``, so a logged principal shows no bearer.
    token: str | None = field(default=None, repr=False)


_overview_bearer = HTTPBearer(auto_error=False)


def claimed_tenant(principal: OverviewPrincipal) -> UUID | None:
    """The tenant a verified device token was minted for, or ``None`` when the
    claim is absent or malformed."""
    raw = (principal.claims or {}).get("tenant_id")
    if not isinstance(raw, str):
        return None
    try:
        return UUID(raw)
    except ValueError:
        return None


def token_of_another_tenant() -> HTTPException:
    """The answer to a device whose token is not :func:`claimed_tenant` of the
    project it names: asking again with the same token never helps."""
    return HTTPException(
        status_code=403,
        detail={
            "error": "device_token_tenant_mismatch",
            "message": (
                "This device token was not minted for the project named in "
                "X-Qontinui-Active-Tenant. Ask coord for a device token for "
                "that project and send it instead."
            ),
        },
    )


async def get_overview_principal(
    user: UserModel | None = Depends(current_active_user_optional),
    credentials: HTTPAuthorizationCredentials | None = Depends(_overview_bearer),
) -> OverviewPrincipal:
    """The caller: a Cognito user first, else a coord device JWT.

    * A resolved Cognito user wins outright; a device bearer beside it is not
      consulted (a forwarded device token cannot override the browser user).
    * A bearer whose header names a ``kid`` outside coord's key family is not
      a coord token at all (a Cognito token that did not resolve, say), so it
      is a plain 401 without ever reaching coord's verifier. Verifying it
      would log ``coord_identity_mismatch``, the wiring alarm for a token
      minted by ANOTHER coord, on what is ordinary traffic.
    * Otherwise the bearer is verified as a coord device JWT — once — keeping
      the claims and the owning user. A bearer that fails (unparseable,
      expired, foreign issuer, no ``user_id``, the owning user missing or
      inactive) propagates the verifier's 401, or its 503 when coord's JWKS
      cannot be fetched (inside the 30-second forced-refresh window a key-id
      miss is served from the cache and answers 401 instead). A token without
      a usable ``device_id`` is a 401 too. One refusal is re-stated:
      ``failed_verification`` (an unparseable bearer, or one with no ``kid``)
      answers ``authentication_required`` / ``sign_in``, as deps' dual-auth
      path answers it, while ``foreign_issuer`` keeps ``report_defect``.
    * A verified token that is not a DEVICE principal (``sub_type`` other than
      ``device``: an agent credential, a service token, a capability grant) is
      a 403 ``not_a_device_principal``, decided here, before anything is
      forwarded to coord. ``device_id`` alone never proves a paired device
      (``deps.DEVICE_SUB_TYPE``).
    * Neither → 401. There is no anonymous path.

    ``_verify_device_jwt`` is looked up on the module at call time, so a test
    can stub coord's JWKS at ``app.api.deps._verify_device_jwt``.
    """
    if user is not None:
        return OverviewPrincipal(kind="user", user=user)
    if credentials is None:
        raise refusal_error(
            401,
            RefusalCode.authentication_required,
            NextActionKind.sign_in,
            "Authentication required.",
            discriminator="no_credential",
        )
    token = credentials.credentials
    if kid_outside_coord_family(token):
        # Not a coord token at all, and no person's session resolved from it:
        # most often an expired browser sign-in, so the next action is the
        # sign-in deps' dual-auth path names for the same case.
        raise refusal_error(
            401,
            RefusalCode.authentication_required,
            NextActionKind.sign_in,
            "Authentication required.",
            discriminator="bearer_not_a_coord_token",
        )
    try:
        claims, device_user = await api_deps._verify_device_jwt(token)
    except RefusalHTTPException as exc:
        # An unparseable bearer, or one with no ``kid``, passes the family
        # check above and fails as ``failed_verification``. Like a non-coord
        # bearer it is most often a browser sign-in gone stale, so it gets the
        # sign-in deps' dual-auth path gives the same failure. A
        # ``foreign_issuer`` keeps the verifier's ``report_defect``: past the
        # family check its ``kid`` is coord's, so it is a device token another
        # coord minted, a deployment fault no sign-in fixes.
        if exc.refusal.discriminator == "failed_verification":
            raise api_deps._as_sign_in_refusal(exc) from exc
        raise
    if claims.get("sub_type") != api_deps.DEVICE_SUB_TYPE:
        raise _refusal(
            403,
            NOT_A_DEVICE_PRINCIPAL,
            "This door accepts a person's session or a paired device's token; "
            "this token is neither.",
        )
    # The same allowlist as `deps.get_paired_device`: only a pairing-issued
    # token acts as a device here. Coord's memberships door refuses an
    # unpaired device too; this does not lean on that alone.
    if claims.get("mint_provenance") != api_deps.PAIRED_MINT_PROVENANCE:
        raise _refusal(
            403,
            "device_token_provenance_refused",
            "This door accepts only a pairing-issued device token "
            "(mint_provenance=paired).",
        )
    context = DeviceTokenContext(claims=claims, user=device_user, token=token)
    return OverviewPrincipal(
        kind="device",
        user=device_user,
        device_id=context.device_id,  # 401 when missing or malformed
        claims=claims,
        token=token,
    )


@dataclass(frozen=True)
class OverviewAccess:
    """The caller, as the overview sees them, in the ACTIVE project."""

    tenant_id: UUID
    #: The caller's coord roles in THIS tenant — never a union across tenants.
    roles: tuple[str, ...]
    #: The project's ``editing_roles`` setting (``("admin",)`` when unsaved).
    editing_roles: tuple[str, ...]
    #: A qontinui superuser (staff). Read from the user row, never written —
    #: named apart from ``is_superuser`` so no reader mistakes this object for
    #: a writer of that flag (``tests/test_no_raw_is_superuser_writer.py``).
    qontinui_staff: bool
    user_id: UUID | None
    actor: str | None
    #: Which credential proved the caller.
    kind: PrincipalKind
    #: The device the request came through, when ``kind == "device"``. The
    #: change log records it beside ``actor`` (plan D2).
    via_device: UUID | None
    #: See :attr:`OverviewCaller.named_project_degraded`.
    named_project_degraded: bool = False
    #: The caller holds a team role in THIS tenant (:data:`TEAM_ROLES`) or is
    #: qontinui staff (:func:`holds_team_role`). A device keeps its user's
    #: roles, so a device of a team member is a team caller. ``False`` is the
    #: default, so an access built without the answer reads as outside.
    team_role: bool = False

    def can_read(self, outside_read: OutsideRead) -> bool:
        """Whether the caller may read a resource declaring ``outside_read``
        at all — the same answer :func:`require_read` enforces. ``marked``
        still filters per record in the store."""
        return self.team_role or outside_read == "marked"

    def can_edit(self, rule: PermissionRule) -> bool:
        if not self.team_role:
            # Every write path refuses a caller without a team role
            # (:func:`get_overview_access`), so no edit is offered either.
            return False
        if rule in DEVICE_REFUSALS and self.via_device is not None:
            # A rule only a person may exercise (see DEVICE_REFUSALS): the
            # catalog says so rather than offering an edit the door refuses.
            return False
        is_admin = "admin" in self.roles
        if rule == "coord_admin":
            return is_admin
        if is_admin or self.qontinui_staff:
            return True
        if rule in ("project_admin", "spend_admin"):
            # Admin-only: ``editing_roles`` never widens either rule.
            return False
        return any(role in self.editing_roles for role in self.roles)


@dataclass(frozen=True)
class OverviewCaller:
    """Who is asking, and in which project — resolved from coord alone."""

    tenant_id: UUID
    #: The caller's roles in THIS tenant — never a union across tenants.
    roles: tuple[str, ...]
    #: The request named a project the caller is not a member of, so
    #: ``tenant_id`` is their home project instead. Harmless for a read; a route
    #: that replaces a project's state whole refuses on it.
    named_project_degraded: bool = False


async def _operator_caller(request: Request) -> OverviewCaller:
    """A Cognito user's ACTIVE project and roles, from coord ``/admin/coord/me``.

    The project comes from ``X-Qontinui-Active-Tenant``, validated against
    the caller's own memberships (a project they do not belong to degrades to
    their home project, never widens — the same rule as
    ``operations._effective_tenant_id`` and coord's own
    ``apply_active_tenant_override``). The roles are that tenant's
    per-tenant roles, not the cross-tenant union.
    """
    capture_caller_bearer(request)
    identity = await get_coord_identity(request)
    active = request.headers.get(ACTIVE_TENANT_HEADER)
    tenant_id = _effective_tenant_id(identity, active)
    if tenant_id is None:
        raise HTTPException(status_code=403, detail="tenant_not_resolved")
    # The roles are read from THIS tenant's membership row and nowhere else.
    # `operations._effective_tenant_roles` falls back to the top-level roles
    # (a union across tenants) when the row is missing; here a missing row
    # means no roles, because an unknown answer must not grant an edit.
    roles: tuple[str, ...] = ()
    for membership in identity.tenants:
        if membership.tenant_id == tenant_id:
            roles = tuple(membership.roles)
            break
    return OverviewCaller(
        tenant_id=tenant_id,
        roles=roles,
        # Compared with the tenant too: a staff caller's home project can name
        # no membership row, and naming it degrades nothing.
        named_project_degraded=(
            bool(named := (active or "").strip())
            and _selected_member_tenant_id(identity, active) is None
            and named != str(tenant_id)
        ),
    )


async def device_caller(
    request: Request, principal: OverviewPrincipal
) -> OverviewCaller:
    """A device's ACTIVE project and roles, from coord's device-membership door.

    Stricter than the operator path on purpose (plan D1): the active tenant
    must be NAMED, as a UUID, and must be one of the device's memberships
    (its user's tenants intersected with the tenants the device is bound to).
    Absent, malformed or unbound is a 403 ``tenant_not_bound`` — never a
    degrade to a home tenant, and never the token's own ``tenant_id`` claim,
    because a device has no "home project" a person chose.

    The caller's bearer is NOT captured for the coord proxies here: those
    reach coord's operator routes, which a device JWT must never be sent to.
    """
    raw = (request.headers.get(ACTIVE_TENANT_HEADER) or "").strip()
    try:
        tenant_id = UUID(raw) if raw else None
    except ValueError:
        tenant_id = None
    if tenant_id is None:
        raise _refusal(
            403,
            TENANT_NOT_BOUND,
            f"A device must name its project in {ACTIVE_TENANT_HEADER} "
            "(a tenant id this device is bound to).",
        )
    assert principal.token is not None  # a device principal always has one
    memberships = await get_device_memberships(request, principal.token)
    # Coord answers for the bearer it was sent. An answer naming another
    # device or user is about somebody else, so it grants nothing.
    for named, verified in (
        (memberships.device_id, principal.device_id),
        (memberships.user_id, getattr(principal.user, "id", None)),
    ):
        if named is not None and named != verified:
            raise _refusal(
                502,
                "coord_memberships_malformed",
                "coord's device-membership answer named a different device or "
                "user than the verified token.",
            )
    membership = memberships.membership(tenant_id)
    if membership is None:
        raise _refusal(
            403,
            TENANT_NOT_BOUND,
            "This device is not bound to that project, or its user is not a "
            "member of it.",
        )
    return OverviewCaller(tenant_id=tenant_id, roles=membership.roles)


async def get_overview_caller(
    request: Request,
    principal: OverviewPrincipal = Depends(get_overview_principal),
) -> OverviewCaller:
    """The ACTIVE project and the caller's roles in it.

    A Cognito user resolves through coord ``/admin/coord/me``
    (:func:`_operator_caller`, unchanged); a device through coord's
    device-membership door (:func:`device_caller`).

    Kept separate from :func:`get_overview_access` so a test can stand in for
    coord here and still exercise the real ``editing_roles`` resolution.
    """
    if principal.kind == "device":
        return await device_caller(request, principal)
    return await _operator_caller(request)


async def resolve_overview_access(
    caller: OverviewCaller = Depends(get_overview_caller),
    principal: OverviewPrincipal = Depends(get_overview_principal),
    db: AsyncSession = Depends(get_async_db),
) -> OverviewAccess:
    """The caller plus the project's ``editing_roles`` — everything
    :meth:`OverviewAccess.can_edit` needs — WITHOUT the team-role refusal.

    Only for a route that serves a caller without a team role on purpose: a
    resource declaring ``outside_read="marked"`` (through :func:`require_read`)
    and the resource catalog, which tells such a caller what it may read.
    Everything else depends on :func:`get_overview_access`."""
    settings = await db.get(OverviewSettings, caller.tenant_id)
    user = principal.user
    # Staff's cross-project edit is a person's: a device acting for a
    # superuser gets only the roles its tenant binding gives it.
    staff = principal.kind != "device" and bool(getattr(user, "is_superuser", False))
    access = OverviewAccess(
        tenant_id=caller.tenant_id,
        roles=caller.roles,
        named_project_degraded=caller.named_project_degraded,
        editing_roles=(
            tuple(settings.editing_roles)
            if settings is not None and settings.editing_roles is not None
            else ("admin",)
        ),
        qontinui_staff=staff,
        user_id=getattr(user, "id", None),
        actor=(user.email or str(user.id)) if user is not None else None,
        kind=principal.kind,
        via_device=principal.device_id,
        team_role=holds_team_role(caller.roles, staff=staff),
    )
    # End the read transaction here. Several resources then call another
    # service (coord) before touching this database again, and an open
    # transaction would hold a pooled connection idle through every one of
    # those calls.
    #
    # The consequence, stated so nobody reads more into it: the permission
    # read and the write it authorises are separate transactions. A write
    # re-reads what it COMPARES (the record's version) under a lock, but an
    # `editing_roles` change landing between this read and that write does
    # not stop a write already past this gate.
    await db.commit()
    return access


async def get_overview_access(
    access: OverviewAccess = Depends(resolve_overview_access),
) -> OverviewAccess:
    """:func:`resolve_overview_access`, refusing a caller without a team role
    with 403 ``not_shared_with_you``.

    The default for every overview route, reads and writes alike, so a route
    that never declared how outside roles read it fails closed (plan
    ``2026-11-26-questions-only-another-party-can-answer-have-no-queue-no-answerer-and-no-visibility``
    D5): the change log (which carries every write's before and after), an
    estimate's rollup, a page's versions, a file's bytes, the schedule."""
    if not access.team_role:
        raise not_shared_refusal()
    return access


def refuse_device_on_operator_only(
    principal: OverviewPrincipal, rule: PermissionRule
) -> None:
    """403 a device on a rule only a person may exercise (:data:`DEVICE_REFUSALS`).

    * ``coord_admin``: coord's operator routes (``/coord/prompt-documents``)
      authorize the forwarded bearer as an SSO operator and reject a device
      JWT, and forwarding a device bearer to an operator route is itself what
      plan D1 forbids.
    * ``project_admin``: the settings decide who else may edit, so a device
      may neither rewrite them nor read their history.

    Decided from the verified principal alone, so it needs neither the
    project nor coord's device-membership door: run through
    :func:`device_gate` it refuses before the active tenant is resolved and
    before any settings row is read, so the 403 does not depend on that door
    being up. Verifying the device token is NOT free of coord or the
    database: it reads the owning user's row and needs coord's signing keys.
    With coord down, a key cache that is cold or expired gives that
    verifier's 503; one missing the token's key id gives a 503 for the first
    miss in each 30-second forced-refresh window and the verifier's 401
    inside it. Never this 403. Reads and writes alike; the refusal carries
    the rule's own code.
    """
    refusal = DEVICE_REFUSALS.get(rule)
    if refusal is not None and principal.kind == "device":
        code, message = refusal
        raise _refusal(403, code, message)


def device_gate(rule: PermissionRule):
    """A dependency applying :func:`refuse_device_on_operator_only` for ``rule``.

    Declared FIRST in :func:`require_read` / :func:`require_edit`: FastAPI
    resolves a dependency's sub-dependencies in declaration order and stops at
    the first that raises, so a refused device never reaches
    :func:`get_overview_access`. The principal it resolves is cached for the
    request, so the device JWT is still verified once."""

    async def dependency(
        principal: OverviewPrincipal = Depends(get_overview_principal),
    ) -> None:
        refuse_device_on_operator_only(principal, rule)

    return dependency


def require_read(rule: PermissionRule, outside_read: OutsideRead = "none"):
    """A dependency for a resource's READ routes: any member of the active
    project with a team role, except a device on a rule in
    :data:`DEVICE_REFUSALS`.

    A caller without a team role is refused with 403 ``not_shared_with_you``
    unless the resource declares ``outside_read="marked"``; then it is let
    through and the store serves only the records marked for them."""
    if outside_read == "marked":

        async def marked(
            _gate: None = Depends(device_gate(rule)),
            access: OverviewAccess = Depends(resolve_overview_access),
        ) -> OverviewAccess:
            return access

        return marked

    async def dependency(
        _gate: None = Depends(device_gate(rule)),
        access: OverviewAccess = Depends(get_overview_access),
    ) -> OverviewAccess:
        return access

    return dependency


def require_edit(rule: PermissionRule):
    """A dependency that refuses a write the caller may not make — decided by
    the same :meth:`OverviewAccess.can_edit` the reads serve, after
    :func:`device_gate` has refused a device on a rule only a person may
    exercise."""

    async def dependency(
        _gate: None = Depends(device_gate(rule)),
        access: OverviewAccess = Depends(get_overview_access),
    ) -> OverviewAccess:
        if not access.can_edit(rule):
            raise HTTPException(
                status_code=403,
                detail={
                    "error": "not_permitted",
                    "message": "You can read this project's overview but not edit it.",
                },
            )
        return access

    return dependency
