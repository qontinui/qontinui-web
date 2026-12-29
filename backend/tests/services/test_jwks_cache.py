"""The shared key-set cache, driven through coord's client.

``app.services.jwks_cache`` keeps a signing-key set, fetches it once for
everyone who needs it, and keeps serving it while coord does not answer. Each
rule is driven through ``CoordJWKSClient`` with its HTTP fetch scripted; the two
cases no client reaches are tested on ``SingleFlight``, the flight it is built
on.

The cache reads a fake clock the test advances. asyncio keeps the real one, so
every bound on an await that can meet a blocked fetch still fires: a rule taken
out fails a test instead of hanging it.

Plan ``2026-12-28-web-key-cache-survives-coord-outage``.
"""

from __future__ import annotations

import asyncio
import base64
import gc
import time
import weakref
from collections.abc import Awaitable, Callable
from contextvars import ContextVar
from types import FrameType, ModuleType, SimpleNamespace
from typing import Any

import httpx
import jwt as pyjwt
import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from app.config.logging_config import sanitize_event_dict
from app.core.log_sanitizer import REDACTED_VALUE
from app.core.single_flight_cache import SingleFlight
from app.services import cognito_jwks, coord_jwks, jwks_cache
from app.services.cognito_jwks import CognitoJWKSClient
from app.services.coord_jwks import (
    CoordJWKSClient,
    CoordJWKSUnavailableError,
    CoordTokenForeignIssuerError,
    CoordTokenInvalidError,
)

_KID = "coord-ed25519-cache-test"
_ROTATED_KID = "coord-ed25519-cache-rotated"
_UNKNOWN_KID = "coord-ed25519-cache-unknown"
_TRANSPORT = "coord JWKS fetch failed (transport)"


# ---------------------------------------------------------------------------
# Keys, tokens and a scripted client
# ---------------------------------------------------------------------------


def _keypair(kid: str = _KID) -> tuple[Ed25519PrivateKey, dict[str, Any]]:
    private = Ed25519PrivateKey.generate()
    x = base64.urlsafe_b64encode(private.public_key().public_bytes_raw())
    jwk = {
        "kty": "OKP",
        "crv": "Ed25519",
        "use": "sig",
        "alg": "EdDSA",
        "kid": kid,
        "x": x.rstrip(b"=").decode("ascii"),
    }
    return private, jwk


def _token(private: Ed25519PrivateKey, kid: str = _KID) -> str:
    now = int(time.time())
    return pyjwt.encode(
        {"iss": "qontinui-coord", "iat": now, "exp": now + 14_400},
        private,
        algorithm="EdDSA",
        headers={"kid": kid},
    )


def _unknown_kid_token() -> str:
    """A coord-family kid no set here serves."""
    return _token(Ed25519PrivateKey.generate(), _UNKNOWN_KID)


def _unreachable() -> CoordJWKSUnavailableError:
    """What ``_fetch_jwks`` raises when coord does not answer."""
    error = CoordJWKSUnavailableError(_TRANSPORT)
    error.__cause__ = httpx.ConnectTimeout("timed out")
    return error


class _Client(CoordJWKSClient):
    """coord's client with its fetch scripted: it serves ``jwks``, or raises
    ``failure``, once ``gate`` (when there is one) is set."""

    def __init__(self, jwk: dict[str, Any], **kwargs: Any) -> None:
        super().__init__(coord_url="http://coord.test", **kwargs)
        self.jwks: dict[str, Any] = {"keys": [jwk]}
        self.failure: Exception | None = None
        self.gate: asyncio.Event | None = None
        self.fetch_count = 0

    async def _fetch_jwks(self) -> dict[str, Any]:
        self.fetch_count += 1
        if self.gate is not None:
            await self.gate.wait()
        if self.failure is not None:
            raise self.failure
        return self.jwks


class _SlowThenSilentClient(_Client):
    """The first fetch answers after 0.6 of the wait bound; none after it does."""

    async def _fetch_jwks(self) -> dict[str, Any]:
        self.fetch_count += 1
        if self.fetch_count > 1:
            await asyncio.Event().wait()
        await asyncio.sleep(0.6 * self._fetch_wait_s)
        return self.jwks


class _Clock:
    def __init__(self) -> None:
        self.now = 10_000.0

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


class _Log:
    def __init__(self) -> None:
        self.events: list[tuple[str, str, dict[str, Any]]] = []

    def info(self, event: str, **fields: Any) -> None:
        self.events.append(("info", event, fields))

    def warning(self, event: str, **fields: Any) -> None:
        self.events.append(("warning", event, fields))

    def named(self, event: str) -> list[dict[str, Any]]:
        return [fields for _, name, fields in self.events if name == event]


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> _Clock:
    """The cache's clock, advanced by hand. asyncio keeps the real one."""
    fake = _Clock()
    monkeypatch.setattr(jwks_cache, "time", SimpleNamespace(monotonic=fake))
    return fake


