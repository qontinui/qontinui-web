import functools
import hashlib
import inspect
import ipaddress
import logging
import math
import time
from typing import Any

import structlog
from fastapi import Request, Response
from fastapi.responses import JSONResponse
from fastapi.security.utils import get_authorization_scheme_param
from slowapi import Limiter
from slowapi.errors import RateLimitExceeded
from slowapi.util import get_remote_address
from starlette.requests import HTTPConnection

from app.core.config import Settings, settings
from app.middleware.frontend_proxy import vouched_client_address

logger = structlog.get_logger(__name__)

#: slowapi's own refusal line (``Limiter.__evaluate_limits``). It names the
#: bucket KEY (a bearer digest or an address) and the concrete path.
_SLOWAPI_REFUSAL_MSG = "ratelimit %s (%s) exceeded at endpoint: %s"


class _DropSlowapiRefusalLine(logging.Filter):
    """Drops slowapi's per-refusal line and nothing else.

    ``rate_limit_exceeded_handler`` logs every refusal without the key or the
    path (``rate_limit_refused``), so slowapi's line only leaks them. Its
    other records — storage unreachable / recovered, a skipped limit — pass.
    Matched on the unformatted ``record.msg``, which carries no caller data.
    """

    def filter(self, record: logging.LogRecord) -> bool:
        return record.msg != _SLOWAPI_REFUSAL_MSG


_slowapi_logger = logging.getLogger("slowapi")
if not any(isinstance(f, _DropSlowapiRefusalLine) for f in _slowapi_logger.filters):
    _slowapi_logger.addFilter(_DropSlowapiRefusalLine())

# Determine storage backend based on configuration
# Use Redis if enabled for scalable, persistent rate limiting across instances
# Fall back to memory storage for development/testing when Redis is disabled
if settings.REDIS_ENABLED:
    # REDIS_URL is canonical and takes precedence over REDIS_HOST/PORT/DB
    # (mirrors RedisConfig + the ARQ pool). It carries scheme/TLS/auth, so
    # the limiter works against managed Redis (Upstash/ElastiCache) that
    # requires rediss:// + an AuthToken; localhost:6379 is the dev fallback.
    storage_uri = settings.REDIS_URL or (
        f"redis://{settings.REDIS_HOST}:{settings.REDIS_PORT}/{settings.REDIS_DB}"
    )
else:
    storage_uri = "memory://"


@functools.lru_cache(maxsize=8)
def _trusted_proxy_networks(
    cidrs: str,
) -> tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...]:
    """``settings.RATE_LIMIT_TRUSTED_PROXY_CIDRS`` parsed (validated at
    startup by the setting itself), cached per configured value."""
    return tuple(ipaddress.ip_network(c) for c in cidrs.split(",") if c)


def trusted_proxy_ranges_message(config: Settings) -> str:
    """The startup line naming the effective trusted proxy ranges and where
    they came from (a per-ENVIRONMENT default, or an explicit setting)."""
    cidrs = config.RATE_LIMIT_TRUSTED_PROXY_CIDRS or ""
    source = (
        f"default for ENVIRONMENT={config.ENVIRONMENT}"
        if config.rate_limit_trusted_proxy_cidrs_is_default
        else "explicit RATE_LIMIT_TRUSTED_PROXY_CIDRS"
    )
    return f"rate limit: trusted proxy ranges {cidrs or '(none)'} ({source})"


@functools.cache
def log_trusted_proxy_ranges() -> None:
    """Log :func:`trusted_proxy_ranges_message` once, at INFO, so a deployment
    can read which peers' X-Forwarded-For it trusts. ``app.main`` calls it
    right after ``configure_logging``; called at import it would fire while
    the root logger is still at WARNING and be dropped."""
    logger.info(trusted_proxy_ranges_message(settings))


