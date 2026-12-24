"""
Logging Middleware

Automatically logs all HTTP requests with performance metrics and context.
Integrates with structlog for structured JSON logging.
Writes velocity JSONL entries for response time analysis.

Velocity entries are buffered in memory and flushed periodically (every 10s
or when the buffer reaches 100 entries) to avoid synchronous disk I/O on
every request, which was a contributor to dev mode slowness.
"""

import atexit
import json
import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path

import structlog
from fastapi import Request, Response
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.types import ASGIApp

from app.core.log_sanitizer import (
    is_unlogged_caller_path,
    redact_path,
    redact_path_credentials,
)
from app.core.logging_helpers import log_error, log_request

logger = structlog.get_logger(__name__)

# Velocity JSONL buffered writer
_VELOCITY_JSONL_PATH: Path | None = None
_VELOCITY_FILE = None
_VELOCITY_BUFFER: list[str] = []
_VELOCITY_LOCK = threading.Lock()
_VELOCITY_FLUSH_INTERVAL = 10  # seconds
_VELOCITY_BUFFER_MAX = 100  # max entries before forced flush
_VELOCITY_TIMER: threading.Timer | None = None


def _get_velocity_file():
    """Lazily open the velocity JSONL file for appending."""
    global _VELOCITY_JSONL_PATH, _VELOCITY_FILE
    if _VELOCITY_FILE is not None:
        return _VELOCITY_FILE

    # Resolve .dev-logs/ relative to the project parent directory. The
    # cloud-deployed image lives at /app/ (only 3 parents available), so
    # the dev-tree layout (parents[4]) doesn't apply — skip velocity
    # logging when the expected layout isn't present rather than crash.
    parents = Path(__file__).resolve().parents
    if len(parents) <= 4:
        return None
    dev_logs_dir = parents[4] / ".dev-logs"
    try:
        dev_logs_dir.mkdir(parents=True, exist_ok=True)
        _VELOCITY_JSONL_PATH = dev_logs_dir / "backend-velocity.jsonl"
        _VELOCITY_FILE = open(_VELOCITY_JSONL_PATH, "a", encoding="utf-8")
    except OSError:
        pass
    return _VELOCITY_FILE


def _flush_velocity_buffer() -> None:
    """Flush all buffered velocity entries to disk."""
    global _VELOCITY_TIMER
    with _VELOCITY_LOCK:
        if not _VELOCITY_BUFFER:
            _VELOCITY_TIMER = None
            return
        f = _get_velocity_file()
        if f is None:
            _VELOCITY_BUFFER.clear()
            _VELOCITY_TIMER = None
            return
        try:
            f.write("".join(_VELOCITY_BUFFER))
            f.flush()
        except OSError:
            pass
        _VELOCITY_BUFFER.clear()
        _VELOCITY_TIMER = None


def _schedule_flush() -> None:
    """Schedule a periodic flush if not already scheduled."""
    global _VELOCITY_TIMER
    if _VELOCITY_TIMER is None:
        _VELOCITY_TIMER = threading.Timer(
            _VELOCITY_FLUSH_INTERVAL, _flush_velocity_buffer
        )
        _VELOCITY_TIMER.daemon = True
        _VELOCITY_TIMER.start()


def _write_velocity_entry(entry: dict) -> None:
    """Buffer a velocity entry for periodic flush (non-blocking)."""
    line = json.dumps(entry, default=str) + "\n"
    with _VELOCITY_LOCK:
        _VELOCITY_BUFFER.append(line)
        if len(_VELOCITY_BUFFER) >= _VELOCITY_BUFFER_MAX:
            # Buffer full — flush in a background thread to avoid blocking
            threading.Thread(target=_flush_velocity_buffer, daemon=True).start()
        else:
            _schedule_flush()


# Flush remaining entries on process shutdown
atexit.register(_flush_velocity_buffer)


# The synthetic-traffic tag coord's route-serving observer sends
# (plan 2026-09-25-route-serving-observer-probes-mutating-routes-with-their-documented-verb, D4).
SYNTHETIC_HEADER = "X-Qontinui-Synthetic"
SYNTHETIC_ROUTE_SERVING_OBSERVER = "route-serving-observer"
# Any other value of the header is logged as this, never verbatim: the header
# is client-controlled, and a raw echo would let any caller write arbitrary
# text into the request log.
SYNTHETIC_OTHER = "other"
USER_AGENT_MAX_CHARS = 256


def classify_synthetic(value: str | None) -> str | None:
    """Classify an ``X-Qontinui-Synthetic`` header value for the request log.

    ``None`` when the header is absent, the known tag when it matches exactly,
    and ``"other"`` for any other value (including an empty one).
    """
    if value is None:
        return None
    if value == SYNTHETIC_ROUTE_SERVING_OBSERVER:
        return SYNTHETIC_ROUTE_SERVING_OBSERVER
    return SYNTHETIC_OTHER


def truncate_user_agent(value: str | None) -> str | None:
    """The ``User-Agent`` header, cut to ``USER_AGENT_MAX_CHARS`` characters."""
    if value is None:
        return None
    return value[:USER_AGENT_MAX_CHARS]


def peer_ip_from(forwarded_for: str | None, client_host: str | None) -> str | None:
    """The address the nearest proxy saw, which the client cannot forge.

    Behind the ALB this is the RIGHTMOST ``X-Forwarded-For`` entry: the ALB
    appends the connecting peer to whatever the client sent, so every entry to
    its left is client-supplied. With no (non-empty) ``X-Forwarded-For`` the
    request arrived directly, and the socket peer is the answer.

    This is unforgeable only while the ALB is the sole way in. A task reachable
    directly (a security-group opening) would let a caller supply the whole
    header, including its last entry.
    """
    if forwarded_for:
        entries = [e.strip() for e in forwarded_for.split(",")]
        entries = [e for e in entries if e]
        if entries:
            return entries[-1]
    return client_host


