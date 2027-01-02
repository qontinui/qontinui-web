"""``GET /admin/coord/overlord/activity``: what can be asked for, by whom, and how
long an answer is kept.

Plan ``2027-01-01-overlord-activity-rules-and-training-in-web``, decision D9. What is
read from coord is in ``test_overlord_activity_reads.py``.
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID

import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.api.v1.endpoints import overlord_activity
from app.api.v1.endpoints.operations import require_coord_tenant_member_target
from app.services.coord_identity import CoordIdentity, CoordTenant
from app.services.coord_service_account import CoordServiceAccountDisabledError
from tests._ops_patch import patch_ops
from tests._overlord import follow_up, new_id
from tests._overlord_coord import (
    OTHER_TENANT,
    TENANT,
    URL,
    USER,
    Coord,
    RealClient,
    answer_of,
    answering,
    app_of,
    ask,
    new_process,
    row,
    rows,
)


@pytest.fixture(autouse=True)
def service_account() -> Iterator[MagicMock]:
    with new_process() as account:
        yield account


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    """The time by which an answer is kept; a test moves it by writing into it."""
    now = [100.0]
    monkeypatch.setattr(overlord_activity._answers, "_clock", lambda: now[0])
    return now


# ---- What a request can ask for ----------------------------------------------


@pytest.mark.parametrize(
    ("query", "groups"),
    [
        ("", ["work_left"]),
        ("?follow_ups=true", ["work_left", "follow_ups"]),
        ("?lines=false", []),
    ],
)
def test_the_lines_are_listed_as_asked(query: str, groups: list[str]) -> None:
    coord = Coord([row(), row(hours_ago=2, evidence=follow_up())])
    answer = answer_of(coord, query)
    assert [line["group"] for line in answer["lines"]] == groups
    assert answer["counts"]["follow_ups"] == 1


@pytest.mark.parametrize("hours", ["0", "25", "8760", "day"])
def test_only_the_three_windows_are_served(hours: str) -> None:
    coord = Coord()
    assert ask(coord, f"?hours={hours}").status_code == 422
    assert coord.requests == []


# ---- One answer for a while --------------------------------------------------


def _reads(coord: Coord) -> int:
    return len(coord.asked(finish_counts="true"))


def test_an_answer_is_kept_for_a_minute(clock: list[float]) -> None:
    coord = Coord(rows(1))
    first = answer_of(coord)
    clock[0] += 59
    assert answer_of(coord) == first
    assert answer_of(coord, "?lines=false")["counts"] == first["counts"]
    assert _reads(coord) == 1
    clock[0] += 1
    answer_of(coord)
    assert _reads(coord) == 2


def test_the_minute_begins_when_the_reading_does(clock: list[float]) -> None:
    """ "Up to a minute old" has to hold however long coord took."""
    coord = Coord(rows(1))

    def slowly() -> None:
        clock[0] += 30

    coord.then[0] = slowly
    answer_of(coord)
    clock[0] += 30
    answer_of(coord)
    assert _reads(coord) == 2


def test_an_answer_with_a_gap_is_not_kept(clock: list[float]) -> None:
    coord = Coord(rows(450))
    coord.broken[200] = 2
    assert not answer_of(coord)["complete"]
    coord.broken.clear()
    assert answer_of(coord)["complete"]
    assert _reads(coord) == 2


def test_fresh_reads_again_but_not_twice_in_ten_seconds(clock: list[float]) -> None:
    coord = Coord(rows(1))
    answer_of(coord)
    clock[0] += 9
    answer_of(coord, "?fresh=true")
    assert _reads(coord) == 1
    clock[0] += 1
    answer_of(coord, "?fresh=true")
    assert _reads(coord) == 2


def test_each_project_and_each_window_has_its_own_answer() -> None:
    coord = Coord(rows(1))
    answer_of(coord)
    answer_of(coord, tenant=OTHER_TENANT)
    answer_of(coord, "?hours=168")
    assert _reads(coord) == 3
    tenants = [
        request.headers["X-Qontinui-Active-Tenant"]
        for request in coord.requests
        if request.url.params.get("finish_counts")
    ]
    assert tenants == [str(TENANT), str(OTHER_TENANT), str(TENANT)]


async def _ask_at_once(number: int, coord: Coord) -> tuple[list[httpx.Response], int]:
    """The answers, and how many reads of coord ran at the same time at most."""
    running, most = 0, 0

    async def slowly(request: httpx.Request) -> httpx.Response:
        nonlocal running, most
        running += 1
        most = max(most, running)
        await asyncio.sleep(0.01)
        running -= 1
        return coord(request)

    page = RealClient(transport=httpx.ASGITransport(app_of()), base_url="http://test")
    with answering(slowly):
        async with page:
            answers = await asyncio.gather(*(page.get(URL) for _ in range(number)))
    return list(answers), most


@pytest.mark.asyncio
async def test_all_who_ask_at_the_same_time_share_one_answer() -> None:
    coord = Coord(rows(450))
    (first, second), most = await _ask_at_once(2, coord)
    assert (first.status_code, second.status_code) == (200, 200)
    assert first.json() == second.json()
    assert _reads(coord) == 1
    assert 1 < most <= 6


@pytest.mark.asyncio
async def test_all_who_wait_share_a_failure() -> None:
    """Otherwise each in turn waits for coord to fail once more."""
    coord = Coord(rows(1))
    coord.broken[0] = 100
    answers, _ = await _ask_at_once(6, coord)
    assert [answer.status_code for answer in answers] == [502] * 6
    assert _reads(coord) == 2


# ---- Web's own credential ----------------------------------------------------


def test_without_the_service_credential_it_is_a_503(service_account: MagicMock) -> None:
    service_account._headers.side_effect = CoordServiceAccountDisabledError("off")
    coord = Coord()
    resp = ask(coord)
    assert resp.status_code == 503
    assert resp.json()["detail"]["error"] == "coord_integration_disabled"
    assert coord.requests == []


@pytest.mark.parametrize(
    "failure",
    [
        RuntimeError("coord refused the token"),
        httpx.ConnectError("refused"),
        ValueError("no JSON"),
        KeyError("token"),
    ],
    ids=lambda failure: type(failure).__name__,
)
def test_when_web_cannot_sign_in_to_coord_the_page_is_told(
    service_account: MagicMock, failure: Exception
) -> None:
    service_account._headers.side_effect = failure
    resp = ask(Coord())
    assert resp.status_code == 502
    assert resp.json()["detail"] == {
        "error": "coord_sign_in_failed",
        "message": "web could not sign in to coord; what the overlord did is "
        "unavailable.",
    }


# ---- Who may read it ---------------------------------------------------------


def _member(*slugs: str, home: UUID | None = TENANT) -> CoordIdentity:
    """A person with the lowest role in the named projects, and no other."""
    ids = {"here": TENANT, "there": OTHER_TENANT}
    return CoordIdentity(
        operator_id=None,
        home_tenant_id=home,
        email=None,
        roles=("operator",),
        tenants=tuple(
            CoordTenant(tenant_id=ids[slug], slug=slug, roles=("operator",))
            for slug in slugs
        ),
        is_admin=False,
    )


def _ask_through_the_gate(coord: Coord, identity: CoordIdentity) -> httpx.Response:
    """Asks for the project "there"."""
    with (
        answering(coord),
        patch_ops("get_coord_identity", AsyncMock(return_value=identity)),
    ):
        return TestClient(app_of(tenant=None)).get(
            URL,
            headers={
                "Authorization": "Bearer operator-token",
                "X-Qontinui-Active-Tenant": "there",
            },
        )


def test_a_project_the_reader_does_not_belong_to_is_never_read() -> None:
    """Named all the same, it is the reader's own project that is read."""
    coord = Coord([row("B", question_id=new_id())])
    resp = _ask_through_the_gate(coord, _member("here"))
    assert resp.status_code == 200, resp.json()
    assert {
        request.headers["X-Qontinui-Active-Tenant"] for request in coord.requests
    } == {str(TENANT)}


