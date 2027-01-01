"""Who the project file routes admit, and what they answer everyone else.

The router runs on a bare app over the rolled-back test session. Its files live in
the test's temp folder, never in ``backend/user_projects``.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from fastapi.routing import APIRoute
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import current_active_user, get_async_db
from app.api.v1.endpoints import project_files
from app.models.organization import (
    Organization,
    PermissionLevel,
    ProjectAccessControl,
    TeamMember,
    TeamRole,
)
from app.models.project import Project
from app.models.user import User
from app.services.project_file_service import project_file_service

pytestmark = pytest.mark.asyncio

VIEW, EDIT = PermissionLevel.VIEW, PermissionLevel.EDIT
FILE = "notes/a.txt"


@dataclass(frozen=True)
class Call:
    method: str
    path: str
    needs: PermissionLevel
    body: dict[str, Any] | None = None


CALLS: dict[str, Call] = {
    "list_project_files": Call("GET", "files", VIEW),
    "upload_project_file": Call(
        "POST", "files", EDIT, {"path": "new.txt", "content": "new"}
    ),
    "get_project_file": Call("GET", f"files/{FILE}", VIEW),
    "update_project_file": Call("PUT", f"files/{FILE}", EDIT, {"content": "changed"}),
    "delete_project_file": Call("DELETE", f"files/{FILE}", EDIT),
    "create_project_folder": Call("POST", "files/folder", EDIT, {"path": "sub"}),
    "get_project_limits": Call("GET", "files/limits", VIEW),
}

NONE: frozenset[PermissionLevel] = frozenset()
READS = frozenset({VIEW})
WRITES = frozenset({VIEW, EDIT})

#: Who asks, and what they may do with the project.
CALLERS: dict[str, frozenset[PermissionLevel]] = {
    "owner": WRITES,
    "superuser": WRITES,
    "shared-edit": WRITES,
    "shared-comment": READS,
    "shared-view": READS,
    "shared-expired": NONE,
    "org-edit": WRITES,
    "org-view": READS,
    "org-helper": NONE,
    "stranger": NONE,
}


async def make_caller(db: AsyncSession, kind: str, project: Project) -> User:
    if kind == "owner":
        owner = await db.get(User, project.owner_id)
        assert owner is not None
        return owner
    tag = f"files_{uuid4().hex[:10]}"
    user = User(
        email=f"{tag}@example.com",
        username=tag,
        is_active=True,
        is_verified=True,
        is_superuser=kind == "superuser",
    )
    db.add(user)
    await db.flush()
    share, _, level = kind.partition("-")
    if share == "shared":
        yesterday = datetime.now(UTC) - timedelta(days=1)
        db.add(
            ProjectAccessControl(
                project_id=project.id,
                user_id=user.id,
                permission_level="edit" if level == "expired" else level,
                expires_at=yesterday if level == "expired" else None,
            )
        )
    elif share == "org":
        helper = level == "helper"
        org = Organization(name=tag, slug=tag, owner_id=project.owner_id)
        db.add(org)
        await db.flush()
        role = TeamRole.HELPER if helper else TeamRole.MEMBER
        db.add_all(
            [
                TeamMember(organization_id=org.id, user_id=user.id, role=role.value),
                ProjectAccessControl(
                    project_id=project.id,
                    organization_id=org.id,
                    permission_level="edit" if helper else level,
                ),
            ]
        )
    await db.flush()
    return user


@pytest_asyncio.fixture()
async def project(
    async_db_session: AsyncSession, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Project:
    monkeypatch.setattr(project_file_service.directory_manager, "base_dir", tmp_path)
    tag = f"files_owner_{uuid4().hex[:10]}"
    owner = User(
        email=f"{tag}@example.com", username=tag, is_active=True, is_verified=True
    )
    async_db_session.add(owner)
    await async_db_session.flush()
    project = Project(name="files", configuration={}, owner_id=owner.id)
    async_db_session.add(project)
    await async_db_session.flush()
    (tmp_path / str(project.id) / "notes").mkdir(parents=True)
    (tmp_path / str(project.id) / FILE).write_text("original", encoding="utf-8")
    return project


def make_client(db: AsyncSession, user: User | None) -> httpx.AsyncClient:
    """A client signed in as ``user``, or signed out."""
    app = FastAPI()

    async def _db() -> AsyncGenerator[AsyncSession, None]:
        yield db

    app.dependency_overrides[get_async_db] = _db
    if user is not None:
        app.dependency_overrides[current_active_user] = lambda: user
    app.include_router(project_files.router, prefix="/projects")
    # The file route also matches ``files/limits`` and is declared before it.
    app.router.routes.sort(
        key=lambda r: isinstance(r, APIRoute) and r.name != "get_project_limits"
    )
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    )


async def send(
    db: AsyncSession, user: User | None, call: Call, project_id: UUID
) -> httpx.Response:
    async with make_client(db, user) as client:
        return await client.request(
            call.method, f"/projects/{project_id}/{call.path}", json=call.body
        )


def files_in(root: Path) -> dict[str, str | None]:
    return {
        p.relative_to(root).as_posix(): p.read_text("utf-8") if p.is_file() else None
        for p in root.rglob("*")
    }


def assert_project_not_found(response: httpx.Response) -> None:
    assert response.status_code == 404, response.text
    assert response.json() == {
        "detail": {"error": "PROJECT_NOT_FOUND", "message": "Project not found"}
    }


async def test_every_route_of_the_module_is_called() -> None:
    routes = {r.name for r in project_files.router.routes if isinstance(r, APIRoute)}
    assert routes == set(CALLS)


@pytest.mark.parametrize("kind", CALLERS)
@pytest.mark.parametrize("name", CALLS)
async def test_a_route_admits_by_project_access_level(
    name: str,
    kind: str,
    async_db_session: AsyncSession,
    project: Project,
    tmp_path: Path,
) -> None:
    call, root = CALLS[name], tmp_path / str(project.id)
    user = await make_caller(async_db_session, kind, project)
    before = files_in(root)
    response = await send(async_db_session, user, call, project.id)

    if call.needs in CALLERS[kind]:
        assert response.status_code == 200, response.text
        assert (files_in(root) != before) is (call.needs is EDIT)
        return
    assert files_in(root) == before
    if VIEW in CALLERS[kind]:
        assert response.status_code == 403, response.text
        assert response.json()["detail"]["error"] == "INSUFFICIENT_PERMISSIONS"
    else:
        assert_project_not_found(response)


@pytest.mark.parametrize("kind", ["owner", "superuser", "stranger"])
@pytest.mark.parametrize("name", CALLS)
async def test_an_unknown_project_is_not_found(
    name: str,
    kind: str,
    async_db_session: AsyncSession,
    project: Project,
    tmp_path: Path,
) -> None:
    user = await make_caller(async_db_session, kind, project)
    unknown = uuid4()
    assert_project_not_found(await send(async_db_session, user, CALLS[name], unknown))
    assert not (tmp_path / str(unknown)).exists()


@pytest.mark.parametrize("name", CALLS)
async def test_a_signed_out_caller_is_refused(
    name: str, async_db_session: AsyncSession, project: Project, tmp_path: Path
) -> None:
    before = files_in(tmp_path)
    response = await send(async_db_session, None, CALLS[name], project.id)
    assert response.status_code == 401, response.text
    assert files_in(tmp_path) == before


@pytest.mark.parametrize(
    ("kind", "status"), [("owner", 422), ("shared-view", 403), ("stranger", 404)]
)
async def test_the_project_is_checked_before_the_body(
    kind: str, status: int, async_db_session: AsyncSession, project: Project
) -> None:
    user = await make_caller(async_db_session, kind, project)
    call = Call("PUT", f"files/{FILE}", EDIT, {"content": None})
    response = await send(async_db_session, user, call, project.id)
    assert response.status_code == status, response.text
