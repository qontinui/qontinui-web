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
other currency is never converted or summed into it; its owner is named in
:attr:`Ledger.foreign` instead.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import date
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.overview import CostEntry, RecurringCost, Vendor
from app.services.overview_costs import summarize

#: The one currency every spend total is in. Figures in any other currency are
#: never converted or summed into it: a window holding one is UNKNOWN for its
#: owner, and the owner is named as partial.
SUMMARY_CURRENCY = "USD"

#: What the org-level bucket of ledger money no vendor's name matches is
#: called wherever it is named (a partial total's ``unknown_vendors``).
UNATTRIBUTED_LABEL = "Unattributed costs"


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
    #: Owners (a vendor id, or ``None`` for the unattributed bucket) with
    #: ledger money in another currency in the window.
    foreign: set[UUID | None] = field(default_factory=set)
    #: The same, with each day: ``(owner, day)``.
    foreign_on: set[tuple[UUID | None, date]] = field(default_factory=set)
    #: Known recurring charges of attributed vendors in the window.
    charges: list[LedgerCharge] = field(default_factory=list)
    #: Vendors any ledger row or schedule is attributed to, at any date.
    vendors_with_money: set[UUID] = field(default_factory=set)

    def unknown_days(self, owner: UUID | None) -> set[date]:
        return {u.day for u in self.unknown if u.vendor_id == owner}

    def rows_of(self, owner: UUID | None) -> list[SpendRow]:
        return [r for r in self.rows if r.vendor_id == owner]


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
            out.foreign.add(owner)
            out.foreign_on.add((owner, day))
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
        if source == "recurring" and owner is not None:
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
        if entry.recurring_cost_id is not None and entry.period_start is not None:
            day, source = entry.period_start, "recurring"
        else:
            day, source = entry.incurred_on, "manual"
        place(
            day,
            owner,
            source,
            entry.amount_micros,
            entry.currency,
            entry.description or (cost.name if cost else ""),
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
            place(
                day,
                owner,
                "recurring",
                int(period["amount_micros"]),
                period["currency"],
                schedule.name,
            )
        elif start <= day <= end:
            out.unknown.append(LedgerUnknown(owner, day, schedule.name))
    return out


async def load_ledger(
    db: AsyncSession,
    tenant_id: UUID,
    vendors: Iterable[Vendor],
    *,
    start: date,
    end: date,
    today: date,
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
    return build_ledger(entries, recurring, vendors, start=start, end=end, today=today)


__all__ = [
    "SUMMARY_CURRENCY",
    "UNATTRIBUTED_LABEL",
    "Ledger",
    "LedgerCharge",
    "LedgerUnknown",
    "SpendRow",
    "attribute",
    "build_ledger",
    "load_ledger",
    "vendor_index",
]
