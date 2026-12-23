"""Deleting an execution run works on the MIGRATED schema.

``db.delete()`` loads every related collection that has no ``passive_deletes``,
so one mapped table whose columns the database lacks makes the parent row
undeletable. The rest of the suite cannot see that: its database is built with
``Base.metadata.create_all``, which gives every model exactly the columns it
maps. This test runs the delete on a database built by the alembic chain, which
is the shape production has.
"""

from __future__ import annotations

import os
import uuid
from collections.abc import AsyncIterator, Iterator

import pytest
import pytest_asyncio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.models.execution_run import ExecutionRun, ExecutionRunStatus, ExecutionRunType
from app.models.project import Project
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


async def _add_user(factory: SessionFactory) -> User:
    tag = uuid.uuid4().hex[:12]
    user = User(email=f"{tag}@example.com", username=tag)
    async with factory() as db:
        db.add(user)
        await db.commit()
    return user


async def _add_project(factory: SessionFactory, owner: User) -> Project:
    project = Project(name="disposable", owner_id=owner.id, configuration={})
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


async def _exists(factory: SessionFactory, model: type, row_id: object) -> bool:
    async with factory() as db:
        found = await db.scalar(select(model.id).where(model.id == row_id))
    return found is not None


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
