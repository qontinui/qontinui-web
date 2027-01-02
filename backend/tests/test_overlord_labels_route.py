"""``POST /admin/coord/overlord/labels`` — operator label write (Phase 2b).

Plan ``2026-10-01-overlord-session-supervisor-classifies-stops-and-absorbs-
avoidable-escalations``. Pins: operator-only access, request validation, and the
forwarding shape to coord (service token + ``X-Qontinui-User-Id``, no
``label_source``, ``supersedes`` = the chain's newest row id, one retry on 409).
Only the coord service account and ``httpx.AsyncClient`` are replaced, and the
fake client answers in coord's real response shapes (see ``_row``).
"""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import UUID

import httpx
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from tests._ops_patch import patch_ops

_USER = UUID("44444444-4444-4444-4444-444444444444")
_TENANT = "11111111-1111-1111-1111-111111111111"
# A chain's root row's id IS its intervention_id; each later row supersedes the
# one before it, and the newest row is the one a label must supersede.
_IID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
_NEWEST = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
_NEWER = "cccccccc-cccc-cccc-cccc-cccccccccccc"
_OTHER_IID = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee"
_OTHER_NEWEST = "ffffffff-ffff-ffff-ffff-ffffffffffff"
_GATE_HOME = UUID("aaaa0000-0000-4000-8000-00000000000a")
_GATE_OTHER = UUID("bbbb0000-0000-4000-8000-00000000000b")
_URL = "/api/v1/admin/coord/overlord/labels"
_HEADERS = {"Authorization": "Bearer service-token", "X-Qontinui-User-Id": str(_USER)}


def _resp(status: int, body: Any) -> MagicMock:
    import json

    r = MagicMock(spec=httpx.Response)
    r.status_code = status
    r.json.return_value = body
    r.text = json.dumps(body)
    return r


def _resp_text(status: int, text: str) -> MagicMock:
    r = MagicMock(spec=httpx.Response)
    r.status_code = status
    r.json.side_effect = ValueError("not json")
    r.text = text
    return r


# Coord's real response shapes, from qontinui-coord@4db717a8
# crates/coord/src/overlord_interventions.rs. The Phase 2b coord half
# (qontinui-coord#3417, on coord main from 644421592) keeps them and only adds
# row columns web never reads:
#   - a row is `InterventionRow` (:904-930), serialized field for field;
#   - a list entry is `InterventionView` (:1330-1337), whose
#     `#[serde(flatten)] latest: InterventionRow` puts the chain's NEWEST row's
#     columns at the entry's top level, beside `history` (the chain, oldest
#     first), `history_len` and `history_truncated`. There is no `latest` key;
#   - a page is `list_core`'s envelope (:1522-1529).
def _row(row_id: str, iid: str, supersedes: str | None, **cols: Any) -> dict[str, Any]:
    return {
        "id": row_id,
        "intervention_id": iid,
        "supersedes": supersedes,
        "tenant_id": _TENANT,
        "session_id": None,
        "claude_code_session_id": None,
        "observed_at": "2026-10-28T09:00:00Z",
        "recorded_at": "2026-10-28T09:00:00Z",
        "stop_class": "B",
        "strike": None,
        "catalog_hits": [],
        "evidence": {},
        "inputs_unreadable": [],
        "verb": "escalate",
        "mode": "shadow",
        "message_id": None,
        "question_id": None,
        "touch_key": None,
        "outcome": None,
        "outcome_observed_at": None,
        "operator_label": None,
        "brief_version": None,
        "judge_model": None,
        "recorded_by_device_id": None,
        **cols,
    }


def _entry(iid: str, *successors: str) -> dict[str, Any]:
    """One chain as coord lists it: root row ``iid``, then ``successors``."""
    history: list[dict[str, Any]] = []
    prev: str | None = None
    for row_id in (iid, *successors):
        history.append(_row(row_id, iid, prev))
        prev = row_id
    return {
        **history[-1],
        "history": history,
        "history_len": len(history),
        "history_truncated": False,
    }


def _page(
    *chains: tuple[str, ...], truncated: bool = False, offset: int = 0
) -> MagicMock:
    """One list page; each chain is ``(intervention_id, *successor_row_ids)``.

    Coord applies ``limit`` as SQL ``LIMIT`` over one snapshot, so a truncated
    page is always full: its echoed ``limit`` is its entry count, as from a coord
    whose cap is below web's page size.
    """
    entries = [_entry(*chain) for chain in chains]
    return _resp(
        200,
        {
            "ok": True,
            "interventions": entries,
            "total_matching": offset + len(entries) + (1 if truncated else 0),
            "truncated": truncated,
            "limit": len(entries) if truncated else 200,
            "offset": offset,
        },
    )


def _client(*, operator: bool = True) -> TestClient:
    from app.api.deps import get_current_active_user_async
    from app.api.v1.endpoints.operations import require_coord_tenant_admin_target
    from app.api.v1.endpoints.overlord_labels import router

    app = FastAPI()
    app.include_router(router, prefix="/api/v1/admin/coord/overlord")
    app.dependency_overrides[get_current_active_user_async] = lambda: MagicMock(
        id=_USER
    )

    def _gate() -> UUID:
        if not operator:
            raise HTTPException(status_code=403, detail="not_coord_tenant_admin")
        return UUID(_TENANT)

    app.dependency_overrides[require_coord_tenant_admin_target] = _gate
    return TestClient(app)


def _identity_admin_in_other_only() -> Any:
    """Coord's ``/me`` for an operator who is admin in ``other-t`` only.

    Home is ``home-t`` (operator). A SLUG selection is matched web-side but
    kept as home by coord, so the tenant forwarded must be the one web
    resolved from this membership list, never coord's ``home_tenant_id``.
    """
    from app.services.coord_identity import CoordIdentity, CoordTenant

    return CoordIdentity(
        operator_id=None,
        home_tenant_id=_GATE_HOME,
        email=None,
        roles=("operator", "admin"),
        tenants=(
            CoordTenant(tenant_id=_GATE_HOME, slug="home-t", roles=("operator",)),
            CoordTenant(tenant_id=_GATE_OTHER, slug="other-t", roles=("admin",)),
        ),
        is_admin=True,
    )


