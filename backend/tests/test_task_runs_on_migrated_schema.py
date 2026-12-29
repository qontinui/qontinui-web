"""The task-run routes work on the MIGRATED schema.

``project.task_runs``, ``task_run_findings`` and ``deferred_questions`` belong to
the runner and have ``text`` ids. While the models said ``uuid``, every lookup by
id failed with ``operator does not exist: text = uuid``, and the tests did not see
it because their tables came from ``Base.metadata.create_all``.

``migrated_url`` (conftest) builds the database through ``tests/_alembic_harness.py``.
The CI shard splitter reads that name to weigh this file as a migration test.
"""

from __future__ import annotations

import asyncio
import re
import uuid
from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest
import pytest_asyncio
from fastapi.routing import APIRoute
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.api.deps import current_active_user, get_async_db
from app.api.v1.endpoints import task_runs
from app.main import app
from app.models.organization import ProjectAccessControl
from app.models.project import Project
from app.models.task_run import TaskRun, TaskRunFinding
from app.models.user import User
from app.repositories.task_run import TaskRunFindingRepository, TaskRunRepository
from app.services.task_run.task_run_service import TaskRunService

SessionFactory = async_sessionmaker[AsyncSession]
RUNS = "/api/v1/task-runs"


async def _new_user(session_factory: SessionFactory) -> User:
    tag = uuid.uuid4().hex[:12]
    user = User(
        email=f"{tag}@example.com", username=tag, is_active=True, is_superuser=False
    )
    async with session_factory() as db:
        db.add(user)
        await db.commit()
    return user


async def _new_project(session_factory: SessionFactory, owner: User) -> str:
    project = Project(name=uuid.uuid4().hex, owner_id=owner.id, configuration={})
    async with session_factory() as db:
        db.add(project)
        await db.commit()
    return str(project.id)


@pytest_asyncio.fixture
async def user(session_factory: SessionFactory) -> User:
    """The user ``client`` is signed in as."""
    return await _new_user(session_factory)


