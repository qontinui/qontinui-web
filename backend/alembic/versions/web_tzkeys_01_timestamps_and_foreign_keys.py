"""auth.users and workflow_variables timestamps get a time zone; three foreign keys

Revision ID: web_tzkeys_01
Revises: push_devices_client_build_01
Create Date: 2026-12-24

Phase 4 of plan
``qontinui-dev-notes/plans/2026-12-23-web-models-realigned-with-the-migrated-schema.md``.

The models declare these five columns with a time zone. The tables did not have one, so
a value was stored in the session's time zone and read back without it. The production
server ran in UTC until the move of 2026-12-17 and has run in Europe/Berlin since, so
one zone cannot read every row. A value from before the move is read as UTC, and a
later one in the migrating session's time zone. The move's downtime (about 17:35 to
21:03 UTC) held no writes, so no value lies near the boundary. The downgrade writes
each value back the same way. A development database that never ran in UTC has its
older rows read as UTC too, so they move by its offset.

A downgrade cannot keep the repeated hour of an autumn clock change apart: a value from its
first pass comes back one hour later if the revision is applied again.

Foreign keys:

* ``workflow_variables.project_id`` gains ``ON DELETE CASCADE``. Without it a project
  that has a variable cannot be deleted.
* ``variable_history.variable_id`` and ``scheduled_workflow_runs.workflow_id`` lost
  their keys when ``consolidation_phase7_01`` dropped the old parents.

Each key is added ``NOT VALID``, then validated under ``SHARE UPDATE EXCLUSIVE``. A
table that holds orphans keeps its key ``NOT VALID``, which still checks every new row,
and the count is logged. No row is deleted or changed to make a key valid.

An old web process fails its first query on ``auth.users`` after this once, because
asyncpg cached the old column types.

Every statement is its own transaction, so no table stays locked while the next one
waits: each authenticated request reads ``auth.users``. A crash between them leaves the
revision unstamped, and the next run repeats the statements safely.
"""

import logging
from collections.abc import Iterator, Sequence
from contextlib import contextmanager

import sqlalchemy as sa

from alembic import op

revision: str = "web_tzkeys_01"
down_revision: str | None = "push_devices_client_build_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

logger = logging.getLogger("alembic.runtime.migration")

_TIMESTAMPS = {
    "auth.users": ("created_at", "updated_at", "last_login_at"),
    "project.workflow_variables": ("created_at", "updated_at"),
}
# Inside the move's downtime: UTC values end before it, Berlin values start after it.
_SERVER_MOVED_AT = "2026-12-17 19:30:00"
_VARIABLE_PROJECT = "fk_workflow_variables_project_id"
# Key: (child table, column, parent table). Every key is ON DELETE CASCADE.
_KEYS = {
    _VARIABLE_PROJECT: ("workflow_variables", "project_id", "projects"),
    "variable_history_variable_id_fkey": (
        "variable_history",
        "variable_id",
        "workflow_variables",
    ),
    "scheduled_workflow_runs_workflow_id_fkey": (
        "scheduled_workflow_runs",
        "workflow_id",
        "unified_workflows",
    ),
}


def upgrade() -> None:
    with _one_statement_per_transaction():
        _set_timestamp_type("timestamp with time zone")
        for key in _KEYS:
            _add_key(key, "ON DELETE CASCADE")


@contextmanager
def _one_statement_per_transaction() -> Iterator[None]:
    with op.get_context().autocommit_block():
        op.execute("SET lock_timeout = '3s'")
        try:
            yield
        finally:
            op.execute("RESET lock_timeout")


def _set_timestamp_type(kind: str) -> None:
    """Convert the columns that are not already ``kind``, so a second run is safe."""
    boundary = f"timestamp '{_SERVER_MOVED_AT}'"
    if kind == "timestamp without time zone":
        boundary += " AT TIME ZONE 'UTC'"
    for table, columns in _TIMESTAMPS.items():
        pending = [column for column in columns if _column_type(table, column) != kind]
        if pending:
            op.execute(
                f"ALTER TABLE {table} "
                + ", ".join(
                    f"ALTER COLUMN {column} TYPE {kind} USING {column} AT TIME ZONE "
                    f"CASE WHEN {column} < {boundary} THEN 'UTC' "
                    "ELSE current_setting('TimeZone') END"
                    for column in pending
                )
            )


def _column_type(table: str, column: str) -> str:
    schema, name = table.split(".")
    found: str = op.get_bind().scalar(
        sa.text(
            "SELECT data_type FROM information_schema.columns WHERE table_schema = "
            ":schema AND table_name = :name AND column_name = :column"
        ),
        {"schema": schema, "name": name, "column": column},
    )
    return found


def _add_key(key: str, on_delete: str) -> None:
    child, column, parent = _KEYS[key]
    op.execute(
        f"ALTER TABLE project.{child} "
        f"DROP CONSTRAINT IF EXISTS {key}, "
        f"ADD CONSTRAINT {key} FOREIGN KEY ({column}) "
        f"REFERENCES project.{parent} (id) {on_delete} NOT VALID"
    )
    _validate_unless_orphaned(key, child, column, parent)


def _validate_unless_orphaned(key: str, child: str, column: str, parent: str) -> None:
    orphans = op.get_bind().scalar(
        sa.text(
            f"SELECT count(*) FROM project.{child} child "
            f"WHERE child.{column} IS NOT NULL AND NOT EXISTS "
            f"(SELECT 1 FROM project.{parent} parent WHERE parent.id = child.{column})"
        )
    )
    if orphans:
        logger.warning(
            "project.%s: %s row(s) name a %s row that does not exist; "
            "%s stays NOT VALID",
            child,
            orphans,
            parent,
            key,
        )
        return
    op.execute(f"ALTER TABLE project.{child} VALIDATE CONSTRAINT {key}")


def downgrade() -> None:
    with _one_statement_per_transaction():
        for key, (child, _, _) in _KEYS.items():
            if key == _VARIABLE_PROJECT:
                _add_key(key, "")
            else:
                op.execute(
                    f"ALTER TABLE project.{child} DROP CONSTRAINT IF EXISTS {key}"
                )
        _set_timestamp_type("timestamp without time zone")
