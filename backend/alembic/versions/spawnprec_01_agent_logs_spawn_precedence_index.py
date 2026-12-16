"""coord agent_logs: a partial index for the spawn_precedence jump counts

Revision ID: spawnprec_01_agent_logs_precedence_index
Revises: twin_12_mobile_release_surfaces
Create Date: 2026-12-16

Phase 3 of plan
``2026-12-12-merge-train-sessions-take-precedence-over-other-spawns``
(qontinui/qontinui-coord#5246). coord authors zero DDL
(``[policy: alembic-sole-authorship]``), so the index its jump-count read plans
on lands here first, and this revision should deploy BEFORE that coord PR, whose
read runs inside the spawn take. Hand-authored; ``alembic revision
--autogenerate`` was not run and is never run against ``coord.*``.

The read it serves
==================

A reserve hold records its contested decision as a ``spawn_precedence`` row in
``coord.agent_logs`` (typed ``device_id``, ``payload->>'decision'``). coord's
``JUMP_COUNTS_SQL`` then counts the recent ones for one device, INSIDE the
device-locked spawn take for a tenant with a jump-tagged item or an armed
reserve, and from the scan and pull readings outside it::

    SELECT count(*) FROM coord.agent_logs a
     WHERE a.device_id = $1 AND a.tenant_id = $3
       AND a.event = 'spawn_precedence'
       AND a.payload->>'decision' = 'reserve_last_slot'
       AND a.occurred_at > <now - window>

``coord.agent_logs`` is the fleet-wide structured log of every agent run. No
existing index on it serves this read: the general ones
(``idx_agent_logs_agent``, ``_session``, ``_recent``, ``_tenant_id``) do not
lead on ``(tenant_id, device_id)``; the partial ones are for other events
(``coord_subprojects_02``'s ``session_reported`` index, and ``lacap_01`` /
``cfo_02``'s ``idx_agent_logs_deferred_load_retire_device`` for the
deferred-load refusal events). Without this index the count is a scan of the
log while the device's spawn lock is held.

The index is ``(tenant_id, device_id, occurred_at DESC)`` PARTIAL on
``event = 'spawn_precedence'``, so it is the size of the precedence population,
not of the log. The query's ``event = 'spawn_precedence'`` matches the
predicate exactly, which is what lets the planner prove the partial index
applies. The ``payload->>'decision'`` filter is a recheck; it is deliberately
not in the predicate, so a later decision value counted by a sibling read
still plans on the same index. The key leads on ``tenant_id`` so #5246's
second reader, the per-tenant hourly ``launch_budget`` read
(``tenant_id = $1 AND device_id IS NOT NULL``, grouped by device), ranges on
the same index; the jump count has equalities on both leading columns, so the
order costs it nothing.

What the ``occurred_at`` column does: #5246 binds the window's anchor as a
parameter (``$4::timestamptz - ...``), never the VOLATILE ``clock_timestamp()``,
so the comparison is an index condition and the trailing ``occurred_at DESC``
makes the window a true index range. A volatile bound could only be applied as
a filter over ONE device's precedence rows in one tenant; the migration test
EXPLAINs that spelling too, as a guard that a regression to it still plans on
this index, and asserts each spelling's index condition.

Build posture (same as ``lacap_01``)
====================================

``CREATE INDEX CONCURRENTLY IF NOT EXISTS`` inside ``autocommit_block()``,
because CONCURRENTLY cannot run inside a transaction, and so the build takes no
lock that blocks coord's log writes. A failed CONCURRENTLY build leaves an
INVALID index of this name that ``IF NOT EXISTS`` would silently keep, so the
upgrade first checks ``pg_index.indisvalid`` and drops an invalid one
concurrently; a re-run over a VALID index leaves it untouched.

No timeout may fail the CONCURRENTLY build or drop: its waits for older
transactions are lock waits, and a timeout there leaves an INVALID index (or a
half-done drop) behind. So the block opens with session-level
``SET lock_timeout = 0`` and ``SET statement_timeout = 0`` and RESETs both
after the CONCURRENTLY step, since ``alembic/env.py``'s per-revision RESET
covers ``lock_timeout`` but not ``statement_timeout``. The cost is stated
rather than hidden: a long-running transaction (on any table, holding an older
snapshot) delays the deploy until it ends rather than failing it.

``downgrade()`` drops the index concurrently under the same posture. No log row
is written or deleted in either direction.

Every ``op.execute`` takes a static string literal. That does NOT make this
revision auto-landable: coord's merge-train migration classifier
(``pr_merge/migration_classifier.rs``) fails closed on SQL executed outside
``op.execute`` (the ``pg_index.indisvalid`` probe in ``_index_is_invalid``) and
on any DROP statement in ``upgrade()`` (the invalid-index repair), so the merge
train HOLDS this revision for review by design, as it held lacap_01 and cfo_02
for the same reasons.
"""

