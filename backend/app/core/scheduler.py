"""In-process asyncio scheduler — the substrate that replaced Celery + RedBeat.

Prod runs a single ``web: uvicorn`` process and never deployed a Celery worker
or beat, so every Celery-beat task historically never fired. This module runs
the same task *cores* directly from FastAPI's lifecycle: :func:`SchedulerService.start`
launches one background asyncio task that wakes when the next registered job is
due and runs it. If uvicorn is up, the schedule is live — zero extra processes.

Multi-replica safety
====================

Every tick that fires a task first tries a **Postgres session-level advisory
lock** keyed on the task name (``pg_try_advisory_lock(hashtext('sched:'||name))``)
on a dedicated AUTOCOMMIT connection. Exactly one replica wins the lock for a
given task at a given moment; the losers skip that tick silently. The lock is
released in a ``finally`` — including when the core times out — so a wedged
core can never hold its lock indefinitely.

Cadences
========

* **cron** — a 5-field cron string (``"10 3 * * *"``, ``"*/15 * * * *"``)
  evaluated with :mod:`croniter` in UTC. Ports the former Celery
  ``crontab(...)`` beat entries verbatim.
* **interval** — a fixed number of seconds (cleanups: 60 / 3600 / 3600, the
  dispatch poll: 30) with proportional jitter (±10% of the cadence, capped at
  ±30s) so restarts across replicas don't all fire the same second
  (thundering-herd avoidance) without distorting short cadences.

Observability
=============

An in-process status map records ``last_run_at`` / ``last_status`` /
``last_duration_ms`` per task. A task that has *never* run keeps those keys
present with ``None`` values — absence of evidence stays visible. Surfaced on
``/health`` under the ``scheduler`` key.

Kill-switches
=============

* ``QONTINUI_SCHEDULER_ENABLED`` (default on) — when off, :func:`start` no-ops.
* ``QONTINUI_SCHEDULER_<TASK>_ENABLED`` (default on) — a disabled task stays
  registered but is skipped every tick (mirrors coord's ``*_OBSERVER_ENABLED``
  idiom). ``<TASK>`` is the task name upper-cased with non-alphanumerics mapped
  to ``_`` (e.g. ``memory_bridge_sync`` → ``QONTINUI_SCHEDULER_MEMORY_BRIDGE_SYNC_ENABLED``).
"""

from __future__ import annotations

import asyncio
import os
import random
import re
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

import structlog
from croniter import croniter  # type: ignore[import-untyped]

logger = structlog.get_logger(__name__)

# ±jitter applied to interval cadences (seconds).
INTERVAL_JITTER_SECONDS = 30.0
# Generous per-run wall-clock cap; a task wedged past this is cancelled and its
# advisory lock released so the next tick can retry on another replica.
DEFAULT_TIMEOUT_SECONDS = 600.0
# Longest the loop sleeps before re-evaluating (keeps shutdown responsive and
# tolerates clock skew / newly-registered work).
_MAX_SLEEP_SECONDS = 30.0

# Delay window for a `run_at_boot` task's first fire. SIZED AGAINST THE ALB
# INITIAL HEALTH-CHECK WINDOW, not against boot time: the old 1-10s band put
# every boot sweep squarely inside the window in which the ECS task's ALB target
# must pass its first health checks, so one expensive sweep firing there timed
# the checks out and the deployment circuit breaker rolled the release back
# (observed 2026-07-28: task up at 20:15:42, first "Request timed out" verdict at
# 20:16:20 — 38s in). 120-180s lands the sweep after the target is already in
# service on any plausible interval x healthy_threshold combination, while
# staying far inside the shortest run_at_boot cron cadence (*/10 = 600s) so the
# deploy-survives-the-cadence guarantee `run_at_boot` exists for is untouched.
# This is defence-in-depth only: the real fix is that CPU-bound sweep sections
# run off the event loop (see app/jobs/memory_lifecycle.consolidate_tenant).
#
# KNOWN COST of this window: it puts the boot sweep AFTER the ECS "wait for
# service to stabilize" gate completes, so a future regression that re-blocks
# the loop will produce a GREEN deploy plus a silent production stall, instead
# of the loud circuit-breaker rollback that surfaced the 2026-07-28 incident.
# That deploy-time canary is deliberately traded away for release reliability;
# the replacement detection is the loop-responsiveness regression test in
# tests/test_memory_lifecycle.py, not the deploy gate.
#
# Applies only to cadences LONGER than this window — see `first_run_at`, which
# keeps sub-window interval polls on the historical 1-10s band.
BOOT_DELAY_MIN_SECONDS = 120.0
BOOT_DELAY_MAX_SECONDS = 180.0

