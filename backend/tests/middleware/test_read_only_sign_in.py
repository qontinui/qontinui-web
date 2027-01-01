"""The read-only test sign-in can look at the website and change nothing on it.

Driven through the REAL app, so what is tested is the order of its middleware, its
settings and its routes as they are configured, and not a copy of them. Nothing here
needs a database: a refusal is answered before any route runs.
"""

from __future__ import annotations

import base64
import json
import time
from collections.abc import Callable
from typing import Any

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.core.config import Settings, settings
from app.main import app
from app.middleware.read_only_sign_in import ReadOnlySignInMiddleware
from app.services.cognito_jwks import CognitoJWKSClient, cognito_jwks_client

_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
_READ_ONLY_CLIENT = settings.cognito_read_only_audiences_list[0]
_OTHER_CLIENT = "another-app-client"

#: No route answers here: whatever gets past the filter is a 404.
_NO_ROUTE = f"{settings.API_V1_STR}/no-such-route"


def _token(
    client: str, *, kind: str = "id", key_id: str | None = "test-key", **claims: Any
) -> str:
    """A token shaped like Cognito's: an ID token names its client in ``aud``, an
    access token in ``client_id``."""
    named = {"aud": client} if kind == "id" else {"client_id": client}
    return jwt.encode(
        {
            "iss": "https://issuer.test/pool",
            "sub": "a-user",
            "token_use": kind,
            "exp": int(time.time()) + 600,
            **named,
            **claims,
        },
        _KEY,
        algorithm="RS256",
        headers={"kid": key_id} if key_id else None,
    )


def _in_header(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _in_cookie(token: str) -> dict[str, str]:
    return {"Cookie": f"access_token={token}"}


async def _ask(
    method: str, path: str, headers: dict[str, str] | list[tuple[str, str]]
) -> httpx.Response:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://localhost"
    ) as client:
        return await client.request(method, path, headers=headers)


# --- changes over HTTP ------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE", "PURGE"])
@pytest.mark.parametrize("kind", ["id", "access"])
@pytest.mark.parametrize("carry", [_in_header, _in_cookie])
async def test_a_change_is_refused(
    method: str, kind: str, carry: Callable[[str], dict[str, str]]
) -> None:
    answer = await _ask(method, _NO_ROUTE, carry(_token(_READ_ONLY_CLIENT, kind=kind)))

    assert answer.status_code == 403
    body = answer.json()
    assert body["error"] == "read_only_sign_in"
    assert body["refusal"]["code"] == "permission_denied"
    # It went through the layers that log an answer and name its request.
    assert answer.headers["x-request-id"]


@pytest.mark.asyncio
async def test_a_route_that_exists_is_refused_before_it_runs() -> None:
    """Past the filter this one answers 401, because its token is not genuine.

    That token names no key, so the check ends before it would fetch the keys of the
    sign-in service over the network.
    """
    path = f"{settings.API_V1_STR}/users/me"
    refused = await _ask("PUT", path, _in_header(_token(_READ_ONLY_CLIENT)))
    passed = await _ask("PUT", path, _in_header(_token(_OTHER_CLIENT, key_id=None)))

    assert (refused.status_code, passed.status_code) == (403, 401)
    assert refused.json()["error"] == "read_only_sign_in"


@pytest.mark.asyncio
async def test_every_configured_read_only_client_is_refused() -> None:
    assert settings.cognito_read_only_audiences_list
    for client in settings.cognito_read_only_audiences_list:
        answer = await _ask("POST", _NO_ROUTE, _in_header(_token(client)))
        assert answer.json()["error"] == "read_only_sign_in", client


@pytest.mark.asyncio
async def test_one_read_only_token_among_several_is_enough() -> None:
    """A route that reads the other carrier first must not be a way around it."""
    read_only, other = _token(_READ_ONLY_CLIENT), _token(_OTHER_CLIENT)

    for headers in (
        {**_in_cookie(other), **_in_header(read_only)},
        {**_in_cookie(read_only), **_in_header(other)},
        [*_in_header(other).items(), *_in_header(read_only).items()],
    ):
        answer = await _ask("POST", _NO_ROUTE, headers)
        assert answer.status_code == 403, headers


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("method", "status"), [("GET", 200), ("HEAD", 405), ("OPTIONS", 405)]
)
async def test_looking_gets_the_answer_of_the_route(method: str, status: int) -> None:
    """``/`` has a GET route only, so the 405s are the router's and not the filter's."""
    answer = await _ask(method, "/", _in_header(_token(_READ_ONLY_CLIENT)))
    assert answer.status_code == status


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "headers",
    [
        {},
        _in_header(_token(_OTHER_CLIENT)),
        _in_header(_token(_OTHER_CLIENT, kind="access")),
        # The name of the client anywhere else is not a sign-in with it.
        _in_header(_token(_OTHER_CLIENT, name=_READ_ONLY_CLIENT)),
        {"Authorization": f"Basic {_token(_READ_ONLY_CLIENT)}"},
        # Nothing that could be read as a token.
        {"Authorization": "Bearer"},
        {"Authorization": "Bearer not-a-token"},
        {"Authorization": "Bearer a.b.c"},
    ],
)
async def test_any_other_caller_passes_the_filter(headers: dict[str, str]) -> None:
    answer = await _ask("POST", _NO_ROUTE, headers)
    assert answer.status_code == 404


