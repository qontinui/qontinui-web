"""The read-side verdict over per-device plan-scan-source readings.

Plan ``2026-09-11-the-plan-corpus-scan-root-does-not-report-its-own-drift``,
Revised Phase 2. The runner measures how far the directory its body sync scans
is from its default branch and reports it (``POST /plan-library/scan-roots``);
this module turns the stored rows into what a corpus READER may claim.

Two readers, one function. ``GET /plan-library/scan-roots`` and the
``corpus_health.scan_roots`` block on every ``GET /plan-library`` page and on
``/candidates`` both render through :func:`scan_roots_health`, so the three
renderings apply the same rules to the same rows — the same pattern as the
capture census, which ``/capture-health`` and the list page share. They can
still differ by WHEN each is read (ages, and a verdict that flips at the
freshness boundary between two reads), and in that the corpus block degrades a
failed read to ``read_failed`` where the route surfaces the error.

Why this lives in a service and not in the scan-roots endpoint module: that
module imports ``plan_library._resolve_org_id``, so ``plan_library`` importing
the verdict back from it would be a cycle.

Invariants (the route docstring in ``plan_library_scan_roots.py`` restates the
first three from the reader's side, numbered there 3, 3a and 3c):

1. **Silence is UNKNOWN, never "current".** No rows reads top-level
   ``state: "unknown"``; a row this server has not heard from within
   :data:`FRESH_WITHIN_SECS` reads ``state: "unknown"`` with an
   ``observation_stale:`` detail.
2. **A 0-behind floor is UNKNOWN, never "in step"** — for a row,
   and for a roll-up whose fewest commits behind is a floor of 0: "at least 0
   behind" establishes no distance, so the roll-up reads ``unknown`` with a
   null minimum rather than "measured, 0 behind". Its detail names the cause:
   ``ref_stale:`` when every comparable device counted against one ref that is
   stale or of unknown age, ``refs_not_shared:`` when they counted against
   different or unidentified refs (then the minimum is a floor whatever each
   ref's age, and incomparability is what the roll-up can name).
3. **A contradicted reading is UNKNOWN.** Precedence: ``refused`` >
   ``observation_stale`` > ``reading_superseded`` > ``ref_stale``.
3a. **A refused device is ALIVE, not silent** (Phase 1 of
   ``2026-09-11-scan-root-readings-hide-refused-contact-and-never-prune``). A
   device whose latest contact within :data:`FRESH_WITHIN_SECS` was a refused
   report, with no fresh reading standing, reads ``state: "unknown"`` with a
   ``refused:`` detail naming the reason, the attempt's age and the count —
   including a device refused on its first-ever report, which has no reading
   row and is rendered from its refusal alone. A FRESH reading keeps its own
   verdict, and a refusal older than the window falls back to
   ``observation_stale`` with a detail naming it.
3b. **A device silent for 30 days is RETIRED, never deleted** (Phase 2 of the
   same plan). Its liveness clock is ``max(received_at, last_refused_at)`` — a
   device refused on every report for a month is alive — and past
   :data:`RETIRE_AFTER_SECS` it is left out of the rows, the roll-up and the
   coverage alike, counted in ``retired_count`` so the exclusion is never
   silent. The filter lives HERE, the one renderer, so every surface excludes
   the same devices.
4. **The roll-up is taken over what a reading still establishes about now.**
   Its COMPARISON SET is every reading that is fresh (heard from within the
   window), applied (not contradicted by a later, declined report) and carries
   a count — a ``measured`` verdict, or a 0-behind floor the verdict marks
   ``ref_stale``. ``ref_stale`` exists so a floor of 0 never reads "in step"
   ON ITS OWN; beside other counts against the same commit it is exactly as
   comparable as they are, and leaving it out would name the wrong device
   least behind. A silent or contradicted feeder's number says nothing about
   now and stays out. Devices outside the set (``unmeasured_device_ids``) may
   be less behind than anything the roll-up states, so every roll-up claim is
   scoped to the comparison set.
5. **``min_behind`` is a lower bound, and "exact" means exact against a fresh
   ref — never against the live tip.** A device's ``behind`` counts commits on
   ITS remote-tracking ref, and the default branch only moves forward, so its
   distance to the live tip is at least what it reported. ``min_behind_is_floor``
   is ``False`` only when every comparable device counted against one
   ``ref_sha`` and at least one of them had fetched it within the runner's
   freshness window at the time of its reading — the runner's own definition
   of an exact count (``SCAN_REF_FRESH_WITHIN``, six hours), judged at the
   reading, which may itself be up to :data:`FRESH_WITHIN_SECS` old. This
   server never knows the live tip, and two refs fetched within the window can
   differ.
6. **A device is named least-behind or lagging only when the readings ORDER
   it.** Counts against different refs do not: exactly 3 behind a
   five-hour-old ref can be 13 behind the ref another device is exactly 5
   behind. On one shared ref they do when that ref is fresh by the rule above,
   or when it is stale and every comparable device reports ``ahead == 0`` —
   the commits added since are then missing from every device alike. A device
   carrying commits of its own (``ahead > 0``) against a stale ref may already
   hold some of what was merged since, so it can be ahead of a device that
   reports fewer behind. On a fresh ref the same can happen against the live
   tip, bounded by what merged within the window; the order is exact AS OF
   that ref, which is what "exact" means here (invoked by invariant 5). Anything
   unordered is ``lag_unknown_device_ids``; the
   four id lists partition the feeders. On an active repository devices fetch
   at different moments and report different refs, so placement is often
   empty — an empty ``lagging_device_ids`` means NOT ESTABLISHED, never "none
   lagging".
7. **A failed read is UNKNOWN, never "no drift".** The block rides on reads
   whose purpose is the corpus, not the drift report, so a scan-root read
   failure there is served as :func:`scan_roots_read_failed` rather than
   failing the page — and never as an empty, agreeable list.
8. **Coverage is a SET DIFFERENCE and emits no ratio** (Phase 3 of
   ``2026-09-15-captured-vs-authored-coverage-is-a-set-difference``). A
   percentage is one number over two denominators that answer different
   questions — what EXISTS at the ref, and what the body sync could POSSIBLY
   have seen in the tree it scans — and dividing counts taken off a single ref
   produced an impossible 101.8% for a real corpus, because rows written under
   another ``source_repo`` landed in the numerator. So this module emits the
   stems' differences, names those rows as ``out_of_scope_artifact_count``, and
   attributes the gap a lagging checkout explains
   (``authored_not_captured_but_invisible``). No ratio field exists anywhere in
   the response; a presentation layer may compute one only beside both
   denominators. A key with no usable census reads ``unknown`` with a detail —
   never a zero, never an omitted key — and coverage is computed on the
   dedicated route ONLY, never on the ``corpus_health`` rendering (D2), which
   states that in ``coverage_detail`` rather than serving a silent empty list.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import datetime, timedelta
from typing import Any, Protocol
from uuid import UUID

from app.crud.work_artifact import CapturedPlanCorpus
from app.models.plan_scan_root import PlanScanRootObservation, PlanScanRootRefusal
from app.schemas.plan_library import StatusCurrency
from app.schemas.plan_library_scan_roots import (
    COVERAGE_MISSING_SAMPLE_MAX,
    PlanCensusSide,
    PlanCoverage,
    ScanRootListResponse,
    ScanRootRow,
    ScanRootSourceRollup,
)

#: A device not heard from for longer than this (by ``received_at``, this
#: server's clock) is rendered ``unknown``: three 15-minute runner
#: heartbeats. The runner re-posts an unchanged reading at least every 15 min,
#: so one missed heartbeat is jitter and three is a feeder that went quiet.
FRESH_WITHIN_SECS = 2700

#: A device this server has heard NOTHING from — no reading, no refused report
#: — for longer than this is RETIRED (invariant 3b): left out of every
#: rendering by default, and counted. 30 days is long past any freshness
#: question and past an ordinary offline stretch (a laptop left over a
#: holiday); a wrong guess costs nothing, because the device's next report
#: brings it straight back.
RETIRE_AFTER_SECS = 30 * 86_400

#: Top-level ``detail`` for an organization no device has reported for.
NO_OBSERVATION_DETAIL = (
    "no_observation: no device has reported a plan-scan-source reading for "
    "this organization, so whether the corpus's feeders are current is not "
    "established. An empty list is not 'every feeder is current' — a runner "
    "whose build predates the report, or whose body sync is off, sends none."
)

#: ``detail`` for a fresh ``measured`` floor reading 0 behind and 0 ahead.
REF_STALE_ZERO_FLOOR_DETAIL = (
    "ref_stale: 0/0 counts against a ref that is stale or of unknown age are "
    "a lower bound, not agreement"
)


def ref_stale_zero_behind_detail(ahead: int) -> str:
    """``detail`` for a fresh ``measured`` floor reading 0 behind, N > 0 ahead."""
    return (
        "ref_stale: 0 behind against a ref that is stale or of unknown age is a "
        f"lower bound, not agreement (ahead {ahead} is also as of that ref)"
    )


#: A roll-up's ``detail`` when its fewest commits behind is a floor of 0 and
#: every comparable device counted against ONE ref that is stale or of unknown
#: age — the only zero floor the ref's age alone explains.
ZERO_FLOOR_MINIMUM_DETAIL = (
    "ref_stale: the fewest commits behind among the comparable readings is a "
    "floor of 0 — at least 0 behind establishes no distance, so how far behind "
    "the least-behind feeder is is not established (the device lists still "
    "carry whatever order the readings establish)"
)

#: A roll-up's ``detail`` when its fewest commits behind is 0 but the
#: comparable devices counted against DIFFERENT (or unidentified) refs. The
#: minimum is a floor there whatever each ref's age: two devices can each be
#: exact against a ref fetched a minute ago, and counts against different refs
#: still do not compare. Some device's own ref may ALSO be stale, which its row's
#: detail says; what the roll-up can name is the incomparability, and
#: ``ref_stale:`` would send an operator to re-fetch boxes that may be current.
REFS_NOT_SHARED_ZERO_MINIMUM_DETAIL = (
    "refs_not_shared: the fewest commits behind among the comparable readings "
    "is 0, but no single named ref is confirmed to be shared by all of them "
    "(the readings name different refs, or at least one names none), so the "
    "roll-up does not treat that 0 as exact, whatever each ref's age — it "
    "states no least-behind distance and names no device least behind or "
    "lagging (each row states its own count, and its counts_are_floors whether "
    "that count is a floor even as of its own ref)"
)


def no_comparable_reading_detail(device_count: int) -> str:
    """A roll-up's ``detail`` when none of its devices has a comparable reading."""
    return (
        f"no_comparable_reading: none of the {device_count} device(s) reporting "
        "this scan source has a fresh, applied reading that carries a count "
        "(each row's state and detail say why), so how far behind the corpus's "
        "least-behind feeder is is not established — not 0"
    )


