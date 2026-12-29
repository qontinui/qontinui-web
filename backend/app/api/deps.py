"""
FastAPI dependencies for authentication and database access.

Now using fastapi-users for authentication.
"""

__all__ = [
    "current_active_user",
    "current_active_user_optional",
    "current_superuser",
    "current_verified_user",
    "get_async_db",
    "get_db",
    "get_current_user_async",
    "get_current_active_user_async",
    "get_current_superuser_async",
    "get_verified_user_async",
    "get_current_user_from_ws",
    "resolve_ws_bearer",
    "ws_bearer_subprotocol",
    "accept_ws",
    "WS_BEARER_SUBPROTOCOL",
    "get_authenticated_device",
    "get_authenticated_device_user",
    "get_reporting_device",
    "DEVICE_ONLY_REFUSAL",
    "get_audit_actor_user_id",
    "get_audit_actor_user",
    "get_audit_actor_context",
    "get_audit_actor_principal",
    "ActorPrincipal",
    "ActorKind",
]

from typing import Any
from uuid import UUID

import structlog
from fastapi import HTTPException, WebSocket, status

from app.core.refusal import (
    GlossaryTerm,
    NextActionKind,
    RefusalCode,
    RefusalHTTPException,
    refusal_error,
)
from app.core.ws_auth_metrics import WsAuthCarrier, record_ws_auth_carrier
from app.models.user import User

logger = structlog.get_logger(__name__)

# Export database dependencies
# Export fastapi-users dependencies
from app.auth.config import (
    current_active_user,
    current_active_user_optional,
    current_superuser,
    current_verified_user,
)
from app.db.session import get_async_db

# Export database session getter (for backward compatibility with sync-style imports)
get_db = get_async_db

# Backward compatibility aliases
get_current_user_async = current_active_user
get_current_active_user_async = current_active_user
get_current_superuser_async = current_superuser
get_verified_user_async = current_verified_user


#: The ``Sec-WebSocket-Protocol`` marker a browser client offers so the
#: bearer can ride the handshake instead of the URL. A browser WebSocket
#: cannot set ``Authorization``, but it can offer subprotocols:
#: ``new WebSocket(url, ["qontinui.bearer", token])``. The token is the item
#: offered right after the marker. The server selects the MARKER only — the
#: token is never echoed back in the response header.
WS_BEARER_SUBPROTOCOL = "qontinui.bearer"


def _ws_offered_subprotocols(websocket: Any) -> list[str]:
    """The subprotocols the client offered, in offer order.

    Prefers the ASGI scope's parsed ``subprotocols`` list and falls back to
    splitting the raw ``Sec-WebSocket-Protocol`` header.
    """
    scope = getattr(websocket, "scope", None)
    if isinstance(scope, dict):
        offered = scope.get("subprotocols")
        if isinstance(offered, list | tuple):
            return [p.strip() for p in offered if isinstance(p, str) and p.strip()]
    raw = _ws_header(websocket, "sec-websocket-protocol")
    if not raw:
        return []
    return [p.strip() for p in raw.split(",") if p.strip()]


def _ws_header(websocket: Any, name: str) -> str | None:
    headers = getattr(websocket, "headers", None)
    if headers is None:
        return None
    if isinstance(headers, dict):
        # A plain mapping is case-sensitive; Starlette's Headers is not.
        for key, value in headers.items():
            if isinstance(key, str) and key.lower() == name:
                return value if isinstance(value, str) else None
        return None
    try:
        value = headers.get(name)
    except Exception:  # noqa: BLE001 — a fake or odd mapping is "absent"
        return None
    return value if isinstance(value, str) else None


def _ws_route_template(websocket: Any) -> str:
    """The matched route's path template — never the concrete URL, so the
    metric label carries no ids and its cardinality stays bounded."""
    scope = getattr(websocket, "scope", None)
    if isinstance(scope, dict):
        route = scope.get("route")
        path = getattr(route, "path", None)
        if isinstance(path, str) and path:
            return path
    return "unknown"


def _ws_bearer_unrecorded(
    websocket: Any, *, allow_cookie: bool
) -> tuple[str | None, WsAuthCarrier]:
    # 1. Authorization: Bearer <t>. A Bearer header with an EMPTY value is
    #    still the header carrier: it is refused as a missing bearer rather
    #    than falling through to a weaker carrier (devices_ws's old rule).
    auth_header = _ws_header(websocket, "authorization")
    if auth_header:
        scheme, _sep, rest = auth_header.strip().partition(" ")
        if scheme.lower() == "bearer":
            return (rest.strip() or None), "header"

    # 2. Sec-WebSocket-Protocol: qontinui.bearer, <t>
    offered = _ws_offered_subprotocols(websocket)
    if WS_BEARER_SUBPROTOCOL in offered:
        index = offered.index(WS_BEARER_SUBPROTOCOL)
        if index + 1 < len(offered):
            candidate = offered[index + 1]
            if candidate and candidate != WS_BEARER_SUBPROTOCOL:
                return candidate, "subprotocol"

    # 3. ?token= query param — the URL carrier, kept as a fallback until the
    #    clients have moved off it (it lands in every proxy and access log).
    #    It precedes the cookie, as the pre-resolver ``token or cookie`` did,
    #    so a stale cookie never shadows a freshly presented token.
    query = getattr(websocket, "query_params", None)
    if query is not None:
        try:
            value = query.get("token")
        except Exception:  # noqa: BLE001
            value = None
        if isinstance(value, str) and value:
            return value, "query"

    # 4. access_token cookie — only where the route opted in. A browser
    #    attaches cookies to a cross-site WebSocket handshake and no route
    #    checks Origin, so accepting the cookie is cross-site WebSocket
    #    hijacking exposure; it stays on only the routes that already read it.
    if allow_cookie:
        cookies = getattr(websocket, "cookies", None)
        if isinstance(cookies, dict):
            cookie = cookies.get("access_token")
            if isinstance(cookie, str) and cookie:
                return cookie, "cookie"

    return None, "none"


