"""The spend evaluator: rules → ``overview.spend_alerts`` rows (plan Phase 3).

Runs hourly with ``run_at_boot`` (``spend_evaluate`` in
``app.core.scheduler``) and after every successful ingest. Every run is
idempotent: an alert row is unique per crossing, so a tick that finds a
crossing already recorded writes nothing.

The rules
---------
* **daily_abs** — a vendor's (or, org-wide, every vendor's) connector-reported
  day exceeds ``daily_abs_micros``. Evaluated for yesterday and today so far,
  complete or not (``detail.complete`` says which).
* **spike** — one scope's (a repo for GitHub, a service for AWS) COMPLETE day
  exceeds ``spike_multiplier ×`` the median of its previous
  ``median_window_days`` days. A day is complete once an ok import finished
  at least the connector's ``expected_lag_hours`` after the day ended
  (``app.spend.freshness``), so the rule looks back ``ceil(lag / 24) +
  FIRST_RUN_GUARD_DAYS`` days, skipping the incomplete ones. The median runs
  over OBSERVED days only — complete days; a day nobody fetched is not a $0
  day and is never filled with one. Fewer than 7 observed days is recorded as
  "insufficient history", which is not a pass. A vendor with no rule still
  gets this rule, at 3× a 14-day median (decision 8).
* **mtd_threshold** — month-to-date crosses N% of ``monthly_ceiling_micros``.
  Only the HIGHEST newly crossed threshold fires on a tick, so a first run in
  a month already at 133% fires one 100% alert, not four.
* **stale** — the vendor's figures are UNKNOWN (decision 5).

A limit of ZERO is a limit: any spend crosses it and a $0 day or month does
not. Only ``NULL`` means there is no limit.

Every alert resolves, or coord's list would only ever grow: ``stale`` when a
fresh ok run lands (or the vendor no longer has a connector, or a connector that
never ran no longer has a rule expecting data), ``daily_abs`` and ``spike``
:data:`DAY_ALERT_RESOLVES_AFTER_DAYS` days after their day, and
``mtd_threshold`` when its month ends. The row stays as the record, so a
resolved crossing never fires again.

Guards
------
* **First run:** the daily rule looks only at yesterday and today, and the
  spike rule only at the newest few complete days (``spike_lookback_days``),
  so a backfill of history never fires.
* **Scheduled renewals (decision 13):** spike and daily rules read connector
  rows only (Costs-ledger figures never), and a connector row within ±3 days
  and ±10% of a known recurring charge attributed to the same vendor on the
  Costs page (a recorded period, or a fixed schedule's) is a scheduled
  renewal, excluded from both.
* **Ceilings** read connector-reported spend for their own vendor through the
  rule's ``product_filter`` (decision 12). An org-wide ceiling reads every
  vendor's connector spend PLUS all of the Costs ledger's money in the month,
  attributed or not (``app.spend.ledger``) — and is not evaluated at all while
  that ledger money is UNKNOWN (a variable period awaiting its amount) or in
  another currency: a crossing computed over a figure with a hole in it would
  be a guess. An org-wide rule WITH a ``product_filter`` reads only the
  connector lines of those products: the filter names provider products, and
  Costs-ledger money has no product, so it is outside every filtered rule.
"""

from __future__ import annotations

import asyncio
import math
import statistics
from collections import defaultdict
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Any
from uuid import UUID

import structlog
from sqlalchemy import or_, select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from app.models.overview import SpendAlert, SpendRule, Vendor
from app.spend.connectors import connector_spec
from app.spend.freshness import Freshness, vendor_freshness
from app.spend.ledger import (
    SUMMARY_CURRENCY,
    UNATTRIBUTED_LABEL,
    LedgerCharge,
    SpendRow,
    load_ledger,
)
from app.spend.summary import load_rows, month_bounds

logger = structlog.get_logger(__name__)

DEFAULT_SPIKE_MULTIPLIER = Decimal("3")
DEFAULT_MEDIAN_WINDOW_DAYS = 14
MIN_OBSERVED_DAYS = 7
#: Daily rules look back this many days and no further; the spike rule looks
#: back this many days PAST the connector's lag (:func:`spike_lookback_days`).
FIRST_RUN_GUARD_DAYS = 2
#: A daily or spike alert resolves this many days after the day it is about.
DAY_ALERT_RESOLVES_AFTER_DAYS = 7
RENEWAL_DAY_TOLERANCE = 3
RENEWAL_AMOUNT_TOLERANCE = Decimal("0.10")
#: The org-wide rule's ``vendor_key``.
ORG_VENDOR_KEY = "*"


