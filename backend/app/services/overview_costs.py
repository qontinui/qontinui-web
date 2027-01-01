"""The Costs page's arithmetic: when a recurring cost falls due, and what the
project has spent — pure functions, no database.

A recurring cost's periods are derived, never stored. Period ``n`` falls due
``n`` cadence steps after ``start_date``, always counted from ``start_date``
itself so a month-end start does not drift (Jan 31 → Feb 28 → Mar 31). A
period with no entry is a **scheduled** charge for a fixed cost (its amount is
known) and **awaiting its amount** for a variable one — which is left out of
every total and counted instead, because an unknown is not a zero.

Currencies are kept apart: every total is per currency. Beside them, ``base``
gives the same money in the project's base currency at the rates somebody
entered in its settings (:mod:`app.services.overview_fx`); a currency with no
rate is named and left out, never carried over at 1:1. Logged time is its own
figure, priced as the project bills labour (:mod:`app.services.overview_labour`).
"""

from __future__ import annotations

import calendar
from collections import defaultdict
from collections.abc import Collection, Iterable, Iterator, Mapping
from dataclasses import dataclass
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from typing import Any
from uuid import UUID

from app.models.overview import (
    CostCategory,
    CostEntry,
    EffortEntry,
    OverviewSettings,
    RecurringCost,
)
from app.services.overview_fx import FxBook
from app.services.overview_labour import effort_cost, person_days

#: Months per period.
CADENCE_MONTHS: dict[str, int] = {"monthly": 1, "quarterly": 3, "annual": 12}

#: A bound on how many periods one recurring cost can yield, so a start date
#: far in the past cannot make a read unbounded (a monthly cost reaches it
#: after 200 years — ProjectDate's whole range).
MAX_PERIODS = 2_400


def add_months(start: date, months: int) -> date:
    """``start`` moved ``months`` calendar months, on the same day of the
    month or the last day of a shorter one."""
    index = start.month - 1 + months
    year, month = start.year + index // 12, index % 12 + 1
    day = min(start.day, calendar.monthrange(year, month)[1])
    return date(year, month, day)


def due_dates(
    start_date: date, end_date: date | None, cadence: str, until: date
) -> Iterator[date]:
    """Every day the cost falls due, from ``start_date`` up to the earlier of
    ``end_date`` and ``until``, inclusive."""
    step = CADENCE_MONTHS[cadence]
    last = until if end_date is None else min(end_date, until)
    for n in range(MAX_PERIODS):
        due = add_months(start_date, step * n)
        if due > last:
            return
        yield due


def is_due_date(
    start_date: date, end_date: date | None, cadence: str, day: date
) -> bool:
    """Whether ``day`` is one of the cost's due dates (in the past or not)."""
    if day < start_date or (end_date is not None and day > end_date):
        return False
    months = (day.year - start_date.year) * 12 + (day.month - start_date.month)
    step = CADENCE_MONTHS[cadence]
    return months % step == 0 and add_months(start_date, months) == day


def _month(day: date) -> date:
    return day.replace(day=1)


@dataclass
class _Totals:
    spent: int = 0
    scheduled: int = 0
    this_month: int = 0
    awaiting_delivery: int = 0


@dataclass
class _MonthCell:
    recorded: int = 0
    scheduled: int = 0


@dataclass
class _CategoryCell:
    """One category's own all-time spend in one currency."""

    recorded: int = 0
    scheduled: int = 0
    awaiting_amount: int = 0


def _category_totals(
    own: dict[tuple[UUID | None, str], _CategoryCell],
    parents: dict[UUID, UUID | None],
) -> list[dict[str, Any]]:
    """Each category's own figures and its subtree's, per currency.

    A cost is added once to its own category and once to each ancestor's
    ``rolled`` figure, so the grand total (the sum of ``own`` over every row)
    counts it exactly once. The walk up stops at a category it has already
    visited, so a cycle the store should have refused cannot loop forever.
    """
    rolled: dict[tuple[UUID | None, str], _CategoryCell] = defaultdict(_CategoryCell)
    for (category, currency), cell in own.items():
        node = category
        seen: set[UUID] = set()
        while node not in seen:
            target = rolled[(node, currency)]
            target.recorded += cell.recorded
            target.scheduled += cell.scheduled
            target.awaiting_amount += cell.awaiting_amount
            if node is None:
                break
            seen.add(node)
            node = parents.get(node)
            if node is None:
                break
    rows = []
    for key in sorted(rolled, key=lambda k: (k[1], str(k[0]))):
        category, currency = key
        mine = own.get(key, _CategoryCell())
        total = rolled[key]
        rows.append(
            {
                "category_id": category,
                "parent_id": parents.get(category) if category is not None else None,
                "currency": currency,
                "own_recorded_micros": mine.recorded,
                "own_scheduled_micros": mine.scheduled,
                "own_awaiting_amount_count": mine.awaiting_amount,
                "rolled_recorded_micros": total.recorded,
                "rolled_scheduled_micros": total.scheduled,
                "rolled_awaiting_amount_count": total.awaiting_amount,
            }
        )
    return rows