#: ``coverage_detail`` where the coverage block is not computed at all — the
#: ``corpus_health.scan_roots`` rendering. Design decision D2 of
#: ``2026-09-15-captured-vs-authored-coverage-is-a-set-difference``: that block
#: rides EVERY ``GET /plan-library`` page, so the anti-join is charged to the
#: one route whose whole answer the readings are. The empty list is a surface
#: property, not a corpus reading.
COVERAGE_NOT_COMPUTED_DETAIL = (
    "not_computed_here: this rendering of the scan-root readings does not "
    "compute plan coverage — it rides every plan-library list page and "
    "'/candidates', and an anti-join over every authored stem would be charged "
    "to each of them. Read GET /plan-library/scan-roots for the coverage set "
    "difference. The empty list is not 'nothing is missing'."
)

#: ``coverage_detail`` when the CALLER of ``GET /plan-library/scan-roots``
#: itself opted out with ``?coverage=false``. Distinct from
#: :data:`COVERAGE_NOT_COMPUTED_DETAIL`, whose text names this very route as
#: where to read coverage instead — reusing it here, on this route, under an
#: explicit opt-out would be self-referential and wrong. The follow-up to
#: ``2026-09-15-captured-vs-authored-coverage-is-a-set-difference`` that added
#: the parameter: ``useScanRoots`` does not render a single coverage field, so
#: mounting the console page paid the census-load and the corpus anti-join
#: TWICE per mount before this existed.
COVERAGE_NOT_REQUESTED_DETAIL = (
    "not_requested: this read passed coverage=false, which skips the stem "
    "census load and the corpus anti-join for a caller that only needs the "
    "per-device readings and roll-up. Pass coverage=true (the default) or "
    "omit the parameter to get the coverage set difference. The empty list "
    "is not 'nothing is missing'."
)

#: ``coverage_detail`` when the readings could not be read at all.
COVERAGE_READ_FAILED_DETAIL = (
    "read_failed: the readings the coverage set difference is taken from could "
    "not be read, so how much of what exists the corpus holds is not "
    "established. The empty list is not 'nothing is missing'."
)

#: ``coverage_detail`` when no device has reported at all. The authored side
#: comes from a device's enumeration, so with no device there is no
#: denominator — which is UNKNOWN, not full coverage and not an empty corpus.
COVERAGE_NO_OBSERVATION_DETAIL = (
    "no_observation: no device has reported a plan-scan-source reading for "
    "this organization, so nothing enumerated the stems that EXIST and the "
    "corpus's rows have nothing to be differenced against. The empty list is "
    "not 'nothing is missing'."
)

#: ``coverage_detail`` when devices HAVE reported but every one is retired, on
#: a read that asked for retired rows (so rows are served) — coverage is taken
#: over feeders that could matter now, and there are none.
COVERAGE_ALL_RETIRED_DETAIL = (
    "all_retired: every device reporting for this organization is retired "
    "(silent for longer than the retirement window), and a retired device's "
    "census never decides coverage, so how much of what exists the corpus "
    "holds is not established. The empty list is not 'nothing is missing'."
)

#: ``coverage_detail`` when devices are live but NONE has a stored reading —
#: every report each of them sent was refused — so no census exists to take a
#: set difference against.
COVERAGE_NO_LIVE_READING_DETAIL = (
    "no_reading: no live device reporting for this organization has a stored "
    "reading — every report they sent was refused (each row's detail names "
    "its last refusal) — so nothing enumerated the stems that exist and how "
    "much of it the corpus holds is not established. The empty list is not "
    "'nothing is missing'."
)

#: A coverage entry's ``detail`` for the ``null`` ``source_repo`` group. A
#: corpus row with no ``source_repo`` is out of scope for every named key by
#: definition (it is counted in each key's ``out_of_scope_artifact_count``), so
#: there is nothing a null key's census could be differenced against.
SOURCE_REPO_UNNAMED_DETAIL = (
    "source_repo_unnamed: these readings name no scan source, so their stems "
    "cannot be joined to the corpus rows they would be compared with — a row "
    "with no 'source_repo' is out of scope for every key. How much of what "
    "exists the corpus holds is not established for them, which is not 0 and "
    "not 100%."
)


def no_census_detail(device_count: int) -> str:
    """A coverage entry's ``detail`` when no device here carried a usable census.

    Deliberately in the shape of :func:`no_comparable_reading_detail`: the same
    sentence an operator already knows how to read, ending in the same refusal
    to let an absence render as a zero.
    """
    return (
        f"no_census: none of the {device_count} device(s) reporting this scan "
        "source has a fresh, applied reading carrying BOTH stem listings with "
        "their stems (a build predating the census, an idle or failed scan "
        "cycle, or a withheld set whose digest no longer matches all send "
        "none), so how much of what exists the corpus holds is not "
        "established — not 0 and not 100%"
    )


