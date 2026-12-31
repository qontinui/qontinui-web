"""Unregistering a push token by a body, and by the path older apps still use.

A token in the URL reaches every log that records a request line, on this side
of the deployment and in front of it. ``POST /devices/unregister-push`` takes it
in the body and no user credential: holding the token is the authority, so a
phone can finish a sign-out after its session is gone. The ``DELETE`` keeps
working until no active registration comes from a build that predates the
``POST``, which is what ``client_build`` counts.
"""

from __future__ import annotations

import asyncio
import io
import logging
import re
from collections.abc import AsyncIterator, Iterator
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
import structlog
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.api.deps import get_async_db, get_current_active_user_async
from app.middleware.rate_limit import user_limiter
from app.models.push_device import PushDevice
from app.models.user import User


@pytest.fixture
def maker(test_engine: AsyncEngine) -> async_sessionmaker[AsyncSession]:
    return async_sessionmaker(test_engine, expire_on_commit=False)


@pytest_asyncio.fixture
async def users(
    maker: async_sessionmaker[AsyncSession],
) -> AsyncIterator[list[User]]:
    """The caller, and somebody else."""
    made = [
        User(
            email=f"push_{uuid4()}@example.com",
            username=f"push_{uuid4().hex[:8]}",
            is_active=True,
            is_verified=True,
        )
        for _ in range(2)
    ]
    async with maker() as db:
        db.add_all(made)
        await db.commit()
    yield made
    async with maker() as db:
        ids = [user.id for user in made]
        await db.execute(delete(PushDevice).where(PushDevice.user_id.in_(ids)))
        await db.execute(delete(User).where(User.id.in_(ids)))
        await db.commit()


@pytest_asyncio.fixture
async def anonymous(
    booted_app: Any,
    maker: async_sessionmaker[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncIterator[httpx.AsyncClient]:
    """The whole app on the test database, with no credential."""
    from app.main import app

    async def session() -> AsyncIterator[AsyncSession]:
        async with maker() as db:
            yield db

    monkeypatch.setitem(app.dependency_overrides, get_async_db, session)
    # The unregister budget is per address, and every test here has the same one.
    user_limiter.reset()
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, raise_app_exceptions=False),
        base_url="http://test",
    ) as client:
        yield client
    user_limiter.reset()


@pytest.fixture
def client(
    anonymous: httpx.AsyncClient, users: list[User], monkeypatch: pytest.MonkeyPatch
) -> httpx.AsyncClient:
    """The same, signed in as the first user."""
    from app.main import app

    monkeypatch.setitem(
        app.dependency_overrides, get_current_active_user_async, lambda: users[0]
    )
    return anonymous


@pytest.fixture
def logged() -> Iterator[io.StringIO]:
    """Every line the app logs, as its own formatter renders it."""
    root = logging.getLogger()
    lines = io.StringIO()
    handler = logging.StreamHandler(lines)
    handler.setFormatter(
        next(
            h.formatter
            for h in root.handlers
            if isinstance(h.formatter, structlog.stdlib.ProcessorFormatter)
        )
    )
    root.addHandler(handler)
    try:
        yield lines
    finally:
        root.removeHandler(handler)


def _token() -> str:
    # Unique within its first 20 characters, the part the old log line kept.
    return f"ExpoPushToken[{uuid4().hex}]"


async def _add(maker: async_sessionmaker[AsyncSession], user: User, token: str) -> None:
    async with maker() as db:
        db.add(PushDevice(user_id=user.id, push_token=token, platform="android"))
        await db.commit()


async def _row(maker: async_sessionmaker[AsyncSession], token: str) -> PushDevice:
    async with maker() as db:
        return (
            await db.execute(select(PushDevice).where(PushDevice.push_token == token))
        ).scalar_one()


def _deactivations(lines: io.StringIO) -> list[tuple[str, str]]:
    """``(matched, via)`` of each deactivation line, none of which has a token
    field: the log sanitizer masks the value of one, so a search for the token
    itself would not notice it."""
    plain = re.sub(r"\x1b\[[0-9;]*m", "", lines.getvalue())
    found = []
    for line in plain.splitlines():
        if "push_device_deactivated" in line:
            matched = re.search(r"matched\W+(true|false)", line, re.I)
            via = re.search(r"via\W+(path|body)", line)
            assert matched and via, line
            assert "push_token" not in line
            found.append((matched[1].lower(), via[1]))
    return found