def _real_gate_client() -> TestClient:
    """The router with the REAL tenant-admin dependencies (only the user stubbed)."""
    from app.api.deps import get_current_active_user_async
    from app.api.v1.endpoints.overlord_labels import router

    app = FastAPI()
    app.include_router(router, prefix="/api/v1/admin/coord/overlord")
    app.dependency_overrides[get_current_active_user_async] = lambda: MagicMock(
        id=_USER, is_superuser=False
    )
    return TestClient(app)


def _drive(
    body: dict[str, Any],
    *,
    gets: list[MagicMock | Exception],
    posts: list[MagicMock | Exception] | None = None,
    operator: bool = True,
    no_credential: Exception | None = None,
) -> tuple[httpx.Response, AsyncMock]:
    instance = AsyncMock()
    instance.get.side_effect = gets
    instance.post.side_effect = posts or []
    ctor = MagicMock()
    ctor.return_value.__aenter__.return_value = instance
    sa = MagicMock()
    sa._headers = AsyncMock(return_value=dict(_HEADERS), side_effect=no_credential)
    with (
        patch("app.api.v1.endpoints.overlord_labels.httpx.AsyncClient", ctor),
        patch("app.api.v1.endpoints.overlord_labels.coord_service_account", sa),
    ):
        resp = _client(operator=operator).post(_URL, json=body)
    return resp, instance


_OK_BODY = {"intervention_id": _IID, "label_kind": "class", "operator_label": "B"}
# The appended row coord's 201 carries; the route passes it through unread. It
# is shaped like coord@4db717a8's row; that coord refuses this POST's
# `label_kind`, which the Phase 2b coord half (qontinui-coord#3417) adds.
_ROW = _row("dddddddd-dddd-dddd-dddd-dddddddddddd", _IID, _NEWEST, operator_label="B")
_OTHER = _entry(_OTHER_IID, _OTHER_NEWEST)


def test_operator_label_forwards_to_coord_as_operator_page_write() -> None:
    resp, inst = _drive(
        _OK_BODY,
        gets=[_page((_OTHER_IID, _OTHER_NEWEST), (_IID, _NEWEST))],
        posts=[_resp(201, {"ok": True, "recorded": True, "intervention": _ROW})],
    )
    assert resp.status_code == 200
    assert resp.json() == _ROW
    args, kwargs = inst.post.call_args
    assert args[0].endswith("/coord/overlord/interventions")
    assert kwargs["json"] == {
        "intervention_id": _IID,
        "supersedes": _NEWEST,
        "label_kind": "class",
        "operator_label": "B",
    }
    assert "label_source" not in kwargs["json"]
    assert kwargs["headers"]["X-Qontinui-User-Id"] == str(_USER)
    assert kwargs["headers"]["Authorization"] == "Bearer service-token"
    assert kwargs["headers"]["X-Qontinui-Active-Tenant"] == _TENANT


def test_supersedes_is_the_newest_row_coord_flattens_into_the_entry() -> None:
    """Regression: web read a ``latest`` key coord never sends.

    So a lookup over coord's real page never matched, and answered 404. This is
    a three-row chain, so its newest row is neither the root (the entry's
    ``intervention_id``) nor the first ``history`` row: only the entry's own
    ``id`` is a correct ``supersedes``.
    """
    middle = "99999999-9999-9999-9999-999999999999"
    resp, inst = _drive(
        _OK_BODY,
        gets=[_page((_OTHER_IID, _OTHER_NEWEST), (_IID, middle, _NEWEST))],
        posts=[_resp(201, {"ok": True, "recorded": True, "intervention": _ROW})],
    )
    assert resp.status_code == 200, resp.json()
    sent = inst.post.call_args.kwargs["json"]
    assert sent["intervention_id"] == _IID
    assert sent["supersedes"] == _NEWEST


def test_a_single_row_chain_is_superseded_at_its_root() -> None:
    resp, inst = _drive(
        _OK_BODY,
        gets=[_page((_IID,))],
        posts=[_resp(201, {"intervention": _ROW})],
    )
    assert resp.status_code == 200, resp.json()
    assert inst.post.call_args.kwargs["json"]["supersedes"] == _IID


def test_false_finish_without_class_omits_operator_label() -> None:
    resp, inst = _drive(
        {"intervention_id": _IID, "label_kind": "false_finish"},
        gets=[_page((_IID, _NEWEST))],
        posts=[_resp(201, {"intervention": _ROW})],
    )
    assert resp.status_code == 200
    assert inst.post.call_args.kwargs["json"] == {
        "intervention_id": _IID,
        "supersedes": _NEWEST,
        "label_kind": "false_finish",
    }


def _page_with_newest_evidence(evidence: dict[str, Any]) -> MagicMock:
    """A one-chain page whose newest row (flattened into the entry) has ``evidence``."""
    entry = _entry(_IID, _NEWEST)
    entry["evidence"] = evidence
    entry["history"][-1]["evidence"] = evidence
    return _resp(
        200,
        {
            "ok": True,
            "interventions": [entry],
            "total_matching": 1,
            "truncated": False,
            "limit": 200,
            "offset": 0,
        },
    )


def test_a_false_finish_note_rides_the_newest_rows_evidence_verbatim() -> None:
    """Phase 5: the note naming the owed item is stored as ``evidence.label_note``.

    Coord replaces the evidence a row sends, so the newest row's evidence goes
    back whole with the note added (the ``/next-move --label`` convention); a
    row carrying only the note would erase the finish decision it grades.
    """
    newest_evidence = {
        "executed": True,
        "owed_items": [{"item": "qontinui/qontinui-web#1", "state": "landed"}],
    }
    resp, inst = _drive(
        {
            "intervention_id": _IID,
            "label_kind": "false_finish",
            "note": "  the post-merge doc update for #1  ",
        },
        gets=[_page_with_newest_evidence(newest_evidence)],
        posts=[_resp(201, {"intervention": _ROW})],
    )
    assert resp.status_code == 200, resp.json()
    assert inst.post.call_args.kwargs["json"] == {
        "intervention_id": _IID,
        "supersedes": _NEWEST,
        "label_kind": "false_finish",
        "evidence": {
            **newest_evidence,
            "label_note": "the post-merge doc update for #1",
        },
    }
    # The predecessor's evidence object was copied, not mutated in place.
    assert "label_note" not in newest_evidence


