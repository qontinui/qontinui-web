"""No copy of a database driver's error carries a bound value.

A driver quotes what it was given, and its text is copied down the exception
chain into ``unhandled_exception``'s line and traceback, into Sentry's event,
and into uvicorn's own record of an exception the app lets out. The app's engines replace that text (``app.db.driver_errors``),
and code that must tell one failure from another reads the SQLSTATE or the
constraint's name instead. Plan
``2026-12-19-credentials-in-request-paths-and-bound-values-reach-qontinui-webs-own-logs``,
D8.

The devices-socket, cost, follow-up and device-key readers are held to the same
outcomes by their own suites, whose ``test_engine`` carries the scrub too.
"""

from __future__ import annotations

import ast
import asyncio
import io
import json
import logging
import sqlite3
import traceback
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any
from uuid import uuid4

import asyncpg
import httpx
import pytest
import structlog
from fastapi import HTTPException
from sqlalchemy import create_engine, event, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from app.core import sentry_config
from app.db import session as db_session
from app.db.driver_errors import (
    UNIQUE_VIOLATION,
    install_driver_error_scrub,
    sqlstate,
    violated_constraint,
)
from tests.test_client_telemetry import _configured_sentry_options, _sentry_client

_BOUND = "zz-bound-value-4c1d"

_SCHEMA = (
    "CREATE TYPE pg_temp.scrub_mood AS ENUM ('calm')",
    "CREATE TEMP TABLE scrub_probe (code text CONSTRAINT uq_scrub_probe_code UNIQUE,"
    " label text NOT NULL, owner uuid, mood pg_temp.scrub_mood)",
    f"INSERT INTO scrub_probe (code, label) VALUES ('{_BOUND}', 'x')",
)

#: Each failure: the statement that binds the value, the SQLSTATE it answers
#: and a word of the driver's own text for it.
_FAILURES = {
    "unique": (
        "INSERT INTO scrub_probe (code, label) VALUES (:value, 'y')",
        "23505",
        "already exists",
    ),
    "not_null": (
        "INSERT INTO scrub_probe (code, label) VALUES (:value || '-2', NULL)",
        "23502",
        "Failing row contains",
    ),
    "unencodable": (
        "SELECT 1 FROM scrub_probe WHERE owner = :value",
        "22000",
        "invalid input for query argument",
    ),
    # The codec raises one ``ValueError`` while handling another, and both quote.
    "unencodable_inet": (
        "SELECT CAST(:value AS inet)",
        "22000",
        "invalid input for query argument",
    ),
    "enum": (
        "UPDATE scrub_probe SET mood = :value",
        "22P02",
        "invalid input value for enum",
    ),
    "cast": ("SELECT CAST(CAST(:value AS text) AS integer)", "22P02", "invalid input"),
}


def _engine(*, scrubbed: bool) -> AsyncEngine:
    """An engine built as the app's are, with or without the scrub."""
    from tests.conftest import TEST_DATABASE_URL

    engine = create_async_engine(
        TEST_DATABASE_URL,
        poolclass=NullPool,
        hide_parameters=db_session.HIDE_PARAMETERS,
    )
    if scrubbed:
        install_driver_error_scrub(engine)
    return engine


async def _fail(engine: AsyncEngine, statement: str) -> None:
    async with engine.connect() as connection:
        for ddl in _SCHEMA:
            await connection.execute(text(ddl))
        await connection.execute(text(statement), {"value": _BOUND})


