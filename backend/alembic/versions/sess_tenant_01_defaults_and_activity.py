"""coord.session_tenant_defaults + coord.session_tenant_activity

Revision ID: sess_tenant_01_defaults_and_activity
Revises: pressure_stops_01_resource_pressure_stop_events
Create Date: 2026-11-29

Phase 1 of plan
``2026-11-29-a-session-acts-in-the-tenant-each-operation-belongs-to``
(qontinui-dev-notes). This is the qontinui-web half, which lands and applies
FIRST: coord's later phases read and write these tables, and no coord read of
them may deploy before this revision is on the serving database (served policy
``production-and-cost`` ``alembic-sole-authorship``). Coord's readers degrade
on a missing object rather than failing.

What this migration creates
===========================

1. ``coord.session_tenant_defaults`` (plan E2) — the coord-side default tenant
   for a session's resource-less operations, keyed by the PROVEN caller
   session (``provenance_session::validated_provenance_session``) plus the
   device. A per-call ``acting_tenant`` always wins over it; no row means the
   claim (home) tenant::

       agent_session_id  uuid         NOT NULL  FK coord.agent_sessions(id) ON DELETE CASCADE
       device_id         uuid         NOT NULL
       tenant_id         uuid         NOT NULL
       set_at            timestamptz  NOT NULL DEFAULT now()
       PRIMARY KEY (agent_session_id, device_id)

2. ``coord.session_tenant_activity`` (plan E5) — the per-session census of
   which tenants a session acted in, upserted best-effort after each
   ``tools/call`` with a proven caller session::

       agent_session_id  uuid         NOT NULL  FK coord.agent_sessions(id) ON DELETE CASCADE
       device_id         uuid         NOT NULL
       tenant_id         uuid         NOT NULL
       first_at          timestamptz  NOT NULL DEFAULT now()
       last_at           timestamptz  NOT NULL DEFAULT now()
       read_calls        bigint       NOT NULL DEFAULT 0
       write_calls       bigint       NOT NULL DEFAULT 0
       last_tool         text         NULL
       PRIMARY KEY (agent_session_id, tenant_id)

   plus ``idx_session_tenant_activity_tenant_last`` on
   ``(tenant_id, last_at DESC)`` for the per-tenant "who acted here lately"
   read.

Why these tables carry an FK when newer session-linked columns do not
=====================================================================

``coord.gates.agent_session_id`` deliberately omits an FK to
``coord.agent_sessions(id)`` because a gate registration may race ahead of the
session-row upsert (``coord_sesscompl_03_gates_agent_session_id``), matching
the newer lineage tables (``agent_logs``, ``prompt_injection_events``,
``footprint_drift_events``), which treat the column as a best-effort link. Neither table here has that race: every write is keyed by
a session that ``validated_provenance_session`` has already proven, and that
proof is ``agent_sessions::session_on_device`` — a read of the very
``coord.agent_sessions`` row the FK names. So the FK can never refuse a
legitimate write, and ``ON DELETE CASCADE`` ties both rows' lifetime to the
session id (session ids are never reused). Close sets ``closed_at`` and does
not delete the session row, so expiry of stale defaults is the plan's Phase 4
sweep, not this cascade.

Idempotency: ``CREATE TABLE IF NOT EXISTS`` / ``CREATE INDEX IF NOT EXISTS``
via raw ``op.execute``, and ``DROP ... IF EXISTS`` on the way down — the
convention the sibling coord revisions use (``ops_tasks_01_coord_ops_tasks``).
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "sess_tenant_01_defaults_and_activity"
down_revision: str | Sequence[str] | None = "pressure_stops_01_resource_pressure_stop_events"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create both tables and the activity index. Idempotent."""
    # Each FK takes SHARE ROW EXCLUSIVE on coord.agent_sessions, which coord
    # writes on every session upsert. Bound the wait so a blocked apply fails
    # fast instead of queueing every writer behind it.
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute("CREATE SCHEMA IF NOT EXISTS coord")
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.session_tenant_defaults (
            agent_session_id  UUID NOT NULL
                CONSTRAINT fk_session_tenant_defaults_agent_session
                REFERENCES coord.agent_sessions(id) ON DELETE CASCADE,
            device_id         UUID NOT NULL,
            tenant_id         UUID NOT NULL,
            set_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (agent_session_id, device_id)
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.session_tenant_activity (
            agent_session_id  UUID NOT NULL
                CONSTRAINT fk_session_tenant_activity_agent_session
                REFERENCES coord.agent_sessions(id) ON DELETE CASCADE,
            device_id         UUID NOT NULL,
            tenant_id         UUID NOT NULL,
            first_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
            last_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
            read_calls        BIGINT NOT NULL DEFAULT 0,
            write_calls       BIGINT NOT NULL DEFAULT 0,
            last_tool         TEXT NULL,
            PRIMARY KEY (agent_session_id, tenant_id)
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_session_tenant_activity_tenant_last
            ON coord.session_tenant_activity (tenant_id, last_at DESC)
        """
    )


def downgrade() -> None:
    """Drop both tables (the index goes with its table). Idempotent."""
    # Dropping an FK-bearing table also locks coord.agent_sessions; bound it.
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute("DROP TABLE IF EXISTS coord.session_tenant_activity")
    op.execute("DROP TABLE IF EXISTS coord.session_tenant_defaults")