@pytest.fixture
def log(monkeypatch: pytest.MonkeyPatch) -> _Log:
    recorder = _Log()
    monkeypatch.setattr(coord_jwks, "logger", recorder)
    return recorder


async def _within[T](awaitable: Awaitable[T], seconds: float = 2) -> T:
    """An await that can meet a blocked fetch, bounded so it fails, not hangs."""
    return await asyncio.wait_for(awaitable, seconds)


async def _settle() -> None:
    """Let every task that can run do so, without a timed sleep."""
    for _ in range(20):
        await asyncio.sleep(0)


async def _warm(client: _Client, private: Ed25519PrivateKey) -> None:
    await _within(client.verify_token(_token(private)))
    assert client.fetch_count == 1


# ---------------------------------------------------------------------------
# The configuration coord's client runs with
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "client",
    [
        pytest.param(coord_jwks.coord_jwks_client, id="process-wide"),
        pytest.param(CoordJWKSClient(coord_url="http://coord.test"), id="new"),
    ],
)
def test_coords_client_runs_with_the_planned_bounds(client: CoordJWKSClient) -> None:
    assert client._max_age_s == 3600
    assert client._refresh_after_s == 900
    assert client._fetch_wait_s == 5.0
    assert client._http_timeout_s == 10.0
    assert client._forced_cooldown_s == 30
    assert client._hold_off_without_set is True
    assert jwks_cache._FAILURE_MEMORY_S == 10.0


# ---------------------------------------------------------------------------
# The old set: refreshed in the background, served while refreshes fail
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_set_is_served_without_fetching_until_the_refresh_age(
    clock: _Clock,
) -> None:
    private, jwk = _keypair()
    client = _Client(jwk)
    await _warm(client, private)

    clock.advance(899)
    await _within(client.verify_token(_token(private)))
    await _settle()
    assert client.fetch_count == 1

    clock.advance(1)
    await _within(client.verify_token(_token(private)))
    await _settle()
    assert client.fetch_count == 2


@pytest.mark.asyncio
async def test_old_keys_keep_verifying_while_the_refresh_fails(
    clock: _Clock, log: _Log
) -> None:
    private, jwk = _keypair()
    client = _Client(jwk)
    await _warm(client, private)
    clock.advance(901)
    client.failure = _unreachable()

    # Before the refresh has failed, and after.
    claims = await _within(client.verify_token(_token(private)))
    assert claims["iss"] == "qontinui-coord"
    await _settle()
    assert client.fetch_count == 2
    claims = await _within(client.verify_token(_token(private)))
    assert claims["iss"] == "qontinui-coord"
    await _settle()
    assert client.fetch_count == 2, "no new fetch while the failure is under 10 s old"

    [(level, _, warning)] = [e for e in log.events if e[1].endswith("refresh_failed")]
    assert level == "warning"
    assert warning["jwks_age_s"] == 901
    assert warning["usable_for_s"] == 3600 - 901
    assert warning["failure"] == "CoordJWKSUnavailableError"
    assert warning["cause"] == "ConnectTimeout"
    assert warning["error"] == _TRANSPORT
    assert "coord_url" in warning and "coord_url_setting" in warning


@pytest.mark.asyncio
async def test_a_due_refresh_runs_once_in_the_background(
    clock: _Clock, log: _Log
) -> None:
    private, jwk = _keypair()
    client = _Client(jwk)
    await _warm(client, private)
    clock.advance(901)
    client.gate = asyncio.Event()

    tasks = [asyncio.create_task(client.verify_token(_token(private))) for _ in "12345"]
    try:
        await _settle()
        assert all(task.done() for task in tasks), "none waits for a due refresh"
        assert client.fetch_count == 2
    finally:
        client.gate.set()
    await _settle()
    assert [task.result()["iss"] for task in tasks] == ["qontinui-coord"] * 5
    assert [f["background"] for f in log.named("coord_jwks_fetched")] == [False, True]


