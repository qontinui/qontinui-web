"""Deleting a project, a user or an execution run works on the MIGRATED schema.

``db.delete()`` loads every related collection that has no ``passive_deletes``,
so one mapped table whose columns the database lacks makes the parent row
undeletable. The rest of the suite cannot see that: its database is built with
``Base.metadata.create_all``, which gives every model exactly the columns it
maps. These tests run the same deletes on a database built by the alembic
chain, which is the shape production has.

``migrated_url`` (conftest) builds that database through ``tests/_alembic_harness.py``.
The CI shard splitter reads that name to weigh this file as a migration test.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator, Iterator, Sequence
from datetime import UTC, datetime, timedelta
from unittest.mock import Mock, patch

import httpx
import pytest
from fastapi import Depends
from sqlalchemy import create_engine, inspect, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import Mapper, RelationshipProperty
from sqlalchemy.orm.interfaces import ONETOMANY

from app.api.deps import (
    get_async_db,
    get_current_active_user_async,
    get_current_superuser_async,
)
from app.api.v1.endpoints import users as users_endpoint
from app.crud import project as project_crud
from app.crud.user import delete_user
from app.crud.variable import delete_variable
from app.main import app
from app.models.ai_prompt import AIPromptTemplate
from app.models.audit_log import AuditLog
from app.models.automation_video import AutomationVideo
from app.models.collaboration import (
    ActionType,
    ActivityLog,
    ConflictLog,
    ProjectComment,
    ProjectLock,
)
from app.models.detected_issue import DetectedIssue
from app.models.edit_command import EditCommand
from app.models.execution_run import ExecutionRun, ExecutionRunStatus, ExecutionRunType
from app.models.notification import (
    Notification,
    NotificationPreferences,
    NotificationType,
)
from app.models.organization import Organization
from app.models.project import Project
from app.models.project_annotation_state import ProjectAnnotationState
from app.models.project_assets import ProjectImage, ProjectScreenshot
from app.models.project_version import ProjectVersion
from app.models.storage_usage import StorageUsage
from app.models.training_job import TrainingJob
from app.models.ui_bridge_state import UIBridgeStateConfig
from app.models.user import User
from app.models.workflow_variable import (
    VariableHistory,
    VariableScope,
    WorkflowVariable,
)
from app.repositories.action_execution import ActionExecutionRepository
from app.repositories.execution_run import ExecutionRunRepository
from app.services import project_file_references
from app.services.execution_run_service import ExecutionRunService
from app.services.storage_service import StorageService

SessionFactory = async_sessionmaker[AsyncSession]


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


def _key(project: Project, name: str) -> str:
    """A storage key in the shape the upload endpoints write."""
    return f"images/{project.owner_id}/{project.id}/{name}"


async def _add_project(
    factory: SessionFactory, owner: User, images: list[str] | None = None
) -> Project:
    project = Project(id=uuid.uuid4(), name="disposable", owner_id=owner.id)
    project.configuration = {
        "images": [{"s3_key": _key(project, name)} for name in images or []]
    }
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


async def _add(factory: SessionFactory, *rows: object) -> None:
    async with factory() as db:
        db.add_all(rows)
        await db.commit()


def _lock(
    project: Project,
    user: User,
    *,
    resource_id: str = "r",
    expires_in: timedelta = timedelta(minutes=5),
) -> ProjectLock:
    return ProjectLock(
        project_id=project.id,
        user_id=user.id,
        resource_type="project",
        resource_id=resource_id,
        expires_at=datetime.now(UTC) + expires_in,
    )


def _activity(project: Project, user: User) -> ActivityLog:
    return ActivityLog(
        project_id=project.id,
        user_id=user.id,
        action_type=ActionType.SHARED.value,
        resource_type="project",
        resource_id="r",
    )


def _comment(project: Project, author: User) -> ProjectComment:
    return ProjectComment(project_id=project.id, author_id=author.id, content="text")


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


@pytest.mark.asyncio
async def test_a_project_that_was_shared_locked_commented_and_trained_is_deleted(
    session_factory: SessionFactory,
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    rows = [
        _lock(project, owner),
        _activity(project, owner),
        _comment(project, owner),
        TrainingJob(project_id=project.id, user_id=owner.id),
        ProjectAnnotationState(project_id=project.id),
    ]
    await _add(session_factory, *rows)

    await _delete_project(session_factory, project)

    for row in rows:
        assert not await _exists(session_factory, type(row), row.id), type(row)


async def _add_workflow_variable(
    session_factory: SessionFactory, project: Project
) -> WorkflowVariable:
    variable = WorkflowVariable(
        id=uuid.uuid4().hex,
        project_id=project.id,
        name="v",
        scope=VariableScope.GLOBAL,
        history=[VariableHistory(old_value=1, new_value=2)],
    )
    await _add(session_factory, variable)
    return variable


@pytest.mark.asyncio
async def test_a_project_is_deleted_with_its_workflow_variables(
    session_factory: SessionFactory,
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    variable = await _add_workflow_variable(session_factory, project)

    await _delete_project(session_factory, project)

    for row in (variable, variable.history[0]):
        assert not await _exists(session_factory, type(row), row.id), type(row)


@pytest.mark.asyncio
async def test_a_workflow_variable_is_deleted_with_its_history(
    session_factory: SessionFactory,
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    variable = await _add_workflow_variable(session_factory, project)

    async with session_factory() as session:
        stored = await session.get_one(WorkflowVariable, variable.id)
        await delete_variable(session, stored)

    for row in (variable, variable.history[0]):
        assert not await _exists(session_factory, type(row), row.id), type(row)


@pytest.mark.asyncio
async def test_a_user_with_their_own_records_is_deleted(
    session_factory: SessionFactory,
) -> None:
    owner = await _add_user(session_factory)
    user = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    rows = [
        NotificationPreferences(user_id=user.id),
        Notification(
            user_id=user.id, type=NotificationType.SHARE, title="t", message="m"
        ),
        _lock(project, user),
        _activity(project, user),
        ConflictLog(
            resource_type="project",
            resource_id="r",
            local_version=1,
            remote_version=2,
            local_user_id=user.id,
            remote_user_id=owner.id,
        ),
    ]
    await _add(session_factory, *rows)

    async with session_factory() as db:
        assert await delete_user(db, user.id) is True

    for row in rows:
        assert not await _exists(session_factory, type(row), row.id), type(row)
    assert await _exists(session_factory, Project, project.id)


@pytest.mark.asyncio
async def test_a_deleted_user_leaves_the_history_of_other_projects(
    session_factory: SessionFactory,
) -> None:
    owner = await _add_user(session_factory)
    editor = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    version = ProjectVersion(
        project_id=project.id, version_number=1, snapshot={}, created_by=editor.id
    )
    command = EditCommand(
        project_id=project.id,
        user_id=editor.id,
        command_type="update",
        entity_type="project",
        entity_id=str(project.id),
        payload={},
        sequence_number=1,
    )
    await _add(session_factory, version, command)

    async with session_factory() as db:
        assert await delete_user(db, editor.id) is True

    async with session_factory() as db:
        kept_version = await db.get(ProjectVersion, version.id)
        kept_command = await db.get(EditCommand, command.id)
    assert kept_version is not None
    assert kept_version.created_by is None
    assert kept_command is not None
    assert kept_command.user_id is None


@pytest.mark.asyncio
async def test_a_detected_issue_outlives_its_project(
    session_factory: SessionFactory,
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    issue = DetectedIssue(
        session_id="s",
        project_id=project.id,
        user_id=owner.id,
        type="error",
        severity="low",
        title="t",
        source={},
        detected_at=datetime.now(UTC),
    )
    await _add(session_factory, issue)

    await _delete_project(session_factory, project)

    async with session_factory() as db:
        kept = await db.get(DetectedIssue, issue.id)
    assert kept is not None
    assert kept.project_id is None


@pytest.mark.asyncio
async def test_an_image_outlives_the_screenshot_it_was_cut_from(
    session_factory: SessionFactory,
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    file = {
        "project_id": project.id,
        "user_id": owner.id,
        "width": 1,
        "height": 1,
        "size_bytes": 1,
    }
    shot = ProjectScreenshot(
        id=uuid.uuid4(), name="shot", s3_key="shot", source="upload", **file
    )
    image = ProjectImage(
        name="image",
        s3_key="image",
        source="image_extraction",
        source_screenshot_id=shot.id,
        **file,
    )
    await _add(session_factory, shot)
    await _add(session_factory, image)

    async with session_factory() as db:
        await db.delete(await db.get_one(ProjectScreenshot, shot.id))
        await db.commit()

    async with session_factory() as db:
        kept = await db.get(ProjectImage, image.id)
    assert kept is not None
    assert kept.source_screenshot_id is None


# Relationships that stay ACTIVE although the database would cascade: what the
# user authored must refuse the delete, never disappear with them.
_AUTHORED = {"User.comments", "User.packages"}


def _foreign_key_columns(url: str, condition: str) -> set[tuple[str, str, str]]:
    """The (schema, table, column) of every foreign key matching ``condition``."""
    engine = create_engine(url)
    with engine.connect() as connection:
        rows = connection.execute(
            text(
                "SELECT n.nspname, c.relname, a.attname FROM pg_constraint k "
                "JOIN pg_class c ON c.oid = k.conrelid "
                "JOIN pg_namespace n ON n.oid = c.relnamespace "
                "JOIN pg_attribute a "
                "ON a.attrelid = c.oid AND a.attnum = ANY (k.conkey) "
                f"WHERE k.contype = 'f' AND {condition}"
            )
        ).all()
    engine.dispose()
    return {(schema, table, column) for schema, table, column in rows}


def _deleted_collections() -> Iterator[tuple[str, RelationshipProperty]]:
    """Every collection a project, user or execution run delete reaches."""
    pending: list[Mapper] = [inspect(m) for m in (Project, User, ExecutionRun)]
    seen: set[Mapper] = set()
    while pending:
        mapper = pending.pop()
        if mapper in seen:
            continue
        seen.add(mapper)
        for relation in mapper.relationships:
            if relation.direction is ONETOMANY:
                if relation.cascade.delete:
                    pending.append(relation.mapper)
                yield f"{mapper.class_.__name__}.{relation.key}", relation


def _child_columns(relation: RelationshipProperty) -> set[tuple[str, str, str]]:
    return {
        (column.table.schema, column.table.name, column.name)
        for _, column in relation.synchronize_pairs
    }


def test_no_delete_nulls_a_column_the_database_would_cascade(migrated_url: str) -> None:
    """A relationship without ``passive_deletes`` makes the ORM null the child's
    foreign key. When that column is NOT NULL the delete fails, even though the
    database's own ``ON DELETE CASCADE`` would have removed the row."""
    cascading = _foreign_key_columns(
        migrated_url, "k.confdeltype = 'c' AND a.attnotnull"
    )
    assert ("project", "project_locks", "project_id") in cascading

    offenders = {
        name
        for name, relation in _deleted_collections()
        if not relation.cascade.delete
        and not relation.passive_deletes
        and _child_columns(relation) & cascading
    }

    assert offenders == _AUTHORED