async def _written(
    engine: AsyncEngine, statement: str, monkeypatch: pytest.MonkeyPatch
) -> tuple[DBAPIError, dict[str, str]]:
    """The error a request running ``statement`` fails with, and what the
    failure writes: the answer, the backend's log, Sentry's event, and the
    record uvicorn would write had the error left the app."""
    import sentry_sdk

    from app.api.deps import get_async_db, get_current_active_user_async
    from app.main import app

    async def db() -> AsyncIterator[None]:
        await _fail(engine, statement)
        yield None

    root = logging.getLogger()
    log = io.StringIO()
    handler = logging.StreamHandler(log)
    handler.setFormatter(
        next(
            h.formatter
            for h in root.handlers
            if isinstance(h.formatter, structlog.stdlib.ProcessorFormatter)
        )
    )
    monkeypatch.setitem(app.dependency_overrides, get_async_db, db)
    monkeypatch.setitem(
        app.dependency_overrides, get_current_active_user_async, lambda: None
    )
    reported: list[Exception] = []
    root.addHandler(handler)
    try:
        monkeypatch.setattr(
            sentry_config,
            "capture_exception",
            lambda exc, **extra: reported.append(exc),
        )
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            response = await client.delete(
                "/api/v1/devices/push-devices/ExponentPushToken[x]"
            )
    finally:
        root.removeHandler(handler)
    assert response.status_code == 500
    # The app answers the failure itself; the error is the one it reported.
    (error,) = reported
    assert isinstance(error, DBAPIError)

    # What uvicorn writes for an exception the app lets out, which one raised
    # after the response has started still is.
    record = logging.LogRecord(
        "uvicorn.error",
        logging.ERROR,
        __file__,
        0,
        "Exception in ASGI application\n",
        None,
        (type(error), error, error.__traceback__),
    )
    client_, kept = _sentry_client(_configured_sentry_options(monkeypatch))
    with sentry_sdk.isolation_scope():
        sentry_sdk.get_current_scope().set_client(client_)
        sentry_sdk.capture_exception(error)
    client_.close()
    (event,) = kept
    return error, {
        "answer": response.text,
        "log": log.getvalue(),
        "uvicorn.error": logging.Formatter().format(record),
        "sentry": json.dumps([v["value"] for v in event["exception"]["values"]]),
    }


@pytest.mark.parametrize("failure", _FAILURES)
@pytest.mark.asyncio
async def test_a_failure_writes_no_bound_value(
    booted_app: Any, monkeypatch: pytest.MonkeyPatch, failure: str
) -> None:
    statement, state, driver_text = _FAILURES[failure]

    # The instrument: without the scrub each of them carries the value, the
    # answer because the suite runs as development, where a 500 has its detail.
    raw = _engine(scrubbed=False)
    _, leaked = await _written(raw, statement, monkeypatch)
    for where, written in leaked.items():
        assert _BOUND in written, where
        assert driver_text in written, where

    error, written_by = await _written(_engine(scrubbed=True), statement, monkeypatch)
    assert "unhandled_exception" in written_by["log"]
    for where, written in written_by.items():
        assert _BOUND not in written, where
        assert driver_text not in written, where
        # What is left still says what failed.
        assert f"[SQLSTATE {state}]" in written, where
    assert sqlstate(error) == state
    assert "scrub_probe" in str(error) or "SELECT CAST" in statement


@pytest.mark.asyncio
async def test_a_violation_keeps_what_names_it() -> None:
    with pytest.raises(IntegrityError) as raised:
        await _fail(_engine(scrubbed=True), _FAILURES["unique"][0])
    assert sqlstate(raised.value) == UNIQUE_VIOLATION
    assert violated_constraint(raised.value) == "uq_scrub_probe_code"
    assert str(raised.value.orig) == (
        "asyncpg.exceptions.UniqueViolationError [SQLSTATE 23505] "
        'constraint "uq_scrub_probe_code" table "scrub_probe" (driver text withheld)'
    )


@pytest.mark.asyncio
async def test_a_timeouts_own_message_is_kept() -> None:
    """The classes whose message names no value and is the diagnosis."""
    async with _engine(scrubbed=True).connect() as connection:
        await connection.execute(text("SET statement_timeout = 20"))
        with pytest.raises(DBAPIError) as raised:
            await connection.execute(text("SELECT pg_sleep(5)"))
    assert "canceling statement due to statement timeout" in str(raised.value)
    assert sqlstate(raised.value) == "57014"


