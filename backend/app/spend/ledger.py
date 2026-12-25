"""The Costs ledger, read for spend: the money the operator ENTERED.

Provider line items (``overview.spend_line_items``) are what a connector
reports. Everything a person records — a purchase, a subscription, a usage
bill — is authored on the Costs page instead (``overview.cost_entries`` and
``overview.recurring_costs``, :mod:`app.overview.costs`), and this module reads
it from there so the spend summary and the alert evaluation see both without
either being copied into the other.

The ledger's own rule decides what a recurring period is worth, and it is
applied by the ledger's own code (:func:`app.services.overview_costs.summarize`
derives every period that has fallen due):

* a period with a recorded :class:`CostEntry` counts that entry, ONCE — the
  entry itself is the figure, and the schedule adds nothing beside it;
* a ``fixed`` schedule's period with no recorded entry counts its
  ``amount_micros`` as a scheduled charge;
* a ``variable`` schedule's period with no recorded entry is UNKNOWN. It is
  never a zero: any window containing it has no honest total, so the figure is
  ``None`` and the total over it is partial.

Placement: a one-time entry counts on its ``incurred_on``; a recurring period —
recorded or scheduled — counts on its ``period_start`` (the period's due date).

Attribution: a ledger row carries its vendor as free text, not as an
``overview.vendors`` id. It is attributed to a vendor only when the text equals
the vendor's name, ignoring case and surrounding whitespace; anything else goes
to the org-level UNATTRIBUTED bucket (owner ``None``). So a per-vendor figure
sees only the money attributed to it, and an org-wide figure sees all of it.

Currency: every spend total is in :data:`SUMMARY_CURRENCY`. A ledger row in any
other currency is never converted or summed into it; its owner and day are named
in :attr:`Ledger.foreign_on` instead.

Two views (``view``): ``charged`` puts a recurring period whole on its due
date; ``amortized`` spreads a period longer than a month evenly over the months
it covers (:func:`spread`). Monthly periods and one-time entries read the same in
both.

One source per vendor and month (:meth:`Ledger.without_covered`): a vendor's
recurring money is left out of a month its provider reported lines for, because
both state the same bill.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field, replace
from datetime import date
from typing import Literal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.overview import CostEntry, RecurringCost, Vendor
from app.services.overview_costs import CADENCE_MONTHS, add_months, summarize

#: The one currency every spend total is in. Figures in any other currency are
#: never converted or summed into it: a window holding one is UNKNOWN for its
#: owner, and the owner is named as partial.
SUMMARY_CURRENCY = "USD"

#: What the org-level bucket of ledger money no vendor's name matches is
#: called wherever it is named (a partial total's ``unknown_vendors``).
UNATTRIBUTED_LABEL = "Unattributed costs"

#: How a recurring period longer than a month lands in the figures.
SpendView = Literal["charged", "amortized"]

#: A vendor and the first day of a month.
VendorMonth = tuple[UUID, date]


def spread(day: date, amount: int, months: int) -> list[tuple[date, int]]:
    """``amount`` split evenly over the ``months`` months a period due on
    ``day`` covers: one part per month, on the period's day of the month, as a
    monthly cost would fall. The parts always sum to ``amount``."""
    return [
        (
            add_months(day, i),
            amount * (i + 1) // months - amount * i // months,
        )
        for i in range(months)
    ]


@dataclass(frozen=True)
class SpendRow:
    """One day's figure from one source line.

    ``vendor_id`` is ``None`` only for ledger money attributed to no vendor.
    ``source`` is ``connector`` (a provider line item), ``manual`` (a one-time
    ledger entry) or ``recurring`` (a ledger period, recorded or scheduled).
    """

    day: date
    vendor_id: UUID | None
    source: str
    net_micros: int
    gross_micros: int | None
    discount_micros: int | None
    scope_label: str | None
    sku: str | None
    product: str | None
    description: str
    currency: str


@dataclass(frozen=True)
class LedgerUnknown:
    """A ``variable`` recurring period that fell due with no recorded amount."""

    vendor_id: UUID | None
    day: date
    label: str


@dataclass(frozen=True)
class LedgerCharge:
    """A known recurring charge of an attributed vendor (recorded, or a fixed
    schedule's), in :data:`SUMMARY_CURRENCY` — what a connector row is
    compared with to recognise a scheduled renewal."""

    vendor_id: UUID
    day: date
    amount_micros: int


@dataclass
class Ledger:
    #: Every known figure in :data:`SUMMARY_CURRENCY` with a day in the window.
    rows: list[SpendRow] = field(default_factory=list)
    #: Every period in the window whose amount is UNKNOWN.
    unknown: list[LedgerUnknown] = field(default_factory=list)
    #: Ledger money in another currency in the window: ``(owner, day,
    #: source)``, the owner ``None`` for the unattributed bucket.
    foreign_on: set[tuple[UUID | None, date, str]] = field(default_factory=set)
    #: Known recurring charges of attributed vendors in the window, whole and
    #: on their due date in either view.
    charges: list[LedgerCharge] = field(default_factory=list)
    #: Vendors any ledger row or schedule is attributed to, at any date.
    vendors_with_money: set[UUID] = field(default_factory=set)

    def unknown_days(self, owner: UUID | None) -> set[date]:
        return {u.day for u in self.unknown if u.vendor_id == owner}

    def rows_of(self, owner: UUID | None) -> list[SpendRow]:
        return [r for r in self.rows if r.vendor_id == owner]

    def without_covered(self, covered: set[VendorMonth]) -> Ledger:
        """This ledger without the recurring money of the vendor-months in
        ``covered`` (months the provider reported lines for): those lines state
        the same bill, so counting both would count it twice. That holds for a
        period awaiting its amount or in another currency too: the lines say
        what it came to. A one-time entry is always kept.

        A charged row stands on its due date, so a yearly bill due in a covered
        month goes whole; amortized, only that month's part goes."""

        def counts(owner: UUID | None, day: date) -> bool:
            return owner is None or (owner, day.replace(day=1)) not in covered

        return replace(
            self,
            rows=[
                r
                for r in self.rows
                if r.source != "recurring" or counts(r.vendor_id, r.day)
            ],
            unknown=[u for u in self.unknown if counts(u.vendor_id, u.day)],
            foreign_on={
                (owner, day, source)
                for owner, day, source in self.foreign_on
                if source != "recurring" or counts(owner, day)
            },
        )


def vendor_index(vendors: Iterable[Vendor]) -> dict[str, UUID]:
    """Each vendor's id by its normalised name (case and outer whitespace
    ignored). ``uq_overview_vendors_name`` makes that normalisation unique
    per tenant; should two rows ever collide anyway, the lowest id wins, so
    the answer never depends on query order."""
    out: dict[str, UUID] = {}
    for v in sorted(vendors, key=lambda v: str(v.id)):
        out.setdefault(v.name.strip().lower(), v.id)
    return out


def attribute(text: str | None, index: dict[str, UUID]) -> UUID | None:
    """The vendor ``text`` names exactly, or ``None`` (unattributed)."""
    if not text:
        return None
    return index.get(text.strip().lower())


def build_ledger(
    entries: Iterable[CostEntry],
    recurring: Iterable[RecurringCost],
    vendors: Iterable[Vendor],
    *,
    start: date,
    end: date,
    today: date,
    view: SpendView = "charged",
) -> Ledger:
    """The ledger's figures for ``[start, end]``, periods derived up to
    ``today`` by the Costs page's own arithmetic. Pure — no database."""
    entries = list(entries)
    recurring = list(recurring)
    index = vendor_index(vendors)
    costs = {c.id: c for c in recurring}
    out = Ledger()

    def owner_of(text: str | None, cost: RecurringCost | None) -> UUID | None:
        found = attribute(text, index)
        if found is None and cost is not None:
            found = attribute(cost.vendor, index)
        return found

    for each in recurring:
        if (found := attribute(each.vendor, index)) is not None:
            out.vendors_with_money.add(found)

    def place(
        day: date,
        owner: UUID | None,
        source: str,
        amount: int,
        currency: str,
        description: str,
    ) -> None:
        if not start <= day <= end:
            return
        if currency != SUMMARY_CURRENCY:
            out.foreign_on.add((owner, day, source))
            return
        out.rows.append(
            SpendRow(
                day=day,
                vendor_id=owner,
                source=source,
                net_micros=amount,
                gross_micros=None,
                discount_micros=None,
                scope_label=None,
                sku=None,
                product=None,
                description=description,
                currency=currency,
            )
        )

    def parts(
        cost: RecurringCost | None, day: date, amount: int
    ) -> list[tuple[date, int]]:
        """Where one period of ``cost`` due on ``day`` counts in this view. A
        part dated after today has not been used up yet, as a monthly cost not
        yet due has not been spent."""
        if view == "charged" or cost is None:
            return [(day, amount)]
        split = spread(day, amount, CADENCE_MONTHS[cost.cadence])
        return split[:1] + [(d, a) for d, a in split[1:] if d <= today]

    def place_period(
        cost: RecurringCost | None,
        day: date,
        owner: UUID | None,
        amount: int,
        currency: str,
        description: str,
    ) -> None:
        for part_day, part in parts(cost, day, amount):
            place(part_day, owner, "recurring", part, currency, description)
        if owner is not None and currency == SUMMARY_CURRENCY and start <= day <= end:
            out.charges.append(LedgerCharge(owner, day, amount))

    # Every recorded entry counts once, as itself. A recorded period is placed
    # on the period it pays for.
    for entry in entries:
        cost: RecurringCost | None = (
            costs.get(entry.recurring_cost_id)
            if entry.recurring_cost_id is not None
            else None
        )
        owner = owner_of(entry.vendor, cost)
        if owner is not None:
            out.vendors_with_money.add(owner)
        description = entry.description or (cost.name if cost else "")
        if entry.recurring_cost_id is not None and entry.period_start is not None:
            place_period(
                cost,
                entry.period_start,
                owner,
                entry.amount_micros,
                entry.currency,
                description,
            )
        else:
            place(
                entry.incurred_on,
                owner,
                "manual",
                entry.amount_micros,
                entry.currency,
                description,
            )

    # The periods with NO recorded entry, as the Costs page derives them:
    # ``scheduled`` (a fixed amount) counts; ``awaiting_amount`` is UNKNOWN.
    # ``recorded`` periods were counted above as their entry.
    derived = summarize(entries, recurring, today=today, base_currency=SUMMARY_CURRENCY)
    periods = derived["periods"]
    assert isinstance(periods, list)
    for period in periods:
        state = period["state"]
        if state == "recorded":
            continue
        schedule = costs[period["recurring_cost_id"]]
        owner = attribute(schedule.vendor, index)
        day = period["period_start"]
        if state == "scheduled":
            place_period(
                schedule,
                day,
                owner,
                int(period["amount_micros"]),
                period["currency"],
                schedule.name,
            )
        else:
            out.unknown.extend(
                LedgerUnknown(owner, part_day, schedule.name)
                for part_day, _ in parts(schedule, day, 0)
                if start <= part_day <= end
            )
    return out


async def load_ledger(
    db: AsyncSession,
    tenant_id: UUID,
    vendors: Iterable[Vendor],
    *,
    start: date,
    end: date,
    today: date,
    view: SpendView = "charged",
) -> Ledger:
    """:func:`build_ledger` over the tenant's Costs ledger. ``vendors`` must be
    EVERY vendor of the tenant, so attribution does not depend on a filter."""
    entries = (
        (await db.execute(select(CostEntry).where(CostEntry.tenant_id == tenant_id)))
        .scalars()
        .all()
    )
    recurring = (
        (
            await db.execute(
                select(RecurringCost).where(RecurringCost.tenant_id == tenant_id)
            )
        )
        .scalars()
        .all()
    )
    return build_ledger(
        entries, recurring, vendors, start=start, end=end, today=today, view=view
    )


__all__ = [
    "SUMMARY_CURRENCY",
    "UNATTRIBUTED_LABEL",
    "Ledger",
    "LedgerCharge",
    "LedgerUnknown",
    "SpendRow",
    "SpendView",
    "VendorMonth",
    "attribute",
    "build_ledger",
    "load_ledger",
    "spread",
    "vendor_index",
]
