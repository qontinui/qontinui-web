"""coord.subproject_members: two indexes for the subprojects re-home-undo read

Revision ID: coord_subprojects_06_rehome_undo_indexes
Revises: spawnprec_01_agent_logs_precedence_index
Create Date: 2026-12-16

Phase 2 (web half) of plan
``2026-12-16-devops-subprojects-reconciler-rehome-undo-read-times-out-every-tick``.
coord's correctness does not depend on it.

The read
========

qontinui-coord ``subprojects::store::REHOME_UNDO_SELECT_SQL`` (reconciler step
8a) drives ``undo_page_sql``, ``undo_recheck_sql`` and ``undo_count_sql``. Both
the page read and the count hit the pool's 60 s ``statement_timeout`` on every
failing tick of ``subprojects.reconciler``. Measured in production on
2026-12-16 (plan Phase 1): 29,309 rows (25,723 live, 3,586 removed, 1,140 live
``reconciler:rehome`` session rows), and none of the existing indexes on this
table (``coord_subprojects_01_create``) covers ``added_by`` or removed members
by session.

Two indexes, one per access path the read uses:

``idx_subproject_members_rehome_live_session`` — ``(tenant_id, id) WHERE
added_by = 'reconciler:rehome' AND removed_at IS NULL AND member_kind =
'session'``. The predicate is a subset of the outer filter's literal conjuncts
(the coord filter also carries ``agent_session_id IS NOT NULL``), so the
planner proves the implication from those conjuncts, and the key matches the
keyset order ``(rm.tenant_id, rm.id) > (...) ORDER BY rm.tenant_id, rm.id
LIMIT``. That lets a read DRIVEN from the ``rm`` candidates walk only the
~1,140 of them in order. The benefit depends on the coord restructure of
``REHOME_UNDO_SELECT_SQL`` (a separate qontinui-coord PR that drives the read
from the ``rm`` candidates). On the current SQL, which drives from
``coord.subprojects``, these indexes help only the ``u_later`` / ``u_orig``
probes.

``idx_subproject_members_session_added`` — ``(tenant_id, agent_session_id,
added_at)``, NOT partial. The ``u_later`` anti-join (``u_later.tenant_id =
rm.tenant_id AND u_later.agent_session_id = rm.agent_session_id AND u_later.id
<> rm.id AND u_later.added_at > rm.added_at``) reads REMOVED rows as well as
live ones, and the only ``agent_session_id`` index
(``uq_subproject_members_live_agent_session``) is partial on live rows, so it
cannot serve that probe. NULL ``agent_session_id`` rows are kept in the index
deliberately: the column is ``uuid``, so an entry is small, and leaving the
predicate off keeps the index usable by any session-history read.

Lock posture
============

Both are built ``CONCURRENTLY`` in an autocommit block (the house idiom —
``coord_subprojects_04_same_anchor_indexes``), so writes to the table are never
blocked by the build (it takes ``SHARE UPDATE EXCLUSIVE``, which does block
other DDL, VACUUM and ANALYZE on the table). Outside the migration transaction
neither ``lock_timeout`` nor ``statement_timeout`` bounds it, and a concurrent
build WAITS, with no time limit, for every transaction whose snapshot is older
than the build's. At ~29k rows the builds themselves are cheap. If a deploy
hangs here, read ``pg_stat_progress_create_index`` (``phase``) and
``pg_stat_activity`` (``state``, ``xact_start``, ``backend_xmin``).

Both keys are fixed-width (uuid, uuid, timestamptz), so the btree row-size
limit that made ``coord_subprojects_04`` choose HASH does not apply.

No in-migration guards, deliberately — the ``coord_subprojects_04`` reasoning:
coord's fail-closed migration classifier rejects a read through
``op.get_bind().execute`` and any ``DROP`` on the upgrade path, and an
``IF NOT EXISTS`` retry cannot repair an INVALID leftover. The hazard is
handled AFTER the deploy, by a check that must be run and recorded::

    SELECT c.relname, i.indisvalid
      FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
     WHERE c.relname IN ('idx_subproject_members_rehome_live_session',
                         'idx_subproject_members_session_added');

It must return BOTH rows, each with ``indisvalid = true``. An INVALID index
never serves a query but is still maintained by every write to its table. The
recovery is a FOLLOW-UP revision that runs ``DROP INDEX CONCURRENTLY IF EXISTS
coord.<name>`` for each invalid index and then this revision's CREATE again,
once ``pg_stat_progress_create_index`` shows no build on the table. Never a
plain ``DROP INDEX``, and never a manual drop followed by "re-run" — the
revision is already stamped. That follow-up carries a DROP on its upgrade path,
which coord's migration classifier rejects for auto-land (the rule cited above),
so it is held ``escalate-path-matched`` until cleared on evidence
(``coord_submit_escalate_evidence``: the Migration Reversal Gate green at the
head, one migration file) rather than fast-landing. The indexes only speed a
read, so until then the read is slow rather than wrong.

Two-repo ordering: no coord code names either index; the planner picks them up
on its own, so this lands in either order relative to the coord restructure of
``REHOME_UNDO_SELECT_SQL``.

Hand-authored; ``alembic revision --autogenerate`` was not run (served policy
``production-and-cost`` ``alembic-sole-authorship``).
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "coord_subprojects_06_rehome_undo_indexes"
down_revision = "spawnprec_01_agent_logs_precedence_index"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Expand: the two btree indexes, built CONCURRENTLY outside the transaction."""
    with op.get_context().autocommit_block():
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                idx_subproject_members_rehome_live_session
                ON coord.subproject_members (tenant_id, id)
                WHERE added_by = 'reconciler:rehome'
                  AND removed_at IS NULL
                  AND member_kind = 'session'
            """
        )
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                idx_subproject_members_session_added
                ON coord.subproject_members (tenant_id, agent_session_id, added_at)
            """
        )


def downgrade() -> None:
    """Contract: drop both indexes. Nothing else depends on them."""
    with op.get_context().autocommit_block():
        op.execute(
            "DROP INDEX CONCURRENTLY IF EXISTS coord.idx_subproject_members_session_added"
        )
        op.execute(
            "DROP INDEX CONCURRENTLY IF EXISTS "
            "coord.idx_subproject_members_rehome_live_session"
        )
