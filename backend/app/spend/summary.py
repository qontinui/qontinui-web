"""The spend read: ``GET /overview/spend/summary`` and ``…/renewals``.

Every figure is the provider's statement (connector line items, in
``overview.spend_line_items``), the operator's statement on the Costs page
(the ledger's entries and recurring periods, read through
:mod:`app.spend.ledger`), or a sum of those. An UNKNOWN figure is ``None``;
a total over one is marked ``partial`` with its owner named, never presented
as complete. Nothing is estimated and nothing is converted between
currencies.
"""

from __future__ import annotations

import asyncio
import calendar
from collections import defaultdict
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from functools import partial
from typing import Any, Literal
from uuid import UUID

from pydantic import AliasChoices, BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.overview import (
    CostImportRun,
    RecurringCost,
    SpendAlert,
    SpendLineItem,
    SpendRule,
    Vendor,
)
from app.services.overview_costs import due_dates
from app.spend import credentials
from app.spend.connectors import connector_spec
from app.spend.freshness import Freshness, vendor_freshness
from app.spend.ledger import (
    SUMMARY_CURRENCY,
    UNATTRIBUTED_LABEL,
    Ledger,
    SpendRow,
    SpendView,
    VendorMonth,
    attribute,
    load_ledger,
    vendor_index,
)

GroupBy = Literal["day", "month", "scope", "sku", "product"]

__all__ = [
    "SUMMARY_CURRENCY",
    "GroupBy",
    "RenewalsRead",
    "SpendRow",
    "SpendSummary",
    "build_renewals",
    "build_summary",
    "load_rows",
    "month_bounds",
    "next_due",
]


#: The status_reason of an owner with money in another currency. Such money
#: is never converted or summed into a USD figure; instead every figure whose
#: window holds a day of it is UNKNOWN (null), and the owner is listed in
#: ``totals.unknown_vendors``.
FOREIGN_REASON = (
    "has figures in a currency other than USD, never converted: each of its "
    "figures whose window holds one is unknown (null), and the totals name it "
    "as partial"
)


def month_bounds(day: date) -> tuple[date, date]:
    return day.replace(day=1), day.replace(
        day=calendar.monthrange(day.year, day.month)[1]
    )


async def load_rows(
    db: AsyncSession,
    tenant_id: UUID,
    vendor_ids: list[UUID],
    start: date,
    end: date,
) -> list[SpendRow]:
    """Every provider line item for these vendors with a day in
    ``[start, end]``, in any currency (the caller decides what a foreign one
    means). Line items are stored per day."""
    if not vendor_ids:
        return []
    entries = (
        (
            await db.execute(
                select(SpendLineItem).where(
                    SpendLineItem.tenant_id == tenant_id,
                    SpendLineItem.vendor_id.in_(vendor_ids),
                    SpendLineItem.period_start >= start,
                    SpendLineItem.period_start <= end,
                )
            )
        )
        .scalars()
        .all()
    )
    return [
        SpendRow(
            day=e.period_start,
            vendor_id=e.vendor_id,
            source=e.source,
            net_micros=e.amount_micros,
            gross_micros=e.gross_micros,
            discount_micros=e.discount_micros,
            scope_label=e.scope_label,
            sku=e.sku,
            product=e.product,
            description=e.description,
            currency=e.currency,
        )
        for e in entries
    ]


def _group_key(row: SpendRow, group_by: GroupBy) -> str:
    if group_by == "day":
        return row.day.isoformat()
    if group_by == "month":
        return row.day.strftime("%Y-%m")
    if group_by == "scope":
        return row.scope_label or row.description or "(unscoped)"
    if group_by == "product":
        return row.product or "(no product)"
    return row.sku or row.description or "(no sku)"


# ---------------------------------------------------------------------------
# Response shapes (the wire contract)
# ---------------------------------------------------------------------------


