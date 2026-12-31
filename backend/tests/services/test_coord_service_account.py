"""``CoordServiceAccountClient``: ``mint_device_token`` against the wire,
and the service token itself.

Most of the exchange endpoint's own tests replace ``mint_device_token``, so
they never see the URL it builds. These drive the real client over an
``httpx.MockTransport`` and assert the request coord would receive: coord
serves ``POST /devices/:device_id/service-mint`` with no ``/coord`` prefix, and
answers any other spelling 404 ``no_such_route``.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import time
import traceback
from collections.abc import AsyncIterator

import httpx
import pytest

from app.services import coord_service_account as module
from app.services.coord_service_account import (
    CoordServiceAccountClient,
    CoordServiceTokenRefusedError,
    CoordServiceTokenUnavailableError,
)

COORD_URL = "https://coord.test"
DEVICE_ID = "11111111-2222-4333-8444-555555555555"
USER_ID = "66666666-7777-4888-9999-aaaaaaaaaaaa"


@pytest.fixture
def requests_seen(monkeypatch: pytest.MonkeyPatch) -> list[httpx.Request]:
    """Serve coord's two routes in memory; record every request sent."""
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.path == "/coord/auth/service-token":
            return httpx.Response(
                200,
                json={
                    "token": "service-jwt",
                    "exp": int(time.time()) + 4 * 3600,
                    "sub": "service:web",
                },
            )
        if request.url.path == f"/devices/{DEVICE_ID}/service-mint":
            return httpx.Response(200, json={"token": "device-jwt"})
        return httpx.Response(404, json={"error": "no_such_route"})

    real = httpx.AsyncClient
    monkeypatch.setattr(
        module.httpx,
        "AsyncClient",
        lambda **kw: real(transport=httpx.MockTransport(handler), **kw),
    )
    return seen


@pytest.mark.asyncio
async def test_mint_device_token_posts_to_the_route_coord_serves(
    requests_seen: list[httpx.Request],
) -> None:
    client = CoordServiceAccountClient(COORD_URL, "admin-secret", "web")

    status, body = await client.mint_device_token(USER_ID, DEVICE_ID)

    mint = requests_seen[-1]
    assert mint.method == "POST"
    assert mint.url.path == "/devices/11111111-2222-4333-8444-555555555555/service-mint"
    assert mint.headers["Authorization"] == "Bearer service-jwt"
    assert mint.headers["X-Qontinui-User-Id"] == USER_ID
    assert (status, body) == (200, {"token": "device-jwt"})


# -- the token itself: what a failed mint does to a start and to callers --------
#
# Plan 2026-12-29-devops-web-cannot-start-while-coord-does-not-answer. A real
# local server where the point is time (httpx's mock transport applies no
# timeout), the mock transport elsewhere.


class _Coord:
    """A local coord. ``mode``: ``ok``, ``stall`` (accept, never answer),
    ``drip`` (a header byte at a time) or an HTTP status to answer."""

    def __init__(self, mode: str | int) -> None:
        self.mode = mode
        self.mints = 0
        self.url = ""

    async def serve(
        self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        with contextlib.suppress(ConnectionError, asyncio.IncompleteReadError):
            head = await reader.readuntil(b"\r\n\r\n")
            length = int(head.lower().split(b"content-length:")[1].split(b"\r\n")[0])
            await reader.readexactly(length)
            self.mints += 1
            if self.mode == "stall":
                await reader.read()  # until the client gives up
            elif self.mode == "drip":
                writer.write(b"HTTP/1.1 200 OK\r\nX-Slow: ")
                while not writer.is_closing():
                    writer.write(b"x")
                    await writer.drain()
                    await asyncio.sleep(0.02)
            else:
                status = 200 if self.mode == "ok" else int(self.mode)
                body = json.dumps(
                    {"token": "service-jwt", "exp": int(time.time()) + 4 * 3600}
                    if status == 200
                    else {"error": "coord-said-this"}
                ).encode()
                writer.write(
                    b"HTTP/1.1 %d X\r\nContent-Length: %d\r\n"
                    b"Connection: close\r\n\r\n%s" % (status, len(body), body)
                )
                await writer.drain()
        writer.close()


@contextlib.asynccontextmanager
async def _coord(mode: str | int) -> AsyncIterator[_Coord]:
    coord = _Coord(mode)
    server = await asyncio.start_server(coord.serve, "127.0.0.1", 0)
    coord.url = f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}"
    try:
        yield coord
    finally:
        server.close()


@pytest.fixture
def no_ca_store(monkeypatch: pytest.MonkeyPatch) -> None:
    """These servers speak plain http, so no client needs the CA store."""
    real = httpx.AsyncClient
    monkeypatch.setattr(
        module.httpx, "AsyncClient", lambda **kw: real(verify=False, **kw)
    )


