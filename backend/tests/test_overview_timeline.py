"""The Timeline's retired typed write paths, and the forecast's arithmetic.

Full HTTP through ``ASGITransport`` against real Postgres, with only coord's
answer to "who is calling, in which project" stubbed (``get_overview_caller``).

* **The typed paths are gone.** The Timeline is derived from coord
  (``GET /overview/schedule``), so the milestones, phase-progress and forecast
  routes answer 404 and the catalog does not list them.
* **The stored rows are kept.** A milestone naming a phase survives the
  estimate dropping that phase, untied by the foreign key.
* **The forecast's arithmetic** — a pure function no route serves today,
  checked by hand.
"""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.overview import Milestone, Phase
from app.schemas.overview import PHASE_PROGRESS_FIELDS
from app.services.overview_forecast import compute_forecast

API = "/api/v1/overview"

pytestmark = pytest.mark.asyncio

TENANT_A = UUID("aaaaaaaa-0000-4000-8000-0000000000a4")


# ===========================================================================
# Harness
# ===========================================================================


@pytest_asyncio.fixture()
async def api_user(async_db_session: AsyncSession):
    from app.models.user import User

    user = User(
        email=f"timeline_{uuid4().hex[:8]}@example.com",
        username=f"timeline_{uuid4().hex[:8]}",
        full_name="Timeline Tester",
        is_active=True,
        is_verified=True,
    )
    async_db_session.add(user)
    await async_db_session.commit()
    await async_db_session.refresh(user)
    return user


def _app(db: AsyncSession, user, tenant: UUID, roles: tuple[str, ...]) -> FastAPI:
    from app.api.deps import (
        current_active_user,
        current_active_user_optional,
        get_async_db,
    )
    from app.api.v1.endpoints.overview import router as overview_router
    from app.overview.permissions import OverviewCaller, get_overview_caller
    from app.overview.router import router as authoring_router

    app = FastAPI()
    # The overview principal resolves a Cognito user through the OPTIONAL
    # dependency (a device JWT is its other arm), so both are stood in for.
    app.dependency_overrides[current_active_user] = app.dependency_overrides[
        current_active_user_optional
    ] = lambda: user

    async def _db():
        yield db

    app.dependency_overrides[get_async_db] = _db
    app.dependency_overrides[get_overview_caller] = lambda: OverviewCaller(
        tenant_id=tenant, roles=roles
    )
    app.include_router(overview_router, prefix=API)
    app.include_router(authoring_router, prefix=API)
    return app


def _client(app: FastAPI) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
        headers={"X-Overview-Source": "ui"},
    )


@pytest_asyncio.fixture()
async def admin(async_db_session, api_user):
    async with _client(_app(async_db_session, api_user, TENANT_A, ("admin",))) as c:
        yield c


def _phases(*codes: str) -> list[dict[str, Any]]:
    """Consecutive four-week phases from 2026-01-05, one per code."""
    out = []
    start = date(2026, 1, 5)
    for index, code in enumerate(codes):
        begin = start + timedelta(weeks=4 * index)
        out.append(
            {
                "code": code,
                "name": f"Phase {code}",
                "planned_start": begin.isoformat(),
                "planned_end": (begin + timedelta(days=25)).isoformat(),
                "gate_criteria": f"Gate {code} demonstrated",
            }
        )
    return out


def _content(*codes: str) -> dict[str, Any]:
    return {"roles": [], "phases": _phases(*codes)}


async def _estimate(
    client: httpx.AsyncClient, *codes: str, baseline: bool = True
) -> dict[str, Any]:
    response = await client.post(
        f"{API}/estimates",
        json={
            "name": "Plan",
            "purpose": "budget",
            "is_baseline": baseline,
            "content": _content(*(codes or ("A0", "A1", "A2"))),
        },
    )
    assert response.status_code == 201, response.text
    item: dict[str, Any] = response.json()["item"]
    return item


def _phase_id(estimate: dict[str, Any], code: str) -> str:
    for phase in estimate["content"]["phases"]:
        if phase["code"] == code:
            return str(phase["id"])
    raise AssertionError(f"no phase {code}")


async def _patch(
    client: httpx.AsyncClient,
    path: str,
    body: dict[str, Any],
    version: int,
) -> httpx.Response:
    return await client.patch(
        f"{API}/{path}", json=body, headers={"If-Match": f'"{version}"'}
    )


# ===========================================================================
# The retired write paths
# ===========================================================================


async def _seed_milestone(db: AsyncSession, phase_id: str) -> UUID:
    """A row as the retired ``milestones`` resource left it."""
    row = Milestone(
        tenant_id=TENANT_A,
        title="Pilot live",
        phase_id=UUID(phase_id),
        target_date=date(2026, 3, 2),
    )
    db.add(row)
    await db.commit()
    return row.id


async def _stored_milestone(db: AsyncSession, milestone_id: UUID) -> Milestone:
    stmt = (
        select(Milestone)
        .where(Milestone.id == milestone_id)
        .execution_options(populate_existing=True)
    )
    return (await db.execute(stmt)).scalars().one()


