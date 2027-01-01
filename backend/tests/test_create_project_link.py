"""A create stores a project link only for a caller who may edit the project.

The ten routes here store the project a body or a path names. Without a check, a
signed-in user could hang a row on any project whose id they knew, and learn from the answer
whether the id exists: the foreign key failed for one that does not.

``migrated_url`` (conftest) builds the database through ``tests/_alembic_harness.py``.
The CI shard splitter reads that name to weigh this file as a migration test.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any

import httpx
import pytest
import pytest_asyncio
from fastapi.routing import APIRoute
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.api.deps import current_active_user, get_async_db
from app.core.refusal import REFUSAL_KEY
from app.main import app
from app.models.capture import CaptureSession
from app.models.detected_issue import DetectedIssue
from app.models.library import (
    Check,
    CheckGroup,
    Context,
    Macro,
    PromptSnippet,
    SavedApiRequest,
    ShellCommand,
)
from app.models.organization import ProjectAccessControl
from app.models.project import Project
from app.models.task_run import TaskRun
from app.models.user import User

SessionFactory = async_sessionmaker[AsyncSession]
RUNS = "/api/v1/task-runs"


@dataclass(frozen=True)
class Create:
    """One create: where it is posted, what it needs, and the row it stores."""

    path: str
    model: Any
    body: dict[str, Any] = field(default_factory=dict)
    status: int = 201

    async def post(
        self, client: httpx.AsyncClient, project_id: str | None
    ) -> httpx.Response:
        """Post it, naming ``project_id`` where the route takes it."""
        body = dict(self.body)
        if "{project_id}" not in self.path and project_id is not None:
            body["project_id"] = project_id
        path = self.path.replace("{project_id}", str(project_id))
        return await client.post(path, json=body)


def _synced_issue() -> dict[str, Any]:
    return {
        "id": str(uuid.uuid4()),
        "session_id": "session",
        "type": "error",
        "severity": "low",
        "title": "title",
        "source": {"type": "log"},
        "detected_at": "2027-01-01T00:00:00Z",
    }


CREATES = {
    "capture-session": Create(
        "/api/v1/capture/projects/{project_id}/capture-sessions",
        CaptureSession,
        {"name": "n"},
    ),
    "issue-sync": Create(
        "/api/v1/issues/sync", DetectedIssue, {"issues": [_synced_issue()]}, 200
    ),
    "check": Create("/api/v1/library/checks", Check, {"name": "n"}),
    "check-group": Create("/api/v1/library/check-groups", CheckGroup, {"name": "n"}),
    "shell-command": Create(
        "/api/v1/library/shell-commands", ShellCommand, {"name": "n", "command": "ls"}
    ),
    "api-request": Create(
        "/api/v1/library/api-requests",
        SavedApiRequest,
        {"name": "n", "url": "https://example.com"},
    ),
    "context": Create(
        "/api/v1/library/contexts", Context, {"name": "n", "content": "c"}
    ),
    "macro": Create("/api/v1/library/macros", Macro, {"name": "n"}),
    "prompt-snippet": Create(
        "/api/v1/library/prompt-snippets", PromptSnippet, {"name": "n", "code": "c"}
    ),
    "task-run": Create(RUNS, TaskRun, {"task_name": "t"}),
}

every_create = pytest.mark.parametrize("create", CREATES.values(), ids=CREATES.keys())


async def _new_user(session_factory: SessionFactory) -> User:
    tag = uuid.uuid4().hex[:12]
    user = User(
        email=f"{tag}@example.com", username=tag, is_active=True, is_superuser=False
    )
    async with session_factory() as db:
        db.add(user)
        await db.commit()
    return user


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
    # An unhandled error is answered as the 500 a caller would get.
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        yield client


@pytest_asyncio.fixture
async def theirs(session_factory: SessionFactory) -> str:
    """The id of another user's project."""
    owner = await _new_user(session_factory)
    project = Project(name=uuid.uuid4().hex, owner_id=owner.id, configuration={})
    async with session_factory() as db:
        db.add(project)
        await db.commit()
    return str(project.id)


async def _share(
    session_factory: SessionFactory, project_id: str, user: User, level: str
) -> None:
    async with session_factory() as db:
        db.add(
            ProjectAccessControl(
                project_id=uuid.UUID(project_id),
                user_id=user.id,
                permission_level=level,
                created_by=user.id,
            )
        )
        await db.commit()


async def _end_share(session_factory: SessionFactory, project_id: str) -> None:
    async with session_factory() as db:
        await db.execute(
            delete(ProjectAccessControl).where(
                ProjectAccessControl.project_id == uuid.UUID(project_id)
            )
        )
        await db.commit()


async def _linked(
    session_factory: SessionFactory, create: Create, project_id: str
) -> int:
    """How many rows of the create's table carry the project."""
    async with session_factory() as db:
        return (
            await db.scalar(
                select(func.count())
                .select_from(create.model)
                .where(create.model.project_id == uuid.UUID(project_id))
            )
            or 0
        )