def test_no_delete_removes_a_row_the_database_would_keep(migrated_url: str) -> None:
    """The reverse: a delete cascade in the ORM removes rows that the database,
    with ``ON DELETE SET NULL``, is meant to keep."""
    detaching = _foreign_key_columns(migrated_url, "k.confdeltype = 'n'")
    assert ("project", "project_versions", "created_by") in detaching

    offenders = {
        name
        for name, relation in _deleted_collections()
        if relation.cascade.delete and _child_columns(relation) & detaching
    }

    assert offenders == set()


# --- Through the endpoints ---------------------------------------------------


class _RecordingStorage:
    """Object storage that records the file names it was asked to delete."""

    def __init__(self) -> None:
        self.deleted: list[str] = []

    def delete_file(self, key: str) -> bool:
        """As the real backends: a failed delete returns False."""
        name = key.rsplit("/", 1)[-1]
        if name == "denied":
            return False
        if name == "broken":
            raise RuntimeError("storage is down")
        self.deleted.append(name)
        return True


@pytest.fixture
def storage(monkeypatch: pytest.MonkeyPatch) -> _RecordingStorage:
    recording = _RecordingStorage()
    monkeypatch.setattr(project_file_references, "object_storage", recording)
    return recording


async def _request_over_http(
    factory: SessionFactory,
    method: str,
    path: str,
    user: User,
    body: dict[str, object] | None = None,
    *,
    raise_app_exceptions: bool = True,
) -> httpx.Response:
    """``method path`` on the real app, signed in as ``user``.

    With ``raise_app_exceptions=False`` an unhandled error is answered with the
    app's own 500, as a server does, instead of being raised into the test.
    """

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
            transport=httpx.ASGITransport(
                app=app, raise_app_exceptions=raise_app_exceptions
            ),
            base_url="http://test",
        ) as client:
            return await client.request(method, path, json=body)


