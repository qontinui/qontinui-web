"""The proxy a signed-in user's report on a landed change goes through.

``POST /api/v1/operations/lands/outcome`` forwards to coord's ``POST
/coord/lands/outcome``. coord decides from the credential whether a person or an
agent is reporting, so the load-bearing property is that coord receives the
caller's OWN bearer and project selection, byte for byte. The requests here run
the real ``get_tenant_id`` (only the identity lookup it makes is stubbed) and a
real ``httpx`` client over a mock transport, so the headers asserted are the
ones that would go on the wire.
"""

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

OPS = "app.api.v1.endpoints.operations"
URL = "/api/v1/operations/lands/outcome"
BODY = {"repo": "qontinui/qontinui-web", "pr_number": 412, "outcome": "failed"}
RECORDED = {
    "recorded": True,
    "repo": "qontinui/qontinui-web",
    "pr_number": 412,
    "head_sha": "a" * 40,
    "landed_sha": "b" * 40,
}
TENANT = "33333333-3333-3333-3333-333333333333"


def _post(answer, *, headers=None, body=None):
    """POST through the proxy; returns the response and what coord was sent."""
    from app.api.v1.endpoints.operations import router

    sent: list[httpx.Request] = []

    def coord(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        if isinstance(answer, Exception):
            raise answer
        return answer

    real_client = httpx.AsyncClient

    def client(**kwargs):
        return real_client(transport=httpx.MockTransport(coord), **kwargs)

    app = FastAPI()
    app.include_router(router, prefix="/api/v1/operations")
    identity = AsyncMock(return_value=SimpleNamespace(home_tenant_id=uuid4()))
    with (
        patch(f"{OPS}.get_coord_identity", identity),
        patch(f"{OPS}.httpx.AsyncClient", client),
    ):
        resp = TestClient(app).post(
            URL,
            json=BODY if body is None else body,
            headers={
                "Authorization": "Bearer the-persons-own-token",
                **(headers or {}),
            },
        )
    return resp, sent


def test_coord_gets_the_callers_own_bearer_project_and_body():
    resp, sent = _post(
        httpx.Response(200, json=RECORDED),
        headers={"X-Qontinui-Active-Tenant": TENANT},
    )

    assert resp.status_code == 200
    assert resp.json() == RECORDED
    assert len(sent) == 1
    assert sent[0].method == "POST"
    assert sent[0].url.path == "/coord/lands/outcome"
    assert sent[0].headers["authorization"] == "Bearer the-persons-own-token"
    assert sent[0].headers["x-qontinui-active-tenant"] == TENANT
    assert sent[0].headers["content-type"] == "application/json"
    assert json.loads(sent[0].content) == BODY


@pytest.mark.parametrize(
    ("status", "error"),
    [
        (400, "unknown_body_field"),
        (403, "reporter_unproven"),
        (404, "no_landed_change"),
        (409, "landed_commit_unproven"),
        (415, "unsupported_media_type"),
        (422, "invalid_request"),
        (503, "outcome_store_unavailable"),
    ],
)
def test_coords_refusal_reaches_the_page_as_coord_sent_it(status, error):
    refusal = {"error": error, "message": "nothing was recorded"}
    resp, sent = _post(httpx.Response(status, json=refusal))

    assert resp.status_code == status
    assert resp.json() == refusal
    assert len(sent) == 1


@pytest.mark.parametrize(
    ("failure", "status"),
    [
        (httpx.ConnectError("refused"), 502),
        (httpx.ReadTimeout("slow"), 504),
        (httpx.ReadError("cut"), 504),
    ],
)
def test_a_send_that_got_no_answer_is_never_a_success(failure, status):
    resp, _ = _post(failure)
    assert resp.status_code == status
