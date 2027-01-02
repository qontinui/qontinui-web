"""Ends the execution runs whose end nobody reported.

A run ends when its runner says so. A runner that never comes back leaves its run
``running`` for ever. Scheduled job ``execution_run_sweep`` (``app.core.scheduler``,
hourly and at boot) gives such a run an end of the web's own, which the runner's
report still replaces if it comes after all.
"""

from __future__ import annotations

from datetime import timedelta
from typing import Any

import structlog
from sqlalchemy import BigInteger, Integer, cast, func, update
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.execution_run import ExecutionRun, ExecutionRunStatus
from app.schemas.execution import MAX_DURATION_SECONDS
from app.services.execution_run_service import ENDED_BY_WEB

logger = structlog.get_logger(__name__)

# Leaves a runner that ends a run at its limit time to report it.
GRACE_AFTER_LIMIT = timedelta(minutes=10)
LIMIT_WITHOUT_ONE = timedelta(hours=24)
REASON = "No end was reported."


async def end_unreported_runs(db: AsyncSession) -> int:
    """End every run that is past its limit, and answer how many there were.

    One statement: PostgreSQL checks ``status`` again on a row it had to wait for,
    so an end that was being written meanwhile stays. One bad row would fail the
    statement for every run, so no value in it can leave its column's range.
    """
    # The runner's clock may run ahead of this one.
    started_at = func.least(ExecutionRun.started_at, ExecutionRun.created_at)
    allowed_seconds = func.coalesce(
        cast(ExecutionRun.max_duration_seconds, BigInteger)
        + int(GRACE_AFTER_LIMIT.total_seconds()),
        int(LIMIT_WITHOUT_ONE.total_seconds()),
    )
    lasted_seconds = func.floor(
        func.extract("epoch", func.now() - ExecutionRun.started_at)
    )
    result = await db.execute(
        update(ExecutionRun)
        .where(
            ExecutionRun.status == ExecutionRunStatus.RUNNING,
            started_at + func.make_interval(0, 0, 0, 0, 0, 0, allowed_seconds)
            < func.now(),
        )
        .values(
            status=ExecutionRunStatus.TIMEOUT,
            ended_at=func.now(),
            duration_seconds=cast(
                func.least(func.greatest(lasted_seconds, 0), MAX_DURATION_SECONDS),
                Integer,
            ),
            error_message=REASON,
            configuration=ExecutionRun.configuration.op("||")(
                cast(ENDED_BY_WEB, JSONB)
            ),
        )
        .execution_options(synchronize_session=False)
    )
    ended = int(result.rowcount)  # type: ignore[attr-defined]
    if ended:
        logger.info("execution_runs_ended_unreported", ended=ended)
    return ended


async def run_execution_run_sweep(db: AsyncSession) -> dict[str, Any]:
    """Scheduler core: one pass. The caller commits."""
    return {"ended": await end_unreported_runs(db)}
