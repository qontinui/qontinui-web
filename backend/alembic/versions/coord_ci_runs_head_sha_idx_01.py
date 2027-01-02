"""coord.ci_runs: index on (repo, head_sha) for the merge train's per-tick read.

Plan ``2026-11-08-coord-lands-and-deploys-trees-no-required-ci-proved`` Phase 1.

coord's merge train is gaining a per-tick query that reads every CI run
recorded for one commit::

    SELECT workflow_name, head_branch, status, conclusion, observed_at
      FROM coord.ci_runs
     WHERE repo = $1 AND head_sha = $2

``coord.ci_runs`` has no retention, and none of its indexes covers
``head_sha``: the primary key ``(repo, run_id)``, the partial in-flight index
``ix_ci_runs_inflight`` (``twin_ci_01_ci_runs``), and the two schedule-run
partial indexes ``(repo, workflow_name, run_id DESC)`` / ``(observed_at)``
(``coord_ci_runs_schedule_01``). Without this index the read walks every row
ever recorded for the repo via the primary key, once per candidate per tick,
and that cost only grows.

``ix_ci_runs_repo_head_sha`` ``(repo, head_sha)`` turns it into an equality
index scan over the handful of runs a single commit has. Not partial: the read
filters on neither ``status`` nor ``event``.

Mechanics
------------------------------------------------------------------------------
``CREATE INDEX CONCURRENTLY`` inside ``autocommit_block()``: ``coord.ci_runs``
is written on every ``workflow_run`` webhook, and an in-transaction build would
take a write-blocking ``SHARE`` lock. Additive and forward-only: ``upgrade``
creates the index ``IF NOT EXISTS``, ``downgrade`` drops it ``IF EXISTS``. The
coord read is correct, only slower, without it, so deploy order is not
load-bearing for correctness.

A killed build leaves an INVALID index of the same name. ``IF NOT EXISTS`` then
skips it and reports success, so re-running this revision does NOT repair it.
``coord_ci_runs_head_sha_idx_02`` does: its ``upgrade()`` drops an INVALID index
``CONCURRENTLY`` and rebuilds it, and leaves a VALID one untouched. A database
that has not applied ``_02`` yet is repaired by upgrading to it, not by hand.

The manual steps below are only for an index that is still INVALID once ``_02``
is applied. Never run them during a deploy: a hand build does not take alembic's
migration lock. Check ``indisvalid`` first::

    SELECT c.relname, i.indisvalid
      FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
     WHERE c.relname = 'ix_ci_runs_repo_head_sha';

``false`` means:

1. Wait until ``pg_stat_progress_create_index`` is empty (a live build also
   reads ``false``).
2. Run ``DROP INDEX CONCURRENTLY coord.ix_ci_runs_repo_head_sha``. Never use a
   plain ``DROP INDEX``: its ACCESS EXCLUSIVE lock queues behind any long reader
   and stalls every coord read and write on the table behind it.
3. Re-run the ``CREATE INDEX CONCURRENTLY`` statement in ``upgrade()`` by hand.

Revision ID: coord_ci_runs_head_sha_idx_01
Revises: repair_rerun_01_partial_idx
Create Date: 2026-11-09
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "coord_ci_runs_head_sha_idx_01"
down_revision: str | None = "repair_rerun_01_partial_idx"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Additive: one CONCURRENTLY index. Idempotent."""
    with op.get_context().autocommit_block():
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_ci_runs_repo_head_sha
            ON coord.ci_runs (repo, head_sha)
            """
        )


def downgrade() -> None:
    """Drop the index. The table and its other indexes survive."""
    with op.get_context().autocommit_block():
        op.execute("DROP INDEX CONCURRENTLY IF EXISTS coord.ix_ci_runs_repo_head_sha")
