"""What the API says while coord issues web no service token.

Plan ``2026-12-29-devops-web-cannot-start-while-coord-does-not-answer``: the
five handlers that need the token answer 503, and ``/api/v1/health`` shows it.
The client is the real singleton; only its mint is replaced.
"""

from __future__ import annotations

from collections.abc import Callable
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.services import coord_service_account as module
from app.services.coord_service_account import (
    CoordServiceTokenError,
    CoordServiceTokenRefusedError,
    CoordServiceTokenUnavailableError,
    coord_service_account,
)

_ID = UUID("11111111-2222-4333-8444-555555555555")
_COORD_WORDS = "coord-said-this"


@pytest.fixture
def mint(monkeypatch: pytest.MonkeyPatch) -> AsyncMock:
    """The bridge on, with no token and a mint that fails as told."""
    mint = AsyncMock(side_effect=CoordServiceTokenUnavailableError(_COORD_WORDS))
    monkeypatch.setattr(coord_service_account, "_admin_secret", "test-secret")
    monkeypatch.setattr(coord_service_account, "_token", None)
    monkeypatch.setattr(coord_service_account, "_exp", 0)
    monkeypatch.setattr(coord_service_account, "_failure", None)
    monkeypatch.setattr(coord_service_account, "_mint", mint)
    return mint


