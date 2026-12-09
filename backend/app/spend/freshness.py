"""Is a vendor's spend KNOWN right now? (plan decision 5: unknown is not zero)

A vendor's freshness is read from its import runs, never from its entries: a
day with no entry might be a $0 day or a day nobody fetched, and only the runs
can tell those apart.

* A day ``D`` is **complete** when an ``ok`` day/range run covering it finished
  at least the connector's ``expected_lag_hours`` after ``D`` ended (UTC): a
  provider still settling a day can return part of it, so a run inside the lag
  fetched the day without completing it. Month reconciliation runs never
  count.
* The vendor is **stale** when the newest complete day is older than the
  latest day the connector should already serve: the newest day whose end
  lies at least ``expected_lag_hours`` + :data:`STALE_SLACK` in the past. The
  lag is declared per connector (GitHub 24, AWS 48), so a provider that is
  slow by design is not permanently stale. The slack is set against the
  fleet's daily collector (06:20 UTC): ONE missed daily run plus 12 h is
  tolerated, anything beyond is stale. With a run at X 06:20 completing day
  X - 1 - ceil(lag/24), and the X+1 run missed, the vendor turns stale at
  X+2 18:20 — 12 h after the next run (X+2 06:20) was due.

  The SERVER pull (``app.spend.collect``) keeps the same tolerance rather
  than one of its own: it ticks hourly and pulls each vendor at least every
  ``min_pull_interval_hours`` (at most 24), re-fetching from the oldest day
  not yet complete, so a healthy pulled vendor completes its due day well
  inside the slack, and one that misses a whole day of pulls turns stale on
  the same clock as a pushed one. A registry test pins the interval under
  the slack.
* A connector that reports NO money (``produces_money=False``: seat counts,
  domain expiries) states a snapshot, not days: it is stale once its last ok
  run is older than ``expected_lag_hours`` + :data:`STALE_SLACK`.

Statuses: ``ok``; ``stale``; ``failed`` (the last run failed); ``never`` (a
connector with no run); ``manual`` (no connector, but Costs-ledger money is
attributed to it — the operator's own statement, nothing to link);
``not_linked`` (no connector and no ledger money). Only ``ok`` and ``manual``
are KNOWN. A ``manual`` vendor's figures can still be UNKNOWN for a window
holding a variable period with no recorded amount (``app.spend.ledger``); that
is the window's to say, not the status's.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from uuid import UUID

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.overview import CostImportRun, Vendor
from app.spend.connectors import connector_spec

#: When the fleet's daily collector runs (UTC time of day).
COLLECTOR_RUN_AT = timedelta(hours=6, minutes=20)
#: Slack added to a connector's declared lag before a missing day is stale:
#: the collector's slot, one missed daily run (24 h), plus 12 h of grace.
STALE_SLACK = COLLECTOR_RUN_AT + timedelta(hours=24 + 12)

KNOWN_STATUSES = frozenset({"ok", "manual"})


@dataclass
class Freshness:
    status: str
    reason: str | None = None
    last_ok_at: datetime | None = None
    newest_complete_day: date | None = None
    #: Every day an ok run covered COMPLETELY — the run finished at least the
    #: connector's ``expected_lag_hours`` after the day ended — the
    #: "observed" days a spike median may use. A complete day with no
    #: entry for a scope is a stated $0 for that scope. A day absent here is
    #: either unfetched or fetched only partly; the median never uses it and
    #: never fills it with a zero. Filled only from ``since`` onwards.
    complete_days: set[date] = field(default_factory=set)
    #: Every day an ok run FETCHED at all, complete or not (today so far is
    #: fetched but not complete). The summary's figures and ``uncovered_days``
    #: read this: a connector day outside it is UNKNOWN, so a window
    #: containing one has no honest total. Filled only from ``since`` onwards.
    covered_days: set[date] = field(default_factory=set)
    #: The first day any ok run covered; before it the vendor has no data.
    #: The range up to ``newest_complete_day`` can still have HOLES (days no
    #: run fetched) — the summary lists them as ``uncovered_days``.
    oldest_covered_day: date | None = None
    #: The finish time of the newest failed run, when the last run failed.
    last_failed_at: datetime | None = None
    #: When the vendor's newest day/range run started (any status) — what a
    #: stale alert keys a NEW episode on.
    last_run_started_at: datetime | None = None

    @property
    def known(self) -> bool:
        return self.status in KNOWN_STATUSES


def required_day(now: datetime, lag_hours: int) -> date:
    """The newest day a connector with this lag must already serve."""
    return (now - timedelta(hours=lag_hours) - STALE_SLACK).date() - timedelta(days=1)


def _fetched(run: CostImportRun, since: date | None) -> list[date]:
    if run.period_start is None or run.period_end is None:
        return []
    days: list[date] = []
    current = run.period_start if since is None else max(run.period_start, since)
    while current <= run.period_end:
        days.append(current)
        current += timedelta(days=1)
    return days


def last_complete_day(finished_at: datetime, lag_hours: int) -> date:
    """The newest day a run finishing at ``finished_at`` completed: the last
    day that ended at least ``lag_hours`` before the run finished."""
    return (
        finished_at.astimezone(UTC) - timedelta(hours=lag_hours)
    ).date() - timedelta(days=1)


def _covered(run: CostImportRun, lag_hours: int, since: date | None) -> list[date]:
    """The days ``run`` completed, from ``since`` on: the caller loaded rows
    from ``since`` only, so an earlier day claimed complete would read as a
    stated $0 that was never loaded."""
    if run.period_start is None or run.period_end is None or run.finished_at is None:
        return []
    last_complete = last_complete_day(run.finished_at, lag_hours)
    last = min(run.period_end, last_complete)
    days: list[date] = []
    current = run.period_start if since is None else max(run.period_start, since)
    while current <= last:
        days.append(current)
        current += timedelta(days=1)
    return days


# ``lag.hours`` is each vendor's connector lag, so "complete" here is the same
# predicate as :func:`last_complete_day`.
_RUN_FACTS = text(
    """
    SELECT r.vendor_id,
           max(r.finished_at) FILTER (WHERE r.status = 'ok') AS last_ok_at,
           max(LEAST(r.period_end,
                     ((r.finished_at AT TIME ZONE 'UTC')
                        - make_interval(hours => lag.hours))::date - 1))
               FILTER (WHERE r.status = 'ok'
                       AND r.period_end IS NOT NULL
                       AND r.finished_at IS NOT NULL
                       AND ((r.finished_at AT TIME ZONE 'UTC')
                              - make_interval(hours => lag.hours))::date - 1
                           >= r.period_start)
               AS newest_complete_day,
           min(r.period_start) FILTER (WHERE r.status = 'ok') AS oldest_covered_day
      FROM overview.cost_import_runs r
      JOIN unnest(CAST(:ids AS uuid[]), CAST(:lags AS integer[]))
           AS lag(vendor_id, hours)
        ON lag.vendor_id = r.vendor_id
     WHERE r.tenant_id = :tenant
       AND r.granularity <> 'month'
     GROUP BY r.vendor_id
    """
)

_LAST_RUN = text(
    """
    SELECT DISTINCT ON (vendor_id)
           vendor_id, status, error, period_end, finished_at, started_at
      FROM overview.cost_import_runs
     WHERE tenant_id = :tenant
       AND vendor_id = ANY(:ids)
       AND granularity <> 'month'
     ORDER BY vendor_id, started_at DESC
    """
)


def _lag_hours(vendor: Vendor) -> int:
    spec = connector_spec(vendor.connector)
    return spec.expected_lag_hours if spec is not None else 0


async def vendor_freshness(
    db: AsyncSession,
    tenant_id: UUID,
    vendors: list[Vendor],
    now: datetime,
    *,
    since: date | None = None,
    ledger_vendors: set[UUID] | frozenset[UUID] = frozenset(),
) -> dict[UUID, Freshness]:
    """Freshness for these vendors.

    The status, ``last_ok_at``, ``newest_complete_day`` and
    ``oldest_covered_day`` are aggregates over EVERY run, computed in SQL.
    The per-day sets (``complete_days``, ``covered_days``) are filled only
    for runs reaching ``since`` or later — the window the caller reads — so
    the work is bounded by the window, not by the vendor's whole history.

    ``ledger_vendors`` — the vendors Costs-ledger money is attributed to
    (:attr:`app.spend.ledger.Ledger.vendors_with_money`); a vendor without a
    connector is ``manual`` when it is one of them, else ``not_linked``.
    """
    ids = [v.id for v in vendors]
    if not ids:
        return {}
    params = {"tenant": tenant_id, "ids": ids}
    lags = {v.id: _lag_hours(v) for v in vendors}
    facts = {
        row.vendor_id: row
        for row in (
            await db.execute(_RUN_FACTS, {**params, "lags": [lags[i] for i in ids]})
        ).all()
    }
    last_runs = {
        row.vendor_id: row for row in (await db.execute(_LAST_RUN, params)).all()
    }
    window = select(CostImportRun).where(
        CostImportRun.tenant_id == tenant_id,
        CostImportRun.vendor_id.in_(ids),
        CostImportRun.granularity != "month",
        CostImportRun.status == "ok",
    )
    if since is not None:
        window = window.where(CostImportRun.period_end >= since)
    by_vendor: dict[UUID, list[CostImportRun]] = defaultdict(list)
    for run in (await db.execute(window)).scalars().all():
        by_vendor[run.vendor_id].append(run)

    with_entries = set(ledger_vendors)

    out: dict[UUID, Freshness] = {}
    for vendor in vendors:
        spec = connector_spec(vendor.connector)
        if vendor.connector is None or spec is None:
            out[vendor.id] = Freshness(
                status="manual" if vendor.id in with_entries else "not_linked",
                reason=(
                    None
                    if vendor.id in with_entries
                    else "no connector, and no Costs-ledger money names this vendor"
                ),
            )
            continue
        last = last_runs.get(vendor.id)
        if last is None:
            out[vendor.id] = Freshness(status="never", reason="no import has run")
            continue
        fact = facts.get(vendor.id)
        fresh = Freshness(status="ok", last_run_started_at=last.started_at)
        if fact is not None:
            fresh.last_ok_at = fact.last_ok_at
            fresh.newest_complete_day = fact.newest_complete_day
            fresh.oldest_covered_day = fact.oldest_covered_day
        for run in by_vendor.get(vendor.id, []):
            fresh.complete_days.update(_covered(run, spec.expected_lag_hours, since))
            fresh.covered_days.update(_fetched(run, since))
        # A failed run decides the status only when it is about the present:
        # a rejected backfill of an old day says nothing about whether the
        # current days are known. A run whose period is unknown (its query
        # itself was invalid) counts — a broken importer is news.
        if last.status == "failed" and (
            last.period_end is None
            or fresh.newest_complete_day is None
            or last.period_end >= fresh.newest_complete_day
        ):
            fresh.status = "failed"
            fresh.reason = f"last import failed: {last.error or 'no reason recorded'}"
            fresh.last_failed_at = last.finished_at or last.started_at
        elif not spec.produces_money:
            # A no-money connector (a seat count, domain expiries) states a
            # snapshot, not days: it is fresh while its last good read is
            # within the connector's lag plus the same slack.
            horizon = now - timedelta(hours=spec.expected_lag_hours) - STALE_SLACK
            if fresh.last_ok_at is None or fresh.last_ok_at < horizon:
                fresh.status = "stale"
                fresh.reason = (
                    f"no successful read since {fresh.last_ok_at or 'ever'} "
                    f"(expected every {spec.expected_lag_hours} h)"
                )
        else:
            need = required_day(now, spec.expected_lag_hours)
            if fresh.newest_complete_day is None or fresh.newest_complete_day < need:
                fresh.status = "stale"
                fresh.reason = (
                    f"no complete day since {fresh.newest_complete_day or 'ever'}; "
                    f"{need} was due (expected lag {spec.expected_lag_hours} h)"
                )
        out[vendor.id] = fresh
    return out
