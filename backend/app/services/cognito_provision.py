"""Resolve a verified Cognito token to a local ``auth.users`` row.

Phase 1 of the unified-Cognito-identity plan: provision-on-first-login.
Given the *already-verified* claims of a Cognito user-pool JWT, return
the matching :class:`~app.models.user.User`, creating or linking one as
needed. The resolution order is:

1. **By Cognito sub** — a row whose ``cognito_sub`` already equals the
   token's ``sub``. This is the steady-state path after the first login.
2. **By email** — a row with the same email exists. What happens depends on
   the identity it already carries:

   a. the same ``sub`` (a parallel request of the same user committed between
      the two reads) — return it, whatever ``email_verified`` says;
   b. another ``sub`` — refuse. An account belongs to one Cognito identity,
      and a second one never replaces it;
   c. none, and the token's email is unverified — refuse. An unverified email
      must never claim an existing account (account takeover);
   d. none, and the token's email is verified — stamp ``cognito_sub``,
      unifying the identity.
3. **Create** — no existing row matches; mint a fresh ``auth.users`` row
   from the token claims (email, name, ``cognito_sub``). Cognito is the
   sole authentication mechanism; the row carries no local password.

A browser sends several requests at once on a new user's first signed-in
page, so all of them can find no row and all try to write one. Each write runs
in a savepoint; a request that loses the race to a unique constraint starts
again at step 1 and finds the winner's row.

This mirrors ``qontinui-coord/src/auth_sso.rs::lookup_or_provision_operator``
(the coord operator equivalent) but targets the web ``User`` model.
"""

from __future__ import annotations

import secrets
import uuid
from typing import Any

import structlog
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.refusal import NextActionKind, RefusalCode, refusal_error
from app.models.user import User

logger = structlog.get_logger(__name__)

# Attempts at resolve-or-write before a unique violation is re-raised. One
# retry settles the ordinary race; the third covers a username collision on top.
_MAX_PROVISION_ATTEMPTS = 3

# Postgres SQLSTATE ``unique_violation``: the only one a lost race produces.
_UNIQUE_VIOLATION = "23505"


class CognitoClaimError(RuntimeError):
    """Raised when verified Cognito claims cannot be resolved to a user.

    Either a required field is missing, or the token's email belongs to an
    account this identity may not use: one already linked to another Cognito
    ``sub``, or an unlinked one the token holds only an unverified email for.
    """


def _extract_sub(claims: dict[str, Any]) -> str:
    sub = claims.get("sub")
    if not sub or not isinstance(sub, str):
        raise CognitoClaimError("Cognito token missing 'sub' claim")
    # `claims` values are `Any`; the isinstance guard narrows to `str`, but
    # mypy's no-any-return still fires under `mypy app/ --ignore-missing-imports`,
    # so return an explicit `str` (no-op given the guard).
    return str(sub)


def _extract_email(claims: dict[str, Any]) -> str | None:
    email = claims.get("email")
    if isinstance(email, str) and email.strip():
        return email.strip().lower()
    return None


def _email_is_verified(claims: dict[str, Any]) -> bool:
    """Cognito serializes ``email_verified`` as a bool or the string
    ``"true"`` depending on token type — accept both."""
    val = claims.get("email_verified")
    if isinstance(val, bool):
        return val
    if isinstance(val, str):
        return val.strip().lower() == "true"
    return False


def _extract_name(claims: dict[str, Any]) -> str | None:
    for key in ("name", "given_name", "cognito:username"):
        v = claims.get(key)
        if isinstance(v, str) and v.strip():
            return v.strip()
    return None


async def _derive_unique_username(
    session: AsyncSession, *, email: str | None, sub: str
) -> str:
    """Build a username that satisfies the NOT NULL + UNIQUE constraint.

    Prefer the email local-part; fall back to a ``cognito-<sub-prefix>``
    slug. De-collide by appending a short random suffix.
    """
    base = ""
    if email and "@" in email:
        base = email.split("@", 1)[0].strip()
    if not base:
        base = f"cognito-{sub[:8]}"
    # Keep it bounded and predictable.
    base = base[:40]

    candidate = base
    for _ in range(10):
        existing = await session.execute(
            select(User.id).where(User.username == candidate)  # type: ignore[call-overload]
        )
        if existing.scalar_one_or_none() is None:
            return candidate
        candidate = f"{base}-{secrets.token_hex(3)}"
    # Extremely unlikely; guarantee uniqueness with the sub.
    return f"{base}-{sub[:12]}"