def resolve_ws_bearer(
    websocket: WebSocket, *, allow_cookie: bool = False
) -> tuple[str | None, WsAuthCarrier]:
    """Find a WebSocket handshake's bearer token and the carrier it rode.

    Lookup order, first hit wins:

    1. ``Authorization: Bearer <token>`` header (non-browser clients);
    2. a ``Sec-WebSocket-Protocol`` offer containing
       ``qontinui.bearer, <token>`` — the token is the item right after the
       marker (browser clients);
    3. the ``token`` query parameter (legacy; the URL is logged by every
       proxy layer, so this carrier is being retired);
    4. the ``access_token`` cookie — ONLY when ``allow_cookie`` is true.
       Default off: a cookie rides a cross-site handshake (no route checks
       Origin), so only routes that read the cookie before this resolver
       existed pass ``allow_cookie=True``.

    Returns ``(token, carrier)`` with carrier one of ``header``,
    ``subprotocol``, ``query``, ``cookie`` or ``none`` (token ``None``).
    Each call counts one handshake on ``ws_auth_carrier{route,carrier}``, so
    a route calls it exactly once per connection. Call it BEFORE
    ``accept()``, then accept through :func:`accept_ws`.
    """
    token, carrier = _ws_bearer_unrecorded(websocket, allow_cookie=allow_cookie)
    record_ws_auth_carrier(_ws_route_template(websocket), carrier)
    return token, carrier


def ws_bearer_subprotocol(websocket: WebSocket) -> str | None:
    """The subprotocol to select on accept: the bearer MARKER when the client
    offered it (a browser closes a socket whose offered subprotocols the
    server ignored), else ``None``. Never the token."""
    if WS_BEARER_SUBPROTOCOL in _ws_offered_subprotocols(websocket):
        return WS_BEARER_SUBPROTOCOL
    return None


async def accept_ws(websocket: WebSocket) -> None:
    """``websocket.accept()`` selecting ``qontinui.bearer`` only when offered."""
    subprotocol = ws_bearer_subprotocol(websocket)
    if subprotocol is None:
        await websocket.accept()
    else:
        await websocket.accept(subprotocol=subprotocol)


async def get_current_user_from_ws(
    token: str | None = None,
    *,
    websocket: WebSocket | None = None,
    allow_cookie: bool = False,
) -> User:
    """
    Authenticate a WebSocket connection from a Cognito access token.

    Pass the token a route already resolved with :func:`resolve_ws_bearer`,
    or pass ``websocket=`` alone to resolve it here (header, subprotocol,
    query, then — with ``allow_cookie`` — the cookie; see
    :func:`resolve_ws_bearer`).

    This is the WebSocket equivalent of the ``current_active_user`` HTTP
    dependency and goes through the *same* single Cognito verification +
    provision-or-link path as the fastapi-users strategy
    (:class:`app.auth.config.CognitoJWTStrategy`). The frontend repoints
    its collaboration / runner / device sockets to send the Cognito
    ``access_token``, matching the token kind the HTTP path accepts.

    Args:
        token: Cognito user-pool access token (the same bearer the HTTP
            ``Authorization`` header carries).

    Returns:
        The authenticated, active :class:`User`.

    Raises:
        HTTPException: 401 if the token is missing/invalid or the resolved
            user is inactive; 503 if the token could not be checked or a new
            user's account could not be set up. Socket routes turn either into
            a close with :func:`app.websockets.auth_failure.classify_ws_auth_failure`.
    """
    from app.auth.cognito_user import (
        CognitoAuthError,
        CognitoAuthUnavailableError,
        verify_cognito_token_and_resolve_user,
    )
    from app.db.session import AsyncSessionLocal

    if token is None and websocket is not None:
        token, _carrier = resolve_ws_bearer(websocket, allow_cookie=allow_cookie)

    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing authentication token",
        )

    # A dedicated session: the provision-or-link path may create/link a
    # user row on first Cognito login, so it must commit. The fastapi-users
    # HTTP path commits via the request-scoped session; the WS path has no
    # request session, so own one here.
    async with AsyncSessionLocal() as db:
        try:
            user = await verify_cognito_token_and_resolve_user(token, db)
        except CognitoAuthUnavailableError as exc:
            # A warning: the raise site and the route log this at ERROR.
            logger.warning("ws_cognito_auth_unavailable", error=str(exc))
            raise refusal_error(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                RefusalCode.upstream_unavailable,
                NextActionKind.retry_later,
                "Authentication temporarily unavailable",
                discriminator="cognito_sign_in_unavailable",
            ) from exc
        except CognitoAuthError as exc:
            logger.warning("ws_cognito_auth_failed", error=str(exc))
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid or expired token",
            ) from exc

        if not user.is_active:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="User is not active",
            )

        # Commit any provision-or-link writes before the session closes.
        await db.commit()
        return user


