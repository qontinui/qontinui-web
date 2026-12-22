"""design_refs capture_job.claim_token

Revision ID: design_refs_jobs_02
Revises: design_refs_jobs_01
Create Date: 2026-12-22

``claimed_by_actor`` names the claiming DEVICE, so two workers on one device
were one claimant: after a lease lapsed and a second worker re-claimed the job,
the first could still write to it and complete it. ``claim_token`` is minted per
claim and returned to the claimer only; a non-operator write must send it.

Hand-authored (served policy ``production-and-cost``
``alembic-sole-authorship``). Product data in the ``design_refs`` schema; no
``coord.*`` relation is touched. The column is nullable with no default, so the
add is catalog-only. A job already ``running`` when this deploys has no token:
no worker can write to it, so it is re-claimed when its lease lapses, or an
operator completes it.

The ``ALTER TABLE`` needs a brief ACCESS EXCLUSIVE lock; ``lock_timeout`` makes
the migration fail rather than queue every later query behind it.
"""

from __future__ import annotations

from alembic import op

revision: str = "design_refs_jobs_02"
down_revision: str = "design_refs_jobs_01"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        "ALTER TABLE design_refs.capture_job ADD COLUMN IF NOT EXISTS claim_token uuid"
    )
    op.execute("RESET lock_timeout")


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute("ALTER TABLE design_refs.capture_job DROP COLUMN IF EXISTS claim_token")
    op.execute("RESET lock_timeout")
