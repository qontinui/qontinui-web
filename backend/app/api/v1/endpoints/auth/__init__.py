"""
Authentication endpoints package.

Cognito is the sole user-authentication mechanism: sign-up, password
reset, and email verification are owned by the Cognito hosted UI, so the
FastAPI-Users register / reset-password / email-verify routers and the
local JWT login/refresh/logout + password-change endpoints are gone.

Remaining endpoints:
- ``/users/me`` override (enriches the user with coord tenant identity)
- fastapi-users user-management router (profile read/update)
- Device management (list, rename, trust and revoke device sessions)

There is deliberately NO bootstrap/first-admin route. ``POST
/bootstrap-first-admin`` took no authentication at all and promoted an
attacker-supplied ``?email=`` to superuser, leaking the existing admin's
address on the guarded arm. The first superuser is seeded off the HTTP
surface by :func:`app.db.init_db.init_db` from ``FIRST_SUPERUSER_EMAIL``
and linked on first Cognito login by ``app.services.cognito_provision``.
Plan: ``2026-08-01-web-bootstrap-superuser-routes-are-live-http-surface``.
"""

# Import sub-routers
from fastapi import APIRouter, Depends, HTTPException, Request

from app.api.deps import get_current_active_user_async
from app.api.v1.endpoints.auth.devices import router as devices_router
from app.api.v1.endpoints.auth.identities import router as identities_router
from app.auth.config import fastapi_users
from app.models.user import User as UserModel
from app.schemas.user import UserRead, UserUpdate
from app.services.coord_identity import get_coord_identity

# Main auth router
router = APIRouter()


@router.get("/users/me", response_model=UserRead, tags=["users"])
async def read_users_me(
    *,
    request: Request,
    current_user: UserModel = Depends(get_current_active_user_async),
) -> UserRead:
    """Return the current user enriched with their coord tenant identity.

    Overrides the fastapi-users default ``/users/me`` so the dropdown
    avatar can render ``Tenant: <slug>``. Identity is sourced from coord's
    ``GET /admin/coord/me`` over the HTTP boundary (no cross-schema read).
    An unresolved/unlinked operator (coord 403s) returns ``None`` so the
    UI can render ``(not assigned)`` instead of failing the page.
    """
    # Source the home tenant + its slug from coord over HTTP, authorized
    # on the forwarded Cognito bearer. Never raise: a coord 403 for an
    # un-linked operator → ``(not assigned)`` rather than a hard error on
    # the user's own profile read.
    tenant_id = None
    tenant_slug = None
    coord_is_admin = None
    account_type = None
    try:
        identity = await get_coord_identity(request)
        tenant_id = identity.home_tenant_id
        tenant_slug = identity.slug_for(identity.home_tenant_id)
        if tenant_id is not None:
            # A coord home tenant resolved: surface the caller's admin status
            # and derive a coarse account tier for the frontend. "viewer" is
            # reserved for the future and intentionally not produced here.
            coord_is_admin = identity.is_admin
            account_type = "administrator" if identity.is_admin else "developer"
    except HTTPException:
        # Unlinked operator / coord unreachable — degrade to "(not
        # assigned)" instead of surfacing a 403/502 on /users/me.
        # coord_is_admin / account_type stay None (fail-soft).
        pass

    return UserRead.model_validate(
        {
            **{
                k: getattr(current_user, k)
                for k in (
                    "id",
                    "email",
                    "username",
                    "full_name",
                    "company",
                    "phone",
                    "avatar_url",
                    "subscription_tier",
                    "is_beta",
                    "is_active",
                    "is_superuser",
                    "is_verified",
                    "created_at",
                    "updated_at",
                )
            },
            "preferences": getattr(current_user, "preferences", None),
            "tenant_id": tenant_id,
            "tenant_slug": tenant_slug,
            "coord_is_admin": coord_is_admin,
            "account_type": account_type,
        }
    )


# FastAPI-Users user-management routes (profile read/update).
# Sign-up / password-reset / email-verify routers are intentionally NOT
# included — Cognito's hosted UI owns those flows.
_users_router = fastapi_users.get_users_router(UserRead, UserUpdate)
# ``DELETE /api/v1/users/{user_id}`` is the one door that deletes a user: it
# writes the audit row and answers 409 when the database refuses. The library's
# own route does neither. ``GET /users/me`` is ``read_users_me`` above.
_users_router.routes = [
    route
    for route in _users_router.routes
    if getattr(route, "name", None) not in ("users:delete_user", "users:current_user")
]
router.include_router(
    _users_router,
    prefix="/users",
    tags=["users"],
)

# Include the device-management sub-router.
router.include_router(devices_router, tags=["auth"])
# Cross-IdP account linking (paths: /api/v1/auth/identities*).
router.include_router(identities_router, tags=["auth-identities"])