def recurring_periods(
    entries: Iterable[CostEntry],
    recurring: Iterable[RecurringCost],
    *,
    today: date,
) -> list[dict[str, Any]]:
    """Every period that has fallen due by ``today``, newest first, shaped like
    :class:`app.schemas.overview_costs.RecurringPeriod`: ``recorded`` (an entry
    carries it), ``scheduled`` (a fixed cost's known amount) or
    ``awaiting_amount`` (a variable cost's, which nobody knows yet)."""
    recorded = {
        (e.recurring_cost_id, e.period_start): e
        for e in entries
        if e.recurring_cost_id is not None
    }
    periods: list[dict[str, Any]] = []
    for cost in recurring:
        for due in due_dates(cost.start_date, cost.end_date, cost.cadence, today):
            record = recorded.get((cost.id, due))
            if record is not None:
                state, amount, currency = (
                    "recorded",
                    record.amount_micros,
                    record.currency,
                )
            elif cost.amount_kind == "fixed" and cost.amount_micros is not None:
                state, amount, currency = (
                    "scheduled",
                    cost.amount_micros,
                    cost.currency,
                )
            else:
                state, amount, currency = "awaiting_amount", None, cost.currency
            periods.append(
                {
                    "recurring_cost_id": cost.id,
                    "period_start": due,
                    "state": state,
                    "entry_id": record.id if record is not None else None,
                    "amount_micros": amount,
                    "currency": currency,
                }
            )
    periods.sort(
        key=lambda p: (p["period_start"], str(p["recurring_cost_id"])), reverse=True
    )
    return periods


def _labour(
    effort: Iterable[EffortEntry],
    settings: OverviewSettings,
    client_side: Collection[str],
) -> tuple[dict[str, Any], dict[str, int]]:
    """The labour figures, and what the time cost per currency. Time worked in
    a role the client's own people fill costs nobody here anything, so it is
    never counted as unpriced."""
    billed = settings.labour_billing == "day_rates"
    hours = days = Decimal("0")
    costs: dict[str, int] = defaultdict(int)
    unpriced = 0
    for entry in effort:
        hours += Decimal(entry.hours)
        days += person_days(entry, Decimal(settings.hours_per_day))
        if not billed:
            continue
        cost = effort_cost(entry)
        if cost is not None:
            costs[cost[1]] += cost[0]
        elif entry.role_code not in client_side:
            unpriced += 1
    return {
        "billing": settings.labour_billing,
        "hours": hours,
        "person_days": days.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP),
        "costs": [
            {"currency": currency, "amount_micros": amount}
            for currency, amount in sorted(costs.items())
        ],
        "unpriced_entries": unpriced,
    }, dict(costs)


def _base(
    totals: Mapping[str, _Totals],
    labour: dict[str, Any],
    labour_costs: Mapping[str, int],
    settings: OverviewSettings,
) -> dict[str, Any]:
    """``base`` and ``missing_rates``: the per-currency totals, each converted
    once, added up in the base currency."""
    fx = FxBook.for_settings(settings.base_currency, settings.fx_rates)
    spent = [fx.to_base(t.spent, currency) for currency, t in totals.items()]
    worked = [fx.to_base(amount, c) for c, amount in labour_costs.items()]
    # Converted apart: the rates served are reported over the totals alone.
    month_fx = FxBook.for_settings(settings.base_currency, settings.fx_rates)
    month = [month_fx.to_base(t.this_month, c) for c, t in totals.items()]
    converted = [*spent, *worked]
    missing = fx.missing()
    if converted and all(amount is None for amount in converted):
        return {"base": None, "missing_rates": missing}
    spent_base = sum(a for a in spent if a is not None)
    worked_base = sum(a for a in worked if a is not None)
    # Billed time none of which has a cost in the base currency is not free.
    priced = any(a is not None for a in worked) or (
        not worked and labour["unpriced_entries"] == 0
    )
    billed = settings.labour_billing == "day_rates" and priced
    return {
        "base": {
            "spent_to_date_micros": spent_base,
            "this_month_micros": sum(a for a in month if a is not None),
            "labour_micros": worked_base if billed else None,
            "total_micros": spent_base + worked_base,
            "partial": bool(missing) or labour["unpriced_entries"] > 0,
            "rates": fx.applied(),
        },
        "missing_rates": missing,
    }


