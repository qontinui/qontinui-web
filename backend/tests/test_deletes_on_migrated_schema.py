"""Deleting a project, a user or an execution run works on the MIGRATED schema.

``db.delete()`` loads every related collection that has no ``passive_deletes``,
so one mapped table whose columns the database lacks makes the parent row
undeletable. The rest of the suite cannot see that: its database is built with
``Base.metadata.create_all``, which gives every model exactly the columns it
maps. These tests run the same deletes on a database built by the alembic
chain, which is the shape production has.
"""

from __future__ import annotations

import os
import uuid
from collections.abc import AsyncIterator, Iterator
from unittest.mock import patch

import httpx
import pytest
import pytest_asyncio
from fastapi import Depends
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.api.deps import (
    get_async_db,
    get_current_active_user_async,
    get_current_superuser_async,
)
from app.api.v1.endpoints import projects as projects_endpoint
from app.crud import project as project_crud
from app.crud.user import delete_user
from app.main import app
from app.models.ai_prompt import AIPromptTemplate
from app.models.audit_log import AuditLog
from app.models.automation_video import AutomationVideo
from app.models.execution_run import ExecutionRun, ExecutionRunStatus, ExecutionRunType
from app.models.organization import Organization
from app.models.project import Project
from app.models.ui_bridge_state import UIBridgeStateConfig
from app.models.user import User
from app.repositories.action_execution import ActionExecutionRepository
from app.repositories.execution_run import ExecutionRunRepository
from app.services.execution_run_service import ExecutionRunService
from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    ephemeral_database,
    run_alembic,
)

SessionFactory = async_sessionmaker[AsyncSession]


@pytest.fixture(scope="module")
def migrated_url() -> Iterator[str]:
    """A throwaway database at the alembic heads, shared by this module."""
    if not can_connect(admin_database_url()):
        reason = "needs a reachable Postgres to build a database with alembic"
        if os.environ.get("CI") == "true":
            pytest.fail(reason)
        pytest.skip(reason)
    with ephemeral_database(admin_database_url(), "deletes_migrated") as (_, url):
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


class _NoDirectories:
    """Stands in for the project directory manager: no test touches the disk."""

    def delete_project_directory(self, project_id: uuid.UUID) -> None:
        return None