def _ip(address: str | None) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    """``address`` as an IP (an IPv4-mapped IPv6 address unwrapped to IPv4),
    or ``None`` when it does not parse — a hostname, ``"testclient"``, empty."""
    try:
        ip = ipaddress.ip_address(address or "")
    except ValueError:
        return None
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        return ip.ipv4_mapped
    return ip


def _is_trusted_proxy(address: str | None) -> bool:
    ip = _ip(address)
    if ip is None:
        return False
    return any(
        ip in net
        for net in _trusted_proxy_networks(
            settings.RATE_LIMIT_TRUSTED_PROXY_CIDRS or ""
        )
    )


def peer_ip(connection: HTTPConnection) -> str:
    """The address a rate limit keys on, for an HTTP request or a WebSocket:
    :func:`peer_address`, with an IPv6 address widened to its /64.

    When the socket peer (``client.host``) is inside
    ``settings.RATE_LIMIT_TRUSTED_PROXY_CIDRS`` — the ALB, reaching the tasks
    from inside the VPC; the default depends on ENVIRONMENT, see the setting
    in ``app.core.config`` — it is a proxy, and the caller is the RIGHTMOST
    ``X-Forwarded-For`` entry: the one that proxy appended, which a client
    cannot forge (:func:`app.middleware.logging_middleware.peer_ip_from`).
    Every header line is read, so a client-sent line ahead of the proxy's
    changes nothing. From any other socket peer (self-hosted, a directly
    exposed task) the socket peer IS the caller and its ``X-Forwarded-For``
    is its own choice, so the header is ignored. ``"unknown"`` when there is
    neither.

    This is application-level proxy trust, independent of uvicorn's
    ``FORWARDED_ALLOW_IPS`` (which decides whether uvicorn rewrites
    ``client.host`` at all, and is not set in production today).

    Keying on the LEFTMOST entry would let a caller pick a fresh bucket per
    request, and keying on ``client.host`` behind the ALB would put every
    caller reaching one ALB node into one bucket. The WebSocket
    connection-rate limits (``app.websockets.base``, ``automation_ws``) key on
    this too.
    """
    address = peer_address(connection)
    ip = _ip(address)
    if isinstance(ip, ipaddress.IPv6Address):
        # A single host commonly holds a whole /64, so keying on the /128
        # would let it rotate into a fresh bucket per request.
        return str(ipaddress.ip_network(f"{ip}/64", strict=False))
    return str(ip) if ip is not None else address


def peer_address(connection: HTTPConnection) -> str:
    """The caller's own address, as :func:`peer_ip` derives it but before it
    is widened to a bucket (an IPv6 /64). ``"unknown"`` when there is none.

    A visitor address the frontend proxy signed wins: the connection's own is
    then the frontend host's (``app.middleware.frontend_proxy``)."""
    from app.middleware.logging_middleware import peer_ip_from

    vouched = vouched_client_address(connection)
    if vouched is not None:
        return vouched

    client = getattr(connection, "client", None)
    host = getattr(client, "host", None) if client else None
    if not _is_trusted_proxy(host):
        return host or "unknown"
    forwarded = ",".join(connection.headers.getlist("x-forwarded-for")) or None
    entry = peer_ip_from(forwarded, host)
    # A trusted hop that relays a client's header instead of appending to it
    # would otherwise hand the client a key of its choosing, IP or not: an
    # entry that is not an address falls back to the proxy itself.
    if _ip(entry) is None:
        # Visible, so a hop sending `addr:port` or `[v6]` (every caller then
        # shares the hop's bucket) is diagnosable. Never logs the entry.
        logger.warning("rate_limit_forwarded_entry_not_an_address", proxy=host)
        return host or "unknown"
    return entry or "unknown"


def _peer_key(request: Request) -> str:
    """``peer:<address>`` for :func:`peer_ip`."""
    return f"peer:{peer_ip(request)}"