class TestTheTypedPathsAreGone:
    async def test_every_removed_route_is_404(self, admin: httpx.AsyncClient) -> None:
        estimate = await _estimate(admin)
        phase = _phase_id(estimate, "A0")
        gone = str(uuid4())
        match = {"If-Match": '"1"'}
        answers = {
            "list milestones": await admin.get(f"{API}/milestones"),
            "get milestone": await admin.get(f"{API}/milestones/{gone}"),
            "create milestone": await admin.post(
                f"{API}/milestones",
                json={"title": "Pilot live", "target_date": "2026-03-02"},
            ),
            "update milestone": await admin.patch(
                f"{API}/milestones/{gone}", json={"title": "x"}, headers=match
            ),
            "delete milestone": await admin.delete(
                f"{API}/milestones/{gone}", headers=match
            ),
            "list progress": await admin.get(f"{API}/phase-progress"),
            "get progress": await admin.get(f"{API}/phase-progress/{phase}"),
            "update progress": await admin.patch(
                f"{API}/phase-progress/{phase}",
                json={"gate_notes": "x"},
                headers=match,
            ),
            "forecast": await admin.get(f"{API}/estimates/{estimate['id']}/forecast"),
        }
        assert {k: r.status_code for k, r in answers.items()} == dict.fromkeys(
            answers, 404
        )
        # The router's own 404, not a handler's "no such record".
        assert {r.text for r in answers.values()} == {'{"detail":"Not Found"}'}

    async def test_the_catalog_lists_neither(self, admin: httpx.AsyncClient) -> None:
        catalog = (await admin.get(f"{API}/resources")).json()
        names = {r["name"] for r in catalog["resources"]}
        assert "estimates" in names
        assert not names & {"milestones", "phase_progress"}

    async def test_an_estimate_read_carries_no_typed_progress(
        self, admin: httpx.AsyncClient
    ) -> None:
        estimate = await _estimate(admin)
        assert not set(estimate["content"]["phases"][0]) & set(PHASE_PROGRESS_FIELDS)

    async def test_nor_does_its_rollup(self, admin: httpx.AsyncClient) -> None:
        estimate = await _estimate(admin)
        response = await admin.get(f"{API}/estimates/{estimate['id']}/rollup")
        assert response.status_code == 200, response.text
        phase = response.json()["phases"][0]
        assert phase["gate_criteria"] == "Gate A0 demonstrated"
        assert not set(phase) & set(PHASE_PROGRESS_FIELDS)

    async def test_a_content_write_naming_progress_is_refused_whole(
        self, admin: httpx.AsyncClient
    ) -> None:
        estimate = await _estimate(admin)
        content = _content("A0")
        content["phases"][0]["gate_status"] = "passed"
        response = await _patch(
            admin, f"estimates/{estimate['id']}", {"content": content}, 1
        )
        assert response.status_code == 422
        assert "gate_status" in response.text


