"""Wire shapes for the Costs page: cost categories, recurring costs, cost
entries, logged time, and what is derived from them: the summary, the ledger
and the estimate comparison (``GET /overview/costs/…``).

The record kinds are resources on the overview authoring contract
(``app.overview.registry``); these models are their single source of truth,
served to the editing kit as JSON Schemas. The conventions of
``app.schemas.overview`` hold here too: money is integer micros beside an ISO
4217 currency, and a figure that is not known is ``null``, never 0.
"""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, Field, field_validator, model_validator

from app.models.overview import MAX_HOURS_PER_DAY
from app.overview.precision import numeric
from app.schemas.overview import (
    MAX_MICROS,
    MAX_NOTES,
    LabourBilling,
    Micros,
    ProjectDate,
    _normalize_currency,
    _WriteModel,
)
from app.services.overview_fx import FxApplied, FxMissing

Cadence = Literal["monthly", "quarterly", "annual"]
AmountKind = Literal["fixed", "variable"]

#: A cost entry's amount may be negative: a refund, a returned part.
SignedMicros = Annotated[int, Field(ge=-MAX_MICROS, le=MAX_MICROS)]
Quantity = Annotated[int, Field(ge=1, le=1_000_000)]

MAX_NAME = 200
MAX_REF = 500


def _required_text(v: str | None, field: str) -> str | None:
    if v is None:
        return None
    v = v.strip()
    if not v:
        raise ValueError(f"{field} cannot be blank")
    return v


def _currency(v: str | None) -> str | None:
    return _normalize_currency(v)


def _refuse_cleared(model: BaseModel, fields: tuple[str, ...]) -> None:
    if not model.model_fields_set:
        raise ValueError("give at least one field to change")
    nulled = [
        f for f in fields if f in model.model_fields_set and getattr(model, f) is None
    ]
    if nulled:
        raise ValueError("these cannot be cleared, only changed: " + ", ".join(nulled))


class _Audit(BaseModel):
    version: int
    created_at: datetime
    updated_at: datetime
    created_by: str | None
    updated_by: str | None


# ---------------------------------------------------------------------------
# Categories
# ---------------------------------------------------------------------------


class CostCategoryRead(_Audit):
    id: str
    name: str
    #: The category this one sits under, or ``null`` for a top-level one.
    parent_id: UUID | None
    description: str
    sort_order: int


class CostCategoryCreate(_WriteModel):
    #: Unique in the project, ignoring case: a second "Hardware" is a 409
    #: ``name_taken``.
    name: str = Field(min_length=1, max_length=MAX_NAME)
    #: The category to sit under (any depth); ``null`` is top level. It must
    #: be one of this project's.
    parent_id: UUID | None = None
    description: str = Field(default="", max_length=MAX_NOTES)
    sort_order: int = Field(default=0, ge=-1_000_000, le=1_000_000)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        return _required_text(v, "name") or v


class CostCategoryUpdate(_WriteModel):
    """Every field optional; ``null`` moves the category to the top level. A
    category cannot be moved under itself or one of its own subcategories
    (409 ``category_cycle``)."""

    name: str | None = Field(default=None, min_length=1, max_length=MAX_NAME)
    parent_id: UUID | None = None
    description: str | None = Field(default=None, max_length=MAX_NOTES)
    sort_order: int | None = Field(default=None, ge=-1_000_000, le=1_000_000)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str | None) -> str | None:
        return _required_text(v, "name")

    @model_validator(mode="after")
    def _something(self) -> CostCategoryUpdate:
        _refuse_cleared(self, ("name", "description", "sort_order"))
        return self


# ---------------------------------------------------------------------------
# Recurring costs
# ---------------------------------------------------------------------------


def recurring_problem(
    *,
    amount_kind: str,
    amount_micros: int | None,
    start_date: date,
    end_date: date | None,
) -> str | None:
    """The cross-field rules, checked on create and on the record as a partial
    update would leave it."""
    if amount_kind == "fixed" and amount_micros is None:
        return "a fixed recurring cost needs its amount per period (amount_micros)"
    if end_date is not None and end_date < start_date:
        return "a recurring cost cannot end before it starts"
    return None


