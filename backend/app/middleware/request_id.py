"""
Request ID middleware for request tracing with structlog.

Adds a unique request ID to each request and binds it to the structlog context.
This allows tracking requests through their entire lifecycle across logs.
"""

import uuid
from collections.abc import Callable

import structlog
from fastapi import Request, Response
from starlette.middleware.base import BaseHTTPMiddleware

from app.core.log_sanitizer import is_unlogged_caller_path, sanitize_query_params

logger = structlog.get_logger(__name__)


class RequestIDMiddleware(BaseHTTPMiddleware):
    """
    Middleware to add unique request IDs to each request for distributed tracing.

    Features:
    - Generates unique request ID for each request
    - Accepts request ID from X-Request-ID header if provided
    - Binds request ID to structlog context for all logs in that request
    - Adds request ID to response headers
    - Clears context after request to prevent leakage

    On a path whose caller this backend never logs
    (:func:`app.core.log_sanitizer.is_unlogged_caller_path`, the
    client-telemetry ingest), it binds ``request_id``, ``method`` and ``path``
    but no ``client_host``, and logs neither ``request_started`` nor
    ``request_completed``: every line logged during such a request is then free
    of the caller's address (plan
    ``2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry``,
    D6). Its request id is minted here, never taken from the caller's
    ``X-Request-ID``: that header is text the caller chose, of any length, and
    D6 keeps the caller's free text out of every line the server writes.
    """

    async def dispatch(self, request: Request, call_next: Callable) -> Response:
        caller_unlogged = is_unlogged_caller_path(request.url.path)

        # Get or generate request ID. An unlogged caller's own is never used.
        request_id = (
            str(uuid.uuid4())
            if caller_unlogged
            else request.headers.get("X-Request-ID", str(uuid.uuid4()))
        )

        # Clear any existing context vars from previous requests
        structlog.contextvars.clear_contextvars()

        # Bind request metadata to structlog context. Every line logged during
        # the request carries it, so the caller's address is left out on a
        # path whose caller is never logged.
        structlog.contextvars.bind_contextvars(
            request_id=request_id,
            method=request.method,
            path=request.url.path,
        )
        if not caller_unlogged:
            structlog.contextvars.bind_contextvars(
                client_host=request.client.host if request.client else None,
            )

        # Store request ID in request state for access in endpoints
        request.state.request_id = request_id

        # Log the request
        if not caller_unlogged:
            logger.info(
                "request_started",
                # Signed URLs carry their credential in the query string
                # (``signature``, ``X-Amz-Signature``...), so never log it raw.
                query_params=(
                    sanitize_query_params(dict(request.query_params))
                    if request.query_params
                    else None
                ),
            )

        # Process the request
        try:
            response = await call_next(request)
        except Exception as e:
            logger.exception(
                "request_failed", error=str(e), error_type=type(e).__name__
            )
            raise
        finally:
            # Clear context after request to prevent leakage to next request
            structlog.contextvars.clear_contextvars()

        # Add request ID to response headers
        response.headers["X-Request-ID"] = request_id

        # Log the response (rebind context since we cleared it)
        if not caller_unlogged:
            structlog.contextvars.bind_contextvars(request_id=request_id)
            logger.info("request_completed", status_code=response.status_code)
            structlog.contextvars.clear_contextvars()

        return response  # type: ignore[no-any-return]