# Type annotations for forward references
from typing import TYPE_CHECKING, Literal  # noqa: E402

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession  # noqa: F401


# ---------------------------------------------------------------------------
# Device-token FastAPI dependencies (Phase 5 — Unified Devices Registry)
# ---------------------------------------------------------------------------
#
# Phase 5 of plan ``D:/qontinui-root/plans/2026-05-18-unified-devices-registry.md``
# retired the legacy runner-bearer-token auth (``qontinui_runner_<random>`` +
# Argon2) in favour of coord-issued device-token JWTs verified locally via
# coord's JWKS.

from fastapi import Depends  # noqa: E402
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer  # noqa: E402

_device_bearer_scheme = HTTPBearer(auto_error=True)


class DeviceTokenContext:
    """Authenticated device context — the decoded JWT claims plus the
    owning ``User`` row.

    Phase 5 replacement for the old ``RunnerToken`` model that previous
    runner-authenticated HTTP handlers used to receive via Depends().
    Endpoints that only need the user can use :func:`get_authenticated_device_user`.
    """

    def __init__(self, claims: dict, user: User, token: str | None = None) -> None:
        self.claims = claims
        self.user = user
        #: The verified bearer itself, when the dependency that built this
        #: context kept it (:func:`get_paired_device` does) — so a route that
        #: forwards the caller's credential to coord forwards exactly the
        #: token that was verified, never a cookie or a second header.
        self.token = token

    @property
    def device_id(self) -> UUID:
        raw = self.claims.get("device_id")
        if not raw:
            raise _device_credential_refusal(
                "Device token missing device_id claim", "device_id_claim_missing"
            )
        try:
            return UUID(str(raw))
        except (TypeError, ValueError) as exc:
            raise _device_credential_refusal(
                "Device token device_id malformed", "device_id_claim_malformed"
            ) from exc

    @property
    def user_id(self) -> UUID:
        return self.user.id

    @property
    def tenant_claim(self) -> str:
        """The COORD TENANT this token asserts, VERBATIM. 401 on missing.

        Deliberately a ``str`` and deliberately unparsed. ``GET /devices/me``
        returns the claim as the token spelled it — its test says so by name
        ("sourced from claims ... verbatim, not derived") and pins values like
        ``personal-<name>`` that are not UUIDs at all. Parsing here would
        401 every such deployment, and normalising would make a caller
        string-comparing this against its own copy of the claim disagree.

        Modelled on :attr:`device_id` — the other property here that reads a
        CLAIM — for the missing case only. (:attr:`user_id` is not a
        precedent either way: it returns the already-resolved ``User`` row's
        id and reads no claim at all.)

        A recorder that must store the tenant in a UUID COLUMN takes
        :attr:`tenant_id_optional`, which parses, because there the value has
        to be a UUID or it cannot be stored.
        """
        raw = self.claims.get("tenant_id")
        if not raw:
            raise _device_credential_refusal(
                "Device token missing tenant_id claim", "tenant_id_claim_missing"
            )
        return str(raw)

    @property
    def tenant_id_optional(self) -> UUID | None:
        """The asserted tenant as a ``UUID``, or ``None`` when none is claimed.

        For a caller that STORES the tenant in a UUID column, where the value
        must parse or it cannot be recorded at all.

        Deliberately asymmetric, and the asymmetry is the point:

        * **missing** -> ``None``. Coord's ``Claims.tenant_id`` is an
          ``Option<Uuid>`` and its own routes branch on the absence rather
          than treating it as an error, so a token with no tenant is a real
          population. A recorder files it as ``tenant_source = 'unknown'``.
        * **malformed** -> **401**. A token carrying a tenant that is not a
          UUID is unusable by a UUID column, and silently downgrading it to
          ``unknown`` would file a real tenant's row in the unattributed
          bucket — the one outcome ``tenant_source`` exists to prevent. The
          two absences must not collapse onto each other.

        Note this is STRICTER than :attr:`tenant_claim`, which is what
        ``/devices/me`` returns: that route echoes whatever the token says and
        stores nothing, so a non-UUID tenant is none of its business.
        """
        raw = self.claims.get("tenant_id")
        if not raw:
            return None
        return self._parse_tenant(raw)

    def _parse_tenant(self, raw: object) -> UUID:
        try:
            return UUID(str(raw))
        except (TypeError, ValueError) as exc:
            raise _device_credential_refusal(
                "Device token tenant_id malformed", "tenant_id_claim_malformed"
            ) from exc


def _device_credential_refusal(message: str, discriminator: str) -> HTTPException:
    """A 401 for a device credential that verified but cannot be used.

    The claim set a device token must carry is minted at PAIRING, so the
    reader's next step is to pair the device again — a retry with the same
    token can only fail the same way.
    """
    return refusal_error(
        status.HTTP_401_UNAUTHORIZED,
        RefusalCode.credential_rejected,
        NextActionKind.pair_device,
        message,
        discriminator=discriminator,
        glossary_terms=[GlossaryTerm.device],
    )


