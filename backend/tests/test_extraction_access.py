"""An extraction session is open only to the people of its project.

Every route of ``endpoints/extraction.py`` is called as the owner, as a user the
project is shared with, and as a stranger. A stranger reads the same ``404`` as
for an id that does not exist; a member below the needed level reads ``403``.

``migrated_url`` (conftest) builds the database through ``tests/_alembic_harness.py``.
The CI shard splitter reads that name to weigh this file as a migration test.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import delete, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.api import extraction_access
from app.api.deps import current_active_user, get_async_db
from app.main import app
from app.models.extraction import ExtractionAnnotation, ExtractionSession
from app.models.organization import (
    Organization,
    PermissionLevel,
    ProjectAccessControl,
    TeamMember,
    TeamRole,
)
from app.models.project import Project
from app.models.sync_lock import SyncLock
from app.models.user import User

SessionFactory = async_sessionmaker[AsyncSession]

API = "/api/v1"

# The bodies the extraction page (create) and the runner (the other three) send.
CREATE = {"source_urls": ["https://example.com/new"], "config": {"max_depth": 2}}
STATUS = {"status": "completed", "stats": {"pages_extracted": 3}}
ANNOTATION = {
    "screenshot_id": "shot-new",
    "source_url": "https://example.com/new",
    "elements": [
        {
            "id": "element-new",
            "element_type": "button",
            "bbox": {"x": 1, "y": 2, "width": 30, "height": 40},
        }
    ],
    "states": [
        {
            "id": "state-new",
            "name": "New",
            "bbox": {"x": 0, "y": 0, "width": 200, "height": 80},
            "state_type": "extracted",
            "element_ids": ["element-new"],
        }
    ],
    "vision_results": None,
}
STATE_MACHINE = {
    "states": [{"id": "machine-new", "name": "New"}],
    "transitions": [{"id": "transition-new"}],
}
IMPORT = {"import_mode": "state_machine"}

LIST_ROUTES = [
    ("POST", "/projects/{project_id}/extractions", CREATE),
    ("GET", "/projects/{project_id}/extractions", None),
]
SESSION_READS = [
    ("GET", "/extractions/{extraction_id}", None),
    ("GET", "/extractions/{extraction_id}/annotations", None),
]
SESSION_WRITES = [
    ("PATCH", "/extractions/{extraction_id}", STATUS),
    ("PUT", "/extractions/{extraction_id}/annotations", ANNOTATION),
    ("PUT", "/extractions/{extraction_id}/state-machine", STATE_MACHINE),
]
IMPORT_ROUTE = ("POST", "/extractions/{extraction_id}/import-states", IMPORT)
ALL_ROUTES = [*LIST_ROUTES, *SESSION_READS, *SESSION_WRITES, IMPORT_ROUTE]

Route = tuple[str, str, Any]


def _route_id(route: Route) -> str:
    return f"{route[0]} {route[1]}"


@dataclass
class World:
    """One project with one extraction session, and the API called as any user."""

    http: httpx.AsyncClient
    factory: SessionFactory
    owner: User
    project_id: uuid.UUID
    extraction_id: uuid.UUID
    signed_in: User

    async def user(self, *, is_superuser: bool = False) -> User:
        """A new user, who has no access to the project."""
        return await _add_user(self.factory, is_superuser=is_superuser)

    async def member(
        self, level: PermissionLevel, expires_at: datetime | None = None
    ) -> User:
        """A new user the project is shared with."""
        user = await self.user()
        async with self.factory() as db:
            db.add(
                ProjectAccessControl(
                    project_id=self.project_id,
                    user_id=user.id,
                    permission_level=level.value,
                    created_by=self.owner.id,
                    expires_at=expires_at,
                )
            )
            await db.commit()
        return user

    async def org_member(self, level: PermissionLevel, role: TeamRole) -> User:
        """A new member of an organization the project is shared with."""
        user = await self.user()
        async with self.factory() as db:
            org = Organization(
                name="org", slug=uuid.uuid4().hex, owner_id=self.owner.id
            )
            db.add(org)
            await db.flush()
            db.add_all(
                [
                    TeamMember(
                        organization_id=org.id, user_id=user.id, role=role.value
                    ),
                    ProjectAccessControl(
                        project_id=self.project_id,
                        organization_id=org.id,
                        permission_level=level.value,
                        created_by=self.owner.id,
                    ),
                ]
            )
            await db.commit()
        return user

    async def call(
        self,
        user: User,
        route: Route,
        *,
        project_id: uuid.UUID | str | None = None,
        extraction_id: uuid.UUID | str | None = None,
    ) -> httpx.Response:
        method, path, body = route
        self.signed_in = user
        return await self.http.request(
            method,
            API
            + path.format(
                project_id=project_id or self.project_id,
                extraction_id=extraction_id or self.extraction_id,
            ),
            json=body,
        )

    async def rows(self) -> dict[str, list[dict[str, Any]]]:
        """Everything the routes can write in this project."""
        sessions = select(ExtractionSession.id).where(
            ExtractionSession.project_id == self.project_id
        )
        queries = {
            "projects": select(Project).where(Project.id == self.project_id),
            "sessions": select(ExtractionSession)
            .where(ExtractionSession.project_id == self.project_id)
            .order_by(ExtractionSession.id),
            "annotations": select(ExtractionAnnotation)
            .where(ExtractionAnnotation.session_id.in_(sessions))
            .order_by(ExtractionAnnotation.id),
            "locks": select(SyncLock).where(SyncLock.project_id == self.project_id),
        }
        async with self.factory() as db:
            return {
                name: [
                    {c.key: getattr(row, c.key) for c in row.__table__.columns}
                    for row in (await db.execute(query)).scalars()
                ]
                for name, query in queries.items()
            }


async def _add_user(factory: SessionFactory, *, is_superuser: bool = False) -> User:
    tag = uuid.uuid4().hex[:12]
    user = User(
        email=f"{tag}@example.com",
        username=tag,
        is_active=True,
        is_superuser=is_superuser,
    )
    async with factory() as db:
        db.add(user)
        await db.commit()
    return user


@pytest_asyncio.fixture
async def world(
    session_factory: SessionFactory, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[World]:
    owner = await _add_user(session_factory)
    project = Project(
        id=uuid.uuid4(), name="extracted", owner_id=owner.id, configuration={}
    )
    extraction = ExtractionSession(
        id=uuid.uuid4(),
        project_id=project.id,
        source_urls=["https://example.com/old"],
        config={"max_depth": 1},
        status="pending",
        state_machine={"states": [{"id": "machine-old"}], "transitions": []},
        created_by=owner.id,
    )
    annotation = ExtractionAnnotation(
        session_id=extraction.id,
        screenshot_id="shot-old",
        source_url="https://example.com/old",
    )
    async with session_factory() as db:
        for row in (project, extraction, annotation):
            db.add(row)
            await db.commit()

    async def _db() -> AsyncIterator[AsyncSession]:
        async with session_factory() as db:
            yield db

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as http:
        built = World(
            http=http,
            factory=session_factory,
            owner=owner,
            project_id=project.id,
            extraction_id=extraction.id,
            signed_in=owner,
        )
        monkeypatch.setitem(app.dependency_overrides, get_async_db, _db)
        monkeypatch.setitem(
            app.dependency_overrides, current_active_user, lambda: built.signed_in
        )
        yield built


def _comparable(response: httpx.Response, requested: uuid.UUID) -> dict[str, Any]:
    """The body without the requested id, the path and the time of the answer."""

    def strip(value: Any) -> Any:
        if isinstance(value, dict):
            return {
                k: strip(v)
                for k, v in value.items()
                if k not in {"path", "timestamp", "observed_at"}
            }
        if isinstance(value, list):
            return [strip(v) for v in value]
        if isinstance(value, str):
            return value.replace(str(requested), "<id>")
        return value

    body: dict[str, Any] = strip(response.json())
    return body


@pytest.mark.asyncio
@pytest.mark.parametrize("route", ALL_ROUTES, ids=_route_id)
async def test_every_extraction_route_refuses_a_stranger(
    world: World, route: Route
) -> None:
    stranger = await world.user()
    before = await world.rows()

    response = await world.call(stranger, route)

    assert response.status_code == 404, response.text
    assert await world.rows() == before


@pytest.mark.asyncio
async def test_a_hidden_session_reads_like_a_missing_one(world: World) -> None:
    stranger = await world.user()
    missing = uuid.uuid4()
    hidden_id = world.extraction_id

    world.signed_in = stranger
    # The whole path: the arming check reads it from here.
    hidden = await world.http.get(f"/api/v1/extractions/{hidden_id}")
    unknown = await world.http.get(f"/api/v1/extractions/{missing}")

    assert hidden.status_code == unknown.status_code == 404, hidden.text
    assert str(world.project_id) not in hidden.text
    assert _comparable(hidden, hidden_id) == _comparable(unknown, missing)
    refusal = hidden.json()["refusal"]
    assert refusal["discriminator"] == "extraction_session_not_accessible"
    assert refusal["next_action"]["kind"] == "request_access"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "route", [*SESSION_READS, *SESSION_WRITES, IMPORT_ROUTE], ids=_route_id
)
async def test_a_missing_session_is_not_found_for_anyone(
    world: World, route: Route
) -> None:
    missing = uuid.uuid4()
    for user in (await world.user(), world.owner, await world.user(is_superuser=True)):
        response = await world.call(user, route, extraction_id=missing)
        assert response.status_code == 404, response.text


@pytest.mark.asyncio
@pytest.mark.parametrize("route", LIST_ROUTES, ids=_route_id)
async def test_a_missing_project_is_not_found_for_anyone(
    world: World, route: Route
) -> None:
    missing = uuid.uuid4()
    stranger = await world.user()
    hidden = await world.call(stranger, route)
    unknown = await world.call(stranger, route, project_id=missing)
    superuser = await world.user(is_superuser=True)
    by_superuser = await world.call(superuser, route, project_id=missing)

    assert hidden.status_code == unknown.status_code == 404, hidden.text
    assert by_superuser.status_code == 404, by_superuser.text
    assert _comparable(hidden, world.project_id) == _comparable(unknown, missing)


@pytest.mark.asyncio
@pytest.mark.parametrize("route", ALL_ROUTES, ids=_route_id)
async def test_an_id_that_is_not_a_uuid_is_a_bad_request(
    world: World, route: Route
) -> None:
    response = await world.call(
        world.owner, route, project_id="not-a-uuid", extraction_id="not-a-uuid"
    )
    assert response.status_code == 400, response.text


@pytest.mark.asyncio
async def test_an_editor_runs_a_whole_extraction(world: World) -> None:
    """The page creates the session, then the runner writes with the same token."""
    editor = await world.member(PermissionLevel.EDIT)

    created = await world.call(editor, LIST_ROUTES[0])
    assert created.status_code == 201, created.text
    session_id = created.json()["id"]
    assert created.json()["created_by"] == str(editor.id)

    for route in SESSION_WRITES:
        written = await world.call(editor, route, extraction_id=session_id)
        assert written.status_code == 200, written.text

    reads = [LIST_ROUTES[1], *SESSION_READS]
    answers = [await world.call(editor, r, extraction_id=session_id) for r in reads]
    assert [a.status_code for a in answers] == [200, 200, 200]
    listed, detail, annotations = (a.json() for a in answers)
    assert {row["id"] for row in listed} == {session_id, str(world.extraction_id)}
    assert detail["source_urls"] == CREATE["source_urls"]
    assert detail["status"] == STATUS["status"]
    assert detail["stats"] == STATUS["stats"]
    assert detail["state_machine"] == STATE_MACHINE
    assert detail["annotations"] == annotations
    [annotation] = annotations
    assert annotation["screenshot_id"] == ANNOTATION["screenshot_id"]
    assert [s["id"] for s in annotation["states"]] == ["state-new"]
    assert [e["id"] for e in annotation["elements"]] == ["element-new"]


@pytest.mark.asyncio
@pytest.mark.parametrize("level", [PermissionLevel.VIEW, PermissionLevel.COMMENT])
async def test_a_member_below_edit_reads_and_does_not_write(
    world: World, level: PermissionLevel
) -> None:
    viewer = await world.member(level)
    before = await world.rows()

    for route in [LIST_ROUTES[1], *SESSION_READS]:
        read = await world.call(viewer, route)
        assert read.status_code == 200, read.text
    for route in [LIST_ROUTES[0], *SESSION_WRITES]:
        refused = await world.call(viewer, route)
        assert refused.status_code == 403, refused.text
        assert refused.json()["refusal"]["discriminator"] == "project_level_too_low"
    imported = await world.call(viewer, IMPORT_ROUTE)
    assert imported.status_code == 403, imported.text

    assert await world.rows() == before


@pytest.mark.asyncio
async def test_a_viewer_is_told_that_an_update_needs_edit_access(
    world: World,
) -> None:
    session_id = world.extraction_id
    world.signed_in = await world.member(PermissionLevel.VIEW)
    # The whole path: the arming check reads it from here.
    refused = await world.http.patch(
        f"/api/v1/extractions/{session_id}", json={"status": "failed"}
    )
    assert refused.status_code == 403, refused.text
    assert refused.json()["refusal"]["discriminator"] == "project_level_too_low"


@pytest.mark.asyncio
async def test_a_share_with_an_organization_reaches_its_members(world: World) -> None:
    editor = await world.org_member(PermissionLevel.EDIT, TeamRole.MEMBER)
    for route in [*LIST_ROUTES, *SESSION_READS, *SESSION_WRITES]:
        allowed = await world.call(editor, route)
        assert allowed.is_success, allowed.text

    # The helper role is for the help portal only: it opens no project.
    helper = await world.org_member(PermissionLevel.EDIT, TeamRole.HELPER)
    for route in ALL_ROUTES:
        refused = await world.call(helper, route)
        assert refused.status_code == 404, refused.text


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "route", [LIST_ROUTES[0], *SESSION_WRITES, IMPORT_ROUTE], ids=_route_id
)
async def test_a_stranger_with_an_invalid_body_still_reads_not_found(
    world: World, route: Route
) -> None:
    method, path, _ = route
    invalid = (method, path, ["not", "an", "object"])
    control = await world.call(world.owner, invalid)
    assert control.status_code == 422, control.text

    response = await world.call(await world.user(), invalid)
    assert response.status_code == 404, response.text


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "route",
    [SESSION_READS[0], *SESSION_WRITES, IMPORT_ROUTE],
    ids=_route_id,
)
async def test_a_session_deleted_after_the_check_is_not_found(
    world: World, route: Route, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The project goes away between the access check and the handler's query."""
    check = extraction_access._require_level

    async def check_then_delete(*args: Any) -> None:
        await check(*args)
        async with world.factory() as db:
            await db.execute(
                delete(ExtractionSession).where(
                    ExtractionSession.id == world.extraction_id
                )
            )
            await db.commit()

    monkeypatch.setattr(extraction_access, "_require_level", check_then_delete)
    response = await world.call(world.owner, route)

    assert response.status_code == 404, response.text
    discriminator = response.json()["refusal"]["discriminator"]
    assert discriminator == "extraction_session_not_accessible"


