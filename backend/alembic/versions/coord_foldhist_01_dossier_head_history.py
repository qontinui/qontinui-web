"""coord.dossier_head_history + coord.findings_steward_cycles — what each fold and cycle did

Revision ID: coord_foldhist_01_dossier_head_history
Revises: coord_agent_questions_multi_pick_01
Create Date: 2026-12-23

Phase 1 of plan
``qontinui-dev-notes/plans/2026-12-11-coord-keeps-no-dossier-fold-history.md``,
**schema only**. The writers (coord's finding-post insert under a SAVEPOINT)
are that plan's Phase 2 and the backfill route and read door its Phase 3, both
``qontinui-coord`` PRs that land after this one. Nothing reads or writes these
tables until then.

What a row is
=============
``coord.dossier_head_history`` — one row per head-shaped ``kind = 'dossier'``
finding (``title NOT LIKE 'DOSSIER-%'``): role ``open`` when it supersedes
nothing, ``fold`` when it does, ``retraction`` for a ``RETRACTED ...`` pointer.
It is a summary of ONE head transition and its delta against the head it
supersedes, never a copy of the head (plan D2).

``coord.findings_steward_cycles`` — one row per findings-steward journal post
(``kind = 'status'``, ``topic = 'findings-steward:journal'``), parsed from its
``artifact_refs``. EVERY journal gets a row, however malformed: a missing row
means the writer did not run, a row with ``counts`` NULL means the journal's
shape drifted (plan D3).

Columns that are easy to misread
================================
* ``prior_found`` — false when ``supersedes`` names no row in the same tenant;
  NULL on a row that supersedes nothing.
* ``supersedes_slug`` — the superseded row's slug; differs from ``slug`` on a
  re-key.
* ``count_delta`` — ``recurrence_count - prior_recurrence_count``, so it may be
  negative. NULL unless both sides are known.
* ``evidence_added`` / ``evidence_removed`` / ``adjacent_added`` /
  ``archives_added`` — ``text[]``, not ``uuid[]``: evidence values are free
  JSON and a cast failure must not drop the row. NULL means "not derivable"
  (a side did not parse, or the prior was not found); ``{}`` means "nothing".
* ``folded_by_changed`` — false when the stamp was copied forward unchanged
  from the prior head.
* ``steward_session`` / ``steward_device`` — the journal's own ``session`` /
  ``device`` keys, TEXT for the same free-JSON reason. ``posting_session`` is
  the finding's ``author_session``.
* ``counts_dropped_keys`` — the ``counts`` keys whose values were not
  non-negative integers; NULL when ``counts`` itself did not parse.
* ``cycle_seconds`` / ``population`` / ``passes`` / ``pulls`` carry NO sign
  CHECK: a real journal (finding ``c0a28b3f``, 2026-12-18) reported a negative
  ``cycle_seconds``, and a CHECK here would lose that journal's whole row.
* ``written_by`` — ``post`` (in the finding's own transaction) or
  ``backfill``.

No foreign key to ``coord.findings``, on purpose
================================================
A history row must outlive its finding (plan D6). A foreign key would either
block a later findings retention sweep or cascade it into the history. Both
tables are NEVER swept; their ``COMMENT ON TABLE`` says so, and Phase 2 adds a
coord test that refuses either name in ``table_retention.rs``.

No row-level security and no GRANT, like the sibling
``coord_smckpt_01_success_metric_checkpoint_results``.

Indexes
=======
* ``idx_dossier_head_history_slug_occurred`` — one slug's history, newest
  first, with ``finding_id`` as the keyset tiebreak.
* ``idx_dossier_head_history_tenant_occurred`` — the windowed counts.
* ``idx_findings_steward_cycles_tenant_occurred`` — a tenant's cycles, newest
  first, same tiebreak.

Each is a static ``CREATE INDEX CONCURRENTLY IF NOT EXISTS`` inside
``op.get_context().autocommit_block()``: coord's merge-train migration
classifier
(``qontinui-coord/crates/coord/src/pr_merge/migration_classifier.rs``) admits
no other standalone index build without a new-table claim, and this form needs
none. ``autocommit_block`` commits the transaction ``env.py`` opened, so the
tables and comments are durable before the builds start. A KILLED concurrent build leaves an INVALID index that ``IF NOT EXISTS``
would then skip — check ``pg_index.indisvalid``, ``DROP INDEX`` and re-run.

No ``lock_timeout``: every statement creates a NEW object, so nothing queues
behind a lock held on a populated table.

Idempotency and deploy ordering
===============================
``IF NOT EXISTS`` / ``IF EXISTS`` throughout, constraints inline so they ride
the table's guard. Served policy ``production-and-cost``
``alembic-sole-authorship``: this revision lands and deploys before any coord
code that touches the tables.

Hand-written: ``alembic revision --autogenerate`` is banned in this repo.
``down_revision`` is the local head at authoring time; coord re-points it at
land time if the head moves.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "coord_foldhist_01_dossier_head_history"
down_revision: str | Sequence[str] | None = "coord_agent_questions_multi_pick_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create both history tables, their comments and their read indexes."""
    # Kept for the same collision-safety reason every sibling coord.*
    # revision keeps it.
    op.execute("CREATE SCHEMA IF NOT EXISTS coord")

    # 1. One row per dossier head transition (plan D2).
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.dossier_head_history (
            tenant_id               UUID NOT NULL,
            finding_id              UUID NOT NULL,
            role                    TEXT NOT NULL,
            scope                   TEXT NOT NULL,
            topic                   TEXT NULL,
            resource_keys           TEXT[] NOT NULL DEFAULT '{}',
            slug                    TEXT NULL,
            supersedes              UUID NULL,
            supersedes_slug         TEXT NULL,
            prior_found             BOOLEAN NULL,
            occurred_at             TIMESTAMPTZ NOT NULL,
            recorded_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
            written_by              TEXT NOT NULL,
            recurrence_count        INTEGER NULL,
            prior_recurrence_count  INTEGER NULL,
            count_delta             INTEGER NULL,
            readiness               TEXT NULL,
            first_seen              DATE NULL,
            last_seen               DATE NULL,
            evidence_n              INTEGER NULL,
            adjacent_n              INTEGER NULL,
            evidence_added          TEXT[] NULL,
            evidence_removed        TEXT[] NULL,
            adjacent_added          TEXT[] NULL,
            archives_added          TEXT[] NULL,
            body_bytes              INTEGER NULL,
            folded_by               TEXT NULL,
            folded_by_changed       BOOLEAN NULL,
            posting_session         UUID NULL,
            posting_device          UUID NULL,

            CONSTRAINT dossier_head_history_pkey
                PRIMARY KEY (tenant_id, finding_id),

            CONSTRAINT ck_dossier_head_history_role
                CHECK (role IN ('open', 'fold', 'retraction')),

            CONSTRAINT ck_dossier_head_history_written_by
                CHECK (written_by IN ('post', 'backfill')),

            CONSTRAINT ck_dossier_head_history_open_supersedes_nothing
                CHECK (role <> 'open' OR supersedes IS NULL),

            CONSTRAINT ck_dossier_head_history_fold_supersedes
                CHECK (role <> 'fold' OR supersedes IS NOT NULL),

            -- A delta needs both of its sides.
            CONSTRAINT ck_dossier_head_history_count_delta_sides
                CHECK (count_delta IS NULL
                       OR (recurrence_count IS NOT NULL
                           AND prior_recurrence_count IS NOT NULL)),

            -- count_delta is a difference, not a count: it may be negative.
            CONSTRAINT ck_dossier_head_history_non_negative
                CHECK ((recurrence_count IS NULL OR recurrence_count >= 0)
                       AND (prior_recurrence_count IS NULL
                            OR prior_recurrence_count >= 0)
                       AND (evidence_n IS NULL OR evidence_n >= 0)
                       AND (adjacent_n IS NULL OR adjacent_n >= 0)
                       AND (body_bytes IS NULL OR body_bytes >= 0)),

            CONSTRAINT ck_dossier_head_history_folded_by_size
                CHECK (folded_by IS NULL OR octet_length(folded_by) <= 128)
        )
        """
    )

    # 2. One row per findings-steward journal post (plan D3).
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.findings_steward_cycles (
            tenant_id                 UUID NOT NULL,
            journal_finding_id        UUID NOT NULL,
            prior_journal_finding_id  UUID NULL,
            occurred_at               TIMESTAMPTZ NOT NULL,
            recorded_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
            written_by                TEXT NOT NULL,
            cycle_number              INTEGER NULL,
            mode                      TEXT NULL,
            read_mode                 TEXT NULL,
            converged                 BOOLEAN NULL,
            converged_by              TEXT NULL,
            population                BIGINT NULL,
            passes                    BIGINT NULL,
            pulls                     BIGINT NULL,
            cycle_seconds             BIGINT NULL,
            counts                    JSONB NULL,
            counts_dropped_keys       TEXT[] NULL,
            held                      JSONB NULL,
            fold_heads                JSONB NULL,
            opened                    JSONB NULL,
            rolled                    JSONB NULL,
            steward_session           TEXT NULL,
            steward_device            TEXT NULL,
            posting_session           UUID NULL,
            parse_problems            TEXT[] NOT NULL DEFAULT '{}',

            CONSTRAINT findings_steward_cycles_pkey
                PRIMARY KEY (tenant_id, journal_finding_id),

            CONSTRAINT ck_findings_steward_cycles_written_by
                CHECK (written_by IN ('post', 'backfill')),

            CONSTRAINT ck_findings_steward_cycles_cycle_number
                CHECK (cycle_number IS NULL OR cycle_number >= 0),

            CONSTRAINT ck_findings_steward_cycles_counts_object
                CHECK (counts IS NULL OR jsonb_typeof(counts) = 'object'),

            CONSTRAINT ck_findings_steward_cycles_held_array
                CHECK (held IS NULL OR jsonb_typeof(held) = 'array')
        )
        """
    )

    # 3. The retention promise, on the objects themselves (plan D6).
    op.execute(
        """
        COMMENT ON TABLE coord.dossier_head_history IS
        'One row per dossier head or RETRACTED pointer posted: its delta against the head it supersedes. NEVER SWEPT: it must outlive its coord.findings row, whose retention nothing declares, so it has no foreign key. Plan 2026-12-11-coord-keeps-no-dossier-fold-history (D6).'
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.findings_steward_cycles IS
        'One row per findings-steward journal post: what the cycle counted. NEVER SWEPT: the journal finding expires after 14 days and this row must outlive it, so it has no foreign key. Plan 2026-12-11-coord-keeps-no-dossier-fold-history (D6).'
        """
    )

    # 4. The read indexes. Static literals, CONCURRENTLY, in an
    #    autocommit_block: the form coord's classifier admits (docstring).
    with op.get_context().autocommit_block():
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                idx_dossier_head_history_slug_occurred
            ON coord.dossier_head_history
               (tenant_id, slug, occurred_at DESC, finding_id DESC)
            """
        )
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                idx_dossier_head_history_tenant_occurred
            ON coord.dossier_head_history
               (tenant_id, occurred_at)
            """
        )
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                idx_findings_steward_cycles_tenant_occurred
            ON coord.findings_steward_cycles
               (tenant_id, occurred_at DESC, journal_finding_id DESC)
            """
        )


def downgrade() -> None:
    """Reverse: drop both tables; their indexes and constraints go with them.

    Destroys the recorded history. Rows whose findings still exist can be
    rebuilt by the plan's backfill route; the rest cannot.
    """
    op.execute("DROP TABLE IF EXISTS coord.findings_steward_cycles")
    op.execute("DROP TABLE IF EXISTS coord.dossier_head_history")
