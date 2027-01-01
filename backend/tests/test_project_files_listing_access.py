"""Who may list a project's files: ``GET /api/v1/projects/{project_id}/files``."""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from pathlib import Path, PureWindowsPath
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import current_active_user, get_async_db
from app.main import app
from app.models.organization import PermissionLevel, ProjectAccessControl
from app.models.project import Project
from app.models.user import User
from app.services.project_directory import ProjectDirectoryManager
from app.services.project_file_service import project_file_service


@pytest_asyncio.fixture
async def project(
    async_db_session: AsyncSession,
    test_user: User,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> Project:
    """A project of ``test_user`` that holds one file, under a temporary root."""
    monkeypatch.setattr(
        project_file_service, "directory_manager", ProjectDirectoryManager(tmp_path)
    )
    project = Project(
        name=f"p-{uuid.uuid4().hex}", configuration={}, owner_id=test_user.id
    )
    async_db_session.add(project)
    await async_db_session.commit()
    scripts = tmp_path / str(project.id) / "scripts"
    scripts.mkdir(parents=True)
    (scripts / "detector.py").write_text("x = 1\n")
    return project


@pytest_asyncio.fixture
async def other_user(async_db_session: AsyncSession) -> User:
    name = uuid.uuid4().hex
    user = User(
        email=f"{name}@example.com",
        username=name,
        full_name="Other",
        is_active=True,
        is_verified=True,
    )
    async_db_session.add(user)
    await async_db_session.commit()
    return user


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


async def _list(
    client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    user: User,
    project_id: uuid.UUID,
) -> httpx.Response:
    monkeypatch.setitem(app.dependency_overrides, current_active_user, lambda: user)
    return await client.get(f"/api/v1/projects/{project_id}/files")


@pytest.mark.asyncio
async def test_another_user_gets_the_same_404_as_for_no_project(
    client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    project: Project,
    other_user: User,
) -> None:
    refused = await _list(client, monkeypatch, other_user, project.id)
    absent = await _list(client, monkeypatch, other_user, uuid.uuid4())
    assert refused.status_code == absent.status_code == 404
    assert "detector.py" not in refused.text
    assert refused.json()["message"] == absent.json()["message"]


@pytest.mark.asyncio
@pytest.mark.parametrize("shared", [False, True], ids=["owner", "view-share"])
async def test_the_owner_and_a_viewer_get_the_list(
    async_db_session: AsyncSession,
    client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    project: Project,
    test_user: User,
    other_user: User,
    shared: bool,
) -> None:
    if shared:
        async_db_session.add(
            ProjectAccessControl(
                project_id=project.id,
                user_id=other_user.id,
                permission_level=PermissionLevel.VIEW.value,
            )
        )
        await async_db_session.commit()
    reader = other_user if shared else test_user
    response = await _list(client, monkeypatch, reader, project.id)
    assert response.status_code == 200, response.text
    assert [(f["path"], f["extension"]) for f in response.json()["files"]] == [
        ("scripts/detector.py", ".py")
    ]


def test_a_path_is_listed_with_forward_slashes_on_windows(tmp_path: Path) -> None:
    """The picker splits the path on "/". The fake makes this fail on Linux too."""
    windows_file: Any = SimpleNamespace(
        name="detector.py",
        suffix=".py",
        stat=tmp_path.stat,
        is_dir=lambda: False,
        relative_to=lambda _root: PureWindowsPath("scripts", "detector.py"),
    )
    info = project_file_service.get_file_info(windows_file, tmp_path)
    assert info.path == "scripts/detector.py"
