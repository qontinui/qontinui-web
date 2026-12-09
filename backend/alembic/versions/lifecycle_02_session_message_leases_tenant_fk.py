"""coord: ``session_message_leases.tenant_id`` cascades with its tenant.

Revises: agent_launch_01_agent_launch_dispatches

Phase 26 of plan ``2026-10-28-one-session-lifecycle-authority``, step (2),
added 2026-11-25 by Phase 17's session (coord finding
``b52a4af5-4de6-49ff-9f12-634627193ae8``). ``lifecycle_01`` created
``coord.session_message_leases`` with no foreign key on ``tenant_id``. The
other four tenant-scoped Phase 17 tables have one, with ``ON DELETE CASCADE``.
A message-scope lease already goes with its message (its ``message_id`` key
cascades from ``coord.session_messages``), but a SESSION-scope lease
(``message_id IS NULL``) names no message, so nothing removed it when its
tenant was deleted. This revision adds the missing key, so no lease row
outlives its tenant. Pruning EXPIRED session-scope leases is the other half
of the same step. It is added by the same phase's qontinui-coord change,
not by this revision.

Expand only
===========

One constraint is added and nothing is dropped. The key is added
``NOT VALID`` first, which takes SHARE ROW EXCLUSIVE on the leases table and
on ``coord.tenants`` and scans nothing. ``VALIDATE CONSTRAINT`` then scans the
leases table under SHARE UPDATE EXCLUSIVE, which blocks neither reads nor
writes. Each statement runs in an ``autocommit_block`` with a session-level
``lock_timeout`` of 3s, reset in a ``finally``. This is the
``coord_tenant_fk_01`` idiom: alembic runs every revision of one upgrade in
one transaction, so without the block the locks would be held to the end of
the whole batch. The lock on ``coord.tenants`` blocks writes to it, so a lock
that has to queue gives up rather than stall them.

Orphans
=======

Until this revision, nothing stopped a lease from naming a tenant that no
longer exists, and ``VALIDATE`` refuses such a row. These rows are leases: a
withhold on message delivery, with a mandatory expiry. Deleting the lease rows
of a deleted tenant is exactly what the cascade would have done, so the
upgrade deletes them. The delete runs AFTER the ``NOT VALID`` key exists and
before ``VALIDATE``. By then the key already refuses new orphan inserts and
cascades tenant deletes, so no orphan can appear between the delete and the
scan. A run interrupted at any point leaves a state the retry finishes.

Idempotence
===========

The guard reads the key's STRUCTURE from ``pg_constraint``: the referenced
table, the one column on each side, the delete and update actions, the
match type, and deferrability. It does not
compare a printed definition, whose qualification depends on
``search_path``. An existing validated CASCADE key named
``session_message_leases_tenant_id_fkey`` is left alone. One left
``NOT VALID`` by an interrupted run is finished: its orphans are deleted and
it is validated. Any other tenant key on this table refuses the upgrade before
it writes, whether it differs in action or columns, or is a CASCADE key under
another name. This revision never measured such a key, so it does not guess
at replacing it.

Downgrade
=========

Drops the key by name with ``IF EXISTS`` under the same lock bound. The
deleted orphan leases are not restored; they named tenants that no longer
exist.
"""

import logging
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "lifecycle_02_session_message_leases_tenant_fk"
down_revision: str | None = "agent_launch_01_agent_launch_dispatches"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

logger = logging.getLogger("alembic.runtime.migration")

KEY_NAME = "session_message_leases_tenant_id_fkey"

ADD_KEY_SQL = (
    "ALTER TABLE coord.session_message_leases "
    "ADD CONSTRAINT session_message_leases_tenant_id_fkey "
    "FOREIGN KEY (tenant_id) "
    "REFERENCES coord.tenants(tenant_id) ON DELETE CASCADE "
    "NOT VALID"
)
VALIDATE_KEY_SQL = (
    "ALTER TABLE coord.session_message_leases "
    "VALIDATE CONSTRAINT session_message_leases_tenant_id_fkey"
)
DROP_KEY_SQL = (
    "ALTER TABLE coord.session_message_leases "
    "DROP CONSTRAINT IF EXISTS session_message_leases_tenant_id_fkey"
)

# Every key from the leases table to coord.tenants, by structure: its name,
# whether it is exactly (tenant_id) -> (tenant_id) ON DELETE CASCADE, and
# whether it is validated. Independent of search_path.
_TENANT_KEYS = sa.text(
    """
    SELECT c.conname,
           c.confdeltype = 'c'
             AND c.confupdtype = 'a'
             AND NOT c.condeferrable
             AND c.confmatchtype = 's'
             AND array_length(c.conkey, 1) = 1
             AND array_length(c.confkey, 1) = 1
             AND (SELECT a.attname FROM pg_catalog.pg_attribute a
                   WHERE a.attrelid = c.conrelid AND a.attnum = c.conkey[1])
                 = 'tenant_id'
             AND (SELECT a.attname FROM pg_catalog.pg_attribute a
                   WHERE a.attrelid = c.confrelid AND a.attnum = c.confkey[1])
                 = 'tenant_id' AS is_cascade,
           c.convalidated
      FROM pg_catalog.pg_constraint c
     WHERE c.conrelid = 'coord.session_message_leases'::regclass
       AND c.contype = 'f'
       AND c.confrelid = 'coord.tenants'::regclass
    """
)

_DELETE_ORPHANS = sa.text(
    """
    DELETE FROM coord.session_message_leases l
     WHERE NOT EXISTS (
           SELECT 1 FROM coord.tenants t WHERE t.tenant_id = l.tenant_id)
    """
)


def upgrade() -> None:
    """Add the CASCADE key NOT VALID, delete orphan leases, then validate."""
    with op.get_context().autocommit_block():
        # Session-level, NOT `SET LOCAL`: there is no transaction in here.
        op.execute("SET lock_timeout = '3s'")
        bind = op.get_bind()
        try:
            keys = bind.execute(_TENANT_KEYS).fetchall()
            if len(keys) > 1 or any(
                name != KEY_NAME or not cascade for name, cascade, _ in keys
            ):
                raise RuntimeError(
                    "lifecycle_02: coord.session_message_leases carries a tenant "
                    f"key this revision never measured: {[k[0] for k in keys]}"
                )
            if keys and keys[0][2]:
                return  # already CASCADE and validated

            if not keys:
                # No scan; from here on the key refuses new orphans and
                # cascades tenant deletes.
                op.execute(ADD_KEY_SQL)

            # After the key exists, so no orphan can appear behind it.
            orphans = bind.execute(_DELETE_ORPHANS).rowcount
            if orphans:
                logger.info(
                    "lifecycle_02: deleted %d lease row(s) naming a deleted tenant",
                    orphans,
                )

            # Scans under SHARE UPDATE EXCLUSIVE, in its own transaction.
            op.execute(VALIDATE_KEY_SQL)
        finally:
            # REQUIRED: the batch transaction outside this block would
            # otherwise inherit the 3s timeout for every later revision.
            op.execute("RESET lock_timeout")


def downgrade() -> None:
    """Drop the key. `DROP CONSTRAINT` locks both tables."""
    with op.get_context().autocommit_block():
        op.execute("SET lock_timeout = '3s'")
        try:
            op.execute(DROP_KEY_SQL)
        finally:
            op.execute("RESET lock_timeout")