class VendorSummary(BaseModel):
    id: str
    name: str
    category: str
    connector: str | None
    status: str
    status_reason: str | None
    last_ok_at: datetime | None
    newest_complete_day: date | None
    #: The first day an ok import covered.
    oldest_covered_day: date | None
    #: Connector vendors only (``null`` otherwise): the days of the summary
    #: window inside [oldest_covered_day, newest_complete_day] that NO ok run
    #: fetched. These are UNKNOWN — the same rule the figures use, so a total
    #: over one is ``null``. Every OTHER day in that range with no series row
    #: is a REPORTED $0 (the provider stated the whole day).
    uncovered_days: list[date] | None
    #: Days of the summary window on which a variable recurring cost
    #: attributed to this vendor fell due with no recorded amount. UNKNOWN,
    #: so a figure over one is ``null``.
    awaiting_amount_days: list[date]
    #: Days of the summary window holding this vendor's money in a currency
    #: other than the summary's. UNKNOWN, like an awaiting day: the series
    #: carries only the summary currency, so such a day's series rows (or
    #: their absence) are not the day's spend.
    foreign_currency_days: list[date]
    expected_lag_hours: int | None
    provenance: str
    month_to_date_micros: int | None
    #: The rule's monthly ceiling; ``0`` is a ceiling, not the absence of one.
    ceiling_micros: int | None
    #: Of a zero ceiling, which has no percentage: 100 once anything is spent,
    #: 0 while nothing is.
    ceiling_pct: float | None
    #: The month-to-date amount ``ceiling_pct`` is computed from: connector
    #: rows only, through the rule's product filter. ``null`` with the pct.
    ceiling_basis_micros: int | None
    #: The products the ceiling rule counts, as the connector stores them;
    #: ``null`` when there is no ceiling or it counts every product. Without
    #: it a reader cannot tell what ``ceiling_basis_micros`` is the spend OF.
    ceiling_product_filter: list[str] | None
    today_micros: int | None
    yesterday_micros: int | None
    last_month_micros: int | None
    #: A prepaid balance where one is known — a balance, never spend.
    balance_micros: int | None = None
    #: The connector's own collection state (``ok|stale|failed|never|
    #: not_linked``), or ``null`` for a vendor with no connector. Equal to
    #: ``status`` for a connector that reports money; for one that reports
    #: none (Workspace seats, Namecheap domains) ``status`` describes the
    #: vendor's MONEY (its Costs-ledger figures) and this the connector.
    connector_status: str | None = None
    #: ``linked`` | ``not_linked`` | ``error:<reason>`` from the credential
    #: vault (Phase 7); ``null`` for a vendor with no connector. Never a value.
    credential_status: str | None = None
    #: Warnings the connector's last good read raised (a changed seat count,
    #: a domain that will not auto-renew). Empty when none or unknown.
    warnings: list[str] = []


class UnattributedSummary(BaseModel):
    """Costs-ledger money whose vendor text names no vendor here — counted in
    every org-wide figure and in no vendor's. Its figures follow the same
    rule: ``null`` over a window holding a period awaiting its amount or a
    day of money in another currency."""

    status_reason: str | None
    awaiting_amount_days: list[date]
    #: As :attr:`VendorSummary.foreign_currency_days`.
    foreign_currency_days: list[date]
    month_to_date_micros: int | None
    today_micros: int | None
    yesterday_micros: int | None
    last_month_micros: int | None


class SeriesPoint(BaseModel):
    key: str
    #: ``null`` for unattributed Costs-ledger money.
    vendor_id: str | None
    net_micros: int
    gross_micros: int | None
    discount_micros: int | None
    source: str


class Totals(BaseModel):
    net_micros: int
    partial: bool
    #: The names of the vendors (or the unattributed bucket) whose figures are
    #: UNKNOWN in this read; ``net_micros`` leaves their unknown part out.
    unknown_vendors: list[str]


class AlertOut(BaseModel):
    id: str
    rule: str
    scope_key: str
    period_key: str
    observed_micros: int | None
    threshold_micros: int | None
    fired_at: datetime
    push_status: str
    resolved_at: datetime | None
    vendor_id: str | None
    coord_status: str
    detail: dict[str, Any]


