"""A request that fails in the database, through the app's own engine, logs no
bound value.

``tests/test_driver_error_scrub.py`` covers the scrub itself, on engines it
builds; this one holds the engine ``app.db.session`` serves requests with to it.
"""

from __future__ import annotations

import io
import logging
from collections.abc import AsyncIterator

import httpx
import pytest
import structlog
from sqlalchemy import text

from app.api.deps import get_async_db, get_current_active_user_async
from app.db.session import async_engine
from app.main import app

_BOUND = "zz-bound-value-4c1d"


@pytest.mark.asyncio
async def test_a_value_the_driver_refuses_is_not_logged(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def db() -> AsyncIterator[None]:
        # Bound to a UUID, which the driver refuses, quoting it. No table is
        # read, so this needs none of the suite's own engine or schema.
        async with async_engine.connect() as connection:
            await connection.execute(
                text("SELECT CAST(:value AS uuid)"), {"value": _BOUND}
            )
        yield None

    monkeypatch.setitem(app.dependency_overrides, get_async_db, db)
    monkeypatch.setitem(
        app.dependency_overrides, get_current_active_user_async, lambda: None
    )
    # An earlier test on another event loop may have left a connection in the
    # app's pool, and it cannot be used here. Drop the pool without closing it:
    # closing would need the loop it was opened on.
    await async_engine.dispose(close=False)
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
    events: list[str] = []

    def note_event(record: logging.LogRecord) -> bool:
        if isinstance(record.msg, dict):
            events.append(record.msg["event"])
        return True

    handler.addFilter(note_event)
    root.addHandler(handler)
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            response = await client.delete(
                "/api/v1/devices/push-devices/ExponentPushToken[x]"
            )
    finally:
        root.removeHandler(handler)
        await async_engine.dispose()
    assert response.status_code == 500
    assert _BOUND not in response.text
    assert events.count("unhandled_exception") == 1
    # The failure is the driver refusing the value, and not one before it.
    assert "DataError" in log.getvalue()
    assert _BOUND not in log.getvalue()
