"""coord.account_window_session_events + its readings — the session side of an account window

Revision ID: acctwin_01_account_window_session_events
Revises: plan_library_tenant_axis_01
Create Date: 2026-12-26

Phase 2 of plan
``2026-12-24-account-window-limit-stops-and-compactions-leave-no-series-the-twin-can-read``,
**schema only**. The writers are coord's ingest door (that plan's Phase 3), fed
by the runner (Phases 4 to 6), and coord's settler (Phase 7). Until they land
nothing reads or writes these tables.

What a row is
=============
``coord.account_window_session_events``: one fact the runner already holds
about a session and its account's usage window. ``kind`` is one of seven: a
limit stop, a stop deliberately left alone, a park, a continue in place, an
account move, an account pick, a compaction.

``coord.account_window_event_readings``: what coord's settler read from the
usage meter about one event, while the meter samples still exist. Its primary
key ``(event_id, reading)`` is the settler's idempotency key.

Rules the columns follow
========================
* **NULL is UNKNOWN.** No column defaults to a number. The columns every
  writer always knows are NOT NULL.
* **No free text.** Every token is CHECKed against a closed list
  (``window_family``, the entry's own word, against a pattern), and every
  identifier against a pattern with no path separator and no space. An account
  is a 64-hex key plus the kind of that key, so a label or a directory cannot
  be stored, and a device key is never mistaken for a hash.
* **A token coord does not know** is folded into ``other`` in ``reason``,
  ``release_reason``, ``unknown_reason`` and ``message_class``, and into
  ``unknown`` in ``population``, which is NOT NULL. An unknown ``kind`` or
  ``stage`` is rejected. In every other token column it is stored as NULL, and
  an unknown account key kind drops the key with it: the two are CHECKed as a
  pair.
* The database scopes ``stage``, ``reason``, ``trigger``, ``release_reason``,
  the wait-rule columns and the ranks to their kinds. Every other
  kind-specific column is scoped by its writer only.
* ``stage``, ``reason`` and ``trigger`` are shared by several kinds, so their
  CHECKs are per kind, and a kind that has no such vocabulary must leave the
  column NULL. ``stage`` is required where the kind has stages.
* Counts, sizes and ``secs_to_reset`` carry no sign CHECK (``secs_to_reset`` is
  negative once the reset has passed). coord drops a negative count to NULL
  before the write, as it does for ``coord.resource_pressure_stop_events``.
* ``window_family`` is the stop entry's own word; ``window_kind`` is coord's
  normalised value. A spend-cap stop names a weekly family but belongs to no
  window, so coord writes NULL there. That is coord's rule and is not CHECKed:
  a later fill-only write may learn ``message_class`` after ``window_kind``.

Where the vocabularies come from
================================
Read on qontinui-runner ``35482f1bf`` and kept in the runner's own spelling,
which is why some reasons are kebab-case; tokens the runner has no string for
are snake_case:

* park reasons: ``ParkReason::as_str``. The sibling plan's
  ``reset-within-cache-lifetime`` is absent because it has not landed; the
  phase that adds it extends the CHECK.
* skip reasons: ``SkipReason`` without ``Echoed`` (which writes no row), the
  handler's stand-down exits, and ``headless_no_recovery``.
* move reasons: the two refusals that carry a ``ParkReason``,
  ``identity_unresolved``, one token per ``MigrationRefusal`` and
  ``MigrateError`` arm, ``old_pane_closed`` for an abandoned move, and
  ``StallReason::as_str`` for a stalled one.
* ``pick_source``: ``ClaudeConfigDirSource::as_str``. ``selection_mode``:
  ``AccountSelectionMode``.
* ``reset_basis``: ``stop_entry`` for the reset the stop's own entry names,
  else the four ``ResetSource`` arms.
* ``message_class`` and the ``duration_ms`` column rest on the carrier census
  (qontinui-research#263): its R2 reads the spend cap from a typed field of the
  entry, and every boundary line it read carried a duration.

Lifetime
========
coord deletes events older than 400 days on ``occurred_at`` (Phase 3), which
is what the index on that column alone serves. Readings go with their event
through the foreign key. ``tenant_id`` and ``device_id`` carry no foreign key,
like the pressure-stop table: coord takes the tenant from the credential, and
a device row may be retired before its history.

Posture
=======
New tables only, ``IF NOT EXISTS`` / ``IF EXISTS`` throughout, constraints
inline so they ride the table's guard, one transaction, no lock on an existing
table. Served policy ``production-and-cost`` ``alembic-sole-authorship``: this
revision is applied before any coord code that touches the tables deploys.

A re-point is three coupled edits: ``down_revision``, the ``Revises:`` line
above, and ``_PARENT_REVISION_ID`` in ``tests/test_acctwin_01_migration.py``.

Hand-written: ``alembic revision --autogenerate`` is banned in this repo.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "acctwin_01_account_window_session_events"
down_revision: str | None = "plan_library_tenant_axis_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create both tables, their comments and the indexes in ONE transaction."""
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.account_window_session_events (
            event_id                  uuid         NOT NULL DEFAULT gen_random_uuid(),
            tenant_id                 uuid         NOT NULL,
            device_id                 uuid         NOT NULL,
            client_event_id           text         NOT NULL,
            kind                      text         NOT NULL,
            -- the runner's clock at the fact, and coord's at receipt
            occurred_at               timestamptz  NOT NULL,
            recorded_at               timestamptz  NOT NULL DEFAULT now(),
            claude_code_session_id    uuid,
            -- set where no harness session is known
            execution_ref             text,
            population                text         NOT NULL,
            account_key               text,
            account_key_kind          text,
            runner_build              text,
            runner_boot_at            timestamptz,
            emitter_level             integer      NOT NULL,
            dropped_before            integer,

            -- shared by several kinds; the vocabulary depends on kind
            stage                     text,
            reason                    text,
            trigger                   text,

            -- the stop itself, and the stop an answer row names
            stop_entry_id             text,
            thread                    text,
            hosted                    boolean,
            window_family             text,
            window_kind               text,
            message_class             text,
            reset_at                  timestamptz,
            reset_basis               text,
            read_via                  text,
            read_via_seen             text[],

            -- decision context of a skip, a park and a move
            secs_to_reset             bigint,
            probe                     text,
            usable_targets            integer,
            auto_migrate              boolean,
            auto_continue             boolean,

            -- park
            due_at                    timestamptz,
            due_basis                 text,
            release_reason            text,

            -- park and account_move: what the wait rule would have said
            would_wait                boolean,
            secs_since_last_response  bigint,
            last_turn_human           boolean,
            reset_came_as_named       boolean,

            -- re_entry
            outcome                   text,
            attempts                  integer,

            -- account_move
            move_kind                 text,
            from_account_key          text,
            from_account_key_kind     text,
            to_account_key            text,
            to_account_key_kind       text,
            model_carried             boolean,
            effort_carried            boolean,
            migrated_record_id        text,

            -- account_pick
            pick_source               text,
            selection_mode            text,
            candidates                integer,
            usable_candidates         integer,
            rank_by_reset             integer,
            rank_by_headroom          integer,

            -- compaction
            pre_size                  bigint,
            post_size                 bigint,
            duration_ms               bigint,
            boundary_entry_id         text,

            CONSTRAINT account_window_session_events_pkey PRIMARY KEY (event_id),
            CONSTRAINT uq_account_window_session_events_client_event
                UNIQUE (tenant_id, device_id, client_event_id),

            CONSTRAINT ck_account_window_session_events_kind
                CHECK (kind IN ('limit_stop', 'limit_skip', 'park', 're_entry',
                                'account_move', 'account_pick', 'compaction')),
            CONSTRAINT ck_account_window_session_events_population
                CHECK (population IN ('interactive', 'headless', 'unknown')),
            CONSTRAINT ck_account_window_session_events_emitter_level
                CHECK (emitter_level >= 1),
            CONSTRAINT ck_account_window_session_events_subject
                CHECK (claude_code_session_id IS NOT NULL OR execution_ref IS NOT NULL),

            CONSTRAINT ck_account_window_session_events_stage
                CHECK (CASE kind
                    WHEN 'park' THEN
                        stage IS NOT NULL
                        AND stage IN ('parked', 'reparked', 'released')
                    WHEN 'account_move' THEN
                        stage IS NOT NULL
                        AND stage IN ('held', 'completed', 'failed', 'abandoned',
                                      'skipped', 'stalled')
                    WHEN 'compaction' THEN
                        stage IS NOT NULL
                        AND stage IN ('started', 'completed', 'reopened')
                    ELSE stage IS NULL
                END),
            CONSTRAINT ck_account_window_session_events_reason
                CHECK (CASE kind
                    WHEN 'limit_skip' THEN
                        reason IN ('finished', 'transcript_unreadable',
                                   'continue_disabled', 'migrate_disabled',
                                   'no_other_account', 'migrated_since_stop',
                                   'disabled', 'gateway_declared',
                                   'mover_holds_session', 'account_unknown',
                                   'identity_unresolved', 'headless_no_recovery',
                                   'other')
                    WHEN 'park' THEN
                        reason IN ('probe-unknown', 'not-yet-reset',
                                   'auto-migrate-off', 'single-account',
                                   'migration-cap-reached', 'no-usable-target',
                                   'continue-retry', 'migration-nudge-wait',
                                   'other')
                    WHEN 'account_move' THEN
                        reason IN ('migration-cap-reached', 'no-usable-target',
                                   'identity_unresolved', 'in_flight',
                                   'already_moved', 'session_unknown',
                                   'session_closed', 'writer_changed',
                                   'migration_failed', 'spawn_failed',
                                   'cli_unavailable', 'respawn_died',
                                   'unconfirmed', 'old_pane_closed',
                                   'screen-unreadable', 'unrecognised-screen',
                                   'limit-wait-on-exhausted-account',
                                   'limit-wait-exhaustion-unknown',
                                   'esc-not-delivered', 'retry-gave-up',
                                   'submit-failed', 'other')
                    ELSE reason IS NULL
                END),
            CONSTRAINT ck_account_window_session_events_trigger
                CHECK (CASE kind
                    WHEN 're_entry' THEN trigger IN ('hint', 'reset_due', 'first_sight')
                    WHEN 'compaction' THEN trigger IN ('auto', 'manual', 'unknown')
                    ELSE trigger IS NULL
                END),
            CONSTRAINT ck_account_window_session_events_release_reason
                CHECK (release_reason IS NULL
                       OR (kind = 'park' AND stage IS NOT DISTINCT FROM 'released'
                           AND release_reason IN (
                               're_entered', 'resumed', 'already_answered', 'moved',
                               'gave_up', 'terminal_gone', 'session_ended',
                               'superseded', 'other'))),

            CONSTRAINT ck_account_window_session_events_thread
                CHECK (thread IN ('main', 'subagent', 'unknown')),
            CONSTRAINT ck_account_window_session_events_window_family
                CHECK (window_family ~ '^[a-z0-9_]{1,64}$'),
            CONSTRAINT ck_account_window_session_events_window_kind
                CHECK (window_kind IN ('weekly', 'weekly_model', 'five_hour')),
            CONSTRAINT ck_account_window_session_events_message_class
                CHECK (message_class IN ('weekly_limit', 'hour_limit', 'spend_limit',
                                         'other', 'unread')),
            CONSTRAINT ck_account_window_session_events_reset_basis
                CHECK (reset_basis IN ('stop_entry', 'seven_day_probe',
                                       'five_hour_probe', 'banner', 'floor')),
            CONSTRAINT ck_account_window_session_events_read_via
                CHECK (read_via IN ('handler', 'watcher', 'exit_tail', 'replay')),
            CONSTRAINT ck_account_window_session_events_read_via_seen
                CHECK (read_via_seen <@ ARRAY['handler', 'watcher', 'exit_tail',
                                              'replay']::text[]),
            CONSTRAINT ck_account_window_session_events_stop_has_entry
                CHECK (kind <> 'limit_stop' OR stop_entry_id IS NOT NULL
                       OR read_via IS NOT DISTINCT FROM 'exit_tail'),
            CONSTRAINT ck_account_window_session_events_probe
                CHECK (probe IN ('unknown', 'exhausted', 'usable')),
            CONSTRAINT ck_account_window_session_events_due_basis
                CHECK (due_basis IN ('stop_reset', 'probe_reset', 'no_reset_default',
                                     'probe_unknown_backoff', 'nudge_window',
                                     'refusal_cap', 'reentry_retry',
                                     'continue_retry')),

            CONSTRAINT ck_account_window_session_events_wait_rule_scope
                CHECK (kind IN ('park', 'account_move')
                       OR num_nonnulls(would_wait, secs_since_last_response,
                                       last_turn_human, reset_came_as_named) = 0),
            CONSTRAINT ck_account_window_session_events_since_response
                CHECK (secs_since_last_response >= 0),

            CONSTRAINT ck_account_window_session_events_outcome
                CHECK (outcome IN ('continued', 'gave_up')),
            CONSTRAINT ck_account_window_session_events_move_kind
                CHECK (move_kind IN ('resume', 'relaunch')),
            CONSTRAINT ck_account_window_session_events_pick_source
                CHECK (pick_source IN (
                    'request_override', 'picked_for_this_spawn',
                    'least_usage_resolved', 'least_usage_config_dir_fallback',
                    'manual_config_dir', 'rejected_no_credentials', 'unconfigured',
                    'model_gateway')),
            CONSTRAINT ck_account_window_session_events_selection_mode
                CHECK (selection_mode IN (
                    'manual', 'least_usage', 'highest_expected_usage',
                    'weighted_random', 'alternating_handoff')),
            CONSTRAINT ck_account_window_session_events_rank_scope
                CHECK (kind = 'account_pick'
                       OR num_nonnulls(rank_by_reset, rank_by_headroom) = 0),
            -- a rank with no candidate count is refused, not passed as unknown
            CONSTRAINT ck_account_window_session_events_rank_by_reset
                CHECK (rank_by_reset IS NULL
                       OR (candidates IS NOT NULL
                           AND rank_by_reset BETWEEN 1 AND candidates)),
            CONSTRAINT ck_account_window_session_events_rank_by_headroom
                CHECK (rank_by_headroom IS NULL
                       OR (candidates IS NOT NULL
                           AND rank_by_headroom BETWEEN 1 AND candidates)),

            CONSTRAINT ck_account_window_session_events_account_key
                CHECK (account_key ~ '^[0-9a-f]{64}$'),
            CONSTRAINT ck_account_window_session_events_account_key_kind
                CHECK (account_key_kind IN ('hash', 'device_key')),
            CONSTRAINT ck_account_window_session_events_account_paired
                CHECK ((account_key IS NULL) = (account_key_kind IS NULL)),
            CONSTRAINT ck_account_window_session_events_from_account_key
                CHECK (from_account_key ~ '^[0-9a-f]{64}$'),
            CONSTRAINT ck_account_window_session_events_from_account_key_kind
                CHECK (from_account_key_kind IN ('hash', 'device_key')),
            CONSTRAINT ck_account_window_session_events_from_account_paired
                CHECK ((from_account_key IS NULL) = (from_account_key_kind IS NULL)),
            CONSTRAINT ck_account_window_session_events_to_account_key
                CHECK (to_account_key ~ '^[0-9a-f]{64}$'),
            CONSTRAINT ck_account_window_session_events_to_account_key_kind
                CHECK (to_account_key_kind IN ('hash', 'device_key')),
            CONSTRAINT ck_account_window_session_events_to_account_paired
                CHECK ((to_account_key IS NULL) = (to_account_key_kind IS NULL)),

            CONSTRAINT ck_account_window_session_events_client_event_id
                CHECK (client_event_id ~ '^[A-Za-z0-9._:+-]{1,200}$'),
            CONSTRAINT ck_account_window_session_events_execution_ref
                CHECK (execution_ref ~ '^[A-Za-z0-9._:+-]{1,200}$'),
            CONSTRAINT ck_account_window_session_events_stop_entry_id
                CHECK (stop_entry_id ~ '^[A-Za-z0-9._:+-]{1,200}$'),
            CONSTRAINT ck_account_window_session_events_boundary_entry_id
                CHECK (boundary_entry_id ~ '^[A-Za-z0-9._:+-]{1,200}$'),
            CONSTRAINT ck_account_window_session_events_migrated_record_id
                CHECK (migrated_record_id ~ '^[A-Za-z0-9._:+-]{1,200}$'),
            CONSTRAINT ck_account_window_session_events_runner_build
                CHECK (runner_build ~ '^[A-Za-z0-9._:+-]{1,200}$')
        )
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.account_window_session_events IS
            'One row per limit stop, skip, park, re-entry, account move, account '
            'pick or compaction of a session (plan '
            '2026-12-24-account-window-limit-stops-and-compactions-leave-no-series-'
            'the-twin-can-read). Written by coord; tenant taken from the credential; '
            'alembic authors the DDL. A NULL is UNKNOWN, never zero. Accounts are '
            'keyed digests, never labels or paths. Idempotent on (tenant_id, '
            'device_id, client_event_id).'
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_account_window_session_events_tenant_occurred
            ON coord.account_window_session_events (tenant_id, occurred_at DESC)
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_account_window_session_events_tenant_kind_occurred
            ON coord.account_window_session_events (tenant_id, kind, occurred_at DESC)
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_account_window_session_events_session_occurred
            ON coord.account_window_session_events
               (tenant_id, device_id, claude_code_session_id, occurred_at)
        """
    )
    # Only a hash joins one account across devices.
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_account_window_session_events_account_occurred
            ON coord.account_window_session_events
               (tenant_id, account_key, occurred_at DESC)
            WHERE account_key IS NOT NULL AND account_key_kind = 'hash'
        """
    )
    # The 400-day prune deletes on occurred_at alone, which no index above serves.
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_account_window_session_events_occurred_at
            ON coord.account_window_session_events (occurred_at)
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.account_window_event_readings (
            event_id                uuid              NOT NULL,
            reading                 text              NOT NULL,
            state                   text              NOT NULL,
            unknown_reason          text,
            -- a move reading: the rise in points; the park reading: a share
            value                   double precision,
            sample_count            integer,
            settle_version          integer           NOT NULL,
            settled_at              timestamptz       NOT NULL DEFAULT now(),
            -- move readings only: what the model's P-IC-3 compares
            rose                    boolean,
            week_pairs              integer,
            week_pairs_rose         integer,
            bracket_secs            double precision,
            week_pairs_median_secs  double precision,
            CONSTRAINT account_window_event_readings_pkey
                PRIMARY KEY (event_id, reading),
            CONSTRAINT fk_account_window_event_readings_event
                FOREIGN KEY (event_id)
                REFERENCES coord.account_window_session_events (event_id)
                ON DELETE CASCADE,
            CONSTRAINT ck_account_window_event_readings_reading
                CHECK (reading IN ('move_rise_weekly', 'move_rise_five_hour',
                                   'park_usable_other_share')),
            CONSTRAINT ck_account_window_event_readings_state
                CHECK (state IN ('measured', 'unknown')),
            CONSTRAINT ck_account_window_event_readings_unknown_reason
                CHECK (unknown_reason IN ('no_sample_before', 'no_sample_after',
                                          'reset_in_bracket', 'account_unmatched',
                                          'samples_expired', 'owner_unresolved',
                                          'other')),
            -- an unknown reading is never stored as a value
            CONSTRAINT ck_account_window_event_readings_state_value
                CHECK (CASE state
                    WHEN 'measured' THEN value IS NOT NULL AND unknown_reason IS NULL
                    WHEN 'unknown' THEN value IS NULL AND unknown_reason IS NOT NULL
                    ELSE true
                END),
            -- NaN would pass as a value and poison every average over it
            CONSTRAINT ck_account_window_event_readings_value_finite
                CHECK (value NOT IN ('NaN', 'Infinity', '-Infinity'))
        )
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.account_window_event_readings IS
            'What coord''s settler read from the usage meter about one '
            'coord.account_window_session_events row. An unknown reading carries a '
            'reason and no value, never zero. Deleted with its event.'
        """
    )


def downgrade() -> None:
    """Drop both tables, readings first. The recorded events do not return."""
    op.execute("DROP TABLE IF EXISTS coord.account_window_event_readings")
    op.execute("DROP TABLE IF EXISTS coord.account_window_session_events")
