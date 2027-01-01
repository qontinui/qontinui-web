"""Logged time, the base currency, the ledger and the estimate comparison.

The same harness as ``tests/test_overview_costs.py``: full HTTP through
``ASGITransport`` against real Postgres, with coord's answer to "who is
calling, in which project" stubbed. What it proves:

* **member_self** — a team member logs and changes their own time and nobody
  else's; an editor anybody's; ``editable`` is the answer the API enforces;
* a price is copied onto an entry at the baseline's primary tier and survives
  a rate edit; a refusal leaves the entry as it was;
* 24 hours a day per person, under any spelling of the name;
* removing a phase, or its estimate, unties its time as a logged write;
* rates are typed on write, never carried across a change of base currency,
  and a currency with none is named and left out, never converted at 1:1;
* the ledger adds up to the summary and its CSV is exact and inert;
* the comparison never shows a partial sum as a whole.
"""

from __future__ import annotations

import asyncio
import csv
import io
from decimal import Decimal
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.overview import (
    ChangeLog,
    EffortEntry,
    Estimate,
    OverviewSettings,
    Phase,
)
from app.overview.effort import project_member_by_subject
from app.services.overview_fx import FxBook, unchanged_rates
from tests.test_overview_costs import API, TENANT_A, TENANT_B, _app, _client

pytestmark = pytest.mark.asyncio

M = 1_000_000
EFFORT = f"{API}/costs/effort-entries"
DAY = "2026-09-14"


