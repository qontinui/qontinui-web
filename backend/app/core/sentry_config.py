"""
Sentry Configuration

Integrates Sentry for error tracking and performance monitoring.
Free tier: 5,000 events/month

Features:
- Automatic error tracking with stack traces
- Performance monitoring (10% sample rate)
- User context tracking
- Release tracking
- Breadcrumbs for debugging
"""

import json
import logging
import os
import re
from typing import TYPE_CHECKING, Any, Literal
from urllib.parse import unquote_plus

import structlog

from app.core.log_sanitizer import (
    REDACTED_VALUE,
    UNLOGGED_CALLER_PATHS,
    unlogged_caller_path,
)

if TYPE_CHECKING:
    from sentry_sdk.types import Event, Hint

logger = structlog.get_logger(__name__)


def configure_sentry(
    dsn: str | None = None,
    environment: str = "development",
    release: str | None = None,
    traces_sample_rate: float = 0.1,
    profiles_sample_rate: float = 0.1,
) -> None:
    """
    Configure Sentry for error tracking and APM

    Args:
        dsn: Sentry DSN (Data Source Name)
        environment: Environment name (development, staging, production)
        release: Release version (e.g., "qontinui-web@1.0.0")
        traces_sample_rate: % of transactions to trace (0.1 = 10%)
        profiles_sample_rate: % of transactions to profile (0.1 = 10%)
    """
    # Skip Sentry in tests
    if os.getenv("TESTING") == "1":
        logger.info("sentry_disabled", reason="testing mode")
        return

    # Skip if no DSN provided
    if not dsn:
        logger.warning(
            "sentry_not_configured",
            reason="SENTRY_DSN not set",
            message="Set SENTRY_DSN environment variable to enable error tracking",
        )
        return

    try:
        import sentry_sdk
        from sentry_sdk.integrations.asyncio import AsyncioIntegration
        from sentry_sdk.integrations.fastapi import FastApiIntegration
        from sentry_sdk.integrations.logging import LoggingIntegration
        from sentry_sdk.integrations.sqlalchemy import SqlalchemyIntegration

        # Note: Event and Hint types imported for type hints in filter functions when needed
        # Logging integration (capture ERROR and CRITICAL logs)
        logging_integration = LoggingIntegration(
            level=None,  # Don't capture logs as breadcrumbs
            event_level=logging.ERROR,  # Capture ERROR and CRITICAL as events
        )

        sentry_sdk.init(
            dsn=dsn,
            environment=environment,
            release=release,
            # Integrations
            integrations=[
                FastApiIntegration(transaction_style="endpoint"),
                SqlalchemyIntegration(),
                AsyncioIntegration(),
                logging_integration,
            ],
            # Performance monitoring
            traces_sample_rate=traces_sample_rate,
            profiles_sample_rate=profiles_sample_rate,
            # Privacy
            send_default_pii=False,  # Don't send user data automatically
            # ``send_default_pii=False`` withholds cookies and the peer address
            # and blanks seven header names, and no more: the rest of the
            # request block is filtered by ``_scrub_request_credentials``. No
            # request body is read for an event at all.
            max_request_body_size="never",
            # No stack-frame locals, on any event. Every ASGI frame holds the
            # request's ``scope``, whose raw headers carry the caller's bearer
            # token and cookies, and the SDK's scrubber matches dict keys,
            # which never reach a header pair in that list. The filters below
            # still drop the locals they name, should this be turned back on.
            include_local_variables=False,
            # Filtering
            before_send=before_send_filter,
            # Span streaming (`_experiments={"trace_lifecycle": "stream"}`)
            # bypasses before_send_transaction: enabling it means revisiting
            # everything before_send_transaction_filter does, from the
            # credential scrubs to dropping the ingest's transactions.
            before_send_transaction=before_send_transaction_filter,
            before_breadcrumb=before_breadcrumb_filter,
            # Debug
            debug=environment == "development",
        )

        logger.info(
            "sentry_initialized",
            environment=environment,
            release=release,
            traces_sample_rate=traces_sample_rate,
        )

    except ImportError:
        logger.warning(
            "sentry_not_installed",
            message="Install with: pip install sentry-sdk[fastapi]",
        )