def census_truncated_detail(sources: Sequence[str]) -> str:
    """A coverage entry's ``detail`` when a chosen census holds only a prefix.

    A truncated census is a floor in the sense ``counts_are_floors`` already
    means — membership proves existence, absence proves nothing — so no second
    word is minted for it. What it costs here is the DIFFERENCE, not just the
    count: stems beyond the prefix would read as captured-but-not-authored,
    which is precisely the shape that produced the impossible 101.8%.

    Two causes, one verdict, and the sentence names both because the entry
    cannot tell them apart and neither is establishable: the device said it
    truncated, or its ``count`` disagrees with the stems the server actually
    holds for it (:func:`_census_side`) — the withheld-set arm, where the
    write door validated the digest and not the count.
    """
    return (
        f"census_truncated: the chosen device's {', '.join(sources)} stem "
        "listing holds only a sorted PREFIX of what it counted — it said so, "
        "or its count disagrees with the stems this server holds — so absence "
        "from it proves nothing and a set difference taken over it would count "
        "stems beyond the prefix as captured-but-not-authored. How much of "
        "what exists the corpus holds is not established — not 0 and not 100%"
    )


def all_retired_detail(retired_count: int) -> str:
    """Top-level ``detail`` when every device that ever reported is retired.

    Distinct from :data:`NO_OBSERVATION_DETAIL` on purpose: that one says no
    device ever reported, which would be false here — N did, and then went
    silent for longer than the retirement window.
    """
    return (
        f"all_retired: every one of the {retired_count} device(s) that reported "
        "a plan-scan-source reading for this organization has been silent — no "
        f"reading and no refused report — for more than {RETIRE_AFTER_SECS} s, "
        "so they are left out and whether the corpus's feeders are current is "
        "not established. Read GET /plan-library/scan-roots?include_retired=true "
        "to see them; a retired device's next report brings it back."
    )


#: The prefix :func:`scan_roots_read_failed` stamps on its detail — and the
#: ONLY thing that separates a block whose readings could not be read from one
#: whose readings were read and are absent (``no_observation:``). Both have
#: ``state: "unknown"`` and no rows; :func:`status_currency_inputs` keys on
#: this prefix so the two never collapse into one another.
READ_FAILED_PREFIX = "read_failed:"


def scan_roots_read_failed(
    error: BaseException, *, rendering: bool = False
) -> ScanRootListResponse:
    """The block when the readings could not be READ — UNKNOWN, with no rows.

    Names only the error's class: its message can carry SQL and parameters,
    which have no business on a corpus page. ``rendering=True`` is the same
    verdict for readings that were read but could not be RENDERED (a defect in
    :func:`scan_roots_health`): it keeps :data:`READ_FAILED_PREFIX`, because
    for a reader the two say the same thing — nothing about the feeders is
    established — and a route that already wrote must not turn that into a 500.
    """
    what = "read but could not be rendered" if rendering else "could not be read"
    return ScanRootListResponse(
        state="unknown",
        detail=(
            f"{READ_FAILED_PREFIX} the plan-scan-source readings {what} "
            f"({type(error).__name__}), so whether the corpus's feeders are "
            "current is not established. The empty list is not 'no drift'."
        ),
        fresh_within_secs=FRESH_WITHIN_SECS,
        retire_after_secs=RETIRE_AFTER_SECS,
        retired_count=0,
        count=0,
        fresh_count=0,
        rows=[],
        by_source_repo=[],
        coverage=[],
        coverage_detail=COVERAGE_READ_FAILED_DETAIL,
    )


def fresh_since(now: datetime) -> datetime:
    """The ``received_at`` a reading must be LATER than to be fresh at ``now``.

    For a query that has to judge staleness in SQL. The extra second is
    :func:`observation_age_secs`' truncation: an age of 2700.9 s reads 2700,
    which is still within :data:`FRESH_WITHIN_SECS`.
    """
    return now - timedelta(seconds=FRESH_WITHIN_SECS + 1)


def observation_age_secs(row: PlanScanRootObservation, *, now: datetime) -> int:
    """Seconds since this server last heard from the device, never negative.

    Judged from ``received_at`` ONLY — this server's clock, the one clock we
    can trust. ``observed_at`` is the runner's and orders readings, but a
    runner clock running behind would age a live device out, and one running
    ahead would keep a silent one fresh, so it has no say in liveness. A skew
    is surfaced as ``observed_skew_secs`` instead.
    """
    return max(0, int((now - row.received_at).total_seconds()))


def observed_skew_secs(row: PlanScanRootObservation) -> int:
    """``received_at - observed_at``, in whole seconds (may be negative)."""
    return int((row.received_at - row.observed_at).total_seconds())


def superseded_detail(row: PlanScanRootObservation) -> str | None:
    """The ``reading_superseded:`` verdict when the latest report was declined.

    A declined report was observed BEFORE the stored reading. This server
    cannot tell why — the runner's clock stepped back, or a report was
    delivered late — so the detail names both and asserts neither. Either way
    the stored reading may not be what the device says now, so serving it as
    current (the defect this closes) could present a contradicted number as
    the truth. N is ``observed_at - last_report_observed_at``: how far before
    the stored reading the latest report was observed, fixed per report.
    """
    if row.last_report_applied:
        return None
    earlier_by = int((row.observed_at - row.last_report_observed_at).total_seconds())
    return (
        "reading_superseded: the device's latest report was observed "
        f"~{earlier_by} s before the stored reading (a clock step-back or a "
        "late-delivered report), so the stored reading may not be what it "
        "reports now"
    )


def zero_behind_floor_detail(row: PlanScanRootObservation) -> str | None:
    """The ``ref_stale:`` verdict for a ``measured`` floor that is 0 behind.

    "0 behind" against a ref that is stale or of unknown age establishes
    nothing — the ref may have moved on since — whatever ``ahead`` says, and
    ``ahead`` is as of that same ref. ``None`` when the rule does not apply:
    not ``measured``, not a floor, or a non-zero ``behind`` (a floor of "at
    least N behind" is a true claim and stays ``measured``).
    """
    if not (row.state == "measured" and row.counts_are_floors and row.behind == 0):
        return None
    if not row.ahead:
        return REF_STALE_ZERO_FLOOR_DETAIL
    return ref_stale_zero_behind_detail(row.ahead)


def _age_secs(stamp: datetime, *, now: datetime) -> int:
    """Whole seconds since ``stamp`` on this server's clock, never negative."""
    return max(0, int((now - stamp).total_seconds()))


def refused_detail(refusal: PlanScanRootRefusal, *, now: datetime) -> str:
    """The ``refused:`` verdict — the device is alive and being refused."""
    return (
        f"refused: {refusal.last_refused_reason}, last attempt "
        f"{_age_secs(refusal.last_refused_at, now=now)} s ago "
        f"({refusal.refused_count} refused since "
        f"{refusal.first_refused_at.isoformat()})"
    )


def _last_refusal_clause(
    refusal: PlanScanRootRefusal | None,
    *,
    now: datetime,
    received_at: datetime | None,
) -> str:
    """The tail an ``observation_stale:`` detail carries when a refusal exists.

    It says the device's LAST report was refused only when that is what the
    stamps show — the refusal is strictly AFTER the last stored reading
    (``received_at``), or there is no stored reading at all. The same strict
    ``>`` gates :func:`render_row`'s ``refused`` arm, so the two never
    disagree. A refusal NOT AFTER the last good report — older, or at the same
    instant, which the server clock cannot order — is history: refused 10 days
    ago and then heard from 5 days ago, the last report was accepted, so the
    clause says only when the device was last refused.
    """
    if refusal is None:
        return ""
    age = _age_secs(refusal.last_refused_at, now=now)
    tail = (
        f" s ago ({refusal.last_refused_reason}; {refusal.refused_count} refused "
        f"since {refusal.first_refused_at.isoformat()})"
    )
    if received_at is None or refusal.last_refused_at > received_at:
        return f"; its last report was REFUSED {age}{tail}"
    return f"; it was last refused {age}{tail}, not after its last stored reading"


def last_contact_at(
    row: PlanScanRootObservation | None, refusal: PlanScanRootRefusal | None
) -> datetime:
    """The retirement clock: ``max(received_at, last_refused_at)``.

    Either may be absent (a refusal-only device has no reading; most devices
    were never refused), never both — a row is rendered from one or the other.
    A refused report is contact: a device refused on every report for a month
    is alive, and Phase 1 exists to show it, so it must never be retired.
    """
    stamps = [
        stamp
        for stamp in (
            row.received_at if row is not None else None,
            refusal.last_refused_at if refusal is not None else None,
        )
        if stamp is not None
    ]
    if not stamps:  # pragma: no cover — every rendered device has one
        raise ValueError("a device with neither a reading nor a refusal")
    return max(stamps)