class SpendSummary(BaseModel):
    """The ``GET /overview/spend/summary`` body. Declared as the route's
    ``response_model`` so the OpenAPI snapshot (and the frontend's generated
    types) carry its shape; ``from`` is a Python keyword, hence the alias."""

    model_config = ConfigDict(serialize_by_alias=True)

    currency: str
    #: How a recurring cost longer than a month lands in the figures:
    #: ``charged`` whole on its due date, ``amortized`` evenly over the months
    #: it covers. Echoes the request.
    view: SpendView
    from_: date = Field(
        validation_alias=AliasChoices("from_", "from"), serialization_alias="from"
    )
    to: date
    generated_at: datetime
    vendors: list[VendorSummary]
    #: ``null`` when the read is filtered to one vendor.
    unattributed: UnattributedSummary | None
    series: list[SeriesPoint]
    totals: Totals
    alerts: list[AlertOut]


_MANUAL = Freshness(status="manual")


def _provenance(vendor: Vendor, fresh: Freshness, has_ledger: bool) -> str:
    spec = connector_spec(vendor.connector)
    parts: list[str] = []
    if spec is not None:
        line = spec.provenance
        if fresh.last_ok_at is not None:
            line += f", fetched {fresh.last_ok_at.astimezone(UTC):%Y-%m-%d %H:%M} UTC"
        parts.append(line)
    if has_ledger or spec is None:
        parts.append("entered on the Costs page")
    return "; ".join(parts)


def _matches(product: str | None, product_filter: list[str] | None) -> bool:
    return not product_filter or (product is not None and product in product_filter)


def _ceiling_pct(basis: int, ceiling: int) -> float:
    """The share of a ceiling spent. A zero ceiling has no share: any spend is
    over it (100) and none is within it (0)."""
    if ceiling == 0:
        return 100.0 if basis > 0 else 0.0
    return round(basis * 100 / ceiling, 1)


def _window(
    f: Freshness,
    has_connector: bool,
    rows: list[SpendRow],
    lo: date,
    hi: date,
    *,
    today: date,
    awaiting: set[date],
) -> int | None:
    """An owner's total over ``[lo, hi]``, or ``None`` when it is UNKNOWN: the
    vendor is not known, a connector day in the window was never fetched (a
    gap is not $0), or a day in it is in ``awaiting`` — a ledger period
    awaiting its amount (not $0 either) or a day holding money in another
    currency (its USD part alone is not the total). Today counts only for a
    window that is today alone; a longer window runs through yesterday plus
    whatever of today is fetched."""
    if not f.known:
        return None
    if any(lo <= d <= hi for d in awaiting):
        return None
    if has_connector:
        last = hi if hi < today else today - timedelta(days=1)
        if lo == today:
            last = today
        day = lo
        while day <= last:
            if day not in f.covered_days:
                return None
            day += timedelta(days=1)
    return sum(r.net_micros for r in rows if lo <= r.day <= hi)


async def _line_item_day_totals(
    db: AsyncSession,
    tenant_id: UUID,
    vendor_ids: list[UUID],
    start: date,
    end: date,
) -> list[SpendRow]:
    """One row per (vendor, day, product) of provider line items in the
    summary currency, summed in SQL."""
    if not vendor_ids:
        return []
    stmt = (
        select(
            SpendLineItem.vendor_id,
            SpendLineItem.period_start,
            SpendLineItem.source,
            SpendLineItem.product,
            func.sum(SpendLineItem.amount_micros),
        )
        .where(
            SpendLineItem.tenant_id == tenant_id,
            SpendLineItem.vendor_id.in_(vendor_ids),
            SpendLineItem.currency == SUMMARY_CURRENCY,
            SpendLineItem.period_start >= start,
            SpendLineItem.period_start <= end,
        )
        .group_by(
            SpendLineItem.vendor_id,
            SpendLineItem.period_start,
            SpendLineItem.source,
            SpendLineItem.product,
        )
    )
    return [
        SpendRow(
            day=day,
            vendor_id=vid,
            source=source,
            net_micros=int(net),
            gross_micros=None,
            discount_micros=None,
            scope_label=None,
            sku=None,
            product=product,
            description="",
            currency=SUMMARY_CURRENCY,
        )
        for vid, day, source, product, net in (await db.execute(stmt)).all()
    ]