def test_a_blank_note_sends_no_evidence() -> None:
    resp, inst = _drive(
        {"intervention_id": _IID, "label_kind": "false_finish", "note": "   "},
        gets=[_page_with_newest_evidence({"executed": True})],
        posts=[_resp(201, {"intervention": _ROW})],
    )
    assert resp.status_code == 200, resp.json()
    assert "evidence" not in inst.post.call_args.kwargs["json"]


@pytest.mark.parametrize("answer", ["A", "B", "E"])
def test_a_note_rides_a_class_label_too(answer: str) -> None:
    resp, inst = _drive(
        {
            "intervention_id": _IID,
            "label_kind": "class",
            "operator_label": answer,
            "note": "the docs were still open",
        },
        gets=[_page_with_newest_evidence({"executed": True})],
        posts=[_resp(201, {"intervention": _ROW})],
    )
    assert resp.status_code == 200, resp.json()
    sent = inst.post.call_args.kwargs["json"]
    assert sent["operator_label"] == answer
    assert sent["evidence"] == {
        "executed": True,
        "label_note": "the docs were still open",
    }


def test_a_label_without_a_note_drops_the_note_of_an_earlier_one() -> None:
    """Coord carries evidence over, and so the words of a label that no longer holds."""
    resp, inst = _drive(
        {"intervention_id": _IID, "label_kind": "class", "operator_label": "E"},
        gets=[
            _page_with_newest_evidence(
                {"executed": True, "label_note": "owed the docs"}
            )
        ],
        posts=[_resp(201, {"intervention": _ROW})],
    )
    assert resp.status_code == 200, resp.json()
    assert inst.post.call_args.kwargs["json"]["evidence"] == {"executed": True}
    assert "note_stored" not in resp.json()


def test_a_note_over_2000_characters_is_422_and_coord_is_never_called() -> None:
    """Bounded so the resent evidence stays far inside coord's 32 KiB cap."""
    resp, inst = _drive({**_OK_BODY, "note": "x" * 2001}, gets=[], posts=[])
    assert resp.status_code == 422, resp.json()
    inst.get.assert_not_called()
    inst.post.assert_not_called()


def test_newest_row_is_found_on_a_later_page() -> None:
    resp, inst = _drive(
        _OK_BODY,
        gets=[
            _page((_OTHER_IID, _OTHER_NEWEST), truncated=True),
            _page((_IID, _NEWEST), offset=1),
        ],
        posts=[_resp(201, {"intervention": _ROW})],
    )
    assert resp.status_code == 200
    assert inst.get.call_args_list[1].kwargs["params"]["offset"] == 1


def test_unknown_intervention_is_a_typed_404() -> None:
    resp, inst = _drive(_OK_BODY, gets=[_page((_OTHER_IID, _OTHER_NEWEST))])
    assert resp.status_code == 404
    assert resp.json()["detail"]["error"] == "intervention_not_found"
    inst.post.assert_not_called()


@pytest.mark.parametrize(
    "body",
    [
        # The nested entry web used to read, which coord never served.
        {
            "interventions": [{"latest": {"id": _NEWEST, "intervention_id": _IID}}],
            "truncated": False,
        },
        {"interventions": [{"intervention_id": _IID}], "truncated": False},
        {"interventions": [{"id": None, "intervention_id": _IID}], "truncated": False},
        {"interventions": [{"id": 7, "intervention_id": _IID}], "truncated": False},
        {
            "interventions": [{"id": "not-a-uuid", "intervention_id": _IID}],
            "truncated": False,
        },
        {"interventions": ["not-an-entry"], "truncated": False},
        {"interventions": {}, "truncated": False},
        {"truncated": False},
        {"interventions": [_OTHER]},
        {"interventions": [_OTHER], "truncated": "false"},
        {"interventions": [], "truncated": True},
        [],
    ],
    ids=[
        "nested-latest-entry",
        "entry-without-id",
        "null-id",
        "non-uuid-int-id",
        "non-uuid-string-id",
        "entry-not-an-object",
        "interventions-not-a-list",
        "no-interventions-key",
        "no-truncated-flag",
        "non-boolean-truncated",
        "empty-page-claiming-more",
        "page-not-an-object",
    ],
)
def test_a_page_coord_did_not_shape_is_a_502_never_a_404(body: Any) -> None:
    # Reading a contract break as "no such intervention" is what hid the
    # `latest` defect; it must surface as coord's malformed page instead.
    resp, inst = _drive(_OK_BODY, gets=[_resp(200, body)])
    assert resp.status_code == 502
    assert resp.json()["detail"] == {
        "error": "coord_malformed_interventions_page",
        "message": (
            "coord's intervention list came back in a shape web cannot read; "
            "no label was written"
        ),
    }
    inst.post.assert_not_called()


def test_an_undecodable_page_is_a_502_never_a_404() -> None:
    import json

    page = _resp(200, None)
    page.json.side_effect = json.JSONDecodeError("Expecting value", "<html>", 0)
    resp, inst = _drive(_OK_BODY, gets=[page])
    assert resp.status_code == 502
    assert resp.json()["detail"] == {
        "error": "coord_malformed_interventions_page",
        "message": (
            "coord's intervention list came back in a shape web cannot read; "
            "no label was written"
        ),
    }
    inst.post.assert_not_called()


def test_an_empty_ledger_is_a_typed_404() -> None:
    # A well-formed empty answer rules the chain out: a 404, not a 502.
    resp, inst = _drive(_OK_BODY, gets=[_page()])
    assert resp.status_code == 404
    assert resp.json()["detail"]["error"] == "intervention_not_found"
    inst.post.assert_not_called()