def before_send_filter(event: "Event", hint: "Hint") -> "Event | None":
    """
    Filter events before sending to Sentry

    Args:
        event: Sentry event dict
        hint: Additional context about the event

    Returns:
        Filtered event or None to drop the event
    """
    _scrub_spend_credentials(event)
    # First: it finds the ingest's path by the URL's ``Host`` prefix, which the
    # WebSocket scrub's rewrite of the URL's query could cut away.
    _scrub_unlogged_caller_event(event)
    _scrub_ws_credentials(event)
    _scrub_request_credentials(event)
    _scrub_path_credentials(event)

    # Don't send health check errors
    request = event.get("request")
    if request and isinstance(request, dict):
        url = request.get("url", "")
        if isinstance(url, str) and url.endswith("/health"):
            return None

    # Don't send 404 errors (client-side issues)
    exception_data = event.get("exception")
    if exception_data and isinstance(exception_data, dict):
        values = exception_data.get("values", [])
        if isinstance(values, list):
            for exception in values:
                if isinstance(exception, dict) and "404" in str(
                    exception.get("value", "")
                ):
                    return None

    # Don't send rate limit errors (expected behavior)
    if exception_data and isinstance(exception_data, dict):
        values = exception_data.get("values", [])
        if isinstance(values, list):
            for exception in values:
                if (
                    isinstance(exception, dict)
                    and "rate limit" in str(exception.get("value", "")).lower()
                ):
                    return None

    return event


def _scrub_spend_credentials(event: Any) -> None:
    """Never ship a spend connector credential (plan
    2026-10-03-provider-reported-spend-collection-alerts-and-mobile decision 7).

    Frames inside ``app.spend`` (the vault, the connectors, the routes) drop
    their local variables, and a request to the credential routes drops its
    body — whatever path an exception took, a pasted token stays home.
    """
    request = event.get("request")
    if isinstance(request, dict) and "/spend/connectors/" in str(
        request.get("url", "")
    ):
        request.pop("data", None)
    exception_data = event.get("exception")
    values = (
        exception_data.get("values", []) if isinstance(exception_data, dict) else []
    )
    for exception in values if isinstance(values, list) else []:
        stack = exception.get("stacktrace") if isinstance(exception, dict) else None
        frames = stack.get("frames", []) if isinstance(stack, dict) else []
        for frame in frames if isinstance(frames, list) else []:
            if isinstance(frame, dict) and str(frame.get("module", "")).startswith(
                "app.spend"
            ):
                frame.pop("vars", None)


#: Query parameters whose values a WebSocket handshake may carry as a bearer.
_WS_CREDENTIAL_QUERY_PARAMS = frozenset({"token", "access_token", "id_token"})


def _query_carries_ws_credential(query: str) -> bool:
    """True when any ``name=`` in ``query`` is a WebSocket bearer param.

    Sentry may hand the query over raw or already unquoted, so splitting it
    into values is not trustworthy (an unquoted value can contain ``&``);
    only the parameter NAMES are inspected, and the caller replaces the whole
    query when any matches.
    """
    for piece in query.split("&"):
        name, _eq, _value = piece.partition("=")
        if unquote_plus(name).strip().lower() in _WS_CREDENTIAL_QUERY_PARAMS:
            return True
    return False


