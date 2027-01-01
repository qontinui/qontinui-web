"""The Costs page's reads over money and time together: the ledger and the
estimate comparison (plan ``2026-09-20-overview-authoring-layer`` Phase 5).

``GET /costs/ledger`` lists every recorded cost, every recurring period that
has fallen due with no entry, and every logged hour, newest first. Its money
adds up to ``GET /costs/summary``'s: a recorded period appears once, as its
entry. ``format=csv`` is the same rows as a spreadsheet, with amounts as exact
decimals and text cells a spreadsheet will not run as a formula.

Both are readable by anyone on the team and write nothing.
"""

from __future__ import annotations

import csv
import io
from collections.abc import Sequence
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_async_db
from app.crud import overview_settings
from app.models.overview import (
    CostCategory,
    CostEntry,
    EffortEntry,
    Estimate,
    OverviewSettings,
    Phase,
    RecurringCost,
)
from app.overview.estimates import load_estimate_graph
from app.overview.permissions import OverviewAccess, get_overview_access
from app.schemas.overview_costs import (
    EstimateComparison,
    LedgerKind,
    LedgerPage,
    LedgerRow,
)
from app.services.overview_cost_comparison import client_side_codes, compare
from app.services.overview_costs import due_dates
from app.services.overview_fx import FxBook
from app.services.overview_labour import effort_cost

router = APIRouter()

DEFAULT_PAGE = 200
MAX_PAGE = 1_000
#: The most rows one CSV carries; a longer ledger says it was cut in
#: :data:`TRUNCATED_HEADER`.
MAX_EXPORT_ROWS = 50_000
MAX_OFFSET = 50_000
TRUNCATED_HEADER = "X-Ledger-Truncated"

ALL_KINDS: tuple[LedgerKind, ...] = ("cost", "recurring", "effort")

#: A filter on an optional reference: one record's id, or the rows with none.
RefFilter = UUID | Literal["none"] | None


def _now() -> datetime:
    return datetime.now(UTC)


async def project_settings(db: AsyncSession, tenant_id: UUID) -> OverviewSettings:
    row = await overview_settings.get_settings(db, tenant_id=tenant_id)
    return row or overview_settings.default_settings_row(tenant_id)


async def baseline_estimate(db: AsyncSession, tenant_id: UUID) -> Estimate | None:
    """The project's baseline with its whole graph, or ``None``."""
    found = (
        await db.execute(
            select(Estimate.id).where(
                Estimate.tenant_id == tenant_id, Estimate.is_baseline.is_(True)
            )
        )
    ).scalar_one_or_none()
    if found is None:
        return None
    return await load_estimate_graph(db, tenant_id=tenant_id, estimate_id=found)


async def baseline_client_side_codes(
    db: AsyncSession, tenant_id: UUID
) -> frozenset[str]:
    """The role codes the baseline marks as the client's own people."""
    return client_side_codes(await baseline_estimate(db, tenant_id))


def _ref_filter(value: str | None, name: str) -> RefFilter:
    if value is None:
        return None
    if value == "none":
        return "none"
    try:
        return UUID(value)
    except ValueError as exc:
        raise HTTPException(
            status_code=422,
            detail={"error": "bad_filter", "message": f"{name} is an id or 'none'."},
        ) from exc


def _matches(column: Any, wanted: RefFilter) -> list[Any]:
    if wanted is None:
        return []
    return [column.is_(None) if wanted == "none" else column == wanted]


def _money_row(
    kind: LedgerKind,
    record: CostEntry | RecurringCost,
    *,
    day: date,
    description: str,
    amount_micros: int | None,
) -> LedgerRow:
    return LedgerRow(
        kind=kind,
        id=record.id,
        date=day,
        description=description,
        vendor=record.vendor,
        category_id=record.category_id,
        amount_micros=amount_micros,
        currency=record.currency,
        base_micros=None,
        phase_id=None,
        person=None,
        hours=None,
        role_code=None,
        unpriced=False,
    )


def _effort_row(
    e: EffortEntry, *, billed: bool, client_side: frozenset[str]
) -> LedgerRow:
    cost = effort_cost(e) if billed else None
    return LedgerRow(
        kind="effort",
        id=e.id,
        date=e.work_date,
        description=e.note,
        vendor="",
        category_id=None,
        amount_micros=cost[0] if cost else None,
        currency=cost[1] if cost else None,
        base_micros=None,
        phase_id=e.phase_id,
        person=e.person,
        hours=Decimal(e.hours),
        role_code=e.role_code,
        unpriced=billed and cost is None and e.role_code not in client_side,
    )