@dataclass
class EvaluationReport:
    tenant_id: UUID
    fired: list[str] = field(default_factory=list)
    resolved: list[str] = field(default_factory=list)
    #: ``<vendor>:<scope>:<day>`` whose spike rule could not be evaluated —
    #: NOT a pass (fewer than 7 observed days, or a zero median).
    insufficient_history: list[str] = field(default_factory=list)
    #: Vendors with figures in a currency other than the rules' — UNKNOWN at
    #: alert time, so NO rule is evaluated for them (and the org-wide rule,
    #: whose sum would silently drop them, is skipped too). Logged.
    unknown_currency: list[str] = field(default_factory=list)
    #: Why the org-wide ceiling was NOT evaluated this tick: Costs-ledger
    #: money in the month that is UNKNOWN (a variable period awaiting its
    #: amount) or in another currency. Not a pass. Logged.
    unknown_ledger: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class _Crossing:
    rule: str
    vendor_id: UUID | None
    scope_key: str
    period_key: str
    observed_micros: int | None
    threshold_micros: int | None
    detail: dict[str, Any]
    threshold_key: int = 0
    currency: str = "USD"


def _matches(product: str | None, product_filter: list[str] | None) -> bool:
    return not product_filter or (product is not None and product in product_filter)


def _renewal_exclusions(rows: list[SpendRow], charges: list[LedgerCharge]) -> set[int]:
    """Indexes of connector rows that are a scheduled renewal charge."""
    by_vendor: dict[UUID, list[tuple[date, int]]] = defaultdict(list)
    for charge in charges:
        if charge.amount_micros > 0:
            by_vendor[charge.vendor_id].append((charge.day, charge.amount_micros))
    excluded: set[int] = set()
    for index, row in enumerate(rows):
        if row.vendor_id is None:
            continue
        for charge_day, amount in by_vendor.get(row.vendor_id, ()):
            near = abs((row.day - charge_day).days) <= RENEWAL_DAY_TOLERANCE
            close = abs(Decimal(row.net_micros - amount)) <= (
                RENEWAL_AMOUNT_TOLERANCE * amount
            )
            if near and close:
                excluded.add(index)
                break
    return excluded


def spike_lookback_days(lag_hours: int) -> int:
    """How many days back the spike rule inspects: the days the connector's
    lag keeps incomplete (``ceil(lag / 24)``) plus ``FIRST_RUN_GUARD_DAYS``.
    A 48 h connector's newest complete day is today - 3 at the earliest, so
    a fixed two-day lookback would never see a complete day at all."""
    return math.ceil(lag_hours / 24) + FIRST_RUN_GUARD_DAYS


def _scaled(multiplier: Decimal, value: float | int) -> int:
    return int(
        (multiplier * Decimal(str(value))).quantize(Decimal(1), rounding=ROUND_HALF_UP)
    )


