"""The in-house client-telemetry ingest and coord's window read.

Phase 5 (W1) of plan
``2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry``.
The plan's numbered tests, by name:

1. ``test_the_beacons_post_is_stored_and_the_same_page_load_adds_up``, in
   ``tests/test_client_telemetry_population.py``
2. ``test_an_opted_out_event_stores_nothing``
3. ``test_free_text_is_never_stored``
4. ``test_the_origin_rule_refuses_an_absent_a_foreign_and_a_mismatched_origin``
5. ``test_a_body_over_16_kib_is_refused_before_it_is_parsed`` and
   ``test_a_text_plain_json_body_is_accepted``
6. ``test_the_1001st_post_in_a_minute_is_refused_on_the_global_bucket`` (the
   plan's 601st: D9's sizing check raised the limit to 1000)
7. ``test_no_address_leaves_an_ingest_request``, and for Sentry (which plan D6
   does not list; review found it) the ``*sentry*`` tests beside it
8. ``test_coords_window_read_admits_only_its_observer_token``, in
   ``tests/test_client_telemetry_population.py``
9. ``test_the_memory_routes_refuse_the_observer_subject``
10. ``test_prune_deletes_rows_past_seven_days_and_keeps_the_rest``
11. the ``global`` case of
    ``tests/middleware/test_rate_limit_refusal_names_its_lane.py``.

The requests run through the REAL app (``app.main.app``), so the body cap, the
middleware stack and the error handlers are the production ones; only the
database dependency is pointed at the test's session. The table has no model,
so ``Base.metadata`` does not build it: each test runs the real revision's
``upgrade()`` inside its own rolled-back transaction, and nothing outlives the
test. ``_Server`` stands in for uvicorn, which is not in the loop under
``ASGITransport``: it logs the ``uvicorn.access`` line uvicorn's h11 protocol
logs for the same request, through the same logger and its installed filters.
"""

from __future__ import annotations

import base64
import json
import logging
import re
import time
from collections.abc import AsyncIterator, Callable, Iterator
from dataclasses import dataclass
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import httpx
import jwt as pyjwt
import pytest
import pytest_asyncio
import structlog
from alembic.migration import MigrationContext
from alembic.operations import Operations
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi import HTTPException
from fastapi.security import HTTPAuthorizationCredentials
from limits import parse
from slowapi.errors import RateLimitExceeded
from slowapi.wrappers import Limit
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.types import ASGIApp, Message, Receive, Scope, Send
from structlog.testing import capture_logs
from uvicorn.protocols.utils import get_client_addr, get_path_with_query_string

from app.api.deps import get_async_db
from app.api.v1.endpoints import client_telemetry as ct
from app.api.v1.endpoints import memory as memory_ep
from app.core import sentry_config
from app.core.log_sanitizer import CLIENT_TELEMETRY_INGEST_PATH
from app.middleware import logging_middleware
from app.middleware.rate_limit import user_limiter
from app.services import client_telemetry_store as store
from app.services.coord_jwks import CoordJWKSClient, CoordJWKSUnavailableError
from tests._alembic_harness import backend_root, load_revision_module

INGEST = "/api/v1/client-telemetry/events"
WINDOW = "/api/v1/client-telemetry/window"
#: Allowed by the test settings' BACKEND_CORS_ORIGIN_REGEX (tests/conftest.py).
ORIGIN = "https://qontinui.io"
#: The test client's socket peer: a documentation address that nothing else in
#: a log line could contain by accident.
PEER = ("198.51.100.23", 4711)
FORWARDED = "203.0.113.7"

MIGRATION = (
    backend_root() / "alembic" / "versions" / "clienttel_inhouse_01_minute_buckets.py"
)
TYPES_TS = backend_root().parent / "frontend" / "src" / "lib" / "telemetry" / "types.ts"


# ---------------------------------------------------------------------------
# Substrate
# ---------------------------------------------------------------------------


def _create_table(sync_session: Any) -> None:
    """Run the revision's own ``upgrade()`` on the test's connection."""
    module = load_revision_module(MIGRATION, "clienttel_inhouse_01_under_test")
    context = MigrationContext.configure(sync_session.connection())
    with Operations.context(context):
        module.upgrade()


@pytest_asyncio.fixture
async def telemetry_db(async_db_session: AsyncSession) -> AsyncSession:
    await async_db_session.run_sync(_create_table)
    return async_db_session


