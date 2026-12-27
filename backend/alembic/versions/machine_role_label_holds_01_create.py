"""coord.machine_role_label_holds — the standing delabel record of a CI-closed dispatch role

Revision ID: machine_role_label_holds_01
Revises: front_of_queue_01
Create Date: 2026-12-12

Phase 4 (D7) of plan
``2026-10-02-fleet-machine-roles-workhorse-bench-ci-node``
(qontinui-dev-notes/plans). coord authors **zero** DDL
(``[policy: alembic-sole-authorship]``), so the table coord's standing
delabel writes lands here first and must be applied in production BEFORE the
coord PR that reads and writes it (qontinui-coord#5099) deploys. That PR is
held (``migration_order``) on gate ``f008b996`` — ``schema_object_exists
coord.machine_role_label_holds`` — which clears on this revision's apply.
``down_revision`` is this repo's single alembic head at authoring time
(measured off ``origin/main`` 2026-12-12); if another revision lands first,
re-point it at the new head (``alembic-graph-pr.yml`` serialises alembic PRs).
Do NOT author an ``alembic merge`` revision.

What the table records
======================

A machine whose dispatch role closes its ``ci`` lane must not be routed GitHub
jobs, so coord removes that machine's runner routing labels and keeps them off
— a STANDING delabel, unlike a maintenance window's, which ends. One row per
``(tenant_id, host, label, repo)`` coord took off (or is about to): the record
that says what to put back when the role reopens ``ci``, and what coord's
registrar-tick reconciler must keep off when something re-adds it.

* ``state`` — ``pending`` (write-ahead: recorded before the GitHub removal,
  deleted if the removal did not happen), ``held`` (off, and kept off),
  ``restore_failed`` (the role reopened ``ci`` and the restore failed; coord
  retries at ``next_restore_at``), ``restored`` (put back; kept as history).
  CHECKed to that vocabulary — coord refuses a read of any other value rather
  than treating it as settled.
* ``detail`` — coord's words for the last transition (free text, nullable).
* ``restore_attempts`` / ``next_restore_at`` — the restore retry's backoff.
* ``held_at`` — when the row was first written; ``updated_at`` — the last
  upsert (coord sets it to ``now()`` on every write).

Columns, types and the UNIQUE key are exactly the DDL qontinui-coord#5099
proposes in ``crates/coord/src/dispatch_role_labels.rs``'s module doc, and
match its reads (``restore_attempts`` decoded as ``i32``) and its upsert
``ON CONFLICT (tenant_id, host, label, repo)``, which needs that UNIQUE
constraint to exist. ``tenant_id`` carries no foreign key, like
``coord.machine_dispatch_roles``.

Locking. A new, empty table, invisible to every other session until this
transaction commits; the UNIQUE constraint's index is built on it in the same
statement. No existing table is touched.

Every op.execute argument below is a plain string LITERAL: coord's migration
classifier admits only a static op.execute argument, and the
``alembic-schema-arg-gate`` pre-commit hook parses the raw SQL to prove every
statement names its schema. The ``coord_tenant`` roles get their privileges
from ``coordrls_01``'s ``ALTER DEFAULT PRIVILEGES``.

Writes **no rows**. Hand-authored; ``alembic revision --autogenerate`` was not
run.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "machine_role_label_holds_01"
down_revision: str | Sequence[str] | None = "front_of_queue_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create coord.machine_role_label_holds and its comment. No rows."""
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.machine_role_label_holds (
            id               uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id        uuid         NOT NULL,
            host             text         NOT NULL,
            label            text         NOT NULL,
            repo             text         NOT NULL,
            state            text         NOT NULL
                CONSTRAINT ck_machine_role_label_holds_state
                CHECK (state IN ('pending', 'held', 'restore_failed', 'restored')),
            detail           text,
            restore_attempts integer      NOT NULL DEFAULT 0,
            next_restore_at  timestamptz,
            held_at          timestamptz  NOT NULL DEFAULT now(),
            updated_at       timestamptz  NOT NULL DEFAULT now(),
            CONSTRAINT uq_machine_role_label_holds_tenant_host_label_repo
                UNIQUE (tenant_id, host, label, repo)
        )
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.machine_role_label_holds IS
            'Standing delabel record of a dispatch role that closes the ci lane: '
            'one row per (tenant, host, label, repo) coord removed and keeps off, '
            'restored when the role reopens ci (plan '
            '2026-10-02-fleet-machine-roles-workhorse-bench-ci-node, Phase 4). '
            'Written by coord only; alembic authors the DDL.'
        """
    )


def downgrade() -> None:
    """Drop the table. Its rows do not return."""
    op.execute("DROP TABLE IF EXISTS coord.machine_role_label_holds")
