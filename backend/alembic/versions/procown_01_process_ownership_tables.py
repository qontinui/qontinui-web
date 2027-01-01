"""coord process-ownership tables — listeners, outlivers and their hourly counts

Revision ID: procown_01_process_ownership_tables
Revises: coord_ci_runs_head_sha_idx_02
Create Date: 2027-01-01

Phase 3 item 1 of plan
``2026-12-27-no-record-says-which-processes-outlived-their-owner-or-which-ports-opened``,
**schema only**. The writer is coord's computer report (items 2 and 3 of that
phase), fed by the runner (Phase 4). Until they land nothing reads or writes
these tables.

What a row is
=============
``coord.computer_listeners``: one listening TCP socket on one computer, from
when it was first seen until it ended.

``coord.process_outlivers``: one process that a session caused and that still
ran when the session had ended.

``coord.process_ownership_counts``: per computer and hour, how many of each
there were, by class. It covers what may only be counted and what has a row.
Two more rows per computer (``reading_listeners``, ``reading_outlivers``) say
when that kind was last read, so an empty table can be told from a silent
machine.

Rules the columns follow
========================
* **One open row per identity**, by a partial unique index on ``ended_at IS
  NULL``. Socket numbers, process numbers and start ticks are only unique
  within one boot, so ``boot_id`` is part of both identities: a row of an
  earlier boot can never be refreshed as if its process still ran.
* ``start_ticks`` is the kernel's own start value (``/proc/<pid>/stat`` field
  22), not a wall-clock time. A converted time moves when the clock is set, and
  the identity would move with it.
* **An end always has a reason**, and a row without an end is not proof that
  the thing still runs: a reader compares ``last_seen_at``.
* The times are coord's clock. coord clamps before it writes; the CHECKs refuse
  a row that ends, or was last seen, before it was first seen.
* ``owner_class`` is ``OwnerKind`` of qontinui-schemas with the ``service`` and
  ``container`` that the sibling plan adds, and ``hidden`` for a holder that the
  runner may not read. A disputed origin is counted as ``unknown``.
* **Nothing that identifies a person's work beyond the plan's D3.** No command
  line, path, variable or address has a column. ``owner_name`` takes only the
  characters of a unit or container name, with a backslash only in a systemd
  ``\\xNN`` escape, so a path is refused. It cannot refuse an address, whose
  characters a unit name may have: the writer sends a name or nothing. A hidden
  or unknown owner has no name. ``program`` is the kernel's short name, at most
  15 characters.
* An outliver row needs its session: an outliver without one is only counted.
* In the counts, ``address_class``, ``named`` and ``owner_class`` read ``n/a``
  where they do not apply, because a NULL would defeat the key. A reading row
  has no ``n``, uses the fixed hour 1970-01-01 00:00 UTC (so there is one per
  computer and kind), and is the only kind of row with ``last_reading_id``.
  Its ``last_complete_at`` stays NULL until a complete reading has arrived.
  ``boot_id`` and ``booted_at`` are for the reading rows, as the machine's boot
  at that reading; they are optional, and no CHECK ties them to a kind.

Tenancy and lifetime
====================
``(tenant_id, computer_id)`` references ``coord.computers``, which is one row
per machine per tenant, and all rows go with their computer. ``coord.computers``
has no row-level security today, so these tables get no policies here; they
come with that table's wave. Every read filters by tenant.

coord deletes rows 90 days after their end, or after ``last_seen_at`` when
nobody reported one, and the hourly counts after as long (item 3). **The prune
of the counts must leave out the two reading kinds**: their hour is 1970, so a
filter on ``hour`` alone deletes them all, and with them the last reading.

``ended_at`` and ``hour`` have an index for that prune. ``last_seen_at`` has
none on purpose: every report updates it on every open row, an index on it would
make each of those updates write all indexes, and the open rows are few.

Posture
=======
New tables only, ``IF NOT EXISTS`` / ``IF EXISTS`` throughout, constraints
inline so they ride the table's guard, one transaction. The foreign keys take
a SHARE ROW EXCLUSIVE lock on ``coord.computers`` (it blocks its writes, not
its reads), and the downgrade an ACCESS EXCLUSIVE one, so a 3 s
``lock_timeout`` is the first statement of both. ``env.py`` resets it after
each revision. Served policy ``production-and-cost``
``alembic-sole-authorship``: this revision is applied before any coord code
that touches the tables deploys.

A re-point is three coupled edits: ``down_revision``, the ``Revises:`` line
above, and ``_PARENT_REVISION_ID`` in ``tests/test_procown_01_migration.py``.

Hand-written: ``alembic revision --autogenerate`` is banned in this repo.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "procown_01_process_ownership_tables"
down_revision: str | None = "coord_ci_runs_head_sha_idx_02"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create the three tables, their indexes and comments in ONE transaction."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.computer_listeners (
            listener_id    uuid         NOT NULL DEFAULT gen_random_uuid(),
            tenant_id      uuid         NOT NULL,
            computer_id    uuid         NOT NULL,
            boot_id        text         NOT NULL,
            -- the identity within one boot
            netns_inode    bigint       NOT NULL,
            address_class  text         NOT NULL,
            family         text         NOT NULL,
            port           integer      NOT NULL,
            socket_inode   bigint       NOT NULL,
            owner_class    text         NOT NULL,
            -- the unit or the container
            owner_name     text,
            first_seen_at  timestamptz  NOT NULL DEFAULT now(),
            last_seen_at   timestamptz  NOT NULL DEFAULT now(),
            ended_at       timestamptz,
            end_reason     text,
            CONSTRAINT computer_listeners_pkey PRIMARY KEY (listener_id),
            CONSTRAINT fk_computer_listeners_computer
                FOREIGN KEY (tenant_id, computer_id)
                REFERENCES coord.computers (tenant_id, computer_id)
                ON DELETE CASCADE,
            CONSTRAINT ck_computer_listeners_address_class
                CHECK (address_class IN ('loopback', 'one_address', 'every_address')),
            CONSTRAINT ck_computer_listeners_family
                CHECK (family IN ('ipv4', 'ipv6')),
            CONSTRAINT ck_computer_listeners_port
                CHECK (port BETWEEN 1 AND 65535),
            CONSTRAINT ck_computer_listeners_owner_class
                CHECK (owner_class IN ('agent_session', 'ci_job', 'interactive_human',
                                       'orphan', 'service', 'container', 'hidden',
                                       'unknown')),
            CONSTRAINT ck_computer_listeners_owner_name
                CHECK (char_length(owner_name) <= 255
                       AND owner_name ~ '^([A-Za-z0-9_:.@-]|\\\\x[0-9a-f]{2})+$'),
            CONSTRAINT ck_computer_listeners_owner_name_scope
                CHECK (owner_name IS NULL OR owner_class NOT IN ('hidden', 'unknown')),
            CONSTRAINT ck_computer_listeners_seen_order
                CHECK (last_seen_at >= first_seen_at),
            CONSTRAINT ck_computer_listeners_end_order
                CHECK (ended_at >= first_seen_at),
            CONSTRAINT ck_computer_listeners_end_paired
                CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
            CONSTRAINT ck_computer_listeners_end_reason
                CHECK (end_reason IN ('gone', 'machine_restarted', 'session_resumed',
                                      'out_of_scope'))
        )
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_computer_listeners_open
            ON coord.computer_listeners
               (tenant_id, computer_id, boot_id, netns_inode, address_class, family,
                port, socket_inode)
            WHERE ended_at IS NULL
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_computer_listeners_computer_first_seen
            ON coord.computer_listeners (tenant_id, computer_id, first_seen_at DESC)
        """
    )
    # For the retention prune, which filters on a time alone.
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_computer_listeners_ended_at
            ON coord.computer_listeners (ended_at)
            WHERE ended_at IS NOT NULL
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.process_outlivers (
            outliver_id    uuid         NOT NULL DEFAULT gen_random_uuid(),
            tenant_id      uuid         NOT NULL,
            computer_id    uuid         NOT NULL,
            boot_id        text         NOT NULL,
            -- the identity within one boot
            pid            bigint       NOT NULL,
            start_ticks    bigint       NOT NULL,
            owner_class    text         NOT NULL,
            session_id     uuid         NOT NULL,
            -- the short name the kernel keeps; NULL where it was not read
            program        text,
            first_seen_at  timestamptz  NOT NULL DEFAULT now(),
            last_seen_at   timestamptz  NOT NULL DEFAULT now(),
            ended_at       timestamptz,
            end_reason     text,
            CONSTRAINT process_outlivers_pkey PRIMARY KEY (outliver_id),
            CONSTRAINT fk_process_outlivers_computer
                FOREIGN KEY (tenant_id, computer_id)
                REFERENCES coord.computers (tenant_id, computer_id)
                ON DELETE CASCADE,
            CONSTRAINT ck_process_outlivers_pid
                CHECK (pid > 0),
            CONSTRAINT ck_process_outlivers_owner_class
                CHECK (owner_class IN ('agent_session', 'ci_job', 'interactive_human',
                                       'orphan', 'service', 'container', 'hidden',
                                       'unknown')),
            CONSTRAINT ck_process_outlivers_program
                CHECK (char_length(program) BETWEEN 1 AND 15),
            CONSTRAINT ck_process_outlivers_seen_order
                CHECK (last_seen_at >= first_seen_at),
            CONSTRAINT ck_process_outlivers_end_order
                CHECK (ended_at >= first_seen_at),
            CONSTRAINT ck_process_outlivers_end_paired
                CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
            CONSTRAINT ck_process_outlivers_end_reason
                CHECK (end_reason IN ('gone', 'machine_restarted', 'session_resumed',
                                      'out_of_scope'))
        )
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_process_outlivers_open
            ON coord.process_outlivers
               (tenant_id, computer_id, boot_id, pid, start_ticks)
            WHERE ended_at IS NULL
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_process_outlivers_computer_first_seen
            ON coord.process_outlivers (tenant_id, computer_id, first_seen_at DESC)
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_process_outlivers_ended_at
            ON coord.process_outlivers (ended_at)
            WHERE ended_at IS NOT NULL
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.process_ownership_counts (
            tenant_id         uuid         NOT NULL,
            computer_id       uuid         NOT NULL,
            hour              timestamptz  NOT NULL,
            what              text         NOT NULL,
            owner_class       text         NOT NULL,
            address_class     text         NOT NULL,
            named             text         NOT NULL,
            n                 bigint,
            boot_id           text,
            booted_at         timestamptz,
            last_reading_id   uuid,
            last_complete_at  timestamptz,
            CONSTRAINT process_ownership_counts_pkey
                PRIMARY KEY (tenant_id, computer_id, hour, what, owner_class,
                             address_class, named),
            CONSTRAINT fk_process_ownership_counts_computer
                FOREIGN KEY (tenant_id, computer_id)
                REFERENCES coord.computers (tenant_id, computer_id)
                ON DELETE CASCADE,
            CONSTRAINT ck_process_ownership_counts_what
                CHECK (what IN ('listener', 'outliver_open', 'outliver_seen',
                                'reading_listeners', 'reading_outlivers')),
            CONSTRAINT ck_process_ownership_counts_owner_class
                CHECK (CASE
                    WHEN what IN ('reading_listeners', 'reading_outlivers')
                        THEN owner_class = 'n/a'
                    ELSE owner_class IN ('agent_session', 'ci_job',
                                         'interactive_human', 'orphan', 'service',
                                         'container', 'hidden', 'unknown')
                END),
            CONSTRAINT ck_process_ownership_counts_address_class
                CHECK (CASE
                    WHEN what = 'listener'
                        THEN address_class IN ('loopback', 'one_address',
                                               'every_address')
                    ELSE address_class = 'n/a'
                END),
            CONSTRAINT ck_process_ownership_counts_named
                CHECK (CASE
                    WHEN what IN ('outliver_open', 'outliver_seen')
                        THEN named IN ('yes', 'no', 'session_not_known')
                    WHEN what = 'listener'
                        THEN named IN ('yes', 'no', 'session_not_known', 'n/a')
                    ELSE named = 'n/a'
                END),
            CONSTRAINT ck_process_ownership_counts_hour
                CHECK (CASE
                    WHEN what IN ('reading_listeners', 'reading_outlivers')
                        THEN hour = '1970-01-01 00:00:00+00'::timestamptz
                    ELSE mod(extract(epoch FROM hour), 3600) = 0
                END),
            CONSTRAINT ck_process_ownership_counts_n
                CHECK (CASE
                    WHEN what IN ('reading_listeners', 'reading_outlivers')
                        THEN n IS NULL
                    ELSE n IS NOT NULL AND n >= 0
                END),
            CONSTRAINT ck_process_ownership_counts_reading
                CHECK (CASE
                    WHEN what IN ('reading_listeners', 'reading_outlivers')
                        THEN last_reading_id IS NOT NULL
                    ELSE last_reading_id IS NULL AND last_complete_at IS NULL
                END)
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_process_ownership_counts_tenant_what_hour
            ON coord.process_ownership_counts (tenant_id, what, hour)
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_process_ownership_counts_hour
            ON coord.process_ownership_counts (hour)
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.computer_listeners IS
            'One row per listening TCP socket of a computer, from first seen to '
            'ended (plan 2026-12-27-no-record-says-which-processes-outlived-their-'
            'owner-or-which-ports-opened). Written by coord from the computer '
            'report; alembic authors the DDL. An open row with an old last_seen_at '
            'is UNKNOWN, not listening. Holds an address class, never an address.'
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.process_outlivers IS
            'One row per process that still ran when the session that caused it '
            'had ended (plan 2026-12-27-no-record-says-which-processes-outlived-'
            'their-owner-or-which-ports-opened). Written by coord from the '
            'computer report; alembic authors the DDL. An open row with an old '
            'last_seen_at is UNKNOWN, not running. Never holds a command line.'
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.process_ownership_counts IS
            'Per computer and hour: listeners, open outlivers and newly seen '
            'outlivers by class, with or without a row of their own. The two '
            'reading_* rows of a computer, at hour 1970-01-01 00:00 UTC, say when '
            'that kind was last read; without a recent last_complete_at the counts '
            'are UNKNOWN, never zero. Written by coord; alembic authors the DDL.'
        """
    )


def downgrade() -> None:
    """Drop the three tables; their indexes and constraints go with them."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute("DROP TABLE IF EXISTS coord.process_ownership_counts")
    op.execute("DROP TABLE IF EXISTS coord.process_outlivers")
    op.execute("DROP TABLE IF EXISTS coord.computer_listeners")
