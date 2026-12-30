"""The agent-question POLICY-VOID respond proxy.

Plan ``2026-12-02-operator-questions-carry-a-policy-void-and-the-question-page-answers-it``
(D4). ``POST /operations/agent-questions/{id}/policy-void/respond`` forwards to
coord's ``/coord/agent-questions/{id}/policy-void/respond``. A non-``none``
choice there opens a PENDING policy proposal, so this door is gated on tenant
admin exactly as the proposal doors are.

Pinned here:

* a non-admin is REFUSED (403) and nothing is POSTed to coord;
* an admin's ``choice`` and ``note`` are forwarded, and
  ``responded_by_operator`` is the AUTHENTICATED user;
* the body is validated web-side: a client-supplied ``responded_by_operator``
  or any other extra key, a ``choice`` that is not ``none`` or an index in
  ASCII digits, or a ``note`` that is not a string or is over coord's cap is a
  422 and reaches no coord;
* ``choice`` is forwarded stripped;
* an absent ``note`` is not invented;
* the admin check runs in the ACTIVE tenant (a Developer there is refused even
  when they administer another tenant);
* coord's 409 (already answered) / 422 (bad choice) pass through;
* ``question_id`` is a UUID — a malformed one is a 422 and reaches no coord.

Same harness as ``test_operations_agent_question_respond_proxy.py``: a bare
FastAPI app and a mocked ``httpx.AsyncClient``; ``require_coord_tenant_admin``
is NOT overridden, so its real semantics run against a patched
``get_coord_identity``.
"""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock, patch
from uuid import UUID

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from tests._ops_patch import patch_ops

TENANT = UUID("11111111-1111-1111-1111-111111111111")
OTHER_TENANT = UUID("22222222-2222-2222-2222-222222222222")
USER_ID = UUID("99999999-9999-9999-9999-999999999999")
USER_EMAIL = "real-operator@example.com"
QID = "00000000-0000-0000-0000-00000000e002"
RESPOND = f"/api/v1/operations/agent-questions/{QID}/policy-void/respond"


def _identity(*, admin: bool, other_tenant_roles: tuple[str, ...] | None = None):
    from app.services.coord_identity import CoordIdentity, CoordTenant

    roles = ("admin",) if admin else ("developer",)
    tenants = [CoordTenant(tenant_id=TENANT, slug="t", roles=roles)]
    if other_tenant_roles is not None:
        tenants.append(
            CoordTenant(tenant_id=OTHER_TENANT, slug="o", roles=other_tenant_roles)
        )
    return CoordIdentity(
        operator_id=USER_ID,
        home_tenant_id=TENANT,
        email=USER_EMAIL,
        roles=roles,
        tenants=tuple(tenants),
        is_admin=admin or bool(other_tenant_roles and "admin" in other_tenant_roles),
    )


def _client() -> TestClient:
    from app.api.deps import get_current_active_user_async
    from app.api.v1.endpoints.operations import router as operations_router

    app = FastAPI()
    user = MagicMock()
    user.id = USER_ID
    user.email = USER_EMAIL
    user.is_active = True
    user.is_superuser = False
    app.dependency_overrides[get_current_active_user_async] = lambda: user
    app.include_router(operations_router, prefix="/api/v1/operations")
    return TestClient(app, raise_server_exceptions=False)


def _resp(status: int = 200, json_data=None) -> MagicMock:
    r = MagicMock(spec=httpx.Response)
    r.status_code = status
    r.json.return_value = json_data
    r.text = str(json_data) if json_data is not None else ""
    r.headers = {}
    return r


def _run(
    body: dict,
    *,
    admin: bool,
    identity=None,
    post_response: MagicMock | None = None,
    path: str = RESPOND,
):
    with (
        patch("app.api.v1.endpoints.operations.httpx.AsyncClient") as MockClient,
        patch_ops(
            "get_coord_identity",
            new=AsyncMock(return_value=identity or _identity(admin=admin)),
        ),
    ):
        instance = AsyncMock()
        instance.__aenter__ = AsyncMock(return_value=instance)
        instance.__aexit__ = AsyncMock(return_value=False)
        MockClient.return_value = instance
        instance.post.return_value = post_response or _resp(
            json_data={"question_id": QID, "policy_void_response": "none"}
        )
        resp = _client().post(path, json=body)
    return resp, instance


