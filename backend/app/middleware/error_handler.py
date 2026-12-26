import time
import traceback
from typing import Any

import structlog
from fastapi import HTTPException, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy.exc import TimeoutError as SQLAlchemyTimeoutError
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.config import settings
from app.core.error_codes import ErrorCode, get_default_error_code
from app.core.refusal import (
    REFUSAL_ORIGIN_HEADER,
    REFUSAL_ORIGIN_WEB,
    RefusalHTTPException,
)

logger = structlog.get_logger(__name__)


class AppError(Exception):
    """Base application exception with standardized error codes"""

    def __init__(
        self,
        status_code: int,
        detail: str,
        error_code: ErrorCode | str | None = None,
        metadata: dict | None = None,
    ):
        self.status_code = status_code
        self.detail = detail
        # If error_code is provided, use it; otherwise infer from status_code
        if error_code:
            self.error_code = (
                error_code if isinstance(error_code, str) else error_code.value
            )
        else:
            self.error_code = get_default_error_code(status_code).value
        self.metadata = metadata or {}
        super().__init__(self.detail)


async def app_exception_handler(request: Request, exc: AppError):
    """Handle application exceptions with standardized format"""
    content = {
        "error": exc.error_code,
        "message": exc.detail,
        "timestamp": time.time(),
        "path": str(request.url),
    }
    # Add metadata if present
    if exc.metadata:
        content.update(exc.metadata)

    return JSONResponse(
        status_code=exc.status_code,
        content=content,
    )


async def validation_exception_handler(request: Request, exc: RequestValidationError):
    """Handle validation errors with standardized format"""
    errors = []
    for error in exc.errors():
        errors.append(
            {
                "field": ".".join(str(loc) for loc in error["loc"]),
                "message": error["msg"],
                "type": error["type"],
            }
        )

    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        content={
            "error": ErrorCode.VALIDATION_ERROR.value,
            "message": "Invalid request data",
            "details": errors,
            "timestamp": time.time(),
            "path": str(request.url),
        },
    )


def _scalar_text(value: Any) -> str | None:
    """A detail field's value as text, when it is a plain scalar."""
    if isinstance(value, bool | int | float):
        return str(value)
    if isinstance(value, str) and value:
        return value
    return None


def _detail_message(detail: Any, status_code: int) -> str:
    """The prose ``message`` for an HTTPException detail — never a repr.

    A string detail is the message. A dict detail (coord's error bodies, which
    the proxies forward as ``detail``) gives its string ``message``, else its
    string ``error``: coord's registry 500s carry only
    ``{"error": "failed to upsert agent registry row"}``, and ``str()`` of that
    dict used to reach the operator as ``{'error': '...'}``.

    A dict with neither still says what it carries, because its fields are
    what a client shows. A relayed coord answer (``coord_status`` /
    ``coord_body``, e.g. the pair-code redeem's 502) names coord's status and
    quotes its body; any other dict lists its scalar fields as ``key=value``.
    Only a detail with nothing scalar to say (a list, a dict of nested
    values) names the status alone.
    """
    if isinstance(detail, str):
        return detail
    if isinstance(detail, dict):
        for key in ("message", "error"):
            value = detail.get(key)
            if isinstance(value, str) and value:
                return value
        coord_status = _scalar_text(detail.get("coord_status"))
        if coord_status is not None:
            coord_body = _scalar_text(detail.get("coord_body"))
            if coord_body is None:
                return f"coord answered HTTP {coord_status} with no body"
            return f"coord answered HTTP {coord_status}: {coord_body}"
        fields = [
            f"{key}={text}"
            for key, value in detail.items()
            if (text := _scalar_text(value)) is not None
        ]
        if fields:
            return f"HTTP {status_code}: " + ", ".join(fields)
    return f"HTTP {status_code} with no message"


# The envelope's own fields: a dict detail's keys of these names are never
# spread over it. ``detail`` is deliberately NOT one of them: coord's
# structured refusals carry their prose under ``detail`` (e.g.
# ``{"error": "reason_required", "detail": "…say why"}``), and the console
# clients that show it (``fleetDispatchRoles.ts``, ``spawnPlacement.ts``,
# ``overlordFlowStatus.ts``) read it from the top level. A top-level
# ``detail`` that a client prefers to ``message`` is coord's sentence in place
# of the bare code — what those clients want.
_ENVELOPE_KEYS = frozenset({"error", "message", "timestamp", "path"})


