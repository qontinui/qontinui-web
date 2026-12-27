"""``DatabaseTimingMiddleware`` counts each request's own queries.

It used to skip every path (``"/"`` sat in a ``startswith`` list), to charge a
query to the oldest open request rather than the one that ran it, and to count
async-engine queries twice.
"""

import asyncio
from collections.abc import Awaitable, Callable
from types import SimpleNamespace

import pytest
from httpx import ASGITransport, AsyncClient, Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine
from sqlalchemy.pool import NullPool
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import PlainTextResponse
from starlette.routing import Route
from structlog.testing import capture_logs

from app.core.config import settings
from app.middleware import database_timing
from app.middleware.database_timing import (
    DatabaseTimingMiddleware,
    after_cursor_execute_handler,
    before_cursor_execute_handler,
    get_current_query_stats,
    init_database_timing,
    track_request_queries,
)
from app.middleware.request_id import RequestIDMiddleware

pytestmark = pytest.mark.asyncio

Handler = Callable[[Request], Awaitable[PlainTextResponse]]

# Logged by RequestIDMiddleware, not by the middleware under test.
REQUEST_ID_EVENTS = {"request_started", "request_completed"}


@pytest.fixture(autouse=True)
def _query_logging_in_development(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "ENABLE_QUERY_LOGGING", True)
    monkeypatch.setattr(settings, "ENVIRONMENT", "development")


def _client(endpoint: Handler) -> AsyncClient:
    app = Starlette(routes=[Route("/{path:path}", endpoint)])
    app.add_middleware(DatabaseTimingMiddleware)
    app.add_middleware(RequestIDMiddleware)
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


def _run_fake_query() -> None:
    """Drive the listener pair the way SQLAlchemy does around one statement."""
    conn = SimpleNamespace(info={}, dialect=SimpleNamespace(is_async=True))
    before_cursor_execute_handler(conn, None, "SELECT 1", None, None, False)
    after_cursor_execute_handler(conn, None, "SELECT 1", None, None, False)


async def _ok(request: Request) -> PlainTextResponse:
    return PlainTextResponse("ok")


async def _overlapping_requests(headers: dict[str, str]) -> list[Response]:
    """Run two requests that are both open while each runs one query.

    The first finishes only after the second has run its query, and the second
    only after the first has finished.
    """
    both_open = asyncio.Barrier(2)
    second_queried = asyncio.Event()
    first_done = asyncio.Event()

    async def handler(request: Request) -> PlainTextResponse:
        await both_open.wait()
        if request.url.path == "/api/first":
            await second_queried.wait()
            _run_fake_query()
        else:
            _run_fake_query()
            second_queried.set()
            await first_done.wait()
        return PlainTextResponse("ok")

    async with _client(handler) as client:

        async def first() -> Response:
            response = await client.get("/api/first", headers=headers)
            first_done.set()
            return response

        async with asyncio.timeout(10):
            return list(
                await asyncio.gather(
                    first(), client.get("/api/second", headers=headers)
                )
            )


@pytest.mark.parametrize(
    ("path", "tracked"),
    [
        ("/api/v1/probe", True),
        ("/", False),
        ("/favicon.ico", False),
        ("/health", False),
        ("/health/db", False),
        ("/docs", False),
    ],
)
async def test_only_the_listed_paths_are_skipped(path: str, tracked: bool) -> None:
    async with _client(_ok) as client:
        response = await client.get(path)
    assert response.status_code == 200
    assert ("X-Query-Count" in response.headers) is tracked


async def test_concurrent_requests_each_count_their_own_query() -> None:
    responses = await _overlapping_requests({})
    assert [r.headers["X-Query-Count"] for r in responses] == ["1", "1"]


async def test_requests_sharing_a_request_id_keep_separate_stats() -> None:
    responses = await _overlapping_requests({"X-Request-ID": "same"})
    assert [r.headers["X-Query-Count"] for r in responses] == ["1", "1"]


async def test_a_task_that_outlives_its_request_is_not_tracked() -> None:
    release = asyncio.Event()
    tasks = []

    async def late() -> database_timing.QueryStats | None:
        await release.wait()
        return get_current_query_stats()

    async def handler(request: Request) -> PlainTextResponse:
        assert get_current_query_stats() is not None
        tasks.append(asyncio.create_task(late()))
        return PlainTextResponse("ok")

    async with _client(handler) as client:
        assert (await client.get("/api/spawns")).status_code == 200
    release.set()
    assert await tasks[0] is None


async def test_tracking_ends_when_the_request_raises() -> None:
    with pytest.raises(ValueError, match="boom"):
        with track_request_queries() as stats:
            assert get_current_query_stats() is stats
            raise ValueError("boom")
    assert stats.finished
    assert get_current_query_stats() is None


async def test_a_request_over_both_limits_logs_every_warning(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "MAX_QUERIES_PER_REQUEST", 0)
    monkeypatch.setattr(settings, "SLOW_QUERY_THRESHOLD_MS", -1)

    async def handler(request: Request) -> PlainTextResponse:
        _run_fake_query()
        return PlainTextResponse("ok")

    with capture_logs() as logs:
        async with _client(handler) as client:
            await client.get("/api/slow", headers={"X-Request-ID": "req-1"})
    entries = [e for e in logs if e["event"] not in REQUEST_ID_EVENTS]
    assert [entry["event"] for entry in entries] == [
        "slow_query_async",
        "request_query_stats",
        "excessive_queries",
        "slow_query_in_request",
    ]
    assert [entry["request_id"] for entry in entries[1:]] == ["req-1"] * 3
    assert not any("parameters" in entry for entry in entries)


async def test_async_engine_queries_are_counted_once(
    test_engine: AsyncEngine,
) -> None:
    # An engine of its own, so the listeners go away with it.
    engine = create_async_engine(test_engine.url, poolclass=NullPool)
    init_database_timing(engine)

    async def run_two_queries(request: Request) -> PlainTextResponse:
        async with engine.connect() as conn:
            await conn.execute(text("SELECT 1"))
            await conn.execute(text("SELECT 2"))
        return PlainTextResponse("ok")

    try:
        async with _client(run_two_queries) as client:
            response = await client.get("/api/two-queries")
    finally:
        await engine.dispose()
    assert response.headers["X-Query-Count"] == "2"