@pytest.fixture(autouse=True)
def _no_project_directories(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(project_crud, "ProjectDirectoryManager", _NoDirectories)


async def _add_user(factory: SessionFactory) -> User:
    tag = uuid.uuid4().hex[:12]
    user = User(email=f"{tag}@example.com", username=tag)
    async with factory() as db:
        db.add(user)
        await db.commit()
    return user


async def _add_project(
    factory: SessionFactory, owner: User, images: list[str] | None = None
) -> Project:
    project = Project(
        name="disposable",
        owner_id=owner.id,
        configuration={"images": [{"s3_key": key} for key in images or []]},
    )
    async with factory() as db:
        db.add(project)
        await db.commit()
    return project


async def _add_execution_run(factory: SessionFactory, project: Project) -> ExecutionRun:
    run = ExecutionRun(
        project_id=project.id,
        run_type=list(ExecutionRunType)[0].value,
        run_name="run",
        status=ExecutionRunStatus.COMPLETED,
    )
    async with factory() as db:
        db.add(run)
        await db.commit()
    return run


async def _add_task_run(
    factory: SessionFactory, *, project: Project | None, creator: User | None
) -> str:
    """A task run with a non-uuid id, which only a text column can hold."""
    run_id = f"run-{uuid.uuid4().hex[:12]}"
    async with factory() as db:
        await db.execute(
            text(
                "INSERT INTO project.task_runs "
                "(id, project_id, created_by_user_id, task_name) "
                "VALUES (:id, :project_id, :creator_id, 'task')"
            ),
            {
                "id": run_id,
                "project_id": project.id if project else None,
                "creator_id": creator.id if creator else None,
            },
        )
        await db.commit()
    return run_id


async def _exists(factory: SessionFactory, model: type, row_id: object) -> bool:
    async with factory() as db:
        found = await db.scalar(select(model.id).where(model.id == row_id))
    return found is not None


async def _delete_project(factory: SessionFactory, project: Project) -> None:
    async with factory() as db:
        assert await project_crud.delete_project(db, project.id) is True
    assert not await _exists(factory, Project, project.id)


@pytest.mark.asyncio
async def test_project_delete_succeeds_on_the_migrated_schema(
    session_factory: SessionFactory,
) -> None:
    project = await _add_project(session_factory, await _add_user(session_factory))
    run = await _add_execution_run(session_factory, project)

    await _delete_project(session_factory, project)

    assert not await _exists(session_factory, ExecutionRun, run.id)


@pytest.mark.asyncio
async def test_project_delete_detaches_its_task_runs(
    session_factory: SessionFactory,
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    run_id = await _add_task_run(session_factory, project=project, creator=None)

    await _delete_project(session_factory, project)

    async with session_factory() as db:
        rows = await db.execute(
            text("SELECT project_id FROM project.task_runs WHERE id = :id"),
            {"id": run_id},
        )
    assert rows.all() == [(None,)]


@pytest.mark.asyncio
async def test_project_with_a_ui_bridge_config_is_deleted(
    session_factory: SessionFactory,
) -> None:
    project = await _add_project(session_factory, await _add_user(session_factory))
    config = UIBridgeStateConfig(project_id=project.id, name="config")
    async with session_factory() as db:
        db.add(config)
        await db.commit()

    await _delete_project(session_factory, project)

    assert not await _exists(session_factory, UIBridgeStateConfig, config.id)


@pytest.mark.asyncio
async def test_project_delete_keeps_its_automation_video(
    session_factory: SessionFactory,
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    tag = uuid.uuid4().hex
    video = AutomationVideo(
        session_id=tag,
        user_id=owner.id,
        project_id=project.id,
        s3_key=tag,
        file_size_bytes=1,
    )
    async with session_factory() as db:
        db.add(video)
        await db.commit()

    response = await _delete_over_http(
        session_factory, f"/api/v1/projects/{project.id}", owner
    )

    assert response.status_code == 200, response.text

    async with session_factory() as db:
        kept = await db.get(AutomationVideo, video.id)
    assert kept is not None
    assert kept.project_id is None


@pytest.mark.asyncio
async def test_finished_execution_run_is_deleted(
    session_factory: SessionFactory,
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    run = await _add_execution_run(session_factory, project)

    async with session_factory() as db:
        service = ExecutionRunService(
            ExecutionRunRepository(), ActionExecutionRepository()
        )
        assert await service.cancel_or_delete_run(db, run.id, owner.id)

    assert not await _exists(session_factory, ExecutionRun, run.id)


@pytest.mark.asyncio
async def test_user_delete_succeeds_and_detaches_task_runs(
    session_factory: SessionFactory,
) -> None:
    user = await _add_user(session_factory)
    run_id = await _add_task_run(session_factory, project=None, creator=user)

    async with session_factory() as db:
        assert await delete_user(db, user.id) is True

    assert not await _exists(session_factory, User, user.id)
    async with session_factory() as db:
        rows = await db.execute(
            text("SELECT created_by_user_id FROM project.task_runs WHERE id = :id"),
            {"id": run_id},
        )
    assert rows.all() == [(None,)]


# --- Through the endpoints ---------------------------------------------------


class _RecordingStorage:
    """Object storage that records the keys it was asked to delete."""

    def __init__(self) -> None:
        self.deleted: list[str] = []

    def delete_file(self, key: str) -> None:
        if key == "broken":
            raise RuntimeError("storage is down")
        self.deleted.append(key)


@pytest.fixture
def storage(monkeypatch: pytest.MonkeyPatch) -> _RecordingStorage:
    recording = _RecordingStorage()
    monkeypatch.setattr(projects_endpoint, "object_storage", recording)
    return recording


async def _delete_over_http(
    factory: SessionFactory, path: str, user: User
) -> httpx.Response:
    """``DELETE path`` on the real app, signed in as ``user``."""

    async def _db() -> AsyncIterator[AsyncSession]:
        async with factory() as db:
            yield db

    async def _current_user(db: AsyncSession = Depends(get_async_db)) -> User:
        current = await db.get(User, user.id)
        assert current is not None
        return current

    overrides = {
        get_async_db: _db,
        get_current_active_user_async: _current_user,
        get_current_superuser_async: _current_user,
    }
    with patch.dict(app.dependency_overrides, overrides):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            return await client.delete(path)


@pytest.mark.asyncio
async def test_project_endpoint_deletes_the_images_after_the_row(
    session_factory: SessionFactory, storage: _RecordingStorage
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner, ["a", "broken", "b"])

    response = await _delete_over_http(
        session_factory, f"/api/v1/projects/{project.id}", owner
    )

    assert response.status_code == 200, response.text
    assert not await _exists(session_factory, Project, project.id)
    # One failed image does not stop the next.
    assert storage.deleted == ["a", "b"]


@pytest.mark.asyncio
async def test_refused_project_delete_keeps_the_images_and_names_the_table(
    session_factory: SessionFactory, storage: _RecordingStorage
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner, ["a"])
    async with session_factory() as db:
        db.add(
            AIPromptTemplate(
                id=uuid.uuid4().hex,
                name="prompt",
                prompt="text",
                project_id=project.id,
                created_by=owner.id,
            )
        )
        await db.commit()

    response = await _delete_over_http(
        session_factory, f"/api/v1/projects/{project.id}", owner
    )

    assert response.status_code == 409
    assert "ai_prompt_templates" in response.text
    assert storage.deleted == []
    assert await _exists(session_factory, Project, project.id)


@pytest.mark.asyncio
async def test_user_endpoint_keeps_the_audit_row(
    session_factory: SessionFactory,
) -> None:
    admin = await _add_user(session_factory)
    target = await _add_user(session_factory)

    response = await _delete_over_http(
        session_factory, f"/api/v1/users/{target.id}", admin
    )

    assert response.status_code == 200, response.text
    assert not await _exists(session_factory, User, target.id)
    async with session_factory() as db:
        audit = await db.scalar(
            select(AuditLog).where(AuditLog.resource_id == str(target.id))
        )
    assert audit is not None
    assert audit.action == "delete_account"
    assert audit.user_id == admin.id
    assert audit.target_user_id is None


@pytest.mark.asyncio
async def test_refused_user_delete_changes_nothing_and_names_the_table(
    session_factory: SessionFactory,
) -> None:
    admin = await _add_user(session_factory)
    target = await _add_user(session_factory)
    async with session_factory() as db:
        db.add(
            Organization(
                name="personal", slug=uuid.uuid4().hex, owner_id=target.id, settings={}
            )
        )
        await db.commit()

    response = await _delete_over_http(
        session_factory, f"/api/v1/users/{target.id}", admin
    )

    assert response.status_code == 409
    assert "organizations" in response.text
    assert await _exists(session_factory, User, target.id)
    async with session_factory() as db:
        audit = await db.scalar(
            select(AuditLog.id).where(AuditLog.resource_id == str(target.id))
        )
    assert audit is None