async def _resolve_existing_user(
    session: AsyncSession,
    *,
    sub: str,
    email: str | None,
    email_verified: bool,
) -> User | None:
    """Return the existing row for this identity, linking it if allowed.

    ``None`` means no row carries the ``sub`` or the email.

    Raises:
        CognitoClaimError: the email's row may not be used by this identity.
        IntegrityError: a concurrent request linked this ``sub`` first.
    """
    # 1. Steady state: a row already linked to this Cognito sub.
    by_sub = await session.execute(select(User).where(User.cognito_sub == sub))
    user = by_sub.scalar_one_or_none()
    if user is not None or not email:
        return user

    # 2. A row shares this email. Lock it, so two identities cannot both read
    # it as unlinked and the later one overwrite the earlier; and re-read it
    # past the identity map, so the decision uses the committed ``cognito_sub``.
    by_email = await session.execute(
        select(User)
        .where(func.lower(User.email) == email)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    existing = by_email.scalar_one_or_none()
    if existing is None:
        return None

    if existing.cognito_sub == sub:
        return existing

    if existing.cognito_sub is not None:
        logger.warning(
            "cognito_email_identity_conflict",
            email=email,
            cognito_sub=sub,
            existing_user_id=str(existing.id),
        )
        raise CognitoClaimError(
            "Cognito email belongs to an account linked to another Cognito "
            "identity; cannot provision or link."
        )

    if not email_verified:
        # We must neither link (account-takeover vector) nor create a new row
        # (would violate the unique-email constraint). Reject the login — the
        # strategy turns this into a 401, never a 500. The user must verify
        # their email in Cognito (or resolve the conflict) first.
        logger.warning(
            "cognito_unverified_email_collision",
            email=email,
            cognito_sub=sub,
            existing_user_id=str(existing.id),
        )
        raise CognitoClaimError(
            "Cognito email is unverified and collides with an existing "
            "account; cannot provision or link."
        )

    async with session.begin_nested():
        existing.cognito_sub = sub
        await session.flush()
    logger.info(
        "cognito_user_linked",
        user_id=str(existing.id),
        email=email,
        cognito_sub=sub,
    )
    return existing


async def _insert_user(
    session: AsyncSession,
    claims: dict[str, Any],
    *,
    sub: str,
    email: str | None,
    email_verified: bool,
) -> User:
    """Insert a fresh user from the token claims.

    Raises:
        IntegrityError: a concurrent request inserted a conflicting row first.
    """
    if not email:
        # Cognito user-pool tokens always carry an email for a standard
        # email-based pool, but a federated identity may hide it. Without
        # an email we cannot create a usable account row (email is unique
        # + NOT NULL), so synthesize a stable, non-deliverable address.
        # Use a real (controlled, MX-less) domain rather than the reserved
        # `.local` TLD — the latter is a special-use name that `EmailStr`
        # (and RFC validators) reject, which would 500 the user on read.
        email = f"{sub}@no-reply.qontinui.io"
        email_verified = False

    username = await _derive_unique_username(session, email=email, sub=sub)
    # Cognito is the sole authentication mechanism: the ``hashed_password``
    # column no longer exists on the model (dropped from auth.users), so
    # nothing password-related is set here.

    user = User(
        id=uuid.uuid4(),
        email=email,
        username=username,
        full_name=_extract_name(claims),
        cognito_sub=sub,
        is_active=True,
        # Trust Cognito's email verification signal for the verified flag.
        is_verified=email_verified,
        is_superuser=False,
    )
    async with session.begin_nested():
        session.add(user)
        await session.flush()
    logger.info(
        "cognito_user_provisioned",
        user_id=str(user.id),
        email=email,
        username=username,
        cognito_sub=sub,
        is_verified=email_verified,
    )
    return user


async def resolve_user_for_cognito_claims(
    session: AsyncSession,
    claims: dict[str, Any],
) -> User:
    """Return the ``User`` for verified Cognito ``claims`` (provision/link).

    The caller must have *already verified* the token (signature, issuer,
    audience, expiry). This function only trusts the claim *values*.

    Raises:
        CognitoClaimError: ``sub`` is missing, or the token's email belongs to
            an account this identity may not use (see the module docstring).
        RefusalHTTPException: 503 with ``Retry-After``: a new user's personal
            organization could not be created. The next request tries again.
    """
    sub = _extract_sub(claims)
    email = _extract_email(claims)
    email_verified = _email_is_verified(claims)

    attempt = 1
    while True:
        try:
            existing = await _resolve_existing_user(
                session, sub=sub, email=email, email_verified=email_verified
            )
            if existing is not None:
                return existing
            user = await _insert_user(
                session, claims, sub=sub, email=email, email_verified=email_verified
            )
            break
        except IntegrityError as exc:
            if getattr(exc.orig, "sqlstate", None) != _UNIQUE_VIOLATION:
                raise
            # A parallel request wrote first. The savepoint has undone only
            # our own write; the next attempt reads the committed row.
            if attempt == _MAX_PROVISION_ATTEMPTS:
                raise
            logger.info(
                "cognito_user_provision_race_lost",
                cognito_sub=sub,
                attempt=attempt,
            )
            attempt += 1

    # Bootstrap the personal organization. The legacy signup path did this in
    # UserManager.on_after_register, but that hook only fires for
    # fastapi-users' programmatic ``create`` — Cognito-first users provisioned
    # HERE never got one, so their first project create 500'd
    # (``personal_org_not_found`` in create_project's org resolution; caught
    # by hermetic Spec CI 2026-06-04).
    #
    # The bootstrap commits the user and the organization together, so when it
    # fails its rollback removes the user as well. Returning ``user`` then
    # would run the request as an account that does not exist; raising lets the
    # next request provision both (or find both, when only the reload after the
    # commit failed). Do not commit the user first instead: the
    # by-sub read would return it from then on, and nothing would ever create
    # its organization.
    #
    # Outside the retry on purpose: it commits (or rolls back) the session, and
    # only the request that inserted the user may run it.
    from app.services.organization_service import organization_service

    user_id = str(user.id)  # Read now: ``user`` may be unreadable after a failure.
    personal_org = await organization_service.create_personal_organization(
        db=session,
        user=user,
    )
    if personal_org is None:
        logger.error(
            "cognito_user_provision_failed_personal_org_bootstrap",
            user_id=user_id,
            cognito_sub=sub,
        )
        raise refusal_error(
            503,
            RefusalCode.service_unavailable,
            NextActionKind.retry_later,
            "We could not finish setting up your account. Try again in a few seconds.",
            discriminator="account_provisioning_failed",
            retry_after_s=5,
        )

    return user