async def http_exception_handler(request: Request, exc: StarletteHTTPException):
    """Handle HTTP exceptions with standardized format"""
    # A refusal raised through `app.core.refusal.refusal_error`: the same
    # top level a string detail has always produced, plus its typed envelope
    # nested under `refusal`, and the origin header that says THIS backend
    # raised it (a proxied upstream envelope never carries it).
    if isinstance(exc, RefusalHTTPException):
        return JSONResponse(
            status_code=exc.status_code,
            content={
                **exc.body(),
                "timestamp": time.time(),
                "path": str(request.url),
            },
            headers={
                **(exc.headers or {}),
                REFUSAL_ORIGIN_HEADER: REFUSAL_ORIGIN_WEB,
            },
        )
    # If detail is a dict with error code, use it; otherwise infer from status
    # Note: exc.detail is typed as str | None but can be dict at runtime
    detail_value: Any = exc.detail
    if isinstance(detail_value, dict) and "error" in detail_value:
        error_code = detail_value["error"]
    else:
        error_code = get_default_error_code(exc.status_code).value
    message = _detail_message(detail_value, exc.status_code)
    # A dict detail's other fields are spread at the top level — a client
    # reads ``code``, ``coord_status``, ``current_version`` … there — and the
    # envelope is built AFTER the spread, so no detail key can replace the
    # envelope's own fields. A ``detail`` key is spread like any other field.
    metadata: dict[str, Any] = (
        {k: v for k, v in detail_value.items() if k not in _ENVELOPE_KEYS}
        if isinstance(detail_value, dict)
        else {}
    )

    content = {
        **metadata,
        "error": error_code,
        "message": message,
        "timestamp": time.time(),
        "path": str(request.url),
    }

    # Propagate HTTPException headers (e.g. Retry-After on 503,
    # WWW-Authenticate on 401) — JSONResponse drops them otherwise.
    return JSONResponse(
        status_code=exc.status_code,
        content=content,
        headers=exc.headers,
    )


# Hint clients send with the DB-unavailable 503s below.
DB_UNAVAILABLE_RETRY_AFTER_SECONDS = "5"


def _db_unavailable_response(request: Request, message: str) -> JSONResponse:
    """Build the standardized DB-unavailable 503 with a Retry-After header."""
    return JSONResponse(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        content={
            "error": ErrorCode.SERVICE_UNAVAILABLE.value,
            "message": message,
            "timestamp": time.time(),
            "path": str(request.url),
        },
        headers={"Retry-After": DB_UNAVAILABLE_RETRY_AFTER_SECONDS},
    )


async def db_timeout_exception_handler(
    request: Request, exc: SQLAlchemyTimeoutError
) -> JSONResponse:
    """Handle DB connection-pool checkout timeouts with an honest 503.

    ``sqlalchemy.exc.TimeoutError`` is what QueuePool raises when
    ``pool_timeout`` elapses with every connection checked out (pool
    saturation). It MUST stay a TYPED handler: per-class handlers are
    dispatched by ExceptionMiddleware INSIDE the middleware stack, so the
    response passes through CORSMiddleware and reaches browsers with
    ``Access-Control-Allow-Origin``. A generic ``Exception`` catch-all runs
    in ServerErrorMiddleware, OUTSIDE CORSMiddleware — browsers then
    misreport the failure as a CORS error (2026-07-21 prod incident).
    """
    logger.error(
        "db_pool_exhausted",
        error=str(exc),
        error_type=type(exc).__name__,
        method=request.method,
        path=request.url.path,
    )
    return _db_unavailable_response(
        request,
        "Database connection pool is saturated; please retry shortly",
    )


async def db_operational_exception_handler(
    request: Request, exc: Exception
) -> JSONResponse:
    """Handle DB connectivity failures (unreachable/refused/dropped) as 503.

    Registered for the classes the app's drivers ACTUALLY raise (verified
    against SQLAlchemy 2.0 + asyncpg — the asyncpg dialect never translates
    to ``OperationalError``):

    - ``OperationalError`` — psycopg2/sync-engine connectivity failures.
    - ``InterfaceError`` — asyncpg statement-time dropped connections.
    - builtin ``ConnectionRefusedError`` — asyncpg CONNECT-time refusal
      (DB down/unreachable, including the ``pool_pre_ping`` reconnect
      path); it escapes SQLAlchemy untranslated. Outbound HTTP/Redis
      clients wrap their refusals in library-specific classes
      (``httpx.ConnectError``, ``redis.exceptions.ConnectionError``), so a
      bare ``ConnectionRefusedError`` reaching app level is, in practice,
      the DB connect path.

    Same typed-handler requirement as ``db_timeout_exception_handler`` —
    the 503 must be produced inside the middleware stack to carry CORS
    headers.
    """
    logger.error(
        "db_unavailable",
        error=str(exc),
        error_type=type(exc).__name__,
        method=request.method,
        path=request.url.path,
    )
    return _db_unavailable_response(
        request,
        "Database is temporarily unavailable; please retry shortly",
    )