def _vendor_crossings(
    vendor: Vendor,
    rule: SpendRule | None,
    fresh: Freshness,
    rows: list[SpendRow],
    all_rows: list[SpendRow],
    today: date,
    existing_mtd: dict[tuple[str, str], int],
    report: EvaluationReport,
    *,
    money: bool = True,
    stale_open: bool = False,
) -> list[_Crossing]:
    """Every crossing for one connector vendor. ``money=False`` (a vendor
    with figures in a foreign currency) runs only the stale rule — its money
    rules would sum the wrong figures, but whether its data is fresh is
    still known and still alerts. ``stale_open`` — an unresolved stale
    alert already stands for this vendor, so the episode is already raised.
    ``rows`` are its connector
    rows with scheduled renewals removed (what the daily and spike rules
    read); ``all_rows`` are all of them (what a ceiling reads — a connector
    charge is real spend against it even when it looks like a renewal)."""
    spec = connector_spec(vendor.connector)
    out: list[_Crossing] = []
    pf = rule.product_filter if rule else None
    counted = [r for r in rows if _matches(r.product, pf)]
    name = vendor.name
    provider = spec.provider if spec else name
    month_start, _ = month_bounds(today)
    mtd = sum(
        r.net_micros
        for r in all_rows
        if month_start <= r.day <= today and _matches(r.product, pf)
    )
    ceiling = rule.monthly_ceiling_micros if rule else None
    base_detail: dict[str, Any] = {"vendor": name, "provider": provider}
    if ceiling is not None:
        base_detail["mtd_micros"] = mtd
        base_detail["ceiling_micros"] = ceiling

    # Stale (decision 5). A vendor with a connector that has never run is
    # flagged only once a rule says data is expected from it — a seeded,
    # not-yet-collected connector is "never", which the page already shows.
    if not stale_open and (
        fresh.status in ("stale", "failed")
        or (fresh.status == "never" and rule is not None)
    ):
        # One alert per EPISODE. An episode is raised once (``stale_open``
        # holds it while it stands) and keyed on the last ok run's instant
        # plus the run that was newest when it was raised, so a second
        # episode — even one with no new ok run since the first resolved,
        # e.g. after a failed backfill of an old day flipped the status back
        # to ok — gets a new key instead of colliding with the resolved row.
        since = (
            fresh.last_ok_at.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
            if fresh.last_ok_at
            else "never"
        )
        if fresh.last_run_started_at is not None:
            since += "/run:" + fresh.last_run_started_at.astimezone(UTC).strftime(
                "%Y-%m-%dT%H:%M:%S.%fZ"
            )
        out.append(
            _Crossing(
                rule="stale",
                vendor_id=vendor.id,
                scope_key="org",
                period_key=since,
                observed_micros=None,
                threshold_micros=None,
                detail={
                    **base_detail,
                    "status": fresh.status,
                    "reason": fresh.reason,
                    "newest_complete_day": (
                        fresh.newest_complete_day.isoformat()
                        if fresh.newest_complete_day
                        else None
                    ),
                },
            )
        )

    if not money:
        return out

    by_day: dict[date, int] = defaultdict(int)
    for r in counted:
        by_day[r.day] += r.net_micros

    # daily_abs — yesterday and today, as reported so far.
    if rule and rule.daily_abs_micros is not None:
        for day in (today - timedelta(days=1), today):
            if day not in by_day:
                continue
            if by_day[day] > rule.daily_abs_micros:
                out.append(
                    _Crossing(
                        rule="daily_abs",
                        vendor_id=vendor.id,
                        scope_key="org",
                        period_key=day.isoformat(),
                        observed_micros=by_day[day],
                        threshold_micros=rule.daily_abs_micros,
                        detail={
                            **base_detail,
                            "day": day.isoformat(),
                            "complete": day in fresh.complete_days,
                        },
                    )
                )

    # spike — per scope, complete days within the first-run guard only.
    multiplier = (
        rule.spike_multiplier
        if rule and rule.spike_multiplier
        else DEFAULT_SPIKE_MULTIPLIER
    )
    window = (
        rule.median_window_days
        if rule and rule.median_window_days
        else DEFAULT_MEDIAN_WINDOW_DAYS
    )
    by_scope_day: dict[tuple[str, date], int] = defaultdict(int)
    for r in counted:
        by_scope_day[(r.scope_label or "(unscoped)", r.day)] += r.net_micros
    lag_hours = spec.expected_lag_hours if spec else 0
    # A connector may opt out of the spike rule (Play's fees follow revenue;
    # a no-money connector has nothing to spike).
    spike_days = (
        spike_lookback_days(lag_hours) if spec is None or spec.spike_rule else 0
    )
    for back in range(spike_days, 0, -1):
        day = today - timedelta(days=back)
        # Incomplete days are skipped; a day spiked once keeps its period
        # key, so the overlapping lookback never fires it twice.
        if day not in fresh.complete_days:
            continue
        history_days = [
            day - timedelta(days=i)
            for i in range(1, window + 1)
            if (day - timedelta(days=i)) in fresh.complete_days
        ]
        scopes = sorted({s for (s, d) in by_scope_day if d == day})
        for scope in scopes:
            observed = by_scope_day[(scope, day)]
            label = f"{name}:{scope}:{day.isoformat()}"
            if len(history_days) < MIN_OBSERVED_DAYS:
                report.insufficient_history.append(
                    f"{label} ({len(history_days)} observed days)"
                )
                continue
            # A complete day with no line for this scope is a stated $0 for
            # it — the provider reported the whole day.
            values = [by_scope_day.get((scope, d), 0) for d in history_days]
            median = statistics.median(values)
            if median <= 0:
                report.insufficient_history.append(f"{label} (zero median)")
                continue
            threshold = _scaled(multiplier, median)
            if observed > threshold:
                out.append(
                    _Crossing(
                        rule="spike",
                        vendor_id=vendor.id,
                        scope_key=scope,
                        period_key=day.isoformat(),
                        observed_micros=observed,
                        threshold_micros=threshold,
                        detail={
                            **base_detail,
                            "day": day.isoformat(),
                            "median_micros": int(median),
                            "multiplier": str(multiplier),
                            "window_days": window,
                            "observed_days": len(history_days),
                        },
                    )
                )

    # mtd_threshold — highest newly crossed only.
    if ceiling is not None and rule and rule.mtd_thresholds_pct:
        out.extend(
            _mtd_crossing(
                vendor.id,
                str(vendor.id),
                mtd,
                ceiling,
                rule.mtd_thresholds_pct,
                today,
                existing_mtd,
                base_detail,
            )
        )
    return out


