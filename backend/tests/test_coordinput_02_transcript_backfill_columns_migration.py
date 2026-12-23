"""Behaviour test for ``coordinput_02_transcript_backfill_columns``.

What it pins, beyond "the statements execute":

1. A row stored before this revision, and an INSERT that does not name the new
   columns (coord's current one), both read ``source = 'emitted'`` with NULL
   ``session_initiator`` / ``act_class``. Nothing pre-existing can read as
   backfill.
2. A backfill row stores its provenance, and a re-post under the same dedup key
   is absorbed without changing the stored row.
3. A downgrade deletes backfilled rows and keeps emitted ones, so a re-upgrade
   cannot turn a backfilled row into an emitted one.
4. The privacy pin holds at the CHAIN HEAD. ``coordinput_01``'s test pins the
   column set at its own revision, so it cannot see a column a later revision
   adds. This one upgrades to ``heads`` and requires the exact set. To add a
   column on purpose, read ``coordinput_01``'s "The privacy rule" and extend
   ``_EXPECTED_COLUMNS`` in the same diff.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine

from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    column_comment,
    column_info,
    declared_parent_revision_id,
    ephemeral_database,
    run_alembic,
)

_REVISION_ID = "coordinput_02_transcript_backfill_columns"
_REVISION_FILENAME = f"{_REVISION_ID}.py"

# Parsed, never hardcoded: down_revision is re-pointed whenever another alembic
# PR lands first.
_PARENT_REVISION_ID = declared_parent_revision_id(
    (backend_root() / "alembic" / "versions" / _REVISION_FILENAME).read_text(
        encoding="utf-8"
    ),
    _REVISION_FILENAME,
)

_PARENT_COLUMNS: dict[str, tuple[str, str]] = {
    "input_id": ("uuid", "NO"),
    "tenant_id": ("uuid", "NO"),
    "session_id": ("uuid", "YES"),
    "device_id": ("uuid", "YES"),
    "operator_id": ("uuid", "YES"),
    "channel": ("text", "NO"),
    "actor_class": ("text", "NO"),
    "session_state_at_input": ("text", "NO"),
    "resource_kind": ("text", "YES"),
    "occurred_at": ("timestamp with time zone", "NO"),
    "idempotency_key": ("text", "NO"),
    "recorded_at": ("timestamp with time zone", "NO"),
}
_EXPECTED_COLUMNS: dict[str, tuple[str, str]] = {
    **_PARENT_COLUMNS,
    "source": ("text", "NO"),
    "session_initiator": ("text", "YES"),
    "act_class": ("text", "YES"),
}

_COMMENT_PHRASES: dict[str, str] = {
    "source": "How the row reached the store",
    "session_initiator": "Who started the session",
    "act_class": "Kind of act",
}

_TENANT = uuid.UUID("5b0f3c1e-2a7d-4e61-8f09-3c2d1e0a9b77")
_DEVICE = uuid.UUID("0e6c1a52-93f4-4d0b-8a27-61b5d4c7f310")
_SESSION = uuid.UUID("c3a19e52-7f40-4b8d-a6e1-0d5f2b9c8e14")
_AT = datetime(2026, 11, 5, 9, 0, 28, 174000, tzinfo=UTC)

# coord's INSERT as it stands before it knows the new columns.
_EMITTED_INSERT = text(
    """
    INSERT INTO coord.operator_inputs
        (tenant_id, channel, actor_class, occurred_at, idempotency_key)
    VALUES (:tid, 'local_terminal', 'human', :at, :key)
    """
)
_BACKFILL_INSERT = text(
    """
    INSERT INTO coord.operator_inputs
        (tenant_id, device_id, channel, actor_class, occurred_at,
         idempotency_key, source, session_initiator, act_class)
    VALUES (:tid, :did, 'local_terminal', 'human', :at, :key,
            'transcript_backfill', :initiator, 'work')
    ON CONFLICT (idempotency_key) DO NOTHING
    """
)


def _columns(engine: Engine) -> dict[str, tuple[str, str]]:
    """``{column_name: (data_type, is_nullable)}`` for ``coord.operator_inputs``."""
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                """
                SELECT column_name, data_type, is_nullable
                  FROM information_schema.columns
                 WHERE table_schema = 'coord' AND table_name = 'operator_inputs'
                """
            )
        ).all()
    return {name: (dtype, nullable) for name, dtype, nullable in rows}


def _keys(engine: Engine) -> set[str]:
    """The idempotency keys stored for this test's tenant."""
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                """
                SELECT idempotency_key FROM coord.operator_inputs
                 WHERE tenant_id = :tid
                """
            ),
            {"tid": _TENANT},
        ).all()
    return {row[0] for row in rows}