_JobCoro = Callable[[], Awaitable[Any]]


def _env_flag(key: str, *, default: bool) -> bool:
    """Read a boolean env kill-switch; unset falls back to ``default``."""
    raw = os.getenv(key)
    if raw is None:
        return default
    return raw.strip().lower() not in ("0", "false", "no", "off", "")


def _env_token(name: str) -> str:
    """``memory_bridge_sync`` → ``MEMORY_BRIDGE_SYNC`` (env-var-safe)."""
    return re.sub(r"[^0-9A-Za-z]+", "_", name).strip("_").upper()


@dataclass
class ScheduledTask:
    """A single registered job.

    Exactly one of ``cron`` / ``interval_seconds`` must be set.
    """

    name: str
    coro: _JobCoro
    cron: str | None = None
    interval_seconds: float | None = None
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS
    # Run once shortly after boot instead of waiting out a full interval first.
    # The cleanup loops this replaced were `while True: await cleanup(); sleep(n)`
    # — they swept at startup. Without this, a backend that restarts more often
    # than its cleanup interval would NEVER sweep (a redeploy every <1h means
    # clipboard/file cleanup, both hourly, never run at all).
    run_at_boot: bool = False
    # Runtime state (populated by the scheduler).
    enabled: bool = True
    next_run_at: datetime | None = field(default=None, compare=False)

    def __post_init__(self) -> None:
        if (self.cron is None) == (self.interval_seconds is None):
            raise ValueError(
                f"ScheduledTask {self.name!r}: set exactly one of "
                "cron / interval_seconds"
            )
        if self.cron is not None and not croniter.is_valid(self.cron):
            raise ValueError(f"ScheduledTask {self.name!r}: invalid cron {self.cron!r}")

    def first_run_at(self, now: datetime) -> datetime:
        """When this task should first fire after the scheduler starts."""
        if self.run_at_boot:
            # Not exactly `now`: a jittered delay lets boot finish, keeps N
            # replicas from all contending for the lock the same instant, and
            # (see BOOT_DELAY_*_SECONDS) holds the sweep clear of the ALB's
            # initial health-check window.
            lo, hi = BOOT_DELAY_MIN_SECONDS, BOOT_DELAY_MAX_SECONDS
            if self.interval_seconds is not None and self.interval_seconds <= hi:
                # A cadence shorter than the ALB window gains nothing from being
                # pushed out past its own interval — and these are cheap polls,
                # not sweeps, so the ALB hazard never applied to them. Keep the
                # historical 1-10s band, capped by the task's own interval.
                # Clamping the WINDOW, not the sample: `min(sample, interval)`
                # would saturate (BOOT_DELAY_MIN already exceeds these
                # intervals) and collapse the jitter to a constant, silently
                # making `run_at_boot` a no-op for the 30s/60s tasks.
                lo, hi = 1.0, min(10.0, self.interval_seconds)
            delay = random.uniform(lo, hi)
            return now + timedelta(seconds=delay)
        return self.compute_next(now)

    def compute_next(self, now: datetime) -> datetime:
        """Next due time strictly after ``now``."""
        if self.cron is not None:
            nxt: datetime = croniter(self.cron, now).get_next(datetime)
            return nxt
        assert self.interval_seconds is not None
        # Jitter is PROPORTIONAL (capped at ±30s), not a flat ±30s: a flat band
        # on the 30s dispatch poll would give a real period anywhere in
        # [1s, 60s] — i.e. up to 30x more often than nominal — and lean on the
        # max(1.0) floor to stay positive. 10% keeps the thundering-herd spread
        # while holding each cadence close to what it says on the tin.
        band = min(INTERVAL_JITTER_SECONDS, self.interval_seconds * 0.1)
        jitter = random.uniform(-band, band)
        delay = max(1.0, self.interval_seconds + jitter)
        return now + timedelta(seconds=delay)