class _Server:
    """Runs the app, then logs the access line uvicorn logs for the request:
    ``h11_impl`` calls ``access_logger.info('%s - "%s %s HTTP/%s" %d', ...)``
    with these five values once the response has been sent."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        status = 0

        async def recording_send(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = int(message["status"])
            await send(message)

        await self.app(scope, receive, recording_send)
        if scope["type"] == "http":
            logging.getLogger("uvicorn.access").info(
                '%s - "%s %s HTTP/%s" %d',
                get_client_addr(scope),
                scope["method"],
                get_path_with_query_string(scope),
                scope["http_version"],
                status,
            )


@pytest_asyncio.fixture
async def client(telemetry_db: AsyncSession) -> AsyncIterator[httpx.AsyncClient]:
    from app.main import app

    async def _db() -> AsyncIterator[AsyncSession]:
        yield telemetry_db

    app.dependency_overrides[get_async_db] = _db
    try:
        transport = httpx.ASGITransport(app=_Server(app), client=PEER)
        async with httpx.AsyncClient(
            transport=transport, base_url="http://testserver"
        ) as c:
            yield c
    finally:
        app.dependency_overrides.pop(get_async_db, None)


@pytest.fixture(autouse=True)
def _fresh_ingest_bucket() -> Iterator[None]:
    """The limiter's test harness (as in
    ``tests/middleware/test_rate_limit_refusal_names_its_lane.py``): every
    bucket starts empty, so one test's posts never spend another's limit."""
    user_limiter.reset()
    yield
    user_limiter.reset()


def _event(**overrides: Any) -> dict[str, Any]:
    event: dict[str, Any] = {
        "kind": "page_view",
        "surface": "web",
        "origin": ORIGIN,
        "release": "rel-1",
        "route_template": "/projects/:id",
        "session_hash": "0000000a",
        "count": 1,
        "sample_rate": 1,
    }
    event.update(overrides)
    return event


async def _post(
    client: httpx.AsyncClient,
    body: Any,
    *,
    headers: dict[str, str] | None = None,
    path: str = INGEST,
) -> httpx.Response:
    sent = {"Content-Type": "application/json", "Origin": ORIGIN}
    sent.update(headers or {})
    return await client.post(
        path,
        content=body if isinstance(body, bytes) else json.dumps(body),
        headers={k: v for k, v in sent.items() if v},
    )


async def _rows(db: AsyncSession) -> list[dict[str, Any]]:
    result = await db.execute(
        text(f"SELECT * FROM {store.TABLE} ORDER BY kind, session_hash, bucket_start")
    )
    return [dict(row._mapping) for row in result]


# ---------------------------------------------------------------------------
# 1-3: what the ingest stores
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_page_views_weight_is_count_over_sample_rate_and_an_incidents_is_count(
    client: httpx.AsyncClient, telemetry_db: AsyncSession
) -> None:
    assert (await _post(client, _event(sample_rate=0.25))).status_code == 204
    incident = _event(kind="console_error", sample_rate=0.25, count=3)
    assert (await _post(client, incident)).status_code == 204

    weights = {row["kind"]: row["weight"] for row in await _rows(telemetry_db)}
    assert weights == {"console_error": 3.0, "page_view": 4.0}


@pytest.mark.asyncio
async def test_a_page_view_at_the_sample_rate_floor_weighs_at_most_1e5(
    client: httpx.AsyncClient, telemetry_db: AsyncSession
) -> None:
    """D4's floor, one page load in a hundred, is the lowest rate accepted,
    so the most one anonymous event adds to ``estimated_sessions`` is a
    full count over it. (Just below the floor is refused; see the invalid
    field test.)"""
    response = await _post(client, _event(sample_rate=0.01, count=1000))
    assert response.status_code == 204, response.text

    assert [row["weight"] for row in await _rows(telemetry_db)] == [pytest.approx(1e5)]


@pytest.mark.asyncio
async def test_an_opted_out_event_stores_nothing(
    client: httpx.AsyncClient, telemetry_db: AsyncSession
) -> None:
    response = await _post(client, _event(opt_out=True))
    assert response.status_code == 204
    assert await _rows(telemetry_db) == []


@pytest.mark.asyncio
async def test_free_text_is_never_stored(
    client: httpx.AsyncClient, telemetry_db: AsyncSession
) -> None:
    secret = "secret-text-123"
    response = await _post(
        client,
        _event(
            kind="console_error",
            error_message_norm=secret,
            error_name=secret,
            stack_top=[{"symbol": secret, "file": secret, "line": 1}],
            request_path_tmpl=f"/{secret}",
            browser_family=secret,
            client_ts=secret,
            event_id=secret,
            http_status=500,
        ),
    )
    assert response.status_code == 204, response.text

    counts = (
        await telemetry_db.execute(
            text(
                f"SELECT count(*) AS total, "
                f"count(*) FILTER (WHERE row_to_json(t)::text LIKE :needle) AS leaked "
                f"FROM {store.TABLE} AS t"
            ),
            {"needle": f"%{secret}%"},
        )
    ).one()
    assert counts.total == 1
    assert counts.leaked == 0


@pytest.mark.asyncio
async def test_route_template_loses_its_query_and_fragment(
    client: httpx.AsyncClient, telemetry_db: AsyncSession
) -> None:
    response = await _post(
        client, _event(route_template="/projects/:id?tab=files#readme")
    )
    assert response.status_code == 204, response.text
    assert [row["route_template"] for row in await _rows(telemetry_db)] == [
        "/projects/:id"
    ]


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("kind", "page_load"),
        ("surface", "x" * 33),
        ("surface", "user@example.com"),
        # The same, percent-encoded one to three times.
        ("surface", "user%40example.com"),
        ("release", "user%40example.com"),
        ("route_template", "/users/someone%40example.com"),
        ("route_template", "/users/someone%2540example.com"),
        ("route_template", "/users/someone%252540example.com"),
        # A NUL would fail Postgres's text INSERT as a 500; no control
        # character belongs in these fields.
        ("surface", "web\x00"),
        ("surface", "web\n"),
        ("release", "rel-1\x00"),
        ("route_template", "/projects/:id\x00"),
        ("route_template", "/projects/\t:id"),
        # A C1 control, and the two separators a line-oriented reader of the
        # window splits on.
        ("surface", "web\x85"),
        ("release", "rel-1\u2028"),
        ("route_template", "/projects/\u2029:id"),
        ("release", "r" * 101),
        ("route_template", "/users/someone@example.com"),
        ("route_template", "/" + "a" * 200),
        ("request_host", "API.example.test"),
        ("request_host", "api.example.test/path"),
        ("request_host", "api.example.test:65536"),
        # IPv6 comes bracketed from a browser, or it is not a host.
        ("request_host", "2001:db8::1"),
        ("request_host", "[2001:db8::1"),
        ("failure_class", "teapot"),
        ("session_hash", "0000000A"),
        ("session_hash", "123456789"),
        ("count", 0),
        ("count", 1001),
        ("sample_rate", 0),
        ("sample_rate", 1e-7),
        # Below D4's floor of one page load in a hundred.
        ("sample_rate", 0.0099),
        ("sample_rate", 1.5),
    ],
)
@pytest.mark.asyncio
async def test_an_invalid_field_is_refused_without_echoing_it(
    client: httpx.AsyncClient, telemetry_db: AsyncSession, field: str, value: Any
) -> None:
    """(An invalid ``origin`` never reaches validation: one that is not an
    origin cannot equal the page origin, so step 2 answers 403 first.)"""
    response = await _post(client, _event(**{field: value}))
    assert response.status_code == 422, response.text
    payload = response.json()
    assert payload["error"] == "telemetry_event_invalid"
    assert field in {detail["field"] for detail in payload["details"]}
    if isinstance(value, str) and len(value) > 3:
        # Decoded as well as raw: JSON escapes a control character, so an
        # echoed one never appears in the raw text as itself.
        assert not [s for s in _strings_in(payload) if value in s]
        assert value not in response.text
    assert await _rows(telemetry_db) == []


@pytest.mark.parametrize(
    "host",
    [
        "api.example.test",
        "localhost:3001",
        "api.example.test:65535",
        "[::1]:3001",
        "[2001:db8::1]",
        # A container's name: no valid host name, but a page that calls one has
        # been given a wrong address, which is what the beacon is there to report.
        "backend_api:8000",
    ],
)
@pytest.mark.asyncio
async def test_a_host_the_ingest_takes_is_stored_unchanged(
    client: httpx.AsyncClient, telemetry_db: AsyncSession, host: str
) -> None:
    """A refused host would lose the whole incident, so the beacon sends no other
    kind (``inhouse-target.ts``)."""
    response = await _post(client, _event(kind="fetch_failure", request_host=host))
    assert response.status_code == 204, response.text
    assert [row["request_host"] for row in await _rows(telemetry_db)] == [host]


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("surface", "web\ud800"),
        ("release", "rel-1\udfff"),
        ("route_template", "/projects/\ud800:id"),
        ("request_host", "api.example.test\udbff"),
    ],
)
@pytest.mark.asyncio
async def test_a_lone_surrogate_is_refused_by_the_ingests_own_validator(
    client: httpx.AsyncClient, telemetry_db: AsyncSession, field: str, value: str
) -> None:
    """A lone surrogate arrives as JSON's ``\\uD800`` escape, and UTF-8 cannot
    encode it, so a stored one would fail the INSERT as a 500 whose text quotes
    it. The ingest's validator refuses it in every text field. The refusal is
    its own (``value_error``), not pydantic's ``string_unicode``, which a field
    pydantic does not constrain never raises. (``origin`` is the next test.)"""
    body = json.dumps(_event(**{field: value}))
    assert "\\ud" in body
    response = await _post(client, body.encode("ascii"))
    assert response.status_code == 422, response.text
    payload = response.json()
    assert payload["error"] == "telemetry_event_invalid"
    assert {"field": field, "type": "value_error"} in payload["details"]
    assert await _rows(telemetry_db) == []


@pytest.mark.asyncio
async def test_a_lone_surrogate_in_the_origin_is_refused_before_validation(
    client: httpx.AsyncClient, telemetry_db: AsyncSession
) -> None:
    """An origin carrying one is not the page origin the event came from, so
    step 2 answers 403, as for any origin it cannot match."""
    response = await _post(client, _event(origin=f"{ORIGIN}\ud800"))
    assert response.status_code == 403, response.text
    assert response.json()["error"] == "telemetry_origin_mismatch"
    assert await _rows(telemetry_db) == []


def _strings_in(decoded: Any) -> Iterator[str]:
    """Every string in a decoded JSON value, its keys included."""
    if isinstance(decoded, str):
        yield decoded
    elif isinstance(decoded, dict):
        for key, item in decoded.items():
            yield key
            yield from _strings_in(item)
    elif isinstance(decoded, list):
        for item in decoded:
            yield from _strings_in(item)


@pytest.mark.asyncio
async def test_a_web_vital_needs_its_name_and_rating(
    client: httpx.AsyncClient, telemetry_db: AsyncSession
) -> None:
    missing = await _post(client, _event(kind="web_vital", vital_name="LCP"))
    assert missing.status_code == 422, missing.text
    stored = await _post(
        client, _event(kind="web_vital", vital_name="INP", vital_rating="poor")
    )
    assert stored.status_code == 204, stored.text
    rows = await _rows(telemetry_db)
    assert [(r["vital_name"], r["vital_rating"]) for r in rows] == [("INP", "poor")]


@pytest.mark.asyncio
async def test_a_body_that_is_not_one_json_object_is_a_400(
    client: httpx.AsyncClient, telemetry_db: AsyncSession
) -> None:
    for body in (b"not json", b"[1, 2]", b'{"count": NaN}', b"\xff\xfe"):
        response = await _post(client, body)
        assert response.status_code == 400, (body, response.text)
        assert response.json()["error"] == "telemetry_event_invalid_json"
    assert await _rows(telemetry_db) == []


@pytest.mark.asyncio
async def test_a_body_its_caller_cut_off_is_a_400_and_logs_no_error(
    telemetry_db: AsyncSession,
) -> None:
    """A caller that sends part of a body and disconnects gets the 400 FastAPI
    gives a declared body it could not read. Read unguarded it was a 500 and an
    ERROR line, which a script could write a thousand times a minute."""
    from app.main import app

    async def _db() -> AsyncIterator[AsyncSession]:
        yield telemetry_db

    pending: list[Message] = [
        {"type": "http.request", "body": b'{"kind": "page_v', "more_body": True}
    ]

    async def receive() -> Message:
        return pending.pop(0) if pending else {"type": "http.disconnect"}

    sent: list[Message] = []

    async def send(message: Message) -> None:
        sent.append(message)

    scope: Scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "server": ("testserver", 80),
        "client": PEER,
        "root_path": "",
        "path": INGEST,
        "raw_path": INGEST.encode(),
        "query_string": b"",
        "headers": [
            (b"host", b"testserver"),
            (b"content-type", b"application/json"),
            (b"content-length", b"200"),
            (b"origin", ORIGIN.encode()),
        ],
    }
    app.dependency_overrides[get_async_db] = _db
    try:
        with capture_logs() as logs:
            await app(scope, receive, send)
    finally:
        app.dependency_overrides.pop(get_async_db, None)
    (start,) = [m for m in sent if m["type"] == "http.response.start"]
    assert start["status"] == 400
    body = b"".join(
        m.get("body", b"") for m in sent if m["type"] == "http.response.body"
    )
    assert json.loads(body)["error"] == "telemetry_event_incomplete"
    assert [line for line in logs if line["log_level"] in ("error", "critical")] == []
    assert await _rows(telemetry_db) == []


# ---------------------------------------------------------------------------
# 4: the Origin rule
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_origin_rule_refuses_an_absent_a_foreign_and_a_mismatched_origin(
    client: httpx.AsyncClient, telemetry_db: AsyncSession
) -> None:
    absent = await _post(client, _event(), headers={"Origin": ""})
    foreign = await _post(
        client, _event(), headers={"Origin": "https://evil.example.com"}
    )
    mismatched = await _post(
        client, _event(origin="https://app.qontinui.io"), headers={"Origin": ORIGIN}
    )
    assert absent.status_code == 403, absent.text
    assert absent.json()["error"] == "telemetry_origin_refused"
    assert foreign.status_code == 403, foreign.text
    assert foreign.json()["error"] == "telemetry_origin_refused"
    assert mismatched.status_code == 403, mismatched.text
    assert mismatched.json()["error"] == "telemetry_origin_mismatch"
    assert await _rows(telemetry_db) == []

    # The control: the Referer's origin stands in for an absent Origin, and a
    # bare host names the same origin as https://<host>.
    via_referer = await _post(
        client,
        _event(origin="qontinui.io"),
        headers={"Origin": "", "Referer": "https://qontinui.io/projects/7?tab=1"},
    )
    assert via_referer.status_code == 204, via_referer.text
    assert [row["origin"] for row in await _rows(telemetry_db)] == [ORIGIN]


# ---------------------------------------------------------------------------
# 5: the body cap
# ---------------------------------------------------------------------------


def _oversized_body() -> bytes:
    return json.dumps(_event(padding="x" * (16 * 1024))).encode()


@pytest.mark.asyncio
async def test_a_body_over_16_kib_is_refused_before_it_is_parsed(
    client: httpx.AsyncClient, telemetry_db: AsyncSession
) -> None:
    body = _oversized_body()
    declared = await _post(client, body)
    assert declared.status_code == 413, declared.text
    assert declared.json()["error"] == "telemetry_event_too_large"
    assert declared.json()["message"] == "A telemetry event can be at most 16 KiB."

    async def chunks() -> AsyncIterator[bytes]:
        for start in range(0, len(body), 4096):
            yield body[start : start + 4096]

    chunked = await client.post(
        INGEST,
        content=chunks(),
        headers={"Content-Type": "application/json", "Origin": ORIGIN},
    )
    assert "content-length" not in {k.lower() for k in chunked.request.headers}
    assert chunked.status_code == 413, chunked.text
    assert chunked.json()["error"] == "telemetry_event_too_large"
    assert await _rows(telemetry_db) == []


@pytest.mark.asyncio
async def test_a_text_plain_json_body_is_accepted(
    client: httpx.AsyncClient, telemetry_db: AsyncSession
) -> None:
    response = await _post(
        client, _event(), headers={"Content-Type": "text/plain;charset=UTF-8"}
    )
    assert response.status_code == 204, response.text
    assert len(await _rows(telemetry_db)) == 1


# ---------------------------------------------------------------------------
# 6: the constant-key rate limit
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_1001st_post_in_a_minute_is_refused_on_the_global_bucket(
    client: httpx.AsyncClient, telemetry_db: AsyncSession
) -> None:
    assert ct.CLIENT_TELEMETRY_INGEST_LIMIT == "1000 per minute"
    # Opted-out events pass the limit like any other and store nothing, so the
    # bucket fills without writing a row.
    opted_out = json.dumps(_event(opt_out=True))
    for sent in range(1000):
        admitted = await _post(client, opted_out.encode())
        assert admitted.status_code == 204, (sent, admitted.text)

    refused = await _post(client, _event())
    assert refused.status_code == 429, refused.text
    assert refused.headers["X-RateLimit-Key-Kind"] == "global"
    assert refused.headers["X-RateLimit-Lane"] == f"user:{INGEST}"
    assert refused.headers["Retry-After"].isdigit()
    assert 0 < int(refused.headers["Retry-After"]) <= 60
    # A refused event is never stored.
    assert await _rows(telemetry_db) == []


# ---------------------------------------------------------------------------
# 7: no address leaves an ingest request
# ---------------------------------------------------------------------------


class _ListHandler(logging.Handler):
    def __init__(self) -> None:
        super().__init__(level=logging.DEBUG)
        self.messages: list[str] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.messages.append(record.getMessage())


#: The request log records the caller's User-Agent beside its addresses (plan
#: D6), so test 7 sends one it can look for.
_CALLER_UA = "zz-caller-ua-3e9d"

#: Every line logged during a request carries its request id, which the
#: request-id middleware took from the caller's ``X-Request-ID``: text the
#: caller chose. Test 7 sends one it can look for.
_CALLER_REQUEST_ID = "zz-caller-request-id-6f2a"


@dataclass
class _Emitted:
    status: int
    #: Every line the request emitted, joined.
    text: str
    velocity_entries: int
    access_lines: list[str]


async def _everything_emitted(
    client: httpx.AsyncClient,
    path: str,
    velocity: list[dict[str, Any]],
    access: _ListHandler,
    caplog: pytest.LogCaptureFixture,
    capsys: pytest.CaptureFixture[str],
    *,
    body: Any = None,
    headers: dict[str, str] | None = None,
) -> _Emitted:
    """POST ``body`` (one valid event by default) to ``path`` and collect
    every line the request emitted: structlog events (with the bound context
    merged in), stdlib records (a module logger structlog cached on first use
    reaches only these), stdout/stderr, the velocity entries and the access
    line."""
    velocity.clear()
    access.messages.clear()
    caplog.clear()
    capsys.readouterr()
    with capture_logs(processors=[structlog.contextvars.merge_contextvars]) as events:
        response = await _post(
            client,
            _event() if body is None else body,
            headers={
                "X-Forwarded-For": FORWARDED,
                "User-Agent": _CALLER_UA,
                "X-Request-ID": _CALLER_REQUEST_ID,
                **(headers or {}),
            },
            path=path,
        )
    printed = capsys.readouterr()
    lines = (
        [repr(event) for event in events]
        + [caplog.text, printed.out, printed.err]
        + [json.dumps(entry, default=str) for entry in velocity]
        + access.messages
    )
    return _Emitted(
        status=response.status_code,
        text="\n".join(lines),
        velocity_entries=len(velocity),
        access_lines=list(access.messages),
    )


@dataclass(frozen=True)
class _Outcome:
    """One way an ingest request ends: what it sends and the status it gets."""

    status: int
    body: Any = None
    headers: dict[str, str] | None = None
    #: Spend the whole bucket first, so this request is the 1001st.
    fill_bucket: bool = False


_OUTCOMES = {
    "stored": _Outcome(204),
    "not_json": _Outcome(400, body=b"not json"),
    "foreign_origin": _Outcome(403, headers={"Origin": "https://example.invalid"}),
    "too_large": _Outcome(413, body=_oversized_body()),
    "invalid": _Outcome(422, body=_event(kind="page_load")),
    "rate_limited": _Outcome(429, fill_bucket=True),
}


@pytest.mark.parametrize("outcome", list(_OUTCOMES))
@pytest.mark.asyncio
async def test_no_address_leaves_an_ingest_request(
    client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    capsys: pytest.CaptureFixture[str],
    outcome: str,
) -> None:
    """Every way an ingest request ends, refusals included: a refusal's log
    line is as able to carry the address as the stored event's, and the
    caller's own request id with it."""
    expected = _OUTCOMES[outcome]
    if expected.fill_bucket:
        opted_out = json.dumps(_event(opt_out=True)).encode()
        for _ in range(1000):
            assert (await _post(client, opted_out)).status_code == 204
    velocity: list[dict[str, Any]] = []
    monkeypatch.setattr(logging_middleware, "_write_velocity_entry", velocity.append)
    caplog.set_level(logging.DEBUG)
    access = _ListHandler()
    access_logger = logging.getLogger("uvicorn.access")
    # Whatever an earlier configuration did to this logger, it must let an
    # INFO record reach its filters, or the control below proves nothing.
    monkeypatch.setattr(access_logger, "disabled", False)
    monkeypatch.setattr(access_logger, "level", logging.INFO)
    access_logger.addHandler(access)
    try:
        ingest = await _everything_emitted(
            client,
            INGEST,
            velocity,
            access,
            caplog,
            capsys,
            body=expected.body,
            headers=expected.headers,
        )
        control = await _everything_emitted(
            client,
            "/api/v1/client-telemetry/no-such-route",
            velocity,
            access,
            caplog,
            capsys,
        )
    finally:
        access_logger.removeHandler(access)

    assert ingest.status == expected.status
    assert FORWARDED not in ingest.text
    assert PEER[0] not in ingest.text
    assert _CALLER_UA not in ingest.text
    assert _CALLER_REQUEST_ID not in ingest.text
    assert ingest.velocity_entries == 0
    assert ingest.access_lines == []

    # The control: the same POST to another path carries both addresses, in
    # the request log, the request-id lines, the velocity entry and the access
    # line, the user agent in the request log and the velocity entry, and the
    # caller's request id on every line, so the absence above is the skips'
    # doing and not a capture that sees nothing.
    assert control.status == 404
    assert FORWARDED in control.text
    assert PEER[0] in control.text
    assert _CALLER_UA in control.text
    assert _CALLER_REQUEST_ID in control.text
    assert control.velocity_entries == 1
    assert [f"{PEER[0]}:{PEER[1]}" in line for line in control.access_lines] == [True]


