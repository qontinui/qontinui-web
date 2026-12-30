"""Pydantic schemas for the Plan & Prompt Library (``agent.work_artifacts``).

Phase 1 of ``2026-08-10-plan-and-prompt-library-in-web``.

Two validation rules are deliberate and load-bearing:

* ``kind``, ``captured_by`` and ``relation`` ARE ``Literal`` unions, because
  Postgres CHECKs back them — a bad value would otherwise surface as a 500
  IntegrityError instead of a 422.
* ``status`` is **plain ``str``**. For every kind outside the specification
  family it mirrors free-form plan front-matter and must never 422 — do not
  "tidy" it into a Literal. For a SPEC kind (``request``, ``requirement``,
  ``interface_mapping``, ``story``, ``test_case``, ``doc_correction`` —
  ``plan_library_11_spec_artifacts``) it is that kind's lifecycle, a closed
  per-kind set (:data:`SPEC_KIND_STATUS_LITERALS`) checked by
  :meth:`WorkArtifactUpsert._spec_kind_rules`; an omitted status takes the
  lifecycle's first member.

``organization_id`` appears on responses but is **absent from every request
model on purpose** — it is derived server-side from the authenticated
principal. A caller-supplied organization would be a scope-escalation bug, and
the surest way to prevent one is to give the request body nowhere to put it.

Every request model carries ``extra="forbid"`` (plan
``2026-09-03-wrong-key-reads-cannot-yield-a-silent-zero``, Phase 4): an
unknown body key is a 422 naming the key, never a silently dropped field. A
misspelled ``work_unit_slug`` on an upsert would otherwise write a row that
the exact-stem filter can never find — a silent zero on every later read.
The runner's ``ArtifactUpsert`` (``plan_workunit_adapter/body_push.rs``) and
its ``:9876/plan-library`` door (``mcp/plan_library.rs``) send only declared
fields, checked against qontinui-runner ``origin/main`` on 2026-09-03.

Every PAGED list response (the list route, ``/candidates``, ``/followups``,
``/reconciliation``) subclasses the GENERATED shared envelope
:class:`~app.core.bounded_read.BoundedReadMeta` (plan
``2026-09-05-every-bounded-read-is-a-page-that-reads-as-a-corpus`` Phase 4):
``count`` / ``limit`` / ``shown`` / ``total`` / ``truncated`` / ``bound_kind``
/ ``next_cursor`` / ``available`` / ``filter_narrowed`` / ``enumerate_via``,
every key always serialized, ``null`` included. ``total`` there is the exact
match count FROM THIS PAGE'S START POSITION (the whole corpus on the first
page), and ``next_cursor`` is the opaque keyset token the next request passes
back as ``cursor``. There is no ``offset`` anywhere: it was deleted, not
deprecated.
"""

from typing import Any, Literal, Self, get_args
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.core.bounded_read import BoundedReadMeta
from app.schemas.base import BaseORMSchema, IsoDatetime
from app.schemas.plan_library_followups import (
    FOLLOWUP_ANCHORS_MAX,
    FollowupAnchorIn,
    FollowupFacts,
    FollowupSizeClass,
    OpenFollowup,
    check_anchor_set,
)
from app.schemas.plan_library_projections import (
    PROJECTIONS_MAX,
    WorkArtifactProjectionIn,
    check_projection_set,
)
from app.schemas.plan_library_scan_roots import ScanRootListResponse

WorkArtifactKind = Literal[
    "investigation_prompt",
    "plan_authoring_prompt",
    "implementation_prompt",
    "investigation_report",
    "handoff",
    "plan",
    #: An operator question answered by live MEASUREMENT. Kept apart from
    #: ``investigation_report`` so the two families remain separable on the
    #: ``kind`` filter. See ``plan_library_04_diagnostic_refutes``.
    "diagnostic",
    # ── The specification family (``plan_library_11_spec_artifacts``) ──
    #: A stakeholder ask, as received — the raw input requirements derive from.
    "request",
    #: One testable statement of required behaviour (EARS form where it fits).
    "requirement",
    #: A field-level mapping between two interfaces (source → target, rule).
    "interface_mapping",
    #: A deliverable slice of a requirement, sized for one delivery cycle.
    "story",
    #: A test that verifies a requirement or story.
    "test_case",
    #: A proposed correction to existing documentation.
    "doc_correction",
]

#: The lifecycle of each specification kind, in lifecycle order; the FIRST
#: member is what a write that omits ``status`` gets. Mirrors
#: ``app.models.work_artifact.SPEC_KIND_STATUSES`` (held equal by test).
RequestStatus = Literal["new", "triaged", "accepted", "rejected", "withdrawn"]
RequirementStatus = Literal[
    "draft",
    "proposed",
    "approved",
    "implemented",
    "verified",
    "deprecated",
    "rejected",
]
InterfaceMappingStatus = Literal["draft", "in_review", "approved", "deprecated"]
StoryStatus = Literal["draft", "ready", "in_progress", "done", "cancelled"]
TestCaseStatus = Literal["draft", "ready", "passing", "failing", "blocked", "retired"]
DocCorrectionStatus = Literal["proposed", "accepted", "applied", "rejected"]

#: Spec kind → its status ``Literal``. Keyed by every spec kind and nothing
#: else; ``/plan-library/vocabulary`` serves each as ``status[kind=<kind>]``.
SPEC_KIND_STATUS_LITERALS: dict[str, Any] = {
    "request": RequestStatus,
    "requirement": RequirementStatus,
    "interface_mapping": InterfaceMappingStatus,
    "story": StoryStatus,
    "test_case": TestCaseStatus,
    "doc_correction": DocCorrectionStatus,
}


def spec_kind_statuses(kind: str) -> tuple[str, ...] | None:
    """The closed lifecycle of a spec kind, or ``None`` for an opaque-status kind."""
    literal = SPEC_KIND_STATUS_LITERALS.get(kind)
    return None if literal is None else tuple(get_args(literal))


CapturedBy = Literal["runner_scan", "agent", "operator"]

#: A plan's difficulty — a MODEL-ROUTING vocabulary: ``high`` → Fable 5.1,
#: ``medium`` → Opus 5, ``low`` → a fast tier. See
#: ``app.services.plan_difficulty``; the CHECKs in
#: ``plan_library_07_plan_difficulty`` back it.
DifficultyLevel = Literal["low", "medium", "high"]
DifficultySource = Literal["declared", "computed"]

#: How a row's ``tenant_id`` was established. Mirrors the
#: ``ck_work_artifacts_tenant_source`` CHECK, so a mistyped filter is a 422
#: rather than an empty page that reads as "no such rows".
ArtifactTenantSource = Literal[
    "declared",
    "derived_repo",
    "derived_sole_binding",
    "ambiguous",
    "unknown",
]

WorkArtifactRelation = Literal[
    "produced_report",
    "feeds",
    "authored_plan",
    "supersedes",
    "depends_on",
    #: Work this artifact SURFACED but deliberately did not do. The only
    #: relation whose ``to_id`` may be null — the follow-up has no artifact
    #: yet, which is precisely what makes it worth recording. See
    #: ``plan_library_03_spawned_followup``.
    "spawned_followup",
    #: A measurement that FALSIFIES the target claim; two-ended (the refuted
    #: artifact must exist, so ``to_id`` is required — a null target is a 422
    #: exactly as for the other two-ended relations). Not ``supersedes``,
    #: which means "a newer version of the same thing". See
    #: ``plan_library_04_diagnostic_refutes``.
    "refutes",
    # ── Traceability (``plan_library_11_spec_artifacts``) — all two-ended ──
    #: THIS artifact was derived from THAT one (a requirement from a request).
    "derives_from",
    #: THIS artifact is a more detailed statement of THAT one (a story refines
    #: a requirement).
    "refines",
    #: THIS artifact implements THAT one (a plan implements a requirement).
    "implements",
    #: THIS artifact verifies THAT one (a test case verifies a requirement).
    "verifies",
    #: A traceability link with no stronger meaning.
    "traces_to",
]


# ───────────────────────── requests ─────────────────────────