def _token_rejection_refusal(exc: Exception, message: str) -> HTTPException:
    """The 401 for a device token that failed verification, with the next
    action each failure actually calls for.

    * expired → ``retry_later``: device tokens are short-lived and the
      runner re-mints them on its own, so an expired one is ordinary
      lifecycle. Re-pairing would be a heavy, wrong remedy. The sentence
      says a FRESH token is what makes the retry work, because a static
      holder (a token file, a script) retrying the same token fails forever.
    * On the dual-auth path a foreign-issuer or unverifiable bearer is most
      often an expired browser sign-in token, so
      :func:`_resolve_actor_principal` re-states those two as ``sign_in``
      (see :func:`_as_sign_in_refusal`). The ``report_defect`` arms below
      hold for the device-only dependencies.
    * not yet valid → ``set_setting`` the system clock: the token is fine,
      the clocks disagree.
    * foreign issuer → ``report_defect``: this backend and the caller trust
      different key sets, which is a deployment wiring fault, not something
      the holder of the token can fix.
    * any other verification failure → ``report_defect``. This arm is the
      residue ``describe_token_rejection`` refuses to name (a malformed token,
      an unusable key, a missing ``kid``); its own docs record that pointing
      readers at pairing state for it was wrong, so this does not either.
    """
    from app.services.coord_jwks import (
        CoordTokenExpiredError,
        CoordTokenForeignIssuerError,
        CoordTokenNotYetValidError,
    )

    target: str | None = None
    if isinstance(exc, CoordTokenForeignIssuerError):
        discriminator = "foreign_issuer"
        kind = NextActionKind.report_defect
    elif isinstance(exc, CoordTokenExpiredError):
        discriminator = "expired"
        kind = NextActionKind.retry_later
        message = f"{message.rstrip('.')}; obtain a fresh token, then retry."
    elif isinstance(exc, CoordTokenNotYetValidError):
        discriminator = "not_yet_valid"
        kind = NextActionKind.set_setting
        target = "system clock"
    else:
        discriminator = "failed_verification"
        kind = NextActionKind.report_defect
    return refusal_error(
        status.HTTP_401_UNAUTHORIZED,
        RefusalCode.credential_rejected,
        kind,
        message,
        target=target,
        discriminator=discriminator,
        glossary_terms=[GlossaryTerm.device],
    )


async def _verify_device_jwt(token: str) -> tuple[dict, User]:
    """Verify a coord-issued device JWT and resolve the owning user."""
    from sqlalchemy import select

    from app.db.session import AsyncSessionLocal
    from app.services.coord_jwks import (
        CoordJWKSUnavailableError,
        CoordTokenForeignIssuerError,
        CoordTokenInvalidError,
        coord_jwks_client,
        describe_token_rejection,
        identity_mismatch_remedy_fields,
        jwks_failure_log_fields,
    )

    try:
        claims = await coord_jwks_client.verify_token(token)
    except CoordJWKSUnavailableError as exc:
        # Same diagnosability rule as the WS handshake in devices_ws.py: the
        # 503 detail is deliberately vague, so this line must name the coord
        # URL dialled and the concrete transport exception class.
        #
        # It must also name the SETTING that produced that URL. Two settings
        # can produce it and they are not interchangeable (see
        # ``coord_device_setting_name``), so a reader handed only the URL is
        # left guessing which knob to turn — the same "right about the fault,
        # wrong about what to do next" gap the identity alarm below closed.
        # The shared field set carries it (``coord_url_setting``).
        logger.error("device_token_jwks_unavailable", **jwks_failure_log_fields(exc))
        raise refusal_error(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            RefusalCode.upstream_unavailable,
            NextActionKind.retry_later,
            "Device authentication temporarily unavailable.",
            discriminator="device_key_set_unreachable",
            glossary_terms=[GlossaryTerm.device],
        ) from exc
    except CoordTokenInvalidError as exc:
        # Same honesty rule as the WS handshake: report which failure
        # occurred. Calling a foreign-issuer rejection "expired" costs the
        # reader the one clue that would resolve it.
        logger.warning(
            "device_token_rejected",
            error=str(exc),
            failure=type(exc).__name__,
        )
        # Terminal caller, so a coord kid here is a real wiring bug — see the
        # same alarm in `devices_ws` for why it does not live in `verify_token`.
        if isinstance(exc, CoordTokenForeignIssuerError) and exc.names_a_coord_key:
            logger.warning(
                "coord_identity_mismatch",
                coord_url=exc.coord_url,
                presented_kid=exc.token_kid,
                served_kids=exc.served_kids,
                note=(
                    "caller presented a token minted by a different coord "
                    "than this backend verifies against"
                ),
                **identity_mismatch_remedy_fields(),
            )
        raise _token_rejection_refusal(exc, describe_token_rejection(exc)) from exc

    raw_user_id = claims.get("user_id")
    if not raw_user_id:
        raise _device_credential_refusal(
            "Device token missing user_id claim.", "user_id_claim_missing"
        )

    try:
        user_id = UUID(str(raw_user_id))
    except (TypeError, ValueError) as exc:
        raise _device_credential_refusal(
            "Device token user_id malformed.", "user_id_claim_malformed"
        ) from exc

    async with AsyncSessionLocal() as session:
        result = await session.execute(
            select(User).where(User.id == user_id)  # type: ignore[arg-type]
        )
        user = result.scalar_one_or_none()

    if user is None:
        raise _device_credential_refusal("User not found.", "paired_user_absent")
    if not user.is_active:
        raise refusal_error(
            status.HTTP_401_UNAUTHORIZED,
            RefusalCode.credential_rejected,
            NextActionKind.none_terminal,
            "User is not active.",
            discriminator="paired_user_inactive",
            glossary_terms=[GlossaryTerm.device],
        )

    return claims, user