def internal_server_error_content(request: Request, exc: Exception) -> dict[str, Any]:
    """The body of a 500 for an exception no handler names.

    Only development sees the exception's text and traceback. The setting is
    read per call, so no environment can keep the detail from import time.
    """
    content: dict[str, Any] = {
        "error": ErrorCode.INTERNAL_SERVER_ERROR.value,
        "message": "An unexpected error occurred",
        "path": str(request.url),
        "timestamp": time.time(),
        "request_id": getattr(request.state, "request_id", None),
    }
    if settings.ENVIRONMENT == "development":
        content["message"] = str(exc)
        content["traceback"] = "".join(traceback.format_exception(exc))
    return content


def log_unhandled_exception(request: Request, exc: Exception) -> None:
    """Log ``exc`` with its traceback and the sanitized request.

    On a path whose caller this backend never logs (``is_unlogged_caller_path``,
    the client-telemetry ingest) the headers are omitted, since they carry
    ``X-Forwarded-For``, the caller's address. The URL is cut to its path there
    too: its host is the caller's ``Host`` header and its query is the caller's
    own text, and the server's lines carry no text such a caller chose.
    """
    from app.core.log_sanitizer import (
        is_unlogged_caller_path,
        sanitize_headers,
        sanitize_url,
    )

    caller_unlogged = is_unlogged_caller_path(request.url.path)
    logger.exception(
        "unhandled_exception",
        error=str(exc),
        error_type=type(exc).__name__,
        method=request.method,
        url=request.url.path if caller_unlogged else sanitize_url(str(request.url)),
        headers=None if caller_unlogged else sanitize_headers(dict(request.headers)),
        request_id=getattr(request.state, "request_id", None),
        exc_info=exc,
    )


async def general_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """Log an exception no handler names and answer it with the 500 envelope.

    ``UnhandledExceptionMiddleware`` calls it inside the middleware stack and
    makes the Sentry report; registered on the app, it is the backstop for what
    fails outside that layer, where the SDK's own hooks still see the exception.
    """
    log_unhandled_exception(request, exc)
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content=internal_server_error_content(request, exc),
        headers={REFUSAL_ORIGIN_HEADER: REFUSAL_ORIGIN_WEB},
    )


# ============================================================================
# Business Logic Exception Classes
# ============================================================================
# These provide convenience classes for common errors with specific error codes


class NotFoundError(AppError):
    """Resource not found error"""

    def __init__(
        self, resource: str, error_code: ErrorCode = ErrorCode.RESOURCE_NOT_FOUND
    ):
        super().__init__(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"{resource} not found",
            error_code=error_code,
        )


class UnauthorizedError(AppError):
    """Unauthorized access error"""

    def __init__(
        self,
        detail: str = "Unauthorized",
        error_code: ErrorCode = ErrorCode.UNAUTHORIZED,
    ):
        super().__init__(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=detail,
            error_code=error_code,
        )


class ForbiddenError(AppError):
    """Forbidden access error"""

    def __init__(
        self,
        detail: str = "Access forbidden",
        error_code: ErrorCode = ErrorCode.INSUFFICIENT_PERMISSIONS,
    ):
        super().__init__(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=detail,
            error_code=error_code,
        )


class ConflictError(AppError):
    """Resource conflict error"""

    def __init__(
        self, detail: str, error_code: ErrorCode = ErrorCode.RESOURCE_CONFLICT
    ):
        super().__init__(
            status_code=status.HTTP_409_CONFLICT,
            detail=detail,
            error_code=error_code,
        )


class BadRequestError(AppError):
    """Bad request error"""

    def __init__(self, detail: str, error_code: ErrorCode = ErrorCode.BAD_REQUEST):
        super().__init__(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=detail,
            error_code=error_code,
        )


