"""The two client-telemetry routes, entered the way their populations enter them.

Tests 1 and 8 of Phase 5 (W1) of plan
``2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry``.
The routes have two populations:

* **the beacon**, a page on an allowed origin, which POSTs one event to
  ``/api/v1/client-telemetry/events``;
* **coord's observer**, which reads ``/api/v1/client-telemetry/window`` with a
  short-lived coord service token.

``tests/test_client_telemetry.py`` covers both routes in depth. These two keep
the request's path real. It goes through ``app.main.app``: the middleware stack,
the body cap and the router. The window's bearer is checked by the real
verifier, the one ``coord_jwks_client`` every coord-token route shares, against
a key set of which only the fetch is replaced. Only the database session is the
test's own.

They import nothing this phase added, so without the phase they fail on the
missing routes, not on an import. That is what makes them the phase's arming
tests (``qontinui-claude-config/scripts/arming-record.sh``). For the same
reason the table is built from the phase's own revision only where that file
exists. Without the phase there is no revision, no table and no route, and each
test's first request is refused before any table is read.
"""

from __future__ import annotations

import base64
import json
import time
from collections.abc import AsyncIterator, Iterator
from datetime import datetime
from typing import Any
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import jwt as pyjwt
import pytest
import pytest_asyncio
from alembic.migration import MigrationContext
from alembic.operations import Operations
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_async_db
from app.core.single_flight_cache import SingleFlight
from app.middleware.rate_limit import user_limiter
from app.services import coord_jwks
from tests._alembic_harness import backend_root, load_revision_module

INGEST = "/api/v1/client-telemetry/events"
WINDOW = "/api/v1/client-telemetry/window"

TABLE = "web.client_telemetry_minute_buckets"
ORIGIN = "https://qontinui.io"
SENT = {"Content-Type": "application/json", "Origin": ORIGIN}
REVISION = (
    backend_root() / "alembic" / "versions" / "clienttel_inhouse_01_minute_buckets.py"
)
KID = "coord-ed25519-clienttel-population"


def _create_table(sync_session: Any) -> None:
    """Run the phase's revision on the test's connection, where it exists."""
    if not REVISION.is_file():
        return
    module = load_revision_module(REVISION, "clienttel_inhouse_01_population")
    context = MigrationContext.configure(sync_session.connection())
    with Operations.context(context):
        module.upgrade()


@pytest_asyncio.fixture
async def telemetry_db(async_db_session: AsyncSession) -> AsyncSession:
    await async_db_session.run_sync(_create_table)
    return async_db_session


@pytest_asyncio.fixture
async def client(telemetry_db: AsyncSession) -> AsyncIterator[httpx.AsyncClient]:
    from app.main import app

    async def _db() -> AsyncIterator[AsyncSession]:
        yield telemetry_db

    app.dependency_overrides[get_async_db] = _db
    try:
        transport = httpx.ASGITransport(app=app, client=("198.51.100.23", 4711))
        async with httpx.AsyncClient(
            transport=transport, base_url="http://testserver"
        ) as c:
            yield c
    finally:
        app.dependency_overrides.pop(get_async_db, None)


@pytest.fixture(autouse=True)
def _fresh_limiter() -> Iterator[None]:
    """Every rate-limit bucket starts empty, so no other test's posts count."""
    user_limiter.reset()
    yield
    user_limiter.reset()


@pytest.fixture
def coord_key(monkeypatch: pytest.MonkeyPatch) -> Ed25519PrivateKey:
    """A coord signing key whose public half the shared verifier is served."""
    private = Ed25519PrivateKey.generate()
    x = base64.urlsafe_b64encode(private.public_key().public_bytes_raw())
    jwks = {
        "keys": [
            {
                "kty": "OKP",
                "crv": "Ed25519",
                "use": "sig",
                "alg": "EdDSA",
                "kid": KID,
                "x": x.rstrip(b"=").decode("ascii"),
            }
        ]
    }
    verifier = coord_jwks.coord_jwks_client
    monkeypatch.setattr(verifier, "_fetch_jwks", AsyncMock(return_value=jwks))
    monkeypatch.setattr(verifier, "_jwks", None)
    monkeypatch.setattr(verifier, "_fetched_at", None)
    monkeypatch.setattr(verifier, "_forced_at", None)
    monkeypatch.setattr(verifier, "_failure", None)
    monkeypatch.setattr(verifier, "_flight", SingleFlight())
    return private


