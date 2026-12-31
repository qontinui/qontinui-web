"""The sync lock: one holder per project, and an expired holder does not block.

Each request has its own connection, so the unique index is what decides.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from fastapi import HTTPException
from sqlalchemy import delete, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession, async_object_session

from app.api.v1.endpoints import extraction
from app.models.extraction import ExtractionSession
from app.models.project import Project
from app.models.sync_lock import SyncLock
from app.services import sync_lock_service
from app.services.sync_broadcast import sync_broadcast
from tests._project_api import ProjectApi, project_api


@pytest_asyncio.fixture
async def api(test_engine: Any) -> AsyncIterator[ProjectApi]:
    async with project_api(test_engine) as running:
        yield running


@pytest.fixture
def events(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    """What the project's open editors are sent."""
    sent: list[dict[str, Any]] = []

    def record(_project_id: Any, event: dict[str, Any]) -> None:
        sent.append(event)

    monkeypatch.setattr(sync_broadcast, "broadcast", record)
    return sent


async def _acquire(api: ProjectApi, operation: str = "bulk_update") -> httpx.Response:
    return await api.http.post(
        f"/projects/{api.project_id}/sync-lock", json={"operation": operation}
    )


async def _release(api: ProjectApi, lock_id: str, **body: Any) -> httpx.Response:
    return await api.http.post(
        f"/projects/{api.project_id}/sync-lock/{lock_id}/release", json=body
    )


async def _locks(api: ProjectApi) -> list[SyncLock]:
    async with api.sessions() as db:
        rows = await db.execute(
            select(SyncLock)
            .where(SyncLock.project_id == api.project_id)
            .order_by(SyncLock.acquired_at)
        )
        return list(rows.scalars())


async def _expired_lock(api: ProjectApi) -> UUID:
    past = datetime.now(UTC) - timedelta(minutes=10)
    async with api.sessions() as db:
        lock = SyncLock(
            project_id=api.project_id,
            user_id=api.user.id,
            operation="crashed",
            acquired_at=past,
            expires_at=past + timedelta(minutes=1),
        )
        db.add(lock)
        await db.commit()
        return lock.id  # type: ignore[return-value]


async def _import_path(api: ProjectApi) -> str:
    async with api.sessions() as db:
        session = ExtractionSession(
            project_id=api.project_id,
            source_urls=["https://example.com"],
            state_machine={"states": [{"id": "imported"}], "transitions": []},
        )
        db.add(session)
        await db.commit()
        return f"/extractions/{session.id}/import-states"