# ============================================================================
# Helper Functions for Common Error Responses
# ============================================================================
# These provide convenient ways to raise standardized errors


def not_found_error(resource: str, resource_type: str | None = None) -> HTTPException:
    """
    Create a standardized 404 not found error.

    Args:
        resource: Name of the resource (e.g., "Project", "User")
        resource_type: Optional specific resource type for more specific error code

    Returns:
        HTTPException with standardized error format

    Example:
        raise not_found_error("Project")
        raise not_found_error("User", "user")
    """
    # Map resource types to specific error codes
    error_code_map = {
        "project": ErrorCode.PROJECT_NOT_FOUND,
        "user": ErrorCode.USER_NOT_FOUND,
        "organization": ErrorCode.ORGANIZATION_NOT_FOUND,
        "image": ErrorCode.IMAGE_NOT_FOUND,
    }

    error_code = error_code_map.get(
        resource_type.lower() if resource_type else "", ErrorCode.RESOURCE_NOT_FOUND
    )

    return HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail={"error": error_code.value, "message": f"{resource} not found"},
    )


def unauthorized_error(
    message: str = "Authentication required",
    error_code: ErrorCode = ErrorCode.UNAUTHORIZED,
) -> HTTPException:
    """
    Create a standardized 401 unauthorized error.

    Args:
        message: Error message
        error_code: Specific error code (e.g., TOKEN_EXPIRED, LOGIN_BAD_CREDENTIALS)

    Returns:
        HTTPException with standardized error format

    Example:
        raise unauthorized_error("Invalid credentials", ErrorCode.LOGIN_BAD_CREDENTIALS)
        raise unauthorized_error("Token expired", ErrorCode.TOKEN_EXPIRED)
    """
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail={"error": error_code.value, "message": message},
    )


def forbidden_error(
    message: str = "You do not have permission to perform this action",
    error_code: ErrorCode = ErrorCode.INSUFFICIENT_PERMISSIONS,
) -> HTTPException:
    """
    Create a standardized 403 forbidden error.

    Args:
        message: Error message
        error_code: Specific error code

    Returns:
        HTTPException with standardized error format

    Example:
        raise forbidden_error("Insufficient permissions")
        raise forbidden_error("Account is read-only", ErrorCode.ACCOUNT_READ_ONLY)
    """
    return HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail={"error": error_code.value, "message": message},
    )


def validation_error(
    message: str,
    field: str | None = None,
    error_code: ErrorCode = ErrorCode.VALIDATION_ERROR,
) -> HTTPException:
    """
    Create a standardized validation error.

    Args:
        message: Error message
        field: Optional field name that failed validation
        error_code: Specific error code

    Returns:
        HTTPException with standardized error format

    Example:
        raise validation_error("Email is invalid", "email", ErrorCode.INVALID_EMAIL)
        raise validation_error("File too large", "file", ErrorCode.INVALID_FILE_SIZE)
    """
    detail = {"error": error_code.value, "message": message}
    if field:
        detail["field"] = field

    return HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=detail
    )


def conflict_error(
    message: str, error_code: ErrorCode = ErrorCode.RESOURCE_CONFLICT
) -> HTTPException:
    """
    Create a standardized 409 conflict error.

    Args:
        message: Error message
        error_code: Specific error code

    Returns:
        HTTPException with standardized error format

    Example:
        raise conflict_error("Email already registered", ErrorCode.DUPLICATE_EMAIL)
        raise conflict_error("Username already taken", ErrorCode.DUPLICATE_USERNAME)
    """
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail={"error": error_code.value, "message": message},
    )


def quota_exceeded_error(
    resource: str,
    current: int | None = None,
    limit: int | None = None,
    error_code: ErrorCode = ErrorCode.QUOTA_EXCEEDED,
) -> HTTPException:
    """
    Create a standardized quota exceeded error.

    Args:
        resource: Resource that exceeded quota (e.g., "storage", "projects")
        current: Current usage amount
        limit: Quota limit
        error_code: Specific error code

    Returns:
        HTTPException with standardized error format

    Example:
        raise quota_exceeded_error("storage", 10000000, 5000000, ErrorCode.STORAGE_QUOTA_EXCEEDED)
    """
    detail: dict[str, Any] = {
        "error": error_code.value,
        "message": f"{resource.capitalize()} quota exceeded",
    }
    if current is not None:
        detail["current"] = current
    if limit is not None:
        detail["limit"] = limit

    return HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=detail)