@pytest.fixture
def fast(no_ca_store: None, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(module, "_MINT_TIMEOUT_S", 1.0)
    monkeypatch.setattr(module, "_MINT_PHASE_TIMEOUT_S", 0.8)
    monkeypatch.setattr(module, "_RETRY_BACKOFF_S", 0.1)
    monkeypatch.setattr(module, "_JITTER_S", 0)


def _client(url: str) -> CoordServiceAccountClient:
    return CoordServiceAccountClient(url, "admin-secret", "web")


async def _until_healthy(client: CoordServiceAccountClient) -> None:
    async with asyncio.timeout(10):
        while client.token_state().status != "healthy":
            await asyncio.sleep(0.02)


async def _stop(client: CoordServiceAccountClient) -> None:
    task = client._refresh_task
    await client.shutdown()
    if task is not None:
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.parametrize("mode", ["stall", 503, 408, 429])
@pytest.mark.asyncio
async def test_a_start_goes_on_and_the_token_arrives_later(
    fast: None, mode: str | int
) -> None:
    async with _coord(mode) as coord:
        client = _client(coord.url)
        try:
            began = time.monotonic()
            await client.startup()
            assert time.monotonic() - began < 5
            state = client.token_state()
            assert (state.status, state.reason) == ("degraded", "unanswered")

            coord.mode = "ok"
            await _until_healthy(client)
            assert await client._ensure_token() == "service-jwt"
        finally:
            await _stop(client)


@pytest.mark.asyncio
async def test_a_start_goes_on_when_the_connection_is_refused(fast: None) -> None:
    async with _coord("ok") as coord:
        url = coord.url
    client = _client(url)  # nothing listens there any more
    try:
        await client.startup()
        assert client.token_state().reason == "unanswered"
        assert client._refresh_task is not None
    finally:
        await _stop(client)


@pytest.mark.asyncio
async def test_an_answer_that_drips_cannot_hold_a_start(fast: None) -> None:
    """Every byte restarts httpx's read timeout; only the whole bound ends it."""
    async with _coord("drip") as coord:
        client = _client(coord.url)
        try:
            async with asyncio.timeout(5):
                await client.startup()
            assert client.token_state().reason == "unanswered"
        finally:
            await _stop(client)


@pytest.mark.parametrize("step", ["startup", "check"])
@pytest.mark.parametrize("status", [401, 403, 404, 302])
@pytest.mark.asyncio
async def test_a_refusal_ends_the_start_and_leaves_no_task(
    status: int, step: str
) -> None:
    async with _coord(status) as coord:
        client = _client(coord.url)
        with pytest.raises(CoordServiceTokenRefusedError):
            await getattr(client, step)()
        assert client._refresh_task is None


@pytest.mark.asyncio
async def test_a_candidate_goes_on_when_coord_does_not_answer(fast: None) -> None:
    async with _coord("stall") as coord:
        client = _client(coord.url)
        await client.check()
        assert client._refresh_task is None


@pytest.mark.parametrize("url", ["", "coord:8080", "ftp://coord", "http://[::1"])
@pytest.mark.asyncio
async def test_a_url_that_cannot_be_called_ends_the_start(url: str) -> None:
    with pytest.raises(CoordServiceTokenRefusedError):
        await _client(url).startup()


@pytest.mark.parametrize("secret", ["s3cret\n", "s3cret\u00e9"])
@pytest.mark.asyncio
async def test_a_secret_that_cannot_be_sent_stays_out_of_the_traceback(
    secret: str,
) -> None:
    async with _coord("ok") as coord:
        client = CoordServiceAccountClient(coord.url, secret, "web")
        with pytest.raises(CoordServiceTokenRefusedError) as raised:
            await client.startup()
    assert "s3cret" not in "".join(traceback.format_exception(raised.value))


@pytest.mark.parametrize(
    "answer",
    [
        {"exp": 1},
        {"token": "", "exp": 1},
        {"token": None, "exp": 1},
        {"token": "secret-jwt"},
        {"token": "secret-jwt", "exp": None},
        ["secret-jwt"],
    ],
)
@pytest.mark.asyncio
async def test_a_200_without_a_usable_token_ends_the_start(
    monkeypatch: pytest.MonkeyPatch, answer: object
) -> None:
    real = httpx.AsyncClient
    transport = httpx.MockTransport(lambda _: httpx.Response(200, json=answer))
    monkeypatch.setattr(
        module.httpx, "AsyncClient", lambda **kw: real(transport=transport, **kw)
    )
    with pytest.raises(CoordServiceTokenRefusedError) as raised:
        await _client(COORD_URL).startup()
    assert "secret-jwt" not in str(raised.value)


@pytest.mark.parametrize(
    ("status", "exp", "error"),
    [
        (201, "9999999999", CoordServiceTokenRefusedError),
        (200, "Infinity", CoordServiceTokenRefusedError),
        (200, "9" * 400, CoordServiceTokenRefusedError),
        (200, "1", CoordServiceTokenUnavailableError),
    ],
)
@pytest.mark.asyncio
async def test_an_odd_answer_is_a_failure_that_does_not_quote_its_token(
    monkeypatch: pytest.MonkeyPatch, status: int, exp: str, error: type[Exception]
) -> None:
    real = httpx.AsyncClient
    body = f'{{"token": "secret-jwt", "exp": {exp}}}'
    transport = httpx.MockTransport(lambda _: httpx.Response(status, text=body))
    monkeypatch.setattr(
        module.httpx, "AsyncClient", lambda **kw: real(transport=transport, **kw)
    )
    with pytest.raises(error) as raised:
        await _client(COORD_URL)._ensure_token()
    assert "secret-jwt" not in str(raised.value)


@pytest.mark.asyncio
async def test_callers_in_a_stall_share_one_attempt_and_its_failure(
    fast: None,
) -> None:
    async with _coord("stall") as coord:
        client = _client(coord.url)
        began = time.monotonic()
        got = await asyncio.gather(
            *(client._ensure_token() for _ in range(10)), return_exceptions=True
        )
        assert time.monotonic() - began < 6  # ten attempts would take 8 s or more
        assert {type(e) for e in got} == {CoordServiceTokenUnavailableError}
        assert coord.mints <= 1  # 0: it gave up before the server read it

        coord.mode = "ok"
        with pytest.raises(CoordServiceTokenUnavailableError):
            await client._ensure_token()
        assert coord.mints <= 1


@pytest.mark.asyncio
async def test_a_failure_is_forgotten_after_its_time(
    no_ca_store: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(module, "_FAILURE_MEMORY_S", 0)
    async with _coord(503) as coord:
        client = _client(coord.url)
        with pytest.raises(CoordServiceTokenUnavailableError):
            await client._ensure_token()
        coord.mode = "ok"
        assert await client._ensure_token() == "service-jwt"


@pytest.mark.asyncio
async def test_a_stalled_retry_of_the_loop_makes_no_request_wait(
    fast: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with _coord("stall") as coord:
        client = _client(coord.url)
        try:
            await client.startup()  # its mint fails and is remembered
            monkeypatch.setattr(module, "_MINT_PHASE_TIMEOUT_S", 30)
            monkeypatch.setattr(module, "_MINT_TIMEOUT_S", 30)
            async with asyncio.timeout(5):
                while not client._lock.locked():
                    await asyncio.sleep(0.01)
            async with asyncio.timeout(1):
                with pytest.raises(CoordServiceTokenUnavailableError):
                    await client._ensure_token()
        finally:
            await _stop(client)


def test_a_failure_is_remembered_past_the_next_attempt_of_the_loop() -> None:
    assert module._FAILURE_MEMORY_S > module._RETRY_BACKOFF_S + module._MINT_TIMEOUT_S


@pytest.mark.asyncio
async def test_a_token_that_still_works_is_used_while_its_refresh_fails(
    fast: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(module, "_MINT_PHASE_TIMEOUT_S", 3)
    monkeypatch.setattr(module, "_MINT_TIMEOUT_S", 3)
    async with _coord("stall") as coord:
        client = _client(coord.url)
        client._token, client._exp = "old-jwt", int(time.time()) + 120
        task = asyncio.create_task(client._refresh_loop())
        try:
            async with asyncio.timeout(5):
                while not coord.mints:
                    await asyncio.sleep(0.01)
            assert client._lock.locked()  # the refresh is hanging right now
            async with asyncio.timeout(0.1):
                assert await client._ensure_token() == "old-jwt"

            async with asyncio.timeout(5):
                while client._failure is None:
                    await asyncio.sleep(0.01)
            assert await client._ensure_token() == "old-jwt"
            assert client.token_state().status == "healthy"
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
async def test_a_refusal_after_the_start_is_shown_and_not_fatal(fast: None) -> None:
    async with _coord("stall") as coord:
        client = _client(coord.url)
        try:
            await client.startup()
            coord.mode = 401
            async with asyncio.timeout(10):
                while client.token_state().reason != "refused":
                    await asyncio.sleep(0.02)
            assert client._refresh_task is not None
            assert not client._refresh_task.done()

            coord.mode = "ok"
            await _until_healthy(client)
        finally:
            await _stop(client)


def test_an_expired_token_is_degraded_since_it_stopped_being_usable() -> None:
    client = _client(COORD_URL)
    client._token, client._exp = "old-jwt", int(time.time()) - 100
    state = client.token_state()
    assert state.status == "degraded"
    assert state.since is not None
    assert state.since.timestamp() == client._exp - module._EXPIRY_MARGIN_S


def test_without_the_secret_the_token_is_disabled() -> None:
    state = CoordServiceAccountClient(COORD_URL, None, "web").token_state()
    assert (state.status, state.reason, state.since) == ("disabled", None, None)
