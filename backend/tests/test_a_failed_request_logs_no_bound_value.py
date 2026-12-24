"""A request that fails in the database, through the app's own engine, logs no
bound value.

``tests/test_driver_error_scrub.py`` covers the scrub itself, on engines it
builds; this one holds the engine ``app.db.session`` serves requests with to it.
"""

from __future__ import annotations

import io
import logging
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
import structlog
from sqlalchemy.exc import DBAPIError

from app.api.deps import get_current_active_user_async
from app.db.session import async_engine
from app.main import app

_BOUND = "zz-bound-value-4c1d"


@pytest.mark.asyncio
async def test_a_value_the_driver_refuses_is_not_logged(
    test_engine: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The handler binds this id to a UUID column, and the driver quotes it.
    monkeypatch.setitem(
        app.dependency_overrides,
        get_current_active_user_async,
        lambda: SimpleNamespace(id=_BOUND),
    )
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
    root.addHandler(handler)
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            with pytest.raises(DBAPIError):
                await client.delete("/api/v1/devices/push-devices/ExponentPushToken[x]")
    finally:
        root.removeHandler(handler)
        await async_engine.dispose()
    assert "request_failed" in log.getvalue()
    assert _BOUND not in log.getvalue()