def test_non_admin_is_refused_and_nothing_reaches_coord():
    resp, instance = _run({"choice": "none"}, admin=False)
    assert resp.status_code == 403
    assert "not_coord_tenant_admin" in resp.text
    instance.post.assert_not_called()


def test_admin_choice_is_forwarded_with_the_authenticated_identity():
    resp, instance = _run(
        {"choice": "1", "note": "fill it"},
        admin=True,
    )
    assert resp.status_code == 200, resp.text
    instance.post.assert_called_once()
    assert instance.post.call_args.args[0].endswith(
        f"/coord/agent-questions/{QID}/policy-void/respond"
    )
    assert instance.post.call_args.kwargs["json"] == {
        "choice": "1",
        "note": "fill it",
        "responded_by_operator": USER_EMAIL,
    }
    assert resp.json()["policy_void_response"] == "none"


def test_an_absent_note_is_not_invented():
    resp, instance = _run({"choice": "none"}, admin=True)
    assert resp.status_code == 200, resp.text
    assert instance.post.call_args.kwargs["json"] == {
        "choice": "none",
        "responded_by_operator": USER_EMAIL,
    }


def test_admin_of_another_tenant_is_refused_in_the_active_one():
    resp, instance = _run(
        {"choice": "none"},
        admin=False,
        identity=_identity(admin=False, other_tenant_roles=("admin",)),
    )
    assert resp.status_code == 403
    instance.post.assert_not_called()


@pytest.mark.parametrize("status", [409, 422, 404])
def test_coord_refusals_pass_through(status):
    resp, instance = _run(
        {"choice": "0"},
        admin=True,
        post_response=_resp(status, {"error": "refused"}),
    )
    assert resp.status_code == status, resp.text
    instance.post.assert_called_once()


def test_malformed_question_id_is_422_and_reaches_no_coord():
    resp, instance = _run(
        {"choice": "none"},
        admin=True,
        path="/api/v1/operations/agent-questions/not-a-uuid/policy-void/respond",
    )
    assert resp.status_code == 422
    instance.post.assert_not_called()


@pytest.mark.parametrize(
    "body",
    [
        {"choice": "none", "responded_by_operator": "spoofed@example.com"},
        {"choice": "none", "tenant_id": str(OTHER_TENANT)},
        {},
        {"choice": ""},
        {"choice": "   "},
        {"choice": 1},
        {"choice": "none", "note": 5},
        {"choice": "suggestion:0"},
        {"choice": "-1"},
        {"choice": "1.0"},
        {"choice": "abc"},
        {"choice": "\u0661"},
        {"choice": "none", "note": "x" * 4001},
    ],
    ids=[
        "spoofed-operator",
        "extra-key",
        "no-choice",
        "empty",
        "blank",
        "int",
        "note-int",
        "stored-form",
        "negative",
        "decimal",
        "word",
        "non-ascii-digit",
        "note-too-long",
    ],
)
def test_invalid_body_is_422_and_reaches_no_coord(body):
    resp, instance = _run(body, admin=True)
    assert resp.status_code == 422, resp.text
    instance.post.assert_not_called()


@pytest.mark.parametrize(
    ("sent", "forwarded"), [(" 1 ", "1"), (" none ", "none"), ("10", "10")]
)
def test_choice_is_forwarded_stripped(sent, forwarded):
    resp, instance = _run({"choice": sent}, admin=True)
    assert resp.status_code == 200, resp.text
    assert instance.post.call_args.kwargs["json"]["choice"] == forwarded


def test_a_note_at_the_cap_once_trimmed_is_forwarded():
    resp, instance = _run({"choice": "none", "note": f"  {'x' * 4000}  "}, admin=True)
    assert resp.status_code == 200, resp.text
    assert instance.post.call_args.kwargs["json"]["note"].strip() == "x" * 4000


def test_openapi_documents_the_request_body():
    from app.api.v1.endpoints.operations import router as operations_router

    app = FastAPI()
    app.include_router(operations_router, prefix="/api/v1/operations")
    op = app.openapi()["paths"][
        "/api/v1/operations/agent-questions/{question_id}/policy-void/respond"
    ]["post"]
    ref = op["requestBody"]["content"]["application/json"]["schema"]["$ref"]
    schema = app.openapi()["components"]["schemas"][ref.rsplit("/", 1)[-1]]
    assert set(schema["properties"]) == {"choice", "note"}
    assert schema["required"] == ["choice"]
    assert schema["additionalProperties"] is False