class SchedulerService:
    """Registry-driven asyncio scheduler with advisory-lock multi-replica gating."""

    def __init__(self, *, lock_engine: Any | None = None) -> None:
        # ``lock_engine`` is a TEST SEAM: it overrides the module-global
        # ``app.db.session.async_engine`` used for advisory locking, for THIS
        # instance only. Tests inject a fake here instead of patching the
        # global, so a foreign scheduler's lock traffic (e.g. the app's own
        # module-level singleton, which keeps the real engine) can never land
        # in a test's fake and vice versa.
        self._lock_engine: Any | None = lock_engine
        self._tasks: dict[str, ScheduledTask] = {}
        self._status: dict[str, dict[str, Any]] = {}
        self._loop_task: asyncio.Task[None] | None = None
        self._globally_enabled: bool = True
        # Names of tasks whose run is still in flight — prevents a slow task from
        # being re-fired by a later tick while its previous run is still going.
        self._inflight: set[str] = set()
        # Strong refs to detached per-run tasks (else the GC may collect them).
        self._runners: set[asyncio.Task[None]] = set()

    # -- registration ----------------------------------------------------

    def register(self, task: ScheduledTask) -> None:
        if task.name in self._tasks:
            raise ValueError(f"duplicate scheduled task name: {task.name!r}")
        self._tasks[task.name] = task
        self._status[task.name] = {
            "last_run_at": None,
            "last_status": None,
            "last_duration_ms": None,
        }

    # -- lifecycle -------------------------------------------------------

    async def start(self) -> None:
        """Launch the scheduler loop unless disabled by env."""
        if self._loop_task is not None:
            logger.debug("scheduler_already_started")
            return

        self._globally_enabled = _env_flag("QONTINUI_SCHEDULER_ENABLED", default=True)
        if not self._globally_enabled:
            logger.info(
                "scheduler_disabled_by_env",
                env="QONTINUI_SCHEDULER_ENABLED",
                registered_tasks=list(self._tasks),
            )
            return

        for name, task in self._tasks.items():
            task.enabled = _env_flag(
                f"QONTINUI_SCHEDULER_{_env_token(name)}_ENABLED", default=True
            )

        self._loop_task = asyncio.create_task(
            self._run_loop(), name="qontinui-scheduler"
        )
        logger.info(
            "scheduler_started",
            tasks=list(self._tasks),
            disabled=[n for n, t in self._tasks.items() if not t.enabled],
        )

    async def stop(self) -> None:
        """Cancel the loop + any in-flight runs and await a clean shutdown."""
        if self._loop_task is None:
            return
        self._loop_task.cancel()
        try:
            await self._loop_task
        except asyncio.CancelledError:
            pass
        finally:
            self._loop_task = None

        # Cancel in-flight runs and await them, so each one's `finally` releases
        # its advisory lock before the process exits (a lock leaked on a pooled
        # connection would block the next replica's tick).
        runners = list(self._runners)
        for runner in runners:
            runner.cancel()
        if runners:
            await asyncio.gather(*runners, return_exceptions=True)
        self._runners.clear()
        self._inflight.clear()
        logger.info("scheduler_stopped")

    # -- introspection ---------------------------------------------------

    @property
    def running(self) -> bool:
        return self._loop_task is not None and not self._loop_task.done()

    @property
    def enabled(self) -> bool:
        return self._globally_enabled

    def status(self) -> dict[str, Any]:
        """Per-task observability snapshot for ``/health``."""
        out: dict[str, Any] = {}
        for name, task in self._tasks.items():
            snap = dict(self._status[name])
            snap["enabled"] = task.enabled
            snap["cadence"] = (
                f"cron:{task.cron}"
                if task.cron is not None
                else f"interval:{task.interval_seconds}s"
            )
            snap["next_run_at"] = (
                task.next_run_at.isoformat() if task.next_run_at is not None else None
            )
            out[name] = snap
        return out

    # -- internals -------------------------------------------------------

    def _record(self, name: str, status: str, started: float) -> None:
        self._status[name] = {
            "last_run_at": datetime.now(UTC).isoformat(),
            "last_status": status,
            "last_duration_ms": round((time.perf_counter() - started) * 1000, 1),
        }

    async def _run_loop(self) -> None:
        now = datetime.now(UTC)
        for task in self._tasks.values():
            if task.next_run_at is None:
                task.next_run_at = task.first_run_at(now)

        while True:
            try:
                now = datetime.now(UTC)
                due = [
                    t
                    for t in self._tasks.values()
                    if t.enabled
                    and t.next_run_at is not None
                    and t.next_run_at <= now
                    and t.name not in self._inflight
                ]
                # Fire due tasks CONCURRENTLY, not sequentially: a long job (a
                # 10-minute `memory_consolidate`) must never starve a short-cadence
                # one (the 30s `scheduled_dispatch` poll). Each runs detached and
                # reschedules itself on completion; `_inflight` keeps a still-running
                # task from being re-fired by a later tick (a self-overlap the
                # advisory lock would not catch — that lock only excludes *other*
                # replicas, and it is re-entrant within one connection-per-run).
                for task in due:
                    task.next_run_at = task.compute_next(now)
                    self._inflight.add(task.name)
                    runner = asyncio.create_task(
                        self._run_and_release(task), name=f"sched:{task.name}"
                    )
                    self._runners.add(runner)
                    runner.add_done_callback(self._runners.discard)

                upcoming = [
                    t.next_run_at
                    for t in self._tasks.values()
                    if t.enabled and t.next_run_at is not None
                ]
                if upcoming:
                    sleep_s = (min(upcoming) - datetime.now(UTC)).total_seconds()
                else:
                    sleep_s = _MAX_SLEEP_SECONDS
                await asyncio.sleep(max(0.5, min(sleep_s, _MAX_SLEEP_SECONDS)))
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - loop must never die
                logger.exception("scheduler_loop_error")
                await asyncio.sleep(1.0)

    async def _run_and_release(self, task: ScheduledTask) -> None:
        """Run one task under its lock, then clear its in-flight marker."""
        try:
            await self._run_under_lock(task)
        finally:
            self._inflight.discard(task.name)

    async def _run_under_lock(self, task: ScheduledTask) -> None:
        """Run ``task`` iff we win its advisory lock; always release it."""
        from sqlalchemy import text

        from app.db.session import async_engine

        engine = self._lock_engine if self._lock_engine is not None else async_engine

        lock_sql = text(
            "SELECT pg_try_advisory_lock(hashtext('sched:' || :name)) AS locked"
        )
        unlock_sql = text("SELECT pg_advisory_unlock(hashtext('sched:' || :name))")

        try:
            async with engine.connect() as conn:
                conn = await conn.execution_options(isolation_level="AUTOCOMMIT")
                got = await conn.execute(lock_sql, {"name": task.name})
                if not bool(got.scalar()):
                    logger.debug("scheduler_task_skipped_locked", task=task.name)
                    return

                started = time.perf_counter()
                try:
                    await asyncio.wait_for(task.coro(), timeout=task.timeout_seconds)
                    self._record(task.name, "ok", started)
                    logger.info(
                        "scheduler_task_ok",
                        task=task.name,
                        duration_ms=self._status[task.name]["last_duration_ms"],
                    )
                except TimeoutError:
                    self._record(task.name, "timeout", started)
                    logger.error(
                        "scheduler_task_timeout",
                        task=task.name,
                        timeout_s=task.timeout_seconds,
                    )
                except asyncio.CancelledError:
                    raise
                except Exception:  # noqa: BLE001 - one bad run must not kill loop
                    self._record(task.name, "failed", started)
                    logger.exception("scheduler_task_failed", task=task.name)
                finally:
                    await conn.execute(unlock_sql, {"name": task.name})
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - lock/connection error, retry next tick
            logger.exception("scheduler_task_lock_error", task=task.name)


