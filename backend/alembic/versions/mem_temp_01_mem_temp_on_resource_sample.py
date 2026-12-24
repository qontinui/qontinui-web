"""coord.device_resource_samples -- memory temperature and the ci.slice CPU cap

Revision ID: mem_temp_01
Revises: coord_foldhist_01_dossier_head_history
Create Date: 2026-12-24

Phase 4 of plan
``2026-12-24-finish-temperature-driven-ci-load-control-on-nawa-and-nilan``.

coord authors zero ``coord.*`` DDL (``[policy: alembic-sole-authorship]``), so
the columns land here, and this revision must be APPLIED in production before
the coord PR that reads or writes them deploys (plan Phase 5, held on a
``schema_object_exists`` gate for ``ci_cpu_cap_cores``). Hand-authored;
``alembic revision --autogenerate`` is never run against ``coord.*``.

Why
===

A guard on two CI servers lowers a CPU cap on ``ci.slice`` while the memory is
hot. Neither the memory temperature nor the cap is in fleet telemetry, so a CI
job slowed by the cap looks like a slow job, and nobody is told when a server
stays hot.

Semantics
=========

``mem_temp_c``: degrees Celsius, the hotter memory bank. ``NULL`` means NOT
MEASURED and must never be read as 0 or as "cool".

``ci_cpu_cap_cores``: the cap in whole CPU cores. ``0`` means read and
UNCAPPED; ``NULL`` means NOT KNOWN (plan D7). The two are different facts, so
there is no default and no backfill.

Retention is unchanged: both columns ride ``prune_samples``' rolling window on
``sampled_at`` (``COORD_DEVICE_RESOURCE_SAMPLE_RETENTION_DAYS``). No index:
nothing filters or sorts on either column by itself.

Safety
======

Nullable with no default, so the ADD is catalogue-only and rewrites no row. The
ACCESS EXCLUSIVE wait is bounded with ``SET LOCAL lock_timeout = '3s'``, because
coord inserts into this table continuously, and is restored afterwards.

``down_revision`` is the single head of ``origin/main`` at authoring time. If
another revision lands first, re-point ``down_revision`` and the ``Revises:``
line together; the companion test reads the parent from this file.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "mem_temp_01"
down_revision: str | Sequence[str] | None = "coord_foldhist_01_dossier_head_history"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the two nullable columns, with their comments."""
    op.execute("SET LOCAL lock_timeout = '3s'")

    op.execute(
        """
        ALTER TABLE coord.device_resource_samples
            ADD COLUMN IF NOT EXISTS mem_temp_c REAL,
            ADD COLUMN IF NOT EXISTS ci_cpu_cap_cores INTEGER
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.device_resource_samples.mem_temp_c IS
            'Memory temperature in degrees Celsius at sample time, the hotter '
            'memory bank '
            '(plan 2026-12-24-finish-temperature-driven-ci-load-control-on-nawa-and-nilan). '
            'NULL = NOT MEASURED (a host with no reading, a failed or stale '
            'read, or a publisher build that predates this field) and must '
            'NEVER be read as 0 or as "cool"; 0 is a legal real measurement '
            'and stays distinct from NULL.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.device_resource_samples.ci_cpu_cap_cores IS
            'CPU cap on ci.slice at sample time, in whole cores, as set by the '
            'memory-heat guard on the host '
            '(plan 2026-12-24-finish-temperature-driven-ci-load-control-on-nawa-and-nilan). '
            '0 = read and UNCAPPED. NULL = NOT KNOWN (a host with no guard, a '
            'failed or stale read, a guard that is not acting, or a publisher '
            'build that predates this field) and must NEVER be read as '
            'uncapped.'
        """
    )

    op.execute("SET LOCAL lock_timeout = DEFAULT")


def downgrade() -> None:
    """Drop the two columns. Exact reverse of upgrade(); the data is lost."""
    op.execute("SET LOCAL lock_timeout = '3s'")

    op.execute(
        """
        ALTER TABLE coord.device_resource_samples
            DROP COLUMN IF EXISTS ci_cpu_cap_cores,
            DROP COLUMN IF EXISTS mem_temp_c
        """
    )

    op.execute("SET LOCAL lock_timeout = DEFAULT")
