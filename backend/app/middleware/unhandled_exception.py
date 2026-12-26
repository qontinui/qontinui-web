"""Answers an exception no handler names, from inside the middleware stack.

Starlette runs an ``Exception`` handler in ServerErrorMiddleware, which wraps
every user middleware. Its answer therefore passes no CORS layer and no
request-id layer: a browser reports a CORS failure instead of the 500, and the
logging layer sees an exception instead of a response. This layer catches the
same exceptions near the routes, so the answer travels out like any other.

``general_exception_handler`` renders and logs the answer here and stays
registered as the backstop for what fails outside this layer. The exception is
captured for Sentry here, since an answered one no longer reaches the SDK's own
hooks around the app; the ERROR line it is logged with is an event of its own,
as every ERROR line is.
"""

from __future__ import annotations

import structlog
from starlette.requests import Request
from starlette.types import ASGIApp, Message, Receive, Scope, Send

import app.core.sentry_config as sentry_config
from app.middleware.error_handler import general_exception_handler

logger = structlog.get_logger(__name__)


class UnhandledExceptionMiddleware:
    """Pure ASGI: it holds nothing back, so a streamed answer still streams."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        started = False

        async def noting_send(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, receive, noting_send)
        except Exception as exc:
            if started:
                # The status has left; the server must cut the connection.
                raise
            request = Request(scope)
            response = await general_exception_handler(request, exc)
            _report(request, exc)
            await response(scope, receive, send)


def _report(request: Request, exc: Exception) -> None:
    """Send ``exc`` to Sentry. A failing report never costs the caller its
    answer."""
    try:
        sentry_config.capture_exception(
            exc, request_id=getattr(request.state, "request_id", None)
        )
    except Exception as failure:
        logger.warning("sentry_capture_failed", error_type=type(failure).__name__)
