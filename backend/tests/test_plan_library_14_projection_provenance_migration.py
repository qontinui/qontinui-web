"""Round-trip + upsert-target test for ``plan_library_14_projection_provenance``.

Phase 5 of
``2026-12-08-the-factory-rebuilds-a-component-from-intent-and-recorded-behaviour``.

The API suite runs against a ``create_all`` schema built from the MODEL, so it
cannot notice a migration that disagrees with it. The disagreements that would
bite only in production are the two ``ON CONFLICT ON CONSTRAINT`` names and the
builds' ``NULLS NOT DISTINCT``, so the walk below runs the crud's EXACT
statements against the alembic-built tables.

Substrate is ``tests/_alembic_harness``. ⚠️ A skip proves nothing — point it at
a live instance with ``QONTINUI_TEST_PG=localhost:<port>``.
"""

from __future__ import annotations

import re
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from app.crud.work_artifact_projections import (
    build_upsert_statement,
    projection_upsert_statement,
)
from app.db.base import Base
from app.models.work_artifact_projection import (
    WorkArtifactProjection,
    WorkArtifactProjectionBuild,
)
from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    declared_parent_revision_id,
    ephemeral_database,
    run_alembic,
    table_exists,
)

_REVISION_ID = "plan_library_14_projection_provenance"
_PARENT_REVISION_ID = "acctwin_01_account_window_session_events"
_REVISION_FILENAME = "plan_library_14_projection_provenance.py"
_PROJECTIONS = "work_artifact_projections"
_BUILDS = "work_artifact_projection_builds"
_MODELS = {
    _PROJECTIONS: WorkArtifactProjection,
    _BUILDS: WorkArtifactProjectionBuild,
}


def _revision_source() -> str:
    return (backend_root() / "alembic" / "versions" / _REVISION_FILENAME).read_text(
        encoding="utf-8"
    )


def test_down_revision_pins_the_parent_on_one_line() -> None:
    source = _revision_source()
    assert re.search(r'^down_revision = "[^"]+"$', source, re.MULTILINE), (
        "down_revision must be one unannotated line"
    )
    declared = declared_parent_revision_id(source, _REVISION_FILENAME)
    assert declared == _PARENT_REVISION_ID


def test_the_revision_id_is_unique_in_the_chain() -> None:
    versions = backend_root() / "alembic" / "versions"
    same_id = [
        path.name
        for path in versions.glob("*.py")
        if re.search(
            rf'^revision[^=]*=\s*["\']{re.escape(_REVISION_ID)}["\']',
            path.read_text(encoding="utf-8"),
            re.MULTILINE,
        )
    ]
    assert same_id == [_REVISION_FILENAME]


_PG_SKIP = pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason=(
        "Postgres not reachable at the conftest URL. CI provisions a "
        "postgres service; locally, set QONTINUI_TEST_PG=localhost:<port> "
        "before running this test."
    ),
)


def _columns(engine: Engine, table: str) -> dict[str, bool]:
    """Column → nullable, as the migration built it."""
    with engine.connect() as conn:
        return {
            r.column_name: r.is_nullable == "YES"
            for r in conn.execute(
                text(
                    "SELECT column_name, is_nullable FROM information_schema.columns "
                    "WHERE table_schema = 'agent' AND table_name = :t"
                ),
                {"t": table},
            )
        }


def _objects(engine: Engine, table: str) -> tuple[set[str], set[str]]:
    """Named (non-PK, non-FK, non-NOT-NULL) constraints, and VALID indexes."""
    with engine.connect() as conn:
        constraints = conn.execute(
            text(
                "SELECT conname FROM pg_constraint WHERE contype IN ('c', 'u') "
                "AND conrelid = to_regclass('agent.' || :t)"
            ),
            {"t": table},
        ).scalars()
        indexes = conn.execute(
            text(
                "SELECT c.relname FROM pg_index i "
                "JOIN pg_class c ON c.oid = i.indexrelid "
                "WHERE i.indisvalid AND i.indrelid = to_regclass('agent.' || :t)"
            ),
            {"t": table},
        ).scalars()
        return set(constraints), set(indexes)


def _definitions(engine: Engine, table: str) -> set[str]:
    """Types, nullability, defaults, constraints and indexes, as Postgres
    spells them, so the migration and the models can be compared whole."""
    with engine.connect() as conn:
        return set(
            conn.execute(
                text(
                    "SELECT format('%s %s null=%s default=%s', column_name, "
                    "data_type || coalesce(character_maximum_length::text, ''), "
                    "is_nullable, column_default) FROM information_schema.columns "
                    "WHERE table_schema = 'agent' AND table_name = :t "
                    "UNION ALL SELECT conname || ' ' || pg_get_constraintdef(oid) "
                    "FROM pg_constraint WHERE conrelid = to_regclass('agent.' || :t) "
                    "UNION ALL SELECT pg_get_indexdef(indexrelid) FROM pg_index "
                    "WHERE indrelid = to_regclass('agent.' || :t)"
                ),
                {"t": table},
            ).scalars()
        )