def _mtd_crossing(
    vendor_id: UUID | None,
    vendor_key: str,
    mtd: int,
    ceiling: int,
    thresholds: list[int],
    today: date,
    existing_mtd: dict[tuple[str, str], int],
    detail: dict[str, Any],
) -> list[_Crossing]:
    period = today.strftime("%Y-%m")
    # ``mtd > 0``: a $0 month is at 100% of a zero ceiling only on paper.
    crossed = [t for t in thresholds if mtd > 0 and mtd * 100 >= t * ceiling]
    if not crossed:
        return []
    top = max(crossed)
    if existing_mtd.get((vendor_key, period), 0) >= top:
        return []
    return [
        _Crossing(
            rule="mtd_threshold",
            vendor_id=vendor_id,
            scope_key="org",
            period_key=period,
            observed_micros=mtd,
            threshold_micros=ceiling * top // 100,
            threshold_key=top,
            detail={
                **detail,
                "pct": top,
                "mtd_micros": mtd,
                "ceiling_micros": ceiling,
            },
        )
    ]


async def _resolve(
    db: AsyncSession,
    tenant_id: UUID,
    now: datetime,
    report: EvaluationReport,
    *which: ColumnElement[bool],
) -> None:
    """Resolve the tenant's open alerts matching ``which``, and queue each for
    coord, whose door closes its own row on ``resolved: true``."""
    resolved = await db.execute(
        update(SpendAlert)
        .where(
            SpendAlert.tenant_id == tenant_id,
            SpendAlert.resolved_at.is_(None),
            *which,
        )
        .values(resolved_at=now, coord_status="pending", updated_at=now)
        .returning(SpendAlert.id)
    )
    report.resolved.extend(str(i) for i in resolved.scalars())


async def _resolve_past(
    db: AsyncSession, tenant_id: UUID, now: datetime, report: EvaluationReport
) -> None:
    """Resolve the alerts whose period is over. ``period_key`` is an ISO day
    or month, so its text order is its date order."""
    today = now.astimezone(UTC).date()
    last_day = today - timedelta(days=DAY_ALERT_RESOLVES_AFTER_DAYS)
    await _resolve(
        db,
        tenant_id,
        now,
        report,
        SpendAlert.rule.in_(("daily_abs", "spike")),
        SpendAlert.period_key <= last_day.isoformat(),
    )
    await _resolve(
        db,
        tenant_id,
        now,
        report,
        SpendAlert.rule == "mtd_threshold",
        SpendAlert.period_key < today.strftime("%Y-%m"),
    )


