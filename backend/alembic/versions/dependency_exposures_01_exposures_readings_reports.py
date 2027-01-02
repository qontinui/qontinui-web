"""coord.dependency_exposures, _readings and _reports — how long a known vulnerable version stays

Phase 2 (the qontinui-web half, which lands and applies FIRST) of plan
``2026-12-26-the-twin-cannot-say-how-long-a-known-vulnerable-version-stays-in-what-we-ship``.
Creates three new, empty tables, their comments and three indexes beside their
keys, all in ONE transaction::

    coord.dependency_exposures   one row per exposure, derived, replaced whole
    coord.dependency_readings    the log: one line per reading of any reader
    coord.dependency_reports     who was told of which exposure, or why not yet

An exposure is one advisory of one database, in one package, on one surface of
one repository, from the day an affected version came in to the day the last
one left.

Column authority
================

* ``dependency_exposures`` has ``tenant_id`` and the keys of a row that
  ``experiments/advisory-exposure/daily.py`` in qontinui-research writes
  (``_row``), and ``dependency_readings`` has ``tenant_id`` and the keys of its
  ``reading`` (``_body``). The names are the contract; a column added here
  without a key there is never filled.
* The columns and the key of ``dependency_reports`` are decision D3 of plan
  ``2026-12-26-a-scan-that-finds-a-vulnerable-version-leaves-no-dated-record``.
* ``severity`` and ``development_only`` are nullable because a source may not
  say. NULL is UNKNOWN, never "none" and never ``false``.
* The counts and day counts of a reading are NULL when the place could not be
  read. NULL is not counted, never zero.
* ``fix_versions`` and ``compatible_fix_versions`` name one release for each
  entry of ``versions``, in its order, and hold a NULL element where the
  registry has no way out. Their length is therefore the length of ``versions``.
* ``accepted_until`` is a ``date``: the last day on which the exception holds.
* ``repo`` is ``owner/name``.

Keys
====

``tenant_id`` comes first in every key and index: two tenants may hold the same
repository name. The key of the log is tenant, reader, name, place and
``read_at``, so a post that is repeated adds nothing. The key of a report holds
the UTC day of ``at`` and not the moment, for the same reason; it is a unique
index because a primary key cannot hold an expression.

Beside it, ``dependency_reports`` has a primary key with ``at`` itself in place
of its day. It refuses nothing that the daily key admits. It is there because
every table of ``coord`` is in the scope of the schema publication (see
``replident_01``), PostgreSQL refuses UPDATE and DELETE on a published table
without a replica identity, and an index over an expression cannot be one. An
exact repeat breaks both keys, so a writer that wants to skip repeats uses
``ON CONFLICT DO NOTHING`` with no target.

No foreign key goes to ``coord.dependency_advisories``: an exposure that ended
before the first census has no row there.

Retention
=========

None. ``dependency_exposures`` can be built again from the histories of the lock
files; the other two cannot be built again from anything. None of the three
joins coord's 180-day retention. The log grows by about 300 lines a day.

Lock posture and authorship
===========================

The tables are new and have no foreign key, so no lock is taken on an existing
table. ``CREATE ... IF NOT EXISTS`` and plain ``CREATE INDEX`` (never
``CONCURRENTLY``) keep all of it in one transaction. alembic is the sole author
of the ``coord.*`` schema (served policy ``production-and-cost``
``alembic-sole-authorship``): this revision is APPLIED in production before the
coord change that reads or writes the tables deploys. Every SQL string is a
static literal without a ``%`` or a bind parameter.

A re-point is three coupled edits: ``down_revision``, the ``Revises:`` line
below, and ``_PARENT_REVISION_ID`` in
``tests/test_dependency_exposures_01_exposures_readings_reports_migration.py``.

Hand-authored; ``alembic revision --autogenerate`` was not run.

Revision ID: dependency_exposures_01_exposures_readings_reports
Revises: coord_hooks_04_drop_attempt_audits
Create Date: 2027-01-01

"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "dependency_exposures_01_exposures_readings_reports"
down_revision: str | None = "coord_hooks_04_drop_attempt_audits"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create the three tables, their comments and indexes in ONE transaction."""
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.dependency_exposures (
            tenant_id                uuid              NOT NULL,
            repo                     text              NOT NULL,
            ecosystem                text              NOT NULL,
            surface                  text              NOT NULL,
            source                   text              NOT NULL,
            advisory_id              text              NOT NULL,
            package                  text              NOT NULL,
            entered_at               timestamptz       NOT NULL,
            lock_files               text[]            NOT NULL,
            versions                 text[]            NOT NULL,
            origin                   text              NOT NULL,
            public_at                timestamptz       NOT NULL,
            listed_at                timestamptz,
            reported_at              timestamptz,
            fix_at                   timestamptz,
            compatible_fix_at        timestamptz,
            -- one element per entry of versions; a NULL element = no way out
            fix_versions             text[]            NOT NULL,
            compatible_fix_versions  text[]            NOT NULL,
            counted_from             timestamptz       NOT NULL,
            due_from                 timestamptz,
            ended_at                 timestamptz,
            entered_sha              text              NOT NULL,
            ended_sha                text,
            ended_by                 text,
            -- a release only: when its default branch became clean, and by what
            cleaned_at               timestamptz,
            cleaned_sha              text,
            -- NULL = the source does not say
            severity                 text,
            development_only         boolean,
            same_as                  text[]            NOT NULL,
            accepted_until           date,
            accepted_without_end     boolean           NOT NULL,
            accepted_in              text,
            accepted_reason          text,
            days_unlisted            double precision  NOT NULL,
            days_unread              double precision  NOT NULL,
            days_unfixable           double precision  NOT NULL,
            days_untaken             double precision  NOT NULL,
            days_unreleased          double precision  NOT NULL,
            step_now                 text,
            CONSTRAINT dependency_exposures_pkey
                PRIMARY KEY (tenant_id, repo, ecosystem, surface, source,
                             advisory_id, package, entered_at),
            CONSTRAINT ck_dependency_exposures_ecosystem
                CHECK (ecosystem IN ('rust', 'npm', 'pypi')),
            CONSTRAINT ck_dependency_exposures_surface
                CHECK (surface IN ('default_branch', 'published_release')),
            CONSTRAINT ck_dependency_exposures_source
                CHECK (source IN ('github', 'rustsec')),
            CONSTRAINT ck_dependency_exposures_origin
                CHECK (origin IN ('advisory', 'listed_change', 'unlisted_change')),
            CONSTRAINT ck_dependency_exposures_severity
                CHECK (severity IN ('critical', 'high', 'medium', 'low')),
            CONSTRAINT ck_dependency_exposures_ended_by
                CHECK (ended_by IN ('updated', 'dropped', 'lock_removed')),
            CONSTRAINT ck_dependency_exposures_step_now
                CHECK (step_now IN ('unlisted', 'unread', 'unfixable', 'untaken',
                                    'unreleased')),
            -- an open row has a step and no end; an ended one the reverse
            CONSTRAINT ck_dependency_exposures_open_or_ended
                CHECK (num_nonnulls(ended_at, ended_sha, ended_by)
                       = CASE WHEN step_now IS NULL THEN 3 ELSE 0 END),
            CONSTRAINT ck_dependency_exposures_fix_per_version
                CHECK (cardinality(fix_versions) = cardinality(versions)
                       AND cardinality(compatible_fix_versions) = cardinality(versions))
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.dependency_readings (
            tenant_id              uuid              NOT NULL,
            reader                 text              NOT NULL,
            reader_name            text              NOT NULL,
            repo                   text              NOT NULL,
            ecosystem              text              NOT NULL,
            surface                text              NOT NULL,
            source                 text              NOT NULL,
            read_at                timestamptz       NOT NULL,
            state                  text              NOT NULL,
            reason                 text,
            head_sha               text,
            database_state         text,
            database_fetched_at    timestamptz,
            method                 text,
            -- empty, never NULL, when the reader does not know them
            lock_files             text[]            NOT NULL,
            -- NULL = not counted, never zero
            lock_entries           integer,
            unreadable_lock_files  integer,
            findings               integer,
            open_rows              integer,
            days_unlisted          double precision,
            days_unread            double precision,
            days_unfixable         double precision,
            days_untaken           double precision,
            days_unreleased        double precision,
            acts                   text[]            NOT NULL,
            fails_on               text[]            NOT NULL,
            development_packages   boolean,
            CONSTRAINT dependency_readings_pkey
                PRIMARY KEY (tenant_id, reader, reader_name, repo, ecosystem,
                             surface, source, read_at),
            CONSTRAINT ck_dependency_readings_reader
                CHECK (reader IN ('exposure_reading', 'census', 'github_alerts',
                                  'ci_scan')),
            CONSTRAINT ck_dependency_readings_ecosystem
                CHECK (ecosystem IN ('rust', 'npm', 'pypi')),
            CONSTRAINT ck_dependency_readings_surface
                CHECK (surface IN ('default_branch', 'published_release')),
            CONSTRAINT ck_dependency_readings_source
                CHECK (source IN ('github', 'rustsec')),
            CONSTRAINT ck_dependency_readings_state
                CHECK (state IN ('read', 'not_applicable', 'unknown', 'silent')),
            CONSTRAINT ck_dependency_readings_reason
                CHECK (state NOT IN ('unknown', 'silent') OR reason IS NOT NULL),
            CONSTRAINT ck_dependency_readings_acts
                CHECK (acts <@ ARRAY['reports', 'fails_pull_request', 'holds_train']),
            CONSTRAINT ck_dependency_readings_fails_on
                CHECK (fails_on <@ ARRAY['critical', 'high', 'medium', 'low'])
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.dependency_reports (
            tenant_id    uuid         NOT NULL,
            repo         text         NOT NULL,
            ecosystem    text         NOT NULL,
            surface      text         NOT NULL,
            source       text         NOT NULL,
            advisory_id  text         NOT NULL,
            package      text         NOT NULL,
            event        text         NOT NULL,
            at           timestamptz  NOT NULL,
            reader       text         NOT NULL,
            through      text         NOT NULL,
            ref          text         NOT NULL,
            -- NULL = coord could not prove which session wrote the row
            session_id   uuid,
            reason       text,
            until        date,
            severity     text,
            -- the replica identity; the daily key below is the one that decides
            CONSTRAINT dependency_reports_pkey
                PRIMARY KEY (tenant_id, repo, ecosystem, surface, source,
                             advisory_id, package, event, at, reader, through, ref),
            CONSTRAINT ck_dependency_reports_ecosystem
                CHECK (ecosystem IN ('rust', 'npm', 'pypi')),
            CONSTRAINT ck_dependency_reports_surface
                CHECK (surface IN ('default_branch', 'published_release')),
            CONSTRAINT ck_dependency_reports_source
                CHECK (source IN ('github', 'rustsec')),
            CONSTRAINT ck_dependency_reports_event
                CHECK (event IN ('told', 'held_back', 'put_off')),
            CONSTRAINT ck_dependency_reports_reader
                CHECK (reader IN ('exposure_reading', 'census', 'github_alerts',
                                  'ci_scan')),
            CONSTRAINT ck_dependency_reports_through
                CHECK (CASE event
                       WHEN 'told' THEN through IN ('work_unit', 'finding',
                                                    'pull_request', 'message')
                       WHEN 'held_back' THEN through = 'trial'
                       WHEN 'put_off' THEN through IN ('dossier', 'work_unit')
                       END),
            CONSTRAINT ck_dependency_reports_put_off
                CHECK (num_nonnulls(reason, until)
                       = CASE WHEN event = 'put_off' THEN 2 ELSE 0 END),
            CONSTRAINT ck_dependency_reports_until
                CHECK (until <= (at AT TIME ZONE 'UTC')::date + 90),
            CONSTRAINT ck_dependency_reports_severity
                CHECK (severity IN ('critical', 'high', 'medium', 'low'))
        )
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.dependency_exposures IS
            'DERIVED, can be built again: one row per advisory, package and '
            'surface from the day an affected version came in to the day the last '
            'one left. Each reading replaces all rows of its place. Joins no '
            'retention. Plan 2026-12-26-the-twin-cannot-say-how-long-a-known-'
            'vulnerable-version-stays-in-what-we-ship.'
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.dependency_readings IS
            'The log, CANNOT be built again: one line per reading of any reader, '
            'never changed. unknown and silent lines carry a reason and never '
            'count as clean. Joins no retention. Plan 2026-12-26-the-twin-cannot-'
            'say-how-long-a-known-vulnerable-version-stays-in-what-we-ship.'
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.dependency_reports IS
            'CANNOT be built again: who was told of which exposure, and which '
            'ones were held back or put off, never changed. Joins no retention. '
            'Plan 2026-12-26-a-scan-that-finds-a-vulnerable-version-leaves-no-'
            'dated-record, D3.'
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_dependency_exposures_tenant_due_open
            ON coord.dependency_exposures (tenant_id, due_from)
            WHERE ended_at IS NULL
        """
    )
    # The newest line of a place, whoever read it.
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_dependency_readings_place_read_at
            ON coord.dependency_readings
               (tenant_id, repo, ecosystem, surface, source, read_at DESC)
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_dependency_reports_per_day
            ON coord.dependency_reports
               (tenant_id, repo, ecosystem, surface, source, advisory_id, package,
                event, ((at AT TIME ZONE 'UTC')::date), reader, through, ref)
        """
    )


def downgrade() -> None:
    """Drop the tables and, with them, their indexes. The log and the reports do
    not return."""
    op.execute("DROP TABLE IF EXISTS coord.dependency_reports")
    op.execute("DROP TABLE IF EXISTS coord.dependency_readings")
    op.execute("DROP TABLE IF EXISTS coord.dependency_exposures")