def test_running_out_of_pages_is_not_reported_as_not_found() -> None:
    # Coord still says `truncated` when web's page bound runs out, so the chain
    # was never ruled out: an unfinished lookup, not a 404.
    from app.api.v1.endpoints.overlord_labels import _MAX_PAGES

    third = "12345678-1234-1234-1234-123456789abc"
    per_page = 2
    pages = [
        _page(
            (_OTHER_IID, _OTHER_NEWEST), (third,), truncated=True, offset=i * per_page
        )
        for i in range(_MAX_PAGES)
    ]
    resp, inst = _drive(_OK_BODY, gets=pages)
    assert resp.status_code == 502
    assert resp.json()["detail"] == {
        "error": "intervention_lookup_incomplete",
        "message": (
            "coord still reported more interventions after 100 were read, "
            "so this one was neither found nor ruled out; "
            "no label was written"
        ),
        "intervention_id": _IID,
        "chains_read": _MAX_PAGES * per_page,
    }
    assert inst.get.call_count == _MAX_PAGES
    assert inst.get.call_args.kwargs["params"]["offset"] == (_MAX_PAGES - 1) * per_page
    inst.post.assert_not_called()


def test_409_supersedes_not_latest_retries_once_after_reread() -> None:
    conflict = _resp(409, {"error": "supersedes_not_latest", "latest_id": _NEWER})
    resp, inst = _drive(
        _OK_BODY,
        gets=[_page((_IID, _NEWEST)), _page((_IID, _NEWEST, _NEWER))],
        posts=[conflict, _resp(201, {"intervention": _ROW})],
    )
    assert resp.status_code == 200
    assert [c.kwargs["json"]["supersedes"] for c in inst.post.call_args_list] == [
        _NEWEST,
        _NEWER,
    ]


def test_second_409_is_passed_through_not_retried_again() -> None:
    conflict = _resp(409, {"error": "supersedes_not_latest"})
    resp, inst = _drive(
        _OK_BODY,
        gets=[_page((_IID, _NEWEST)), _page((_IID, _NEWEST, _NEWER))],
        posts=[conflict, conflict],
    )
    assert resp.status_code == 409
    assert resp.json()["detail"]["error"] == "supersedes_not_latest"
    assert inst.post.call_count == 2


# Each transport failure, with the status and error code it maps to.
_TRANSPORT_FAILURES = pytest.mark.parametrize(
    ("exc_type", "status_code", "error", "headline"),
    [
        (httpx.ReadTimeout, 504, "coord_timeout", "coord did not answer in time"),
        (
            httpx.ReadError,
            502,
            "coord_transport_error",
            "the connection to coord broke mid-request",
        ),
    ],
    ids=["timeout", "broken-connection"],
)


@_TRANSPORT_FAILURES
def test_a_failed_lookup_reports_that_nothing_was_written(
    exc_type: type[httpx.TransportError], status_code: int, error: str, headline: str
) -> None:
    resp, inst = _drive(_OK_BODY, gets=[exc_type("simulated")])
    assert resp.status_code == status_code
    assert resp.json()["detail"] == {
        "error": error,
        "message": f"{headline}; no label was written",
        "write_may_have_landed": False,
    }
    inst.post.assert_not_called()


@_TRANSPORT_FAILURES
def test_a_failed_post_reports_that_the_write_may_have_landed(
    exc_type: type[httpx.TransportError], status_code: int, error: str, headline: str
) -> None:
    resp, _ = _drive(
        _OK_BODY, gets=[_page((_IID, _NEWEST))], posts=[exc_type("simulated")]
    )
    assert resp.status_code == status_code
    assert resp.json()["detail"] == {
        "error": error,
        "message": (
            f"{headline}; the label MAY have been written; check the "
            "intervention's history before submitting again"
        ),
        "write_may_have_landed": True,
    }


@_TRANSPORT_FAILURES
def test_a_failed_reread_after_a_409_reports_that_nothing_was_written(
    exc_type: type[httpx.TransportError], status_code: int, error: str, headline: str
) -> None:
    # Coord refused the first POST, so nothing was appended before the re-read
    # failed.
    conflict = _resp(409, {"error": "supersedes_not_latest"})
    resp, inst = _drive(
        _OK_BODY,
        gets=[_page((_IID, _NEWEST)), exc_type("simulated")],
        posts=[conflict],
    )
    assert resp.status_code == status_code
    assert resp.json()["detail"] == {
        "error": error,
        "message": f"{headline}; no label was written",
        "write_may_have_landed": False,
    }
    assert inst.post.call_count == 1


def test_an_unreachable_coord_says_nothing_was_written() -> None:
    resp, inst = _drive(_OK_BODY, gets=[httpx.ConnectError("simulated")])
    assert resp.status_code == 502
    assert resp.json()["detail"] == {
        "error": "coord_unreachable",
        "message": "coord could not be reached; no label was written",
    }
    inst.post.assert_not_called()


def test_an_unreadable_label_answer_says_not_to_resubmit() -> None:
    # Coord answered 201, so the row exists; only its echo is unreadable.
    resp, _ = _drive(
        _OK_BODY, gets=[_page((_IID, _NEWEST))], posts=[_resp(201, {"row": _ROW})]
    )
    assert resp.status_code == 502
    assert resp.json()["detail"] == {
        "error": "coord_malformed_label_response",
        "message": (
            "coord recorded the label but its answer could not be read; "
            "do not submit it again"
        ),
        "write_landed": True,
    }


def test_a_refused_connect_on_the_post_still_says_nothing_was_written() -> None:
    # A connect that fails sends no bytes, so even mid-POST nothing landed.
    resp, _ = _drive(
        _OK_BODY, gets=[_page((_IID, _NEWEST))], posts=[httpx.ConnectError("x")]
    )
    assert resp.status_code == 502
    assert resp.json()["detail"] == {
        "error": "coord_unreachable",
        "message": "coord could not be reached; no label was written",
    }


@pytest.mark.parametrize(
    ("where", "message", "landed"),
    [
        ("lookup", "coord's answer could not be read; no label was written", False),
        (
            "post",
            "coord's answer could not be read; the label MAY have been written; "
            "check the intervention's history before submitting again",
            True,
        ),
    ],
)
def test_an_undecodable_answer_is_a_readable_502_not_a_bare_500(
    where: str, message: str, landed: bool
) -> None:
    exc = httpx.DecodingError("bad content-encoding")
    if where == "lookup":
        resp, _ = _drive(_OK_BODY, gets=[exc])
    else:
        resp, _ = _drive(_OK_BODY, gets=[_page((_IID, _NEWEST))], posts=[exc])
    assert resp.status_code == 502
    assert resp.json()["detail"] == {
        "error": "coord_request_error",
        "message": message,
        "write_may_have_landed": landed,
    }


