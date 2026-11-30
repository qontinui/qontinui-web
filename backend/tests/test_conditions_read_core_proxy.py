"""The Regression Tests page's two read-core proxies forward to coord.

Plan ``2026-11-26-acceptance-results-are-not-kept-and-the-regression-tests-page-has-no-role-beside-ci``
Phase 14, step 1: ``GET /api/v1/conditions/items/{id}/history`` proxies coord's
``GET /coord/conditions/{id}/history`` and ``GET /api/v1/conditions/results``
proxies ``GET /coord/condition-results``. Only ``get_coord_identity`` and
``httpx.AsyncClient`` are patched, as in ``test_conditions_active_tenant.py``,
so the real ``get_tenant_id`` and ``_proxy_coord_get`` run.
"""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import UUID

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from tests._ops_patch import patch_ops

_HOME = UUID("11111111-1111-1111-1111-111111111111")


def _identity():
    from app.services.coord_identity import CoordIdentity, CoordTenant

    return CoordIdentity(
        operator_id=UUID("99999999-9999-9999-9999-999999999999"),
        home_tenant_id=_HOME,
        email="operator@example.com",
        roles=("developer",),
        tenants=(CoordTenant(tenant_id=_HOME, slug="home", roles=("developer",)),),
        is_admin=False,
    )


@pytest.fixture()
def client() -> TestClient:
    from app.api.v1.endpoints.conditions import router as conditions_router

    app = FastAPI()
    app.include_router(conditions_router, prefix="/api/v1/conditions")
    return TestClient(app)


def _get(client: TestClient, url: str, body: Any) -> tuple[Any, AsyncMock]:
    resp = MagicMock(spec=httpx.Response)
    resp.status_code = 200
    resp.json.return_value = body
    resp.text = "{}"

    instance = AsyncMock()
    instance.get.return_value = resp
    instance.__aenter__ = AsyncMock(return_value=instance)
    instance.__aexit__ = AsyncMock(return_value=False)

    with (
        patch_ops("get_coord_identity", new=AsyncMock(return_value=_identity())),
        patch("app.api.v1.endpoints.operations.httpx.AsyncClient") as mock_client,
    ):
        mock_client.return_value = instance
        response = client.get(url, headers={"Authorization": "Bearer cognito-token"})
    return response, instance


def test_history_proxies_to_coord_with_limit(client: TestClient):
    body = {"condition_id": "c1", "runs": [], "truncated": False, "limit": 5}
    response, instance = _get(
        client, "/api/v1/conditions/items/c1/history?limit=5", body
    )

    assert response.status_code == 200
    assert response.json() == body
    assert instance.get.call_args.args[0].endswith("/coord/conditions/c1/history")
    assert instance.get.call_args.kwargs["params"] == {"limit": 5}
    assert (
        instance.get.call_args.kwargs["headers"]["Authorization"]
        == "Bearer cognito-token"
    )


def test_history_without_limit_sends_no_query(client: TestClient):
    _, instance = _get(client, "/api/v1/conditions/items/c1/history", {})
    assert not instance.get.call_args.kwargs.get("params")


def test_results_forwards_only_the_filters_given(client: TestClient):
    body = {"checks": [], "truncated": False, "max_checks": 500, "recent_runs": 20}
    response, instance = _get(
        client,
        "/api/v1/conditions/results?parent_ref=REQ-1&kind=ingested-spec",
        body,
    )

    assert response.status_code == 200
    assert response.json() == body
    assert instance.get.call_args.args[0].endswith("/coord/condition-results")
    assert instance.get.call_args.kwargs["params"] == {
        "parent_ref": "REQ-1",
        "kind": "ingested-spec",
    }