async def evaluate_tenant(
    db: AsyncSession, tenant_id: UUID, now: datetime
) -> EvaluationReport:
    """Write every new crossing for one tenant; resolve the alerts that are
    over. Flushes, never commits."""
    report = EvaluationReport(tenant_id=tenant_id)
    today = now.astimezone(UTC).date()
    await _resolve_past(db, tenant_id, now, report)
    vendors = list(
        (
            await db.execute(select(Vendor).where(Vendor.tenant_id == tenant_id))
        ).scalars()
    )
    rules = {
        r.vendor_id: r
        for r in (
            await db.execute(select(SpendRule).where(SpendRule.tenant_id == tenant_id))
        ).scalars()
    }
    if not vendors and None not in rules:
        return report
    window = max(
        [DEFAULT_MEDIAN_WINDOW_DAYS]
        + [r.median_window_days for r in rules.values() if r.median_window_days]
    )
    month_start, _ = month_bounds(today)
    # The oldest day any rule reads: the spike rule's farthest lookback day
    # (lag-dependent) minus its median window, minus one for margin. Rows and
    # complete days are both loaded from here, so a complete day the median
    # uses is never one whose rows were not loaded.
    lookback = max(
        [spike_lookback_days(0)]
        + [
            spike_lookback_days(spec.expected_lag_hours)
            for v in vendors
            if (spec := connector_spec(v.connector)) is not None and spec.spike_rule
        ]
    )
    start = min(today - timedelta(days=lookback + window + 1), month_start)
    ids = [v.id for v in vendors]
    fresh = await vendor_freshness(db, tenant_id, vendors, now, since=start)
    # Rules are in the summary currency; a figure in another currency is never
    # summed into one. ``foreign`` is about CONNECTOR figures (what the money
    # rules read); the Costs ledger's own currencies are judged below.
    loaded = await load_rows(db, tenant_id, ids, start, today)
    foreign = {
        r.vendor_id
        for r in loaded
        if r.currency != SUMMARY_CURRENCY and r.vendor_id is not None
    }
    report.unknown_currency = sorted(v.name for v in vendors if v.id in foreign)
    if foreign:
        logger.warning(
            "spend_evaluate_unknown_currency",
            tenant_id=str(tenant_id),
            vendors=report.unknown_currency,
        )
    connector_rows = [r for r in loaded if r.vendor_id not in foreign]
    # One source per vendor and month, as the summary counts it. ``loaded``
    # reaches back past the first of this month, the one month a rule sums.
    ledger = (
        await load_ledger(db, tenant_id, vendors, start=start, end=today, today=today)
    ).without_covered(
        {(r.vendor_id, r.day.replace(day=1)) for r in loaded if r.vendor_id is not None}
    )
    excluded = _renewal_exclusions(connector_rows, ledger.charges)
    evaluable = [r for i, r in enumerate(connector_rows) if i not in excluded]

    existing_mtd: dict[tuple[str, str], int] = {}
    for vendor_key, period, threshold in (
        await db.execute(
            select(
                SpendAlert.vendor_key, SpendAlert.period_key, SpendAlert.threshold_key
            ).where(
                SpendAlert.tenant_id == tenant_id,
                SpendAlert.rule == "mtd_threshold",
                SpendAlert.period_key == today.strftime("%Y-%m"),
            )
        )
    ).all():
        key = (vendor_key, period)
        existing_mtd[key] = max(existing_mtd.get(key, 0), threshold)

    open_stale: set[UUID | None] = set()
    # The episodes already over, by key: unlinking a connector ends one with no
    # run after it, so the same key can come round again.
    past_stale: set[tuple[UUID | None, str]] = set()
    for vendor_id, period, resolved_at in (
        await db.execute(
            select(
                SpendAlert.vendor_id, SpendAlert.period_key, SpendAlert.resolved_at
            ).where(SpendAlert.tenant_id == tenant_id, SpendAlert.rule == "stale")
        )
    ).all():
        if resolved_at is None:
            open_stale.add(vendor_id)
        else:
            past_stale.add((vendor_id, period))

    crossings: list[_Crossing] = []
    for vendor in vendors:
        if vendor.connector is None:
            # Nothing is imported for it any more, so nothing can be stale.
            if vendor.id in open_stale:
                await _resolve(
                    db,
                    tenant_id,
                    now,
                    report,
                    SpendAlert.vendor_id == vendor.id,
                    SpendAlert.rule == "stale",
                )
            continue
        f = fresh[vendor.id]
        stale_open = vendor.id in open_stale
        if f.status == "ok" or (f.status == "never" and vendor.id not in rules):
            stale_open = False
            await _resolve(
                db,
                tenant_id,
                now,
                report,
                SpendAlert.vendor_id == vendor.id,
                SpendAlert.rule == "stale",
            )
        crossings.extend(
            _vendor_crossings(
                vendor,
                rules.get(vendor.id),
                f,
                [r for r in evaluable if r.vendor_id == vendor.id],
                [r for r in connector_rows if r.vendor_id == vendor.id],
                today,
                existing_mtd,
                report,
                # Foreign-currency vendor: stale raise/resolve still run;
                # the money rules (daily, spike, month-to-date) do not.
                money=vendor.id not in foreign,
                stale_open=stale_open,
            )
        )

    org_rule = rules.get(None)
    if org_rule is not None and not foreign:
        pf = org_rule.product_filter
        org_detail: dict[str, Any] = {
            "vendor": "All vendors",
            "provider": "all providers",
        }
        if org_rule.daily_abs_micros is not None:
            for day in (today - timedelta(days=1), today):
                total = [
                    r.net_micros
                    for r in evaluable
                    if r.day == day and _matches(r.product, pf)
                ]
                if total and sum(total) > org_rule.daily_abs_micros:
                    crossings.append(
                        _Crossing(
                            rule="daily_abs",
                            vendor_id=None,
                            scope_key="org",
                            period_key=day.isoformat(),
                            observed_micros=sum(total),
                            threshold_micros=org_rule.daily_abs_micros,
                            detail={
                                **org_detail,
                                "day": day.isoformat(),
                                # Providers take at least a day to settle one,
                                # so neither yesterday nor today is final yet.
                                "complete": False,
                            },
                        )
                    )
        if org_rule.monthly_ceiling_micros is not None and org_rule.mtd_thresholds_pct:
            # Org-wide: every vendor's connector spend plus ALL the Costs
            # ledger's money this month, attributed or not — unless the rule
            # has a product_filter. A product_filter names PROVIDER products
            # (what a connector reports per line item); ledger money has no
            # product, so a filtered rule counts only the connector lines it
            # names, exactly as a filtered vendor rule does, and the ledger's
            # unknown or foreign periods cannot make it UNKNOWN.
            ledger_counted = not pf
            holes: list[str] = []
            if ledger_counted:
                holes = sorted(
                    {
                        f"{u.label} on {u.day.isoformat()} (amount not recorded)"
                        for u in ledger.unknown
                        if month_start <= u.day <= today
                    }
                )
                names = {v.id: v.name for v in vendors}
                holes += sorted(
                    {
                        f"{names.get(o, UNATTRIBUTED_LABEL) if o else UNATTRIBUTED_LABEL}"
                        " (Costs-ledger money in another currency)"
                        for o, day, _source in ledger.foreign_on
                        if month_start <= day <= today
                    }
                )
            if holes:
                report.unknown_ledger = holes
                logger.warning(
                    "spend_evaluate_org_ceiling_unknown",
                    tenant_id=str(tenant_id),
                    reasons=holes[:20],
                )
            else:
                counted = (
                    [*connector_rows, *ledger.rows]
                    if ledger_counted
                    else connector_rows
                )
                mtd = sum(
                    r.net_micros
                    for r in counted
                    if month_start <= r.day <= today and _matches(r.product, pf)
                )
                crossings.extend(
                    _mtd_crossing(
                        None,
                        ORG_VENDOR_KEY,
                        mtd,
                        org_rule.monthly_ceiling_micros,
                        org_rule.mtd_thresholds_pct,
                        today,
                        existing_mtd,
                        org_detail,
                    )
                )

    for c in crossings:
        if c.rule == "stale" and (c.vendor_id, c.period_key) in past_stale:
            c = replace(
                c, period_key=f"{c.period_key}/again:{now.astimezone(UTC).isoformat()}"
            )
        inserted = await db.execute(
            insert(SpendAlert)
            .values(
                tenant_id=tenant_id,
                vendor_id=c.vendor_id,
                vendor_key=str(c.vendor_id) if c.vendor_id else ORG_VENDOR_KEY,
                rule=c.rule,
                scope_key=c.scope_key,
                period_key=c.period_key,
                threshold_key=c.threshold_key,
                observed_micros=c.observed_micros,
                threshold_micros=c.threshold_micros,
                currency=c.currency,
                detail=c.detail,
                fired_at=now,
                push_status="pending",
                coord_status="pending",
                created_by="spend_evaluate",
                updated_by="spend_evaluate",
            )
            .on_conflict_do_nothing(constraint="uq_overview_spend_alerts_crossing")
            .returning(SpendAlert.id)
        )
        new_id = inserted.scalar_one_or_none()
        if new_id is not None:
            report.fired.append(f"{c.rule}:{c.scope_key}:{c.period_key}")
    await db.flush()
    if report.insufficient_history:
        logger.info(
            "spend_spike_insufficient_history",
            tenant_id=str(tenant_id),
            scopes=report.insufficient_history[:20],
            count=len(report.insufficient_history),
        )
    return report


