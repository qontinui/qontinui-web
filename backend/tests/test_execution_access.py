"""Execution runs are served only to people with access to the run's project.

``ROUTES`` lists every route once, with the lowest level that is enough and a
valid request. ``test_the_table_lists_every_served_route`` keeps it complete, so
a new route needs a row, and the row runs every parametrised test on it.

``migrated_url`` (conftest) builds the database through ``tests/_alembic_harness.py``.
The CI shard splitter reads that name to weigh this file as a migration test.
"""

from __future__ import annotations

import json
import uuid
from collections.abc import AsyncIterator, Callable, Iterable
from dataclasses import dataclass, field, fields
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock

import httpx
import pytest
import pytest_asyncio
from fastapi import APIRouter
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.api.deps import current_active_user, get_async_db
from app.main import app
from app.models.action_execution import ActionExecution
from app.models.execution_issue import ExecutionIssue
from app.models.execution_run import ExecutionRun
from app.models.execution_screenshot import ExecutionScreenshot
from app.models.feedback_score import FeedbackScore
from app.models.organization import Organization, ProjectAccessControl, TeamMember
from app.models.project import Project
from app.models.user import User
from app.services import execution_run_service
from app.services.storage import object_storage
from app.services.storage.local_backend import LocalBackend

SessionFactory = async_sessionmaker[AsyncSession]

EXECUTION = "/api/v1/execution"
SCORES = "/api/v1/feedback-scores"
SERVED_PREFIXES = (
    f"{EXECUTION}/",
    SCORES,
    "/api/v1/execution-runs/",
    "/api/v1/action-executions/",
)

NOW = datetime(2026, 1, 2, 3, 4, 5, tzinfo=UTC)
RUNNER = {"runner_version": "1", "os": "linux", "hostname": "box"}
PERIOD = {"start_date": "2026-01-01", "end_date": "2026-01-31"}


@dataclass(frozen=True)
class Ids:
    """A project with one run and one of everything a run can hold."""

    project_id: uuid.UUID = field(default_factory=uuid.uuid4)
    run_id: uuid.UUID = field(default_factory=uuid.uuid4)
    action_id: uuid.UUID = field(default_factory=uuid.uuid4)
    issue_id: uuid.UUID = field(default_factory=uuid.uuid4)
    screenshot_id: uuid.UUID = field(default_factory=uuid.uuid4)
    score_id: uuid.UUID = field(default_factory=uuid.uuid4)
    action_score_id: uuid.UUID = field(default_factory=uuid.uuid4)

    def strings(self) -> dict[str, str]:
        return {f.name: str(getattr(self, f.name)) for f in fields(self)}


@dataclass(frozen=True)
class Route:
    method: str
    path: str
    level: str
    #: What a valid request sends besides the path, as ``httpx`` arguments.
    request: Callable[[Ids], dict[str, Any]] = lambda ids: {}

    @property
    def writes(self) -> bool:
        return self.method != "GET"


def _run_body(ids: Ids) -> dict[str, Any]:
    return {
        "project_id": str(ids.project_id),
        "run_type": "live_automation",
        "run_name": "reported",
        "runner_metadata": RUNNER,
    }


def _completion(ids: Ids) -> dict[str, Any]:
    return {
        "status": "completed",
        "ended_at": (NOW + timedelta(minutes=1)).isoformat(),
        "stats": {},
    }


def _actions(ids: Ids) -> dict[str, Any]:
    action = {
        "sequence_number": 2,
        "action_type": "click",
        "action_name": "reported",
        "status": "success",
        "started_at": NOW.isoformat(),
        "completed_at": NOW.isoformat(),
        "duration_ms": 1,
    }
    return {"actions": [action]}


def _issues(ids: Ids) -> dict[str, Any]:
    issue = {
        "issue_type": "element_not_found",
        "severity": "high",
        "source": "automation",
        "title": "reported",
        "description": "d",
    }
    return {"issues": [issue]}


def _upload(ids: Ids) -> dict[str, Any]:
    return {
        "params": {
            "screenshot_id": str(uuid.uuid4()),
            "sequence_number": 2,
            "screenshot_type": "manual",
            "captured_at": NOW.isoformat(),
            "width": 1,
            "height": 1,
        },
        "files": {"file": ("s.png", b"not really a picture", "image/png")},
    }