@pytest.fixture
def app(monkeypatch: pytest.MonkeyPatch) -> FastAPI:
    from app.api.deps import get_async_db, get_current_active_user_async
    from app.api.v1.endpoints import devices, health, overlord_labels, pair_codes
    from app.api.v1.endpoints.operations import require_coord_tenant_admin_target
    from app.crud import device_crud
    from app.middleware.error_handler import http_exception_handler

    row = SimpleNamespace(
        bound_device_id=None,
        delivered_at=None,
        issued_by_user_id=_ID,
        tenant_id=_ID,
        redeemed_at=None,
    )
    monkeypatch.setattr(
        pair_codes.pair_code_crud, "get_redeemable", AsyncMock(return_value=row)
    )
    monkeypatch.setattr(
        device_crud, "get_credential_revoked_at", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(devices, "get_coord_identity", AsyncMock())
    monkeypatch.setattr(devices.dmk_crud, "bump_last_used", AsyncMock())

    app = FastAPI()
    app.add_exception_handler(StarletteHTTPException, http_exception_handler)  # type: ignore[arg-type]
    app.include_router(pair_codes.router, prefix="/devices/pair-codes")
    app.include_router(devices.router, prefix="/devices")
    app.include_router(overlord_labels.router, prefix="/overlord")
    app.include_router(health.router)
    app.dependency_overrides[get_async_db] = lambda: MagicMock(
        execute=AsyncMock(), commit=AsyncMock()
    )
    app.dependency_overrides[get_current_active_user_async] = lambda: MagicMock(id=_ID)
    app.dependency_overrides[require_coord_tenant_admin_target] = lambda: _ID
    app.dependency_overrides[devices.get_authenticated_device_credential] = lambda: (
        SimpleNamespace(device_id=_ID, owner_user_id=_ID, dmk_prefix="dmk_x")
    )
    return app


@pytest.fixture
def client(app: FastAPI) -> TestClient:
    return TestClient(app)


def _exchange(c: TestClient) -> httpx.Response:
    return c.post(f"/devices/{_ID}/machine-credential/exchange")


_HANDLERS: dict[str, tuple[Callable[[TestClient], httpx.Response], str]] = {
    "pair_confirm": (
        lambda c: c.post(
            "/devices/pair-confirm", json={"state": "s" * 36, "device_id": str(_ID)}
        ),
        "SERVICE_UNAVAILABLE",
    ),
    "exchange": (_exchange, "SERVICE_UNAVAILABLE"),
    "pair_code_redeem": (
        lambda c: c.post(
            "/devices/pair-codes/ABCDEF/redeem",
            json={"device_id": str(_ID), "hostname": "box"},
        ),
        "SERVICE_UNAVAILABLE",
    ),
    "overlord_label": (
        lambda c: c.post(
            "/overlord/labels",
            json={
                "intervention_id": str(_ID),
                "label_kind": "class",
                "operator_label": "B",
            },
        ),
        "coord_service_token_unavailable",
    ),
    "overlord_ledger": (
        lambda c: c.get("/overlord/interventions"),
        "coord_service_token_unavailable",
    ),
}


@pytest.mark.parametrize("handler", _HANDLERS)
@pytest.mark.parametrize(
    ("failure", "says"),
    [
        (CoordServiceTokenUnavailableError, "did not issue"),
        (CoordServiceTokenRefusedError, "refused this server a service token"),
    ],
)
def test_a_handler_without_the_token_answers_503(
    client: TestClient,
    mint: AsyncMock,
    handler: str,
    failure: type[CoordServiceTokenError],
    says: str,
) -> None:
    mint.side_effect = failure(_COORD_WORDS)
    call, error = _HANDLERS[handler]
    resp = call(client)

    assert resp.status_code == 503, resp.text
    # A refusal needs an administrator; trying again cannot help.
    refused = failure is CoordServiceTokenRefusedError
    assert resp.headers.get("Retry-After") == (None if refused else "10")
    assert resp.json()["error"] == error
    assert says in resp.json()["message"]
    assert "nothing was sent" in resp.json()["message"]
    assert _COORD_WORDS not in resp.text
    assert "COORD_ADMIN_SECRET" not in resp.text
    mint.assert_awaited_once()


@pytest.mark.parametrize(
    ("error", "status"),
    [
        (httpx.ReadTimeout("slow"), 504),
        (httpx.ConnectTimeout("slow"), 504),
        (httpx.ConnectError("refused"), 502),
    ],
)
def test_the_exchange_names_a_coord_that_stalls_after_the_token(
    client: TestClient,
    mint: AsyncMock,
    monkeypatch: pytest.MonkeyPatch,
    error: Exception,
    status: int,
) -> None:
    monkeypatch.setattr(coord_service_account, "_token", "service-jwt")
    monkeypatch.setattr(coord_service_account, "_exp", 2**40)

    def fail(_: httpx.Request) -> httpx.Response:
        raise error

    real = httpx.AsyncClient
    monkeypatch.setattr(
        module.httpx,
        "AsyncClient",
        lambda **kw: real(transport=httpx.MockTransport(fail), **kw),
    )
    resp = _exchange(client)
    assert resp.status_code == status
    assert resp.headers["Retry-After"] == "10"
    body = resp.json()
    if status == 504:
        assert body["error"] == "GATEWAY_TIMEOUT"
        assert body["message"] == "Coord did not respond in time. Retry shortly."
    else:
        assert body["message"] == "Coord unreachable."
        refusal = body["refusal"]
        assert refusal["code"] == "upstream_unavailable"
        assert refusal["next_action"] == {"kind": "retry_later", "retry_after_s": 10}
        assert (
            refusal["discriminator"] == "machine_credential_exchange_coord_unreachable"
        )
    mint.assert_not_awaited()


@pytest.mark.parametrize(
    ("failure", "reason"),
    [
        (None, "unanswered"),
        (CoordServiceTokenUnavailableError, "unanswered"),
        (CoordServiceTokenRefusedError, "refused"),
    ],
)
def test_health_shows_a_missing_token_and_stays_200(
    client: TestClient,
    mint: AsyncMock,
    monkeypatch: pytest.MonkeyPatch,
    failure: type[CoordServiceTokenError] | None,
    reason: str,
) -> None:
    if failure is not None:
        monkeypatch.setattr(
            coord_service_account,
            "_failure",
            module._MintFailure(failure, _COORD_WORDS, 0.0),
        )
    resp = client.get("/health")
    checks = resp.json()["checks"]
    assert resp.status_code == 200
    assert resp.json()["status"] == "degraded"
    assert checks["coord_service_token"] == "degraded"
    assert checks["coord_service_token_reason"] == reason
    assert checks["coord_service_token_since"].endswith("+00:00")
    assert _COORD_WORDS not in resp.text
    mint.assert_not_awaited()

    live, ready = client.get("/health/live"), client.get("/health/ready")
    assert (live.status_code, live.json()["status"]) == (200, "healthy")
    assert (ready.status_code, ready.json()["status"]) == (200, "healthy")
    assert "coord_service_token" not in live.text + ready.text


def test_health_with_a_token_or_without_the_secret(
    client: TestClient, mint: AsyncMock, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(coord_service_account, "_token", "service-jwt")
    monkeypatch.setattr(coord_service_account, "_exp", 2**40)
    body = client.get("/health").json()
    checks = body["checks"]
    assert body["status"] == "healthy"
    assert checks["coord_service_token"] == "healthy"
    assert "coord_service_token_reason" not in checks

    monkeypatch.setattr(coord_service_account, "_admin_secret", None)
    body = client.get("/health").json()
    checks = body["checks"]
    assert body["status"] == "healthy"
    assert checks["coord_service_token"] == "disabled"
    assert "coord_service_token_since" not in checks


def test_health_keeps_unhealthy_for_a_dead_database(
    app: FastAPI, client: TestClient, mint: AsyncMock
) -> None:
    from app.api.deps import get_async_db

    app.dependency_overrides[get_async_db] = lambda: MagicMock(
        execute=AsyncMock(side_effect=OSError("down"))
    )
    resp = client.get("/health")
    assert (resp.status_code, resp.json()["status"]) == (503, "unhealthy")
    assert resp.json()["checks"]["coord_service_token"] == "degraded"