# ---------------------------------------------------------------------------
# Job coroutines. Each opens its own DB session via the shared pooled engine
# (we're already on the app's event loop — unlike the old sync Celery workers,
# there is no fresh-loop / NullPool dance). Cores are lazy-imported so this
# module stays free of a DB handshake at import time.
# ---------------------------------------------------------------------------


async def _run_committed(
    core: Callable[[Any], Awaitable[Any]],
) -> Any:
    """Run ``core(session)`` against one fresh committed session."""
    from app.db.session import AsyncSessionLocal

    async with AsyncSessionLocal() as session:
        result = await core(session)
        await session.commit()
        return result


async def _job_memory_decay() -> Any:
    from app.jobs.memory_lifecycle import decay_once

    return await _run_committed(decay_once)


async def _job_memory_reap() -> Any:
    from app.jobs.memory_lifecycle import reap_once

    return await _run_committed(reap_once)


async def _job_memory_reindex() -> Any:
    from app.jobs.memory_lifecycle import reindex_once

    return await _run_committed(reindex_once)


async def _job_memory_consolidate() -> Any:
    from app.db.session import AsyncSessionLocal
    from app.jobs.memory_lifecycle import _async_consolidate_all

    return await _async_consolidate_all(AsyncSessionLocal)


async def _job_memory_bridge_sync() -> Any:
    from app.db.session import AsyncSessionLocal
    from app.jobs.memory_bridge import _async_bridge_sync

    return await _async_bridge_sync(AsyncSessionLocal)


async def _job_session_archive() -> Any:
    from app.db.session import AsyncSessionLocal
    from app.jobs.session_archiver import archive_all

    return await archive_all(AsyncSessionLocal)


async def _job_scheduled_dispatch() -> Any:
    from app.jobs.scheduled_dispatch import poll_and_dispatch_due

    return await poll_and_dispatch_due()


async def _job_devenv_config_history_prune() -> Any:
    from app.jobs.devenv_history_prune import prune_config_history

    return await prune_config_history()


async def _job_connection_cleanup() -> Any:
    from app.jobs.connection_cleanup import cleanup_stale_connections

    return await cleanup_stale_connections()


