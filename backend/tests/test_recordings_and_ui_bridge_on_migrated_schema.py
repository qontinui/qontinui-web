"""Recordings and UI Bridge configs work on the MIGRATED schema.

Their models named ``project.recordings``, ``ui_bridge_states`` and
``ui_bridge_transitions``, which are the runner's tables and have other columns.
Every query on them failed, and the tests did not see it because their
tables came from ``Base.metadata.create_all``.
"""

from __future__ import annotations

import json
import threading
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock, Mock

import httpx
import pytest
import pytest_asyncio
from fastapi import HTTPException
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.api.deps import current_active_user, get_async_db
from app.api.v1.endpoints import projects, recording_pipeline
from app.crud.user import delete_user
from app.db.base import Base
from app.main import app
from app.models.discovered_state import DiscoveredState
from app.models.organization import ProjectAccessControl
from app.models.project import Project
from app.models.recording import (
    DiscoveredTransition,
    ProcessingLog,
    ProcessingPhase,
    Recording,
    RecordingContext,
    RecordingFrame,
    RecordingInteraction,
    RecordingStatus,
)
from app.models.ui_bridge_state import UIBridgeState, UIBridgeStateDomainKnowledge
from app.models.ui_bridge_transition import UIBridgeTransition
from app.models.user import User
from app.repositories.recording import recording_repository
from app.services.object_storage import S3Backend
from app.services.recording import storage_manager
from app.services.recording_pipeline_subscriber import _apply_merge_to_pg

SessionFactory = async_sessionmaker[AsyncSession]

_UPLOAD = {
    "metadata": {
        "recordingId": "r",
        "version": "1.0",
        "recordingStartTime": "2026-12-24T10:00:00Z",
        "recordingEndTime": "2026-12-24T10:00:05Z",
        "duration": 5000,
        "frameRate": 1.0,
        "totalFrames": 5,
        "recorder": {"name": "test", "platform": "web"},
        "system": {"screenResolution": {"width": 800, "height": 600}},
        "targetApplication": {"name": "app", "type": "web"},
    },
    "interactions": [
        {"timestamp": "2026-12-24T10:00:01Z", "relativeTime": 1000, "type": "click"}
    ],
}


async def _add_user(session_factory: SessionFactory) -> User:
    tag = uuid.uuid4().hex[:12]
    row = User(
        email=f"{tag}@example.com", username=tag, is_active=True, is_superuser=False
    )
    async with session_factory() as db:
        db.add(row)
        await db.commit()
    return row


@pytest_asyncio.fixture
async def user(session_factory: SessionFactory) -> User:
    return await _add_user(session_factory)