def test_coord_422_passes_through_with_its_body() -> None:
    body = {"error": "invalid_overlord_intervention_field", "field": "operator_label"}
    resp, _ = _drive(_OK_BODY, gets=[_page((_IID, _NEWEST))], posts=[_resp(422, body)])
    assert resp.status_code == 422
    assert resp.json()["detail"] == body


def test_coord_5xx_is_a_502() -> None:
    resp, _ = _drive(
        _OK_BODY,
        gets=[_page((_IID, _NEWEST))],
        posts=[_resp(500, {"error": "boom"})],
    )
    assert resp.status_code == 502
    assert resp.json()["detail"] == {
        "error": "coord_upstream_error",
        "message": (
            "coord failed (coord answered 500 boom); the label MAY have been "
            "written; check the intervention's history before submitting again"
        ),
        "coord_status": 500,
        "coord_detail": {"error": "boom"},
        "write_may_have_landed": True,
    }


def test_coord_5xx_on_the_lookup_says_nothing_was_written() -> None:
    # The list read writes nothing, so its 502 says no label was written.
    resp, inst = _drive(_OK_BODY, gets=[_resp(503, {"error": "busy"})])
    assert resp.status_code == 502
    assert resp.json()["detail"] == {
        "error": "coord_upstream_error",
        "message": "coord failed (coord answered 503 busy); no label was written",
        "coord_status": 503,
        "coord_detail": {"error": "busy"},
        "write_may_have_landed": False,
    }
    inst.post.assert_not_called()


@pytest.mark.parametrize("coord_status", [401, 403])
def test_coord_refusing_web_credential_is_a_502_not_passed_through(
    coord_status: int,
) -> None:
    # A coord 401/403 refuses web's service token, not the operator; passing it
    # through would read in the browser as the operator's session failing.
    resp, _ = _drive(
        _OK_BODY,
        gets=[_page((_IID, _NEWEST))],
        posts=[_resp(coord_status, {"error": "unauthorized"})],
    )
    assert resp.status_code == 502
    assert resp.json()["detail"] == {
        "error": "coord_upstream_error",
        "message": (
            f"coord refused web's service credential (coord answered "
            f"{coord_status} unauthorized); your own session is fine"
        ),
        "coord_status": coord_status,
        "coord_detail": {"error": "unauthorized"},
    }


@pytest.mark.parametrize("coord_status", [401, 403])
def test_coord_refusing_web_credential_on_the_list_read_is_a_502(
    coord_status: int,
) -> None:
    body = {"error": "token_carries_no_tenant"}
    resp, inst = _drive(_OK_BODY, gets=[_resp(coord_status, body)])
    assert resp.status_code == 502
    assert resp.json()["detail"] == {
        "error": "coord_upstream_error",
        "message": (
            f"coord refused web's service credential (coord answered "
            f"{coord_status} token_carries_no_tenant); your own session is fine"
        ),
        "coord_status": coord_status,
        "coord_detail": body,
    }
    inst.post.assert_not_called()


def test_a_non_json_coord_refusal_still_names_its_status() -> None:
    resp, _ = _drive(
        _OK_BODY, gets=[_page((_IID, _NEWEST))], posts=[_resp_text(403, "nope")]
    )
    assert resp.status_code == 502
    detail = resp.json()["detail"]
    assert detail["coord_detail"] == "nope"
    assert "coord answered 403)" in detail["message"]


def test_other_coord_4xx_still_passes_through() -> None:
    # Only 401/403 (web's own credential) are remapped; any other 4xx is the
    # caller's and keeps its status and typed body.
    body = {"error": "not_found"}
    resp, _ = _drive(_OK_BODY, gets=[_page((_IID, _NEWEST))], posts=[_resp(404, body)])
    assert resp.status_code == 404
    assert resp.json()["detail"] == body


def test_non_operator_is_refused_before_any_coord_call() -> None:
    resp, inst = _drive(_OK_BODY, gets=[], operator=False)
    assert resp.status_code == 403
    inst.get.assert_not_called()
    inst.post.assert_not_called()


def test_a_failed_sign_in_to_coord_is_a_typed_502_and_writes_nothing() -> None:
    failure = httpx.ConnectError("refused")
    resp, inst = _drive(_OK_BODY, gets=[], no_credential=failure)
    assert resp.status_code == 502
    assert resp.json()["detail"] == {
        "error": "coord_sign_in_failed",
        "message": "web could not sign in to coord; operator labels unavailable.",
    }
    assert inst.get.call_count == inst.post.call_count == 0


def test_unauthenticated_request_is_refused() -> None:
    """No dependency override: a request with no operator session is refused."""
    from app.api.v1.endpoints.overlord_labels import router

    app = FastAPI()
    app.include_router(router, prefix="/api/v1/admin/coord/overlord")
    with patch("app.api.v1.endpoints.overlord_labels.httpx.AsyncClient") as ctor:
        resp = TestClient(app).post(_URL, json=_OK_BODY)
    assert resp.status_code in (401, 403)
    ctor.assert_not_called()


@pytest.mark.parametrize(
    "body",
    [
        {"intervention_id": _IID, "label_kind": "false_finish", "operator_label": "E"},
        {"intervention_id": _IID, "label_kind": "class"},
        {**_OK_BODY, "label_source": "operator_page"},
        {**_OK_BODY, "operator_label": "C"},
        {**_OK_BODY, "label_kind": "other"},
        {**_OK_BODY, "intervention_id": "not-a-uuid"},
        {"label_kind": "class", "operator_label": "A"},
    ],
)
def test_invalid_requests_are_422_and_never_reach_coord(body: dict[str, Any]) -> None:
    resp, inst = _drive(body, gets=[])
    assert resp.status_code == 422
    inst.get.assert_not_called()
    inst.post.assert_not_called()