class WorkArtifactUpsert(BaseModel):
    """Upsert payload. Identity is ``(kind, slug, source_repo)`` + the
    server-derived organization — those three fields are the natural key,
    everything else is content or metadata that the upsert overwrites, with
    one exception: a request that omits ``intent_refs`` keeps the stored list.

    NOTE the absence of ``organization_id``. See the module docstring.
    """

    model_config = ConfigDict(extra="forbid")

    kind: WorkArtifactKind
    slug: str = Field(..., min_length=1, max_length=512)
    title: str = Field("", max_length=1024)
    # Opaque. No vocabulary, no validation, never a 422.
    status: str = ""
    body: str = ""
    #: Optional caller-computed digest. When supplied it is CHECKED against
    #: the server's own sha256 of ``body`` and a mismatch is rejected — the
    #: stored value is always the server-computed one, so a client can never
    #: forge "unchanged" and suppress a real revision.
    content_sha256: str | None = Field(None, max_length=64)
    source_path: str | None = Field(None, max_length=2048)
    source_repo: str | None = Field(None, max_length=255)
    #: Soft link to a coord work-unit slug. May dangle — never resolved,
    #: never 404s.
    work_unit_slug: str | None = Field(None, max_length=255)
    repos: list[str] = Field(default_factory=list)
    #: Citations to the served coord Intent this artifact bears on
    #: (``success_metric/<name>``, ``domain_spec/<name>``). Soft links like
    #: ``work_unit_slug`` — never resolved, never 404. Filter with
    #: ``GET /plan-library?intent_ref=``.
    #:
    #: An ABSENT key keeps the stored list (a new row starts at ``[]``), a list
    #: replaces it, ``[]`` clears it, and ``null`` is refused. The default below
    #: cannot tell absent from ``[]``, so the endpoint reads
    #: ``model_fields_set``.
    intent_refs: list[str] = Field(default_factory=list)
    authored_at: IsoDatetime | None = None
    captured_by: CapturedBy = "agent"
    #: Change note recorded on the appended version row (ignored on a no-op).
    change_description: str | None = None
    #: **The scanner's flag.** ``True`` means ``kind`` above was GUESSED from
    #: the filename/body, so the upsert resolves its target by
    #: ``(org, slug, source_repo)`` ignoring ``kind`` and refuses to move the
    #: kind of a row someone already corrected (``kind_locked``). ``False``
    #: (the default) means the caller is ASSERTING the kind: exact-identity
    #: resolution, and the write locks the kind so no later scan can undo it.
    #: Getting this backwards is what silently forks a corrected artifact into
    #: a second row — see alembic ``plan_library_02_kind_lock``.
    kind_is_heuristic: bool = False
    #: What each named producer derived from ``body``, and which build it was
    #: (plan ``2026-12-08-the-factory-rebuilds-a-component-from-intent-and-
    #: recorded-behaviour`` D3). Provenance only: the head fields always come
    #: from the fields above, never from an entry here. Recorded on an
    #: unchanged body too, and read back at ``GET /plan-library/projections``.
    projections: list[WorkArtifactProjectionIn] = Field(
        default_factory=list, max_length=PROJECTIONS_MAX
    )

    @field_validator("projections")
    @classmethod
    def _one_entry_per_producer(
        cls, value: list[WorkArtifactProjectionIn]
    ) -> list[WorkArtifactProjectionIn]:
        check_projection_set(value)
        return value

    # NOTE the absence of ``tenant_id``, for the same reason
    # ``organization_id`` is absent: it is derived SERVER-SIDE from the
    # credential, never accepted from a body. ``model_config`` is
    # ``extra="forbid"``, so sending one is a 422 rather than a silent drop.
    #
    # An earlier draft of this change let the operator arm declare a tenant in
    # the payload and recorded it as ``declared`` — the same value a
    # cryptographically verified device-JWT claim produces. The vocabulary has
    # no word for "asserted by a person, unverified", so the two would have
    # been indistinguishable, which is precisely the defect ``tenant_source``
    # exists to prevent (``work_artifact.py``'s own column comment says so).
    # It would also have handed any operator a way to stamp an arbitrary row
    # ``ambiguous`` with an arbitrary UUID. Plan
    # ``2026-09-22-the-plan-corpus-has-no-tenant-axis-...``, §2: the tenant is
    # resolved per artifact FROM THE CREDENTIAL THAT ASSERTED IT.

    @model_validator(mode="after")
    def _spec_kind_rules(self) -> Self:
        """A spec kind's status is its closed lifecycle, and its kind is never
        a guess.

        An empty status takes the lifecycle's first member; any other value
        outside the lifecycle is a 422 naming the accepted set. A heuristic
        write of a spec kind is refused: those artifacts are authored, never
        scanned, and a guessed kind would mint a stable ``spec_ref`` for a
        guess. Every other kind is untouched — its status stays opaque.
        """
        allowed = spec_kind_statuses(self.kind)
        if allowed is None:
            return self
        if self.kind_is_heuristic:
            raise ValueError(
                f"kind {self.kind!r} is a specification kind and cannot be "
                "written with kind_is_heuristic=true: spec artifacts are "
                "authored, never guessed by a scan"
            )
        if self.status == "":
            self.status = allowed[0]
        elif self.status not in allowed:
            raise ValueError(
                f"status {self.status!r} is not in the {self.kind} lifecycle; "
                f"accepted: {', '.join(allowed)}"
            )
        return self


class WorkArtifactKindPatch(BaseModel):
    """Correct one artifact's ``kind`` and lock it against future scans.

    The door Phase 5's inline kind correction needs. Sets ``kind_locked``
    unconditionally — even when the kind is unchanged — because the lock
    records that a human/agent asserted it.
    """

    model_config = ConfigDict(extra="forbid")

    kind: WorkArtifactKind


class WorkArtifactEdgeCreate(BaseModel):
    """Create one provenance edge out of (or into) the path artifact.

    For the six two-ended relations (``produced_report``, ``feeds``,
    ``authored_plan``, ``supersedes``, ``depends_on``, ``refutes``), supply
    EXACTLY ONE of ``to_id`` (outgoing) or ``from_id`` (incoming).

    For ``spawned_followup`` both may be omitted: that is the one-ended form,
    ``{"relation": "spawned_followup", "note": "<text>", "to_id": null,
    "unanchored_reason": "<why no file>", "size_class": "small"}`` (or
    ``anchors`` in place of ``unanchored_reason``), and ``note`` is then
    REQUIRED. Supplying ``to_id`` alongside it is still legal
    and records a follow-up that already has an owner.

    A ``spawned_followup`` may also carry what makes it MATCHABLE (plan
    ``2026-10-10-small-followups-are-recorded-but-nothing-burns-them-down``
    D2/D3): ``anchors`` (the files it is about), ``size_class`` and — when it
    names no file — ``unanchored_reason``. They apply to ``spawned_followup``
    only. On the one-ended form the endpoint REQUIRES ``size_class`` and either
    a non-empty ``anchors`` or a non-blank ``unanchored_reason`` (D3, a 422
    otherwise); they stay optional here because an owned follow-up (``to_id``
    supplied) may omit them.
    """

    model_config = ConfigDict(extra="forbid")

    to_id: UUID | None = None
    from_id: UUID | None = None
    relation: WorkArtifactRelation
    #: Optional on a two-ended edge. **Required, and non-blank, on
    #: ``spawned_followup``** — with no far end the note is the whole payload.
    note: str | None = None
    #: The files this follow-up is about — ``owner/name`` + a repo-relative
    #: path, with optional line hints. ``spawned_followup`` only.
    anchors: list[FollowupAnchorIn] | None = Field(
        None, max_length=FOLLOWUP_ANCHORS_MAX
    )
    #: ``trivial`` | ``small`` | ``plan_sized``, stored as ``declared``.
    #: ``spawned_followup`` only; omitted is UNCLASSIFIED.
    size_class: FollowupSizeClass | None = None
    #: Why the follow-up names no file. ``spawned_followup`` only; contradicts
    #: a non-empty ``anchors``.
    unanchored_reason: str | None = Field(None, max_length=2000)

    @field_validator("anchors")
    @classmethod
    def _unique_anchors(
        cls, value: list[FollowupAnchorIn] | None
    ) -> list[FollowupAnchorIn] | None:
        return None if value is None else check_anchor_set(value)


class WorkArtifactEdgeClaim(BaseModel):
    """Claim an open ``spawned_followup`` by naming the artifact that owns it.

    ``PATCH /plan-library/edges/{edge_id}``. The edge stops being an open
    follow-up and becomes an ordinary two-ended provenance link, so it drops
    out of ``GET /plan-library/followups`` while staying traceable from the
    originating artifact's edge list.
    """

    model_config = ConfigDict(extra="forbid")

    to_id: UUID


#: The longest ``reason`` a correction accepts.
EDGE_REASON_MAX_CHARS = 2000


class WorkArtifactEdgeCorrect(BaseModel):
    """Replace a recorded edge's claim: ``relation`` / ``to_id`` / ``note``.

    ``PUT /plan-library/edges/{edge_id}``. A FULL replace: ``to_id`` and
    ``note`` are required keys (``null`` is a value), so an omitted one is a 422
    and never silently clears a target or a note. ``reason`` is required and
    must not be blank.
    """

    model_config = ConfigDict(extra="forbid")

    relation: WorkArtifactRelation
    to_id: UUID | None
    note: str | None
    reason: str = Field(..., min_length=1, max_length=EDGE_REASON_MAX_CHARS)

    @field_validator("reason")
    @classmethod
    def _reason_not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError(
                "reason is blank; an unexplained correction is a silent rewrite"
            )
        return value


# ─────────────── coord-owned link block (shared) ───────────────
#
# Used by BOTH the single-artifact detail read and the candidates read. It
# lives here, above the response models, because the detail response embeds it
# — not because it is candidate-specific.


class CandidateLinkedPr(BaseModel):
    """A PR citation coord recorded against the linked work unit."""

    repo: str | None = None
    pr_number: int | None = None
    #: ``"merged"`` / ``"unmerged"`` — derived from coord's ``merged`` flag,
    #: which is the SAME flag coord's own ``shipped`` predicate reduces.
    #:
    #: ``"unknown"`` when coord returned a citation with no merged state, AND
    #: when coord flagged ``merged_degraded_reason``: its predicate then runs
    #: without the durable ``merge_commit_sha`` arm, so every PR coord
    #: ff-landed reads ``merged: false``. A ``false`` under that flag is
    #: UNKNOWN, not an observation — the same "absence is not zero" rule
    #: ``linked_prs_state`` applies to the list, applied to one row.
    state: Literal["merged", "unmerged", "unknown"] = "unknown"
    merged: bool | None = None
    branch: str | None = None
    cited_at: str | None = None
    sources: list[str] = Field(default_factory=list)