class RecurringCostRead(_Audit):
    id: str
    name: str
    vendor: str
    category_id: UUID | None
    cadence: Cadence
    #: ``fixed`` charges ``amount_micros`` every period; ``variable`` needs
    #: each period's amount recorded, and ``amount_micros`` is only a typical
    #: figure shown as a guide.
    amount_kind: AmountKind
    amount_micros: int | None
    currency: str
    start_date: date
    #: The last day it can fall due; ``null`` while it is still running.
    end_date: date | None
    notes: str


class RecurringCostCreate(_WriteModel):
    name: str = Field(min_length=1, max_length=MAX_NAME)
    vendor: str = Field(default="", max_length=MAX_NAME)
    category_id: UUID | None = None
    cadence: Cadence = "monthly"
    amount_kind: AmountKind = "fixed"
    amount_micros: Micros | None = None
    currency: str = Field(min_length=3, max_length=3)
    #: The first day it falls due; every later period falls due on the same
    #: day of the month (the last day, in a shorter month).
    start_date: ProjectDate
    end_date: ProjectDate | None = None
    notes: str = Field(default="", max_length=MAX_NOTES)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        return _required_text(v, "name") or v

    @field_validator("currency")
    @classmethod
    def _cur(cls, v: str) -> str:
        return _currency(v) or v

    @model_validator(mode="after")
    def _rules(self) -> RecurringCostCreate:
        problem = recurring_problem(
            amount_kind=self.amount_kind,
            amount_micros=self.amount_micros,
            start_date=self.start_date,
            end_date=self.end_date,
        )
        if problem:
            raise ValueError(problem)
        return self


class RecurringCostUpdate(_WriteModel):
    """Every field optional; ``null`` clears ``category_id``, ``amount_micros``
    or ``end_date``. The cross-field rules are checked by the store on the
    record as it will stand."""

    name: str | None = Field(default=None, min_length=1, max_length=MAX_NAME)
    vendor: str | None = Field(default=None, max_length=MAX_NAME)
    category_id: UUID | None = None
    cadence: Cadence | None = None
    amount_kind: AmountKind | None = None
    amount_micros: Micros | None = None
    currency: str | None = Field(default=None, min_length=3, max_length=3)
    start_date: ProjectDate | None = None
    end_date: ProjectDate | None = None
    notes: str | None = Field(default=None, max_length=MAX_NOTES)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str | None) -> str | None:
        return _required_text(v, "name")

    @field_validator("currency")
    @classmethod
    def _cur(cls, v: str | None) -> str | None:
        return _currency(v)

    @model_validator(mode="after")
    def _something(self) -> RecurringCostUpdate:
        _refuse_cleared(
            self,
            (
                "name",
                "vendor",
                "cadence",
                "amount_kind",
                "currency",
                "start_date",
                "notes",
            ),
        )
        return self


# ---------------------------------------------------------------------------
# Cost entries
# ---------------------------------------------------------------------------


def entry_problem(*, expects_delivery: bool, received_on: date | None) -> str | None:
    if received_on is not None and not expects_delivery:
        return (
            "only an item that is delivered has a received date — mark it as "
            "awaiting delivery (expects_delivery) or clear the date"
        )
    return None


class CostEntryRead(_Audit):
    id: str
    #: The day the money was spent (ordered, paid, or billed).
    incurred_on: date
    description: str
    vendor: str
    category_id: UUID | None
    #: The total paid, for all ``quantity`` items. Negative is a refund.
    amount_micros: int
    currency: str
    quantity: int
    #: A physical item that has to arrive; ``received_on`` is when it did.
    expects_delivery: bool
    received_on: date | None
    order_ref: str
    notes: str
    #: Set together when this entry is one period of a recurring cost.
    recurring_cost_id: UUID | None
    period_start: date | None


class CostEntryCreate(_WriteModel):
    incurred_on: ProjectDate
    description: str = Field(min_length=1, max_length=MAX_NAME)
    vendor: str = Field(default="", max_length=MAX_NAME)
    category_id: UUID | None = None
    amount_micros: SignedMicros
    currency: str = Field(min_length=3, max_length=3)
    quantity: Quantity = 1
    expects_delivery: bool = False
    received_on: ProjectDate | None = None
    order_ref: str = Field(default="", max_length=MAX_REF)
    notes: str = Field(default="", max_length=MAX_NOTES)
    #: To record one period of a recurring cost, name it and the period's
    #: first day (one of its due dates). At most one entry per period: a
    #: second is a 409 ``period_already_recorded``.
    recurring_cost_id: UUID | None = None
    period_start: ProjectDate | None = None

    @field_validator("description")
    @classmethod
    def _description(cls, v: str) -> str:
        return _required_text(v, "description") or v

    @field_validator("currency")
    @classmethod
    def _cur(cls, v: str) -> str:
        return _currency(v) or v

    @model_validator(mode="after")
    def _rules(self) -> CostEntryCreate:
        problem = entry_problem(
            expects_delivery=self.expects_delivery, received_on=self.received_on
        )
        if problem:
            raise ValueError(problem)
        if (self.recurring_cost_id is None) != (self.period_start is None):
            raise ValueError(
                "recurring_cost_id and period_start are given together, or neither"
            )
        return self


