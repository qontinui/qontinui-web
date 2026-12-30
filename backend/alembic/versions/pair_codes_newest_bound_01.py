"""auth.pair_codes: index each device's newest bound code.

Plan ``2026-12-27-pair-codes-newest-bound-code-index``. Additive.

The registered-devices list polls the credential overview every 30 seconds, and
each poll reads every listed device's newest bound code
(``pair_code_crud.pending_for_devices``)::

    SELECT DISTINCT ON (bound_device_id) * FROM auth.pair_codes
     WHERE bound_device_id IN (...) ORDER BY bound_device_id, created_at DESC

``idx_pair_codes_bound_device_pending`` cannot serve it: that index leaves out
redeemed rows, and a redeemed newest code is how the read learns that nothing
is pending. Redeemed codes are never swept, so they only accumulate, and without
this index the poll scans all of them.

Plain ``CREATE INDEX``, not ``CONCURRENTLY``: pair codes are minted by hand, so
the build is short and blocks almost no writes, and a build that fails rolls
back whole instead of leaving an INVALID index behind.

Revision ID: pair_codes_newest_bound_01
Revises: uw_definition_columns_01
Create Date: 2026-12-30
"""

from collections.abc import Sequence

from alembic import op

revision: str = "pair_codes_newest_bound_01"
down_revision: str | Sequence[str] | None = "uw_definition_columns_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Give up rather than queue every pair-code write behind the build's lock.
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_pair_codes_bound_device_newest
            ON auth.pair_codes (bound_device_id, created_at DESC)
            WHERE bound_device_id IS NOT NULL
        """
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute("DROP INDEX IF EXISTS auth.idx_pair_codes_bound_device_newest")