def _score(target_type: str, target_id: uuid.UUID) -> dict[str, Any]:
    """One score, as ``agentic_metrics.rs`` in qontinui-runner builds it."""
    return {
        "target_id": str(target_id),
        "target_type": target_type,
        "name": "reported",
        "value": 0.5,
        "source": "runner_agentic_metrics",
        "metadata": {"confidence": 0.9, "task_run_id": "t"},
    }


def _json(body: Callable[[Ids], dict[str, Any]]) -> Callable[[Ids], dict[str, Any]]:
    return lambda ids: {"json": body(ids)}


def _of_project(**params: str) -> Callable[[Ids], dict[str, Any]]:
    return lambda ids: {"params": {"project_id": str(ids.project_id), **params}}


RUN = f"{EXECUTION}/runs/{{run_id}}"
ISSUE = f"{EXECUTION}/issues/{{issue_id}}"
ANALYTICS = f"{EXECUTION}/analytics"
RUN_SCORES = "/api/v1/execution-runs/{run_id}/feedback-scores"
ACTION_SCORES = "/api/v1/action-executions/{action_id}/feedback-scores"

ROUTES = [
    Route("POST", f"{EXECUTION}/runs", "edit", _json(_run_body)),
    Route("GET", f"{EXECUTION}/runs", "view", _of_project()),
    Route("GET", f"{EXECUTION}/runs/workflows", "view", _of_project()),
    Route("GET", RUN, "view"),
    Route("PUT", f"{RUN}/complete", "edit", _json(_completion)),
    Route("DELETE", RUN, "admin"),
    Route("GET", f"{RUN}/cost-summary", "view"),
    Route("POST", f"{RUN}/actions", "edit", _json(_actions)),
    Route("GET", f"{RUN}/actions", "view"),
    Route("POST", f"{RUN}/screenshots", "edit", _upload),
    Route("GET", f"{RUN}/screenshots", "view"),
    Route("POST", f"{RUN}/issues", "edit", _json(_issues)),
    Route("GET", f"{RUN}/issues", "view"),
    Route("GET", f"{EXECUTION}/issues", "view", _of_project()),
    Route("GET", ISSUE, "view"),
    Route("PUT", ISSUE, "edit", lambda ids: {"json": {"resolution_notes": "changed"}}),
    Route("GET", f"{ANALYTICS}/trends", "view", _of_project(**PERIOD)),
    Route("GET", f"{ANALYTICS}/reliability", "view", _of_project()),
    Route("GET", f"{ANALYTICS}/cost-trends", "view", _of_project(**PERIOD)),
    Route("GET", f"{RUN}/tree-events", "view"),
    Route("GET", f"{RUN}/tree", "view"),
    Route("POST", SCORES, "edit", _json(lambda ids: _score("run", ids.run_id))),
    Route(
        "POST",
        f"{SCORES}/batch",
        "edit",
        lambda ids: {"json": [_score("action", ids.action_id)]},
    ),
    Route("GET", RUN_SCORES, "view"),
    Route("GET", ACTION_SCORES, "view"),
    Route("GET", f"{RUN_SCORES}/summary", "view"),
    Route("DELETE", f"{SCORES}/{{score_id}}", "edit"),
]
WRITES = [route for route in ROUTES if route.writes]
LEVEL_BELOW = {"edit": "comment", "admin": "edit"}


def _name(route: Route) -> str:
    return f"{route.method} {route.path.removeprefix('/api/v1/')}"


every_route = pytest.mark.parametrize("route", ROUTES, ids=_name)
every_write = pytest.mark.parametrize("route", WRITES, ids=_name)