_LOCK_SQL = text("SELECT pg_try_advisory_lock(hashtext('spend:' || :tenant))")
_UNLOCK_SQL = text("SELECT pg_advisory_unlock(hashtext('spend:' || :tenant))")


async def _release(
    lock_db: AsyncSession, params: dict[str, str], tenant_id: UUID
) -> None:
    """Release the session-level lock — shielded, so a cancellation landing
    here cannot skip it. If the unlock still does not complete, the
    connection is INVALIDATED rather than returned to the pool: a pooled
    connection still holding the lock would turn every later evaluator for
    this tenant away until the process restarts."""

    async def unlock() -> None:
        await lock_db.execute(_UNLOCK_SQL, params)
        await lock_db.commit()

    try:
        await asyncio.shield(unlock())
    except BaseException:
        logger.warning("spend_evaluate_unlock_failed", tenant_id=str(tenant_id))
        try:
            connection = await lock_db.connection()
            await connection.invalidate()
        except Exception:  # noqa: BLE001 — nothing more can be done here
            logger.exception("spend_evaluate_lock_invalidate_failed")
        raise


async def evaluate_and_deliver_tenant(
    tenant_id: UUID, *, session_factory: Any = None, now: datetime | None = None
) -> EvaluationReport | None:
    """Evaluate, then deliver (push + coord), for one tenant. ``None`` when
    another evaluator holds the tenant (the hourly tick and an after-ingest
    call may overlap).

    The alert rows are COMMITTED before anything is sent, and each delivery is
    committed right after its send (``app.spend.deliver``), so a later failure
    can never roll back the record of a push the phone already has — which
    would send it again next tick. The per-tenant lock is therefore a
    session-level advisory lock held on its OWN session across those commits.
    """
    from app.spend.deliver import deliver_tenant

    if session_factory is None:
        from app.db.session import AsyncSessionLocal

        session_factory = AsyncSessionLocal
    params = {"tenant": str(tenant_id)}
    async with session_factory() as lock_db:
        if not bool((await lock_db.execute(_LOCK_SQL, params)).scalar()):
            logger.info("spend_evaluate_skipped_locked", tenant_id=str(tenant_id))
            return None
        try:
            async with session_factory() as db:
                when = now or datetime.now(UTC)
                report = await evaluate_tenant(db, tenant_id, when)
                await db.commit()
                await deliver_tenant(db, tenant_id, when)
                await db.commit()
                return report
        finally:
            await _release(lock_db, params, tenant_id)


