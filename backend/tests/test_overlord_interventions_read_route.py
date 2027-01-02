"""``GET /admin/coord/overlord/interventions`` — the ledger read (Phase 5).

Plan ``2026-10-01-overlord-session-supervisor-classifies-stops-and-absorbs-
avoidable-escalations``. Pins: access for members only, the forwarding shape to
coord (the label route's service token + ``X-Qontinui-User-Id`` + the effective
tenant; declared filters forwarded as strings and only when set), coord's page
passed through untouched, and every failure answered in the READ's words —
never a label's. Only the coord service account and ``httpx.AsyncClient`` are
replaced.
"""

from __future__ import annotations

import json
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from tests._ops_patch import patch_ops

_USER = UUID("44444444-4444-4444-4444-444444444444")
_TENANT = "11111111-1111-1111-1111-111111111111"
_GATE_HOME = UUID("aaaa0000-0000-4000-8000-00000000000a")
_GATE_OTHER = UUID("bbbb0000-0000-4000-8000-00000000000b")
_URL = "/api/v1/admin/coord/overlord/interventions"
_HEADERS = {"Authorization": "Bearer service-token", "X-Qontinui-User-Id": str(_USER)}

# One entry in coord's real list shape: the chain's newest row flattened beside
# its history (see `_row` in test_overlord_labels_route.py for the citation).
_ENTRY = {
    "id": "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
    "intervention_id": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    "stop_class": "B",
    "verb": "escalate",
    "mode": "live",
    "label_kind": None,
    "history": [],
    "history_len": 2,
    "history_truncated": False,
}
_PAGE = {
    "ok": True,
    "interventions": [_ENTRY],
    "total_matching": 1,
    "truncated": False,
    "limit": 50,
    "offset": 0,
}


def _resp(status: int, body: Any) -> MagicMock:
    r = MagicMock(spec=httpx.Response)
    r.status_code = status
    r.json.return_value = body
    r.text = json.dumps(body)
    r.headers = httpx.Headers()
    return r


def _client(*, operator: bool = True) -> TestClient:
    from app.api.deps import get_current_active_user_async
    from app.api.v1.endpoints.operations import require_coord_tenant_member_target
    from app.api.v1.endpoints.overlord_labels import router

    app = FastAPI()
    app.include_router(router, prefix="/api/v1/admin/coord/overlord")
    app.dependency_overrides[get_current_active_user_async] = lambda: MagicMock(
        id=_USER
    )

    def _gate() -> UUID:
        if not operator:
            raise HTTPException(status_code=403, detail="tenant_not_resolved")
        return UUID(_TENANT)

    app.dependency_overrides[require_coord_tenant_member_target] = _gate
    return TestClient(app)


def _drive(
    query: str = "",
    *,
    get: MagicMock | Exception | None = None,
    operator: bool = True,
    no_credential: Exception | None = None,
) -> tuple[httpx.Response, AsyncMock]:
    instance = AsyncMock()
    instance.get.side_effect = [get if get is not None else _resp(200, _PAGE)]
    ctor = MagicMock()
    ctor.return_value.__aenter__.return_value = instance
    sa = MagicMock()
    sa._headers = AsyncMock(return_value=dict(_HEADERS), side_effect=no_credential)
    with (
        patch("app.api.v1.endpoints.overlord_labels.httpx.AsyncClient", ctor),
        patch("app.api.v1.endpoints.overlord_labels.coord_service_account", sa),
    ):
        resp = _client(operator=operator).get(f"{_URL}{query}")
    return resp, instance


def _identity_of_two_projects() -> Any:
    """Coord's ``/me`` for a member of ``home-t`` and ``other-t``, admin of neither.

    Home is ``home-t``. A SLUG selection is matched web-side but kept as home by
    coord, so the tenant forwarded must be the one web resolved from this
    membership list, never coord's ``home_tenant_id``.
    """
    from app.services.coord_identity import CoordIdentity, CoordTenant

    return CoordIdentity(
        operator_id=None,
        home_tenant_id=_GATE_HOME,
        email=None,
        roles=("operator",),
        tenants=(
            CoordTenant(tenant_id=_GATE_HOME, slug="home-t", roles=("operator",)),
            CoordTenant(tenant_id=_GATE_OTHER, slug="other-t", roles=("operator",)),
        ),
        is_admin=False,
    )


