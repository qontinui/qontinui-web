"""coord.device_connections — the runner version each connection reported

Revision ID: devconn_ver_01_runner_version
Revises: coord_ci_runs_head_sha_idx_02
Create Date: 2026-12-30

Phase 4 of plan
``2026-12-29-the-download-pages-carry-a-visitor-to-a-connected-runner``.

``runner_version TEXT NULL``
    The version the runner named in the ``runner_info`` frame that opened this
    connection. A runner cannot change version without reconnecting, so it holds
    for the whole connection. NULL means no usable version is recorded: the
    runner sent none, sent a malformed one, or connected before this column
    existed. It says nothing about how old the runner is.

``ix_device_connections_newest_non_secondary``
    ``(device_id, id DESC) WHERE instance_role IS DISTINCT FROM 'secondary'``.
    The device list, which is polled, reads each device's newest primary (or
    legacy, NULL-role) connection. Nothing prunes this table, so that row must
    not be found by a scan.

Coord does not read the column or the index, so there is no coord-side deploy
order. The web backend that writes the column must deploy after this revision is
applied, which the deploy pipeline already guarantees.

Locking. The column add is catalog-only (nullable, no default) and gives up after
5 seconds rather than queueing behind a long reader of a table every device
socket writes. The index is built ``CONCURRENTLY`` in an ``autocommit_block``. A
build interrupted mid-way leaves an INVALID index that ``IF NOT EXISTS`` would
keep, so a re-run drops it and builds again.
"""

from collections.abc import Sequence

from sqlalchemy import text

from alembic import op

revision: str = "devconn_ver_01_runner_version"
# KEEP THIS ASSIGNMENT ON ONE LINE: coord's alembic-graph parser is line-scoped.
down_revision: str | Sequence[str] | None = "coord_ci_runs_head_sha_idx_02"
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


def upgrade() -> None:
    """One nullable column, one partial index."""
    # env.py resets lock_timeout after each revision.
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute(
        "ALTER TABLE coord.device_connections "
        "ADD COLUMN IF NOT EXISTS runner_version TEXT NULL"
    )
    with op.get_context().autocommit_block():
        if _index_is_invalid("ix_device_connections_newest_non_secondary"):
            op.execute(
                "DROP INDEX CONCURRENTLY IF EXISTS "
                "coord.ix_device_connections_newest_non_secondary"
            )
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                ix_device_connections_newest_non_secondary
            ON coord.device_connections (device_id, id DESC)
            WHERE instance_role IS DISTINCT FROM 'secondary'
            """
        )


def downgrade() -> None:
    """Drop exactly what upgrade added."""
    with op.get_context().autocommit_block():
        op.execute(
            "DROP INDEX CONCURRENTLY IF EXISTS "
            "coord.ix_device_connections_newest_non_secondary"
        )
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute(
        "ALTER TABLE coord.device_connections DROP COLUMN IF EXISTS runner_version"
    )