def is_retired(
    row: PlanScanRootObservation | None,
    refusal: PlanScanRootRefusal | None,
    *,
    now: datetime,
) -> bool:
    """Heard nothing — reading or refusal — for more than the retirement window."""
    return _age_secs(last_contact_at(row, refusal), now=now) > RETIRE_AFTER_SECS


def _refusal_fields(
    refusal: PlanScanRootRefusal | None, *, now: datetime
) -> dict[str, Any]:
    if refusal is None:
        return {
            "last_refused_at": None,
            "last_refused_reason": None,
            "refused_count": None,
            "refused_age_secs": None,
        }
    return {
        "last_refused_at": refusal.last_refused_at,
        "last_refused_reason": refusal.last_refused_reason,
        "refused_count": refusal.refused_count,
        "refused_age_secs": _age_secs(refusal.last_refused_at, now=now),
    }


def _render_refusal_only(
    refusal: PlanScanRootRefusal, *, now: datetime, retired: bool
) -> ScanRootRow:
    """A device with a refusal and NO reading: every reading field is ``null``.

    Refused within the window reads ``refused:``; past it,
    ``observation_stale:`` naming the refusal — never a fabricated reading.
    """
    refused_age = _age_secs(refusal.last_refused_at, now=now)
    if refused_age <= FRESH_WITHIN_SECS:
        detail = refused_detail(refusal, now=now)
    else:
        detail = (
            "observation_stale: no reading has ever been stored for this device"
            f", and nothing has arrived within the {FRESH_WITHIN_SECS} s "
            "freshness window"
            + _last_refusal_clause(refusal, now=now, received_at=None)
        )
    return ScanRootRow(
        device_id=refusal.device_id,
        state="unknown",
        detail=detail,
        reported_state=None,
        reported_detail=None,
        plans_dir=None,
        repo_root=None,
        source_repo=None,
        default_ref=None,
        ref_sha=None,
        head_sha=None,
        behind=None,
        ahead=None,
        ref_age_secs=None,
        counts_are_floors=None,
        observed_at=None,
        received_at=None,
        last_report_applied=None,
        last_report_observed_at=None,
        observed_skew_secs=None,
        observation_age_secs=None,
        observation_fresh=False,
        retired=retired,
        **_refusal_fields(refusal, now=now),
    )


def render_row(
    row: PlanScanRootObservation | None,
    *,
    now: datetime,
    refusal: PlanScanRootRefusal | None = None,
    retired: bool = False,
) -> ScanRootRow:
    """One device's stored reading and refusal, with the reader's verdict on top.

    Precedence: ``refused`` (the device's latest contact within the window was
    a refused report and no fresh reading stands — it is alive, not silent) >
    ``observation_stale`` (a device this server has not heard from within the
    window says nothing about now; the detail names a stale refusal) >
    ``reading_superseded`` (the device's latest report contradicts the stored
    reading) > ``ref_stale`` (a 0-behind floor). Otherwise the verdict is what
    the device reported.

    ``row`` is ``None`` for a device refused on every report it ever sent; it
    is rendered from ``refusal`` alone. ``retired`` is the caller's verdict
    (:func:`is_retired`), carried onto the row.
    """
    if row is None:
        if refusal is None:  # pragma: no cover — nothing to render
            raise ValueError("render_row needs a reading or a refusal")
        return _render_refusal_only(refusal, now=now, retired=retired)
    age = observation_age_secs(row, now=now)
    fresh = age <= FRESH_WITHIN_SECS
    superseded = superseded_detail(row)
    floor_detail = zero_behind_floor_detail(row)
    refused_now = (
        refusal is not None
        and not fresh
        and refusal.last_refused_at > row.received_at
        and _age_secs(refusal.last_refused_at, now=now) <= FRESH_WITHIN_SECS
    )
    state: str
    detail: str | None
    if refused_now:
        assert refusal is not None  # narrowed by ``refused_now``
        state = "unknown"
        detail = refused_detail(refusal, now=now)
    elif not fresh:
        state = "unknown"
        detail = (
            f"observation_stale: last report received {age} s ago, past the "
            f"{FRESH_WITHIN_SECS} s freshness window; it reported "
            f"state '{row.state}', which says nothing about now"
            + _last_refusal_clause(refusal, now=now, received_at=row.received_at)
        )
    elif superseded is not None:
        state = "unknown"
        detail = superseded
    elif floor_detail is not None:
        state = "unknown"
        detail = floor_detail
    else:
        state = row.state
        detail = row.detail
    return ScanRootRow(
        device_id=row.device_id,
        state=state,  # type: ignore[arg-type]  # CHECK-constrained TEXT
        detail=detail,
        reported_state=row.state,  # type: ignore[arg-type]
        reported_detail=row.detail,
        plans_dir=row.plans_dir,
        repo_root=row.repo_root,
        source_repo=row.source_repo,
        default_ref=row.default_ref,
        ref_sha=row.ref_sha,
        head_sha=row.head_sha,
        behind=row.behind,
        ahead=row.ahead,
        ref_age_secs=row.ref_age_secs,
        counts_are_floors=row.counts_are_floors,
        observed_at=row.observed_at,
        received_at=row.received_at,
        last_report_applied=row.last_report_applied,
        last_report_observed_at=row.last_report_observed_at,
        observed_skew_secs=observed_skew_secs(row),
        observation_age_secs=age,
        observation_fresh=fresh,
        retired=retired,
        **_refusal_fields(refusal, now=now),
    )


def _device_ids(rows: Sequence[ScanRootRow]) -> list[UUID]:
    """Stable, so two reads of the same rows serialize identically."""
    return sorted((row.device_id for row in rows), key=str)


def rollup_source(
    source_repo: str | None, rows: Sequence[ScanRootRow]
) -> ScanRootSourceRollup:
    """The per-scan-source roll-up over ``rows``, which all share ``source_repo``.

    The comparison set (invariant 4) is read off the reading, not the verdict:
    the verdict marks a 0-behind floor ``unknown`` so it never reads "in step"
    alone, but its count is as comparable as any other against the same
    commit. What the verdict ALSO folds in — silence and supersession — is
    applied here directly, from ``observation_fresh`` and
    ``last_report_applied``. Every row lands in exactly one of the four id
    lists (invariant 6): the roll-up names every feeder, because a lagging or
    silent one can still write (and regress) the corpus.

    ``rows`` are READINGS only. A refusal-only device (every report it sent
    was refused, so no reading was ever stored) is deliberately named in NO
    roll-up list: it names no scan source and carries no count, and placing
    it in the ``null`` group's ``unmeasured_device_ids`` would describe it as
    a reading that named none. Its own row's detail accounts for it.

    A ``measured`` reading with no ``behind`` is counted unmeasured: the write
    door refuses one, so a stored one is corrupt, and a count nobody measured
    must not reach the minimum.
    """
    comparable: list[tuple[ScanRootRow, int]] = []
    unmeasured: list[ScanRootRow] = []
    for row in rows:
        if (
            row.reported_state == "measured"
            and row.observation_fresh
            and row.last_report_applied
            and row.behind is not None
        ):
            comparable.append((row, row.behind))
        else:
            unmeasured.append(row)
    if not comparable:
        return ScanRootSourceRollup(
            source_repo=source_repo,
            state="unknown",
            detail=no_comparable_reading_detail(len(rows)),
            device_count=len(rows),
            comparable_count=0,
            min_behind=None,
            min_behind_is_floor=None,
            least_behind_device_ids=[],
            lagging_device_ids=[],
            lag_unknown_device_ids=[],
            unmeasured_device_ids=_device_ids(unmeasured),
        )
    min_behind = min(behind for _, behind in comparable)
    refs = {row.ref_sha for row, _ in comparable}
    shared_ref = len(refs) == 1 and None not in refs
    # Invariant 5: exact against a ref someone fetched within the window.
    exact = shared_ref and any(not row.counts_are_floors for row, _ in comparable)
    # Invariant 6: one shared ref that is fresh, or stale with nothing ahead.
    ordered = shared_ref and (exact or all(row.ahead == 0 for row, _ in comparable))
    if ordered:
        least = [row for row, behind in comparable if behind == min_behind]
        lagging = [row for row, behind in comparable if behind > min_behind]
        lag_unknown: list[ScanRootRow] = []
    else:
        least, lagging = [], []
        lag_unknown = [row for row, _ in comparable]
    min_behind_is_floor = not exact
    # Invariant 2, one level up: "at least 0 behind" is no distance at all.
    zero_floor = min_behind_is_floor and min_behind == 0
    # Name the cause the readings establish: a zero floor on one shared ref is
    # staleness; on different or unidentified refs it is incomparability.
    zero_floor_detail = (
        ZERO_FLOOR_MINIMUM_DETAIL if shared_ref else REFS_NOT_SHARED_ZERO_MINIMUM_DETAIL
    )
    return ScanRootSourceRollup(
        source_repo=source_repo,
        state="unknown" if zero_floor else "measured",
        detail=zero_floor_detail if zero_floor else None,
        device_count=len(rows),
        comparable_count=len(comparable),
        min_behind=None if zero_floor else min_behind,
        min_behind_is_floor=None if zero_floor else min_behind_is_floor,
        least_behind_device_ids=_device_ids(least),
        lagging_device_ids=_device_ids(lagging),
        lag_unknown_device_ids=_device_ids(lag_unknown),
        unmeasured_device_ids=_device_ids(unmeasured),
    )