#: Whether the linked work unit could be read from coord AT ALL.
#:
#: * ``linked``      — coord returned the work unit.
#: * ``dangling``    — coord answered, and there is no such work unit. The
#:   soft link is FK-less by design and MAY dangle; this is a normal result,
#:   never a 404 on this read.
#: * ``unavailable`` — coord could not be read (down, slow, unauthorized).
#:   **This is UNKNOWN, not empty.** Never render it as "no work unit".
#: * ``unlinked``    — the artifact carries no ``work_unit_slug`` at all.
CoordLinkState = Literal["linked", "dangling", "unavailable", "unlinked"]

#: Whether ``linked_prs`` is a real answer.
#:
#: * ``available``   — coord answered; ``linked_prs`` is complete (possibly
#:   genuinely empty).
#: * ``unavailable`` — coord could not be read, or the deployed coord has no
#:   citation read route. ``linked_prs`` is ``[]`` because there is nothing to
#:   show, NOT because there are no PRs. Absence is UNKNOWN, not zero.
#: * ``unlinked``    — no work unit to hang citations off (no slug, or the
#:   slug dangles). Citations carry a hard FK to the work unit, so "no unit"
#:   really does mean "no citations" — this one IS a real zero.
CoordPrState = Literal["available", "unavailable", "unlinked"]

#: Whether this candidate has a plan DOCUMENT, and where.
#:
#: The mirror of :data:`CoordLinkState` on the other side of the join. That one
#: says whether the coord work unit could be read; this one says whether the
#: plan's BODY is in the library — and the two are independent, because
#: ``/candidates`` draws its population from the union of both layers (plan
#: ``2026-09-03-vet-imp-sweep-selects-from-the-sparse-document-layer``).
#:
#: * ``present``  — an ``agent.work_artifacts`` row backs this candidate. The
#:   row carries an ``id``, so the body is fetchable from
#:   ``GET /plan-library/{id}`` and ``…/{id}/export``.
#: * ``unsynced`` — no artifact row, but coord's work unit records a
#:   ``source_path``, so a plan FILE exists and only the body sync is missing
#:   (``QONTINUI_PLAN_LIBRARY_SYNC``, opt-in and off by default). Resolve such
#:   a plan by PATH; there is no id to export from.
#: * ``absent``   — no artifact row and no ``source_path``: coord knows of the
#:   work, and no document for it has been seen anywhere. Deliberately
#:   distinct from ``unsynced`` — a consumer must be able to tell "the body
#:   was never captured" from "there is nothing to capture", which is the
#:   subject of the neighbouring plan
#:   ``2026-09-02-bodyless-work-units-are-listed-and-spawnable-as-plans``.
#:
#: ``present`` is the DEFAULT so every row that existed before the union — all
#: of which are artifact-backed by construction — keeps its shape unchanged.
DocumentState = Literal["present", "unsynced", "absent"]

#: Whether the coord half of the candidate POPULATION was read.
#:
#: Distinct from :data:`CoordLinkState`, which is per-row, and from
#: ``coord_available``, which reports the page-wide circuit: this says whether
#: the union's work-unit arm ran at all. The distinction is load-bearing —
#: coord answering the population read with a 401/403 is *coord answering*, so
#: it never trips the circuit, and ``coord_available`` would stay ``true``
#: while the route silently degraded to the document layer's ~2% view of the
#: corpus. That silent degrade IS the defect this union exists to close, so it
#: gets its own flag rather than being inferred.
#:
#: * ``included``    — coord's work-unit list was read; the population is the
#:   union of both layers.
#: * ``unavailable`` — it was not (coord unreadable, or ``include_coord=false``).
#:   The population fell back to the document layer alone, which is exactly
#:   what this route returned before the union. **UNKNOWN, not "there are no
#:   work units".**
#: * ``truncated``   — it was read, but the walk stopped at its page cap with
#:   coord still serving full pages, so the coord half is a LOWER BOUND. The
#:   response's bound is then never ``exact`` (``at_least`` / ``unknown``,
#:   ``total: null``) — plan ``2026-09-05-every-bounded-read-…`` Phase 4: the
#:   cap used to be logged and the partial population served as whole.
WorkUnitPopulationState = Literal["included", "truncated", "unavailable"]


class CandidateCoordLink(BaseModel):
    """Everything coord-owned about a candidate, with its own honesty flags.

    Fetched over coord's HTTP API — web NEVER reads coord's Postgres schema
    (house rule; ``tests/test_coord_schema_boundary_guard.py`` enforces it).
    Each half carries its own state so an unreachable coord is distinguishable
    from a genuine empty.
    """

    work_unit_slug: str | None = None
    work_unit_state: CoordLinkState = "unlinked"
    work_unit_status: str | None = None
    work_unit_title: str | None = None
    linked_prs_state: CoordPrState = "unlinked"
    linked_prs: list[CandidateLinkedPr] = Field(default_factory=list)
    #: Why the read degraded, when it did. Free-form, for the operator.
    unavailable_reason: str | None = None


# ─────────────────────── status currency ───────────────────────
#
# Plan ``2026-09-20-the-plan-library-serves-a-status-with-no-way-to-tell-
# whether-it-is-current``, Phase 1 (design decisions D3/D4). A row's ``status``
# is whatever its last writer asserted; this block says how far that assertion
# can be trusted NOW. It is a signal, never a filter (D5).

#: The closed vocabulary. ``unknown`` is a member, and no arm but ``unfed_key``
#: is reachable by absence — and that one is positive evidence that no reading
#: covers the row's key.
#:
#: * ``fed_in_step`` — a FRESH, applied, ``measured`` scan-root reading for this
#:   row's ``source_repo`` read a ref it fetched within the runner's window
#:   (``counts_are_floors: false``). Keyed on the feeder's REF, never on
#:   ``behind`` — ``behind`` measures how parked the checkout's HEAD is, which
#:   says nothing about the body the sync read (the plan's 2026-09-29 vet).
#: * ``fed_stale_ref`` — fresh, applied, ``measured`` readings exist for the
#:   key, but every one is a floor: the feeder is alive, reading an old ref.
#: * ``unfed_key`` — no (non-retired) reading names this ``source_repo``.
#: * ``asserted_once`` — ``captured_by`` is ``agent``/``operator``: a door
#:   write no feeder maintains.
#: * ``unknown`` — readings name the key but none is fresh+applied+measured,
#:   or the scan-root readings could not be read; ``detail`` says which.
StatusCurrencyState = Literal[
    "fed_in_step", "fed_stale_ref", "unfed_key", "asserted_once", "unknown"
]


class StatusCurrency(BaseModel):
    """How current a row's ``status`` can be taken to be — with its evidence.

    ``as_of`` is the newest ``received_at`` among the readings that produced
    THIS verdict — the in-step readings for ``fed_in_step`` (a floor reading
    beside them does not move it), the floor readings for ``fed_stale_ref``;
    the row's ``updated_at`` for ``asserted_once``; null for
    ``unfed_key``/``unknown``. ``ref_sha``/``ref_age_secs`` are those of the
    freshest-ref reading among the same set, null otherwise. ``behind`` is
    deliberately NOT carried: it is not a property of the body.
    """

    state: StatusCurrencyState
    as_of: IsoDatetime | None
    ref_sha: str | None
    ref_age_secs: int | None
    detail: str | None


# ───────────────────────── responses ─────────────────────────


class WorkArtifactSummary(BaseORMSchema):
    """List-row shape — everything except the (potentially huge) body."""

    id: UUID
    organization_id: UUID | None
    created_by_user_id: UUID | None
    kind: str
    #: ``True`` when ``kind`` was set deliberately (operator/agent write or the
    #: ``PATCH .../kind`` door) and a heuristic re-scan may no longer move it.
    kind_locked: bool
    slug: str
    #: The stable, human-readable ID of a specification artifact
    #: (``REQ-0042``) — assigned once on create, never reused within the
    #: organization, ``None`` on every other kind. Find one with
    #: ``GET /plan-library?spec_ref=``.
    spec_ref: str | None
    title: str
    status: str
    content_sha256: str
    source_path: str | None
    source_repo: str | None
    work_unit_slug: str | None
    repos: list[str]
    intent_refs: list[str]
    authored_at: IsoDatetime | None
    captured_by: str
    #: Which coord tenant this artifact belongs to, and HOW that was
    #: established (``declared`` / ``derived_repo`` / ``derived_sole_binding``
    #: / ``ambiguous`` / ``unknown``). ``tenant_id: null`` beside
    #: ``tenant_source: "unknown"`` is "no attribution available" — UNKNOWN,
    #: never "no tenant". The pair is NOT part of identity in this phase.
    #:
    #: NO DEFAULT on ``tenant_source``, for the same reason as
    #: :class:`DivergentVariant`: every producer here is ``_summary(row)`` over
    #: a full ORM row, and the column is ``NOT NULL`` with a server default, so
    #: a default could only ever fire for a caller that built this by kwargs —
    #: which would then report a confident ``"unknown"`` nobody declared. This
    #: is the highest-traffic model on the route, so it is the one where that
    #: would matter most.
    tenant_id: UUID | None
    tenant_source: str
    current_version: int
    created_at: IsoDatetime
    updated_at: IsoDatetime
    #: The plan's routing difficulty. ``None`` on every non-plan kind, and on
    #: a plan not yet rated — UNRATED, never "low". The two axes and
    #: ``difficulty_source`` explain it; ``GET /plan-library/difficulty`` also
    #: serves the measured signals.
    difficulty: DifficultyLevel | None = None
    difficulty_conceptual: DifficultyLevel | None = None
    difficulty_implementation: DifficultyLevel | None = None
    difficulty_source: DifficultySource | None = None
    difficulty_rubric_version: int | None = None
    #: How current ``status`` can be taken to be — see :class:`StatusCurrency`.
    #: REQUIRED with no default: a default here would be a healthy-looking
    #: verdict nobody computed, which is the defect this field exists to close.
    status_currency: StatusCurrency


