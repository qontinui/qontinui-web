"""agent.work_artifact_projections + _projection_builds — who derived what

Revision ID: plan_library_14_projection_provenance
Revises: acctwin_01_account_window_session_events
Create Date: 2026-12-23

Phase 5 (design decision D3) of plan
``2026-12-08-the-factory-rebuilds-a-component-from-intent-and-recorded-behaviour``.

## Why

The plan library stores an artifact's body and the head fields some parser
derived from it, but not WHICH parser, built from WHICH source, derived them.
A component rebuilt against recorded behaviour needs that record: an output is
only evidence when the code that produced it can be named and re-run.

## Two tables, because an output outlives the build that produced it

* ``work_artifact_projections`` — one row per DISTINCT output for one body:
  unique on ``(artifact_id, content_sha256, projection_sha256)``. A row appears
  only when a body or an output changes.
* ``work_artifact_projection_builds`` — one row per (projection, producer
  identity, writer): which build derived that output, and which device sent it.
  A repeated push touches ``last_seen_at`` and ``push_count`` here and adds no
  row.

The builds' identity is unique ``NULLS NOT DISTINCT``: ``writer_device_id`` is
NULL for a caller that is not a device, and two such pushes are one row.

``git_dirty`` is the build stamp's own STRING — ``true``, ``false`` or
``unknown`` — not a boolean: a build that could not tell is a third answer, and
folding it into either of the other two would make an unproven build read as a
proven one.

## No foreign key for the device

``writer_device_id`` is coord's device id, taken from the verified token. Coord
owns that registry, so nothing here references it, as in
``plan_library_05_scan_root_observations``.

## Retention: none

The record is meant to outlive the original producer's buildability. Rows go
only with the artifact they describe (``ON DELETE CASCADE``).

## Safety

Two new, empty tables. ``IF NOT EXISTS`` throughout. The indexes
are not built ``CONCURRENTLY``, as a revision indexing a populated table would:
there is nothing to scan and no reader to block, and one transaction means an
interrupted run leaves nothing behind, never an INVALID index that a re-run
would skip over. No existing table is altered, but the foreign key locks
``agent.work_artifacts`` until the migration batch commits: creating it blocks
writes, and dropping it (the downgrade) blocks reads as well.
``lock_timeout`` bounds the wait for that lock, so a long writer fails this
revision instead of queueing every plan push behind it; it is safe to re-run.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "plan_library_14_projection_provenance"
# One line, unannotated — see plan_library_06_scan_root_slug_census for why a
# wrapped down_revision once blocked coord deploys.
down_revision = "acctwin_01_account_window_session_events"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create the projection store and its per-build provenance."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute("CREATE SCHEMA IF NOT EXISTS agent")

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS agent.work_artifact_projections (
            id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            artifact_id       UUID NOT NULL
                REFERENCES agent.work_artifacts (id) ON DELETE CASCADE,
            -- sha256 of the body the projection was derived from.
            content_sha256    TEXT NOT NULL,
            -- sha256 of the projection's canonical JSON, computed server-side.
            projection_sha256 TEXT NOT NULL,
            projection        JSONB NOT NULL,
            first_seen_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
            last_seen_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
            CONSTRAINT uq_work_artifact_projections_identity
                UNIQUE (artifact_id, content_sha256, projection_sha256)
        )
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS agent.work_artifact_projection_builds (
            id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            projection_id     UUID NOT NULL
                REFERENCES agent.work_artifact_projections (id) ON DELETE CASCADE,
            producer          TEXT NOT NULL,
            -- Content hash of the PRODUCER's own sources.
            producer_src_hash TEXT NOT NULL,
            -- The build stamps of the binary the producer ran in.
            git_sha           TEXT NOT NULL,
            git_dirty         TEXT NOT NULL
                CONSTRAINT ck_work_artifact_projection_builds_git_dirty
                CHECK (git_dirty IN ('true', 'false', 'unknown')),
            rust_src_hash     TEXT NOT NULL,
            -- The verified token's device_id claim; NULL = not a device.
            writer_device_id  UUID,
            first_seen_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
            last_seen_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
            push_count        BIGINT NOT NULL DEFAULT 1
                CONSTRAINT ck_work_artifact_projection_builds_push_count
                CHECK (push_count >= 1),
            CONSTRAINT uq_work_artifact_projection_builds_identity
                UNIQUE NULLS NOT DISTINCT (
                    projection_id, producer, producer_src_hash,
                    git_sha, git_dirty, rust_src_hash, writer_device_id
                )
        )
        """
    )

    # The read walks builds oldest first on ``(first_seen_at, id)``.
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS
            ix_work_artifact_projection_builds_walk
            ON agent.work_artifact_projection_builds (first_seen_at, id)
        """
    )
    # ...and is usually asked for one build's rows.
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS
            ix_work_artifact_projection_builds_git_sha_walk
            ON agent.work_artifact_projection_builds (git_sha, first_seen_at, id)
        """
    )


def downgrade() -> None:
    """Drop both tables. LOSSY: the recorded provenance is not re-derivable."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute("DROP TABLE IF EXISTS agent.work_artifact_projection_builds")
    op.execute("DROP TABLE IF EXISTS agent.work_artifact_projections")
