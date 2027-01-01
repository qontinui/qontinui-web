"""``GET /operations/repos``: its shape, its tenant scoping and its error arms.

coord answers ``{"canonical_repos": [...]}`` with every tenant's rows. The route
used to pass that through while the frontend read ``repos``, so every list of
registered repos read empty, and each side tested only its own assumption. Here
the real route runs over coord's shape and its answer is compared with the
TypeScript interfaces that consume it.

``fixtures/operations_repos_wire.json`` is that answer. The frontend's
``registeredRepos.wire.test.ts`` compares the same file with the same interfaces,
because a frontend-only change does not run backend CI.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Callable
from pathlib import Path
from typing import Any
from unittest.mock import patch
from uuid import UUID

import httpx
import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from app.core.config import settings
from app.services.tenant_registered_repos import (
    MIRROR_KEYS,
    MIRROR_STATUSES,
    OWNER_SOURCES,
    mirror_error_text,
    mirror_status,
    mirror_view,
    tenant_registered_repos,
)
from tests._ts_contract import (
    _REPO_ROOT,
    _interface_properties,
    _read_contract,
    _string_union,
)

CALLER = UUID("11111111-1111-4111-8111-111111111111")
OTHER = "22222222-2222-4222-8222-222222222222"
THIRD = "33333333-3333-4333-8333-333333333333"

CANONICAL = "/coord/canonical-repos"
OWNERSHIP = "/pr-merge/repos"

_CONTRACT = _REPO_ROOT / "frontend/src/components/sessions/types.ts"
_WIRE = Path(__file__).parent / "fixtures" / "operations_repos_wire.json"

SYNCED = {
    "drift": False,
    "coord_main_sha": "a" * 40,
    "github_main_sha": "a" * 40,
    "github_fetched_at": "2026-11-05T12:00:00Z",
    "main_relation": "equal",
}
EVERY_KEY = {
    **SYNCED,
    "drift": True,
    "main_relation": "diverged",
    "error": "fatal: repository not found",
    "fetch_error": "fatal: unable to access the remote",
    "repo_deleted": True,
}


def _row(repo: str, tenant: str | None, bag: Any = None) -> dict[str, Any]:
    return {
        "id": "99999999-9999-4999-8999-999999999999",
        "repo": repo,
        "tenant_id": tenant,
        "github_remote": f"https://github.com/{repo}.git",
        "mirror_state": SYNCED if bag is None else bag,
        "last_reconciled_at": "2026-11-05T12:00:05Z",
        "created_at": "2026-05-23T08:00:00Z",
    }


def _canonical(*rows: dict[str, Any]) -> dict[str, Any]:
    return {"canonical_repos": list(rows), "drift_count": 0, "metrics": {"cycles": 1}}


def _owned(*rows: tuple[str, str]) -> dict[str, Any]:
    return {"repos": [{"repo": r, "role": role} for r, role in rows], "total": 1}


class FakeCoord:
    """Answers each coord path from ``answers`` and records what was asked."""

    def __init__(self, answers: dict[str, Any]) -> None:
        self.answers = answers
        self.calls: list[tuple[str, dict[str, str]]] = []

    async def __aenter__(self) -> FakeCoord:
        return self

    async def __aexit__(self, *_: object) -> None:
        return None

    async def get(
        self, url: str, *, params: Any = None, headers: Any = None, **_: Any
    ) -> httpx.Response:
        path = url.removeprefix(settings.COORD_URL)
        self.calls.append((path, dict(headers or {})))
        answer = self.answers[path]
        if isinstance(answer, Exception):
            raise answer
        if not isinstance(answer, httpx.Response):
            answer = httpx.Response(200, json=answer)
        answer.request = httpx.Request("GET", url)
        return answer

    @property
    def paths(self) -> list[str]:
        return [path for path, _ in self.calls]


Ask = Callable[..., tuple[httpx.Response, FakeCoord]]


@pytest.fixture()
def ask() -> Ask:
    from app.api.v1.endpoints.operations import (
        capture_caller_bearer,
        get_tenant_id,
        router,
    )

    async def tenant(request: Request) -> UUID:
        capture_caller_bearer(request)
        return CALLER

    app = FastAPI()
    app.dependency_overrides[get_tenant_id] = tenant
    app.include_router(router, prefix="/api/v1/operations")
    client = TestClient(app)

    def _ask(canonical: Any, owned: Any = None) -> tuple[httpx.Response, FakeCoord]:
        coord = FakeCoord({CANONICAL: canonical, OWNERSHIP: owned})
        with patch(
            "app.api.v1.endpoints.operations.httpx.AsyncClient", return_value=coord
        ):
            response = client.get(
                "/api/v1/operations/repos",
                headers={
                    "Authorization": "Bearer caller-token",
                    "X-Qontinui-Active-Tenant": str(CALLER),
                },
            )
        return response, coord

    return _ask


def _wire_answer(ask: Ask) -> Any:
    response, _ = ask(
        _canonical(
            _row("acme/every-key", str(CALLER), EVERY_KEY),
            _row("other/private", OTHER),
            _row("acme/core", None),
            _row("other/core", None),
            _row("third/app", THIRD),
            _row("acme/plain", str(CALLER)),
        ),
        _owned(("Acme/Core", "owner"), ("other/core", "observer")),
    )
    assert response.status_code == 200
    return response.json()


# ---- the contract -----------------------------------------------------------


def test_the_route_answers_repos_with_only_the_callers_rows(ask: Ask) -> None:
    body = _wire_answer(ask)
    assert set(body) == {"repos"}
    assert [(r["repo"], r["owner_source"]) for r in body["repos"]] == [
        ("acme/every-key", "registration"),
        ("acme/core", "tenant_repos"),
        ("acme/plain", "registration"),
    ]


def test_the_answer_is_the_wire_fixture_the_frontend_reads(ask: Ask) -> None:
    assert {
        "response": _wire_answer(ask),
        "mirror_statuses": list(MIRROR_STATUSES),
        "owner_sources": list(OWNER_SOURCES),
    } == json.loads(_WIRE.read_text(encoding="utf-8"))


def test_the_answer_has_exactly_the_properties_types_ts_declares(ask: Ask) -> None:
    src = _read_contract(_CONTRACT)
    response = _interface_properties(src, "RegisteredReposResponse", _CONTRACT)
    row = _interface_properties(src, "RegisteredRepo", _CONTRACT)
    mirror = _interface_properties(src, "MirrorState", _CONTRACT)
    assert row["repo"] is False and row["mirror_state"] is False  # both required

    body = _wire_answer(ask)
    assert set(body) == set(response)
    for sent in body["repos"]:
        assert {p for p, optional in row.items() if not optional} <= set(sent)
        assert set(sent) <= set(row)
    assert set(body["repos"][0]["mirror"]) == set(mirror) == set(MIRROR_KEYS)


def test_the_vocabularies_are_the_types_ts_unions() -> None:
    src = _read_contract(_CONTRACT)
    assert set(MIRROR_STATUSES) == _string_union(src, "MirrorStatus", _CONTRACT)
    assert set(OWNER_SOURCES) == _string_union(src, "OwnerSource", _CONTRACT)


# ---- whose row it is --------------------------------------------------------


@pytest.mark.parametrize(
    ("owned", "listed"),
    [
        ([("acme/core", "owner")], True),
        ([("ACME/Core", "owner")], True),
        ([("acme/core", "observer")], False),
        ([("acme/other", "owner")], False),
        ([], False),
    ],
)
def test_a_row_without_a_tenant_is_listed_only_for_its_owner(
    ask: Ask, owned: list[tuple[str, str]], listed: bool
) -> None:
    response, _ = ask(_canonical(_row("acme/core", None)), _owned(*owned))
    assert response.status_code == 200
    assert [r["repo"] for r in response.json()["repos"]] == ["acme/core"] * listed


def test_another_tenants_row_stays_out_even_when_the_caller_owns_the_repo(
    ask: Ask,
) -> None:
    response, _ = ask(
        _canonical(_row("acme/core", OTHER), _row("acme/x", None)),
        _owned(("acme/core", "owner")),
    )
    assert response.json() == {"repos": []}


@pytest.mark.parametrize(
    ("rows", "expected"),
    [
        ([], []),
        ([_row("other/a", OTHER)], []),
        ([_row("acme/a", str(CALLER)), _row("other/a", OTHER)], ["acme/a"]),
    ],
)
def test_ownership_is_not_read_when_every_row_has_a_tenant(
    ask: Ask, rows: list[dict[str, Any]], expected: list[str]
) -> None:
    response, coord = ask(_canonical(*rows), httpx.ReadError("must not be read"))
    assert response.status_code == 200
    assert [r["repo"] for r in response.json()["repos"]] == expected
    assert coord.paths == [CANONICAL]


def test_both_reads_carry_the_callers_bearer_and_tenant_selection(ask: Ask) -> None:
    _, coord = ask(_canonical(_row("acme/core", None)), _owned())
    assert coord.paths == [CANONICAL, OWNERSHIP]
    for _, headers in coord.calls:
        assert headers["Authorization"] == "Bearer caller-token"
        assert headers["X-Qontinui-Active-Tenant"] == str(CALLER)


def test_a_row_without_a_tenant_is_never_placed_without_the_ownership_read() -> None:
    with pytest.raises(ValueError, match="ownership"):
        tenant_registered_repos([_row("acme/core", None)], CALLER, None)


# ---- a read that cannot be trusted is a 502 naming its door -----------------

NOT_JSON = b"<html>"


@pytest.mark.parametrize(
    "canonical",
    [
        {"repos": []},
        {"canonical_repos": None},
        {"canonical_repos": {}},
        [],
        {"canonical_repos": ["acme/core"]},
        {"canonical_repos": [{"tenant_id": None}]},
        {"canonical_repos": [{"repo": "", "tenant_id": None}]},
        {"canonical_repos": [{"repo": 7, "tenant_id": None}]},
        {"canonical_repos": [{"repo": "acme/core", "tenant_id": "not-a-uuid"}]},
        {"canonical_repos": [{"repo": "acme/core", "tenant_id": 7}]},
        NOT_JSON,
        httpx.ReadError("reset"),
    ],
)
def test_an_unusable_registry_read_is_a_502(ask: Ask, canonical: Any) -> None:
    if canonical is NOT_JSON:
        canonical = httpx.Response(200, content=NOT_JSON)
    response, _ = ask(canonical)
    assert response.status_code == 502
    assert CANONICAL in response.json()["detail"]


@pytest.mark.parametrize(
    "owned",
    [
        httpx.Response(500, text="boom"),
        httpx.Response(403, text="no"),
        httpx.Response(200, content=NOT_JSON),
        {"total": 0},
        {"repos": ["acme/core"]},
        {"repos": [{"role": "owner"}]},
        httpx.ReadError("reset"),
    ],
)
def test_an_unusable_ownership_read_is_a_502(ask: Ask, owned: Any) -> None:
    response, _ = ask(
        _canonical(_row("acme/a", str(CALLER)), _row("acme/core", None)), owned
    )
    assert response.status_code == 502
    assert OWNERSHIP in response.json()["detail"]


def test_a_row_whose_tenant_cannot_be_read_is_not_named_to_the_caller(
    ask: Ask,
) -> None:
    response, _ = ask(_canonical(_row("other/private", "not-a-uuid")))
    assert response.status_code == 502
    assert "other/private" not in response.text


@pytest.mark.parametrize(
    ("canonical", "owned", "action"),
    [
        (httpx.ReadError("reset"), None, "retry_later"),
        ({"repos": []}, None, "report_defect"),
        (_canonical(_row("acme/core", None)), httpx.ReadError("x"), "retry_later"),
        (_canonical(_row("acme/core", None)), {"total": 0}, "report_defect"),
    ],
)
def test_the_502_says_whether_asking_again_can_help(
    canonical: Any, owned: Any, action: str
) -> None:
    from app.api.v1.endpoints.operations import list_repos
    from app.core.refusal import RefusalHTTPException

    coord = FakeCoord({CANONICAL: canonical, OWNERSHIP: owned})
    with (
        patch("app.api.v1.endpoints.operations.httpx.AsyncClient", return_value=coord),
        pytest.raises(RefusalHTTPException) as caught,
    ):
        asyncio.run(list_repos(tenant_id=CALLER))
    assert caught.value.body()["refusal"]["next_action"]["kind"] == action


def test_coords_own_refusal_of_the_registry_read_is_passed_on(ask: Ask) -> None:
    response, _ = ask(httpx.Response(503, text="warming up"))
    assert response.status_code == 503


@pytest.mark.parametrize("door", [CANONICAL, OWNERSHIP])
@pytest.mark.parametrize(
    ("error", "status"),
    [(httpx.ConnectError("down"), 502), (httpx.ReadTimeout("slow"), 504)],
)
def test_an_unreachable_coord_keeps_the_proxys_own_answer(
    ask: Ask, door: str, error: Exception, status: int
) -> None:
    canonical = error if door == CANONICAL else _canonical(_row("acme/core", None))
    response, coord = ask(canonical, error)
    assert response.status_code == status
    assert coord.paths[-1] == door
    assert "could not be read" not in str(response.json())


# ---- the mirror -------------------------------------------------------------


@pytest.mark.parametrize(
    ("bag", "status"),
    [
        (None, "unknown"),
        ("synced", "unknown"),
        ({}, "unknown"),
        (SYNCED, "synced"),
        ({**SYNCED, "main_relation": "github_only"}, "synced"),
        ({**SYNCED, "main_relation": None}, "unknown"),
        ({**SYNCED, "main_relation": ["equal"]}, "unknown"),
        ({**SYNCED, "main_relation": "from_a_newer_coord"}, "unknown"),
        ({**SYNCED, "github_fetched_at": None}, "unknown"),
        ({**SYNCED, "coord_main_sha": None}, "unknown"),
        ({**SYNCED, "github_main_sha": ""}, "unknown"),
        ({"drift": False}, "unknown"),
        ({"drift": True}, "drifting"),
        ({**SYNCED, "main_relation": "bare_behind"}, "drifting"),
        ({**SYNCED, "main_relation": "bare_ahead"}, "drifting"),
        ({**SYNCED, "main_relation": "diverged"}, "drifting"),
        ({**SYNCED, "fetch_error": "fatal: x"}, "stale"),
        ({**SYNCED, "fetch_error": " "}, "synced"),
        ({**SYNCED, "drift": True, "fetch_error": "fatal: x"}, "drifting"),
        ({**SYNCED, "drift": True, "error": "fatal: x"}, "error"),
        ({"error": ""}, "unknown"),
        (EVERY_KEY, "deleted"),
        ({**SYNCED, "repo_deleted": False}, "synced"),
    ],
)
def test_mirror_status(bag: Any, status: str) -> None:
    assert mirror_status(bag) == status


def test_the_mirror_carries_only_the_declared_keys() -> None:
    assert mirror_view(None) is None
    assert mirror_view({"drift": True, "default_branch": "master"}) == {"drift": True}


TRACE = "12:00:00.123456 http.c:845"


@pytest.mark.parametrize(
    ("text", "shown"),
    [
        ("fatal: not found", "fatal: not found"),
        (
            f"{TRACE} <= content-type: text/plain; charset=utf-8; {TRACE} => x; "
            "fatal: not found; exit 128",
            "fatal: not found; exit 128 (2 trace lines omitted)",
        ),
        (f"{TRACE} => x", "(1 trace line omitted)"),
        (
            f"fetch failed: git fetch for a/b failed: {TRACE} => x; y; fatal: no",
            "fetch failed: git fetch for a/b failed; fatal: no (1 trace line omitted)",
        ),
        ("x" * 301, "x" * 300 + "…"),
    ],
)
def test_error_text_loses_gits_trace_lines_and_its_length(
    text: str, shown: str
) -> None:
    assert mirror_error_text(text) == shown
    assert mirror_view({"error": text, "fetch_error": text}) == {
        "error": shown,
        "fetch_error": shown,
    }
