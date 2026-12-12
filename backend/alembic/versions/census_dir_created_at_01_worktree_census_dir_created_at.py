"""census dir_created_at 01 — coord.worktree_census birth time of the observed directory

Revision ID: census_dir_created_at_01
Revises: saved_session_lists_01
Create Date: 2026-10-14 (re-pointed 2026-11-27)

Phase 2a of plan
``2026-10-14-declared-sibling-worktree-reaped-while-its-allocation-is-held``.

Adds one nullable column to the append-only ``coord.worktree_census`` oplog,
and the same column to its split tables ``coord.worktree_census_latest`` and
``coord.worktree_census_history`` (which must mirror the legacy census's
columns; ``wtcensus_split_01`` and ``wtcensus_volpath_01`` set that rule):

* ``dir_created_at TIMESTAMPTZ NULL`` — the birth time of the directory the
  runner observed at that census row's path. The runner reads it as the mtime
  of the worktree's ``.git`` gitlink file (written once by ``git worktree
  add``), falling back to the directory's creation time only when the gitlink
  is missing.

## Why coord needs it persisted

coord stamps ``reclaim_candidate_at`` once and keeps it with COALESCE
thereafter. A directory that is removed and then re-created at the same path
inherits that stamp, so its G5 grace has already run out and it is removed on
the next census tick. Phase 2b makes coord's effective candidacy time
``max(stamp, dir_created_at)``, so a directory born after the stamp waits a
full grace again. That decision spans ticks, so the birth time has to live in
a persisted census column; it cannot ride the instruction alone. (The runner's
own incarnation refusal, Phase 2c, needs no column — coord echoes the value
back on the remove instruction.)

Alembic in qontinui-web is the sole author of the ``coord.*`` schema (served
policy ``production-and-cost`` ``alembic-sole-authorship``), and this revision
must land BEFORE coord reads the column. Hand-authored — ``alembic revision
--autogenerate`` is never run against ``coord.*``.

## Shape

* **Nullable, no default.** The census is an append-only oplog with a long
  tail of historical rows, and a runner that predates the reporting change
  simply omits the field. NULL means "not observed" and coord treats it as
  "no re-candidacy adjustment", never as a birth time. A ``now()`` default
  would read every legacy row as freshly born and restart every grace.
* **TIMESTAMPTZ.** coord compares it against ``reclaim_candidate_at`` and
  ``now()``; a naive ``timestamp`` would bend with the session zone.
* **No index.** Consumers reach it through the existing hot paths
  ``(device_id, observed_at DESC)`` and ``(repo, path)``; it is never a filter
  key, and the table is high-churn.
* **``IF NOT EXISTS`` / ``IF EXISTS``** so a partially-applied pipeline run can
  be re-run.

Additive and reversible: ``downgrade`` drops exactly this column. Roll back the
coord build that reads it first.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "census_dir_created_at_01"
# KEEP THIS ASSIGNMENT ON ONE LINE. Coord's alembic-graph parser (its mirror of
# this branch feeds deploy-coord.yml's drift gate) was line-scoped, so a
# formatter-wrapped `down_revision = (\n "..."\n)` yielded no parent and
# counted as a second head. Coord fixed that (see
# plan_library_06_scan_root_slug_census.py); one line keeps a coord rollback safe.
down_revision: str | Sequence[str] | None = "saved_session_lists_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Every SQL string below is a STATIC literal: the coord merge-train migration
# classifier extracts string literals from each execute call and rejects a call
# with none as dynamic. Same shape as wtcensus_volpath_01.


def upgrade() -> None:
    """Add the nullable birth time to the three census tables. NULL means "not observed"."""
    # coord writes these tables on every census walk; bound the lock wait so a
    # blocked apply fails fast instead of queueing in front of coord.
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        "ALTER TABLE coord.worktree_census "
        "ADD COLUMN IF NOT EXISTS dir_created_at TIMESTAMPTZ NULL"
    )
    op.execute(
        "ALTER TABLE coord.worktree_census_latest "
        "ADD COLUMN IF NOT EXISTS dir_created_at TIMESTAMPTZ NULL"
    )
    op.execute(
        "ALTER TABLE coord.worktree_census_history "
        "ADD COLUMN IF NOT EXISTS dir_created_at TIMESTAMPTZ NULL"
    )
    op.execute("SET LOCAL lock_timeout = DEFAULT")


def downgrade() -> None:
    """Drop it from the three census tables. Roll the coord build that reads it back first."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        "ALTER TABLE coord.worktree_census_history DROP COLUMN IF EXISTS dir_created_at"
    )
    op.execute(
        "ALTER TABLE coord.worktree_census_latest DROP COLUMN IF EXISTS dir_created_at"
    )
    op.execute(
        "ALTER TABLE coord.worktree_census DROP COLUMN IF EXISTS dir_created_at"
    )
    op.execute("SET LOCAL lock_timeout = DEFAULT")