def rollup_by_source_repo(rows: Sequence[ScanRootRow]) -> list[ScanRootSourceRollup]:
    """One roll-up per distinct ``source_repo``, named sources first, then null.

    Grouped on the stored reading's ``source_repo`` — the artifact upsert's
    own form, so a roll-up joins to the artifacts its feeders write. A reading
    with no ``source_repo`` (a runner that is not scanning names none) gets its
    own ``null`` group rather than being folded into a named one.
    """
    groups: dict[str | None, list[ScanRootRow]] = {}
    for row in rows:
        groups.setdefault(row.source_repo, []).append(row)
    ordered = sorted(groups, key=lambda key: (key is None, key or ""))
    return [rollup_source(key, groups[key]) for key in ordered]


# ---------------------------------------------------------------------------
# Coverage — the set difference (Phase 3 of
# ``2026-09-15-captured-vs-authored-coverage-is-a-set-difference``)
# ---------------------------------------------------------------------------
#
# The corpus has always been able to count a numerator and never a
# denominator, so "how much of what exists did we capture?" was answered by
# dividing one count by another taken off a single git ref — and for one corpus
# those answers read 76.5% and 101.8%. The second is impossible, and its cause
# is the whole design here: corpus rows written under a DIFFERENT
# ``source_repo`` were counted against one key's authored set. So:
#
# * the answer is a SET DIFFERENCE over stems, not a quotient of counts;
# * there are TWO denominators, because "what exists" and "what the body sync
#   could possibly have seen" are different questions, and a plan missing
#   because the scanned checkout is behind is checkout freshness rather than a
#   capture defect (``authored_not_captured_but_invisible`` attributes it);
# * rows under another key are NAMED (``out_of_scope_artifact_count``) rather
#   than swept into a numerator, which is what makes a >100% reading
#   unconstructible from what is served;
# * and NO RATIO IS EMITTED anywhere. One number over two denominators cannot
#   be read correctly. A presentation layer may compute one beside both.


def _census_with_stems(observation: PlanScanRootObservation, source: str) -> Any:
    """The stored census for ``source``, only when it carries a WHOLE shape.

    ``None`` for every UNKNOWN, which a caller must not tell apart from each
    other and must never read as an empty side: the column is SQL NULL (a
    build predating the census, an idle or failed cycle, or a later report that
    carried none), or the stored census withheld its stems and the upsert could
    not carry a set forward because the digest no longer matched. The stems are
    JSON ``null`` in that last case — a VALUE, not SQL NULL — which is why this
    tests the list rather than the column.

    ``count``, ``truncated`` and ``digest`` are checked here as well, and for
    the same reason: :func:`_census_side` reads all four with ``[]`` and would
    otherwise raise on a stored dict missing one — a ``KeyError`` is a 500 on
    the route, where every sibling absence in this module degrades to an
    ``unknown`` entry. A corrupt or partial census establishes nothing, which
    is precisely what ``unknown`` says.
    """
    census = observation.ref_census if source == "ref" else observation.work_tree_census
    if not isinstance(census, dict):
        return None
    slugs = census.get("slugs")
    if not isinstance(slugs, list):
        return None
    # The ELEMENTS too, and for the same reason as the three scalars below.
    # ``coverage_for_source`` takes ``frozenset(census["slugs"])`` and the
    # response model declares ``list[str]``, so a non-string stem is a 500 on
    # the route rather than an ``unknown`` entry: ``[{"a": 1}]`` raises
    # ``TypeError: unhashable type: 'dict'`` at the frozenset, and ``[1]`` /
    # ``[None]`` raise a pydantic ``ValidationError`` on ``missing_sample``.
    # The write door validates ``list[SlugCensusStem]``, which is equally true
    # of ``count``/``truncated``/``digest`` — so leaving this one unchecked
    # would make the threat model inconsistent rather than the risk smaller.
    if not all(isinstance(stem, str) for stem in slugs):
        return None
    # ``bool`` is an ``int`` subclass, so ``count`` is tested against it
    # explicitly: a stored ``true`` is corrupt, not the number 1.
    count = census.get("count")
    if not isinstance(count, int) or isinstance(count, bool):
        return None
    if not isinstance(census.get("truncated"), bool):
        return None
    if not isinstance(census.get("digest"), str):
        return None
    return census


def _census_side(census: Any, source: str, row: ScanRootRow) -> PlanCensusSide:
    """One stored census, rendered as the side of the difference it is.

    ``truncated`` is DERIVED rather than copied. The device's own flag is one
    of the two things the write door does not verify on a census that withheld
    its stems: :meth:`PlanSlugCensus._census_is_coherent` returns early when
    ``slugs is None``, so ``count`` and ``truncated`` are unvalidated on that
    arm, and the upsert then stores them beside the CARRIED-FORWARD stems. A
    device could therefore re-assert a 2-stem set by digest while claiming
    ``count: 9999, truncated: false`` and have the set difference taken over
    the 2 stems under a denominator of 9999 — stems that ARE authored counted
    as ``captured_not_authored``, which is the exact shape that produced the
    impossible 101.8%.

    So the floor is taken from the SET, which this server verified, rather
    than from the flag, which it did not: a side whose ``count`` disagrees with
    the stems it actually holds is truncated whatever the flag says, and the
    entry reads ``unknown``. That keeps the documented invariant — ``count``
    exceeds ``listed_count`` exactly when ``truncated`` — true on the wire
    instead of merely asserted, and keeps an unverifiable side an UNKNOWN
    rather than a number.
    """
    slugs: list[str] = census["slugs"]
    listed_count = len(slugs)
    count = int(census["count"])
    return PlanCensusSide(
        source=source,  # type: ignore[arg-type]  # the two stored sources
        ref_sha=census.get("ref_sha"),
        # From the READING, not the census: the census object carries the sha
        # its stems were listed at, and the report carries how old that fetch
        # was.
        ref_age_secs=row.ref_age_secs,
        count=count,
        listed_count=listed_count,
        truncated=bool(census["truncated"]) or count != listed_count,
        digest=census["digest"],
    )


def _census_sort_key(
    row: ScanRootRow,
) -> tuple[int, int, int, str]:
    """Order devices by FRESHEST REF first, deterministically.

    ``ref_age_secs`` is the age of the fetch the census's stems were listed
    against, so the device with the smallest one enumerated the most recent
    view of what exists. An unknown age sorts LAST rather than as 0 — the same
    absence-is-not-zero rule the rest of this module applies. Ties fall to the
    least-stale reading and then to the device id, so two reads of the same
    rows pick the same device and serialize identically.
    """
    unknown_age = row.ref_age_secs is None
    return (
        int(unknown_age),
        row.ref_age_secs if row.ref_age_secs is not None else 0,
        # Only fresh readings reach this sort, and each has an age.
        row.observation_age_secs or 0,
        str(row.device_id),
    )


