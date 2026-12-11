"""``spend_collect`` — the server pull (plan Phase 7, transport (b)).

Hourly (at :12) with ``run_at_boot`` (this backend redeploys more often than
daily, so a daily slot can be skipped forever). For every vendor whose connector has a
``fetch`` AND a linked credential — or, for ``aws_cost_explorer``, the pinned
tenant's task-role arm — it pulls through the SAME normaliser the ingest door
uses (:func:`app.spend.ingest.ingest_payload`) and records the run with
``transport=pull``. Idempotent: entries upsert on their ``source_ref``.

* Each connector declares ``min_pull_interval_hours`` (AWS 12, so Cost
  Explorer's $0.01 requests stay at two a day; never more than 24). A failed
  pull counts too, so a refusing provider is not hammered.
* Completeness is lag-aware (``app.spend.freshness``): a day is complete only
  once a run finished ``expected_lag_hours`` after it ended. So a pull starts
  from the oldest day no pull has COMPLETED yet, re-fetching the days the last
  pulls fetched inside their lag. The stale tolerance is not redefined here:
  it stays the daily collector's (``STALE_SLACK``), which an hourly tick with
  an interval of at most 24 h always meets while the provider answers.
* A pull the provider refuses still writes a ``failed`` run carrying the typed
  reason, so freshness reports it rather than going quiet.
* The vault is read only for a vendor that is DUE. A vendor with no linked
  credential is skipped — the page shows it "not linked". So is every vendor
  while the vault itself cannot answer (no run is written: that says nothing
  about the provider's data, and a pull-only vendor goes stale by itself) —
  except the pinned tenant's AWS vendor when its last ok pull ALREADY used
  the task-role arm, which needs no vault — and the tenant's newest recorded
  credential change does not link its own role. Each run records its arm in its
  ``source`` (``pull:server:<arm>``), and each link records its arm at link
  time (the ``spend_credentials`` change-log row): a pinned tenant that linked
  its own cross-account role must never be read with the hosting account's
  role just because the vault is down — not even before that role's first
  successful pull — since that would store the hosting account's spend beside
  the linked one's. Nothing here ever logs or stores a credential value.
* Fairness: a tick pulls the vendors least recently pulled (or attempted)
  first, and starts no new vendor once :data:`TICK_BUDGET_SECONDS` is spent,
  so a tick that cannot finish everything defers the rest to the next tick —
  it is never cancelled at the same point every hour, starving the same
  vendors. A pull still running at the tick's deadline (the budget plus
  :data:`DEADLINE_MARGIN_SECONDS`, inside the task timeout) is cut off and
  recorded as a ``failed`` run with the reason ``deadline``.
"""

from __future__ import annotations

import asyncio
import time
from collections import Counter
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import structlog
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.overview import ChangeLog, CostImportRun, Vendor
from app.spend import credentials
from app.spend.connectors import CONNECTORS, CredentialRejected, FetchContext
from app.spend.ingest import ingest_payload, record_failed_fetch

logger = structlog.get_logger(__name__)

SOURCE = "pull:server"
#: The arm whose runs may be repeated through a vault outage.
TASK_ROLE_SOURCE = f"{SOURCE}:task_role"

#: The newest day an ok PULL run of a vendor COMPLETED — the same predicate as
#: :func:`app.spend.freshness.last_complete_day` (the run finished at least
#: the connector's lag after the day ended). A connector's next pull starts
#: after it (``FetchContext.pull_start``), so every day fetched inside its lag
#: is fetched again once the lag has passed. NULL when no pull completed a day.
_NEWEST_PULLED_COMPLETE = text(
    """
    SELECT max(LEAST(r.period_end,
                     ((r.finished_at AT TIME ZONE 'UTC')
                        - make_interval(hours => :lag))::date - 1))
      FROM overview.cost_import_runs r
     WHERE r.tenant_id = :tenant
       AND r.vendor_id = :vendor
       AND r.transport = 'pull'
       AND r.status = 'ok'
       AND r.granularity <> 'month'
       AND r.period_end IS NOT NULL
       AND r.finished_at IS NOT NULL
       AND ((r.finished_at AT TIME ZONE 'UTC')
              - make_interval(hours => :lag))::date - 1 >= r.period_start
    """
)

#: A pull recorded a little AFTER its tick began does not hold the vendor
#: back a whole extra tick: with hourly ticks, a 24 h interval is 24 h, not 25.
PULL_GRACE = timedelta(minutes=10)