async def _delete_over_http(
    factory: SessionFactory, path: str, user: User
) -> httpx.Response:
    """``DELETE path`` on the real app, signed in as ``user``."""
    return await _request_over_http(factory, "DELETE", path, user)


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
    assert sorted(storage.deleted) == ["a", "b"]


@pytest.mark.asyncio
async def test_a_project_delete_leaves_the_files_of_other_projects(
    session_factory: SessionFactory, storage: _RecordingStorage
) -> None:
    owner = await _add_user(session_factory)
    other = await _add_project(session_factory, await _add_user(session_factory))
    project = await _add_project(session_factory, owner)
    async with session_factory() as db:
        stored = await db.get(Project, project.id)
        assert stored is not None
        stored.configuration = {
            "images": [
                {"s3_key": _key(other, "theirs")},
                {"s3_key": _key(project, "mine")},
            ]
        }
        await db.commit()

    response = await _delete_over_http(
        session_factory, f"/api/v1/projects/{project.id}", owner
    )

    assert response.status_code == 200, response.text
    assert storage.deleted == ["mine"]


@pytest.mark.asyncio
async def test_no_upload_lands_between_the_key_read_and_the_delete(
    session_factory: SessionFactory,
    storage: _RecordingStorage,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An image row added there would go with the project and leave its file."""
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    read_files = project_file_references._files_of_projects
    refused: list[str] = []

    async def _read_then_upload(
        db: AsyncSession, project_ids: Sequence[uuid.UUID]
    ) -> project_file_references.StoredFiles:
        files = await read_files(db, project_ids)
        async with session_factory() as other:
            await other.execute(text("SET LOCAL lock_timeout = '200ms'"))
            other.add(
                ProjectImage(
                    project_id=project.id,
                    user_id=owner.id,
                    name="late",
                    s3_key=_key(project, "late"),
                    width=1,
                    height=1,
                    size_bytes=1,
                    source="uploaded",
                )
            )
            try:
                await other.commit()
            except DBAPIError as e:
                refused.append(str(e.orig))
        return files

    monkeypatch.setattr(
        project_file_references, "_files_of_projects", _read_then_upload
    )

    response = await _delete_over_http(
        session_factory, f"/api/v1/projects/{project.id}", owner
    )

    assert response.status_code == 200, response.text
    assert len(refused) == 1
    assert "lock timeout" in refused[0]


@pytest.mark.asyncio
async def test_a_failed_storage_record_does_not_block_the_next_image(
    session_factory: SessionFactory,
    storage: _RecordingStorage,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner, ["bad-sql", "denied", "b"])
    # No project_id: the project's own delete would cascade to them otherwise.
    records = {
        key: StorageUsage(
            user_id=owner.id,
            file_type="image",
            file_size=1,
            file_path=_key(project, key),
        )
        for key in ("denied", "b")
    }
    await _add(session_factory, *records.values())
    real_delete = StorageService.delete_file_record

    async def _delete_record(db: AsyncSession, key: str, user_id: uuid.UUID) -> bool:
        if key.endswith("/bad-sql"):
            await db.execute(text("SELECT * FROM no_such_table"))
        return await real_delete(db, key, user_id)

    monkeypatch.setattr(
        StorageService, "delete_file_record", staticmethod(_delete_record)
    )

    response = await _delete_over_http(
        session_factory, f"/api/v1/projects/{project.id}", owner
    )

    assert response.status_code == 200, response.text
    assert sorted(storage.deleted) == ["b", "bad-sql"]
    assert not await _exists(session_factory, StorageUsage, records["b"].id)
    # The file is still there, so its record stays.
    assert await _exists(session_factory, StorageUsage, records["denied"].id)


@pytest.mark.asyncio
@pytest.mark.parametrize("images", [None, "text", ["text", {}, {"s3_key": 7}, "good"]])
async def test_malformed_images_do_not_fail_a_committed_delete(
    session_factory: SessionFactory, storage: _RecordingStorage, images: object
) -> None:
    owner = await _add_user(session_factory)
    project = Project(id=uuid.uuid4(), name="disposable", owner_id=owner.id)
    if isinstance(images, list):
        images = [*images[:-1], {"s3_key": _key(project, "a")}]
    project.configuration = {"images": images}
    await _add(session_factory, project)

    response = await _delete_over_http(
        session_factory, f"/api/v1/projects/{project.id}", owner
    )

    assert response.status_code == 200, response.text
    assert storage.deleted == (["a"] if isinstance(images, list) else [])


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
    refusal = response.json()["refusal"]
    assert refusal["discriminator"] == "delete_blocked_by_dependents"
    assert refusal["next_action"]["kind"] == "fix_request"
    assert storage.deleted == []
    assert await _exists(session_factory, Project, project.id)


def _project_lock(
    project: Project, holder: User, *, expires_in: timedelta = timedelta(minutes=5)
) -> ProjectLock:
    """The lock the project routes look up: the one on the project itself."""
    return _lock(project, holder, resource_id=str(project.id), expires_in=expires_in)


@pytest.mark.asyncio
async def test_project_locked_by_another_user_is_not_deleted(
    session_factory: SessionFactory, storage: _RecordingStorage
) -> None:
    owner = await _add_user(session_factory)
    holder = await _add_user(session_factory)
    project = await _add_project(session_factory, owner, ["a"])
    await _add(session_factory, _project_lock(project, holder))

    response = await _delete_over_http(
        session_factory, f"/api/v1/projects/{project.id}", owner
    )

    assert response.status_code == 423, response.text
    body = response.json()
    assert body["error"] == "RESOURCE_LOCKED"
    assert body["message"] == "Project is currently locked by another user"
    assert body["lock_info"]["locked_by_id"] == str(holder.id)
    assert await _exists(session_factory, Project, project.id)
    assert storage.deleted == []


@pytest.mark.asyncio
async def test_a_locked_project_refuses_update_and_delete_alike(
    session_factory: SessionFactory, storage: _RecordingStorage
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    await _add(
        session_factory, _project_lock(project, await _add_user(session_factory))
    )
    path = f"/api/v1/projects/{project.id}"

    update = await _request_over_http(
        session_factory, "PUT", path, owner, {"name": "renamed"}
    )
    delete = await _delete_over_http(session_factory, path, owner)

    assert (update.status_code, delete.status_code) == (423, 423), delete.text
    update_body, delete_body = update.json(), delete.json()
    for body in (update_body, delete_body):
        del body["timestamp"]
    assert delete_body == update_body


@pytest.mark.asyncio
async def test_a_users_own_lock_does_not_hide_another_users(
    session_factory: SessionFactory, storage: _RecordingStorage
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    holder = await _add_user(session_factory)
    # Two commits, so the owner's own lock is the first row stored.
    await _add(session_factory, _project_lock(project, owner))
    await _add(session_factory, _project_lock(project, holder))

    response = await _delete_over_http(
        session_factory, f"/api/v1/projects/{project.id}", owner
    )

    assert response.status_code == 423, response.text
    assert response.json()["lock_info"]["locked_by_id"] == str(holder.id)
    assert await _exists(session_factory, Project, project.id)


@pytest.mark.asyncio
async def test_an_expired_lock_does_not_hide_a_live_one(
    session_factory: SessionFactory, storage: _RecordingStorage
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    gone, holder = [await _add_user(session_factory) for _ in range(2)]
    await _add(
        session_factory,
        _project_lock(project, gone, expires_in=timedelta(minutes=-1)),
        _project_lock(project, holder),
    )

    response = await _delete_over_http(
        session_factory, f"/api/v1/projects/{project.id}", owner
    )

    assert response.status_code == 423, response.text
    assert response.json()["lock_info"]["locked_by_id"] == str(holder.id)
    assert await _exists(session_factory, Project, project.id)


@pytest.mark.asyncio
async def test_expired_locks_do_not_block_a_project_delete(
    session_factory: SessionFactory, storage: _RecordingStorage
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    holders = [await _add_user(session_factory) for _ in range(2)]
    await _add(
        session_factory,
        *(
            _project_lock(project, holder, expires_in=timedelta(minutes=-1))
            for holder in holders
        ),
    )

    response = await _delete_over_http(
        session_factory, f"/api/v1/projects/{project.id}", owner
    )

    assert response.status_code == 200, response.text
    assert not await _exists(session_factory, Project, project.id)


@pytest.mark.asyncio
async def test_a_users_own_lock_does_not_block_their_project_delete(
    session_factory: SessionFactory, storage: _RecordingStorage
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    await _add(session_factory, _project_lock(project, owner))

    response = await _delete_over_http(
        session_factory, f"/api/v1/projects/{project.id}", owner
    )

    assert response.status_code == 200, response.text
    assert not await _exists(session_factory, Project, project.id)


@pytest.mark.asyncio
async def test_a_user_without_access_is_not_told_about_a_lock(
    session_factory: SessionFactory, storage: _RecordingStorage
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    await _add(session_factory, _project_lock(project, owner))

    response = await _delete_over_http(
        session_factory,
        f"/api/v1/projects/{project.id}",
        await _add_user(session_factory),
    )

    assert response.status_code == 404, response.text
    assert "lock_info" not in response.json()
    assert await _exists(session_factory, Project, project.id)


@pytest.fixture
def failing_lock_check(monkeypatch: pytest.MonkeyPatch) -> None:
    """The lock row is read, then judging it raises."""
    monkeypatch.setattr(
        ProjectLock, "is_expired", Mock(side_effect=RuntimeError("lock check failed"))
    )


@pytest.mark.asyncio
@pytest.mark.usefixtures("failing_lock_check")
async def test_a_failed_lock_check_deletes_nothing(
    session_factory: SessionFactory, storage: _RecordingStorage
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner, ["a"])
    holder = await _add_user(session_factory)
    await _add(session_factory, _project_lock(project, holder))

    response = await _request_over_http(
        session_factory,
        "DELETE",
        f"/api/v1/projects/{project.id}",
        owner,
        raise_app_exceptions=False,
    )

    assert response.status_code == 500, response.text
    assert await _exists(session_factory, Project, project.id)
    assert storage.deleted == []


@pytest.mark.asyncio
@pytest.mark.usefixtures("failing_lock_check")
async def test_a_failed_lock_check_updates_nothing(
    session_factory: SessionFactory,
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    holder = await _add_user(session_factory)
    await _add(session_factory, _project_lock(project, holder))

    response = await _request_over_http(
        session_factory,
        "PUT",
        f"/api/v1/projects/{project.id}",
        owner,
        {"name": "renamed"},
    )

    assert response.status_code == 500, response.text
    assert "lock check failed" not in response.text
    async with session_factory() as db:
        name = await db.scalar(select(Project.name).where(Project.id == project.id))
    assert name == project.name


@pytest.mark.parametrize(
    ("path", "method", "refusals"),
    [
        ("/api/v1/projects/{project_id}", "delete", {"409", "423"}),
        ("/api/v1/projects/{project_id}", "put", {"409", "423"}),
        ("/api/v1/users/{user_id}", "delete", {"409"}),
    ],
    ids=["project-delete", "project-update", "user-delete"],
)
def test_a_route_declares_the_refusals_it_answers(
    path: str, method: str, refusals: set[str]
) -> None:
    operation = app.openapi()["paths"][path][method]

    assert refusals <= set(operation["responses"])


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


@pytest.mark.asyncio
async def test_an_admin_deleting_themself_leaves_an_audit_row(
    session_factory: SessionFactory,
) -> None:
    admin = await _add_user(session_factory)

    response = await _delete_over_http(
        session_factory, f"/api/v1/users/{admin.id}", admin
    )

    assert response.status_code == 200, response.text
    assert not await _exists(session_factory, User, admin.id)
    async with session_factory() as db:
        audit = await db.scalar(
            select(AuditLog).where(AuditLog.resource_id == str(admin.id))
        )
    assert audit is not None
    assert audit.action == "delete_account"
    assert audit.user_id is None


@pytest.mark.asyncio
async def test_a_user_whose_comments_are_in_another_project_is_refused(
    session_factory: SessionFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    logger = Mock()
    monkeypatch.setattr(users_endpoint, "logger", logger)
    owner = await _add_user(session_factory)
    author = await _add_user(session_factory)
    comment = _comment(await _add_project(session_factory, owner), author)
    await _add(session_factory, comment)

    response = await _delete_over_http(
        session_factory, f"/api/v1/users/{author.id}", owner
    )

    assert response.status_code == 409
    assert "project_comments" in response.text
    assert await _exists(session_factory, User, author.id)
    assert await _exists(session_factory, ProjectComment, comment.id)
    # The log names what blocked the delete, never the comment itself.
    logger.warning.assert_called_once_with(
        "user_delete_blocked",
        user_id=str(author.id),
        table_name="project_comments",
        column_name="author_id",
        constraint_name=None,
        sqlstate="23502",
    )


@pytest.mark.asyncio
async def test_only_the_audited_route_deletes_a_user(
    session_factory: SessionFactory,
) -> None:
    """fastapi-users ships a second delete with no audit row and no 409."""
    admin = await _add_user(session_factory)
    target = await _add_user(session_factory)

    response = await _delete_over_http(
        session_factory, f"/api/v1/auth/users/{target.id}", admin
    )

    assert response.status_code == 405
    assert await _exists(session_factory, User, target.id)