class CostEntryUpdate(_WriteModel):
    """Every field optional; ``null`` clears ``category_id`` or
    ``received_on``. Which recurring period an entry records is fixed when it
    is created."""

    incurred_on: ProjectDate | None = None
    description: str | None = Field(default=None, min_length=1, max_length=MAX_NAME)
    vendor: str | None = Field(default=None, max_length=MAX_NAME)
    category_id: UUID | None = None
    amount_micros: SignedMicros | None = None
    currency: str | None = Field(default=None, min_length=3, max_length=3)
    quantity: Quantity | None = None
    expects_delivery: bool | None = None
    received_on: ProjectDate | None = None
    order_ref: str | None = Field(default=None, max_length=MAX_REF)
    notes: str | None = Field(default=None, max_length=MAX_NOTES)

    @field_validator("description")
    @classmethod
    def _description(cls, v: str | None) -> str | None:
        return _required_text(v, "description")

    @field_validator("currency")
    @classmethod
    def _cur(cls, v: str | None) -> str | None:
        return _currency(v)

    @model_validator(mode="after")
    def _something(self) -> CostEntryUpdate:
        _refuse_cleared(
            self,
            (
                "incurred_on",
                "description",
                "vendor",
                "amount_micros",
                "currency",
                "quantity",
                "expects_delivery",
                "order_ref",
                "notes",
            ),
        )
        return self


# ---------------------------------------------------------------------------
# The summary (GET /overview/costs/summary)
# ---------------------------------------------------------------------------

PeriodState = Literal["recorded", "scheduled", "awaiting_amount"]


class CurrencyTotals(BaseModel):
    """Every cost in one currency. Currencies are never added together here;
    ``CostSummary.base`` converts them, at the project's own rates. Logged
    time is not in these figures (``CostSummary.labour``)."""

    currency: str
    #: Recorded entries plus the scheduled charges of fixed recurring costs
    #: that have fallen due and have no entry. Excludes the variable periods
    #: still awaiting an amount (counted in ``awaiting_amount_count``).
    spent_to_date_micros: int
    #: The part of ``spent_to_date_micros`` that is scheduled, not recorded.
    scheduled_micros: int
    #: Spent in the calendar month of ``today``, on the same terms.
    this_month_micros: int
    #: What has been paid for items not yet received.
    awaiting_delivery_micros: int


class CategoryTotal(BaseModel):
    """All-time spend in one category and currency, on the same terms as
    :class:`CurrencyTotals` (recorded plus scheduled; a variable period still
    awaiting its amount is counted, never added).

    ``own_*`` is the category's own costs; ``rolled_*`` adds every
    subcategory below it, to any depth. Each cost counts once in its own
    category and once in each ancestor's ``rolled_*`` — so rolled figures are
    NOT additive across a parent and its children. The grand total is
    ``CurrencyTotals``; or the sum of ``own_*`` over every row. Rows exist
    for a category with anything in its own subtree; ``category_id`` is
    ``null`` for costs with no category."""

    category_id: UUID | None
    #: ``null`` for a top-level category and for the uncategorised row.
    parent_id: UUID | None
    currency: str
    own_recorded_micros: int
    own_scheduled_micros: int
    own_awaiting_amount_count: int
    rolled_recorded_micros: int
    rolled_scheduled_micros: int
    rolled_awaiting_amount_count: int


class MonthCategoryTotal(BaseModel):
    #: The first day of the calendar month.
    month: date
    category_id: UUID | None
    currency: str
    recorded_micros: int
    scheduled_micros: int