def _velocity_route(request: Request) -> str:
    """``http.route`` for a velocity entry: the matched route's template
    (``/pair-codes/{code}/redeem``), so entries aggregate per route and carry no
    path parameter. Read after the request was routed. A request no route matched
    has no template, and gets its path without the credential it may carry.
    """
    template = getattr(request.scope.get("route"), "path", None)
    if isinstance(template, str):
        return template
    return redact_path(request.url.path)


class LoggingMiddleware(BaseHTTPMiddleware):
    """
    Middleware to log all HTTP requests and responses with performance metrics

    Logs:
    - Request method, path, query params
    - Response status code
    - Request duration
    - User ID (if authenticated)
    - IP address (leftmost X-Forwarded-For, client-controlled) and peer IP
      (rightmost X-Forwarded-For, appended by the ALB)
    - User agent (truncated) and the synthetic-traffic tag, if any
    - Errors and exceptions
    """

    def __init__(self, app: ASGIApp):
        super().__init__(app)

    async def dispatch(self, request: Request, call_next: Callable) -> Response:
        # Start timer
        start_time = time.time()
        start_dt = datetime.now(UTC)

        # Extract request context
        method = request.method
        path = request.url.path
        ip_address = self._get_client_ip(request)
        # Every X-Forwarded-For header LINE, joined: a client-sent line plus a
        # proxy-added one must not leave peer_ip reading the client's.
        peer_ip = peer_ip_from(
            ",".join(request.headers.getlist("X-Forwarded-For")) or None,
            request.client.host if request.client else None,
        )
        user_agent = truncate_user_agent(request.headers.get("User-Agent"))
        synthetic = classify_synthetic(request.headers.get(SYNTHETIC_HEADER))
        request_id = request.headers.get("X-Request-ID", "")
        # The same three facts on the velocity entry's http.* attributes.
        # `http.synthetic` is omitted when the request carried no tag, as it
        # is in the log event.
        traffic_attributes: dict[str, str | None] = {
            "http.user_agent": user_agent,
            "http.peer_ip": peer_ip,
        }
        if synthetic is not None:
            traffic_attributes["http.synthetic"] = synthetic

        # Skip health check logging (too noisy), and every path whose caller
        # this backend never logs: the client-telemetry ingest (plan
        # 2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry,
        # D6). Returning here also skips the slow_request and log_error lines
        # and the velocity entry, which carries http.peer_ip.
        if path == "/health" or is_unlogged_caller_path(path):
            return await call_next(request)  # type: ignore[no-any-return]

        # Get user ID if authenticated
        user_id = None
        try:
            if hasattr(request.state, "user") and request.state.user:
                user_id = str(request.state.user.id)
        except Exception:
            pass

        # Process request
        try:
            response = await call_next(request)
            status_code = response.status_code
            duration_ms = (time.time() - start_time) * 1000

            # Log request
            log_request(
                method=method,
                path=path,
                status_code=status_code,
                duration_ms=duration_ms,
                user_id=user_id,
                ip_address=ip_address,
                user_agent=user_agent,
                synthetic=synthetic,
                peer_ip=peer_ip,
            )

            # Log slow requests (>1 second)
            if duration_ms > 1000:
                logger.warning(
                    "slow_request",
                    method=method,
                    path=path,
                    duration_ms=round(duration_ms, 2),
                    user_id=user_id,
                )

            # Write velocity JSONL entry
            end_dt = datetime.now(UTC)
            _write_velocity_entry(
                {
                    "service": "backend",
                    "name": "HTTP request",
                    "start_ts": start_dt.isoformat(),
                    "end_ts": end_dt.isoformat(),
                    "duration_ms": round(duration_ms, 2),
                    "attributes": {
                        "http.method": method,
                        "http.route": _velocity_route(request),
                        "http.status_code": status_code,
                        "request_id": request_id,
                        **traffic_attributes,
                    },
                    "success": status_code < 500,
                }
            )

            return response  # type: ignore[no-any-return]

        except Exception as e:
            duration_ms = (time.time() - start_time) * 1000

            # Log error
            log_error(
                error_type=type(e).__name__,
                message=str(e),
                user_id=user_id,
                method=method,
                path=path,
                duration_ms=duration_ms,
                ip_address=ip_address,
            )

            # Write velocity JSONL entry for errors
            end_dt = datetime.now(UTC)
            _write_velocity_entry(
                {
                    "service": "backend",
                    "name": "HTTP request",
                    "start_ts": start_dt.isoformat(),
                    "end_ts": end_dt.isoformat(),
                    "duration_ms": round(duration_ms, 2),
                    "attributes": {
                        "http.method": method,
                        "http.route": _velocity_route(request),
                        "http.status_code": 500,
                        "request_id": request_id,
                        **traffic_attributes,
                    },
                    "success": False,
                    "error": redact_path_credentials(f"{type(e).__name__}: {e}"),
                }
            )

            # Re-raise to let FastAPI's exception handlers deal with it
            raise

    def _get_client_ip(self, request: Request) -> str:
        """Extract client IP address from request, handling proxies"""
        # Check X-Forwarded-For header (set by ALB/proxies)
        forwarded_for = request.headers.get("X-Forwarded-For")
        if forwarded_for:
            # Take the first IP (client IP)
            return forwarded_for.split(",")[0].strip()

        # Check X-Real-IP header
        real_ip = request.headers.get("X-Real-IP")
        if real_ip:
            return real_ip

        # Fallback to direct client IP
        if request.client:
            return request.client.host

        return "unknown"