class Api:
    """The API on the migrated database, for whoever ``user`` is."""

    def __init__(self, client: httpx.AsyncClient, factory: SessionFactory) -> None:
        self.client = client
        self.factory = factory
        self.user: User | None = None

    async def add(self, *rows: object) -> None:
        async with self.factory() as db:
            for row in rows:
                db.add(row)
                await db.flush()
            await db.commit()

    async def add_user(self, **values: Any) -> User:
        tag = uuid.uuid4().hex[:12]
        user = User(
            email=f"{tag}@example.com", username=tag, is_active=True, is_verified=True
        )
        for name, value in values.items():
            setattr(user, name, value)
        await self.add(user)
        return user

    async def add_project(self, owner: User) -> Ids:
        """A project of ``owner`` with a run that is still going."""
        ids = Ids()
        await self.add(
            Project(id=ids.project_id, name="p", owner_id=owner.id, configuration={}),
            ExecutionRun(
                id=ids.run_id,
                project_id=ids.project_id,
                run_type="live_automation",
                run_name="run",
                status="running",
                started_at=NOW,
            ),
            ActionExecution(
                id=ids.action_id,
                run_id=ids.run_id,
                sequence_number=1,
                action_type="click",
                action_name="step",
                status="success",
                started_at=NOW,
            ),
            ExecutionScreenshot(
                id=ids.screenshot_id,
                run_id=ids.run_id,
                sequence_number=1,
                screenshot_type="manual",
                storage_path=f"execution/{ids.screenshot_id}.png",
                image_url="stored",
                width=1,
                height=1,
                file_size_bytes=1,
                captured_at=NOW,
            ),
            ExecutionIssue(
                id=ids.issue_id,
                run_id=ids.run_id,
                issue_type="element_not_found",
                severity="high",
                source="automation",
                title="issue",
                description="d",
            ),
            FeedbackScore(id=ids.score_id, run_id=ids.run_id, name="n", value=1),
            FeedbackScore(
                id=ids.action_score_id,
                action_execution_id=ids.action_id,
                name="n",
                value=1,
            ),
        )
        return ids

    async def share(self, ids: Ids, **access: Any) -> None:
        access = {"permission_level": "view", **access}
        await self.add(ProjectAccessControl(project_id=ids.project_id, **access))

    async def add_member(self, ids: Ids, level: str) -> User:
        member = await self.add_user()
        await self.share(ids, user_id=member.id, permission_level=level)
        return member

    async def send(self, route: Route, ids: Ids) -> httpx.Response:
        path = route.path.format(**ids.strings())
        return await self.client.request(route.method, path, **route.request(ids))

    async def rows(self, ids: Ids) -> list[str]:
        """Every stored row of the project's runs, as text."""
        of_runs = "IN (SELECT id FROM project.execution_runs WHERE project_id = :id)"
        queries = [
            "SELECT to_jsonb(t)::text FROM project.execution_runs t "
            "WHERE project_id = :id"
        ] + [
            f"SELECT to_jsonb(t)::text FROM project.{table} t WHERE run_id {of_runs}"
            for table in (
                "action_executions",
                "execution_issues",
                "execution_screenshots",
            )
        ]
        queries.append(
            "SELECT to_jsonb(t)::text FROM project.feedback_scores t "
            f"WHERE run_id {of_runs} OR action_execution_id IN "
            f"(SELECT id FROM project.action_executions WHERE run_id {of_runs})"
        )
        async with self.factory() as db:
            found: list[str] = []
            for query in queries:
                found += await db.scalars(text(query), {"id": ids.project_id})
        return sorted(found)