def _unknown_coverage(
    *,
    source_repo: str | None,
    detail: str,
    rows: Sequence[ScanRootRow],
    rollup: ScanRootSourceRollup,
    census_device_id: UUID | None = None,
    other_census_device_ids: Sequence[UUID] = (),
    row: ScanRootRow | None = None,
) -> PlanCoverage:
    """A coverage entry that establishes nothing — every number ``null``.

    Never a zero and never an omitted key: "we cannot see the authored side"
    and "the corpus holds none of it" are different answers, and only the
    second is actionable. The roll-up's ``min_behind`` is carried anyway
    because it is independent of the census, and so is the chosen device's own
    qualification when a device WAS chosen and then disqualified (a truncated
    census), so a reader can see which device the verdict is about.
    """
    return PlanCoverage(
        source_repo=source_repo,
        state="unknown",
        detail=detail,
        device_count=len(rows),
        census_device_id=census_device_id,
        other_census_device_ids=list(other_census_device_ids),
        authored_at_ref=None,
        visible_to_scanner=None,
        captured=None,
        both=None,
        authored_not_captured=None,
        captured_not_authored=None,
        authored_not_captured_but_invisible=None,
        out_of_scope_artifact_count=None,
        missing_sample=[],
        sample_truncated=False,
        min_behind=rollup.min_behind,
        min_behind_is_floor=rollup.min_behind_is_floor,
        observation_age_secs=row.observation_age_secs if row else None,
        observation_fresh=row.observation_fresh if row else None,
        counts_are_floors=row.counts_are_floors if row else None,
        ref_sha=row.ref_sha if row else None,
    )


def coverage_for_source(
    source_repo: str | None,
    rows: Sequence[ScanRootRow],
    *,
    rollup: ScanRootSourceRollup,
    observations: Mapping[UUID, PlanScanRootObservation],
    captured: CapturedPlanCorpus,
) -> PlanCoverage:
    """What the corpus holds for ONE scan source, against what exists there.

    ``rows`` are the rendered readings that name ``source_repo``, ``rollup`` is
    that key's own fold (whose ``min_behind`` is carried onto the entry so a
    reader never has to join two blocks), ``observations`` maps device id to
    the stored row the stems live on, and ``captured`` is the corpus side.

    Three things make an entry ``unknown`` rather than a number, in this order:

    1. the key is unnamed — a corpus row with no ``source_repo`` is out of
       scope for every key, so there is nothing to difference against;
    2. no device here has a fresh, applied reading carrying BOTH stem listings
       with their stems. Both sides are required because the second one is what
       ATTRIBUTES a gap: without it ``authored_not_captured_but_invisible``
       would have to be null beside a non-null ``authored_not_captured``, and
       a reader would take checkout freshness for a capture defect;
    3. a chosen census is truncated, so absence from it proves nothing.

    ⚠️ **This function READS the two deferred census columns.** Its caller must
    have loaded them (``crud.plan_scan_root.list_observations_with_censuses``);
    on the default deferred read a stem access raises ``MissingGreenlet`` on
    the ``AsyncSession``, not an extra SELECT. That is enforced by never
    calling this from the ``corpus_health`` path — see D2 on
    :attr:`ScanRootListResponse.coverage`.
    """
    if source_repo is None:
        return _unknown_coverage(
            source_repo=None,
            detail=SOURCE_REPO_UNNAMED_DETAIL,
            rows=rows,
            rollup=rollup,
        )

    usable: list[ScanRootRow] = []
    for row in rows:
        if not (row.observation_fresh and row.last_report_applied):
            continue
        observation = observations.get(row.device_id)
        if observation is None:  # pragma: no cover — rows are rendered from these
            continue
        if _census_with_stems(observation, "ref") is None:
            continue
        if _census_with_stems(observation, "work_tree") is None:
            continue
        usable.append(row)

    if not usable:
        return _unknown_coverage(
            source_repo=source_repo,
            detail=no_census_detail(len(rows)),
            rows=rows,
            rollup=rollup,
        )

    chosen, *others = sorted(usable, key=_census_sort_key)
    other_ids = _device_ids(others)
    observation = observations[chosen.device_id]
    ref_census = _census_with_stems(observation, "ref")
    tree_census = _census_with_stems(observation, "work_tree")
    authored_side = _census_side(ref_census, "ref", chosen)
    visible_side = _census_side(tree_census, "work_tree", chosen)

    truncated_sources = [
        side.source for side in (authored_side, visible_side) if side.truncated
    ]
    if truncated_sources:
        return _unknown_coverage(
            source_repo=source_repo,
            detail=census_truncated_detail(truncated_sources),
            rows=rows,
            rollup=rollup,
            census_device_id=chosen.device_id,
            other_census_device_ids=other_ids,
            row=chosen,
        )

    authored = frozenset(ref_census["slugs"])
    visible = frozenset(tree_census["slugs"])
    # ``.get`` rather than ``[]``: the caller asks for every key it renders, and
    # an empty set for a key the corpus holds nothing under is the honest
    # answer — the denominator still exists, so this 0 is measured, not assumed.
    captured_slugs = captured.slugs_by_source_repo.get(source_repo, frozenset())

    missing = authored - captured_slugs
    sample = sorted(missing)

    return PlanCoverage(
        source_repo=source_repo,
        state="measured",
        detail=None,
        device_count=len(rows),
        census_device_id=chosen.device_id,
        other_census_device_ids=other_ids,
        authored_at_ref=authored_side,
        visible_to_scanner=visible_side,
        captured=len(captured_slugs),
        both=len(captured_slugs & authored),
        authored_not_captured=len(missing),
        captured_not_authored=len(captured_slugs - authored),
        # The attribution: missing AND not even in the tree the sync scans.
        authored_not_captured_but_invisible=len(missing - visible),
        # Every plan row in the organization that is NOT under this key —
        # another key's, or none at all. This is the term a naive numerator
        # swallowed to read 101.8%; naming it is what keeps the served numbers
        # from being able to express a >100% coverage at all.
        out_of_scope_artifact_count=captured.plan_row_count - len(captured_slugs),
        missing_sample=sample[:COVERAGE_MISSING_SAMPLE_MAX],
        sample_truncated=len(sample) > COVERAGE_MISSING_SAMPLE_MAX,
        min_behind=rollup.min_behind,
        min_behind_is_floor=rollup.min_behind_is_floor,
        observation_age_secs=chosen.observation_age_secs,
        observation_fresh=chosen.observation_fresh,
        counts_are_floors=chosen.counts_are_floors,
        ref_sha=chosen.ref_sha,
    )


def coverage_by_source_repo(
    rows: Sequence[ScanRootRow],
    *,
    rollups: Sequence[ScanRootSourceRollup],
    observations: Mapping[UUID, PlanScanRootObservation],
    captured: CapturedPlanCorpus,
) -> list[PlanCoverage]:
    """One coverage entry per roll-up, in the roll-up's own order.

    Driven off ``rollups`` rather than re-grouping ``rows`` so the two blocks
    cannot disagree about which keys exist, and so EVERY key a device reports
    gets an entry — including the ones that establish nothing. A key omitted
    here would read as "no such scan source"; a zeroed one would read as "the
    corpus holds none of it". Neither is what an absent census means.
    """
    groups: dict[str | None, list[ScanRootRow]] = {}
    for row in rows:
        groups.setdefault(row.source_repo, []).append(row)
    return [
        coverage_for_source(
            rollup.source_repo,
            groups.get(rollup.source_repo, []),
            rollup=rollup,
            observations=observations,
            captured=captured,
        )
        for rollup in rollups
    ]


def _refusals_by_device(
    refusals: Sequence[PlanScanRootRefusal],
) -> dict[UUID, PlanScanRootRefusal]:
    return {refusal.device_id: refusal for refusal in refusals}