class WorkArtifactVersionRead(BaseORMSchema):
    """One immutable revision snapshot's metadata, never its body.

    One snapshot's body is served by ``GET /{id}/export?version_number=N``.
    """

    id: UUID
    document_id: UUID
    version_number: int
    content_sha256: str
    change_description: str | None
    created_by: str | None
    created_at: IsoDatetime


class WorkArtifactEdgeRead(BaseORMSchema):
    """One provenance edge, with the far end's identity denormalized in."""

    id: UUID
    from_id: UUID
    #: ``None`` for an OPEN ``spawned_followup`` — the surfaced work has no
    #: owning artifact yet. Every other relation always carries a target
    #: (``ck_work_artifact_edges_open_target``).
    to_id: UUID | None
    relation: str
    note: str | None
    created_by: str | None
    created_at: IsoDatetime
    #: Direction relative to the artifact being read.
    direction: Literal["outgoing", "incoming"]
    #: Identity of the artifact at the OTHER end, so a UI can render the
    #: graph without an N+1 fetch. ``None`` only if the peer vanished
    #: between the two reads.
    peer_kind: str | None = None
    peer_slug: str | None = None
    peer_title: str | None = None
    #: On a ``spawned_followup``: its state (``open`` / ``claimed`` / a
    #: resolution), anchors, size class and closure facts. ``None`` on every
    #: other relation — those carry none of it. A re-post that lands on an
    #: existing follow-up returns it here AS IT IS, resolved ones included.
    followup: FollowupFacts | None = None
    #: ``None`` for an edge exactly as first recorded; ``"corrected"`` once
    #: ``PUT /plan-library/edges/{edge_id}`` replaced its claim in place.
    source: Literal["corrected"] | None = None
    #: The LATEST correction: when, by whom, why.
    corrected_at: IsoDatetime | None = None
    corrected_by: str | None = None
    corrected_reason: str | None = None
    #: Every claim a correction replaced, oldest first: ``relation``, ``to_id``,
    #: ``note``, and the ``corrected_*`` of the correction that made that claim
    #: (null for the claim first recorded). ``None`` until corrected.
    corrected_replaced: list[dict[str, Any]] | None = None


class WorkArtifactEdgeCorrected(WorkArtifactEdgeRead):
    """``PUT /plan-library/edges/{edge_id}``'s answer: the edge as stored, plus
    whether THIS request wrote it.

    ``changed: false`` is an idempotent replay: the stored claim already equalled
    the request, nothing was written, and the request's ``reason`` was NOT
    recorded.
    """

    changed: bool


class WorkArtifactDetail(WorkArtifactSummary):
    """Single-artifact read: body + version log (metadata only) + edges BOTH ways.

    ``coord`` carries the linked work unit and its PR citations, with the same
    honesty flags ``/candidates`` uses — see :class:`CandidateCoordLink`. It is
    ALWAYS present (defaulting to ``work_unit_state: "unlinked"``) so a
    consumer never has to distinguish "the field is missing" from "there is no
    link", and it is ``unavailable`` rather than empty whenever coord could not
    be read. ``include_coord=false`` skips the fetch, which reports
    ``unavailable`` for a linked artifact — deliberately, because "we did not
    look" is not "there is nothing there".
    """

    body: str
    versions: list[WorkArtifactVersionRead]
    edges: list[WorkArtifactEdgeRead]
    coord: CandidateCoordLink = Field(default_factory=CandidateCoordLink)


class WorkArtifactUpsertResponse(BaseModel):
    """Upsert outcome.

    ``changed`` says whether THIS request moved anything on the head row —
    the body (a version bump and a snapshot) or only its metadata (``title``,
    ``status``, ``repos``, ``intent_refs``, ``work_unit_slug``,
    ``authored_at``, ``source_path``, ``captured_by``; no version bump). An
    omitted ``intent_refs`` keeps the stored list, so it never moves. A
    byte-identical re-post is the "304-equivalent" the plan asks for: ``changed=False``, the
    ``X-Artifact-Unchanged: true`` header and an ``ETag`` of the digest. A
    literal HTTP 304 is not used because 304 must carry no body and the
    caller still wants the current row back — notably ``current_version``,
    which it can then assert did NOT move.
    """

    changed: bool
    created: bool
    artifact: WorkArtifactSummary


class DivergentVariant(BaseORMSchema):
    """One of the conflicting copies in a divergence group."""

    id: UUID
    kind: str
    kind_locked: bool
    content_sha256: str
    source_repo: str | None
    source_path: str | None
    title: str
    status: str
    current_version: int
    updated_at: IsoDatetime
    #: How this copy got into the store — ``runner_scan`` / ``agent`` /
    #: ``operator`` (the row's ``captured_by`` column). ``None`` only if a
    #: projection ever omits it, and then it is UNKNOWN, not a default.
    captured_by: str | None = None
    #: Which coord tenant this copy names, and how that was established.
    #: Present on every variant so a reader of ``groups`` can SEE that an
    #: apparent content divergence is really a cross-tenant collision.
    #:
    #: NO DEFAULTS, deliberately. Every producer validates a full ORM row
    #: today, so a default would never fire — and if a future caller hands in
    #: a partial one, this must fail loudly rather than report a confident
    #: ``"unknown"`` nobody declared. Same policy as
    #: ``tests/test_plan_library_export_headers.py``'s ``_Row`` stub.
    tenant_id: UUID | None
    tenant_source: str


class DivergentGroup(BaseModel):
    """A ``(kind, slug)`` whose copies do not agree on content."""

    kind: str
    slug: str
    variant_count: int
    variants: list[DivergentVariant]


class KindForkGroup(BaseModel):
    """A ``(slug, source_repo)`` whose copies disagree on ``kind``.

    A DIFFERENT failure from :class:`DivergentGroup`, which groups by
    ``(kind, slug)`` and therefore cannot see a fork whose whole
    distinguishing feature is that the kinds differ. This is the class the
    kind-lock fix prevents going forward and that the scan-safe upsert now
    refuses to resolve (it 409s instead of picking a winner), so it is
    reported here rather than left invisible.

    ``resolvable`` is ``True`` when exactly one variant is ``kind_locked`` —
    the scanner can then unambiguously prefer that row and the fork will heal
    itself. ``False`` means an operator must pick, via ``PATCH .../kind``.

    ``family`` names which kind family forked: ``"spec"`` (the specification
    kinds) or ``"plan"`` (every other kind). Kinds are counted within one
    family, so a key forked in BOTH families is two groups sharing
    ``(slug, source_repo)``; ``family`` is what tells them apart.
    """

    slug: str
    source_repo: str | None
    family: Literal["spec", "plan"]
    kinds: list[str]
    variant_count: int
    resolvable: bool
    variants: list[DivergentVariant]


class ContestedTenantRow(BaseModel):
    """One artifact whose tenancy is CONTESTED — two tenants wrote the same row.

    A THIRD failure class, structurally distinct from both siblings above and
    reported under its own key.

    **Why a row and not a group.** ``uq_work_artifacts_identity`` is UNIQUE
    over ``(organization, kind, slug, source_repo)``, so two tenants' copies
    of one stem CANNOT coexist as two rows — they arrive as two writes to ONE
    row, in turn, each overwriting the last. That is why the fusion was
    silent, and why no query over the stored corpus could find it: the
    evidence is destroyed by the act. The collision is therefore detected at
    the WRITE and recorded as ``tenant_source = "ambiguous"``.

    A :class:`DivergentGroup` is one document captured twice and is disposed
    of by picking a winner; this is one row two tenants both claim, and
    picking a winner takes it from the other. Never fold them. The two copies
    may have been byte-identical: the flag records the shared identity, not
    that a body was overwritten.

    ``tenant_id`` is the tenant that wrote LAST — the same writer that won the
    body. It is reported so the row is identifiable, NOT as an answer to
    "whose is this": ``tenant_source: "ambiguous"`` is that answer, and it
    says the question is open.

    Plan
    ``2026-09-22-the-plan-corpus-has-no-tenant-axis-so-a-multi-bound-device-cannot-scope-its-plans``
    Phase 3. This is the measurement Phase 4's identity re-key is gated on.
    """

    id: UUID
    kind: str
    slug: str
    source_repo: str | None
    tenant_id: UUID | None
    #: Always ``"ambiguous"`` for a row in this list — carried anyway so the
    #: row is self-describing, because the docstring above tells the reader
    #: that this field, not ``tenant_id``, is the answer to "whose is this".
    #: A pointer to a field the model does not expose is not a pointer.
    tenant_source: str
    updated_at: IsoDatetime