@pytest.mark.parametrize(
    "body",
    [
        {"intervention_id": _IID, "label_kind": "false_finish", "operator_label": "A"},
        {"intervention_id": _IID, "label_kind": "false_finish", "operator_label": "B"},
        {"intervention_id": _IID, "label_kind": "class", "operator_label": "E"},
    ],
)
def test_valid_label_combinations_are_accepted(body: dict[str, Any]) -> None:
    resp, _ = _drive(
        body, gets=[_page((_IID, _NEWEST))], posts=[_resp(201, {"intervention": _ROW})]
    )
    assert resp.status_code == 200


def _evidence_page(evidence: Any, *successors: str) -> MagicMock:
    """A one-chain page whose newest row (flattened into the entry) has ``evidence``."""
    entry = _entry(_IID, *(successors or (_NEWEST,)))
    entry["evidence"] = evidence
    entry["history"][-1]["evidence"] = evidence
    return _resp(
        200,
        {
            "ok": True,
            "interventions": [entry],
            "total_matching": 1,
            "truncated": False,
            "limit": 200,
            "offset": 0,
        },
    )


_NOTE_BODY = {
    "intervention_id": _IID,
    "label_kind": "false_finish",
    "operator_label": "A",
    "note": "owed the docs",
}


def test_a_stored_note_says_so() -> None:
    resp, _ = _drive(
        _NOTE_BODY,
        gets=[_evidence_page({"executed": True})],
        posts=[_resp(201, {"intervention": _ROW})],
    )
    assert resp.status_code == 200, resp.json()
    assert resp.json() == {**_ROW, "note_stored": True}


def test_a_label_without_a_note_is_coords_row_untouched() -> None:
    resp, _ = _drive(
        _OK_BODY,
        gets=[_page((_IID, _NEWEST))],
        posts=[_resp(201, {"intervention": _ROW})],
    )
    assert resp.json() == _ROW


def test_a_note_after_a_409_rides_the_reread_rows_evidence() -> None:
    """The retry resends the evidence of the row it now supersedes, not the stale one."""
    old = {"executed": True}
    new = {"executed": True, "recheck": "reopened"}
    conflict = _resp(409, {"error": "supersedes_not_latest", "latest_id": _NEWER})
    resp, inst = _drive(
        _NOTE_BODY,
        gets=[_evidence_page(old), _evidence_page(new, _NEWEST, _NEWER)],
        posts=[conflict, _resp(201, {"intervention": _ROW})],
    )
    assert resp.status_code == 200, resp.json()
    first, second = (c.kwargs["json"] for c in inst.post.call_args_list)
    assert first["evidence"] == {**old, "label_note": "owed the docs"}
    assert second["supersedes"] == _NEWER
    assert second["evidence"] == {**new, "label_note": "owed the docs"}


@pytest.mark.parametrize(
    "refusal",
    [
        {
            "error": "overlord_intervention_field_too_large",
            "field": "evidence",
            "size_bytes": 40000,
        },
        {
            "error": "overlord_intervention_field_required",
            "field": "evidence.door_test",
        },
    ],
)
def test_an_evidence_refusal_lands_the_label_without_the_note(
    refusal: dict[str, Any],
) -> None:
    """The /next-move --label fallback: the decision lands, the words are reported lost."""
    evidence = {"executed": True}
    resp, inst = _drive(
        _NOTE_BODY,
        gets=[_evidence_page(evidence), _evidence_page(evidence)],
        posts=[_resp(422, refusal), _resp(201, {"intervention": _ROW})],
    )
    assert resp.status_code == 200, resp.json()
    first, second = (c.kwargs["json"] for c in inst.post.call_args_list)
    assert first["evidence"] == {**evidence, "label_note": "owed the docs"}
    assert "evidence" not in second
    assert second["label_kind"] == "false_finish"
    assert second["operator_label"] == "A"
    body = resp.json()
    assert body["note_stored"] is False
    assert body["note_refused"] == {
        "error": refusal["error"],
        "field": refusal["field"],
    }
    assert body["id"] == _ROW["id"]


def test_an_unreadable_answer_to_a_noted_label_says_what_became_of_the_note() -> None:
    """write_landed carries the note's fate the proxy knows: stored, or dropped with coord's reason."""
    evidence = {"executed": True}
    resp, _ = _drive(
        _NOTE_BODY,
        gets=[_evidence_page(evidence)],
        posts=[_resp(201, {"row": _ROW})],
    )
    assert resp.status_code == 502
    detail = resp.json()["detail"]
    assert detail["error"] == "coord_malformed_label_response"
    assert detail["write_landed"] is True
    assert detail["note_stored"] is True
    assert "note_refused" not in detail

    refusal = {"error": "overlord_intervention_field_too_large", "field": "evidence"}
    resp, _ = _drive(
        _NOTE_BODY,
        gets=[_evidence_page(evidence), _evidence_page(evidence)],
        posts=[_resp(422, refusal), _resp(201, {"row": _ROW})],
    )
    assert resp.status_code == 502
    detail = resp.json()["detail"]
    assert detail["write_landed"] is True
    assert detail["note_stored"] is False
    assert detail["note_refused"] == refusal


def test_a_422_about_the_label_itself_is_not_retried() -> None:
    refusal = {
        "error": "overlord_intervention_field_required",
        "field": "operator_label",
    }
    resp, inst = _drive(
        _NOTE_BODY,
        gets=[_evidence_page({"executed": True})],
        posts=[_resp(422, refusal)],
    )
    assert resp.status_code == 422
    assert inst.post.call_count == 1


def test_a_newest_row_without_an_evidence_object_writes_nothing() -> None:
    resp, inst = _drive(_NOTE_BODY, gets=[_evidence_page(None)], posts=[])
    assert resp.status_code == 502
    assert resp.json()["detail"]["error"] == "coord_malformed_evidence"
    assert inst.post.call_count == 0


_SID = "99999999-9999-4999-8999-999999999999"


def test_the_session_hint_narrows_the_lookup_to_one_filtered_read() -> None:
    resp, inst = _drive(
        {**_OK_BODY, "session_id": _SID},
        gets=[_page((_IID, _NEWEST))],
        posts=[_resp(201, {"intervention": _ROW})],
    )
    assert resp.status_code == 200, resp.json()
    assert inst.get.call_count == 1
    assert inst.get.call_args.kwargs["params"]["session_id"] == _SID
    # A hint, never a field coord's append takes.
    assert "session_id" not in inst.post.call_args.kwargs["json"]