def test_who_belongs_to_no_project_reads_nothing() -> None:
    coord = Coord()
    resp = _ask_through_the_gate(coord, _member(home=None))
    assert resp.status_code == 403
    assert resp.json()["detail"] == "tenant_not_resolved"
    assert coord.requests == []


def test_each_door_gets_the_credential_it_opens_to() -> None:
    """All of them in the project the reader chose. The lowest role is enough."""
    coord = Coord([row("B", question_id=new_id())])
    resp = _ask_through_the_gate(coord, _member("here", "there"))
    assert resp.status_code == 200, resp.json()
    for request in coord.requests:
        overlords = request.url.path.startswith("/coord/overlord/")
        assert request.headers["Authorization"] == (
            "Bearer service-token" if overlords else "Bearer operator-token"
        )
        assert request.headers.get("X-Qontinui-User-Id") == (
            str(USER) if overlords else None
        )
        assert request.headers["X-Qontinui-Active-Tenant"] == str(OTHER_TENANT)


def test_a_refused_gate_is_refused_before_coord_is_called() -> None:
    def refuse() -> UUID:
        raise HTTPException(status_code=403, detail="tenant_not_resolved")

    app = app_of()
    app.dependency_overrides[require_coord_tenant_member_target] = refuse
    coord = Coord()
    with answering(coord):
        assert TestClient(app).get(URL).status_code == 403
    assert coord.requests == []
