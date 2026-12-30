"""agent.work_artifact_edges — a recorded edge can be corrected in place

Revision ID: plan_library_14_edge_correction
Revises: outcome_review_01_registrations
Create Date: 2026-12-27

The correct-forward half of Phase 5 of
``2026-09-20-a-recorded-delivery-scope-is-permanent-so-a-mis-declared-phase-is-uncorrectable``.
Retraction (``retracted_at``), its other half, is not here.

The gap
=======

A provenance edge recorded with the wrong relation, target or note had no verb
that fixed it: the runner forwards ``PUT /plan-library/links/{id}`` to
``PUT /plan-library/edges/{id}``, which this backend answered with 405.

What this revision does
=======================

Adds five nullable columns to ``agent.work_artifact_edges``:

* ``source``: ``'corrected'`` once a correction replaced the claim, else NULL;
* ``corrected_at`` / ``corrected_by`` / ``corrected_reason``: the LATEST one;
* ``corrected_replaced``: a JSON array of every claim a correction replaced,
  oldest first, so nothing is silently rewritten.

Every existing row reads as "exactly as first recorded" (all five NULL), which is
true of it, so there is no backfill. The CHECK is part of its own ADD COLUMN:
PostgreSQL scans the rows once to check it, all NULL, on a small table. No index
changes: the identity indexes ``plan_library_12_followup_identity_is_the_note``
split key on the claim's columns, and a correction updates those in place.

Downgrade
=========

Drops the five columns. The edges keep their corrected claims; what is lost is
the record that they were corrected, and what they said before.

Idempotency: every column uses ``IF NOT EXISTS`` / ``IF EXISTS``. One physical
line for ``down_revision``, unannotated: coord's migration tooling reads that form.
"""

from __future__ import annotations

from alembic import op

# revision identifiers, used by Alembic.
revision = "plan_library_14_edge_correction"
down_revision = "outcome_review_01_registrations"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Add the correction columns."""
    # ALTER TABLE takes ACCESS EXCLUSIVE. Waiting behind a long reader, it would
    # hold up every later query on the table, so give up after 5 s instead.
    # env.py resets lock_timeout after each revision.
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute(
        """
        ALTER TABLE agent.work_artifact_edges
            ADD COLUMN IF NOT EXISTS source TEXT
                CONSTRAINT ck_work_artifact_edges_source
                CHECK (source IS NULL OR source = 'corrected'),
            ADD COLUMN IF NOT EXISTS corrected_at TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS corrected_by TEXT,
            ADD COLUMN IF NOT EXISTS corrected_reason TEXT,
            ADD COLUMN IF NOT EXISTS corrected_replaced JSONB
        """
    )


def downgrade() -> None:
    """Drop the correction columns (and the CHECK with its column)."""
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute(
        """
        ALTER TABLE agent.work_artifact_edges
            DROP COLUMN IF EXISTS corrected_replaced,
            DROP COLUMN IF EXISTS corrected_reason,
            DROP COLUMN IF EXISTS corrected_by,
            DROP COLUMN IF EXISTS corrected_at,
            DROP COLUMN IF EXISTS source
        """
    )