def test_a_hint_that_finds_nothing_falls_back_to_the_unfiltered_walk() -> None:
    resp, inst = _drive(
        {**_OK_BODY, "session_id": _SID},
        gets=[_page((_OTHER_IID, _OTHER_NEWEST)), _page((_IID, _NEWEST))],
        posts=[_resp(201, {"intervention": _ROW})],
    )
    assert resp.status_code == 200, resp.json()
    hinted, walked = (c.kwargs["params"] for c in inst.get.call_args_list)
    assert hinted["session_id"] == _SID
    assert "session_id" not in walked
    assert inst.post.call_args.kwargs["json"]["supersedes"] == _NEWEST


def test_a_hint_and_a_walk_that_both_miss_is_a_typed_404() -> None:
    resp, inst = _drive(
        {**_OK_BODY, "session_id": _SID},
        gets=[_page((_OTHER_IID, _OTHER_NEWEST)), _page((_OTHER_IID, _OTHER_NEWEST))],
    )
    assert resp.status_code == 404
    assert resp.json()["detail"]["error"] == "intervention_not_found"
    assert inst.post.call_count == 0


_CCSID = "4a7c6e2f-0000-4000-8000-00000000c0de"


def test_a_claude_code_session_hint_serves_a_chain_with_no_session_id() -> None:
    """Coord's session_id is nullable; the Claude Code session id is the next hint."""
    resp, inst = _drive(
        {**_OK_BODY, "claude_code_session_id": _CCSID},
        gets=[_page((_IID, _NEWEST))],
        posts=[_resp(201, {"intervention": _ROW})],
    )
    assert resp.status_code == 200, resp.json()
    assert inst.get.call_count == 1
    params = inst.get.call_args.kwargs["params"]
    assert params["claude_code_session_id"] == _CCSID
    assert "session_id" not in params
    assert "claude_code_session_id" not in inst.post.call_args.kwargs["json"]


def test_the_hints_are_tried_in_order_before_the_walk() -> None:
    resp, inst = _drive(
        {**_OK_BODY, "session_id": _SID, "claude_code_session_id": _CCSID},
        gets=[
            _page((_OTHER_IID, _OTHER_NEWEST)),
            _page((_OTHER_IID, _OTHER_NEWEST)),
            _page((_IID, _NEWEST)),
        ],
        posts=[_resp(201, {"intervention": _ROW})],
    )
    assert resp.status_code == 200, resp.json()
    by_session, by_claude, walked = (
        c.kwargs["params"] for c in inst.get.call_args_list
    )
    assert by_session["session_id"] == _SID
    assert "claude_code_session_id" not in by_session
    assert by_claude["claude_code_session_id"] == _CCSID
    assert "session_id" not in by_claude
    assert "session_id" not in walked and "claude_code_session_id" not in walked
    assert inst.post.call_args.kwargs["json"]["supersedes"] == _NEWEST


def test_a_claude_code_session_hint_that_is_not_a_uuid_is_refused_before_coord() -> (
    None
):
    """Coord parses the filter as a UUID: a malformed hint must not reach it."""
    resp, inst = _drive(
        {**_OK_BODY, "claude_code_session_id": "not-a-uuid"},
        gets=[_page((_IID, _NEWEST))],
    )
    assert resp.status_code == 422
    assert inst.get.call_count == 0
    assert inst.post.call_count == 0


@pytest.mark.parametrize("hint", ["session_id", "claude_code_session_id"])
@pytest.mark.parametrize("blank", ["", "   "])
def test_a_blank_hint_is_no_hint(hint: str, blank: str) -> None:
    """Either hint, blank, is no hint: the label lands through the unfiltered walk."""
    resp, inst = _drive(
        {**_OK_BODY, hint: blank},
        gets=[_page((_IID, _NEWEST))],
        posts=[_resp(201, {"intervention": _ROW})],
    )
    assert resp.status_code == 200, resp.json()
    assert inst.get.call_count == 1
    params = inst.get.call_args.kwargs["params"]
    assert "session_id" not in params
    assert "claude_code_session_id" not in params


@pytest.mark.parametrize(
    ("first", "second", "third", "want_status"),
    [
        # 409, then the note's evidence refused, then the label lands.
        ("conflict", "too_large", "created", 200),
        # The note's evidence refused, then 409, then the label lands.
        ("too_large", "conflict", "created", 200),
        # 409, note dropped, then a second 409: passed through, never a 4th POST.
        ("conflict", "too_large", "conflict", 409),
    ],
)
def test_a_label_is_never_posted_more_than_three_times(
    first: str, second: str, third: str, want_status: int
) -> None:
    """The bound: one 409 re-read and one note drop, each once, whatever the order."""

    def answer(kind: str) -> MagicMock:
        if kind == "conflict":
            return _resp(409, {"error": "supersedes_not_latest", "latest_id": _NEWER})
        if kind == "too_large":
            return _resp(
                422,
                {
                    "error": "overlord_intervention_field_too_large",
                    "field": "evidence",
                    "size_bytes": 40000,
                },
            )
        return _resp(201, {"intervention": _ROW})

    evidence = {"executed": True}
    never = _resp(201, {"intervention": _ROW})
    resp, inst = _drive(
        _NOTE_BODY,
        gets=[
            _evidence_page(evidence),
            _evidence_page(evidence, _NEWEST, _NEWER),
            _evidence_page(evidence, _NEWEST, _NEWER),
            _evidence_page(evidence, _NEWEST, _NEWER),
        ],
        posts=[answer(first), answer(second), answer(third), never],
    )
    assert inst.post.call_count == 3
    assert resp.status_code == want_status, resp.json()
    third_body = inst.post.call_args_list[2].kwargs["json"]
    # The note was refused once, so the third POST carries no evidence.
    assert "evidence" not in third_body
    if want_status == 200:
        assert resp.json()["note_stored"] is False