class RecurringPeriod(BaseModel):
    """One period of a recurring cost that has fallen due (``period_start``
    on or before ``today``)."""

    recurring_cost_id: UUID
    period_start: date
    state: PeriodState
    #: The entry that records it, when ``recorded``.
    entry_id: UUID | None
    #: The recorded amount, or a fixed cost's scheduled one; ``null`` while
    #: awaiting an amount.
    amount_micros: int | None
    currency: str


class LabourCost(BaseModel):
    currency: str
    amount_micros: int


class LabourTotals(BaseModel):
    """Logged time, and what it costs as the project bills labour."""

    billing: LabourBilling
    hours: Decimal
    person_days: Decimal
    #: Under day rates: what the priced time cost, per currency. Empty under
    #: any other billing — time then costs nothing by itself, which is not a
    #: labour cost of 0.
    costs: list[LabourCost]
    #: Under day rates: entries carrying no rate, whose cost is not known and
    #: is in no total.
    unpriced_entries: int


class BaseTotals(BaseModel):
    """The same money in the project's base currency, at the rates entered in
    its settings. Shown beside the per-currency totals, never instead."""

    spent_to_date_micros: int
    this_month_micros: int
    #: Logged time at day rates; ``null`` when labour is not billed that way,
    #: or none of the time has a cost in the base currency.
    labour_micros: int | None
    #: ``spent_to_date_micros`` plus ``labour_micros``.
    total_micros: int
    #: Something is left out: a currency with no rate (``missing_rates``) or
    #: time with no day rate (``labour.unpriced_entries``).
    partial: bool
    rates: list[FxApplied]


class CostSummary(BaseModel):
    today: date
    #: The project's base currency (its settings), the default for new costs.
    base_currency: str
    currencies: list[CurrencyTotals]
    labour: LabourTotals
    #: ``null`` when there is money and no rate converts any of it: an amount
    #: is never carried over at 1:1.
    base: BaseTotals | None
    #: The currencies no rate converts, whose amounts ``base`` leaves out.
    missing_rates: list[FxMissing]
    #: Spend per category (own and rolled up the tree), per currency.
    categories: list[CategoryTotal]
    months: list[MonthCategoryTotal]
    #: Newest first.
    periods: list[RecurringPeriod]
    awaiting_delivery_count: int
    awaiting_amount_count: int


# ---------------------------------------------------------------------------
# Logged time
# ---------------------------------------------------------------------------

Hours = Annotated[Decimal, numeric(5, 2, gt=0, le=MAX_HOURS_PER_DAY)]


def _person(v: str | None) -> str | None:
    """A name with its spaces collapsed, so one person typed two ways is
    still one person to the 24-hour check."""
    return None if v is None else _required_text(" ".join(v.split()), "person")


def _code(v: str | None) -> str | None:
    """A role code or task number; blank means none was given."""
    return None if v is None else (v.strip() or None)


class EffortEntryRead(_Audit):
    id: str
    work_date: date
    person: str
    #: The qontinui user who did the work; ``null`` for somebody without an
    #: account, whom ``person`` names.
    person_user_id: UUID | None
    hours: Decimal
    role_code: str | None
    phase_id: UUID | None
    task_number: str | None
    note: str
    #: The day rate copied onto this entry when it was priced (labour billed
    #: by day rate only), with the hours that made a day then. All three are
    #: ``null`` together: the entry carries no cost, which is not a cost of 0.
    rate_micros_used: int | None
    rate_currency: str | None
    hours_per_day_used: Decimal | None
    #: ``hours ÷ hours_per_day_used × rate_micros_used``, in ``rate_currency``.
    cost_micros: int | None
    #: Whether the CALLER may change or delete this entry: their own, or
    #: anybody's for an editor. The API enforces the same answer.
    editable: bool


class EffortEntryCreate(_WriteModel):
    work_date: ProjectDate
    hours: Hours
    #: Who did the work. Left out with ``person_user_id``, it is the caller.
    person: str | None = Field(default=None, min_length=1, max_length=MAX_NAME)
    #: Only somebody who may edit the project may name another user.
    person_user_id: UUID | None = None
    #: The estimate role the time was worked as, e.g. ``BE``. Required when
    #: labour is billed by day rate, where it prices the entry.
    role_code: str | None = Field(default=None, max_length=50)
    phase_id: UUID | None = None
    task_number: str | None = Field(default=None, max_length=50)
    note: str = Field(default="", max_length=MAX_NOTES)

    _v_person = field_validator("person")(_person)
    _v_codes = field_validator("role_code", "task_number")(_code)


