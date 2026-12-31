"""A run's steps, its issues and the reason it stopped read back in full.

An issue type is stored under another name than the API gives it, so a stored
name without an API type breaks every list the issue is in. The rows here are
reported through the API and read back from a database built by the alembic
chain, which is the shape production has.
"""

from __future__ import annotations

import json
import uuid
from collections.abc import AsyncIterator, Iterator, Sequence
from datetime import UTC, datetime
from unittest.mock import AsyncMock

import httpx
import pytest
import pytest_asyncio
from qontinui_schemas.api.execution import ActionType, IssueType
from sqlalchemy import event, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.api.deps import current_active_user, get_async_db
from app.main import app
from app.models.action_execution import ActionExecution
from app.models.execution_issue import (
    ExecutionIssue,
    ExecutionIssueSeverity,
    ExecutionIssueSource,
    ExecutionIssueType,
)
from app.models.execution_run import ExecutionRun, ExecutionRunStatus
from app.models.execution_screenshot import ExecutionScreenshot
from app.models.execution_tree_event import ExecutionTreeEvent
from app.models.project import Project
from app.models.user import User
from app.services import execution_run_service
from tests._alembic_harness import (
    admin_url_or_skip,
    backend_root,
    ephemeral_database,
    run_alembic,
)

SessionFactory = async_sessionmaker[AsyncSession]

#: What each issue type reads back as after it was reported. The database has no
#: type of its own for ``functional`` and ``ai_detected``.
REPORTED_TYPES = {
    "functional": "other",
    "visual": "visual",
    "performance": "performance",
    "crash": "crash",
    "timeout": "timeout",
    "assertion": "assertion",
    "state_mismatch": "state_mismatch",
    "element_not_found": "element_not_found",
    "ai_detected": "other",
    "other": "other",
}

#: What each stored issue type reads as. The API has no type of its own for
#: ``navigation_error`` and ``accessibility``.
STORED_TYPES = {
    "visual_regression": "visual",
    "element_not_found": "element_not_found",
    "state_mismatch": "state_mismatch",
    "timeout": "timeout",
    "assertion_failed": "assertion",
    "navigation_error": "other",
    "script_error": "crash",
    "performance": "performance",
    "accessibility": "other",
    "other": "other",
}

#: Every kind of step that the API can be told.
KINDS = [kind.value for kind in ActionType]

STEP_ORDER = "project.action_executions.sequence_number, project.action_executions.id"
ISSUE_ORDER = "project.execution_issues.created_at DESC, project.execution_issues.id"
RUN_ORDER = "project.execution_runs.started_at DESC, project.execution_runs.id"

#: How the tree of a run ends: the status of the run, whether one of its steps
#: failed, and the status of the tree.
TREE_ENDS = [
    ("pending", False, "pending"),
    ("running", False, "running"),
    ("running", True, "running"),
    ("paused", False, "running"),
    ("completed", False, "success"),
    ("completed", True, "failed"),
    ("failed", False, "failed"),
    ("timeout", False, "failed"),
    ("cancelled", False, "failed"),
]


@pytest.fixture(scope="module")
def migrated_url() -> Iterator[str]:
    """A throwaway database at the alembic heads, shared by this module."""
    admin_url = admin_url_or_skip(fail_in_ci=True)
    with ephemeral_database(admin_url, "execution_lists") as (_, url):
        run_alembic(backend_root(), url, "upgrade", "heads")
        yield url


@pytest_asyncio.fixture
async def session_factory(migrated_url: str) -> AsyncIterator[SessionFactory]:
    engine = create_async_engine(
        migrated_url.replace("postgresql://", "postgresql+asyncpg://"),
        poolclass=NullPool,
    )
    # ``expire_on_commit=False`` is the application's own session setting.
    yield async_sessionmaker(engine, expire_on_commit=False)
    await engine.dispose()


@pytest_asyncio.fixture
async def project(session_factory: SessionFactory) -> Project:
    """A new project of a new user."""
    tag = uuid.uuid4().hex[:12]
    owner = User(
        email=f"{tag}@example.com", username=tag, is_active=True, is_superuser=False
    )
    project = Project(id=uuid.uuid4(), name="disposable", owner=owner)
    async with session_factory() as db:
        db.add(project)
        await db.commit()
    return project