def _refusal(response: httpx.Response, status: int, project_id: str) -> dict[str, Any]:
    """The refusal of ``response``, without the project's id and the time."""
    assert response.status_code == status, response.text
    refusal = response.json()[REFUSAL_KEY]
    del refusal["observed_at"]
    return {**refusal, "detail": refusal["detail"].replace(project_id, "<id>")}


@every_create
@pytest.mark.asyncio
async def test_a_stranger_cannot_link_a_row_to_a_project(
    create: Create,
    client: httpx.AsyncClient,
    theirs: str,
    session_factory: SessionFactory,
) -> None:
    response = await create.post(client, theirs)

    assert response.status_code == 404, response.text
    assert await _linked(session_factory, create, theirs) == 0


@every_create
@pytest.mark.asyncio
async def test_an_unknown_project_is_answered_like_a_hidden_one(
    create: Create, client: httpx.AsyncClient, theirs: str
) -> None:
    unknown = str(uuid.uuid4())

    hidden_answer = _refusal(await create.post(client, theirs), 404, theirs)
    unknown_answer = _refusal(await create.post(client, unknown), 404, unknown)

    assert hidden_answer == unknown_answer
    assert hidden_answer["discriminator"] == "project_not_accessible"


@every_create
@pytest.mark.asyncio
async def test_a_member_who_may_edit_links_a_row(
    create: Create,
    client: httpx.AsyncClient,
    user: User,
    theirs: str,
    session_factory: SessionFactory,
) -> None:
    await _share(session_factory, theirs, user, "edit")

    response = await create.post(client, theirs)

    assert response.status_code == create.status, response.text
    assert await _linked(session_factory, create, theirs) == 1


@every_create
@pytest.mark.asyncio
async def test_a_viewer_is_told_that_the_create_needs_edit(
    create: Create,
    client: httpx.AsyncClient,
    user: User,
    theirs: str,
    session_factory: SessionFactory,
) -> None:
    await _share(session_factory, theirs, user, "view")

    refusal = _refusal(await create.post(client, theirs), 403, theirs)

    assert refusal["discriminator"] == "project_level_too_low"
    assert await _linked(session_factory, create, theirs) == 0


@every_create
@pytest.mark.asyncio
async def test_a_superuser_cannot_link_a_row_to_an_unknown_project(
    create: Create,
    client: httpx.AsyncClient,
    user: User,
    session_factory: SessionFactory,
) -> None:
    # Stored, because the access check reads the user again from the database.
    async with session_factory() as db:
        await db.execute(
            update(User).where(User.id == user.id).values(is_superuser=True)
        )
        await db.commit()
    unknown = str(uuid.uuid4())

    refusal = _refusal(await create.post(client, unknown), 404, unknown)

    assert refusal["discriminator"] == "project_not_accessible"


@pytest.mark.parametrize("name", [n for n in CREATES if n != "capture-session"])
@pytest.mark.asyncio
async def test_a_row_without_a_project_is_still_stored(
    name: str, client: httpx.AsyncClient
) -> None:
    create = CREATES[name]

    response = await create.post(client, None)

    assert response.status_code == create.status, response.text
    assert response.json().get("project_id") is None
    assert not response.json().get("errors")


@pytest.mark.asyncio
async def test_a_run_posted_again_is_returned_after_the_share_ended(
    client: httpx.AsyncClient,
    user: User,
    theirs: str,
    session_factory: SessionFactory,
) -> None:
    await _share(session_factory, theirs, user, "edit")
    body = {"id": str(uuid.uuid4()), "task_name": "t", "project_id": theirs}
    assert (await client.post(RUNS, json=body)).status_code == 201
    await _end_share(session_factory, theirs)

    again = await client.post(RUNS, json=body)

    assert again.status_code == 201, again.text
    assert again.json()["project_id"] == theirs


@pytest.mark.asyncio
async def test_a_later_post_cannot_link_a_run_to_a_strangers_project(
    client: httpx.AsyncClient, theirs: str
) -> None:
    body = {"id": str(uuid.uuid4()), "task_name": "t"}
    assert (await client.post(RUNS, json=body)).status_code == 201

    _refusal(await client.post(RUNS, json=body | {"project_id": theirs}), 404, theirs)

    stored = await client.get(f"{RUNS}/{body['id']}")
    assert stored.json()["project_id"] is None


def test_the_creates_that_nothing_called_are_gone() -> None:
    live = {
        (method, route.path)
        for route in app.routes
        if isinstance(route, APIRoute)
        for method in route.methods
    }

    assert ("GET", "/api/v1/issues") in live
    assert not live & {
        ("POST", "/api/v1/issues"),
        ("POST", "/api/v1/error-monitor"),
        ("POST", "/api/v1/videos/sessions/{session_id}/upload-video"),
    }
