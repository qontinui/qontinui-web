"""Scheduled job — delete pair codes that expired without being redeemed.

Runs on the scheduler's ``pair_code_sweep`` cadence (hourly, and at boot).
:func:`app.crud.pair_code_crud.sweep_expired_unredeemed` keeps a code for
``SWEEP_RETENTION`` past its expiry, because the credential overview says an
authorization lapsed for that long.

A failure is re-raised, so the scheduler records ``last_status="failed"`` on
``/health``.
"""

from __future__ import annotations

from app.crud.pair_code_crud import sweep_expired_unredeemed
from app.db.session import AsyncSessionLocal


async def run_pair_code_sweep() -> dict[str, int]:
    """Scheduler entry: one sweep in its own committed session."""
    async with AsyncSessionLocal() as db:
        deleted = await sweep_expired_unredeemed(db)
        await db.commit()
    return {"deleted": deleted}