# 7, continued: nor through Sentry. sentry-sdk blanks ``X-Forwarded-For`` among
# the request headers. ``configure_sentry`` sends no frame locals, and the
# scrub is also written for a configuration that does: there, the locals hold
# the ASGI scope (its raw headers and its ``client``), the logging middleware's
# ``peer_ip`` and ``user_agent``, and the handler's ``payload``. The events
# below carry those values in the shape the SDK's ASGI and FastAPI
# integrations build with locals on.

_UA = "UA-sentinel"
_BODY = "secret-text-123"
#: Text a caller wrote after its ``Host`` header's first colon, which is all
#: TrustedHost reads, and in the ``sentry-*`` items of its ``baggage`` header,
#: which the SDK makes the trace's dynamic sampling context.
_HOST_TEXT = "zz-host-text-sentinel"
_BAGGAGE = "zz-baggage-sentinel"
_TRACE_ID = "a" * 32


def _sentry_frame(
    module: str, function: str, path: str | None = None
) -> dict[str, Any]:
    """A frame's serialized locals. ``path`` adds the logging middleware's
    ``path`` local; without it no local names the request's path. That is
    uvicorn's httptools protocol, which its ``auto`` setting picks where
    httptools is installed, as it is here: its scope puts ``path`` past the ten
    keys Sentry serializes of a mapping. Its h11 protocol puts ``path`` ninth,
    so there a serialized ``scope`` names the path too, which the locals arm
    reads as well."""
    scope = {
        "type": "http",
        "client": [PEER[0], PEER[1]],
        "headers": [[b"x-forwarded-for", FORWARDED.encode()], [b"user-agent", _UA]],
    }
    local_vars = {
        "scope": repr(scope),
        "peer_ip": repr(FORWARDED),
        "user_agent": repr(_UA),
        "payload": repr({"error_message_norm": _BODY}),
    }
    if path is not None:
        local_vars["path"] = repr(path)
    return {"module": module, "function": function, "vars": local_vars}


def _sentry_error_event(
    url: str | None, *modules: str, path: str | None = None, host: str | None = None
) -> dict[str, Any]:
    frames = [_sentry_frame(module, "dispatch", path) for module in modules]
    event: dict[str, Any] = {
        "exception": {
            "values": [
                {
                    "type": "ExceptionGroup",
                    "stacktrace": {"frames": [_sentry_frame("starlette._utils", "f")]},
                },
                {
                    "type": "RuntimeError",
                    "value": "database unavailable",
                    "stacktrace": {"frames": frames},
                },
            ]
        },
        "threads": {"values": [{"stacktrace": {"frames": [dict(frames[0])]}}]},
        "contexts": {
            "trace": {
                "trace_id": _TRACE_ID,
                "span_id": "b" * 16,
                "dynamic_sampling_context": {
                    "trace_id": _TRACE_ID,
                    "release": _BAGGAGE,
                },
            }
        },
    }
    if url is not None:
        event["request"] = {
            "url": url,
            "method": "POST",
            "query_string": "",
            "headers": {"origin": ORIGIN, "user-agent": _UA, "x-forwarded-for": ""},
            "data": {"error_message_norm": _BODY},
        }
        if host is not None:
            event["request"]["headers"]["host"] = host
    return event


def _leaks(event: Any) -> list[str]:
    dumped = json.dumps(event)
    return [
        value
        for value in (PEER[0], FORWARDED, _UA, _BODY, _HOST_TEXT, _BAGGAGE)
        if value in dumped
    ]


#: What another route's error keeps of the event ``_sentry_error_event`` builds.
_KEPT_BY_ANOTHER_ROUTE = sorted([PEER[0], FORWARDED, _UA, _BODY, _BAGGAGE])

#: The ingest's URL as the SDK builds it, ``<scheme>://<Host header><path>``,
#: beside the ``Host`` header it was built from. TrustedHost reads only what
#: precedes the header's first colon, so the third, fourth and fifth pass it:
#: one is no URL ``urlsplit`` parses, one moves the path behind a ``?``, and one
#: carries text of the caller's own. The last sent no ``Host``, so its URL
#: names the server's own address.
_INGEST_REQUESTS = [
    (f"http://testserver{INGEST}", "testserver"),
    (f"https://api.qontinui.io{INGEST}/", "api.qontinui.io"),
    (f"https://api.qontinui.io:[{INGEST}", "api.qontinui.io:["),
    (f"https://api.qontinui.io:?{INGEST}", "api.qontinui.io:?"),
    (f"https://api.qontinui.io:{_HOST_TEXT}{INGEST}", f"api.qontinui.io:{_HOST_TEXT}"),
    (f"http://10.0.3.7:8000{INGEST}", None),
]

#: Another route's request whose ``Host`` header names the ingest's path past
#: the colon TrustedHost stops reading at, so the URL the SDK builds contains
#: the ingest's path, and is not the ingest's.
_BORROWED_HOST_REQUESTS = [
    (f"https://api.qontinui.io:{INGEST}/api/v1/projects", f"api.qontinui.io:{INGEST}"),
    (
        f"https://api.qontinui.io:{INGEST}?/api/v1/projects",
        f"api.qontinui.io:{INGEST}?",
    ),
]


