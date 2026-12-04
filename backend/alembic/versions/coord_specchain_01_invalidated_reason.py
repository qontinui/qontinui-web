"""coord.speculative_chains — add a nullable ``invalidated_reason``

Revision ID: coord_specchain_01_invalidated_reason
Revises: coord_pr_holds_03_idle_parked
Create Date: 2026-12-04

Phase A2b (DDL half) of plan
``2026-09-20-merge-train-d1-is-re-measured-under-armed-chaining-before-any-cap-or-scheduler-change``.
The coord write sites follow this revision, and this revision must be applied
BEFORE coord writes the column (``[policy: production-and-cost/alembic-sole-authorship]``).
Hand-authored; ``alembic revision --autogenerate`` was not run.

## Why

``coord.speculative_chains`` records that a speculative entry was invalidated
(``invalidated = true``, ``ci_status = 'invalidated'``) but not WHY: every
discard collapses to the same two values. The D1 re-measurement
(``coord_query_merge_economics`` ``second_slot.speculative_invalidated_by``)
needs the cause to name a remedy: predecessor landed on another sha,
predecessor red, evicted, base mismatch, crash recovery, or swept while pending.
Without it the remedy would be picked from an ``unclassified`` bucket, which
is a guess.

## What changes

One nullable ``text`` column, no default, no CHECK: the vocabulary is closed in
coord (the write sites' own reasons) and may grow there without another
migration. A NULL reads as ``unclassified`` for every row written before the
coord write sites ship. ``ADD COLUMN`` of a nullable column with no default is
metadata-only, so no row is rewritten.

## Downgrade

Drops the column. Revert the coord write sites FIRST: once coord sets
``invalidated_reason`` on its discard writes, dropping the column makes each of
those writes fail with an undefined-column error (``42703``) on the merge
scheduler's path. The economics read degrades to ``null`` + basis on the same
error. No row data is lost beyond the diagnostic reason itself.

## Merge-train classifier disposition

Additive nullable column. The downgrade ``DROP COLUMN`` is the only destructive
statement and is a documented, intended rollback of a purely diagnostic column.
Each ALTER is bounded by ``SET LOCAL lock_timeout`` because the merge
scheduler writes this table. The 3 s ``lock_timeout`` has no retry: if the
scheduler holds a lock on the table the upgrade aborts, and the operator re-runs it.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "coord_specchain_01_invalidated_reason"
down_revision: str | Sequence[str] | None = "coord_pr_holds_03_idle_parked"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the nullable invalidated_reason column."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        "ALTER TABLE coord.speculative_chains "
        "ADD COLUMN IF NOT EXISTS invalidated_reason text"
    )
    op.execute(
        "COMMENT ON COLUMN coord.speculative_chains.invalidated_reason IS "
        "'Why the entry was invalidated: a closed vocabulary written by the "
        "coord merge scheduler (predecessor_landed_other_sha, predecessor_red, "
        "predecessor_evicted, base_mismatch, crash_recovery, swept_pending). "
        "NULL = unclassified: written before the column existed, or by a "
        "discard site that does not set it.'"
    )
    op.execute("SET LOCAL lock_timeout = DEFAULT")


def downgrade() -> None:
    """Drop the diagnostic column."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        "ALTER TABLE coord.speculative_chains "
        "DROP COLUMN IF EXISTS invalidated_reason"
    )
    op.execute("SET LOCAL lock_timeout = DEFAULT")