async def _line_item_months(
    db: AsyncSession, tenant_id: UUID, vendor_ids: list[UUID], start: date, end: date
) -> set[VendorMonth]:
    """The vendor-months with any provider line item, for every month that
    ``[start, end]`` touches — the WHOLE month, so a window opening mid-month
    does not miss the lines before it."""
    if not vendor_ids:
        return set()
    rows = await db.execute(
        select(SpendLineItem.vendor_id, SpendLineItem.period_start)
        .where(
            SpendLineItem.tenant_id == tenant_id,
            SpendLineItem.vendor_id.in_(vendor_ids),
            SpendLineItem.period_start >= month_bounds(start)[0],
            SpendLineItem.period_start <= month_bounds(end)[1],
        )
        .distinct()
    )
    return {(vid, day.replace(day=1)) for vid, day in rows.all()}


async def _foreign_line_item_days(
    db: AsyncSession, tenant_id: UUID, vendor_ids: list[UUID], start: date, end: date
) -> dict[UUID, set[date]]:
    """Per vendor, the days in ``[start, end]`` holding a provider line item
    in a currency other than :data:`SUMMARY_CURRENCY`. Such a day makes every
    window that contains it UNKNOWN for that vendor: its USD part alone is
    not the vendor's spend."""
    out: dict[UUID, set[date]] = defaultdict(set)
    if not vendor_ids:
        return out
    for vid, day in (
        await db.execute(
            select(SpendLineItem.vendor_id, SpendLineItem.period_start)
            .where(
                SpendLineItem.tenant_id == tenant_id,
                SpendLineItem.vendor_id.in_(vendor_ids),
                SpendLineItem.currency != SUMMARY_CURRENCY,
                SpendLineItem.period_start >= start,
                SpendLineItem.period_start <= end,
            )
            .distinct()
        )
    ).all():
        out[vid].add(day)
    return out


async def _series(
    db: AsyncSession,
    tenant_id: UUID,
    vendor_ids: list[UUID],
    ledger_rows: list[SpendRow],
    start: date,
    end: date,
    group_by: GroupBy,
) -> list[SeriesPoint]:
    """The series: provider line items grouped in SQL (GROUP BY key, vendor,
    source), the ledger's rows (already in memory) grouped in Python."""
    points: dict[tuple[str, str, str], SeriesPoint] = {}
    if vendor_ids:
        key: Any
        if group_by == "day":
            key = func.to_char(SpendLineItem.period_start, "YYYY-MM-DD")
        elif group_by == "month":
            key = func.to_char(SpendLineItem.period_start, "YYYY-MM")
        elif group_by == "scope":
            key = func.coalesce(
                func.nullif(SpendLineItem.scope_label, ""),
                func.nullif(SpendLineItem.description, ""),
                "(unscoped)",
            )
        elif group_by == "product":
            key = func.coalesce(func.nullif(SpendLineItem.product, ""), "(no product)")
        else:
            key = func.coalesce(
                func.nullif(SpendLineItem.sku, ""),
                func.nullif(SpendLineItem.description, ""),
                "(no sku)",
            )
        key = key.label("key")
        stmt = (
            select(
                key,
                SpendLineItem.vendor_id,
                SpendLineItem.source,
                func.sum(SpendLineItem.amount_micros),
                func.sum(SpendLineItem.gross_micros),
                func.sum(SpendLineItem.discount_micros),
                # A group with any NULL gross/discount has an UNKNOWN sum.
                func.count() - func.count(SpendLineItem.gross_micros),
                func.count() - func.count(SpendLineItem.discount_micros),
            )
            .where(
                SpendLineItem.tenant_id == tenant_id,
                SpendLineItem.vendor_id.in_(vendor_ids),
                SpendLineItem.currency == SUMMARY_CURRENCY,
                SpendLineItem.period_start >= start,
                SpendLineItem.period_start <= end,
            )
            .group_by(key, SpendLineItem.vendor_id, SpendLineItem.source)
        )
        for k, vid, source, net, gross, disc, gross_nulls, disc_nulls in (
            await db.execute(stmt)
        ).all():
            points[(k, str(vid), source)] = SeriesPoint(
                key=k,
                vendor_id=str(vid),
                net_micros=int(net),
                gross_micros=None if gross_nulls else int(gross),
                discount_micros=None if disc_nulls else int(disc),
                source=source,
            )
    for row in ledger_rows:
        if not start <= row.day <= end:
            continue
        k = _group_key(row, group_by)
        vid = str(row.vendor_id) if row.vendor_id is not None else ""
        point = points.get((k, vid, row.source))
        if point is None:
            points[(k, vid, row.source)] = SeriesPoint(
                key=k,
                vendor_id=vid or None,
                net_micros=row.net_micros,
                gross_micros=None,
                discount_micros=None,
                source=row.source,
            )
        else:
            point.net_micros += row.net_micros
    return [points[k] for k in sorted(points)]


