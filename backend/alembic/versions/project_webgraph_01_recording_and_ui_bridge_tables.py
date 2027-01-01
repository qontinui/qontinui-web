"""project: web's recordings and UI Bridge states get tables of their own

Revision ID: project_webgraph_01
Revises: coord_regflow_01_register_flow_tables
Create Date: 2026-12-24

Phase 2 of plan
``qontinui-dev-notes/plans/2026-12-23-web-models-realigned-with-the-migrated-schema.md``.

``project.recordings``, ``project.ui_bridge_states`` and
``project.ui_bridge_transitions`` have the runner's shape. Web's models used the same
three names; their own tables were in ``public``, and ``consolidation_phase7_01``
dropped them with ``CASCADE``, which also dropped their children's foreign keys. Every
web query on the three names failed. This creates the names its models now use:

* ``state_discovery_recordings``
* ``ui_bridge_config_states``
* ``ui_bridge_config_transitions``

The runner's three tables are not touched.

The children of those tables do exist, with no foreign key to a parent. The new
tables are committed first, because creating them blocks writes to ``auth.users``
and ``project.projects``, and a child's key may have to wait for an open write to
that child. Then, in an autocommit block, each child gets its key ``NOT VALID``,
which waits for no reader, and the key is validated under ``SHARE UPDATE
EXCLUSIVE``. A child that holds orphans keeps its key ``NOT VALID``, which still
checks every new row, and the count is logged. No row is deleted or changed to make
a key valid.

Re-runnable: a crash or a lock timeout between the steps leaves the revision
unstamped. The next run keeps the tables and keys that are there, adds the missing
ones, and validates the keys that were not validated yet.

``recordingstatus`` and ``processingphase`` already exist (``processing_logs`` uses
the second), so neither direction creates or drops them.

``downgrade()`` drops the three tables with their rows.
"""

import logging
from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "project_webgraph_01"
down_revision: str | None = "coord_regflow_01_register_flow_tables"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

logger = logging.getLogger("alembic.runtime.migration")

_RECORDINGS = "state_discovery_recordings"
_STATES = "ui_bridge_config_states"
_TRANSITIONS = "ui_bridge_config_transitions"

# (child table, column, parent table). Every key is ON DELETE CASCADE.
_CHILD_KEYS = (
    ("recording_frames", "recording_id", _RECORDINGS),
    ("recording_interactions", "recording_id", _RECORDINGS),
    ("recording_contexts", "recording_id", _RECORDINGS),
    ("processing_logs", "recording_id", _RECORDINGS),
    ("discovered_states", "recording_id", _RECORDINGS),
    ("discovered_transitions", "recording_id", _RECORDINGS),
    ("ui_bridge_state_domain_knowledge", "state_id", _STATES),
)


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '3s'")
    _create_recordings()
    _create_states()
    _create_transitions()

    # Entering the block commits the tables, which frees auth.users and projects.
    with op.get_context().autocommit_block():
        op.execute("SET lock_timeout = '3s'")
        try:
            for child, column, parent in _CHILD_KEYS:
                _add_key_if_missing(child, column, parent)
                _validate_unless_orphaned(child, column, parent)
        finally:
            op.execute("RESET lock_timeout")


def _timestamp(name: str, *, nullable: bool = False) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable)


def _json(name: str, default: str) -> sa.Column:
    return sa.Column(name, sa.JSON(), nullable=False, server_default=default)


def _id_with_default() -> sa.Column:
    return sa.Column(
        "id",
        postgresql.UUID(as_uuid=True),
        primary_key=True,
        server_default=sa.text("gen_random_uuid()"),
    )


def _config_id() -> sa.Column:
    return sa.Column(
        "config_id",
        postgresql.UUID(as_uuid=True),
        sa.ForeignKey("project.ui_bridge_state_configs.id", ondelete="CASCADE"),
        nullable=False,
    )


def _index(table: str, suffix: str, columns: list[str]) -> None:
    op.create_index(
        f"ix_{table}_{suffix}", table, columns, schema="project", if_not_exists=True
    )