def _presented_token(request: Request) -> str | None:
    """The token authentication will USE for this request, or ``None``.

    Mirrors ``CookieOrBearerScheme.__call__`` (``app/auth/config.py``), the
    scheme every fastapi-users dependency (``current_active_user``,
    ``current_superuser`` and everything built on them) extracts its token
    with: the ``access_token`` cookie FIRST, then an ``Authorization: Bearer``
    header parsed exactly as ``OAuth2PasswordBearer`` parses it. Keying on the
    header alone would let a cookie-authenticated caller send a fresh junk
    bearer per request — auth ignores it, the limiter would not — and buy a
    fresh bucket each time. The cookie name is read off the live transport so
    the two cannot drift; ``test_rate_limit_key_functions`` pins the rest of
    the agreement against the scheme itself.
    """
    from app.auth.config import cookie_or_bearer_transport

    cookie = request.cookies.get(cookie_or_bearer_transport.scheme.cookie_name)
    if cookie:
        return cookie
    return _header_bearer_token(request)


def _header_bearer_token(request: Request) -> str | None:
    """The ``Authorization: Bearer`` token, parsed exactly as
    ``OAuth2PasswordBearer`` and ``HTTPBearer`` parse it, or ``None``."""
    scheme, param = get_authorization_scheme_param(request.headers.get("authorization"))
    if scheme.lower() == "bearer" and param:
        return param
    return None


def _bearer_key(request: Request) -> str | None:
    """``bearer:<digest>`` of the token auth uses (see :func:`_presented_token`;
    a cookie-carried token is the same Cognito bearer), else ``None``.

    The token is HASHED, never decoded: this must not become a second,
    unverified token parser, and the digest keeps a bearer out of log lines
    and Redis keys.

    What the limit bounds: each ACCESS TOKEN, not each user. An authenticated
    caller who deliberately mints fresh Cognito access tokens (a new login or
    a refresh-token exchange) gets a fresh bucket per token. A per-user
    (``sub``) ceiling would bound that, but it would also re-merge an agent's
    own login with the operator's into one bucket — the collapse plan
    ``2026-11-23-an-exec-mode-pass-draws-an-unattributed-load-time-429`` D2
    rejects — so the key is the token digest by design. In normal use tokens
    rotate roughly hourly, far longer than any per-minute window keyed off
    them.
    """
    return _digest_key(_presented_token(request))


def _digest_key(token: str | None) -> str | None:
    """``bearer:<sha256[:32]>`` of ``token``, else ``None``."""
    if token:
        return "bearer:" + hashlib.sha256(token.encode("utf-8")).hexdigest()[:32]
    return None


def get_user_identifier(request: Request) -> str:
    """Per-CALLER bucket for every route authenticated by fastapi-users:
    ``user_limiter``'s default key, and the explicit key of the operations
    admin routes (exported there as ``get_authorization_identifier``).

    Returns ``bearer:<digest>`` of the token authentication uses (the
    ``access_token`` cookie, else the ``Authorization`` bearer — see
    :func:`_presented_token`; on keying the token rather than the user, see
    :func:`_bearer_key`), and ``peer:<rightmost X-Forwarded-For>`` (see
    :func:`peer_ip`) for a request carrying neither. Behind the frontend proxy and the edge every
    request arrives from a handful of source IPs, so an IP-keyed limit would
    collapse every caller into one bucket.

    It deliberately does NOT read ``request.state.user``: nothing in the app
    sets it, and slowapi calls a key function inside the endpoint wrapper with
    only the raw request in hand. Reading it was why this used to return
    ``ip:{client.host}`` for every request — one bucket per ALB node, shared
    by every user, agent browser and runner.

    A route authenticated by an ``HTTPBearer`` device token must use
    :func:`get_device_bearer_identifier` instead, and a route with OPTIONAL
    auth must key on the peer; ``test_rate_limit_key_functions`` walks every
    limited route and enforces both.

    **Do not rename the ``request`` parameter.** slowapi decides whether to
    call a key function with the request or with no arguments by looking for
    a parameter literally named ``"request"``
    (``Limiter.__evaluate_limits`` -> ``inspect.signature(lim.key_func)``).
    Renaming it would silently switch slowapi to calling this with zero args
    and raise inside the limiter rather than here.
    """
    return _bearer_key(request) or _peer_key(request)


