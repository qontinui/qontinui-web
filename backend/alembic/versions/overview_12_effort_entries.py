"""overview.effort_entries — time logged against the project

Revision ID: overview_12_effort_entries
Revises: parity_reports_01
Create Date: 2026-12-30

Phase 5 (Costs) of ``2026-09-20-overview-authoring-layer``. One row is
some of one person's hours on one day.

* ``rate_micros_used`` / ``rate_currency`` / ``hours_per_day_used`` are the
  price the entry was logged at under ``labour_billing = day_rates``, copied
  onto it so a later rate edit never rewrites history. The three are set
  together or not at all (``ck_overview_effort_entries_rate``); an entry with
  none of them carries no cost, which is not a cost of zero.
* ``role_code`` is a code, not a key: an estimate save re-inserts its roles.
* ``phase_id`` is a key, set to NULL when its phase goes: logged time outlives
  a re-planned schedule.
* ``person_user_id`` is NULL for somebody without an account, whom ``person``
  names.

Hand-authored (never ``alembic revision --autogenerate``).

Provably additive for coord's migration classifier, like
``overview_08_spend_collection``: one guarded ``CREATE TABLE IF NOT EXISTS``
with inline constraints (a new table holds no rows), and every index
``CONCURRENTLY IF NOT EXISTS`` inside ``autocommit_block``. An index build
cut short leaves an INVALID index that a re-run keeps: find it with
``pg_index.indisvalid`` and ``REINDEX INDEX CONCURRENTLY`` it.

The downgrade is destructive: the logged hours, and the rates they were priced
at, go with the table and do not come back on a re-upgrade.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "overview_12_effort_entries"
down_revision: str | Sequence[str] | None = "parity_reports_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # The foreign key locks overview.phases against writes; give up rather
    # than queue behind a long writer and hold up every writer after it.
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS overview.effort_entries (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id uuid NOT NULL,
            work_date date NOT NULL,
            person text NOT NULL,
            person_user_id uuid,
            hours numeric(5, 2) NOT NULL,
            role_code text,
            phase_id uuid REFERENCES overview.phases (id) ON DELETE SET NULL,
            task_number text,
            note text NOT NULL DEFAULT '',
            rate_micros_used bigint,
            rate_currency char(3),
            hours_per_day_used numeric(5, 2),
            version integer NOT NULL DEFAULT 1,
            created_by text,
            updated_by text,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now(),
            CONSTRAINT ck_overview_effort_entries_hours
                CHECK (hours > 0 AND hours <= 24),
            CONSTRAINT ck_overview_effort_entries_rate CHECK (
                (rate_micros_used IS NULL) = (rate_currency IS NULL)
                AND (rate_micros_used IS NULL) = (hours_per_day_used IS NULL)
            ),
            CONSTRAINT ck_overview_effort_entries_rate_amount
                CHECK (rate_micros_used IS NULL OR rate_micros_used >= 0),
            CONSTRAINT ck_overview_effort_entries_hours_per_day CHECK (
                hours_per_day_used IS NULL
                OR (hours_per_day_used > 0 AND hours_per_day_used <= 24)
            )
        )
        """
    )
    with op.get_context().autocommit_block():
        op.execute(
            "CREATE INDEX CONCURRENTLY IF NOT EXISTS "
            "ix_overview_effort_entries_tenant_date "
            "ON overview.effort_entries (tenant_id, work_date)"
        )
        op.execute(
            "CREATE INDEX CONCURRENTLY IF NOT EXISTS "
            "ix_overview_effort_entries_person "
            "ON overview.effort_entries (tenant_id, person_user_id, work_date)"
        )
        # A phase's removal sets its entries' key to NULL; without this it
        # would scan the table.
        op.execute(
            "CREATE INDEX CONCURRENTLY IF NOT EXISTS "
            "ix_overview_effort_entries_phase "
            "ON overview.effort_entries (phase_id) WHERE phase_id IS NOT NULL"
        )


def downgrade() -> None:
    # Dropping the foreign key locks overview.phases against reads too.
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute("DROP TABLE IF EXISTS overview.effort_entries")