#: How long a tick may keep STARTING vendors. The rest are deferred to the
#: next tick, where they sort first.
TICK_BUDGET_SECONDS = 600.0
#: After the budget, how long a pull already in flight may still run before
#: it is cut off and recorded as a ``deadline`` failure. Budget + margin
#: (840 s) leaves 60 s of the scheduler's 900 s task timeout for recording
#: that failure; the post-pull evaluate is skipped once the deadline has
#: passed (the hourly evaluate job picks it up). Neither of those last two
#: steps is itself bounded, so the task timeout remains the final backstop.
DEADLINE_MARGIN_SECONDS = 240.0
#: A wait_for timeout fires at the deadline; anything this much earlier is a
#: timeout raised inside the pull itself, not the tick deadline.
_DEADLINE_SLOP_SECONDS = 1.0

#: vendor id -> when this process last attempted a pull. A pull that finds
#: nothing published (Play before its monthly report) writes no run, and
#: this keeps it to the connector's own cadence anyway.
_last_attempt: dict[UUID, datetime] = {}


def _now() -> datetime:
    return datetime.now(UTC)


async def _last_ok_source(db: AsyncSession, vendor: Vendor) -> str | None:
    """The ``source`` of the vendor's newest ok pull run — which arm read it."""
    return await db.scalar(
        select(CostImportRun.source)
        .where(
            CostImportRun.tenant_id == vendor.tenant_id,
            CostImportRun.vendor_id == vendor.id,
            CostImportRun.transport == "pull",
            CostImportRun.status == "ok",
        )
        .order_by(CostImportRun.started_at.desc())
        .limit(1)
    )


async def secret_arm_recorded(
    db: AsyncSession, tenant_id: UUID, connector: str
) -> bool:
    """Whether the tenant's NEWEST credential change for this connector links
    a stored (``secret``-arm) credential — the arm recorded at link time, read
    without the vault. Deciding by the newest row, not by comparing a link's
    time with a pull's, leaves no race with a pull still in flight when the
    link lands and no clock to skew between the two writers."""
    row = (
        await db.execute(
            select(ChangeLog.action, ChangeLog.after["arm"].astext)
            .where(
                ChangeLog.tenant_id == tenant_id,
                ChangeLog.resource == credentials.CHANGE_LOG_RESOURCE,
                ChangeLog.record_id == connector,
            )
            .order_by(ChangeLog.created_at.desc(), ChangeLog.id.desc())
            .limit(1)
        )
    ).first()
    return row is not None and row[0] in ("create", "update") and row[1] == "secret"


async def _task_role_survives_outage(db: AsyncSession, vendor: Vendor) -> bool:
    """Whether a vault outage may fall back to the task-role arm: the pinned
    tenant's AWS vendor was last read with the task role, and the tenant's
    newest credential change does not link its own role. A role linked (and
    not since unlinked) means only the vault can answer — even before that
    role's first successful pull, and even when a task-role pull that was
    already running finished after the link."""
    if await _last_ok_source(db, vendor) != TASK_ROLE_SOURCE:
        return False
    return not await secret_arm_recorded(db, vendor.tenant_id, vendor.connector or "")


def _newest(*stamps: datetime | None) -> datetime | None:
    present = [s for s in stamps if s is not None]
    return max(present) if present else None


def pullable_connectors() -> list[str]:
    return sorted(key for key, spec in CONNECTORS.items() if spec.fetch is not None)


