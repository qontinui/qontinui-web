"""coord.register_flow_{hourly,daily,hours} — each register's stock and flows, kept

Revision ID: coord_regflow_01_register_flow_tables
Revises: coord_ci_runs_head_sha_idx_02
Create Date: 2026-12-24

Phase 3a of plan
``qontinui-dev-notes/plans/2026-12-10-coords-deviation-registers-keep-no-history-of-their-flows.md``,
**schema only**. The writer is that plan's Phase 3b, a ``qontinui-coord`` PR
that lands after this one. Nothing reads or writes these tables until then.

A *register* is one of coord's lists of what is wrong or waiting:
``coord.alerts``, ``coord.gates``, ``coord.agent_questions`` and
``coord.findings``. Their rows change in place and can be deleted, so
the flows through them can only be known if they are recorded as they happen.

What a row is
=============
``coord.register_flow_hourly`` — one (tenant, register, class, hour): the rows
open at the hour's end, and the arrivals and departures inside it. Written once
when the hour closes and never recomputed (plan D2). Kept 90 days, and only
deleted once its day is in the daily table.

``coord.register_flow_daily`` — the same columns per UTC day. Kept.
``complete`` is false when an hour of that day was missing or incomplete. A class
with no row for a day is a true zero only if all 24 of that day's hours are
``folded`` in the table below, so that table is kept too.

``coord.register_flow_hours`` — one row per (register, hour) folded, even with
no flow. **This is what tells a gap from a zero.** An hour with no class row is
a true zero only if this table has it with ``status = 'folded'`` and it is
younger than the hourly retention. No row here means never folded, and
``incomplete`` means source rows were already gone: both read UNKNOWN. Past the
retention the hourly rows are swept, so read the daily table instead.

Columns that are easy to misread
================================
* ``tenant_id`` — the SOURCE row's stored stamp. NULL means that row carries no
  tenant; it is its own group, never "all tenants" (plan D3).
* ``hour`` — the START of the hour, so ``open_end`` is the stock one hour later.
* ``open_end`` — NULL means UNKNOWN (a backfilled bucket whose past stock cannot
  be reconstructed), never 0.
* ``residual`` — ``open_end(h) - open_end(h-1) - (arrivals - departures)``.
  SUMMED over a register, negative is a deleted open row and positive a reopened
  one; a single row may also be off because a source row changed class or was
  stamped with its tenant late. NULL on a backfilled hour and on the first after
  a gap (plan D4). A day's residual is the sum over its hours, so it may be known
  while the day's ``open_end`` is not. Hours whose residual is NULL add nothing to
  that sum and ``complete`` does not show it, so a day's 0 can be partial.
* ``not_reobserved_24h`` / ``blind`` — alerts only. ``last_seen_at`` is
  overwritten on every re-fire, so a past hour's value is unknowable and a
  backfilled row holds NULL.
* ``departures_by_exit`` — ``{"<exit class>": count}``. It has no default, and
  is ``{}`` exactly when ``departures`` is 0. That its values sum to
  ``departures`` is the writer's to keep: a CHECK cannot aggregate.
* ``register_flow_hours.basis`` — ``live`` (folded at the hour's close) or
  ``backfill`` (folded later, from rows that may have changed since).

No row-level security, no GRANT and no foreign key, like the sibling
``coord_foldhist_01_dossier_head_history``: these rows must outlive the rows
they count.

Keys and indexes
================
The ``ON CONFLICT`` target is an inline ``UNIQUE NULLS NOT DISTINCT``
constraint (PostgreSQL 15+), which PostgreSQL backs with a unique index of the
same name. Inline, it rides the table's ``IF NOT EXISTS`` guard and cannot be
left INVALID by a killed concurrent build.

``idx_register_flow_hourly_hour`` serves the retention sweep, which deletes by
``hour`` alone. It is built ``CONCURRENTLY`` inside an ``autocommit_block``:
the standalone form coord's merge-train migration classifier admits without a
new-table claim. A KILLED build leaves an INVALID index that ``IF NOT EXISTS``
would then skip — check ``pg_index.indisvalid``, ``DROP INDEX`` and re-run.

``SET LOCAL lock_timeout`` ends when ``autocommit_block`` commits the
transaction, so it does not leak into a later revision of the same run.

Served policy ``production-and-cost`` ``alembic-sole-authorship``: this
revision lands and deploys before any coord code that touches the tables.
Hand-written: ``alembic revision --autogenerate`` is banned in this repo.
``down_revision`` is the local head at authoring time; coord re-points it at
land time if the head moves.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "coord_regflow_01_register_flow_tables"
down_revision: str | Sequence[str] | None = "coord_ci_runs_head_sha_idx_02"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create the three register-flow tables, their comments and one index."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    # Kept for the same collision-safety reason every sibling coord.*
    # revision keeps it.
    op.execute("CREATE SCHEMA IF NOT EXISTS coord")

    # 1. One row per tenant, register, class and hour (plan D2).
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.register_flow_hourly (
            id                       BIGINT GENERATED ALWAYS AS IDENTITY,
            tenant_id                UUID NULL,
            register                 TEXT NOT NULL,
            class                    TEXT NOT NULL,
            hour                     TIMESTAMPTZ NOT NULL,
            open_end                 BIGINT NULL,
            arrivals                 BIGINT NOT NULL,
            departures               BIGINT NOT NULL,
            departures_by_exit       JSONB NOT NULL,
            residual                 BIGINT NULL,
            not_reobserved_24h       BIGINT NULL,
            blind                    BIGINT NULL,
            oldest_open_age_seconds  BIGINT NULL,
            written_at               TIMESTAMPTZ NOT NULL DEFAULT now(),

            CONSTRAINT register_flow_hourly_pkey PRIMARY KEY (id),

            -- The writer's ON CONFLICT target. NULLS NOT DISTINCT: a NULL
            -- tenant is one group, not a new row on every fold.
            CONSTRAINT uq_register_flow_hourly_key
                UNIQUE NULLS NOT DISTINCT (tenant_id, register, class, hour),

            CONSTRAINT ck_register_flow_hourly_register
                CHECK (register IN ('alerts', 'gates', 'questions', 'findings')),

            CONSTRAINT ck_register_flow_hourly_on_the_hour
                CHECK (date_trunc('hour', hour AT TIME ZONE 'UTC')
                       = hour AT TIME ZONE 'UTC'),

            CONSTRAINT ck_register_flow_hourly_non_negative
                CHECK (arrivals >= 0
                       AND departures >= 0
                       AND (open_end IS NULL OR open_end >= 0)
                       AND (not_reobserved_24h IS NULL
                            OR not_reobserved_24h >= 0)
                       AND (blind IS NULL OR blind >= 0)
                       AND (oldest_open_age_seconds IS NULL
                            OR oldest_open_age_seconds >= 0)),

            CONSTRAINT ck_register_flow_hourly_exits_object
                CHECK (jsonb_typeof(departures_by_exit) = 'object'),

            -- Departures and their split are written together or not at all.
            CONSTRAINT ck_register_flow_hourly_exits_present
                CHECK ((departures = 0)
                       = (departures_by_exit = CAST('{}' AS jsonb))),

            CONSTRAINT ck_register_flow_hourly_alerts_only
                CHECK (register = 'alerts'
                       OR (not_reobserved_24h IS NULL AND blind IS NULL)),

            -- An hour's residual is computed from its stock, so it needs one.
            CONSTRAINT ck_register_flow_hourly_residual_needs_stock
                CHECK (residual IS NULL OR open_end IS NOT NULL)
        )
        """
    )

    # 2. The same, per UTC day; this one is kept.
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.register_flow_daily (
            id                       BIGINT GENERATED ALWAYS AS IDENTITY,
            tenant_id                UUID NULL,
            register                 TEXT NOT NULL,
            class                    TEXT NOT NULL,
            day                      DATE NOT NULL,
            open_end                 BIGINT NULL,
            arrivals                 BIGINT NOT NULL,
            departures               BIGINT NOT NULL,
            departures_by_exit       JSONB NOT NULL,
            residual                 BIGINT NULL,
            not_reobserved_24h       BIGINT NULL,
            blind                    BIGINT NULL,
            oldest_open_age_seconds  BIGINT NULL,
            complete                 BOOLEAN NOT NULL,
            written_at               TIMESTAMPTZ NOT NULL DEFAULT now(),

            CONSTRAINT register_flow_daily_pkey PRIMARY KEY (id),

            CONSTRAINT uq_register_flow_daily_key
                UNIQUE NULLS NOT DISTINCT (tenant_id, register, class, day),

            CONSTRAINT ck_register_flow_daily_register
                CHECK (register IN ('alerts', 'gates', 'questions', 'findings')),

            CONSTRAINT ck_register_flow_daily_non_negative
                CHECK (arrivals >= 0
                       AND departures >= 0
                       AND (open_end IS NULL OR open_end >= 0)
                       AND (not_reobserved_24h IS NULL
                            OR not_reobserved_24h >= 0)
                       AND (blind IS NULL OR blind >= 0)
                       AND (oldest_open_age_seconds IS NULL
                            OR oldest_open_age_seconds >= 0)),

            CONSTRAINT ck_register_flow_daily_exits_object
                CHECK (jsonb_typeof(departures_by_exit) = 'object'),

            CONSTRAINT ck_register_flow_daily_exits_present
                CHECK ((departures = 0)
                       = (departures_by_exit = CAST('{}' AS jsonb))),

            CONSTRAINT ck_register_flow_daily_alerts_only
                CHECK (register = 'alerts'
                       OR (not_reobserved_24h IS NULL AND blind IS NULL))
        )
        """
    )

    # 3. The coverage row that tells a gap from a zero.
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.register_flow_hours (
            register    TEXT NOT NULL,
            hour        TIMESTAMPTZ NOT NULL,
            status      TEXT NOT NULL,
            reason      TEXT NULL,
            basis       TEXT NOT NULL,
            written_at  TIMESTAMPTZ NOT NULL DEFAULT now(),

            CONSTRAINT register_flow_hours_pkey PRIMARY KEY (register, hour),

            CONSTRAINT ck_register_flow_hours_register
                CHECK (register IN ('alerts', 'gates', 'questions', 'findings')),

            CONSTRAINT ck_register_flow_hours_on_the_hour
                CHECK (date_trunc('hour', hour AT TIME ZONE 'UTC')
                       = hour AT TIME ZONE 'UTC'),

            CONSTRAINT ck_register_flow_hours_status
                CHECK (status IN ('folded', 'incomplete')),

            CONSTRAINT ck_register_flow_hours_basis
                CHECK (basis IN ('live', 'backfill')),

            CONSTRAINT ck_register_flow_hours_incomplete_says_why
                CHECK (status <> 'incomplete'
                       OR (reason IS NOT NULL AND btrim(reason) <> ''))
        )
        """
    )

    # 4. How to read each table, on the objects themselves.
    op.execute(
        """
        COMMENT ON TABLE coord.register_flow_hourly IS
        'Stock, arrivals and departures per tenant, register, class and hour. An hour is written once and never recomputed. No row here means zero ONLY if coord.register_flow_hours has that register and hour with status folded and the hour is inside the retention; otherwise it is UNKNOWN. Kept 90 days, and only deleted once its day is in coord.register_flow_daily. Plan 2026-12-10-coords-deviation-registers-keep-no-history-of-their-flows (D2).'
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.register_flow_daily IS
        'Stock, arrivals and departures per tenant, register, class and UTC day. NEVER SWEPT: it is the history that outlives the source rows and the hourly table. complete = false means an hour of that day is missing or incomplete. Plan 2026-12-10-coords-deviation-registers-keep-no-history-of-their-flows (D2).'
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.register_flow_hours IS
        'One row per register and hour folded, even with no flow. NEVER SWEPT: a day in coord.register_flow_daily with no class row is a true zero only if all 24 of its hours are folded here. An hour with no row here was never folded, and one with status incomplete had lost source rows: both read UNKNOWN, never zero. Plan 2026-12-10-coords-deviation-registers-keep-no-history-of-their-flows (D2).'
        """
    )

    # 5. The retention sweep's index. A static literal, CONCURRENTLY, in an
    #    autocommit_block: the form coord's classifier admits (docstring).
    with op.get_context().autocommit_block():
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                idx_register_flow_hourly_hour
            ON coord.register_flow_hourly (hour)
            """
        )


def downgrade() -> None:
    """Reverse: drop the three tables; their indexes and constraints go too.

    Destroys the recorded history. Hours whose source rows still exist can be
    rebuilt by Phase 3b's backfill, without the columns only a live close can
    know (residual, not_reobserved_24h, blind, and often open_end and
    oldest_open_age_seconds); the rest cannot.
    """
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute("DROP TABLE IF EXISTS coord.register_flow_hours")
    op.execute("DROP TABLE IF EXISTS coord.register_flow_daily")
    op.execute("DROP TABLE IF EXISTS coord.register_flow_hourly")
    op.execute("SET LOCAL lock_timeout = DEFAULT")
