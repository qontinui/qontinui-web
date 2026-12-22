"""coord.worktree_volume inode pair, its unread reason, and the volume's purpose

Revision ID: coord_wt_volume_inodes_01
Revises: coord_webhook_intake_tables_01
Create Date: 2026-12-22

Phase 1 of plan
``2026-12-22-devops-inode-exhaustion-on-a-temp-mount-is-invisible-to-fleet-telemetry``
(design decisions D1, D2 and D4).

coord authors zero ``coord.*`` DDL (``[policy: alembic-sole-authorship]``;
re-checked at authoring against ``coord-schema-moves-to-the-coord-repo``:
qontinui-coord ``origin/main`` carries no ``crates/coord-migrations/migrations/``),
so the columns land here, and this revision must be APPLIED in production
before the coord PR that reads or writes them deploys (plan Phase 2, held on
``schema_object_exists`` gates for the four columns).

Why
===

On 2026-12-22 the ``/tmp`` tmpfs on one fleet machine held 1,047,794 of its
1,048,576 inodes, and the Claude Code Bash tool would not start there. No fleet
surface could show it: a volume row carries no inode count, and a tmpfs ``/tmp``
is never reported as a volume. The pair belongs to a
volume, not to a machine, because the filesystem that fills is usually not the
one a machine-level sample describes.

Semantics
=========

``inodes_total`` / ``inodes_free``: ``NULL`` means UNKNOWN, NEVER healthy and
never 0 (served policy ``verification-and-evidence``
``silent-empty-is-unknown``). It covers a runner predating plan Phase 3, a
failed ``statvfs``, a filesystem with no inode ceiling, and Windows.
``inodes_unknown_reason`` carries the publisher's reason, because "no inode
ceiling" cannot hide this fault and "the read failed" can; all three ``NULL``
means the publisher did not say.

``purpose``: ``NULL`` means an ordinary mounted volume, whether or not it holds
worktrees, which is what every existing row is. ``temp`` marks a temp mount, which the shared volume loaders leave out so
that it cannot change a spawn, placement or disk-floor decision. The marker is
persisted because every reader loads from this table, so a wire-only marker
would be lost.

No default and no backfill: neither fact can be recovered for an old row.

What writes and reads it
========================

Written by coord's ``persist_worktree_census`` from the census body
(``POST /coord/worktree-census/<device_id>``), fed by the runner's 60 s volume
publisher. Read by coord's ``load_latest_volumes`` readers and served on
``/coord/fleet/volumes``.

No index
========

Nothing filters or sorts on these by themselves: they qualify a reading already
selected by the existing ``(device_id, observed_at DESC)`` index, and coord
writes this table on every census tick.

Head choice
===========

``down_revision`` is the single head of ``origin/main`` at authoring time
(``scripts/ci/count_alembic_heads.py``: ``HEAD_COUNT=1``,
``HEAD=design_refs_jobs_02``). If another alembic revision lands first, re-point
``down_revision`` and the ``Revises:`` header together; the companion test reads
the parent from this file. No ``alembic merge``. Hand-authored;
``--autogenerate`` is never run against ``coord.*``.

Safety
======

Nullable with no default, so the ADD is catalogue-only and rewrites no row. The
ACCESS EXCLUSIVE wait is bounded with ``SET LOCAL lock_timeout = '3s'`` and
restored afterwards. Every SQL string is a static literal and carries no
``:word`` sequence, which SQLAlchemy ``text()`` would read as a bind parameter.
Downgrade drops the columns ``IF EXISTS``; the data does not return.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "coord_wt_volume_inodes_01"
down_revision: str | Sequence[str] | None = "coord_webhook_intake_tables_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the four nullable columns, with their comments."""
    op.execute("SET LOCAL lock_timeout = '3s'")

    # IF NOT EXISTS matches on NAME only; acceptable because no revision in
    # this chain spells these columns on this table.
    op.execute(
        """
        ALTER TABLE coord.worktree_volume
            ADD COLUMN IF NOT EXISTS inodes_total BIGINT,
            ADD COLUMN IF NOT EXISTS inodes_free BIGINT,
            ADD COLUMN IF NOT EXISTS inodes_unknown_reason TEXT,
            ADD COLUMN IF NOT EXISTS purpose TEXT
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.worktree_volume.inodes_total IS
            'Inode capacity of this volume as its publisher read it (statvfs '
            'f_files). Written by coord persist_worktree_census (POST '
            '/coord/worktree-census/<device_id>); read by coord '
            'load_latest_volumes and served on /coord/fleet/volumes '
            '(plan 2026-12-22-devops-inode-exhaustion-on-a-temp-mount-is-invisible-to-fleet-telemetry). '
            'NULL = not read; read as UNKNOWN, never as healthy and never as 0. '
            'inodes_unknown_reason says why.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.worktree_volume.inodes_free IS
            'Free inodes on this volume, from the same read as inodes_total. '
            'Written by coord persist_worktree_census (POST '
            '/coord/worktree-census/<device_id>); read by coord '
            'load_latest_volumes and served on /coord/fleet/volumes '
            '(plan 2026-12-22-devops-inode-exhaustion-on-a-temp-mount-is-invisible-to-fleet-telemetry). '
            'NULL = not read; read as UNKNOWN, never as healthy and never as 0. '
            'inodes_unknown_reason says why.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.worktree_volume.inodes_unknown_reason IS
            'Why the publisher has no inode pair for this volume, for example '
            'no inode ceiling on the filesystem, or a failed read. Written by '
            'coord persist_worktree_census (POST '
            '/coord/worktree-census/<device_id>); read by coord '
            'load_latest_volumes and served on /coord/fleet/volumes '
            '(plan 2026-12-22-devops-inode-exhaustion-on-a-temp-mount-is-invisible-to-fleet-telemetry). '
            'NULL beside a NULL pair = the publisher did not say (every runner '
            'build predating the field); read as UNKNOWN, never as healthy.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.worktree_volume.purpose IS
            'What this volume is for. NULL = an ordinary mounted volume, whether '
            'or not it holds worktrees (every row before this column). '
            'temp = a temp mount such as /tmp, which '
            'coord load_latest_volumes leaves out by default so it cannot '
            'change a spawn, placement or disk-floor decision. Written by coord '
            'persist_worktree_census (POST /coord/worktree-census/<device_id>); '
            'served on /coord/fleet/volumes '
            '(plan 2026-12-22-devops-inode-exhaustion-on-a-temp-mount-is-invisible-to-fleet-telemetry).'
        """
    )

    # Belt-and-braces: env.py's _reset_revision_settings already RESETs
    # lock_timeout after each applied step.
    op.execute("SET LOCAL lock_timeout = DEFAULT")


def downgrade() -> None:
    """Drop the columns (a catalogue inverse; the data does not return)."""
    op.execute("SET LOCAL lock_timeout = '3s'")

    op.execute(
        """
        ALTER TABLE coord.worktree_volume
            DROP COLUMN IF EXISTS purpose,
            DROP COLUMN IF EXISTS inodes_unknown_reason,
            DROP COLUMN IF EXISTS inodes_free,
            DROP COLUMN IF EXISTS inodes_total
        """
    )

    op.execute("SET LOCAL lock_timeout = DEFAULT")
