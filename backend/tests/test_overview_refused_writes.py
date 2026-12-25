"""A refused write leaves nothing in the database.

A refusal is an ANSWER on the overview contract (a 409, a 422), so the request
ends normally and ``get_async_db`` commits whatever the session still holds.
``app.overview.http.refusable`` is what stops that from keeping a write the
store made before it refused. Every real store refuses first today; the guard
belongs to the contract, so these stores do it the wrong way round.

The app runs on the REAL ``get_async_db``, over an engine whose commits are
real, and every check reads from a second session. The rows are this module's
own tenant's and are deleted afterwards.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models.overview import ChangeLog, CostCategory, Page, Report
from app.overview.costs import cost_category_store
from app.overview.resource import StaleVersion, StoreContext, StoreRefused
from app.schemas.overview_costs import CostCategoryRead

API = "/api/v1/overview"

pytestmark = pytest.mark.asyncio

LEFTOVER = "written before the refusal"


def _read_shape() -> CostCategoryRead:
    now = datetime.now(UTC)
    values: dict[str, Any] = {
        "id": str(uuid4()),
        "name": "Hardware",
        "version": 7,
        "created_at": now,
        "updated_at": now,
    }
    return CostCategoryRead.model_construct(**values)


def _refusal() -> StoreRefused:
    return StoreRefused(409, "category_in_use", "No.")


def _name_taken() -> StoreRefused:
    return StoreRefused(409, "name_taken", "No.")


def _stale() -> StaleVersion:
    return StaleVersion(_read_shape())


async def _write(ctx: StoreContext) -> None:
    ctx.db.add(CostCategory(tenant_id=ctx.access.tenant_id, name=LEFTOVER))
    await ctx.db.flush()


class WritesThenRefuses:
    """Every write verb writes a row, then refuses. ``how`` is what the store
    does with the transaction on the way."""

    def __init__(self, how: str, refusal: Callable[[], Exception]) -> None:
        self.how = how
        self.refusal = refusal

    async def _go(self, ctx: StoreContext) -> Any:
        if self.how == "own_savepoint":
            async with ctx.db.begin_nested():
                await _write(ctx)
        elif self.how == "commits_first":
            await ctx.db.execute(select(1))
            await ctx.db.commit()
            await _write(ctx)
        elif self.how == "unflushed":
            ctx.db.add(CostCategory(tenant_id=ctx.access.tenant_id, name=LEFTOVER))
        else:
            await _write(ctx)
        raise self.refusal()

    async def create(self, ctx: StoreContext, payload: Any) -> Any:
        return await self._go(ctx)

    async def update(
        self, ctx: StoreContext, record_id: str, payload: Any, expected_version: int
    ) -> Any:
        return await self._go(ctx)

    async def delete(
        self, ctx: StoreContext, record_id: str, expected_version: int
    ) -> Any:
        return await self._go(ctx)


class AdoptWritesThenRefuses(WritesThenRefuses):
    """A create refused as a duplicate, whose adopt is what writes."""

    async def create(self, ctx: StoreContext, payload: Any) -> Any:
        raise _name_taken()

    async def adopt_existing(
        self, ctx: StoreContext, payload: Any, created_through_overview: Any
    ) -> Any:
        return await self._go(ctx)


@pytest_asyncio.fixture()
async def sessions(test_engine, monkeypatch: pytest.MonkeyPatch):
    # The options ``app.db.session`` gives its own maker.
    maker = async_sessionmaker(
        test_engine,
        class_=AsyncSession,
        expire_on_commit=False,
        autocommit=False,
        autoflush=False,
    )
    monkeypatch.setattr("app.db.session.AsyncSessionLocal", maker)
    return maker


@pytest_asyncio.fixture()
async def tenant(sessions):
    tenant_id = uuid4()
    yield tenant_id
    async with sessions() as db:
        for model in (CostCategory, Page, Report, ChangeLog):
            await db.execute(delete(model).where(model.tenant_id == tenant_id))
        await db.commit()


@pytest_asyncio.fixture()
async def app(tenant: UUID) -> FastAPI:
    from app.api.deps import current_active_user, current_active_user_optional
    from app.models.user import User
    from app.overview.permissions import OverviewCaller, get_overview_caller
    from app.overview.router import router

    user = User(id=uuid4(), email="refused@example.com", username="refused")
    app = FastAPI()
    app.dependency_overrides[current_active_user] = lambda: user
    app.dependency_overrides[current_active_user_optional] = lambda: user
    app.dependency_overrides[get_overview_caller] = lambda: OverviewCaller(
        tenant_id=tenant, roles=("admin",)
    )
    app.include_router(router, prefix=API)
    return app


@pytest_asyncio.fixture()
async def client(app: FastAPI):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as c:
        yield c


async def _names(sessions, tenant: UUID) -> list[str]:
    async with sessions() as second:
        stmt = select(CostCategory.name).where(CostCategory.tenant_id == tenant)
        return list((await second.execute(stmt)).scalars().all())


async def _send(client: httpx.AsyncClient, verb: str) -> httpx.Response:
    match = {"If-Match": '"1"'}
    path = f"{API}/cost-categories"
    if verb in ("create", "adopt"):
        return await client.post(
            path, json={"name": "Hardware"}, headers={"Idempotency-Key": "k"}
        )
    if verb == "update":
        return await client.patch(
            f"{path}/{uuid4()}", json={"name": "Hardware"}, headers=match
        )
    return await client.delete(f"{path}/{uuid4()}", headers=match)


HOWS = ("plainly", "unflushed", "own_savepoint", "commits_first")


class TestTheGenericRoutes:
    @pytest.mark.parametrize("how", HOWS)
    @pytest.mark.parametrize("verb", ["create", "adopt", "update", "delete"])
    async def test_a_refused_write_is_not_in_the_database(
        self, client: httpx.AsyncClient, app: FastAPI, sessions, tenant, verb, how
    ) -> None:
        kind = AdoptWritesThenRefuses if verb == "adopt" else WritesThenRefuses
        app.dependency_overrides[cost_category_store] = lambda: kind(how, _refusal)
        response = await _send(client, verb)
        assert response.status_code == 409, response.text
        assert response.json()["error"] == "category_in_use"
        assert await _names(sessions, tenant) == []

    @pytest.mark.parametrize("verb", ["update", "delete"])
    async def test_nor_is_one_refused_as_stale(
        self, client: httpx.AsyncClient, app: FastAPI, sessions, tenant, verb
    ) -> None:
        app.dependency_overrides[cost_category_store] = lambda: WritesThenRefuses(
            "plainly", _stale
        )
        response = await _send(client, verb)
        assert response.status_code == 409, response.text
        assert response.json()["error"] == "version_conflict"
        assert await _names(sessions, tenant) == []

    async def test_the_same_session_does_commit_a_write_that_is_accepted(
        self, client: httpx.AsyncClient, sessions, tenant
    ) -> None:
        """The control: without a refusal the row IS there, so an empty read
        above means rolled back, not never written or never visible."""
        response = await client.post(
            f"{API}/cost-categories", json={"name": "Hardware"}
        )
        assert response.status_code == 201, response.text
        assert await _names(sessions, tenant) == ["Hardware"]

    async def test_a_store_that_commits_part_way_still_creates(
        self, client: httpx.AsyncClient, app: FastAPI, sessions, tenant
    ) -> None:
        """A commit inside the store ends the guard's savepoint. The store
        goes on writing after it, as a report snapshot's create does."""

        class Commits(type(cost_category_store())):  # type: ignore[misc]
            async def create(self, ctx: StoreContext, payload: Any) -> Any:
                await ctx.db.commit()
                return await super().create(ctx, payload)

        app.dependency_overrides[cost_category_store] = Commits
        response = await client.post(
            f"{API}/cost-categories", json={"name": "Hardware"}
        )
        assert response.status_code == 201, response.text
        assert await _names(sessions, tenant) == ["Hardware"]