async def collect_vendor(db: AsyncSession, vendor: Vendor, now: datetime) -> str:
    """Pull one vendor if it is due. Returns what happened (``ok``,
    ``failed:<reason>``, ``partial``, or ``skipped:<why>``). Commits."""
    spec = CONNECTORS.get(vendor.connector or "")
    if spec is None or spec.fetch is None:
        return "skipped:not_pullable"
    last_pull = _newest(
        await db.scalar(
            select(func.max(CostImportRun.started_at)).where(
                CostImportRun.tenant_id == vendor.tenant_id,
                CostImportRun.vendor_id == vendor.id,
                CostImportRun.transport == "pull",
            )
        ),
        _last_attempt.get(vendor.id),
    )
    if (
        last_pull is not None
        and last_pull > now - timedelta(hours=spec.min_pull_interval_hours) + PULL_GRACE
    ):
        # Not due: the vault is not read at all.
        return "skipped:interval"
    try:
        resolved = await credentials.resolve(vendor.tenant_id, spec.key, fresh=True)
    except credentials.StoreUnavailable as exc:
        if credentials.task_role_serves(
            vendor.tenant_id, spec.key
        ) and await _task_role_survives_outage(db, vendor):
            # The pinned tenant's AWS vendor was last read with the task role,
            # which needs nothing from the vault, and no role was linked since.
            # Had it linked its own role (recorded at link time, whether or
            # not that role has pulled yet) or never pulled, the vault is the
            # only honest answer: skip.
            resolved = ({}, "task_role")
        else:
            # The VAULT could not answer — nothing about the provider's data.
            # No run is written: a vendor the fleet importer also pushes
            # (GitHub) must not read "failed" because this backend cannot
            # reach Secrets Manager. A pull-only vendor goes stale on its own,
            # which is honest.
            logger.warning(
                "spend_collect_vault_unavailable",
                connector=spec.key,
                reason=exc.reason,
            )
            return f"skipped:vault_{exc.reason}"
    if resolved is None:
        return "skipped:not_linked"
    credential, arm = resolved
    if (
        arm == "task_role"
        and not credential
        and await secret_arm_recorded(db, vendor.tenant_id, vendor.connector or "")
    ):
        # The vault holds no secret, yet the tenant's newest recorded choice is
        # its own role (a link whose secret was later lost, removed outside
        # the app, or undone after the record landed). The task role would
        # read the HOSTING account into this vendor: skip, never read.
        logger.warning("spend_collect_linked_secret_missing", connector=spec.key)
        return "skipped:linked_secret_missing"
    _last_attempt[vendor.id] = now
    last_pulled_day = await db.scalar(
        _NEWEST_PULLED_COMPLETE,
        {
            "tenant": vendor.tenant_id,
            "vendor": vendor.id,
            "lag": spec.expected_lag_hours,
        },
    )
    ctx = FetchContext(
        tenant_id=vendor.tenant_id,
        credential=credential,
        config=dict(vendor.connector_config or {}),
        now=now,
        last_pulled_day=last_pulled_day,
        arm=arm,
    )
    try:
        pulls = await spec.fetch(ctx)
    except CredentialRejected as exc:
        reason = exc.reason
        error = f"pull refused: {exc.reason}" + (
            f" — {exc.detail}" if exc.detail else ""
        )
    except Exception as exc:  # noqa: BLE001 — a connector bug is a failed run
        reason = "connector_error"
        error = f"pull failed: {type(exc).__name__}"
        # No exc_info: a traceback can carry a request line, and with it a value.
        logger.warning(
            "spend_pull_crashed", connector=spec.key, error_type=type(exc).__name__
        )
    else:
        statuses: list[str] = []
        for pull in pulls:
            result = await ingest_payload(
                db,
                tenant_id=vendor.tenant_id,
                vendor=vendor,
                connector=spec.key,
                query=pull.query,
                raw=pull.raw,
                source=f"{SOURCE}:{arm}",
                transport="pull",
            )
            statuses.append(result.status)
        await db.commit()
        if not statuses:
            return "skipped:nothing_published"
        if all(s == "ok" for s in statuses):
            return "ok"
        return "partial" if "ok" in statuses else "failed:rejected"
    await record_failed_fetch(
        db,
        tenant_id=vendor.tenant_id,
        vendor=vendor,
        connector=spec.key,
        source=f"{SOURCE}:{arm}",
        error=error,
    )
    await db.commit()
    return f"failed:{reason}"