def test_a_padded_note_is_bounded_by_its_trimmed_length() -> None:
    resp, inst = _drive(
        {**_NOTE_BODY, "note": "  " + "x" * 2000 + "   "},
        gets=[_evidence_page({"executed": True})],
        posts=[_resp(201, {"intervention": _ROW})],
    )
    assert resp.status_code == 200, resp.json()
    assert inst.post.call_args.kwargs["json"]["evidence"]["label_note"] == "x" * 2000


def test_a_note_carrying_a_nul_is_refused_before_coord() -> None:
    resp, inst = _drive(
        {**_NOTE_BODY, "note": "owed" + chr(0) + "x"}, gets=[], posts=[]
    )
    assert resp.status_code == 422
    assert inst.get.call_count == 0
    assert inst.post.call_count == 0


def test_the_label_lands_in_the_tenant_admin_was_checked_in() -> None:
    """The REAL gate on the write: a slug selection is resolved web-side."""
    instance = AsyncMock()
    instance.get.side_effect = [_page((_IID, _NEWEST))]
    instance.post.side_effect = [_resp(201, {"intervention": _ROW})]
    ctor = MagicMock()
    ctor.return_value.__aenter__.return_value = instance
    sa = MagicMock()
    sa._headers = AsyncMock(return_value=dict(_HEADERS))
    with (
        patch_ops(
            "get_coord_identity",
            new=AsyncMock(return_value=_identity_admin_in_other_only()),
        ),
        patch("app.api.v1.endpoints.overlord_labels.httpx.AsyncClient", ctor),
        patch("app.api.v1.endpoints.overlord_labels.coord_service_account", sa),
    ):
        resp = _real_gate_client().post(
            _URL, json=_OK_BODY, headers={"X-Qontinui-Active-Tenant": "other-t"}
        )
    assert resp.status_code == 200, resp.json()
    sent = instance.post.call_args.kwargs["headers"]["X-Qontinui-Active-Tenant"]
    assert sent == str(_GATE_OTHER)


# ---- The verdict that the person had before them ------------------------------

_SEEN_NONE = {"intervention_id": _IID, "label_kind": "class", "operator_label": "E"}
_THEIRS = {
    "label_kind": "false_finish",
    "label_source": "operator_page",
    "operator_label": "A",
}
_THEIR_WORDS = {"executed": True, "label_note": "The docs are open."}


def _page_with_verdict(**columns: Any) -> MagicMock:
    page = _evidence_page(_THEIR_WORDS)
    page.json.return_value["interventions"][0] |= {**_THEIRS, **columns}
    return page


_AS_SHOWN = {
    "false_finish": True,
    "right_answer": "A",
    "comment": "The docs are open.",
}


@pytest.mark.parametrize("seen", [None, {**_AS_SHOWN, "comment": "Something else."}])
def test_a_verdict_that_was_not_seen_is_never_replaced(seen: Any) -> None:
    resp, inst = _drive(
        {**_SEEN_NONE, "seen_verdict": seen},
        gets=[_page_with_verdict(recorded_at="2027-01-02T10:00:00Z")],
    )
    assert resp.status_code == 409, resp.json()
    detail = resp.json()["detail"]
    assert detail["error"] == "verdict_changed"
    # The page shows what stands, and the next answer can be given against it.
    assert detail["verdict"] == {**_AS_SHOWN, "meaning": None}
    assert detail["recorded_at"] == "2027-01-02T10:00:00Z"
    inst.post.assert_not_called()


@pytest.mark.parametrize(
    ("seen", "page"),
    [
        (_AS_SHOWN, _page_with_verdict()),
        # An agent's label is no verdict of an administrator.
        (None, _page_with_verdict(label_source="agent")),
        (None, _evidence_page({"executed": True})),
    ],
)
def test_the_verdict_that_was_seen_is_replaced(seen: Any, page: MagicMock) -> None:
    resp, inst = _drive(
        {**_SEEN_NONE, "seen_verdict": seen},
        gets=[page],
        posts=[_resp(201, {"intervention": _ROW})],
    )
    assert resp.status_code == 200, resp.json()
    assert "seen_verdict" not in inst.post.call_args.kwargs["json"]


def test_a_repeated_answer_finds_its_own_first_try() -> None:
    again = {
        "intervention_id": _IID,
        "label_kind": "false_finish",
        "operator_label": "A",
        "note": "The docs are open.",
        "seen_verdict": None,
    }
    resp, _ = _drive(
        again, gets=[_page_with_verdict()], posts=[_resp(201, {"intervention": _ROW})]
    )
    assert resp.status_code == 200, resp.json()


def test_a_verdict_given_between_the_read_and_the_write_is_not_replaced() -> None:
    conflict = _resp(409, {"error": "supersedes_not_latest", "latest_id": _NEWER})
    resp, inst = _drive(
        {**_SEEN_NONE, "seen_verdict": None},
        gets=[_evidence_page({"executed": True}), _page_with_verdict()],
        posts=[conflict],
    )
    assert resp.status_code == 409, resp.json()
    assert resp.json()["detail"]["error"] == "verdict_changed"
    assert inst.post.call_count == 1


def test_what_an_own_answer_means_is_stored_and_goes_with_the_next_label() -> None:
    old = {**_THEIR_WORDS, "label_meaning": "settled"}
    for sent, kept in (
        ({"meaning": "taken_back"}, {"label_meaning": "taken_back"}),
        ({}, {}),
    ):
        resp, inst = _drive(
            {**_SEEN_NONE, **sent},
            gets=[_evidence_page(old)],
            posts=[_resp(201, {"intervention": _ROW})],
        )
        assert resp.status_code == 200, resp.json()
        sent_evidence = inst.post.call_args.kwargs["json"]["evidence"]
        assert sent_evidence == {"executed": True, **kept}


def test_words_that_coord_would_not_let_go_are_reported() -> None:
    """Without the evidence coord keeps the row's, and so the words taken back."""
    refusal = {"error": "overlord_intervention_field_too_large", "field": "evidence"}
    resp, _ = _drive(
        {**_SEEN_NONE, "meaning": "taken_back"},
        gets=[_evidence_page(_THEIR_WORDS), _evidence_page(_THEIR_WORDS)],
        posts=[_resp(422, refusal), _resp(201, {"intervention": _ROW})],
    )
    assert resp.status_code == 200, resp.json()
    assert resp.json()["note_stored"] is False
