"""coord.harness_* — the configuration each agent session actually ran with

Revision ID: coord_harness_01
Revises: coord_foldhist_01_dossier_head_history
Create Date: 2026-12-24

Phase 4 of plan
``2026-12-09-the-twin-cannot-say-what-configuration-a-session-ran-with``,
**schema only**. The first reader and writer is that plan's Phase 5 (coord),
which lands after this revision is applied (served policy
``production-and-cost`` ``alembic-sole-authorship``).

What this adds
==============

* ``coord.session_census.cli_version`` / ``first_seen_at`` — the CLI version
  each live session runs, and when its ``(session_id, pid)`` was first seen.
* ``coord.session_census_device.declared_host`` / ``declared_host_dropped`` —
  the configuration the host declares, as the runner reports it.
* ``coord.harness_segments`` — an append-only log of what the runner observed,
  one row per EMISSION. A segment is one interval of constant configuration on
  a session's main thread; it is emitted repeatedly while open, and the newest
  emission per ``(claude_code_session_id, segment_key)`` is its state (plan D2).
* ``coord.harness_verdicts`` — the declared-vs-actual comparison, stored when
  its segment arrives because some declared sources keep no history (plan D2).
* ``coord.harness_coverage_samples`` — per device, how many live sessions had a
  current emission. Counts only: no tenant's content enters it.

Columns that are easy to misread
================================

* ``segment_key`` / ``through_offset`` — byte offsets into the session's main
  transcript, not ordinals.
* Every nullable component (``cli_version``, ``model_served``, ``effort``,
  ``ultracode``, ``permission_mode``, ``tool_digest``) — NULL means "not
  observed", never "off" or "default".
* ``first_seen_at`` — coord's clock. Until coord's Phase 5 carries it over,
  every census post deletes and re-inserts the device's rows, so it reads the
  LAST post, not first sight. A session already running when Phase 5 deploys
  keeps a time later than its true first sight for as long as it lives.
* ``declared_host`` — ``coord_session_census_01`` states that no environment
  value but ``tmux_pane`` is captured. Phase 6 makes one exception here: the
  validated LEVEL of ``CLAUDE_CODE_EFFORT_LEVEL``, never any other value. Its
  size CHECK measures jsonb's own text rendering,
  which spaces ``:`` and ``,`` and is therefore LONGER than compact JSON. The
  writer must bound that same rendering (or leave headroom), or an object it
  accepted here fails the device's whole snapshot.
* ``d3_outcome`` — normally derived from ``drift_class``; the one exception is
  the safety override, whose reason is ``outcome_override_reason`` (plan D5).
* ``unresolved_sessions`` / ``sdk_cli_sessions`` — counted beside
  ``live_sessions``, never inside it.

No foreign keys. ``device_id`` and ``tenant_id`` follow the census convention
(an ingest must not fail on resolution), and ``emission_id`` names a
``harness_segments`` row that coord's compaction deletes together with its
verdicts. No row-level security and no GRANT, like the sibling
``coord_foldhist_01_dossier_head_history``.

Locks
=====

Every runner census post rewrites both census tables, so the ALTERs run under
``SET LOCAL lock_timeout`` and take the locks in the order coord's ingest does
(device row first, then sessions), so the two cannot deadlock. Coord's READS
name the tables the other way round, so one can still deadlock with this; if
this side is the one aborted, it rolls back whole and a re-run is safe.

``first_seen_at`` is ``NOT NULL DEFAULT now()``. ``now()`` is STABLE, so
PostgreSQL >= 11 evaluates it once and stores it in the catalog: no row is
rewritten (the migration test pins the unchanged filenode). coord's migration
classifier refuses every function-call default because a lexer cannot prove
volatility; that column is alone in its statement so the refusal names only it.
A quoted ``'now'`` literal would pass the classifier and be WRONG: it freezes
at migration time.

The indexes are built ``CONCURRENTLY`` in an ``autocommit_block``, the form the
classifier admits. That block commits first, which also releases the census
locks. A KILLED build leaves an INVALID index that ``IF NOT EXISTS`` would then
skip: check ``pg_index.indisvalid``, remove it by hand and re-run.

Hand-written: ``alembic revision --autogenerate`` is banned in this repo.
``down_revision`` is the head at authoring time; coord re-points it at land
time if the head moves.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "coord_harness_01"
down_revision: str | Sequence[str] | None = "coord_foldhist_01_dossier_head_history"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Widen the census and create the three harness tables. Idempotent."""
    op.execute("SET LOCAL lock_timeout = '5s'")

    # 1. The census. Device table first: coord's ingest locks in that order.
    op.execute(
        """
        ALTER TABLE coord.session_census_device
            ADD COLUMN IF NOT EXISTS declared_host JSONB NULL
                CONSTRAINT ck_session_census_device_declared_host_size
                CHECK (octet_length(declared_host::text) <= 16384),
            ADD COLUMN IF NOT EXISTS declared_host_dropped TEXT NULL
                CONSTRAINT ck_session_census_device_declared_host_dropped
                CHECK (declared_host_dropped IN ('oversize'))
        """
    )
    op.execute(
        """
        ALTER TABLE coord.session_census
            ADD COLUMN IF NOT EXISTS cli_version TEXT NULL
                CONSTRAINT ck_session_census_cli_version_length
                CHECK (char_length(cli_version) <= 64)
        """
    )
    # Alone in its statement: see "Locks" in the docstring.
    op.execute(
        """
        ALTER TABLE coord.session_census
            ADD COLUMN IF NOT EXISTS first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
        """
    )

    # 2. One row per emission of a segment (plan D2).
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.harness_segments (
            id                      BIGSERIAL PRIMARY KEY,
            tenant_id               UUID NOT NULL,
            device_id               UUID NOT NULL,
            claude_code_session_id  UUID NOT NULL,
            segment_key             BIGINT NOT NULL,
            through_offset          BIGINT NOT NULL,
            start_unknown           BOOLEAN NOT NULL DEFAULT false,
            emitted_at              TIMESTAMPTZ NOT NULL,
            started_at              TIMESTAMPTZ NOT NULL,
            -- NULL while the segment is open.
            ended_at                TIMESTAMPTZ NULL,
            received_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
            harness_kind            TEXT NOT NULL,
            entrypoint              TEXT NULL,
            cli_version             TEXT NULL,
            model_served            TEXT NULL,
            effort                  TEXT NULL,
            ultracode               BOOLEAN NULL,
            permission_mode         TEXT NULL,
            tool_digest             TEXT NULL,
            boundary                TEXT NOT NULL,
            counts                  JSONB NOT NULL,
            components              JSONB NOT NULL,
            terminal_id             TEXT NULL,
            reader_build            TEXT NOT NULL,
            source_key              TEXT NOT NULL,

            CONSTRAINT uq_harness_segments_tenant_source_key
                UNIQUE (tenant_id, source_key),

            CONSTRAINT ck_harness_segments_segment_key
                CHECK (segment_key >= 0),

            CONSTRAINT ck_harness_segments_through_offset
                CHECK (through_offset >= segment_key),

            CONSTRAINT ck_harness_segments_started_before_ended
                CHECK (started_at <= ended_at),

            CONSTRAINT ck_harness_segments_boundary
                CHECK (boundary IN (
                    'start', 'fallback', 'model_change', 'effort_change',
                    'ultracode_enter', 'ultracode_exit', 'resume_binary',
                    'permission_change', 'settings_change', 'tool_delta',
                    'overflow', 'end'))
        )
        """
    )

    # 3. The comparison, stored when its segment arrives (plan D2, D5).
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.harness_verdicts (
            id                       BIGSERIAL PRIMARY KEY,
            tenant_id                UUID NOT NULL,
            claude_code_session_id   UUID NOT NULL,
            emission_id              BIGINT NOT NULL,
            segment_key              BIGINT NOT NULL,
            evaluated_at             TIMESTAMPTZ NOT NULL,
            drift_class              TEXT NOT NULL,
            subclasses               TEXT[] NOT NULL,
            d3_outcome               TEXT NOT NULL,
            outcome_override_reason  TEXT NULL,
            coverage                 DOUBLE PRECISION NOT NULL,
            staleness_seconds        INTEGER NULL,
            declared_digest          TEXT NOT NULL,
            declared                 JSONB NOT NULL,
            components               JSONB NOT NULL,
            trigger                  TEXT NOT NULL,

            -- coord twin_verdict.rs, CanonicalDriftClass::as_str.
            CONSTRAINT ck_harness_verdicts_drift_class
                CHECK (drift_class IN (
                    'none', 'benign_add', 'pending', 'in_place',
                    'active_negation', 'divergent', 'unknown')),

            CONSTRAINT ck_harness_verdicts_outcome_override
                CHECK (outcome_override_reason IS NULL
                       OR (drift_class = 'in_place'
                           AND d3_outcome = 'Contradiction')),

            CONSTRAINT ck_harness_verdicts_coverage
                CHECK (coverage >= 0 AND coverage <= 1),

            CONSTRAINT ck_harness_verdicts_trigger
                CHECK (trigger IN ('segment', 'declared_late', 'recheck'))
        )
        """
    )

    # 4. Per-device coverage, sampled at census ingest (plan D2).
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.harness_coverage_samples (
            device_id            UUID NOT NULL,
            sampled_at           TIMESTAMPTZ NOT NULL,
            -- The ingesting credential's tenant: information only.
            ingest_tenant_id     UUID NULL,
            live_sessions        INTEGER NOT NULL,
            observed_sessions    INTEGER NOT NULL,
            sdk_cli_sessions     INTEGER NOT NULL,
            unresolved_sessions  INTEGER NOT NULL,
            reader_advertised    BOOLEAN NOT NULL,

            CONSTRAINT harness_coverage_samples_pkey
                PRIMARY KEY (device_id, sampled_at),

            CONSTRAINT ck_harness_coverage_samples_observed
                CHECK (observed_sessions >= 0
                       AND observed_sessions <= live_sessions),

            CONSTRAINT ck_harness_coverage_samples_sdk_cli
                CHECK (sdk_cli_sessions >= 0),

            CONSTRAINT ck_harness_coverage_samples_unresolved
                CHECK (unresolved_sessions >= 0)
        )
        """
    )

    # 5. What a reader of the live schema must not misread.
    op.execute(
        """
        COMMENT ON COLUMN coord.session_census.first_seen_at IS
            'When coord first saw this (session_id, pid), by its own clock, '
            'once the snapshot replace carries it over. A writer that does not '
            'resets it on every census post, and a session older than the '
            'first writer that does reads later than its true first sight.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.session_census_device.declared_host IS
            'The configuration this host declares, as its runner reports it. '
            'NULL when not reported, or when too large to store '
            '(declared_host_dropped says so). At most 16384 bytes of '
            'declared_host::text, which is longer than compact JSON.'
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.harness_segments IS
            'Append-only emissions of the configuration a session''s main '
            'thread ran with: identifiers, versions and counts, never '
            'transcript text. The newest row per (claude_code_session_id, '
            'segment_key) is that segment''s state. A NULL component was not '
            'observed.'
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.harness_verdicts IS
            'Declared-vs-actual verdicts on harness_segments emissions '
            '(emission_id), evaluated against the declaration in force at '
            'evaluated_at. Appended, never rewritten.'
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.harness_coverage_samples IS
            'Per device, how many live interactive sessions had a current '
            'harness_segments emission. sdk_cli_sessions and '
            'unresolved_sessions are counted beside live_sessions, never '
            'inside it.'
        """
    )

    # 6. The read indexes and the one-verdict-per-emission rule. Static
    #    literals, CONCURRENTLY, in an autocommit_block (docstring, "Locks").
    with op.get_context().autocommit_block():
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                idx_harness_segments_session_segment
            ON coord.harness_segments
               (tenant_id, claude_code_session_id, segment_key, emitted_at DESC)
            """
        )
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                idx_harness_segments_device_emitted
            ON coord.harness_segments
               (tenant_id, device_id, emitted_at)
            """
        )
        # No tenant: the coverage sampler reads by session across tenants.
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                idx_harness_segments_session_received
            ON coord.harness_segments
               (claude_code_session_id, received_at DESC)
            """
        )
        op.execute(
            """
            CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS
                uq_harness_verdicts_segment_emission
            ON coord.harness_verdicts
               (tenant_id, emission_id)
            WHERE trigger = 'segment'
            """
        )
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                idx_harness_verdicts_tenant_evaluated
            ON coord.harness_verdicts
               (tenant_id, evaluated_at)
            """
        )
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                idx_harness_verdicts_session_segment
            ON coord.harness_verdicts
               (tenant_id, claude_code_session_id, segment_key, evaluated_at DESC)
            """
        )


def downgrade() -> None:
    """Drop the three tables and the four census columns.

    Destroys every recorded segment, verdict and sample; nothing rebuilds them.
    """
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute("DROP TABLE IF EXISTS coord.harness_coverage_samples")
    op.execute("DROP TABLE IF EXISTS coord.harness_verdicts")
    op.execute("DROP TABLE IF EXISTS coord.harness_segments")
    # The same hot tables as upgrade(), in the same order.
    op.execute(
        """
        ALTER TABLE coord.session_census_device
            DROP COLUMN IF EXISTS declared_host_dropped,
            DROP COLUMN IF EXISTS declared_host
        """
    )
    op.execute(
        """
        ALTER TABLE coord.session_census
            DROP COLUMN IF EXISTS first_seen_at,
            DROP COLUMN IF EXISTS cli_version
        """
    )
