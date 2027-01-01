"""Template candidates are for the people of their project only.

A candidate names a project or none, and records no creator. So the project
decides: VIEW to list and export, EDIT to approve, reject or hint. A candidate
without a project belongs to nobody and is never shown.

The rows are written here, because no route creates a candidate. The database is
``migrated_url`` (conftest), built through ``tests/_alembic_harness.py``.
"""

from __future__ import annotations

import json
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.api.deps import current_active_user, get_async_db
from app.main import app
from app.models import TemplateCandidate
from app.models.organization import PermissionLevel, ProjectAccessControl
from app.models.project import Project
from app.models.user import User
from app.services.object_storage import object_storage

SessionFactory = async_sessionmaker[AsyncSession]

URL = "/api/v1/template-capture/candidates"
EXPORT = f"{URL}/approved/export"
BOX = {"x": 1, "y": 2, "width": 30, "height": 40}
ADJUSTED = {"x": 5, "y": 6, "width": 70, "height": 80}

#: The three writes: path after the id, and the query each one needs.
WRITES: list[tuple[str, dict[str, str]]] = [
    ("approve", {}),
    ("reject", {}),
    ("state-hint", {"state_hint": "login"}),
]


@dataclass
class Api:
    """The API, called as whichever user the test names."""

    http: httpx.AsyncClient
    sessions: SessionFactory
    caller: User | None = None

    async def call(
        self, user: User, method: str, path: str, **kwargs: Any
    ) -> httpx.Response:
        self.caller = user
        return await self.http.request(method, path, **kwargs)

    async def ids(self, user: User, path: str, **params: str) -> set[str]:
        """The candidates a list names, with its own total checked against it."""
        response = await self.call(user, "GET", path, params=params)
        assert response.status_code == 200, response.text
        body = response.json()
        if isinstance(body, dict):
            assert body["total"] == len(body["items"])
            body = body["items"]
        return {row["id"] for row in body}

    async def user(self, *, superuser: bool = False) -> User:
        tag = uuid.uuid4().hex[:12]
        user = User(
            email=f"{tag}@example.com",
            username=tag,
            is_active=True,
            is_superuser=superuser,
        )
        await self._add(user)
        return user

    async def project(self, owner: User) -> Project:
        project = Project(
            name=f"p-{uuid.uuid4().hex}", configuration={}, owner_id=owner.id
        )
        await self._add(project)
        return project

    async def share(
        self, project: Project, level: PermissionLevel, *, expired: bool = False
    ) -> User:
        """A new user with a share on the project."""
        user = await self.user()
        past = datetime.now(UTC) - timedelta(days=1)
        await self._add(
            ProjectAccessControl(
                project_id=project.id,
                user_id=user.id,
                permission_level=level.value,
                expires_at=past if expired else None,
            )
        )
        return user

    async def candidate(
        self, project: Project | None, *, status: str = "approved"
    ) -> str:
        """A new candidate; approved, so that the export would hold it too."""
        candidate = TemplateCandidate(
            session_id="s",
            project_id=project.id if project else None,
            click_x=1,
            click_y=1,
            timestamp=1.0,
            frame_number=1,
            primary_boundary=BOX,
            status=status,
        )
        await self._add(candidate)
        return str(candidate.id)

    async def stored(self, candidate: str) -> dict[str, Any]:
        """Every column of the row."""
        async with self.sessions() as db:
            row = await db.get_one(TemplateCandidate, uuid.UUID(candidate))
            return {c.key: getattr(row, c.key) for c in row.__table__.columns}

    async def _add(self, row: Any) -> None:
        async with self.sessions() as db:
            db.add(row)
            await db.commit()