def _scrub_ws_credentials(event: Any) -> None:
    """Never ship a WebSocket bearer (plan
    2026-12-21-websocket-bearer-tokens-ride-the-url-query-and-reach-every-log-layer).

    A browser carries its bearer in the ``Sec-WebSocket-Protocol`` offer
    (``qontinui.bearer, <token>``), so that header is dropped whole; and the
    query of ``request.url`` is replaced whole by the redaction marker whenever
    it names a ``token`` / ``access_token`` / ``id_token`` parameter.
    ``request.query_string`` is :func:`_scrub_request_credentials`'s to filter,
    whatever it names.
    """
    request = event.get("request")
    if not isinstance(request, dict):
        return
    headers = request.get("headers")
    if isinstance(headers, dict):
        for key in [k for k in headers if str(k).lower() == "sec-websocket-protocol"]:
            headers.pop(key, None)
    elif isinstance(headers, list):
        request["headers"] = [
            pair
            for pair in headers
            if not (
                isinstance(pair, list | tuple)
                and pair
                and str(pair[0]).lower() == "sec-websocket-protocol"
            )
        ]
    url = request.get("url")
    if isinstance(url, str) and "?" in url:
        base, _, rest = url.partition("?")
        query, hash_sep, fragment = rest.partition("#")
        if _query_carries_ws_credential(query):
            request["url"] = f"{base}?{REDACTED_VALUE}{hash_sep}{fragment}"


#: What a filtered value reads as: the SDK's own spelling.
_FILTERED = "[Filtered]"

#: The request headers whose values an event keeps. Every other header keeps
#: its name and loses its value, so a credential in a header this list does not
#: name (``X-Machine-Key``, ``X-Device-Machine-Key``, the next one) never
#: reaches Sentry.
_KEPT_REQUEST_HEADERS = frozenset(
    {
        "accept",
        "accept-encoding",
        "accept-language",
        "content-length",
        "content-type",
        "host",
        "origin",
        "user-agent",
        "x-forwarded-proto",
        "x-request-id",
    }
)


def _scrub_request_credentials(event: Any) -> None:
    """Keep the credentials a request carries out of Sentry, on an error and
    on a transaction alike.

    ``send_default_pii=False`` withholds cookies and the peer address and
    blanks seven header names. The SDK sent the rest of the request block as
    the caller sent it: any other header (``X-Machine-Key``,
    ``X-Device-Machine-Key``), the raw query string (the WebSocket routes'
    ``?token=``, a signed URL's ``signature``) and a JSON body under 10 KB (a
    spend connector's credential, ``/identities/link``'s ``id_token``). So an
    event keeps the values of :data:`_KEPT_REQUEST_HEADERS` alone, its query
    string reads as filtered, and it carries no body and no cookies.
    """
    request = event.get("request")
    if not isinstance(request, dict):
        return
    request.pop("data", None)
    request.pop("cookies", None)
    if request.get("query_string"):
        request["query_string"] = _FILTERED
    headers = request.get("headers")
    if isinstance(headers, dict):
        request["headers"] = {
            name: value if str(name).lower() in _KEPT_REQUEST_HEADERS else _FILTERED
            for name, value in headers.items()
        }


#: The request paths that carry their route's credential, each a pattern whose
#: two groups are the text either side of it:
#:
#: - the code a runner redeems at ``POST /api/v1/devices/pair-codes/{code}/redeem``
#:   ("the pair code IS the credential", ``app.api.v1.endpoints.pair_codes``).
#:   A redeem that fails at coord leaves its code redeemable, and so does a
#:   refused one.
#: - the Expo push token a device unregisters at
#:   ``DELETE /api/v1/devices/push-devices/{push_token}``. This backend sends to
#:   Expo with no access token (``app.services.push_notifications``), so whoever
#:   holds a device's token can send that device notifications.
_PATH_CREDENTIALS = (
    re.compile(r"(/pair-codes/)[^/]+(/redeem)"),
    re.compile(r"(/push-devices/)[^/?#\s'\"]+()"),
)

#: The text every :data:`_PATH_CREDENTIALS` match contains: a string with none
#: of it is returned unsearched.
_PATH_CREDENTIAL_MARKERS = ("/pair-codes/", "/push-devices/")