def _push(
    engine: Engine,
    artifact_id: uuid.UUID,
    *,
    seen_at: datetime,
    digest: str = "p1",
    **build: Any,
) -> None:
    identity: dict[str, Any] = {
        "producer": "parser",
        "producer_src_hash": "s",
        "git_sha": "abc",
        "git_dirty": "false",
        "rust_src_hash": "r",
        "writer_device_id": None,
        **build,
    }
    with engine.begin() as conn:
        projection_id = conn.execute(
            projection_upsert_statement(
                artifact_id=artifact_id,
                content_sha256="c1",
                projection_sha256=digest,
                projection={"status": "draft"},
                seen_at=seen_at,
            )
        ).scalar_one()
        conn.execute(
            build_upsert_statement(
                projection_id=projection_id, seen_at=seen_at, **identity
            )
        )


def _count(engine: Engine, table: str) -> int:
    with engine.connect() as conn:
        return int(
            conn.execute(text(f"SELECT count(*) FROM agent.{table}")).scalar_one()
        )


@_PG_SKIP
def test_upgrade_upsert_downgrade_upgrade_round_trip() -> None:
    root = backend_root()
    with ephemeral_database(admin_database_url(), "planlib_proj") as (engine, db_url):
        run_alembic(root, db_url, "upgrade", "head")

        for table, model in _MODELS.items():
            mapped = model.__table__
            assert _columns(engine, table) == {
                c.name: bool(c.nullable) for c in mapped.columns
            }
            constraints, indexes = _objects(engine, table)
            named = {
                str(c.name)
                for c in mapped.constraints
                if c.name and "pkey" not in c.name
            }
            assert constraints == {n for n in named if not n.endswith("_fkey")}
            assert {str(i.name) for i in mapped.indexes} <= indexes

        with engine.begin() as conn:
            artifact_id = conn.execute(
                text(
                    "INSERT INTO agent.work_artifacts "
                    "(id, kind, slug, title, status, body, content_sha256) "
                    "VALUES (gen_random_uuid(), 'plan', 's', 't', 'draft', 'b', 'c1') "
                    "RETURNING id"
                )
            ).scalar_one()

        later = datetime.now(UTC)
        first = later - timedelta(minutes=5)
        device = uuid.uuid4()
        _push(engine, artifact_id, seen_at=first)
        _push(engine, artifact_id, seen_at=later)  # NULL writer: the same row
        # A slower server's clock never moves last_seen_at back.
        _push(engine, artifact_id, seen_at=first)
        _push(engine, artifact_id, seen_at=later, writer_device_id=device)
        assert (_count(engine, _PROJECTIONS), _count(engine, _BUILDS)) == (1, 2)
        with engine.connect() as conn:
            row = conn.execute(
                text(
                    "SELECT first_seen_at, last_seen_at, push_count "
                    f"FROM agent.{_BUILDS} WHERE writer_device_id IS NULL"
                )
            ).one()
            assert tuple(row) == (first, later, 3)
            output = conn.execute(
                text(f"SELECT first_seen_at, last_seen_at FROM agent.{_PROJECTIONS}")
            ).one()
            assert tuple(output) == (first, later)

        with pytest.raises(IntegrityError):
            _push(engine, artifact_id, seen_at=later, git_dirty="no")

        # The record goes with its artifact, and only then.
        with engine.begin() as conn:
            conn.execute(text("DELETE FROM agent.work_artifacts"))
        assert (_count(engine, _PROJECTIONS), _count(engine, _BUILDS)) == (0, 0)

        run_alembic(root, db_url, "downgrade", _PARENT_REVISION_ID)
        assert not table_exists(engine, "agent", _PROJECTIONS)
        assert not table_exists(engine, "agent", _BUILDS)

        run_alembic(root, db_url, "upgrade", "head")
        migrated = {table: _definitions(engine, table) for table in _MODELS}
        assert all(migrated.values())
        with engine.begin() as conn:
            conn.execute(text(f"DROP TABLE agent.{_BUILDS}, agent.{_PROJECTIONS}"))
        Base.metadata.create_all(
            engine, tables=[model.__table__ for model in _MODELS.values()]
        )
        assert {table: _definitions(engine, table) for table in _MODELS} == migrated
