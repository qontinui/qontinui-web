"""Deleting a capture session removes the images it stored."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import UUID, uuid4

import pytest
from sqlalchemy.dialects import postgresql

from app.services.object_storage import object_storage
from app.services.session_repository import SessionRepository

BASE = "https://objects.example/"


async def delete_session(
    monkeypatch: pytest.MonkeyPatch,
    session_id: UUID,
    screenshots: list[SimpleNamespace],
    stored: set[str],
) -> tuple[AsyncMock, set[str]]:
    """Delete the session; the usage rows' keys the call removed come back."""

    def key_from_object_url(url: str) -> str | None:
        return url.removeprefix(BASE) if url.startswith(BASE) else None

    db = AsyncMock()

    def delete_file(key: str) -> bool:
        db.commit.assert_awaited_once()  # the rows are gone before any file is
        if "unreachable" in key:
            raise ConnectionError(key)
        found = key in stored
        stored.discard(key)
        return found

    monkeypatch.setattr(
        object_storage.backend, "key_from_object_url", key_from_object_url
    )
    monkeypatch.setattr(object_storage.backend, "delete_file", delete_file)
    monkeypatch.setattr(
        SessionRepository, "get_by_id", AsyncMock(return_value=Mock(id=session_id))
    )
    rows = Mock()
    rows.scalars.return_value.all.return_value = screenshots
    db.execute.return_value = rows
    assert await SessionRepository.delete(db, session_id, uuid4()) is True
    statement = db.execute.await_args_list[-1].args[0]
    assert statement.is_delete and statement.table.name == "storage_usage"
    params = statement.compile(dialect=postgresql.dialect()).params
    [keys] = [value for value in params.values() if isinstance(value, list)]
    return db, set(keys)


@pytest.mark.asyncio
async def test_images_thumbnails_and_usage_rows_go_with_the_session(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session_id = uuid4()
    image = f"capture/{session_id}/screenshots/1_{session_id}.png"
    thumbnail = f"capture/{session_id}/thumbnails/1_{session_id}_thumb.png"
    bare = f"capture/{session_id}/screenshots/2_{session_id}.png"
    stored = {image, thumbnail, bare, "capture/another/screenshots/1.png"}
    db, usage = await delete_session(
        monkeypatch,
        session_id,
        [
            SimpleNamespace(
                id=1, image_url=BASE + image, thumbnail_url=BASE + thumbnail
            ),
            SimpleNamespace(id=1, image_url=BASE + bare, thumbnail_url=None),
        ],
        stored,
    )
    assert stored == {"capture/another/screenshots/1.png"}
    assert usage == {image, thumbnail, bare}
    db.delete.assert_awaited_once()
    db.commit.assert_awaited_once()


@pytest.mark.asyncio
async def test_a_file_that_is_not_the_sessions_or_is_gone_does_not_stop_the_rest(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session_id = uuid4()
    mine = f"capture/{session_id}/screenshots/3.png"
    missing = f"capture/{session_id}/screenshots/1.png"
    others = f"capture/{uuid4()}/screenshots/1.png"
    unreachable = f"capture/{session_id}/screenshots/unreachable.png"
    stored = {mine, others}
    db, usage = await delete_session(
        monkeypatch,
        session_id,
        [
            SimpleNamespace(
                id=1, image_url=BASE + missing, thumbnail_url=BASE + others
            ),
            SimpleNamespace(
                id=1, image_url="https://elsewhere/x.png", thumbnail_url=None
            ),
            SimpleNamespace(id=1, image_url=BASE + unreachable, thumbnail_url=None),
            SimpleNamespace(id=1, image_url=BASE + mine, thumbnail_url=None),
        ],
        stored,
    )
    assert stored == {others}
    assert usage == {mine, missing, unreachable}
    db.delete.assert_awaited_once()