def _scrub_path_credentials(value: Any) -> Any:
    """Filter the credential out of every path :data:`_PATH_CREDENTIALS`
    names, wherever the event carries it, and return ``value``.

    The path reaches an event in more places than its request block: the
    request's URL, a transaction named by its URL (the name it has until
    routing names the endpoint), and the message of every log line logged
    during the request, which carries the path the request-id middleware
    binds. So every string the event holds is filtered, its breadcrumbs and
    its spans included.
    """
    if isinstance(value, str):
        if not any(marker in value for marker in _PATH_CREDENTIAL_MARKERS):
            return value
        for pattern in _PATH_CREDENTIALS:
            value = pattern.sub(
                lambda match: f"{match.group(1)}{_FILTERED}{match.group(2)}", value
            )
        return value
    if isinstance(value, dict):
        for key, item in value.items():
            value[key] = _scrub_path_credentials(item)
    elif isinstance(value, list):
        for index, item in enumerate(value):
            value[index] = _scrub_path_credentials(item)
    return value


#: What an outbound request's span, and the breadcrumb the SDK makes of it,
#: record of the request's URL apart from the URL itself.
_OUTBOUND_URL_PARTS = ("http.query", "http.fragment")


def _scrub_outbound_url_parts(data: Any) -> None:
    """An outbound request's span, and the breadcrumb the SDK makes of it,
    record the request's query and fragment apart from its URL, as
    ``http.query`` and ``http.fragment``, and the SDK filters neither."""
    if not isinstance(data, dict):
        return
    for part in _OUTBOUND_URL_PARTS:
        if data.get(part):
            data[part] = _FILTERED


#: The module whose frames hold an unlogged caller's request: the
#: client-telemetry ingest (plan
#: 2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry
#: D6). A test pins it to the endpoint module's real name.
UNLOGGED_CALLER_MODULE = "app.api.v1.endpoints.client_telemetry"


def _event_frames(event: Any) -> list[dict[str, Any]]:
    """Every stack frame an event carries: each exception's and each thread's."""
    frames: list[dict[str, Any]] = []
    for section in ("exception", "threads"):
        data = event.get(section)
        values = data.get("values", []) if isinstance(data, dict) else []
        for value in values if isinstance(values, list) else []:
            stack = value.get("stacktrace") if isinstance(value, dict) else None
            found = stack.get("frames", []) if isinstance(stack, dict) else []
            frames.extend(f for f in found if isinstance(f, dict))
    return frames


def _request_url(event: Any) -> str | None:
    """The event's request URL; None when it names none."""
    request = event.get("request")
    url = request.get("url") if isinstance(request, dict) else None
    return url if isinstance(url, str) else None


def _request_path(event: Any, url: str) -> str | None:
    """The path the SDK appended to ``url``, cut off the ``Host`` header it put
    before it; None when the event names no ``Host`` header the URL begins
    with.

    The SDK builds a request's URL as ``<scheme>://<Host header><path>``, from
    the same headers the event carries (``_get_request_data``), and from the
    server's own address when the request sent no ``Host``. TrustedHost reads
    only what precedes the header's first colon, so a caller can put anything
    after it: a ``[`` no URL parser accepts, a ``?`` that moves the real path
    into the query, or another route's path. Cutting the header off whole
    needs no parsing.
    """
    request = event.get("request")
    headers = request.get("headers") if isinstance(request, dict) else None
    hosts = [
        value
        for name, value in (headers.items() if isinstance(headers, dict) else ())
        if str(name).lower() == "host" and isinstance(value, str) and value
    ]
    _scheme, separator, rest = url.partition("://")
    if separator and len(hosts) == 1 and rest.startswith(hosts[0]):
        return rest[len(hosts[0]) :]
    return None


def _unlogged_caller_path(event: Any) -> str | None:
    """The path whose caller is never logged that the event's request went to;
    None when it went to none, or the event names no request URL.

    The path is cut out of the URL by :func:`_request_path`, so a ``Host``
    header the event carries whole can neither hide the ingest's path nor lend
    it to another route's request. A URL that begins with no ``Host`` header
    of the event's (a request that sent none, whose URL the SDK builds from
    the server's own address) is searched for the path instead. It holds the
    request's real path, so that search can only scrub more.

    A ``Host`` header longer than the SDK's ``max_value_length`` (100,000
    bytes, a default :func:`configure_sentry` keeps) escapes both. The SDK
    cuts the header, and the URL it begins, at different places before
    ``before_send`` sees the event, so the cut URL is searched, and the search
    can miss the ingest's path or find it in that header. Either changes what
    Sentry keeps of the sender's own request, and of no one else's.
    """
    url = _request_url(event)
    if url is None:
        return None
    path = _request_path(event, url)
    if path is not None:
        return unlogged_caller_path(path)
    return next(
        (known for known in sorted(UNLOGGED_CALLER_PATHS) if known in url), None
    )


