"""coord.test_coverage_maps + recording_valid / producer_outcome / map_id on coord.test_coverage_map.

Phase 2 (web migration) of plan
``2026-11-07-coord-shadow-test-selector-and-its-assessment`` (qontinui-dev-notes,
"plan D"). Creates one new table and adds three nullable columns, two
constraints and one partial UNIQUE index to the existing per-test coverage
table::

    coord.test_coverage_maps (one row per producer run = one map)
        uq_test_coverage_maps_repo_head_env_run  UNIQUE (repo, head_sha, env_class, producer_run)
        uq_test_coverage_maps_id_repo_head        UNIQUE (id, repo, head_sha)  (the FK's target)
        idx_test_coverage_maps_repo_sealed        (repo, sealed_at DESC)
    coord.test_coverage_map
        + recording_valid   boolean NULL
        + producer_outcome  text    NULL  ck_test_coverage_map_producer_outcome  (NOT VALID, then VALIDATE)
        + map_id            bigint  NULL  fk_test_coverage_map_map_id
                                          (map_id, repo, head_sha) -> test_coverage_maps(id, repo, head_sha)
                                          ON DELETE CASCADE                     (NOT VALID, then VALIDATE)
        uq_test_coverage_map_map_test  UNIQUE (map_id, test_id) WHERE map_id IS NOT NULL

Why this storage exists
=======================

Today a coverage "map" is implicit: every ``coord.test_coverage_map`` row of a
``(repo, head_sha)`` is read as one map, keyed by
``uq_test_coverage_map_repo_head_test``. That cannot say whether a map is
COMPLETE (did every row the producer sent persist?), which environment class
recorded it, or whether a given row's recording is valid (a test that failed or
timed out under coverage recorded a partial file set). The shadow selector
(plan D) may only trust a map it can prove whole, so Phase 4's coord ingest will
write a header row here per producer run, attach each coverage row to it
(``map_id``), and SEAL the header once ``persisted_rows`` equals
``expected_rows`` and the rows' recomputed digest equals ``producer_digest``.
An unsealed map reads as missing (fail-closed).

What this revision deliberately does NOT do
===========================================

* It does NOT drop ``uq_test_coverage_map_repo_head_test``: coord's live UPSERT
  (``test_run_effects.rs``, ``ON CONFLICT (repo, head_sha, test_id)``) uses it
  as its conflict target. Phase 4's constraint-swap revision drops it, after
  first building the legacy partial unique index ``(repo, head_sha, test_id)
  WHERE map_id IS NULL``. That index is NOT built here: every row's ``map_id``
  is NULL until Phase 4 writes one, so it would duplicate the full constraint
  row for row over a ~15 GB table and do nothing until the drop.
* It backfills nothing. Every existing row keeps NULL in all three columns,
  which is "recorded before validity was tracked" -- UNKNOWN, never valid.

Lock and scan posture
=====================

``coord.test_coverage_map`` is coord's live ingest table (~13.1M rows, ~15 GB as
recorded on 2026-10-31 in ``coord_retention_idx_01_git_write_ledger_and_test_coverage_map``'s
docstring), so:

* The three ``ADD COLUMN``s are nullable with no default: metadata-only on
  PostgreSQL 11+, no rewrite. They and the two ``ADD CONSTRAINT ... NOT VALID``
  take ACCESS EXCLUSIVE briefly, so they run under ``SET LOCAL lock_timeout =
  '3s'`` -- a held lock fails this revision fast instead of queueing coord's
  ingest (and every reader) behind a waiting ACCESS EXCLUSIVE request.
* ``NOT VALID`` makes the add skip the full-table scan; new rows are checked
  from that moment. Each constraint is then ``VALIDATE``d in
  ``autocommit_block()``, in its own transaction under SHARE UPDATE EXCLUSIVE,
  which blocks neither readers nor writers (the two-step of
  ``coord_tenant_fk_01_repair_missing_tenant_fks``). Every existing row is NULL
  in both columns, so the validation cannot fail; it only pays the scan. The
  VALIDATEs run under a session-level ``SET lock_timeout = '30s'`` (the
  ``SET LOCAL`` above ended with the commit that opened the block), so a
  non-yielding anti-wraparound autovacuum fails the deploy with an error
  instead of hanging it; a re-run finishes a constraint left ``NOT VALID``.
* The partial unique index is built ``CONCURRENTLY`` in the same block, after
  ``RESET lock_timeout``: a bound there would time out the build's snapshot
  waits and leave the INVALID leftover the refusal below names. It holds no
  entries at build time (no row has a ``map_id``), but a concurrent build
  still scans the heap twice and waits for every older snapshot, so with the
  two VALIDATE scans the revision reads the table four times without a write
  lock -- plan the deploy's runtime for that, and expect it to wait behind a
  long-running transaction.
* The foreign key is composite, ``(map_id, repo, head_sha)`` against the
  header's ``UNIQUE (id, repo, head_sha)``, so a row can only attach to a map of
  its own repository and commit. Under MATCH SIMPLE a NULL ``map_id`` skips the
  check, so legacy rows are unaffected. A killed CONCURRENTLY build leaves an INVALID
  index that ``IF NOT EXISTS`` would then skip, so ``upgrade()`` reads
  ``pg_index.indisvalid`` afterwards and REFUSES an invalid one with the
  recovery named (cf. ``coord_test_selection_02_shadow_inputs``).

Retention contract
==================

A sealed map's ``persisted_rows`` describes the rows stored under it. A row-wise
age delete of ``coord.test_coverage_map`` would silently break that, so a map's
rows are removed by deleting its ``coord.test_coverage_maps`` row (ON DELETE
CASCADE), never row-wise. Plan
``2026-09-25-coord-git-write-ledger-and-test-coverage-map-have-no-retention``
must key its sweep on ``coord.test_coverage_maps``. The contract is also carried
on ``map_id``'s column comment.

Merge-train classifier disposition
==================================
The ``indisvalid`` probe runs SQL through ``op.get_bind().execute``, which
coord's migration classifier does not admit, so this PR takes the escalated
land path -- the same trade ``cirscope_02`` and ``coord_test_selection_02`` make,
acceptable for additive DDL.

Idempotency / authorship posture
================================
* ``CREATE TABLE IF NOT EXISTS``, ``ADD COLUMN IF NOT EXISTS``, each
  ``ADD CONSTRAINT`` guarded on ``pg_constraint``, ``VALIDATE`` (a no-op on a
  validated constraint), ``CREATE ... INDEX ... IF NOT EXISTS``; a symmetric
  ``downgrade()``.
* alembic is the SOLE author of the ``coord.*`` schema (served policy
  ``production-and-cost`` ``alembic-sole-authorship``). coord does not read or
  write any of these objects yet; its Phase 4 writer and readers degrade on
  ``42P01`` / ``42703`` (a map reads missing, never as a silent empty).

Chaining
========
``down_revision`` -- ``coord_test_results_autovac_01``, main's single alembic
head on 2026-12-08: authored on ``coord_test_selection_02`` (web#2512), then
re-pointed when the sibling revision landed ahead of it. A re-point is three
coupled edits: ``down_revision``, the ``Revises:`` line below, and
``_PARENT_REVISION_ID`` in
``tests/test_coord_test_coverage_maps_01_migration.py``.

Revision ID: coord_test_coverage_maps_01
Revises: coord_test_results_autovac_01
Create Date: 2026-12-07
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "coord_test_coverage_maps_01"
down_revision: str | None = "coord_test_results_autovac_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

MAP_TEST_INDEX = "uq_test_coverage_map_map_test"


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
    """Create the map header table, add the three row columns and their
    constraints, then validate and index out of transaction. Idempotent."""
    # The ADD COLUMNs and ADD CONSTRAINTs take ACCESS EXCLUSIVE on coord's live
    # ingest table; bound the wait so a held lock fails this revision instead
    # of queueing coord's ingest behind it. env.py RESETs it after the revision.
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.test_coverage_maps (
            id               bigint       GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
            repo             text         NOT NULL,
            head_sha         text         NOT NULL,
            env_class        text         NOT NULL,
            resolution       text         NOT NULL,
            producer_run     text         NOT NULL,
            expected_rows    integer      NOT NULL,
            producer_digest  text         NOT NULL,
            persisted_rows   integer,
            sealed_at        timestamptz,
            seal_failure     text,
            file_universe    text[]       NOT NULL DEFAULT '{}',
            tenant_id        uuid         NOT NULL,
            created_at       timestamptz  NOT NULL DEFAULT now(),
            updated_at       timestamptz  NOT NULL DEFAULT now(),
            CONSTRAINT uq_test_coverage_maps_repo_head_env_run
                UNIQUE (repo, head_sha, env_class, producer_run),
            CONSTRAINT uq_test_coverage_maps_id_repo_head
                UNIQUE (id, repo, head_sha),
            CONSTRAINT ck_test_coverage_maps_env_class
                CHECK (env_class ~ '^os:[a-z0-9_]+;services=([a-z0-9_]+(,[a-z0-9_]+)*)?$'),
            CONSTRAINT ck_test_coverage_maps_resolution
                CHECK (resolution IN ('test:module_group/code:file',
                                      'test:test/code:file',
                                      'test:test/code:function')),
            CONSTRAINT ck_test_coverage_maps_producer_digest
                CHECK (producer_digest ~ '^[0-9a-f]{64}$'),
            CONSTRAINT ck_test_coverage_maps_row_counts
                CHECK (expected_rows >= 0
                       AND (persisted_rows IS NULL OR persisted_rows >= 0))
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_test_coverage_maps_repo_sealed
            ON coord.test_coverage_maps (repo, sealed_at DESC)
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_coverage_maps.id IS
            'Map id; coord.test_coverage_map.map_id references it.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_coverage_maps.repo IS
            'Repository the map was recorded for, owner/name.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_coverage_maps.head_sha IS
            'Commit the producer ran the suite under coverage at.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_coverage_maps.env_class IS
            'Environment class the map was recorded under, os:<os>;services=<comma list>; '
            'the writer sorts the services list (the CHECK enforces the shape only).'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_coverage_maps.resolution IS
            'Granularity of the map: which test unit maps to which code unit.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_coverage_maps.producer_run IS
            'Identity of the producer run (for example a CI run id and attempt); a re-record is a new run, so a new map.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_coverage_maps.expected_rows IS
            'Row count the producer declared it sent; the seal requires persisted_rows to equal it.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_coverage_maps.producer_digest IS
            'sha256 (lowercase 64-hex) the producer computed over its rows; the seal recomputes it over the stored rows.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_coverage_maps.persisted_rows IS
            'Rows coord actually stored under this map; NULL until counted.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_coverage_maps.sealed_at IS
            'When the map was proven whole (counts and digest agree); NULL means unsealed, which reads as missing.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_coverage_maps.seal_failure IS
            'Which seal check failed; NULL while unsealed-and-unchecked or once sealed.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_coverage_maps.file_universe IS
            'Distinct files over the map''s rows, written on seal; empty until then.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_coverage_maps.tenant_id IS
            'The repo''s proven owner tenant (not enforced by a foreign key).'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_coverage_maps.created_at IS
            'When coord wrote the header row.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_coverage_maps.updated_at IS
            'When coord last changed the header row (count, seal or failure).'
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.test_coverage_maps IS
            'One coverage map per producer run (plan D): the header coord.test_coverage_map rows attach to via map_id, '
            'sealed only when proven whole. Deleting a map deletes its rows.'
        """
    )
    op.execute(
        """
        ALTER TABLE coord.test_coverage_map
            ADD COLUMN IF NOT EXISTS recording_valid boolean,
            ADD COLUMN IF NOT EXISTS producer_outcome text,
            ADD COLUMN IF NOT EXISTS map_id bigint
        """
    )
    op.execute(
        """
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint
                 WHERE conrelid = 'coord.test_coverage_map'::regclass
                   AND conname = 'ck_test_coverage_map_producer_outcome'
            ) THEN
                ALTER TABLE coord.test_coverage_map
                    ADD CONSTRAINT ck_test_coverage_map_producer_outcome
                    CHECK (producer_outcome IN ('pass', 'flaky_pass', 'timeout', 'fail',
                                                'skip', 'env_skip_path', 'not_run',
                                                'unknown'))
                    NOT VALID;
            END IF;
        END
        $$
        """
    )
    op.execute(
        """
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint
                 WHERE conrelid = 'coord.test_coverage_map'::regclass
                   AND conname = 'fk_test_coverage_map_map_id'
            ) THEN
                ALTER TABLE coord.test_coverage_map
                    ADD CONSTRAINT fk_test_coverage_map_map_id
                    FOREIGN KEY (map_id, repo, head_sha)
                    REFERENCES coord.test_coverage_maps (id, repo, head_sha)
                    ON DELETE CASCADE
                    NOT VALID;
            END IF;
        END
        $$
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_coverage_map.recording_valid IS
            'Whether this row''s coverage recording is complete and trustworthy; NULL is UNKNOWN '
            '(every row recorded before validity was tracked), never valid.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_coverage_map.producer_outcome IS
            'Outcome of the test while its coverage was recorded (pass, flaky_pass, timeout, fail, skip, '
            'env_skip_path, not_run, unknown); NULL when not reported.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.test_coverage_map.map_id IS
            'The coord.test_coverage_maps header this row belongs to (same repo and head_sha, enforced by '
            'fk_test_coverage_map_map_id); NULL for a legacy row. A map''s rows are '
            'removed by deleting the map (ON DELETE CASCADE), never row-wise: a row-wise age delete would '
            'silently break a sealed map''s persisted_rows.'
        """
    )
    # Out of transaction: VALIDATE runs under SHARE UPDATE EXCLUSIVE (no reader
    # or writer blocked) and the index builds CONCURRENTLY. Each build is then
    # checked VALID, since IF NOT EXISTS would keep a killed build's leftover.
    with op.get_context().autocommit_block():
        # Session-level: the SET LOCAL ended with the commit that opened this
        # block. env.py RESETs it after the revision, so it does not leak.
        op.execute("SET lock_timeout = '30s'")
        op.execute(
            """
            ALTER TABLE coord.test_coverage_map
                VALIDATE CONSTRAINT ck_test_coverage_map_producer_outcome
            """
        )
        op.execute(
            """
            ALTER TABLE coord.test_coverage_map
                VALIDATE CONSTRAINT fk_test_coverage_map_map_id
            """
        )
        # No bound on the concurrent build: a timeout in its snapshot waits
        # would leave an INVALID leftover instead of a clean failure.
        op.execute("RESET lock_timeout")
        op.execute(
            """
            CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_test_coverage_map_map_test
                ON coord.test_coverage_map (map_id, test_id)
                WHERE map_id IS NOT NULL
            """
        )
        _require_valid(MAP_TEST_INDEX, "test_coverage_map")


def downgrade() -> None:
    """Drop exactly what upgrade() added.

    The partial index sits on coord's live ingest table, so it is dropped
    CONCURRENTLY; the column and constraint drops are catalog-only and run
    under the same 3 s lock bound as the upgrade.
    """
    with op.get_context().autocommit_block():
        op.execute(
            "DROP INDEX CONCURRENTLY IF EXISTS coord.uq_test_coverage_map_map_test"
        )
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        ALTER TABLE coord.test_coverage_map
            DROP CONSTRAINT IF EXISTS fk_test_coverage_map_map_id,
            DROP CONSTRAINT IF EXISTS ck_test_coverage_map_producer_outcome,
            DROP COLUMN IF EXISTS map_id,
            DROP COLUMN IF EXISTS producer_outcome,
            DROP COLUMN IF EXISTS recording_valid
        """
    )
    op.execute("DROP TABLE IF EXISTS coord.test_coverage_maps")
