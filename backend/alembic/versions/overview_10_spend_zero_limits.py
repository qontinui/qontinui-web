"""overview.spend_rules — a spend limit of zero

Revision ID: overview_10_spend_zero_limits
Revises: push_devices_client_build_01
Create Date: 2026-12-25

Plan ``2026-12-07-provider-reported-spend-collection-successor``, Phase 5:
``ck_overview_spend_rules_ceiling`` and ``ck_overview_spend_rules_daily_abs``
admit ``0``. A zero limit means "anything spent is over it"; ``NULL`` still means
there is no limit.

The DOWNGRADE refuses while any rule holds a zero limit. The narrower CHECK
cannot stand beside one, and there is no honest value to write in its place:
``NULL`` would drop a limit somebody set, and any positive number would invent
one. Change or delete the rule, then downgrade.

Hand-authored (never ``alembic revision --autogenerate``). Each CHECK is replaced
by adding the new one ``NOT VALID`` (a brief catalogue lock) and validating it in
its own transaction (``autocommit_block``), which leaves the table writable. Each
``ACCESS EXCLUSIVE`` statement waits at most :data:`_LOCK_TIMEOUT`, so a deploy
that cannot get its lock fails and is retried rather than stalling readers.
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "overview_10_spend_zero_limits"
down_revision: str | Sequence[str] | None = "push_devices_client_build_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_LOCK_TIMEOUT = "SET LOCAL lock_timeout = '5s'"
_LOCK_TIMEOUT_DEFAULT = "SET LOCAL lock_timeout = DEFAULT"


_COLUMNS = {
    "ck_overview_spend_rules_ceiling": "monthly_ceiling_micros",
    "ck_overview_spend_rules_daily_abs": "daily_abs_micros",
}


def _limit_checks(operator: str) -> None:
    op.execute(_LOCK_TIMEOUT)
    for name, column in _COLUMNS.items():
        op.execute(f"ALTER TABLE overview.spend_rules DROP CONSTRAINT IF EXISTS {name}")
        op.execute(
            f"ALTER TABLE overview.spend_rules ADD CONSTRAINT {name} "
            f"CHECK ({column} IS NULL OR {column} {operator} 0) NOT VALID"
        )
    op.execute(_LOCK_TIMEOUT_DEFAULT)
    # In its own transaction: VALIDATE takes only SHARE UPDATE EXCLUSIVE, so
    # the table stays writable while existing rows are checked.
    with op.get_context().autocommit_block():
        for name in _COLUMNS:
            op.execute(f"ALTER TABLE overview.spend_rules VALIDATE CONSTRAINT {name}")


def upgrade() -> None:
    _limit_checks(">=")


def downgrade() -> None:
    # Locked before the count, so no zero limit is written after it.
    op.execute(_LOCK_TIMEOUT)
    op.execute("LOCK TABLE overview.spend_rules IN SHARE ROW EXCLUSIVE MODE")
    held = (
        op.get_bind()
        .execute(
            sa.text(
                "SELECT count(*) FROM overview.spend_rules "
                "WHERE monthly_ceiling_micros = 0 OR daily_abs_micros = 0"
            )
        )
        .scalar_one()
    )
    if held:
        raise RuntimeError(
            f"{held} spend rule(s) hold a zero limit, which the schema before "
            "overview_10_spend_zero_limits cannot store. Change or delete them, "
            "then downgrade."
        )
    _limit_checks(">")
