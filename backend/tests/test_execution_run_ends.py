"""A run has one start, each step once, and one end: the runner's, if it reports one.

A runner may repeat a request whose answer it never saw, and a run can lose its
runner altogether. These tests send the bodies the runner sends through the real
app, on a database built by the alembic chain, which is the shape production has.

``migrated_url`` (conftest) builds that database through ``tests/_alembic_harness.py``.
The CI shard splitter reads that name to weigh this file as a migration test.
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncIterator, Awaitable
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.api.deps import current_active_user, get_async_db
from app.core.scheduler import _job_execution_run_sweep, scheduler
from app.jobs.execution_run_sweep import end_unreported_runs
from app.main import app
from app.models.action_execution import ActionExecution
from app.models.execution_run import ExecutionRun
from app.models.project import Project
from app.models.user import User
from app.services import execution_run_service

SessionFactory = async_sessionmaker[AsyncSession]
Body = dict[str, Any]

RUNS = "/api/v1/execution/runs"
MODE = {"execution_mode": "real"}


def _at(moment: datetime) -> str:
    return moment.isoformat().replace("+00:00", "Z")


def _ago(**span: float) -> datetime:
    return datetime.now(UTC) - timedelta(**span)


# --- The bodies the runner sends ---------------------------------------------


def _start(project: Project, **changes: Any) -> Body:
    return {
        "run_id": str(uuid.uuid4()),
        "started_at": _at(_ago(minutes=1)),
        "project_id": str(project.id),
        "run_type": "live_automation",
        "run_name": "Save the form",
        "runner_metadata": {
            "runner_version": "1.0.14",
            "os": "windows",
            "hostname": "desk",
        },
        "workflow_metadata": {
            "workflow_id": "wf-1",
            "workflow_name": "Save the form",
            "total_states": 2,
            "total_transitions": 1,
            "initial_state_ids": ["s1"],
        },
        "configuration": MODE,
        "max_duration_seconds": 600,
        **changes,
    }


def _step(number: int, **changes: Any) -> Body:
    return {
        "sequence_number": number,
        "action_type": "click",
        "action_name": f"Step {number}",
        "status": "success",
        "started_at": _at(_ago(seconds=50)),
        "completed_at": _at(_ago(seconds=49)),
        "duration_ms": 1000,
        "metadata": {"kind": "CLICK", "node_id": f"n{number}", "parent_id": None},
        **changes,
    }


def _end(status: str = "completed", reason: str | None = None, **changes: Any) -> Body:
    return {
        "status": status,
        "ended_at": _at(_ago(seconds=5)),
        "error_message": reason,
        "stats": {"total_actions": 3, "successful_actions": 3},
        "coverage": {
            "coverage_percentage": 33.33,
            "states_covered": 1,
            "states_total": 2,
            "transitions_covered": 0,
            "transitions_total": 1,
        },
        **changes,
    }


# --- The app, signed in -------------------------------------------------------


class Api:
    """The real app on the migrated database, as one signed-in person."""

    def __init__(self, client: httpx.AsyncClient, factory: SessionFactory) -> None:
        self._client = client
        self.factory = factory
        self.user: User | None = None

    async def sign_in_someone(self) -> Project:
        """Sign in as a new person and answer their project."""
        tag = uuid.uuid4().hex[:12]
        user = User(email=f"{tag}@example.com", username=tag, is_active=True)
        project = Project(id=uuid.uuid4(), name="disposable", owner=user)
        async with self.factory() as db:
            db.add(project)
            await db.commit()
        self.user = user
        return project

    async def start(self, body: Body) -> httpx.Response:
        return await self._client.post(RUNS, json=body)

    async def started(self, project: Project, **changes: Any) -> str:
        """Start a run and answer its id."""
        response = await self.start(_start(project, **changes))
        assert response.status_code == 201, response.text
        return str(response.json()["id"])

    async def report(self, run_id: str, *steps: Body) -> httpx.Response:
        return await self._client.post(
            f"{RUNS}/{run_id}/actions", json={"actions": list(steps)}
        )

    async def end(self, run_id: str, body: Body) -> httpx.Response:
        return await self._client.put(f"{RUNS}/{run_id}/complete", json=body)

    async def cancel(self, run_id: str) -> httpx.Response:
        return await self._client.delete(f"{RUNS}/{run_id}")

    async def sweep(self) -> None:
        async with self.factory() as db:
            await end_unreported_runs(db)
            await db.commit()

    async def stored(self, run_id: str) -> ExecutionRun:
        async with self.factory() as db:
            return await db.get_one(ExecutionRun, uuid.UUID(run_id))

    async def step_numbers(self, run_id: str) -> list[int]:
        async with self.factory() as db:
            rows = await db.scalars(
                select(ActionExecution.sequence_number)
                .where(ActionExecution.run_id == uuid.UUID(run_id))
                .order_by(ActionExecution.sequence_number)
            )
            return list(rows)


@pytest_asyncio.fixture
async def api(
    session_factory: SessionFactory, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[Api]:
    async def _db() -> AsyncIterator[AsyncSession]:
        async with session_factory() as db:
            yield db

    monkeypatch.setitem(app.dependency_overrides, get_async_db, _db)
    monkeypatch.setitem(app.dependency_overrides, current_active_user, lambda: api.user)
    # A crash answers 500 here, as it does for a real caller.
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        api = Api(client, session_factory)
        yield api


@pytest_asyncio.fixture
async def project(api: Api) -> Project:
    return await api.sign_in_someone()


@pytest.fixture(autouse=True)
def announced(monkeypatch: pytest.MonkeyPatch) -> AsyncMock:
    """What the run service publishes on Redis."""
    redis = AsyncMock()
    monkeypatch.setattr(
        execution_run_service, "get_redis", AsyncMock(return_value=redis)
    )
    return redis.publish


async def _while_locked(holder: AsyncSession, *requests: Awaitable[Any]) -> list[Any]:
    """Send ``requests`` while ``holder`` has changed the run and not committed.

    Each must be seen waiting for a lock before ``holder`` commits, so the order
    is that of the test and not of chance.
    """
    tasks = [asyncio.ensure_future(request) for request in requests]
    waiting = text(
        "SELECT count(*) FROM pg_stat_activity "
        "WHERE datname = current_database() AND wait_event_type = 'Lock'"
    )
    try:
        async with asyncio.timeout(20):
            while await holder.scalar(waiting) < len(tasks):
                finished = [task for task in tasks if task.done()]
                assert not finished, f"did not wait: {finished[0].result()}"
                # The view is frozen for a transaction unless told otherwise.
                await holder.execute(text("SELECT pg_stat_clear_snapshot()"))
                await asyncio.sleep(0.05)
        await holder.commit()
        return list(await asyncio.gather(*tasks))
    finally:
        for task in tasks:
            task.cancel()


async def _lock(db: AsyncSession, run_id: str) -> ExecutionRun:
    return (
        await db.scalars(
            select(ExecutionRun)
            .where(ExecutionRun.id == uuid.UUID(run_id))
            .with_for_update()
        )
    ).one()


# --- The start ----------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_start_sent_twice_makes_one_run(
    api: Api, project: Project, announced: AsyncMock
) -> None:
    body = _start(project)

    first = await api.start(body)
    second = await api.start(body)

    assert (first.status_code, second.status_code) == (201, 201), second.text
    assert first.json()["id"] == body["run_id"]
    assert second.json() == first.json()
    run = await api.stored(body["run_id"])
    assert _at(run.started_at) == body["started_at"]
    assert announced.await_count == 1


@pytest.mark.asyncio
async def test_a_start_sent_twice_at_once_makes_one_run(
    api: Api, project: Project
) -> None:
    body = _start(project)

    answers = await asyncio.gather(*(api.start(body) for _ in range(5)))

    assert [answer.status_code for answer in answers] == [201] * 5
    assert {answer.json()["id"] for answer in answers} == {body["run_id"]}


@pytest.mark.asyncio
async def test_a_start_after_the_end_answers_the_ended_run(
    api: Api, project: Project
) -> None:
    body = _start(project)
    await api.start(body)
    await api.end(body["run_id"], _end("failed", "Step 1 failed."))

    again = await api.start(body)

    assert again.status_code == 201, again.text
    assert again.json()["status"] == "failed"
    assert (await api.stored(body["run_id"])).status == "failed"


@pytest.mark.asyncio
async def test_a_foreign_run_id_is_refused_without_saying_whose_it_is(
    api: Api, project: Project
) -> None:
    body = _start(project)
    await api.start(body)
    own_other_project = Project(
        id=uuid.uuid4(), name="second", owner_id=project.owner_id
    )
    async with api.factory() as db:
        db.add(own_other_project)
        await db.commit()

    other_project = await api.start({**body, "project_id": str(own_other_project.id)})
    foreign_project = await api.sign_in_someone()
    other_person = await api.start({**body, "project_id": str(foreign_project.id)})
    same_project = await api.start(body)

    refusals = (other_project, other_person, same_project)
    assert [refusal.status_code for refusal in refusals] == [409] * 3
    for refusal in refusals:
        for secret in (project.id, project.owner_id, body["run_name"]):
            assert str(secret) not in refusal.text
    messages = {refusal.json()["message"] for refusal in refusals}
    assert len(messages) == 1
    assert (await api.stored(body["run_id"])).project_id == project.id


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("limit", "bound"),
    [
        (2**31, "less than or equal to 2147483647"),
        (0, "greater than or equal to 1"),
        (-1, "greater than or equal to 1"),
    ],
)
async def test_a_limit_outside_its_range_is_refused(
    api: Api, project: Project, limit: int, bound: str
) -> None:
    refused = await api.start(_start(project, max_duration_seconds=limit))

    assert refused.status_code == 422, refused.text
    assert "max_duration_seconds" in refused.text
    assert bound in refused.text
    async with api.factory() as db:
        runs = await db.scalars(
            select(ExecutionRun.id).where(ExecutionRun.project_id == project.id)
        )
        assert runs.all() == []


@pytest.mark.asyncio
@pytest.mark.parametrize("limit", [1, 2**31 - 1, None])
async def test_a_limit_inside_its_range_is_kept(
    api: Api, project: Project, limit: int | None
) -> None:
    run_id = await api.started(project, max_duration_seconds=limit)

    assert (await api.stored(run_id)).max_duration_seconds == limit


@pytest.mark.asyncio
async def test_an_old_start_without_the_new_fields_makes_a_run_each_time(
    api: Api, project: Project
) -> None:
    body = _start(project)
    del body["run_id"], body["started_at"]
    before = datetime.now(UTC)

    first, second = [(await api.start(body)).json() for _ in range(2)]

    assert first["id"] != second["id"]
    assert (await api.stored(first["id"])).started_at >= before


# --- The steps ----------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_batch_sent_twice_is_stored_once_and_answered_alike(
    api: Api, project: Project
) -> None:
    run_id = await api.started(project)
    batch = [_step(1), _step(2), _step(3)]

    first = await api.report(run_id, *batch)
    second = await api.report(run_id, *batch)

    assert (first.status_code, second.status_code) == (201, 201), second.text
    assert first.json()["actions_recorded"] == 3
    assert second.json() == first.json()
    assert await api.step_numbers(run_id) == [1, 2, 3]


@pytest.mark.asyncio
async def test_a_batch_that_overlaps_an_earlier_one_adds_only_the_new_steps(
    api: Api, project: Project
) -> None:
    run_id = await api.started(project)
    first = await api.report(run_id, _step(1), _step(2))

    second = await api.report(run_id, _step(2, action_name="other"), _step(3))

    assert second.json()["action_ids"][0] == first.json()["action_ids"][1]
    assert await api.step_numbers(run_id) == [1, 2, 3]
    async with api.factory() as db:
        names = await db.scalars(
            select(ActionExecution.action_name).where(
                ActionExecution.run_id == uuid.UUID(run_id)
            )
        )
    assert sorted(names) == ["Step 1", "Step 2", "Step 3"]


@pytest.mark.asyncio
async def test_the_same_batch_twice_at_once_is_stored_once(
    api: Api, project: Project
) -> None:
    run_id = await api.started(project)
    batch = [_step(1), _step(2)]

    async with api.factory() as holder:
        await _lock(holder, run_id)
        first, second = await _while_locked(
            holder, api.report(run_id, *batch), api.report(run_id, *batch)
        )

    assert (first.status_code, second.status_code) == (201, 201), second.text
    assert first.json() == second.json()
    assert await api.step_numbers(run_id) == [1, 2]


# --- The end ------------------------------------------------------------------


@pytest.mark.asyncio
async def test_an_end_sent_twice_gets_the_same_answer(
    api: Api, project: Project, announced: AsyncMock
) -> None:
    run_id = await api.started(project)
    body = _end("failed", "Step 3, 'Save' (CLICK), failed.")
    announced.reset_mock()

    first = await api.end(run_id, body)
    second = await api.end(run_id, body)

    assert (first.status_code, second.status_code) == (200, 200), second.text
    assert second.json() == first.json()
    assert announced.await_count == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change",
    [
        {"status": "completed"},
        {"error_message": "Another reason."},
        {"ended_at": _at(datetime(2030, 1, 1, tzinfo=UTC))},
        {"stats": {"total_actions": 4}},
        {"coverage": None},
    ],
    ids=lambda change: next(iter(change)),
)
async def test_a_different_end_is_refused(
    api: Api, project: Project, change: Body
) -> None:
    run_id = await api.started(project)
    body = _end("failed", "Step 3 failed.")
    assert (await api.end(run_id, body)).status_code == 200

    refused = await api.end(run_id, {**body, **change})

    assert refused.status_code == 409, refused.text
    run = await api.stored(run_id)
    assert (run.status, run.error_message) == ("failed", "Step 3 failed.")


@pytest.mark.asyncio
async def test_two_different_ends_at_once_leave_the_first(
    api: Api, project: Project
) -> None:
    run_id = await api.started(project)
    ends = [_end("completed"), _end("cancelled", "Stopped by the user.")]

    async with api.factory() as holder:
        await _lock(holder, run_id)
        answers = await _while_locked(holder, *(api.end(run_id, end) for end in ends))

    codes = [answer.status_code for answer in answers]
    assert sorted(codes) == [200, 409]
    kept = ends[codes.index(200)]
    assert (await api.stored(run_id)).status == kept["status"]


@pytest.mark.asyncio
@pytest.mark.parametrize("status", ["pending", "running", "paused"])
async def test_a_status_that_is_no_end_is_refused(
    api: Api, project: Project, status: str
) -> None:
    run_id = await api.started(project)

    refused = await api.end(run_id, _end(status))

    assert refused.status_code == 422, refused.text
    run = await api.stored(run_id)
    assert (run.status, run.ended_at) == ("running", None)


@pytest.mark.asyncio
async def test_a_duration_is_never_negative(api: Api, project: Project) -> None:
    ended = _ago(minutes=5)
    ended_early = await api.started(project, started_at=_at(_ago(minutes=1)))
    cancelled_early = await api.started(
        project, started_at=_at(datetime.now(UTC) + timedelta(hours=1))
    )

    answer = await api.end(ended_early, _end(ended_at=_at(ended)))
    assert (await api.cancel(cancelled_early)).status_code == 204

    assert answer.json()["duration_seconds"] == 0
    for run_id in (ended_early, cancelled_early):
        assert (await api.stored(run_id)).duration_seconds == 0


# --- An end that the web writes -----------------------------------------------


@pytest.mark.asyncio
async def test_a_cancelled_run_takes_the_runners_true_end(
    api: Api, project: Project
) -> None:
    run_id = await api.started(project)

    assert (await api.cancel(run_id)).status_code == 204

    cancelled = await api.stored(run_id)
    assert cancelled.status == "cancelled"
    assert cancelled.error_message == "Cancelled in the web app."
    assert cancelled.configuration == {**MODE, "ended_by": "web"}
    body = _end("failed", "Step 2 failed.")
    first = await api.end(run_id, body)
    assert (first.status_code, first.json()["status"]) == (200, "failed"), first.text
    run = await api.stored(run_id)
    assert (run.status, run.error_message) == ("failed", "Step 2 failed.")
    assert run.configuration == MODE
    # From here on the runner's end is final.
    assert (await api.end(run_id, body)).json() == first.json()
    assert (await api.end(run_id, _end())).status_code == 409


@pytest.mark.asyncio
async def test_a_cancel_that_waited_for_the_runners_end_keeps_the_run(
    api: Api, project: Project
) -> None:
    run_id = await api.started(project)

    async with api.factory() as holder:
        run = await _lock(holder, run_id)
        run.status = "completed"
        [answer] = await _while_locked(holder, api.cancel(run_id))

    assert answer.status_code == 204, answer.text
    assert (await api.stored(run_id)).status == "completed"


@pytest.mark.asyncio
async def test_a_cancel_of_an_ended_run_still_deletes_it(
    api: Api, project: Project
) -> None:
    run_id = await api.started(project)
    await api.end(run_id, _end())

    assert (await api.cancel(run_id)).status_code == 204

    async with api.factory() as db:
        assert await db.get(ExecutionRun, uuid.UUID(run_id)) is None
    assert (await api.report(run_id, _step(1))).status_code == 404
    assert (await api.end(run_id, _end())).status_code == 404


# --- A run nobody ended -------------------------------------------------------


@pytest.mark.asyncio
async def test_a_run_nobody_ended_is_ended_after_its_limit(
    api: Api, project: Project
) -> None:
    past = await api.started(project, started_at=_at(_ago(minutes=21)))
    without_limit = await api.started(
        project, started_at=_at(_ago(hours=25)), max_duration_seconds=None
    )

    await api.sweep()

    for run_id in (past, without_limit):
        run = await api.stored(run_id)
        assert (run.status, run.error_message) == ("timeout", "No end was reported.")
        assert run.configuration == {**MODE, "ended_by": "web"}
        assert run.ended_at is not None
        expected = (run.ended_at - run.started_at).total_seconds()
        assert run.duration_seconds == pytest.approx(expected, abs=1)


@pytest.mark.asyncio
async def test_a_run_inside_its_limit_is_left_alone(api: Api, project: Project) -> None:
    runs = [
        await api.started(project, started_at=_at(_ago(minutes=19))),
        await api.started(
            project, started_at=_at(_ago(hours=3)), max_duration_seconds=3 * 3600
        ),
        await api.started(
            project, started_at=_at(_ago(hours=23)), max_duration_seconds=None
        ),
    ]

    await api.sweep()

    for run_id in runs:
        run = await api.stored(run_id)
        assert (run.status, run.ended_at) == ("running", None)


@pytest.mark.asyncio
async def test_late_steps_and_the_true_end_follow_the_webs_own_end(
    api: Api, project: Project
) -> None:
    run_id = await api.started(project, started_at=_at(_ago(hours=2)))
    await api.sweep()
    assert (await api.stored(run_id)).status == "timeout"

    steps = await api.report(run_id, _step(1), _step(2))
    end = await api.end(run_id, _end("completed"))

    assert (steps.status_code, end.status_code) == (201, 200), end.text
    await api.sweep()
    run = await api.stored(run_id)
    assert (run.status, run.error_message) == ("completed", None)
    assert run.configuration == MODE
    assert await api.step_numbers(run_id) == [1, 2]


@pytest.mark.asyncio
async def test_the_sweep_does_not_overwrite_an_end_that_arrives_with_it(
    api: Api, project: Project
) -> None:
    run_id = await api.started(project, started_at=_at(_ago(hours=2)))

    async with api.factory() as holder:
        run = await _lock(holder, run_id)
        run.status = "completed"
        await holder.flush()
        await _while_locked(holder, api.sweep())

    run = await api.stored(run_id)
    assert (run.status, run.error_message) == ("completed", None)


@pytest.mark.asyncio
async def test_an_end_that_waited_for_the_sweep_replaces_its_end(
    api: Api, project: Project
) -> None:
    run_id = await api.started(project, started_at=_at(_ago(hours=2)))

    async with api.factory() as holder:
        await end_unreported_runs(holder)
        [answer] = await _while_locked(holder, api.end(run_id, _end("completed")))

    assert answer.status_code == 200, answer.text
    run = await api.stored(run_id)
    assert (run.status, run.configuration) == ("completed", MODE)


@pytest.mark.asyncio
async def test_a_run_with_extreme_values_does_not_stop_the_sweep(
    api: Api, project: Project
) -> None:
    ancient = await api.started(project, started_at="0001-01-02T00:00:00Z")
    # The largest limit the column holds: adding to it must not overflow.
    endless = await api.started(project, max_duration_seconds=2**31 - 1)
    stale = await api.started(project, started_at=_at(_ago(hours=2)))

    await api.sweep()

    assert (await api.stored(ancient)).status == "timeout"
    assert (await api.stored(endless)).status == "running"
    assert (await api.stored(stale)).status == "timeout"


@pytest.mark.asyncio
async def test_the_scheduled_job_commits_what_it_ended(
    api: Api, project: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    run_id = await api.started(project, started_at=_at(_ago(hours=2)))
    monkeypatch.setattr("app.db.session.AsyncSessionLocal", api.factory)

    result = await _job_execution_run_sweep()

    assert result["ended"] >= 1
    # Read by a session of its own, which sees only what was committed.
    assert (await api.stored(run_id)).status == "timeout"


def test_the_sweep_runs_hourly_and_at_boot() -> None:
    task = scheduler._tasks["execution_run_sweep"]
    assert task.coro is _job_execution_run_sweep
    assert (task.interval_seconds, task.run_at_boot) == (3600.0, True)
