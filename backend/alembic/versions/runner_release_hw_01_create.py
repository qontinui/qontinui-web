"""web.runner_release_high_water: the newest runner release ever verified.

Revision ID: runner_release_hw_01
Revises: coord_ci_runs_workflow_run_01
Create Date: 2026-12-27

Phase 2 of plan
``2026-12-08-installed-runners-update-from-whatever-release-a-push-holder-marks-latest``.

The backend offers the newest runner release our updater key signed. When that
release is deleted, or its installer replaced, it must say so and not offer the
one before it. It can only tell the two apart by remembering the newest version
it ever verified. Production's Redis keeps nothing across a restart and may
evict any key, so the mark lives here.

One row per signing key, so that dropping a key drops its mark, and a process
that does not know a new key yet cannot overwrite that key's mark. The version is
three columns so that Postgres compares versions as numbers;
``app.services.runner_release_marks`` is the only writer and never lowers one.

No backfill: with no row, the first refresh records the newest release it
verifies.

Re-runnable: the table is created ``IF NOT EXISTS``. A database stamped back to
an earlier revision runs every later upgrade again over objects already there.

Downgrade drops the table, and with it the memory of a withdrawn release.
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "runner_release_hw_01"
down_revision: str | Sequence[str] | None = "coord_ci_runs_workflow_run_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "runner_release_high_water",
        sa.Column("key_id", sa.Text(), primary_key=True),
        sa.Column("major", sa.BigInteger(), nullable=False),
        sa.Column("minor", sa.BigInteger(), nullable=False),
        sa.Column("patch", sa.BigInteger(), nullable=False),
        sa.Column("release_id", sa.BigInteger(), nullable=False),
        sa.Column(
            "recorded_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.CheckConstraint(
            "key_id ~ '^[0-9A-F]{16}$'", name="ck_runner_release_high_water_key_id"
        ),
        sa.CheckConstraint(
            "major >= 0 AND minor >= 0 AND patch >= 0",
            name="ck_runner_release_high_water_version",
        ),
        schema="web",
        if_not_exists=True,
    )


def downgrade() -> None:
    op.drop_table("runner_release_high_water", schema="web")
