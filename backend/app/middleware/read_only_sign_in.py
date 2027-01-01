"""The website's half of the read-only test sign-in: every change is refused.

Agents look at the live site's signed-in pages with a test user whose tokens come
from one Cognito app client (``COGNITO_READ_ONLY_AUDIENCES``). coord gives such a
token a read-only operator context and refuses every mutating method
(``COORD_OIDC_NONINTERACTIVE_AUDIENCES`` there). This middleware is the same rule
here, for the routes that never reach coord:

* a method other than ``GET``, ``HEAD`` and ``OPTIONS`` is answered ``403`` with
  ``"error": "read_only_sign_in"``;
* a WebSocket handshake is refused, because a live connection carries changes that
  no method names.

The client id is read WITHOUT checking the signature, which is safe here because
the answer can only refuse. A forged token that names this client is refused one
step earlier than it would have been. A real token of this client cannot hide the
name, because a changed claim breaks the signature that every door checks.

A request is refused when ANY token it carries is a read-only one. Which carrier a
route reads first is that route's affair (the HTTP dependency takes the cookie
before the header, a socket the header before the cookie), and repeating that order
here would open a gap on the day one of them changes.
"""

from __future__ import annotations

from collections.abc import Collection, Iterator

import jwt
import structlog
from starlette.requests import HTTPConnection, Request
from starlette.types import ASGIApp, Receive, Scope, Send
from starlette.websockets import WebSocketClose

from app.core.refusal import NextActionKind, RefusalCode, refusal_error
from app.middleware.error_handler import http_exception_handler

logger = structlog.get_logger(__name__)

#: The ``error`` of the refusal, and the reason a refused socket closes with.
READ_ONLY_SIGN_IN = "read_only_sign_in"

_READING_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})

#: No signed token is this short: an RS256 signature alone has 342 characters.
_SHORTEST_TOKEN = 100


def _carried_tokens(connection: HTTPConnection) -> Iterator[str]:
    """Every token of the request's headers, cookies and address a route may read.

    Not its body: one route takes a second token there (``POST
    /auth/identities/link``), and only from a caller who is signed in with a first.
    """
    for value in connection.headers.getlist("authorization"):
        scheme, _, token = value.strip().partition(" ")
        if scheme.lower() == "bearer":
            yield token.strip()
    if cookie := connection.cookies.get("access_token"):
        yield cookie
    if connection.scope["type"] == "websocket":
        # The carriers of `app.api.deps.resolve_ws_bearer` that only sockets have.
        yield from connection.scope.get("subprotocols") or ()
        yield from connection.query_params.getlist("token")


def _named_clients(token: str) -> set[str]:
    """The app clients a token names, unverified; empty for anything not a JWT."""
    if len(token) < _SHORTEST_TOKEN or token.count(".") != 2:
        # A socket handshake may offer tens of thousands of words, and decoding
        # each of them would hold up every other request.
        return set()
    try:
        claims = jwt.decode(token, options={"verify_signature": False})
    except (jwt.PyJWTError, ValueError, RecursionError):
        return set()
    audience = claims.get("aud")
    named = [*audience] if isinstance(audience, list) else [audience]
    named.append(claims.get("client_id"))
    return {name for name in named if isinstance(name, str)}


class ReadOnlySignInMiddleware:
    """Refuses every change asked for with a token of ``read_only_audiences``."""

    def __init__(self, app: ASGIApp, read_only_audiences: Collection[str]):
        self.app = app
        self.read_only_audiences = frozenset(read_only_audiences)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if not self._is_refused(scope):
            await self.app(scope, receive, send)
            return
        logger.warning(
            "read_only_sign_in_refused",
            connection=scope["type"],
            method=scope.get("method"),
            path=scope["path"],
        )
        if scope["type"] == "websocket":
            await WebSocketClose(code=1008, reason=READ_ONLY_SIGN_IN)(
                scope, receive, send
            )
            return
        response = await http_exception_handler(
            Request(scope),
            refusal_error(
                403,
                RefusalCode.permission_denied,
                NextActionKind.none_terminal,
                "This sign-in can only look. It cannot change anything.",
                discriminator=READ_ONLY_SIGN_IN,
                error_code=READ_ONLY_SIGN_IN,
            ),
        )
        await response(scope, receive, send)

    def _is_refused(self, scope: Scope) -> bool:
        if scope["type"] == "http":
            if scope["method"] in _READING_METHODS:
                return False
        elif scope["type"] != "websocket":
            return False
        return any(
            self.read_only_audiences & _named_clients(token)
            for token in _carried_tokens(HTTPConnection(scope))
        )