from collections.abc import Sequence

from sqlalchemy import text

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "spawnprec_01_agent_logs_precedence_index"
down_revision: str = "twin_12_mobile_release_surfaces"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# down_revision is the single alembic head of origin/main at authoring time.
# If `alembic-heads-pr` reports HEAD_COUNT=2 after another revision lands
# first, re-point this line, the `Revises:` line above and
# `_PARENT_REVISION_ID` in
# tests/test_spawnprec_01_agent_logs_spawn_precedence_index_migration.py
# together.

_INDEX_NAME = "idx_agent_logs_spawn_precedence_device"

# The one event the partial predicate covers. The static SQL in upgrade()
# spells the same value, and the migration test asserts the two agree.
_PRECEDENCE_EVENT = "spawn_precedence"


def _index_is_invalid(index_name: str) -> bool:
    """True when ``coord.<index_name>`` exists and is INVALID (a failed build)."""
    return bool(
        op.get_bind()
        .execute(
            text(
                """
                SELECT NOT i.indisvalid
                  FROM pg_index i
                  JOIN pg_class c ON c.oid = i.indexrelid
                  JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'coord' AND c.relname = :idx
                """
            ),
            {"idx": index_name},
        )
        .scalar()
    )


def upgrade() -> None:
    """Build the spawn_precedence partial index concurrently."""
    with op.get_context().autocommit_block():
        # No timeout may fail the build (see the module docstring). Session-
        # level, so it covers the autocommit statements below; both are RESET
        # after the build, since env.py's per-revision RESET omits
        # statement_timeout.
        op.execute("SET lock_timeout = 0")
        op.execute("SET statement_timeout = 0")
        # A failed earlier CONCURRENTLY build leaves an INVALID index that
        # IF NOT EXISTS would keep. Drop it so the CREATE below rebuilds it.
        if _index_is_invalid(_INDEX_NAME):
            op.execute(
                "DROP INDEX CONCURRENTLY IF EXISTS "
                "coord.idx_agent_logs_spawn_precedence_device"
            )
        # Plain literal, never an f-string: the `alembic-schema-arg-gate`
        # pre-commit hook statically checks that every CREATE/DROP names its
        # schema, and coord's migration classifier reads only static literals.
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                idx_agent_logs_spawn_precedence_device
            ON coord.agent_logs (tenant_id, device_id, occurred_at DESC)
            WHERE event = 'spawn_precedence'
            """
        )
        op.execute("RESET statement_timeout")
        op.execute("RESET lock_timeout")


def downgrade() -> None:
    """Drop the spawn_precedence partial index concurrently. No row is touched."""
    with op.get_context().autocommit_block():
        # Same no-timeout posture as upgrade(), for the same reason.
        op.execute("SET lock_timeout = 0")
        op.execute("SET statement_timeout = 0")
        op.execute(
            "DROP INDEX CONCURRENTLY IF EXISTS "
            "coord.idx_agent_logs_spawn_precedence_device"
        )
        op.execute("RESET statement_timeout")
        op.execute("RESET lock_timeout")