#: The name the operations admin routes import. One function, two names: the
#: routes it keys authenticate through the same fastapi-users scheme.
get_authorization_identifier = get_user_identifier


#: The ``request.state`` attribute :func:`get_signed_in_user_identifier` reads.
RATE_LIMIT_USER_STATE = "rate_limit_user_id"


def get_signed_in_user_identifier(request: Request) -> str:
    """Per-USER bucket, however many tokens the user signs in with.

    For a route whose limit bounds what one person can do to others, such as
    sending email, where :func:`get_user_identifier`'s bucket per token would
    give each new login another allowance. A key function sees only the raw
    request, so the route's auth dependency must put the authenticated user's
    id in ``request.state`` under :data:`RATE_LIMIT_USER_STATE`. Without it the
    key is :func:`get_user_identifier`'s.

    **Do not rename the ``request`` parameter** (see
    :func:`get_user_identifier`).
    """
    user_id = getattr(request.state, RATE_LIMIT_USER_STATE, None)
    return f"user:{user_id}" if user_id else get_user_identifier(request)


def get_device_bearer_identifier(request: Request) -> str:
    """Per-DEVICE bucket for routes authenticated by an ``HTTPBearer`` device
    token (``app.api.deps.get_authenticated_device`` and its siblings).

    ``bearer:<digest>`` of the ``Authorization`` bearer ONLY, else the peer.
    Such a route never reads the ``access_token`` cookie, so keying on it (as
    :func:`get_user_identifier` does, cookie first) would let a device send a
    fresh junk cookie per request and get a fresh bucket each time. Name it as
    an explicit ``key_func=`` on every such route;
    ``test_rate_limit_key_functions`` walks every limited route and fails on a
    key that does not follow the route's own credential.

    **Do not rename the ``request`` parameter** (see
    :func:`get_user_identifier`).
    """
    return _digest_key(_header_bearer_token(request)) or _peer_key(request)


def get_peer_ip_identifier(request: Request) -> str:
    """Per-PEER bucket for unauthenticated public reads (see :func:`_peer_key`).

    **Do not rename the ``request`` parameter** (see
    :func:`get_user_identifier`).
    """
    return _peer_key(request)


#: The client-telemetry ingest's one bucket (see
#: :func:`get_client_telemetry_global_identifier`).
CLIENT_TELEMETRY_GLOBAL_KEY = "global:client-telemetry"


def get_client_telemetry_global_identifier(request: Request) -> str:
    """ONE bucket for every caller of ``POST /api/v1/client-telemetry/events``.

    The ingest is public and same-origin: every visitor reaches it through the
    frontend host's rewrite, from a handful of egress addresses, so a per-peer
    bucket would make one busy visitor everyone's limit (plan
    ``2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry``,
    D9). The key is a constant, ``global:client-telemetry``: it names no
    caller, so the ingest keeps no address even in the limiter's storage.

    **Do not rename the ``request`` parameter** (see
    :func:`get_user_identifier`); it is unused.
    """
    del request
    return CLIENT_TELEMETRY_GLOBAL_KEY


# The app-wide limiter (``app.state.limiter``), keyed per peer.
limiter = Limiter(
    key_func=get_peer_ip_identifier,
    default_limits=["200 per day", "50 per hour"],
    storage_uri=storage_uri,
    headers_enabled=True,
)

# Per-caller limiter: keyed on the bearer digest, else the peer (see
# ``get_user_identifier``). It does not key on the user id, so two logins of
# one user are two buckets, unless a route names ``get_signed_in_user_identifier``.
# Note: headers_enabled=False because slowapi has issues injecting headers
# when endpoints return non-Response objects (e.g., Pydantic models/lists)
user_limiter = Limiter(
    key_func=get_user_identifier,
    default_limits=["1000 per hour", "100 per minute"],
    storage_uri=storage_uri,
    headers_enabled=False,
)