def _provenance(engine: Engine, key: str) -> tuple[str, str | None, str | None]:
    """The one row stored under ``key``, as (source, initiator, class)."""
    with engine.connect() as conn:
        row = conn.execute(
            text(
                """
                SELECT source, session_initiator, act_class
                  FROM coord.operator_inputs WHERE idempotency_key = :key
                """
            ),
            {"key": key},
        ).one()
    return (row[0], row[1], row[2])


@pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason=(
        "Postgres not reachable at the conftest URL. CI provisions a "
        "postgres service; locally, point QONTINUI_TEST_PG_DSN at one."
    ),
)
def test_coordinput_02_separates_backfilled_rows_from_emitted_ones() -> None:
    """Honest defaults, stored provenance, the head-level privacy pin, reversal."""
    root = backend_root()
    before_key = f"{_TENANT}:{_SESSION}:input:local_terminal:1"
    after_key = f"{_TENANT}:{_SESSION}:input:local_terminal:2"
    backfill_key = f"{_TENANT}:backfill:{_DEVICE}:{_SESSION}:{_AT.isoformat()}:work"

    with ephemeral_database(admin_database_url(), "coordinput02_test") as (
        engine,
        url,
    ):
        run_alembic(root, url, "upgrade", _PARENT_REVISION_ID)
        assert _columns(engine) == _PARENT_COLUMNS
        with engine.begin() as conn:
            conn.execute(
                _EMITTED_INSERT, {"tid": _TENANT, "at": _AT, "key": before_key}
            )

        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert _columns(engine) == _EXPECTED_COLUMNS
        source = column_info(engine, "operator_inputs", "source")
        assert source is not None and source[2] == "'emitted'::text"

        # The stored row, and a writer that names none of the new columns.
        with engine.begin() as conn:
            conn.execute(_EMITTED_INSERT, {"tid": _TENANT, "at": _AT, "key": after_key})
        assert _provenance(engine, before_key) == ("emitted", None, None)
        assert _provenance(engine, after_key) == ("emitted", None, None)

        # A backfill row, then a re-post that disagrees: absorbed, not applied.
        for initiator, stored in (("operator", 1), ("runner", 0)):
            with engine.begin() as conn:
                result = conn.execute(
                    _BACKFILL_INSERT,
                    {
                        "tid": _TENANT,
                        "did": _DEVICE,
                        "at": _AT,
                        "key": backfill_key,
                        "initiator": initiator,
                    },
                )
                assert result.rowcount == stored
        assert _provenance(engine, backfill_key) == (
            "transcript_backfill",
            "operator",
            "work",
        )

        # Each comment sits on its own column.
        for column, phrase in _COMMENT_PHRASES.items():
            comment = column_comment(engine, "operator_inputs", column)
            assert comment is not None and phrase in comment, column

        # Reversal removes the backfilled row and keeps the emitted ones, so a
        # re-upgrade cannot relabel a backfilled row as emitted.
        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        assert _columns(engine) == _PARENT_COLUMNS
        assert _keys(engine) == {before_key, after_key}

        # The privacy pin, at the head of the chain rather than at this revision.
        # Last, and never downgraded from: a later revision may refuse to reverse.
        run_alembic(root, url, "upgrade", "heads")
        assert _columns(engine) == _EXPECTED_COLUMNS, (
            "a later revision moved coord.operator_inputs' column set. It is a "
            "privacy contract: read coordinput_01's 'The privacy rule' first."
        )
        assert _provenance(engine, before_key) == ("emitted", None, None)
