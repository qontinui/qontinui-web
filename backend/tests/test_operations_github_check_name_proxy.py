"""Tests for ``POST /operations/github/check-name`` and its published contract.

The route forwards coord's ``GET /coord/repos/availability`` body verbatim
(``_proxy_coord_verbatim`` returns a ``JSONResponse``, so FastAPI never
validates it against ``RepoNameCheckResponse``). The model therefore governs
only the PUBLISHED contract: the OpenAPI snapshots and ``generated-types.ts``.

Coord's body is ``json!({status, normalized_name, normalized_changed, reason})``
built from ``NameCheck`` (qontinui-coord ``repo_provision.rs``), whose
``normalized_name`` is ``Option<String>``: it is JSON ``null`` on both invalid
arms (a malformed owner, a malformed name), and ``normalized_changed`` is
always sent. These tests pin that, with literal coord bodies spelled out here
rather than any constant shared with the code under test. Plan
``2026-11-05-3518-follow-up-nits-in-the-runner-and-web``, Phase 2; coord
finding ``7a6f1a75-f999-4dba-a9bd-72c2be31be91``.
"""

from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

TEST_TENANT_ID = uuid4()
OPERATOR_BEARER = "operator-cognito-token"
CHECK_NAME_URL = "/api/v1/operations/github/check-name"

INVALID_OWNER_BODY = {
    "status": "invalid",
    "normalized_name": None,
    "normalized_changed": False,
    "reason": "owner must be a well-formed GitHub account login",
}
INVALID_NAME_BODY = {
    "status": "invalid",
    "normalized_name": None,
    "normalized_changed": False,
    "reason": "'.' and '..' are reserved names",
}


def _build_test_app() -> FastAPI:
    from app.api.deps import get_current_active_user_async
    from app.api.v1.endpoints import operations
    from app.api.v1.endpoints.operations import get_tenant_id
    from app.api.v1.endpoints.operations import router as operations_router

    app = FastAPI()
    user = MagicMock()
    user.id = uuid4()
    user.is_active = True

    async def _operator_tenant() -> UUID:
        # What the real `get_tenant_id` does for an authenticated operator:
        # capture the caller's Cognito bearer for forwarding, resolve a tenant.
        operations._caller_bearer.set(OPERATOR_BEARER)
        return TEST_TENANT_ID

    app.dependency_overrides[get_current_active_user_async] = lambda: user
    app.dependency_overrides[get_tenant_id] = _operator_tenant
    app.include_router(operations_router, prefix="/api/v1/operations")
    return app


def _model() -> type[Any]:
    from app.api.v1.endpoints.operations import RepoNameCheckResponse

    return RepoNameCheckResponse


@pytest.mark.parametrize(
    "body",
    [INVALID_OWNER_BODY, INVALID_NAME_BODY],
    ids=["invalid_owner", "invalid_name"],
)
def test_model_accepts_coords_null_name(body: dict[str, Any]) -> None:
    parsed = _model().model_validate(body)
    assert parsed.status == "invalid"
    assert parsed.normalized_name is None
    assert parsed.normalized_changed is False
    assert parsed.reason == body["reason"]


@pytest.mark.parametrize(
    "body",
    [
        {
            "status": "available",
            "normalized_name": "my-repo",
            "normalized_changed": False,
            "reason": None,
        },
        {
            "status": "taken",
            "normalized_name": "my-repo",
            "normalized_changed": False,
            "reason": None,
        },
        INVALID_OWNER_BODY,
        {
            "status": "owner_unbound",
            "normalized_name": "my-repo",
            "normalized_changed": False,
            "reason": None,
        },
        {
            "status": "repo_bound_to_another_tenant",
            "normalized_name": "my-repo",
            "normalized_changed": False,
            "reason": None,
        },
    ],
    ids=[
        "available",
        "taken",
        "invalid",
        "owner_unbound",
        "repo_bound_to_another_tenant",
    ],
)
def test_model_accepts_every_coord_status(body: dict[str, Any]) -> None:
    parsed = _model().model_validate(body)
    assert parsed.status == body["status"]
    assert parsed.normalized_name == body["normalized_name"]
    assert parsed.normalized_changed is body["normalized_changed"]


def test_model_carries_normalized_changed_true() -> None:
    parsed = _model().model_validate(
        {
            "status": "available",
            "normalized_name": "my-repo",
            "normalized_changed": True,
            "reason": None,
        }
    )
    assert parsed.normalized_changed is True
    assert parsed.normalized_name == "my-repo"


def test_openapi_publishes_nullable_name_and_normalized_changed() -> None:
    schemas = _build_test_app().openapi()["components"]["schemas"]
    props = schemas["RepoNameCheckResponse"]["properties"]

    name_variants = props["normalized_name"].get("anyOf", [])
    assert {"type": "null"} in name_variants, props["normalized_name"]

    assert "normalized_changed" in props, sorted(props)
    assert props["normalized_changed"]["type"] == "boolean"


def test_route_forwards_coords_null_name_body_verbatim() -> None:
    """Pins the runtime passthrough. This one passes on the pre-#2095 model too,
    because the route returns coord's ``JSONResponse`` unvalidated; it guards the
    forwarding, while the tests above guard the published model."""
    resp = MagicMock(spec=httpx.Response)
    resp.status_code = 200
    # A key the model lacks: a response_model-filtered route would drop it.
    coord_body = {**INVALID_OWNER_BODY, "coord_only_field": "kept"}
    resp.json.return_value = dict(coord_body)
    resp.text = ""
    resp.headers = httpx.Headers()

    request = AsyncMock(return_value=resp)
    patcher = patch("app.api.v1.endpoints.operations.httpx.AsyncClient")
    mock_client = patcher.start()
    try:
        instance = MagicMock()
        instance.request = request
        instance.__aenter__ = AsyncMock(return_value=instance)
        instance.__aexit__ = AsyncMock(return_value=False)
        mock_client.return_value = instance

        res = TestClient(_build_test_app()).post(
            CHECK_NAME_URL, json={"owner": "bad/owner", "name": "x"}
        )
    finally:
        patcher.stop()

    assert res.status_code == 200
    assert res.json() == coord_body

    assert request.await_count == 1
    args, kwargs = request.call_args
    method = kwargs.get("method", args[0] if args else None)
    url = kwargs.get("url", args[1] if len(args) > 1 else None)
    assert method == "GET"
    assert str(url).endswith("/coord/repos/availability")
    assert kwargs.get("params") == {"owner": "bad/owner", "name": "x"}
    assert kwargs["headers"]["Authorization"] == f"Bearer {OPERATOR_BEARER}"