async def _last_runs(
    db: AsyncSession, tenant_id: UUID, ids: list[UUID]
) -> dict[UUID, CostImportRun]:
    """Each vendor's newest ok run that is not a month check — whose notices
    are the vendor's current warnings and whose facts are its current
    non-money statement."""
    if not ids:
        return {}
    rows = (
        await db.execute(
            select(CostImportRun)
            .where(
                CostImportRun.tenant_id == tenant_id,
                CostImportRun.vendor_id.in_(ids),
                CostImportRun.status == "ok",
                CostImportRun.granularity != "month",
            )
            .distinct(CostImportRun.vendor_id)
            .order_by(CostImportRun.vendor_id, CostImportRun.started_at.desc())
        )
    ).scalars()
    return {run.vendor_id: run for run in rows}


def _uncovered(f: Freshness, start: date, end: date) -> list[date]:
    """Days in ``[start, end]`` ∩ ``[oldest_covered_day, newest_complete_day]``
    that no ok run fetched — the holes :func:`_window` treats as UNKNOWN."""
    if f.oldest_covered_day is None or f.newest_complete_day is None:
        return []
    lo = max(start, f.oldest_covered_day)
    hi = min(end, f.newest_complete_day)
    out: list[date] = []
    day = lo
    while day <= hi:
        if day not in f.covered_days:
            out.append(day)
        day += timedelta(days=1)
    return out


def _in(days: set[date], start: date, end: date) -> list[date]:
    return sorted(d for d in days if start <= d <= end)