async def collect_all_tenants(
    *, session_factory: Any = None, now: datetime | None = None, evaluate: bool = True
) -> dict[str, Any]:
    """The ``spend_collect`` scheduler core."""
    if session_factory is None:
        from app.db.session import AsyncSessionLocal

        session_factory = AsyncSessionLocal
    when = now or _now()
    async with session_factory() as db:
        rows = (
            await db.execute(
                select(Vendor.id, Vendor.tenant_id, Vendor.connector)
                .where(Vendor.connector.in_(pullable_connectors()))
                .order_by(Vendor.created_at, Vendor.id)
            )
        ).all()
    # One credential per (tenant, connector), so ONE vendor per pair is
    # pulled — the oldest, the same one the Link route validates against. A
    # second vendor on the same connector would store the same account's
    # spend again and double the totals.
    targets: list[tuple[UUID, UUID]] = []
    seen: set[tuple[UUID, str]] = set()
    duplicates = 0
    for vendor_id, tenant_id, connector in rows:
        if (tenant_id, connector) in seen:
            duplicates += 1
            continue
        seen.add((tenant_id, connector))
        targets.append((vendor_id, tenant_id))
    targets = await _least_recently_pulled_first(session_factory, targets)
    outcomes: Counter[str] = Counter()
    pulled: set[UUID] = set()
    began = time.monotonic()
    deadline_at = began + TICK_BUDGET_SECONDS + DEADLINE_MARGIN_SECONDS
    deferred = 0
    for index, (vendor_id, tenant_id) in enumerate(targets):
        if index and time.monotonic() - began >= TICK_BUDGET_SECONDS:
            # Out of budget: the rest go first next tick (they are now the
            # least recently pulled), instead of the task timeout cancelling
            # the tick at the same vendor every hour.
            deferred = len(targets) - index
            logger.warning("spend_collect_tick_budget_spent", deferred=deferred)
            break
        remaining = deadline_at - time.monotonic()
        try:
            async with session_factory() as db:
                vendor = await db.get(Vendor, vendor_id)
                if vendor is None:
                    continue
                outcome = await asyncio.wait_for(
                    collect_vendor(db, vendor, when), timeout=max(remaining, 0.0)
                )
        except TimeoutError as exc:
            # asyncio.TimeoutError IS TimeoutError on 3.11+, so a driver
            # command timeout inside the pull lands here too: only a timeout
            # at (or past) the tick deadline is the deadline.
            if time.monotonic() < deadline_at - _DEADLINE_SLOP_SECONDS:
                outcome = "failed:collector_error"
                logger.warning(
                    "spend_collect_vendor_failed",
                    vendor_id=str(vendor_id),
                    error_type=type(exc).__name__,
                )
            else:
                outcome = "failed:deadline"
                logger.warning(
                    "spend_collect_vendor_deadline", vendor_id=str(vendor_id)
                )
                await _record_deadline(session_factory, vendor_id)
        except Exception as exc:  # noqa: BLE001 — one vendor must not stop the rest
            outcome = "failed:collector_error"
            logger.warning(
                "spend_collect_vendor_failed",
                vendor_id=str(vendor_id),
                error_type=type(exc).__name__,
            )
        outcomes[outcome.split(":", 1)[0]] += 1
        if outcome in ("ok", "partial"):
            pulled.add(tenant_id)
    if evaluate and pulled and time.monotonic() >= deadline_at:
        logger.warning(
            "spend_collect_evaluate_skipped_past_deadline", tenants=len(pulled)
        )
    elif evaluate:
        from app.spend.evaluate import evaluate_and_deliver_tenant

        for tenant_id in pulled:
            try:
                await evaluate_and_deliver_tenant(tenant_id)
            except Exception:  # noqa: BLE001 — the hourly evaluate retries
                logger.warning(
                    "spend_collect_evaluate_failed", tenant_id=str(tenant_id)
                )
    if deferred:
        outcomes["deferred"] += deferred
    if duplicates:
        outcomes["skipped"] += duplicates
        logger.warning("spend_collect_duplicate_connector_vendors", count=duplicates)
    return {"vendors": len(targets) + duplicates, **dict(outcomes)}


async def _least_recently_pulled_first(
    session_factory: Any, targets: list[tuple[UUID, UUID]]
) -> list[tuple[UUID, UUID]]:
    """``targets`` ordered by when each was last pulled or attempted, oldest
    (and never) first; ties keep their order (vendor creation)."""
    if not targets:
        return targets
    ids = [vendor_id for vendor_id, _ in targets]
    async with session_factory() as db:
        rows = (
            await db.execute(
                select(CostImportRun.vendor_id, func.max(CostImportRun.started_at))
                .where(
                    CostImportRun.vendor_id.in_(ids),
                    CostImportRun.transport == "pull",
                )
                .group_by(CostImportRun.vendor_id)
            )
        ).all()
    last: dict[UUID, datetime] = {row[0]: row[1] for row in rows}
    floor = datetime.min.replace(tzinfo=UTC)

    def key(target: tuple[UUID, UUID]) -> datetime:
        stamp = _newest(last.get(target[0]), _last_attempt.get(target[0]))
        return floor if stamp is None else stamp

    return sorted(targets, key=key)


async def _record_deadline(session_factory: Any, vendor_id: UUID) -> None:
    """A pull cut off at the tick's deadline is a ``failed`` run, so freshness
    reports it rather than going quiet. Written in a session of its own: the
    cut-off pull's session was closed when it was cancelled, which discards
    whatever it had flushed and not committed."""
    try:
        async with session_factory() as db:
            vendor = await db.get(Vendor, vendor_id)
            if vendor is None or vendor.connector is None:
                return
            await record_failed_fetch(
                db,
                tenant_id=vendor.tenant_id,
                vendor=vendor,
                connector=vendor.connector,
                source=SOURCE,
                error="pull failed: deadline — the tick ran out of time",
            )
            await db.commit()
    except Exception as exc:  # noqa: BLE001 — the next tick retries the vendor
        logger.warning(
            "spend_collect_deadline_record_failed",
            vendor_id=str(vendor_id),
            error_type=type(exc).__name__,
        )
