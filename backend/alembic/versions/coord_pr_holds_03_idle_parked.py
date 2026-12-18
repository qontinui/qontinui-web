"""coord.pr_holds — admit the hold kind ``idle_parked``

Revision ID: coord_pr_holds_03_idle_parked
Revises: plan_library_12_followup_identity_is_the_note
Create Date: 2026-12-03

Phase 1 of plan
``2026-12-02-idle-abandoned-prs-convert-to-draft-so-repo-intake-counts-live-work``
(the DDL half; the coord migrator-pin bump and the coord feature PR follow it).

## Why

coord's repo-intake cap divides a repo's open non-draft PRs by its land rate.
PRs whose author session is closed, that have sat idle and red or conflicting
for weeks and that nothing gates or claims still count as live work. That
inflates the numerator and holds new work behind PRs no one will finish.
qontinui-coord is private on GitHub Free, so a GitHub draft does not exist
there. coord parks such a PR with its own hold instead, and the hold kind
``idle_parked`` marks a park placed by coord's idle-PR worker. The intake then
counts parked PRs in a separate bucket, not as open non-draft PRs. Coord
authors zero ``coord.*`` DDL
(``[policy: production-and-cost/alembic-sole-authorship]``), so the CHECK
widens here, and this revision must be applied BEFORE coord writes the new
kind. Hand-authored; ``alembic revision --autogenerate`` was not run.

## What changes

``pr_holds_kind_check`` holds six kinds since ``coord_pr_holds_02``.
``upgrade()`` drops it and recreates it with a seventh kind,
``idle_parked``, and refreshes the ``kind`` column comment. No row is touched
and no column is dropped.

## Downgrade

``downgrade()`` REFUSES while any ``idle_parked`` row exists, live or
released, rather than deleting or relabelling it. Relabelling would change who
may release the hold, because an ``idle_parked`` hold is releasable by any
principal of the tenant and by coord when the head moves. Deleting would erase
the record of the park. An operator decides each row before downgrading. With
no such row, it restores the six-kind CHECK and the previous column comment.
The guard is a ``DO`` block, so it works in both online and ``--sql`` modes.

## Merge-train classifier disposition

Reject: the revision runs ``DROP CONSTRAINT`` inside ``ALTER TABLE`` and a
validating ``ADD CONSTRAINT``. Widening a CHECK needs the drop, so an
escalation park is expected and intended (as for ``coord_pr_holds_02``). The
``ADD`` stays validating on purpose: in the downgrade, it turns a row inserted
after the guard's count into an error instead of a row the narrowed CHECK
forbids. Each ALTER is bounded by ``SET LOCAL lock_timeout`` because the merge
train reads this table.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "coord_pr_holds_03_idle_parked"
down_revision: str | Sequence[str] | None = (
    "plan_library_12_followup_identity_is_the_note"
)
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Widen pr_holds_kind_check to admit idle_parked."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        "ALTER TABLE coord.pr_holds DROP CONSTRAINT IF EXISTS pr_holds_kind_check"
    )
    op.execute(
        "ALTER TABLE coord.pr_holds ADD CONSTRAINT pr_holds_kind_check "
        "CHECK (kind IN ('manual', 'security_tier', 'migration_order', 'create', "
        "'coord_proposal', 'safety_loosening', 'idle_parked'))"
    )
    op.execute("SET LOCAL lock_timeout = DEFAULT")
    op.execute(
        """
        COMMENT ON COLUMN coord.pr_holds.kind IS
            'manual, security_tier, migration_order, create, coord_proposal, safety_loosening or idle_parked. One live hold per (tenant_id, repo, head_branch, kind). safety_loosening marks a hold placed under served coordination P-22 on a peer PR whose landing would loosen a served safety condition. idle_parked marks coord parking an idle, abandoned PR so the repo-intake cap stops counting it as live work; any principal of the tenant may release it, and coord releases it when the head moves.'
        """
    )


def downgrade() -> None:
    """Refuse while idle_parked rows exist; else restore the six kinds."""
    op.execute(
        """
        DO $$
        DECLARE
            n bigint;
        BEGIN
            SELECT count(*) INTO n
              FROM coord.pr_holds
             WHERE kind = 'idle_parked';
            IF n > 0 THEN
                RAISE EXCEPTION
                    'cannot downgrade coord_pr_holds_03_idle_parked: % coord.pr_holds row(s) carry kind idle_parked; release and reclassify or delete them by hand first', n;
            END IF;
        END
        $$
        """
    )
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        "ALTER TABLE coord.pr_holds DROP CONSTRAINT IF EXISTS pr_holds_kind_check"
    )
    op.execute(
        "ALTER TABLE coord.pr_holds ADD CONSTRAINT pr_holds_kind_check "
        "CHECK (kind IN ('manual', 'security_tier', 'migration_order', 'create', "
        "'coord_proposal', 'safety_loosening'))"
    )
    op.execute("SET LOCAL lock_timeout = DEFAULT")
    op.execute(
        """
        COMMENT ON COLUMN coord.pr_holds.kind IS
            'manual, security_tier, migration_order, create, coord_proposal or safety_loosening. One live hold per (tenant_id, repo, head_branch, kind). safety_loosening marks a hold placed under served coordination P-22 on a peer PR whose landing would loosen a served safety condition.'
        """
    )
