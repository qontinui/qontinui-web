"""coord.outbound_call_daily + coord.outbound_call_coverage — daily outbound call counts

Revision ID: outbound_call_daily_01
Revises: coord_foldhist_01_dossier_head_history
Create Date: 2026-12-24

Phase 1 of plan
``2026-12-24-coord-keeps-daily-github-call-counts-per-template-across-replicas``.

## Why

Coord counts its outbound GitHub calls per URL template in a process-local
histogram. The counts end with the process, only the leader's are served, and
the served list is cut at 48 consumers. "Which GitHub operations did coord call
over 30 days" therefore has no answer. These two tables keep the counts: every
replica adds its own increments to shared daily rows, and records that it did.

``coord.outbound_budget_windows`` (``outbound_budget_windows_01``) does not
answer this: it keeps ``remaining`` per rate-limit window, with no template.

## ``coord.outbound_call_daily``

One row per UTC day and full attribution key. ``call_count`` is a SUM of
increments over processes, so a writer adds to it
(``call_count = cur.call_count + EXCLUDED.call_count``) and never replaces it.

* The ten key columns are all ``NOT NULL``: a NULL in a UNIQUE key is distinct
  from every other NULL, so a nullable key column would let one key hold many
  rows. A call with no value for a part of the key is written with a literal
  that says so.
* ``outbound_call_daily_key_uq`` is the writer's ``ON CONFLICT`` target, by
  name. It is a btree over text, and Postgres refuses a btree entry above about
  2,700 bytes. ``template`` can hold a file path, so the writer must bound it;
  one oversized key would otherwise fail its whole batch on every resend.
* ``call_count > 0``: no increment means no row. "Zero calls" is read from the
  coverage table, never from a zero row.

## ``coord.outbound_call_coverage``

One row per process (``replica_id``) and UTC day. It has two jobs.

* **Exactly-once guard.** A fold transaction upserts this row FIRST, with
  ``WHERE cur.fold_seq < EXCLUDED.fold_seq``. One row affected: apply the
  increments. None: that batch already landed. ``fold_seq`` belongs to the
  process and does not restart at midnight.
* **Witness.** ``present_from`` / ``present_until`` are copied from
  ``coord.replica_presence`` by any replica, so a process that reached its first
  election heartbeat but never folded normally still has a row. Its
  ``first_fold_at`` / ``last_fold_at`` are NULL and its ``fold_seq`` is 0:
  "present, never folded", which makes the day incomplete.

``carried_from`` is set when a process's first fold of a day carried increments
from before that day. ``calls_dropped`` counts CALLS the histogram's key cap
refused, not keys.

Neither table has a ``tenant_id``: like the other outbound-budget tables they
are fleet-global, and readers scope the counts by ``(resource,
installation_id)``. Coverage describes processes and names no repository.

## Retention

The paired qontinui-coord change (Phase 2, not written when this revision was
authored) sweeps both tables on ``day``, which is why each has an index on
``day`` alone. Until it deploys nothing writes either table.

## Two-repo ordering: this schema half lands FIRST

alembic in qontinui-web is the sole author of ``coord.*`` schema (served policy
``production-and-cost`` ``alembic-sole-authorship``).

## Safety

Additive: two ``CREATE TABLE IF NOT EXISTS`` on new names, one index each, and
``COMMENT ON``. No existing table is touched. ``downgrade`` drops only what
``upgrade`` created.

## Head choice

``down_revision`` is the single alembic head on ``origin/main`` at authoring
time (``scripts/ci/count_alembic_heads.py``: ``HEAD_COUNT=1``,
``HEAD=coord_foldhist_01_dossier_head_history``, 2026-12-24).
"""

from collections.abc import Sequence

from alembic import op

revision: str = "outbound_call_daily_01"
down_revision: str | Sequence[str] | None = "coord_foldhist_01_dossier_head_history"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create both tables, their ``day`` indexes, and document them. No rows."""
    op.execute("CREATE SCHEMA IF NOT EXISTS coord")
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.outbound_call_daily (
            id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            dependency         TEXT NOT NULL,
            day                DATE NOT NULL,
            installation_id    TEXT NOT NULL,
            resource           TEXT NOT NULL,
            template           TEXT NOT NULL,
            method             TEXT NOT NULL,
            class              TEXT NOT NULL,
            outcome            TEXT NOT NULL,
            cache_mode         TEXT NOT NULL,
            caller             TEXT NOT NULL,
            call_count         BIGINT NOT NULL,
            first_observed_at  TIMESTAMPTZ NOT NULL,
            last_observed_at   TIMESTAMPTZ NOT NULL,
            CONSTRAINT outbound_call_daily_key_uq
                UNIQUE (dependency, day, installation_id, resource, template,
                        method, class, outcome, cache_mode, caller),
            CONSTRAINT ck_outbound_call_daily_call_count_pos
                CHECK (call_count > 0)
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_outbound_call_daily_day
            ON coord.outbound_call_daily (day)
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.outbound_call_coverage (
            id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            dependency          TEXT NOT NULL,
            replica_id          UUID NOT NULL,
            day                 DATE NOT NULL,
            process_started_at  TIMESTAMPTZ NOT NULL,
            present_from        TIMESTAMPTZ NULL,
            present_until       TIMESTAMPTZ NULL,
            first_fold_at       TIMESTAMPTZ NULL,
            last_fold_at        TIMESTAMPTZ NULL,
            carried_from        TIMESTAMPTZ NULL,
            fold_seq            BIGINT NOT NULL DEFAULT 0,
            fold_count          BIGINT NOT NULL DEFAULT 0,
            calls_dropped       BIGINT NOT NULL DEFAULT 0,
            CONSTRAINT outbound_call_coverage_replica_day_uq
                UNIQUE (dependency, replica_id, day),
            CONSTRAINT ck_outbound_call_coverage_fold_seq_nonneg
                CHECK (fold_seq >= 0)
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_outbound_call_coverage_day
            ON coord.outbound_call_coverage (day)
        """
    )

    # Document the tables. Each statement is a complete static literal.
    op.execute(
        """
        COMMENT ON TABLE coord.outbound_call_daily IS
            'Coord''s outbound calls per UTC day and attribution key. call_count is increments summed over processes: every replica adds its own, none replaces another''s. An absent row is UNKNOWN, not zero, unless coord.outbound_call_coverage shows the day was recorded. Plan 2026-12-24-coord-keeps-daily-github-call-counts-per-template-across-replicas.'
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.outbound_call_coverage IS
            'Which coord processes recorded outbound calls on which UTC day: one row per (dependency, replica_id, day). A row with null first_fold_at/last_fold_at is a process that was present and never folded, so its day is incomplete. A day with no row was not recorded: its counts are UNKNOWN, not zero. Counts in coord.outbound_call_daily are increments summed over these processes. Plan 2026-12-24-coord-keeps-daily-github-call-counts-per-template-across-replicas.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.outbound_call_coverage.fold_seq IS
            'Sequence of the last batch this process committed to this day; 0 = none. Counts up for the life of the process and does not restart at midnight. The fold''s first statement advances it only when the batch''s sequence is greater, so a resent batch is applied once.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.outbound_call_coverage.calls_dropped IS
            'Calls (not keys) the in-process histogram''s key cap refused on this day. Above 0, the day''s counts are incomplete.'
        """
    )


def downgrade() -> None:
    """Drop both tables; their indexes and constraints go with them."""
    op.execute("DROP TABLE IF EXISTS coord.outbound_call_coverage")
    op.execute("DROP TABLE IF EXISTS coord.outbound_call_daily")
