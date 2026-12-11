"""coord.test_selection_inputs / coord.test_selection_core_sets + the shadow-row unique index.

Phase 6.0 (web migration) of plan
``2026-11-07-coord-shadow-test-selector-and-its-assessment`` (qontinui-dev-notes,
"plan D"). Creates two new, empty tables, one secondary index on the new inputs
table, and one partial UNIQUE index on plan C's existing
``coord.test_selection_decisions`` (the tables' primary keys are their own
indexes besides)::

    coord.test_selection_inputs (decision_id -> test_selection_decisions.id, ...)
        idx_test_selection_inputs_tenant_created (tenant_id, created_at DESC)
    coord.test_selection_core_sets (tenant_id, pinned_digest) PRIMARY KEY
    coord.test_selection_decisions
        uq_test_selection_decisions_shadow  UNIQUE (repo, job, ref_class, head_sha,
            proposal_id, selector_version) NULLS NOT DISTINCT
            WHERE source = 'coord_selector'

Why this storage exists
=======================

Plan D's shadow selector door (not yet written; this revision lands its storage
first, per ``alembic-sole-authorship``) will decide, for each typed job on a
candidate or a PR head, which tests it WOULD have run, and record that decision
as a
``source = 'coord_selector'`` row in plan C's ``coord.test_selection_decisions``
(``coord_test_selection_01``). A shadow decision is never a verdict; its whole
value is the later assessment -- comparing what the selector would have skipped
against what the full run actually caught. That assessment needs the decision's
INPUTS, not only its digests, and plan C's row carries digests only:

* ``coord.test_selection_inputs`` -- one row per shadow manifest row, keyed on
  the decision it explains (``ON DELETE CASCADE``, so plan C's retention sweep
  of a decision takes its inputs with it). It holds the diff paths the selector
  read, the trigger hits, the environment classes of the job and of the map,
  the deferred groups, the per-rung escalation ladder, the scanner version, and
  ``decided_before_outcome`` -- whether the decision was written before the
  job's outcome was known. Only a decision taken blind is admissible evidence.
* ``coord.test_selection_core_sets`` -- the pinned (always-run) core set,
  CONTENT-ADDRESSED by the ``pinned_digest`` plan C's row already carries, so N
  decisions sharing one core set store its membership once. The digest is the
  key; ``tree_sha`` and ``scanner_version`` record what produced it.
* ``uq_test_selection_decisions_shadow`` -- plan C's only unique index,
  ``uq_test_selection_decisions_repo_check_run``, keys on ``check_run_id``,
  which is normally NULL on a selector row (it decides before any check run
  exists). With nothing unique on a shadow row, a 60 s ticker re-deciding the
  same head, or a new leader after a failover, would write duplicate decisions
  and double-count them in the assessment. The contract for the coming writer:
  it INSERTs shadow rows with ``ON CONFLICT (repo, job, ref_class, head_sha,
  proposal_id, selector_version) WHERE source = 'coord_selector' DO NOTHING``
  against THIS index. The index is ``NULLS NOT DISTINCT`` (PostgreSQL 15+)
  because ``proposal_id`` is NULL on every off-train decision, and
  ``ref_class`` / ``selector_version`` are nullable in plan C's table: under
  the default NULLS DISTINCT, any NULL key column would make every row unique
  and the dedupe would silently not happen. It is partial on
  ``source = 'coord_selector'`` so plan C's ``ci_annotation`` rows (one per
  check run, shards and attempts included) are untouched.

Schema notes
============

* ``df_paths`` is a jsonb ARRAY of ``{"path", "status", "dir_slot"}`` objects;
  ``rungs`` a jsonb ARRAY with one object per escalation rung (mode, run-set
  size, duration share). Both are CHECKed ``jsonb_typeof = 'array'`` and default
  to ``'[]'`` -- an empty array is "none", a scalar or object is a writer bug.
* ``members`` is a jsonb OBJECT mapping test id -> class, CHECKed
  ``jsonb_typeof = 'object'``.
* ``head_branch`` is NULL for a merge-train candidate (whose ref is synthetic).
* Digests are lowercase 64-hex (sha256); shas are 40-hex, the convention of the
  parent table.

Both indexes are built CONCURRENTLY in ``autocommit_block()``, the parent's
convention. For ``test_selection_decisions``, which already holds rows, a plain
CREATE INDEX would take a SHARE lock blocking coord's ingest for the build. A
killed CONCURRENTLY build leaves an INVALID index that ``IF NOT EXISTS`` would
then skip, so ``upgrade()`` reads ``pg_index.indisvalid`` after each build and
REFUSES an invalid one with the recovery named (cf.
``cirscope_02_devices_ci_runner_scope_index``). The downgrade drops the shadow
index CONCURRENTLY too, since this revision does not own that table.

``CREATE TABLE coord.test_selection_inputs`` takes a SHARE ROW EXCLUSIVE lock on
``coord.test_selection_decisions`` to add the foreign key, so it runs under
``SET LOCAL lock_timeout = '3s'``: a long-held lock there fails this revision
fast instead of queueing coord's ingest behind it.
The ``SET LOCAL`` ends with the migration transaction (and ``env.py`` resets
``lock_timeout`` after each revision), so nothing restores it by hand.

Merge-train classifier disposition
==================================
The ``indisvalid`` probe runs SQL through ``op.get_bind().execute``, which
coord's migration classifier does not admit, so this PR takes the escalated
land path -- the same trade ``cirscope_02`` makes, acceptable for additive DDL.

Idempotency / authorship posture
================================
* ``CREATE TABLE IF NOT EXISTS`` / ``CREATE ... INDEX CONCURRENTLY IF NOT EXISTS``,
  with a symmetric ``downgrade()``.
* alembic is the SOLE author of the ``coord.*`` schema (served policy
  ``production-and-cost`` ``alembic-sole-authorship``). coord does not write
  these tables yet. The contract for its coming writer and readers: INSERT,
  SELECT and prune-DELETE only, and a read degrades on ``42P01`` / ``42703``
  (the shadow door records nothing and the assessment reports UNKNOWN), never
  to a silent empty.

Chaining
========
``down_revision`` -- ``dev_action_03_stats_tenant_key``, main's single alembic head
when this revision was re-pointed on 2026-12-07 (``scripts/ci/count_alembic_heads.py``:
HEAD_COUNT=1). A re-point is three coupled edits: ``down_revision``, the
``Revises:`` line below, and ``_PARENT_REVISION_ID`` in
``tests/test_coord_test_selection_02_shadow_inputs_migration.py``.

Revision ID: coord_test_selection_02
Revises: dev_action_03_stats_tenant_key
Create Date: 2026-12-06
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "coord_test_selection_02"
down_revision: str | None = "dev_action_03_stats_tenant_key"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

INPUTS_INDEX = "idx_test_selection_inputs_tenant_created"
SHADOW_INDEX = "uq_test_selection_decisions_shadow"


def _require_valid(index_name: str, table: str) -> None:
    """Refuse unless ``coord.<index_name>`` exists and is ``indisvalid``."""
    valid = (
        op.get_bind()
        .execute(
            sa.text(
                "SELECT i.indisvalid FROM pg_index i "
                "JOIN pg_class c ON c.oid = i.indexrelid "
                "JOIN pg_namespace n ON n.oid = c.relnamespace "
                "WHERE n.nspname = 'coord' AND c.relname = :n"
            ),
            {"n": index_name},
        )
        .scalar()
    )
    if valid is not True:
        if valid is None:
            raise RuntimeError(
                f"coord.{index_name} is absent after CREATE INDEX CONCURRENTLY IF "
                "NOT EXISTS reported success; nothing was left to drop. Re-run "
                "this revision and inspect the database if it persists."
            )
        raise RuntimeError(
            f"coord.{index_name} is INVALID after CREATE INDEX CONCURRENTLY IF NOT "
            "EXISTS — a killed concurrent build left it (IF NOT EXISTS skipped it). "
            "If pg_stat_progress_create_index shows no build still running on "
            f"coord.{table}, run `DROP INDEX CONCURRENTLY coord.{index_name}` "
            "(it drops an INVALID index without blocking the table) and re-run "
            "this revision."
        )


def upgrade() -> None:
    """Create the two shadow-selector tables and the two indexes. Idempotent."""
    # The FK takes a SHARE ROW EXCLUSIVE lock on coord.test_selection_decisions;
    # bound the wait so a held lock fails this revision instead of queueing
    # coord's ingest behind it.
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.test_selection_inputs (
            decision_id             bigint       PRIMARY KEY
                REFERENCES coord.test_selection_decisions (id) ON DELETE CASCADE,
            tenant_id               uuid         NOT NULL,
            head_branch             text,
            df_paths                jsonb        NOT NULL DEFAULT '[]'::jsonb,
            trigger_hits            text[]       NOT NULL DEFAULT '{}',
            env_class_job           text,
            env_class_map           text,
            deferred_groups         text[]       NOT NULL DEFAULT '{}',
            rungs                   jsonb        NOT NULL DEFAULT '[]'::jsonb,
            scanner_version         text,
            decided_before_outcome  boolean      NOT NULL,
            created_at              timestamptz  NOT NULL DEFAULT now(),
            CONSTRAINT ck_test_selection_inputs_df_paths_array
                CHECK (jsonb_typeof(df_paths) = 'array'),
            CONSTRAINT ck_test_selection_inputs_rungs_array
                CHECK (jsonb_typeof(rungs) = 'array')
        )
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_selection_inputs.decision_id IS
            'The coord_selector decision row these inputs explain; deleted with it (ON DELETE CASCADE).'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_selection_inputs.tenant_id IS
            'The repo''s proven owner tenant; the writer sets it to the decision row''s tenant_id (not enforced by a constraint).'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_selection_inputs.head_branch IS
            'Head branch the selector decided for; NULL for a merge-train candidate, whose ref is synthetic.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_selection_inputs.df_paths IS
            'JSON array of the diff paths the selector read, each {"path","status","dir_slot"}; an empty array is no paths.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_selection_inputs.trigger_hits IS
            'Trigger rules the diff matched, verbatim; empty when none fired.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_selection_inputs.env_class_job IS
            'Environment class of the job being decided; NULL when underivable.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_selection_inputs.env_class_map IS
            'Environment class the coverage map was recorded under; NULL when underivable.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_selection_inputs.deferred_groups IS
            'Test groups the selector would have deferred (J minus R, by group); empty when none.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_selection_inputs.rungs IS
            'JSON array, one object per escalation rung: its mode, run-set size and duration share.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_selection_inputs.scanner_version IS
            'Version of the diff/trigger scanner that produced these inputs; NULL when not reported.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_selection_inputs.decided_before_outcome IS
            'True when the decision was written before the job''s outcome was known; only a blind decision is admissible assessment evidence.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_selection_inputs.created_at IS
            'When coord wrote the row.'
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.test_selection_inputs IS
            'The inputs of one coord_selector shadow decision (plan D), keyed on its coord.test_selection_decisions row. '
            'Never a verdict; read by the shadow selector''s assessment.'
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.test_selection_core_sets (
            tenant_id        uuid         NOT NULL,
            pinned_digest    text         NOT NULL,
            scanner_version  text         NOT NULL,
            tree_sha         text         NOT NULL,
            members          jsonb        NOT NULL,
            created_at       timestamptz  NOT NULL DEFAULT now(),
            CONSTRAINT pk_test_selection_core_sets PRIMARY KEY (tenant_id, pinned_digest),
            CONSTRAINT ck_test_selection_core_sets_pinned_digest
                CHECK (pinned_digest ~ '^[0-9a-f]{64}$'),
            CONSTRAINT ck_test_selection_core_sets_tree_sha
                CHECK (tree_sha ~ '^[0-9a-f]{40}$'),
            CONSTRAINT ck_test_selection_core_sets_members_object
                CHECK (jsonb_typeof(members) = 'object')
        )
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_selection_core_sets.tenant_id IS
            'Tenant that owns the core set; half of the primary key.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_selection_core_sets.pinned_digest IS
            'sha256 (lowercase 64-hex) of the core set, the pinned_digest a decision row carries; the content address.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_selection_core_sets.scanner_version IS
            'Version of the scanner that derived the core set.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_selection_core_sets.tree_sha IS
            '40-hex tree the core set was derived from.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_selection_core_sets.members IS
            'JSON object mapping each core test id to its class.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_selection_core_sets.created_at IS
            'When coord first wrote this content address.'
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.test_selection_core_sets IS
            'Content-addressed pinned (always-run) core sets of the shadow selector (plan D), keyed on (tenant_id, pinned_digest).'
        """
    )
    # CONCURRENTLY: does not block coord's ingest on the populated decisions
    # table. Each build is then checked VALID, since IF NOT EXISTS would keep a
    # killed build's INVALID leftover.
    with op.get_context().autocommit_block():
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_test_selection_inputs_tenant_created
                ON coord.test_selection_inputs (tenant_id, created_at DESC)
            """
        )
        _require_valid(INPUTS_INDEX, "test_selection_inputs")
        op.execute(
            """
            CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_test_selection_decisions_shadow
                ON coord.test_selection_decisions
                    (repo, job, ref_class, head_sha, proposal_id, selector_version)
                NULLS NOT DISTINCT
                WHERE source = 'coord_selector'
            """
        )
        _require_valid(SHADOW_INDEX, "test_selection_decisions")


def downgrade() -> None:
    """Drop the shadow-row unique index and the two shadow-selector tables.

    The shadow index sits on plan C's table, which this revision does not own,
    so it is dropped CONCURRENTLY rather than under an ACCESS EXCLUSIVE lock.
    """
    with op.get_context().autocommit_block():
        op.execute(
            "DROP INDEX CONCURRENTLY IF EXISTS coord.uq_test_selection_decisions_shadow"
        )
    op.execute("DROP INDEX IF EXISTS coord.idx_test_selection_inputs_tenant_created")
    op.execute("DROP TABLE IF EXISTS coord.test_selection_core_sets")
    op.execute("DROP TABLE IF EXISTS coord.test_selection_inputs")