#: What a rate-limit key's prefix says it is keyed on. Every key function in
#: this module prefixes its key (``bearer:<digest>``, ``peer:<addr>``,
#: ``user:<id>``, ``refresh-user:<sub>``, ``ip:<addr>``, and the constant
#: ``global:client-telemetry`` of a bucket every caller shares). No limiter here uses
#: slowapi's own ``get_remote_address`` any more, but a decorator may still pass
#: it as ``key_func``; it answers a bare address and is classified ``ip`` below.
_KEY_KIND_BY_PREFIX: tuple[tuple[str, str], ...] = (
    ("bearer:", "bearer"),
    ("peer:", "peer"),
    ("user:", "user"),
    ("refresh-user:", "user"),
    ("ip:", "ip"),
    ("global:", "global"),
)


def _refusal_key_kind(request: Request, key_func: Any) -> str:
    """``user`` | ``bearer`` | ``peer`` | ``ip`` | ``global`` — what the
    refusing bucket is keyed on, ``global`` being one bucket every caller
    shares — or ``unknown`` when that cannot be said.

    Derived from the limit's own key function, by re-deriving the key it
    computed for this request and reading the key's KIND off its prefix. The
    function's name is not enough: ``get_user_identifier`` keys on the bearer
    digest when a token is presented and on the peer address otherwise, so its
    kind is per request. The key itself never leaves this function — it is a
    bearer digest, an address or a user id.
    """
    if key_func is get_remote_address:
        return "ip"
    try:
        # slowapi's own dispatch: the request only to a function that declares
        # a parameter named ``request``, else no arguments.
        if "request" in inspect.signature(key_func).parameters:
            key = str(key_func(request))
        else:
            key = str(key_func())
    except Exception:
        return "unknown"
    for prefix, kind in _KEY_KIND_BY_PREFIX:
        if key.startswith(prefix):
            return kind
    return "unknown"


def _refusal_lane(request: Request, limit: Any) -> str:
    """``<limiter>:<scope or route template>``.

    ``<limiter>`` is the name of the module limiter that registered the limit
    (``_module_limiters``), ``unknown`` when none did. Then the limit's scope
    when it has one, else the ROUTE TEMPLATE (``/api/v1/users/me``,
    ``/items/{item_id}``) — never the concrete path, which can carry an id —
    and ``unknown`` when neither is readable.
    """
    holder = _limiter_holding(limit) if limit is not None else None
    return f"{holder[0] if holder is not None else 'unknown'}:{_scope_or_template(request, limit)}"


#: Every kind a refusal's ``X-RateLimit-Key-Kind`` may name: the slowapi
#: key prefixes (``_KEY_KIND_BY_PREFIX``), plus ``tenant`` (a tenant-wide
#: quota) and ``upstream`` (a service behind this backend refused us), and
#: ``unknown`` when it cannot be said.
REFUSAL_KEY_KINDS = frozenset(
    {"user", "bearer", "peer", "ip", "global", "tenant", "upstream", "unknown"}
)


def refusal_headers(
    lane: str, key_kind: str, *, retry_after: str | None = None
) -> dict[str, str]:
    """The headers every 429 this backend answers carries.

    ``X-RateLimit-Lane`` names the limiter and its scope
    (``<limiter>:<scope or route template>``) and ``X-RateLimit-Key-Kind``
    what its bucket is keyed on — never a key, a token, an address or an id.
    ``Retry-After`` only when the refusing side knows it. Every 429 emitted in
    ``app`` passes ``headers=refusal_headers(...)``
    (``test_every_429_emitted_in_app_carries_the_refusal_headers``).
    """
    if key_kind not in REFUSAL_KEY_KINDS:
        raise ValueError(f"unknown refusal key kind {key_kind!r}")
    headers = {"X-RateLimit-Lane": lane, "X-RateLimit-Key-Kind": key_kind}
    if retry_after is not None:
        headers["Retry-After"] = retry_after
    return headers


