"""coord.data_truth_transitions + coord.data_truth_eval_hourly — verdict history

Revision ID: coord_data_truth_events_01
Revises: acctwin_01_account_window_session_events
Create Date: 2026-12-26

Phase 1 of plan
``qontinui-dev-notes/plans/2026-12-24-nobody-can-say-how-long-a-row-invariant-stayed-broken-or-how-often-its-check-went-unread.md``,
**schema only**. The writers are that plan's Phases 2 and 3 and the read its
Phase 4, all ``qontinui-coord`` PRs that land after this one. Nothing reads or
writes these tables until then.

What a row is
=============
``coord.data_truth_transitions`` — one row each time a subject's verdict
changes. A subject is what carries a verdict: a roster invariant, one claim or
one gate. ``unresolved`` (the check could not be read) is a state like the
others, so a blind spell has a start row and an end row.

``coord.data_truth_eval_hourly`` — one row per tenant, count, observer and
hour: how often the count was read, how the reads ended and how long they took.

Neither table holds a count, a threshold or a stored value, on purpose (plan
D4): these tables say THAT a verdict changed, never what the number was. Do not
add such a column.

Columns that are easy to misread
================================
* ``from_state = 'unread'`` — a baseline row: the first sighting of a subject,
  or the first after it was ``retired``. The episode it opens has an UNKNOWN
  start. ``to_state = 'retired'`` — the subject stopped being observed: its
  episode is censored, not ended. ``retired`` is never a ``from_state``.
* ``subject_key`` — the roster id; ``<kind>/<name>/<claim_id>`` for a claim;
  the gate id for a gate. ``count_id`` is the count the verdict is computed
  from; two claims can share one count and hold different verdicts.
* ``reason`` — the evaluator's error kind, NULL unless ``to_state`` is
  ``unresolved``. An unresolved row MAY have no reason: not every unresolved
  claim comes from an evaluator error. A writer must store NULL for a kind this
  revision does not list, or the CHECK refuses the row and the change of
  verdict is lost.
* ``support_class`` — whether the population behind the reading was empty; NULL
  where the observer has no such notion.
* the hourly row — NO row means the hour is unread (UNKNOWN); a row of zeros
  means the writer was up and the count was not read; ``covered_secs`` under
  3600 means the writer was up for part of the hour.
* ``evaluations`` may exceed ``resolved`` plus the ten ``failed_*`` counters:
  the remainder is reads that failed with an error kind newer than this
  revision. The CHECK refuses only the reverse.
* ``memo_hits`` — answers served from the claims pass's memo. They are not
  evaluations and are counted nowhere else.
* ``failed_no_tenant`` — kept so that every error kind has a column. The key
  needs a tenant, so a read made with no tenant at all has no row here.

The ten error kinds are ``ErrorKind::code`` in qontinui-coord
``crates/coord/src/count_query/eval.rs``, read at ``9ccc414af``.

What the hourly writer must do
==============================
Two processes can write one hour (a restart, a leader change), so its flush
ADDS to the row, takes ``GREATEST`` for ``duration_ms_max`` and must cap
``covered_secs`` at 3600 (``LEAST``). Postgres applies the CHECKs to the
proposed row BEFORE it resolves the conflict, so each flush must be valid by
itself: ``duration_ms_max`` is the maximum since the last flush, never the hour
so far, and ``covered_secs`` is capped in ``VALUES`` as well as in
``DO UPDATE``.

``covered_secs`` adds up only where the writers do not overlap, as with the
leader-gated passes. For ``on_demand``, which every replica serves, it is a sum
over replicas and does not show that the hour was covered.

Retention
=========
400 days for both tables (plan D6), by a coord sweep that is the plan's Phase
5. It keeps two transition rows whatever their age: a subject's newest row,
which the writer reloads, and the opening row of an open episode. No foreign key to ``coord.gates``: a row must outlive the gate it names.

No row-level security and no GRANT, like ``coord.dossier_head_history``, the
newest tenant-scoped ``coord.*`` table on the head. Policies arrive per wave
through the ``coordrls`` revisions.

Indexes
=======
``idx_data_truth_transitions_subject_at`` serves one subject's history and the
writer's reload of the newest row per subject. ``id`` breaks ties in ``at``.
``idx_data_truth_transitions_at`` and ``idx_data_truth_eval_hourly_hour`` serve
the retention sweep, which deletes by age across all tenants; they are built
here because the tables are still empty.

Each is a static ``CREATE INDEX CONCURRENTLY IF NOT EXISTS`` inside
``op.get_context().autocommit_block()``, the form coord's merge-train migration
classifier admits without a new-table claim. ``autocommit_block`` commits the
transaction ``env.py`` opened, so the tables are durable before the build
starts. A KILLED concurrent build leaves an INVALID index that
``IF NOT EXISTS`` would then skip — check ``pg_index.indisvalid``,
``DROP INDEX`` and re-run.

No ``lock_timeout``: every statement creates a NEW object, so nothing queues
behind a lock held on a populated table.

Idempotency and deploy ordering
===============================
``IF NOT EXISTS`` / ``IF EXISTS`` throughout, constraints inline so they ride
the table's guard. Served policy ``production-and-cost``
``alembic-sole-authorship``: this revision lands and deploys before any coord
code that touches the tables.

Hand-written: ``alembic revision --autogenerate`` is banned in this repo.
``down_revision`` is the local head at authoring time; coord re-points it at
land time if the head moves.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "coord_data_truth_events_01"
down_revision: str | Sequence[str] | None = "acctwin_01_account_window_session_events"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create both tables, their comments and their indexes."""
    # Kept for the same collision-safety reason every sibling coord.*
    # revision keeps it.
    op.execute("CREATE SCHEMA IF NOT EXISTS coord")

    # 1. One row per change of verdict (plan D1).
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.data_truth_transitions (
            id             BIGINT GENERATED ALWAYS AS IDENTITY,
            tenant_id      UUID NOT NULL,
            subject_kind   TEXT NOT NULL,
            subject_key    TEXT NOT NULL,
            count_id       TEXT NOT NULL,
            observer       TEXT NOT NULL,
            from_state     TEXT NOT NULL,
            to_state       TEXT NOT NULL,
            reason         TEXT NULL,
            support_class  TEXT NULL,
            at             TIMESTAMPTZ NOT NULL DEFAULT now(),

            CONSTRAINT data_truth_transitions_pkey PRIMARY KEY (id),

            CONSTRAINT ck_data_truth_transitions_subject_kind
                CHECK (subject_kind IN ('roster', 'claim', 'gate')),

            CONSTRAINT ck_data_truth_transitions_observer
                CHECK (observer IN
                       ('reading_pass', 'claims_pass', 'gate_sweep')),

            CONSTRAINT ck_data_truth_transitions_from_state
                CHECK (from_state IN
                       ('unread', 'clean', 'violated', 'unresolved')),

            CONSTRAINT ck_data_truth_transitions_to_state
                CHECK (to_state IN
                       ('clean', 'violated', 'unresolved', 'retired')),

            CONSTRAINT ck_data_truth_transitions_state_changes
                CHECK (from_state <> to_state),

            CONSTRAINT ck_data_truth_transitions_reason_only_unresolved
                CHECK (reason IS NULL OR to_state = 'unresolved'),

            CONSTRAINT ck_data_truth_transitions_reason
                CHECK (reason IS NULL OR reason IN
                       ('no_tenant', 'pool_unavailable', 'statement_timeout',
                        'query_failed', 'undefined_result', 'out_of_range',
                        'arg_not_in_tenant', 'arg_invalid',
                        'fleet_scope_withheld', 'computed_unsupported')),

            CONSTRAINT ck_data_truth_transitions_support_class
                CHECK (support_class IS NULL OR support_class IN
                       ('empty', 'non_empty', 'unknown'))
        )
        """
    )

    # 2. One row per tenant, count, observer and hour (plan D2).
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.data_truth_eval_hourly (
            tenant_id                    UUID NOT NULL,
            count_id                     TEXT NOT NULL,
            observer                     TEXT NOT NULL,
            hour                         TIMESTAMPTZ NOT NULL,
            evaluations                  BIGINT NOT NULL DEFAULT 0,
            resolved                     BIGINT NOT NULL DEFAULT 0,
            failed_no_tenant             BIGINT NOT NULL DEFAULT 0,
            failed_pool_unavailable      BIGINT NOT NULL DEFAULT 0,
            failed_statement_timeout     BIGINT NOT NULL DEFAULT 0,
            failed_query_failed          BIGINT NOT NULL DEFAULT 0,
            failed_undefined_result      BIGINT NOT NULL DEFAULT 0,
            failed_out_of_range          BIGINT NOT NULL DEFAULT 0,
            failed_arg_not_in_tenant     BIGINT NOT NULL DEFAULT 0,
            failed_arg_invalid           BIGINT NOT NULL DEFAULT 0,
            failed_fleet_scope_withheld  BIGINT NOT NULL DEFAULT 0,
            failed_computed_unsupported  BIGINT NOT NULL DEFAULT 0,
            memo_hits                    BIGINT NOT NULL DEFAULT 0,
            duration_ms_sum              BIGINT NOT NULL DEFAULT 0,
            duration_ms_max              BIGINT NOT NULL DEFAULT 0,
            covered_secs                 INTEGER NOT NULL,

            CONSTRAINT data_truth_eval_hourly_pkey
                PRIMARY KEY (tenant_id, count_id, observer, hour),

            CONSTRAINT ck_data_truth_eval_hourly_observer
                CHECK (observer IN
                       ('reading_pass', 'claims_pass', 'gate_sweep',
                        'gate_progress', 'on_demand')),

            -- In UTC, so the check does not depend on the session's zone.
            CONSTRAINT ck_data_truth_eval_hourly_whole_hour
                CHECK (date_trunc('hour', hour AT TIME ZONE 'UTC')
                       = hour AT TIME ZONE 'UTC'),

            CONSTRAINT ck_data_truth_eval_hourly_non_negative
                CHECK (LEAST(evaluations, resolved, failed_no_tenant,
                             failed_pool_unavailable,
                             failed_statement_timeout, failed_query_failed,
                             failed_undefined_result, failed_out_of_range,
                             failed_arg_not_in_tenant, failed_arg_invalid,
                             failed_fleet_scope_withheld,
                             failed_computed_unsupported, memo_hits,
                             duration_ms_sum, duration_ms_max) >= 0),

            -- Not an equality: a newer error kind has no column yet.
            CONSTRAINT ck_data_truth_eval_hourly_outcomes_within_evaluations
                CHECK (resolved + failed_no_tenant + failed_pool_unavailable
                       + failed_statement_timeout + failed_query_failed
                       + failed_undefined_result + failed_out_of_range
                       + failed_arg_not_in_tenant + failed_arg_invalid
                       + failed_fleet_scope_withheld
                       + failed_computed_unsupported <= evaluations),

            CONSTRAINT ck_data_truth_eval_hourly_max_within_sum
                CHECK (duration_ms_max <= duration_ms_sum),

            CONSTRAINT ck_data_truth_eval_hourly_covered_secs
                CHECK (covered_secs BETWEEN 0 AND 3600)
        )
        """
    )

    # 3. What an absent row means, and the retention, on the objects themselves.
    op.execute(
        """
        COMMENT ON TABLE coord.data_truth_transitions IS
        'One row each time a roster invariant, claim or gate changes verdict; unresolved is a state. Holds no count and no stored value, by design. Kept 400 days, except a subject''s newest row and the opening row of an open episode. Plan 2026-12-24-nobody-can-say-how-long-a-row-invariant-stayed-broken-or-how-often-its-check-went-unread (D1, D4, D6).'
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.data_truth_eval_hourly IS
        'How often a count was read in one hour, how the reads ended and how long they took. No row = unread (UNKNOWN); a row of zeros = idle; covered_secs under 3600 = a partial hour. Kept 400 days. Plan 2026-12-24-nobody-can-say-how-long-a-row-invariant-stayed-broken-or-how-often-its-check-went-unread (D2, D4, D6).'
        """
    )

    # 4. Static literals, CONCURRENTLY, in an autocommit_block: the form
    #    coord's classifier admits (docstring).
    with op.get_context().autocommit_block():
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                idx_data_truth_transitions_subject_at
            ON coord.data_truth_transitions
               (tenant_id, subject_kind, subject_key, at DESC, id DESC)
            """
        )
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                idx_data_truth_transitions_at
            ON coord.data_truth_transitions (at)
            """
        )
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                idx_data_truth_eval_hourly_hour
            ON coord.data_truth_eval_hourly (hour)
            """
        )


def downgrade() -> None:
    """Reverse: drop both tables; their indexes and constraints go with them.

    Destroys the recorded history. Nothing can rebuild it: no other record
    holds these transitions or tallies.
    """
    op.execute("DROP TABLE IF EXISTS coord.data_truth_eval_hourly")
    op.execute("DROP TABLE IF EXISTS coord.data_truth_transitions")