def _real_gate_client() -> TestClient:
    """The router with the REAL dependencies (only the user stubbed)."""
    from app.api.deps import get_current_active_user_async
    from app.api.v1.endpoints.overlord_labels import router

    app = FastAPI()
    app.include_router(router, prefix="/api/v1/admin/coord/overlord")
    app.dependency_overrides[get_current_active_user_async] = lambda: MagicMock(
        id=_USER, is_superuser=False
    )
    return TestClient(app)


def test_the_page_is_coords_answer_passed_through_untouched() -> None:
    resp, inst = _drive()
    assert resp.status_code == 200
    assert resp.json() == _PAGE
    args, kwargs = inst.get.call_args
    assert args[0].endswith("/coord/overlord/interventions")
    # No filter set: nothing goes on the wire, so coord applies its own default.
    assert kwargs["params"] is None


def test_it_reads_coord_on_the_label_routes_credential() -> None:
    _, inst = _drive()
    headers = inst.get.call_args.kwargs["headers"]
    assert headers["Authorization"] == "Bearer service-token"
    assert headers["X-Qontinui-User-Id"] == str(_USER)
    # The effective tenant require_coord_tenant_member_target resolved; the service
    # token is tenant-blind, so this header is what scopes coord's read.
    assert headers["X-Qontinui-Active-Tenant"] == _TENANT


def test_the_filters_are_forwarded_unchanged_as_strings() -> None:
    # Also a value that coord refuses: it answers with its own typed 422, and web
    # restating the bounds would answer a third shape and drift from coord.
    _, inst = _drive("?limit=99999&session_id=s1&claude_code_session_id=c1")
    assert inst.get.call_args.kwargs["params"] == {
        "session_id": "s1",
        "claude_code_session_id": "c1",
        "limit": "99999",
    }


def test_an_undeclared_parameter_is_dropped_and_a_blank_one_is_not_sent() -> None:
    _, inst = _drive("?session_id=&tenant_id=x&stop_class=A&limit=5")
    assert inst.get.call_args.kwargs["params"] == {"limit": "5"}


def test_who_belongs_to_no_project_is_refused_before_coord_is_called() -> None:
    resp, inst = _drive(operator=False)
    assert resp.status_code == 403
    inst.get.assert_not_called()


def test_coords_typed_422_passes_through_with_its_status_and_body() -> None:
    refusal = {"error": "invalid_shape", "field": "session_id"}
    resp, _ = _drive("?session_id=Q", get=_resp(422, refusal))
    assert resp.status_code == 422
    assert resp.json()["detail"] == refusal


@pytest.mark.parametrize("code", [401, 403])
def test_coord_refusing_webs_credential_is_a_502_not_the_operators_401(
    code: int,
) -> None:
    resp, _ = _drive(get=_resp(code, {"error": "unauthorized"}))
    assert resp.status_code == 502
    detail = resp.json()["detail"]
    assert detail["error"] == "coord_upstream_error"
    assert detail["message"] == (
        f"coord refused web's service credential (coord answered {code} "
        "unauthorized); your own session is fine"
    )
    assert detail["coord_status"] == code


def test_a_coord_5xx_is_a_502_in_the_reads_words() -> None:
    body = {"error": "schema_migration_pending"}
    resp, _ = _drive(get=_resp(503, body))
    assert resp.status_code == 502
    assert resp.json()["detail"] == {
        "error": "coord_upstream_error",
        "message": (
            "coord failed (coord answered 503 schema_migration_pending); "
            "the ledger was not read"
        ),
        "coord_status": 503,
        "coord_detail": body,
    }


def test_an_undecodable_page_is_a_502() -> None:
    page = _resp(200, None)
    page.json.side_effect = json.JSONDecodeError("Expecting value", "<html>", 0)
    resp, _ = _drive(get=page)
    assert resp.status_code == 502
    assert resp.json()["detail"]["error"] == "coord_malformed_interventions_page"
    assert "the ledger was not read" in resp.json()["detail"]["message"]