async def build_summary(
    db: AsyncSession,
    tenant_id: UUID,
    *,
    start: date,
    end: date,
    vendor_id: UUID | None,
    group_by: GroupBy,
    now: datetime,
    view: SpendView = "charged",
) -> SpendSummary:
    today = now.astimezone(UTC).date()
    every_vendor = list(
        (
            await db.execute(
                select(Vendor)
                .where(Vendor.tenant_id == tenant_id)
                .order_by(Vendor.name)
            )
        ).scalars()
    )
    vendors = (
        every_vendor
        if vendor_id is None
        else [v for v in every_vendor if v.id == vendor_id]
    )
    ids = [v.id for v in vendors]

    rules = {
        r.vendor_id: r
        for r in (
            await db.execute(select(SpendRule).where(SpendRule.tenant_id == tenant_id))
        ).scalars()
    }

    month_start, _ = month_bounds(today)
    last_month_start, last_month_end = month_bounds(month_start - timedelta(days=1))
    load_start = min(start, last_month_start)
    load_end = max(end, today)
    # Attribution reads EVERY vendor, so filtering to one never re-homes the
    # money another vendor's name claims.
    entered: Ledger = await load_ledger(
        db,
        tenant_id,
        every_vendor,
        start=load_start,
        end=load_end,
        today=today,
        view=view,
    )
    # One source per vendor and month: what the provider reported, else what
    # was entered. One-time entries always count.
    ledger = entered.without_covered(
        await _line_item_months(db, tenant_id, ids, load_start, load_end)
    )
    fresh = await vendor_freshness(
        db,
        tenant_id,
        vendors,
        now,
        since=load_start,
        ledger_vendors=ledger.vendors_with_money,
    )

    # Per-vendor DAY totals for the figures: line items aggregated in SQL,
    # the ledger's rows folded in per day.
    by_owner: dict[UUID | None, list[SpendRow]] = defaultdict(list)
    for row in await _line_item_day_totals(db, tenant_id, ids, load_start, load_end):
        by_owner[row.vendor_id].append(row)
    for row in ledger.rows:
        by_owner[row.vendor_id].append(row)
    # The whole loaded window, per owner and day: a window containing a
    # foreign-currency row (line item or ledger) is UNKNOWN for that owner —
    # its USD part alone is not the owner's spend.
    foreign_days: dict[UUID | None, set[date]] = defaultdict(set)
    for vid, days in (
        await _foreign_line_item_days(db, tenant_id, ids, load_start, load_end)
    ).items():
        foreign_days[vid] |= days
    for owner, day, _source in ledger.foreign_on:
        foreign_days[owner].add(day)
    other_currency = {o for o, days in foreign_days.items() if o is not None and days}

    yesterday = today - timedelta(days=1)
    range_end = end if end < today else today
    last_runs = await _last_runs(db, tenant_id, ids)
    # The vault's answer per connector, read concurrently (one call per
    # connector, cached: a value for 5 minutes, an absence for 60 s; a vault
    # failure is remembered briefly). Status only — never a value.
    keys = sorted({str(v.connector) for v in vendors if connector_spec(v.connector)})
    vault = dict(
        zip(
            keys,
            await asyncio.gather(*(credentials.status(tenant_id, k) for k in keys)),
            strict=True,
        )
    )
    summaries: list[VendorSummary] = []
    unknown: list[str] = []
    for vendor in vendors:
        f = fresh[vendor.id]
        spec = connector_spec(vendor.connector)
        credential_status: str | None = None
        if spec is not None:
            credential_status = vault[spec.key].status
            if (
                f.status == "never"
                and credential_status == "not_linked"
                and not spec.pushed_without_credential
            ):
                # No run AND nothing linked: the never-run state, named
                # honestly. Still UNKNOWN — "not_linked" is not a known status.
                f = replace(
                    f,
                    status="not_linked",
                    reason=f"no {spec.provider} account is linked",
                )
        connector_status = f.status if spec is not None else None
        if spec is not None and not spec.produces_money:
            # A connector that reports no money: the vendor's figures are its
            # Costs-ledger money, known or not on their own (decision 10).
            has_ledger = vendor.id in ledger.vendors_with_money
            f = Freshness(
                status="manual" if has_ledger else "not_linked",
                reason=(
                    f"{spec.provider} connector: {connector_status}"
                    if has_ledger
                    else "no Costs-ledger money names this vendor"
                ),
                last_ok_at=f.last_ok_at,
            )
        vrows = by_owner.get(vendor.id, [])
        awaiting = ledger.unknown_days(vendor.id)
        rule = rules.get(vendor.id)
        ceiling = rule.monthly_ceiling_micros if rule else None
        has_connector = spec is not None and spec.produces_money
        last_run = last_runs.get(vendor.id)

        # An awaiting day and a foreign-currency day both null every window
        # that contains them.
        window = partial(
            _window,
            f,
            has_connector,
            vrows,
            today=today,
            awaiting=awaiting | foreign_days.get(vendor.id, set()),
        )

        mtd = window(month_start, today)
        pct: float | None = None
        basis: int | None = None
        if mtd is not None and ceiling is not None:
            # A ceiling reads connector-reported spend for its own vendor,
            # through the rule's product filter (decisions 8 and 12): a yearly
            # renewal entered on the Costs page never moves it.
            basis = sum(
                r.net_micros
                for r in vrows
                if r.source == "connector"
                and month_start <= r.day <= today
                and _matches(r.product, rule.product_filter if rule else None)
            )
            pct = _ceiling_pct(basis, ceiling)
        if window(start, range_end) is None or vendor.id in other_currency:
            unknown.append(vendor.name)
        summaries.append(
            VendorSummary(
                id=str(vendor.id),
                name=vendor.name,
                category=vendor.category,
                connector=vendor.connector,
                status=f.status,
                status_reason=(
                    f.reason if vendor.id not in other_currency else FOREIGN_REASON
                ),
                last_ok_at=f.last_ok_at,
                newest_complete_day=f.newest_complete_day,
                oldest_covered_day=f.oldest_covered_day,
                uncovered_days=(_uncovered(f, start, end) if has_connector else None),
                awaiting_amount_days=_in(awaiting, start, end),
                foreign_currency_days=_in(
                    foreign_days.get(vendor.id, set()), start, end
                ),
                expected_lag_hours=spec.expected_lag_hours if spec else None,
                provenance=_provenance(
                    vendor, f, vendor.id in ledger.vendors_with_money
                ),
                month_to_date_micros=mtd,
                ceiling_micros=ceiling,
                ceiling_pct=pct,
                ceiling_basis_micros=basis,
                ceiling_product_filter=(
                    (rule.product_filter or None)
                    if rule and ceiling is not None
                    else None
                ),
                today_micros=window(today, today),
                yesterday_micros=window(yesterday, yesterday),
                last_month_micros=window(last_month_start, last_month_end),
                connector_status=connector_status,
                credential_status=credential_status,
                warnings=(
                    [str(n) for n in (last_run.notices or [])] if last_run else []
                ),
            )
        )

    unattributed: UnattributedSummary | None = None
    ledger_rows = ledger.rows if vendor_id is None else ledger.rows_of(vendor_id)
    if vendor_id is None:
        urows = by_owner.get(None, [])
        uawaiting = ledger.unknown_days(None)

        uwindow = partial(
            _window,
            _MANUAL,
            False,
            urows,
            today=today,
            awaiting=uawaiting | foreign_days.get(None, set()),
        )

        foreign = bool(foreign_days.get(None))
        if uwindow(start, range_end) is None or foreign:
            unknown.append(UNATTRIBUTED_LABEL)
        unattributed = UnattributedSummary(
            status_reason=(FOREIGN_REASON if foreign else None),
            awaiting_amount_days=_in(uawaiting, start, end),
            foreign_currency_days=_in(foreign_days.get(None, set()), start, end),
            month_to_date_micros=uwindow(month_start, today),
            today_micros=uwindow(today, today),
            yesterday_micros=uwindow(yesterday, yesterday),
            last_month_micros=uwindow(last_month_start, last_month_end),
        )

    series = await _series(db, tenant_id, ids, ledger_rows, start, end, group_by)

    alert_stmt = (
        select(SpendAlert)
        .where(
            SpendAlert.tenant_id == tenant_id,
            SpendAlert.fired_at
            >= datetime.combine(start, datetime.min.time(), tzinfo=UTC),
        )
        .order_by(SpendAlert.fired_at.desc())
        .limit(200)
    )
    if vendor_id is not None:
        alert_stmt = alert_stmt.where(SpendAlert.vendor_id == vendor_id)
    alerts = [
        AlertOut(
            id=str(a.id),
            rule=a.rule,
            scope_key=a.scope_key,
            period_key=a.period_key,
            observed_micros=a.observed_micros,
            threshold_micros=a.threshold_micros,
            fired_at=a.fired_at,
            push_status=a.push_status,
            resolved_at=a.resolved_at,
            vendor_id=str(a.vendor_id) if a.vendor_id else None,
            coord_status=a.coord_status,
            detail=dict(a.detail or {}),
        )
        for a in (await db.execute(alert_stmt)).scalars()
    ]

    return SpendSummary(
        currency=SUMMARY_CURRENCY,
        view=view,
        from_=start,
        to=end,
        generated_at=now,
        vendors=summaries,
        unattributed=unattributed,
        series=series,
        totals=Totals(
            net_micros=sum(p.net_micros for p in series),
            partial=bool(unknown),
            unknown_vendors=unknown,
        ),
        alerts=alerts,
    )