class TestTheReverts:
    async def test_a_refused_page_revert_is_not_in_the_database(
        self,
        client: httpx.AsyncClient,
        sessions,
        tenant,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        from app.overview.pages import PageStore

        body = {"title": "Notes", "body_md": "First.", "kind": "wiki"}
        made = await client.post(f"{API}/pages", json=body)
        assert made.status_code == 201, made.text
        monkeypatch.setattr(
            PageStore, "update", WritesThenRefuses("plainly", _stale).update
        )
        page_id = made.json()["item"]["id"]
        response = await client.post(
            f"{API}/pages/{page_id}/versions/1/revert", headers={"If-Match": '"1"'}
        )
        assert response.status_code == 409, response.text
        assert response.json()["error"] == "version_conflict"
        assert await _names(sessions, tenant) == []

    async def test_a_refused_report_revert_is_not_in_the_database(
        self,
        client: httpx.AsyncClient,
        sessions,
        tenant,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        from app.overview.reports import ReportStore

        body = {"title": "Notes", "body_md": "First."}
        made = await client.post(f"{API}/reports", json=body)
        assert made.status_code == 201, made.text
        monkeypatch.setattr(
            ReportStore, "update", WritesThenRefuses("plainly", _stale).update
        )
        report_id = made.json()["item"]["id"]
        response = await client.post(
            f"{API}/reports/{report_id}/versions/1/revert",
            headers={"If-Match": '"1"'},
        )
        assert response.status_code == 409, response.text
        assert response.json()["error"] == "version_conflict"
        assert await _names(sessions, tenant) == []
