"""The push-device routes, through the whole app and a real database.

Registering a push token is one statement, so it cannot collide.

A check followed by an insert let the loser of two concurrent registrations
fail on ``push_devices``' unique index, and PostgreSQL's text for that names the
token (``Key (push_token)=(<token>) already exists.``), which ``request_failed``
logged and Sentry was sent.

Listing them needs its router ahead of the devices one, whose
``GET /devices/{device_id}`` matches the same path.
"""

from __future__ import annotations

import asyncio
import io
import logging
import re
from collections.abc import AsyncIterator
from typing import Any
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
import structlog
from fastapi import Request
from sqlalchemy import delete, func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.api.deps import get_async_db, get_current_active_user_async
from app.models.push_device import PushDevice
from app.models.user import User

_URL = "/api/v1/devices/register-push"
_LIST_URL = "/api/v1/devices/push-devices"


@pytest_asyncio.fixture
async def users(test_engine: AsyncEngine) -> AsyncIterator[list[User]]:
    """Two committed users: the registrations run in sessions of their own."""
    maker = async_sessionmaker(test_engine, expire_on_commit=False)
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


async def _request(
    session: AsyncSession, user: User, method: str, path: str, **kwargs: Any
) -> httpx.Response:
    """One request through the whole app, as ``user`` on ``session``."""
    from app.main import app

    async def as_request(scope: Any, receive: Any, send: Any) -> None:
        await app(scope | {"caller": (session, user)}, receive, send)

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=as_request, raise_app_exceptions=False),
        base_url="http://test",
    ) as client:
        return await client.request(method, path, **kwargs)


async def _register(
    session: AsyncSession, user: User, body: dict[str, Any]
) -> httpx.Response:
    return await _request(session, user, "POST", _URL, json=body)


async def _callers_session(request: Request) -> AsyncSession:
    session: AsyncSession = request.scope["caller"][0]
    return session


async def _callers_user(request: Request) -> User:
    user: User = request.scope["caller"][1]
    return user


@pytest.fixture
def per_request_overrides(booted_app: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    """Each request gets the session and user its caller put in its scope."""
    from app.main import app

    overrides = app.dependency_overrides
    monkeypatch.setitem(overrides, get_async_db, _callers_session)
    monkeypatch.setitem(overrides, get_current_active_user_async, _callers_user)


@pytest.mark.asyncio
async def test_two_concurrent_registrations_of_one_token_both_succeed(
    test_engine: AsyncEngine,
    users: list[User],
    per_request_overrides: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The first registration commits only once PostgreSQL reports the second
    one waiting on it, so the two always meet at the unique index."""
    token = f"ExponentPushToken[zz-race-{uuid4().hex}]"
    maker = async_sessionmaker(test_engine, expire_on_commit=False)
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
        async with maker() as first, maker() as second, maker() as watcher:
            pid = await first.scalar(select(func.pg_backend_pid()))
            wrote = asyncio.Event()
            commit = first.commit

            async def commit_when_met() -> None:
                await first.flush()
                wrote.set()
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
                    await asyncio.sleep(0.05)
                else:
                    raise AssertionError("the second registration never waited")
                await commit()

            monkeypatch.setattr(first, "commit", commit_when_met)

            async def register_second() -> Any:
                await wrote.wait()
                return await _register(
                    second,
                    users[1],
                    {"push_token": token, "platform": "ios", "device_name": "two"},
                )

            one, two = await asyncio.gather(
                _register(first, users[0], {"push_token": token, "device_name": "one"}),
                register_second(),
            )
    finally:
        root.removeHandler(handler)

    assert (one.status_code, two.status_code) == (201, 201)
    assert two.json()["id"] == one.json()["id"]
    async with maker() as db:
        (row,) = (
            await db.execute(select(PushDevice).where(PushDevice.push_token == token))
        ).scalars()
    assert (row.user_id, row.platform, row.device_name) == (users[1].id, "ios", "two")
    logged = lines.getvalue()
    assert logged.count("push_device_registered") == 2
    # The second registration took over the first one's row. Either may log
    # first: the commit that lets the second go on comes before both lines.
    plain = re.sub(r"\x1b\[[0-9;]*m", "", logged)
    created = {
        user.id: re.findall(r"created\W+(true|false)", line, re.I)
        for line in plain.splitlines()
        if "push_device_registered" in line
        for user in users
        if str(user.id) in line
    }
    assert created == {users[0].id: ["True"], users[1].id: ["False"]}
    assert token not in logged


@pytest.mark.asyncio
async def test_registering_a_known_token_reassigns_its_row(
    test_engine: AsyncEngine, users: list[User], per_request_overrides: None
) -> None:
    """The row keeps its id and creation time; everything else is the new
    registration's, on an instance the session already holds too."""
    token = f"ExponentPushToken[zz-known-{uuid4().hex}]"
    maker = async_sessionmaker(test_engine, expire_on_commit=False)
    async with maker() as db:
        before = (
            await _register(db, users[0], {"push_token": token, "device_name": "old"})
        ).json()
        held = (
            await db.execute(select(PushDevice).where(PushDevice.push_token == token))
        ).scalar_one()
        held.is_active = False
        await db.commit()

        after = (
            await _register(db, users[1], {"push_token": token, "platform": "android"})
        ).json()

    assert (after["id"], after["created_at"]) == (before["id"], before["created_at"])
    assert after["updated_at"] > before["updated_at"]
    assert after["user_id"] == str(users[1].id)
    assert (after["platform"], after["device_name"]) == ("android", None)
    assert after["is_active"] is True


@pytest.mark.asyncio
async def test_the_list_route_returns_only_the_callers_active_devices(
    test_engine: AsyncEngine, users: list[User], per_request_overrides: None
) -> None:
    """``GET /devices/{device_id}`` matches this path too, and would answer 422."""
    caller, other = users
    active, inactive, others = (
        f"ExponentPushToken[zz-list-{uuid4().hex}]" for _ in range(3)
    )
    maker = async_sessionmaker(test_engine, expire_on_commit=False)
    async with maker() as db:
        db.add_all(
            [
                PushDevice(user_id=caller.id, push_token=active, is_active=True),
                PushDevice(user_id=caller.id, push_token=inactive, is_active=False),
                PushDevice(user_id=other.id, push_token=others, is_active=True),
            ]
        )
        await db.commit()
        response = await _request(db, caller, "GET", _LIST_URL)

    assert response.status_code == 200
    assert [device["push_token"] for device in response.json()] == [active]