def _bearer(key: Ed25519PrivateKey, **claims: Any) -> dict[str, str]:
    now = int(time.time())
    payload = {"iss": "qontinui-coord", "iat": now, "exp": now + 300, **claims}
    token = pyjwt.encode(
        payload, key, algorithm="EdDSA", headers={"kid": KID, "typ": "JWT"}
    )
    return {"Authorization": f"Bearer {token}"}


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


async def _rows(db: AsyncSession) -> list[dict[str, Any]]:
    result = await db.execute(text(f"SELECT * FROM {TABLE} ORDER BY session_hash"))
    return [dict(row._mapping) for row in result]


@pytest.mark.asyncio
async def test_the_beacons_post_is_stored_and_the_same_page_load_adds_up(
    client: httpx.AsyncClient, telemetry_db: AsyncSession
) -> None:
    body = json.dumps(_event())

    first = await client.post(INGEST, content=body, headers=SENT)
    assert first.status_code == 204, first.text
    rows = await _rows(telemetry_db)
    assert len(rows) == 1
    assert rows[0]["kind"] == "page_view"
    assert rows[0]["event_count"] == 1
    assert rows[0]["weight"] == 1.0
    assert rows[0]["origin"] == "https://qontinui.io"
    assert rows[0]["route_template"] == "/projects/:id"
    assert rows[0]["session_hash"] == "0000000a"
    assert rows[0]["request_host"] == ""

    again = await client.post(INGEST, content=body, headers=SENT)
    assert again.status_code == 204, again.text
    rows = await _rows(telemetry_db)
    assert len(rows) == 1
    assert rows[0]["event_count"] == 2
    assert rows[0]["weight"] == 2.0


@pytest.mark.asyncio
async def test_coords_window_read_admits_only_its_observer_token(
    client: httpx.AsyncClient,
    telemetry_db: AsyncSession,
    coord_key: Ed25519PrivateKey,
) -> None:
    query: dict[str, str | int] = {
        "surface": "web",
        "origin": "qontinui.io",
        "minutes": 15,
    }

    no_token = await client.get(WINDOW, params=query)
    memory_proxy = await client.get(
        WINDOW,
        params=query,
        headers=_bearer(
            coord_key,
            sub="coord-memory-proxy",
            token_kind="coord_service",
            tenant_id=str(uuid4()),
        ),
    )
    device = await client.get(
        WINDOW,
        params=query,
        headers=_bearer(
            coord_key,
            sub=str(uuid4()),
            user_id=str(uuid4()),
            device_id=str(uuid4()),
            tenant_id=str(uuid4()),
        ),
    )
    for refused in (no_token, memory_proxy, device):
        assert refused.status_code == 401, refused.text
        assert refused.headers["WWW-Authenticate"] == "Bearer"
        assert "observed_sessions" not in refused.text

    # Fixture F, through the ingest, then moved into the last complete minute:
    # the window never reads the minute still receiving events.
    fixture_f = [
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
    fixture_f += [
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
    for event in fixture_f:
        sent = await client.post(INGEST, content=json.dumps(event), headers=SENT)
        assert sent.status_code == 204, sent.text
    await telemetry_db.execute(
        text(f"UPDATE {TABLE} SET bucket_start = bucket_start - interval '1 minute'")
    )

    admitted = await client.get(
        WINDOW,
        params=query,
        headers=_bearer(
            coord_key,
            sub="coord-client-telemetry-observer",
            token_kind="coord_service",
        ),
    )
    assert admitted.status_code == 200, admitted.text
    body = admitted.json()
    assert list(body) == [
        "surface",
        "origin",
        "release",
        "window_start",
        "window_end",
        "observed_sessions",
        "estimated_sessions",
        "error_sessions",
        "kinds",
        "hosts",
        "hosts_truncated_kinds",
        "auth_callback",
        "vitals",
    ]
    window_start, window_end = body.pop("window_start"), body.pop("window_end")
    assert window_start.endswith(":00Z") and window_end.endswith(":00Z")
    start = datetime.fromisoformat(window_start.replace("Z", "+00:00"))
    end = datetime.fromisoformat(window_end.replace("Z", "+00:00"))
    assert (end - start).total_seconds() == 15 * 60
    assert body == {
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
