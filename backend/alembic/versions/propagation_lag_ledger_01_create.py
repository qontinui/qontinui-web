"""coord.propagation_lag_ledger — what an hour of landed-not-live lag cost, per ISO week and surface

Revision ID: propagation_lag_ledger_01_create
Revises: claims_audit_nonhb_01_partial_idx
Create Date: 2026-12-24

Phase 2 of plan
``2026-12-09-propagation-the-price-of-lag-sets-coord-deploy-spacing-and-lag-alerts``.

One table, additive, coord-only.

## Why it exists

Nobody has put a price on an hour of lag between a commit landing and it being
live, so coord's deploy cadence and its lag-alert bars are set by hand. A gate
that waits on propagation (``deploy_healthy``, ``runner_served_sha``) waits
while its change is landed and not live, so those waits identify the gate term
of that price. This table is the weekly series the price is read from.

## What writes it, what reads it

* **Writer:** qontinui-coord ``propagation::lag_ledger`` (plan Phase 6), a
  leader worker. Each tick recomputes the current ISO week and the last
  completed one for all four surfaces and upserts on the primary key, setting
  ``computed_at`` itself.
* **Reader:** coord ``coord_query_lag_price`` (plan Phase 7) and the count
  query ``propagation_lag_ledger_rows_28d``. A surface's rows are served only to
  a caller whose coord authority holds that surface's repo.

Nothing reads or writes the table until those phases land.

## Columns

* ``week_start DATE``       — Monday of the ISO week, UTC. A CHECK refuses any
  other weekday, which would be a second row for the same week.
* ``surface_class TEXT``    — ``service_deploy`` | ``runner_host`` |
  ``runner_release``. No CHECK: the closed set lives in the Rust enum that
  writes it (the ``coord_dp_write_auth_daily_01`` convention).
* ``surface TEXT``          — ``coord`` | ``web`` | ``runner_fleet`` |
  ``runner_release``. No CHECK, same reason.
* ``gates_registered`` / ``gates_cleared INTEGER`` — propagation gates counted
  for the week.
* ``wait_hours_anchored``   — gate-wait hours whose awaited sha is on main by
  content. The ONLY bucket that is priced.
* ``wait_hours_misanchored`` — hours waited on a sha main never carried.
* ``wait_hours_dark``       — hours a runner gate waited on a stale or
  unreported device.
* ``wait_hours_unknown``    — hours whose anchoring could not be determined,
  including every ``release_in_sync`` wait, which names no awaited sha.
* ``commits_landed INTEGER`` — first-parent commits landed on the surface's
  repo in the week.
* ``surface_count DOUBLE PRECISION`` — how many surfaces the row sums: 1 for a
  service or the release, a MEAN over hourly samples for the runner fleet, so
  it is not an integer.
* ``price_bound``           — anchored registrations per commit and surface.
* ``debt_hours``            — landed-not-live debt summed over the week.
* ``price_avg``             — ``wait_hours_anchored / debt_hours``.
* ``skew_incidents`` / ``rework_incidents BIGINT`` — the other two cost
  streams. Nothing counts them yet.
* ``detail JSONB``          — bases, coverage, samples, and the reason for each
  NULL above.
* ``computed_at TIMESTAMPTZ`` — last recompute. The default covers INSERT only;
  there is no trigger, so the upsert sets it.

**Every nullable column's NULL means UNKNOWN, never zero.** A confident zero in
a cost column would price lag as free. The COMMENTs below say so on the column,
where a reader of the catalog finds it.

Every count, hour and price column carries a non-negative CHECK, which a NULL
passes. On a ``DOUBLE PRECISION`` column it also refuses NaN and Infinity: both
prices are quotients whose denominator is zero in a quiet week, PostgreSQL sorts
NaN above every number so ``>= 0`` alone admits it, and a stored NaN would be an
unknown that does not read as NULL.

The rows are fleet aggregates over all tenants' gates: no tenant column, and no
gate, host or device identifier (plan D6). So there is no row-level security,
like ``coord.data_plane_write_auth_daily``. No GRANT either: the tenant roles
get their privileges from ``coordrls_01``'s ``ALTER DEFAULT PRIVILEGES``, which
the companion test asserts. So a coord path running under a tenant role can
read and write every row, and only coord's own code enforces the repo-authority
rule above. That is the plan's choice (Phase 2 step 3). ``ingcred_01`` and
``cirscope_01`` chose the opposite for their cross-tenant tables and revoke
both roles; doing the same here would require the Phase 7 read to run on
coord's owner connection. No retention sweep: the table grows by four rows a
week.

## Ordering

This revision lands and deploys BEFORE the coord change that writes it. Plan
Phase 6 starts only once ``coord_query_schema_object`` reads the table present
in production.

The upgrade path is one ``CREATE TABLE IF NOT EXISTS`` plus ``COMMENT ON``
statements, each a static literal through ``op.execute``, the shape coord's
merge-time migration classifier (``crates/coord/src/pr_merge/migration_classifier.rs``)
can read. alembic is the sole author of the ``coord.*`` schema (served policy
``production-and-cost`` ``alembic-sole-authorship``); hand-authored,
``--autogenerate`` was not run.

If a concurrent land moves the head before this merges, a re-point is three
coupled edits: ``down_revision``, the ``Revises:`` line above, and
``_PARENT_REVISION_ID`` in
``tests/test_propagation_lag_ledger_01_create_migration.py``.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "propagation_lag_ledger_01_create"
down_revision: str | Sequence[str] | None = "claims_audit_nonhb_01_partial_idx"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Every SQL string below is a STATIC literal with no colon-prefixed word (the
# execute call would read one as a bind parameter) and no percent sign.


def upgrade() -> None:
    """Create coord.propagation_lag_ledger and document its columns."""
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.propagation_lag_ledger (
            week_start              DATE             NOT NULL,
            surface_class           TEXT             NOT NULL,
            surface                 TEXT             NOT NULL,
            gates_registered        INTEGER          NOT NULL,
            gates_cleared           INTEGER          NOT NULL,
            wait_hours_anchored     DOUBLE PRECISION NOT NULL,
            wait_hours_misanchored  DOUBLE PRECISION NOT NULL,
            wait_hours_dark         DOUBLE PRECISION NOT NULL,
            wait_hours_unknown      DOUBLE PRECISION NOT NULL,
            commits_landed          INTEGER,
            surface_count           DOUBLE PRECISION,
            price_bound             DOUBLE PRECISION,
            debt_hours              DOUBLE PRECISION,
            price_avg               DOUBLE PRECISION,
            skew_incidents          BIGINT,
            rework_incidents        BIGINT,
            detail                  JSONB            NOT NULL DEFAULT '{}'::jsonb,
            computed_at             TIMESTAMPTZ      NOT NULL DEFAULT now(),
            CONSTRAINT propagation_lag_ledger_pkey
                PRIMARY KEY (week_start, surface_class, surface),
            CONSTRAINT propagation_lag_ledger_week_start_monday
                CHECK (isfinite(week_start) AND EXTRACT(ISODOW FROM week_start) = 1),
            CONSTRAINT propagation_lag_ledger_gates_registered_nonneg
                CHECK (gates_registered >= 0),
            CONSTRAINT propagation_lag_ledger_gates_cleared_nonneg
                CHECK (gates_cleared >= 0),
            CONSTRAINT propagation_lag_ledger_wait_hours_anchored_finite_nonneg
                CHECK (wait_hours_anchored >= 0 AND wait_hours_anchored < 'Infinity'),
            CONSTRAINT propagation_lag_ledger_wait_hours_misanchored_finite_nonneg
                CHECK (wait_hours_misanchored >= 0 AND wait_hours_misanchored < 'Infinity'),
            CONSTRAINT propagation_lag_ledger_wait_hours_dark_finite_nonneg
                CHECK (wait_hours_dark >= 0 AND wait_hours_dark < 'Infinity'),
            CONSTRAINT propagation_lag_ledger_wait_hours_unknown_finite_nonneg
                CHECK (wait_hours_unknown >= 0 AND wait_hours_unknown < 'Infinity'),
            CONSTRAINT propagation_lag_ledger_commits_landed_nonneg
                CHECK (commits_landed >= 0),
            CONSTRAINT propagation_lag_ledger_surface_count_finite_nonneg
                CHECK (surface_count >= 0 AND surface_count < 'Infinity'),
            CONSTRAINT propagation_lag_ledger_price_bound_finite_nonneg
                CHECK (price_bound >= 0 AND price_bound < 'Infinity'),
            CONSTRAINT propagation_lag_ledger_debt_hours_finite_nonneg
                CHECK (debt_hours >= 0 AND debt_hours < 'Infinity'),
            CONSTRAINT propagation_lag_ledger_price_avg_finite_nonneg
                CHECK (price_avg >= 0 AND price_avg < 'Infinity'),
            CONSTRAINT propagation_lag_ledger_skew_incidents_nonneg
                CHECK (skew_incidents >= 0),
            CONSTRAINT propagation_lag_ledger_rework_incidents_nonneg
                CHECK (rework_incidents >= 0)
        )
        """
    )

    op.execute(
        """
        COMMENT ON TABLE coord.propagation_lag_ledger IS
            'What landed-not-live lag cost, one row per ISO week and platform surface. Rows are fleet aggregates over the gates of all tenants, with no tenant column, no host or device identifier, and no retention sweep (four rows a week). A NULL in any column is UNKNOWN, never zero; its reason is in detail. Written by the coord leader worker propagation_lag_ledger, which upserts on the primary key; alembic authors the DDL. Plan 2026-12-09-propagation-the-price-of-lag-sets-coord-deploy-spacing-and-lag-alerts, Phase 2.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.propagation_lag_ledger.week_start IS
            'Monday of the ISO week, UTC.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.propagation_lag_ledger.surface_class IS
            'service_deploy | runner_host | runner_release. Text with no CHECK; the closed set lives in the Rust enum that writes it.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.propagation_lag_ledger.surface IS
            'coord | web | runner_fleet | runner_release. Text with no CHECK; the closed set lives in the Rust enum that writes it.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.propagation_lag_ledger.gates_registered IS
            'Propagation gates registered in the week. A zero is a measured zero.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.propagation_lag_ledger.gates_cleared IS
            'Propagation gates cleared in the week. A zero is a measured zero.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.propagation_lag_ledger.wait_hours_anchored IS
            'Gate-wait hours whose awaited sha is on main by content. The only bucket that is priced. A zero on a surface with no sha-bearing gate kind is by construction, not measured; detail says so.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.propagation_lag_ledger.wait_hours_misanchored IS
            'Gate-wait hours on a sha main never carried. Reported apart, never priced.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.propagation_lag_ledger.wait_hours_dark IS
            'Gate-wait hours of runner gates on a stale or unreported device. Reported apart, never priced.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.propagation_lag_ledger.wait_hours_unknown IS
            'Gate-wait hours whose anchoring could not be determined, including every release_in_sync wait, which names no awaited sha. Reported apart, never priced.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.propagation_lag_ledger.commits_landed IS
            'First-parent commits landed on the surface repo in the week. NULL is UNKNOWN, never zero.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.propagation_lag_ledger.surface_count IS
            'Surfaces the row sums, 1 for a service or the release and a mean over hourly samples for the runner fleet. NULL is UNKNOWN, never zero.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.propagation_lag_ledger.price_bound IS
            'Anchored registrations / (surface_count x commits_landed). NULL is UNKNOWN, never zero.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.propagation_lag_ledger.debt_hours IS
            'Landed-not-live debt summed over the week, in commit-hours (commit-host-hours for the runner fleet). NULL is UNKNOWN, never zero.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.propagation_lag_ledger.price_avg IS
            'wait_hours_anchored / debt_hours, set only when both are known. NULL is UNKNOWN, never zero.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.propagation_lag_ledger.skew_incidents IS
            'Version-skew incidents in the week. NULL is UNKNOWN, never zero; the reason is in detail.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.propagation_lag_ledger.rework_incidents IS
            'Stale-premise rework incidents in the week. NULL is UNKNOWN, never zero; the reason is in detail.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.propagation_lag_ledger.detail IS
            'Bases, coverage, hourly samples, and the reason for each NULL column. Names no host or device.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.propagation_lag_ledger.computed_at IS
            'Last recompute. The default covers INSERT only; there is no trigger, so the upsert must set it explicitly.'
        """
    )


def downgrade() -> None:
    """Drop coord.propagation_lag_ledger. Its comments go with it."""
    op.execute("DROP TABLE IF EXISTS coord.propagation_lag_ledger")