async def evaluate_all_tenants(*, session_factory: Any = None) -> dict[str, Any]:
    """The ``spend_evaluate`` scheduler core: every tenant with a vendor, a
    spend rule (an org-wide rule can stand with no vendor at all) or an alert
    still to resolve or to deliver."""
    from app.spend.deliver import delivery_due

    if session_factory is None:
        from app.db.session import AsyncSessionLocal

        session_factory = AsyncSessionLocal
    async with session_factory() as db:
        tenants = sorted(
            set((await db.execute(select(Vendor.tenant_id).distinct())).scalars())
            | set((await db.execute(select(SpendRule.tenant_id).distinct())).scalars())
            # An org-wide alert outlives its rule: it still has to resolve, and
            # a send that failed on that tick still has to be retried.
            | set(
                (
                    await db.execute(
                        select(SpendAlert.tenant_id)
                        .where(
                            or_(
                                SpendAlert.resolved_at.is_(None),
                                delivery_due(datetime.now(UTC)),
                            )
                        )
                        .distinct()
                    )
                ).scalars()
            ),
            key=str,
        )
    summary: dict[str, Any] = {"tenants": len(tenants), "fired": 0, "failed": 0}
    for tenant_id in tenants:
        try:
            report = await evaluate_and_deliver_tenant(
                tenant_id, session_factory=session_factory
            )
        except Exception:  # noqa: BLE001 — one tenant must not stop the rest
            summary["failed"] += 1
            logger.exception("spend_evaluate_tenant_failed", tenant_id=str(tenant_id))
            continue
        if report is not None:
            summary["fired"] += len(report.fired)
    return summary