@pytest.mark.asyncio
async def test_two_concurrent_acquires_give_one_lock_and_one_409(
    api: ProjectApi, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Hold each commit back until the other request is as far as it can get: at
    # its own commit, or waiting in the database for this one.
    commit = AsyncSession.commit
    both_get_here = asyncio.Barrier(2)

    async def commit_together(db: AsyncSession) -> None:
        try:
            await asyncio.wait_for(both_get_here.wait(), timeout=1)
        except (TimeoutError, asyncio.BrokenBarrierError):
            pass
        await commit(db)

    monkeypatch.setattr(AsyncSession, "commit", commit_together)
    answers = await asyncio.gather(_acquire(api, "a"), _acquire(api, "b"))
    monkeypatch.undo()

    assert sorted(a.status_code for a in answers) == [201, 409]
    (lock,) = await _locks(api)
    refused = next(a for a in answers if a.status_code == 409)
    assert refused.json()["detail"] == {
        "message": "Project is already locked",
        "lock_id": str(lock.id),
        "operation": lock.operation,
        "user_id": str(api.user.id),
        "expires_at": lock.expires_at.isoformat(),
    }


@pytest.mark.asyncio
@pytest.mark.parametrize("by", ["route", "import"])
async def test_an_expired_lock_is_replaced(api: ProjectApi, by: str) -> None:
    expired = await _expired_lock(api)
    if by == "route":
        answer = await _acquire(api)
        assert answer.status_code == 201, answer.text
    else:
        answer = await api.http.post(await _import_path(api), json={})
        assert answer.status_code == 200, answer.text
    old, new = await _locks(api)
    assert old.id == expired
    assert old.released_at is not None
    assert (new.released_at is None) == (by == "route")


@pytest.mark.asyncio
async def test_an_import_into_a_locked_project_answers_409(api: ProjectApi) -> None:
    path = await _import_path(api)
    held = (await _acquire(api)).json()
    answer = await api.http.post(path, json={})
    assert answer.status_code == 409, answer.text
    assert answer.json()["detail"]["lock_id"] == held["lock_id"]
    assert (await api.stored()).version == 1
    # The holder keeps its lock.
    active = await api.http.get(f"/projects/{api.project_id}/sync-lock")
    assert active.json()["lock_id"] == held["lock_id"]


@pytest.mark.asyncio
async def test_a_release_frees_the_project_and_names_its_version(
    api: ProjectApi, events: list[dict[str, Any]]
) -> None:
    taken = (await _acquire(api)).json()
    lock_id = taken["lock_id"]
    (stored,) = await _locks(api)
    assert events == [
        {
            "type": "LOCK_ACQUIRED",
            "lockId": lock_id,
            "operation": "bulk_update",
            "userId": str(api.user.id),
            "expiresAt": stored.expires_at.isoformat(),
        }
    ]
    await api.save({"by": "someone"})
    released = await _release(api, lock_id)
    assert (released.status_code, released.json()["new_version"]) == (200, 2)
    assert events[-1] == {
        "type": "LOCK_RELEASED",
        "lockId": lock_id,
        "newVersion": 2,
    }
    assert (await _acquire(api)).status_code == 201


@pytest.mark.asyncio
async def test_a_failed_operation_is_recorded(api: ProjectApi) -> None:
    lock_id = (await _acquire(api)).json()["lock_id"]
    await _release(api, lock_id, success=False, error_message="no disk")
    (lock,) = await _locks(api)
    assert lock.error_message == "no disk"


@pytest.mark.asyncio
async def test_a_late_release_does_not_announce_the_end_of_the_next_lock(
    api: ProjectApi, events: list[dict[str, Any]]
) -> None:
    expired = await _expired_lock(api)
    current = (await _acquire(api)).json()["lock_id"]
    replaced_at = (await _locks(api))[0].released_at

    assert (await _release(api, str(expired))).status_code == 200

    assert "LOCK_RELEASED" not in [e["type"] for e in events]
    old, new = await _locks(api)
    assert old.released_at == replaced_at
    assert (str(new.id), new.released_at) == (current, None)


@pytest.mark.asyncio
async def test_a_failed_import_releases_its_lock_and_saves_nothing(
    api: ProjectApi,
    events: list[dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path = await _import_path(api)

    async def fail_in_the_database(session: ExtractionSession, *_: Any) -> Any:
        db = async_object_session(session)
        assert db is not None
        await db.execute(text("SELECT 1 / 0"))

    monkeypatch.setattr(extraction, "_import_state_machine", fail_in_the_database)
    with pytest.raises(DBAPIError):
        await api.http.post(path, json={})

    (lock,) = await _locks(api)
    assert lock.released_at is not None
    assert lock.error_message == "The import failed"
    assert (await api.stored()).version == 1
    assert [e["type"] for e in events] == ["LOCK_ACQUIRED", "LOCK_RELEASED"]
    assert (await _acquire(api)).status_code == 201


@pytest.mark.asyncio
async def test_a_release_of_an_unknown_lock_answers_404(api: ProjectApi) -> None:
    assert (await _release(api, str(uuid4()))).status_code == 404


@pytest.mark.asyncio
async def test_a_release_that_cannot_be_announced_is_not_committed(
    api: ProjectApi,
    events: list[dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    lock_id = UUID((await _acquire(api)).json()["lock_id"])

    async def fail(*_: Any, **__: Any) -> Any:
        raise TimeoutError

    async with api.sessions() as db:
        monkeypatch.setattr(db, "scalar", fail)
        with pytest.raises(TimeoutError):
            await sync_lock_service.release_sync_lock(
                db, project_id=api.project_id, lock_id=lock_id
            )

    (lock,) = await _locks(api)
    assert lock.released_at is None
    # So the holder can try again, and the editors are told then.
    assert (await _release(api, str(lock_id))).status_code == 200
    assert [e["type"] for e in events] == ["LOCK_ACQUIRED", "LOCK_RELEASED"]


@pytest.mark.asyncio
async def test_an_acquire_during_a_project_delete_does_not_deadlock(
    api: ProjectApi,
) -> None:
    await _expired_lock(api)
    async with api.sessions() as db:
        # What the delete holds before it reaches the project's locks.
        await db.execute(
            select(Project.id).where(Project.id == api.project_id).with_for_update()
        )
        acquire = asyncio.create_task(_acquire_directly(api))
        await asyncio.sleep(0.5)
        assert not acquire.done()
        await db.execute(delete(Project).where(Project.id == api.project_id))
        await db.commit()
    with pytest.raises(HTTPException) as gone:
        await asyncio.wait_for(acquire, timeout=5)
    assert gone.value.status_code == 404


async def _acquire_directly(api: ProjectApi) -> SyncLock:
    async with api.sessions() as db:
        return await sync_lock_service.acquire_sync_lock(
            db,
            project_id=api.project_id,
            user_id=api.user.id,  # type: ignore[arg-type]
            operation="bulk_update",
            ttl_seconds=60,
        )
