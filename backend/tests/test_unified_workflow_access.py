"""Who may open a workflow by id, and which project it may be put in."""

import asyncio
import json
import uuid
from collections.abc import AsyncIterator, Callable
from contextlib import AbstractContextManager, contextmanager
from typing import Any

import httpx
import pytest
import pytest_asyncio
from fastapi import HTTPException
from sqlalchemy import delete, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.api.deps import current_active_user, get_async_db
from app.main import app
from app.models.organization import PermissionLevel, ProjectAccessControl
from app.models.project import Project
from app.models.unified_workflow import UnifiedWorkflow
from app.models.user import User
from app.services.coord_device_resolve import CoordCaller
from app.services.unified_workflow_service import UnifiedWorkflowService
from app.services.workflow_dispatcher import DispatchError, dispatch_workflow_to_runner

_URL = "/api/v1/unified-workflows"
_BY_ID = [
    ("GET", "", None, 200),
    ("PUT", "", {"description": "changed"}, 200),
    ("DELETE", "", None, 204),
    ("POST", "/duplicate", None, 201),
    ("GET", "/export", None, 200),
]
_SignIn = Callable[[User], AbstractContextManager[None]]


async def _user(session: AsyncSession) -> User:
    name = uuid.uuid4().hex
    user = User(
        email=f"{name}@example.com",
        username=name,
        full_name="Other",
        is_active=True,
        is_verified=True,
    )
    session.add(user)
    await session.commit()
    return user


@pytest_asyncio.fixture
async def other_user(async_db_session: AsyncSession) -> User:
    return await _user(async_db_session)