class Renewal(BaseModel):
    """An annual recurring cost (from the Costs page) falling due soon."""

    id: str
    #: The vendor the cost's vendor text names exactly, or ``null``.
    vendor_id: str | None
    #: The cost's vendor text, as entered.
    vendor_name: str
    description: str
    renews_on: date
    #: A ``fixed`` cost's amount; ``null`` for a ``variable`` one, whose
    #: amount is not known until the period is recorded.
    amount_micros: int | None
    currency: str
    #: Whether the provider will renew it by itself — known only from a
    #: connector (Phase 9); ``null`` until one reports it.
    auto_renew: bool | None = None


class RenewalsRead(BaseModel):
    """The ``GET /overview/spend/renewals`` body."""

    renewals: list[Renewal]


def next_due(cost: RecurringCost, today: date, horizon: date) -> date | None:
    for due in due_dates(cost.start_date, cost.end_date, cost.cadence, horizon):
        if due >= today:
            return due
    return None


async def _auto_renew_by_domain(
    db: AsyncSession, tenant_id: UUID, ids: list[UUID]
) -> dict[tuple[UUID, str], bool]:
    """``(vendor id, domain) -> AutoRenew`` from each domain connector's
    newest ok read (its run ``facts``). A domain the read did not state an
    AutoRenew flag for is absent — the renewal's ``auto_renew`` stays
    ``null`` (not known), never ``false``."""
    out: dict[tuple[UUID, str], bool] = {}
    for vendor_id, run in (await _last_runs(db, tenant_id, ids)).items():
        domains = (run.facts or {}).get("domains")
        for domain in domains if isinstance(domains, list) else []:
            if not isinstance(domain, dict):
                continue
            name, flag = domain.get("name"), domain.get("auto_renew")
            if isinstance(name, str) and isinstance(flag, bool):
                out[(vendor_id, name.strip().lower())] = flag
    return out