def _fail_sync(statement: str) -> None:
    """:func:`_fail` on the sync driver, through a scrubbed engine."""
    from tests.conftest import TEST_DATABASE_URL

    engine = create_engine(
        TEST_DATABASE_URL.replace("+asyncpg", ""),
        poolclass=NullPool,
        hide_parameters=db_session.HIDE_PARAMETERS,
    )
    install_driver_error_scrub(engine)
    with engine.connect() as connection:
        for ddl in _SCHEMA:
            connection.execute(text(ddl))
        connection.execute(text(statement), {"value": _BOUND})


@pytest.mark.asyncio
async def test_a_missing_columns_name_is_kept() -> None:
    """All a schema behind its code has to show."""
    with pytest.raises(DBAPIError) as raised:
        await _fail(_engine(scrubbed=True), "SELECT no_such_column FROM scrub_probe")
    assert 'column "no_such_column" does not exist' in str(raised.value)


def test_a_connection_the_sync_driver_cannot_open_keeps_its_reason() -> None:
    engine = create_engine("postgresql://u:p@127.0.0.1:1/none", poolclass=NullPool)
    install_driver_error_scrub(engine)
    with pytest.raises(DBAPIError) as raised:
        engine.connect()
    assert "port 1 failed" in str(raised.value)


def test_a_read_only_message_and_a_note_do_not_stop_the_scrub() -> None:
    """The listener must not raise: SQLAlchemy would raise that instead."""
    engine = create_engine("sqlite://")
    member = ValueError(_BOUND)
    group = ExceptionGroup("several", [member])
    group.add_note(_BOUND)

    @event.listens_for(engine, "do_execute")
    def _refuse(*_: Any) -> None:
        raise sqlite3.IntegrityError(_BOUND) from group

    install_driver_error_scrub(engine)
    with engine.connect() as connection:
        with pytest.raises(IntegrityError) as raised:
            connection.execute(text("SELECT 1"))
    assert _BOUND not in "".join(traceback.format_exception(raised.value))


def test_the_sync_driver_is_scrubbed_and_read_too(test_engine: AsyncEngine) -> None:
    """psycopg2 keeps the same facts on ``diag``."""
    with pytest.raises(IntegrityError) as raised:
        _fail_sync(_FAILURES["unique"][0])
    assert _BOUND not in "".join(traceback.format_exception(raised.value))
    assert sqlstate(raised.value) == UNIQUE_VIOLATION
    assert violated_constraint(raised.value) == "uq_scrub_probe_code"


def test_an_exception_being_handled_is_left_as_it_is(test_engine: AsyncEngine) -> None:
    """The application's own exception is the failure's ``__context__``, and is
    still to be answered with. On the sync engine, because the async one runs a
    statement in a greenlet, whose errors carry no such context."""
    refusal = HTTPException(409, detail="already recorded")
    args = refusal.args
    with pytest.raises(IntegrityError) as raised:
        try:
            raise refusal
        except HTTPException:
            _fail_sync(_FAILURES["unique"][0])
    assert isinstance(raised.value.orig, Exception)
    assert raised.value.orig.__context__ is refusal
    assert (refusal.detail, refusal.args) == ("already recorded", args)


@pytest.mark.asyncio
async def test_a_cancellation_keeps_its_message() -> None:
    """anyio knows its own cancellations by the message they carry."""

    async def sleep() -> None:
        async with _engine(scrubbed=True).connect() as connection:
            started.set()
            await connection.execute(text("SELECT pg_sleep(30)"))

    started = asyncio.Event()
    task = asyncio.create_task(sleep())
    await started.wait()
    await asyncio.sleep(0)
    task.cancel("Cancelled by cancel scope 1")
    with pytest.raises(asyncio.CancelledError) as raised:
        await task
    assert raised.value.args == ("Cancelled by cancel scope 1",)


# --- the readers, on a real violation -----------------------------------------


@pytest.mark.asyncio
async def test_a_workflow_id_already_used_is_a_409(
    async_db_session: AsyncSession, test_user: Any
) -> None:
    from app.services.unified_workflow_service import UnifiedWorkflowService

    service = UnifiedWorkflowService()
    workflow = {"id": str(uuid4()), "name": "one"}
    await service.create_workflow(async_db_session, workflow, test_user.id)
    async_db_session.expunge_all()
    with pytest.raises(HTTPException) as refused:
        await service.create_workflow(async_db_session, workflow, test_user.id)
    assert refused.value.status_code == 409
    assert isinstance(refused.value.__cause__, IntegrityError)