@pytest.mark.parametrize(("url", "host"), _INGEST_REQUESTS)
def test_an_ingest_error_reaches_sentry_without_its_callers_data(
    url: str, host: str | None
) -> None:
    """The event keeps its exception, its stack, and the path and method of its
    request: no header, no body, no frame's locals, no text of the caller's
    ``Host`` in its URL, and no trace context, whose ids and sampling context
    the SDK takes from the caller's ``sentry-trace`` and ``baggage``."""
    event = _sentry_error_event(
        url, "app.middleware.logging_middleware", ct.__name__, host=host
    )
    out = sentry_config.before_send_filter(event, {})  # type: ignore[arg-type]
    assert out is not None
    assert _leaks(out) == []
    assert out["request"] == {"url": INGEST, "method": "POST"}
    assert "trace" not in out["contexts"]
    frames = out["exception"]["values"][1]["stacktrace"]["frames"]
    assert [f["function"] for f in frames] == ["dispatch", "dispatch"]
    assert all("vars" not in f for f in frames)


def test_an_ingest_error_with_no_request_is_scrubbed_by_its_frames() -> None:
    """uvicorn's "Exception in ASGI application" line is logged outside the
    request's Sentry scope, so its event names no URL; a frame in the ingest's
    module names the path instead."""
    event = _sentry_error_event(None, "app.middleware.logging_middleware", ct.__name__)
    out = sentry_config.before_send_filter(event, {})  # type: ignore[arg-type]
    assert out is not None
    assert _leaks(out) == []


@pytest.mark.parametrize(("url", "host"), _BORROWED_HOST_REQUESTS)
def test_a_host_header_cannot_lend_the_ingests_scrub_to_another_route(
    url: str, host: str
) -> None:
    """The path is cut off the URL after the whole ``Host`` header, so a header
    naming the ingest's path does not cut another route's error down to its
    path and method, as the ingest's is."""
    event = _sentry_error_event(
        url,
        "app.middleware.logging_middleware",
        "app.api.v1.endpoints.projects",
        host=host,
    )
    out = sentry_config.before_send_filter(event, {})  # type: ignore[arg-type]
    assert out is not None
    assert sorted(_leaks(out)) == _KEPT_BY_ANOTHER_ROUTE
    assert out["request"]["headers"]["user-agent"] == _UA


def test_a_request_less_ingest_error_raised_before_the_handler_is_scrubbed() -> None:
    """An error raised before the handler runs (slowapi's limit check, a
    dependency) has no frame in the ingest's module. With locals on, its
    frames still name the path, in the logging middleware's ``path`` local,
    and the scrub finds it there. As configured, Sentry sends no locals, so
    its request-less copy, uvicorn's re-log, carries no request block and no
    locals to scrub. Its captures inside the request's scope carry the request
    block, which the URL arm cuts down."""
    event = _sentry_error_event(
        None, "app.middleware.logging_middleware", "slowapi.extension", path=INGEST
    )
    out = sentry_config.before_send_filter(event, {})  # type: ignore[arg-type]
    assert out is not None
    assert _leaks(out) == []
    frames = out["exception"]["values"][1]["stacktrace"]["frames"]
    assert all("vars" not in f for f in frames)


def test_another_routes_error_keeps_its_request_and_locals() -> None:
    """The control: the scrub is the ingest's alone, so a capture of the same
    shape on another route still carries what the ingest's loses."""
    event = _sentry_error_event(
        "http://testserver/api/v1/projects",
        "app.middleware.logging_middleware",
        "app.api.v1.endpoints.projects",
    )
    out = sentry_config.before_send_filter(event, {})  # type: ignore[arg-type]
    assert out is not None
    assert sorted(_leaks(out)) == _KEPT_BY_ANOTHER_ROUTE
    assert "headers" in out["request"]


def test_a_window_route_error_keeps_its_request_and_locals() -> None:
    """The window route lives in the ingest's module. Its event names its own
    URL, and the URL decides, so coord's failed window read keeps what every
    route's error keeps: its URL, its method, the headers
    ``_scrub_request_credentials`` keeps, and its locals when they are sent.
    Its query string reads as filtered, as every route's does."""
    url = f"http://testserver{WINDOW}"
    event = _sentry_error_event(
        url, "app.middleware.logging_middleware", ct.__name__, path=WINDOW
    )
    event["request"]["query_string"] = "surface=web&origin=qontinui.io&minutes=15"
    out = sentry_config.before_send_filter(event, {})  # type: ignore[arg-type]
    assert out is not None
    assert sorted(_leaks(out)) == _KEPT_BY_ANOTHER_ROUTE
    assert out["request"]["query_string"] == "[Filtered]"
    assert out["request"]["url"] == url
    assert out["request"]["headers"]["user-agent"] == _UA
    frames = out["exception"]["values"][1]["stacktrace"]["frames"]
    assert all("vars" in f for f in frames)


def test_a_request_less_error_from_another_route_keeps_its_locals() -> None:
    """The control for the frame arms: a request-less event whose frames run
    outside the ingest's module and name another path is left alone."""
    event = _sentry_error_event(
        None,
        "app.middleware.logging_middleware",
        "app.api.v1.endpoints.projects",
        path="/api/v1/projects",
    )
    out = sentry_config.before_send_filter(event, {})  # type: ignore[arg-type]
    assert out is not None
    assert sorted(_leaks(out)) == _KEPT_BY_ANOTHER_ROUTE
    frames = out["exception"]["values"][1]["stacktrace"]["frames"]
    assert all("vars" in f for f in frames)


def test_the_ingests_transactions_never_reach_sentry() -> None:
    def kept(url: str, host: str | None) -> bool:
        request: dict[str, Any] = {"url": url, "method": "POST"}
        if host is not None:
            request["headers"] = {"host": host}
        event: Any = {"type": "transaction", "request": request}
        return sentry_config.before_send_transaction_filter(event, {}) is not None

    assert not any(kept(url, host) for url, host in _INGEST_REQUESTS)
    assert kept(f"http://testserver{WINDOW}", "testserver")
    assert kept("http://testserver/api/v1/projects", "testserver")
    # A Host header naming the ingest's path drops no other route's.
    assert all(kept(url, host) for url, host in _BORROWED_HOST_REQUESTS)


@pytest.mark.parametrize(
    ("path", "host", "ingest"),
    [
        (INGEST, "api.qontinui.io", True),
        (INGEST, "api.qontinui.io:?", True),
        (INGEST, "api.qontinui.io:[", True),
        (INGEST, None, True),
        ("/api/v1/projects", f"api.qontinui.io:{INGEST}", False),
        ("/api/v1/projects", f"api.qontinui.io:{INGEST}?", False),
        ("/api/v1/projects", None, False),
    ],
)
def test_the_ingest_is_told_by_the_request_block_the_sdk_builds(
    path: str, host: str | None, ingest: bool
) -> None:
    """The URL and the headers come from the SDK's own extraction, so the URL
    format the filters read is the SDK's, not a copy of it: the ingest's
    transaction is dropped whatever its ``Host``, and another route's is kept
    whatever its ``Host`` names."""
    from sentry_sdk.integrations._asgi_common import _get_request_data

    headers = [(b"user-agent", _UA.encode())]
    if host is not None:
        headers.append((b"host", host.encode()))
    block = _get_request_data(
        {
            "type": "http",
            "method": "POST",
            "scheme": "https",
            "server": ("10.0.3.7", 8000),
            "path": path,
            "query_string": b"",
            "headers": headers,
        }
    )
    event: Any = {"type": "transaction", "request": block}
    dropped = sentry_config.before_send_transaction_filter(event, {}) is None
    assert dropped is ingest


def test_a_transaction_keeps_no_credential_of_its_request_or_its_spans() -> None:
    """Another route's transaction is sent, as its error is, with the same
    request scrub, and its outbound spans lose their query and fragment."""
    event: Any = {
        "type": "transaction",
        "request": {
            "url": "http://testserver/api/v1/devices/heartbeat",
            "method": "POST",
            "query_string": "token=zz-query-1",
            "headers": {"user-agent": _UA, "x-device-machine-key": "dmk_zz-key-2"},
            "data": {"credential": {"token": "zz-body-3"}},
        },
        "spans": [
            {
                "op": "http.client",
                "data": {
                    "http.query": "token=zz-outbound-4",
                    "http.fragment": "access_token=zz-fragment-5",
                },
            },
            {"op": "db", "data": {"db.system": "postgresql"}},
        ],
    }
    out = sentry_config.before_send_transaction_filter(event, {})
    assert out is not None
    dumped = json.dumps(out)
    assert [
        v
        for v in (
            "zz-query-1",
            "zz-key-2",
            "zz-body-3",
            "zz-outbound-4",
            "zz-fragment-5",
        )
        if v in dumped
    ] == []
    assert out["request"]["headers"] == {
        "user-agent": _UA,
        "x-device-machine-key": "[Filtered]",
    }
    assert out["request"]["query_string"] == "[Filtered]"
    assert out["spans"][0]["data"] == {
        "http.query": "[Filtered]",
        "http.fragment": "[Filtered]",
    }
    assert out["spans"][1]["data"] == {"db.system": "postgresql"}


def test_an_outbound_requests_breadcrumb_keeps_no_query_or_fragment() -> None:
    """The SDK records an outbound request's query and fragment as
    ``http.query`` and ``http.fragment``, apart from its URL, and hands the
    breadcrumb the span's own data dict."""
    span_data = {
        "url": "https://coord.qontinui.io/ws",
        "http.query": "token=zz-5",
        "http.fragment": "access_token=zz-6",
    }
    crumb: Any = {"category": "httplib", "type": "http", "data": span_data}
    out = sentry_config.before_breadcrumb_filter(crumb, {})
    assert out is not None
    assert out["data"] == {
        "url": "https://coord.qontinui.io/ws",
        "http.query": "[Filtered]",
        "http.fragment": "[Filtered]",
    }
    assert span_data["http.query"] == "token=zz-5"
    assert span_data["http.fragment"] == "access_token=zz-6"


