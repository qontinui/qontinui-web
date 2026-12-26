"""Sends a browser a 502 or 504 as a 500 that names the real status.

Cloudflare, the proxy in front of the deployed API, documents that it answers a
502 and a 504 from the origin with a page of its own (not yet observed on this
site). The message, the request id and the CORS headers this backend sent then
never reach the page that asked. This layer sends those two as 500 with ``X-Qontinui-Status``, and
the site's HTTP client (``frontend/src/services/http-client.ts``) restores the
status from it.

500 and not 503: from the runner relay, 503 means one thing, that the runner
is not connected.

Only a request that carries an ``Origin`` is answered this way. The runner, the
mobile app and scripts send none and see the status itself. So does a page's
same-origin GET, which carries no ``Origin`` either, and the access log, because
the logging layer sits inside this one.
"""

from __future__ import annotations

from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

#: The frontend reads the same name (``frontend/src/lib/errors/``).
GATEWAY_STATUS_HEADER = "X-Qontinui-Status"

_REPLACED_STATUSES = frozenset({502, 504})


class GatewayStatusMiddleware:
    """Pure ASGI: it rewrites only the start of a response."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        from_browser = "origin" in Headers(scope=scope)

        async def naming_send(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                # Whatever a route or a proxied answer put there is not this
                # layer's word.
                del headers[GATEWAY_STATUS_HEADER]
                if from_browser and message["status"] in _REPLACED_STATUSES:
                    headers[GATEWAY_STATUS_HEADER] = str(message["status"])
                    message["status"] = 500
            await send(message)

        await self.app(scope, receive, naming_send)