async def build_renewals(
    db: AsyncSession, tenant_id: UUID, *, days: int, now: datetime
) -> list[Renewal]:
    """Annual recurring costs falling due within the next ``days`` days,
    soonest first — read from the Costs page's schedules."""
    today = now.astimezone(UTC).date()
    horizon = today + timedelta(days=days)
    every_vendor = list(
        (
            await db.execute(select(Vendor).where(Vendor.tenant_id == tenant_id))
        ).scalars()
    )
    index = vendor_index(every_vendor)
    auto_renew = await _auto_renew_by_domain(
        db,
        tenant_id,
        [v.id for v in every_vendor if v.connector == "namecheap_domains"],
    )
    costs = (
        await db.execute(
            select(RecurringCost).where(
                RecurringCost.tenant_id == tenant_id,
                RecurringCost.cadence == "annual",
            )
        )
    ).scalars()
    out: list[Renewal] = []
    for cost in costs:
        nxt = next_due(cost, today, horizon)
        if nxt is None:
            continue
        owner = attribute(cost.vendor, index)
        out.append(
            Renewal(
                id=str(cost.id),
                vendor_id=str(owner) if owner else None,
                vendor_name=cost.vendor,
                description=cost.name,
                renews_on=nxt,
                amount_micros=(
                    cost.amount_micros if cost.amount_kind == "fixed" else None
                ),
                currency=cost.currency,
                auto_renew=(
                    auto_renew.get((owner, cost.name.strip().lower()))
                    if owner is not None
                    else None
                ),
            )
        )
    out.sort(key=lambda r: (r.renews_on, r.vendor_name, r.description))
    return out