def live_observations(
    observations: Sequence[PlanScanRootObservation],
    *,
    refusals: Sequence[PlanScanRootRefusal] = (),
    now: datetime,
) -> list[PlanScanRootObservation]:
    """The readings whose device is NOT retired (invariant 3b), in order.

    A reading is kept when its device's liveness clock —
    ``max(received_at, last_refused_at)`` — is inside
    :data:`RETIRE_AFTER_SECS`, so a device refused recently keeps even a
    month-old reading in play.
    """
    by_device = _refusals_by_device(refusals)
    return [
        obs
        for obs in observations
        if not is_retired(obs, by_device.get(obs.device_id), now=now)
    ]


def coverage_source_repos(
    observations: Sequence[PlanScanRootObservation],
    *,
    refusals: Sequence[PlanScanRootRefusal] = (),
    now: datetime,
) -> list[str]:
    """The NAMED scan sources a coverage read needs a corpus side for.

    Sorted and deduplicated, so the crud query's ``IN`` list is stable. The
    ``null`` group is excluded: it can never be joined to a corpus row, and
    asking for it would widen the stem query for a key that always reads
    ``unknown``. A RETIRED device's readings are excluded too, by the same
    rule :func:`scan_roots_health` applies (invariant 3b) — the route computes
    this before the renderer runs, and a retired device's census must not
    decide which keys coverage is taken over.
    """
    return sorted(
        {
            obs.source_repo
            for obs in live_observations(observations, refusals=refusals, now=now)
            if obs.source_repo is not None
        }
    )


def scan_roots_health(
    observations: Sequence[PlanScanRootObservation],
    *,
    now: datetime,
    refusals: Sequence[PlanScanRootRefusal] = (),
    captured: CapturedPlanCorpus | None = None,
    coverage_requested: bool = True,
    include_retired: bool = False,
) -> ScanRootListResponse:
    """Every device's reading and refusal, judged, plus the per-source roll-up.

    The one rendering behind ``GET /plan-library/scan-roots`` and
    ``corpus_health.scan_roots``. No rows answers ``state: "unknown"`` with
    :data:`NO_OBSERVATION_DETAIL`, never an empty "all current".

    ``refusals`` are the organization's refused-report rows (Phase 1 of
    ``2026-09-11-scan-root-readings-hide-refused-contact-and-never-prune``),
    joined to the readings by device. A device with a refusal and no reading
    gets a refusal-only row, appended after the readings, most recently
    refused first. Such a row is served in ``rows`` and counted in ``count``,
    but feeds neither ``by_source_repo`` nor ``coverage``: it has no reading,
    so it names no scan source and carries no count, and folding it into the
    ``null`` group would describe it as a reading that named none.

    RETIREMENT (invariant 3b) is applied here, so every surface excludes the
    same devices: a device silent — no reading, no refusal — for more than
    :data:`RETIRE_AFTER_SECS` is counted in ``retired_count`` and left out of
    ``rows``, ``by_source_repo`` and ``coverage``. ``include_retired`` (only
    ``GET /plan-library/scan-roots`` passes it) puts such rows back into
    ``rows``, marked ``retired: true``; they still feed neither the roll-up
    nor coverage, which are claims about feeders that could matter now. When
    no row is served and some device is retired, the top-level detail says so
    (:func:`all_retired_detail`) rather than claiming nobody ever reported.

    ``captured`` is the corpus side of the coverage set difference, and it is
    OPTIONAL because only one of the two renderings computes coverage. Omitted
    — the ``corpus_health`` path, which rides every ``GET /plan-library`` page
    — ``coverage`` is empty and ``coverage_detail`` SAYS SO
    (:data:`COVERAGE_NOT_COMPUTED_DETAIL`); an unexplained empty coverage block
    would be exactly the false zero this plan exists to delete. Design decision
    D2 on :attr:`ScanRootListResponse.coverage` has the reasoning.

    ``coverage_requested`` distinguishes WHY ``captured`` is ``None``, purely
    for which ``coverage_detail`` string is chosen: the ``corpus_health`` path
    never asks (default ``True`` is a misnomer there — it never sees this
    branch outside the no-rows case, where it still means "not this
    rendering's job") and reads :data:`COVERAGE_NOT_COMPUTED_DETAIL`; the
    dedicated ``GET /plan-library/scan-roots`` route passes ``False`` when the
    CALLER itself opted out with ``?coverage=false``, and reads
    :data:`COVERAGE_NOT_REQUESTED_DETAIL` instead — reusing the other string
    there would tell the caller to read the very route it just asked to skip.

    ⚠️ Passing ``captured`` makes this function READ the two deferred census
    columns, so the observations must come from
    ``crud.plan_scan_root.list_observations_with_censuses``. On the deferred
    read a stem access raises ``MissingGreenlet``, which in the
    ``corpus_health`` path would run AFTER its savepoint has exited and take
    down every list page rather than degrading.
    """
    not_computed_detail = (
        COVERAGE_NOT_COMPUTED_DETAIL
        if coverage_requested
        else COVERAGE_NOT_REQUESTED_DETAIL
    )
    refusal_by_device = _refusals_by_device(refusals)
    observed_ids = {obs.device_id for obs in observations}
    live: list[ScanRootRow] = []
    retired: list[ScanRootRow] = []
    # The live rows that carry a READING. A refusal-only row (a device every
    # report of which was refused) names no scan source and has no count, so
    # it feeds neither the roll-up nor coverage — the ``null`` group means
    # "a reading that names no source", which such a device never sent. The
    # row's own detail names its last refusal (``refused:`` inside the
    # freshness window, ``observation_stale:`` past it), and it stays in
    # ``rows`` / ``count``.
    live_readings: list[ScanRootRow] = []
    for obs, refusal in [
        *((obs, refusal_by_device.get(obs.device_id)) for obs in observations),
        # Refusal-only devices, in the refusal read's own order (most recently
        # refused first).
        *(
            (None, refusal)
            for refusal in refusals
            if refusal.device_id not in observed_ids
        ),
    ]:
        gone = is_retired(obs, refusal, now=now)
        rendered = render_row(obs, now=now, refusal=refusal, retired=gone)
        (retired if gone else live).append(rendered)
        if obs is not None and not gone:
            live_readings.append(rendered)
    rows = [*live, *retired] if include_retired else live
    if not rows:
        return ScanRootListResponse(
            state="unknown",
            detail=all_retired_detail(len(retired))
            if retired
            else NO_OBSERVATION_DETAIL,
            fresh_within_secs=FRESH_WITHIN_SECS,
            retire_after_secs=RETIRE_AFTER_SECS,
            retired_count=len(retired),
            count=0,
            fresh_count=0,
            rows=[],
            by_source_repo=[],
            coverage=[],
            coverage_detail=(
                COVERAGE_NO_OBSERVATION_DETAIL
                if captured is not None
                else not_computed_detail
            ),
        )
    rollups = rollup_by_source_repo(live_readings)
    coverage = (
        coverage_by_source_repo(
            live_readings,
            rollups=rollups,
            observations={obs.device_id: obs for obs in observations},
            captured=captured,
        )
        if captured is not None
        else []
    )
    return ScanRootListResponse(
        state="reported",
        detail=None,
        fresh_within_secs=FRESH_WITHIN_SECS,
        retire_after_secs=RETIRE_AFTER_SECS,
        retired_count=len(retired),
        count=len(rows),
        fresh_count=sum(1 for r in rows if r.observation_fresh),
        rows=rows,
        by_source_repo=rollups,
        coverage=coverage,
        # With a live READING, the roll-up is non-empty and so is the coverage
        # list whenever it was computed at all — so an empty one here means
        # this rendering does not compute it, or (``captured`` given) that no
        # live device has a stored reading: every live one was refused on every
        # report, or every served row is retired (``include_retired``).
        coverage_detail=(
            None
            if coverage
            else not_computed_detail
            if captured is None
            else COVERAGE_NO_LIVE_READING_DETAIL
            if live
            else COVERAGE_ALL_RETIRED_DETAIL
        ),
    )


