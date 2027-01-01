"""The analytics routes report only figures some table records.

``auth.usage_metrics`` has no writer, so every field read from it was zero or
null. ``projects_created`` and ``images_uploaded`` count rows by their own
``created_at``; the fields with no recorded source are gone. The uploads here go
through the served route, because a count of rows only a test inserts proves
nothing about what the product records.
"""

import io
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_async_db, get_current_active_user_async
from app.api.v1.endpoints import images
from app.main import app
from app.models.project import Project
from app.models.storage_usage import StorageUsage
from app.models.user import User
from app.services.storage import object_storage
from app.services.storage.local_backend import LocalBackend

RETIRED_FIELDS = {
    "api_calls",
    "api_calls_today",
    "avg_response_time_seconds",
    "last_active",
    "states_created",
}
NOW = datetime.now(UTC)
BEFORE_PERIOD = NOW - timedelta(days=45)


def _png() -> bytes:
    """A readable image: the upload route refuses bytes that only start like one."""
    out = io.BytesIO()
    Image.new("RGB", (4, 4)).save(out, "PNG")
    return out.getvalue()


PNG = _png()


def _project(owner_id: UUID, created_at: datetime = NOW) -> Project:
    return Project(name="p", configuration={}, owner_id=owner_id, created_at=created_at)


def _stored(
    user_id: UUID,
    file_type: str,
    path: str,
    size: int,
    created_at: datetime = NOW,
) -> StorageUsage:
    return StorageUsage(
        user_id=user_id,
        file_type=file_type,
        file_path=path,
        file_size=size,
        created_at=created_at,
    )


@pytest_asyncio.fixture
async def client(
    async_db_session: AsyncSession,
    test_user: User,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncGenerator[httpx.AsyncClient, None]:
    async def no_queue(*_args: object, **_kwargs: object) -> None:
        return None

    monkeypatch.setattr(object_storage, "backend", LocalBackend(base_path=tmp_path))
    monkeypatch.setattr(images, "enqueue_task", no_queue)
    app.dependency_overrides[get_async_db] = lambda: async_db_session
    app.dependency_overrides[get_current_active_user_async] = lambda: test_user
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as http:
            yield http
    finally:
        app.dependency_overrides.pop(get_async_db, None)
        app.dependency_overrides.pop(get_current_active_user_async, None)


@pytest.mark.asyncio
async def test_analytics_counts_what_the_user_created_in_the_period(
    client: httpx.AsyncClient, async_db_session: AsyncSession, test_user: User
) -> None:
    other = User(
        email=f"other_{uuid4()}@example.com",
        username=f"other_{uuid4().hex[:8]}",
        is_active=True,
        is_verified=True,
    )
    async_db_session.add(other)
    await async_db_session.flush()

    mine = [_project(test_user.id), _project(test_user.id)]
    old = _project(test_user.id, BEFORE_PERIOD)
    async_db_session.add_all([*mine, old, _project(other.id)])
    await async_db_session.flush()

    async_db_session.add_all(
        [
            _stored(test_user.id, "image", "images/u/p/cropped.png", 10),
            _stored(test_user.id, "avatar", "avatars/originals/a.png", 200),
            _stored(
                test_user.id, "image", "images/u/p/originals/o.png", 3000, BEFORE_PERIOD
            ),
            _stored(other.id, "image", "images/o/p/originals/x.png", 40000),
        ]
    )
    await async_db_session.flush()
    for project in mine:
        upload = await client.post(
            f"/api/v1/projects/{project.id}/images/upload",
            files={"file": ("i.png", PNG, "image/png")},
        )
        assert upload.status_code == 200, upload.text
    stored = 10 + 200 + 3000 + 2 * len(PNG)

    summary = await client.get("/api/v1/analytics/summary", params={"days": 30})
    assert summary.status_code == 200, summary.text
    assert summary.json()["projects_created"] == 2
    assert summary.json()["images_uploaded"] == 2
    assert summary.json()["total_projects"] == 3
    assert summary.json()["total_storage_bytes"] == stored
    assert RETIRED_FIELDS & summary.json().keys() == set()

    usage = await client.get("/api/v1/analytics/usage")
    assert usage.status_code == 200, usage.text
    assert usage.json() == {"projects_count": 3, "storage_used": stored}


def test_the_metrics_route_is_gone() -> None:
    served = {getattr(route, "path", None) for route in app.routes}
    assert "/api/v1/analytics/usage" in served, "control: the router is not mounted"
    assert "/api/v1/analytics/metrics" not in served


@pytest.mark.asyncio
@pytest.mark.parametrize("days", [0, -1, 1_000_000])
async def test_a_period_that_cannot_be_counted_is_refused(
    client: httpx.AsyncClient, days: int
) -> None:
    response = await client.get("/api/v1/analytics/summary", params={"days": days})
    assert response.status_code == 422, response.text
