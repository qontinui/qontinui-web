"""coord.work_unit_verifications.replay — the last replay pass over a verdict

Revision ID: wuverif_03
Revises: coord_ci_runs_head_sha_idx_02
Create Date: 2026-12-30

Phase 1 (web half) of plan
``2026-10-11-reverify-verdicts-are-source-bound-tree-checked-and-judge-agreement-is-measured``.
DDL ONLY: no route, no query, no ORM model — nothing in qontinui-web reads this
column. Coord's half (the write-time resolve, the retry worker and the
``replay`` block on ``GET /coord/verification/metrics``) lives in
qontinui-coord and is NOT made here.

What this revision adds
=======================

``coord.work_unit_verifications.replay JSONB NULL``. A verdict's criteria each
name a source; coord resolves those sources mechanically and caches the outcome
here, one entry per criterion node: ``{node_id: {resolution, at}}``. The
sources themselves stay inside the existing ``criteria`` JSONB.

Design notes
============

* **NULL means "never replayed", and is load-bearing.** The column is nullable
  with no DEFAULT and no backfill: every verdict stored before coord replays
  sources keeps NULL. A ``'{}'`` default would claim a replay pass ran over
  those rows and found nothing to resolve.
* **No CHECK on the shape.** The resolution vocabulary is coord's
  (``anchor_observer::Resolution``); pinning it here would order a web migration
  ahead of every coord change to it.
* **No index.** Coord reads the column on rows it already selects by tenant and
  time window.
* **Metadata-only DDL.** A nullable ADD COLUMN with no default rewrites no rows.

Idempotency / authorship posture
================================

* ``IF NOT EXISTS`` / ``IF EXISTS`` and raw ``op.execute``, matching
  ``wuverif_01`` / ``wuverif_02`` and the ``coord.*`` house style.
* ``SET LOCAL lock_timeout = '3s'`` bounds the wait for the ``ACCESS EXCLUSIVE``
  lock, so a queued request fails fast rather than stalling coord's verdict
  reads and writes behind it. ``env.py``'s ``_reset_revision_settings`` hook
  restores it after this revision.
* SQL is plain string literals (no f-strings) so
  ``.pre-commit-hooks/check_alembic_schema_args.py``'s raw-SQL audit inspects it.
* Hand-written. ``alembic revision --autogenerate`` is never run in this repo —
  served policy ``production-and-cost`` ``alembic-sole-authorship``.
* alembic is the SOLE author of ``coord.*``. Coord only reads and writes rows.

Deploy order — load-bearing
===========================

This migration MUST be applied to prod RDS **BEFORE** the coord image that
reads or writes ``replay`` deploys (the 2026-07-13 missing-column incident
class). Coord's ``schema_read_contract`` scanner enforces it against the pinned
migrator head.

Head resolution
===============

``down_revision = "coord_ci_runs_head_sha_idx_02"`` — the single head of
qontinui-web ``origin/main`` @ ``0643acf5d``, measured 2027-01-01 by
AST-parsing every file in ``backend/alembic/versions``. If main moves before
this lands, re-chain onto the live head (prove ONE head with
``ScriptDirectory.from_config(...).get_heads()``), and re-point the
``Revises:`` line above in the same edit. Do not author an ``alembic merge``.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "wuverif_03"
down_revision: str | Sequence[str] | None = "coord_ci_runs_head_sha_idx_02"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the nullable ``replay`` cache column and its comment."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        "ALTER TABLE coord.work_unit_verifications ADD COLUMN IF NOT EXISTS replay JSONB"
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.work_unit_verifications.replay IS
        'Last replay pass over the criteria sources, one entry per criterion '
        'node: node_id -> resolution and at. NULL = never replayed, which is '
        'UNKNOWN and not an empty pass. Written by coord.'
        """
    )


def downgrade() -> None:
    """Drop the column (its comment goes with it)."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute("ALTER TABLE coord.work_unit_verifications DROP COLUMN IF EXISTS replay")