def route_template(request: Request) -> str:
    """The matched route's TEMPLATE (``/items/{item_id}``), never the concrete
    path, which can carry an id. ``unknown`` when no route matched."""
    template = getattr(request.scope.get("route"), "path", None)
    return template if isinstance(template, str) and template else "unknown"


def _scope_or_template(request: Request, limit: Any) -> str:
    try:
        scope = limit.scope
    except Exception:
        # slowapi evaluates a callable scope against a global it never
        # defines; no limit here declares one, and a refusal must still answer.
        scope = ""
    if isinstance(scope, str) and scope:
        return scope
    return route_template(request)


#: The lane name of each module limiter, by the variable that holds it. A
#: ``Limiter`` assigned in this module without an entry here is reported by
#: ``_module_limiters`` under its variable name, and
#: ``test_every_limiter_in_the_module_is_enumerated_and_named`` fails on it.
_LIMITER_NAMES: dict[str, str] = {
    "limiter": "default",
    "user_limiter": "user",
    "auth_limiter": "auth",
    "api_limiter": "api",
    "refresh_limiter": "refresh",
}


def _module_limiters() -> list[tuple[str, str, Limiter]]:
    """``(variable, lane name, limiter)`` for every ``Limiter`` this module
    holds, read from the module's own namespace rather than a hand list."""
    return [
        (variable, _LIMITER_NAMES.get(variable, variable), value)
        for variable, value in list(globals().items())
        if isinstance(value, Limiter)
    ]


def _group_yields(group: Any, limit: Any) -> bool:
    """Whether a ``LimitGroup`` (a dynamic, callable limit) built ``limit``:
    slowapi makes a fresh ``Limit`` from the group per request, so identity
    cannot match it; the fields the group copies into each ``Limit`` can."""
    return (
        group.key_function is limit.key_func
        and getattr(group, "_LimitGroup__scope", None)
        == getattr(limit, "_Limit__scope", None)
        and group.per_method == limit.per_method
        and group.methods == limit.methods
        and group.cost == limit.cost
    )


def _limiter_holding(limit: Any) -> tuple[str, Limiter] | None:
    """``(lane name, limiter)`` of the module limiter that registered
    ``limit`` — slowapi's exception names the limit, not the limiter whose
    storage counted it. Static limits match by identity, dynamic ones by
    ``_group_yields``."""
    for _variable, name, candidate in _module_limiters():
        for registered in candidate._route_limits.values():
            if any(entry is limit for entry in registered):
                return name, candidate
        for groups in candidate._dynamic_route_limits.values():
            if any(_group_yields(group, limit) for group in groups):
                return name, candidate
    return None


def _refusal_retry_after(request: Request, limit: Any) -> str:
    """Seconds until the refusing bucket admits again.

    Read from the limiter's own storage when it can say: slowapi leaves the
    refused bucket's identifiers on ``request.state.view_rate_limit``, and
    ``get_window_stats`` answers that bucket's reset time. Otherwise the
    window's length (``3600`` for ``N per hour``) — the longest a caller can
    have to wait. ``60`` only when the limit cannot say either. A storage
    error never fails the refusal; it only falls back.
    """
    try:
        window = int(limit.limit.get_expiry())
    except Exception:
        return "60"
    if window <= 0:
        return "60"
    try:
        holder = _limiter_holding(limit)
        item, identifiers = request.state.view_rate_limit
        if holder is not None:
            stats = holder[1].limiter.get_window_stats(item, *identifiers)
            until_reset = math.ceil(stats.reset_time - time.time())
            if 0 < until_reset <= window:
                return str(until_reset)
    except Exception:
        pass
    return str(window)