async def _job_clipboard_cleanup() -> Any:
    from app.jobs.clipboard_cleanup import cleanup_expired_clipboard

    return await cleanup_expired_clipboard()


async def _job_project_proposal_notice() -> Any:
    from app.services.project_proposal_notice import notify_team_of_waiting_proposals

    return await notify_team_of_waiting_proposals()


async def _job_client_telemetry_prune() -> Any:
    from app.services.client_telemetry_store import run_client_telemetry_prune

    return await _run_committed(run_client_telemetry_prune)


async def _job_file_cleanup() -> Any:
    from app.jobs.file_cleanup import cleanup_expired_files

    return await cleanup_expired_files()


async def _job_saved_session_lists_cleanup() -> Any:
    from app.jobs.saved_session_lists_cleanup import (
        cleanup_expired_saved_session_lists,
    )

    return await cleanup_expired_saved_session_lists()


async def _job_pair_code_sweep() -> Any:
    from app.jobs.pair_code_sweep import run_pair_code_sweep

    return await run_pair_code_sweep()


async def _job_render_log_retention() -> Any:
    from app.jobs.render_log_retention import run_render_log_retention

    return await _run_committed(run_render_log_retention)


async def _job_execution_run_sweep() -> Any:
    from app.jobs.execution_run_sweep import run_execution_run_sweep

    return await _run_committed(run_execution_run_sweep)


async def _job_build_record_reconcile() -> Any:
    from app.db.session import AsyncSessionLocal
    from app.jobs.build_record_reconcile import reconcile_all

    return await reconcile_all(AsyncSessionLocal)


async def _job_build_record_visibility_recheck() -> Any:
    from app.db.session import AsyncSessionLocal
    from app.jobs.build_record_reconcile import recheck_visibility_all

    return await recheck_visibility_all(AsyncSessionLocal)


async def _job_journey_edge_retention() -> Any:
    from app.jobs.journey_edge_retention import run_journey_edge_retention

    return await _run_committed(run_journey_edge_retention)


async def _job_followup_reconcile() -> Any:
    from app.jobs.followup_reconcile import run_followup_reconcile

    return await run_followup_reconcile()


async def _job_runner_release_verify() -> Any:
    from app.services.runner_releases import refresh_verified_releases

    return await refresh_verified_releases()


async def _job_spend_collect() -> Any:
    from app.spend.collect import collect_all_tenants

    return await collect_all_tenants()


async def _job_spend_evaluate() -> Any:
    from app.spend.evaluate import evaluate_all_tenants

    return await evaluate_all_tenants()