async def get_authenticated_device(
    credentials: HTTPAuthorizationCredentials = Depends(_device_bearer_scheme),
) -> DeviceTokenContext:
    """FastAPI dependency — authenticate the caller as a paired device.

    Verifies the presented coord-issued device-token JWT and returns the
    decoded claims alongside the owning ``User``.
    """
    claims, user = await _verify_device_jwt(credentials.credentials)
    return DeviceTokenContext(claims=claims, user=user)


async def get_authenticated_device_user(
    credentials: HTTPAuthorizationCredentials = Depends(_device_bearer_scheme),
) -> User:
    """FastAPI dependency — authenticate the caller as a paired device and
    return the owning :class:`~app.models.user.User`."""
    _claims, user = await _verify_device_jwt(credentials.credentials)
    return user


# A non-auto-error bearer scheme so the dual-auth dependency can fall back to
# device-token verification only when the Cognito path did not resolve a user,
# without raising on a missing/cookie-only request before we have tried both.
_optional_bearer_scheme = HTTPBearer(auto_error=False)

#: Which credential arm proved the caller.
#:
#: ``"operator"`` — a Cognito user JWT (a human in a browser, or anything
#: holding a user token). ``"device"`` — a coord-issued device-token JWT (the
#: runner, and the agent doors it hosts). The two are not interchangeable
#: DOWNSTREAM of this service: coord's operator routes resolve a tenant from an
#: ``OperatorContext`` and 403 a device JWT, while its ``agent-`` twins lift the
#: tenant from a verified device JWT and reject a Cognito bearer.
ActorKind = Literal["operator", "device"]


class ActorPrincipal:
    """The acting :class:`~app.models.user.User` PLUS *which* credential arm
    authenticated them.

    The dual-auth dependencies resolve two structurally different callers to
    the same ``User`` and then throw the distinction away. That is fine while
    the only question is "whose organization scopes this write", and wrong the
    moment a handler has to make a decision that depends on the CREDENTIAL
    rather than on the person — the case that forced this type into existence
    is ``plan_library``'s coord probe, which forwards the caller's bearer
    verbatim to coord: a Cognito bearer must go to coord's operator
    (``TenantId``) doors and a coord device JWT must go to its ``agent-``
    twins, because each tier rejects the other's credential.

    Sniffing the token inside the handler would be the wrong place to answer
    that: the dependency has ALREADY decided which arm authenticated, so a
    second, weaker guess (does this look like a JWT? does it have a
    ``device_id``?) can only drift away from the first. ``kind`` is that first
    decision, carried forward.

    It carries the ``User`` and the ``kind``, and deliberately nothing else.
    An earlier draft also parked the verified device JWT's claim set here,
    plus an ``is_device`` convenience predicate; neither ever acquired a
    reader, and the claims half duplicated
    :class:`DeviceTokenContext`/:func:`get_authenticated_device`, which is the
    tested door for a handler that genuinely needs claims (``devices.py`` reads
    ``tenant_id`` through it). Two ways to reach the same claim set, one of
    them untested, is worse than one — so this type stays the *narrow* answer
    to "which arm authenticated", and a claims consumer takes the door built
    for claims.
    """

    __slots__ = ("user", "kind")

    def __init__(self, user: User, kind: ActorKind) -> None:
        self.user = user
        self.kind = kind

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"ActorPrincipal(kind={self.kind!r}, user_id={self.user.id!r})"


#: Verification failures that, on the dual-auth path, are most often a
#: browser sign-in token that expired or is otherwise unusable (its ``kid`` is
#: not in coord's key set, so it reads as foreign), not a device fault.
_DUAL_AUTH_SIGN_IN_DISCRIMINATORS = frozenset({"foreign_issuer", "failed_verification"})


def _as_sign_in_refusal(exc: RefusalHTTPException) -> RefusalHTTPException:
    """Re-state a device-verification refusal for a dual-auth caller.

    With no browser session resolved, the bearer is tried as a device token.
    A browser token that expired fails that check as foreign-issuer or
    unverifiable, and telling a signed-out browser user "this is a defect,
    report it" sends them nowhere. For those two failures the refusal becomes
    ``authentication_required`` / ``sign_in`` with a sentence that says so;
    every other refusal passes through unchanged.
    """
    refusal = exc.refusal
    if refusal.discriminator not in _DUAL_AUTH_SIGN_IN_DISCRIMINATORS:
        return exc
    return refusal_error(
        exc.status_code,
        RefusalCode.authentication_required,
        NextActionKind.sign_in,
        # The device-facing sentence ("not issued by the coord ...") is about a
        # device token; for a browser caller it would contradict the sign-in.
        # The discriminator keeps the diagnosis.
        "Your sign-in is no longer valid, or the bearer presented is not a "
        "credential this backend accepts; sign in again.",
        discriminator=refusal.discriminator,
        glossary_terms=refusal.glossary_terms,
        error_code=exc.error_code,
        headers=exc.headers,
        metadata=exc.metadata,
    )