def _frame_names_unlogged_caller(frame: dict[str, Any]) -> bool:
    """Whether a frame belongs to an unlogged caller's request: it runs in
    :data:`UNLOGGED_CALLER_MODULE`, or its locals name an unlogged caller's
    path (the logging middleware's ``path``, the router's ``route``, a
    serialized ``request`` or ``scope``).

    The locals arm is for a configuration that sends locals.
    :func:`configure_sentry` sends none, so as shipped a frame is judged by its
    module alone, and an error raised before the ingest's handler runs has no
    frame that names it. Its captures inside the request's scope, the SDK's
    own and the request-id middleware's ``request_failed`` line, carry the
    request block, which the URL arm cuts down. Only uvicorn's re-log,
    outside that scope, carries no request block and no locals."""
    if frame.get("module") == UNLOGGED_CALLER_MODULE:
        return True
    local_vars = frame.get("vars")
    if not local_vars:
        return False
    dumped = json.dumps(local_vars, default=str)
    return any(path in dumped for path in UNLOGGED_CALLER_PATHS)


def _scrub_unlogged_caller_event(event: Any) -> None:
    """Keep an unlogged caller's address and request out of Sentry (plan
    2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry
    D6).

    ``send_default_pii=False`` withholds cookies and ``REMOTE_ADDR``, and the
    SDK blanks ``X-Forwarded-For`` among the headers. :func:`configure_sentry`
    sends no frame locals; were they turned back on, they would carry the ASGI
    ``scope`` and every ``request`` (their headers carry the forwarded address
    and the User-Agent, their ``client`` the peer), the logging middleware's
    ``peer_ip`` and ``user_agent``, the handler's ``payload``. An event from the
    ingest keeps its stack, its exception and its request's method, and loses
    the rest of its request, whichever way that switch is set.

    Nor does it keep text its caller chose (D6, as ``app.middleware.request_id``
    applies it to the server's own lines). Its request's URL is replaced by the
    path it went to: the SDK began that URL with the caller's ``Host`` header,
    whatever followed that header's first colon included, which is all
    TrustedHost reads. And its trace context is dropped: the SDK takes the
    trace's id and its parent span's from the caller's ``sentry-trace`` header,
    and makes its dynamic sampling context of the ``sentry-*`` items of the
    caller's ``baggage`` header, which it sends, after this filter, as the
    envelope's ``trace`` header. The ingest sends no transaction for the event
    to belong to (:func:`before_send_transaction_filter`).

    An event's request URL, when it has one, decides alone: an error from the
    window route, in the same module as the ingest, keeps what every route's
    error keeps of its request (:func:`_scrub_request_credentials`), and its
    locals when they are sent. An event with no request URL is judged by its
    frames, through :func:`_frame_names_unlogged_caller`: a frame in the
    ingest's module or, were locals sent, a local naming its path. That is uvicorn's
    "Exception in ASGI application" line, logged outside the request's scope.
    Sentry's dedupe drops it when the request's own capture saw the same
    exception first, and this does not rely on that.
    """
    path: str | None = None
    if _request_url(event) is not None:
        path = _unlogged_caller_path(event)
        if path is None:
            return
    elif not any(_frame_names_unlogged_caller(frame) for frame in _event_frames(event)):
        return
    request = event.get("request")
    if isinstance(request, dict):
        kept = {"url": path} if path is not None else {}
        if "method" in request:
            kept["method"] = request["method"]
        event["request"] = kept
    for frame in _event_frames(event):
        frame.pop("vars", None)
    contexts = event.get("contexts")
    if isinstance(contexts, dict):
        contexts.pop("trace", None)