def _unsigned(claims: Any) -> str:
    def part(value: Any) -> str:
        raw = json.dumps(value).encode()
        return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()

    # As long as an RS256 signature, so that the filter takes it for a token.
    return f"{part({'alg': 'RS256', 'kid': 'x'})}.{part(claims)}.{'c2ln' * 86}"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("claims", "status"),
    [
        ({"aud": ["x", _READ_ONLY_CLIENT]}, 403),
        ({"aud": [{"a": 1}, None, 7]}, 404),
        ({"aud": {"a": _READ_ONLY_CLIENT}}, 404),
        ({"client_id": [_READ_ONLY_CLIENT]}, 404),
        ({}, 404),
        ([_READ_ONLY_CLIENT], 404),
    ],
)
async def test_odd_claims_never_break_a_request(claims: Any, status: int) -> None:
    answer = await _ask("POST", _NO_ROUTE, _in_header(_unsigned(claims)))
    assert answer.status_code == status


# --- live connections -------------------------------------------------------


@pytest.mark.parametrize(
    "connect",
    [
        lambda token: {"headers": _in_header(token)},
        lambda token: {"headers": _in_cookie(token)},
        lambda token: {"subprotocols": ["qontinui.bearer", token]},
        lambda token: {"params": {"token": token}},
    ],
    ids=["header", "cookie", "subprotocol", "query"],
)
def test_a_live_connection_is_refused(
    connect: Callable[[str], dict[str, Any]],
) -> None:
    client = TestClient(app, base_url="http://localhost")

    with pytest.raises(WebSocketDisconnect) as refused:
        with client.websocket_connect(
            "/no-such-socket", **connect(_token(_READ_ONLY_CLIENT))
        ):
            pass
    assert (refused.value.code, refused.value.reason) == (1008, "read_only_sign_in")

    # The same connection with another client's token gets past the filter, to the
    # router, which has no such socket.
    with pytest.raises(WebSocketDisconnect) as passed:
        with client.websocket_connect(
            "/no-such-socket", **connect(_token(_OTHER_CLIENT))
        ):
            pass
    assert passed.value.reason != "read_only_sign_in"


# --- accepted for looking, and never without the refusal ---------------------


@pytest.mark.asyncio
async def test_a_read_only_client_is_accepted_for_looking() -> None:
    """The real verifier, with the audiences the running app was built with."""
    public = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(_KEY.public_key()))

    class _Keys(CognitoJWKSClient):
        async def _fetch_jwks(self) -> dict[str, Any]:
            return {"keys": [{**public, "kid": "test-key", "alg": "RS256"}]}

    verifier = _Keys(
        issuer="https://issuer.test/pool",
        allowed_audiences=cognito_jwks_client._allowed_audiences,
    )
    for client in settings.cognito_read_only_audiences_list:
        claims = await verifier.verify_token(_token(client))
        assert claims["aud"] == client


def test_what_is_accepted_as_read_only_is_what_is_refused() -> None:
    """One setting feeds both, so a client cannot be let in without the refusal."""
    configured = Settings(
        COGNITO_ALLOWED_AUDIENCES="web, mobile",
        COGNITO_READ_ONLY_AUDIENCES=" looker ,, second-looker",
    )
    assert configured.cognito_read_only_audiences_list == ["looker", "second-looker"]
    assert configured.cognito_allowed_audiences_list == [
        "web",
        "mobile",
        "looker",
        "second-looker",
    ]

    # An empty list means "accept every client" to the verifier, so it stays empty:
    # with the read-only clients alone on it, nobody else could sign in.
    for unset in ("", " , "):
        open_to_all = Settings(COGNITO_ALLOWED_AUDIENCES=unset)
        assert open_to_all.cognito_read_only_audiences_list
        assert open_to_all.cognito_allowed_audiences_list == []

    [filter_] = [m for m in app.user_middleware if m.cls is ReadOnlySignInMiddleware]
    assert (
        filter_.kwargs["read_only_audiences"]
        == settings.cognito_read_only_audiences_list
    )


def test_every_layer_that_reports_an_answer_wraps_the_filter() -> None:
    """Starlette lists the outermost layer first."""
    names = [m.cls.__name__ for m in app.user_middleware]
    inside = names.index("ReadOnlySignInMiddleware")
    for wrapper in ("CORSMiddleware", "RequestIDMiddleware", "LoggingMiddleware"):
        assert names.index(wrapper) < inside, names
    assert inside < names.index("BodyLimitMiddleware"), names