def summarize(
    entries: Iterable[CostEntry],
    recurring: Iterable[RecurringCost],
    *,
    categories: Iterable[CostCategory] = (),
    effort: Iterable[EffortEntry] = (),
    client_side: Collection[str] = (),
    today: date,
    settings: OverviewSettings,
) -> dict[str, object]:
    """The figures ``GET /overview/costs/summary`` serves, as a plain dict
    shaped like :class:`app.schemas.overview_costs.CostSummary`.
    ``client_side`` names the baseline's roles the client's own people fill."""
    base_currency = settings.base_currency
    entries = list(entries)
    parents: dict[UUID, UUID | None] = {c.id: c.parent_id for c in categories}
    own: dict[tuple[UUID | None, str], _CategoryCell] = defaultdict(_CategoryCell)
    totals: dict[str, _Totals] = defaultdict(_Totals)
    months: dict[tuple[date, UUID | None, str], _MonthCell] = defaultdict(_MonthCell)
    this_month = _month(today)
    awaiting_delivery = 0

    for entry in entries:
        t = totals[entry.currency]
        t.spent += entry.amount_micros
        if _month(entry.incurred_on) == this_month:
            t.this_month += entry.amount_micros
        if entry.expects_delivery and entry.received_on is None:
            t.awaiting_delivery += entry.amount_micros
            awaiting_delivery += 1
        cell = months[(_month(entry.incurred_on), entry.category_id, entry.currency)]
        cell.recorded += entry.amount_micros
        own[(entry.category_id, entry.currency)].recorded += entry.amount_micros

    costs = {cost.id: cost for cost in recurring}
    periods = recurring_periods(entries, costs.values(), today=today)
    awaiting_amount = 0
    for period in periods:
        if period["state"] == "recorded":
            continue  # counted above, as its entry
        cost = costs[period["recurring_cost_id"]]
        heading = (cost.category_id, cost.currency)
        if period["state"] == "awaiting_amount":
            awaiting_amount += 1
            own[heading].awaiting_amount += 1
            continue
        amount, month = period["amount_micros"], _month(period["period_start"])
        t = totals[cost.currency]
        t.spent += amount
        t.scheduled += amount
        if month == this_month:
            t.this_month += amount
        months[(month, *heading)].scheduled += amount
        own[heading].scheduled += amount

    labour, labour_costs = _labour(effort, settings, client_side)
    return {
        "today": today,
        "base_currency": base_currency,
        "currencies": [
            {
                "currency": currency,
                "spent_to_date_micros": t.spent,
                "scheduled_micros": t.scheduled,
                "this_month_micros": t.this_month,
                "awaiting_delivery_micros": t.awaiting_delivery,
            }
            for currency, t in sorted(
                totals.items(), key=lambda kv: (kv[0] != base_currency, kv[0])
            )
        ],
        "labour": labour,
        **_base(totals, labour, labour_costs, settings),
        "categories": _category_totals(own, parents),
        "months": [
            {
                "month": month,
                "category_id": category_id,
                "currency": currency,
                "recorded_micros": cell.recorded,
                "scheduled_micros": cell.scheduled,
            }
            for (month, category_id, currency), cell in sorted(
                months.items(),
                key=lambda kv: (kv[0][0], str(kv[0][1]), kv[0][2]),
                reverse=True,
            )
        ],
        "periods": periods,
        "awaiting_delivery_count": awaiting_delivery,
        "awaiting_amount_count": awaiting_amount,
    }


__all__ = [
    "CADENCE_MONTHS",
    "add_months",
    "due_dates",
    "is_due_date",
    "recurring_periods",
    "summarize",
]
