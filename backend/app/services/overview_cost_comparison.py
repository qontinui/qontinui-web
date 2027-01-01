"""Estimate vs actual: the baseline estimate's labour, phase by phase, beside
the time logged against it — a pure function over loaded rows.

Three rules:

* **Client-side effort is out of both sides.** The client's own people are in
  the plan and nobody here is paid for them; their logged hours are counted
  apart.
* **A difference in money exists only when both figures are complete.** A
  planned phase with an unpriced role, or logged time with no rate, leaves its
  figure ``null`` with the reason — never a partial sum posing as the whole.
* **Like with like.** Planned work is priced at the estimate's primary price
  tier, and so is logged time (``app.overview.effort`` copies that rate onto
  each entry). Costs carry no phase, so only labour is compared.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from typing import Any
from uuid import UUID

from app.models.overview import (
    EffortEntry,
    Estimate,
    EstimateRole,
    OverviewSettings,
)
from app.services.overview_labour import effort_cost, person_days
from app.services.overview_rollup import primary_multiplier

_ZERO = Decimal("0")


def client_side_codes(estimate: Estimate | None) -> frozenset[str]:
    """The role codes whose work the client's own people do."""
    if estimate is None:
        return frozenset()
    return frozenset(r.code for r in estimate.roles if r.client_side)


def _q2(value: Decimal) -> Decimal:
    return value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


@dataclass
class _Planned:
    """Delivery work only: no client-side role."""

    days: Decimal = _ZERO
    fee: int = 0
    #: Some planned work has no day rate, so ``fee`` is not the whole.
    unpriced: bool = False

    def merge(self, other: _Planned) -> None:
        self.days += other.days
        self.fee += other.fee
        self.unpriced |= other.unpriced


@dataclass
class _Logged:
    hours: Decimal = _ZERO
    days: Decimal = _ZERO
    cost: int = 0
    unpriced: bool = False
    other_currency: bool = False

    def add(
        self, entry: EffortEntry, hours_per_day: Decimal, currency: str | None
    ) -> None:
        self.hours += Decimal(entry.hours)
        self.days += person_days(entry, hours_per_day)
        cost = effort_cost(entry)
        if cost is None:
            self.unpriced = True
        elif cost[1] != currency:
            self.other_currency = True
        else:
            self.cost += cost[0]

    def merge(self, other: _Logged) -> None:
        self.hours += other.hours
        self.days += other.days
        self.cost += other.cost
        self.unpriced |= other.unpriced
        self.other_currency |= other.other_currency


@dataclass(frozen=True)
class _Terms:
    billing: str
    #: The one currency the estimate prices its delivery work in, if any.
    currency: str | None
    #: That work is priced in more than one.
    several: bool = False

    def cost(self, logged: _Logged) -> int | None:
        if (
            self.billing != "day_rates"
            or self.currency is None
            or logged.unpriced
            or logged.other_currency
        ):
            return None
        return logged.cost

    def fee(self, planned: _Planned) -> int | None:
        return None if self.currency is None or planned.unpriced else planned.fee

    def reason(self, planned: _Planned, logged: _Logged) -> str | None:
        if self.billing == "unbilled":
            return "labour_not_billed"
        if self.billing == "fixed_fee":
            return "labour_fixed_fee"
        if planned.unpriced:
            return "estimate_not_priced"
        if self.several:
            return "mixed_currencies"
        if self.currency is None:
            return "estimate_not_priced"
        if logged.unpriced:
            return "time_not_priced"
        return "mixed_currencies" if logged.other_currency else None

    def figures(self, planned: _Planned, logged: _Logged) -> dict[str, Any]:
        days, planned_days = _q2(logged.days), _q2(planned.days)
        fee, cost = self.fee(planned), self.cost(logged)
        return {
            "planned_person_days": planned_days,
            "logged_hours": logged.hours,
            "logged_person_days": days,
            "difference_person_days": days - planned_days,
            "planned_fee_micros": fee,
            "logged_cost_micros": cost,
            "difference_micros": (
                cost - fee if cost is not None and fee is not None else None
            ),
            "no_cost_reason": self.reason(planned, logged),
        }

    def unplanned(self, logged: _Logged) -> dict[str, Any]:
        return {
            "logged_hours": logged.hours,
            "logged_person_days": _q2(logged.days),
            "logged_cost_micros": self.cost(logged),
        }


