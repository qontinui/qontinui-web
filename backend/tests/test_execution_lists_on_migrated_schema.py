"""A run's steps, its issues and the reason it stopped read back in full.

An issue type is stored under another name than the API gives it, so a stored
name without an API type breaks every list the issue is in. The rows here are
reported through the API and read back from a database built by the alembic
chain, which is the shape production has.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator, Iterator
from datetime import UTC, datetime
from unittest.mock import AsyncMock

import httpx
import pytest
import pytest_asyncio
from qontinui_schemas.api.execution import IssueType
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.api.deps import current_active_user, get_async_db
from app.main import app
from app.models.execution_issue import (
    ExecutionIssue,
    ExecutionIssueSeverity,
    ExecutionIssueSource,
    ExecutionIssueType,
)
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

STEP_ORDER = "project.action_executions.sequence_number, project.action_executions.id"
ISSUE_ORDER = "project.execution_issues.created_at DESC, project.execution_issues.id"
RUN_ORDER = "project.execution_runs.started_at DESC, project.execution_runs.id"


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


@pytest.mark.asyncio
async def test_a_run_of_501_steps_is_read_in_two_pages(
    client: httpx.AsyncClient, run_id: str
) -> None:
    now = datetime.now(UTC).isoformat()
    steps = [
        {
            "sequence_number": number,
            "action_type": "click",
            "action_name": f"step {number}",
            "status": "success",
            "started_at": now,
            "completed_at": now,
            "duration_ms": 1,
        }
        for number in range(1, 502)
    ]
    for start in range(0, 501, 100):
        reported = await client.post(
            f"/api/v1/execution/runs/{run_id}/actions",
            json={"actions": steps[start : start + 100]},
        )
        assert reported.status_code == 201, reported.text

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