@pytest_asyncio.fixture
async def api(
    session_factory: SessionFactory, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[Api]:
    async def _db() -> AsyncIterator[AsyncSession]:
        async with session_factory() as db:
            yield db

    monkeypatch.setitem(app.dependency_overrides, get_async_db, _db)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as http:
        api = Api(http, session_factory)
        monkeypatch.setitem(
            app.dependency_overrides, current_active_user, lambda: api.caller
        )
        yield api


def _comparable(response: httpx.Response, candidate: str) -> dict[str, Any]:
    """An error's body without the id asked for and the times it carries."""
    body: dict[str, Any] = json.loads(response.text.replace(candidate, "<id>"))
    del body["timestamp"]
    body.get("refusal", {}).pop("observed_at", None)
    return body


@pytest.mark.asyncio
async def test_nobody_uploads_without_signing_in(
    api: Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    uploads: list[str] = []

    def upload_file(file_obj: Any, key: str, *args: Any, **kwargs: Any) -> str:
        uploads.append(key)
        return key

    monkeypatch.setattr(object_storage.backend, "upload_file", upload_file)
    monkeypatch.delitem(app.dependency_overrides, current_active_user)
    session = uuid.uuid4().hex
    project = await api.project(await api.user())
    candidate = {
        "id": str(uuid.uuid4()),
        "session_id": session,
        "click_x": 1,
        "click_y": 1,
        "timestamp": 1.0,
        "frame_number": 1,
        "primary_boundary": BOX,
        "confidence_score": 0.9,
        "pixel_data_base64": "iVBORw0KGgo=",
    }
    single = await api.http.post(
        URL, params={"project_id": str(project.id)}, json=[candidate]
    )
    candidate["id"] = str(uuid.uuid4())
    batch = await api.http.post(f"{URL}/batch", json={"candidates": [candidate]})

    async with api.sessions() as db:
        query = select(TemplateCandidate).where(TemplateCandidate.session_id == session)
        assert (await db.execute(query)).scalars().all() == []
    assert uploads == []
    assert (single.status_code, batch.status_code) == (405, 404)


@pytest.mark.asyncio
async def test_every_candidate_route_refuses_a_stranger(api: Api) -> None:
    project = await api.project(await api.user())
    candidate = await api.candidate(project)
    before = await api.stored(candidate)

    # The whole paths, not URL: the arming check reads the routes from here.
    api.caller = await api.user()
    listed = await api.http.get("/api/v1/template-capture/candidates")
    approved = await api.http.patch(
        f"/api/v1/template-capture/candidates/{candidate}/approve"
    )
    assert listed.json() == {"items": [], "total": 0}
    assert approved.status_code == 404, approved.text

    expired = await api.share(project, PermissionLevel.ADMIN, expired=True)
    for stranger in (api.caller, expired):
        await _refused_everywhere(api, stranger, project, candidate)
    assert await api.stored(candidate) == before


async def _refused_everywhere(
    api: Api, stranger: User, project: Project, candidate: str
) -> None:
    for path in (URL, EXPORT):
        assert await api.ids(stranger, path) == set()
        unknown = str(uuid.uuid4())
        named, absent = [
            await api.call(stranger, "GET", path, params={"project_id": project_id})
            for project_id in (str(project.id), unknown)
        ]
        assert named.status_code == 404, (path, named.text)
        assert _comparable(named, str(project.id)) == _comparable(absent, unknown)

    for path, query in WRITES:
        unknown = str(uuid.uuid4())
        refused, absent = [
            await api.call(stranger, "PATCH", f"{URL}/{id_}/{path}", params=query)
            for id_ in (candidate, unknown)
        ]
        assert refused.status_code == 404, (path, refused.text)
        # Nothing in the answer may say that the candidate exists, or where.
        assert _comparable(refused, candidate) == _comparable(absent, unknown)
        assert str(project.id) not in refused.text
        assert refused.json()["refusal"]["code"] == "not_found"


@pytest.mark.asyncio
async def test_a_member_reviews_and_exports(api: Api) -> None:
    owner = await api.user()
    project = await api.project(owner)
    member = await api.share(project, PermissionLevel.EDIT)
    candidate = await api.candidate(project, status="pending")
    other = await api.candidate(project, status="pending")
    elsewhere = await api.candidate(await api.project(owner))

    one_project = {"project_id": str(project.id)}
    assert await api.ids(member, URL) == {candidate, other}
    assert await api.ids(member, URL, **one_project) == {candidate, other}
    assert await api.ids(owner, URL) == {candidate, other, elsewhere}
    assert await api.ids(owner, URL, **one_project) == {candidate, other}

    page = await api.call(member, "GET", URL, params={"limit": 1})
    assert (len(page.json()["items"]), page.json()["total"]) == (1, 2)

    approved = await api.call(
        member,
        "PATCH",
        f"{URL}/{candidate}/approve",
        json={"adjusted_boundary": ADJUSTED},
    )
    hinted = await api.call(
        member,
        "PATCH",
        f"{URL}/{candidate}/state-hint",
        params={"state_hint": "login"},
    )
    rejected = await api.call(member, "PATCH", f"{URL}/{other}/reject")
    for answer in (approved, hinted, rejected):
        assert answer.status_code == 200, answer.text
    assert approved.json()["status"] == "modified"
    assert rejected.json()["status"] == "rejected"

    for params in ({}, one_project):
        exported = await api.call(member, "GET", EXPORT, params=params)
        assert exported.status_code == 200, exported.text
        [template] = exported.json()
        assert (template["id"], template["stateHint"]) == (candidate, "login")
        assert template["boundary"].items() >= ADJUSTED.items()


@pytest.mark.asyncio
async def test_a_viewer_reads_and_cannot_write(api: Api) -> None:
    project = await api.project(await api.user())
    viewer = await api.share(project, PermissionLevel.VIEW)
    candidate = await api.candidate(project)
    before = await api.stored(candidate)

    for path in (URL, EXPORT):
        assert await api.ids(viewer, path) == {candidate}
        assert await api.ids(viewer, path, project_id=str(project.id)) == {candidate}
    for path, query in WRITES:
        refused = await api.call(
            viewer, "PATCH", f"{URL}/{candidate}/{path}", params=query
        )
        assert refused.status_code == 403, (path, refused.text)
        refusal = refused.json()["refusal"]
        assert refusal["code"] == "permission_denied"
        assert refusal["discriminator"] == "project_level_too_low"
    assert await api.stored(candidate) == before


@pytest.mark.asyncio
@pytest.mark.parametrize("superuser", [False, True], ids=["user", "superuser"])
async def test_a_candidate_without_a_project_is_nobodys(
    api: Api, superuser: bool
) -> None:
    user = await api.user(superuser=superuser)
    own = await api.candidate(await api.project(user))
    orphan = await api.candidate(None)
    before = await api.stored(orphan)

    for path in (URL, EXPORT):
        assert await api.ids(user, path) == {own}
    for path, query in WRITES:
        refused = await api.call(user, "PATCH", f"{URL}/{orphan}/{path}", params=query)
        assert refused.status_code == 404, (path, refused.text)
    assert await api.stored(orphan) == before


@pytest.mark.asyncio
async def test_a_superuser_reaches_any_project_that_exists(api: Api) -> None:
    superuser = await api.user(superuser=True)
    project = await api.project(await api.user())
    candidate = await api.candidate(project)

    for path in (URL, EXPORT):
        # Without a project a superuser sees their own and shared projects only.
        assert await api.ids(superuser, path) == set()
        assert await api.ids(superuser, path, project_id=str(project.id)) == {candidate}
        unknown = {"project_id": str(uuid.uuid4())}
        absent = await api.call(superuser, "GET", path, params=unknown)
        assert absent.status_code == 404, (path, absent.text)
    approved = await api.call(superuser, "PATCH", f"{URL}/{candidate}/approve")
    assert approved.status_code == 200, approved.text


def test_the_retired_routes_are_gone() -> None:
    live = {
        (method, route.path)
        for route in app.routes
        for method in getattr(route, "methods", None) or ()
    }
    assert ("GET", URL) in live
    assert not live & {
        ("POST", URL),
        ("POST", f"{URL}/batch"),
        ("GET", f"{URL}/{{candidate_id}}"),
        ("GET", f"{URL}/{{candidate_id}}/image"),
        ("PATCH", f"{URL}/{{candidate_id}}/name"),
    }
