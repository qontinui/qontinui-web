"""coord improvement ledger - runs, subjects, verdicts, candidates, initiatives

Revision ID: coord_improvement_01_ledger
Revises: coord_claude_acct_usage_03
Create Date: 2026-12-23

Phase 7 of plan
``2026-12-07-scheduled-improvement-scouts-with-measured-outcomes`` (design
record: qontinui-dev-notes
``investigation-results/2026-12-07-continuous-improvement-design/design.md``
section D4). Additive: five new tables, nothing altered, no rows written.

A *run* surveys one *lens* (an item of the improvement taxonomy, such as
``aspect-authn``) and records *verdicts* on outside *subjects*. A verdict that
passes the knock-outs may become a *candidate*; an adopted candidate becomes an
*initiative* whose measured effect coord reads back later.

* ``coord.improvement_runs`` - one row per run.
* ``coord.improvement_subjects`` - one row per outside project, standard,
  product or paper, per tenant.
* ``coord.improvement_verdicts`` - append-only; one per
  ``(run, subject, lens)``.
* ``coord.improvement_candidates`` - one per ``<lens-id>/<slug>``, per tenant.
* ``coord.improvement_initiatives`` - one per work unit slug, per tenant.

What is deliberately NOT stored
===============================

* **Outcomes.** MOVED, NOT_MOVED, HARMED and the rest are derived at read time
  from the frozen registration and the attested readings (design D6). There is
  no outcome column, so no writer can grade its own work.
* **Derived rings.** A verdict stores ``assess`` or ``caution`` only, by CHECK.
  TRIAL, ADOPT and ARCHIVE are derived, so an import cannot launder a
  self-reported "integrated" into an adoption.
* **Fade.** A candidate past its age limit is faded on read; ``faded`` is not a
  stored state.
* **Report bodies.** They stay in the plan library, linked by ``report_slug``.

NULL means unknown
==================

A NULL reads UNKNOWN, never zero, empty or "no", unless the column's own comment
or the row's own state gives it a meaning: ``lens_id`` is NULL for a run that
surveys no lens, ``withdrawn_at`` while an initiative stands, ``decided_by``
while a candidate is open. In particular
``unknown_reads`` and ``lens_proposals`` are NULL when the run did
not report them and ``[]`` when it reported none.

Vocabularies
============

The closed vocabularies the design fixes carry a CHECK: run ``origin``, verdict
``ring`` / ``relevance`` / ``origin``, candidate ``state`` and initiative
``origin``. Run ``mode``, ``state``, ``verification`` and ``presentation`` are
checked non-empty only: the design leaves them to coord's code, and a new value
there must be a Rust change rather than a migration.

Keys
====

* ``tenant_id`` is a bare ``UUID NOT NULL`` with no foreign key to
  ``coord.tenants``, as in the design and the sibling tables
  (``coord.verification_runs``, ``coord.spawn_launch_settings``).
* References BETWEEN these tables are composite, ``(tenant_id, <id>)``, so the
  database refuses a verdict or candidate that points at another tenant's row.
  The ``UNIQUE (tenant_id, <id>)`` constraints exist to be their targets.
* ``fire_id``, ``report_artifact_id``, ``journal_finding_id``,
  ``imported_edge_id`` and ``read_back_gate_id`` are soft links to rows that
  retire on their own schedule or live in another schema; no foreign key.
* ``subject_ids`` arrays are not constrained by the database; coord validates
  them in the write transaction. An initiative carries its own because a legacy
  initiative has no candidate to read its subjects through.

The registration is frozen TEXT
===============================

``registration_sha256`` is the sha256 of ``registration_text``'s UTF-8 bytes, 64
lowercase hex digits with no prefix (plan
``2026-12-09-outcome-review-one-promise-registration-for-three-callers``, D1).
``jsonb`` normalises key order and whitespace, so a digest could not be
recomputed from it: the text is the frozen original, and ``registration`` is its
parsed form for queries. The four registration columns are set together or not
at all. Later changes are appended to ``amendments`` and never replace the text.

"Frozen" here, and "append-only" for verdicts, are rules coord's write door
keeps. No trigger enforces them: a role with UPDATE can still rewrite a row.

Two-repo ordering
=================

alembic in qontinui-web is the SOLE author of ``coord.*`` schema. This revision
lands and is APPLIED to the serving database BEFORE any coord PR that reads or
writes these tables merges (plan Phase 8). Phase 8's doors are to answer
``503 schema_migration_pending`` while the tables are missing, never an empty
list.

Grants and head choice
======================

No grants here: the ``coord_tenant`` and ``coord_tenant_preflight`` roles get
table privileges from ``coordrls_01``'s ``ALTER DEFAULT PRIVILEGES``. No
SQLAlchemy model: web is the schema's author, never a reader.

Chains off the single live head of ``origin/main``. If main moves before this
lands, re-point ``down_revision`` and the ``Revises:`` header onto the new
single head; no test pins the parent. Do not add an ``alembic merge``.

Safety
======

``CREATE ... IF NOT EXISTS`` and re-runnable ``COMMENT ON``; no existing table is
touched, so no lock timeout is needed. ``downgrade()`` drops the five tables,
referencing tables first; their rows do not come back. Pure static SQL with no
bind-looking ``:word`` and no percent sign, valid under ``alembic --sql``.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "coord_improvement_01_ledger"
down_revision: str | Sequence[str] | None = "coord_claude_acct_usage_03"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Every SQL string below is a STATIC literal (coord merge-train classifier).


def upgrade() -> None:
    """Create the five ledger tables, their indexes and comments."""
    # ---- coord.improvement_runs ------------------------------------------
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.improvement_runs (
            run_id               UUID        NOT NULL DEFAULT gen_random_uuid(),
            tenant_id            UUID        NOT NULL,
            fire_id              UUID,
            origin               TEXT        NOT NULL,
            mode                 TEXT        NOT NULL,
            category_id          TEXT,
            lens_id              TEXT,
            taxonomy_ref         TEXT,
            cadence_days         INTEGER,
            rubric               JSONB,
            assignment           JSONB,
            state                TEXT        NOT NULL,
            state_reason         TEXT,
            verification         TEXT        NOT NULL DEFAULT 'unverified',
            verification_detail  JSONB,
            unknown_reads        JSONB,
            lens_proposals       JSONB,
            counts               JSONB,
            report_slug          TEXT,
            report_artifact_id   UUID,
            journal_finding_id   UUID,
            presentation         TEXT,
            session_id           UUID,
            device_id            UUID,
            provenance           JSONB,
            assigned_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
            finished_at          TIMESTAMPTZ,
            created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
            CONSTRAINT improvement_runs_pkey PRIMARY KEY (run_id),
            CONSTRAINT uq_improvement_runs_tenant_run UNIQUE (tenant_id, run_id),
            CONSTRAINT ck_improvement_runs_origin
                CHECK (origin IN ('manual', 'placed', 'pilot', 'legacy',
                                  'pending_ingest')),
            CONSTRAINT ck_improvement_runs_placed_has_fire
                CHECK (origin <> 'placed' OR fire_id IS NOT NULL),
            CONSTRAINT ck_improvement_runs_mode_nonempty CHECK (btrim(mode) <> ''),
            CONSTRAINT ck_improvement_runs_lens_nonempty CHECK (btrim(lens_id) <> ''),
            CONSTRAINT ck_improvement_runs_state_nonempty CHECK (btrim(state) <> ''),
            CONSTRAINT ck_improvement_runs_verification_nonempty
                CHECK (btrim(verification) <> ''),
            CONSTRAINT ck_improvement_runs_presentation_nonempty
                CHECK (btrim(presentation) <> ''),
            CONSTRAINT ck_improvement_runs_cadence_positive
                CHECK (cadence_days >= 1),
            CONSTRAINT ck_improvement_runs_rubric_json
                CHECK (jsonb_typeof(rubric) IN ('object', 'array')),
            CONSTRAINT ck_improvement_runs_assignment_object
                CHECK (jsonb_typeof(assignment) = 'object'),
            CONSTRAINT ck_improvement_runs_verification_detail_object
                CHECK (jsonb_typeof(verification_detail) = 'object'),
            CONSTRAINT ck_improvement_runs_unknown_reads_array
                CHECK (jsonb_typeof(unknown_reads) = 'array'),
            CONSTRAINT ck_improvement_runs_lens_proposals_array
                CHECK (jsonb_typeof(lens_proposals) = 'array'),
            CONSTRAINT ck_improvement_runs_counts_object
                CHECK (jsonb_typeof(counts) = 'object'),
            CONSTRAINT ck_improvement_runs_provenance_object
                CHECK (jsonb_typeof(provenance) = 'object')
        )
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS ux_improvement_runs_tenant_fire
            ON coord.improvement_runs (tenant_id, fire_id)
            WHERE fire_id IS NOT NULL
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_improvement_runs_tenant_assigned
            ON coord.improvement_runs (tenant_id, assigned_at DESC)
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_improvement_runs_tenant_lens_assigned
            ON coord.improvement_runs (tenant_id, lens_id, assigned_at DESC)
        """
    )

    # ---- coord.improvement_subjects --------------------------------------
    op.execute(
        r"""
        CREATE TABLE IF NOT EXISTS coord.improvement_subjects (
            subject_id              UUID        NOT NULL DEFAULT gen_random_uuid(),
            tenant_id               UUID        NOT NULL,
            canonical_key           TEXT        NOT NULL,
            aliases                 TEXT[]      NOT NULL DEFAULT '{}',
            display_name            TEXT,
            url                     TEXT,
            license_spdx            TEXT,
            fingerprint             JSONB,
            fingerprint_at          TIMESTAMPTZ,
            fingerprint_changed_at  TIMESTAMPTZ,
            provenance              JSONB,
            first_seen_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
            CONSTRAINT improvement_subjects_pkey PRIMARY KEY (subject_id),
            CONSTRAINT uq_improvement_subjects_tenant_subject
                UNIQUE (tenant_id, subject_id),
            CONSTRAINT uq_improvement_subjects_tenant_key
                UNIQUE (tenant_id, canonical_key),
            CONSTRAINT ck_improvement_subjects_key_grammar
                CHECK (canonical_key ~ '^(gh|url|std|product|paper|self):\S+$'),
            CONSTRAINT ck_improvement_subjects_gh_key_lowercase
                CHECK (left(canonical_key, 3) <> 'gh:'
                       OR canonical_key = lower(canonical_key)),
            CONSTRAINT ck_improvement_subjects_gh_key_owner_name
                CHECK (left(canonical_key, 3) <> 'gh:'
                       OR canonical_key ~ '^gh:[^/\s]+/[^/\s]+$'),
            CONSTRAINT ck_improvement_subjects_fingerprint_object
                CHECK (jsonb_typeof(fingerprint) = 'object'),
            CONSTRAINT ck_improvement_subjects_provenance_object
                CHECK (jsonb_typeof(provenance) = 'object')
        )
        """
    )

    # ---- coord.improvement_verdicts --------------------------------------
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.improvement_verdicts (
            verdict_id     UUID        NOT NULL DEFAULT gen_random_uuid(),
            tenant_id      UUID        NOT NULL,
            run_id         UUID        NOT NULL,
            subject_id     UUID        NOT NULL,
            lens_id        TEXT        NOT NULL,
            origin         TEXT        NOT NULL,
            ring           TEXT        NOT NULL,
            fit_score      SMALLINT,
            relevance      TEXT,
            rationale      TEXT,
            evidence       JSONB       NOT NULL DEFAULT '[]',
            cells          JSONB,
            review_by      DATE,
            legacy_action  TEXT,
            legacy_claim   TEXT,
            recorded_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
            CONSTRAINT improvement_verdicts_pkey PRIMARY KEY (verdict_id),
            CONSTRAINT uq_improvement_verdicts_run_subject_lens
                UNIQUE (run_id, subject_id, lens_id),
            CONSTRAINT fk_improvement_verdicts_run
                FOREIGN KEY (tenant_id, run_id)
                REFERENCES coord.improvement_runs (tenant_id, run_id),
            CONSTRAINT fk_improvement_verdicts_subject
                FOREIGN KEY (tenant_id, subject_id)
                REFERENCES coord.improvement_subjects (tenant_id, subject_id),
            CONSTRAINT ck_improvement_verdicts_lens_nonempty
                CHECK (btrim(lens_id) <> ''),
            CONSTRAINT ck_improvement_verdicts_origin
                CHECK (origin IN ('run', 'legacy')),
            CONSTRAINT ck_improvement_verdicts_ring
                CHECK (ring IN ('assess', 'caution')),
            CONSTRAINT ck_improvement_verdicts_caution_has_rationale
                CHECK (ring <> 'caution'
                       OR (rationale IS NOT NULL AND btrim(rationale) <> '')),
            CONSTRAINT ck_improvement_verdicts_fit_score_range
                CHECK (fit_score BETWEEN 0 AND 10),
            CONSTRAINT ck_improvement_verdicts_relevance
                CHECK (relevance IN ('high', 'medium', 'low')),
            CONSTRAINT ck_improvement_verdicts_evidence_array
                CHECK (jsonb_typeof(evidence) = 'array'),
            CONSTRAINT ck_improvement_verdicts_cells_array
                CHECK (jsonb_typeof(cells) = 'array'),
            CONSTRAINT ck_improvement_verdicts_legacy_fields_only_legacy
                CHECK (origin = 'legacy'
                       OR (legacy_action IS NULL AND legacy_claim IS NULL))
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_improvement_verdicts_tenant_subject_recorded
            ON coord.improvement_verdicts (tenant_id, subject_id, recorded_at DESC)
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_improvement_verdicts_tenant_review_by
            ON coord.improvement_verdicts (tenant_id, review_by)
        """
    )

    # ---- coord.improvement_initiatives -----------------------------------
    # Before the candidates, which reference it.
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.improvement_initiatives (
            initiative_id        UUID        NOT NULL DEFAULT gen_random_uuid(),
            tenant_id            UUID        NOT NULL,
            work_unit_slug       TEXT        NOT NULL,
            origin               TEXT        NOT NULL,
            subject_ids          UUID[]      NOT NULL DEFAULT '{}',
            created_by           TEXT        NOT NULL,
            registration_text    TEXT,
            registration         JSONB,
            registration_sha256  TEXT,
            registered_at        TIMESTAMPTZ,
            amendments           JSONB       NOT NULL DEFAULT '[]',
            due_at               TIMESTAMPTZ,
            read_back_gate_id    UUID,
            withdrawn_at         TIMESTAMPTZ,
            withdrawn_reason     TEXT,
            created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
            CONSTRAINT improvement_initiatives_pkey PRIMARY KEY (initiative_id),
            CONSTRAINT uq_improvement_initiatives_tenant_initiative
                UNIQUE (tenant_id, initiative_id),
            CONSTRAINT uq_improvement_initiatives_tenant_work_unit
                UNIQUE (tenant_id, work_unit_slug),
            CONSTRAINT ck_improvement_initiatives_work_unit_nonempty
                CHECK (btrim(work_unit_slug) <> ''),
            CONSTRAINT ck_improvement_initiatives_origin
                CHECK (origin IN ('adopted', 'legacy')),
            CONSTRAINT ck_improvement_initiatives_created_by_nonempty
                CHECK (btrim(created_by) <> ''),
            CONSTRAINT ck_improvement_initiatives_registration_whole
                CHECK (num_nonnulls(registration_text, registration,
                                    registration_sha256, registered_at)
                       IN (0, 4)),
            CONSTRAINT ck_improvement_initiatives_registration_object
                CHECK (jsonb_typeof(registration) = 'object'),
            CONSTRAINT ck_improvement_initiatives_registration_sha256
                CHECK (registration_sha256 ~ '^[0-9a-f]{64}$'),
            CONSTRAINT ck_improvement_initiatives_amendments_array
                CHECK (jsonb_typeof(amendments) = 'array'),
            CONSTRAINT ck_improvement_initiatives_amendments_need_registration
                CHECK (registration_text IS NOT NULL OR amendments = '[]'),
            CONSTRAINT ck_improvement_initiatives_withdrawn_has_reason
                CHECK ((withdrawn_at IS NULL AND withdrawn_reason IS NULL)
                       OR (withdrawn_at IS NOT NULL
                           AND withdrawn_reason IS NOT NULL
                           AND btrim(withdrawn_reason) <> ''))
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_improvement_initiatives_tenant_due
            ON coord.improvement_initiatives (tenant_id, due_at)
            WHERE withdrawn_at IS NULL
        """
    )

    # ---- coord.improvement_candidates ------------------------------------
    op.execute(
        r"""
        CREATE TABLE IF NOT EXISTS coord.improvement_candidates (
            candidate_id      UUID        NOT NULL DEFAULT gen_random_uuid(),
            tenant_id         UUID        NOT NULL,
            identity_key      TEXT        NOT NULL,
            lens_id           TEXT        NOT NULL,
            title             TEXT,
            statement         TEXT        NOT NULL,
            serves            TEXT[]      NOT NULL DEFAULT '{}',
            subject_ids       UUID[]      NOT NULL DEFAULT '{}',
            origin_run_id     UUID        NOT NULL,
            last_run_id       UUID        NOT NULL,
            score             NUMERIC,
            score_scale       TEXT,
            citations         JSONB,
            confidence        TEXT,
            effort_class      TEXT,
            state             TEXT        NOT NULL DEFAULT 'open',
            state_reason      TEXT,
            decided_by        TEXT,
            decided_at        TIMESTAMPTZ,
            initiative_id     UUID,
            seen_count        INTEGER     NOT NULL DEFAULT 1,
            imported_edge_id  UUID,
            first_seen_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
            last_seen_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
            CONSTRAINT improvement_candidates_pkey PRIMARY KEY (candidate_id),
            CONSTRAINT uq_improvement_candidates_tenant_identity
                UNIQUE (tenant_id, identity_key),
            CONSTRAINT fk_improvement_candidates_origin_run
                FOREIGN KEY (tenant_id, origin_run_id)
                REFERENCES coord.improvement_runs (tenant_id, run_id),
            CONSTRAINT fk_improvement_candidates_last_run
                FOREIGN KEY (tenant_id, last_run_id)
                REFERENCES coord.improvement_runs (tenant_id, run_id),
            CONSTRAINT fk_improvement_candidates_initiative
                FOREIGN KEY (tenant_id, initiative_id)
                REFERENCES coord.improvement_initiatives (tenant_id, initiative_id),
            CONSTRAINT ck_improvement_candidates_identity_key
                CHECK (identity_key ~ '^[^/\s]+/[^/\s]+$'
                       AND split_part(identity_key, '/', 1) = lens_id),
            CONSTRAINT ck_improvement_candidates_statement_nonempty
                CHECK (btrim(statement) <> ''),
            CONSTRAINT ck_improvement_candidates_score_finite
                CHECK (score > '-Infinity' AND score < 'Infinity'),
            CONSTRAINT ck_improvement_candidates_citations_json
                CHECK (jsonb_typeof(citations) IN ('object', 'array')),
            CONSTRAINT ck_improvement_candidates_state
                CHECK (state IN ('open', 'adopted', 'declined', 'recycled',
                                 'superseded')),
            CONSTRAINT ck_improvement_candidates_adopted_has_initiative
                CHECK (state <> 'adopted' OR initiative_id IS NOT NULL),
            CONSTRAINT ck_improvement_candidates_declined_has_reason
                CHECK (state <> 'declined'
                       OR (state_reason IS NOT NULL AND btrim(state_reason) <> '')),
            CONSTRAINT ck_improvement_candidates_decision_attributed
                CHECK (state NOT IN ('adopted', 'declined')
                       OR (decided_by IS NOT NULL AND btrim(decided_by) <> ''
                           AND decided_at IS NOT NULL)),
            CONSTRAINT ck_improvement_candidates_seen_count_positive
                CHECK (seen_count >= 1)
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_improvement_candidates_tenant_state_lens
            ON coord.improvement_candidates (tenant_id, state, lens_id)
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS ux_improvement_candidates_imported_edge
            ON coord.improvement_candidates (tenant_id, imported_edge_id)
            WHERE imported_edge_id IS NOT NULL
        """
    )

    # ---- comments --------------------------------------------------------
    op.execute(
        """
        COMMENT ON TABLE coord.improvement_runs IS
            'One row per improvement run: one survey of one lens. Written by the coord improvement module. A NULL column is UNKNOWN, never zero or none, unless its own comment or the state of the row gives NULL a meaning. Plan 2026-12-07-scheduled-improvement-scouts-with-measured-outcomes, Phase 7.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_runs.fire_id IS
            'The recurring-agent fire this run answers; at most one run per (tenant, fire). NULL for a run no schedule placed. Soft link, no foreign key.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_runs.lens_id IS
            'Taxonomy lens surveyed, e.g. aspect-authn. NULL for a run with no lens (maintenance, outcome_read).'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_runs.taxonomy_ref IS
            'The taxonomy document and version the assignment was computed from, e.g. product_intent/continuous-improvement@v3.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_runs.state IS
            'assigned | recorded | failed | skipped | abandoned. Coord owns the vocabulary, so there is no CHECK on it. A run happened only when it reads recorded.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_runs.verification IS
            'unverified | verified | partial | disputed | not_applicable. Coord owns the vocabulary, so there is no CHECK on it. Figures and the independence statement are in verification_detail.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_runs.unknown_reads IS
            'Reads that returned UNKNOWN during the run. [] = the run reported none; NULL = the run did not report.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_runs.lens_proposals IS
            'Lenses the run proposes. Data only: a run never writes the taxonomy. [] = none proposed; NULL = not reported.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_runs.report_slug IS
            'Plan-library slug of the report body. Soft link: an unreadable body renders UNKNOWN, never empty.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_runs.assigned_at IS
            'When the survey was made. An import sets the historical date; created_at is when the row was written.'
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.improvement_subjects IS
            'One row per outside project, standard, product or paper an improvement run has judged, per tenant. Tenants never share a subject. Plan 2026-12-07-scheduled-improvement-scouts-with-measured-outcomes, Phase 7.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_subjects.canonical_key IS
            'gh: (owner/name, lowercase) | url: | std: | product: | paper: | self: followed by the identity, with no whitespace.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_subjects.aliases IS
            'Other canonical keys that name the same subject, such as a renamed repository.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_subjects.fingerprint_changed_at IS
            'When a maintenance pass last saw a MATERIAL fingerprint change. fingerprint_at is when the fingerprint was last read.'
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.improvement_verdicts IS
            'One verdict per (run, subject, lens). Append-only by the rule of the coord write door, not enforced by the database: a newer opinion is a new row from a later run. An importer merges the entries one run holds twice for a subject. Plan 2026-12-07-scheduled-improvement-scouts-with-measured-outcomes, Phase 7.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_verdicts.ring IS
            'assess | caution, the only rings a run may write; caution needs a rationale. TRIAL, ADOPT and ARCHIVE are derived on read and never stored.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_verdicts.fit_score IS
            '0 to 10. NULL = unlabelled, never zero.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_verdicts.relevance IS
            'high | medium | low. An imported label outside these three is stored as NULL here and keeps its distinction in fit_score, so NULL on origin legacy does not mean the label was missing.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_verdicts.evidence IS
            'Array of evidence pins: a source url or file with its commit and lines. Coord refuses an unpinned entry at the write door.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_verdicts.legacy_claim IS
            'What an imported entry claimed about itself, e.g. claimed integrated, unverified. Never evidence of adoption. Only on origin legacy.'
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.improvement_candidates IS
            'One improvement candidate per (tenant, lens-id/slug); seeing it again bumps seen_count. Fade is derived on read and never stored. Plan 2026-12-07-scheduled-improvement-scouts-with-measured-outcomes, Phase 7.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_candidates.identity_key IS
            'lens_id, a slash, and a slug. The part before the slash equals lens_id.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_candidates.state IS
            'open | adopted (needs an initiative) | declined (needs a reason, remembered) | recycled (the lens is asked for more evidence) | superseded.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_candidates.initiative_id IS
            'The initiative this candidate was adopted into. NULL = no initiative yet.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_candidates.imported_edge_id IS
            'The plan-library follow-up edge this candidate was imported from at the cutover. NULL for a candidate born in the ledger.'
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.improvement_initiatives IS
            'One row per work unit adopted from a candidate (origin adopted) or matched to a pre-ledger entry (origin legacy). The outcome is derived from the frozen registration and attested readings, never stored. Plan 2026-12-07-scheduled-improvement-scouts-with-measured-outcomes, Phase 7.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_initiatives.subject_ids IS
            'The coord.improvement_subjects this initiative draws on. Carried here because a legacy initiative has no candidate.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_initiatives.registration_text IS
            'The outcome registration exactly as frozen. The coord write door never rewrites it; the database does not enforce that. NULL = not registered, so the initiative is unmeasured.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_initiatives.registration_sha256 IS
            'sha256 of the UTF-8 bytes of registration_text, 64 lowercase hex digits with no prefix.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_initiatives.amendments IS
            'Array of later amendments, each with text, digest, at and by. Appended; they never replace the frozen text.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_initiatives.withdrawn_at IS
            'When the initiative was withdrawn, with its reason. NULL = not withdrawn.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.improvement_initiatives.due_at IS
            'When the outcome is due, resolved from the registration. NULL = unknown: not registered, or due relative to a land that has not happened.'
        """
    )


def downgrade() -> None:
    """Drop the five ledger tables, referencing tables first."""
    op.execute("DROP TABLE IF EXISTS coord.improvement_candidates")
    op.execute("DROP TABLE IF EXISTS coord.improvement_initiatives")
    op.execute("DROP TABLE IF EXISTS coord.improvement_verdicts")
    op.execute("DROP TABLE IF EXISTS coord.improvement_subjects")
    op.execute("DROP TABLE IF EXISTS coord.improvement_runs")