class DivergentResponse(BaseModel):
    """All divergence groups visible to the caller."""

    groups: list[DivergentGroup]
    total: int
    #: Same-slug/different-kind forks. Additive: ``groups``/``total`` keep
    #: their phase-1 meaning exactly.
    kind_forks: list[KindForkGroup] = Field(default_factory=list)
    #: Artifacts whose tenancy is contested — two coord tenants wrote the
    #: same row. Additive; never folded into ``groups``.
    contested_tenants: list[ContestedTenantRow] = Field(default_factory=list)
    #: How many rows in scope have had NO tenant attributed to them at all
    #: (``tenant_source == 'unknown'``). **Read this before reading an empty
    #: ``contested_tenants`` as clean.** A corpus that has not yet been
    #: re-pushed under the Phase 2 write path is entirely ``unknown``, so no
    #: write has asserted a tenant and none can have contested one: the empty
    #: list means "for want of DATA", not "for want of collisions". UNKNOWN,
    #: never a clean bill of health, and the Phase 4 re-key does not open on
    #: it.
    #:
    #: NO DEFAULT, matching ``total`` above: a count that silently reads 0
    #: because a producer forgot to pass it is the exact failure this field
    #: exists to prevent on the list beside it.
    #:
    #: ``ambiguous`` is deliberately NOT counted here, although it is also
    #: "no usable tenant". A contested row HAS a tenant attributed (the last
    #: writer's) and is already enumerated in ``contested_tenants``; counting
    #: it twice would make the two populations overlap, so this number could
    #: not be differenced against that list to recover the genuinely
    #: un-measured count — and inflating "not yet measured" with rows that
    #: HAVE been measured is the opposite of what this field is for.
    tenant_unattributed_count: int
    #: How many contested rows exist in scope, which is NOT
    #: ``len(contested_tenants)`` when the list was capped. Emitted
    #: unconditionally and with no default, like ``total`` beside it: this is
    #: the one report whose whole job is "do not read an absence as clean", so
    #: a silently truncated list — or a count that defaulted to 0 — would
    #: defeat it.
    contested_tenant_total: int
    kind_fork_total: int = 0


# ─────────────────── capture health (Phase 5) ───────────────────


class CaptureDoorHealth(BaseModel):
    """One capture door's contribution to the corpus.

    ``count`` alone cannot answer "is the agent door being used?" — a door
    that fed 40 artifacts and then went quiet in March looks identical to a
    live one. ``last_touched_at`` is the field that separates them.

    It is ``max(updated_at)``, i.e. LAST TOUCHED, not last captured: a kind
    correction bumps it without any capture. Named for what it measures.
    """

    #: ``runner_scan`` / ``agent`` / ``operator`` — or an unrecognised value,
    #: if the CHECK constraint ever grows a member this build has not heard of.
    captured_by: str
    count: int
    #: ``True`` when this door is one of the three the schema knows about.
    #: A ``False`` here means the corpus contains a door this build does not
    #: recognise — worth showing rather than quietly bucketing as "other".
    known: bool = True
    first_at: IsoDatetime | None = None
    last_touched_at: IsoDatetime | None = None


class CaptureHealthResponse(BaseModel):
    """Corpus census by capture door.

    Every door in :data:`CapturedBy` appears, **including the ones with zero
    artifacts**. That is the point of the panel: "the agent door has written
    nothing" is the finding, and a door that is simply missing from the list
    reads as an absent feature rather than an unused one.
    """

    total: int
    doors: list[CaptureDoorHealth]
    #: ``max(updated_at)`` across every door — the corpus's freshness in one
    #: figure, beside the census. ``null`` on an empty corpus.
    newest_updated_at: IsoDatetime | None = None


# ───────────────────── list page + corpus health ─────────────────────


class CorpusHealth(BaseModel):
    """What the corpus this page was drawn from actually holds.

    ``2026-08-27-plan-corpus-read-path-is-dark`` design decision D1: a read
    path that cannot report its own health is not a read path. Without this
    block a ``200`` with ``items: []`` was two indistinguishable sentences —
    "no such plan" and "the corpus holds no plans at all" (the body sync
    is opt-in and its off-state is unlogged, so the second was the live
    state on the operator box for weeks). With it, ``plan_count: 0`` beside
    an empty page says which, and ``newest_updated_at`` says how long ago the
    corpus last moved.

    Every figure is org-scoped like the page, and UNFILTERED by the page's
    own query: the caller's filter is what they asked about, this is what
    they asked it of. ``capture`` is the ``/capture-health`` census from the
    SAME query and the same builder, so the two apply one rule to one census
    (two reads can still differ by when they happen).
    """

    #: Every artifact in scope, all kinds.
    artifact_count: int
    #: ``kind == "plan"`` only — the number the by-stem probes care about.
    plan_count: int
    #: ``max(updated_at)`` in scope; ``null`` on an EMPTY corpus, never an
    #: epoch. Last TOUCHED, not last captured (see ``CaptureDoorHealth``).
    newest_updated_at: IsoDatetime | None = None
    capture: CaptureHealthResponse
    #: How far the directories FEEDING this corpus are from their default
    #: branch, one judged reading per reporting device plus a per-source
    #: roll-up — ``GET /plan-library/scan-roots``, from the same builder
    #: (plan ``2026-09-11-the-plan-corpus-scan-root-does-not-report-its-own-drift``).
    #: ``plan_count`` says what the corpus holds; this says whether its feeders
    #: are current. ``state: "unknown"`` with no rows means no device has
    #: reported — never "every feeder is current".
    scan_roots: ScanRootListResponse


class WorkArtifactListResponse(BoundedReadMeta):
    """A page of list rows, plus the health of the corpus it was drawn from.

    A keyset walk, newest-CAPTURED first (``created_at DESC, id DESC`` — the
    immutable capture time, never ``updated_at``, which every upsert moves).
    The bounded-read keys describe ``items``: ``total`` is exact from this
    page's start, ``truncated`` is ``total > shown``, and ``next_cursor`` is
    passed back as ``cursor``. That holds for ``?q=`` searches too — a search
    page that filled up says so, and a content search with ``truncated: true``
    is not evidence of absence.

    ``corpus_health`` is reported on EVERY page, filtered or not, so an
    empty ``items`` can always be read against ``plan_count`` — a zero on a
    frozen corpus and a zero on a real absence are different findings.
    """

    model_config = ConfigDict(json_schema_serialization_defaults_required=True)

    items: list[WorkArtifactSummary]
    #: Named so a consumer can assert it did not silently change.
    ordering: Literal["newest_captured_first"] = "newest_captured_first"
    corpus_health: CorpusHealth
    #: The level → model maps, served on every page so a consumer routing on
    #: an item's ``difficulty`` reads the map in the same call. One map per
    #: organization (operator-editable, ``GET/PUT /plan-library/model-routing``),
    #: so envelope-level rather than per item; byte-identical to
    #: ``/candidates`` and ``/difficulty``. See :class:`PlanDifficultyResponse`.
    model_tiers: dict[str, str]
    model_selectors: dict[str, str]
    model_selector_vocabulary: str


# ─────────────────── candidate selection (Phase 6) ───────────────────
#
# Design decision D6: these models carry the ranking INPUTS and NOTHING that
# ranks. There is deliberately no criticality/priority/weight/score field
# anywhere below — the plan is explicit that a hardcoded score would be "a
# guess frozen into SQL". The agent reading this payload does the ranking.


class CandidatePromptLink(BaseModel):
    """One producer in the prompt chain that led to a plan.

    Reached by walking ``authored_plan`` / ``feeds`` / ``produced_report``
    edges BACKWARDS from the plan. ``depth`` 1 is the artifact that directly
    produced it; higher numbers are further upstream.
    """

    id: UUID
    kind: str
    slug: str
    title: str
    relation: str
    depth: int


class CandidateDependency(BaseModel):
    """A ``depends_on`` target that is NOT in a terminal state."""

    id: UUID
    kind: str
    slug: str
    title: str
    status: str