@pytest.mark.asyncio
async def test_a_token_in_the_body_deactivates_its_row_and_reaches_no_log_line(
    client: httpx.AsyncClient,
    maker: async_sessionmaker[AsyncSession],
    users: list[User],
    logged: io.StringIO,
) -> None:
    token = _token()
    await _add(maker, users[0], token)
    rows = []
    for _ in range(2):
        got = await client.post(
            "/api/v1/devices/unregister-push", json={"push_token": token}
        )
        assert (got.status_code, got.json()) == (
            200,
            {"message": "Push device deactivated"},
        )
        rows.append(await _row(maker, token))
    assert [row.is_active for row in rows] == [False, False]
    assert rows[1].updated_at == rows[0].updated_at
    assert _deactivations(logged) == [("true", "body"), ("true", "body")]
    assert "http_request" in logged.getvalue()
    assert token[:20] not in logged.getvalue()


@pytest.mark.asyncio
async def test_the_path_older_apps_call_still_deactivates(
    client: httpx.AsyncClient,
    maker: async_sessionmaker[AsyncSession],
    users: list[User],
    logged: io.StringIO,
) -> None:
    token = _token()
    await _add(maker, users[0], token)
    got = await client.delete(f"/api/v1/devices/push-devices/{token}")
    assert got.status_code == 200
    assert (await _row(maker, token)).is_active is False
    assert _deactivations(logged) == [("true", "path")]
    assert token[:20] not in logged.getvalue()


@pytest.mark.asyncio
async def test_the_path_leaves_another_users_token_active(
    client: httpx.AsyncClient,
    maker: async_sessionmaker[AsyncSession],
    users: list[User],
    logged: io.StringIO,
) -> None:
    theirs = _token()
    await _add(maker, users[1], theirs)
    answers = [
        await client.delete(f"/api/v1/devices/push-devices/{token}")
        for token in (theirs, _token())
    ]
    assert [a.status_code for a in answers] == [200, 200]
    assert answers[0].json() == answers[1].json()
    assert (await _row(maker, theirs)).is_active is True
    assert _deactivations(logged) == [("false", "path"), ("false", "path")]
    assert logged.getvalue().count(str(users[0].id)) >= 2
    assert str(users[1].id) not in logged.getvalue()


@pytest.mark.asyncio
async def test_a_token_too_long_to_be_stored_is_refused_without_being_repeated(
    client: httpx.AsyncClient, logged: io.StringIO
) -> None:
    token = _token().ljust(256, "z")
    got = await client.post(
        "/api/v1/devices/unregister-push", json={"push_token": token}
    )
    assert got.status_code == 422
    assert "push_token" in got.text
    assert token[:20] not in got.text
    assert token[:20] not in logged.getvalue()


@pytest.mark.asyncio
async def test_a_token_holder_with_no_session_deactivates_its_row(
    anonymous: httpx.AsyncClient,
    maker: async_sessionmaker[AsyncSession],
    users: list[User],
    logged: io.StringIO,
) -> None:
    token = _token()
    await _add(maker, users[0], token)
    got = await anonymous.post(
        "/api/v1/devices/unregister-push", json={"push_token": token}
    )
    assert (got.status_code, got.json()) == (
        200,
        {"message": "Push device deactivated"},
    )
    assert (await _row(maker, token)).is_active is False
    assert _deactivations(logged) == [("true", "body")]
    # The line names the row's user, the only one there is to name.
    assert str(users[0].id) in logged.getvalue()
    assert token[:20] not in logged.getvalue()


@pytest.mark.parametrize(
    "headers",
    [{"Authorization": "Bearer junk"}, {"Cookie": "access_token=junk"}],
    ids=["bearer", "cookie"],
)
@pytest.mark.asyncio
async def test_a_credential_sent_with_the_token_is_ignored(
    anonymous: httpx.AsyncClient,
    maker: async_sessionmaker[AsyncSession],
    users: list[User],
    headers: dict[str, str],
) -> None:
    token = _token()
    await _add(maker, users[0], token)
    got = await anonymous.post(
        "/api/v1/devices/unregister-push", json={"push_token": token}, headers=headers
    )
    assert (got.status_code, got.json()) == (
        200,
        {"message": "Push device deactivated"},
    )
    assert (await _row(maker, token)).is_active is False


