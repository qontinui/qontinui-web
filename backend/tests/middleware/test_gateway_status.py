"""A browser gets a 502 or 504 as a 500 that names the real status.

Cloudflare documents that it replaces an origin's 502 and 504 with a page of its
own, CORS headers included. ``GatewayStatusMiddleware`` sends those two as 500
with ``X-Qontinui-Status``, so a browser can read the status and the message. Plan
``2026-12-24-web-pages-name-the-real-cause``, D3.
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import pytest
from fastapi import WebSocket
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

ALLOWED_ORIGIN = "http://localhost:3000"
REQUEST_ID = "req-gateway-status"
STATUS_HEADER = "X-Qontinui-Status"

_STATUS_PATH = "/_test/gateway-status/{status}"
_FORGED_PATH = "/_test/gateway-status-forged/{status}"
_SOCKET_PATH = "/_test/gateway-status-socket"


@pytest.fixture(scope="module")
def client() -> Iterator[TestClient]:
    from app.main import app

    async def _status(status: int) -> JSONResponse:
        return JSONResponse(
            {"error": "UPSTREAM", "status": status},
            status_code=status,
            headers={"Retry-After": "7"},
        )

    async def _forged(status: int) -> JSONResponse:
        response = JSONResponse({"error": "OWN"}, status_code=status)
        response.headers["x-qontinui-status"] = "504"
        return response

    async def _socket(websocket: WebSocket) -> None:
        await websocket.accept()
        await websocket.send_text("open")
        await websocket.close()

    app.add_api_route(_STATUS_PATH, _status, methods=["GET"], response_model=None)
    app.add_api_route(_FORGED_PATH, _forged, methods=["GET"], response_model=None)
    app.add_api_websocket_route(_SOCKET_PATH, _socket)
    try:
        yield TestClient(app)
    finally:
        ours = {_STATUS_PATH, _FORGED_PATH, _SOCKET_PATH}
        app.router.routes[:] = [
            r for r in app.router.routes if getattr(r, "path", None) not in ours
        ]


def _get(client: TestClient, path: str, *, origin: str | None) -> Any:
    headers = {"X-Request-ID": REQUEST_ID}
    if origin is not None:
        headers["Origin"] = origin
    return client.get(path, headers=headers)


@pytest.mark.parametrize("status", [502, 504])
def test_a_browser_gets_a_500_that_names_the_status(
    client: TestClient, status: int
) -> None:
    response = _get(client, _STATUS_PATH.format(status=status), origin=ALLOWED_ORIGIN)

    assert response.status_code == 500
    assert response.headers.get_list(STATUS_HEADER) == [str(status)]
    assert response.json() == {"error": "UPSTREAM", "status": status}
    assert response.headers["retry-after"] == "7"
    assert response.headers["access-control-allow-origin"] == ALLOWED_ORIGIN
    assert response.headers["x-request-id"] == REQUEST_ID
    # A plain ASGI layer's header is outside the scan in
    # test_cors_expose_headers_cover_emitted.py, so it is asserted here.
    exposed = {
        name.strip().lower()
        for name in response.headers["access-control-expose-headers"].split(",")
    }
    assert STATUS_HEADER.lower() in exposed


@pytest.mark.parametrize("status", [502, 504])
def test_a_caller_that_is_not_a_browser_gets_the_status_itself(
    client: TestClient, status: int
) -> None:
    response = _get(client, _STATUS_PATH.format(status=status), origin=None)

    assert response.status_code == status
    assert STATUS_HEADER not in response.headers


@pytest.mark.parametrize("status", [200, 404, 413, 424, 500, 503])
def test_no_other_status_is_touched(client: TestClient, status: int) -> None:
    response = _get(client, _STATUS_PATH.format(status=status), origin=ALLOWED_ORIGIN)

    assert response.status_code == status
    assert STATUS_HEADER not in response.headers


@pytest.mark.parametrize(
    ("status", "answered", "named"), [(500, 500, []), (502, 500, ["502"])]
)
def test_only_the_layer_can_name_a_status(
    client: TestClient, status: int, answered: int, named: list[str]
) -> None:
    response = _get(client, _FORGED_PATH.format(status=status), origin=ALLOWED_ORIGIN)

    assert response.status_code == answered
    assert response.headers.get_list(STATUS_HEADER) == named


def test_the_access_log_keeps_the_real_status(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    logged: list[dict[str, Any]] = []
    monkeypatch.setattr(
        "app.middleware.logging_middleware.log_request",
        lambda **fields: logged.append(fields),
    )
    response = _get(client, _STATUS_PATH.format(status=504), origin=ALLOWED_ORIGIN)

    assert response.status_code == 500
    assert [entry["status_code"] for entry in logged] == [504]


def test_a_websocket_passes_through(client: TestClient) -> None:
    with client.websocket_connect(
        _SOCKET_PATH, headers={"Origin": ALLOWED_ORIGIN}
    ) as socket:
        assert socket.receive_text() == "open"