async def _resolve_actor_principal(
    user: User | None,
    credentials: HTTPAuthorizationCredentials | None,
) -> ActorPrincipal:
    """THE dual-auth decision tree — one implementation, three dependencies.

    This is a plain coroutine, not a FastAPI dependency, precisely so the
    dependencies below can call it by hand: a ``Depends()`` default is inert
    when a dependency is invoked directly, so delegating to a *dependency*
    would silently re-run resolution instead of sharing it. Delegating to this
    takes the already-resolved inputs and cannot diverge.

    Precedence and failure modes, spelled out because both are load-bearing:

    * A resolved Cognito user WINS outright and the device path is never
      consulted — a forwarded device token cannot override the authenticated
      browser user.
    * With no Cognito user, the presented bearer is verified as a device token
      and the caller becomes the device's paired operator (its owning user).
      That is deliberately the only way a device acquires an organization
      scope: the org comes from a credential the runner owns, never from the
      request.
    * A bearer that fails device verification propagates that 401 (or the 503
      from an unreachable coord JWKS) — it never falls through to success.
    * Neither a Cognito user nor a bearer → 401. There is no anonymous path.
    """
    principal, _device_ctx = await _resolve_actor_context(user, credentials)
    return principal


async def _resolve_actor_context(
    user: User | None,
    credentials: HTTPAuthorizationCredentials | None,
) -> tuple[ActorPrincipal, DeviceTokenContext | None]:
    """The same dual-auth decision tree, ALSO handing back the device claims.

    :func:`_resolve_actor_principal` is expressed over this, so there is still
    ONE implementation of the tree and the "same precedence, same failure
    modes" property stays structural rather than a promise two copies keep.

    The second element is the verified :class:`DeviceTokenContext` on the
    device arm and ``None`` on the operator arm — ``None`` means "this caller
    is not a device", never "the claims were unavailable".

    **Why this exists rather than depending on
    :func:`get_authenticated_device` alongside a dual-auth dependency.** That
    dependency is built on ``_device_bearer_scheme = HTTPBearer(auto_error=True)``,
    so it raises BEFORE the handler runs on any request with no bearer — which
    is every browser request on a cookie. Adding it to a dual-auth route would
    401 that route's entire operator arm. It is also the only way to read the
    claims without verifying the JWT twice: a second dependency would re-run
    :func:`_verify_device_jwt`, paying a second coord-JWKS check and a second
    ``User`` select per request.

    ``ActorPrincipal`` is deliberately NOT widened to carry the claims — it
    stays the narrow "which arm authenticated" answer its own docstring
    insists on, and the claims stay in :class:`DeviceTokenContext`, the door
    built for claims.
    """
    if user is not None:
        return ActorPrincipal(user=user, kind="operator"), None

    if credentials is not None:
        try:
            claims, device_user = await _verify_device_jwt(credentials.credentials)
        except RefusalHTTPException as exc:
            raise _as_sign_in_refusal(exc) from exc
        return (
            ActorPrincipal(user=device_user, kind="device"),
            DeviceTokenContext(claims=claims, user=device_user),
        )

    raise refusal_error(
        status.HTTP_401_UNAUTHORIZED,
        RefusalCode.authentication_required,
        NextActionKind.sign_in,
        "Authentication required.",
        discriminator="no_credential",
    )


async def get_audit_actor_principal(
    user: User | None = Depends(current_active_user_optional),
    credentials: HTTPAuthorizationCredentials | None = Depends(_optional_bearer_scheme),
) -> ActorPrincipal:
    """Resolve the acting principal — the ``User`` AND the arm that proved them.

    The principal-kind-carrying variant of :func:`get_audit_actor_user`, with
    IDENTICAL precedence and failure modes (both delegate to
    :func:`_resolve_actor_principal`). Depend on this one when the handler must
    treat a runner-originated request differently from a browser one; depend on
    the plain ``User`` variant otherwise, so a route does not acquire a
    distinction it has no use for.
    """
    return await _resolve_actor_principal(user, credentials)


#: The 403 detail :func:`get_reporting_device` returns to an operator. One
#: string, so the route's docs and its tests quote the same words.
DEVICE_ONLY_REFUSAL = (
    "This route accepts only a coord device token. It records what a DEVICE "
    "measured about its own scan source, so the reporting device is taken from "
    "the token's device_id claim — an operator session carries no device "
    "identity and cannot report on a device's behalf. Read the readings with "
    "GET instead."
)