@pytest_asyncio.fixture
async def client(
    session_factory: SessionFactory, user: User, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[httpx.AsyncClient]:
    """The API on the migrated database, signed in as a new user."""

    async def _db() -> AsyncIterator[AsyncSession]:
        async with session_factory() as db:
            yield db

    monkeypatch.setitem(app.dependency_overrides, get_async_db, _db)
    monkeypatch.setitem(app.dependency_overrides, current_active_user, lambda: user)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        yield client


async def _call(
    client: httpx.AsyncClient, method: str, path: str, status: int, body: Any = None
) -> Any:
    response = await client.request(method, path, json=body)
    assert response.status_code == status, response.text
    return response.json() if response.content else None


@pytest_asyncio.fixture
async def run(client: httpx.AsyncClient) -> str:
    """The path of a new task run."""
    created = await _call(client, "POST", RUNS, 201, {"task_name": "task"})
    return f"{RUNS}/{created['id']}"


@pytest.mark.asyncio
async def test_a_task_run_is_read_listed_and_updated(
    client: httpx.AsyncClient,
) -> None:
    # Created here, not in the ``run`` fixture: the arming check needs this test,
    # not its setup, to fail without the change.
    run_id = str(uuid.uuid4())
    named = {"id": run_id, "task_name": "task"}
    assert (await _call(client, "POST", RUNS, 201, named))["id"] == run_id
    run = f"{RUNS}/{run_id}"
    unnamed = await _call(client, "POST", RUNS, 201, {"task_name": "no id sent"})

    updated = await _call(client, "PUT", run, 200, {"output_summary": "done"})
    # The whole path, not RUNS: the arming check reads it from here.
    read = await client.get(f"/api/v1/task-runs/{run_id}")
    listed = await _call(client, "GET", RUNS, 200)

    assert read.status_code == 200, read.text
    detail = read.json()
    assert updated["output_summary"] == detail["output_summary"] == "done"
    assert {r["id"] for r in listed["task_runs"]} == {detail["id"], unnamed["id"]}

    await _call(client, "PUT", run, 200, {"status": "complete"})
    query = f"{RUNS}?task_type=task&status=complete"
    [complete] = (await _call(client, "GET", query, 200))["task_runs"]
    assert complete["id"] == detail["id"]


@pytest.mark.asyncio
async def test_a_run_posted_again_is_the_same_run(
    client: httpx.AsyncClient, run: str
) -> None:
    await _call(client, "PUT", run, 200, {"output_summary": "done"})

    body = {"id": run.rpartition("/")[2], "task_name": "task"}
    again = await _call(client, "POST", RUNS, 201, body)

    assert (again["id"], again["output_summary"]) == (body["id"], "done")


@pytest.mark.asyncio
async def test_a_finding_without_a_signature_is_synced_by_its_id(
    client: httpx.AsyncClient, run: str
) -> None:
    finding = {
        "id": str(uuid.uuid4()),
        "category": "code_bug",
        "severity": "high",
        "title": "t",
        "description": "d",
        "detected_in_session": 1,
    }
    other = await _call(client, "POST", RUNS, 201, {"task_name": "other"})
    await _call(client, "POST", f"{run}/findings", 201, {"findings": [finding]})

    again = {"findings": [finding | {"status": "resolved"}]}
    [synced] = await _call(client, "POST", f"{run}/findings", 201, again)
    await _call(client, "POST", f"{RUNS}/{other['id']}/findings", 409, again)

    assert (synced["id"], synced["status"]) == (finding["id"], "resolved")
    listed = await _call(client, "GET", f"{run}/findings", 200)
    assert len(listed["findings"]) == 1


@pytest.mark.asyncio
async def test_a_finding_is_added_updated_answered_and_listed(
    client: httpx.AsyncClient, run: str
) -> None:
    finding = {
        "category": "code_bug",
        "severity": "high",
        "title": "t",
        "description": "d",
        "signature_hash": "h",
        "detected_in_session": 1,
        "needs_input": True,
        "input_options": ["yes", "no"],
    }
    [added] = await _call(
        client, "POST", f"{run}/findings", 201, {"findings": [finding]}
    )
    assert run.endswith(added["task_run_id"])
    assert added["input_options"] == ["yes", "no"]

    # The same signature updates the finding instead of adding a second one.
    [again] = await _call(
        client,
        "POST",
        f"{run}/findings",
        201,
        {"findings": [finding | {"status": "in_progress"}]},
    )
    assert (again["id"], again["status"]) == (added["id"], "in_progress")

    path = f"{run}/findings/{added['id']}"
    resolved = await _call(client, "PUT", path, 200, {"status": "resolved"})
    answered = await _call(client, "POST", f"{path}/response", 200, {"response": "yes"})
    assert (resolved["status"], answered["user_response"]) == ("resolved", "yes")

    query = "category=code_bug&severity=high&status=resolved"
    listed = await _call(client, "GET", f"{run}/findings?{query}", 200)
    detail = await _call(client, "GET", run, 200)
    assert [f["id"] for f in listed["findings"]] == [added["id"]]
    assert [f["id"] for f in detail["findings"]] == [added["id"]]
    assert (await _call(client, "GET", f"{RUNS}/findings-summary", 200))["total"] == 1


@pytest.mark.asyncio
async def test_a_finding_is_not_reached_through_another_run(
    client: httpx.AsyncClient, run: str
) -> None:
    finding = {
        "category": "code_bug",
        "severity": "high",
        "title": "t",
        "description": "d",
        "detected_in_session": 1,
    }
    [added] = await _call(
        client, "POST", f"{run}/findings", 201, {"findings": [finding]}
    )
    other = await _call(client, "POST", RUNS, 201, {"task_name": "other"})

    path = f"{RUNS}/{other['id']}/findings/{added['id']}"
    await _call(client, "PUT", path, 404, {"status": "resolved"})


@pytest.mark.asyncio
async def test_findings_are_listed_most_severe_first(
    client: httpx.AsyncClient, run: str
) -> None:
    findings = [
        {
            "category": "code_bug",
            "severity": severity,
            "title": "t",
            "description": "d",
            "detected_in_session": 1,
        }
        for severity in ("medium", "info", "critical", "low", "high")
    ]
    await _call(client, "POST", f"{run}/findings", 201, {"findings": findings})

    listed = await _call(client, "GET", f"{run}/findings", 200)

    severities = [f["severity"] for f in listed["findings"]]
    assert severities == ["critical", "high", "medium", "low", "info"]


@pytest.mark.asyncio
async def test_a_deferred_question_is_synced_reviewed_and_queued(
    client: httpx.AsyncClient, run: str
) -> None:
    question = {
        "id": f"dq-{uuid.uuid4()}",  # the form the runner sends
        "iteration": 1,
        "question": "q",
        "auto_decision_type": "proceeded",
        "confidence": 0.5,
        "risk_level": "low",
    }
    path = f"{run}/deferred-questions"
    for _ in range(2):  # the second sync updates the row the first one created
        [synced] = await _call(client, "POST", path, 201, {"questions": [question]})
        assert synced["id"] == question["id"]

    pending = await _call(client, "GET", f"{RUNS}/deferred-questions/pending", 200)
    assert [q["id"] for q in pending["questions"]] == [question["id"]]

    reviewed = await _call(
        client, "PUT", f"{path}/{question['id']}", 200, {"status": "approved"}
    )
    assert reviewed["status"] == "approved"
    # The runner still says "pending"; that does not undo the review.
    await _call(client, "POST", path, 201, {"questions": [question]})
    assert [q["status"] for q in await _call(client, "GET", path, 200)] == ["approved"]

    # A sync to another run does not reach it.
    other = await _call(client, "POST", RUNS, 201, {"task_name": "other"})
    theirs = {"questions": [question | {"status": "rejected"}]}
    await _call(client, "POST", f"{RUNS}/{other['id']}/deferred-questions", 409, theirs)
    assert [q["status"] for q in await _call(client, "GET", path, 200)] == ["approved"]


@pytest.mark.asyncio
async def test_every_route_of_a_run_refuses_a_user_who_does_not_own_it(
    client: httpx.AsyncClient, run: str, session_factory: SessionFactory
) -> None:
    run_id = run.rpartition("/")[2]
    owner = await _new_user(session_factory)
    async with session_factory() as db:
        await db.execute(
            text("UPDATE project.task_runs SET created_by_user_id = :u WHERE id = :id"),
            {"u": owner.id, "id": run_id},
        )
        await db.commit()
    routes = [
        (method, route.path)
        for route in task_runs.router.routes
        if isinstance(route, APIRoute) and "{task_run_id}" in route.path
        for method in route.methods
    ]
    assert len(routes) > 10

    for method, path in routes:
        filled = path.replace("{task_run_id}", run_id).replace("{session_number}", "1")
        filled = re.sub(r"{\w+}", str(uuid.uuid4()), filled)
        response = await client.request(method, f"{RUNS}{filled}", json={})
        assert response.status_code == 403, (method, path, response.text)

    error = {"error_type": "e", "message": "m", "task_run_id": run_id}
    await _call(client, "POST", "/api/v1/error-monitor", 404, error)
    await _call(client, "POST", RUNS, 409, {"id": run_id, "task_name": "task"})


@pytest.mark.asyncio
async def test_records_for_an_unknown_run_are_refused(
    client: httpx.AsyncClient,
) -> None:
    path = f"{RUNS}/{uuid.uuid4()}"
    await _call(client, "POST", f"{path}/findings", 404, {"findings": []})
    await _call(client, "POST", f"{path}/deferred-questions", 404, {"questions": []})


@pytest.mark.asyncio
async def test_deleting_a_run_deletes_its_records_and_keeps_its_errors(
    client: httpx.AsyncClient, run: str, session_factory: SessionFactory
) -> None:
    run_id = run.rpartition("/")[2]
    await _call(client, "POST", f"{run}/sessions", 201, {"session_number": 1})
    await _call(client, "POST", f"{run}/automations", 201, {})
    result = {
        "iteration": 1,
        "all_passed": True,
        "total_steps": 1,
        "passed_steps": 1,
        "failed_steps": 0,
        "total_duration_ms": 5,
    }
    results = {"results": [{"iteration": 1, "result": result}]}
    for _ in range(2):  # an upsert
        await _call(client, "POST", f"{run}/verification-results", 201, results)
    error = {"error_type": "e", "message": "m", "task_run_id": run_id}
    entry = await _call(client, "POST", "/api/v1/error-monitor", 201, error)
    of_run = await _call(
        client, "GET", f"/api/v1/error-monitor?task_run_id={run_id}", 200
    )
    assert [e["id"] for e in of_run["items"]] == [entry["id"]]

    detail = await _call(client, "GET", run, 200)
    assert len(detail["sessions"]) == len(detail["automations"]) == 1

    # Straight from the table: the foreign keys do this, not the ORM.
    async with session_factory() as db:
        await db.execute(
            text("DELETE FROM project.task_runs WHERE id = :id"), {"id": run_id}
        )
        await db.commit()
        for table in (
            "task_run_sessions",
            "task_run_automations",
            "task_run_verification_results",
        ):
            left = await db.scalar(
                text(f"SELECT count(*) FROM project.{table} WHERE task_run_id = :id"),
                {"id": run_id},
            )
            assert left == 0, table
    kept = await _call(client, "GET", f"/api/v1/error-monitor/{entry['id']}", 200)
    assert kept["task_run_id"] is None


@pytest.mark.asyncio
async def test_a_run_with_records_is_deleted_over_http(
    client: httpx.AsyncClient, run: str
) -> None:
    await _call(client, "POST", f"{run}/sessions", 201, {"session_number": 1})
    await _call(client, "DELETE", run, 204)
    await _call(client, "GET", run, 404)


@pytest.mark.asyncio
async def test_an_error_naming_an_unknown_run_is_refused(
    client: httpx.AsyncClient,
) -> None:
    error = {"error_type": "e", "message": "m", "task_run_id": str(uuid.uuid4())}
    await _call(client, "POST", "/api/v1/error-monitor", 404, error)


@pytest.mark.asyncio
@pytest.mark.parametrize("terminal", ["resolved", "wont_fix", "deferred"])
async def test_a_runner_sync_does_not_reopen_a_finding_closed_here(
    client: httpx.AsyncClient, run: str, terminal: str
) -> None:
    finding = {
        "category": "code_bug",
        "severity": "high",
        "title": "t",
        "description": "d",
        "signature_hash": "h",
        "detected_in_session": 1,
    }
    path = f"{run}/findings"
    [added] = await _call(client, "POST", path, 201, {"findings": [finding]})
    await _call(client, "PUT", f"{path}/{added['id']}", 200, {"status": terminal})

    for still_open in ("detected", "in_progress", "needs_input"):
        again = {"findings": [finding | {"status": still_open}]}
        [synced] = await _call(client, "POST", path, 201, again)
        assert synced["status"] == terminal, still_open

    # A terminal status from the runner still counts.
    closed = {"findings": [finding | {"status": "resolved"}]}
    [synced] = await _call(client, "POST", path, 201, closed)
    assert synced["status"] == "resolved"


@pytest.mark.asyncio
async def test_a_run_is_stored_only_with_a_project_its_user_can_edit(
    client: httpx.AsyncClient, user: User, session_factory: SessionFactory
) -> None:
    owner = await _new_user(session_factory)
    mine = await _new_project(session_factory, user)
    theirs, viewed, edited = [
        await _new_project(session_factory, owner) for _ in range(3)
    ]
    async with session_factory() as db:
        for project_id, level in ((viewed, "view"), (edited, "edit")):
            db.add(
                ProjectAccessControl(
                    project_id=uuid.UUID(project_id),
                    user_id=user.id,
                    permission_level=level,
                    created_by=owner.id,
                )
            )
        await db.commit()

    for project_id in (theirs, viewed, str(uuid.uuid4())):
        body = {"id": str(uuid.uuid4()), "task_name": "t", "project_id": project_id}
        await _call(client, "POST", RUNS, 404, body)
        await _call(client, "GET", f"{RUNS}/{body['id']}", 404)
    for project_id in (mine, edited):
        body = {"task_name": "t", "project_id": project_id}
        created = await _call(client, "POST", RUNS, 201, body)
        assert created["project_id"] == project_id


@pytest.mark.asyncio
async def test_a_run_without_a_project_takes_the_one_a_later_post_names(
    client: httpx.AsyncClient, run: str, user: User, session_factory: SessionFactory
) -> None:
    mine, other = [await _new_project(session_factory, user) for _ in range(2)]
    theirs = await _new_project(session_factory, await _new_user(session_factory))
    body = {"id": run.rpartition("/")[2], "task_name": "task"}

    await _call(client, "POST", RUNS, 404, body | {"project_id": theirs})
    assert (await _call(client, "GET", run, 200))["project_id"] is None

    await _call(client, "POST", RUNS, 201, body | {"project_id": mine})
    assert (await _call(client, "GET", run, 200))["project_id"] == mine

    # A stored project is kept, whatever a later post names.
    for later in (other, theirs):
        again = await _call(client, "POST", RUNS, 201, body | {"project_id": later})
        assert again["project_id"] == mine


@pytest.mark.asyncio
async def test_two_posts_of_one_run_at_the_same_time_both_get_it(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    both_looked = asyncio.Barrier(2)
    create = TaskRunRepository.create_task_run

    async def create_once_both_looked(db: AsyncSession, task_run: TaskRun) -> TaskRun:
        async with asyncio.timeout(10):
            await both_looked.wait()
        return await create(db, task_run)

    monkeypatch.setattr(
        TaskRunRepository, "create_task_run", staticmethod(create_once_both_looked)
    )
    body = {"id": str(uuid.uuid4()), "task_name": "task"}

    answers = await asyncio.gather(
        *(_call(client, "POST", RUNS, 201, body) for _ in range(2))
    )

    assert [a["id"] for a in answers] == [body["id"]] * 2


@pytest.mark.asyncio
async def test_a_superuser_reads_a_run_the_runner_stored_itself(
    client: httpx.AsyncClient, user: User, session_factory: SessionFactory
) -> None:
    run_id = str(uuid.uuid4())
    async with session_factory() as db:
        await db.execute(
            text(
                "INSERT INTO project.task_runs (id, task_name, task_type, status) "
                "VALUES (:id, 'workflow', 'ai', 'paused')"
            ),
            {"id": run_id},
        )
        await db.commit()
    run = f"{RUNS}/{run_id}"
    error = {"error_type": "e", "message": "m", "task_run_id": run_id}
    await _call(client, "GET", run, 403)
    await _call(client, "POST", "/api/v1/error-monitor", 404, error)

    user.is_superuser = True

    read = await _call(client, "GET", run, 200)
    updated = await _call(client, "PUT", run, 200, {"output_summary": "seen"})
    for answer in (read, updated):
        assert (answer["task_type"], answer["status"]) == ("ai", "paused")
        assert answer["created_by_user_id"] is None
    entry = await _call(client, "POST", "/api/v1/error-monitor", 201, error)
    assert entry["task_run_id"] == run_id


@pytest.mark.asyncio
async def test_a_close_made_while_the_runner_syncs_is_kept(
    client: httpx.AsyncClient, run: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    finding = {
        "category": "code_bug",
        "severity": "high",
        "title": "t",
        "description": "d",
        "signature_hash": "h",
        "detected_in_session": 1,
    }
    path = f"{run}/findings"
    [added] = await _call(client, "POST", path, 201, {"findings": [finding]})
    look_up = TaskRunFindingRepository.get_finding_by_signature

    async def closed_after_the_look_up(*args: Any) -> TaskRunFinding | None:
        found = await look_up(*args)
        closed = {"status": "resolved"}
        await _call(client, "PUT", f"{path}/{added['id']}", 200, closed)
        return found

    monkeypatch.setattr(
        TaskRunFindingRepository,
        "get_finding_by_signature",
        staticmethod(closed_after_the_look_up),
    )
    again = {"findings": [finding | {"status": "in_progress"}]}
    [synced] = await _call(client, "POST", path, 201, again)
    assert synced["status"] == "resolved"


@pytest.mark.asyncio
async def test_two_posts_at_the_same_time_keep_the_first_project(
    client: httpx.AsyncClient,
    run: str,
    user: User,
    session_factory: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    projects = [await _new_project(session_factory, user) for _ in range(2)]
    both_checked = asyncio.Barrier(2)
    check = TaskRunService._require_project_edit

    async def check_with_the_other(*args: Any) -> None:
        await check(*args)
        async with asyncio.timeout(10):
            await both_checked.wait()

    monkeypatch.setattr(
        TaskRunService, "_require_project_edit", staticmethod(check_with_the_other)
    )
    body = {"id": run.rpartition("/")[2], "task_name": "task"}

    answers = await asyncio.gather(
        *(
            _call(client, "POST", RUNS, 201, body | {"project_id": project})
            for project in projects
        )
    )

    stored = (await _call(client, "GET", run, 200))["project_id"]
    assert [a["project_id"] for a in answers] == [stored] * 2


@pytest.mark.asyncio
async def test_a_run_the_runner_stored_itself_is_not_given_to_a_user_who_posts_its_id(
    client: httpx.AsyncClient, session_factory: SessionFactory
) -> None:
    run_id = str(uuid.uuid4())
    async with session_factory() as db:
        await db.execute(
            text("INSERT INTO project.task_runs (id, task_name) VALUES (:id, 'own')"),
            {"id": run_id},
        )
        await db.commit()

    await _call(client, "POST", RUNS, 409, {"id": run_id, "task_name": "task"})

    await _call(client, "GET", f"{RUNS}/{run_id}", 403)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("stored", "read"),
    [
        ('["yes", "no"]', ["yes", "no"]),
        ("[]", []),
        ("", None),
        ("yes, no", None),
        ('{"a": 1}', None),
        ("[1, 2]", None),
    ],
)
async def test_a_finding_the_runner_stored_is_listed_whatever_its_options_are(
    client: httpx.AsyncClient,
    run: str,
    session_factory: SessionFactory,
    stored: str,
    read: list[str] | None,
) -> None:
    async with session_factory() as db:
        await db.execute(
            text(
                "INSERT INTO project.task_run_findings (id, task_run_id, category, "
                "severity, title, description, detected_in_session, needs_input, "
                "input_options) VALUES (:id, :run, 'code_bug', 'high', 't', 'd', 1, "
                "NULL, :options)"
            ),
            {
                "id": str(uuid.uuid4()),
                "run": run.rpartition("/")[2],
                "options": stored,
            },
        )
        await db.commit()

    listed = await _call(client, "GET", f"{run}/findings", 200)

    [finding] = listed["findings"]
    assert finding["input_options"] == read
    assert finding["needs_input"] is False


@pytest.mark.asyncio
async def test_a_question_the_runner_stored_without_context_is_listed(
    client: httpx.AsyncClient, run: str, session_factory: SessionFactory
) -> None:
    async with session_factory() as db:
        await db.execute(
            text(
                "INSERT INTO project.deferred_questions (id, task_run_id, iteration, "
                "question, context_json, auto_decision_type, confidence, risk_level, "
                "contingent_iterations) VALUES (:id, :run, 1, 'q', NULL, 'proceeded', "
                "0.5, 'low', NULL)"
            ),
            {"id": f"dq-{uuid.uuid4()}", "run": run.rpartition("/")[2]},
        )
        await db.commit()

    [question] = await _call(client, "GET", f"{run}/deferred-questions", 200)

    assert question["context_json"] == "{}"
    assert question["contingent_iterations"] == "[]"


@pytest.mark.asyncio
async def test_a_session_is_started_ended_and_listed(
    client: httpx.AsyncClient, run: str
) -> None:
    path = f"{run}/sessions"
    start = {"session_number": 2, "started_at": "2026-01-01T10:00:00Z"}
    started = await _call(client, "POST", path, 201, start)
    assert started["task_run_id"] == run.rpartition("/")[2]
    assert started["ended_at"] is None

    end = {"ended_at": "2026-01-01T10:01:30Z", "output_summary": "done"}
    ended = await _call(client, "PUT", f"{path}/2", 200, end)

    assert ended["id"] == started["id"]
    assert (ended["duration_seconds"], ended["output_summary"]) == (90, "done")
    assert await _call(client, "GET", path, 200) == [ended]
    assert (await _call(client, "GET", run, 200))["sessions_count"] == 2
    await _call(client, "PUT", f"{path}/3", 404, end)


@pytest.mark.asyncio
async def test_an_automation_is_recorded_and_gives_the_step_progress(
    client: httpx.AsyncClient, run: str
) -> None:
    progress = f"{run}/steps/any/progress"
    before = await _call(client, "GET", progress, 200)
    assert (before["phase"], before["substep"]) == ("running", "task")
    assert before["is_running"] is True

    path = f"{run}/automations"
    created = await _call(client, "POST", path, 201, {"workflow_name": "login"})
    assert created["automation_status"] == "running"
    during = await _call(client, "GET", progress, 200)
    assert (during["substep"], during["is_running"]) == ("login", True)

    end = {
        "ended_at": "2026-01-01T10:00:00Z",
        "duration_ms": 1234,
        "automation_status": "failed",
        "success": False,
        "error_message": "no match",
        "actions_summary": "3 clicks",
    }
    ended = await _call(client, "PUT", f"{path}/{created['id']}", 200, end)

    assert (ended["success"], ended["duration_ms"]) == (False, 1234)
    assert await _call(client, "GET", path, 200) == [ended]
    after = await _call(client, "GET", progress, 200)
    assert after["phase"] == "failed"
    assert after["error"] == "no match"
    assert after["message"] == "3 clicks"
    assert after["elapsed_ms"] == 1234
    assert after["is_running"] is False
    await _call(client, "PUT", f"{path}/{uuid.uuid4()}", 404, end)


@pytest.mark.asyncio
async def test_a_verification_result_sent_again_replaces_the_first(
    client: httpx.AsyncClient, run: str
) -> None:
    def result(iteration: int, passed: int) -> dict[str, Any]:
        return {
            "iteration": iteration,
            "result": {
                "iteration": iteration,
                "all_passed": passed == 2,
                "total_steps": 2,
                "passed_steps": passed,
                "failed_steps": 2 - passed,
                "total_duration_ms": 5,
            },
        }

    path = f"{run}/verification-results"
    first = {"results": [result(1, 1), result(2, 1)]}
    sent = await _call(client, "POST", path, 201, first)
    [again] = await _call(client, "POST", path, 201, {"results": [result(2, 2)]})

    listed = await _call(client, "GET", path, 200)

    assert again["id"] == sent[1]["id"]
    assert [r["all_passed"] for r in listed["results"]] == [False, True]
    assert listed["results"][1]["result_json"]["passed_steps"] == 2
    assert (listed["passed_iterations"], listed["failed_iterations"]) == (1, 1)