def before_send_transaction_filter(event: "Event", hint: "Hint") -> "Event | None":
    """Drop the client-telemetry ingest's sampled transactions, and keep every
    other transaction's credentials home.

    Every page load beacons, so the trace sample rate would ship that share of
    every beacon post as a transaction carrying the page's request headers (its
    User-Agent among them) — the vendor reporting plan
    2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry
    moves away from, at a volume set by visitor traffic rather than by
    anything going wrong. An ingest ERROR still reaches Sentry, through
    :func:`before_send_filter`, with its stack, its exception, and its
    request's path and method alone.

    A transaction carries its request block as an error does, so it is
    scrubbed the same way (:func:`_scrub_ws_credentials`,
    :func:`_scrub_request_credentials`), its outbound
    spans lose their query and fragment, and a credential in its path is filtered wherever
    it appears (:func:`_scrub_path_credentials`), its name included.
    """
    if _unlogged_caller_path(event) is not None:
        return None
    _scrub_ws_credentials(event)
    _scrub_request_credentials(event)
    spans = event.get("spans")
    for span in spans if isinstance(spans, list) else []:
        _scrub_outbound_url_parts(span.get("data") if isinstance(span, dict) else None)
    _scrub_path_credentials(event)
    return event


def before_breadcrumb_filter(
    crumb: dict[str, Any], hint: "Hint"
) -> dict[str, Any] | None:
    """
    Filter breadcrumbs before adding to Sentry

    Args:
        crumb: Breadcrumb dict
        hint: Additional context about the breadcrumb

    Returns:
        Filtered breadcrumb or None to drop it
    """
    # Don't track query parameters in URLs (may contain sensitive data). The
    # SDK records an outbound request's query and fragment apart from its URL.
    # The data is the span's own dict, so the breadcrumb gets a copy: the
    # span's own are before_send_transaction_filter's to scrub.
    data = crumb.get("data")
    if crumb.get("category") == "httplib" and isinstance(data, dict):
        data = dict(data)
        url = data.get("url")
        if isinstance(url, str) and "?" in url:
            data["url"] = url.split("?")[0] + "?<filtered>"
        _scrub_outbound_url_parts(data)
        crumb["data"] = data

    return crumb


def set_user_context(
    user_id: str, email: str | None = None, **extra_context: Any
) -> None:
    """
    Set user context for Sentry events

    Args:
        user_id: User ID
        email: User email (optional)
        **extra_context: Additional user context
    """
    try:
        import sentry_sdk

        sentry_sdk.set_user({"id": user_id, "email": email, **extra_context})
    except ImportError:
        pass


def clear_user_context() -> None:
    """Clear user context (e.g., on logout)"""
    try:
        import sentry_sdk

        sentry_sdk.set_user(None)
    except ImportError:
        pass


def capture_exception(exception: Exception, **extra_context: Any) -> None:
    """
    Manually capture an exception to Sentry

    Args:
        exception: Exception to capture
        **extra_context: Additional context to attach
    """
    try:
        import sentry_sdk

        with sentry_sdk.push_scope() as scope:
            for key, value in extra_context.items():
                scope.set_extra(key, value)
            sentry_sdk.capture_exception(exception)

    except ImportError:
        logger.error(
            "sentry_capture_failed",
            error=str(exception),
            reason="sentry-sdk not installed",
        )


def capture_message(
    message: str,
    level: Literal["fatal", "critical", "error", "warning", "info", "debug"] = "info",
    **extra_context: Any,
) -> None:
    """
    Manually capture a message to Sentry

    Args:
        message: Message to capture
        level: Severity level (debug, info, warning, error, fatal)
        **extra_context: Additional context to attach
    """
    try:
        import sentry_sdk

        with sentry_sdk.push_scope() as scope:
            for key, value in extra_context.items():
                scope.set_extra(key, value)
            sentry_sdk.capture_message(message, level=level)

    except ImportError:
        logger.warning(
            "sentry_capture_failed", message=message, reason="sentry-sdk not installed"
        )
