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

import logging
import os
from typing import TYPE_CHECKING, Any, Literal
from urllib.parse import unquote_plus

import structlog

from app.core.log_sanitizer import REDACTED_VALUE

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
            # Filtering
            before_send=before_send_filter,
            # Span streaming (`_experiments={"trace_lifecycle": "stream"}`)
            # bypasses before_send_transaction: enabling it means revisiting
            # the WebSocket credential scrub.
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
    _scrub_ws_credentials(event)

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
    query of ``request.query_string`` and of ``request.url`` is replaced
    whole by the redaction marker whenever it names a ``token`` /
    ``access_token`` / ``id_token`` parameter.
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
    query_string = request.get("query_string")
    if (
        isinstance(query_string, str)
        and query_string
        and _query_carries_ws_credential(query_string)
    ):
        request["query_string"] = REDACTED_VALUE
    url = request.get("url")
    if isinstance(url, str) and "?" in url:
        base, _, rest = url.partition("?")
        query, hash_sep, fragment = rest.partition("#")
        if _query_carries_ws_credential(query):
            request["url"] = f"{base}?{REDACTED_VALUE}{hash_sep}{fragment}"


def before_send_transaction_filter(event: "Event", hint: "Hint") -> "Event | None":
    """Scrub WebSocket bearers from TRANSACTION events too.

    ``before_send`` sees only error events; sentry-sdk's ASGI integration
    attaches the handshake's headers (``sec-websocket-protocol`` is not in
    its own filtered list) and query string to sampled transactions as well.
    """
    _scrub_ws_credentials(event)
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
    # Don't track query parameters in URLs (may contain sensitive data)
    if crumb.get("category") == "httplib" and "?" in crumb.get("data", {}).get(
        "url", ""
    ):
        url = crumb["data"]["url"]
        crumb["data"]["url"] = url.split("?")[0] + "?<filtered>"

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
