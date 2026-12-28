"""Value types more than one ``plan_library`` module uses. Imports no sibling."""

from dataclasses import dataclass
from datetime import datetime

from app.crud import work_artifact as crud
from app.schemas.plan_library import (
    ReconciliationLiveSession,
    ReconciliationStatusClass,
)


@dataclass(frozen=True, slots=True)
class _ReconcileUnitExtras:
    """Axis-A annotations read off ONE coord list row, beside its projection.

    Kept out of :class:`~app.crud.work_artifact.CandidateWorkUnit` because only
    reconciliation reads them, and that type is the CRUD layer's shape for
    both candidate arms. Every field is coord's, forwarded; ``None`` is
    UNKNOWN throughout (see :class:`~app.schemas.plan_library.ReconciliationAxisA`).
    """

    status_class: ReconciliationStatusClass | None = None
    vet_state: str | None = None
    vet_checked_at: datetime | None = None
    live_sessions: list[ReconciliationLiveSession] | None = None


@dataclass(frozen=True, slots=True)
class _ReconcileUnits:
    """Axis A's population plus the per-slug annotations and the custody echo."""

    units: list[crud.CandidateWorkUnit]
    extras: dict[str, _ReconcileUnitExtras]
    #: ``None`` when custody was not requested; otherwise whether coord echoed
    #: ``resolve_session_names: true`` on every page read.
    custody_resolved: bool | None
    #: Whether the walk stopped at :data:`~app.services.plan_library.coord_probe._COORD_UNIT_MAX_PAGES` with coord
    #: still serving full pages — the population is then a LOWER BOUND.
    truncated: bool = False
    #: Wall-clock ms of each page of the walk that built this population.
    page_ms: tuple[float, ...] = ()


@dataclass(frozen=True, slots=True)
class _ReconcileDelivery:
    """Coord's answer about ONE stem, projected onto axis C.

    Built ONLY by :meth:`~app.services.plan_library.coord_probe._CoordProbe.delivery_for`. Every field is coord's own
    — nothing here is derived on this side (D4).

    ``readable`` is the honesty flag: ``False`` means this read could not
    establish the verdict at all, and the row's axis C is then UNKNOWN with
    ``unreadable_reason`` naming why. ``unit_present`` distinguishes "coord
    answered 404 for this slug" (an observation) from "we could not ask".
    """

    unit_present: bool = False
    unit_status: str | None = None
    readable: bool = True
    shipped: bool | None = None
    evidence_complete: bool | None = None
    evidence_gaps: tuple[str, ...] = ()
    citation_count: int | None = None
    unreadable_reason: str | None = None
