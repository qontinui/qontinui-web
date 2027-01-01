"""The discovery create route is retired; the owner's review of stored rows works.

Nothing sent ``POST /api/v1/discoveries``, so the route was removed. The routes
that list, accept and reject stored discoveries stay, for their owner only.

Mutation that turns the first two tests red: re-adding a ``POST ""`` handler to
``app/api/v1/endpoints/discoveries.py``.

``migrated_url`` (conftest) builds the database through ``tests/_alembic_harness.py``.
The CI shard splitter reads that name to weigh this file as a migration test.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator, Callable
from typing import Any

import httpx
import pytest
import pytest_asyncio
from fastapi.routing import APIRoute
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.api.deps import current_active_user, get_async_db
from app.main import app
from app.models.discovery import Discovery
from app.models.project import Project
from app.models.user import User

SessionFactory = async_sessionmaker[AsyncSession]
SignIn = Callable[[User], None]
DISCOVERIES = "/api/v1/discoveries"
ELEMENT = {"state_id": "login", "element_description": "Forgot password link"}


@pytest_asyncio.fixture
async def client(
    session_factory: SessionFactory, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[httpx.AsyncClient]:
    """The API on the migrated database, with nobody signed in."""

    async def _db() -> AsyncIterator[AsyncSession]:
        async with session_factory() as db:
            yield db

    monkeypatch.setitem(app.dependency_overrides, get_async_db, _db)
    monkeypatch.delitem(app.dependency_overrides, current_active_user, raising=False)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        yield client


@pytest.fixture
def sign_in(monkeypatch: pytest.MonkeyPatch) -> SignIn:
    """Make the following requests come from the given user."""

    def _sign_in(user: User) -> None:
        monkeypatch.setitem(app.dependency_overrides, current_active_user, lambda: user)

    return _sign_in


@pytest_asyncio.fixture
async def users(session_factory: SessionFactory) -> tuple[User, User]:
    """The project owner and somebody else."""
    tags = [uuid.uuid4().hex[:12] for _ in range(2)]
    owner, other = (
        User(email=f"{t}@example.com", username=t, is_active=True, is_superuser=False)
        for t in tags
    )
    async with session_factory() as db:
        db.add_all([owner, other])
        await db.commit()
    return owner, other


@pytest_asyncio.fixture
async def project_id(
    session_factory: SessionFactory, users: tuple[User, User]
) -> uuid.UUID:
    project = Project(name="Owned", owner_id=users[0].id, configuration={"states": {}})
    async with session_factory() as db:
        db.add(project)
        await db.commit()
        return project.id  # type: ignore[return-value]


def _proposal(project_id: uuid.UUID) -> dict[str, Any]:
    return {
        "project_id": str(project_id),
        "runner_id": "runner-1",
        "config_id": "config-1",
        "discovery_type": "new_element",
        "title": "A new element",
        "discovery_data": ELEMENT,
    }


async def _rows(
    session_factory: SessionFactory, project_id: uuid.UUID
) -> dict[uuid.UUID, tuple[str, bool]]:
    """Status and applied flag of the project's stored discoveries."""
    async with session_factory() as db:
        rows = await db.scalars(
            select(Discovery).where(Discovery.project_id == project_id)
        )
        return {row.id: (row.status, row.applied_to_config) for row in rows}


async def _configuration(session_factory: SessionFactory, project_id: uuid.UUID) -> Any:
    async with session_factory() as db:
        return await db.scalar(
            select(Project.configuration).where(Project.id == project_id)
        )


@pytest.mark.asyncio
async def test_a_create_request_is_refused_and_stores_nothing(
    client: httpx.AsyncClient, session_factory: SessionFactory, project_id: uuid.UUID
) -> None:
    response = await client.post("/api/v1/discoveries", json=_proposal(project_id))

    assert await _rows(session_factory, project_id) == {}
    # The path is still served for GET, so the method is what is refused.
    assert response.status_code == 405, response.text


def test_no_discovery_create_route_is_served() -> None:
    served = {
        (method, route.path)
        for route in app.routes
        if isinstance(route, APIRoute)
        for method in route.methods
    }
    described = {
        (method.upper(), path)
        for path, operations in app.openapi()["paths"].items()
        for method in operations
    }

    for where, operations in (("routes", served), ("API description", described)):
        # Control: a walk that no longer sees the router proves nothing.
        assert ("GET", DISCOVERIES) in operations, where
        assert ("POST", DISCOVERIES) not in operations, where


@pytest.mark.asyncio
async def test_only_the_owner_reviews_and_applies_stored_discoveries(
    client: httpx.AsyncClient,
    session_factory: SessionFactory,
    users: tuple[User, User],
    project_id: uuid.UUID,
    sign_in: SignIn,
) -> None:
    owner, other = users
    unwanted, wanted = (
        Discovery(
            user_id=owner.id, **{**_proposal(project_id), "project_id": project_id}
        )
        for _ in range(2)
    )
    async with session_factory() as db:
        db.add_all([unwanted, wanted])
        await db.commit()
    reject = f"{DISCOVERIES}/{unwanted.id}/reject"
    accept = f"{DISCOVERIES}/{wanted.id}/accept"

    sign_in(other)
    assert (await client.get(DISCOVERIES)).json()["total"] == 0
    for path, body in ((reject, {}), (accept, {"apply_to_config": True})):
        assert (await client.put(path, json=body)).status_code == 404
    pending = ("pending", False)
    assert await _rows(session_factory, project_id) == {
        unwanted.id: pending,
        wanted.id: pending,
    }
    assert await _configuration(session_factory, project_id) == {"states": {}}

    sign_in(owner)
    listed = await client.get(DISCOVERIES)
    assert listed.status_code == 200, listed.text
    assert {d["id"] for d in listed.json()["discoveries"]} == {
        str(unwanted.id),
        str(wanted.id),
    }
    rejected = await client.put(reject, json={})
    assert rejected.status_code == 200, rejected.text
    assert rejected.json()["status"] == "rejected"
    accepted = await client.put(accept, json={"apply_to_config": True})
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["applied_to_config"] is True

    configuration = await _configuration(session_factory, project_id)
    [element] = configuration["states"]["login"]["expected_elements"]
    assert element["description"] == ELEMENT["element_description"]