async def _user(db: AsyncSession, name: str):
    from app.models.user import User

    user = User(
        email=f"{name.lower()}_{uuid4().hex[:8]}@example.com",
        username=f"{name.lower()}_{uuid4().hex[:8]}",
        full_name=name,
        cognito_sub=f"sub-{name.lower()}-{uuid4().hex[:8]}",
        is_active=True,
        is_verified=True,
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


@pytest_asyncio.fixture()
async def users(async_db_session: AsyncSession) -> dict[str, Any]:
    return {n: await _user(async_db_session, n.title()) for n in ("ann", "bob", "amy")}


@pytest_asyncio.fixture()
async def ann(async_db_session, users):
    app = _app(async_db_session, users["ann"], TENANT_A, ("operator",))
    async with _client(app) as c:
        yield c


@pytest_asyncio.fixture()
async def bob(async_db_session, users):
    app = _app(async_db_session, users["bob"], TENANT_A, ("operator",))
    async with _client(app) as c:
        yield c


@pytest_asyncio.fixture()
async def admin(async_db_session, users):
    app = _app(async_db_session, users["amy"], TENANT_A, ("admin",))
    async with _client(app) as c:
        yield c


async def _log(client: httpx.AsyncClient, **body: Any) -> dict[str, Any]:
    response = await client.post(EFFORT, json={"work_date": DAY, "hours": "4", **body})
    assert response.status_code == 201, response.text
    item: dict[str, Any] = response.json()["item"]
    return item


async def _refused(client: httpx.AsyncClient, status: int, **body: Any) -> str:
    response = await client.post(EFFORT, json={"work_date": DAY, "hours": "4", **body})
    assert response.status_code == status, response.text
    return str(response.json()["error"])


async def _patch(
    client: httpx.AsyncClient, item: dict[str, Any], **body: Any
) -> httpx.Response:
    return await client.patch(
        f"{EFFORT}/{item['id']}",
        json=body,
        headers={"If-Match": f'"{item["version"]}"'},
    )


async def _settings(client: httpx.AsyncClient, **body: Any) -> dict[str, Any]:
    response = await client.put(f"{API}/settings", json=body)
    assert response.status_code == 200, response.text
    saved: dict[str, Any] = response.json()
    return saved


async def _cost(client: httpx.AsyncClient, **body: Any) -> dict[str, Any]:
    response = await client.post(
        f"{API}/cost-entries",
        json={
            "incurred_on": DAY,
            "description": "Laptop",
            "amount_micros": 10 * M,
            "currency": "USD",
            **body,
        },
    )
    assert response.status_code == 201, response.text
    item: dict[str, Any] = response.json()["item"]
    return item


def _content(
    rate: int = 800 * M,
    *,
    phases: tuple[str, ...] = ("A0", "A1"),
    multiplier: str = "1",
) -> dict[str, Any]:
    """BE is priced, QA is not, PO is the client's. Each phase plans 10 BE
    days and 5 PO days; A1 also plans 2 QA days."""

    def task(phase: str) -> dict[str, Any]:
        days = {"BE": "10", "PO": "5", **({"QA": "2"} if phase == "A1" else {})}
        return {
            "number": f"{phase}.1",
            "title": "Work",
            "efforts": [
                {"role_code": r, "planned_person_days": d} for r, d in days.items()
            ],
        }

    return {
        "roles": [
            {
                "code": "BE",
                "name": "Backend",
                "day_rate_micros": rate,
                "currency": "EUR",
            },
            {"code": "QA", "name": "Tester"},
            {"code": "PO", "name": "Product owner", "client_side": True},
        ],
        "phases": [{"code": p, "name": p, "tasks": [task(p)]} for p in phases],
        "price_tiers": [
            {"name": "List", "multiplier": "3", "is_primary": False},
            {"name": "Agreed", "multiplier": multiplier, "is_primary": True},
        ],
    }


async def _baseline(client: httpx.AsyncClient, **content: Any) -> dict[str, Any]:
    response = await client.post(
        f"{API}/estimates",
        json={
            "name": "Plan",
            "purpose": "budget",
            "is_baseline": True,
            "content": _content(**content),
        },
    )
    assert response.status_code == 201, response.text
    item: dict[str, Any] = response.json()["item"]
    return item


def _phase_id(estimate: dict[str, Any], code: str) -> str:
    return str(
        next(p["id"] for p in estimate["content"]["phases"] if p["code"] == code)
    )


# ===========================================================================
# Whose time it is
# ===========================================================================


class TestMemberSelf:
    async def test_a_member_writes_their_own_time_only(self, ann, bob, users) -> None:
        mine = await _log(ann)
        assert mine["person_user_id"] == str(users["ann"].id)
        assert (mine["person"], mine["editable"]) == ("Ann", True)

        seen = (await bob.get(f"{EFFORT}/{mine['id']}")).json()
        assert seen["can_edit"] is True  # he may log his OWN time
        assert seen["item"]["editable"] is False
        refused = await _patch(bob, mine, hours="9")
        assert (refused.status_code, refused.json()["error"]) == (403, "not_your_entry")
        gone = await bob.delete(f"{EFFORT}/{mine['id']}", headers={"If-Match": '"1"'})
        assert gone.status_code == 403

        # He can neither log as her, nor borrow her name, nor hand her his own.
        ann_id = str(users["ann"].id)
        assert await _refused(bob, 403, person_user_id=ann_id) == "not_your_entry"
        assert await _refused(bob, 403, person="Ann") == "not_your_entry"
        own = await _log(bob)
        for change in ({"person_user_id": ann_id}, {"person": "Ann"}):
            assert (await _patch(bob, own, **change)).status_code == 403
        assert (await _patch(bob, own, person_user_id=None)).status_code == 403

        assert (await _patch(ann, mine, hours="5")).status_code == 200
        listed = (await ann.get(EFFORT, params={"mine": "true"})).json()["items"]
        assert [i["id"] for i in listed] == [mine["id"]]

    async def test_an_editor_writes_anybodys(self, admin, ann, bob) -> None:
        mine = await _log(ann)
        changed = await _patch(admin, mine, hours="3")
        assert changed.status_code == 200, changed.text
        carol = await _log(admin, person="Carol")
        assert carol["person_user_id"] is None
        await _settings(admin, editing_roles=["admin", "operator"])
        assert (await bob.get(f"{EFFORT}/{mine['id']}")).json()["item"]["editable"]
        took = await _patch(bob, changed.json()["item"], hours="2")
        assert took.status_code == 200, took.text

    async def test_naming_yourself_is_logging_your_own_time(self, admin, users) -> None:
        # Kept as a bare name, the same person's day would be counted twice.
        await _log(admin, hours="20")
        assert await _refused(admin, 422, person=" amy ", hours="5") == "day_over_24h"
        typed = await _log(admin, person="AMY", hours="1")
        assert typed["person_user_id"] == str(users["amy"].id)
        carol = await _log(admin, person="Carol", hours="1")
        taken = await _patch(admin, carol, person="Amy", person_user_id=None)
        assert taken.json()["item"]["person_user_id"] == str(users["amy"].id)

    async def test_a_member_holds_a_role(self, monkeypatch) -> None:
        answer: dict[str, Any] = {}

        async def coord(path: str, **_: Any) -> dict[str, Any]:
            assert path == "/admin/coord/operators"
            return answer

        monkeypatch.setattr("app.api.v1.endpoints.operations._proxy_coord_get", coord)

        async def member() -> bool | None:
            return await project_member_by_subject(TENANT_A, "sub-1")

        assert await member() is None  # not the documented shape
        answer["operators"] = [{"sso_subject": "sub-2", "roles": ["admin"]}]
        assert await member() is False
        # Coord also lists whoever is homed in the project with no role in it.
        answer["operators"] = [{"sso_subject": "sub-1", "roles": []}]
        assert await member() is False
        answer["operators"] = [{"sso_subject": "sub-1", "roles": ["operator"]}]
        assert await member() is True

    async def test_naming_another_account_needs_proof_of_membership(
        self, admin, users, monkeypatch
    ) -> None:
        answers: dict[str, bool | None] = {"member": None}

        async def asked(tenant_id: UUID, subject: str) -> bool | None:
            assert (tenant_id, subject) == (TENANT_A, users["bob"].cognito_sub)
            return answers["member"]

        monkeypatch.setattr("app.overview.effort.project_member_by_subject", asked)
        bob_id = str(users["bob"].id)
        # Coord silent is "cannot tell", never "yes".
        error = await _refused(admin, 422, person_user_id=bob_id)
        assert error == "membership_unverified"
        answers["member"] = False
        assert await _refused(admin, 422, person_user_id=bob_id) == "not_a_member"
        answers["member"] = True
        logged = await _log(admin, person_user_id=bob_id)
        assert (logged["person"], logged["person_user_id"]) == ("Bob", bob_id)
        unknown = await _refused(admin, 422, person_user_id=str(uuid4()))
        assert unknown == "unknown_person"
        # Correcting the name keeps the account; another name lets go of it.
        nick = await _log(admin, person="Bobby", person_user_id=bob_id)
        for name in ("bobby", "Bob"):
            nick = (await _patch(admin, nick, person=name)).json()["item"]
            assert (nick["person"], nick["person_user_id"]) == (name, bob_id)
        given = (await _patch(admin, nick, person="Ivo")).json()["item"]
        assert (given["person"], given["person_user_id"]) == ("Ivo", None)
        # An entry that changes hands takes the new person's name with it.
        handed = await _patch(admin, await _log(admin), person_user_id=bob_id)
        assert handed.json()["item"]["person"] == "Bob"

    async def test_correcting_a_name_never_moves_the_entry(
        self, admin, users, monkeypatch
    ) -> None:
        async def asked(tenant_id: UUID, subject: str) -> bool | None:
            return True

        monkeypatch.setattr("app.overview.effort.project_member_by_subject", asked)
        bob_id = str(users["bob"].id)
        nick = await _log(admin, person="Bobby", person_user_id=bob_id)
        # The editor shares the account's name; the entry is still the other's.
        monkeypatch.setattr(users["amy"], "full_name", "Bob")
        for name in ("Bob", "BOB"):
            nick = (await _patch(admin, nick, person=name)).json()["item"]
            assert (nick["person"], nick["person_user_id"]) == (name, bob_id)
        # Their own name on their own entry keeps it theirs, null or not.
        own = await _log(admin)
        same = await _patch(admin, own, person="Bob", person_user_id=None)
        assert same.json()["item"]["person_user_id"] == str(users["amy"].id)
        # An account with no full name goes by its e-mail.
        monkeypatch.setattr(users["bob"], "full_name", None)
        email = users["bob"].email
        nick = (await _patch(admin, nick, person=email)).json()["item"]
        assert (nick["person"], nick["person_user_id"]) == (email, bob_id)

    async def test_another_project_sees_nothing(
        self, ann, async_db_session, users
    ) -> None:
        mine = await _log(ann)
        app = _app(async_db_session, users["ann"], TENANT_B, ("admin",))
        async with _client(app) as elsewhere:
            assert (await elsewhere.get(f"{EFFORT}/{mine['id']}")).status_code == 404
            assert (await elsewhere.get(EFFORT)).json()["items"] == []
            assert (await elsewhere.get(f"{API}/costs/ledger")).json()["rows"] == []

    async def test_an_outside_role_is_refused(self, async_db_session, users) -> None:
        app = _app(async_db_session, users["ann"], TENANT_A, ("helper",))
        async with _client(app) as outside:
            assert (await outside.get(EFFORT)).status_code == 403
            assert await _refused_status(outside) == 403
            assert (await outside.get(f"{API}/costs/ledger")).status_code == 403


async def _refused_status(client: httpx.AsyncClient) -> int:
    return (
        await client.post(EFFORT, json={"work_date": DAY, "hours": "1"})
    ).status_code


class TestRules:
    async def test_a_persons_day_holds_24_hours(self, admin, ann) -> None:
        long = await _log(ann, hours="20")
        assert await _refused(ann, 422, hours="4.5") == "day_over_24h"
        rest = await _log(ann, hours="4")
        # An entry does not count against itself…
        assert (await _patch(ann, long, hours="19")).status_code == 200
        # …and a move onto a full day is refused.
        await _log(ann, work_date="2026-09-15", hours="22")
        moved = await _patch(ann, rest, work_date="2026-09-15")
        assert moved.json()["error"] == "day_over_24h"
        # Somebody without an account is one person however the name is typed.
        await _log(admin, person="Carol  Jones", hours="20")
        error = await _refused(admin, 422, person=" carol jones", hours="5")
        assert error == "day_over_24h"

    async def test_bad_bodies_are_refused(self, ann) -> None:
        item = await _log(ann)
        for body in ({"hours": "0"}, {"hours": "25"}, {"work_date": "1000-01-01"}):
            response = await ann.post(
                EFFORT, json={"work_date": DAY, "hours": "1", **body}
            )
            assert response.status_code == 422, body
        for change in ({}, {"hours": None}, {"note": None}, {"work_date": None}):
            assert (await _patch(ann, item, **change)).status_code == 422, change
        assert (await ann.get(EFFORT, params={"from": "soon"})).json()[
            "error"
        ] == "bad_filter"

    async def test_a_stale_edit_is_refused_with_the_servers_copy(self, ann) -> None:
        item = await _log(ann)
        assert (await _patch(ann, item, hours="5")).status_code == 200
        stale = await _patch(ann, item, hours="6")
        assert stale.status_code == 409
        assert stale.json()["current"]["hours"] == "5.00"

    async def test_filters(self, admin, ann) -> None:
        estimate = await _baseline(admin)
        phase = _phase_id(estimate, "A0")
        placed = await _log(ann, phase_id=phase)
        loose = await _log(ann, work_date="2026-09-20")

        async def ids(**params: str) -> list[str]:
            items = (await ann.get(EFFORT, params=params)).json()["items"]
            return [i["id"] for i in items]

        assert await ids() == [loose["id"], placed["id"]]
        assert await ids(phase_id=phase) == [placed["id"]]
        assert await ids(phase_id="none") == [loose["id"]]
        assert await ids(**{"from": "2026-09-15"}) == [loose["id"]]
        assert await ids(to="2026-09-15") == [placed["id"]]
        cut = (await ann.get(EFFORT, params={"limit": "1"})).json()
        assert len(cut["items"]) == 1 and cut["degraded"]


# ===========================================================================
# The price copied onto an entry
# ===========================================================================


class TestPrice:
    async def test_it_survives_a_rate_edit(self, admin, ann) -> None:
        estimate = await _baseline(admin, multiplier="0.5")
        await _settings(admin, labour_billing="day_rates", hours_per_day="8")
        assert await _refused(ann, 422) == "role_required"
        assert await _refused(ann, 422, role_code="QA") == "role_not_priced"
        assert await _refused(ann, 422, role_code="XX") == "role_not_priced"
        # The client's own people are in the plan and are never billed.
        client_side = await _log(ann, role_code="PO")
        assert client_side["rate_micros_used"] is None

        item = await _log(ann, role_code="BE")
        assert item["rate_micros_used"] == 400 * M  # 800 at the 0.5 primary tier
        assert item["rate_currency"] == "EUR"
        assert item["hours_per_day_used"] == "8.00"
        assert item["cost_micros"] == 200 * M

        saved = await admin.patch(
            f"{API}/estimates/{estimate['id']}",
            json={"content": _content(1000 * M)},
            headers={"If-Match": '"1"'},
        )
        assert saved.status_code == 200, saved.text
        noted = (await _patch(ann, item, note="x")).json()["item"]
        assert noted["rate_micros_used"] == 400 * M
        # A refused role leaves the entry exactly as it was.
        refused = await _patch(ann, noted, role_code="QA")
        assert refused.json()["error"] == "role_not_priced"
        kept = (await ann.get(f"{EFFORT}/{item['id']}")).json()["item"]
        assert (kept["role_code"], kept["version"]) == ("BE", 2)
        assert kept["rate_micros_used"] == 400 * M
        later = await _log(ann, role_code="BE", work_date="2026-09-15")
        assert later["rate_micros_used"] == 1000 * M

    async def test_time_logged_unbilled_is_priced_on_its_next_edit(
        self, admin, ann
    ) -> None:
        await _baseline(admin)
        item = await _log(ann, hours="8", role_code="BE")
        assert item["cost_micros"] is None
        await _settings(admin, labour_billing="day_rates")
        priced = (await _patch(ann, item, note="x")).json()["item"]
        assert priced["cost_micros"] == 800 * M
        # A role with no rate does not stop the hours being put right.
        await _settings(admin, labour_billing="unbilled")
        tester = await _log(ann, hours="8", role_code="QA", work_date="2026-09-15")
        await _settings(admin, labour_billing="day_rates")
        fixed = await _patch(ann, tester, hours="0.8")
        assert fixed.status_code == 200, fixed.text
        assert fixed.json()["item"]["hours"] == "0.80"
        assert fixed.json()["item"]["cost_micros"] is None
        # A role change under another billing drops a price that described the
        # old role.
        await _settings(admin, labour_billing="fixed_fee")
        moved = (await _patch(ann, priced, role_code="QA")).json()["item"]
        assert moved["rate_micros_used"] is None


# ===========================================================================
# Time outlives a re-planned phase
# ===========================================================================


class TestPhases:
    async def _history(self, db: AsyncSession, item: dict[str, Any]) -> ChangeLog:
        return (
            (
                await db.execute(
                    select(ChangeLog)
                    .where(
                        ChangeLog.resource == "effort_entries",
                        ChangeLog.record_id == item["id"],
                    )
                    .order_by(ChangeLog.version_after.desc())
                )
            )
            .scalars()
            .first()
        )

    async def test_a_removed_phase_unties_its_time_as_a_logged_write(
        self, admin, ann, async_db_session
    ) -> None:
        estimate = await _baseline(admin)
        kept = await _log(ann, phase_id=_phase_id(estimate, "A0"))
        loose = await _log(ann, phase_id=_phase_id(estimate, "A1"))
        saved = await admin.patch(
            f"{API}/estimates/{estimate['id']}",
            json={"content": _content(phases=("A0",))},
            headers={"If-Match": '"1"'},
        )
        assert saved.status_code == 200, saved.text
        now = (await ann.get(f"{EFFORT}/{loose['id']}")).json()["item"]
        assert (now["phase_id"], now["version"]) == (None, 2)
        row = await self._history(async_db_session, loose)
        assert (row.version_before, row.version_after) == (1, 2)
        assert row.before["phase_id"] == loose["phase_id"]
        assert row.after["phase_id"] is None
        # The reader's own permission is not part of the record.
        assert "editable" not in row.before and "editable" not in row.after
        still = (await ann.get(f"{EFFORT}/{kept['id']}")).json()["item"]
        assert (still["phase_id"], still["version"]) == (kept["phase_id"], 1)

    async def test_a_deleted_estimate_unties_all_of_its_time(
        self, admin, ann, async_db_session
    ) -> None:
        estimate = await _baseline(admin)
        item = await _log(ann, phase_id=_phase_id(estimate, "A0"))
        gone = await admin.delete(
            f"{API}/estimates/{estimate['id']}", headers={"If-Match": '"1"'}
        )
        assert gone.status_code == 204, gone.text
        now = (await ann.get(f"{EFFORT}/{item['id']}")).json()["item"]
        assert (now["phase_id"], now["version"]) == (None, 2)
        assert (await self._history(async_db_session, item)).version_after == 2
        error = await _refused(ann, 422, phase_id=item["phase_id"])
        assert error == "unknown_phase"


# ===========================================================================
# Rates and the base currency
# ===========================================================================


class TestRates:
    async def test_they_are_typed_on_write(self, admin) -> None:
        saved = await _settings(
            admin,
            base_currency="EUR",
            fx_rates={"usd": {"rate": 0.92, "as_of": "2026-01-01", "note": "plan"}},
        )
        assert saved["fx_rates"] == {
            "USD": {"rate": "0.92", "as_of": "2026-01-01", "note": "plan"}
        }
        for bad in (
            {"US": {"rate": "1"}},
            {"USD": {"rate": "0"}},
            {"USD": {"rate": "abc"}},
            {"USD": {"rate": True}},
            {"EUR": {"rate": "1"}},
            {"USD": {"rate": "1", "extra": 1}},
            {"USD": {"rate": "1"}, "usd": {"rate": "2"}},
            {"USD": {"rate": "1", "note": "a\x00b"}},
        ):
            response = await admin.put(
                f"{API}/settings", json={"base_currency": "EUR", "fx_rates": bad}
            )
            assert response.status_code == 422, bad

    async def test_they_do_not_survive_a_change_of_base(self, admin) -> None:
        rates = {"GBP": {"rate": "1.15"}}
        await _settings(admin, base_currency="EUR", fx_rates=rates)
        moved = {"base_currency": "USD", "fx_rates": rates}
        refused = await admin.put(f"{API}/settings", json=moved)
        assert refused.status_code == 422
        assert refused.json()["detail"]["error"] == "rates_for_old_currency"
        # The same number with a date, or spelled out, is the same old rate.
        for same in ({"rate": "1.15", "as_of": "2026-01-01"}, {"rate": "1.150"}):
            moved["fx_rates"] = {"GBP": same}
            assert (
                await admin.put(f"{API}/settings", json=moved)
            ).status_code == 422, same
        again = {"GBP": {"rate": "1.27"}}
        saved = await _settings(admin, base_currency="USD", fx_rates=again)
        assert saved["fx_rates"] == again
        await _settings(admin, base_currency="EUR", fx_rates={})

    async def test_a_rate_stored_as_a_bare_number_is_still_a_rate(self) -> None:
        typed = {"GBP": {"rate": "1.15"}, "CHF": {"rate": "2"}}
        assert unchanged_rates({"GBP": 1.15, "CHF": 1, "USD": "x"}, typed) == ["GBP"]

    async def test_an_unreadable_stored_rate_is_reported_not_guessed(self) -> None:
        book = FxBook.for_settings(
            "EUR", {"USD": 0.9, "GBP": {"rate": "nope"}, "xx": {"rate": "1"}}
        )
        assert book.to_base(10 * M, "USD") == 9 * M
        assert book.to_base(10 * M, "GBP") is None
        assert book.to_base(10 * M, "EUR") == 10 * M
        assert [(m.currency, m.reason) for m in book.missing()] == [
            ("GBP", "unreadable_rate")
        ]
        assert [(a.currency, a.base_micros) for a in book.applied()] == [("USD", 9 * M)]


class TestSummary:
    async def _summary(self, client: httpx.AsyncClient) -> dict[str, Any]:
        response = await client.get(f"{API}/costs/summary")
        assert response.status_code == 200, response.text
        body: dict[str, Any] = response.json()
        return body

    async def test_the_base_currency_figure(self, admin) -> None:
        empty = await self._summary(admin)
        assert empty["base"]["total_micros"] == 0
        assert empty["base"]["labour_micros"] is None

        await _settings(admin, base_currency="EUR")
        await _cost(admin)  # 10 USD, and no rate for it
        none = await self._summary(admin)
        # Nothing converts: no figure at all, and never 10 USD as 10 EUR.
        assert none["base"] is None
        assert none["missing_rates"] == [
            {"currency": "USD", "reason": "no_rate", "original_micros": 10 * M}
        ]
        await _cost(admin, currency="EUR", amount_micros=5 * M)
        some = await self._summary(admin)
        assert some["base"]["total_micros"] == 5 * M
        assert some["base"]["partial"] is True
        await _settings(admin, base_currency="EUR", fx_rates={"USD": {"rate": "0.9"}})
        whole = await self._summary(admin)
        assert whole["base"]["total_micros"] == 14 * M
        assert whole["base"]["partial"] is False and whole["missing_rates"] == []
        assert whole["base"]["rates"][0]["original_micros"] == 10 * M
        assert whole["base"]["rates"][0]["rate"] == "0.9"  # as it was entered
        # The per-currency totals are still there, unconverted.
        assert {
            c["currency"]: c["spent_to_date_micros"] for c in whole["currencies"]
        } == {"EUR": 5 * M, "USD": 10 * M}

    async def test_labour_is_priced_as_the_project_bills_it(self, admin, ann) -> None:
        await _baseline(admin)
        early = await _log(ann, hours="4", role_code="BE")
        idle = (await self._summary(admin))["labour"]
        assert (idle["billing"], idle["hours"]) == ("unbilled", "4.00")
        assert (idle["person_days"], idle["costs"]) == ("0.50", [])
        assert idle["unpriced_entries"] == 0

        rated = {"base_currency": "EUR", "labour_billing": "day_rates"}
        await _settings(admin, **rated)
        await _log(ann, hours="8", role_code="BE", work_date="2026-09-15")
        await _log(ann, hours="8", role_code="PO", work_date="2026-09-16")
        part = await self._summary(admin)
        assert part["labour"]["costs"] == [
            {"currency": "EUR", "amount_micros": 800 * M}
        ]
        # The entry logged before day rates is unpriced; the client's is not.
        assert part["labour"]["unpriced_entries"] == 1
        assert part["base"]["partial"] is True
        # Billed time with no rate into the base currency is not known, not 0.
        await _settings(admin, labour_billing="day_rates", base_currency="USD")
        await _cost(admin)
        unknown = (await self._summary(admin))["base"]
        assert (unknown["labour_micros"], unknown["partial"]) == (None, True)
        await _settings(admin, **rated, fx_rates={"USD": {"rate": "1"}})
        await _patch(ann, early, note="priced")
        full = await self._summary(admin)
        assert full["base"]["labour_micros"] == 1200 * M
        assert full["base"]["total_micros"] == 1210 * M
        assert full["base"]["partial"] is False
        # Under a fixed fee the instalments are the cost; time is not added.
        fixed = {**rated, "labour_billing": "fixed_fee"}
        await _settings(admin, **fixed, fx_rates={"USD": {"rate": "1"}})
        fee = await self._summary(admin)
        assert fee["labour"]["costs"] == [] and fee["base"]["labour_micros"] is None


# ===========================================================================
# The ledger
# ===========================================================================


class TestLedger:
    async def _ledger(self, client: httpx.AsyncClient, **params: Any) -> dict[str, Any]:
        response = await client.get(f"{API}/costs/ledger", params=params)
        assert response.status_code == 200, response.text
        body: dict[str, Any] = response.json()
        return body

    async def _seed(self, admin, ann) -> dict[str, Any]:
        estimate = await _baseline(admin)
        await _settings(
            admin,
            base_currency="EUR",
            labour_billing="day_rates",
            fx_rates={"USD": {"rate": "0.9"}},
        )
        await _cost(admin, description="=1+1", incurred_on="2026-01-20")
        made = await admin.post(
            f"{API}/recurring-costs",
            json={
                "name": "Hosting",
                "amount_micros": 2 * M,
                "currency": "EUR",
                "start_date": "2026-01-15",
                "end_date": "2026-03-15",
            },
        )
        assert made.status_code == 201, made.text
        await _cost(
            admin,
            description="Hosting, February",
            incurred_on="2026-02-15",
            amount_micros=3 * M,
            currency="EUR",
            recurring_cost_id=made.json()["item"]["id"],
            period_start="2026-02-15",
        )
        await _log(
            ann,
            work_date="2026-03-20",
            role_code="BE",
            phase_id=_phase_id(estimate, "A0"),
            note="Login",
        )
        return estimate

    async def test_it_lists_everything_once_and_adds_up(self, admin, ann) -> None:
        estimate = await self._seed(admin, ann)
        page = await self._ledger(admin)
        assert [(r["date"], r["kind"], r["amount_micros"]) for r in page["rows"]] == [
            ("2026-03-20", "effort", 400 * M),
            ("2026-03-15", "recurring", 2 * M),
            ("2026-02-15", "cost", 3 * M),  # recorded, so not a period as well
            ("2026-01-20", "cost", 10 * M),
            ("2026-01-15", "recurring", 2 * M),
        ]
        assert page["total_rows"] == 5
        summary = (await admin.get(f"{API}/costs/summary")).json()
        assert summary["base"]["total_micros"] == sum(
            r["base_micros"] for r in page["rows"]
        )
        second = await self._ledger(admin, limit=2, offset=2)
        assert second["rows"] == page["rows"][2:4] and second["total_rows"] == 5
        # Only the rates this page used.
        assert (await self._ledger(admin, limit=1))["rates"] == []

        async def kinds(**params: Any) -> list[str]:
            return [r["kind"] for r in (await self._ledger(admin, **params))["rows"]]

        assert await kinds(kind="effort") == ["effort"]
        assert await kinds(phase_id=_phase_id(estimate, "A0")) == ["effort"]
        assert await kinds(category_id=str(uuid4())) == []
        assert await kinds(**{"from": "2026-02-01", "to": "2026-03-01"}) == ["cost"]
        bad = await admin.get(f"{API}/costs/ledger", params={"phase_id": "x"})
        assert bad.status_code == 422

    async def test_an_amount_nobody_entered_is_blank(self, admin) -> None:
        made = await admin.post(
            f"{API}/recurring-costs",
            json={
                "name": "Usage",
                "amount_kind": "variable",
                "amount_micros": 7 * M,
                "currency": "EUR",
                "start_date": "2026-01-15",
                "end_date": "2026-01-20",
            },
        )
        assert made.status_code == 201, made.text
        [row] = (await self._ledger(admin))["rows"]
        assert (row["amount_micros"], row["base_micros"]) == (None, None)

    async def test_the_csv_is_exact_and_inert(self, admin, ann) -> None:
        await self._seed(admin, ann)
        await _cost(
            admin, incurred_on="2026-01-01", amount_micros=-12_500_001, currency="GBP"
        )
        response = await admin.get(f"{API}/costs/ledger", params={"format": "csv"})
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/csv")
        assert response.headers["X-Ledger-Truncated"] == "false"
        text = response.content.decode("utf-8-sig")
        rows = list(csv.DictReader(io.StringIO(text)))
        assert len(rows) == 6
        by_date = {r["date"]: r for r in rows}
        formula = by_date["2026-01-20"]
        assert formula["description"] == "'=1+1"
        assert (formula["amount"], formula["currency"]) == ("10.00", "USD")
        assert (formula["base_amount"], formula["base_currency"]) == ("9.00", "EUR")
        refund = by_date["2026-01-01"]
        assert refund["amount"] == "-12.500001"
        assert (refund["base_amount"], refund["base_currency"]) == ("", "")
        worked = by_date["2026-03-20"]
        assert (worked["phase"], worked["hours"]) == ("A0 A0", "4.00")
        assert (worked["person"], worked["role"]) == ("Ann", "BE")

    async def test_a_cut_export_says_so(self, admin, ann, monkeypatch) -> None:
        await self._seed(admin, ann)
        monkeypatch.setattr("app.overview.cost_ledger.MAX_EXPORT_ROWS", 2)
        response = await admin.get(f"{API}/costs/ledger", params={"format": "csv"})
        assert response.headers["X-Ledger-Truncated"] == "true"
        assert len(response.text.strip().splitlines()) == 3


# ===========================================================================
# Estimate vs actual
# ===========================================================================


class TestComparison:
    async def _compare(self, client: httpx.AsyncClient) -> dict[str, Any]:
        response = await client.get(f"{API}/costs/estimate-comparison")
        assert response.status_code == 200, response.text
        body: dict[str, Any] = response.json()
        return body

    async def test_no_baseline_is_nothing_to_compare(self, admin) -> None:
        out = await self._compare(admin)
        assert (out["estimate_id"], out["phases"], out["total"]) == (None, [], None)

    async def test_planned_beside_logged(self, admin, ann) -> None:
        estimate = await _baseline(admin, multiplier="0.5")
        a0, a1 = _phase_id(estimate, "A0"), _phase_id(estimate, "A1")
        await _settings(admin, labour_billing="day_rates")
        await _log(ann, hours="12", role_code="BE", phase_id=a0)
        await _log(ann, hours="8", role_code="PO", phase_id=a0)
        await _log(ann, hours="4", role_code="BE", phase_id=a1, work_date="2026-09-15")
        await _log(ann, hours="2", role_code="BE", work_date="2026-09-16")
        out = await self._compare(admin)
        first, second = out["phases"]
        assert first["planned_person_days"] == "10.00"  # the client's 5 are out
        assert first["logged_hours"] == "12.00"
        assert first["logged_person_days"] == "1.50"
        assert first["difference_person_days"] == "-8.50"
        assert first["planned_fee_micros"] == 4000 * M
        assert first["logged_cost_micros"] == 600 * M
        assert first["difference_micros"] == -3400 * M
        assert first["no_cost_reason"] is None
        # A1 plans work in a role with no rate: its fee is not known in full.
        assert second["planned_person_days"] == "12.00"
        assert second["planned_fee_micros"] is None
        assert second["logged_cost_micros"] == 200 * M
        assert second["difference_micros"] is None
        assert second["no_cost_reason"] == "estimate_not_priced"
        assert out["no_phase"]["logged_cost_micros"] == 100 * M
        assert out["client_side_hours"] == "8.00"
        assert out["total"]["planned_fee_micros"] is None
        assert out["total"]["logged_cost_micros"] == 900 * M
        assert out["total"]["logged_hours"] == "18.00"

    async def test_the_planned_fee_is_the_estimates_own(self, admin) -> None:
        # One rounding rule, two readers: a rate that does not divide evenly.
        estimate = await _baseline(admin, rate=333_333_333, multiplier="0.3333")
        rollup = (await admin.get(f"{API}/estimates/{estimate['id']}/rollup")).json()
        tier = rollup["money"]["primary_tier_id"]
        out = await self._compare(admin)
        planned = rollup["phases"][0]["fees_micros"][tier]
        assert out["phases"][0]["planned_fee_micros"] == planned

    async def test_currencies_are_those_of_the_planned_work(self, admin) -> None:
        content = _content(phases=("A0",))
        content["roles"][1] |= {"day_rate_micros": 500 * M, "currency": "USD"}
        made = await admin.post(
            f"{API}/estimates",
            json={
                "name": "Two",
                "purpose": "budget",
                "is_baseline": True,
                "content": content,
            },
        )
        assert made.status_code == 201, made.text
        await _settings(admin, labour_billing="day_rates")
        # QA is priced in dollars and plans nothing, so the work is in euros.
        out = await self._compare(admin)
        assert out["currency"] == "EUR"
        assert out["phases"][0]["planned_fee_micros"] == 8000 * M
        efforts = content["phases"][0]["tasks"][0]["efforts"]
        efforts.append({"role_code": "QA", "planned_person_days": "1"})
        saved = await admin.patch(
            f"{API}/estimates/{made.json()['item']['id']}",
            json={"content": content},
            headers={"If-Match": '"1"'},
        )
        assert saved.status_code == 200, saved.text
        # Every role has a rate: the reason is the currencies, not a gap.
        phase = (await self._compare(admin))["phases"][0]
        assert phase["planned_fee_micros"] is None
        assert phase["no_cost_reason"] == "mixed_currencies"

    async def test_why_there_is_no_cost(self, admin, ann) -> None:
        estimate = await _baseline(admin, phases=("A0",))
        item = await _log(ann, role_code="BE", phase_id=_phase_id(estimate, "A0"))

        async def phase() -> dict[str, Any]:
            return dict((await self._compare(admin))["phases"][0])

        assert (await phase())["no_cost_reason"] == "labour_not_billed"
        await _settings(admin, labour_billing="fixed_fee")
        assert (await phase())["no_cost_reason"] == "labour_fixed_fee"
        await _settings(admin, labour_billing="day_rates")
        unpriced = await phase()
        assert unpriced["no_cost_reason"] == "time_not_priced"
        assert unpriced["logged_cost_micros"] is None
        await _patch(ann, item, note="priced")
        assert (await phase())["logged_cost_micros"] == 400 * M
        # Another plan's phase is not the baseline's.
        await admin.post(
            f"{API}/estimates",
            json={
                "name": "New",
                "purpose": "budget",
                "is_baseline": True,
                "content": _content(phases=("B0",)),
            },
        )
        out = await self._compare(admin)
        assert out["other_estimates"]["logged_hours"] == "4.00"
        assert Decimal(out["phases"][0]["logged_hours"]) == 0


# ===========================================================================
# Two writers at once
# ===========================================================================


class TestConcurrency:
    """Separate connections, which the shared-session fixtures cannot show."""

    #: Its own project, so the committed rows touch no other test's.
    TENANT = UUID("cccccccc-0000-4000-8000-000000000005")

    @pytest_asyncio.fixture()
    async def racing(self, test_engine):
        """A client whose every request gets its own connection."""
        from sqlalchemy.ext.asyncio import async_sessionmaker

        from app.api.deps import get_async_db

        sessions = async_sessionmaker(test_engine, expire_on_commit=False)

        async def clear() -> None:
            # Before as well as after: a run killed mid-test leaves its rows.
            async with sessions() as session:
                for model in (ChangeLog, EffortEntry, Estimate, OverviewSettings):
                    await session.execute(
                        model.__table__.delete().where(model.tenant_id == self.TENANT)
                    )
                await session.commit()

        async def fresh():
            async with sessions() as session:
                yield session

        await clear()
        user = SimpleNamespace(id=uuid4(), email="racer@example.com")
        app = _app(None, user, self.TENANT, ("admin",))  # type: ignore[arg-type]
        app.dependency_overrides[get_async_db] = fresh
        try:
            async with _client(app) as client:
                yield client, sessions
        finally:
            await clear()

    async def test_a_day_cannot_be_overfilled_by_writes_that_cross(
        self, racing
    ) -> None:
        client, _ = racing
        responses = await asyncio.gather(
            *(
                client.post(EFFORT, json={"work_date": DAY, "hours": "10"})
                for _ in range(6)
            )
        )
        codes = sorted(r.status_code for r in responses)
        assert codes == [201, 201, 422, 422, 422, 422], [r.text for r in responses]

    async def test_time_waits_for_a_phase_that_is_being_removed(self, racing) -> None:
        client, sessions = racing
        phase_id = _phase_id(await _baseline(client), "A1")
        async with sessions() as planner:
            phase = await planner.get(Phase, UUID(phase_id), with_for_update=True)
            logging = asyncio.create_task(
                client.post(
                    EFFORT,
                    json={"work_date": DAY, "hours": "1", "phase_id": phase_id},
                )
            )
            done, _ = await asyncio.wait({logging}, timeout=1)
            assert not done  # it waits for the planner, and so cannot lose
            await planner.delete(phase)
            await planner.commit()
        response = await logging
        assert response.status_code == 422, response.text
        assert response.json()["error"] == "unknown_phase"
