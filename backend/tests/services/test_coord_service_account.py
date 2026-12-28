"""``CoordServiceAccountClient.mint_device_token`` against the wire.

Most of the exchange endpoint's own tests replace ``mint_device_token``, so
they never see the URL it builds. These drive the real client over an
``httpx.MockTransport`` and assert the request coord would receive: coord
serves ``POST /devices/:device_id/service-mint`` with no ``/coord`` prefix, and
answers any other spelling 404 ``no_such_route``.
"""

from __future__ import annotations

import time

import httpx
import pytest

from app.services import coord_service_account as module
from app.services.coord_service_account import CoordServiceAccountClient

COORD_URL = "https://coord.test"
DEVICE_ID = "11111111-2222-4333-8444-555555555555"
USER_ID = "66666666-7777-4888-9999-aaaaaaaaaaaa"


@pytest.fixture
def requests_seen(monkeypatch: pytest.MonkeyPatch) -> list[httpx.Request]:
    """Serve coord's two routes in memory; record every request sent."""
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.path == "/coord/auth/service-token":
            return httpx.Response(
                200,
                json={
                    "token": "service-jwt",
                    "exp": int(time.time()) + 4 * 3600,
                    "sub": "service:web",
                },
            )
        if request.url.path == f"/devices/{DEVICE_ID}/service-mint":
            return httpx.Response(200, json={"token": "device-jwt"})
        return httpx.Response(404, json={"error": "no_such_route"})

    real = httpx.AsyncClient
    monkeypatch.setattr(
        module.httpx,
        "AsyncClient",
        lambda **kw: real(transport=httpx.MockTransport(handler), **kw),
    )
    return seen


@pytest.mark.asyncio
async def test_mint_device_token_posts_to_the_route_coord_serves(
    requests_seen: list[httpx.Request],
) -> None:
    client = CoordServiceAccountClient(COORD_URL, "admin-secret", "web")

    status, body = await client.mint_device_token(USER_ID, DEVICE_ID)

    mint = requests_seen[-1]
    assert mint.method == "POST"
    assert mint.url.path == "/devices/11111111-2222-4333-8444-555555555555/service-mint"
    assert mint.headers["Authorization"] == "Bearer service-jwt"
    assert mint.headers["X-Qontinui-User-Id"] == USER_ID
    assert (status, body) == (200, {"token": "device-jwt"})