async def get_reporting_device(
    user: User | None = Depends(current_active_user_optional),
    credentials: HTTPAuthorizationCredentials | None = Depends(_optional_bearer_scheme),
) -> DeviceTokenContext:
    """Resolve a caller that MUST be a paired device, refusing an operator.

    For write routes whose subject is the device itself — the row is keyed on
    the token's ``device_id`` claim — where the dual-auth doors
    (:func:`get_audit_actor_user` and friends) are wrong twice over: they
    discard the claim set, and they would admit an operator, who has no
    device id to key on.

    Same inputs and same precedence as :func:`_resolve_actor_principal`, with
    the operator arm turned into a refusal rather than a success:

    * A resolved Cognito user → **403** :data:`DEVICE_ONLY_REFUSAL`. Checked
      FIRST, exactly as the dual-auth tree lets that arm win: a browser user
      whose request also carries a device bearer is still the operator, and a
      forwarded device token must not let them report as the device.
    * A bearer that verifies as a device token → the
      :class:`DeviceTokenContext`, with ``device_id`` read eagerly so a token
      missing the claim is a 401 here rather than inside the handler.
    * A bearer that fails device verification propagates that 401 (or the
      503 from an unreachable coord JWKS) — never a fall-through.
    * Neither → 401.

    ``_verify_device_jwt`` is looked up at call time, which is what lets the
    test suites stub coord's JWKS at ``deps._verify_device_jwt``.
    """
    if user is not None:
        raise refusal_error(
            status.HTTP_403_FORBIDDEN,
            RefusalCode.permission_denied,
            NextActionKind.fix_request,
            DEVICE_ONLY_REFUSAL,
            discriminator="device_only_route",
            glossary_terms=[GlossaryTerm.device],
        )
    if credentials is None:
        raise refusal_error(
            status.HTTP_401_UNAUTHORIZED,
            RefusalCode.authentication_required,
            NextActionKind.pair_device,
            "Device authentication required.",
            discriminator="no_device_credential",
            glossary_terms=[GlossaryTerm.device],
        )
    claims, device_user = await _verify_device_jwt(credentials.credentials)
    context = DeviceTokenContext(claims=claims, user=device_user)
    # Eager: raises the 401 for a token without a usable device_id claim.
    _ = context.device_id
    return context


#: The only ``mint_provenance`` a device principal may carry to use
#: :func:`get_paired_device`. Coord stamps it (``MintProvenance::Paired``,
#: serde ``snake_case``) on every ``JwtKeys::issue_device`` mint — pairing,
#: device self-refresh and the service-authed cold-start mint. An ALLOWLIST,
#: not a ``!= "bootstrap"`` denylist: an absent claim decodes as coord's
#: ``Unknown``, which is NOT "not bootstrap", and coord's own docs name the
#: denylist spelling as the laundering path the claim exists to close.
PAIRED_MINT_PROVENANCE = "paired"

#: The ``sub_type`` a device principal carries (coord ``SubType::Device``,
#: serde ``lowercase``). The anonymous ``POST /agents/credential`` mint names
#: the DEVICE in ``sub`` but is filed under ``agent``, and the attach/create
#: grants carry their SOURCE device in ``device_id`` — so ``device_id`` alone
#: never proves a paired device principal; this claim does.
DEVICE_SUB_TYPE = "device"


async def get_paired_device(
    credentials: HTTPAuthorizationCredentials | None = Depends(_optional_bearer_scheme),
) -> DeviceTokenContext:
    """Resolve a caller that MUST be a live, PAIRED device principal.

    Stricter than :func:`get_authenticated_device`, for routes whose effect is
    to hand the device a NEW credential (the ``dmk_`` self-mint): a token that
    merely verifies is not enough, it must be the device's own paired
    principal.

    * No bearer → **401** (not the 403 an auto-erroring ``HTTPBearer`` gives).
    * Bearer fails verification → the verifier's **401** (expired, bad
      signature, foreign issuer, missing ``user_id``) or **503** (coord JWKS
      unreachable). Expiry is checked by :func:`_verify_device_jwt` with the
      verifier's small clock-skew leeway and nothing more.
    * ``sub_type`` not ``device`` → **403** ``not_a_device_principal`` (an
      agent credential, including the anonymously-minted bootstrap one, or an
      attach/create capability grant).
    * ``mint_provenance`` not ``paired`` → **403**
      ``device_token_provenance_refused`` (``bootstrap``, ``unknown``/absent,
      or any agent-class value).
    * ``device_id`` claim missing/malformed → **401**.

    The PATH-vs-token ``device_id`` comparison is the route's job — this dep
    does not know the path.

    ``_verify_device_jwt`` is looked up at call time so test suites can stub
    it at ``deps._verify_device_jwt``.
    """
    if credentials is None:
        raise refusal_error(
            status.HTTP_401_UNAUTHORIZED,
            RefusalCode.authentication_required,
            NextActionKind.pair_device,
            "Device authentication required.",
            discriminator="no_device_credential",
            glossary_terms=[GlossaryTerm.device],
        )
    claims, device_user = await _verify_device_jwt(credentials.credentials)
    if claims.get("sub_type") != DEVICE_SUB_TYPE:
        raise refusal_error(
            status.HTTP_403_FORBIDDEN,
            RefusalCode.permission_denied,
            NextActionKind.pair_device,
            "This route accepts only a paired device token.",
            discriminator="not_a_device_principal",
            glossary_terms=[GlossaryTerm.device],
            error_code="not_a_device_principal",
        )
    if claims.get("mint_provenance") != PAIRED_MINT_PROVENANCE:
        raise refusal_error(
            status.HTTP_403_FORBIDDEN,
            RefusalCode.credential_rejected,
            NextActionKind.pair_device,
            (
                "This route accepts only a pairing-issued device token "
                "(mint_provenance=paired)."
            ),
            discriminator="device_token_provenance_refused",
            glossary_terms=[GlossaryTerm.device],
            error_code="device_token_provenance_refused",
        )
    context = DeviceTokenContext(
        claims=claims, user=device_user, token=credentials.credentials
    )
    # Eager: raises the 401 for a token without a usable device_id claim.
    _ = context.device_id
    return context