@pytest.mark.asyncio
async def test_no_key_is_accepted_past_the_maximum_age(
    clock: _Clock, log: _Log
) -> None:
    private, jwk = _keypair()
    client = _Client(jwk)
    await _warm(client, private)
    client.failure = _unreachable()

    clock.advance(3599)
    claims = await _within(client.verify_token(_token(private)))
    assert claims["iss"] == "qontinui-coord"
    await _settle()
    assert client.fetch_count == 2

    clock.advance(1)  # 3600 s: the failure just recorded is the refusal
    with pytest.raises(CoordJWKSUnavailableError, match="transport"):
        await _within(client.verify_token(_token(private)))
    assert client.fetch_count == 2

    # With no failure remembered, the bound is met with one fetch, then refusal.
    client = _Client(jwk)
    await _warm(client, private)
    client.failure = _unreachable()
    clock.advance(3600)
    with pytest.raises(CoordJWKSUnavailableError, match="transport"):
        await _within(client.verify_token(_token(private)))
    assert client.fetch_count == 2
    # Only the first client's failure left a usable set behind it.
    assert len(log.named("coord_jwks_refresh_failed")) == 1


@pytest.mark.asyncio
async def test_a_sets_age_counts_from_the_start_of_its_fetch(clock: _Clock) -> None:
    private, jwk = _keypair()
    client = _Client(jwk)
    client.gate = asyncio.Event()
    first = asyncio.create_task(client.verify_token(_token(private)))
    await _settle()
    clock.advance(100)  # the fetch takes 100 s on the cache's clock
    client.gate.set()
    await _within(first)

    client.failure = _unreachable()
    clock.advance(3500)  # 3600 s after the fetch started, 3500 s after it ended
    with pytest.raises(CoordJWKSUnavailableError):
        await _within(client.verify_token(_token(private)))


@pytest.mark.asyncio
async def test_old_keys_still_refuse_a_bad_signature(clock: _Clock) -> None:
    private, jwk = _keypair()
    client = _Client(jwk)
    await _warm(client, private)
    clock.advance(901)
    client.failure = _unreachable()
    await _within(client.verify_token(_token(private)))
    await _settle()

    forged = _token(Ed25519PrivateKey.generate())  # the served kid, another key
    with pytest.raises(CoordTokenInvalidError, match="verification failed"):
        await _within(client.verify_token(forged))


# ---------------------------------------------------------------------------
# A failed fetch is remembered for 10 s
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_failed_fetch_is_remembered_for_ten_seconds(
    clock: _Clock, log: _Log
) -> None:
    """A cold client with nothing to fall back on refuses, and asks once."""
    private, jwk = _keypair()
    client = _Client(jwk)
    client.failure = _unreachable()

    for _ in range(5):
        with pytest.raises(CoordJWKSUnavailableError, match="transport") as raised:
            await _within(client.verify_token(_token(private)))
        assert isinstance(raised.value.__cause__, httpx.ConnectTimeout)
    assert client.fetch_count == 1

    clock.advance(9)
    with pytest.raises(CoordJWKSUnavailableError):
        await _within(client.verify_token(_token(private)))
    assert client.fetch_count == 1

    clock.advance(1)
    with pytest.raises(CoordJWKSUnavailableError):
        await _within(client.verify_token(_token(private)))
    assert client.fetch_count == 2
    assert log.named("coord_jwks_refresh_failed") == [], "no set to fall back on"


@pytest.mark.parametrize(
    "error",
    [
        pytest.param(RuntimeError("a double's error"), id="runtime-error"),
        pytest.param(httpx.InvalidURL("no host"), id="invalid-url"),
        pytest.param(CoordJWKSUnavailableError("a refused body"), id="refused-body"),
    ],
)
@pytest.mark.asyncio
async def test_whatever_a_fetch_raises_is_remembered(
    clock: _Clock, error: Exception
) -> None:
    private, jwk = _keypair()
    client = _Client(jwk)
    client.failure = error

    for _ in range(3):
        with pytest.raises(CoordJWKSUnavailableError, match=str(error)) as raised:
            await _within(client.verify_token(_token(private)))
    assert client.fetch_count == 1
    # A remembered refusal is chained to the error's cause, or, when the error
    # is of another type, to the error itself.
    cause = None if isinstance(error, CoordJWKSUnavailableError) else error
    assert raised.value.__cause__ is cause


# ---------------------------------------------------------------------------
# One verification waits at most fetch_wait_s; one fetch at most http_timeout_s
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_verification_stops_waiting_but_the_fetch_goes_on() -> None:
    private, jwk = _keypair()
    client = _Client(jwk, fetch_wait_s=0.2)
    client.gate = asyncio.Event()

    started = time.monotonic()
    with pytest.raises(CoordJWKSUnavailableError) as raised:
        await _within(client.verify_token(_token(private)))
    assert time.monotonic() - started < 1.0
    assert isinstance(raised.value.__cause__, TimeoutError)

    # Its timeout was not a failure of the fetch: a second verification joins
    # the fetch still in flight, which then fills the cache.
    second = asyncio.create_task(client.verify_token(_token(private)))
    await _settle()
    client.gate.set()
    claims = await _within(second)
    assert claims["iss"] == "qontinui-coord"
    assert client.fetch_count == 1