# ─────────────── per-row status currency (plan 2026-09-20, Phase 1) ───────────────
#
# ``2026-09-20-the-plan-library-serves-a-status-with-no-way-to-tell-whether-it-
# is-current``, design decisions D3/D4 as corrected by the 2026-09-29 vet. A
# lookup of a plan-library row's ``source_repo`` into the rendered per-device
# ROWS the corpus-health block already carries — zero new queries.
#
# The feeder arms key on the FEEDER'S REF (``counts_are_floors``), NEVER on
# ``behind``: since runner ``d4cf3f0e1`` the body sync reads the fetched ref,
# not HEAD, so ``behind`` measures how parked the primary checkout is and says
# nothing about the body the corpus received. A fresh reading ``behind: 1991``
# against a ref fetched seconds earlier is a feeder in step. Nothing in this
# section reads ``behind``, and ``ScanRootSourceRollup`` (whose ``min_behind``
# is that axis) is deliberately not consulted.

#: How many devices an ``unknown`` detail names before it summarises the rest.
_CURRENCY_DETAIL_DEVICES = 3

#: The door writes no feeder maintains (``captured_by``).
_ASSERTED_DOORS = frozenset({"agent", "operator"})


class _CurrencySubject(Protocol):
    """What :func:`status_currency_for` reads off a plan-library row."""

    @property
    def captured_by(self) -> str: ...

    @property
    def source_repo(self) -> str | None: ...

    @property
    def updated_at(self) -> datetime: ...


def status_currency_inputs(
    scan_roots: ScanRootListResponse | None,
    *,
    unavailable_reason: str | None = None,
) -> tuple[dict[str, list[ScanRootRow]], str | None]:
    """Group a rendered block's rows by ``source_repo``, once per response.

    Returns ``(rows_by_source_repo, read_failed_detail)``. The detail is set —
    and every row then reads ``unknown`` — when the block is absent
    (``/candidates``' outer savepoint nulled it; ``unavailable_reason`` names
    why) or when its readings could not be read (:data:`READ_FAILED_PREFIX`).
    A block that was read and holds no rows is NOT a failure: every row then
    reads ``unfed_key``, which is what an empty, successfully-read table says.

    Rows naming no ``source_repo`` (refusal-only devices, readings that named
    none) and retired rows are left out: neither can vouch for a key.
    """
    if scan_roots is None:
        return {}, (
            unavailable_reason
            or "read_failed: the corpus health block could not be read, so no "
            "scan-root reading was available to judge this row against"
        )
    if scan_roots.detail is not None and scan_roots.detail.startswith(
        READ_FAILED_PREFIX
    ):
        return {}, scan_roots.detail
    grouped: dict[str, list[ScanRootRow]] = {}
    for row in scan_roots.rows:
        if row.source_repo is None or row.retired:
            continue
        grouped.setdefault(row.source_repo, []).append(row)
    return grouped, None


def _is_fresh_applied_measured(row: ScanRootRow) -> bool:
    """A reading that establishes something about NOW for its key.

    Fresh by this server's clock, not contradicted by a later-declined report,
    and what the device reported was a measurement. Reads the REPORTED state,
    not the verdict: a ``measured`` floor of 0 behind renders verdict
    ``unknown`` (``ref_stale:``) and is exactly the ``fed_stale_ref`` case.
    """
    return (
        row.observation_fresh
        and row.last_report_applied is True
        and row.reported_state == "measured"
    )


def _freshest_ref(rows: Sequence[ScanRootRow]) -> ScanRootRow:
    """The row whose ref was fetched most recently; an unknown age sorts last.

    Ties break on ``device_id`` so two reads of the same rows agree.
    """
    return min(
        rows,
        key=lambda r: (
            r.ref_age_secs is None,
            r.ref_age_secs if r.ref_age_secs is not None else 0,
            str(r.device_id),
        ),
    )


def _newest_received(rows: Sequence[ScanRootRow]) -> datetime | None:
    stamps = [r.received_at for r in rows if r.received_at is not None]
    return max(stamps) if stamps else None


def _unknown_rows_detail(source_repo: str, rows: Sequence[ScanRootRow]) -> str:
    """Forward the rows' own verdicts — bounded, and naming what was elided."""
    ordered = sorted(rows, key=lambda r: str(r.device_id))
    parts = [
        f"device {r.device_id}: {r.detail or f'state {r.reported_state!r}'}"
        for r in ordered[:_CURRENCY_DETAIL_DEVICES]
    ]
    more = len(ordered) - _CURRENCY_DETAIL_DEVICES
    if more > 0:
        parts.append(f"and {more} more")
    return (
        f"no_fresh_measured_reading: {len(ordered)} reading(s) name "
        f"'{source_repo}' but none is a fresh, applied, measured one, so "
        "whether this status is current is not established — " + "; ".join(parts)
    )


def _unfed(detail: str) -> StatusCurrency:
    return StatusCurrency(
        state="unfed_key", as_of=None, ref_sha=None, ref_age_secs=None, detail=detail
    )


def status_currency_for(
    artifact: _CurrencySubject,
    rows_by_source_repo: Mapping[str, Sequence[ScanRootRow]],
    *,
    read_failed_detail: str | None,
) -> StatusCurrency:
    """How current ``artifact.status`` can be taken to be. Pure; no I/O.

    Precedence (D4): ``asserted_once`` — a door write no feeder maintains — is
    decided by ``captured_by`` alone, before any reading is consulted. Then a
    failed read is ``unknown``. Then the readings for THIS row's
    ``source_repo``: any fresh+applied+measured one with
    ``counts_are_floors: false`` → ``fed_in_step``; fresh+applied+measured but
    all floors → ``fed_stale_ref``; readings but none qualifying → ``unknown``
    with their details; no reading names the key → ``unfed_key``. Every arm but
    that last needs positive evidence, and ``unfed_key`` IS positive evidence:
    the table was read and no reading covers the key.
    """
    if artifact.captured_by in _ASSERTED_DOORS:
        return StatusCurrency(
            state="asserted_once",
            as_of=artifact.updated_at,
            ref_sha=None,
            ref_age_secs=None,
            detail=(
                f"captured_by '{artifact.captured_by}': written once through a "
                "door no scanner maintains, so this status is what that write "
                "asserted and nothing re-reads it"
            ),
        )
    if read_failed_detail is not None:
        return StatusCurrency(
            state="unknown",
            as_of=None,
            ref_sha=None,
            ref_age_secs=None,
            detail=read_failed_detail,
        )
    key = artifact.source_repo
    if key is None:
        return _unfed(
            "unfed_key: this row carries no source_repo, so no scan-root "
            "reading can name it"
        )
    rows = list(rows_by_source_repo.get(key, ()))
    if not rows:
        return _unfed(
            f"unfed_key: no live scan-root reading names '{key}', so no feeder "
            "re-reads this row and its status is whatever was last asserted"
        )
    qualifying = [r for r in rows if _is_fresh_applied_measured(r)]
    if not qualifying:
        return StatusCurrency(
            state="unknown",
            as_of=None,
            ref_sha=None,
            ref_age_secs=None,
            detail=_unknown_rows_detail(key, rows),
        )
    in_step = [r for r in qualifying if r.counts_are_floors is False]
    if in_step:
        best = _freshest_ref(in_step)
        return StatusCurrency(
            state="fed_in_step",
            as_of=_newest_received(in_step),
            ref_sha=best.ref_sha,
            ref_age_secs=best.ref_age_secs,
            detail=(
                f"{len(in_step)} fresh reading(s) of '{key}' read a ref fetched "
                "within the runner's freshness window"
            ),
        )
    best = _freshest_ref(qualifying)
    return StatusCurrency(
        state="fed_stale_ref",
        as_of=_newest_received(qualifying),
        ref_sha=best.ref_sha,
        ref_age_secs=best.ref_age_secs,
        detail=(
            f"ref_stale: {len(qualifying)} fresh reading(s) of '{key}' each read "
            "a ref older than the runner's freshness window or of unknown age, "
            "so the feeder is alive but may be serving an old body"
        ),
    )