async def _newest(
    db: AsyncSession, model: Any, where: list[Any], day: Any, depth: int
) -> tuple[Sequence[Any], int]:
    """The newest ``depth`` rows of one table in the ledger's order, and how
    many match in all."""
    total = (
        await db.execute(select(func.count()).select_from(model).where(*where))
    ).scalar_one()
    rows = (
        await db.execute(
            select(model)
            .where(*where)
            .order_by(day.desc(), model.id.desc())
            .limit(depth)
        )
    ).scalars()
    return rows.all(), int(total)


async def ledger_page(
    db: AsyncSession,
    tenant_id: UUID,
    *,
    kinds: Sequence[LedgerKind],
    start: date | None,
    end: date | None,
    category: RefFilter,
    phase: RefFilter,
    limit: int,
    offset: int,
) -> LedgerPage:
    """One page of the ledger. Each table is ordered and limited in SQL, so a
    read builds at most ``offset + limit`` rows of each; the derived recurring
    periods are bounded by their own schedules."""
    settings = await project_settings(db, tenant_id)
    billed = settings.labour_billing == "day_rates"
    depth = offset + limit
    rows: list[LedgerRow] = []
    total = 0

    def between(day: Any) -> list[Any]:
        return [
            *([day >= start] if start is not None else []),
            *([day <= end] if end is not None else []),
        ]

    # A cost names no phase and logged time no category, so asking for one
    # phase leaves costs out, and asking for one category leaves time out.
    if "cost" in kinds and phase in (None, "none"):
        found, count = await _newest(
            db,
            CostEntry,
            [
                CostEntry.tenant_id == tenant_id,
                *between(CostEntry.incurred_on),
                *_matches(CostEntry.category_id, category),
            ],
            CostEntry.incurred_on,
            depth,
        )
        rows += [
            _money_row(
                "cost",
                e,
                day=e.incurred_on,
                description=e.description,
                amount_micros=e.amount_micros,
            )
            for e in found
        ]
        total += count

    if "recurring" in kinds and phase in (None, "none"):
        recorded = set(
            (
                await db.execute(
                    select(CostEntry.recurring_cost_id, CostEntry.period_start).where(
                        CostEntry.tenant_id == tenant_id,
                        CostEntry.recurring_cost_id.is_not(None),
                    )
                )
            )
            .tuples()
            .all()
        )
        today = _now().date()
        until = today if end is None else min(end, today)
        costs = (
            await db.execute(
                select(RecurringCost).where(
                    RecurringCost.tenant_id == tenant_id,
                    *_matches(RecurringCost.category_id, category),
                )
            )
        ).scalars()
        periods = [
            _money_row(
                "recurring",
                cost,
                day=due,
                description=cost.name,
                # A variable cost's own amount is only a guide: what the
                # period cost is not known until it is recorded.
                amount_micros=(
                    cost.amount_micros if cost.amount_kind == "fixed" else None
                ),
            )
            for cost in costs
            for due in due_dates(cost.start_date, cost.end_date, cost.cadence, until)
            if (start is None or due >= start) and (cost.id, due) not in recorded
        ]
        rows += periods
        total += len(periods)

    if "effort" in kinds and category in (None, "none"):
        entries, count = await _newest(
            db,
            EffortEntry,
            [
                EffortEntry.tenant_id == tenant_id,
                *between(EffortEntry.work_date),
                *_matches(EffortEntry.phase_id, phase),
            ],
            EffortEntry.work_date,
            depth,
        )
        client_side = (
            await baseline_client_side_codes(db, tenant_id)
            if billed and entries
            else frozenset()
        )
        rows += [
            _effort_row(e, billed=billed, client_side=client_side) for e in entries
        ]
        total += count

    rows.sort(key=lambda r: (r.date, r.kind, str(r.id)), reverse=True)
    served = rows[offset:depth]
    # Converted only once the page is known, so the rates it names are exactly
    # the ones its own rows used.
    fx = FxBook.for_settings(settings.base_currency, settings.fx_rates)
    for row in served:
        if row.amount_micros is not None and row.currency is not None:
            row.base_micros = fx.to_base(row.amount_micros, row.currency)
    return LedgerPage(
        base_currency=settings.base_currency,
        labour_billing=settings.labour_billing,  # type: ignore[arg-type]
        rows=served,
        total_rows=total,
        offset=offset,
        limit=limit,
        rates=fx.applied(),
        missing_rates=fx.missing(),
    )


# ---------------------------------------------------------------------------
# CSV
# ---------------------------------------------------------------------------

CSV_COLUMNS: tuple[str, ...] = (
    "date",
    "kind",
    "description",
    "vendor",
    "category",
    "amount",
    "currency",
    "base_amount",
    "base_currency",
    "phase",
    "person",
    "hours",
    "role",
    "id",
)

_FORMULA_START = ("=", "+", "-", "@", "\t", "\r", "\n")