@pytest.mark.asyncio
async def test_the_wait_bound_covers_both_key_reads() -> None:
    """A cold read, then the forced one an unknown kid asks for: together they
    wait at most ``fetch_wait_s``, not that long each."""
    _, jwk = _keypair()
    client = _SlowThenSilentClient(jwk, fetch_wait_s=2.0)

    started = time.monotonic()
    with pytest.raises(CoordJWKSUnavailableError) as raised:
        await _within(client.verify_token(_unknown_kid_token()), 10)
    assert time.monotonic() - started < 2.8
    assert isinstance(raised.value.__cause__, TimeoutError)
    assert client.fetch_count == 2


class _SilentTransport(httpx.AsyncBaseTransport):
    """A connection that never answers, and enforces no per-phase timeout."""

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        await asyncio.Event().wait()
        raise AssertionError("unreachable")


@pytest.mark.asyncio
async def test_the_http_fetch_has_a_total_deadline(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    real_client = httpx.AsyncClient
    monkeypatch.setattr(
        "app.services.coord_jwks.httpx.AsyncClient",
        lambda **kwargs: real_client(transport=_SilentTransport(), **kwargs),
    )
    client = CoordJWKSClient(coord_url="https://coord.example.test", http_timeout_s=0.1)

    with pytest.raises(CoordJWKSUnavailableError) as raised:
        await _within(client._fetch_jwks())

    assert isinstance(raised.value.__cause__, TimeoutError)
    message = str(raised.value)
    assert "https://coord.example.test/coord/auth/jwks" in message
    assert "error_class=TimeoutError" in message


@pytest.mark.parametrize(
    "build",
    [
        pytest.param(
            lambda url: CoordJWKSClient(coord_url=url, http_timeout_s=3.0),
            id="coord",
        ),
        pytest.param(
            lambda url: CognitoJWKSClient(
                issuer=url, allowed_audiences=[], http_timeout_s=3.0
            ),
            id="cognito",
        ),
    ],
)
@pytest.mark.asyncio
async def test_a_server_that_never_answers_is_named_by_its_phase(
    monkeypatch: pytest.MonkeyPatch,
    build: Callable[[str], CoordJWKSClient | CognitoJWKSClient],
) -> None:
    """httpx's per-phase timeout runs out before the total deadline, so the log
    says which phase hung rather than a bare ``TimeoutError``."""
    for name in ("HTTP_PROXY", "ALL_PROXY", "http_proxy", "all_proxy"):
        monkeypatch.delenv(name, raising=False)

    async def silent(
        reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        try:
            await reader.read()  # until the client gives up and closes
        finally:
            writer.close()

    server = await asyncio.start_server(silent, "127.0.0.1", 0)
    async with server:
        port = server.sockets[0].getsockname()[1]
        client = build(f"http://127.0.0.1:{port}")
        with pytest.raises(client._unavailable_error) as raised:
            await _within(client._fetch_jwks(), 5)

    assert isinstance(raised.value.__cause__, httpx.ReadTimeout)
    assert "error_class=ReadTimeout" in str(raised.value)


# ---------------------------------------------------------------------------
# What the cache logs can be read in production
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("prefix", "module", "build"),
    [
        pytest.param(
            "coord",
            coord_jwks,
            lambda: CoordJWKSClient(coord_url="http://coord.test"),
            id="coord",
        ),
        pytest.param(
            "cognito",
            cognito_jwks,
            lambda: CognitoJWKSClient(issuer="http://pool.test", allowed_audiences=[]),
            id="cognito",
        ),
    ],
)
@pytest.mark.asyncio
async def test_no_field_a_key_cache_line_logs_is_redacted(
    monkeypatch: pytest.MonkeyPatch,
    prefix: str,
    module: ModuleType,
    build: Callable[[], CoordJWKSClient | CognitoJWKSClient],
) -> None:
    """The log sanitizer redacts by field name: any that contains "key" or
    "token", say."""
    recorder = _Log()
    monkeypatch.setattr(module, "logger", recorder)
    _, jwk = _keypair()
    answers: list[dict[str, Any] | Exception] = [
        {"keys": [jwk]},
        RuntimeError("no answer"),
        RuntimeError("no answer"),
    ]

    async def fetch() -> dict[str, Any]:
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    warm, cold = build(), build()
    for client in (warm, cold):
        monkeypatch.setattr(client, "_fetch_jwks", fetch)
    await _within(warm._read_jwks(force_refresh=False))
    for read in (
        warm._read_jwks(force_refresh=True),
        cold._read_jwks(force_refresh=False),
    ):
        with pytest.raises(warm._unavailable_error):
            await _within(read)

    assert [event for _, event, _ in recorder.events] == [
        f"{prefix}_jwks_fetched",
        f"{prefix}_jwks_refresh_failed",
        f"{prefix}_jwks_fetch_failed",
    ]
    for level, event, fields in recorder.events:
        shown = sanitize_event_dict(None, level, {"event": event, **fields})
        assert REDACTED_VALUE not in shown.values(), shown


# ---------------------------------------------------------------------------
# One fetch shared by every request that needs it
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_five_cold_requests_share_one_fetch_that_no_cancel_stops() -> None:
    private, jwk = _keypair()
    client = _Client(jwk)
    client.gate = asyncio.Event()

    tasks = [asyncio.create_task(client.verify_token(_token(private))) for _ in "12345"]
    await _settle()
    tasks[0].cancel()
    await _settle()
    # A cancelled wait is no failure: a later request joins the same fetch.
    late = asyncio.create_task(client.verify_token(_token(private)))
    await _settle()
    client.gate.set()

    results = await _within(asyncio.gather(*tasks[1:], late))
    assert [claims["iss"] for claims in results] == ["qontinui-coord"] * 5
    assert tasks[0].cancelled()
    assert client.fetch_count == 1


@pytest.mark.asyncio
async def test_each_waiter_on_a_failed_fetch_gets_its_own_refusal() -> None:
    """The task has one exception. Raised into every waiter, it would carry
    each request's frames, bearer included, on into the failure memory."""
    _, jwk = _keypair()
    client = _Client(jwk)
    client.gate = asyncio.Event()
    client.failure = RuntimeError("shared by the task")

    tasks = [asyncio.create_task(client.get_jwks()) for _ in range(2)]
    await _settle()
    client.gate.set()
    first, second = await _within(asyncio.gather(*tasks, return_exceptions=True))

    assert first is not second
    for refusal in (first, second):
        assert isinstance(refusal, CoordJWKSUnavailableError)
        assert refusal.__cause__ is client.failure


@pytest.mark.asyncio
async def test_a_forced_fetch_in_flight_does_not_delay_a_cached_kid() -> None:
    private, jwk = _keypair()
    client = _Client(jwk)
    await _warm(client, private)
    client.gate = asyncio.Event()

    unknown = asyncio.create_task(client.verify_token(_unknown_kid_token()))
    try:
        await _settle()
        assert client.fetch_count == 2
        claims = await _within(client.verify_token(_token(private)))
        assert claims["iss"] == "qontinui-coord"
        assert not unknown.done()
    finally:
        client.gate.set()
    with pytest.raises(CoordTokenForeignIssuerError):
        await _within(unknown)


def _frames_the_failure_keeps(client: _Client) -> set[str]:
    """The functions whose frames, locals included, the failure keeps alive."""
    assert client._failure is not None
    held: set[str] = set()
    traceback = client._failure.error.__traceback__
    while traceback is not None:
        frame: FrameType | None = traceback.tb_frame
        while frame is not None:
            held.add(frame.f_code.co_name)
            frame = frame.f_back
        traceback = traceback.tb_next
    assert "_fetch" in held, "the walk reached the fetch's own frames"
    return held


@pytest.mark.asyncio
async def test_the_remembered_failure_holds_no_request_frame(clock: _Clock) -> None:
    """A traceback keeps its frames, and their callers, alive with their locals.
    The failure is kept until a later fetch succeeds, so a frame of a request
    that waited for it, or was refused from it, would keep that request's
    bearer in memory."""
    private, jwk = _keypair()

    # Refused by the fetch itself, then from memory on a cold client.
    cold = _Client(jwk)
    cold.failure = _unreachable()
    for _ in range(2):
        with pytest.raises(CoordJWKSUnavailableError):
            await _within(cold.verify_token(_token(private)))
        assert "verify_token" not in _frames_the_failure_keeps(cold)
    assert cold.fetch_count == 1

    # A kid the set lacks: by a forced fetch, from memory, then inside the
    # forced cooldown once the memory has run out.
    warm = _Client(jwk)
    await _warm(warm, private)
    warm.failure = _unreachable()
    for seconds_later in (0, 0, 10):
        clock.advance(seconds_later)
        with pytest.raises(CoordJWKSUnavailableError):
            await _within(warm.verify_token(_unknown_kid_token()))
        assert "verify_token" not in _frames_the_failure_keeps(warm)
    assert warm.fetch_count == 2


class _Bearer:
    """Stands in for what a request's context carries."""


_REQUEST_STATE: ContextVar[_Bearer] = ContextVar("_REQUEST_STATE")


@pytest.mark.asyncio
async def test_a_remembered_timeout_keeps_no_request_context(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A ``TimeoutError``'s frames hold its ``asyncio.Timeout``, which holds the
    fetch task and so the context the task runs in."""
    real_client = httpx.AsyncClient
    monkeypatch.setattr(
        "app.services.coord_jwks.httpx.AsyncClient",
        lambda **kwargs: real_client(transport=_SilentTransport(), **kwargs),
    )
    client = CoordJWKSClient(coord_url="https://coord.example.test", http_timeout_s=0.1)
    state: list[weakref.ref[_Bearer]] = []

    async def request() -> None:
        _REQUEST_STATE.set(_Bearer())
        state.append(weakref.ref(_REQUEST_STATE.get()))
        with pytest.raises(CoordJWKSUnavailableError):
            await client.get_jwks()

    await _within(asyncio.create_task(request()))
    await _settle()
    gc.collect()

    assert client._failure is not None, "the failure is still remembered"
    assert state[0]() is None


@pytest.mark.asyncio
async def test_a_failure_with_no_set_is_logged_after_its_waiter_gave_up(
    log: _Log,
) -> None:
    """The waiter's refusal says only that the wait ran out, so without this
    line nothing would say why the fetch failed."""
    private, jwk = _keypair()
    client = _Client(jwk, fetch_wait_s=0.05)
    client.gate = asyncio.Event()
    client.failure = _unreachable()
    with pytest.raises(CoordJWKSUnavailableError):
        await _within(client.verify_token(_token(private)))
    assert log.named("coord_jwks_fetch_failed") == []

    client.gate.set()
    await _settle()

    [fields] = log.named("coord_jwks_fetch_failed")
    assert fields["cause"] == "ConnectTimeout"
    assert log.named("coord_jwks_refresh_failed") == []


class _Unbounded(jwks_cache.JWKSCache[CoordJWKSUnavailableError]):
    """A cache whose sets have no maximum age, unlike coord's."""

    _unavailable_error = CoordJWKSUnavailableError

    def __init__(self, *, refresh_after_s: float | None) -> None:
        super().__init__(
            max_age_s=None,
            refresh_after_s=refresh_after_s,
            fetch_wait_s=5.0,
            forced_cooldown_s=30,
        )
        self.fetch_count = 0
        self.failure: Exception | None = None
        self.usable_for: list[float | None] = []

    async def _load_jwks(self) -> dict[str, Any]:
        self.fetch_count += 1
        if self.failure is not None:
            raise self.failure
        return {"keys": []}

    def _on_fetched(
        self, jwks: dict[str, Any], *, forced: bool, background: bool
    ) -> None:
        pass

    def _on_refresh_failed(
        self,
        refusal: CoordJWKSUnavailableError,
        *,
        keys_age_s: float,
        usable_for_s: float | None,
    ) -> None:
        self.usable_for.append(usable_for_s)

    def _on_fetch_failed(self, refusal: CoordJWKSUnavailableError) -> None:
        pass


_TEN_DAYS_S = 10 * 24 * 3600


@pytest.mark.asyncio
async def test_without_a_maximum_age_a_set_stays_usable(clock: _Clock) -> None:
    client = _Unbounded(refresh_after_s=900)
    jwks = await _within(client._read_jwks(force_refresh=False))
    client.failure = _unreachable()
    clock.advance(_TEN_DAYS_S)

    for _ in range(2):
        assert await _within(client._read_jwks(force_refresh=False)) is jwks
        await _settle()

    assert client.fetch_count == 2
    assert client.usable_for == [None], "a set with no maximum age has no time left"


@pytest.mark.asyncio
async def test_without_a_refresh_age_a_usable_set_fetches_nothing(
    clock: _Clock,
) -> None:
    client = _Unbounded(refresh_after_s=None)
    jwks = await _within(client._read_jwks(force_refresh=False))
    clock.advance(_TEN_DAYS_S)

    assert await _within(client._read_jwks(force_refresh=False)) is jwks
    await _settle()

    assert client.fetch_count == 1


# ---------------------------------------------------------------------------
# The unknown-kid path
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_an_unknown_kid_forces_a_fetch_at_most_once_per_30_s(
    clock: _Clock,
) -> None:
    private, jwk = _keypair()
    client = _Client(jwk)
    await _warm(client, private)

    for _ in range(3):
        with pytest.raises(CoordTokenForeignIssuerError):
            await _within(client.verify_token(_unknown_kid_token()))
    assert client.fetch_count == 2

    clock.advance(29)
    with pytest.raises(CoordTokenForeignIssuerError):
        await _within(client.verify_token(_unknown_kid_token()))
    assert client.fetch_count == 2

    clock.advance(1)
    with pytest.raises(CoordTokenForeignIssuerError):
        await _within(client.verify_token(_unknown_kid_token()))
    assert client.fetch_count == 3


@pytest.mark.asyncio
async def test_an_unknown_kid_joins_the_fetch_in_flight_without_using_a_forced_one(
    clock: _Clock,
) -> None:
    private, jwk = _keypair()
    rotated, rotated_jwk = _keypair(_ROTATED_KID)
    client = _Client(jwk)
    await _warm(client, private)
    clock.advance(901)
    client.gate = asyncio.Event()

    await _within(client.verify_token(_token(private)))  # starts the refresh
    waiting = asyncio.create_task(client.verify_token(_token(rotated, _ROTATED_KID)))
    await _settle()
    assert not waiting.done()
    client.jwks = {"keys": [jwk, rotated_jwk]}
    client.gate.set()
    assert (await _within(waiting))["iss"] == "qontinui-coord"
    assert client.fetch_count == 2

    # Joining stamped no forced fetch, so the next unknown kid may force one.
    client.gate = None
    with pytest.raises(CoordTokenForeignIssuerError):
        await _within(client.verify_token(_unknown_kid_token()))
    assert client.fetch_count == 3


@pytest.mark.asyncio
async def test_an_unknown_kid_joins_the_fetch_in_flight_within_the_cooldown(
    clock: _Clock,
) -> None:
    """Right after a forced fetch failed, a refresh already running is still
    the answer to wait for."""
    private, jwk = _keypair()
    rotated, rotated_jwk = _keypair(_ROTATED_KID)
    client = _Client(jwk)
    await _warm(client, private)
    clock.advance(890)
    client.failure = _unreachable()
    with pytest.raises(CoordJWKSUnavailableError):
        await _within(client.verify_token(_unknown_kid_token()))

    clock.advance(15)  # set 905 s old, forced fetch and its failure 15 s old
    client.failure = None
    client.jwks = {"keys": [jwk, rotated_jwk]}
    client.gate = asyncio.Event()
    await _within(client.verify_token(_token(private)))  # starts the refresh
    waiting = asyncio.create_task(client.verify_token(_token(rotated, _ROTATED_KID)))
    await _settle()
    client.gate.set()
    assert (await _within(waiting))["iss"] == "qontinui-coord"
    assert client.fetch_count == 3


@pytest.mark.asyncio
async def test_an_unknown_kid_is_unavailable_after_a_failed_refresh(
    clock: _Clock,
) -> None:
    """The backend could not ask, so "foreign key" would be a guess."""
    private, jwk = _keypair()
    client = _Client(jwk)
    await _warm(client, private)
    clock.advance(901)
    client.failure = _unreachable()
    await _within(client.verify_token(_token(private)))
    await _settle()
    assert client.fetch_count == 2

    with pytest.raises(CoordJWKSUnavailableError, match="transport"):
        await _within(client.verify_token(_unknown_kid_token()))
    assert client.fetch_count == 2, "no forced fetch inside the failure window"


@pytest.mark.asyncio
async def test_an_unknown_kid_is_unavailable_while_the_last_fetch_failed(
    clock: _Clock,
) -> None:
    private, jwk = _keypair()
    client = _Client(jwk)
    await _warm(client, private)
    client.failure = _unreachable()

    for _ in range(2):  # the forced fetch, then the memory of its failure
        with pytest.raises(CoordJWKSUnavailableError):
            await _within(client.verify_token(_unknown_kid_token()))
    assert client.fetch_count == 2

    clock.advance(15)  # past the memory, inside the forced cooldown
    with pytest.raises(CoordJWKSUnavailableError):
        await _within(client.verify_token(_unknown_kid_token()))
    assert (await _within(client.verify_token(_token(private))))["iss"]
    assert client.fetch_count == 2

    clock.advance(16)  # past the cooldown: ask again
    with pytest.raises(CoordJWKSUnavailableError):
        await _within(client.verify_token(_unknown_kid_token()))
    assert client.fetch_count == 3


@pytest.mark.asyncio
async def test_a_successful_fetch_clears_the_failure(clock: _Clock) -> None:
    private, jwk = _keypair()
    client = _Client(jwk)
    await _warm(client, private)
    clock.advance(890)
    client.failure = _unreachable()
    with pytest.raises(CoordJWKSUnavailableError):
        await _within(client.verify_token(_unknown_kid_token()))

    clock.advance(15)
    client.failure = None
    await _within(client.verify_token(_token(private)))  # the refresh succeeds
    await _settle()
    assert client.fetch_count == 3
    with pytest.raises(CoordTokenForeignIssuerError):
        await _within(client.verify_token(_unknown_kid_token()))
    assert client.fetch_count == 3


@pytest.mark.asyncio
async def test_a_kid_miss_inside_the_failure_window_does_not_use_the_forced_fetch(
    clock: _Clock,
) -> None:
    private, jwk = _keypair()
    rotated, rotated_jwk = _keypair(_ROTATED_KID)
    client = _Client(jwk)
    await _warm(client, private)
    client.failure = _unreachable()
    with pytest.raises(CoordJWKSUnavailableError):
        await _within(client.verify_token(_unknown_kid_token()))  # forced, fails

    clock.advance(5)
    with pytest.raises(CoordJWKSUnavailableError):
        await _within(client.verify_token(_token(rotated, _ROTATED_KID)))
    assert client.fetch_count == 2

    clock.advance(26)  # 31 s after the forced fetch, 26 s after that miss
    client.failure = None
    client.jwks = {"keys": [jwk, rotated_jwk]}
    claims = await _within(client.verify_token(_token(rotated, _ROTATED_KID)))
    assert claims["iss"] == "qontinui-coord"
    assert client.fetch_count == 3


@pytest.mark.asyncio
async def test_the_fetched_line_says_what_drove_the_fetch(
    clock: _Clock, log: _Log
) -> None:
    private, jwk = _keypair()
    client = _Client(jwk)
    await _warm(client, private)
    clock.advance(901)
    await _within(client.verify_token(_token(private)))
    await _settle()
    with pytest.raises(CoordTokenForeignIssuerError):
        await _within(client.verify_token(_unknown_kid_token()))

    assert [
        (f["forced"], f["background"], f["ttl_s"])
        for f in log.named("coord_jwks_fetched")
    ] == [(False, False, 3600), (False, True, 3600), (True, False, 3600)]


# ---------------------------------------------------------------------------
# SingleFlight: the cases no client reaches
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_finished_task_is_not_handed_out_again() -> None:
    flight: SingleFlight[str, str] = SingleFlight()

    async def answer() -> str:
        return "done"

    first = flight.start("k", answer)
    await asyncio.sleep(0)  # it has finished; its done callback has not run
    assert first.done()
    second = flight.start("k", answer)
    assert second is not first
    assert await _within(second) == "done"


@pytest.mark.asyncio
async def test_a_disowned_task_finishing_leaves_the_current_one_in_flight() -> None:
    flight: SingleFlight[str, bool] = SingleFlight()
    release = asyncio.Event()
    old = flight.start("k", release.wait)
    await _settle()
    flight.clear()
    current = flight.start("k", lambda: asyncio.Event().wait())
    release.set()
    await _within(old)
    await _settle()
    assert flight.running("k") is current
    current.cancel()
    await _settle()


@pytest.mark.asyncio
async def test_a_cancelled_flight_is_dropped_without_a_loop_error() -> None:
    loop = asyncio.get_running_loop()
    errors: list[dict[str, Any]] = []
    previous = loop.get_exception_handler()
    loop.set_exception_handler(lambda _loop, context: errors.append(context))
    try:
        flight: SingleFlight[str, bool] = SingleFlight()
        task = flight.start("k", lambda: asyncio.Event().wait())
        await _settle()
        task.cancel()
        await _settle()
        assert flight.running("k") is None
        assert errors == []
    finally:
        loop.set_exception_handler(previous)


def test_a_task_of_another_event_loop_is_not_joined() -> None:
    flight: SingleFlight[str, str] = SingleFlight()

    async def never() -> str:
        await asyncio.Event().wait()
        return "old"

    async def fresh() -> str:
        return "new"

    async def start_never() -> asyncio.Task[str]:
        return flight.start("k", never)

    async def join() -> str:
        return await asyncio.wait_for(flight.start("k", fresh), 2)

    old_loop = asyncio.new_event_loop()
    try:
        stuck = old_loop.run_until_complete(start_never())
        try:
            assert asyncio.run(join()) == "new"
        finally:
            stuck.cancel()
            old_loop.run_until_complete(asyncio.wait([stuck]))
    finally:
        old_loop.close()
