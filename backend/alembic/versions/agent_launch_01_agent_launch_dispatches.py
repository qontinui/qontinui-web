"""coord.agent_launch_dispatches — one durable row per coord-dispatched agent launch

Phase 1.1 (the qontinui-web half, which lands and applies FIRST) of plan
``2026-11-30-an-escalate-review-dispatch-that-never-starts-leaves-an-author-finished-pr-unlanded``.
Creates one new, empty table, its comments and one partial index, all in ONE
transaction::

    coord.agent_launch_dispatches
        (agent_id, tenant_id, target_device_id, spawn_kind, dispatch_source,
         payload, published_at, consumed_at, refused_at, refused_reason,
         replay_count)
        ix_agent_launch_dispatches_pending
            (target_device_id) WHERE consumed_at IS NULL AND refused_at IS NULL
                                 AND published_at IS NOT NULL

The coord half (``crates/coord/src/agent_launch_ledger.rs``, plan Phase 1.2)
and the runner's replay/ack (Phase 1.3) are built against this table, so a
shape change here is a contract change there.

Why this table exists
=====================

``publish_agent_launch`` (``agents_spawn.rs``) is fire-and-forget: the launch
frame goes to the target runner's live socket and nothing records that it was
sent or that a session started. A frame lost on a reconnect leaves a
dispatched review, pr-fix or red-main-fix that never runs, and the lane reads
the absence as a silent reviewer. This is the ledger behind that seam (plan
D1): coord stamps the row BEFORE publishing, sets ``published_at`` once its
publish authorization admits the launch, the runner replays unconsumed
published rows on reconnect and on its backstop poll, acks each one it
launched (``consumed_at``), and a refused publish or a runner
``spawn-failed`` stamps ``refused_at``.

Column authority
================

* ``agent_id`` is the primary key: one launch per allocated agent, the id
  allocate minted, and the key the runner acks by.
* ``payload`` is the ``LaunchPayload`` with ``jwt`` and ``jwt_exp`` REMOVED
  (plan D2). ``ck_agent_launch_dispatches_payload_tokenless`` refuses a row
  whose payload is not a JSON object or carries either key at the top level —
  even with a JSON ``null`` value, since ``->`` on a present key returns a
  jsonb ``null`` rather than SQL NULL. coord re-mints the agent token for the
  stored ``agent_id`` at replay; the token is never at rest here.
* ``published_at`` is NULLable with NO default: NULL means the row is
  stamped but coord's publish authorization has not decided yet, and coord
  sets it when the publish is authorized. A row is pullable only once
  published, so a launch the authorization later refuses is never replayed
  to a runner in the window between the stamp and the decision.
* ``consumed_at`` / ``refused_at`` NULL means "not yet": a PUBLISHED row with
  both NULL is pending and is what the partial index serves.
  ``ck_agent_launch_dispatches_refused_reason`` lets a reason exist only beside
  a ``refused_at``; a refusal with no reason is allowed (the refusal is the
  fact, the reason is detail).
* ``ck_agent_launch_dispatches_consumed_xor_refused`` keeps ``consumed_at``
  and ``refused_at`` from both being set: a launch the runner acked as started
  is not a refusal (a session that started and then died is a different case,
  read elsewhere). coord therefore stamps ``refused_at`` only ``WHERE
  consumed_at IS NULL``, so a late ``spawn-failed`` after the ack is a no-op
  rather than a constraint error.
* ``replay_count`` counts replays served to the runner; never negative.
* ``spawn_kind`` and ``dispatch_source`` are free text with a non-empty CHECK
  rather than an enumeration: the set of spawn kinds and dispatching lanes is
  coord's to grow, and a new lane must not need a migration to be recorded.
  ``dispatch_source`` stays NOT NULL; coord COALESCEs it with ``spawn_kind``
  when a caller names no lane.
* ``tenant_id`` and ``target_device_id`` carry no foreign key, like
  ``coord.resource_pressure_stop_events``: coord takes the tenant from the
  dispatch and a device row may be retired before its history.

Lock posture
============

The table is new and invisible to every other session until this transaction
commits; it has no foreign key, so no lock is taken on any existing table.

Idempotency / authorship posture
================================

* ``CREATE TABLE IF NOT EXISTS`` / ``COMMENT ON`` / ``CREATE INDEX IF NOT
  EXISTS``, all in one transaction (a plain ``CREATE INDEX``, never
  ``CONCURRENTLY``, which coord's migration classifier admits as a new-table
  claim); a symmetric ``downgrade()`` drops the index and then the table.
* **alembic is the SOLE author of the ``coord.*`` schema** (served policy
  ``production-and-cost`` ``alembic-sole-authorship``). This revision must be
  APPLIED in production before the coord PR that reads or writes the table
  deploys.
* ``coord_tenant`` / ``coord_tenant_preflight`` get their privileges from
  ``coordrls_01``'s ``ALTER DEFAULT PRIVILEGES``.
* Every SQL string is a static literal and carries no ``%``, no ``?`` and no
  ``:name`` bind parameter (the ``::`` casts are not parameters to
  SQLAlchemy's ``text()``).

Chaining
========

``down_revision = "coord_pr_holds_02_safety_loosening"`` — the single
alembic head of ``origin/main`` after the branch's main merge. It was
re-pointed from ``lifecycle_01_work_items_lifecycle_events``, which that merge
forked; afterwards ``scripts/ci/count_alembic_heads.py`` printed
``HEAD_COUNT=1``.

A re-point is three coupled edits, made together:

1. ``down_revision`` in this file;
2. the ``Revises:`` line at the end of this docstring;
3. ``_PARENT_REVISION_ID`` in
   ``backend/tests/test_agent_launch_01_agent_launch_dispatches_migration.py``.

Hand-authored; ``alembic revision --autogenerate`` was not run.

Revision ID: agent_launch_01_agent_launch_dispatches
Revises: controuted_01_gates_continuation_routed_mark
Create Date: 2026-11-30

"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "agent_launch_01_agent_launch_dispatches"
down_revision: str | None = "controuted_01_gates_continuation_routed_mark"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create the table, its comments and its partial index in ONE transaction."""
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.agent_launch_dispatches (
            agent_id          uuid         NOT NULL,
            tenant_id         uuid         NOT NULL,
            target_device_id  uuid         NOT NULL,
            spawn_kind        text         NOT NULL,
            dispatch_source   text         NOT NULL,
            -- the LaunchPayload with jwt / jwt_exp removed (plan D2)
            payload           jsonb        NOT NULL,
            -- NULL = stamped, publish not yet decided; coord sets it on authorization
            published_at      timestamptz,
            -- NULL = not yet
            consumed_at       timestamptz,
            refused_at        timestamptz,
            refused_reason    text,
            replay_count      integer      NOT NULL DEFAULT 0,
            CONSTRAINT agent_launch_dispatches_pkey PRIMARY KEY (agent_id),
            CONSTRAINT ck_agent_launch_dispatches_payload_tokenless
                CHECK (jsonb_typeof(payload) = 'object'
                       AND (payload -> 'jwt') IS NULL
                       AND (payload -> 'jwt_exp') IS NULL),
            CONSTRAINT ck_agent_launch_dispatches_spawn_kind_nonempty
                CHECK (length(spawn_kind) > 0),
            CONSTRAINT ck_agent_launch_dispatches_dispatch_source_nonempty
                CHECK (length(dispatch_source) > 0),
            CONSTRAINT ck_agent_launch_dispatches_refused_reason
                CHECK (refused_reason IS NULL OR refused_at IS NOT NULL),
            CONSTRAINT ck_agent_launch_dispatches_replay_count
                CHECK (replay_count >= 0),
            CONSTRAINT ck_agent_launch_dispatches_consumed_xor_refused
                CHECK (consumed_at IS NULL OR refused_at IS NULL)
        )
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.agent_launch_dispatches IS
            'One row per coord-dispatched agent launch (plan '
            '2026-11-30-an-escalate-review-dispatch-that-never-starts-leaves-an-'
            'author-finished-pr-unlanded). coord stamps it before publishing the '
            'launch and sets published_at when the publish is authorized; the runner '
            'replays unconsumed published rows and acks consumed_at; a '
            'refused publish or spawn-failed stamps refused_at. payload never '
            'carries the agent JWT; coord re-mints it at replay. alembic authors '
            'the DDL.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.agent_launch_dispatches.payload IS
            'LaunchPayload with jwt and jwt_exp removed. A CHECK refuses either '
            'key at the top level; the token is re-minted at replay, never stored.'
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_agent_launch_dispatches_pending
            ON coord.agent_launch_dispatches (target_device_id)
            WHERE consumed_at IS NULL AND refused_at IS NULL
              AND published_at IS NOT NULL
        """
    )


def downgrade() -> None:
    """Drop the index, then the table. The recorded launches do not return."""
    op.execute("DROP INDEX IF EXISTS coord.ix_agent_launch_dispatches_pending")
    op.execute("DROP TABLE IF EXISTS coord.agent_launch_dispatches")
