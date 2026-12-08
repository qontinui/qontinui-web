"""overview.* — spend connectors: namecheap_domains, import-run notices and
facts

Revision ID: overview_09_spend_connectors
Revises: overview_08_spend_collection
Create Date: 2026-12-08

Phases 7–9 of ``2026-10-03-provider-reported-spend-collection-alerts-and-mobile``,
re-implemented onto main (qontinui-web#1652 by route-around adoption):

* ``overview.vendors.connector`` admits ``namecheap_domains`` (the domain
  renewal-date connector; it produces no money).
* ``overview.cost_import_runs.notices jsonb`` — the warnings a provider's answer
  raised (a changed Workspace seat count, a domain that will not auto-renew),
  shown on the vendor's Sources card. Never a credential.
* ``overview.cost_import_runs.facts jsonb`` — what a provider stated that is
  not money (a seat count; each domain's expiry and AutoRenew flag). The
  renewals read takes a domain's ``auto_renew`` from here. Never a credential.

Unlike #1652, nothing is added to ``overview.recurring_costs``: that table is
the Costs ledger's (``overview_05_cost_ledger``), the money the operator
entered, and no connector writes it.

Hand-authored (never ``alembic revision --autogenerate``). Additive: two
constant-default columns (metadata-only in PG 11+), and a CHECK widened by
adding the new constraint ``NOT VALID`` (a brief catalogue lock) and then
validating it in a SEPARATE autocommit transaction (``autocommit_block``),
which scans under SHARE UPDATE EXCLUSIVE and leaves the table writable. Every
existing row already satisfies the narrower one.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "overview_09_spend_connectors"
down_revision: str | Sequence[str] | None = "overview_08_spend_collection"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_BEFORE = (
    "'github_billing', 'aws_cost_explorer', 'vercel_billing', "
    "'cloudflare_billing', 'anthropic_cost_report', 'google_play_earnings', "
    "'google_workspace_seats', 'upstash_billing'"
)
_AFTER = _BEFORE + ", 'namecheap_domains'"


def _connector_check(values: str) -> None:
    op.execute(
        "ALTER TABLE overview.vendors "
        "DROP CONSTRAINT IF EXISTS ck_overview_vendors_connector"
    )
    op.execute(
        "ALTER TABLE overview.vendors ADD CONSTRAINT ck_overview_vendors_connector "
        f"CHECK (connector IS NULL OR connector IN ({values})) NOT VALID"
    )
    # VALIDATE in its OWN transaction: it takes only SHARE UPDATE EXCLUSIVE,
    # so the table stays writable while existing rows are checked; the
    # ACCESS EXCLUSIVE lock of the ADD ... NOT VALID above is held only for
    # that catalogue change.
    with op.get_context().autocommit_block():
        op.execute(
            "ALTER TABLE overview.vendors "
            "VALIDATE CONSTRAINT ck_overview_vendors_connector"
        )


def upgrade() -> None:
    _connector_check(_AFTER)
    op.execute(
        "ALTER TABLE overview.cost_import_runs "
        "ADD COLUMN IF NOT EXISTS notices jsonb NOT NULL DEFAULT '[]'::jsonb"
    )
    op.execute(
        "ALTER TABLE overview.cost_import_runs "
        "ADD COLUMN IF NOT EXISTS facts jsonb NOT NULL DEFAULT '{}'::jsonb"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE overview.cost_import_runs DROP COLUMN IF EXISTS facts")
    op.execute("ALTER TABLE overview.cost_import_runs DROP COLUMN IF EXISTS notices")
    op.execute(
        "UPDATE overview.vendors SET connector = NULL "
        "WHERE connector = 'namecheap_domains'"
    )
    _connector_check(_BEFORE)