def _plan(estimate: Estimate) -> tuple[dict[UUID, _Planned], frozenset[str]]:
    """Each phase's delivery work, and the currencies it is priced in: those
    of the roles with planned days, or of every priced role when none has any.
    Each task effort is rounded once, as the estimate's own rollup rounds it."""
    roles = {r.id: r for r in estimate.roles if not r.client_side}
    working: set[UUID] = set()
    multiplier = primary_multiplier(estimate.price_tiers)
    planned: dict[UUID, _Planned] = {}
    for phase in estimate.phases:
        mine = planned[phase.id] = _Planned()
        for effort in (e for task in phase.tasks for e in task.efforts):
            role = roles.get(effort.role_id)
            if role is None:
                continue
            days = Decimal(effort.planned_person_days)
            mine.days += days
            if days:
                working.add(role.id)
            if role.day_rate_micros is not None:
                value = days * Decimal(role.day_rate_micros) * multiplier
                mine.fee += int(value.quantize(Decimal(1), rounding=ROUND_HALF_UP))
            elif days:
                mine.unpriced = True

    def priced_in(among: Iterable[EstimateRole]) -> frozenset[str]:
        return frozenset(
            r.currency
            for r in among
            if r.day_rate_micros is not None and r.currency is not None
        )

    used = priced_in(r for r in roles.values() if r.id in working)
    return planned, used or priced_in(roles.values())


def compare(
    estimate: Estimate | None,
    entries: Iterable[EffortEntry],
    settings: OverviewSettings,
) -> dict[str, Any]:
    """The figures ``GET /overview/costs/estimate-comparison`` serves, shaped
    like :class:`app.schemas.overview_costs.EstimateComparison`. ``estimate``
    is the baseline with its graph loaded, or ``None``."""
    hours_per_day = Decimal(settings.hours_per_day)
    planned: dict[UUID, _Planned] = {}
    currencies: frozenset[str] = frozenset()
    if estimate is not None:
        planned, currencies = _plan(estimate)
    currency = next(iter(currencies)) if len(currencies) == 1 else None
    terms = _Terms(settings.labour_billing, currency, several=len(currencies) > 1)
    client_side = client_side_codes(estimate)

    by_phase = {phase_id: _Logged() for phase_id in planned}
    no_phase, elsewhere = _Logged(), _Logged()
    client_hours = _ZERO
    for entry in entries:
        if entry.role_code in client_side:
            client_hours += Decimal(entry.hours)
        elif entry.phase_id is None:
            no_phase.add(entry, hours_per_day, currency)
        else:
            by_phase.get(entry.phase_id, elsewhere).add(entry, hours_per_day, currency)

    phases: list[dict[str, Any]] = []
    total_planned, total_logged = _Planned(), _Logged()
    if estimate is not None:
        for phase in sorted(estimate.phases, key=lambda p: (p.sort_order, p.code)):
            mine, logged = planned[phase.id], by_phase[phase.id]
            phases.append(
                {
                    "phase_id": phase.id,
                    "code": phase.code,
                    "name": phase.name,
                    **terms.figures(mine, logged),
                }
            )
            total_planned.merge(mine)
            total_logged.merge(logged)
        total_logged.merge(no_phase)
        total_logged.merge(elsewhere)
    return {
        "estimate_id": estimate.id if estimate is not None else None,
        "estimate_name": estimate.name if estimate is not None else None,
        "labour_billing": settings.labour_billing,
        "currency": currency,
        "phases": phases,
        "no_phase": terms.unplanned(no_phase),
        "other_estimates": terms.unplanned(elsewhere),
        "total": (
            terms.figures(total_planned, total_logged) if estimate is not None else None
        ),
        "client_side_hours": client_hours,
    }


__all__ = ["client_side_codes", "compare"]
