"""coord front-of-queue lever — tenant and repo dial columns

Revision ID: front_of_queue_01
Revises: overview_reports_01_create
Create Date: 2026-12-12

Phase 1 of plan
``2026-12-12-coord-lands-a-consolidation-batch-next-instead-of-at-the-back-of-the-queue``
(qontinui-dev-notes/plans). coord authors **zero** DDL
(``[policy: alembic-sole-authorship]``), so the dial columns the
front-of-queue door reads land here first and must be applied in production
BEFORE the coord code that reads them is deployed (that plan's Phase 3).
``down_revision`` is this repo's single alembic head at authoring time; if
another revision lands first, re-point it at the new head
(``alembic-graph-pr.yml`` serialises alembic PRs). Do NOT author an
``alembic merge`` revision.

What the lever is
=================

A consolidation PR's authoring session ASKS coord to put that PR at the front
of its repository's merge queue (``coord_request_front_of_queue`` / its HTTP
twin) with the closed reason ``consolidation_batch``. coord re-derives every
condition itself, stamps the proposal, and holds the repository's other
admissions (red-main fixes excepted) until the PR is cut. Nothing here lets an
agent merge.

Dials
=====

``front_of_queue TEXT`` on ``coord.tenant_merge_settings`` and
``coord.tenant_repo_profiles`` — nullable, no default; NULL = inherit the next
tier up. CHECK ``('on', 'off')``. coord folds it most-restrictive across the
fleet kill switch (``COORD_FRONT_OF_QUEUE``), EVERY owning tenant and the repo
profile, in the shape of expedite's ``read_dials`` / ``most_restrictive``
(plan D6). Operators set it through ``PatchTenantSettings`` and
``PatchRepoProfile``. A missing column or a failed read refuses
``disabled{dial_unreadable}`` in coord.

Locking. Both are metadata-only adds (nullable, no default) on live tables,
under ``SET LOCAL lock_timeout = '3s'`` so a queued ACCESS EXCLUSIVE lock fails
the deploy fast instead of stalling the train. A CHECK added with the column
scans the table; both tables are small (one row per tenant / per tenant-repo),
and every existing row reads NULL, which the CHECK admits.

Writes **no rows**.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "front_of_queue_01"
down_revision: str | Sequence[str] | None = "overview_reports_01_create"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


# Every op.execute argument below is a plain string LITERAL, never an f-string or
# a loop over table names: coord's migration classifier admits only a static
# op.execute argument, and the `alembic-schema-arg-gate` pre-commit hook parses
# the raw SQL to prove every statement names its schema.


def upgrade() -> None:
    """Add the nullable front_of_queue dial to the tenant and repo tiers. No rows."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        ALTER TABLE coord.tenant_merge_settings
            ADD COLUMN IF NOT EXISTS front_of_queue TEXT NULL
                CONSTRAINT ck_tenant_merge_settings_front_of_queue
                CHECK (front_of_queue IS NULL
                       OR front_of_queue IN ('on', 'off'))
        """
    )
    op.execute(
        """
        ALTER TABLE coord.tenant_repo_profiles
            ADD COLUMN IF NOT EXISTS front_of_queue TEXT NULL
                CONSTRAINT ck_tenant_repo_profiles_front_of_queue
                CHECK (front_of_queue IS NULL
                       OR front_of_queue IN ('on', 'off'))
        """
    )
    # SET LOCAL is transaction-scoped and env.py wraps the whole run in one
    # transaction, so put it back or it leaks into every later revision.
    op.execute("SET LOCAL lock_timeout = DEFAULT")


def downgrade() -> None:
    """Drop what upgrade() added, in reverse order. Idempotent."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        ALTER TABLE coord.tenant_repo_profiles
            DROP CONSTRAINT IF EXISTS ck_tenant_repo_profiles_front_of_queue,
            DROP COLUMN IF EXISTS front_of_queue
        """
    )
    op.execute(
        """
        ALTER TABLE coord.tenant_merge_settings
            DROP CONSTRAINT IF EXISTS ck_tenant_merge_settings_front_of_queue,
            DROP COLUMN IF EXISTS front_of_queue
        """
    )
    op.execute("SET LOCAL lock_timeout = DEFAULT")
