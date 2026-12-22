"""web.client_telemetry_minute_buckets — the in-house client-telemetry aggregate.

Revision ID: clienttel_inhouse_01_minute_buckets
Revises: testing_runs_02_drop_unwritten_store
Create Date: 2026-12-19

Phase 5 (W1) of plan
``2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry``.
The browser beacon's in-house target (``POST /api/v1/client-telemetry/events``,
``app/api/v1/endpoints/client_telemetry.py``) upserts into this table, and
coord's client-telemetry observer reads it back through
``GET /api/v1/client-telemetry/window``. Coord never reads the table itself
(plan D3 removed direct SQL), so its name is private to this backend.

The table (this docstring is its authority)
===========================================

One row per (receive minute, page load, dimension tuple) — plan D2: distinct
page-load counts over a window need the page-load hash, and a per-minute sum
alone would double-count a page load that spans minutes.

``bucket_start TIMESTAMPTZ``
    The server's receive minute, ``date_trunc('minute', now())``. The client's
    own clock is never stored.
``surface``, ``origin``, ``release``, ``route_template``, ``request_host``,
``failure_class``, ``vital_name``, ``vital_rating`` — ``TEXT NOT NULL DEFAULT ''``
    The text dimensions; ``''`` means "not carried by this event".
``kind TEXT NOT NULL``
    CHECKed to the ten incident kinds of ``frontend/src/lib/telemetry/types.ts``
    plus ``page_view`` and ``web_vital``.
``session_hash TEXT NOT NULL``
    The ephemeral per-page-load hash (``frontend/src/lib/telemetry/session-hash.ts``):
    made fresh on every page load and never stored on the device.
``event_count INTEGER NOT NULL``
    Events folded into the row; an upsert adds.
``weight DOUBLE PRECISION NOT NULL``
    ``count / sample_rate`` for ``page_view``, otherwise ``count``; an upsert
    adds. The window's ``estimated_sessions`` sums it over ``page_view`` rows.

The primary key is every dimension column plus ``session_hash``, with
``bucket_start`` leading so the 7-day prune is a range scan of the key. The
``(surface, origin, bucket_start)`` index serves the window read.

Nothing else is stored: no message, stack, error name or path, no HTTP status
or browser family, no client timestamp and no address (plan D2, D6).

Retention is 7 days, enforced by the scheduled ``client_telemetry_prune`` job
(``app/core/scheduler.py``), not by this revision.

The ``web`` schema, not ``public``
==================================

The plan names ``public.client_telemetry_minute_buckets``. This backend's
``public`` schema holds only ``alembic_version``: new DDL must name one of the
canonical schemas (``.pre-commit-hooks/check_alembic_schema_args.py``
``ALLOWED_SCHEMAS``), and ``scripts/ci/check_forbidden_public_schema.py`` fails
any new ``public.<table>`` reference in application code. ``web`` is the schema
for web-side operational tables that belong to no product surface, the same
call ``build_records_01_export`` made. Nothing outside this backend names the
table, so the move changes no other repo.

Re-runnable: the table and its index are created ``IF NOT EXISTS``, because a
later revision's re-run test (``test_plan_library_13_search_tsv_and_slug_trgm_migration``
``test_a_rerun_over_an_invalid_index_fails_loudly``) stamps back to an earlier
parent and replays every revision after it, this one included.

Hand-authored, never ``--autogenerate``d. The table has no SQLAlchemy model:
``app/services/client_telemetry_store.py`` speaks plain SQL, as
``app/jobs/journey_edge_retention.py`` does for its table.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import DOUBLE_PRECISION

from alembic import op

revision: str = "clienttel_inhouse_01_minute_buckets"
down_revision: str | Sequence[str] | None = "testing_runs_02_drop_unwritten_store"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLE = "client_telemetry_minute_buckets"
_INDEX = "ix_client_telemetry_minute_buckets_surface_origin_bucket"

#: The twelve stored kinds: ``types.ts:17-27`` plus ``page_view`` and ``web_vital``.
_KINDS = (
    "console_error",
    "unhandled_rejection",
    "window_error",
    "fetch_failure",
    "cors_failure",
    "csp_violation",
    "auth_callback_failure",
    "resource_error",
    "hydration_error",
    "react_error",
    "page_view",
    "web_vital",
)


def _text_dimension(name: str) -> sa.Column:
    return sa.Column(name, sa.Text(), nullable=False, server_default=sa.text("''"))


def upgrade() -> None:
    """Create the minute-bucket table and its window index."""
    op.execute("CREATE SCHEMA IF NOT EXISTS web")

    kinds = ", ".join(f"'{kind}'" for kind in _KINDS)
    op.create_table(
        _TABLE,
        sa.Column("bucket_start", sa.DateTime(timezone=True), nullable=False),
        _text_dimension("surface"),
        _text_dimension("origin"),
        _text_dimension("release"),
        sa.Column("kind", sa.Text(), nullable=False),
        _text_dimension("route_template"),
        _text_dimension("request_host"),
        _text_dimension("failure_class"),
        _text_dimension("vital_name"),
        _text_dimension("vital_rating"),
        sa.Column("session_hash", sa.Text(), nullable=False),
        sa.Column("event_count", sa.Integer(), nullable=False),
        sa.Column("weight", DOUBLE_PRECISION(), nullable=False),
        sa.PrimaryKeyConstraint(
            "bucket_start",
            "surface",
            "origin",
            "release",
            "kind",
            "route_template",
            "request_host",
            "failure_class",
            "vital_name",
            "vital_rating",
            "session_hash",
            name="pk_client_telemetry_minute_buckets",
        ),
        sa.CheckConstraint(
            f"kind IN ({kinds})",
            name="ck_client_telemetry_minute_buckets_kind",
        ),
        schema="web",
        if_not_exists=True,
    )
    op.create_index(
        _INDEX,
        _TABLE,
        ["surface", "origin", "bucket_start"],
        schema="web",
        if_not_exists=True,
    )


def downgrade() -> None:
    """Drop the index and the table this revision created."""
    op.drop_index(_INDEX, table_name=_TABLE, schema="web", if_exists=True)
    op.drop_table(_TABLE, schema="web", if_exists=True)
