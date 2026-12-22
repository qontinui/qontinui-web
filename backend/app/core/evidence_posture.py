"""Evidence posture of every device-JWT-admitted write route.

Phase 3 of plan
``2026-09-20-nothing-checks-that-an-agent-writable-evidence-store-ships-its-vocabulary-and-a-correction-verb``.

Why this table exists
---------------------
An agent holds a coord device JWT, not a Cognito token, so the routes it can
write through are exactly the write-method routes whose dependency tree admits
a device JWT. Five times in four weeks one of those stores turned out to take a
durable assertion on the first write and offer no way to correct it, and each
time an agent found out by being burned. The per-store fixes were right and
could not find the next store. This table does: every such route must carry
exactly one row, and ``tests/test_evidence_posture.py`` walks the LIVE
``app.routes`` to fail the build on a route with no row.

The four postures (plan D2)
---------------------------
``Read``
    A write method that mutates nothing durable (a query sent as ``POST`` for
    its body).
``Ephemeral(reason)``
    A write that asserts nothing a later reader relies on — a lease, a
    credential rotation, an access counter. ``reason`` is non-empty.
``Evidence(closed_fields, correction, …)``
    A durable assertion. ``correction`` says how a WRONG write through this
    door is corrected:

    * ``Verb(verb, admits, first)`` — a correct-forward verb exists, and
      ``admits`` names the record states it accepts. Mounting is not
      correction: a verb that refuses every state a wrong write ends up in is
      not one, so a row carrying a ``Verb`` names its ``store`` (a key of
      :data:`STORES`) and the test asserts ``admits`` meets that store's
      TERMINAL states (plan D2 test iii). ``first`` names a verb that must run
      before it, when the correction is two steps.
    * ``SupersedeArg(property, how)`` — corrected by re-posting through the
      SAME door, addressed by ``property``.
    * ``AppendOnlyByDesign(reason)`` — a log whose rows are never rewritten,
      on purpose. ``reason`` is non-empty.
    * ``Gap(tracked_by, what)`` — no correction verb today. ``tracked_by``
      names the plan stem that owns closing it. A gap is a legal, COUNTED
      value: the test pins the count, so a new gap cannot land unnoticed and a
      fixed one must be claimed by lowering the pin.

    A door can make more than one assertion with different correction
    stories — the plan-library upsert's body is a version log, while the
    ``kind`` it files the row under is part of the row's identity. Those
    extra assertions ride in ``aspects``, each with its own correction, and
    each aspect's ``Gap`` counts toward the pin exactly as a row's does.

``closed_fields`` (plan D3) are the request-body properties that accept a
closed set, as dotted JSON paths (``records[].kind``). The test holds them
EQUAL to the enum-bearing properties of the route's body schema, so a closed
field the schema serves cannot be forgotten here, and one declared here must
really be served. A field that IS closed but whose schema serves no enum (the
handler checks it by hand) is declared in ``unserved_closed_fields`` with the
plan stem that owns serving it — pinned by its own ratchet.

Scope limits — what this table does NOT check
----------------------------------------------
* **Writes this backend proxies to coord are out of scope.** A route that
  forwards a device's write to coord (the ``/operations`` proxies) does not
  resolve a device principal HERE, so it is not in the population; its
  posture belongs to coord's own tables (plan Phases 1–2).
* **Closed fields are checked on request-BODY schemas only.** A closed set
  carried in a path or query parameter, or parsed out of a free-text body
  (the plan-library ``**Difficulty:**`` stamp), is not seen by the
  enum-equality test; review of the row is where one is caught (plan D3).
* **The verifier scan reads call SPELLINGS, not bindings.** It resolves a
  direct name, an attribute path and an ``import … as`` alias, but a
  verifier (or a ``verify_token`` receiver) bound through a local assignment
  (``client = coord_jwks_client``) or reached through a getter
  (``get_client().verify_token(...)``) is not recognised.
* **The posture is a judgement.** The tests force a decision per route and
  check its shape; they cannot check that the decision is right.

Population, precisely
---------------------
A route is in the population iff it answers ``POST``/``PUT``/``PATCH``/
``DELETE`` and its dependency tree — walked RECURSIVELY, because
``route.dependant.dependencies`` lists direct dependencies only and a device
dependency behind a wrapper would otherwise be silently omitted — contains one
of :func:`device_jwt_admitting_dependencies`. That set is itself checked: the
test scans ``app/`` for every function that verifies a coord device JWT and
requires each to be in the set or explicitly declared not to be a route
dependency. The table is keyed by ``(METHOD, full path)`` exactly as
``app.routes`` spells it.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final

if TYPE_CHECKING:
    from fastapi.dependencies.models import Dependant
    from starlette.routing import BaseRoute

#: This plan. Owns every gap no other plan owns.
EVIDENCE_POSTURE_PLAN: Final = (
    "2026-09-20-nothing-checks-that-an-agent-writable-evidence-store-ships-"
    "its-vocabulary-and-a-correction-verb"
)
#: Owns the specification family on the plan library — its per-kind
#: ``status`` lifecycles are checked by a model validator, not an enum.
SPEC_FRONT_END_PLAN: Final = "2026-10-09-spec-front-end-of-the-software-factory"
#: Owns plan-library artifact soft-delete (qontinui-web #1545).
JUNK_ROW_PLAN: Final = (
    "2026-09-12-plan-library-has-no-delete-so-a-junk-row-is-permanent"
)
#: Owns the plan-library edge retract/correct verbs (qontinui-web #1459).
EDGE_CORRECTION_PLAN: Final = (
    "2026-09-20-a-recorded-delivery-scope-is-permanent-so-a-mis-declared-"
    "phase-is-uncorrectable"
)

WRITE_METHODS: Final = frozenset({"POST", "PUT", "PATCH", "DELETE"})

_V1: Final = "/api/v1"


# ───────────────────────────── correction arms ─────────────────────────────


@dataclass(frozen=True)
class Verb:
    """A correct-forward verb, ``"METHOD /api/v1/path"`` as ``app.routes``
    spells it, and the record states it accepts."""

    verb: str
    admits: tuple[str, ...]
    #: A verb that must run first, when the correction is two steps.
    first: str | None = None

    def sentence(self) -> str:
        steps = f"{self.first}, then {self.verb}" if self.first else self.verb
        return (
            f"CORRECT A WRONG WRITE WITH: {steps} "
            f"(accepts a record that is {' | '.join(self.admits)})"
        )


@dataclass(frozen=True)
class SupersedeArg:
    """Corrected by re-posting through the same door, addressed by
    ``property``; ``how`` says what the re-post replaces."""

    property: str
    how: str

    def sentence(self) -> str:
        return f"CORRECT A WRONG WRITE by re-posting with {self.property}: {self.how}"


@dataclass(frozen=True)
class AppendOnlyByDesign:
    """A log whose rows are never rewritten, on purpose."""

    reason: str

    def sentence(self) -> str:
        return f"APPEND-ONLY BY DESIGN: {self.reason}"


@dataclass(frozen=True)
class Gap:
    """No correction verb today. ``tracked_by`` is the owning plan stem."""

    tracked_by: str
    what: str

    def sentence(self) -> str:
        return (
            "NO CORRECTION VERB TODAY — a wrong write through this door is "
            f"permanent: {self.what} (tracked: {self.tracked_by})"
        )


Correction = Verb | SupersedeArg | AppendOnlyByDesign | Gap


@dataclass(frozen=True)
class Store:
    """A store's record states, and which of them are TERMINAL — states a
    record rests in with nothing automatic left to move it. A correction verb
    that admits none of them corrects nothing a wrong write ends up as."""

    states: tuple[str, ...]
    terminal: tuple[str, ...]


#: Every store a ``Verb`` row corrects into.
STORES: Final[dict[str, Store]] = {
    # A live record is NOT terminal: consolidation supersedes it and decay
    # tombstones it, automatically. A verb that admitted only ``live`` could
    # not correct a wrong record the lifecycle had already folded away.
    "memory_records": Store(
        states=("live", "superseded", "tombstoned"),
        terminal=("superseded", "tombstoned"),
    ),
    # A toggle: nothing automatic moves either state, so both are terminal.
    # ``never_held`` is the pre-toggle state and is not.
    "memory_lifecycle_hold": Store(
        states=("never_held", "held", "released"),
        terminal=("held", "released"),
    ),
    # A plan-library follow-up's closure state (plan
    # 2026-10-10-small-followups-are-recorded-but-nothing-burns-them-down D1).
    # ``open`` and ``fixing`` are not terminal: the reconcile moves ``fixing``
    # on coord's land record, and ``open`` is where a follow-up waits. The
    # three resolutions are — nothing automatic moves them.
    "followup_resolutions": Store(
        states=("open", "fixing", "fixed", "already_fixed", "dismissed"),
        terminal=("fixed", "already_fixed", "dismissed"),
    ),
    # An image-slot candidate's status (plan
    # 2026-10-13-image-generation-and-visual-judgment, Phase 13). Every move is
    # a caller's PUT except one: choosing another candidate of the slot returns
    # a ``chosen`` row to ``candidate`` automatically, so ``chosen`` is not
    # terminal. Nothing automatic moves the other three.
    "image_slot_candidates": Store(
        states=("candidate", "chosen", "rejected", "shipped"),
        terminal=("candidate", "rejected", "shipped"),
    ),
    # A taste pair (plan 2026-10-13-image-generation-and-visual-judgment,
    # Phase 23). Nothing automatic moves either state: a pair waits until a
    # human labels it, and a label stands until a human undoes it — so both
    # are terminal. The device-reachable correction (withdraw) admits only
    # ``pending``: a labelled pair carries the operator's answer, which no
    # agent removes; the operator's undo returns it to ``pending`` first.
    "taste_pairs": Store(
        states=("pending", "labelled"),
        terminal=("pending", "labelled"),
    ),
    # An overview record (a page, an estimate, a milestone, a file, a phase's
    # progress). Nothing automatic moves either state: a live record rests
    # until somebody edits it, and a deleted one is gone from its table, with
    # its last full read shape kept in ``overview.change_log.before``.
    "overview_records": Store(
        states=("live", "deleted"),
        terminal=("live", "deleted"),
    ),
    # A spend import token (plan
    # 2026-10-03-provider-reported-spend-collection-alerts-and-mobile). Nothing
    # automatic moves either state: a live token stays live until revoked, and
    # a revoked one is never un-revoked.
    "spend_import_tokens": Store(
        states=("live", "revoked"),
        terminal=("live", "revoked"),
    ),
    # A design-refs record's review state (plan
    # 2026-11-13-design-reference-library-stores-described-web-examples-for-any-project-to-query).
    # Nothing automatic moves any of them: a record waits for, or rests after,
    # an operator's review — so all three are terminal.
    "design_refs_records": Store(
        states=("pending", "approved", "rejected"),
        terminal=("pending", "approved", "rejected"),
    ),
    # A capture job. ``queued`` and ``running`` are moved by the worker (a
    # claim, or a lapsed lease re-queued); the rest rest until a person or
    # the worker moves them.
    "design_refs_capture_jobs": Store(
        states=(
            "proposed",
            "rejected",
            "queued",
            "running",
            "done",
            "failed",
            "cancelled",
        ),
        terminal=("proposed", "rejected", "done", "failed", "cancelled"),
    ),
    # A design principle. A takedown that leaves an ``approved`` principle
    # below two reference sites returns it to ``proposed`` automatically, so
    # ``approved`` is not terminal.
    "design_refs_principles": Store(
        states=("proposed", "approved", "retired"),
        terminal=("proposed", "retired"),
    ),
    # A stakeholder report's snapshot (plan 2026-11-07-interactive-stakeholder-
    # reports-in-the-project-overview D1). Never edited or deleted: it is
    # published, or withdrawn (hidden from readers, kept as history). Nothing
    # automatic moves either state.
    "report_snapshots": Store(
        states=("published", "withdrawn"),
        terminal=("published", "withdrawn"),
    ),
}


# ───────────────────────────── postures ─────────────────────────────


@dataclass(frozen=True)
class Read:
    """A write method that mutates nothing durable."""

    reason: str


@dataclass(frozen=True)
class Ephemeral:
    """A write that asserts nothing a later reader relies on."""

    reason: str


@dataclass(frozen=True)
class Evidence:
    """A durable assertion, and how a wrong one is corrected."""

    closed_fields: tuple[str, ...]
    correction: Correction
    #: Further assertions the same door makes whose correction differs from
    #: ``correction`` — ``(aspect, correction)``.
    aspects: tuple[tuple[str, Correction], ...] = ()
    #: Closed fields whose schema serves NO enum — ``(field, tracked_by)``.
    unserved_closed_fields: tuple[tuple[str, str], ...] = ()
    #: The body model as ``"module:Name"``, for a route that validates its
    #: body by hand and so declares no body parameter FastAPI can see.
    body_model: str | None = None
    #: The :data:`STORES` key a ``Verb`` correction acts on — required when
    #: any correction on the row is a ``Verb``.
    store: str | None = None

    def corrections(self) -> Iterator[tuple[str | None, Correction]]:
        """The row's correction, then each aspect's."""
        yield None, self.correction
        yield from self.aspects


Posture = Read | Ephemeral | Evidence


# ───────────────────────────── the table ─────────────────────────────

_MEMORY_SUPERSEDE = f"POST {_V1}/memory/records/{{memory_id}}/supersede"
#: Every follow-up state has an exit through this door — a resting one back to
#: ``open``, with a reason — so it is the closure store's correction verb.
_FOLLOWUP_RESOLUTION = f"POST {_V1}/plan-library/edges/{{edge_id}}/resolution"
_FOLLOWUP_RESOLUTION_VERB = Verb(
    verb=_FOLLOWUP_RESOLUTION,
    admits=("open", "fixing", "fixed", "already_fixed", "dismissed"),
)
_MEMORY_DELETE = f"DELETE {_V1}/memory/records/{{memory_id}}"
_TESTING = f"{_V1}/testing/runs"
_IMAGE_ASSETS = f"{_V1}/image-assets"
_SLOT_CANDIDATES = f"{_IMAGE_ASSETS}/slot-candidates"
_TASTE_PAIRS = f"{_V1}/taste/pairs"
_TASTE_PAIR = f"{_TASTE_PAIRS}/{{pair_id}}"
_OVERVIEW = f"{_V1}/overview"
#: Owns the overview's device-principal door (qontinui-web: agents publish
#: documents; every overview write admits a coord device JWT since).
OVERVIEW_PUBLISHING_PLAN: Final = (
    "2026-10-07-agents-publish-documents-to-the-project-overview"
)
#: Owns the stakeholder reports and their snapshots.
OVERVIEW_REPORTS_PLAN: Final = (
    "2026-11-07-interactive-stakeholder-reports-in-the-project-overview"
)


_DESIGN_REFS = f"{_V1}/design-refs"
#: Owns the capture-job correction gap below (a finished job has no door back).
DESIGN_SURFACE_PLAN: Final = (
    "2026-11-19-design-surface-defects-and-stale-records-found-by-the-design-loop-study"
)
#: A job that is still open (proposed, queued, running) is corrected by an
#: operator's PATCH: approve or reject a proposal, cancel a queued or running
#: job. PATCH does NOT move a done or failed job.
_CAPTURE_JOB_OPEN_FIX: Final = Verb(
    verb=f"PATCH {_DESIGN_REFS}/capture-jobs/{{job_id}}",
    admits=("proposed", "queued", "running"),
)
#: A wrongly failed job is re-queued by an operator's retry.
_CAPTURE_JOB_FAILED_FIX: Final = Verb(
    verb=f"POST {_DESIGN_REFS}/capture-jobs/{{job_id}}/retry",
    admits=("failed",),
)
#: A job that ended done, cancelled or rejected has no door back; submitting a
#: new job for the URL is the only recourse.
_CAPTURE_JOB_END_GAP: Final = Gap(
    tracked_by=DESIGN_SURFACE_PLAN,
    what=(
        "a capture job wrongly completed done, or wrongly cancelled or "
        "rejected, cannot be reopened; only a new job for the same URL "
        "replaces it"
    ),
)
_DR_REVIEW_STATES: Final = ("pending", "approved", "rejected")
_DR_TAKEDOWN = Verb(verb=f"POST {_DESIGN_REFS}/takedown", admits=_DR_REVIEW_STATES)
_DR_RETIRE = Verb(
    verb=f"POST {_DESIGN_REFS}/principles/{{principle_id}}/retire",
    admits=("proposed", "approved", "retired"),
)
_DR_JUDGEMENT_LOG = AppendOnlyByDesign(
    "a judgement is appended, never rewritten: a re-rating or a re-comparison "
    "is a new row, and the read-time distribution uses each rater's latest "
    "row, so a wrong judgement is corrected by judging again; the rater kind "
    "is derived from the credential, so it cannot be asserted wrongly"
)


def _design_refs_record_rows(
    collection: str,
    item: str,
    *,
    create: tuple[str, ...] = (),
    update: tuple[str, ...] = (),
    identity: Verb = _DR_TAKEDOWN,
) -> dict[tuple[str, str], Posture]:
    """The create and PATCH rows of one design-refs record kind. A wrong
    field is corrected forward by a PATCH; a record filed under the wrong
    parent or tier is removed by the identity verb and re-created."""
    patch = Verb(verb=f"PATCH {_DESIGN_REFS}/{item}", admits=_DR_REVIEW_STATES)
    return {
        ("POST", f"{_DESIGN_REFS}/{collection}"): Evidence(
            closed_fields=create,
            store="design_refs_records",
            correction=patch,
            aspects=(("identity", identity),),
        ),
        ("PATCH", f"{_DESIGN_REFS}/{item}"): Evidence(
            closed_fields=update,
            store="design_refs_records",
            correction=patch,
        ),
    }


def _overview_record_rows(
    path: str, *, create: tuple[str, ...], update: tuple[str, ...], deletion: Gap | None
) -> dict[tuple[str, str], Posture]:
    """The three generic-contract rows of one overview resource.

    Every overview write appends ``overview.change_log`` with the record's
    read shape before and after, and every update takes ``If-Match``. So a
    wrong create or update is corrected forward by a PATCH, and a wrong
    delete by re-creating from the deleted shape the change log keeps (a new
    id). What a re-create cannot bring back is named as the delete row's gap.
    """
    item = f"{path}/{{record_id}}"
    rows: dict[tuple[str, str], Posture] = {
        ("POST", path): Evidence(
            closed_fields=create,
            store="overview_records",
            correction=Verb(verb=f"PATCH {item}", admits=("live",)),
            aspects=(
                (
                    "a field fixed at create",
                    Verb(verb=f"POST {path}", first=f"DELETE {item}", admits=("live",)),
                ),
            ),
        ),
        ("PATCH", item): Evidence(
            closed_fields=update,
            store="overview_records",
            correction=Verb(verb=f"PATCH {item}", admits=("live",)),
        ),
    }
    rows[("DELETE", item)] = Evidence(
        closed_fields=(),
        store="overview_records",
        correction=Verb(verb=f"POST {path}", admits=("deleted",)),
        aspects=(() if deletion is None else (("what a re-create loses", deletion),)),
    )
    return rows


#: One row per device-JWT-admitted write route. Classified by reading each
#: handler, not its summary.
ROUTE_POSTURE: Final[dict[tuple[str, str], Posture]] = {
    # ── plan library ────────────────────────────────────────────────────
    ("POST", f"{_V1}/plan-library"): Evidence(
        closed_fields=("captured_by", "kind"),
        # ``status`` is CLOSED for a spec kind only (its per-kind lifecycle,
        # checked by ``WorkArtifactUpsert._spec_kind_rules``) and opaque for
        # every other kind, so the request BODY SCHEMA cannot carry it as one
        # enum — hence "unserved" in this table's sense. The per-kind sets are
        # still readable before writing: they are served on
        # ``GET /plan-library/vocabulary`` as ``status[kind=<kind>]``, not in
        # the body schema.
        unserved_closed_fields=(("status", SPEC_FRONT_END_PLAN),),
        correction=AppendOnlyByDesign(
            "the body is a version log — a changed body appends a new version "
            "and never rewrites an old one, so a wrong body is corrected by "
            "re-upserting the right one under the same (kind, slug, "
            "source_repo) and the wrong version stays readable as history"
        ),
        aspects=(
            (
                "kind",
                Gap(
                    tracked_by=JUNK_ROW_PLAN,
                    what=(
                        "an agent-written wrong kind. kind is part of the row "
                        "identity (organization, kind, slug, source_repo), so "
                        "re-upserting under the right kind creates the correct "
                        "row BESIDE an orphaned wrong-kind row that no "
                        "device-reachable verb removes. PATCH /plan-library/"
                        "{id}/kind is operator-only by design (it sets "
                        "kind_locked; module invariant 7) — the correction is "
                        "soft-delete + re-upsert, and the soft-delete is "
                        "qontinui-web #1545"
                    ),
                ),
            ),
        ),
    ),
    ("POST", f"{_V1}/plan-library/{{artifact_id}}/edges"): Evidence(
        closed_fields=("relation", "size_class"),
        correction=Gap(
            tracked_by=EDGE_CORRECTION_PLAN,
            what=(
                "a recorded provenance edge (e.g. a wrong relation — "
                "'supersedes' where 'spawned_followup' or 'depends_on' was "
                "meant) cannot be retracted or corrected on main; the "
                "PUT/DELETE /plan-library/edges/{edge_id} verbs are "
                "qontinui-web #1459. Read GET /plan-library/vocabulary BEFORE "
                "writing"
            ),
        ),
    ),
    ("PATCH", f"{_V1}/plan-library/edges/{{edge_id}}"): Evidence(
        closed_fields=(),
        correction=Gap(
            tracked_by=EDGE_CORRECTION_PLAN,
            what=(
                "a claim on an open spawned_followup: re-claiming to a "
                "different artifact is a 409 by design (silently re-pointing "
                "would erase the first claim), and no verb retracts a wrong "
                "claim on main; the edge correct/retract verbs are "
                "qontinui-web #1459"
            ),
        ),
    ),
    ("PUT", f"{_V1}/plan-library/edges/{{edge_id}}/anchors"): Evidence(
        closed_fields=("size_class", "size_class_source"),
        correction=SupersedeArg(
            property="the edge_id in the path",
            how=(
                "a PUT replaces the follow-up's whole anchor set and its "
                "unanchored_reason with the body, and size_class + "
                "size_class_source, when supplied, replace the class, and "
                "clear_size_class: true nulls a sweep-set class (a declared one "
                "is a 422 size_class_not_sweep_set) — so a wrong anchor set or "
                "class is corrected by PUTting the right one"
            ),
        ),
    ),
    ("POST", _FOLLOWUP_RESOLUTION.removeprefix("POST ")): Evidence(
        closed_fields=("resolution",),
        correction=_FOLLOWUP_RESOLUTION_VERB,
        store="followup_resolutions",
    ),
    ("POST", f"{_V1}/plan-library/followups/match"): Read(
        reason=(
            "a query sent as POST because up to 500 repo-relative paths do not "
            "fit a query string; it reads follow-ups and their anchors and "
            "writes nothing"
        )
    ),
    # The reconcile asserts nothing of its own: it applies coord's land record.
    # A wrong move (coord read a PR as landed that did not fix the follow-up)
    # is corrected through the resolution door like any other closure.
    ("POST", f"{_V1}/plan-library/followups/reconcile"): Evidence(
        closed_fields=(),
        correction=_FOLLOWUP_RESOLUTION_VERB,
        store="followup_resolutions",
    ),
    ("POST", f"{_V1}/plan-library/scan-roots"): Evidence(
        closed_fields=("censuses[].source", "state"),
        correction=SupersedeArg(
            property="observed_at",
            how=(
                "one reading per (organization, device); a later report with "
                "a newer observed_at replaces the stored reading, and an older "
                "one is recorded as received but not applied"
            ),
        ),
        # ``report_scan_root`` validates the raw body itself (it records a
        # refusal before answering 422), so FastAPI sees no body parameter.
        body_model="app.schemas.plan_library_scan_roots:ScanRootReport",
    ),
    # ── session repository ──────────────────────────────────────────────
    ("POST", f"{_V1}/session-repository"): Evidence(
        closed_fields=("body_source", "closeout_state", "state", "tenant_source"),
        correction=SupersedeArg(
            property="claude_session_id + account_label",
            how=(
                "re-posting the same session identity overwrites exactly the "
                "fields supplied (omitted fields are left alone), and a new "
                "body re-archives under a server-computed digest"
            ),
        ),
        aspects=(
            (
                "identity",
                Gap(
                    tracked_by=EVIDENCE_POSTURE_PLAN,
                    what=(
                        "a wrong claude_session_id or account_label. The pair "
                        "IS the row identity, so re-posting under the right "
                        "one files a second row beside an orphan that no "
                        "device-reachable verb removes"
                    ),
                ),
            ),
        ),
    ),
    # ── memory ──────────────────────────────────────────────────────────
    #
    # Two correction paths, and which one applies turns on the CONTENT:
    #
    # * Content changes → ``supersede`` directly. It accepts a record in any
    #   state (``get_record`` filters none; ``mark_superseded`` guards only
    #   the TARGET's liveness), and the request carries its own kind / scope /
    #   anchors / embedding.
    # * Content unchanged (a wrong kind, scope, anchor or embedding on the
    #   right text) → ``supersede`` on a LIVE record answers 409: the insert
    #   dedups on content_hash among LIVE rows and hands back the record's own
    #   id ("replacement content is identical"). DELETE first: the tombstone
    #   is not live, so the same content inserts a new row, and the tombstone
    #   then points at it through ``superseded_by`` — correct-forward with
    #   provenance, where a bare re-POST would mint an unlinked row.
    ("POST", f"{_V1}/memory/records"): Evidence(
        closed_fields=(
            "records[].anchors[].expect",
            "records[].anchors[].kind",
            "records[].anchors[].type",
            "records[].kind",
            "records[].links[].relation",
            "records[].scope",
        ),
        store="memory_records",
        correction=Verb(
            verb=_MEMORY_SUPERSEDE, admits=("live", "superseded", "tombstoned")
        ),
        aspects=(
            (
                "unchanged content",
                Verb(
                    verb=_MEMORY_SUPERSEDE, first=_MEMORY_DELETE, admits=("tombstoned",)
                ),
            ),
        ),
    ),
    ("POST", f"{_V1}/memory/records/{{memory_id}}/supersede"): Evidence(
        closed_fields=(
            "anchors[].expect",
            "anchors[].kind",
            "anchors[].type",
            "kind",
            "scope",
        ),
        store="memory_records",
        # A wrong successor is itself superseded, forward, by the same verb.
        correction=Verb(
            verb=_MEMORY_SUPERSEDE, admits=("live", "superseded", "tombstoned")
        ),
        aspects=(
            (
                "unchanged content",
                Verb(
                    verb=_MEMORY_SUPERSEDE, first=_MEMORY_DELETE, admits=("tombstoned",)
                ),
            ),
        ),
    ),
    ("DELETE", f"{_V1}/memory/records/{{memory_id}}"): Evidence(
        closed_fields=(),
        store="memory_records",
        # A wrongly tombstoned record is corrected forward by superseding it
        # with its own content: not live, so no dedup 409, and the tombstone
        # points at the live successor through ``superseded_by``.
        correction=Verb(verb=_MEMORY_SUPERSEDE, admits=("tombstoned",)),
    ),
    ("PUT", f"{_V1}/memory/records/{{memory_id}}/hold"): Evidence(
        closed_fields=(),
        store="memory_lifecycle_hold",
        correction=Verb(
            verb=f"DELETE {_V1}/memory/records/{{memory_id}}/hold",
            admits=("held",),
        ),
    ),
    ("DELETE", f"{_V1}/memory/records/{{memory_id}}/hold"): Evidence(
        closed_fields=(),
        store="memory_lifecycle_hold",
        correction=Verb(
            verb=f"PUT {_V1}/memory/records/{{memory_id}}/hold",
            admits=("released", "never_held"),
        ),
    ),
    ("POST", f"{_V1}/memory/jobs/{{job_id}}/result"): Evidence(
        closed_fields=(),
        store="memory_records",
        # Success lands ON memory records. A wrong synthesized mental_model
        # row is corrected by superseding it with the right text (content
        # changes); a wrong embedding leaves the content unchanged, so its
        # target takes the two-step path.
        correction=Verb(
            verb=_MEMORY_SUPERSEDE, admits=("live", "superseded", "tombstoned")
        ),
        aspects=(
            (
                "embedding",
                Verb(
                    verb=_MEMORY_SUPERSEDE, first=_MEMORY_DELETE, admits=("tombstoned",)
                ),
            ),
            (
                "failure",
                AppendOnlyByDesign(
                    "a posted failure marks the job 'failed', which is terminal "
                    "— a re-post answers 409 and no verb reopens it. It is not "
                    "rewritten because it does not need to be: a failed job "
                    "sits outside the live-input dedup index (enqueue_jobs), "
                    "so memory_reindex (a still-unembedded row) or the "
                    "lifecycle pass (a still-qualifying cluster) enqueues a "
                    "fresh job for the same input on its next tick"
                ),
            ),
        ),
    ),
    ("POST", f"{_V1}/memory/query"): Ephemeral(
        "a retrieval query sent as POST for its body; its one durable side "
        "effect is bump_access, an access counter on the returned rows that "
        "feeds ranking and asserts nothing a reader relies on as a fact"
    ),
    ("POST", f"{_V1}/memory/graph"): Read(
        "a bounded graph traversal sent as POST for its body; it inserts, "
        "updates and deletes nothing"
    ),
    ("POST", f"{_V1}/memory/jobs/claim"): Ephemeral(
        "claims queue jobs for this worker — a lease the reaper requeues when "
        "it lapses, asserting nothing a later reader relies on"
    ),
    # ── content-addressed image store (``get_memory_tenant``) ───────────
    ("POST", _IMAGE_ASSETS): Evidence(
        closed_fields=("kind",),
        correction=AppendOnlyByDesign(
            "the record of how an image entered and what produced it is never "
            "rewritten, on purpose: a re-upload of the same bytes keeps the "
            "first kind and only ADDS provenance keys (up to the provenance "
            "cap; past it, the re-upload's new keys are refused, never a "
            "stored one dropped), so a later uploader can never drop or change "
            "the generator's AI-generated marker. A re-upload reports what it "
            "sent but could not apply, and why, in its `conflicts`. The row's "
            "identity, MIME type, dimensions and "
            "orientation are computed from the bytes by the server, so they "
            "cannot be asserted wrongly"
        ),
        # A multipart route: the non-file fields arrive as Form fields and are
        # validated through this model by hand.
        body_model="app.schemas.image_assets:ImageAssetUploadFields",
    ),
    ("PUT", _SLOT_CANDIDATES): Evidence(
        closed_fields=("status",),
        store="image_slot_candidates",
        correction=SupersedeArg(
            property="repo + slot_id + asset_sha256",
            how=(
                "a re-PUT of the same candidate sets status and replaces "
                "recipe_hash, values and judge when they are sent; a wrong "
                "choice is corrected by choosing the right candidate, which "
                "returns the wrong one to candidate in the same transaction"
            ),
        ),
        aspects=(
            (
                "identity",
                # A candidate filed under the wrong repo, slot or asset is
                # withdrawn, then re-PUT under the right identity.
                Verb(
                    verb=f"DELETE {_SLOT_CANDIDATES}",
                    admits=("candidate", "chosen", "rejected", "shipped"),
                ),
            ),
        ),
    ),
    ("DELETE", _SLOT_CANDIDATES): Evidence(
        closed_fields=(),
        correction=SupersedeArg(
            property="repo + slot_id + asset_sha256",
            how=(
                "a wrongly withdrawn candidate is restored by re-PUTting the "
                "same identity; the delete removed its stored status, "
                "recipe_hash, values and judge, so that PUT re-sends them. The "
                "image asset itself is never touched by the delete"
            ),
        ),
    ),
    # ── taste inbox (``get_memory_tenant``) ─────────────────────────────
    # Only the push and its withdrawal admit a device: labels, skips, the
    # budget and the calibration build require a coord-tenant admin's
    # session (``require_coord_tenant_admin_target``).
    ("POST", _TASTE_PAIRS): Evidence(
        closed_fields=("source",),
        store="taste_pairs",
        correction=Verb(verb=f"DELETE {_TASTE_PAIR}", admits=("pending",)),
        aspects=(
            (
                "fields",
                # A re-push of a queued pair (same slot, same two images in
                # either order) answers with the stored row and changes
                # nothing, so a wrong source, uncertainty, context or capture
                # is corrected by withdrawing the pair and pushing it again.
                SupersedeArg(
                    property="repo + slot_id + the unordered asset pair",
                    how=(
                        "withdraw the pair (DELETE /taste/pairs/{pair_id}), "
                        "then push it again with the right fields"
                    ),
                ),
            ),
        ),
    ),
    ("DELETE", _TASTE_PAIR): Evidence(
        closed_fields=(),
        correction=SupersedeArg(
            property="repo + slot_id + the unordered asset pair",
            how=(
                "a wrongly withdrawn pair is restored by pushing it again; "
                "only an unanswered pair can be withdrawn, so no label is "
                "ever lost to it, and the images stay in the store"
            ),
        ),
    ),
    # ── testing (runner → backend reports; ``get_runner_user``) ──────────
    ("POST", _TESTING): Evidence(
        closed_fields=(),
        correction=Gap(
            tracked_by=EVIDENCE_POSTURE_PLAN,
            what=(
                "a mis-created test run: its project, name, description and "
                "workflow/configuration metadata are fixed at creation — PUT "
                "…/complete finalizes status, completed_at, error_summary and "
                "metrics — and no "
                "device-reachable verb deletes or re-describes a run"
            ),
        ),
    ),
    ("POST", f"{_TESTING}/{{run_id}}/transitions"): Evidence(
        closed_fields=(),
        # ``_process_transition`` looks a row up by (test_run_id,
        # sequence_number) and UPDATES it in place — not an append-only log.
        correction=SupersedeArg(
            property="transitions[].sequence_number",
            how=(
                "re-posting a transition with the same sequence_number "
                "overwrites its status, started_at, completed_at, duration, "
                "error_type, error_message, from_state/to_state and metadata "
                "in place. It does NOT rewrite transition_name, the derived "
                "transition_id, action_count or retry_count (set on first "
                "write only). And every post adds its batch size to the run's "
                "total_transitions and its per-outcome counts to "
                "successful/failed_transitions, so a correcting "
                "re-post double-counts them. Nothing resets all three by "
                "itself: PUT …/coverage resets only total_transitions (from "
                "total_transitions_executed); PUT …/complete resets "
                "total/successful/failed only for the keys final_metrics "
                "carries (total_transitions_executed / successful_transitions "
                "/ failed_transitions) — send all three"
            ),
        ),
        unserved_closed_fields=(
            # Plain ``str`` checked by ``field_validator`` lists.
            ("transitions[].error_type", EVIDENCE_POSTURE_PLAN),
            ("transitions[].status", EVIDENCE_POSTURE_PLAN),
        ),
    ),
    ("POST", f"{_TESTING}/{{run_id}}/deficiencies"): Evidence(
        closed_fields=(),
        correction=Gap(
            tracked_by=EVIDENCE_POSTURE_PLAN,
            what=(
                "a reported deficiency (severity, type, title, linked "
                "transition) cannot be changed or withdrawn by a device; "
                "PATCH /testing/deficiencies/{id} is operator-only"
            ),
        ),
        unserved_closed_fields=(
            ("deficiencies[].deficiency_type", EVIDENCE_POSTURE_PLAN),
            ("deficiencies[].severity", EVIDENCE_POSTURE_PLAN),
        ),
    ),
    ("PUT", f"{_TESTING}/{{run_id}}/coverage"): Evidence(
        closed_fields=(),
        correction=SupersedeArg(
            property="run_id",
            how=(
                "a re-PUT replaces the run's coverage metrics and coverage "
                "maps wholesale, and also overwrites total_transitions, "
                "unique_paths_found and unique_states_visited"
            ),
        ),
    ),
    ("PUT", f"{_TESTING}/{{run_id}}/complete"): Evidence(
        closed_fields=(),
        correction=SupersedeArg(
            property="run_id",
            how=(
                "a re-PUT overwrites status and completed_at, and replaces "
                "configuration_snapshot.final_metrics and error_summary "
                "unconditionally; the run's counters and coverage fields "
                "(total/successful/failed transitions, coverage_percentage, "
                "deficiencies_found) are overwritten only for the keys "
                "final_metrics carries, otherwise kept. Nothing refuses a "
                "second completion"
            ),
        ),
        unserved_closed_fields=(("status", EVIDENCE_POSTURE_PLAN),),
    ),
    ("POST", f"{_TESTING}/{{run_id}}/screenshots"): Evidence(
        closed_fields=(),
        correction=Gap(
            tracked_by=EVIDENCE_POSTURE_PLAN,
            what=(
                "an uploaded screenshot and its metadata (the transition and "
                "state it evidences, its type) cannot be deleted or "
                "re-attached by a device"
            ),
        ),
        unserved_closed_fields=(("screenshot_type", EVIDENCE_POSTURE_PLAN),),
        # A multipart route: ``metadata`` arrives as a JSON string Form field
        # and is parsed into this model by hand.
        body_model="app.schemas.testing:ScreenshotMetadata",
    ),
    # ── devices / events / audit ────────────────────────────────────────
    ("POST", f"{_V1}/devices/{{device_id}}/machine-credential/self-mint"): Ephemeral(
        "issues the calling device a fresh dmk_ machine credential; it asserts "
        "no fact about the world, and the next rotation or an operator "
        "revocation replaces it"
    ),
    ("POST", f"{_V1}/events/workflow"): Evidence(
        closed_fields=(),
        correction=AppendOnlyByDesign(
            "device lifecycle telemetry — each row records that the device "
            "reported an event at a time; a later event, not an edit, is how "
            "a run's state moves on"
        ),
        unserved_closed_fields=(
            # A plain ``str`` checked by hand against WorkflowEventType; the
            # schema serves no enum, so the accepted set is learned only from
            # the 400 after a wrong write.
            ("event_type", EVIDENCE_POSTURE_PLAN),
        ),
    ),
    ("POST", f"{_V1}/events/phase-completed"): Evidence(
        closed_fields=("phase",),
        correction=AppendOnlyByDesign(
            "phase-result delivery log — repeated deliveries are recorded as "
            "additional rows by design, and a phase that ran again is a new "
            "result, not an edit of the old one"
        ),
    ),
    ("POST", f"{_V1}/users/me/co-pilot/activity"): Evidence(
        closed_fields=("execution_status",),
        correction=AppendOnlyByDesign(
            "an audit log of UI-Bridge commands the relay handled; rewriting a "
            "row would falsify the audit trail, so a later outcome is a new row"
        ),
    ),
    # ── project overview (``get_overview_principal``) ───────────────────
    #
    # A device acts as its owning user, with that user's roles, in a project
    # it is bound to (plan 2026-10-07-agents-publish-documents-to-the-project-
    # overview D1), so every overview write admits a device JWT — except the
    # rules ``permissions.DEVICE_REFUSALS`` refuses a device outright
    # (coord-backed resources and the project settings), whose rows below
    # are refusals. Spend configuration (vendors, spend rules, import tokens)
    # is ``spend_admin``, which admits an admin's device, so its rows are
    # evidence rows.
    **_overview_record_rows(
        f"{_OVERVIEW}/pages",
        create=("kind",),
        update=(),
        deletion=Gap(
            tracked_by=OVERVIEW_PUBLISHING_PLAN,
            what=(
                "a wrongly deleted page's version history. Its page_versions "
                "rows cascade with it and the change log keeps every version's "
                "metadata but not its body, so re-creating restores the last "
                "version's content under a new id and nothing earlier"
            ),
        ),
    ),
    ("POST", f"{_OVERVIEW}/pages/{{page_id}}/versions/{{version}}/revert"): Evidence(
        closed_fields=(),
        store="overview_records",
        # A revert writes a NEW version; a wrong one is reverted again.
        correction=Verb(
            verb=f"POST {_OVERVIEW}/pages/{{page_id}}/versions/{{version}}/revert",
            admits=("live",),
        ),
    ),
    # Stakeholder reports: the narrative is versioned like a page.
    **_overview_record_rows(
        f"{_OVERVIEW}/reports",
        create=(),
        update=(),
        deletion=Gap(
            tracked_by=OVERVIEW_REPORTS_PLAN,
            what=(
                "a wrongly deleted report's history. Its report_versions and "
                "report_snapshots rows cascade with it; the change log keeps "
                "every version's metadata but not its body, and every "
                "snapshot's row but not its document, so re-creating restores "
                "the narrative's last version under a new id and no snapshot"
            ),
        ),
    ),
    (
        "POST",
        f"{_OVERVIEW}/reports/{{report_id}}/versions/{{version}}/revert",
    ): Evidence(
        closed_fields=(),
        store="overview_records",
        # A revert writes a NEW version; a wrong one is reverted again.
        correction=Verb(
            verb=f"POST {_OVERVIEW}/reports/{{report_id}}/versions/{{version}}/revert",
            admits=("live",),
        ),
    ),
    # A snapshot is immutable: a wrong one is withdrawn (hidden from readers,
    # kept as history) and its correction published as a new snapshot. The
    # document's closed sets are served by the contract's schema.
    ("POST", f"{_OVERVIEW}/report-snapshots"): Evidence(
        closed_fields=(
            "data.figures[].better",
            "data.figures[].verdict",
            "data.items[].status",
            "data.method.kind",
            "data.schema",
            "data.tables[].scale.better",
        ),
        store="report_snapshots",
        correction=Verb(
            verb=f"POST {_OVERVIEW}/report-snapshots",
            first=f"PATCH {_OVERVIEW}/report-snapshots/{{record_id}}",
            admits=("published",),
        ),
    ),
    ("PATCH", f"{_OVERVIEW}/report-snapshots/{{record_id}}"): Evidence(
        closed_fields=(),
        store="report_snapshots",
        # A wrong withdrawal is restored; a wrong restore is withdrawn again.
        correction=Verb(
            verb=f"PATCH {_OVERVIEW}/report-snapshots/{{record_id}}",
            admits=("published", "withdrawn"),
        ),
    ),
    **_overview_record_rows(
        f"{_OVERVIEW}/estimates",
        create=(
            "content.cost_lines[].kind",
            "content.phases[].tasks[].status",
            "purpose",
            "status",
        ),
        update=(
            "content.cost_lines[].kind",
            "content.phases[].tasks[].status",
            "purpose",
            "status",
        ),
        deletion=Gap(
            tracked_by=EVIDENCE_POSTURE_PLAN,
            what=(
                "a wrongly deleted estimate's recorded progress and ids. The "
                "change log keeps the whole graph, so a re-create restores the "
                "plan, but its phases get new ids: the phase_progress recorded "
                "against the old ones and the milestones it detached do not "
                "come back"
            ),
        ),
    ),
    **_overview_record_rows(
        f"{_OVERVIEW}/milestones",
        create=("kind", "status"),
        update=("kind", "status"),
        deletion=None,
    ),
    ("PATCH", f"{_OVERVIEW}/phase-progress/{{record_id}}"): Evidence(
        closed_fields=("gate_status",),
        store="overview_records",
        correction=Verb(
            verb=f"PATCH {_OVERVIEW}/phase-progress/{{record_id}}", admits=("live",)
        ),
    ),
    ("POST", f"{_OVERVIEW}/files"): Evidence(
        closed_fields=(),
        store="overview_records",
        # Files are immutable: a wrong upload is deleted and uploaded again.
        correction=Verb(
            verb=f"POST {_OVERVIEW}/files",
            first=f"DELETE {_OVERVIEW}/files/{{record_id}}",
            admits=("live",),
        ),
    ),
    ("DELETE", f"{_OVERVIEW}/files/{{record_id}}"): Evidence(
        closed_fields=(),
        correction=Gap(
            tracked_by=EVIDENCE_POSTURE_PLAN,
            what=(
                "a wrongly deleted file. Its stored bytes are removed once the "
                "delete commits and the change log keeps only its metadata, so "
                "nothing on the server can restore it; only a writer still "
                "holding the file can upload it again, under a new id"
            ),
        ),
    ),
    # The cost ledger (operator decision 2026-11-01: agents enter the
    # project's costs). Every reference to a category or a recurring cost is
    # ``ondelete=RESTRICT`` and the stores refuse a referenced delete with a
    # 409 (``category_in_use``, ``periods_recorded``), so a re-create from the
    # change log's deleted shape loses nothing but the id.
    **_overview_record_rows(
        f"{_OVERVIEW}/cost-categories", create=(), update=(), deletion=None
    ),
    **_overview_record_rows(
        f"{_OVERVIEW}/recurring-costs",
        create=("amount_kind", "cadence"),
        update=("amount_kind", "cadence"),
        deletion=None,
    ),
    **_overview_record_rows(
        f"{_OVERVIEW}/cost-entries", create=(), update=(), deletion=None
    ),
    # Provider-reported spend (plan
    # 2026-10-03-provider-reported-spend-collection-alerts-and-mobile). Vendors
    # and spend rules are overview records under the generic contract: a
    # change-log row per write and If-Match on update.
    **_overview_record_rows(
        f"{_OVERVIEW}/spend/vendors",
        create=("category", "connector"),
        update=("category", "connector"),
        deletion=None,
    ),
    **_overview_record_rows(
        f"{_OVERVIEW}/spend/rules", create=(), update=(), deletion=None
    ),
    # Import tokens are minted and revoked under ``spend_admin``, which a
    # paired device acting for an admin of the project may exercise. A wrong
    # mint is revoked; a wrong revoke cannot be undone, so it is corrected by
    # minting a replacement (a new id and value). Both append change_log.
    ("POST", f"{_OVERVIEW}/spend/import-tokens"): Evidence(
        closed_fields=(),
        store="spend_import_tokens",
        correction=Verb(
            verb=f"DELETE {_OVERVIEW}/spend/import-tokens/{{token_id}}",
            admits=("live",),
        ),
    ),
    ("DELETE", f"{_OVERVIEW}/spend/import-tokens/{{token_id}}"): Evidence(
        closed_fields=(),
        store="spend_import_tokens",
        correction=Verb(
            verb=f"POST {_OVERVIEW}/spend/import-tokens", admits=("revoked",)
        ),
    ),
    # Linking or unlinking a connector's vault credential runs under
    # ``require_edit("project_admin")``, which ``DEVICE_REFUSALS`` refuses to
    # a device outright.
    ("PUT", f"{_OVERVIEW}/spend/connectors/{{connector}}/credential"): Read(
        "refused to every device principal with 403 "
        "device_not_supported_for_project_admin from its verified token alone, "
        "before the body is read or any provider is called, so a device "
        "mutates nothing through this door"
    ),
    ("DELETE", f"{_OVERVIEW}/spend/connectors/{{connector}}/credential"): Read(
        "refused to every device principal with 403 "
        "device_not_supported_for_project_admin from its verified token alone, "
        "before any credential is removed, so a device mutates nothing through "
        "this door"
    ),
    ("PUT", f"{_OVERVIEW}/spend/alert-preferences"): Evidence(
        closed_fields=(),
        correction=SupersedeArg(
            property="the caller's own (tenant, user)",
            how=(
                "one muted switch per member; a later PUT by the same caller "
                "replaces it, and nobody can set another member's"
            ),
        ),
    ),
    # The settings decide who may edit (``editing_roles``), so a device may
    # not write them: ``project_admin`` is in ``DEVICE_REFUSALS``.
    ("PUT", f"{_OVERVIEW}/settings"): Read(
        "refused to every device principal with 403 "
        "device_not_supported_for_project_admin from its verified token alone, "
        "before the project is resolved through coord or any settings row is "
        "read, so a device mutates nothing through this door; a person's write "
        "(a project administrator's) keeps its expected_version re-PUT and is "
        "outside this table's scope"
    ),
    # Coord stores these behind its operator-only prompt-document routes. A
    # device is refused (403 device_not_supported_for_coord_backed_resource)
    # before any store runs, and its bearer is never forwarded there.
    ("POST", f"{_OVERVIEW}/intent-documents"): Read(
        "refused to every device principal with 403 "
        "device_not_supported_for_coord_backed_resource before the coord store "
        "runs, so a device mutates nothing through this door; a person's write "
        "is coord's, proxied, and outside this table's scope"
    ),
    ("PATCH", f"{_OVERVIEW}/intent-documents/{{record_id}}"): Read(
        "refused to every device principal with 403 "
        "device_not_supported_for_coord_backed_resource before the coord store "
        "runs, so a device mutates nothing through this door; a person's write "
        "is coord's, proxied, and outside this table's scope"
    ),
    # The /operations proxy for a work unit's schedule metadata. It is in the
    # population only because it takes ``get_audit_actor_user_optional`` as an
    # EXTRA (to label ``by_actor``); its gate is ``require_coord_tenant_admin``,
    # which resolves a signed-in web operator, not a device.
    ("PATCH", "/api/v1/operations/plans/{slug}/schedule-metadata"): Read(
        "a person's door: gated by require_coord_tenant_admin, which needs a "
        "signed-in web operator with the admin role in the effective tenant; "
        "the one device-admitting dependency is the optional audit-actor "
        "lookup that only labels by_actor, so a device mutates nothing "
        "through this door; the write itself is coord's, proxied, and outside "
        "this table's scope"
    ),
    # ── design reference library (``get_memory_tenant``) ─────────────────
    **_design_refs_record_rows(
        "sites",
        "sites/{site_id}",
        create=("price_tier", "tier"),
        update=("price_tier", "split"),
    ),
    **_design_refs_record_rows("pages", "pages/{page_id}"),
    **_design_refs_record_rows("flows", "flows/{flow_id}"),
    **_design_refs_record_rows("components", "components/{component_id}"),
    **_design_refs_record_rows(
        "descriptions",
        "descriptions/{description_id}",
        create=("level",),
        identity=Verb(
            verb=f"POST {_DESIGN_REFS}/review/{{target_kind}}/{{target_id}}",
            admits=_DR_REVIEW_STATES,
        ),
    ),
    ("POST", f"{_DESIGN_REFS}/sites/{{site_id}}/context/confirm"): Evidence(
        closed_fields=("price_tier",),
        store="design_refs_records",
        correction=Verb(
            verb=f"PATCH {_DESIGN_REFS}/sites/{{site_id}}", admits=_DR_REVIEW_STATES
        ),
        aspects=(
            (
                "split",
                AppendOnlyByDesign(
                    "the holdout split is assigned once, at intake, by a hash of "
                    "the domain, and never changes on purpose: a site an "
                    "agent has already seen can never become a clean holdout, "
                    "and a database trigger refuses the change"
                ),
            ),
        ),
    ),
    ("POST", f"{_DESIGN_REFS}/review/{{target_kind}}/{{target_id}}"): Evidence(
        closed_fields=("quality", "review_state"),
        store="design_refs_records",
        correction=Verb(
            verb=f"POST {_DESIGN_REFS}/review/{{target_kind}}/{{target_id}}",
            admits=_DR_REVIEW_STATES,
        ),
    ),
    ("POST", f"{_DESIGN_REFS}/captures"): Evidence(
        closed_fields=(),
        correction=AppendOnlyByDesign(
            "a capture records what one page served at one run and viewport; "
            "it is never rewritten, on purpose — a wrong capture is superseded "
            "by a later run's capture and removed with its page by takedown"
        ),
    ),
    ("POST", f"{_DESIGN_REFS}/capture-sources"): Evidence(
        closed_fields=(),
        correction=AppendOnlyByDesign(
            "a source copy is the bytes one run fetched, each part a verified "
            "content-addressed blob whose digest and size the server reads from "
            "the blob row; a later run is a new row, and takedown removes it"
        ),
    ),
    ("POST", f"{_DESIGN_REFS}/replay-bundles"): Evidence(
        closed_fields=(),
        correction=AppendOnlyByDesign(
            "a replay bundle is one run's archive, a verified content-addressed "
            "private blob; a later run is a new row, and takedown removes it"
        ),
    ),
    ("POST", f"{_DESIGN_REFS}/asset-fingerprints"): Evidence(
        closed_fields=("items[].asset_class",),
        correction=AppendOnlyByDesign(
            "fingerprints are hashes computed from one capture's assets for the "
            "reuse check; they are never rewritten, and are removed with the "
            "capture by takedown"
        ),
    ),
    ("POST", f"{_DESIGN_REFS}/capture-jobs"): Evidence(
        closed_fields=("scope_kind", "source", "browser"),
        store="design_refs_capture_jobs",
        correction=_CAPTURE_JOB_OPEN_FIX,
        aspects=(
            ("a job that later failed", _CAPTURE_JOB_FAILED_FIX),
            ("a job that ended done, cancelled or rejected", _CAPTURE_JOB_END_GAP),
        ),
    ),
    ("POST", f"{_DESIGN_REFS}/capture-jobs/batch"): Evidence(
        closed_fields=("scope_kind", "source", "browser"),
        store="design_refs_capture_jobs",
        correction=_CAPTURE_JOB_OPEN_FIX,
        aspects=(
            ("a job that later failed", _CAPTURE_JOB_FAILED_FIX),
            ("a job that ended done, cancelled or rejected", _CAPTURE_JOB_END_GAP),
        ),
    ),
    ("PATCH", f"{_DESIGN_REFS}/capture-jobs/{{job_id}}"): Evidence(
        closed_fields=("derived_tier", "state"),
        store="design_refs_capture_jobs",
        correction=_CAPTURE_JOB_OPEN_FIX,
        aspects=(("a move to cancelled or rejected", _CAPTURE_JOB_END_GAP),),
    ),
    ("POST", f"{_DESIGN_REFS}/capture-jobs/{{job_id}}/complete"): Evidence(
        closed_fields=("outcome",),
        store="design_refs_capture_jobs",
        correction=_CAPTURE_JOB_FAILED_FIX,
        aspects=(("an outcome of done", _CAPTURE_JOB_END_GAP),),
    ),
    ("POST", f"{_DESIGN_REFS}/capture-jobs/{{job_id}}/retry"): Evidence(
        closed_fields=("browser",),
        store="design_refs_capture_jobs",
        correction=_CAPTURE_JOB_OPEN_FIX,
        aspects=(
            ("a job that ended done, cancelled or rejected", _CAPTURE_JOB_END_GAP),
        ),
    ),
    ("POST", f"{_DESIGN_REFS}/capture-jobs/claim"): Ephemeral(
        "leases the oldest queued capture job to this worker — a lease that "
        "lapses and is re-claimed, asserting nothing a later reader relies on. "
        "A job the do-not-capture list covers is cancelled instead (terminal): "
        "that restates the operator's takedown, which is the recorded assertion"
    ),
    ("POST", f"{_DESIGN_REFS}/uploads"): Read(
        "computes a blob's content-addressed key and an upload ticket; it "
        "inserts, updates and deletes no row"
    ),
    ("POST", f"{_DESIGN_REFS}/uploads/verify"): Evidence(
        closed_fields=(),
        correction=AppendOnlyByDesign(
            "a blob row is content-addressed: its key IS the sha256 of its "
            "bytes, re-hashed by the server before the row is written, so it "
            "cannot be asserted wrongly; an unreferenced blob is deleted by "
            "takedown"
        ),
    ),
    ("PUT", f"{_DESIGN_REFS}/blobs/{{tier}}/{{filename}}"): Evidence(
        closed_fields=(),
        correction=AppendOnlyByDesign(
            "a blob row is content-addressed: the bytes are hashed as they "
            "stream and refused unless they match the sha256 the path names, so "
            "it cannot be asserted wrongly; an unreferenced blob is deleted by "
            "takedown"
        ),
    ),
    ("POST", f"{_DESIGN_REFS}/search"): Read(
        "search_examples — a retrieval query sent as POST for its body; it "
        "inserts, updates and deletes nothing"
    ),
    ("POST", f"{_DESIGN_REFS}/similar-by-style"): Read(
        "similar_by_style — a token-distance ranking sent as POST for its "
        "body; it inserts, updates and deletes nothing"
    ),
    ("POST", f"{_DESIGN_REFS}/compare-to-references"): Read(
        "compare_to_references — a token comparison sent as POST for its "
        "body; it inserts, updates and deletes nothing"
    ),
    ("POST", f"{_DESIGN_REFS}/ratings"): Evidence(
        closed_fields=("confidence", "rater_kind", "target_kind"),
        correction=_DR_JUDGEMENT_LOG,
    ),
    ("POST", f"{_DESIGN_REFS}/comparisons"): Evidence(
        closed_fields=("rater_kind", "shown_order", "target_kind", "winner"),
        correction=_DR_JUDGEMENT_LOG,
    ),
    ("POST", f"{_DESIGN_REFS}/sites/{{site_id}}/personality"): Evidence(
        closed_fields=(),
        correction=AppendOnlyByDesign(
            "a personality value is appended, never rewritten: a device's row "
            "is a proposal the operator confirms (or edits) by appending a "
            "confirmed row, and ranking reads the latest confirmed value"
        ),
    ),
    ("POST", f"{_DESIGN_REFS}/sites/{{site_id}}/personality/{{row_id}}/confirm"): (
        Evidence(
            closed_fields=(),
            correction=AppendOnlyByDesign(
                "a confirmation appends a confirmed row and logs any edit in "
                "the correction log; a wrong one is corrected by confirming "
                "again, since ranking reads the latest confirmed value"
            ),
        )
    ),
    ("POST", f"{_DESIGN_REFS}/principles"): Evidence(
        closed_fields=("scope.price_tiers[]",),
        store="design_refs_principles",
        correction=_DR_RETIRE,
    ),
    ("POST", f"{_DESIGN_REFS}/principles/{{principle_id}}/evidence"): Evidence(
        closed_fields=("evidence_kind", "role"),
        store="design_refs_principles",
        correction=_DR_RETIRE,
    ),
    ("POST", f"{_DESIGN_REFS}/principles/{{principle_id}}/approve"): Evidence(
        closed_fields=(),
        store="design_refs_principles",
        correction=_DR_RETIRE,
    ),
    ("POST", f"{_DESIGN_REFS}/principles/{{principle_id}}/retire"): Evidence(
        closed_fields=(),
        correction=AppendOnlyByDesign(
            "retirement is final on purpose: a retired principle keeps its "
            "evidence and history, and a principle retired in error is "
            "proposed again as a new row and approved through the same gates"
        ),
    ),
    ("POST", f"{_DESIGN_REFS}/judge-bench-runs"): Evidence(
        closed_fields=(),
        correction=AppendOnlyByDesign(
            "a bench run is one measurement of one model and prompt at one "
            "time; it is never rewritten, and a wrong one is superseded by the "
            "next run, which readers take as the latest"
        ),
    ),
    ("POST", f"{_DESIGN_REFS}/takedown"): Evidence(
        closed_fields=("target_kind",),
        correction=AppendOnlyByDesign(
            "a takedown is irreversible on purpose: it answers an IP holder, "
            "so the rows and blobs are deleted, not hidden, and the domain is "
            "added to the do-not-capture list; a record taken down in error is "
            "captured again"
        ),
    ),
    # ── devenv ci-node (plan 2026-09-27-ci-node-shadow-dispatch-…, Phase 0b) ──
    # A device JWT carrying ``user_id`` saves its owning user's desired
    # ci_node config and has it dispatched through coord's agent door.
    ("PUT", f"{_V1}/devenv/machines/{{machine_id}}/ci-node"): Evidence(
        closed_fields=(),
        correction=SupersedeArg(
            property="the machine_id in the path",
            how=(
                "a PUT replaces the machine's whole desired ci_node config "
                "(devenv.machines.ci_node_config) with the body and dispatches "
                "it again, so a wrong config — an over-wide repo_allowlist, an "
                "enabled node that should be off — is corrected by PUTting the "
                "right one, enabled: false included"
            ),
        ),
    ),
}


# ───────────────────────────── derived views ─────────────────────────────


def gaps() -> list[tuple[tuple[str, str], str | None, Gap]]:
    """Every ``Gap`` in the table — ``(route key, aspect, gap)``."""
    found: list[tuple[tuple[str, str], str | None, Gap]] = []
    for key, posture in ROUTE_POSTURE.items():
        if isinstance(posture, Evidence):
            for aspect, correction in posture.corrections():
                if isinstance(correction, Gap):
                    found.append((key, aspect, correction))
    return found


def unserved_closed_fields() -> list[tuple[tuple[str, str], str, str]]:
    """Every declared closed field whose schema serves no enum."""
    return [
        (key, name, tracked_by)
        for key, posture in ROUTE_POSTURE.items()
        if isinstance(posture, Evidence)
        for name, tracked_by in posture.unserved_closed_fields
    ]


def correction_sentences(posture: Posture) -> list[str]:
    """The agent-facing sentences for one row — what the vocabulary route
    renders beside each plan-library write door."""
    if isinstance(posture, Read):
        return [f"READ: {posture.reason}"]
    if isinstance(posture, Ephemeral):
        return [f"EPHEMERAL: {posture.reason}"]
    return [
        (f"[{aspect}] " if aspect else "") + correction.sentence()
        for aspect, correction in posture.corrections()
    ]


# ───────────────────────────── population ─────────────────────────────


def device_jwt_admitting_dependencies() -> frozenset[Callable[..., Any]]:
    """Every FastAPI dependency that admits a coord device JWT.

    Imported lazily so ``app.core`` does not import the API layer at load.
    Checked for completeness by ``tests/test_evidence_posture.py``, which
    finds every function under ``app/`` that verifies a coord device JWT.
    """
    from app.api import deps
    from app.api.v1.endpoints.design_refs import get_source_reader
    from app.api.v1.endpoints.memory import get_memory_tenant
    from app.api.v1.endpoints.testing.deps import get_runner_user
    from app.overview.permissions import get_overview_principal

    return frozenset(
        {
            deps.get_authenticated_device,
            deps.get_authenticated_device_user,
            deps.get_audit_actor_principal,
            deps.get_audit_actor_user,
            deps.get_audit_actor_user_id,
            deps.get_audit_actor_user_optional,
            deps.get_paired_device,
            deps.get_reporting_device,
            get_memory_tenant,
            get_overview_principal,
            get_source_reader,
            get_runner_user,
        }
    )


def _admitting_in_tree(
    dependant: Dependant, admitting: frozenset[Callable[..., Any]]
) -> set[str]:
    """Names of admitting dependencies anywhere in ``dependant``'s tree.

    RECURSIVE on purpose: ``dependant.dependencies`` is direct only, and a
    device dependency one wrapper deep is exactly as admitting.
    """
    found: set[str] = set()
    for sub in dependant.dependencies:
        if sub.call in admitting:
            found.add(getattr(sub.call, "__name__", repr(sub.call)))
        found |= _admitting_in_tree(sub, admitting)
    return found


def device_writable_routes(
    routes: list[BaseRoute],
    admitting: frozenset[Callable[..., Any]] | None = None,
) -> dict[tuple[str, str], frozenset[str]]:
    """The population: ``(METHOD, path)`` → admitting callable names.

    ``admitting`` defaults to :func:`device_jwt_admitting_dependencies`; a
    test passes its own to probe the walk.
    """
    from fastapi.routing import APIRoute

    if admitting is None:
        admitting = device_jwt_admitting_dependencies()
    population: dict[tuple[str, str], frozenset[str]] = {}
    for route in routes:
        if not isinstance(route, APIRoute):
            continue
        methods = (route.methods or set()) & WRITE_METHODS
        if not methods:
            continue
        names = _admitting_in_tree(route.dependant, admitting)
        # The handler ITSELF may be an admitting callable (a route whose
        # endpoint verifies the device JWT in its own body is recognised by
        # adding it to the admitting set) — the tree walk covers only its
        # dependencies.
        if route.dependant.call in admitting:
            names.add(
                getattr(route.dependant.call, "__name__", repr(route.dependant.call))
            )
        if names:
            for method in methods:
                population[(method, route.path)] = frozenset(names)
    return population
