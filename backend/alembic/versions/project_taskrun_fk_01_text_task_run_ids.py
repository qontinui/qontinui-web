"""project: web's task-run child tables hold text ids and reference task_runs

Revision ID: project_taskrun_fk_01
Revises: coord_foldhist_01_dossier_head_history
Create Date: 2026-12-24

Phase 2 of plan
``qontinui-dev-notes/plans/2026-12-23-web-models-realigned-with-the-migrated-schema.md``.

``project.task_runs.id`` is ``text``: the runner owns that table. Four tables
web writes still held ``task_run_id`` as ``uuid``, so the foreign key each model
declares could not exist, and deleting a task run left their rows behind.

Two steps, because every revision of a batch shares one transaction and a lock
is held until it commits:

1. Change the four types, then add the four foreign keys ``NOT VALID``. A type
   change rewrites the table and its indexes under ``ACCESS EXCLUSIVE``; neither
   the runner nor coord reads or writes these tables. Adding a key also blocks
   writes to ``project.task_runs``, which the runner does write, so the keys come
   after every rewrite and hold that lock only for the rest of the step.
2. In an autocommit block, validate each key under ``SHARE UPDATE EXCLUSIVE``.
   A table that holds orphans keeps its key ``NOT VALID``, which still checks
   every new row, and the count is logged. No row is deleted or changed to make
   a key valid.

Re-runnable: a crash between the steps leaves the keys ``NOT VALID`` and the
revision unstamped, and the next run drops and re-adds them.

``downgrade()`` casts back to ``uuid`` and fails if a row holds an id that is not
one. Web's routes only write UUIDs. It is one transaction, so a failed cast keeps the
keys. Dropping a key locks ``project.task_runs`` too, so the runner waits until all
four tables are rewritten.
"""

import logging
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "project_taskrun_fk_01"
down_revision: str | None = "coord_foldhist_01_dossier_head_history"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

logger = logging.getLogger("alembic.runtime.migration")

# Table -> what deleting the task run does to its rows, as the models declare.
_ON_DELETE = {
    "task_run_sessions": "CASCADE",
    "task_run_automations": "CASCADE",
    "task_run_verification_results": "CASCADE",
    "error_monitor_entries": "SET NULL",
}


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '3s'")
    for table in _ON_DELETE:
        op.execute(
            f"ALTER TABLE project.{table} "
            f"DROP CONSTRAINT IF EXISTS {table}_task_run_id_fkey, "
            "ALTER COLUMN task_run_id TYPE text USING task_run_id::text"
        )
    for table, on_delete in _ON_DELETE.items():
        op.execute(
            f"ALTER TABLE project.{table} "
            f"ADD CONSTRAINT {table}_task_run_id_fkey FOREIGN KEY (task_run_id) "
            f"REFERENCES project.task_runs (id) ON DELETE {on_delete} NOT VALID"
        )

    with op.get_context().autocommit_block():
        op.execute("SET lock_timeout = '3s'")
        try:
            for table in _ON_DELETE:
                _validate_unless_orphaned(table)
        finally:
            op.execute("RESET lock_timeout")


def _validate_unless_orphaned(table: str) -> None:
    orphans = op.get_bind().scalar(
        sa.text(
            f"SELECT count(*) FROM project.{table} child "
            "WHERE child.task_run_id IS NOT NULL AND NOT EXISTS "
            "(SELECT 1 FROM project.task_runs run WHERE run.id = child.task_run_id)"
        )
    )
    if orphans:
        logger.warning(
            "project.%s: %s row(s) name a task run that does not exist; "
            "%s_task_run_id_fkey stays NOT VALID",
            table,
            orphans,
            table,
        )
        return
    op.execute(
        f"ALTER TABLE project.{table} VALIDATE CONSTRAINT {table}_task_run_id_fkey"
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '3s'")
    for table in _ON_DELETE:
        op.execute(
            f"ALTER TABLE project.{table} "
            f"DROP CONSTRAINT IF EXISTS {table}_task_run_id_fkey, "
            "ALTER COLUMN task_run_id TYPE uuid USING task_run_id::uuid"
        )