@pytest.mark.parametrize(
    ("exc", "status_code", "error"),
    [
        (httpx.ConnectError("refused"), 502, "coord_unreachable"),
        (httpx.ReadTimeout("slow"), 504, "coord_timeout"),
        (httpx.ReadError("reset"), 502, "coord_transport_error"),
        (httpx.DecodingError("bad gzip"), 502, "coord_transport_error"),
    ],
    ids=["unreachable", "timeout", "broken-connection", "undecodable-encoding"],
)
def test_a_transport_failure_says_the_ledger_was_not_read(
    exc: Exception, status_code: int, error: str
) -> None:
    resp, _ = _drive(get=exc)
    assert resp.status_code == status_code
    detail = resp.json()["detail"]
    assert detail["error"] == error
    assert detail["message"].endswith("the ledger was not read")
    # A read leaves nothing behind to be unsure about.
    assert "write_may_have_landed" not in detail


def test_no_service_credential_is_a_typed_503() -> None:
    from app.services.coord_service_account import CoordServiceAccountDisabledError

    resp, inst = _drive(no_credential=CoordServiceAccountDisabledError("off"))
    assert resp.status_code == 503
    assert resp.json()["detail"]["error"] == "coord_integration_disabled"
    inst.get.assert_not_called()


def test_a_failed_sign_in_to_coord_is_a_typed_502() -> None:
    resp, inst = _drive(no_credential=RuntimeError("coord refused the token"))
    assert resp.status_code == 502
    assert resp.json()["detail"]["error"] == "coord_sign_in_failed"
    inst.get.assert_not_called()


@pytest.mark.parametrize(
    ("selection", "forwarded"),
    [
        # A slug: web matches it; coord would keep home. The read must go to
        # the project the reader chose.
        ("other-t", str(_GATE_OTHER)),
        # The id itself, as the switcher sends it.
        (str(_GATE_OTHER), str(_GATE_OTHER)),
        # A project the reader does not belong to is never the one that is read.
        (_TENANT, str(_GATE_HOME)),
    ],
)
def test_a_member_reads_the_project_they_chose_and_belong_to(
    selection: str, forwarded: str
) -> None:
    """The REAL gate. The lowest role is enough to read."""
    instance = AsyncMock()
    instance.get.side_effect = [_resp(200, _PAGE)]
    ctor = MagicMock()
    ctor.return_value.__aenter__.return_value = instance
    sa = MagicMock()
    sa._headers = AsyncMock(return_value=dict(_HEADERS))
    with (
        patch_ops(
            "get_coord_identity",
            new=AsyncMock(return_value=_identity_of_two_projects()),
        ),
        patch("app.api.v1.endpoints.overlord_labels.httpx.AsyncClient", ctor),
        patch("app.api.v1.endpoints.overlord_labels.coord_service_account", sa),
    ):
        resp = _real_gate_client().get(
            _URL, headers={"X-Qontinui-Active-Tenant": selection}
        )
    assert resp.status_code == 200, resp.json()
    assert inst_header(instance) == forwarded


def test_the_lowest_role_cannot_label() -> None:
    """The REAL gate of the other route, asked by the person who may read."""
    ctor = MagicMock()
    with (
        patch_ops(
            "get_coord_identity",
            new=AsyncMock(return_value=_identity_of_two_projects()),
        ),
        patch("app.api.v1.endpoints.overlord_labels.httpx.AsyncClient", ctor),
    ):
        resp = _real_gate_client().post(
            _URL.replace("interventions", "labels"),
            headers={"X-Qontinui-Active-Tenant": "home-t"},
            json={"intervention_id": str(uuid4()), "operator_label": "A"},
        )
    assert resp.status_code == 403
    assert resp.json()["detail"] == "not_coord_tenant_admin"
    ctor.assert_not_called()


def inst_header(instance: AsyncMock) -> str:
    return instance.get.call_args.kwargs["headers"]["X-Qontinui-Active-Tenant"]
