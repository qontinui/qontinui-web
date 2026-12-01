"""coord.sessions.warm_swept_at + the unswept-closed partial index

Revision ID: warm_swept_01_sessions_warm_swept_at
Revises: lifecycle_02_session_message_leases_tenant_fk
Create Date: 2026-11-30

Phase 5 of plan
``2026-11-08-coord-warm-retention-prune-seq-scans-session-output-every-five-minutes``
(``qontinui-dev-notes/plans``). **coord authors zero ``coord.*`` DDL** —
alembic is the sole author — so the column and index land here, hand-authored,
BEFORE the coord change that reads them. The reverse order binds the downgrade:
once that coord reader is deployed, roll it back BEFORE running ``downgrade()``,
or coord's prune and gc candidate query fails 42703 (undefined column) on every
tick until it is.

Why
------------------------------------------------------------------------------
coord's 5-minute retention prune (``/* warm-counter retention prune */``) and
the hourly warm gc sweep pick their candidate sessions as every AGED CLOSED
session that still holds a ``coord.session_output`` row. Phase 4 made that an
index-only existence probe, but it still probes every retained aged closed
session on every tick: measured 2026-11-30 (coord finding 81a9ced9) at
0.1-8.0 s per tick, mean ~4.3 s, against a < 1 s target, and the sweep timed
out (57014) on every tick for ~6 h after that deploy. Only 1-15 sessions are
pruned per tick, so nearly all of that work re-confirms sessions that are
already empty.

``warm_swept_at`` records that a sweep emptied a session's warm rows. coord's
candidate set becomes "aged closed sessions whose mark is absent or older than
their ``closed_at``" (a session reopened and re-closed after its sweep gets a
newer ``closed_at``, which invalidates the old mark without any writer having
to clear it), capped per tick and ordered by ``closed_at``.

The partial index carries exactly that predicate, keyed on ``closed_at``, so
the capped ``ORDER BY closed_at LIMIT n`` read is an ordered range scan over
the unswept sessions only. Swept rows leave the index as they are marked, so
it stays small in steady state.

No backfill: NULL means "not yet swept", and coord's capped batch drains the
backlog over its first ticks.

Built ``CONCURRENTLY`` so ``coord.sessions`` (a hot table: heartbeats, status)
is never write-blocked. A killed concurrent build leaves an INVALID index that
``IF NOT EXISTS`` would then skip and report as success, so the create is
followed by an ``indisvalid`` check that raises with the recovery, a
``DROP INDEX CONCURRENTLY`` that never write-blocks the table (the
``cirscope_02`` precedent). The ``ADD COLUMN``
of a nullable column with no default is a catalog-only change.
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "warm_swept_01_sessions_warm_swept_at"
down_revision: str | Sequence[str] | None = (
    "lifecycle_02_session_message_leases_tenant_fk"
)
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


INDEX_NAME = "idx_sessions_closed_warm_unswept"


def _require_valid() -> None:
    """Refuse unless ``coord.<INDEX_NAME>`` exists and is ``indisvalid``."""
    valid = (
        op.get_bind()
        .execute(
            sa.text(
                "SELECT i.indisvalid FROM pg_index i "
                "JOIN pg_class c ON c.oid = i.indexrelid "
                "JOIN pg_namespace n ON n.oid = c.relnamespace "
                "WHERE n.nspname = 'coord' AND c.relname = :n"
            ),
            {"n": INDEX_NAME},
        )
        .scalar()
    )
    if valid is not True:
        if valid is None:
            raise RuntimeError(
                f"coord.{INDEX_NAME} is absent after CREATE INDEX CONCURRENTLY IF "
                "NOT EXISTS reported success; nothing was left to drop. Re-run "
                "this revision and inspect the database if it persists."
            )
        raise RuntimeError(
            f"coord.{INDEX_NAME} is INVALID after CREATE INDEX CONCURRENTLY IF NOT "
            "EXISTS — a killed concurrent build left it (IF NOT EXISTS skipped it). "
            "If pg_stat_progress_create_index shows no build still running on "
            f"coord.sessions, run `DROP INDEX CONCURRENTLY coord.{INDEX_NAME}` "
            "(it drops an INVALID index without blocking the table) and re-run "
            "this revision."
        )


def upgrade() -> None:
    """Additive: one nullable column, one CONCURRENTLY partial index. Idempotent."""
    # ACCESS EXCLUSIVE on a hot table, however brief: fail fast rather than
    # queue every heartbeat behind a long-running reader (the lifecycle_01
    # precedent). The autocommit_block() commit below ends the SET LOCAL.
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        "ALTER TABLE coord.sessions "
        "ADD COLUMN IF NOT EXISTS warm_swept_at TIMESTAMPTZ NULL"
    )
    with op.get_context().autocommit_block():
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                idx_sessions_closed_warm_unswept
            ON coord.sessions (closed_at)
            WHERE state = 'closed'
              AND (warm_swept_at IS NULL OR warm_swept_at < closed_at)
            """
        )
        _require_valid()


def downgrade() -> None:
    """Drop the index, then the column. Every other index and column survives.

    Every ``warm_swept_at`` mark is discarded with the column, so a downgrade
    followed by a re-upgrade returns the whole retained aged-closed population
    to coord's unswept candidate set; the capped batch re-drains it, oldest
    first, before reaching newer sessions. No session row is lost.
    """
    with op.get_context().autocommit_block():
        op.execute(
            "DROP INDEX CONCURRENTLY IF EXISTS coord.idx_sessions_closed_warm_unswept"
        )
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute("ALTER TABLE coord.sessions DROP COLUMN IF EXISTS warm_swept_at")
