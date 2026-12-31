"""``/runners/status`` gives its Redis connection back when the page goes away.

Each open page holds one connection of the shared pool for its subscription. The
handler used to notice a closed page only when the next event for that user was
published, so closed pages kept their connections and the pool filled until every
Redis call in the backend failed with "Too many connections".
"""

import asyncio
import json
from collections.abc import AsyncIterator, Callable
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest
import pytest_asyncio
from redis import asyncio as aioredis
from starlette.websockets import WebSocket

from app.api.v1.endpoints import runner_status_ws
from app.config.redis_config import RedisConfig
from tests._stand_in_redis import StandInRedis, stand_in_redis

USER_ID = uuid4()
CHANNEL = f"runner:status:updates:{USER_ID}"
POOL_SIZE = 2


class Page:
    """One browser page: the client half of the handler's websocket."""

    handler: asyncio.Task[None]

    def __init__(self) -> None:
        self._to_server: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self.received: list[dict[str, Any]] = []
        self.close_code: int | None = None
        self._to_server.put_nowait({"type": "websocket.connect"})
        scope = {"type": "websocket", "path": "/", "headers": [], "query_string": b""}
        self.socket = WebSocket(scope, receive=self._to_server.get, send=self._on_send)

    async def _on_send(self, message: Any) -> None:
        if message["type"] == "websocket.send":
            self.received.append(json.loads(message["text"]))
        elif message["type"] == "websocket.close":
            self.close_code = message["code"]

    def types(self) -> list[str]:
        return [message["type"] for message in self.received]

    def say(self, text: str) -> None:
        self._to_server.put_nowait({"type": "websocket.receive", "text": text})

    def close(self) -> None:
        self._to_server.put_nowait({"type": "websocket.disconnect", "code": 1001})


def connect(redis: aioredis.Redis) -> Page:
    page = Page()
    page.handler = asyncio.create_task(
        runner_status_ws.websocket_runner_status(page.socket, redis)
    )
    return page


async def until(condition: Callable[[], bool], what: str) -> None:
    for _ in range(200):
        if condition():
            return
        await asyncio.sleep(0.01)
    pytest.fail(f"still not true after 2 s: {what}")


def taken(redis: aioredis.Redis) -> int:
    return len(redis.connection_pool._in_use_connections)


@pytest.fixture(autouse=True)
def signed_in_user_without_runners(monkeypatch: pytest.MonkeyPatch) -> None:
    class NoDatabase:
        async def __aenter__(self) -> "NoDatabase":
            return self

        async def __aexit__(self, *_: object) -> None:
            return None

    async def accept(websocket: WebSocket) -> None:
        await websocket.accept()

    async def user(_token: str) -> SimpleNamespace:
        return SimpleNamespace(id=USER_ID)

    async def none(*_: object) -> list[Any]:
        return []

    monkeypatch.setattr(runner_status_ws.settings, "REDIS_ENABLED", True)
    monkeypatch.setattr(runner_status_ws, "resolve_ws_bearer", lambda _: ("t", "query"))
    monkeypatch.setattr(runner_status_ws, "accept_ws", accept)
    monkeypatch.setattr(runner_status_ws, "get_current_user_from_ws", user)
    monkeypatch.setattr(runner_status_ws, "devices_to_wire", none)
    monkeypatch.setattr(runner_status_ws.runner_crud, "list_runners", none)
    monkeypatch.setattr("app.db.session.AsyncSessionLocal", NoDatabase)


@pytest_asyncio.fixture
async def server() -> AsyncIterator[StandInRedis]:
    async with stand_in_redis() as running:
        yield running


@pytest_asyncio.fixture
async def redis(server: StandInRedis) -> AsyncIterator[aioredis.Redis]:
    client = aioredis.from_url(
        server.url, decode_responses=True, max_connections=POOL_SIZE
    )
    yield client
    await client.aclose()


@pytest_asyncio.fixture
async def open_page(
    server: StandInRedis, redis: aioredis.Redis
) -> AsyncIterator[Callable[[], Any]]:
    pages: list[Page] = []

    async def _open() -> Page:
        before = server.subscriber_count(CHANNEL)
        page = connect(redis)
        pages.append(page)
        await until(
            lambda: server.subscriber_count(CHANNEL) == before + 1, "page subscribed"
        )
        return page

    yield _open
    for page in pages:
        page.handler.cancel()
    await asyncio.gather(*(page.handler for page in pages), return_exceptions=True)


@pytest.mark.asyncio
async def test_closing_the_page_returns_its_connection(
    redis: aioredis.Redis, open_page: Callable[[], Any]
) -> None:
    page = await open_page()
    assert taken(redis) == 1

    page.close()

    await until(page.handler.done, "the handler ended without any event published")
    page.handler.result()
    assert taken(redis) == 0


@pytest.mark.asyncio
async def test_closed_pages_do_not_fill_the_pool(
    redis: aioredis.Redis, open_page: Callable[[], Any]
) -> None:
    for _ in range(POOL_SIZE + 1):
        page = await open_page()
        page.close()
        await until(page.handler.done, "the handler ended")

    assert await redis.ping()


@pytest.mark.asyncio
async def test_an_open_page_still_gets_events(
    server: StandInRedis, redis: aioredis.Redis, open_page: Callable[[], Any]
) -> None:
    page = await open_page()
    page.say("anything a client sends is ignored, and does not end the stream")

    await server.publish(CHANNEL, '{"type": "runner.woke"}')

    await until(lambda: "runner.woke" in page.types(), "the event arrived")
    assert page.types() == ["initial_state", "runner.woke"]
    assert not page.handler.done()


@pytest.mark.asyncio
async def test_a_full_pool_ends_the_page_without_raising(
    redis: aioredis.Redis, open_page: Callable[[], Any]
) -> None:
    for _ in range(POOL_SIZE):
        await open_page()

    late = connect(redis)

    await until(late.handler.done, "the handler ended")
    late.handler.result()
    assert taken(redis) == POOL_SIZE


@pytest.mark.asyncio
async def test_a_redis_reconnect_closes_the_page_so_it_reloads(
    server: StandInRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The page may have missed events, and a new connection gets a snapshot."""
    monkeypatch.setattr(runner_status_ws.settings, "REDIS_URL", server.url)
    monkeypatch.setattr(RedisConfig, "_subscriber_client", None)
    subscriber = await RedisConfig.get_subscriber_client()
    page = connect(subscriber)
    await until(lambda: server.subscriber_count(CHANNEL) == 1, "page subscribed")

    server.stop()
    await server.start()

    await until(page.handler.done, "the handler ended")
    assert page.close_code == 1012
    assert taken(subscriber) == 0
    await subscriber.aclose()
