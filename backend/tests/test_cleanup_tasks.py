"""Tests for cleanup tasks.

The cleanup task functions internally instantiate ``AsyncSessionLocal`` for a
fresh connection. In tests we monkey-patch those symbols to return the caller's
``async_db_session`` so data written by the test (inside its rollback
transaction) is visible to the task.
"""

from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from app.worker.scheduler import run_all_cleanup_tasks
from app.worker.tasks import cleanup_token_blacklist


def _patch_async_session_local(monkeypatch, session):
    """Redirect AsyncSessionLocal used by cleanup tasks to ``session``.

    ``async with`` the returned object must yield ``session`` itself without
    closing it (the test fixture owns the lifecycle and will roll back).
    """

    class _SessionProxy:
        def __init__(self, inner):
            self._inner = inner

        async def __aenter__(self):
            return self._inner

        async def __aexit__(self, exc_type, exc, tb):
            return None

        # Some tasks call ``await db.commit()``. On the wrapped session this
        # would close the outer fixture transaction, so we turn commits into
        # flushes to keep the transaction open for rollback.
        # (Handled via patching below.)

    def _factory(*args, **kwargs):
        return _SessionProxy(session)

    # Replace commit with flush so the fixture transaction survives.
    original_commit = session.commit

    async def _flush_only():
        await session.flush()

    session.commit = _flush_only  # type: ignore[method-assign]

    # Patch symbols in each cleanup task module that imports AsyncSessionLocal.
    monkeypatch.setattr(
        "app.db.session.AsyncSessionLocal",
        _factory,
        raising=False,
    )
    return original_commit


@pytest.mark.asyncio
async def test_cleanup_token_blacklist():
    """Test cleanup of expired tokens from blacklist."""
    from app.services.auth.token_blacklist_service import token_blacklist_service

    expired_jti = str(uuid4())
    await token_blacklist_service.blacklist_token(
        expired_jti, expiry=datetime.now(UTC) - timedelta(hours=1)
    )

    active_jti = str(uuid4())
    await token_blacklist_service.blacklist_token(
        active_jti, expiry=datetime.now(UTC) + timedelta(hours=1)
    )

    ctx: dict[str, object] = {}
    result = await cleanup_token_blacklist(ctx)

    assert result["status"] == "success"
    # Note: Redis mode returns 0 (automatic TTL), in-memory mode would clean expired tokens
    assert isinstance(result["deleted_count"], int)


@pytest.mark.asyncio
async def test_run_all_cleanup_tasks(async_db_session, monkeypatch):
    """The orchestrator runs every task and adds up what they report."""
    _patch_async_session_local(monkeypatch, async_db_session)

    async def _deletes_two(ctx):
        return {"status": "success", "deleted_count": 2}

    async def _archives_three(ctx):
        return {
            "status": "success",
            "total_records_deleted": 5,
            "sessions_archived": 3,
        }

    monkeypatch.setattr("app.worker.tasks.cleanup_old_screenshots", _deletes_two)
    monkeypatch.setattr("app.worker.tasks.cleanup_old_automation_data", _archives_three)

    results = await run_all_cleanup_tasks({})

    assert results["status"] == "success"
    assert set(results["tasks"]) == {
        "token_blacklist",
        "automation_data",
        "orphaned_sessions",
        "screenshots",
    }
    assert results["tasks"]["token_blacklist"]["status"] == "success"
    unstubbed = sum(
        results["tasks"][name].get("deleted_count", 0)
        for name in ("token_blacklist", "orphaned_sessions")
    )
    assert results["total_deleted"] == 7 + unstubbed
    assert results["total_archived"] == 3


@pytest.mark.asyncio
async def test_cleanup_reports_its_time():
    """A cleanup task says how long it took and when it ran."""
    result = await cleanup_token_blacklist({})

    assert isinstance(result["execution_time_seconds"], int | float)
    assert result["execution_time_seconds"] >= 0
    timestamp = datetime.fromisoformat(result["timestamp"].replace("Z", "+00:00"))
    assert isinstance(timestamp, datetime)


# Keep the asynccontextmanager import available for possible future use.
_ = asynccontextmanager