def _log_refusal(**fields: str) -> None:
    """Log one ``rate_limit_refused`` line carrying ONLY ``fields``.

    The app's logging chain merges structlog's context into every line, and
    ``RequestIDMiddleware`` binds the caller's ``client_host`` and the concrete
    ``path`` (which can carry an id) there. This line names a lane and a bucket
    kind, never a caller, so the context is set aside for this one call and
    restored after it — the request's later lines keep their correlation.
    ``request_id`` alone is kept: it identifies the request, not the caller,
    and joins this line to the request's own started/completed lines.

    The bucket kind is logged as ``bucket_kind``: the log sanitizer redacts
    every field whose name contains ``key``.
    """
    saved = structlog.contextvars.get_contextvars()
    structlog.contextvars.clear_contextvars()
    if "request_id" in saved:
        structlog.contextvars.bind_contextvars(request_id=saved["request_id"])
    try:
        logger.warning("rate_limit_refused", **fields)
    finally:
        structlog.contextvars.bind_contextvars(**saved)


async def rate_limit_exceeded_handler(
    request: Request, exc: RateLimitExceeded
) -> Response:
    """Answer a refusal with the lane it was refused on.

    Every 429 carries ``X-RateLimit-Lane`` (which limiter and which limit
    refused, ``_refusal_lane``) and ``X-RateLimit-Key-Kind`` (what its bucket
    is keyed on), and logs one ``rate_limit_refused`` line with those fields,
    plus the request id, and nothing else (``_log_refusal``) — never the key,
    the token, the address, the user id or the concrete path.
    ``Retry-After`` is the seconds until the refused bucket's window resets,
    else the window's length (``_refusal_retry_after``). Plan
    ``2026-11-23-an-exec-mode-pass-draws-an-unattributed-load-time-429``,
    Phase 2: a refusal that named nothing could not be attributed.
    """
    limit = exc.limit
    lane = _refusal_lane(request, limit)
    key_kind = (
        _refusal_key_kind(request, limit.key_func) if limit is not None else "unknown"
    )
    retry_after = _refusal_retry_after(request, limit)
    _log_refusal(
        lane=lane,
        bucket_kind=key_kind,
        limit=str(limit.limit) if limit is not None else "unknown",
        method=request.method,
        retry_after=retry_after,
    )
    return JSONResponse(
        content={
            "error": "RATE_LIMIT_EXCEEDED",
            "message": f"Rate limit exceeded: {exc.detail}",
            "lane": lane,
            "key_kind": key_kind,
            "timestamp": time.time(),
        },
        status_code=429,
        headers=refusal_headers(lane, key_kind, retry_after=retry_after),
    )


# Specific limits for different operations
# When rate limiting is disabled, use a no-op limiter approach
_auth_limits = (
    ["5 per minute", "20 per hour"]
    if settings.RATE_LIMIT_ENABLED
    else ["100000 per second"]  # Effectively unlimited
)
_api_limits = (
    ["100 per minute", "1000 per hour"]
    if settings.RATE_LIMIT_ENABLED
    else ["100000 per second"]  # Effectively unlimited
)

auth_limiter = Limiter(
    key_func=get_peer_ip_identifier,
    default_limits=_auth_limits,  # type: ignore[arg-type]
    storage_uri=storage_uri,
    enabled=settings.RATE_LIMIT_ENABLED,
)

api_limiter = Limiter(
    key_func=get_peer_ip_identifier,
    default_limits=_api_limits,  # type: ignore[arg-type]
    storage_uri=storage_uri,
    enabled=settings.RATE_LIMIT_ENABLED,
)


def _get_refresh_token_subject(request: Request) -> str:
    """Extract user subject from the refresh token cookie for per-user rate
    limiting.

    All traffic the frontend proxies arrives from the frontend host, so pure
    IP-based rate limiting collapses every user into one bucket.  When the
    refresh token is in an HttpOnly cookie (web dashboard), we can decode the
    ``sub`` claim synchronously and give each user their own bucket.

    Mobile clients send the token in the POST body instead.  The body isn't
    available synchronously in slowapi's key function, so we fall back to the
    peer (see :func:`_peer_key`). The endpoint limit is set high enough
    (60/min) that shared-peer mobile traffic still has headroom.
    """
    try:
        token = request.cookies.get("refresh_token")
        if token:
            import jwt

            payload = jwt.decode(
                token,
                settings.SECRET_KEY,
                algorithms=[settings.ALGORITHM],
            )
            sub = payload.get("sub")
            if sub:
                return f"refresh-user:{sub}"
    except Exception:
        pass
    return _peer_key(request)