class EffortEntryUpdate(_WriteModel):
    """A field left out is unchanged; ``null`` clears a nullable one."""

    work_date: ProjectDate | None = None
    hours: Hours | None = None
    person: str | None = Field(default=None, min_length=1, max_length=MAX_NAME)
    person_user_id: UUID | None = None
    role_code: str | None = Field(default=None, max_length=50)
    phase_id: UUID | None = None
    task_number: str | None = Field(default=None, max_length=50)
    note: str | None = Field(default=None, max_length=MAX_NOTES)

    _v_person = field_validator("person")(_person)
    _v_codes = field_validator("role_code", "task_number")(_code)

    @model_validator(mode="after")
    def _something(self) -> EffortEntryUpdate:
        _refuse_cleared(self, ("work_date", "hours", "person", "note"))
        return self


# ---------------------------------------------------------------------------
# The ledger (GET /overview/costs/ledger)
# ---------------------------------------------------------------------------

LedgerKind = Literal["cost", "recurring", "effort"]


class LedgerRow(BaseModel):
    #: ``cost`` — a recorded cost entry (a recorded recurring period is one);
    #: ``recurring`` — a period that has fallen due with no entry;
    #: ``effort`` — logged time.
    kind: LedgerKind
    #: The record behind the row: a cost entry's, recurring cost's or effort
    #: entry's id.
    id: UUID
    date: date
    description: str
    vendor: str
    category_id: UUID | None
    #: ``null`` when it is not known (a variable period awaiting its amount)
    #: or the row costs nothing by itself (time, unless labour is billed by
    #: day rate).
    amount_micros: int | None
    currency: str | None
    #: The amount in the base currency; ``null`` when no rate converts it.
    base_micros: int | None
    phase_id: UUID | None
    person: str | None
    hours: Decimal | None
    role_code: str | None
    #: Time under day rates that carries no rate, so its cost is not known.
    unpriced: bool


class LedgerPage(BaseModel):
    base_currency: str
    labour_billing: LabourBilling
    #: Newest first.
    rows: list[LedgerRow]
    #: How many rows match in all.
    total_rows: int
    offset: int
    limit: int
    #: The rates that converted the rows above, and the currencies none did.
    rates: list[FxApplied]
    missing_rates: list[FxMissing]


# ---------------------------------------------------------------------------
# Estimate vs actual (GET /overview/costs/estimate-comparison)
# ---------------------------------------------------------------------------

#: Why a row has no money difference.
NoCostReason = Literal[
    "labour_not_billed",
    "labour_fixed_fee",
    "estimate_not_priced",
    "time_not_priced",
    "mixed_currencies",
]


class ComparisonFigures(BaseModel):
    """Planned against logged. Time worked in a client-side role is left out
    of both (``client_side_hours`` counts it)."""

    planned_person_days: Decimal
    logged_hours: Decimal
    logged_person_days: Decimal
    #: Logged minus planned.
    difference_person_days: Decimal
    #: The labour fee at the estimate's primary price tier, in ``currency``;
    #: ``null`` when some of the planned work has no day rate.
    planned_fee_micros: int | None
    #: What the logged time cost at its own day rates, in ``currency``;
    #: ``null`` when labour is not billed by day rate, or some of it has no
    #: rate or another currency.
    logged_cost_micros: int | None
    #: Logged minus planned, only when both are known in full.
    difference_micros: int | None
    no_cost_reason: NoCostReason | None


class ComparisonPhase(ComparisonFigures):
    phase_id: UUID
    code: str
    name: str


class ComparisonUnplanned(BaseModel):
    """Logged time with no planned figure to set it against."""

    logged_hours: Decimal
    logged_person_days: Decimal
    logged_cost_micros: int | None


class EstimateComparison(BaseModel):
    #: The baseline estimate; ``null`` when none is marked, and then there is
    #: nothing to compare with and every list is empty.
    estimate_id: UUID | None
    estimate_name: str | None
    labour_billing: LabourBilling
    #: The estimate's labour currency; ``null`` when it has no single one.
    currency: str | None
    phases: list[ComparisonPhase]
    #: Time naming no phase.
    no_phase: ComparisonUnplanned
    #: Time naming a phase of an estimate that is not the baseline.
    other_estimates: ComparisonUnplanned
    #: The phases above plus both rows of unplanned time.
    total: ComparisonFigures | None
    client_side_hours: Decimal