@pytest_asyncio.fixture
async def client(
    project: Project, session_factory: SessionFactory, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[httpx.AsyncClient]:
    """The API on the migrated database, signed in as the owner of ``project``."""

    async def _db() -> AsyncIterator[AsyncSession]:
        async with session_factory() as db:
            yield db

    monkeypatch.setitem(app.dependency_overrides, get_async_db, _db)
    monkeypatch.setitem(
        app.dependency_overrides, current_active_user, lambda: project.owner
    )
    # A run is announced on Redis when it starts and ends. No test reads that.
    redis = AsyncMock(return_value=AsyncMock())
    monkeypatch.setattr(execution_run_service, "get_redis", redis)
    # A crash answers 500 here, as it does for a real caller.
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        yield client


@pytest_asyncio.fixture
async def run_id(client: httpx.AsyncClient, project: Project) -> str:
    """A run that has just started."""
    run = {
        "project_id": str(project.id),
        "run_type": "qa_test",
        "run_name": "checkout",
        "runner_metadata": {"runner_version": "1", "os": "linux", "hostname": "h"},
    }
    started = await client.post("/api/v1/execution/runs", json=run)
    assert started.status_code == 201, started.text
    return started.json()["id"]


@pytest.mark.asyncio
async def test_an_issue_of_every_api_type_is_listed_read_and_updated(
    client: httpx.AsyncClient, run_id: str
) -> None:
    assert set(REPORTED_TYPES) == {t.value for t in IssueType}
    issues = [
        {
            "issue_type": issue_type,
            "severity": "high",
            "source": "automation",
            "title": "t",
            "description": "d",
        }
        for issue_type in REPORTED_TYPES
    ]
    reported = await client.post(
        f"/api/v1/execution/runs/{run_id}/issues", json={"issues": issues}
    )
    assert reported.status_code == 201, reported.text
    ids = reported.json()["issue_ids"]

    of_run = await client.get(f"/api/v1/execution/runs/{run_id}/issues")
    of_all_runs = await client.get(f"/api/v1/execution/issues?run_id={run_id}")
    read = [await client.get(f"/api/v1/execution/issues/{i}") for i in ids]
    updated = [
        await client.put(f"/api/v1/execution/issues/{i}", json={"status": "resolved"})
        for i in ids
    ]

    answers = [of_run, of_all_runs, *read, *updated]
    assert [a.status_code for a in answers] == [200] * len(answers)
    expected = dict(zip(ids, REPORTED_TYPES.values(), strict=True))
    for rows in (
        of_run.json()["issues"],
        of_all_runs.json()["issues"],
        [a.json() for a in read],
        [a.json() for a in updated],
    ):
        assert {row["id"]: row["issue_type"] for row in rows} == expected


@pytest.mark.asyncio
async def test_every_stored_issue_type_has_an_api_type(
    client: httpx.AsyncClient, run_id: str, session_factory: SessionFactory
) -> None:
    # Written past the API, which never stores two of these types.
    async with session_factory() as db:
        for stored in ExecutionIssueType:
            db.add(
                ExecutionIssue(
                    run_id=uuid.UUID(run_id),
                    issue_type=stored,
                    severity=ExecutionIssueSeverity.HIGH,
                    source=ExecutionIssueSource.AUTOMATION,
                    title=stored.value,
                    description="d",
                )
            )
        await db.commit()

    listed = await client.get(f"/api/v1/execution/runs/{run_id}/issues")

    assert listed.status_code == 200, listed.text
    issues = listed.json()["issues"]
    assert {i["title"]: i["issue_type"] for i in issues} == STORED_TYPES


async def report_steps(
    client: httpx.AsyncClient,
    run_id: str,
    statuses: list[str],
    kinds: Sequence[str] = ("click",),
) -> None:
    """Report one step for each status, at most 100 in one request.

    The steps take the kinds in turn.
    """
    now = datetime.now(UTC).isoformat()
    steps = [
        {
            "sequence_number": number,
            "action_type": kinds[(number - 1) % len(kinds)],
            "action_name": f"step {number}",
            "status": status,
            "started_at": now,
            "completed_at": now,
            "duration_ms": 1,
        }
        for number, status in enumerate(statuses, start=1)
    ]
    for start in range(0, len(steps), 100):
        reported = await client.post(
            f"/api/v1/execution/runs/{run_id}/actions",
            json={"actions": steps[start : start + 100]},
        )
        assert reported.status_code == 201, reported.text


@pytest.mark.asyncio
async def test_a_run_of_501_steps_is_read_in_two_pages(
    client: httpx.AsyncClient, run_id: str
) -> None:
    await report_steps(client, run_id, ["success"] * 501)

    first = await client.get(f"/api/v1/execution/runs/{run_id}/actions?limit=500")
    second = await client.get(
        f"/api/v1/execution/runs/{run_id}/actions?limit=500&offset=500"
    )
    full_last = await client.get(
        f"/api/v1/execution/runs/{run_id}/actions?limit=1&offset=500"
    )
    too_many = await client.get(f"/api/v1/execution/runs/{run_id}/actions?limit=501")

    answers = [first, second, full_last]
    assert [a.status_code for a in answers] == [200, 200, 200]
    pages = [
        (
            [a["sequence_number"] for a in page["actions"]],
            page["pagination"]["has_more"],
        )
        for page in (a.json() for a in answers)
    ]
    assert pages == [(list(range(1, 501)), True), ([501], False), ([501], False)]
    assert too_many.status_code == 422


@pytest.mark.parametrize(
    ("path", "order"),
    [
        ("/api/v1/execution/runs/{run_id}/actions", STEP_ORDER),
        ("/api/v1/execution/runs/{run_id}/cost-summary", STEP_ORDER),
        ("/api/v1/execution/runs/{run_id}/issues", ISSUE_ORDER),
        ("/api/v1/execution/issues?run_id={run_id}", ISSUE_ORDER),
        ("/api/v1/execution/runs", RUN_ORDER),
    ],
    ids=["steps", "cost summary", "issues of a run", "issues of all runs", "runs"],
)
@pytest.mark.asyncio
async def test_rows_with_equal_keys_are_sorted_by_their_id(
    client: httpx.AsyncClient,
    run_id: str,
    session_factory: SessionFactory,
    path: str,
    order: str,
) -> None:
    """Reads the SQL: in a small table equal rows keep their order by luck."""
    statements: list[str] = []

    def _record(conn, cursor, statement, parameters, context, executemany) -> None:
        statements.append(" ".join(statement.split()))

    async with session_factory() as db:
        event.listen(db.get_bind(), "before_cursor_execute", _record)

    response = await client.get(path.format(run_id=run_id))

    assert response.status_code == 200, response.text
    [sql] = [s for s in statements if "ORDER BY" in s]
    assert sql.partition(" ORDER BY ")[2].partition(" LIMIT ")[0] == order


@pytest.mark.parametrize("reason", ["The window was closed", None])
@pytest.mark.asyncio
async def test_a_failed_run_reads_back_why_it_stopped(
    client: httpx.AsyncClient, run_id: str, reason: str | None
) -> None:
    end = {
        "status": "failed",
        "ended_at": datetime.now(UTC).isoformat(),
        "stats": {},
        "error_message": reason,
    }
    ended = await client.put(f"/api/v1/execution/runs/{run_id}/complete", json=end)
    assert ended.status_code == 200, ended.text

    read = await client.get(f"/api/v1/execution/runs/{run_id}")

    assert read.status_code == 200, read.text
    assert read.json()["status"] == "failed"
    assert read.json()["error_message"] == reason


@pytest.mark.asyncio
async def test_the_start_of_a_run_is_announced_with_its_machine(
    client: httpx.AsyncClient, project: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    redis = AsyncMock()
    monkeypatch.setattr(
        execution_run_service, "get_redis", AsyncMock(return_value=redis)
    )
    run = {
        "project_id": str(project.id),
        "run_type": "qa_test",
        "run_name": "checkout",
        "runner_metadata": {"runner_version": "1", "os": "linux", "hostname": "h"},
    }

    started = await client.post("/api/v1/execution/runs", json=run)

    assert started.status_code == 201, started.text
    redis.publish.assert_awaited_once()
    message = json.loads(redis.publish.await_args.args[1])
    assert message["type"] == "session_start"
    machine = ("runner_version", "runner_os", "runner_hostname")
    assert [message[key] for key in machine] == ["1", "linux", "h"]


@pytest.mark.parametrize("source", ["steps", "events"])
@pytest.mark.parametrize(("run_status", "step_failed", "tree_status"), TREE_ENDS)
@pytest.mark.asyncio
async def test_the_tree_of_a_run_ends_as_the_run_was_reported(
    client: httpx.AsyncClient,
    run_id: str,
    session_factory: SessionFactory,
    source: str,
    run_status: str,
    step_failed: bool,
    tree_status: str,
) -> None:
    """The tree is built from tree events, or from the steps if there are none."""
    statuses = ["success", "failed" if step_failed else "success"]
    if source == "steps":
        await report_steps(client, run_id, statuses)
    async with session_factory() as db:
        if source == "events":
            db.add_all(
                ExecutionTreeEvent(
                    run_id=uuid.UUID(run_id),
                    event_type="action_completed",
                    node_id=str(number),
                    node_type="action",
                    node_name=f"step {number}",
                    sequence=number,
                    event_timestamp=float(number),
                    status=status,
                )
                for number, status in enumerate(statuses)
            )
        # Written directly: only the status that is stored matters here.
        await db.execute(
            update(ExecutionRun)
            .where(ExecutionRun.id == uuid.UUID(run_id))
            .values(status=ExecutionRunStatus(run_status))
        )
        await db.commit()

    read = await client.get(f"/api/v1/execution/runs/{run_id}/tree")

    assert read.status_code == 200, read.text
    tree = read.json()
    assert [node["status"] for node in tree["root_nodes"]] == statuses
    assert tree["status"] == tree_status


def test_every_status_of_a_run_has_a_tree_status() -> None:
    assert {run for run, _, _ in TREE_ENDS} == {s.value for s in ExecutionRunStatus}


@pytest.mark.asyncio
async def test_the_tree_of_a_run_holds_every_step(
    client: httpx.AsyncClient, session_factory: SessionFactory, run_id: str
) -> None:
    await report_steps(client, run_id, ["success"] * 1001)
    statements: list[str] = []
    async with session_factory() as db:
        event.listen(
            db.get_bind(),
            "before_cursor_execute",
            lambda conn, cursor, statement, *rest: statements.append(statement),
        )

    read = await client.get(f"/api/v1/execution/runs/{run_id}/tree")

    assert read.status_code == 200, read.text
    names = [node["name"] for node in read.json()["root_nodes"]]
    assert names == [f"step {number}" for number in range(1, 1002)]
    [steps_sql] = [s for s in statements if "action_name" in s]
    assert "input_data" not in steps_sql
    assert "output_data" not in steps_sql
    assert "action_executions.metadata" not in steps_sql


@pytest.mark.asyncio
async def test_a_run_is_counted_without_loading_its_rows(
    client: httpx.AsyncClient, session_factory: SessionFactory, run_id: str
) -> None:
    """A step that ended as ``error`` or ``pending`` is in the total alone."""
    statuses = ["success", "failed", "timeout", "error", "skipped", "pending"]
    await report_steps(client, run_id, (statuses * 84)[:501])
    now = datetime.now(UTC)
    run = uuid.UUID(run_id)
    statements: list[str] = []
    async with session_factory() as db:
        for number in (1, 2):
            db.add(
                ExecutionScreenshot(
                    run_id=run,
                    sequence_number=number,
                    screenshot_type="manual",
                    storage_path=f"runs/{run_id}/{number}.png",
                    image_url=f"https://example.test/{number}.png",
                    width=1,
                    height=1,
                    file_size_bytes=1,
                    captured_at=now,
                )
            )
        db.add_all(
            ExecutionIssue(
                run_id=run,
                issue_type=ExecutionIssueType.TIMEOUT,
                severity=ExecutionIssueSeverity.HIGH,
                source=ExecutionIssueSource.AUTOMATION,
                title="slow",
                description="d",
            )
            for _ in range(3)
        )
        # An empty name is no state.
        for number, state in ((1, "cart"), (2, "cart"), (3, "login"), (4, "")):
            await db.execute(
                update(ActionExecution)
                .where(ActionExecution.run_id == run)
                .where(ActionExecution.sequence_number == number)
                .values(from_state=state, action_type="wait")
            )
        await db.commit()
        event.listen(
            db.get_bind(),
            "before_cursor_execute",
            lambda conn, cursor, statement, *rest: statements.append(statement),
        )

    answer = await client.get(f"/api/v1/execution/runs/{run_id}")

    assert answer.status_code == 200, answer.text
    stats = answer.json()["stats"]
    counted = {
        "total_actions": 501,
        "successful_actions": 84,
        "failed_actions": 84,
        "skipped_actions": 83,
        "timeout_actions": 84,
        "total_screenshots": 2,
        "total_issues": 3,
        "unique_states_visited": 2,
        "unique_actions_executed": 2,
    }
    assert {name: stats[name] for name in counted} == counted
    [steps_sql] = [s for s in statements if "project.action_executions" in s]
    assert "count(" in steps_sql
    for row_only in ("action_name", "storage_path", "execution_issues.title"):
        assert not [s for s in statements if row_only in s]


@pytest.mark.asyncio
async def test_the_runs_of_one_workflow_are_found_by_its_id(
    client: httpx.AsyncClient, project: Project
) -> None:
    ids = {}
    for workflow in ("w-1", "w-2"):
        run = {
            "project_id": str(project.id),
            "run_type": "qa_test",
            "run_name": workflow,
            "runner_metadata": {"runner_version": "1", "os": "linux", "hostname": "h"},
            "workflow_metadata": {"workflow_id": workflow, "workflow_name": "checkout"},
        }
        started = await client.post("/api/v1/execution/runs", json=run)
        assert started.status_code == 201, started.text
        ids[workflow] = started.json()["id"]

    async def found(**filters: str) -> tuple[list[str], int]:
        params = {"project_id": str(project.id), **filters}
        read = await client.get("/api/v1/execution/runs", params=params)
        assert read.status_code == 200, read.text
        page = read.json()
        return [r["id"] for r in page["runs"]], page["pagination"]["total"]

    assert await found(workflow_id="w-1") == ([ids["w-1"]], 1)
    assert await found(workflow_id="w-2", workflow_name="checkout") == ([ids["w-2"]], 1)
    assert await found(workflow_id="w-2", workflow_name="other") == ([], 0)


@pytest.mark.asyncio
async def test_a_step_of_every_kind_reads_back_as_it_was_reported(
    client: httpx.AsyncClient, run_id: str
) -> None:
    await report_steps(client, run_id, ["success"] * len(KINDS), KINDS)

    read = await client.get(f"/api/v1/execution/runs/{run_id}/actions")

    assert read.status_code == 200, read.text
    assert [step["action_type"] for step in read.json()["actions"]] == KINDS


@pytest.mark.asyncio
async def test_the_filter_by_kind_returns_the_steps_of_that_kind_only(
    client: httpx.AsyncClient, run_id: str
) -> None:
    await report_steps(client, run_id, ["success"] * len(KINDS), KINDS)

    found = {}
    for kind in KINDS:
        read = await client.get(
            f"/api/v1/execution/runs/{run_id}/actions?action_type={kind}"
        )
        assert read.status_code == 200, read.text
        page = read.json()
        names = [step["action_name"] for step in page["actions"]]
        found[kind] = (names, page["pagination"]["total"])

    assert found == {
        kind: ([f"step {number}"], 1) for number, kind in enumerate(KINDS, start=1)
    }


@pytest.mark.asyncio
async def test_every_kind_in_a_run_is_counted(
    client: httpx.AsyncClient, run_id: str
) -> None:
    await report_steps(client, run_id, ["success"] * len(KINDS), KINDS)

    read = await client.get(f"/api/v1/execution/runs/{run_id}")

    assert read.status_code == 200, read.text
    assert read.json()["stats"]["unique_actions_executed"] == len(KINDS)


@pytest.mark.asyncio
async def test_a_transition_is_a_transition_in_the_tree(
    client: httpx.AsyncClient, run_id: str
) -> None:
    await report_steps(client, run_id, ["success"] * 2, ["transition", "shell"])

    read = await client.get(f"/api/v1/execution/runs/{run_id}/tree")

    assert read.status_code == 200, read.text
    kinds = [node["node_type"] for node in read.json()["root_nodes"]]
    assert kinds == ["transition", "action"]


@pytest.mark.asyncio
async def test_the_reliability_of_a_step_names_its_kind(
    client: httpx.AsyncClient, project: Project, run_id: str
) -> None:
    await report_steps(client, run_id, ["success"], ["shell"])

    read = await client.get(
        f"/api/v1/execution/analytics/reliability?project_id={project.id}"
    )

    assert read.status_code == 200, read.text
    assert [step["action_type"] for step in read.json()] == ["shell"]