class TestAStoredMilestoneOutlivesItsPhase:
    """The rows stay in the table with no writer left; the estimate's own
    writes must neither trip over them nor delete them."""

    async def test_a_kept_phase_keeps_its_id_and_its_milestone(
        self, admin: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        estimate = await _estimate(admin)
        a1 = _phase_id(estimate, "A1")
        milestone = await _seed_milestone(async_db_session, a1)
        content = _content("A0", "A1", "A2")
        content["phases"][1]["name"] = "Renamed"
        response = await _patch(
            admin, f"estimates/{estimate['id']}", {"content": content}, 1
        )
        assert response.status_code == 200, response.text
        assert _phase_id(response.json()["item"], "A1") == a1
        row = await _stored_milestone(async_db_session, milestone)
        assert str(row.phase_id) == a1

    async def test_dropping_its_phase_saves_and_unties_it(
        self, admin: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        estimate = await _estimate(admin)
        milestone = await _seed_milestone(async_db_session, _phase_id(estimate, "A2"))
        response = await _patch(
            admin, f"estimates/{estimate['id']}", {"content": _content("A0", "A1")}, 1
        )
        assert response.status_code == 200, response.text
        assert response.json()["item"]["version"] == 2
        row = await _stored_milestone(async_db_session, milestone)
        assert row.phase_id is None
        assert row.title == "Pilot live"

    async def test_deleting_the_estimate_unties_it_too(
        self, admin: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        estimate = await _estimate(admin)
        milestone = await _seed_milestone(async_db_session, _phase_id(estimate, "A0"))
        response = await admin.delete(
            f"{API}/estimates/{estimate['id']}", headers={"If-Match": '"1"'}
        )
        assert response.status_code == 204, response.text
        row = await _stored_milestone(async_db_session, milestone)
        assert row.phase_id is None


# ===========================================================================
# The forecast — pure arithmetic
# ===========================================================================


def _phase(
    code: str,
    start: str | None,
    end: str | None,
    *,
    order: int,
    actual_start: str | None = None,
    actual_end: str | None = None,
    gate: str = "pending",
) -> Phase:
    def d(value: str | None) -> date | None:
        return date.fromisoformat(value) if value else None

    return Phase(
        id=uuid4(),
        code=code,
        name=f"Phase {code}",
        sort_order=order,
        planned_start=d(start),
        planned_end=d(end),
        actual_start=d(actual_start),
        actual_end=d(actual_end),
        gate_status=gate,
        gate_criteria=f"Gate {code}",
    )


def _plan(**progress: dict[str, str]) -> list[Phase]:
    """Three phases: A0 Jan, A1 Feb, A2 March (2026), sequential."""
    shape = [
        ("A0", "2026-01-05", "2026-01-30"),
        ("A1", "2026-02-02", "2026-02-27"),
        ("A2", "2026-03-02", "2026-03-27"),
    ]
    return [
        _phase(code, start, end, order=i, **progress.get(code, {}))  # type: ignore[arg-type]
        for i, (code, start, end) in enumerate(shape)
    ]


def _forecast(phases: list[Phase], today: str) -> dict[str, Any]:
    return compute_forecast(
        phases, [], working_day_factor=Decimal("1"), today=date.fromisoformat(today)
    )


class TestForecastArithmetic:
    async def test_before_anything_starts_the_forecast_is_the_plan(self) -> None:
        figures = _forecast(_plan(), "2025-12-01")
        assert figures["position"] == "not_started"
        assert figures["current_phase"] is None
        assert figures["next_phase"]["code"] == "A0"
        assert figures["planned_finish"] == date(2026, 3, 27)
        assert figures["forecast_finish"] == date(2026, 3, 27)
        assert figures["slip_days"] == 0
        assert figures["next_gate"]["code"] == "A0"
        assert figures["next_gate"]["criteria"] == "Gate A0"

    async def test_a_phase_running_over_carries_its_delay_forward(self) -> None:
        # A0 started on time and is still open ten days past its planned end.
        figures = _forecast(_plan(A0={"actual_start": "2026-01-05"}), "2026-02-09")
        assert figures["position"] == "in_progress"
        assert figures["current_phase"]["code"] == "A0"
        a0, a1, a2 = figures["phases"]
        assert a0["state"] == "in_progress"
        assert a0["forecast_end"] == date(2026, 2, 9)  # at least today
        assert a0["finish_slip_days"] == 10
        assert a1["forecast_start"] == date(2026, 2, 12)
        assert a1["forecast_end"] == date(2026, 3, 9)
        assert a2["forecast_end"] == date(2026, 4, 6)
        assert figures["forecast_finish"] == date(2026, 4, 6)
        assert figures["slip_days"] == 10

    async def test_a_late_start_slips_by_its_lateness(self) -> None:
        # A0 done on time; A1 should have started 2026-02-02 and has not.
        figures = _forecast(
            _plan(A0={"actual_start": "2026-01-05", "actual_end": "2026-01-30"}),
            "2026-02-05",
        )
        assert figures["position"] == "between_phases"
        assert figures["next_phase"]["code"] == "A1"
        a1 = figures["phases"][1]
        assert a1["state"] == "not_started"
        assert a1["forecast_start"] == date(2026, 2, 5)
        assert a1["start_slip_days"] == 3
        assert figures["slip_days"] == 3

    async def test_an_early_finish_is_reported_not_banked(self) -> None:
        figures = _forecast(
            _plan(A0={"actual_start": "2026-01-05", "actual_end": "2026-01-20"}),
            "2026-01-21",
        )
        a0, a1, _ = figures["phases"]
        assert a0["finish_slip_days"] == -10
        assert a1["forecast_start"] == date(2026, 2, 2)  # not pulled in
        assert figures["slip_days"] == 0

    async def test_a_finished_project_reports_what_happened(self) -> None:
        done = {
            "A0": {"actual_start": "2026-01-05", "actual_end": "2026-01-30"},
            "A1": {"actual_start": "2026-02-02", "actual_end": "2026-02-27"},
            "A2": {"actual_start": "2026-03-02", "actual_end": "2026-03-20"},
        }
        figures = _forecast(_plan(**done), "2026-06-01")
        assert figures["position"] == "finished"
        assert figures["forecast_finish"] == date(2026, 3, 20)
        assert figures["slip_days"] == -7

    async def test_an_undated_phase_withholds_the_forecast_rather_than_skip_it(
        self,
    ) -> None:
        phases = _plan()
        phases.append(_phase("A3", None, None, order=3))
        figures = _forecast(phases, "2026-01-10")
        assert figures["forecast_finish"] is None
        assert figures["slip_days"] is None
        assert figures["unavailable"][0]["reason"] == "phase_dates_missing"
        assert "A3" in figures["unavailable"][0]["detail"]

    async def test_no_phases_is_said_not_zeroed(self) -> None:
        figures = _forecast([], "2026-01-10")
        assert figures["position"] == "no_phases"
        assert figures["forecast_finish"] is None
        assert figures["unavailable"][0]["reason"] == "no_phases"

    async def test_the_next_gate_is_the_first_pending_one_in_plan_order(self) -> None:
        phases = _plan()
        phases[0].gate_status = "passed"
        figures = _forecast(phases, "2026-01-10")
        assert figures["next_gate"]["code"] == "A1"