def _text(value: str | None) -> str:
    """A text cell a spreadsheet will not run as a formula."""
    if not value:
        return ""
    return "'" + value if value.lstrip(" ").startswith(_FORMULA_START) else value


def _money(micros: int | None) -> str:
    """Micros as an exact decimal (``-12.50``, ``0.000001``), never by way of
    a float. Blank when the amount is not known."""
    if micros is None:
        return ""
    sign, size = ("-" if micros < 0 else ""), abs(micros)
    fraction = f"{size % 1_000_000:06d}".rstrip("0").ljust(2, "0")
    return f"{sign}{size // 1_000_000}.{fraction}"


def to_csv(
    page: LedgerPage, *, categories: dict[UUID, str], phases: dict[UUID, str]
) -> str:
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\r\n")
    writer.writerow(CSV_COLUMNS)
    for r in page.rows:
        writer.writerow(
            [
                r.date.isoformat(),
                r.kind,
                _text(r.description),
                _text(r.vendor),
                _text(categories.get(r.category_id) if r.category_id else None),
                _money(r.amount_micros),
                r.currency or "",
                _money(r.base_micros),
                page.base_currency if r.base_micros is not None else "",
                _text(phases.get(r.phase_id) if r.phase_id else None),
                _text(r.person),
                f"{r.hours:f}" if r.hours is not None else "",
                _text(r.role_code),
                str(r.id),
            ]
        )
    return out.getvalue()


@router.get(
    "/costs/ledger",
    response_model=LedgerPage,
    responses={200: {"content": {"text/csv": {"schema": {"type": "string"}}}}},
)
async def read_ledger(
    start: Annotated[date | None, Query(alias="from")] = None,
    end: Annotated[date | None, Query(alias="to")] = None,
    kind: Annotated[list[LedgerKind] | None, Query()] = None,
    category_id: str | None = None,
    phase_id: str | None = None,
    limit: Annotated[int, Query(ge=1, le=MAX_PAGE)] = DEFAULT_PAGE,
    offset: Annotated[int, Query(ge=0, le=MAX_OFFSET)] = 0,
    format: Literal["json", "csv"] = "json",
    access: OverviewAccess = Depends(get_overview_access),
    db: AsyncSession = Depends(get_async_db),
) -> Any:
    """Every cost and every logged hour, newest first. ``kind`` repeats;
    ``category_id`` and ``phase_id`` take an id or ``none``. ``format=csv``
    ignores ``limit`` and ``offset`` and returns every matching row, up to
    50 000, with ``X-Ledger-Truncated: true`` when there were more. Readable
    by anyone on the team."""
    as_csv = format == "csv"
    page = await ledger_page(
        db,
        access.tenant_id,
        kinds=tuple(kind) if kind else ALL_KINDS,
        start=start,
        end=end,
        category=_ref_filter(category_id, "category_id"),
        phase=_ref_filter(phase_id, "phase_id"),
        limit=MAX_EXPORT_ROWS if as_csv else limit,
        offset=0 if as_csv else offset,
    )
    if not as_csv:
        return page
    categories = dict(
        (
            await db.execute(
                select(CostCategory.id, CostCategory.name).where(
                    CostCategory.tenant_id == access.tenant_id
                )
            )
        )
        .tuples()
        .all()
    )
    phases = {
        pid: f"{code} {name}"
        for pid, code, name in (
            await db.execute(
                select(Phase.id, Phase.code, Phase.name).where(
                    Phase.tenant_id == access.tenant_id
                )
            )
        ).tuples()
    }
    return Response(
        # The mark that makes a spreadsheet read the file as UTF-8.
        content="\ufeff" + to_csv(page, categories=categories, phases=phases),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="costs-ledger.csv"',
            TRUNCATED_HEADER: str(page.total_rows > len(page.rows)).lower(),
        },
    )


@router.get("/costs/estimate-comparison", response_model=EstimateComparison)
async def read_estimate_comparison(
    access: OverviewAccess = Depends(get_overview_access),
    db: AsyncSession = Depends(get_async_db),
) -> EstimateComparison:
    """The baseline estimate's labour, phase by phase, beside the time logged
    against it. Money is compared only where both sides are known in full.
    Readable by anyone on the team."""
    settings = await project_settings(db, access.tenant_id)
    entries = (
        await db.execute(
            select(EffortEntry).where(EffortEntry.tenant_id == access.tenant_id)
        )
    ).scalars()
    return EstimateComparison.model_validate(
        compare(
            await baseline_estimate(db, access.tenant_id),
            entries.all(),
            settings,
        )
    )


__all__ = [
    "baseline_client_side_codes",
    "ledger_page",
    "project_settings",
    "router",
    "to_csv",
]
