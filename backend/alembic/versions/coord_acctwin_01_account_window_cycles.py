"""coord.account_window_cycles, and the two columns recorded beside it

Revision ID: coord_acctwin_01
Revises: plan_library_14_edge_correction
Create Date: 2026-12-27

Phase 1 of plan
``2026-12-24-the-twin-cannot-say-when-an-account-window-will-refuse-work``,
**schema only**. The writers are coord's cycle fold and usage ingest (that
plan's Phase 2) and its launch booking (Phase 4). Until they land nothing reads
or writes these objects.

What a row is
=============
``coord.account_window_cycles``: one CLOSED cycle of one usage window of one
account, folded by coord from ``coord.account_usage_samples``. The samples are
pruned after 31 days; this row keeps what a later read cannot recover. A cycle
that is still open is not a row.

``cycle_end`` is part of the key and is derived, so that folding the same samples
again cannot move it: the EARLIER of the reset the cycle's last sample declared
and the receipt time of the first sample after the close, rounded to the nearest
ten minutes. A cycle closed on schedule ends at its declared reset. One that was
reset early ends when the reset was seen; its declared reset may not have moved,
and then the next cycle ends there, so using it for both would give two cycles
one key. A CHECK recomputes the value on every row, so a writer that truncates,
or does not round, is refused instead of storing one cycle twice.

Rules the columns follow
========================
* **NULL is UNKNOWN**, and no figure or count has a default: the fold states
  each one.
* **A window whose status nobody reads has no refused fields.** A sample's one
  ``status`` is read for the weekly window only. A refusal that another window
  on the same sample owns (the weekly figure is under 100, and a per-model cap
  or the five-hour window reads 100 or over) is counted in
  ``refused_by_another_window_samples``, not in ``refused_samples``. A
  ``five_hour`` or ``weekly_model`` row carries ``refusal_basis =
  'status_not_observed_for_this_window'`` and NULL in all six refused and dark
  fields, never zero. On a ``weekly`` row the four counts and sums are required,
  ``first_refused_at`` is NULL exactly when no sample was refused, and
  ``dark_seconds`` is NULL when the cycle did not end refused.
* Figures are in percent. A per-model cap's ``utilization`` is a fraction in the
  samples, so the fold multiplies it by 100. ``expired_fraction`` is derived from
  the last figure and is NULL exactly when the last sample carried none.
* **No label and no path.** The account is a 64-hex digest plus the kind of
  that digest, in the form ``coord.account_window_session_events`` uses.
* ``last_sample_age_secs`` carries no sign CHECK: the last sample can be later
  than ``cycle_end``, which is rounded, and a sample can still carry a declared
  reset that has passed.
* ``cycle_start`` with ``start_seen = false`` is not an observed start.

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
Additive. The table is new, with its constraints inline. The two ALTERs take
ACCESS EXCLUSIVE and scan the existing rows once to validate the CHECK, which
every NULL passes; there is no rewrite. Each lock WAIT is bounded by
``SET LOCAL lock_timeout = '3s'`` (``alembic/env.py`` resets it after each
revision), and the samples table stays locked while the second ALTER waits; a
wait that runs out aborts the migration and changes nothing.

alembic in qontinui-web is the sole author of ``coord.*`` (served policy
``production-and-cost`` ``alembic-sole-authorship``): this revision is applied
before any coord code that touches these objects deploys.

If a sibling lands first, re-point ``down_revision`` and the ``Revises:`` line
above together; the test reads the parent from this file.

Hand-written: ``alembic revision --autogenerate`` is banned in this repo.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "coord_acctwin_01"
down_revision: str | Sequence[str] | None = "plan_library_14_edge_correction"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create the cycle ledger and add the two nullable columns."""
    # Bounds the wait for the two ALTERs' locks (docstring, "Posture").
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.account_window_cycles (
            tenant_id                          uuid              NOT NULL,
            account_key                        text              NOT NULL,
            account_key_kind                   text              NOT NULL,
            window_kind                        text              NOT NULL,
            -- the model of a weekly_model cycle, else empty
            model_name                         text              NOT NULL,

            cycle_start                        timestamptz,
            start_seen                         boolean           NOT NULL,
            cycle_end                          timestamptz       NOT NULL,
            declared_reset_at                  timestamptz,
            closed_by                          text              NOT NULL,
            -- NULL when no declared time says whether the close was early
            ended_early                        boolean,

            last_sample_at                     timestamptz       NOT NULL,
            last_value_pct                     double precision,
            last_status                        text,
            last_sample_age_secs               bigint            NOT NULL,
            -- the sample that closed the cycle, so every row has one
            first_after_at                     timestamptz       NOT NULL,
            first_after_value_pct              double precision,
            expired_fraction                   double precision,

            refusal_basis                      text              NOT NULL,
            first_refused_at                   timestamptz,
            refused_samples                    integer,
            refused_seconds                    bigint,
            dark_seconds                       bigint,
            refused_below_limit_samples        integer,
            refused_by_another_window_samples  integer,

            sample_count                       integer           NOT NULL,
            -- NULL when the cycle holds one sample
            largest_gap_secs                   bigint,
            reporting_devices                  integer           NOT NULL,
            unread_zero_samples                integer           NOT NULL,
            stale_samples                      integer           NOT NULL,

            session_seconds                    bigint,
            session_seconds_coverage           double precision,

            fold_version                       integer           NOT NULL,
            folded_at                          timestamptz       NOT NULL DEFAULT now(),

            CONSTRAINT account_window_cycles_pkey
                PRIMARY KEY (tenant_id, account_key, window_kind, model_name,
                             cycle_end),

            CONSTRAINT ck_account_window_cycles_account_key
                CHECK (account_key ~ '^[0-9a-f]{64}$'),
            CONSTRAINT ck_account_window_cycles_account_key_kind
                CHECK (account_key_kind IN ('hash', 'device_key')),
            CONSTRAINT ck_account_window_cycles_window_kind
                CHECK (window_kind IN ('weekly', 'weekly_model', 'five_hour')),
            CONSTRAINT ck_account_window_cycles_model_name
                CHECK (CASE window_kind
                    WHEN 'weekly_model' THEN btrim(model_name) <> ''
                    ELSE model_name = ''
                END),

            -- LEAST ignores a NULL; half a bin added makes date_bin round
            CONSTRAINT ck_account_window_cycles_cycle_end_derived
                CHECK (cycle_end = date_bin(
                    '10 minutes',
                    LEAST(declared_reset_at, first_after_at) + interval '5 minutes',
                    '2000-01-01 00:00:00+00'::timestamptz)),
            CONSTRAINT ck_account_window_cycles_seen_start_is_dated
                CHECK (NOT start_seen OR cycle_start IS NOT NULL),
            CONSTRAINT ck_account_window_cycles_closed_by
                CHECK (closed_by IN ('declared_reset_moved', 'figure_fell', 'both')),

            -- the upper bound also refuses NaN, which sorts above Infinity
            CONSTRAINT ck_account_window_cycles_last_value_pct
                CHECK (last_value_pct >= 0 AND last_value_pct < 'Infinity'),
            CONSTRAINT ck_account_window_cycles_first_after_value_pct
                CHECK (first_after_value_pct >= 0
                       AND first_after_value_pct < 'Infinity'),
            CONSTRAINT ck_account_window_cycles_expired_fraction
                CHECK (expired_fraction BETWEEN 0 AND 1),
            CONSTRAINT ck_account_window_cycles_expired_needs_last_value
                CHECK ((expired_fraction IS NULL) = (last_value_pct IS NULL)),

            CONSTRAINT ck_account_window_cycles_refusal_basis
                CHECK (refusal_basis = CASE window_kind
                    WHEN 'weekly' THEN 'weekly_status'
                    ELSE 'status_not_observed_for_this_window'
                END),
            CONSTRAINT ck_account_window_cycles_refused_unobserved
                CHECK (refusal_basis <> 'status_not_observed_for_this_window'
                       OR num_nonnulls(first_refused_at, refused_samples,
                                       refused_seconds, dark_seconds,
                                       refused_below_limit_samples,
                                       refused_by_another_window_samples) = 0),
            CONSTRAINT ck_account_window_cycles_refused_observed
                CHECK (refusal_basis <> 'weekly_status'
                       OR num_nulls(refused_samples, refused_seconds,
                                    refused_below_limit_samples,
                                    refused_by_another_window_samples) = 0),
            CONSTRAINT ck_account_window_cycles_first_refused_at
                CHECK ((first_refused_at IS NULL) = (refused_samples = 0)),

            CONSTRAINT ck_account_window_cycles_nothing_refused
                CHECK (refused_samples <> 0
                       OR (refused_seconds = 0 AND dark_seconds IS NULL)),
            CONSTRAINT ck_account_window_cycles_below_limit_is_refused
                CHECK (refused_below_limit_samples <= refused_samples),

            CONSTRAINT ck_account_window_cycles_non_negative
                CHECK (LEAST(refused_samples, refused_seconds, dark_seconds,
                             refused_below_limit_samples,
                             refused_by_another_window_samples, sample_count,
                             largest_gap_secs, reporting_devices,
                             unread_zero_samples, stale_samples,
                             session_seconds) >= 0),
            CONSTRAINT ck_account_window_cycles_session_seconds_coverage
                CHECK (session_seconds_coverage BETWEEN 0 AND 1),
            CONSTRAINT ck_account_window_cycles_session_seconds_paired
                CHECK ((session_seconds IS NULL)
                       = (session_seconds_coverage IS NULL)),
            CONSTRAINT ck_account_window_cycles_fold_version
                CHECK (fold_version >= 1)
        )
        """
    )
    # The 400-day prune deletes on cycle_end alone, which the key does not serve.
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_account_window_cycles_cycle_end
            ON coord.account_window_cycles (cycle_end)
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.account_window_cycles IS
            'One row per closed cycle of one usage window of one account, folded by coord from coord.account_usage_samples, whose rows are pruned after 31 days. An open cycle is not a row. A NULL is UNKNOWN, never zero. Accounts are digests, never labels or paths. Kept 400 days. Plan 2026-12-24-the-twin-cannot-say-when-an-account-window-will-refuse-work (D1 to D3).'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.account_window_cycles.cycle_end IS
            'The earlier of declared_reset_at and first_after_at, rounded to the nearest ten minutes, so that folding the same samples again gives the same key and a reset more than minutes early does not share the key of the cycle after it.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.account_window_cycles.declared_reset_at IS
            'The reset the last sample of the cycle declared. NULL when that sample declared none, even if an earlier one did.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.account_window_cycles.last_value_pct IS
            'The meter at the last sample of the cycle, in percent for every window kind: a per-model cap is a fraction in the samples and is multiplied by 100 here. NULL when the sample carried no figure.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.account_window_cycles.expired_fraction IS
            'Allowance unused when the cycle closed: 1 - min(last_value_pct / 100, 1). An upper bound, because the meter can rise after the last sample; last_sample_age_secs says how old that sample was. NULL when it carried no figure.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.account_window_cycles.refusal_basis IS
            'weekly_status = the refused and dark fields were read from the samples'' status, less the refusals another window on the same sample owns (refused_by_another_window_samples). status_not_observed_for_this_window = no sample''s status is read for this window, so those fields are NULL: unknown, not zero.'
        """
    )

    op.execute(
        """
        COMMENT ON COLUMN coord.account_window_cycles.refused_by_another_window_samples IS
            'Refusing samples whose refusal another window owns: the weekly figure is under 100 and a per-model cap or the five-hour window on the same sample reads 100 or over. They are not in refused_samples and add no weekly refused time.'
        """
    )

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
    """Drop both columns and the table. No sample or ledger row is deleted.

    The recorded cycles, counts and answers do not return; cycles older than
    the samples' 31 days cannot be folded again.
    """
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute("ALTER TABLE coord.launch_ledger DROP COLUMN IF EXISTS admitted_under")
    op.execute(
        "ALTER TABLE coord.account_usage_samples DROP COLUMN IF EXISTS census_sessions"
    )
    op.execute("DROP TABLE IF EXISTS coord.account_window_cycles")