@pytest_asyncio.fixture
async def client(
    async_db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[httpx.AsyncClient]:
    monkeypatch.setitem(
        app.dependency_overrides, get_async_db, lambda: async_db_session
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as api:
        yield api


@pytest.fixture
def signed_in(monkeypatch: pytest.MonkeyPatch) -> _SignIn:
    @contextmanager
    def sign_in(user: User) -> Any:
        with monkeypatch.context() as patch:
            patch.setitem(app.dependency_overrides, current_active_user, lambda: user)
            yield

    return sign_in


async def _workflow(
    session: AsyncSession, owner: User | None, project: Project | None = None
) -> uuid.UUID:
    workflow = uuid.uuid4()
    await session.execute(
        text(
            "INSERT INTO project.unified_workflows "
            "(id, name, created_by_user_id, project_id) "
            "VALUES (:id, 'w', :owner, :project)"
        ),
        {
            "id": workflow,
            "owner": owner.id if owner else None,
            "project": project.id if project else None,
        },
    )
    return workflow


async def _stored(session: AsyncSession, workflow: uuid.UUID) -> Any:
    result = await session.execute(
        text(
            "SELECT description, created_by_user_id, project_id "
            "FROM project.unified_workflows WHERE id = :id"
        ),
        {"id": workflow},
    )
    return result.one_or_none()


async def _project(
    session: AsyncSession, owner: User, shared: tuple[User, PermissionLevel] | None
) -> Project:
    project = Project(name=f"p-{uuid.uuid4().hex}", configuration={}, owner_id=owner.id)
    session.add(project)
    await session.flush()
    if shared:
        user, level = shared
        session.add(
            ProjectAccessControl(
                project_id=project.id, user_id=user.id, permission_level=level.value
            )
        )
    await session.commit()
    return project


def _without(response: httpx.Response, workflow: uuid.UUID) -> dict[str, Any]:
    """An error's body without the id asked for and the time it was sent."""
    body: dict[str, Any] = json.loads(response.text.replace(str(workflow), ""))
    del body["timestamp"]
    return body


@pytest.mark.asyncio
async def test_another_user_gets_404_from_every_by_id_route(
    async_db_session: AsyncSession,
    client: httpx.AsyncClient,
    signed_in: _SignIn,
    test_user: User,
    other_user: User,
) -> None:
    workflow = await _workflow(async_db_session, test_user)
    missing = uuid.uuid4()
    before = await _stored(async_db_session, workflow)
    with signed_in(other_user):
        for method, path, body, _ in _BY_ID:
            refused = await client.request(
                method, f"{_URL}/{workflow}{path}", json=body
            )
            absent = await client.request(method, f"{_URL}/{missing}{path}", json=body)
            assert refused.status_code == 404, (method, path, refused.text)
            # Nothing in the answer may say that the id exists.
            assert _without(refused, workflow) == _without(absent, missing)
    assert await _stored(async_db_session, workflow) == before


@pytest.mark.asyncio
@pytest.mark.parametrize(("method", "path", "body", "status"), _BY_ID)
@pytest.mark.parametrize("owned", [True, False], ids=["owner", "unowned"])
async def test_the_owner_and_anyone_on_an_unowned_row_may_use_every_route(
    async_db_session: AsyncSession,
    client: httpx.AsyncClient,
    signed_in: _SignIn,
    test_user: User,
    method: str,
    path: str,
    body: Any,
    status: int,
    owned: bool,
) -> None:
    workflow = await _workflow(async_db_session, test_user if owned else None)
    with signed_in(test_user):
        response = await client.request(method, f"{_URL}/{workflow}{path}", json=body)
    assert response.status_code == status, response.text
    assert (await _stored(async_db_session, workflow) is None) == (method == "DELETE")


@pytest.mark.asyncio
async def test_an_update_claims_an_unowned_row(
    async_db_session: AsyncSession,
    client: httpx.AsyncClient,
    signed_in: _SignIn,
    test_user: User,
    other_user: User,
) -> None:
    workflow = await _workflow(async_db_session, None)
    with signed_in(test_user):
        updated = await client.put(f"{_URL}/{workflow}", json={"description": "d"})
        listed = await client.get(_URL)
    with signed_in(other_user):
        read = await client.get(f"/api/v1/unified-workflows/{workflow}")
    assert read.status_code == 404
    assert updated.json()["createdByUserId"] == str(test_user.id)
    assert [item["id"] for item in listed.json()["items"]] == [str(workflow)]


@pytest.mark.asyncio
async def test_of_two_users_claiming_an_unowned_row_the_second_gets_404(
    test_engine: AsyncEngine,
) -> None:
    """On two connections, with the second update started before the first commits."""
    async with (
        AsyncSession(test_engine, expire_on_commit=False) as setup,
        AsyncSession(test_engine) as first,
        AsyncSession(test_engine) as second,
    ):
        winner, loser = (await _user(setup)).id, (await _user(setup)).id
        workflow = await _workflow(setup, None)
        await setup.commit()
        try:
            await first.execute(
                text(
                    "UPDATE project.unified_workflows SET created_by_user_id = :user "
                    "WHERE id = :id"
                ),
                {"user": winner, "id": workflow},
            )
            update = asyncio.create_task(
                UnifiedWorkflowService().update_workflow(
                    second, workflow, {"description": "loser"}, loser
                )
            )
            async with asyncio.timeout(30):
                while not await setup.scalar(
                    text(
                        "SELECT count(*) FROM pg_stat_activity WHERE "
                        "datname = current_database() AND wait_event_type = 'Lock'"
                    )
                ):
                    await setup.rollback()
                    await asyncio.sleep(0.05)
            await first.commit()
            with pytest.raises(HTTPException) as refused:
                await update
            assert refused.value.status_code == 404
            assert (await _stored(setup, workflow)).created_by_user_id == winner
        finally:
            await first.rollback()
            await second.rollback()
            await setup.rollback()
            await setup.execute(
                delete(UnifiedWorkflow).where(UnifiedWorkflow.id == workflow)
            )
            await setup.execute(delete(User).where(User.id.in_([winner, loser])))
            await setup.commit()


@pytest.mark.asyncio
async def test_someone_elses_workflow_is_not_dispatched(
    async_db_session: AsyncSession, test_user: User, other_user: User
) -> None:
    workflow = await _workflow(async_db_session, other_user)
    with pytest.raises(DispatchError) as refused:
        await dispatch_workflow_to_runner(
            async_db_session,
            user_id=test_user.id,
            workflow_id=workflow,
            target="auto",
            caller=CoordCaller(bearer=None),
        )
    assert refused.value.status_code == 404


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("access", "create_status"),
    [
        ("owner", 201),
        (PermissionLevel.EDIT, 201),
        (PermissionLevel.VIEW, 403),
        (None, 403),
    ],
)
async def test_a_workflow_joins_only_a_project_the_user_may_edit(
    async_db_session: AsyncSession,
    client: httpx.AsyncClient,
    signed_in: _SignIn,
    test_user: User,
    other_user: User,
    access: Any,
    create_status: int,
) -> None:
    allowed = create_status == 201
    if access == "owner":
        project = await _project(async_db_session, test_user, None)
    else:
        shared = (test_user, access) if access else None
        project = await _project(async_db_session, other_user, shared)
    project_id = str(project.id)
    workflow = await _workflow(async_db_session, test_user)
    held = await _workflow(async_db_session, test_user, project)

    with signed_in(test_user):
        created = await client.post(_URL, json={"name": "n", "projectId": project_id})
        moved = await client.put(f"{_URL}/{workflow}", json={"project_id": project_id})
        imported = await client.post(
            f"{_URL}/import", json={"name": "n", "projectId": project_id}
        )
        # The user may have lost access since: the whole workflow is sent back.
        kept = await client.put(
            f"{_URL}/{held}", json={"description": "d", "projectId": project_id}
        )
        copied = await client.post(f"{_URL}/{held}/duplicate")
        cleared = await client.put(f"{_URL}/{held}", json={"projectId": None})

    assert created.status_code == create_status, created.text
    assert moved.status_code == (200 if allowed else 403), moved.text
    stored = await _stored(async_db_session, workflow)
    assert stored.project_id == (project.id if allowed else None)
    expected = project_id if allowed else None
    assert (imported.status_code, imported.json()["projectId"]) == (201, expected)
    assert (kept.status_code, kept.json()["projectId"]) == (200, project_id)
    assert (copied.status_code, copied.json()["projectId"]) == (201, expected)
    assert (cleared.status_code, cleared.json()["projectId"]) == (200, None)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("POST", "", {"name": "n", "id": "x"}),
        ("POST", "", {"name": "n", "projectId": "x"}),
        ("POST", "", {"name": "n", "projectId": 5}),
        ("POST", "/import", {"name": "n", "project_id": "x"}),
        ("PUT", "/{id}", {"projectId": "x"}),
        ("GET", "?project_id=x", None),
    ],
)
async def test_a_malformed_id_is_a_422(
    async_db_session: AsyncSession,
    client: httpx.AsyncClient,
    signed_in: _SignIn,
    test_user: User,
    method: str,
    path: str,
    body: Any,
) -> None:
    workflow = await _workflow(async_db_session, test_user)
    with signed_in(test_user):
        response = await client.request(
            method, _URL + path.format(id=workflow), json=body
        )
    assert response.status_code == 422, response.text
