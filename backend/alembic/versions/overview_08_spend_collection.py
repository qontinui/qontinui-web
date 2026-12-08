"""overview.* — provider-reported spend: vendors, spend line items, import
runs, spend rules, alerts and their push deliveries, import tokens, alert
preferences

Revision ID: overview_08_spend_collection
Revises: verified_adv_01_coord_verified_advances
Create Date: 2026-12-08

Phases 1 and 3 of ``2026-10-03-provider-reported-spend-collection-alerts-and-mobile``,
re-implemented onto main (qontinui-web#1649 by route-around adoption).

Every amount stored here is the provider's own statement — never an estimate.
Money is integer micros beside a ``currency``; an amount a provider does not
report is NULL, never 0.

``overview.vendors``                who the project pays; carries no money.
``overview.cost_import_runs``       one import attempt; the freshness signal.
``overview.spend_line_items``       provider line items, unique per
                                    ``(tenant_id, vendor_id, source_ref)`` so
                                    every import is an idempotent upsert.
``overview.spend_rules``            alert thresholds, one per vendor or org-wide.
``overview.spend_push_deliveries``  one Expo send and its tickets/receipts.
``overview.spend_alerts``           one row per rule crossing; push and coord
                                    delivery tracked on the row.
``overview.import_tokens``          hashed, revocable bearers for the ingest door.
``overview.spend_alert_preferences`` a recipient's own mute switch.

Money the operator ENTERS — a purchase, a subscription, a usage bill — is not
stored here. It is the Costs ledger's (``overview_05_cost_ledger``:
``overview.cost_entries`` and ``overview.recurring_costs``), which the spend
read reads beside the provider's line items. The provider's line items get a
table of their own, ``spend_line_items``, rather than sharing a name with the
ledger's ``cost_entries``: a guarded ``CREATE TABLE IF NOT EXISTS`` of a name
that already exists is a silent no-op.

Hand-authored (never ``alembic revision --autogenerate``).

Provably additive for coord's migration classifier, like
``overview_03_documents_and_wiki``: guarded ``CREATE TABLE IF NOT EXISTS``
with inline constraints (a new table holds no rows), and every index
``CONCURRENTLY IF NOT EXISTS`` inside ``autocommit_block``.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "overview_08_spend_collection"
down_revision: str | Sequence[str] | None = "verified_adv_01_coord_verified_advances"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_AUDIT = """
            created_by text,
            updated_by text,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now()"""


def upgrade() -> None:
    op.execute(
        f"""
        CREATE TABLE IF NOT EXISTS overview.vendors (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id uuid NOT NULL,
            name text NOT NULL,
            category text NOT NULL,
            preset_key text,
            connector text,
            connector_config jsonb NOT NULL DEFAULT '{{}}'::jsonb,
            version integer NOT NULL DEFAULT 1,{_AUDIT},
            CONSTRAINT ck_overview_vendors_category CHECK (category IN
                ('ai', 'cloud', 'source_hosting', 'saas', 'labour', 'other')),
            CONSTRAINT ck_overview_vendors_connector CHECK (connector IS NULL OR
                connector IN ('github_billing', 'aws_cost_explorer',
                'vercel_billing', 'cloudflare_billing', 'anthropic_cost_report',
                'google_play_earnings', 'google_workspace_seats',
                'upstash_billing'))
        )
        """
    )
    op.execute(
        f"""
        CREATE TABLE IF NOT EXISTS overview.cost_import_runs (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id uuid NOT NULL,
            vendor_id uuid NOT NULL
                REFERENCES overview.vendors (id) ON DELETE CASCADE,
            connector text NOT NULL,
            source text,
            transport text NOT NULL,
            granularity text NOT NULL,
            provider_endpoint text,
            status text NOT NULL,
            started_at timestamptz NOT NULL,
            finished_at timestamptz,
            period_start date,
            period_end date,
            rows_upserted integer NOT NULL DEFAULT 0,
            items_seen integer NOT NULL DEFAULT 0,
            reconcile_delta_micros bigint,
            error text,{_AUDIT},
            CONSTRAINT ck_overview_cost_import_runs_status
                CHECK (status IN ('ok', 'failed', 'partial')),
            CONSTRAINT ck_overview_cost_import_runs_transport
                CHECK (transport IN ('push', 'pull')),
            CONSTRAINT ck_overview_cost_import_runs_granularity
                CHECK (granularity IN ('day', 'range', 'month'))
        )
        """
    )
    op.execute(
        f"""
        CREATE TABLE IF NOT EXISTS overview.spend_line_items (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id uuid NOT NULL,
            vendor_id uuid NOT NULL
                REFERENCES overview.vendors (id) ON DELETE CASCADE,
            category text,
            description text NOT NULL DEFAULT '',
            amount_micros bigint NOT NULL,
            currency char(3) NOT NULL,
            fx_rate_to_base numeric(18, 8),
            period_start date NOT NULL,
            period_end date NOT NULL,
            phase_id uuid REFERENCES overview.phases (id) ON DELETE SET NULL,
            source text NOT NULL,
            source_ref text,
            gross_micros bigint,
            discount_micros bigint,
            quantity numeric,
            unit text,
            scope_label text,
            sku text,
            product text,
            import_run_id uuid
                REFERENCES overview.cost_import_runs (id) ON DELETE SET NULL,{_AUDIT},
            CONSTRAINT ck_overview_spend_line_items_source
                CHECK (source IN ('connector')),
            CONSTRAINT ck_overview_spend_line_items_period
                CHECK (period_end >= period_start),
            CONSTRAINT uq_overview_spend_line_items_source_ref
                UNIQUE (tenant_id, vendor_id, source_ref)
        )
        """
    )
    op.execute(
        f"""
        CREATE TABLE IF NOT EXISTS overview.spend_rules (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id uuid NOT NULL,
            vendor_id uuid REFERENCES overview.vendors (id) ON DELETE CASCADE,
            currency char(3) NOT NULL DEFAULT 'USD',
            monthly_ceiling_micros bigint,
            daily_abs_micros bigint,
            spike_multiplier numeric(6, 2),
            median_window_days integer,
            mtd_thresholds_pct integer[],
            product_filter text[],
            note text,
            version integer NOT NULL DEFAULT 1,{_AUDIT},
            CONSTRAINT ck_overview_spend_rules_ceiling CHECK
                (monthly_ceiling_micros IS NULL OR monthly_ceiling_micros > 0),
            CONSTRAINT ck_overview_spend_rules_daily_abs CHECK
                (daily_abs_micros IS NULL OR daily_abs_micros > 0),
            CONSTRAINT ck_overview_spend_rules_spike_multiplier CHECK
                (spike_multiplier IS NULL OR spike_multiplier > 1),
            CONSTRAINT ck_overview_spend_rules_window CHECK
                (median_window_days IS NULL OR
                 (median_window_days >= 7 AND median_window_days <= 90))
        )
        """
    )
    op.execute(
        f"""
        CREATE TABLE IF NOT EXISTS overview.spend_push_deliveries (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id uuid NOT NULL,
            kind text NOT NULL,
            digest_day date,
            collapse_id text NOT NULL,
            title text NOT NULL,
            body text NOT NULL,
            status text NOT NULL,
            tickets jsonb NOT NULL DEFAULT '[]'::jsonb,
            detail text,
            sent_at timestamptz NOT NULL,
            receipts_checked_at timestamptz,{_AUDIT},
            CONSTRAINT ck_overview_spend_push_kind
                CHECK (kind IN ('single', 'digest')),
            CONSTRAINT ck_overview_spend_push_status
                CHECK (status IN ('accepted', 'delivered', 'failed'))
        )
        """
    )
    op.execute(
        f"""
        CREATE TABLE IF NOT EXISTS overview.spend_alerts (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id uuid NOT NULL,
            vendor_id uuid REFERENCES overview.vendors (id) ON DELETE CASCADE,
            vendor_key text NOT NULL,
            rule text NOT NULL,
            scope_key text NOT NULL,
            period_key text NOT NULL,
            threshold_key integer NOT NULL DEFAULT 0,
            observed_micros bigint,
            threshold_micros bigint,
            currency char(3) NOT NULL DEFAULT 'USD',
            detail jsonb NOT NULL DEFAULT '{{}}'::jsonb,
            fired_at timestamptz NOT NULL,
            push_status text NOT NULL DEFAULT 'pending',
            push_detail text,
            push_attempts integer NOT NULL DEFAULT 0,
            push_delivery_id uuid REFERENCES overview.spend_push_deliveries (id)
                ON DELETE SET NULL,
            coord_status text NOT NULL DEFAULT 'pending',
            coord_detail text,
            resolved_at timestamptz,{_AUDIT},
            CONSTRAINT ck_overview_spend_alerts_rule CHECK
                (rule IN ('mtd_threshold', 'daily_abs', 'spike', 'stale')),
            CONSTRAINT ck_overview_spend_alerts_push_status CHECK (push_status IN
                ('pending', 'accepted', 'delivered', 'failed',
                 'unknown_recipients', 'muted')),
            CONSTRAINT ck_overview_spend_alerts_coord_status CHECK (coord_status IN
                ('pending', 'sent', 'failed', 'unsupported', 'disabled')),
            CONSTRAINT uq_overview_spend_alerts_crossing UNIQUE
                (tenant_id, rule, vendor_key, scope_key, period_key, threshold_key)
        )
        """
    )
    op.execute(
        f"""
        CREATE TABLE IF NOT EXISTS overview.import_tokens (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id uuid NOT NULL,
            vendor_id uuid REFERENCES overview.vendors (id) ON DELETE CASCADE,
            name text NOT NULL,
            token_hash text NOT NULL,
            last_used_at timestamptz,
            revoked_at timestamptz,{_AUDIT},
            CONSTRAINT uq_overview_import_tokens_hash UNIQUE (token_hash)
        )
        """
    )
    op.execute(
        f"""
        CREATE TABLE IF NOT EXISTS overview.spend_alert_preferences (
            tenant_id uuid NOT NULL,
            user_id uuid NOT NULL,
            muted boolean NOT NULL DEFAULT false,{_AUDIT},
            CONSTRAINT pk_overview_spend_alert_preferences
                PRIMARY KEY (tenant_id, user_id)
        )
        """
    )
    with op.get_context().autocommit_block():
        # A vendor's name is unique per tenant IGNORING case and outer
        # whitespace — the same normalisation Costs-ledger attribution matches
        # on (app.spend.ledger.vendor_index), so "GitHub" and "github " can
        # never both exist and split one vendor's money.
        op.execute(
            "CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "
            "uq_overview_vendors_name "
            "ON overview.vendors (tenant_id, lower(btrim(name)))"
        )
        op.execute(
            "CREATE INDEX CONCURRENTLY IF NOT EXISTS "
            "ix_overview_cost_import_runs_vendor "
            "ON overview.cost_import_runs (tenant_id, vendor_id, finished_at)"
        )
        op.execute(
            "CREATE INDEX CONCURRENTLY IF NOT EXISTS "
            "ix_overview_spend_line_items_vendor_period "
            "ON overview.spend_line_items (tenant_id, vendor_id, period_start)"
        )
        op.execute(
            "CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "
            "uq_overview_spend_rules_vendor ON overview.spend_rules "
            "(tenant_id, COALESCE(vendor_id, "
            "'00000000-0000-0000-0000-000000000000'::uuid))"
        )
        op.execute(
            "CREATE INDEX CONCURRENTLY IF NOT EXISTS "
            "ix_overview_spend_push_deliveries_tenant "
            "ON overview.spend_push_deliveries (tenant_id, kind, digest_day)"
        )
        op.execute(
            "CREATE INDEX CONCURRENTLY IF NOT EXISTS "
            "ix_overview_spend_alerts_tenant_fired "
            "ON overview.spend_alerts (tenant_id, fired_at)"
        )
        op.execute(
            "CREATE INDEX CONCURRENTLY IF NOT EXISTS "
            "ix_overview_import_tokens_tenant "
            "ON overview.import_tokens (tenant_id)"
        )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS overview.spend_alert_preferences")
    op.execute("DROP TABLE IF EXISTS overview.import_tokens")
    op.execute("DROP TABLE IF EXISTS overview.spend_alerts")
    op.execute("DROP TABLE IF EXISTS overview.spend_push_deliveries")
    op.execute("DROP TABLE IF EXISTS overview.spend_rules")
    op.execute("DROP TABLE IF EXISTS overview.spend_line_items")
    op.execute("DROP TABLE IF EXISTS overview.cost_import_runs")
    op.execute("DROP TABLE IF EXISTS overview.vendors")