@pytest.mark.asyncio
async def test_it_waits_for_a_change_in_flight_and_reads_the_result(
    anonymous: httpx.AsyncClient,
    maker: async_sessionmaker[AsyncSession],
    users: list[User],
) -> None:
    """Without the row lock it reads the row as it was before the change."""
    token = _token()
    await _add(maker, users[0], token)
    earlier = datetime(2026, 1, 1, tzinfo=UTC)
    async with maker() as db, maker() as watcher:
        pid = await db.scalar(select(func.pg_backend_pid()))
        await db.execute(
            update(PushDevice)
            .where(PushDevice.push_token == token)
            .values(is_active=False, updated_at=earlier)
        )
        call = asyncio.create_task(
            anonymous.post(
                "/api/v1/devices/unregister-push", json={"push_token": token}
            )
        )
        for _ in range(200):
            # Snapshotted once per transaction, so cleared for each poll.
            await watcher.execute(text("SELECT pg_stat_clear_snapshot()"))
            if await watcher.scalar(
                text(
                    "SELECT count(*) FROM pg_stat_activity "
                    "WHERE :pid = ANY(pg_blocking_pids(pid))"
                ),
                {"pid": pid},
            ):
                break
            assert not call.done()
            await asyncio.sleep(0.05)
        else:
            raise AssertionError("the unregister never waited")
        await db.commit()
    assert (await call).status_code == 200
    # Already inactive, so its time is the first deactivation's.
    assert (await _row(maker, token)).updated_at == earlier


@pytest.mark.asyncio
async def test_a_token_the_column_cannot_hold_is_refused(
    client: httpx.AsyncClient,
) -> None:
    by_body = await client.post(
        "/api/v1/devices/unregister-push", json={"push_token": "Expo\x00Token"}
    )
    by_path = await client.delete("/api/v1/devices/push-devices/Expo%00Token")
    assert [by_body.status_code, by_path.status_code] == [422, 422]


@pytest.mark.asyncio
async def test_the_body_deactivates_another_users_token_and_answers_like_an_unknown_one(
    client: httpx.AsyncClient,
    maker: async_sessionmaker[AsyncSession],
    users: list[User],
    logged: io.StringIO,
) -> None:
    """The caller is signed in as somebody else, and that changes nothing."""
    theirs, unknown = _token(), _token()
    await _add(maker, users[1], theirs)
    answers = [
        await client.post("/api/v1/devices/unregister-push", json={"push_token": token})
        for token in (theirs, unknown)
    ]
    assert [a.status_code for a in answers] == [200, 200]
    assert answers[0].json() == answers[1].json()
    assert (await _row(maker, theirs)).is_active is False
    assert _deactivations(logged) == [("true", "body"), ("false", "body")]
    assert theirs[:20] not in logged.getvalue()
    assert unknown[:20] not in logged.getvalue()


@pytest.mark.asyncio
async def test_the_path_still_needs_a_credential(
    anonymous: httpx.AsyncClient,
    maker: async_sessionmaker[AsyncSession],
    users: list[User],
) -> None:
    token = _token()
    await _add(maker, users[0], token)
    got = await anonymous.delete(f"/api/v1/devices/push-devices/{token}")
    assert got.status_code == 401
    assert (await _row(maker, token)).is_active is True


@pytest.mark.asyncio
async def test_a_new_bearer_per_call_does_not_renew_the_budget_of_an_address(
    anonymous: httpx.AsyncClient,
) -> None:
    codes = [
        (
            await anonymous.post(
                "/api/v1/devices/unregister-push",
                json={"push_token": _token()},
                headers={"Authorization": f"Bearer junk-{i}"},
            )
        ).status_code
        for i in range(21)
    ]
    assert codes == [200] * 20 + [429]


@pytest.mark.asyncio
async def test_each_registration_writes_the_build_it_came_from_or_none(
    client: httpx.AsyncClient, maker: async_sessionmaker[AsyncSession]
) -> None:
    """A phone that goes back to a build that sends none must count as one."""
    token = _token()
    stored = []
    for build in ({"client_build": 42}, {"client_build": 43}, {}):
        got = await client.post(
            "/api/v1/devices/register-push", json={"push_token": token} | build
        )
        assert got.status_code == 201
        stored.append((await _row(maker, token)).client_build)
    assert stored == [42, 43, None]


@pytest.mark.parametrize("build", [0, 2**31, "a"])
@pytest.mark.asyncio
async def test_a_build_the_column_cannot_hold_is_refused(
    client: httpx.AsyncClient, build: Any
) -> None:
    got = await client.post(
        "/api/v1/devices/register-push",
        json={"push_token": _token(), "client_build": build},
    )
    assert got.status_code == 422