class PlanCandidate(BaseModel):
    """One unshipped plan with its ranking INPUTS attached.

    No score. See the section comment above.

    A candidate comes from EITHER layer of the corpus — an
    ``agent.work_artifacts`` row, a non-terminal ``coord.work_units`` row, or
    both — and ``document_state`` is what says which. Read it before reading
    any of the document-layer fields below: on a row that has no artifact,
    those fields are not observations.
    """

    #: The backing artifact's id, or ``None`` for a candidate that exists only
    #: as a coord work unit (``document_state`` ``unsynced``/``absent``). There
    #: is nothing to give it an id from — inventing one would make a phantom
    #: addressable — so the body routes (``GET /plan-library/{id}``,
    #: ``…/{id}/export``) simply do not apply to those rows; resolve them by
    #: ``source_path`` instead.
    id: UUID | None = None
    kind: str
    #: Always ``False`` on a work-unit-only row: ``kind_locked`` is a property
    #: of an artifact row, and there is none.
    kind_locked: bool
    slug: str
    title: str
    status: str
    repos: list[str] = Field(default_factory=list)
    #: Empty on a work-unit-only row — the citation is a property of the
    #: artifact row, and there is none.
    intent_refs: list[str] = Field(default_factory=list)
    source_repo: str | None = None
    source_path: str | None = None
    work_unit_slug: str | None = None
    authored_at: IsoDatetime | None = None
    created_at: IsoDatetime
    #: When the library last saw a change to this artifact — or, on a
    #: work-unit-only row, coord's ``updated_at`` for the unit.
    last_touched: IsoDatetime
    #: Days since ``authored_at`` (falling back to ``created_at``) — the same
    #: timestamp the default ordering uses, exposed so the agent can weigh it.
    #: A work-unit-only row measures it from the same timestamp ITS half of the
    #: ordering uses, ``coalesce(first_in_progress_at, created_at)``.
    age_days: float
    #: Derived from the DOCUMENT layer's ``depends_on`` edges. Empty on a row
    #: with ``document_state`` other than ``present`` — there are no edges to
    #: walk, so that empty list is UNKNOWN, **not** "this plan is unblocked".
    #: coord's own ``metadata.depends_on`` is deliberately not folded in here:
    #: it names slugs, and "unmet" is a judgement about the target's status
    #: that only the artifact rows can support.
    unmet_depends_on: list[CandidateDependency] = Field(default_factory=list)
    #: Same reading as ``unmet_depends_on``: provenance edges are document-layer
    #: data, so this is empty-because-unlooked-at on a work-unit-only row.
    prompt_chain: list[CandidatePromptLink] = Field(default_factory=list)
    coord: CandidateCoordLink
    #: **Additive.** Which layer(s) this candidate came from — see
    #: :data:`DocumentState`. Defaults to ``present`` so an artifact-backed row
    #: (every row this route emitted before the union) is unchanged.
    document_state: DocumentState = "present"
    #: **Additive.** The backing plan's difficulty rating — the model tier a
    #: sweep should route this candidate to. ``None`` when there is no artifact
    #: (``document_state`` other than ``present``: there is no body to rate),
    #: which is UNRATED, not "low".
    difficulty: DifficultyLevel | None = None
    difficulty_conceptual: DifficultyLevel | None = None
    difficulty_implementation: DifficultyLevel | None = None
    difficulty_source: DifficultySource | None = None
    #: The backing artifact's ``sha256(body)`` — what a byte comparison against
    #: the ref needs without a second read per row. ``None`` on a work-unit-only
    #: row (there is no body). Required key, no default.
    content_sha256: str | None
    #: How current ``status`` can be taken to be — see :class:`StatusCurrency`.
    #: ``None`` on a work-unit-only row, where ``document_state`` already says
    #: there is no artifact whose currency could be judged. Required key, no
    #: default.
    status_currency: StatusCurrency | None


# ─────────────── difficulty map ───────────────


class PlanDifficultyItem(BaseModel):
    """One plan's rating, keyed the ways a consumer joins it.

    ``work_unit_slug`` is the join key onto coord's work units (the
    ``/admin/coord/plans`` console); ``slug`` is the artifact's own stem, which
    the scanner writes identically for a plan. Both are served because a
    hand-POSTed row may carry no ``work_unit_slug``.
    """

    id: UUID
    slug: str
    work_unit_slug: str | None = None
    source_repo: str | None = None
    difficulty: DifficultyLevel
    difficulty_conceptual: DifficultyLevel
    difficulty_implementation: DifficultyLevel
    difficulty_source: DifficultySource
    difficulty_rubric_version: int
    #: The measured inputs (phases, repos, file_paths, lines,
    #: concept_families, deliberation_markers, the two axis scores and the
    #: computed level) — for an explanation, not for routing.
    difficulty_signals: dict[str, object] = Field(default_factory=dict)


class PlanDifficultyResponse(BaseModel):
    """Every rated plan in the caller's scope — not paged: the console joins
    it onto a coord window of up to 500 work units, and a row is ~300 bytes.

    ``count`` is ``len(items)``. ``rerated`` is how many rows THIS read rated
    before answering (non-zero once after a deploy or a rubric bump). A plan
    row that is still unrated is left OUT of ``items`` — absent here means
    "no rating", which the console renders as unrated, never as "low".
    ``model_tiers`` maps each level to the model tier it routes to, served so
    every consumer names the same models. It is DISPLAY COPY — never parse it —
    derived from ``model_selectors``, so the two always agree. Both are the
    caller's organization's map as the operator set it on
    ``PUT /plan-library/model-routing``, each level defaulting to the shipped
    map when no row names it.
    ``model_selectors`` is the machine-readable twin: each level's harness
    selector, in the vocabulary ``model_selector_vocabulary`` names (the Claude
    Code Agent tool's ``model`` values). A consumer whose harness does not
    match that vocabulary treats the selector map as absent. All three are
    served, byte-identical, on ``GET /plan-library`` and
    ``/plan-library/candidates`` too.
    """

    items: list[PlanDifficultyItem]
    count: int
    rerated: int
    #: Plans in scope still unrated (or rated under an older rubric) after
    #: this read's capped pass. Non-zero right after a deploy: they are OMITTED
    #: from ``items`` until a later read rates them, so a consumer re-reads.
    #: ``None`` when the pass failed (see ``rerate_failed_reason``).
    rerate_pending: int | None = None
    #: Set when the re-rating pass FAILED. ``items`` is then what was stored
    #: before this read: a plan missing from it is UNRATED-because-the-rating-
    #: failed, and a rating may be from an older rubric (its
    #: ``difficulty_rubric_version`` says which).
    rerate_failed_reason: str | None = None
    rubric_version: int
    model_tiers: dict[str, str]
    model_selectors: dict[str, str]
    model_selector_vocabulary: str


# ─────────────── model routing (operator-editable) ───────────────
#
# Plan ``2026-10-08-operator-editable-model-family-per-plan-difficulty``.

#: The model families an operator may route a level to — the
#: ``claude_code_agent_tool_v1`` selector vocabulary. Pinned against
#: ``app.models.plan_model_route.MODEL_FAMILIES`` (the CHECK's source) by
#: ``tests/test_plan_model_routing.py``.
ModelFamily = Literal["fable", "opus", "sonnet", "haiku"]


class ModelRoutingUpdate(BaseModel):
    """``PUT /plan-library/model-routing`` — the FULL map, one family per level.

    Every level is required and an unknown key is refused, so a save is always
    a whole, explicit map: there is no partial write whose omitted levels mean
    either "keep" or "reset" depending on who reads the code.
    """

    model_config = ConfigDict(extra="forbid")

    high: ModelFamily
    medium: ModelFamily
    low: ModelFamily


class ModelFamilyOption(BaseModel):
    """One family the console offers, with the copy ``model_tiers`` serves for it."""

    family: str
    display: str


class ModelRoutingResponse(BaseModel):
    """The caller's organization's routing map, as STORED and as SERVED.

    ``model_selectors`` / ``model_tiers`` / ``model_selector_vocabulary`` are
    exactly what ``GET /plan-library``, ``/candidates`` and ``/difficulty``
    serve this caller. ``sources`` says, per level, whether a stored row or the
    shipped default answered (``default_selectors``). ``can_edit`` is false for
    a principal with no personal organization: that scope is the shared NULL
    bucket, which reads the defaults and refuses a write (409).
    """

    model_selectors: dict[str, str]
    model_tiers: dict[str, str]
    model_selector_vocabulary: str
    sources: dict[str, Literal["stored", "default"]]
    default_selectors: dict[str, str]
    families: list[ModelFamilyOption]
    updated_at: IsoDatetime | None = None
    updated_by_user_id: UUID | None = None
    can_edit: bool


# ─────────────── open follow-ups (Phase 7) ───────────────
#
# The one-ended ``spawned_followup`` edge, read back — :class:`OpenFollowup`
# and :class:`OpenFollowupResponse` live in ``app.schemas.plan_library_followups``
# with the rest of the follow-up family (closure states and anchors, plan
# ``2026-10-10-small-followups-are-recorded-but-nothing-burns-them-down``).
# ``open_followups`` below embeds the queue row.


class PlanCandidateResponse(BoundedReadMeta):
    """A page of candidates plus the honesty flags for the whole read.

    The bounded-read keys describe ``items``: a keyset walk over BOTH arms'
    immutable ``(created_at, id)``, oldest first; ``next_cursor`` is passed
    back as ``cursor``. ``bound_kind`` is ``exact`` (``total`` from this
    page's start) unless the coord work-unit walk hit its page cap
    (``work_unit_population_state: "truncated"``) — then the population is a
    lower bound and the page reads ``at_least`` (more rows were read than
    shown) or ``unknown`` (``truncated: null``: everything read is shown, and
    nothing proves the population whole)."""

    model_config = ConfigDict(json_schema_serialization_defaults_required=True)

    items: list[PlanCandidate]
    #: The stable default ordering, named so a consumer can assert it did not
    #: silently become something else. There is no alternative ordering and no
    #: scoring pass. Oldest CAPTURED first: the walk is on ``created_at``,
    #: which never moves (``authored_at`` is rewritten by the upsert, so it
    #: could not key a cursor); each row's ``age_days`` still reads from its
    #: authored / first-in-progress anchor.
    ordering: Literal["oldest_captured_first"] = "oldest_captured_first"
    #: ``False`` when ANY coord read degraded on this page. Per-row detail is
    #: in each item's ``coord`` block.
    coord_available: bool = True
    #: **Additive.** Whether the union's work-unit arm ran — see
    #: :data:`WorkUnitPopulationState`. ``unavailable`` means ``total`` counts
    #: the DOCUMENT layer only, which on this fleet has been a ~2% view of the
    #: addressable corpus; it is UNKNOWN, never "coord has no work units".
    #: ``truncated`` means the coord half is a lower bound (see the class doc).
    work_unit_population_state: WorkUnitPopulationState = "included"
    #: Why the population arm degraded, when it did. Free-form, for the
    #: operator; ``None`` whenever the arm ran.
    work_unit_population_reason: str | None = None
    #: **Additive (Phase 7).** Work that has no plan yet — open
    #: ``spawned_followup`` edges, oldest first, bounded by the same ``limit``
    #: the candidate page uses. Always the FIRST page of the follow-up walk;
    #: ``open_followup_total`` says how many exist and
    #: ``GET /plan-library/followups`` walks the rest. "What should I pick up next" is not answerable
    #: from ``items`` alone: an unwritten follow-up is not an artifact, so it
    #: can never appear there, and before this field it was invisible to the
    #: only read whose job is answering that question. ``items`` keeps its
    #: shape exactly.
    open_followups: list[OpenFollowup] = Field(default_factory=list)
    #: Unpaged count of open follow-ups, so a truncated ``open_followups``
    #: never reads as the whole queue.
    open_followup_total: int = 0
    #: The same block every ``GET /plan-library`` page carries, so a consumer
    #: ranking these candidates learns in the same read whether the corpus
    #: they came from is complete and whether its feeders are current. Covers
    #: the WHOLE corpus, not this page. ``null`` — with the reason beside it —
    #: when the block could not be read: it is report-only on this route, so a
    #: failed read never fails the candidates, and null is UNKNOWN, not healthy.
    corpus_health: CorpusHealth | None
    #: Why ``corpus_health`` is null (a ``read_failed:`` line naming only the
    #: error class); null whenever the block was read.
    corpus_health_unavailable_reason: str | None
    #: **Additive.** The level → model maps, so a sweep routing on each
    #: item's ``difficulty`` reads the map on the read it already makes rather
    #: than pinning one in its own skill file. Envelope-level (corpus
    #: constants); byte-identical to ``GET /plan-library`` and ``/difficulty``.
    #: See :class:`PlanDifficultyResponse` for the display-vs-selector split.
    model_tiers: dict[str, str]
    model_selectors: dict[str, str]
    model_selector_vocabulary: str