@pytest.mark.asyncio
async def test_a_deleted_image_is_told_from_any_other_violation(
    async_db_session: AsyncSession,
) -> None:
    from app.crud import taste
    from app.models.taste import TASTE_PAIR_SOURCES

    pair: dict[str, Any] = {
        "tenant_id": uuid4(),
        "repo": None,
        "slot_id": None,
        "asset_a_sha256": "a" * 64,
        "asset_b_sha256": "b" * 64,
        "capture_a_sha256": None,
        "capture_b_sha256": None,
        "source": TASTE_PAIR_SOURCES[0],
        "uncertainty": None,
        "context": {},
        "pushed_by": "test",
    }
    with pytest.raises(taste.ImageAssetGone) as gone:
        await taste.push_pair(async_db_session, **pair)
    assert isinstance(gone.value.__cause__, IntegrityError)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("route", "args"),
    [
        ("list_runner_process_sessions", (None, 1, None)),
        ("get_runner_process_session_output", ("s", 1, 1, None)),
        ("search_runner_process_logs", ("q", None, 1, None)),
    ],
)
async def test_the_runner_logs_own_pool_answers_without_the_text(
    monkeypatch: pytest.MonkeyPatch, route: str, args: tuple[Any, ...]
) -> None:
    """These routes hold asyncpg connections of their own, past any engine."""
    from app.api.v1.endpoints import runner_logs

    refused = asyncpg.DataError(f"invalid input for query argument $3: {_BOUND}")

    class _Pool:
        def acquire(self) -> Any:
            raise refused

    async def pool() -> _Pool:
        return _Pool()

    monkeypatch.setattr(runner_logs, "get_runner_pool", pool)
    with structlog.testing.capture_logs() as logs:
        with pytest.raises(HTTPException) as answered:
            await getattr(runner_logs, route)(*args)
    assert answered.value.status_code == 503
    assert "DataError" in answered.value.detail
    assert _BOUND not in answered.value.detail
    assert _BOUND not in str(logs)
    # What Sentry and a traceback read of it.
    assert _BOUND not in "".join(traceback.format_exception(answered.value))


# --- every engine ---------------------------------------------------------------


def test_every_engine_the_app_creates_is_scrubbed() -> None:
    """Each engine under ``app`` is bound to a name that the same scope then
    hands to ``install_driver_error_scrub``."""
    app_dir = Path(db_session.__file__).resolve().parents[1]
    created, bare = [], []
    for path in sorted(app_dir.rglob("*.py")):
        source = path.read_text(encoding="utf-8")
        if "create_engine" not in source and "create_async_engine" not in source:
            continue
        blocks = (
            block
            for scope in ast.walk(ast.parse(source))
            for name in ("body", "orelse", "finalbody")
            if isinstance(block := getattr(scope, name, None), list)
        )
        for body in blocks:
            scrubbed = {
                ast.unparse(node.value.args[0])
                for node in body
                if isinstance(node, ast.Expr)
                and isinstance(node.value, ast.Call)
                and ast.unparse(node.value.func) == "install_driver_error_scrub"
            }
            for node in body:
                # A compound statement's own blocks are walked by themselves.
                if hasattr(node, "body"):
                    continue
                for call in ast.walk(node):
                    if isinstance(call, ast.Call) and ast.unparse(call.func).rpartition(
                        "."
                    )[2] in ("create_engine", "create_async_engine"):
                        where = f"{path.relative_to(app_dir).as_posix()}:{call.lineno}"
                        created.append(where)
                        bound = (
                            ast.unparse(node.targets[0])
                            if isinstance(node, ast.Assign) and node.value is call
                            else None
                        )
                        if bound not in scrubbed:
                            bare.append(where)
    assert len(created) >= 3, created
    assert bare == []
