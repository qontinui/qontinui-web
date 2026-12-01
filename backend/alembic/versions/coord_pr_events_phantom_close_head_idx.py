"""Partial index so the open-PR listing's phantom_close_notice NOT EXISTS probes one head.

Phase 1 of plan
``2026-12-01-phantom-close-notice-partial-index-for-the-open-pr-listing``
(qontinui-dev-notes). Source finding ``e1cba4d3`` (which refers to
``1d20f493``, the original ``repo_intake`` miss).

What fails without it
------------------------------------------------------------------------------
coord's ``repo_intake`` gate predicate reads open-PR counts through
``launch_budget_store::open_counts`` -> ``pr_merge::query_open_pr_facts_on``
(``query_open_prs_on`` in ``crates/coord/src/pr_merge/mod.rs``) under
``INTAKE_STATEMENT_TIMEOUT_MS = 4000``. From 2026-11-29 to 2026-12-01 coord
logged ``repo intake open-PR read failed`` 163 times (baseline 8 per 48 h),
every one a statement timeout on ``SELECT open PRs from coord.repo_branches``
(per coord finding ``e1cba4d3``: a CloudWatch count of
``/ecs/qontinui-staging/coord``).

Measured per the plan's §Why
------------------------------------------------------------------------------
The CloudWatch counts and the production ``EXPLAIN (ANALYZE, BUFFERS)`` are
recorded in the plan's §Why and in finding ``e1cba4d3``; they are cited there,
not copied here. In outline: in the prepared shape production runs, the
``PHANTOM_CLOSE_NOTICE_NOT_EXISTS`` sub-plan is the dominant node (about 13k
loops and half of the statement's 126k buffers, per coord finding ``e1cba4d3``:
a read-only production EXPLAIN). Each loop goes through
``idx_pr_events_repo_pr_kind_created (repo, pr_number, event_kind, created_at
DESC)`` to every phantom notice of the PR, then fetches the heap for each one,
because ``payload->>'head_sha'`` and ``payload->>'closed'`` can only be checked
there.

Index shape
------------------------------------------------------------------------------
::

    (repo, pr_number, (payload->>'head_sha'))
    WHERE event_kind = 'phantom_close_notice'
      AND COALESCE(payload->>'closed', 'true') = 'true'

The key is the NOT EXISTS's three equality columns and the ``closed`` arm sits in
the predicate, so a probe reaches only markers for that exact head and never
filters ``closed`` in the heap.

**It is NOT index-only.** The probe compares ``payload->>'head_sha' =
rb.head_sha``, and Postgres needs the whole ``payload`` column to evaluate that
expression in an Index Only Scan, which an expression column cannot supply (the
limit ``repair_rerun_01_partial_idx`` documents). So ``EXPLAIN`` after deploy
shows an ``Index Scan`` (or a bitmap scan) on this index, never an ``Index Only
Scan``: a probe that finds a marker pays one heap fetch, a probe that finds none
pays none. That is expected, not a broken index. The planner may also HASH
the sub-plan over one full scan of this index rather than probe per row: it
prices the ``COALESCE`` predicate at a default selectivity (no statistics cover
it), so a scan of every delivered marker looks nearly free. That form reads one
heap tuple per delivered marker instead of one per notice; the behaviour test
measures it, and the plan's Phase 3 EXPLAIN reads which form production takes.
``INCLUDE (payload)`` was
rejected: it would put the whole jsonb into every index entry, adding an
index-row-size failure on the marker INSERT path to save at most one heap page
per loop.

**The predicate must stay implied by coord's NOT EXISTS.** Both
``PHANTOM_CLOSE_NOTICE_NOT_EXISTS`` and
``PHANTOM_CLOSE_NOTICE_NOT_EXISTS_OR_UNSTAMPED`` in qontinui-coord
``crates/coord/src/pr_merge/mod.rs`` (~:22593 and ~:22658 at coord
``3d7ddd4dd``) spell, as literals::

    AND pce.event_kind = 'phantom_close_notice'
    AND pce.payload->>'head_sha' = rb.head_sha
    AND COALESCE(pce.payload->>'closed', 'true') = 'true'

Postgres uses a partial index only when it can prove the query's predicate
implies the index predicate. Change one side without the other (drop the
``closed`` conjunct, change the COALESCE default, bind ``event_kind`` as a
parameter) and the planner silently falls back to
``idx_pr_events_repo_pr_kind_created`` and the intake starts timing out again.
Because both conjuncts are literals, implication holds under custom and generic
plans alike. ``tests/test_coord_pr_events_phantom_close_head_idx_migration.py``
pins this side; the plan's Phase 2 pins coord's side by EXPLAINing the extracted
listing SQL against a copy of the table carrying only this index.

Readers that omit the ``closed`` filter or bind ``event_kind``
(``phantom_close_notice_state``, the reopen DELETE) cannot use it, and their
index use is unchanged. ``PHANTOM_CLOSE_FAILURE_RESOLVED`` and the stamped-open
census NOT EXISTS carry both literals and may move onto it.

Mechanics
------------------------------------------------------------------------------
``CREATE INDEX CONCURRENTLY`` (not plain ``CREATE INDEX``): ``coord.pr_events``
is a hot append-heavy table under live production write load, and an
in-transaction build would take a write-blocking ``SHARE`` lock. CONCURRENTLY
cannot run inside a transaction, hence ``op.get_context().autocommit_block()``,
the same precedent as ``repair_rerun_01_partial_idx`` and
``coord_pr_events_merged_repo_created_idx``. On the CI fresh DB the table is
empty, so the build is instant there. **On production it is not:** CONCURRENTLY
scans all of ``coord.pr_events`` twice (a plain ``count(*)`` there exceeded 60 s
on 2026-12-01, per the plan's Risks) and then waits for every transaction
older than the build. Only phantom notices enter the index (about 10k rows in
total, per the plan's Risks), so its insert cost is negligible.

A second migrator does not kill the build: ``alembic/env.py`` takes a
session-level advisory lock before upgrading (``app/db/migration_lock.py``), and
a second migrator polls for it client-side, holding no snapshot the build would
wait on. ``coord_pr_events_merged_repo_created_idx``'s docstring covers what a
build that outlasts ``.github/workflows/migrate.yml``'s waiter looks like.

Additive / forward-only / expand-only: ``upgrade`` creates the index
``IF NOT EXISTS``; ``downgrade`` drops it ``IF EXISTS``. No table, column or
existing index is altered, so deploy order is not load-bearing for correctness:
every reader is correct, only slower, without it.

A killed CONCURRENTLY build — no in-migration repair, deliberately
------------------------------------------------------------------------------
A killed build leaves an INVALID index of the same name, which ``IF NOT EXISTS``
then skips while alembic stamps the revision as applied. The in-migration repair
(read ``indisvalid`` through ``op.get_bind().execute``, then ``DROP INDEX
CONCURRENTLY`` before the CREATE) is NOT carried here: coord's migration
classifier (``pr_merge/migration_classifier.rs``) is fail-closed and rejects SQL
run through ``op.get_bind().execute`` and any ``DROP`` on the upgrade path, and a
``Reject`` blocks the PR. The test pins both the single-CREATE upgrade path and
the "INVALID is kept" behaviour.

So ``indisvalid`` is checked AFTER the deploy instead (the plan's Phase 3)::

    SELECT c.relname, i.indisvalid
      FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
     WHERE c.relname = 'idx_pr_events_phantom_close_head';

``false`` means: wait until ``pg_stat_progress_create_index`` is empty (a live
build also reads ``false``), then run ``DROP INDEX CONCURRENTLY
coord.idx_pr_events_phantom_close_head`` (never a plain ``DROP INDEX``, whose
ACCESS EXCLUSIVE lock queues behind any long reader and stalls every coord read
and write on the table behind it) and re-run the CREATE below by hand.

Revision ID: coord_pr_events_phantom_close_head_idx
Revises: agent_launch_01_agent_launch_dispatches
Create Date: 2026-12-01

"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "coord_pr_events_phantom_close_head_idx"
down_revision: str | None = "agent_launch_01_agent_launch_dispatches"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Additive: one CONCURRENTLY partial expression index. Idempotent."""
    with op.get_context().autocommit_block():
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                idx_pr_events_phantom_close_head
            ON coord.pr_events (
                repo,
                pr_number,
                (payload->>'head_sha')
            )
            WHERE event_kind = 'phantom_close_notice'
              AND COALESCE(payload->>'closed', 'true') = 'true'
            """
        )


def downgrade() -> None:
    """Reverse the additive index. Table + all other indexes survive."""
    with op.get_context().autocommit_block():
        op.execute(
            "DROP INDEX CONCURRENTLY IF EXISTS coord.idx_pr_events_phantom_close_head"
        )