@pytest.mark.asyncio
@pytest.mark.parametrize("route", SESSION_WRITES, ids=_route_id)
async def test_a_session_cannot_be_deleted_during_a_write(
    world: World, route: Route, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A delete that arrives just before the handler's commit has to wait."""
    commit = AsyncSession.commit
    waited: list[bool] = []

    async def delete_then_commit(self: AsyncSession) -> None:
        monkeypatch.setattr(AsyncSession, "commit", commit)
        async with world.factory() as db:
            await db.execute(text("SET LOCAL lock_timeout = '300ms'"))
            try:
                await db.execute(
                    delete(ExtractionSession).where(
                        ExtractionSession.id == world.extraction_id
                    )
                )
                await db.commit()
                waited.append(False)
            except DBAPIError as error:
                assert "lock timeout" in str(error)
                waited.append(True)
        await self.commit()

    monkeypatch.setattr(AsyncSession, "commit", delete_then_commit)
    response = await world.call(world.owner, route)

    assert waited == [True]
    assert response.status_code == 200, response.text


@pytest.mark.asyncio
async def test_only_the_owner_or_a_superuser_imports_states(world: World) -> None:
    editor = await world.member(PermissionLevel.EDIT)
    refused = await world.call(editor, IMPORT_ROUTE)
    assert refused.status_code == 403, refused.text

    superuser = await world.user(is_superuser=True)
    for user, added in ((world.owner, 1), (superuser, 0)):
        imported = await world.call(user, IMPORT_ROUTE)
        assert imported.status_code == 200, imported.text
        assert imported.json()["imported_states"] == added


@pytest.mark.asyncio
@pytest.mark.parametrize("route", ALL_ROUTES, ids=_route_id)
async def test_an_expired_share_opens_nothing(world: World, route: Route) -> None:
    expired = datetime.now(UTC) - timedelta(minutes=1)
    user = await world.member(PermissionLevel.EDIT, expires_at=expired)
    before = await world.rows()

    response = await world.call(user, route)

    assert response.status_code == 404, response.text
    assert await world.rows() == before


def _served(routes: list[Any], prefix: str = "") -> Iterator[tuple[str, str]]:
    """``(method, path)`` of every live route, included routers and mounts too."""
    for route in routes:
        path = prefix + (getattr(route, "path", None) or "")
        for method in getattr(route, "methods", None) or ():
            yield method, path
        yield from _served(list(getattr(route, "routes", None) or ()), path)


def test_no_route_deletes_an_extraction_session() -> None:
    path = f"{API}/extractions/{{extraction_id}}"
    methods = {method for method, served in _served(list(app.routes)) if served == path}

    assert {"GET", "PATCH"} <= methods, "control: the walk does not see this path"
    assert "DELETE" not in methods
