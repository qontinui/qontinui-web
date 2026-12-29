"""coord.ci_runs: partial indexes for the post-main observer's two reads.

Plan ``2026-12-24-devops-a-red-post-main-check-on-main-raises-no-alert``
Phase 2.

coord's ``scheduled_run_watcher`` judges only ``schedule``-event runs, so a
workflow started by ``workflow_run`` (a check that runs after main moves) can
stay red on main with no alert. Phase 3 of the plan makes the watcher read
those runs too, with one query per event. Both reads have the shape the
``schedule`` reads have today (``conclusive_schedule_runs`` in coord's
``data/ci_runs.rs``), over the constant filter
``event = 'workflow_run' AND status = 'completed'``:

* the per-(repo, workflow) read on the webhook path --
  ``WHERE repo = $ AND workflow_name = $ ... ORDER BY repo, workflow_name,
  run_id DESC LIMIT 1``;
* the fleet-wide sweep every watcher tick -- ``DISTINCT ON (repo,
  workflow_name)`` over rows with ``observed_at`` inside a lookback.

``coord.ci_runs`` has no retention, and the two schedule-run indexes
(``coord_ci_runs_schedule_01``) cannot serve these reads: their predicate is
``event = 'schedule'``. So this revision adds their ``workflow_run`` twins:

* ``ix_ci_runs_workflow_run_latest`` ``(repo, workflow_name, run_id DESC)``
  serves the per-(repo, workflow) read as an ordered index scan that its
  ``LIMIT 1`` stops at the first row passing the remaining (heap) filters;
* ``ix_ci_runs_workflow_run_observed`` ``(observed_at)`` lets the sweep's
  lookback bound the rows it visits.

The indexes change how fast a read is, not what it answers: a coord that reads
before they exist is correct, only slower.

Mechanics
------------------------------------------------------------------------------
``CREATE INDEX CONCURRENTLY`` inside ``autocommit_block()``: ``coord.ci_runs``
is written on every ``workflow_run`` webhook, and an in-transaction build would
take a write-blocking ``SHARE`` lock. Additive and idempotent: ``upgrade``
creates each index ``IF NOT EXISTS``, ``downgrade`` drops it ``IF EXISTS``.

A killed build leaves an INVALID index of the same name. ``IF NOT EXISTS`` then
skips it and reports success, so re-running alembic does NOT repair it. Check
``indisvalid`` after the deploy instead::

    SELECT c.relname, i.indisvalid
      FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
     WHERE c.relname IN ('ix_ci_runs_workflow_run_latest',
                         'ix_ci_runs_workflow_run_observed');

``false`` means:

1. Wait until ``pg_stat_progress_create_index`` is empty (a live build also
   reads ``false``).
2. Run ``DROP INDEX CONCURRENTLY coord.<index name>``. Never use a plain
   ``DROP INDEX``: its ACCESS EXCLUSIVE lock queues behind any long reader and
   stalls every coord read and write on the table behind it.
3. Re-run that index's ``CREATE INDEX CONCURRENTLY`` statement from
   ``upgrade()`` by hand.

Revision ID: coord_ci_runs_workflow_run_01
Revises: propagation_lag_ledger_01_create
Create Date: 2026-12-27
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "coord_ci_runs_workflow_run_01"
down_revision: str | None = "propagation_lag_ledger_01_create"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Additive: two CONCURRENTLY partial indexes. Idempotent."""
    with op.get_context().autocommit_block():
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_ci_runs_workflow_run_latest
            ON coord.ci_runs (repo, workflow_name, run_id DESC)
            WHERE event = 'workflow_run' AND status = 'completed'
            """
        )
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_ci_runs_workflow_run_observed
            ON coord.ci_runs (observed_at)
            WHERE event = 'workflow_run' AND status = 'completed'
            """
        )


def downgrade() -> None:
    """Drop both partial indexes. The table and its other indexes survive."""
    with op.get_context().autocommit_block():
        op.execute(
            "DROP INDEX CONCURRENTLY IF EXISTS coord.ix_ci_runs_workflow_run_observed"
        )
        op.execute(
            "DROP INDEX CONCURRENTLY IF EXISTS coord.ix_ci_runs_workflow_run_latest"
        )