@pytest_asyncio.fixture
async def client(
    session_factory: SessionFactory, user: User, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[httpx.AsyncClient]:
    """The API on the migrated database, signed in as ``user``."""

    async def _db() -> AsyncIterator[AsyncSession]:
        async with session_factory() as db:
            yield db

    monkeypatch.setitem(app.dependency_overrides, get_async_db, _db)
    monkeypatch.setitem(app.dependency_overrides, current_active_user, lambda: user)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as api:
        yield api


@pytest_asyncio.fixture
async def project(session_factory: SessionFactory, user: User) -> uuid.UUID:
    row = Project(name="p", owner_id=user.id, configuration={})
    async with session_factory() as db:
        db.add(row)
        await db.commit()
    return row.id


async def _count(
    session_factory: SessionFactory, model: type[Base], column: Any, value: uuid.UUID
) -> int:
    async with session_factory() as db:
        query = select(func.count()).select_from(model).where(column == value)
        return (await db.execute(query)).scalar_one()


async def _upload(client: httpx.AsyncClient, project: uuid.UUID) -> uuid.UUID:
    response = await client.post(
        "/api/v1/recordings/upload",
        data={"project_id": str(project)},
        files={"file": ("recording.json", json.dumps(_UPLOAD))},
    )
    assert response.status_code == 200, response.text
    return uuid.UUID(response.json()["recording_id"])


@pytest.mark.asyncio
async def test_an_uploaded_recording_is_listed_and_read(
    client: httpx.AsyncClient, project: uuid.UUID
) -> None:
    recording = await _upload(client, project)

    listed = await client.get(
        "/api/v1/recordings", params={"project_id": str(project), "status": "uploaded"}
    )
    read = await client.get(f"/api/v1/recordings/{recording}")

    assert listed.status_code == 200, listed.text
    assert [r["id"] for r in listed.json()["recordings"]] == [str(recording)]
    assert read.status_code == 200, read.text
    assert read.json()["project_id"] == str(project)


@pytest.mark.asyncio
async def test_another_users_recordings_are_hidden(
    client: httpx.AsyncClient,
    session_factory: SessionFactory,
    project: uuid.UUID,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    recording = await _upload(client, project)
    url = f"/api/v1/recordings/{recording}"
    of_project = {"project_id": str(project)}
    mine = (await client.get("/api/v1/recordings")).json()
    assert [r["id"] for r in mine["recordings"]] == [str(recording)]

    stranger = await _add_user(session_factory)
    monkeypatch.setitem(app.dependency_overrides, current_active_user, lambda: stranger)
    listed = await client.get("/api/v1/recordings")
    refused = [
        await client.get("/api/v1/recordings", params=of_project),
        await client.get(url),
        await client.get(f"{url}/status"),
        await client.get(f"{url}/frames"),
        await client.get(f"{url}/state-structure"),
        await client.delete(url),
        await client.post(
            "/api/v1/recordings/upload",
            data=of_project,
            files={"file": ("recording.json", json.dumps(_UPLOAD))},
        ),
    ]

    assert listed.status_code == 200, listed.text
    assert (listed.json()["recordings"], listed.json()["total"]) == ([], 0)
    assert [r.status_code for r in refused] == [404] * len(refused)
    assert await _count(session_factory, Recording, Recording.project_id, project) == 1


@pytest.mark.asyncio
async def test_a_superuser_gets_404_for_a_project_that_does_not_exist(
    client: httpx.AsyncClient,
    session_factory: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    admin = await _add_user(session_factory)
    async with session_factory() as db:
        await db.execute(
            update(User).where(User.id == admin.id).values(is_superuser=True)
        )
        await db.commit()
    monkeypatch.setitem(app.dependency_overrides, current_active_user, lambda: admin)
    missing = {"project_id": str(uuid.uuid4())}

    listed = await client.get("/api/v1/recordings", params=missing)
    uploaded = await client.post(
        "/api/v1/recordings/upload",
        data=missing,
        files={"file": ("recording.json", json.dumps(_UPLOAD))},
    )

    assert (listed.status_code, uploaded.status_code) == (404, 404)


@pytest.mark.asyncio
async def test_the_pipeline_runs_only_on_the_callers_own_projects(
    client: httpx.AsyncClient,
    session_factory: SessionFactory,
    project: uuid.UUID,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def _no_runner(**_: object) -> None:
        raise HTTPException(status_code=503, detail="past the ownership check")

    monkeypatch.setattr(recording_pipeline, "_resolve_runner", _no_runner)
    config = await client.post(
        f"/api/v1/projects/{project}/ui-bridge-configs", json={"name": "c"}
    )
    into_project = {
        "export_data": {},
        "project_id": str(project),
        "config_name": "c",
    }
    requests = {
        "process": into_project,
        "process-with-playbook": into_project,
        "merge": {"export_data": {}, "config_id": config.json()["id"]},
    }

    async def _statuses() -> list[int]:
        return [
            (
                await client.post(f"/api/v1/recording-pipeline/{route}", json=body)
            ).status_code
            for route, body in requests.items()
        ]

    async def _past_sessions() -> int:
        past = f"/api/v1/recording-pipeline/experiences?project_id={project}"
        return (await client.get(past)).status_code

    assert await _statuses() == [503, 503, 503]
    assert await _past_sessions() == 200
    stranger = await _add_user(session_factory)
    monkeypatch.setitem(app.dependency_overrides, current_active_user, lambda: stranger)
    assert await _statuses() == [404, 404, 404]
    assert await _past_sessions() == 404
    monkeypatch.delitem(app.dependency_overrides, current_active_user)
    assert await _past_sessions() == 401


@pytest.mark.asyncio
async def test_a_viewer_reads_a_recording_and_cannot_change_it(
    client: httpx.AsyncClient,
    session_factory: SessionFactory,
    project: uuid.UUID,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    recording = await _upload(client, project)
    url = f"/api/v1/recordings/{recording}"
    viewer = await _add_user(session_factory)
    async with session_factory() as db:
        db.add(
            ProjectAccessControl(
                project_id=project, user_id=viewer.id, permission_level="view"
            )
        )
        await db.commit()
    monkeypatch.setitem(app.dependency_overrides, current_active_user, lambda: viewer)

    listed = await client.get("/api/v1/recordings")
    read = await client.get(url)
    upload = await client.post(
        "/api/v1/recordings/upload",
        data={"project_id": str(project)},
        files={"file": ("recording.json", json.dumps(_UPLOAD))},
    )
    delete = await client.delete(url)

    assert [r["id"] for r in listed.json()["recordings"]] == [str(recording)]
    assert read.status_code == 200, read.text
    assert (upload.status_code, delete.status_code) == (404, 404)


@pytest.mark.asyncio
async def test_a_recording_outlives_the_collaborator_who_uploaded_it(
    client: httpx.AsyncClient,
    session_factory: SessionFactory,
    project: uuid.UUID,
) -> None:
    author = await _add_user(session_factory)
    recording = await _upload(client, project)
    async with session_factory() as db:
        await db.execute(
            update(Recording)
            .where(Recording.id == recording)
            .values(created_by_id=author.id)
        )
        await db.commit()
        assert await delete_user(db, author.id)

    read = await client.get(f"/api/v1/recordings/{recording}")

    assert read.status_code == 200, read.text
    assert read.json()["created_by_id"] is None


@pytest.mark.asyncio
async def test_ids_are_accepted_in_any_uuid_spelling_and_refused_otherwise(
    client: httpx.AsyncClient, session_factory: SessionFactory, project: uuid.UUID
) -> None:
    uploaded = await client.post(
        "/api/v1/recordings/upload",
        data={"project_id": project.hex.upper()},
        files={"file": ("recording.json", json.dumps(_UPLOAD))},
    )
    malformed = await client.get("/api/v1/recordings/not-a-uuid")
    braced = f"{{{uploaded.json()['recording_id']}}}"
    frames = await client.get(f"/api/v1/recordings/{braced}/frames")

    assert uploaded.status_code == 200, uploaded.text
    assert malformed.status_code == 404, malformed.text
    assert frames.status_code == 200, frames.text
    async with session_factory() as db:
        prefix = (
            await db.execute(
                select(Recording.s3_prefix).where(Recording.project_id == project)
            )
        ).scalar_one()
    # Where deleting the project looks for the files.
    assert prefix.startswith(f"recordings/{project}/")


def _fake_bucket(monkeypatch: pytest.MonkeyPatch) -> Mock:
    """Object storage whose bucket lists two pages of one file, then an empty one.

    ``listed_by`` is the thread that listed it.
    """
    client = Mock()

    def paginate(**_: str) -> list[dict[str, Any]]:
        client.listed_by = threading.current_thread()
        return [{"Contents": [{"Key": "one"}]}, {"Contents": [{"Key": "two"}]}, {}]

    client.get_paginator.return_value.paginate.side_effect = paginate
    client.delete_objects.return_value = {}
    backend = Mock(spec=S3Backend, bucket_name="b", client=client)
    monkeypatch.setattr(storage_manager, "object_storage", Mock(backend=backend))
    return client


@pytest.mark.asyncio
async def test_deleting_a_recording_deletes_its_files(
    client: httpx.AsyncClient, project: uuid.UUID, monkeypatch: pytest.MonkeyPatch
) -> None:
    recording = await _upload(client, project)
    bucket = _fake_bucket(monkeypatch)

    deleted = await client.delete(f"/api/v1/recordings/{recording}")

    assert deleted.status_code == 200, deleted.text
    bucket.get_paginator.return_value.paginate.assert_called_once_with(
        Bucket="b", Prefix=f"recordings/{project}/{recording}/"
    )
    # The storage client blocks, so it must not run on the event loop's thread.
    assert bucket.listed_by is not threading.current_thread()


@pytest.mark.asyncio
async def test_a_recording_that_cannot_be_deleted_keeps_its_files(
    client: httpx.AsyncClient, project: uuid.UUID, monkeypatch: pytest.MonkeyPatch
) -> None:
    recording = await _upload(client, project)
    bucket = _fake_bucket(monkeypatch)
    refuse = AsyncMock(side_effect=RuntimeError("row not deleted"))
    monkeypatch.setattr(recording_repository, "delete_recording", refuse)

    with pytest.raises(RuntimeError, match="row not deleted"):
        await client.delete(f"/api/v1/recordings/{recording}")

    bucket.delete_objects.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("route", "name", "value"),
    [
        ("recordings", "limit", 0),
        ("recordings", "limit", 1001),
        ("recordings", "skip", -1),
        (f"recordings/{uuid.UUID(int=0)}/frames", "limit", 0),
        (f"recordings/{uuid.UUID(int=0)}/frames", "limit", 1001),
        (f"recordings/{uuid.UUID(int=0)}/frames", "skip", -1),
        ("recording-pipeline/experiences", "limit", 0),
        ("recording-pipeline/experiences", "limit", 101),
    ],
)
async def test_a_page_out_of_bounds_is_refused(
    client: httpx.AsyncClient, project: uuid.UUID, route: str, name: str, value: int
) -> None:
    response = await client.get(
        f"/api/v1/{route}", params={"project_id": str(project), name: value}
    )

    assert response.status_code == 422, response.text
    assert [e["field"] for e in response.json()["details"]] == [f"query.{name}"]


@pytest.mark.parametrize(
    "outcome",
    [
        [{"Errors": [{"Key": "one", "Code": "AccessDenied"}]}, {}],
        [{}, OSError("connection lost")],
    ],
)
def test_a_failed_file_delete_is_not_counted(
    monkeypatch: pytest.MonkeyPatch, outcome: list[Any]
) -> None:
    _fake_bucket(monkeypatch).delete_objects.side_effect = outcome

    assert storage_manager.RecordingStorageManager.delete_recording_files("p") == 1


@pytest.mark.asyncio
async def test_deleting_a_project_deletes_its_recordings_and_their_files(
    client: httpx.AsyncClient,
    session_factory: SessionFactory,
    project: uuid.UUID,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _upload(client, project)
    bucket = _fake_bucket(monkeypatch)

    deleted = await client.delete(f"/api/v1/projects/{project}")

    assert deleted.status_code == 200, deleted.text
    bucket.get_paginator.return_value.paginate.assert_called_once_with(
        Bucket="b", Prefix=f"recordings/{project}/"
    )
    assert bucket.listed_by is not threading.current_thread()
    assert [
        c.kwargs["Delete"]["Objects"] for c in bucket.delete_objects.call_args_list
    ] == [
        [{"Key": "one"}],
        [{"Key": "two"}],
    ]
    assert not await _count(session_factory, Recording, Recording.project_id, project)


@pytest.mark.asyncio
async def test_a_project_that_cannot_be_deleted_keeps_its_recordings_files(
    client: httpx.AsyncClient, project: uuid.UUID, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _upload(client, project)
    bucket = _fake_bucket(monkeypatch)
    monkeypatch.setattr(projects, "delete_project", AsyncMock(return_value=False))

    refused = await client.delete(f"/api/v1/projects/{project}")

    assert refused.status_code == 500, refused.text
    bucket.delete_objects.assert_not_called()


@pytest.mark.asyncio
async def test_a_processed_recording_is_deleted_with_everything_found_in_it(
    client: httpx.AsyncClient,
    session_factory: SessionFactory,
    project: uuid.UUID,
) -> None:
    recording = await _upload(client, project)
    async with session_factory() as db:
        click = (
            await db.execute(
                select(RecordingInteraction).where(
                    RecordingInteraction.recording_id == recording
                )
            )
        ).scalar_one()
        state = DiscoveredState(
            source_type="recording", recording_id=recording, name="s"
        )
        db.add(state)
        db.add(
            ProcessingLog(
                recording_id=recording,
                phase=ProcessingPhase.COMPLETED,
                level="info",
                message="done",
            )
        )
        await db.flush()
        moment = datetime(2026, 12, 24, 10, tzinfo=UTC)
        db.add(
            RecordingFrame(
                recording_id=recording,
                frame_number=1,
                timestamp=moment,
                relative_time_ms=0,
                s3_key="k",
                width=1,
                height=1,
                state_id=state.id,
            )
        )
        db.add(
            RecordingContext(
                recording_id=recording,
                timestamp=moment,
                relative_time_ms=0,
                event_type="focus",
            )
        )
        # The click and the transition it triggers reference each other.
        transition = DiscoveredTransition(
            recording_id=recording,
            from_state_id=state.id,
            trigger_interaction_id=click.id,
        )
        db.add(transition)
        await db.flush()
        click.transition_id = transition.id
        click.target_state_id = state.id
        row = await db.get_one(Recording, recording)
        row.status = RecordingStatus.COMPLETED
        await db.commit()

    found = await client.get(f"/api/v1/recordings/{{{recording}}}/state-structure")
    deleted = await client.delete(f"/api/v1/recordings/{recording}")

    assert found.status_code == 200, found.text
    assert [s["name"] for s in found.json()["states"]] == ["s"]
    assert len(found.json()["transitions"]) == 1
    assert deleted.status_code == 200, deleted.text
    for model in (
        RecordingFrame,
        RecordingContext,
        RecordingInteraction,
        DiscoveredState,
        DiscoveredTransition,
        ProcessingLog,
    ):
        left = await _count(session_factory, model, model.recording_id, recording)
        assert left == 0, model.__tablename__


@pytest.mark.asyncio
async def test_a_config_keeps_its_states_transitions_and_knowledge(
    client: httpx.AsyncClient,
    session_factory: SessionFactory,
    project: uuid.UUID,
) -> None:
    configs = f"/api/v1/projects/{project}/ui-bridge-configs"
    created = await client.post(configs, json={"name": "c"})
    assert created.status_code == 201, created.text
    config = uuid.UUID(created.json()["id"])
    async with session_factory() as db:
        await _apply_merge_to_pg(
            db,
            config_id=config,
            result_payload={
                "states": [{"id": "home", "element_ids": ["nav"]}],
                "transitions": [{"id": "open", "from_states": ["home"]}],
            },
        )
        await db.commit()

    states = await client.get(f"{configs}/{config}/states")
    assert states.status_code == 200, states.text
    [state] = states.json()["items"]
    assert (state["state_id"], state["element_ids"]) == ("home", ["nav"])

    transitions = await client.get(f"{configs}/{config}/transitions")
    assert transitions.status_code == 200, transitions.text
    assert [t["from_states"] for t in transitions.json()["items"]] == [["home"]]

    knowledge = await client.post(
        f"/api/v1/projects/{project}/domain-knowledge",
        json={"title": "t", "content": "c"},
    )
    assert knowledge.status_code == 201, knowledge.text
    linked = await client.post(
        f"{configs}/{config}/states/{state['id']}/knowledge",
        json={"knowledge_id": knowledge.json()["id"]},
    )
    assert linked.status_code in (200, 201), linked.text

    deleted = await client.delete(f"{configs}/{config}")
    assert deleted.status_code in (200, 204), deleted.text
    state_id = uuid.UUID(state["id"])
    links = UIBridgeStateDomainKnowledge
    assert not await _count(session_factory, links, links.state_id, state_id)
    for model in (UIBridgeState, UIBridgeTransition):
        assert not await _count(session_factory, model, model.config_id, config)


@pytest.mark.asyncio
async def test_ids_have_no_length_limit_of_their_own(
    client: httpx.AsyncClient,
    session_factory: SessionFactory,
    project: uuid.UUID,
) -> None:
    configs = f"/api/v1/projects/{project}/ui-bridge-configs"
    created = await client.post(configs, json={"name": "c"})
    assert created.status_code == 201, created.text
    config = created.json()["id"]
    async with session_factory() as db:
        await _apply_merge_to_pg(
            db,
            config_id=uuid.UUID(config),
            result_payload={"states": [{"id": "s" * 300, "name": "s"}]},
        )
        await db.commit()

    # The id is the name in lower case, where "İ" has two characters.
    transition = await client.post(
        f"{configs}/{config}/transitions", json={"name": "İ" * 255}
    )
    assert transition.status_code == 201, transition.text
