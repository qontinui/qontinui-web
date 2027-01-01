"""``GET /api/v1/projects/{project_id}/permissions`` tells the caller their level.

The editor's badge asks this route. Without it every user read "No Access" on
their own project, so each answer is checked over HTTP and the real database.
"""

from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_async_db, get_current_active_user_async
from app.api.v1.endpoints import projects
from app.models.organization import PermissionLevel, ProjectAccessControl
from app.models.project import Project
from app.models.user import User
from app.services.permissions import can_user_access_project, project_access


async def _make_user(
    db: AsyncSession, name: str, *, is_superuser: bool = False
) -> User:
    user = User(
        email=f"{name}_{uuid4().hex}@example.com",
        username=f"{name}_{uuid4().hex[:8]}",
        full_name=name,
        is_active=True,
        is_verified=True,
        is_superuser=is_superuser,
    )
    db.add(user)
    await db.flush()
    return user


async def _make_project(db: AsyncSession, owner: User) -> Project:
    project = Project(
        id=uuid4(), name="Checkout Flow", owner_id=owner.id, configuration={}
    )
    db.add(project)
    await db.flush()
    return project


async def _grant(
    db: AsyncSession,
    project: Project,
    user: User,
    level: str,
    expires_at: datetime | None = None,
) -> None:
    db.add(
        ProjectAccessControl(
            project_id=project.id,
            user_id=user.id,
            permission_level=level,
            expires_at=expires_at,
        )
    )
    await db.flush()


async def _ask(db: AsyncSession, caller: User, project_id: UUID) -> httpx.Response:
    app = FastAPI()
    app.dependency_overrides[get_async_db] = lambda: db
    app.dependency_overrides[get_current_active_user_async] = lambda: caller
    app.include_router(projects.router, prefix="/api/v1/projects")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, raise_app_exceptions=False),
        base_url="http://test",
    ) as client:
        return await client.get(f"/api/v1/projects/{project_id}/permissions")


@pytest.mark.asyncio
async def test_the_owner_is_told_they_own_it(async_db_session: AsyncSession) -> None:
    owner = await _make_user(async_db_session, "owner")
    project = await _make_project(async_db_session, owner)

    answer = await _ask(async_db_session, owner, project.id)

    assert answer.status_code == 200, answer.text
    assert answer.json() == {"permission": "owner"}


@pytest.mark.asyncio
@pytest.mark.parametrize("level", ["view", "comment", "edit", "admin"])
async def test_a_collaborator_is_told_the_level_they_were_given(
    async_db_session: AsyncSession, level: str
) -> None:
    owner = await _make_user(async_db_session, "owner")
    collaborator = await _make_user(async_db_session, "collaborator")
    project = await _make_project(async_db_session, owner)
    await _grant(async_db_session, project, collaborator, level)

    answer = await _ask(async_db_session, collaborator, project.id)

    assert answer.status_code == 200, answer.text
    assert answer.json() == {"permission": level}


@pytest.mark.asyncio
async def test_a_superuser_is_told_admin_as_every_other_check_treats_them(
    async_db_session: AsyncSession,
) -> None:
    owner = await _make_user(async_db_session, "owner")
    superuser = await _make_user(async_db_session, "superuser", is_superuser=True)
    project = await _make_project(async_db_session, owner)

    answer = await _ask(async_db_session, superuser, project.id)
    unknown = await _ask(async_db_session, superuser, uuid4())

    assert answer.json() == {"permission": "admin"}
    assert unknown.status_code == 404


@pytest.mark.asyncio
async def test_no_access_and_an_unknown_project_give_the_same_answer(
    async_db_session: AsyncSession,
) -> None:
    owner = await _make_user(async_db_session, "owner")
    stranger = await _make_user(async_db_session, "stranger")
    expired = await _make_user(async_db_session, "expired")
    project = await _make_project(async_db_session, owner)
    yesterday = datetime.now(UTC) - timedelta(days=1)
    await _grant(async_db_session, project, expired, "edit", expires_at=yesterday)

    unknown = await _ask(async_db_session, stranger, uuid4())
    refused = await _ask(async_db_session, stranger, project.id)
    lapsed = await _ask(async_db_session, expired, project.id)

    assert unknown.status_code == 404
    assert unknown.json()["detail"]["message"] == "Project not found"
    assert (refused.status_code, refused.json()) == (404, unknown.json())
    assert (lapsed.status_code, lapsed.json()) == (404, unknown.json())


@pytest.mark.asyncio
async def test_a_check_that_failed_is_an_error_and_not_no_access(
    async_db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    owner = await _make_user(async_db_session, "owner")
    viewer = await _make_user(async_db_session, "viewer")
    project = await _make_project(async_db_session, owner)
    await _grant(async_db_session, project, viewer, "view")
    execute = async_db_session.execute

    async def fail_on_grants(statement: Any, *args: Any, **kwargs: Any) -> Any:
        if ProjectAccessControl.__tablename__ in str(statement):
            raise RuntimeError("database went away")
        return await execute(statement, *args, **kwargs)

    monkeypatch.setattr(async_db_session, "execute", fail_on_grants)

    answer = await _ask(async_db_session, viewer, project.id)

    assert answer.status_code == 500


@pytest.mark.asyncio
async def test_an_access_check_still_refuses_when_the_level_cannot_be_read(
    async_db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    viewer = await _make_user(async_db_session, "viewer")
    monkeypatch.setattr(
        project_access,
        "get_user_permission_level",
        AsyncMock(side_effect=RuntimeError("database went away")),
    )

    assert not await can_user_access_project(
        async_db_session, viewer.id, uuid4(), PermissionLevel.VIEW
    )