@pytest_asyncio.fixture
async def api(
    session_factory: SessionFactory, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> AsyncIterator[Api]:
    monkeypatch.setattr(
        execution_run_service, "get_redis", AsyncMock(return_value=AsyncMock())
    )
    monkeypatch.setattr(object_storage, "backend", LocalBackend(base_path=tmp_path))

    async def _db() -> AsyncIterator[AsyncSession]:
        async with session_factory() as db:
            yield db

    monkeypatch.setitem(app.dependency_overrides, get_async_db, _db)
    # An error inside the app is the 500 a client would get, not a raise here.
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        api = Api(client, session_factory)
        monkeypatch.setitem(
            app.dependency_overrides, current_active_user, lambda: api.user
        )
        yield api


def _refusal_body(response: httpx.Response, ids: Ids) -> str:
    """The body without what differs between any two requests."""
    body = response.json()
    for name in ("timestamp", "path"):
        body.pop(name, None)
    body.get("refusal", {}).pop("observed_at", None)
    comparable = json.dumps(body, sort_keys=True)
    for name, value in ids.strings().items():
        comparable = comparable.replace(value, name)
    return comparable


@every_route
@pytest.mark.asyncio
async def test_every_route_refuses_a_user_outside_the_project(
    api: Api, route: Route
) -> None:
    ids = await api.add_project(await api.add_user())
    api.user = await api.add_user()
    await api.add_project(api.user)
    before = await api.rows(ids)

    hidden = await api.send(route, ids)

    assert hidden.status_code == 404, hidden.text
    assert await api.rows(ids) == before
    refusal = hidden.json()["refusal"]
    assert refusal["code"] == "not_found"
    assert refusal["next_action"]["kind"] == "request_access"

    unknown = Ids()
    missing = await api.send(route, unknown)
    assert missing.status_code == 404, missing.text
    assert _refusal_body(missing, unknown) == _refusal_body(hidden, ids)


@every_route
@pytest.mark.asyncio
async def test_a_member_with_the_needed_level_is_served(api: Api, route: Route) -> None:
    ids = await api.add_project(await api.add_user())
    api.user = await api.add_member(ids, route.level)
    before = await api.rows(ids)

    response = await api.send(route, ids)

    assert response.is_success, response.text
    assert (await api.rows(ids) != before) == route.writes


@every_write
@pytest.mark.asyncio
async def test_a_member_one_level_below_may_not_write(api: Api, route: Route) -> None:
    ids = await api.add_project(await api.add_user())
    api.user = await api.add_member(ids, LEVEL_BELOW[route.level])
    before = await api.rows(ids)

    response = await api.send(route, ids)

    assert response.status_code == 403, response.text
    assert response.json()["refusal"]["code"] == "permission_denied"
    assert await api.rows(ids) == before


@every_route
@pytest.mark.asyncio
async def test_every_route_needs_a_sign_in(api: Api, route: Route) -> None:
    del app.dependency_overrides[current_active_user]

    response = await api.send(route, Ids())

    assert response.status_code == 401, response.text


def _served(routes: Iterable[Any], prefix: str = "") -> set[tuple[str, str]]:
    """Method and path of everything served under ``SERVED_PREFIXES``."""
    found: set[tuple[str, str]] = set()
    for route in routes:
        path = prefix + (getattr(route, "path", None) or "")
        found |= _served(getattr(route, "routes", None) or [], path)
        if path.startswith(SERVED_PREFIXES):
            # A mount or a websocket has no methods; it must be named all the same.
            methods = getattr(route, "methods", None) or {type(route).__name__}
            found |= {(method, path) for method in methods}
    return found


def _listed() -> set[tuple[str, str]]:
    return {(route.method, route.path) for route in ROUTES}


def test_the_table_lists_every_served_route() -> None:
    assert len(_listed()) == len(ROUTES)
    assert _served(app.routes) == _listed()


def test_a_route_missing_from_the_table_is_named() -> None:
    extra = APIRouter()
    path = f"{EXECUTION}/runs/{{run_id}}/new"
    extra.add_api_route(path, lambda: None, include_in_schema=False)

    assert _served([*app.routes, *extra.routes]) - _listed() == {("GET", path)}


async def _list(api: Api, what: str, **params: Any) -> tuple[set[str], dict[str, Any]]:
    response = await api.client.get(f"{EXECUTION}/{what}", params=params)
    assert response.status_code == 200, response.text
    body = response.json()
    return {row["id"] for row in body[what]}, body


@pytest.mark.parametrize(
    ("what", "id_name"), [("runs", "run_id"), ("issues", "issue_id")]
)
@pytest.mark.asyncio
async def test_a_list_without_a_project_holds_the_callers_projects(
    api: Api, what: str, id_name: str
) -> None:
    stranger = await api.add_user()
    api.user = await api.add_user()
    own = await api.add_project(api.user)
    shared = await api.add_project(stranger)
    await api.share(shared, user_id=api.user.id)
    await api.add_project(stranger)
    expected = {str(getattr(ids, id_name)) for ids in (own, shared)}

    listed, body = await _list(api, what)

    assert listed == expected
    assert body["pagination"]["total"] == 2
    if what == "issues":
        assert sum(body["summary"]["by_severity"].values()) == 2

    # The total covers the caller's rows also when the page does not.
    page, body = await _list(api, what, limit=1)
    assert len(page) == 1
    assert body["pagination"]["total"] == 2

    named, _ = await _list(api, what, project_id=str(shared.project_id))
    assert named == {str(getattr(shared, id_name))}

    api.user = await api.add_user()
    listed, body = await _list(api, what)
    assert (listed, body["pagination"]["total"]) == (set(), 0)


@pytest.mark.asyncio
async def test_the_issues_of_a_run_need_access_to_the_run(api: Api) -> None:
    foreign = await api.add_project(await api.add_user())
    api.user = await api.add_user()
    own = await api.add_project(api.user)

    listed, _ = await _list(api, "issues", run_id=str(own.run_id))
    assert listed == {str(own.issue_id)}

    for run_id in (foreign.run_id, uuid.uuid4()):
        for project in ({}, {"project_id": str(own.project_id)}):
            response = await api.client.get(
                f"{EXECUTION}/issues", params={"run_id": str(run_id), **project}
            )
            assert response.status_code == 404, response.text


@pytest.mark.asyncio
async def test_an_issue_shows_only_pictures_of_its_own_run(api: Api) -> None:
    foreign = await api.add_project(await api.add_user())
    api.user = await api.add_user()
    own = await api.add_project(api.user)
    issue = ExecutionIssue(
        id=uuid.uuid4(),
        run_id=own.run_id,
        issue_type="element_not_found",
        severity="high",
        source="automation",
        title="names two pictures",
        description="d",
        screenshot_ids=[str(own.screenshot_id), str(foreign.screenshot_id)],
    )
    await api.add(issue)

    response = await api.client.get(f"{EXECUTION}/issues/{issue.id}")

    assert response.status_code == 200, response.text
    body = response.json()
    assert [shot["id"] for shot in body["screenshots"]] == [str(own.screenshot_id)]
    assert body["screenshot_count"] == 1


@pytest.mark.asyncio
async def test_an_editor_reports_a_run_the_way_the_runner_does(api: Api) -> None:
    """The run and its end are sent as ``execution_reporting.rs`` in qontinui-runner does."""
    ids = await api.add_project(await api.add_user())
    api.user = await api.add_member(ids, "edit")
    started = {
        **_run_body(ids),
        "description": None,
        "workflow_metadata": {"workflow_id": "w", "workflow_name": "w"},
        "configuration": {},
    }
    ended = {
        **_completion(ids),
        "stats": {
            "total_actions": 1,
            "successful_actions": 1,
            "failed_actions": 0,
            "timeout_actions": 0,
            "skipped_actions": 0,
            "total_duration_ms": 1000,
        },
        "coverage": None,
        "summary": "done",
        "error_message": None,
    }

    created = await api.client.post(f"{EXECUTION}/runs", json=started)
    assert created.status_code == 201, created.text
    run = f"{EXECUTION}/runs/{created.json()['id']}"
    ended["ended_at"] = datetime.now(UTC).isoformat()
    actions = await api.client.post(f"{run}/actions", json=_actions(ids))
    assert actions.status_code == 201, actions.text
    completed = await api.client.put(f"{run}/complete", json=ended)
    assert completed.status_code == 200, completed.text

    read = await api.client.get(run)
    assert read.json()["status"] == "completed"
    listed = await api.client.get(f"{run}/actions")
    assert listed.json()["pagination"]["total"] == 1


@pytest.mark.parametrize(
    ("role", "status"), [("member", 200), ("viewer", 200), ("helper", 404)]
)
@pytest.mark.asyncio
async def test_a_share_with_an_organisation_reaches_its_members_but_not_helpers(
    api: Api, role: str, status: int
) -> None:
    owner = await api.add_user()
    ids = await api.add_project(owner)
    api.user = await api.add_user()
    organisation = Organization(
        id=uuid.uuid4(), name="o", slug=uuid.uuid4().hex, owner_id=owner.id
    )
    await api.add(
        organisation,
        TeamMember(organization_id=organisation.id, user_id=api.user.id, role=role),
    )
    await api.share(ids, organization_id=organisation.id)

    response = await api.client.get(f"{EXECUTION}/runs/{ids.run_id}")

    assert response.status_code == status, response.text


@pytest.mark.asyncio
async def test_a_share_that_has_expired_opens_nothing(api: Api) -> None:
    ids = await api.add_project(await api.add_user())
    api.user = await api.add_user()
    expired = datetime.now(UTC) - timedelta(days=1)
    await api.share(ids, user_id=api.user.id, expires_at=expired)

    response = await api.client.get(f"{EXECUTION}/runs/{ids.run_id}")

    assert response.status_code == 404, response.text


@pytest.mark.asyncio
async def test_a_superuser_reads_every_run_but_needs_a_project_that_exists(
    api: Api,
) -> None:
    ids = await api.add_project(await api.add_user())
    api.user = await api.add_user(is_superuser=True)

    read = await api.client.get(f"{EXECUTION}/runs/{ids.run_id}")
    assert read.status_code == 200, read.text

    started = await api.client.post(f"{EXECUTION}/runs", json=_run_body(Ids()))
    assert started.status_code == 404, started.text

    # Without a project a list holds the caller's own projects, also for a superuser.
    unnamed = await api.client.get(f"{EXECUTION}/runs")
    named = await api.client.get(f"{EXECUTION}/runs?project_id={ids.project_id}")
    totals = [r.json()["pagination"]["total"] for r in (unnamed, named)]
    assert totals == [0, 1]


@pytest.mark.asyncio
async def test_an_outsider_cannot_read_a_run(api: Api) -> None:
    # The whole path is written out: the arming check matches it to the route.
    owner = await api.add_user()
    ids = await api.add_project(owner)
    run_id = ids.run_id

    api.user = owner
    served = await api.client.get(f"/api/v1/execution/runs/{run_id}")
    assert served.status_code == 200, served.text

    api.user = await api.add_user()
    refused = await api.client.get(f"/api/v1/execution/runs/{run_id}")
    assert refused.status_code == 404, refused.text


@pytest.mark.asyncio
async def test_a_batch_with_one_target_out_of_reach_stores_nothing(api: Api) -> None:
    foreign = await api.add_project(await api.add_user())
    viewed = await api.add_project(await api.add_user())
    api.user = await api.add_member(viewed, "view")
    own = await api.add_project(api.user)
    before = [await api.rows(ids) for ids in (own, viewed, foreign)]

    for target, status in (
        (_score("run", foreign.run_id), 404),
        (_score("action", foreign.action_id), 404),
        (_score("run", uuid.uuid4()), 404),
        (_score("action", viewed.action_id), 403),
    ):
        batch = [_score("run", own.run_id), target]
        response = await api.client.post(f"{SCORES}/batch", json=batch)
        assert response.status_code == status, response.text

    assert [await api.rows(ids) for ids in (own, viewed, foreign)] == before


@pytest.mark.asyncio
async def test_an_editor_reports_scores_the_way_the_runner_does(api: Api) -> None:
    ids = await api.add_project(await api.add_user())
    api.user = await api.add_member(ids, "edit")
    batch = [_score("run", ids.run_id) | {"name": name} for name in ("a", "b")]

    reported = await api.client.post(f"{SCORES}/batch", json=batch)

    assert reported.status_code == 201, reported.text
    assert reported.json() == {"created": 2}
    listed = await api.client.get(RUN_SCORES.format(run_id=ids.run_id))
    assert {score["name"] for score in listed.json()["items"]} == {"n", "a", "b"}


@pytest.mark.asyncio
async def test_a_score_of_a_step_is_reached_through_the_run_of_the_step(
    api: Api,
) -> None:
    ids = await api.add_project(await api.add_user())
    path = f"{SCORES}/{ids.action_score_id}"

    for level, status in ((None, 404), ("view", 403), ("edit", 204)):
        api.user = await (api.add_member(ids, level) if level else api.add_user())
        response = await api.client.delete(path)
        assert response.status_code == status, response.text


@pytest.mark.asyncio
async def test_an_outsider_cannot_read_a_runs_scores(api: Api) -> None:
    # The whole path is written out: the arming check matches it to the route.
    owner = await api.add_user()
    ids = await api.add_project(owner)
    run_id = ids.run_id

    api.user = owner
    served = await api.client.get(f"/api/v1/execution-runs/{run_id}/feedback-scores")
    assert served.status_code == 200, served.text
    assert served.json()["total"] == 1

    api.user = await api.add_user()
    refused = await api.client.get(f"/api/v1/execution-runs/{run_id}/feedback-scores")
    assert refused.status_code == 404, refused.text
