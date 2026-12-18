"""Drop project.design_policies — the store had no reader outside its own editor.

Revision ID: design_policies_02_drop
Revises: coord_forecast_scored_idx_01
Create Date: 2026-11-21

Plan ``2026-11-19-design-surface-defects-and-stale-records-found-by-the-design-loop-study``
Phase 2. The design-policies store (``design_policies_01``) was read only by its
own editor on ``/admin/coord/policies``. Plan
``2026-11-19-design-surface-defects-and-stale-records-found-by-the-design-loop-study``
resolved to delete the store; the served prompt documents
(``policy/ux-priorities``, ``domain_spec/visual-system``) are the canonical
home for UX rules, and the seven seeded built-ins were never tenant content.

Production export 2026-11-21: no tenant-authored or edited rows — see coord
finding 218f2eee-39d9-42d9-9b09-56162e73925c.
That export is a dated reading, so ``upgrade`` re-checks at run time and refuses
the drop when any row is tenant-authored or was edited after seeding.

PRECONDITION: this revision must not be applied before the change that removed
the code reading the table (qontinui-web#2578, ``f69f6a6c9``) is SERVING.
``migrate.yml`` applies a revision on the push that lands it, before the image of
that push serves, so a migration must stay compatible with the image that is
live. Nothing in alembic enforces that order, so the PR carrying this revision
must be held until a deploy of ``f69f6a6c9`` or later is healthy.

A refusal below rolls back the migration transaction: nothing is dropped and
``alembic_version`` does not reach this revision (revisions an earlier
``autocommit_block`` in the same batch committed stay applied), and
``deploy-web.yml`` then refuses every non-rollback deploy until the batch
applies. That is deliberate: a tenant-authored row has no other home and must be
exported before the store goes.

The downgrade recreates the table exactly as ``design_policies_01`` created it
(empty; the built-ins were seeded lazily by the deleted CRUD layer).
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "design_policies_02_drop"
down_revision: str | None = "coord_forecast_scored_idx_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


# ``<>`` rather than ``>``: created_at is stamped by the database clock and the
# deleted model's onupdate stamped updated_at with the app server's clock, so an
# edit made on a lagging app clock can read as updated_at < created_at. Every
# production row read updated_at = created_at on 2026-11-21.
_AUTHORED_ROWS_SQL = """
SELECT count(*)
FROM project.design_policies
WHERE NOT is_built_in OR updated_at <> created_at
"""


def upgrade() -> None:
    bind = op.get_bind()
    # Bound every lock wait below, the count's included.
    op.execute("SET LOCAL lock_timeout = '3s'")
    # IF EXISTS and the to_regclass probe: a replay after `alembic stamp`
    # re-runs this revision on a database where it has already run, and the
    # table is then already gone.
    present = bind.execute(
        sa.text("SELECT to_regclass('project.design_policies')")
    ).scalar()
    if present is not None:
        # Take the lock the drop needs BEFORE counting, so no writer can commit
        # a row between the count and the drop: a plain SELECT holds only
        # ACCESS SHARE, and a concurrent insert would be dropped uncounted.
        op.execute("LOCK TABLE project.design_policies IN ACCESS EXCLUSIVE MODE")
        authored = bind.execute(sa.text(_AUTHORED_ROWS_SQL)).scalar()
        if authored:
            raise RuntimeError(
                "refusing to drop project.design_policies: "
                f"{authored} row(s) are tenant-authored or were edited after "
                "seeding. Export them first, then delete them or re-decide the drop."
            )
    op.execute("DROP TABLE IF EXISTS project.design_policies")
    op.execute("RESET lock_timeout")


def downgrade() -> None:
    op.execute("CREATE SCHEMA IF NOT EXISTS project")
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS project.design_policies (
            id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id    UUID NOT NULL,
            slug         VARCHAR(100) NOT NULL,
            name         VARCHAR(255) NOT NULL,
            principle    TEXT NOT NULL DEFAULT '',
            rationale    TEXT NOT NULL DEFAULT '',
            enforcement  TEXT NOT NULL DEFAULT '',
            category     VARCHAR(50) NOT NULL DEFAULT '',
            severity     VARCHAR(20) NOT NULL DEFAULT 'info',
            applies_to   VARCHAR(255) NOT NULL DEFAULT '',
            is_built_in  BOOLEAN NOT NULL DEFAULT false,
            sort_order   INTEGER NOT NULL DEFAULT 0,
            enabled      BOOLEAN NOT NULL DEFAULT true,
            created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
            created_by   VARCHAR(255),
            updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_by   VARCHAR(255),
            CONSTRAINT uq_design_policy_tenant_slug UNIQUE (tenant_id, slug)
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_project_design_policies_tenant_id
            ON project.design_policies (tenant_id)
        """
    )
