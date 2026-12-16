"""overview.* — spend connectors: namecheap_domains, import-run notices and
facts

Revision ID: overview_09_spend_connectors
Revises: coord_session_liveness_01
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

* ``overview.vendors.connector_config`` loses the keys no connector reads
  any more. The allow-list (``ConnectorSpec.config_keys``) narrowed to what
  each connector's fetch or normaliser actually reads, and the store
  re-validates a vendor's WHOLE config on every edit — so a vendor still
  holding a key ``overview_08`` admitted (an AWS ``role_arn``, a Vercel
  ``team_slug``…) would be refused on every edit, even one that never touches
  its config. The data step keeps exactly the keys :data:`_KEEP` names per
  connector (frozen here, not read from the registry, so this revision means
  the same thing whenever it runs), bumps the row's ``version`` and stamps
  ``updated_at`` / ``updated_by``. A config that is not a JSON object is left
  alone rather than aborting the upgrade (the store refuses one anyway). No
  change_log row is written: the strip removes values nothing read, and the
  version and stamp mark the edit. Nothing
  read the dropped keys, so nothing that worked stops working. The
  DOWNGRADE does not restore them: the values are gone, and every one is
  optional under ``overview_08``'s wider allow-list. The downgrade also
  clears the connector of every ``namecheap_domains`` vendor (the row stays):
  the narrower CHECK cannot validate while one holds it, and a re-upgrade does
  not restore it, so such a vendor must be re-linked by hand.

Unlike #1652, nothing is added to ``overview.recurring_costs``: that table is
the Costs ledger's (``overview_05_cost_ledger``), the money the operator
entered, and no connector writes it.

Hand-authored (never ``alembic revision --autogenerate``). Besides the data
step above, additive: two
constant-default columns (metadata-only in PG 11+), and a CHECK widened by
adding the new constraint ``NOT VALID`` (a brief catalogue lock) and then
validating it in a SEPARATE autocommit transaction (``autocommit_block``),
which scans under SHARE UPDATE EXCLUSIVE and leaves the table writable. Every
existing row already satisfies the narrower one. Each ``ACCESS EXCLUSIVE``
statement waits at most :data:`_LOCK_TIMEOUT` for its lock (house style,
``alembic/env.py``): a QUEUED request would block every reader behind it, so a
deploy that cannot get the lock fails and is retried rather than stalling the
tables' readers.
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "overview_09_spend_connectors"
down_revision: str | Sequence[str] | None = "coord_session_liveness_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_BEFORE = (
    "'github_billing', 'aws_cost_explorer', 'vercel_billing', "
    "'cloudflare_billing', 'anthropic_cost_report', 'google_play_earnings', "
    "'google_workspace_seats', 'upstash_billing'"
)
_AFTER = _BEFORE + ", 'namecheap_domains'"

#: connector -> the connector_config keys it reads at this revision.
_KEEP: dict[str, tuple[str, ...]] = {
    "github_billing": ("org",),
    "aws_cost_explorer": ("account_id",),
    "vercel_billing": ("team_id",),
    "cloudflare_billing": ("account_id",),
    "anthropic_cost_report": (),
    "google_play_earnings": ("developer_id",),
    "google_workspace_seats": (),
    "upstash_billing": (),
    "namecheap_domains": (),
}

_STRIP = sa.text(
    """
    UPDATE overview.vendors v
       SET connector_config = COALESCE(
               (SELECT jsonb_object_agg(e.key, e.value)
                  FROM jsonb_each(v.connector_config) AS e
                 WHERE e.key = ANY(CAST(:keep AS text[]))),
               '{}'::jsonb),
           version = v.version + 1,
           updated_at = now(),
           updated_by = 'migration:overview_09_spend_connectors'
     WHERE v.connector = :connector
       -- CASE, not AND: SQL does not fix AND's evaluation order, and
       -- jsonb_object_keys raises on a non-object.
       AND CASE WHEN jsonb_typeof(v.connector_config) = 'object'
                THEN EXISTS (SELECT 1
                               FROM jsonb_object_keys(v.connector_config) AS k(key)
                              WHERE k.key <> ALL(CAST(:keep AS text[])))
                ELSE false
           END
    """
)


def _strip_unread_config_keys() -> None:
    bind = op.get_bind()
    for connector, keep in _KEEP.items():
        bind.execute(_STRIP, {"connector": connector, "keep": list(keep)})


#: How long one of this revision's ``ACCESS EXCLUSIVE`` statements may wait
#: for its lock. Restored to the default after each group, so the data step
#: (row locks only) is never bounded by it.
_LOCK_TIMEOUT = "SET LOCAL lock_timeout = '5s'"
_LOCK_TIMEOUT_DEFAULT = "SET LOCAL lock_timeout = DEFAULT"


def _connector_check(values: str) -> None:
    op.execute(_LOCK_TIMEOUT)
    op.execute(
        "ALTER TABLE overview.vendors "
        "DROP CONSTRAINT IF EXISTS ck_overview_vendors_connector"
    )
    op.execute(
        "ALTER TABLE overview.vendors ADD CONSTRAINT ck_overview_vendors_connector "
        f"CHECK (connector IS NULL OR connector IN ({values})) NOT VALID"
    )
    op.execute(_LOCK_TIMEOUT_DEFAULT)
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
    _strip_unread_config_keys()
    op.execute(_LOCK_TIMEOUT)
    op.execute(
        "ALTER TABLE overview.cost_import_runs "
        "ADD COLUMN IF NOT EXISTS notices jsonb NOT NULL DEFAULT '[]'::jsonb"
    )
    op.execute(
        "ALTER TABLE overview.cost_import_runs "
        "ADD COLUMN IF NOT EXISTS facts jsonb NOT NULL DEFAULT '{}'::jsonb"
    )
    op.execute(_LOCK_TIMEOUT_DEFAULT)


def downgrade() -> None:
    op.execute(_LOCK_TIMEOUT)
    op.execute("ALTER TABLE overview.cost_import_runs DROP COLUMN IF EXISTS facts")
    op.execute("ALTER TABLE overview.cost_import_runs DROP COLUMN IF EXISTS notices")
    op.execute(_LOCK_TIMEOUT_DEFAULT)
    op.execute(
        "UPDATE overview.vendors SET connector = NULL "
        "WHERE connector = 'namecheap_domains'"
    )
    _connector_check(_BEFORE)
