"""``GET /api/v1/devices/connections`` serves a page plus the full match count."""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.deps import get_async_db, get_current_active_user_async
from app.api.v1.endpoints import devices

USER = UUID("11111111-1111-4111-8111-111111111111")
DEVICE = UUID("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")


def test_connections_page_carries_the_total(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: dict[str, Any] = {}

    async def fake_history(
        _db: object, user_id: UUID, **kwargs: Any
    ) -> tuple[list[SimpleNamespace], int]:
        seen.update(kwargs, user_id=user_id)
        row = SimpleNamespace(
            id=7,
            device_id=DEVICE,
            user_id=USER,
            connected_at=datetime(2026, 12, 1, tzinfo=UTC),
            disconnected_at=None,
            duration_seconds=None,
            ip_address=None,
            project_id=None,
            session_id=None,
        )
        return [row], 60

    monkeypatch.setattr(
        devices.device_connection_crud, "get_connection_history", fake_history
    )
    app = FastAPI()
    app.include_router(devices.router, prefix="/devices")
    app.dependency_overrides[get_async_db] = lambda: None
    app.dependency_overrides[get_current_active_user_async] = lambda: SimpleNamespace(
        id=USER
    )

    response = TestClient(app).get(
        "/devices/connections", params={"device_id": str(DEVICE), "limit": 1}
    )

    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"connections", "total"}
    assert body["total"] == 60
    assert [c["device_id"] for c in body["connections"]] == [str(DEVICE)]
    assert seen == {"user_id": USER, "device_id": DEVICE, "limit": 1, "offset": 0}