def install_default_tasks(service: SchedulerService) -> None:
    """Register the canonical Qontinui schedule on ``service``.

    Cron cadences are ported verbatim from the former Celery beat schedule;
    interval cadences match the former asyncio cleanup loops and the new
    due-row dispatch poll.
    """
    from app.core.config import settings

    # Tenant agentic-memory lifecycle + MEMORY.md bridge (formerly celery beat).
    service.register(
        ScheduledTask(name="memory_decay", coro=_job_memory_decay, cron="10 3 * * *")
    )
    service.register(
        ScheduledTask(
            name="memory_reap",
            # Every 10 minutes, NOT the daily cadence it had while bundled into
            # memory_decay. The reaper requeues job claims a runner abandoned,
            # and it is the queue's ONLY self-healing path: a claimed row is
            # handed to nobody (claim_jobs selects status='pending') and blocks
            # re-enqueue (enqueue_jobs counts 'claimed' as live), so until this
            # runs, one halted runner strands that cluster's synthesis entirely.
            # Observed 2026-07-23: a synthesis job claimed at 13:34 was stale at
            # 14:04 (JOB_CLAIM_STALE_MINUTES=30) but unreachable until the next
            # 03:10 decay sweep — ~13h of dead queue for a 30-min staleness bound.
            # The sweep is a cheap claimed_at-bounded UPDATE; run_at_boot clears
            # anything a deploy-time kill stranded mid-claim.
            coro=_job_memory_reap,
            cron="*/10 * * * *",
            run_at_boot=True,
        )
    )
    service.register(
        ScheduledTask(
            name="memory_reindex",
            # Every 10 minutes, NOT the daily beat cadence this was ported from.
            # reindex ENQUEUES kind='embedding' jobs for NULL/stale-embedding rows;
            # a runner claims and vectorizes them (the backend has no embedder).
            # On the daily cron, an API-written record stayed unembedded for up to
            # ~24h — invisible to BOTH clustering (memory_consolidate fetches only
            # embedding IS NOT NULL) and retrieval. */10 makes new rows embeddable
            # within a tick; run_at_boot sweeps promptly after every deploy. The
            # enqueue is cheap DB work (the vectorization is runner-paid), and
            # fetch_reindex_batch excludes in-flight jobs so ticks don't re-enqueue.
            coro=_job_memory_reindex,
            cron="*/10 * * * *",
            run_at_boot=True,
        )
    )
    service.register(
        ScheduledTask(
            name="memory_consolidate",
            # Every 10 minutes, NOT the weekly beat cadence this was ported from.
            # Consolidation is what clusters new episodes into synthesis jobs; a
            # weekly cadence meant a mental_model surfaced up to 7 days after the
            # episodes that formed it (and, combined with sub-hourly redeploys,
            # the Sunday slot was perpetually skipped — it had NEVER run). This
            # is the memory feedback loop, so it must be prompt. `run_at_boot`
            # additionally guarantees a sweep shortly after every deploy so a
            # redeploy can never strand the cadence.
            coro=_job_memory_consolidate,
            cron="*/10 * * * *",
            timeout_seconds=600.0,
            run_at_boot=True,
        )
    )
    service.register(
        ScheduledTask(
            name="memory_bridge_sync",
            coro=_job_memory_bridge_sync,
            cron="*/15 * * * *",
        )
    )

    # Claude Code session archive — promote coord sessions into the permanent
    # `agent.session_artifacts` corpus BEFORE coord's prune deletes them.
    #
    # HOURLY, not daily, and the cadence is set by the thing it races rather
    # than by convenience. coord's `prune_closed_sessions` deletes closed
    # session rows past COORD_SESSION_RETENTION_DAYS (default 7) and runs every
    # 5 minutes; a daily beat would give this job 7 chances to win that race,
    # and a single missed day (a redeploy landing on the cron minute, a coord
    # blip) would spend one of them. Hourly costs nothing when there is nothing
    # to promote: with no tenant consented (QONTINUI_SESSION_ARCHIVE_TENANTS,
    # empty by default) the whole cycle is INERT — it makes no coord call and
    # no database write at all.
    #
    # `run_at_boot` for the same reason every other periodic sweep here has it:
    # this backend redeploys more often than hourly, and a cadence a redeploy
    # can perpetually reset is a cadence that never fires (see memory_reindex
    # above, and the Sunday memory_consolidate slot that had NEVER run).
    #
    # Offset to :35 so it never contends with the */10 memory sweeps for a tick.
    service.register(
        ScheduledTask(
            name="session_archive",
            coro=_job_session_archive,
            cron="35 * * * *",
            timeout_seconds=600.0,
            run_at_boot=True,
        )
    )

    # Devenv config-history retention — daily cap of the append-only capture
    # timeline at the newest 500 rows per (environment, machine) pair. Off-peak
    # like the other daily crons, offset so it never contends with them.
    service.register(
        ScheduledTask(
            name="devenv_config_history_prune",
            coro=_job_devenv_config_history_prune,
            cron="25 4 * * *",
        )
    )

    # Public build records — retract a published snapshot whose coord product
    # was made private (or deleted) through coord's own door, which web never
    # sees. Every 10 minutes and at boot: the window a private product's page
    # stays public is bounded by this cadence. A tenant with no live public
    # slug costs nothing; one whose coord read is unanswered retracts nothing
    # (UNKNOWN, not "private"). Plan
    # 2026-10-09-factory-built-product-portfolio-and-launch-kit, Phase 1.
    service.register(
        ScheduledTask(
            name="build_record_reconcile",
            coro=_job_build_record_reconcile,
            cron="*/10 * * * *",
            run_at_boot=True,
        )
    )
    # Public build records, second question — does GitHub (asked anonymously)
    # still say every repo on a live page is public? Its own task so it has its
    # own kill switch and its own timeout, and never shares a tick with the
    # coord reconcile above. At most 8 GitHub calls per tick anonymously (80
    # with GITHUB_VISIBILITY_TOKEN); real anonymous throughput is ~30 repos/
    # hour because it stops at 30 remaining of GitHub's 60/hour window — see
    # recheck_throughput_per_hour. Offset to :05 so the two never fire together.
    service.register(
        ScheduledTask(
            name="build_record_visibility_recheck",
            coro=_job_build_record_visibility_recheck,
            cron="5-59/10 * * * *",
            timeout_seconds=300.0,
        )
    )

    # Scheduled workflow dispatch — poll due rows every 30s. Runs at boot too,
    # so rows left unscheduled (next_fire_at NULL) get anchored onto their cron
    # promptly rather than up to 30s late.
    service.register(
        ScheduledTask(
            name="scheduled_dispatch",
            coro=_job_scheduled_dispatch,
            interval_seconds=30.0,
            run_at_boot=True,
        )
    )

    # Cleanup loops (formerly asyncio.create_task in main.startup). They ran a
    # sweep at boot (`while True: await cleanup(); sleep(n)`), so `run_at_boot`
    # preserves that: an hourly cleanup on a backend that redeploys more often
    # than hourly would otherwise never run at all.
    # Connection cleanup depends on the Redis-backed WS registry — skip it
    # when Redis is disabled, matching the former REDIS_ENABLED guard.
    if settings.REDIS_ENABLED:
        service.register(
            ScheduledTask(
                name="connection_cleanup",
                coro=_job_connection_cleanup,
                interval_seconds=60.0,
                run_at_boot=True,
            )
        )
    # Verify the runner's releases for the download page and the updater
    # manifest (app.services.runner_releases). The advisory lock this scheduler
    # takes per task is what keeps it to one verifying worker. Its results live
    # in Redis, so without Redis there is nothing to run. Usually one GitHub
    # call; a release not seen before is downloaded and hashed (~140 MB each,
    # up to six on an empty Redis), hence the timeout. Kill switch:
    # QONTINUI_SCHEDULER_RUNNER_RELEASE_VERIFY_ENABLED=0, which freezes the
    # served release at the last verified one. Not in development (the literal
    # value; production reports "staging"): a dev or CI boot must not download
    # installers, so there the download page says no release was checked yet.
    if settings.REDIS_ENABLED and settings.ENVIRONMENT != "development":
        from app.services.runner_releases import REFRESH_INTERVAL_SECONDS

        service.register(
            ScheduledTask(
                name="runner_release_verify",
                coro=_job_runner_release_verify,
                interval_seconds=REFRESH_INTERVAL_SECONDS,
                timeout_seconds=1800.0,
                run_at_boot=True,
            )
        )
    service.register(
        ScheduledTask(
            name="clipboard_cleanup",
            coro=_job_clipboard_cleanup,
            interval_seconds=3600.0,
            run_at_boot=True,
        )
    )
    service.register(
        ScheduledTask(
            name="file_cleanup",
            coro=_job_file_cleanup,
            interval_seconds=3600.0,
            run_at_boot=True,
        )
    )
    # Saved per-tab session lists expire 14 days after capture (plan
    # 2026-11-08-save-per-tab-runner-session-lists-on-sessions-page-kept-14-days).
    # Reads already hide an expired list; this hourly pass deletes it. At boot
    # too, like the other hourly cleanups, and a database the migration has not
    # reached logs the absence and returns rather than failing the task.
    service.register(
        ScheduledTask(
            name="saved_session_lists_cleanup",
            coro=_job_saved_session_lists_cleanup,
            interval_seconds=3600.0,
            run_at_boot=True,
        )
    )

    # Pair codes that expired unredeemed. Hourly + at boot like the other
    # cleanups; the sweep itself keeps each one a day past its expiry.
    service.register(
        ScheduledTask(
            name="pair_code_sweep",
            coro=_job_pair_code_sweep,
            interval_seconds=3600.0,
            run_at_boot=True,
        )
    )

    # Render-log retention (RENDER_LOG_RETENTION_DAYS). Until this job existed
    # the de facto scheduler was coord's route-serving observer, POSTing the
    # then-anonymous /api/v1/render-logs/cleanup on each probe cycle (12,063
    # times in 14 days, coord finding 966c92eb); that route is now
    # superuser-only, so retention runs here. Hourly + at boot like the other
    # file-backed cleanups; a 7-day retention needs nothing finer.
    service.register(
        ScheduledTask(
            name="render_log_retention",
            coro=_job_render_log_retention,
            interval_seconds=3600.0,
            run_at_boot=True,
        )
    )

    # Execution runs past their limit whose runner never reported an end. Hourly +
    # at boot: a run that lost its runner reads "Running" until this pass.
    service.register(
        ScheduledTask(
            name="execution_run_sweep",
            coro=_job_execution_run_sweep,
            interval_seconds=3600.0,
            run_at_boot=True,
        )
    )

    # Journey edge ledger retention (JOURNEY_EDGE_RETENTION_DAYS, default 90).
    # Same hourly + at-boot cadence as render-log retention. A database the
    # journey_01 migration has not reached logs the absence and returns rather
    # than failing the task.
    service.register(
        ScheduledTask(
            name="journey_edge_retention",
            coro=_job_journey_edge_retention,
            interval_seconds=3600.0,
            run_at_boot=True,
        )
    )

    # Client-telemetry minute buckets: rows older than 7 days go (plan
    # 2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry,
    # D2). Daily, as an interval rather than a cron slot, with run_at_boot: this
    # backend redeploys more often than daily, and a daily cron minute a
    # redeploy lands on is skipped. One line per pass, `client_telemetry_prune`
    # with deleted/kept counts; a database the migration has not reached logs
    # that instead.
    service.register(
        ScheduledTask(
            name="client_telemetry_prune",
            coro=_job_client_telemetry_prune,
            interval_seconds=86400.0,
            run_at_boot=True,
        )
    )

    # Plan-library follow-up reconcile (plan
    # 2026-10-10-small-followups-are-recorded-but-nothing-burns-them-down
    # Phase 5): every ``fixing`` follow-up whose PR coord has settled moves —
    # ``fixed`` when coord's land record says it landed, back to ``open`` when
    # it closed unlanded — across every organization, through web's coord
    # service identity. It is what closes a follow-up when no session asks, so
    # it must not wait on one. Every 15 minutes: a land is visible in the
    # queue within a quarter hour, at the cost of one coord read per DISTINCT
    # open fix PR per pass (none at all when nothing is ``fixing``).
    # ``run_at_boot`` because this backend redeploys more often than some
    # cadences fire (see memory_reindex). Kill switch:
    # QONTINUI_SCHEDULER_FOLLOWUP_RECONCILE_ENABLED=0. A coord it cannot read
    # moves no row and logs the count as UNKNOWN.
    service.register(
        ScheduledTask(
            name="followup_reconcile",
            coro=_job_followup_reconcile,
            interval_seconds=900.0,
            run_at_boot=True,
        )
    )

    # Project proposals from the public sign-up page whose own email to the team
    # did not go out (the send failed, the hourly bound was reached, or the
    # process ended first): one email with all of them, at most once an hour.
    # At :42 so it shares no tick with the sweeps above. run_at_boot because
    # this backend redeploys more often than some cadences fire. Kill switch:
    # QONTINUI_SCHEDULER_PROJECT_PROPOSAL_NOTICE_ENABLED=0.
    service.register(
        ScheduledTask(
            name="project_proposal_notice",
            coro=_job_project_proposal_notice,
            cron="42 * * * *",
            run_at_boot=True,
        )
    )

    # Provider-reported spend: evaluate every tenant's spend rules, push the
    # alerts to the operator's phone, poll Expo receipts, and post to coord
    # (plan 2026-10-03-provider-reported-spend-collection-alerts-and-mobile
    # Phase 3). HOURLY with run_at_boot, never a daily cron slot: this backend
    # redeploys more often than daily, so a daily slot can be skipped forever.
    # Idempotent by construction — an alert row is unique per crossing — and
    # also called at the end of every successful ingest. At :22 so it shares
    # no tick with the */10 and 5-59/10 sweeps or :35 session_archive. Kill
    # switch: QONTINUI_SCHEDULER_SPEND_EVALUATE_ENABLED=0.
    service.register(
        ScheduledTask(
            name="spend_evaluate",
            coro=_job_spend_evaluate,
            cron="22 * * * *",
            timeout_seconds=300.0,
            run_at_boot=True,
        )
    )

    # Provider-reported spend: the SERVER PULL (plan Phase 7). For every
    # vendor with a linked connector credential (or the pinned tenant's AWS
    # task-role arm) pull through the same normaliser the ingest door uses,
    # recorded as transport=pull. HOURLY with run_at_boot for the same
    # redeploy reason as spend_evaluate; each connector bounds its own cadence
    # (``min_pull_interval_hours``, at most 24 — AWS Cost Explorer: 12, so its
    # $0.01 requests stay at two a day). Hourly ticks with a <= 24 h interval
    # keep every pulled vendor inside the stale tolerance, which is set
    # against the fleet's DAILY collector (app.spend.freshness STALE_SLACK).
    # At :12 so it shares no tick with the */10, */15 and 5-59/10 sweeps, and
    # the :22 evaluate reads what this tick collected (it also evaluates each
    # tenant it pulled for, straight away). Kill switch:
    # QONTINUI_SCHEDULER_SPEND_COLLECT_ENABLED=0.
    service.register(
        ScheduledTask(
            name="spend_collect",
            coro=_job_spend_collect,
            cron="12 * * * *",
            timeout_seconds=900.0,
            run_at_boot=True,
        )
    )


# Module-level singleton wired into FastAPI's lifecycle in ``app.main``.
scheduler = SchedulerService()
install_default_tasks(scheduler)


def scheduler_status() -> dict[str, Any]:
    """Health-endpoint view of the scheduler and its per-task status."""
    return {
        "enabled": scheduler.enabled,
        "running": scheduler.running,
        "tasks": scheduler.status(),
    }
