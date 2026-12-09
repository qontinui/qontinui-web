"""dev_action_03_stats_tenant_key — tenant-key coord.dev_action_stats (expand)

Revision ID: dev_action_03_stats_tenant_key
Revises: plan_library_13_search_tsv_and_slug_trgm (the number 03 follows web#2102's
dev_action_02_restart_lkg_kind, still open when this was authored; the two are
independent and land-time re-point orders the chain)
Create Date: 2026-12-06

Phase 7b of plan ``2026-10-27-bayesian-consequence-model-for-the-dev-twin``
(dev-action tenancy and write enforcement), EXPAND step of an
expand/contract pair.

``coord.dev_action_stats`` is the never-pruned Bayesian counting table, keyed
``(action_kind, state_key, grain, signature)`` with no tenant. One anonymous
POST can add thousands of rows to it, and every tenant reads the same counts.
This revision gives the table a tenant partition WITHOUT breaking the running
coord, which still upserts against the old primary key:

1. ``ADD COLUMN tenant_id uuid NOT NULL DEFAULT '0000…0000'``. The nil UUID is a
   dedicated sentinel partition, deliberately NOT the system tenant:
   ``twin_probe_door`` reads the system-tenant partition, so filing anonymous
   or unattributed counts there would pollute it. No FK, so the sentinel needs
   no ``coord.tenants`` row. A constant default is a catalog-only change on
   PG 11+ (no table rewrite).
2. Historical backfill: existing rows are attributed to the sole owner tenant
   when exactly one distinct non-null tenant appears across the surviving
   snapshots and their devices; otherwise they stay in the nil partition.
   Guessing among several tenants would hand one tenant another's history.
3. ``dev_action_stats_tenant_key_uq`` — a UNIQUE index over
   ``(tenant_id, action_kind, state_key, grain, signature)``, built
   ``CONCURRENTLY`` so it takes no write lock. The OLD primary key is kept:
   the running coord's ``ON CONFLICT (action_kind, state_key, grain,
   signature)`` arbiter still resolves, and the new coord (Phase 7c) arbitrates
   on the new index. The contract revision (Phase 7d) promotes this index to
   the primary key once the new coord is deployed.
4. ``dev_action_stats_tenant_lookup_idx`` and
   ``dev_action_snapshots_tenant_started_idx`` for the tenant-scoped reads.

``dev_action_snapshots.tenant_id`` already exists and stays nullable.

Alembic in qontinui-web is the sole author of the coord.* schema.
"""

from collections.abc import Sequence

from sqlalchemy import text

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "dev_action_03_stats_tenant_key"
down_revision: str = "plan_library_13_search_tsv_and_slug_trgm"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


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


def _index_exists(index_name: str) -> bool:
    """True when ``coord.<index_name>`` exists (valid or not)."""
    return bool(
        op.get_bind()
        .execute(
            text("SELECT to_regclass(:qualified) IS NOT NULL"),
            {"qualified": f"coord.{index_name}"},
        )
        .scalar()
    )


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        ALTER TABLE coord.dev_action_stats
            ADD COLUMN IF NOT EXISTS tenant_id uuid NOT NULL
            DEFAULT '00000000-0000-0000-0000-000000000000'
        """
    )
    op.execute("RESET lock_timeout")

    # Everything below runs in autocommit, so the ALTER's ACCESS EXCLUSIVE lock
    # is released by the commit that opens this block and the backfill takes
    # row locks only, never a table lock.
    with op.get_context().autocommit_block():
        # The backfill runs only on the first pass: once the unique index
        # exists the new coord may already be filing rows in the nil partition
        # on purpose, and a re-run must not move them or collide with them.
        if not _index_exists("dev_action_stats_tenant_key_uq"):
            # Attribute history to the sole owner tenant, only when it is
            # unambiguous.
            op.execute(
                """
                WITH owners AS (
                    SELECT s.tenant_id AS tenant_id
                      FROM coord.dev_action_snapshots s
                     WHERE s.tenant_id IS NOT NULL
                    UNION
                    SELECT d.tenant_id
                      FROM coord.dev_action_snapshots s
                      JOIN coord.devices d ON d.device_id = s.device_id
                     WHERE d.tenant_id IS NOT NULL
                ), sole AS (
                    SELECT MIN(tenant_id::text)::uuid AS tenant_id
                      FROM owners
                    HAVING COUNT(*) = 1
                )
                UPDATE coord.dev_action_stats st
                   SET tenant_id = sole.tenant_id
                  FROM sole
                 WHERE st.tenant_id = '00000000-0000-0000-0000-000000000000'
                """
            )
        # A failed earlier CONCURRENTLY build leaves an INVALID index that
        # IF NOT EXISTS would keep. Drop it so the CREATE below rebuilds it.
        if _index_is_invalid("dev_action_stats_tenant_key_uq"):
            op.execute(
                "DROP INDEX CONCURRENTLY IF EXISTS coord.dev_action_stats_tenant_key_uq"
            )
        if _index_is_invalid("dev_action_stats_tenant_lookup_idx"):
            op.execute(
                "DROP INDEX CONCURRENTLY IF EXISTS "
                "coord.dev_action_stats_tenant_lookup_idx"
            )
        if _index_is_invalid("dev_action_snapshots_tenant_started_idx"):
            op.execute(
                "DROP INDEX CONCURRENTLY IF EXISTS "
                "coord.dev_action_snapshots_tenant_started_idx"
            )
        op.execute(
            """
            CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS
                dev_action_stats_tenant_key_uq
            ON coord.dev_action_stats
                (tenant_id, action_kind, state_key, grain, signature)
            """
        )
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                dev_action_stats_tenant_lookup_idx
            ON coord.dev_action_stats
                (tenant_id, action_kind, grain, state_key)
            """
        )
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                dev_action_snapshots_tenant_started_idx
            ON coord.dev_action_snapshots (tenant_id, started_at DESC)
            """
        )


def downgrade() -> None:
    with op.get_context().autocommit_block():
        op.execute(
            "DROP INDEX CONCURRENTLY IF EXISTS "
            "coord.dev_action_snapshots_tenant_started_idx"
        )
        op.execute(
            "DROP INDEX CONCURRENTLY IF EXISTS coord.dev_action_stats_tenant_lookup_idx"
        )
        op.execute(
            "DROP INDEX CONCURRENTLY IF EXISTS coord.dev_action_stats_tenant_key_uq"
        )
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute("ALTER TABLE coord.dev_action_stats DROP COLUMN IF EXISTS tenant_id")
    op.execute("RESET lock_timeout")
