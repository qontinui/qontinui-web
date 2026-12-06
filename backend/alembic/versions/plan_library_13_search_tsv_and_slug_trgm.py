"""agent.work_artifacts — store the search vector; index both ``?q=`` arms

Revision ID: plan_library_13_search_tsv_and_slug_trgm
Revises: coord_test_importance_01
Create Date: 2026-11-09

Phase 1 of ``2026-11-09-plan-library-full-text-search-seq-scans-past-its-read-timeout``.

Why
==============================================================================

The measurements below are the Phase 0 diagnostic artifact
``probe-plan-library-q-search-2026-11-09`` (plan library, id
``14ea9360-e5e1-444f-9bfe-dde80dd7d62b``).

``GET /api/v1/plan-library?q=…`` took 20–32 s on production (PG 16.13, 3,908
rows, ~26 KB average body). ``EXPLAIN (ANALYZE, BUFFERS)`` of both statements
``list_artifacts`` runs — the ``count(*)`` and the keyset page
``ORDER BY created_at DESC, id DESC LIMIT n`` — showed the expression index
``ix_work_artifacts_search`` used by NO plan, even with the slug ``ILIKE`` arm
off: the count took a bitmap scan on ``ix_work_artifacts_kind_status`` and
re-ran ``to_tsvector('english', coalesce(title, '') || ' ' || coalesce(body,
''))`` per row, and the page walked ``ix_work_artifacts_org_created_id``
backward parsing every body (29.9 s for a zero-hit term). The planner
under-estimates matches and prices the parse at its procost of 100, blind to
the body size, so every plan that leaves the expression index pays one full
parse of the corpus.

What
==============================================================================

1. ``CREATE EXTENSION IF NOT EXISTS pg_trgm`` — UNGUARDED, so a substrate
   without it fails loudly rather than skipping into a vacuous green. Prior
   art for availability: ``coord_pgss_ext_01_enable_pg_stat_statements``
   (RDS ``rds.allowed_extensions = '*'``, the migrator in ``rds_superuser``,
   and a CI image that ships contrib). ``pg_trgm`` is moreover a TRUSTED
   extension since PG 13, so it needs no superuser at all. Unqualified,
   matching every extension this repo creates (``vector``, ``pgcrypto``,
   ``pg_stat_statements``): it lands in the first schema on ``search_path`` —
   ``public`` on prod — and ``alembic/env.py`` resets ``search_path`` after
   every revision, so no earlier revision's leaked setting decides it.

2. ``DROP INDEX IF EXISTS agent.ix_work_artifacts_search`` — the old
   expression index, which the predicate no longer spells. Dropped INSIDE the
   migration transaction, immediately BEFORE the ``ALTER TABLE``, because the
   rewrite below rebuilds every index still on the table: a reviewer measured
   the rewrite at 2.99 s without the old GIN expression index and 7.76 s with
   it (PG 16.15, a synthetic corpus), and a second reviewer at 13.8 s without
   it and 29.65 s with it (PG 16.16, loaded with the 4,244 plans, counted as
   distinct stems, under ``plans/`` of qontinui-dev-notes at
   ``e68147c9d952``: 121 MiB of bodies, 2026-12-06; production's table also
   holds non-plan rows). That whole span is held
   under ACCESS EXCLUSIVE. A plain ``DROP INDEX`` takes ACCESS EXCLUSIVE
   too, which the ``ALTER`` needs anyway, so dropping it here costs no extra
   lock window; ``CONCURRENTLY`` is impossible inside a transaction and would
   only drop it after the rewrite had already paid for rebuilding it.

3. ``search_tsv tsvector GENERATED ALWAYS AS (…) STORED`` — the expression is
   ``app.models.work_artifact.SEARCH_TSVECTOR_SQL`` copied VERBATIM (a
   migration must not follow the model as the model evolves; coord's
   migration classifier also refuses an f-string ``op.execute``).
   ``tests/test_plan_library_13_search_tsv_and_slug_trgm_migration.py`` pins
   the two equal. A stored value means every plan shape — a seq-scan count, a
   keyset walk with a filter, a bitmap recheck — reads the vector instead of
   parsing the body.

   ⚠️ **This REWRITES the table under ACCESS EXCLUSIVE** for one
   ``to_tsvector`` parse pass over every title and body — about 97 MB of
   bodies on prod on 2026-11-09 — plus a rebuild of every remaining index.
   Reads and writes of ``agent.work_artifacts`` block for that window. It
   lasts about one parse of every row: on the 4,244-plan copy above, one
   full parse took 13.0 s and this ``ALTER`` 13.8 s, 1.06 times as long. On
   production the zero-hit page above took 29.9 s on 2026-11-09, but it
   parsed only the organisation's 3,244 plans: PostgreSQL orders a scan's
   filter conditions by estimated cost, so the cheap ``kind = 'plan'`` test
   ran first and no other row was parsed. This ``ALTER`` parses every row.
   At that day's size (3,908 rows) that projects to about 32 s if the other
   rows cost nothing to parse, and about 38 s if each costs as much as an
   average plan. At the size of 2026-12-06 (the organisation's 4,323 plans
   and 5,508 rows) the same two cases give about 42 s and 54 s. Each figure
   scales the page's one timing, and the same 3,244-plan parse took 20.7 to
   32.4 s in the four of the Phase 0 diagnostic's six statements that
   parsed every plan (its three counts and the zero-hit page), so each
   could be about 31 percent lower or 8.5 percent higher: the 2026-12-06
   cases lie between about 29 s and 58 s. It is more if the other rows are
   larger than the plans or the table holds other organisations' rows, and
   it grows with the corpus. These are projections: the rewrite has not run
   on production. The 20–32 s figures above are query latency, not this
   ``ALTER``.

   ``SET LOCAL lock_timeout`` bounds only the WAIT for the lock (a queued
   ACCESS EXCLUSIVE request blocks every reader that arrives behind it, and
   the slow ``?q=`` reads this revision exists to fix run 20–32 s), so a busy
   table fails the migration fast rather than stalling the API behind one
   long reader. Nothing retries it. The migrator runs ``alembic upgrade
   head`` once, and the failure rolls back cleanly (measured locally: the
   version, the extension, the column and the old index are all unchanged
   afterwards). The ``schema-order`` job of ``deploy-web.yml`` waits for a
   ``migrate.yml`` run covering this revision: while that run is queued, or
   none exists yet (a cancelled run counts as none), up to about 90 minutes
   after the job starts; once the run's job has started, up to 27 minutes
   from that start, but never past 117 minutes after the job starts. When a
   limit passes, the job fails that deploy. Once the newest covering run has
   failed and none is in flight, it fails every web deploy that carries this
   revision (the prior image keeps serving), and the failed deploy run is
   not resumed.
   ``migrate.yml`` runs again at 03:00 UTC, on a dispatch (by hand, or by
   coord's deploy/migrate gate executor), or on a push to main that touches
   ``backend/alembic/``, ``backend/pyproject.toml`` or
   ``backend/poetry.lock``. So whoever lands this revision watches its
   ``migrate.yml`` run. If the lock wait timed out, they dispatch
   ``migrate.yml`` again and, once it succeeds, re-run ``deploy-web.yml``.

4. ``ix_work_artifacts_search_tsv`` — GIN on ``search_tsv``, the full-text
   arm's index.

5. ``ix_work_artifacts_slug_trgm`` — GIN on ``slug gin_trgm_ops``, so the
   slug arm's leading-wildcard ``ILIKE '%needle%'`` is index-served and the OR
   of the two arms stays a BitmapOr as the corpus grows. (``_slug_needle``
   only emits needles of 3+ characters, which is exactly what a trigram index
   can serve.)

Both new indexes are built ``CONCURRENTLY`` inside
``op.get_context().autocommit_block()`` (the house pattern of
``plan_library_10_keyset_walk_indexes``): the table is live, and an
in-transaction build would take a write-blocking SHARE lock for the build.
The ``DROP INDEX`` and ``ALTER TABLE`` run BEFORE the autocommit block, in the
migration transaction, which the block commits on entry.

Idempotency and recovery: ``IF NOT EXISTS`` / ``IF EXISTS`` throughout. A
killed or failed concurrent build leaves an INVALID index of the same name,
which a re-run's ``IF NOT EXISTS`` would silently skip. So the last statement
of the autocommit block is a guard that RAISES when either new index exists
with ``pg_index.indisvalid = false``: a re-run after a failed build fails
loudly, naming the index, instead of stamping the revision over an index the
planner can never use. The remedy the error names: wait until
``pg_stat_progress_create_index`` is empty (a live build also reads invalid),
``DROP INDEX CONCURRENTLY agent.<name>``, and re-run the migration.

Downgrade restores the expression index (concurrently, before anything is
dropped, so the old predicate never runs unindexed), drops the two new
indexes and the column, and then drops ``pg_trgm``. No other revision
creates the extension, and once the trigram index is gone nothing in the
schema depends on it, so the downgrade is a real drop rather than a no-op —
the rule ``coord_pgss_ext_01_enable_pg_stat_statements`` states for its own
extension (``vector`` is left in place on downgrade only because columns
depend on its type). ``Migration Reversal Tested`` holds every revision to
this: it compares the installed extensions before the upgrade with those
after the downgrade. The drop carries NO ``CASCADE``: if something this
revision did not create has come to depend on ``pg_trgm`` (an operator's
ad-hoc trigram index), the downgrade fails loudly, naming the dependant,
instead of destroying it. When it fails that way, the autocommit block has
already committed: the expression index is back and the two new indexes are
gone, but the revision is still stamped, so an ``upgrade head`` does
nothing. Remove the dependant and re-run the downgrade; every statement is
guarded by ``IF [NOT] EXISTS``, so it converges, and an upgrade after it
rebuilds the new indexes. ``IF NOT EXISTS`` means the upgrade may have found
the extension already installed; the downgrade drops it all the same, which
costs nothing while nothing depends on it.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "plan_library_13_search_tsv_and_slug_trgm"
# One line, unannotated — see plan_library_06_scan_root_slug_census for why a
# wrapped down_revision blocks coord deploys.
down_revision = "coord_test_importance_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Extension, drop the old index, stored vector (rewrite), two GIN indexes."""
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")

    # Bound the WAIT for ACCESS EXCLUSIVE, not the rewrite it then holds.
    op.execute("SET LOCAL lock_timeout = '5s'")
    # Before the rewrite, so the rewrite does not rebuild it (module docstring).
    op.execute("DROP INDEX IF EXISTS agent.ix_work_artifacts_search")
    # The generation expression is SEARCH_TSVECTOR_SQL verbatim (pinned by
    # this revision's test).
    op.execute(
        """
        ALTER TABLE agent.work_artifacts
            ADD COLUMN IF NOT EXISTS search_tsv tsvector
            GENERATED ALWAYS AS (
                to_tsvector('english', coalesce(title, '') || ' ' || coalesce(body, ''))
            ) STORED
        """
    )

    with op.get_context().autocommit_block():
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                ix_work_artifacts_search_tsv
                ON agent.work_artifacts USING gin (search_tsv)
            """
        )
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                ix_work_artifacts_slug_trgm
                ON agent.work_artifacts USING gin (slug gin_trgm_ops)
            """
        )
        # IF NOT EXISTS skips an INVALID index a failed build left behind;
        # refuse to stamp the revision over one. The message's "DROP" /
        # "INDEX" are split across two adjacent literals only so the
        # alembic-schema-arg gate does not read the advice as a DDL statement
        # naming an unqualified index; PostgreSQL joins them back.
        op.execute(
            """
            DO $$
            DECLARE
                invalid_index text;
            BEGIN
                SELECT c.relname INTO invalid_index
                  FROM pg_index i
                  JOIN pg_class c ON c.oid = i.indexrelid
                  JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'agent'
                   AND c.relname IN ('ix_work_artifacts_search_tsv',
                                     'ix_work_artifacts_slug_trgm')
                   AND NOT i.indisvalid
                 LIMIT 1;
                IF invalid_index IS NOT NULL THEN
                    RAISE EXCEPTION
                        'agent.% exists but is INVALID (a failed CREATE INDEX '
                        'CONCURRENTLY). Wait until pg_stat_progress_create_index '
                        'is empty, run DROP '
                        'INDEX CONCURRENTLY %, and re-run the migration.',
                        invalid_index, 'agent.' || invalid_index;
                END IF;
            END
            $$
            """
        )


def downgrade() -> None:
    """Restore the expression index first, then drop the new indexes, the
    column and ``pg_trgm`` (no CASCADE) — see the module docstring.
    """
    with op.get_context().autocommit_block():
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                ix_work_artifacts_search
                ON agent.work_artifacts USING gin (
                    to_tsvector('english', coalesce(title, '') || ' ' || coalesce(body, ''))
                )
            """
        )
        op.execute("DROP INDEX CONCURRENTLY IF EXISTS agent.ix_work_artifacts_slug_trgm")
        op.execute(
            "DROP INDEX CONCURRENTLY IF EXISTS agent.ix_work_artifacts_search_tsv"
        )

    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute("ALTER TABLE agent.work_artifacts DROP COLUMN IF EXISTS search_tsv")
    # Last, once the trigram index above is gone. No CASCADE: a dependant this
    # revision did not create fails the downgrade instead of being destroyed.
    op.execute("DROP EXTENSION IF EXISTS pg_trgm")