# ───────── three-way status reconciliation (Phase 4) ─────────
#
# Plan ``2026-09-03-plan-status-three-way-reconciler-surface``. Three writers
# share one fact — "is this plan done?" — and none of them reads the others:
#
#   axis A — coord ``work_units.status``, the STORED column.
#   axis B — the plan DOCUMENT's status stamp.
#   axis C — coord's DERIVED ``delivery`` verdict, re-derived per read.
#
# The classification is the vendored, digest-pinned cascade in
# ``app/services/plan_status`` — one spec shared with the qontinui-dev-notes
# reconciler. These models only carry it; they never re-derive it, and in
# particular ``evidence_complete`` is coord's own field, forwarded (D4).
#
# The ONE thing that differs between the two surfaces is where axis B came
# from, and each declares it. Here it is the ARTIFACT STORE, which is
# materially weaker than the git ref the dev-notes reconciler reads: it is
# sparse and it can be silently FROZEN (``QONTINUI_PLAN_LIBRARY_SYNC`` /
# the tenant ``plan_capture`` dial). A comparator whose document axis reads an
# empty store manufactures fleet-wide FALSE AGREEMENT — the exact defect this
# plan exists to close — so the source is stated on every response and a row
# whose document axis is incomplete can never reach an AGREE class.

#: Where axis B came from. A closed set with one member TODAY, spelled as a
#: ``Literal`` rather than a bare ``str`` so a second source (a git ref, say)
#: has to be added deliberately and shows up in the OpenAPI schema.
DocumentAxisSource = Literal["artifact_store"]

#: The three groups the twelve classes fall into.
#:
#: ``unknown`` is a FIRST-CLASS verdict, never a residual (D3): it means an
#: axis could not be read, or a joined side is absent. It is deliberately not
#: folded into ``disagree`` — "the record is wrong" and "we could not tell"
#: demand opposite responses.
ReconciliationVerdict = Literal["agree", "disagree", "unknown"]

#: Which rows had axis C computed. Settled in Phase 0.1 of the plan, not here:
#: coord's delivery door is per-unit (0.145 s median / 0.192 s p95 measured
#: over 1421 units ≈ 4.5 min), and a web request cannot make that many
#: sequential calls. So axis C is computed for the PAGE being returned, and
#: every off-page row classifies ``UNKNOWN_AXIS_UNREADABLE`` rather than being
#: silently omitted from the denominator.
AxisCScope = Literal["page"]


#: coord's derived ``status_class`` wire vocabulary — five members, exhaustive.
#: FORWARDED from coord's work-unit list row (``WorkUnitRow::status_class``,
#: computed by coord's ``work_unit_status_class::classify``) — never derived
#: web-side, so there is no second copy of coord's word list to drift.
ReconciliationStatusClass = Literal[
    "free_known", "attested", "derived", "off_vocabulary", "unset"
]

#: coord's ``work_unit_custody::Custody`` states, exactly as it emits them.
ReconciliationCustodyState = Literal["sole", "declared", "ambiguous", "unresolved"]


class ReconciliationCustody(BaseModel):
    """Who holds a live session's device, as coord resolved it.

    Forwarded from coord's ``custody`` object (``work_unit_custody.rs``); never
    derived here.

    * ``sole`` — exactly one live session on the device in this tenant.
      ``session_name`` is its display name, and ``None`` there means the
      session has NO name — not that the name is unknown.
    * ``declared`` — the live session's ``coord.agent_status`` row is STAMPED
      with its writer's session, so ``session_id`` names the declarer exactly
      — even on a device hosting several live sessions, since the stamp is
      not a guess. coord emits it INSTEAD of ``sole``/``ambiguous`` for a
      stamped row. ``session_name`` ``None`` is an UNNAMED session, as on
      ``sole``.
    * ``ambiguous`` — ``live_session_count`` (≥ 2) sessions share the device,
      so naming any one would be a guess. Render "N sessions".
    * ``unresolved`` — coord could not establish custody (a failed count, a
      race, or a session in another tenant). UNKNOWN, never "nobody".

    A custody object coord sent in a state this model does not recognise is
    dropped to ``None`` on the session row (UNKNOWN) rather than coerced.
    """

    state: ReconciliationCustodyState
    session_name: str | None = None
    #: The declaring session's id — set only on ``declared``.
    session_id: UUID | None = None
    live_session_count: int | None = None


class ReconciliationLiveSession(BaseModel):
    """One non-expired ``coord.agent_status`` row naming this unit's slug.

    A session drops out within ``STATUS_TTL`` of its last heartbeat, not when
    it ends — compare ``expires_at``, never read membership as proof of life.
    """

    device_id: str
    correlation_topic: str | None = None
    updated_at: IsoDatetime | None = None
    expires_at: IsoDatetime | None = None
    #: ``None`` when custody was not resolved for this page (not requested, an
    #: older coord, or a state this model does not recognise) — UNKNOWN.
    custody: ReconciliationCustody | None = None


class ReconciliationAxisA(BaseModel):
    """Axis A — coord's STORED ``work_units.status``.

    ``present`` is "a coord work unit exists for this stem". ``status`` is as
    OPAQUE here as everywhere else in this module: coord accepts an
    off-vocabulary status deliberately (its Free transition tier), so a word in
    no vocabulary reads as OPEN rather than as an error.

    ``status_class`` is that status's derived class (coord's five-member
    vocabulary), forwarded verbatim from coord's list row. It is ``None``
    (UNKNOWN) when axis A is unreadable, no unit exists for the stem, coord's
    row omitted the field or carried a word outside the five, or the row
    carried no ``status`` string at all — a missing status is never given a
    confident class.

    ``vet_state`` / ``vet_checked_at`` are coord's derived vet-freshness
    verdict for the unit (``fresh`` / ``moved`` / ``gone`` / ``none``),
    forwarded from coord's list row. ``None`` is UNKNOWN — never checked, a
    coord that predates the field, or an unreadable freshness surface — and
    never "fresh".

    ``live_sessions`` / ``custody_resolved`` are populated only when the
    request asked for ``include_custody``. ``live_sessions`` is ``None`` when
    not requested or when coord did not answer the field for this unit
    (UNKNOWN); ``[]`` is a real zero. ``custody_resolved`` is whether coord
    echoed ``resolve_session_names: true`` on every page it read — ``False``
    means an older coord (or a failed live-session join) on at least one page,
    and EVERY ``custody`` in the response is then ``None``, including those
    from pages that did echo, so no row reads as resolved when the read as a
    whole was not; the ``live_sessions`` rows themselves are kept. ``None``
    means custody was not requested.
    """

    readable: bool
    present: bool
    status: str | None = None
    status_class: ReconciliationStatusClass | None = None
    vet_state: str | None = None
    vet_checked_at: IsoDatetime | None = None
    live_sessions: list[ReconciliationLiveSession] | None = None
    custody_resolved: bool | None = None
    unreadable_reason: str | None = None