def test_sentry_is_configured_with_both_filters(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The scrub runs only if ``configure_sentry`` installs it."""
    import sentry_sdk

    calls: list[dict[str, Any]] = []
    monkeypatch.delenv("TESTING", raising=False)
    monkeypatch.setattr(sentry_sdk, "init", lambda **kwargs: calls.append(kwargs))
    sentry_config.configure_sentry(dsn="https://public@o0.ingest.sentry.invalid/1")
    assert len(calls) == 1
    assert calls[0]["before_send"] is sentry_config.before_send_filter
    assert (
        calls[0]["before_send_transaction"]
        is sentry_config.before_send_transaction_filter
    )
    assert calls[0]["include_local_variables"] is False
    assert calls[0]["max_request_body_size"] == "never"
    assert calls[0]["before_breadcrumb"] is sentry_config.before_breadcrumb_filter
    assert sentry_config.UNLOGGED_CALLER_MODULE == ct.__name__


#: What a caller sends that must never reach Sentry. Module constants, so that
#: no frame below holds them as a local of its own.
_SENTRY_BEARER = "Bearer zz-sentinel-token-7c1e"
_SENTRY_COOKIE = "session=zz-sentinel-cookie-5b2d"
_SENTRY_MACHINE_KEY = "mk_zz-sentinel-machine-key-91a0"
_SENTRY_QUERY_TOKEN = "zz-sentinel-query-token-2d6f"
_SENTRY_BODY_TOKEN = "zz-sentinel-id-token-8b33"
_SENTRY_OUTBOUND_TOKEN = "zz-sentinel-outbound-token-0e57"
_SENTRY_OUTBOUND_FRAGMENT = "zz-sentinel-outbound-fragment-3a18"
#: What another route's event keeps of its request.
_SENTRY_PATH = "/api/v1/devenv/agent/environments/0b7f/config"
#: A pair code is the redeem route's credential, and the route carries it in
#: its path.
_SENTRY_PAIR_CODE = "ZZQ7PK"
_SENTRY_REDEEM = f"/api/v1/devices/pair-codes/{_SENTRY_PAIR_CODE}/redeem"
_SENTRY_PUSH_TOKEN = "ExponentPushToken[zz-sentinel-push-4c9a]"
_SENTRY_PUSH_DELETE = f"/api/v1/devices/push-devices/{_SENTRY_PUSH_TOKEN}"
_SENTRY_UA = "zz-kept-user-agent"


def _configured_sentry_options(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """The options ``configure_sentry`` passes to ``sentry_sdk.init`` that
    decide what an event carries. Its integrations are left out: installing
    those would patch Starlette for every later test."""
    import sentry_sdk

    calls: list[dict[str, Any]] = []
    monkeypatch.delenv("TESTING", raising=False)
    monkeypatch.setattr(sentry_sdk, "init", lambda **kwargs: calls.append(kwargs))
    sentry_config.configure_sentry(dsn="https://public@o0.ingest.sentry.invalid/1")
    (configured,) = calls
    return {
        key: configured[key]
        for key in (
            "dsn",
            "send_default_pii",
            "max_request_body_size",
            "include_local_variables",
            "before_send",
            "before_send_transaction",
            "before_breadcrumb",
        )
    }


def _sentry_client(options: dict[str, Any], **overrides: Any) -> tuple[Any, list[Any]]:
    """A real SDK client built from ``options``, and the list its transport
    fills with every event and transaction it is handed, as sent."""
    import sentry_sdk
    from sentry_sdk.transport import Transport

    kept: list[Any] = []

    class _Kept(Transport):
        def capture_envelope(self, envelope: Any) -> None:
            kept.extend(
                item.payload.json
                for item in envelope.items
                if item.type in ("event", "transaction")
            )

    client = sentry_sdk.Client(
        transport=_Kept(),
        default_integrations=False,
        enable_backpressure_handling=False,
        **(options | overrides),
    )
    return client, kept


def test_a_route_errors_event_carries_no_credential_from_its_frames(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Every ASGI frame holds the request's ``scope``, whose raw headers carry
    the caller's bearer token and cookies, and the SDK's scrubber matches dict
    keys, which never reach a header pair in that list. So no frame's locals
    are sent. Run through the real SDK with the options ``configure_sentry``
    passes."""
    from sentry_sdk.utils import event_from_exception

    options = _configured_sentry_options(monkeypatch)

    def handler(scope: dict[str, Any]) -> None:
        raise RuntimeError("window read failed")

    def sent(**overrides: Any) -> str:
        client, kept = _sentry_client(options, **overrides)
        scope = {
            "type": "http",
            "path": WINDOW,
            "headers": [
                (b"authorization", _SENTRY_BEARER.encode()),
                (b"cookie", _SENTRY_COOKIE.encode()),
            ],
        }
        try:
            handler(scope)
        except RuntimeError as exc:
            event, hint = event_from_exception(exc, client_options=client.options)
            client.capture_event(event, hint=hint)
        client.close()
        assert len(kept) == 1
        return json.dumps(kept, default=str)

    # The instrument sees the leak when locals are sent ...
    with_locals = sent(include_local_variables=True)
    assert _SENTRY_BEARER in with_locals
    assert _SENTRY_COOKIE in with_locals
    # ... and the configured client sends the error without them.
    configured_event = sent()
    assert "window read failed" in configured_event
    assert _SENTRY_BEARER not in configured_event
    assert _SENTRY_COOKIE not in configured_event


def _upstream_404() -> httpx.HTTPStatusError:
    request = httpx.Request("GET", "https://upstream.invalid/thing")
    return httpx.HTTPStatusError(
        "Client error '404 Not Found'",
        request=request,
        response=httpx.Response(404, request=request),
    )


def _error_caused_by_a_404() -> RuntimeError:
    # The SDK reports an HTTPException by its detail, so the detail names 404.
    error = RuntimeError("cleanup failed")
    error.__cause__ = HTTPException(404, detail="no row 404")
    return error


def _rate_limit_exceeded() -> RateLimitExceeded:
    return RateLimitExceeded(
        Limit(
            limit=parse("1/minute"),
            key_func=lambda: "key",
            scope=None,
            per_method=False,
            methods=None,
            error_message=None,
            exempt_when=None,
            cost=1,
            override_defaults=False,
        )
    )


@pytest.mark.parametrize(
    ("make_error", "is_sent"),
    [
        pytest.param(
            lambda: RuntimeError("no connection to port 54404"), True, id="text-404"
        ),
        pytest.param(
            lambda: RuntimeError("the rate limit table is locked"),
            True,
            id="text-rate-limit",
        ),
        pytest.param(_error_caused_by_a_404, True, id="caused-by-a-404"),
        pytest.param(_upstream_404, True, id="upstream-404"),
        pytest.param(
            lambda: HTTPException(500, detail="row 404 is corrupt"),
            True,
            id="http-500-naming-404",
        ),
        pytest.param(lambda: HTTPException(404), False, id="http-404"),
        pytest.param(_rate_limit_exceeded, False, id="rate-limit-exceeded"),
    ],
)
def test_sentry_drops_our_own_404_and_429_by_status_and_nothing_by_text(
    monkeypatch: pytest.MonkeyPatch,
    make_error: Callable[[], Exception],
    is_sent: bool,
) -> None:
    """Through the real SDK, so the hint is the one it builds."""
    from sentry_sdk.utils import event_from_exception

    client, kept = _sentry_client(_configured_sentry_options(monkeypatch))
    try:
        raise make_error()
    except Exception as exc:
        event, hint = event_from_exception(exc, client_options=client.options)
        client.capture_event(event, hint=hint)
    client.close()

    assert len(kept) == int(is_sent)


@pytest.mark.parametrize("hint", [{}, {"exc_info": None}, {"exc_info": (None,) * 3}])
def test_an_event_without_a_captured_exception_is_sent(hint: dict[str, Any]) -> None:
    event: Any = {"exception": {"values": [{"value": "404 rate limit"}]}}
    assert sentry_config.before_send_filter(event, hint) is event


@pytest.mark.asyncio
async def test_a_routes_request_credentials_reach_no_error_and_no_transaction(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """``send_default_pii=False`` blanks seven header names and withholds
    cookies. Left to the SDK, an event still carried any other header (a
    machine key), the raw query string (a WebSocket route's ``?token=``), a
    JSON body under 10 KB (``/identities/link``'s ``id_token``, a spend
    connector's credential) and an outbound request's query and fragment, on
    an error and on a sampled transaction alike.

    The request block is built by the SDK's own ASGI and Starlette extraction,
    under the client, and attached as those integrations attach it. The
    transaction, its outbound span and that span's breadcrumb come from the
    SDK's own tracing."""
    import sentry_sdk
    from sentry_sdk.integrations._asgi_common import _get_request_data
    from sentry_sdk.integrations.starlette import StarletteRequestExtractor
    from starlette.requests import Request

    options = _configured_sentry_options(monkeypatch)
    body = json.dumps({"id_token": _SENTRY_BODY_TOKEN}).encode()
    asgi_scope = {
        "type": "http",
        "method": "PUT",
        "scheme": "https",
        "path": _SENTRY_PATH,
        "query_string": f"token={_SENTRY_QUERY_TOKEN}".encode(),
        "headers": [
            (b"host", b"api.qontinui.io"),
            (b"user-agent", _SENTRY_UA.encode()),
            (b"content-type", b"application/json"),
            (b"content-length", str(len(body)).encode()),
            (b"authorization", _SENTRY_BEARER.encode()),
            (b"cookie", _SENTRY_COOKIE.encode()),
            (b"x-machine-key", _SENTRY_MACHINE_KEY.encode()),
        ],
    }

    async def receive() -> dict[str, Any]:
        return {"type": "http.request", "body": body, "more_body": False}

    async def sent(**overrides: Any) -> tuple[Any, Any]:
        """The error and the transaction one failing request sends."""
        client, kept = _sentry_client(options, traces_sample_rate=1.0, **overrides)
        with sentry_sdk.isolation_scope() as isolation:
            sentry_sdk.get_current_scope().set_client(client)
            extractor = StarletteRequestExtractor(Request(asgi_scope, receive))
            extracted = await extractor.extract_request_info() or {}
            block = _get_request_data(asgi_scope)
            if "data" in extracted:
                block["data"] = extracted["data"]

            def attach(event: Any, hint: Any) -> Any:
                event["request"] = dict(block)
                return event

            isolation.add_event_processor(attach)
            with sentry_sdk.start_transaction(op="http.server", name=_SENTRY_PATH):
                with sentry_sdk.start_span(op="http.client", name="GET coord") as span:
                    span.set_data("url", "https://coord.qontinui.io/ws/device-status")
                    span.set_data("http.query", f"token={_SENTRY_OUTBOUND_TOKEN}")
                    span.set_data(
                        "http.fragment", f"access_token={_SENTRY_OUTBOUND_FRAGMENT}"
                    )
                try:
                    raise RuntimeError("config report failed")
                except RuntimeError as exc:
                    sentry_sdk.capture_exception(exc)
        client.close()
        (error,) = [p for p in kept if p.get("type") != "transaction"]
        (transaction,) = [p for p in kept if p.get("type") == "transaction"]
        return error, transaction

    carried = (_SENTRY_MACHINE_KEY, _SENTRY_QUERY_TOKEN, _SENTRY_BODY_TOKEN)
    outbound = (_SENTRY_OUTBOUND_TOKEN, _SENTRY_OUTBOUND_FRAGMENT)
    # The instrument: without the filters, and at the SDK's default body size,
    # each carrier reaches both ...
    unfiltered = await sent(
        before_send=None,
        before_send_transaction=None,
        before_breadcrumb=None,
        max_request_body_size="medium",
    )
    for payload in unfiltered:
        dumped = json.dumps(payload, default=str)
        assert [v for v in (*carried, *outbound) if v not in dumped] == []

    # ... and the configured client sends both without any of them.
    error, transaction = await sent()
    for payload in (error, transaction):
        dumped = json.dumps(payload, default=str)
        leaked = (*carried, *outbound, _SENTRY_BEARER, _SENTRY_COOKIE)
        assert [v for v in leaked if v in dumped] == []
        request = payload["request"]
        assert request["url"] == f"https://api.qontinui.io{_SENTRY_PATH}"
        assert request["method"] == "PUT"
        assert request["headers"]["user-agent"] == _SENTRY_UA
        assert request["headers"]["x-machine-key"] == "[Filtered]"
        assert request["query_string"] == "[Filtered]"
        assert "data" not in request
    assert "config report failed" in json.dumps(error)
    crumbs = [c for c in error["breadcrumbs"]["values"] if c["category"] == "httplib"]
    assert [c["data"]["http.query"] for c in crumbs] == ["[Filtered]"]
    assert [c["data"]["http.fragment"] for c in crumbs] == ["[Filtered]"]
    spans = [s for s in transaction["spans"] if s["op"] == "http.client"]
    assert [s["data"]["http.query"] for s in spans] == ["[Filtered]"]
    assert [s["data"]["http.fragment"] for s in spans] == ["[Filtered]"]


@pytest.mark.parametrize(
    ("method", "route", "credential"),
    [
        ("POST", _SENTRY_REDEEM, _SENTRY_PAIR_CODE),
        ("DELETE", _SENTRY_PUSH_DELETE, _SENTRY_PUSH_TOKEN),
    ],
)
@pytest.mark.asyncio
async def test_a_credential_in_a_path_reaches_no_event_and_no_transaction(
    monkeypatch: pytest.MonkeyPatch, method: str, route: str, credential: str
) -> None:
    """Two routes carry their credential in the request's path: a redeem's pair
    code, which a redeem that fails at coord leaves redeemable, and the Expo push
    token a device unregisters, which anyone holding it can send notifications
    to. Left to the SDK, the credential reaches Sentry in the request's URL, in
    a transaction named by that URL (the name the SDK's ASGI middleware gives a
    request until routing names the endpoint), in the message of an ERROR line
    logged during the request (``db_unavailable`` logs the path), and in an
    exception that names the route.

    The request block is the SDK's own extraction, and the log line's event is
    shaped as ``LoggingIntegration`` shapes one."""
    import sentry_sdk
    from sentry_sdk.integrations._asgi_common import _get_request_data, _get_url

    options = _configured_sentry_options(monkeypatch)
    asgi_scope = {
        "type": "http",
        "method": method,
        "scheme": "https",
        "server": ("10.0.3.7", 8000),
        "path": route,
        "query_string": b"",
        "headers": [
            (b"host", b"api.qontinui.io"),
            (b"user-agent", _SENTRY_UA.encode()),
        ],
    }
    block = _get_request_data(asgi_scope)
    url_name = _get_url(asgi_scope, "http", host=None)
    log_line = json.dumps({"event": "db_unavailable", "path": route, "level": "error"})

    def sent(**overrides: Any) -> list[Any]:
        """The log line's event, the error and the transaction one failing
        request sends, in that order."""
        client, kept = _sentry_client(options, traces_sample_rate=1.0, **overrides)
        with sentry_sdk.isolation_scope() as isolation:
            sentry_sdk.get_current_scope().set_client(client)

            def attach(event: Any, hint: Any) -> Any:
                event["request"] = dict(block)
                return event

            isolation.add_event_processor(attach)
            with sentry_sdk.start_transaction(
                op="http.server", name=url_name, source="url"
            ):
                sentry_sdk.capture_event(
                    {
                        "level": "error",
                        "logger": "app.middleware.error_handler",
                        "logentry": {"message": log_line, "params": []},
                    }
                )
                try:
                    raise RuntimeError(f"refused {method} {route}")
                except RuntimeError as exc:
                    sentry_sdk.capture_exception(exc)
        client.close()
        assert [p.get("type", "event") for p in kept] == [
            "event",
            "event",
            "transaction",
        ]
        return kept

    # The instrument: without the filters, every one of them carries the
    # credential, each in the places named above ...
    logged, error, transaction = sent(
        before_send=None, before_send_transaction=None, before_breadcrumb=None
    )
    assert url_name.endswith(route)
    for payload in (logged, error, transaction):
        assert credential in payload["request"]["url"]
    assert credential in logged["logentry"]["message"]
    assert credential in error["exception"]["values"][0]["value"]
    assert transaction["transaction"] == url_name

    # ... and the configured client sends all three without it.
    filtered = route.replace(credential, "[Filtered]")
    logged, error, transaction = sent()
    for payload in (logged, error, transaction):
        assert credential not in json.dumps(payload, default=str)
        assert payload["request"]["url"] == f"https://api.qontinui.io{filtered}"
    assert filtered in logged["logentry"]["message"]
    assert error["exception"]["values"][0]["value"] == f"refused {method} {filtered}"
    assert transaction["transaction"] == url_name.replace(credential, "[Filtered]")


def test_an_ingest_errors_envelope_sends_no_trace_its_caller_chose(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The SDK continues a caller's incoming trace: it takes the trace's id and
    its parent span's from the ``sentry-trace`` header, makes the ``sentry-*``
    items of the ``baggage`` header the trace's dynamic sampling context, and
    sends that, after ``before_send``, as the envelope's ``trace`` header. An
    ingest error's envelope carries none of it, in its header or its event,
    where another route's carries the caller's ids and text as the SDK sends
    them.

    The request block is the SDK's own extraction."""
    import sentry_sdk
    from sentry_sdk.integrations._asgi_common import _get_request_data
    from sentry_sdk.transport import Transport

    options = _configured_sentry_options(monkeypatch)
    incoming = {
        "sentry-trace": f"{_TRACE_ID}-{'b' * 16}-1",
        "baggage": f"sentry-trace_id={_TRACE_ID},sentry-release={_BAGGAGE}",
    }

    def sent(path: str) -> tuple[Any, Any]:
        """The ``trace`` header of the envelope the error of one request to
        ``path`` is sent in, and its event's trace context; None for each it
        lacks."""
        envelopes: list[Any] = []

        class _Recorder(Transport):
            def capture_envelope(self, envelope: Any) -> None:
                envelopes.append(envelope)

        client = sentry_sdk.Client(
            transport=_Recorder(),
            default_integrations=False,
            enable_backpressure_handling=False,
            **options,
        )
        block = _get_request_data(
            {
                "type": "http",
                "method": "POST",
                "scheme": "https",
                "server": ("10.0.3.7", 8000),
                "path": path,
                "query_string": b"",
                "headers": [(b"host", b"api.qontinui.io")],
            }
        )
        with sentry_sdk.isolation_scope() as isolation:
            sentry_sdk.get_current_scope().set_client(client)

            def attach(event: Any, hint: Any) -> Any:
                event["request"] = dict(block)
                return event

            isolation.add_event_processor(attach)
            sentry_sdk.continue_trace(incoming)
            try:
                raise RuntimeError("database unavailable")
            except RuntimeError as exc:
                sentry_sdk.capture_exception(exc)
        client.close()
        (envelope,) = envelopes
        event = envelope.get_event()
        return envelope.headers.get("trace"), (event.get("contexts") or {}).get("trace")

    # The instrument: another route's error sends the caller's text and ids ...
    header, trace = sent("/api/v1/projects")
    assert _BAGGAGE in json.dumps(header)
    assert (trace["trace_id"], trace["parent_span_id"]) == (_TRACE_ID, "b" * 16)
    # ... and the ingest's sends no trace at all.
    assert sent(INGEST) == (None, None)


@pytest.mark.asyncio
async def test_the_development_catch_all_logs_the_ingests_path_alone() -> None:
    """The catch-all handler, registered in development, logs a request's
    sanitized URL and headers. On the ingest it logs neither the headers, which
    carry the caller's address, nor the host and query of the URL, which are
    text the caller chose: the path alone. Another route's line keeps both.

    Starlette builds ``request.url`` from a ``Host`` header only when it is a
    host and a port, so the caller's host here is a name of that shape."""
    from starlette.requests import Request

    from app.middleware.error_handler import general_exception_handler

    def request(path: str) -> Request:
        return Request(
            {
                "type": "http",
                "method": "POST",
                "scheme": "http",
                "server": ("testserver", 80),
                "root_path": "",
                "path": path,
                "raw_path": path.encode(),
                "query_string": f"note={_BODY}".encode(),
                "headers": [
                    (b"host", f"{_HOST_TEXT}.example:8000".encode()),
                    (b"x-forwarded-for", FORWARDED.encode()),
                    (b"user-agent", _UA.encode()),
                ],
            }
        )

    with capture_logs() as logs:
        await general_exception_handler(request(INGEST), RuntimeError("boom"))
        await general_exception_handler(
            request("/api/v1/projects"), RuntimeError("boom")
        )
    ingest, control = [line for line in logs if line["event"] == "unhandled_exception"]
    assert ingest["url"] == INGEST
    assert ingest["headers"] is None
    assert _leaks(ingest) == []
    assert _HOST_TEXT in control["url"]
    assert _BODY in control["url"]
    assert control["headers"] is not None


def test_the_ingest_path_constant_is_the_mounted_route() -> None:
    """The skip lists key on ``CLIENT_TELEMETRY_INGEST_PATH``; the route must
    live there, or every skip would protect a path nothing serves."""
    from fastapi.routing import APIRoute

    from app.main import app

    posts = {
        route.path
        for route in app.routes
        if isinstance(route, APIRoute)
        and route.endpoint.__name__ == "ingest_client_telemetry_event"
    }
    assert posts == {CLIENT_TELEMETRY_INGEST_PATH} == {INGEST}


def test_the_access_log_drops_ingest_records_and_keeps_others() -> None:
    from app.core.log_sanitizer import AccessLogUnloggedCallerFilter

    def record(target: str) -> logging.LogRecord:
        return logging.LogRecord(
            "uvicorn.access",
            logging.INFO,
            __file__,
            1,
            '%s - "%s %s HTTP/%s" %d',
            (f"{FORWARDED}:0", "POST", target, "1.1", 204),
            None,
        )

    dropper = AccessLogUnloggedCallerFilter()
    assert dropper.filter(record(INGEST)) is False
    assert dropper.filter(record(f"{INGEST}/")) is False
    assert dropper.filter(record(f"{INGEST}?x=1")) is False
    assert dropper.filter(record("/api/v1/client-telemetry/window")) is True
    assert dropper.filter(record("/health")) is True
    assert any(
        isinstance(f, AccessLogUnloggedCallerFilter)
        for f in logging.getLogger("uvicorn.access").filters
    )


# ---------------------------------------------------------------------------
# 8: the window and its authorisation
# ---------------------------------------------------------------------------

_KID = "coord-ed25519-clienttel-test"


class _BakedJWKSClient(CoordJWKSClient):
    def __init__(self, jwks: dict[str, Any]) -> None:
        super().__init__(coord_url="http://coord.test")
        self._baked = jwks

    async def _fetch_jwks(self) -> dict[str, Any]:
        return self._baked


@pytest.fixture
def coord_key(monkeypatch: pytest.MonkeyPatch) -> Ed25519PrivateKey:
    """A coord signing key whose public half the window route verifies against."""
    private = Ed25519PrivateKey.generate()
    x = base64.urlsafe_b64encode(private.public_key().public_bytes_raw())
    jwks = {
        "keys": [
            {
                "kty": "OKP",
                "crv": "Ed25519",
                "use": "sig",
                "alg": "EdDSA",
                "kid": _KID,
                "x": x.rstrip(b"=").decode("ascii"),
            }
        ]
    }
    monkeypatch.setattr(ct, "coord_jwks_client", _BakedJWKSClient(jwks))
    return private


def _token(key: Ed25519PrivateKey, *, ttl: int | None = 300, **claims: Any) -> str:
    now = int(time.time())
    payload: dict[str, Any] = {"iss": "qontinui-coord", "iat": now, **claims}
    if ttl is not None:
        payload["exp"] = now + ttl
    return pyjwt.encode(
        payload, key, algorithm="EdDSA", headers={"kid": _KID, "typ": "JWT"}
    )


def _observer_token(key: Ed25519PrivateKey, **overrides: Any) -> str:
    claims: dict[str, Any] = {
        "sub": "coord-client-telemetry-observer",
        "token_kind": "coord_service",
    }
    claims.update(overrides)
    return _token(key, **claims)


async def _window(
    client: httpx.AsyncClient, token: str | None, **params: Any
) -> httpx.Response:
    query = {"surface": "web", "origin": "qontinui.io", "minutes": 15}
    query.update(params)
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    return await client.get(WINDOW, params=query, headers=headers)


async def _seed_fixture_f(client: httpx.AsyncClient, db: AsyncSession) -> None:
    """Fixture F, through the ingest, then moved into the last complete
    minute (the window never reads the minute still receiving events)."""
    events = [
        _event(
            session_hash=f"0000000{n}",
            route_template="/auth/callback" if n == 2 else "/",
        )
        for n in range(1, 6)
    ]
    cors = _event(
        kind="cors_failure",
        session_hash="00000001",
        request_host="api.example.test",
        failure_class="cors",
    )
    events += [
        cors,
        cors,
        _event(kind="auth_callback_failure", session_hash="00000002"),
        _event(
            kind="web_vital",
            session_hash="00000003",
            vital_name="LCP",
            vital_rating="good",
        ),
        _event(
            kind="web_vital",
            session_hash="00000004",
            vital_name="LCP",
            vital_rating="poor",
        ),
    ]
    for event in events:
        response = await _post(client, event)
        assert response.status_code == 204, response.text
    await db.execute(
        text(
            f"UPDATE {store.TABLE} SET bucket_start = bucket_start - interval '1 minute'"
        )
    )


FIXTURE_F_WINDOW: dict[str, Any] = {
    "surface": "web",
    "origin": "https://qontinui.io",
    "release": None,
    "observed_sessions": 5,
    "estimated_sessions": 5,
    "error_sessions": 2,
    "kinds": [
        {"kind": "auth_callback_failure", "events": 1, "sessions": 1},
        {"kind": "cors_failure", "events": 2, "sessions": 1},
    ],
    "hosts": [
        {
            "kind": "cors_failure",
            "request_host": "api.example.test",
            "events": 2,
            "sessions": 1,
        }
    ],
    "hosts_truncated_kinds": [],
    "auth_callback": {"page_loads": 1, "failure_sessions": 1},
    "vitals": [
        {"name": "LCP", "rating": "good", "events": 1},
        {"name": "LCP", "rating": "poor", "events": 1},
    ],
}


def _without_bounds(body: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in body.items() if k not in ("window_start", "window_end")}


@pytest.mark.asyncio
async def test_the_window_refuses_a_token_coord_did_not_sign_or_that_lives_too_long(
    client: httpx.AsyncClient, coord_key: Ed25519PrivateKey
) -> None:
    stranger = Ed25519PrivateKey.generate()
    not_coords = _token(
        stranger, sub="coord-client-telemetry-observer", token_kind="coord_service"
    )
    long_lived = _token(
        coord_key,
        ttl=3600,
        sub="coord-client-telemetry-observer",
        token_kind="coord_service",
    )
    no_expiry = _token(
        coord_key,
        ttl=None,
        sub="coord-client-telemetry-observer",
        token_kind="coord_service",
    )
    wrong_kind = _observer_token(coord_key, token_kind="device")
    # Coord's kid under a header naming another algorithm: a 401, where PyJWT
    # handed the Ed25519 key for RS256 or ES256 used to raise a TypeError.
    other_algorithms = [
        _with_header_algorithm(_observer_token(coord_key), algorithm)
        for algorithm in ("RS256", "ES256")
    ]
    # A header nested past the C recursion limit, where PyJWT's json.loads
    # raised a RecursionError past the verifier.
    nested = base64.urlsafe_b64encode(b"[" * 50_000).rstrip(b"=").decode("ascii")
    unreadable = f"{nested}.e30.c2ln"
    for token in (
        not_coords,
        long_lived,
        no_expiry,
        wrong_kind,
        *other_algorithms,
        unreadable,
    ):
        response = await _window(client, token)
        assert response.status_code == 401, response.text
        assert response.headers["WWW-Authenticate"] == "Bearer"


def _with_header_algorithm(token: str, algorithm: str) -> str:
    """``token`` with its header's ``alg`` replaced, its payload and signature
    kept."""
    header, payload, signature = token.split(".")
    claims = json.loads(base64.urlsafe_b64decode(header + "=" * (-len(header) % 4)))
    claims["alg"] = algorithm
    forged = base64.urlsafe_b64encode(json.dumps(claims).encode()).rstrip(b"=")
    return f"{forged.decode('ascii')}.{payload}.{signature}"


@pytest.mark.parametrize("character", ["\x00", "\x85", "\u2028", "\u2029"])
@pytest.mark.parametrize("field", ["surface", "origin", "release"])
@pytest.mark.asyncio
async def test_the_window_refuses_a_control_character_in_a_filter(
    client: httpx.AsyncClient,
    coord_key: Ed25519PrivateKey,
    field: str,
    character: str,
) -> None:
    """A NUL in a filter would reach Postgres as a text parameter, which it
    refuses: a 500. The filter is refused first, as are the three others tried
    here, which the ingest stores in no field either."""
    values = {"surface": "web", "origin": "qontinui.io", "release": "rel-1"}
    values[field] += character
    response = await _window(client, _observer_token(coord_key), **values)
    assert response.status_code == 422, response.text


@pytest.mark.asyncio
async def test_the_window_is_503_when_coords_keys_cannot_be_read(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        ct.coord_jwks_client,
        "verify_token",
        AsyncMock(side_effect=CoordJWKSUnavailableError("coord unreachable")),
    )
    response = await _window(client, "any-token")
    assert response.status_code == 503, response.text


@pytest.mark.asyncio
async def test_the_window_reads_the_same_with_a_scheme_and_by_release(
    client: httpx.AsyncClient,
    telemetry_db: AsyncSession,
    coord_key: Ed25519PrivateKey,
) -> None:
    await _seed_fixture_f(client, telemetry_db)
    token = _observer_token(coord_key)

    with_scheme = await _window(client, token, origin="https://qontinui.io")
    assert _without_bounds(with_scheme.json()) == FIXTURE_F_WINDOW

    by_release = await _window(client, token, release="rel-1")
    assert _without_bounds(by_release.json()) == {
        **FIXTURE_F_WINDOW,
        "release": "rel-1",
    }

    other = await _window(client, token, release="rel-2")
    assert other.status_code == 200
    assert _without_bounds(other.json()) == {
        "surface": "web",
        "origin": "https://qontinui.io",
        "release": "rel-2",
        "observed_sessions": 0,
        "estimated_sessions": 0,
        "error_sessions": 0,
        "kinds": [],
        "hosts": [],
        "hosts_truncated_kinds": [],
        "auth_callback": {"page_loads": 0, "failure_sessions": 0},
        "vitals": [],
    }

    unknown_key = await client.get(
        WINDOW,
        params={"surface": "web", "origin": "qontinui.io", "relase": "rel-1"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert unknown_key.status_code == 422, unknown_key.text
    assert unknown_key.json()["error"] == "unknown_query_parameter"


async def _insert(
    db: AsyncSession,
    *,
    session_hash: str,
    kind: str = "page_view",
    minutes_ago: int = 0,
    age_days: int | None = None,
    weight: float = 1.0,
) -> None:
    """One row, ``minutes_ago`` whole minutes before the current minute (or
    ``age_days`` days before now)."""
    bucket = (
        "now() - make_interval(days => :age_days)"
        if age_days is not None
        else "date_trunc('minute', now()) - make_interval(mins => :minutes_ago)"
    )
    await db.execute(
        text(
            f"INSERT INTO {store.TABLE} "
            f"(bucket_start, surface, origin, kind, session_hash, event_count, weight) "
            f"VALUES ({bucket}, 'web', 'https://qontinui.io', :kind, :hash, 1, :weight)"
        ),
        {
            "kind": kind,
            "hash": session_hash,
            "weight": weight,
            **(
                {"age_days": age_days}
                if age_days is not None
                else {"minutes_ago": minutes_ago}
            ),
        },
    )


@pytest.mark.asyncio
async def test_the_window_counts_complete_minutes_and_each_page_load_once(
    telemetry_db: AsyncSession,
) -> None:
    # One page load spanning two minutes: counted once.
    await _insert(telemetry_db, session_hash="0000000c", minutes_ago=2)
    await _insert(
        telemetry_db, session_hash="0000000c", kind="cors_failure", minutes_ago=1
    )
    # The minute still receiving events, and a minute before the window.
    await _insert(telemetry_db, session_hash="0000000d", minutes_ago=0)
    await _insert(telemetry_db, session_hash="0000000e", minutes_ago=16)
    # The window's oldest minute, exactly 15 back: in it (the start is
    # inclusive). An incident, so the page-view sum below stays 2.5.
    await _insert(
        telemetry_db, session_hash="00000010", kind="fetch_failure", minutes_ago=15
    )
    # A sampled page load standing for 1.5: with the 1 above, 2.5 page loads,
    # rounded half UP to 3 (a half-to-even round would read 2).
    await _insert(telemetry_db, session_hash="0000000f", minutes_ago=3, weight=1.5)

    window = await store.read_window(
        telemetry_db, surface="web", origin="https://qontinui.io", minutes=15
    )
    assert window.observed_sessions == 3
    assert window.error_sessions == 2
    assert window.estimated_sessions == 3
    assert [(k.kind, k.events, k.sessions) for k in window.kinds] == [
        ("cors_failure", 1, 1),
        ("fetch_failure", 1, 1),
    ]
    assert window.hosts == []


@pytest.mark.asyncio
async def test_a_report_only_violation_names_its_host_and_is_no_incident(
    client: httpx.AsyncClient, telemetry_db: AsyncSession
) -> None:
    for session_hash, failure_class, host in (
        ("0000000a", "report_only", "reported.test"),
        ("0000000b", "opaque", "blocked.test"),
    ):
        response = await _post(
            client,
            _event(
                kind="csp_violation",
                session_hash=session_hash,
                failure_class=failure_class,
                request_host=host,
            ),
        )
        assert response.status_code == 204, response.text
    await telemetry_db.execute(
        text(
            f"UPDATE {store.TABLE} SET bucket_start = bucket_start - interval '1 minute'"
        )
    )

    window = await store.read_window(
        telemetry_db, surface="web", origin="https://qontinui.io", minutes=15
    )
    assert window.observed_sessions == 2
    assert window.error_sessions == 1
    assert [(k.kind, k.events) for k in window.kinds] == [("csp_violation", 1)]
    assert [(h.kind, h.request_host) for h in window.hosts] == [
        ("csp_violation", "blocked.test"),
        ("csp_violation", "reported.test"),
    ]


async def _insert_hosts(
    db: AsyncSession, count: int, *, kind: str = "cors_failure"
) -> None:
    """``count`` distinct hosts, one page load each, in the last complete
    minute."""
    await db.execute(
        text(
            f"INSERT INTO {store.TABLE} (bucket_start, surface, origin, kind, "
            f"request_host, session_hash, event_count, weight) "
            f"SELECT date_trunc('minute', now()) - interval '1 minute', 'web', "
            f"'https://qontinui.io', :kind, "
            f"'h' || lpad(n::text, 4, '0') || '.test', '00000001', 1, 1 "
            f"FROM generate_series(1, :count) AS n"
        ),
        {"count": count, "kind": kind},
    )


@pytest.mark.asyncio
async def test_the_window_lists_every_host_up_to_its_bound(
    telemetry_db: AsyncSession,
) -> None:
    await _insert_hosts(telemetry_db, 200)
    window = await store.read_window(
        telemetry_db, surface="web", origin="https://qontinui.io", minutes=15
    )
    assert len(window.hosts) == 200
    assert window.hosts_truncated_kinds == []


async def _insert_host(
    db: AsyncSession, request_host: str, *, session_hash: str, events: int
) -> None:
    """One ``cors_failure`` row for one host, in the last complete minute."""
    await db.execute(
        text(
            f"INSERT INTO {store.TABLE} (bucket_start, surface, origin, kind, "
            f"request_host, session_hash, event_count, weight) VALUES "
            f"(date_trunc('minute', now()) - interval '1 minute', 'web', "
            f"'https://qontinui.io', 'cors_failure', :host, :hash, :events, 1)"
        ),
        {"host": request_host, "hash": session_hash, "events": events},
    )


@pytest.mark.asyncio
async def test_the_window_ranks_hosts_by_page_loads_then_events_past_its_bound(
    client: httpx.AsyncClient,
    telemetry_db: AsyncSession,
    coord_key: Ed25519PrivateKey,
) -> None:
    # 199 hosts with one page load and 9 events each, leaving one place for the
    # three below, which all sort after them by name.
    await _insert_hosts(telemetry_db, 199)
    await telemetry_db.execute(
        text(f"UPDATE {store.TABLE} SET event_count = 9"),
    )
    # Two page loads, 2 events: more page loads must beat more events.
    for session_hash in ("00000001", "00000002"):
        await _insert_host(
            telemetry_db, "x-loads.test", session_hash=session_hash, events=1
        )
    # One page load, 50 events: events decide among one-load hosts, over name.
    await _insert_host(
        telemetry_db, "y-events.test", session_hash="00000001", events=50
    )
    await _insert_host(telemetry_db, "a-first.test", session_hash="00000001", events=1)
    # Its own bound: the cors_failure hosts cannot push it out.
    await _insert_hosts(telemetry_db, 1, kind="fetch_failure")

    response = await _window(client, _observer_token(coord_key))
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["hosts_truncated_kinds"] == ["cors_failure"]
    cors = [h["request_host"] for h in body["hosts"] if h["kind"] == "cors_failure"]
    # 202 cors hosts for 200 places: x-loads on page loads, y-events on events,
    # then 198 of the 9-event hosts by name.
    assert len(cors) == 200
    assert "x-loads.test" in cors and "y-events.test" in cors
    assert "h0198.test" in cors and "h0199.test" not in cors
    assert "a-first.test" not in cors
    assert [h["kind"] for h in body["hosts"]].count("fetch_failure") == 1
    assert cors == sorted(cors)


@pytest.mark.asyncio
async def test_the_window_prefers_page_loads_over_events_for_the_last_place(
    telemetry_db: AsyncSession,
) -> None:
    await _insert_hosts(telemetry_db, 199)
    await telemetry_db.execute(
        text(
            f"INSERT INTO {store.TABLE} (bucket_start, surface, origin, kind, "
            f"request_host, session_hash, event_count, weight) "
            f"SELECT bucket_start, surface, origin, kind, request_host, "
            f"'00000002', 1, 1 FROM {store.TABLE}"
        )
    )
    for session_hash in ("00000001", "00000002"):
        await _insert_host(
            telemetry_db, "x-loads.test", session_hash=session_hash, events=2
        )
    await _insert_host(
        telemetry_db, "y-events.test", session_hash="00000001", events=50
    )

    window = await store.read_window(
        telemetry_db, surface="web", origin="https://qontinui.io", minutes=15
    )
    hosts = [h.request_host for h in window.hosts]
    assert "x-loads.test" in hosts and "y-events.test" not in hosts
    assert window.hosts_truncated_kinds == ["cors_failure"]


# ---------------------------------------------------------------------------
# 9: the memory routes refuse the observer's subject
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_memory_routes_refuse_the_observer_subject(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Pins ``memory._principal_from_service_claims``'s subject check from the
    other side: a token minted for the telemetry window reads no tenant's
    memories."""
    monkeypatch.setattr(
        memory_ep.coord_jwks_client,
        "verify_token",
        AsyncMock(
            return_value={
                "token_kind": "coord_service",
                "sub": "coord-client-telemetry-observer",
                "tenant_id": str(uuid4()),
            }
        ),
    )
    with pytest.raises(HTTPException) as refused:
        await memory_ep.get_memory_tenant(
            request=MagicMock(),
            user=None,
            credentials=HTTPAuthorizationCredentials(
                scheme="Bearer", credentials="observer-token"
            ),
        )
    assert refused.value.status_code == 401
    assert refused.value.detail == "coord service token has unexpected subject"


# ---------------------------------------------------------------------------
# 10: retention
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_prune_deletes_rows_past_seven_days_and_keeps_the_rest(
    telemetry_db: AsyncSession,
) -> None:
    await _insert(telemetry_db, session_hash="00000008", age_days=8)
    await _insert(telemetry_db, session_hash="00000006", age_days=6)

    outcome = await store.prune_expired(telemetry_db)

    assert outcome == store.PruneOutcome(table_present=True, deleted=1, kept=1)
    assert [row["session_hash"] for row in await _rows(telemetry_db)] == ["00000006"]


class _LogRecorder:
    """Stands in for the store's module logger (structlog caches a logger on
    first use, so ``capture_logs`` cannot be relied on for it)."""

    def __init__(self) -> None:
        self.lines: list[tuple[str, str, dict[str, Any]]] = []

    def info(self, event: str, **fields: Any) -> None:
        self.lines.append(("info", event, fields))

    def warning(self, event: str, **fields: Any) -> None:
        self.lines.append(("warning", event, fields))


@pytest.mark.asyncio
async def test_the_prune_job_logs_one_line_of_counts(
    telemetry_db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    recorder = _LogRecorder()
    monkeypatch.setattr(store, "logger", recorder)
    await _insert(telemetry_db, session_hash="00000009", age_days=9)
    await _insert(telemetry_db, session_hash="00000001", age_days=1)

    result = await store.run_client_telemetry_prune(telemetry_db)

    assert result == {"table_present": True, "deleted": 1, "kept": 1}
    assert recorder.lines == [
        ("info", "client_telemetry_prune", {"deleted": 1, "kept": 1})
    ]


@pytest.mark.asyncio
async def test_the_prune_job_reports_a_missing_table_as_absent(
    async_db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    recorder = _LogRecorder()
    monkeypatch.setattr(store, "logger", recorder)

    result = await store.run_client_telemetry_prune(async_db_session)

    assert result == {"table_present": False, "deleted": 0, "kept": 0}
    assert [line[:2] for line in recorder.lines] == [
        ("warning", "client_telemetry_minute_buckets absent — migration not applied")
    ]


def test_the_prune_is_scheduled_daily_and_at_boot() -> None:
    from app.core import scheduler as scheduler_mod

    task = scheduler_mod.scheduler._tasks["client_telemetry_prune"]  # noqa: SLF001
    assert task.coro is scheduler_mod._job_client_telemetry_prune  # noqa: SLF001
    assert task.interval_seconds == 86400.0
    assert task.cron is None
    assert task.run_at_boot is True


# ---------------------------------------------------------------------------
# The kinds, spelt in three places
# ---------------------------------------------------------------------------


def test_the_stored_kinds_agree_with_the_migration_and_the_beacon() -> None:
    migration = load_revision_module(MIGRATION, "clienttel_inhouse_01_kinds")
    assert migration._KINDS == store.STORED_KINDS  # noqa: SLF001

    source = TYPES_TS.read_text(encoding="utf-8")
    union = re.search(r"export type ClientTelemetryKind =(?P<body>[^;]+);", source)
    assert union is not None, f"ClientTelemetryKind not found in {TYPES_TS}"
    beacon_kinds = tuple(re.findall(r'"([a-z_]+)"', union.group("body")))
    assert beacon_kinds == store.STORED_KINDS


def test_origins_normalize_to_https_host() -> None:
    assert ct.normalize_origin("qontinui.io") == "https://qontinui.io"
    assert ct.normalize_origin("HTTPS://Qontinui.IO:443") == "https://qontinui.io"
    assert ct.normalize_origin("http://localhost:3000") == "https://localhost:3000"
    assert ct.normalize_origin("https://qontinui.io/") == "https://qontinui.io"
    for invalid in ("https://qontinui.io/x", "https://a@b.io", "https://q.io?x=1", ""):
        assert ct.normalize_origin(invalid) is None, invalid


def test_the_shared_cors_rule_matches_starlettes() -> None:
    from starlette.middleware.cors import CORSMiddleware

    from app.core import cors

    reference = CORSMiddleware(
        app=MagicMock(),
        allow_origins=cors.cors_allowed_origins(),
        allow_origin_regex=cors.cors_origin_regex(),
    )
    for origin in (
        "https://qontinui.io",
        "https://app.qontinui.io",
        "https://qontinui.io.attacker.com",
        "http://localhost:3000",
        "http://localhost:3000/",
        "https://evil.example.com",
        "null",
    ):
        assert cors.origin_is_allowed(origin) == reference.is_allowed_origin(origin), (
            origin
        )