refresh_limiter = Limiter(
    key_func=_get_refresh_token_subject,
    default_limits=_auth_limits,  # type: ignore[arg-type]
    storage_uri=storage_uri,
    enabled=settings.RATE_LIMIT_ENABLED,
)


# Loopback callers are treated as "the dev fleet" — exempt from auth rate
# limits in development. The primary runner, every spawned test runner, and the
# supervisor all phone home over 127.0.0.1 on a dev box, so without an
# exemption they share a single 5/min bucket and concurrent test spawns
# starve each other (and the primary). Production traffic is unaffected:
# this only fires when ENVIRONMENT == "development".


def _is_loopback(address: str | None) -> bool:
    """True for a loopback IP, including an IPv4-mapped IPv6 one
    (``::ffff:127.0.0.1``) and all of ``127.0.0.0/8``. Anything that does not
    parse as an IP (``None``, ``"unknown"``, a hostname) is not loopback."""
    ip = _ip(address)
    return ip is not None and ip.is_loopback


def _is_loopback_dev(request: Request) -> bool:
    """True for a development request whose socket peer AND derived peer (the
    rightmost ``X-Forwarded-For``, the derivation the rate-limit keys use —
    :func:`peer_address`, unwidened) are both loopback. Either alone is not the dev fleet:
    a loopback socket peer may be a local proxy forwarding a remote caller,
    and a loopback ``X-Forwarded-For`` entry may come from a remote peer."""
    if settings.ENVIRONMENT != "development":
        return False
    client = getattr(request, "client", None)
    host = getattr(client, "host", None) if client else None
    return _is_loopback(host) and _is_loopback(peer_address(request))


def auth_rate_limit(limit_string: str):
    """
    Conditional rate limit decorator for auth endpoints.
    When RATE_LIMIT_ENABLED is False, returns a no-op decorator.
    In development, loopback callers bypass the limiter entirely so a fleet
    of dev runners on the same machine doesn't share a single bucket.
    """
    if not settings.RATE_LIMIT_ENABLED:
        # Return a no-op decorator
        def no_op_decorator(func):
            return func

        return no_op_decorator

    base_decorator = auth_limiter.limit(limit_string)

    def conditional_decorator(func):
        limited = base_decorator(func)

        @functools.wraps(limited)
        async def wrapper(*args, **kwargs):
            request = kwargs.get("request")
            if request is None:
                for arg in args:
                    if isinstance(arg, Request):
                        request = arg
                        break
            if request is not None and _is_loopback_dev(request):
                return await func(*args, **kwargs)
            return await limited(*args, **kwargs)

        return wrapper

    return conditional_decorator


def refresh_rate_limit(limit_string: str):
    """Rate limit keyed on the refresh token's user subject, not client IP.

    Behind the frontend proxy and the edge, all traffic shares a handful of source IPs so IP-based
    limits collapse every user into one bucket.  This decorator extracts the
    ``sub`` claim from the refresh token and gives each user their own bucket.
    """
    if not settings.RATE_LIMIT_ENABLED:

        def no_op_decorator(func):
            return func

        return no_op_decorator

    base_decorator = refresh_limiter.limit(limit_string)

    def conditional_decorator(func):
        limited = base_decorator(func)

        @functools.wraps(limited)
        async def wrapper(*args, **kwargs):
            request = kwargs.get("request")
            if request is None:
                for arg in args:
                    if isinstance(arg, Request):
                        request = arg
                        break
            if request is not None and _is_loopback_dev(request):
                return await func(*args, **kwargs)
            return await limited(*args, **kwargs)

        return wrapper

    return conditional_decorator
