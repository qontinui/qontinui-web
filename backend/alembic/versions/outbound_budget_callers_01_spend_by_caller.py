"""coord.outbound_budget_caller_windows — who spent each outbound budget window

Revision ID: outbound_budget_callers_01
Revises: coord_hooks_04_drop_attempt_audits
Create Date: 2027-01-02

Phase 2, step 1 of plan
``2026-12-22-the-swept-lane-memo-skips-about-half-its-reads-and-coord-keeps-no-per-caller-spend-across-a-leader-change``.

## Why

``coord.outbound_budget_windows`` (``outbound_budget_windows_01``) records how
far each rate-limit window was drawn down, not which coord call site drew it.
``coord.outbound_budget_observations.caller_breakdown`` keeps only the latest
per-caller breakdown per bucket, counted since that process started and then
overwritten. A deploy or a leader change ends the series, so a 24 h reading by
caller cannot be made.

## Shape

One row per ``(dependency, resource, reset_at, caller, replica_id)``:

* ``dependency`` / ``resource`` / ``reset_at`` are the same window key as
  ``coord.outbound_budget_windows``, so the two tables join on it. ``reset_at``
  is the reset each RESPONSE carried, not the window live when the row was
  written: one bucket can have two live windows at once.
* ``caller`` is coord's static spend label. The reserved caller ``_fold`` carries
  no spend: its observed span says when that replica's fold ran, which tells a
  caller that made no call from a fold that did not run.
* ``replica_id`` is the writing process's id, new on every start.
* ``charged`` / ``not_modified`` are that process's CUMULATIVE totals for the
  window. The writer keeps the greater value on conflict, so a retried write
  cannot count twice; a reader sums over ``replica_id``.

``id`` is a surrogate identity primary key: the replica identity the
logical-replication guard requires, and the key coord's batched prune deletes by.
No ``tenant_id``: like the two budget tables beside it, this is fleet-global and
readers scope it by the installation id in ``resource``.

## Retention

The paired qontinui-coord change registers a 90 day sweep on
``last_observed_at``, which is indexed for it. Nothing writes the table before
that change deploys.

## Two-repo ordering: this half lands FIRST

It must be applied before the coord build that writes the table serves (served
policy ``production-and-cost`` ``alembic-sole-authorship``).

## Safety

Additive: one new table and one index on it. No existing table is touched.
``downgrade`` drops only what ``upgrade`` created.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "outbound_budget_callers_01"
down_revision: str | Sequence[str] | None = "coord_hooks_04_drop_attempt_audits"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create the per-caller rollup and its retention index. No rows."""
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.outbound_budget_caller_windows (
            id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            dependency         TEXT NOT NULL,
            resource           TEXT NOT NULL,
            reset_at           TIMESTAMPTZ NOT NULL,
            caller             TEXT NOT NULL,
            replica_id         UUID NOT NULL,
            charged            BIGINT NOT NULL DEFAULT 0,
            not_modified       BIGINT NOT NULL DEFAULT 0,
            first_observed_at  TIMESTAMPTZ NOT NULL,
            last_observed_at   TIMESTAMPTZ NOT NULL,
            CONSTRAINT outbound_budget_caller_windows_key_uq
                UNIQUE (dependency, resource, reset_at, caller, replica_id),
            CONSTRAINT ck_outbound_budget_caller_windows_nonneg
                CHECK (charged >= 0 AND not_modified >= 0),
            CONSTRAINT ck_outbound_budget_caller_windows_span_ordered
                CHECK (first_observed_at <= last_observed_at)
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_outbound_budget_caller_windows_last_observed
            ON coord.outbound_budget_caller_windows (last_observed_at)
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.outbound_budget_caller_windows IS
            'Outbound calls by coord call site, per rate-limit window and per coord process. Cumulative totals: sum over replica_id. The reserved caller _fold carries no spend; its observed span is that process''s coverage. Plan 2026-12-22-the-swept-lane-memo-skips-about-half-its-reads-and-coord-keeps-no-per-caller-spend-across-a-leader-change.'
        """
    )


def downgrade() -> None:
    """Drop the table; its index and constraints go with it."""
    op.execute("DROP TABLE IF EXISTS coord.outbound_budget_caller_windows")
