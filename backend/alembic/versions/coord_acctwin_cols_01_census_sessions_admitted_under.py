"""census_sessions on usage samples, and admitted_under on the launch ledger

Revision ID: coord_acctwin_cols_01
Revises: coord_hooks_04_drop_attempt_audits
Create Date: 2027-01-02

Phase 1 of plan
``2026-12-24-the-twin-cannot-say-when-an-account-window-will-refuse-work``,
**schema only**, first of two revisions. The writers are coord's usage ingest
(that plan's Phase 2) and its launch booking (Phase 4). Until they land nothing
reads or writes these columns. The second revision, ``coord_acctwin_01``, adds
the table ``coord.account_window_cycles``; the columns come first because the
plan's Phase 2 starts when that table exists and needs them too.

The two added columns
=====================
* ``coord.account_usage_samples.census_sessions``: how many sessions coord's
  census placed on the account when the sample arrived. NULL when the census
  was stale, unreadable or did not map, never zero.
* ``coord.launch_ledger.admitted_under``: the admission and placement answer
  coord recomputed when it booked the run. NULL when none was recorded.

Both are nullable with no default, and nothing is backfilled. Each CHECK is
declared inside its ``ADD COLUMN IF NOT EXISTS`` so the guard skips the column
and its constraint together, the ``launch_budget_02_session_window`` shape.

Posture
=======
Additive. The two ALTERs take ACCESS EXCLUSIVE and scan the existing rows once to
validate the CHECK, which every NULL passes; there is no rewrite. Each lock WAIT
is bounded by ``SET LOCAL lock_timeout = '3s'`` (``alembic/env.py`` resets it
after each revision); a wait that runs out aborts the migration and changes
nothing. A lock, once taken, is held until the transaction commits, so the
samples table stays locked while the second ALTER waits, and both tables stay
locked while any later revision in the same transaction runs.

alembic in qontinui-web is the sole author of ``coord.*`` (served policy
``production-and-cost`` ``alembic-sole-authorship``): this revision is applied
before any coord code that touches these columns deploys.

If a sibling lands first, re-point ``down_revision`` and the ``Revises:`` line
above together; the test reads the parent from this file.

Hand-written: ``alembic revision --autogenerate`` is banned in this repo.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "coord_acctwin_cols_01"
down_revision: str | Sequence[str] | None = "coord_hooks_04_drop_attempt_audits"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the two nullable columns."""
    # Bounds the wait for the two ALTERs' locks (docstring, "Posture").
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        ALTER TABLE coord.account_usage_samples
            ADD COLUMN IF NOT EXISTS census_sessions SMALLINT
                CONSTRAINT ck_account_usage_samples_census_sessions_nonneg
                CHECK (census_sessions >= 0)
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.account_usage_samples.census_sessions IS
            'Sessions coord''s session census placed on this account when the sample arrived, over every device of the tenant. NULL = UNKNOWN (a stale or unreadable census, a session whose account did not map, or a row older than the column), never zero.'
        """
    )
    op.execute(
        """
        ALTER TABLE coord.launch_ledger
            ADD COLUMN IF NOT EXISTS admitted_under JSONB
                CONSTRAINT ck_launch_ledger_admitted_under_object
                CHECK (jsonb_typeof(admitted_under) = 'object')
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.launch_ledger.admitted_under IS
            'The admission decision and placement comparison coord recomputed for the booked account when it booked this run, never an answer the launcher sent. NULL = none was recorded.'
        """
    )


def downgrade() -> None:
    """Drop both columns. No sample or ledger row is deleted.

    The recorded counts and answers do not return.
    """
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute("ALTER TABLE coord.launch_ledger DROP COLUMN IF EXISTS admitted_under")
    op.execute(
        "ALTER TABLE coord.account_usage_samples DROP COLUMN IF EXISTS census_sessions"
    )
