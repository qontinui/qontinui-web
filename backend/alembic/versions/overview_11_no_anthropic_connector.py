"""overview.vendors — the Anthropic cost-report connector is removed

Revision ID: overview_11_no_anthropic_connector
Revises: coord_ci_runs_head_sha_idx_02
Create Date: 2026-12-25

Plan ``2026-12-07-provider-reported-spend-collection-successor``, Phase 12:
``ck_overview_vendors_connector`` loses ``anthropic_cost_report``. A vendor that
held it keeps its row, its import runs and its reported charges, and has no
connector from here on. Its config is emptied: a vendor with no connector admits
none, and this connector read no config key. A credential linked under it lives in
the vault, not here, and stays removable through its credential route.

The vendor then reads like any other without a connector. With no Costs-ledger
money its figures are unknown. With some, a month that holds reported charges keeps
those in place of recurring ledger money, even if they stop partway, and other
months read the ledger. Its own alerts stop.

The DOWNGRADE admits the name again. It does not give the connector back to the
vendors that lost it: their import runs still name it (``cost_import_runs``), and
``updated_by`` does until the vendor is next edited.

Hand-authored (never ``alembic revision --autogenerate``). The CHECK is replaced
by adding the new one ``NOT VALID`` (a brief catalogue lock) and validating it in
its own transaction (``autocommit_block``), which leaves the table writable. The
statements before that wait at most five seconds for a lock, so a migration that
cannot get one fails cleanly, and can be run again, rather than stalling readers.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "overview_11_no_anthropic_connector"
down_revision: str | Sequence[str] | None = "coord_ci_runs_head_sha_idx_02"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_NAME = "ck_overview_vendors_connector"
_AFTER = (
    "'github_billing', 'aws_cost_explorer', 'vercel_billing', "
    "'cloudflare_billing', 'google_play_earnings', "
    "'google_workspace_seats', 'upstash_billing', 'namecheap_domains'"
)
_BEFORE = _AFTER + ", 'anthropic_cost_report'"


def _swap_check(values: str) -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute(f"ALTER TABLE overview.vendors DROP CONSTRAINT IF EXISTS {_NAME}")
    op.execute(
        f"ALTER TABLE overview.vendors ADD CONSTRAINT {_NAME} "
        f"CHECK (connector IS NULL OR connector IN ({values})) NOT VALID"
    )


def _validate_check() -> None:
    op.execute("SET LOCAL lock_timeout = DEFAULT")
    # In its own transaction: VALIDATE takes only SHARE UPDATE EXCLUSIVE, so
    # the table stays writable while existing rows are checked.
    with op.get_context().autocommit_block():
        op.execute(f"ALTER TABLE overview.vendors VALIDATE CONSTRAINT {_NAME}")


def upgrade() -> None:
    # The CHECK first: its lock keeps a server still running the old code from
    # adding a vendor with the removed name behind the UPDATE.
    _swap_check(_AFTER)
    op.execute(
        "UPDATE overview.vendors SET connector = NULL, "
        "connector_config = '{}'::jsonb, version = version + 1, "
        "updated_at = now(), "
        "updated_by = 'migration:overview_11_no_anthropic_connector' "
        "WHERE connector = 'anthropic_cost_report'"
    )
    _validate_check()


def downgrade() -> None:
    _swap_check(_BEFORE)
    _validate_check()