async def get_audit_actor_user_optional(
    user: User | None = Depends(current_active_user_optional),
    credentials: HTTPAuthorizationCredentials | None = Depends(_optional_bearer_scheme),
) -> User | None:
    """:func:`get_audit_actor_user`, but ``None`` instead of a 401.

    For a route that is ALREADY authenticated by some other dependency and
    wants the organization-scoped principal as an EXTRA, not as a gate. The
    motivating one is ``/operations/plans``: it is gated by ``get_tenant_id``
    (a coord-resolvable bearer) and additionally joins the org-scoped plan
    library to say whether each work unit has a document. Depending on the
    strict variant there would newly 401 any caller whose bearer coord
    resolves but this decision tree does not — narrowing a route's auth as a
    side effect of adding a signal to it.

    ``None`` is therefore "no organization-scoped principal on this request",
    and the caller must render that as UNKNOWN rather than as an empty scope.
    Scoping such a request to the shared NULL bucket would report one
    principal's corpus as another's, which is the failure the strict variant's
    401 exists to prevent — so this returns ``None`` and does not guess.

    Every 401/503 the decision tree raises is folded into that ``None``: a
    bearer that fails device verification is not a principal, and neither is
    an unreachable coord JWKS. Both are honestly "we do not know who this is",
    and neither is a reason to fail a route this dependency does not gate.

    A Cognito bearer whose signing keys could not be read never gets that far:
    ``current_active_user_optional`` fails the request with a retryable 503.
    """
    try:
        principal = await _resolve_actor_principal(user, credentials)
    except HTTPException:
        return None
    return principal.user


async def get_audit_actor_user_id(
    user: User | None = Depends(current_active_user_optional),
    credentials: HTTPAuthorizationCredentials | None = Depends(_optional_bearer_scheme),
) -> UUID:
    """Resolve the acting user id from EITHER a Cognito user JWT OR a
    coord-issued device-token JWT.

    Used by endpoints the relay calls with whichever bearer it holds:

    * A Cognito user JWT — resolved by fastapi-users (cookie or bearer);
      the row is attributed to that user.
    * A coord device-token JWT — not a Cognito token, so the optional
      Cognito dependency yields ``None``; we then verify the presented
      bearer as a device token and attribute the row to the paired
      operator (the device's owning user).

    Returns the owning user's id. Raises 401 if neither path authenticates.
    See :func:`_resolve_actor_principal` for the decision tree all three
    dual-auth dependencies share.
    """
    principal = await _resolve_actor_principal(user, credentials)
    return principal.user.id


async def get_audit_actor_user(
    user: User | None = Depends(current_active_user_optional),
    credentials: HTTPAuthorizationCredentials | None = Depends(_optional_bearer_scheme),
) -> User:
    """Resolve the acting :class:`~app.models.user.User` from EITHER a Cognito
    user JWT OR a coord-issued device-token JWT.

    The ``User``-returning sibling of :func:`get_audit_actor_user_id`, with an
    identical decision tree — same precedence, same failure modes. It exists
    because some dual-auth endpoints need more than the id: notably the plan &
    prompt library, whose routes derive the artifact's ``organization_id`` from
    the principal's personal organization and stamp an author from the
    principal's email. Returning only the id there would force each handler to
    re-load the row the dependency already had in hand.

    The decision tree itself lives in :func:`_resolve_actor_principal` — one
    implementation shared by all three dual-auth dependencies, so "same
    precedence, same failure modes" is structural rather than a promise three
    copies have to keep. (It is a plain coroutine, not a dependency: sharing a
    *dependency* by calling it by hand would leave its ``Depends()`` defaults
    inert and re-run the resolution instead.)
    """
    principal = await _resolve_actor_principal(user, credentials)
    return principal.user


async def get_audit_actor_context(
    user: User | None = Depends(current_active_user_optional),
    credentials: HTTPAuthorizationCredentials | None = Depends(_optional_bearer_scheme),
) -> tuple[ActorPrincipal, DeviceTokenContext | None]:
    """Resolve the acting principal AND, on the device arm, its verified claims.

    The claims-carrying variant of :func:`get_audit_actor_principal`, with
    IDENTICAL precedence and failure modes — both delegate to
    :func:`_resolve_actor_context`.

    For a dual-auth route that must record something the CREDENTIAL asserts
    rather than something the person owns: the plan library records the coord
    tenant its writer's device JWT declares, which is a different question
    from ``organization_id`` (the person's personal organization, which
    continues to be derived exactly as before and governs access).

    The second element is ``None`` for an operator, which is the honest answer
    — a browser session asserts no device tenant — and NOT a degraded read.
    """
    return await _resolve_actor_context(user, credentials)