class ReconciliationAxisB(BaseModel):
    """Axis B — the plan document's status stamp, **from the artifact store**.

    ``source`` is stated on the axis as well as on the response because this
    is the half that differs from the qontinui-dev-notes reconciler, which
    reads the body off ``origin/main`` of the plans repo. Here there is no git
    checkout, so the document layer is ``agent.work_artifacts``.

    ``complete`` is ``document_state == "present"`` and nothing else. When it
    is ``False`` there is no document to compare and the row is UNKNOWN — the
    route refuses to emit any other verdict for such a row.
    """

    source: DocumentAxisSource = "artifact_store"
    readable: bool
    present: bool
    #: The scanner's parsed status word, verbatim from the artifact row.
    status: str | None = None
    #: ``ok`` | ``off_vocabulary`` | ``no_status_block`` — the same three
    #: values ``lint-plan-status.py --vocab=adapter --json`` emits, derived
    #: here from the stored status because the artifact store holds the parsed
    #: word rather than the linter's verdict.
    classification: str | None = None
    #: Does any line of the body satisfy the runner adapter's byte-exact
    #: ``> **Status:`` test? Computed only for rows whose body this request
    #: actually loaded — the PAGE — and ``None`` (UNKNOWN) elsewhere. ``None``
    #: is neutral in the cascade; only an explicit ``False`` is a finding.
    adapter_readable: bool | None = None
    document_state: DocumentState
    complete: bool
    unreadable_reason: str | None = None
    #: How many artifact rows share this stem. ``>1`` is a divergent copy
    #: (``GET /plan-library/divergent`` is the surface for that); the newest is
    #: the one compared, and the count is carried so the collapse is visible
    #: rather than silent.
    variant_count: int = 1


class ReconciliationAxisC(BaseModel):
    """Axis C — coord's DERIVED ``delivery`` verdict. Never re-derived here.

    ``{shipped, evidence_complete, evidence_gaps}`` exactly as coord's by-slug
    door emitted it (D4: ONE field name, ONE predicate, ONE place — web does
    not recompute degradation from citations' ``merged`` flags).

    **Read ``evidence_complete`` BEFORE ``shipped``.** When it is ``False``,
    ``shipped: false`` means coord COULD NOT ESTABLISH delivery — UNKNOWN, not
    "undelivered". The cascade encodes that mechanically: ``EVIDENCE_INCOMPLETE``
    precedes every arm that reads ``shipped``.

    ``evidence_gaps`` is carried VERBATIM and never collapsed to a count or a
    boolean; it is the only place two of coord's three modelled gaps are
    visible at all.
    """

    readable: bool
    present: bool
    shipped: bool | None = None
    evidence_complete: bool | None = None
    evidence_gaps: list[str] = Field(default_factory=list)
    citation_count: int | None = None
    unreadable_reason: str | None = None
    #: Whether this request actually asked coord about this row. ``False`` on
    #: every off-page row — see :data:`AxisCScope`.
    computed: bool = False


class ReconciliationRow(BaseModel):
    """One plan stem, its three axis readings, and the resulting class."""

    #: The plan stem — the identifier every other surface joins on
    #: (``Depends-On:``, the ``Plan: <stem>`` PR marker, plan filenames).
    slug: str
    title: str | None = None
    #: The backing artifact's id, or ``None`` when the document layer has
    #: never captured this stem. There is nothing to give it an id from.
    artifact_id: UUID | None = None
    source_repo: str | None = None
    source_path: str | None = None
    document_state: DocumentState
    #: ``document_state == "present"``. Hoisted onto the row because it is the
    #: flag a consumer must read before trusting any comparison on it.
    document_axis_complete: bool
    axis_a: ReconciliationAxisA
    axis_b: ReconciliationAxisB
    axis_c: ReconciliationAxisC
    #: One of the twelve members of the vendored ``CLASS_ORDER``.
    classification: str
    verdict: ReconciliationVerdict
    #: A plain sentence naming the values that decided the class, so an
    #: operator does not have to re-derive the verdict from the axes.
    reason: str


class ReconciliationFacets(BaseModel):
    """The D3 honesty block: exhaustive facets, a denominator, a blind-spot flag.

    Modelled on coord's ``coord_memory_overview`` contract:

    * ``by_class`` carries **every** member of the cascade INCLUDING the zeros,
      so "no rows of class X" is a stated fact rather than an absence;
    * ``by_verdict`` likewise carries all three groups including zeros;
    * ``denominator`` is explicit and ``sum(by_class) == sum(by_verdict) ==
      denominator``;
    * ``corpus_complete`` is ``False`` for a partial read, as an explicit blind
      spot, and ``corpus_incomplete_reasons`` names each one.

    The denominator is the WHOLE population, not the page: an off-page row is
    classified ``UNKNOWN_AXIS_UNREADABLE`` and counted, never omitted.
    """

    denominator: int
    by_class: dict[str, int]
    by_verdict: dict[str, int]
    corpus_complete: bool
    #: Empty iff ``corpus_complete``. Each entry names one blind spot in plain
    #: words — an unread axis, a truncated population, a frozen document layer.
    corpus_incomplete_reasons: list[str] = Field(default_factory=list)


class ReconciliationResponse(BoundedReadMeta):
    """A page of reconciled plan stems plus the honesty flags for the read.

    The bounded-read keys describe ``items``: a keyset walk over each stem's
    immutable position (see ``ordering``); ``total`` counts the stems from
    this page's start, and ``next_cursor`` is passed back as ``cursor``. The
    WHOLE population's size is ``facets.denominator`` — the denominator the
    facets are over, not a page count. When ``q`` is set both describe the
    FILTERED population."""

    model_config = ConfigDict(json_schema_serialization_defaults_required=True)

    items: list[ReconciliationRow]
    #: The ``q`` filter this page answered, echoed verbatim; ``None`` when the
    #: request carried none. A consumer reads it to tell a filtered
    #: denominator from the whole corpus.
    q: str | None = None
    #: The stable default ordering, named so a consumer can assert it did not
    #: silently become something else. A stem's position is derived from the
    #: stem ALONE — its ``YYYY-MM-DD`` prefix (plan stems are date-prefixed),
    #: then a uuid5 of the stem as the tiebreak — so it is immutable and the
    #: walk is chronological by authoring day. Within one day the order is
    #: stable but not alphabetical.
    ordering: Literal["stem_date_asc"] = "stem_date_asc"
    #: **Stated on every response.** Axis B here is the artifact store, not a
    #: git ref — see :class:`ReconciliationAxisB`.
    document_axis_source: DocumentAxisSource = "artifact_store"
    #: ``True`` only when EVERY row in the denominator has an artifact behind
    #: it. ``False`` is the frozen/sparse document layer showing through, and
    #: it is the flag that stops this surface from being read as agreement.
    document_axis_complete: bool
    #: How many rows in the denominator carry a document. With
    #: ``document_missing`` it says how far the store is from complete.
    document_present_count: int
    document_missing_count: int
    #: ``False`` when ANY coord read degraded on this page (the page-wide
    #: circuit). Per-row detail is in each row's axes.
    coord_available: bool = True
    #: Whether coord's work-unit list — the population's axis-A arm — was read.
    #: ``unavailable`` means axis A is UNKNOWN for every row, never "coord has
    #: no work units".
    work_unit_population_state: WorkUnitPopulationState = "included"
    work_unit_population_reason: str | None = None
    #: How many seconds ago the coord walk behind axis A started. The walk is
    #: shared by requests from one caller for a short time, so a unit restamped
    #: in coord can be up to this much out of date here. ``None`` when axis A
    #: was not read. Axis C is always read live.
    work_unit_population_age_s: float | None = None
    #: Which rows had axis C computed, and how many.
    axis_c_scope: AxisCScope = "page"
    axis_c_computed_count: int
    facets: ReconciliationFacets


# ─────────────── write vocabulary (evidence-posture Phase 3) ───────────────
#
# ``GET /plan-library/vocabulary`` — plan
# ``2026-09-20-nothing-checks-that-an-agent-writable-evidence-store-ships-its-vocabulary-and-a-correction-verb``.
# Every value below is DERIVED from the ``Literal``s above with
# ``typing.get_args`` (``app/services/plan_library_vocabulary.py``); nothing
# here retypes a vocabulary.


class VocabularyTerm(BaseModel):
    """One accepted value and what writing it asserts."""

    value: str
    meaning: str


class ClosedFieldVocabulary(BaseModel):
    """The accepted set of one closed field on the plan-library write doors."""

    #: The field's name as the write door spells it.
    field: str
    #: Where the value is written — a request-body property, or the plan
    #: body's header stamp for a field the server parses out of the body.
    written_as: str
    #: ``METHOD path`` of every write door that accepts the field. Empty for
    #: a ``server_set`` field.
    accepted_by: list[str]
    #: ``True`` when no caller writes the field — the server sets it (a
    #: value served so a READER can interpret it, not a value to send).
    server_set: bool = False
    #: The value a write gets when it omits the field, or ``None`` when the
    #: field is required or has no default.
    default: str | None = None
    values: list[VocabularyTerm]
    #: Guidance a caller needs BEFORE choosing a value — ``None`` when the
    #: per-value meanings say it all.
    note: str | None = None


class WriteDoorCorrection(BaseModel):
    """How a WRONG write through one plan-library door is corrected.

    Rendered from ``app.core.evidence_posture.ROUTE_POSTURE`` — the same table
    the posture test pins — so this cannot drift from what the build checks.
    """

    method: str
    path: str
    posture: Literal["read", "ephemeral", "evidence"]
    #: One sentence per assertion the door makes. A sentence that starts
    #: ``NO CORRECTION VERB TODAY`` means the write is final: choose the value
    #: before writing it.
    corrections: list[str]
    #: Plan stems that own closing each ``Gap`` on this door (empty when none).
    tracked_by: list[str]


class PlanLibraryVocabularyResponse(BaseModel):
    """Every closed field the plan-library write doors accept, and how a
    wrong write through each door is corrected."""

    fields: list[ClosedFieldVocabulary]
    #: ``len(fields)``.
    count: int
    write_doors: list[WriteDoorCorrection]
