"""Single Cognito token verification + user provisioning path.

This is the ONE place that turns a presented Cognito user-pool JWT into a
local ``auth.users`` :class:`~app.models.user.User`. It is used by:

* the fastapi-users strategy (:class:`app.auth.config.CognitoJWTStrategy`),
  so every HTTP dependency (``current_active_user``/``current_verified_user``/…)
  authenticates via Cognito, and
* the WebSocket authenticator
  (:func:`app.api.deps.get_current_user_from_ws`), so the annotation
  collaboration / runner / device sockets authenticate via the *same* path.

Cognito is the sole user-authentication mechanism: there is no local
HS256 / password fallback. A non-Cognito or otherwise invalid token
yields ``None`` (HTTP) or raises (WS) — never a silently-accepted user. A
token that could not be checked, because its signing keys could not be read or
Cognito is not configured here, is neither: every door answers it with a
retryable 503.
"""

from __future__ import annotations

from typing import Any

import structlog
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.refusal import NextActionKind, RefusalCode, refusal_error
from app.models.user import User
from app.services.jwks_cache import FAILURE_MEMORY_S

logger = structlog.get_logger(__name__)


class CognitoAuthError(Exception):
    """A Cognito token could not be verified or resolved to a user.

    Raised by :func:`verify_cognito_token_and_resolve_user`. Callers that
    need a hard failure (WebSocket auth) translate this to a 401; the
    fastapi-users strategy catches it and returns ``None`` instead.
    """


async def verify_cognito_token_and_resolve_user(
    token: str,
    session: AsyncSession,
) -> User:
    """Verify a Cognito JWT and resolve/provision its ``auth.users`` row.

    Steps (the single authentication path):

    1. Verify the token's signature, issuer, audience and expiry against
       the configured Cognito user-pool JWKS (:mod:`app.services.cognito_jwks`).
    2. Resolve the verified claims to a local :class:`User`, provisioning
       or linking on first login (:mod:`app.services.cognito_provision`).

    The supplied ``session`` is used for provisioning. A linked user is
    flushed on it and commits with the caller's unit of work; a new user is
    committed here, together with its personal organization.

    Args:
        token: The raw Cognito access (or id) token from the request.
        session: The DB session used to resolve/provision the user.

    Returns:
        The authenticated :class:`User`.

    Raises:
        CognitoAuthError: the token is invalid, or the verified claims
            cannot be resolved to a user.
        HTTPException: 503 with ``Retry-After``: Cognito's signing keys could
            not be read or Cognito is not configured, so the token was never
            checked, or the token is valid but the new account could not be set
            up. HTTP callers let it through rather than answer 401, and the
            WebSocket routes close it as a temporary failure
            (:mod:`app.websockets.auth_failure`).
    """
    from app.services.cognito_jwks import (
        CognitoJWKSUnavailableError,
        CognitoNotConfiguredError,
        CognitoTokenInvalidError,
        cognito_jwks_client,
        cognito_jwks_failure_log_fields,
    )
    from app.services.cognito_provision import (
        CognitoClaimError,
        resolve_user_for_cognito_claims,
    )

    try:
        claims: dict[str, Any] = await cognito_jwks_client.verify_token(token)
    except CognitoJWKSUnavailableError as exc:
        # No usable key set, or no pool configured to have one — fail closed,
        # never trust an unverified token, and answer 503 rather than 401: the
        # web app reads a 401 at boot as the end of its session. Logged loud for
        # ops, through the shared field set: the caller sees only "temporarily
        # unavailable", so this line has to name the JWKS URL dialled, the
        # setting that produced it, and the transport class — ``error=str(exc)``
        # alone cannot separate a wrong issuer from an unreachable Cognito. A
        # missing configuration has its own event: retrying will not end it, only
        # an operator can.
        event = (
            "cognito_not_configured"
            if isinstance(exc, CognitoNotConfiguredError)
            else "cognito_jwks_unavailable"
        )
        logger.error(event, **cognito_jwks_failure_log_fields(exc))
        raise refusal_error(
            503,
            RefusalCode.upstream_unavailable,
            NextActionKind.retry_later,
            "We could not check your sign-in. Try again in a few seconds.",
            discriminator="cognito_sign_in_unavailable",
            retry_after_s=FAILURE_MEMORY_S,
        ) from exc
    except CognitoTokenInvalidError as exc:
        logger.warning("cognito_token_invalid", error=str(exc))
        raise CognitoAuthError("Invalid Cognito token") from exc

    try:
        user = await resolve_user_for_cognito_claims(session, claims)
    except CognitoClaimError as exc:
        logger.warning("cognito_claims_incomplete", error=str(exc))
        raise CognitoAuthError("Cognito claims could not be resolved") from exc

    logger.info(
        "cognito_token_accepted",
        user_id=str(user.id),
        cognito_sub=claims.get("sub"),
    )
    return user