def _create_recordings() -> None:
    op.create_table(
        _RECORDINGS,
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "project_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("project.projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "created_by_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("auth.users.id", ondelete="SET NULL"),
        ),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("description", sa.Text()),
        sa.Column("tags", sa.JSON()),
        _timestamp("recording_start_time"),
        _timestamp("recording_end_time"),
        sa.Column("duration_ms", sa.Integer(), nullable=False),
        sa.Column("recorder_name", sa.String()),
        sa.Column("recorder_version", sa.String()),
        sa.Column("recorder_platform", sa.String()),
        sa.Column("screen_width", sa.Integer(), nullable=False),
        sa.Column("screen_height", sa.Integer(), nullable=False),
        sa.Column("screen_dpi", sa.Integer()),
        sa.Column("os_name", sa.String()),
        sa.Column("os_version", sa.String()),
        sa.Column("locale", sa.String()),
        sa.Column("app_name", sa.String(), nullable=False),
        sa.Column("app_version", sa.String()),
        sa.Column("app_type", sa.String()),
        sa.Column("app_url", sa.String()),
        sa.Column("frame_rate", sa.Float(), nullable=False),
        sa.Column("total_frames", sa.Integer(), nullable=False),
        sa.Column("total_interactions", sa.Integer()),
        sa.Column("total_context_events", sa.Integer()),
        sa.Column("s3_bucket", sa.String()),
        sa.Column("s3_prefix", sa.String()),
        sa.Column("upload_size_bytes", sa.Integer()),
        sa.Column(
            "status",
            postgresql.ENUM(name="recordingstatus", create_type=False),
            nullable=False,
        ),
        sa.Column(
            "processing_phase",
            postgresql.ENUM(name="processingphase", create_type=False),
        ),
        sa.Column("processing_progress", sa.Float()),
        _timestamp("processing_started_at", nullable=True),
        _timestamp("processing_completed_at", nullable=True),
        sa.Column("processing_error", sa.Text()),
        sa.Column("validation_errors", sa.JSON()),
        sa.Column("validation_warnings", sa.JSON()),
        sa.Column("discovered_states_count", sa.Integer()),
        sa.Column("discovered_transitions_count", sa.Integer()),
        sa.Column("discovered_workflows_count", sa.Integer()),
        sa.Column("discovery_confidence", sa.Float()),
        sa.Column("reviewed", sa.Boolean()),
        _timestamp("reviewed_at", nullable=True),
        sa.Column("accepted", sa.Boolean()),
        _timestamp("accepted_at", nullable=True),
        _timestamp("created_at"),
        _timestamp("updated_at"),
        schema="project",
        if_not_exists=True,
    )
    _index(_RECORDINGS, "status", ["status"])
    _index(_RECORDINGS, "project_status", ["project_id", "status"])
    _index(_RECORDINGS, "created_at", ["created_at"])


def _create_states() -> None:
    op.create_table(
        _STATES,
        _id_with_default(),
        _config_id(),
        sa.Column("state_id", sa.String(100), nullable=False),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("description", sa.Text()),
        _json("element_ids", "[]"),
        _json("render_ids", "[]"),
        sa.Column("confidence", sa.Float(), nullable=False),
        _json("acceptance_criteria", "[]"),
        _json("extra_metadata", "{}"),
        _timestamp("created_at"),
        _timestamp("updated_at"),
        schema="project",
        if_not_exists=True,
    )
    _index(_STATES, "config_id", ["config_id"])


def _create_transitions() -> None:
    op.create_table(
        _TRANSITIONS,
        _id_with_default(),
        _config_id(),
        sa.Column("transition_id", sa.String(100), nullable=False),
        sa.Column("name", sa.String(255), nullable=False),
        _json("from_states", "[]"),
        _json("activate_states", "[]"),
        _json("exit_states", "[]"),
        _json("actions", "[]"),
        sa.Column("path_cost", sa.Float(), nullable=False),
        sa.Column("stays_visible", sa.Boolean(), nullable=False),
        _json("extra_metadata", "{}"),
        _timestamp("created_at"),
        _timestamp("updated_at"),
        schema="project",
        if_not_exists=True,
    )
    _index(_TRANSITIONS, "config_id", ["config_id"])


def _add_key_if_missing(child: str, column: str, parent: str) -> None:
    """PostgreSQL has no ``ADD CONSTRAINT IF NOT EXISTS``.

    Removing the key first instead would lock out the readers of the child.
    """
    present = op.get_bind().scalar(
        sa.text(
            "SELECT count(*) FROM pg_constraint "
            f"WHERE contype = 'f' AND conname = '{child}_{column}_fkey' "
            f"AND conrelid = 'project.{child}'::regclass "
            f"AND confrelid = 'project.{parent}'::regclass"
        )
    )
    if not present:
        op.execute(
            f"ALTER TABLE project.{child} "
            f"ADD CONSTRAINT {child}_{column}_fkey FOREIGN KEY ({column}) "
            f"REFERENCES project.{parent} (id) ON DELETE CASCADE NOT VALID"
        )


def _validate_unless_orphaned(child: str, column: str, parent: str) -> None:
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
            "%s_%s_fkey stays NOT VALID",
            child,
            orphans,
            parent,
            child,
            column,
        )
        return
    op.execute(f"ALTER TABLE project.{child} VALIDATE CONSTRAINT {child}_{column}_fkey")


def downgrade() -> None:
    # The child rows stay, so after another upgrade their keys are ``NOT VALID`` until
    # someone removes the orphans and runs ``VALIDATE CONSTRAINT``.
    op.execute("SET LOCAL lock_timeout = '3s'")
    for child, column, _ in _CHILD_KEYS:
        op.execute(
            f"ALTER TABLE project.{child} "
            f"DROP CONSTRAINT IF EXISTS {child}_{column}_fkey"
        )
    for table in (_TRANSITIONS, _STATES, _RECORDINGS):
        op.drop_table(table, schema="project")
