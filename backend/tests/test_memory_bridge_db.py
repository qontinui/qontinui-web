"""DB-backed tests for the MEMORY.md bridge indexer (Phase 5).

Same pgvector fixture posture as ``tests/test_memory_api_db.py``, plus a
test-local mirror of the ``coord.memories`` table (per the
``coord_memories`` + ``coord_tenant_scope_columns`` alembic migrations),
and the ``coord.memories_latest`` view built from the revision that
defines it (``coordmem_01``), not from a copy. Covers: initial
mirror, idempotent re-run, version-bump supersede, content-neutral
version bump (dedup, no churn), removal → tombstone, the NULL-tenant
skip, and the ``source.lifecycle_hold`` gate on ``list_bridged_records``
(which is what keeps this AUTOMATIC job off a held row, since the
``mark_superseded``/``tombstone_record`` writes it reaches honour no
hold themselves).
"""

from __future__ import annotations

import asyncio
import hashlib
from collections.abc import Awaitable, Callable, Generator
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import NullPool

from app.jobs.memory_bridge import bridge_sync_once
from app.services import memory_store as store
from tests._alembic_harness import backend_root, load_revision_module
from tests.conftest import TEST_DATABASE_URL
from tests.test_memory_api_db import _SETUP_SQL, _exec, _scalar

# The view's SELECT comes from the revision that defines it, so this mirror
# cannot keep testing an old definition after the chain moves on. A later
# revision that re-defines coord.memories_latest must re-point this.
_VIEW_REVISION = load_revision_module(
    backend_root()
    / "alembic"
    / "versions"
    / "coordmem_01_memories_latest_per_tenant.py",
    "coordmem_01_bridge_mirror",
)

# Mirrors alembic ``coord_memories`` (+ the tenant_id column from
# ``coord_tenant_scope_columns``, and the per-tenant key from ``coordmem_02``);
# the view is ``coordmem_01``'s. The mirror is dropped and re-created first:
# ``CREATE TABLE IF NOT EXISTS`` would keep a table an earlier run left in the
# shared test database with the old ``UNIQUE (name, version)``. Only this
# module creates ``coord.memories`` there.
_MEMORIES_SQL = [
    "DROP VIEW IF EXISTS coord.memories_latest",
    "DROP TABLE IF EXISTS coord.memories",
    """
    CREATE TABLE IF NOT EXISTS coord.memories (
        memory_id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name               TEXT NOT NULL,
        version            BIGINT NOT NULL,
        content            TEXT NOT NULL,
        description        TEXT,
        type               TEXT,
        written_by_agent   UUID,
        written_by_device  UUID,
        written_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
        is_tombstone       BOOLEAN NOT NULL DEFAULT FALSE,
        tenant_id          UUID,
        UNIQUE (tenant_id, name, version)
    )
    """,
    "CREATE OR REPLACE VIEW coord.memories_latest AS "
    + _VIEW_REVISION.MEMORIES_LATEST_SELECT,
]


@pytest.fixture(scope="module")
def memory_engine(
    request: pytest.FixtureRequest,
) -> Generator[AsyncEngine, None, None]:
    engine = create_async_engine(TEST_DATABASE_URL, poolclass=NullPool, echo=False)
    try:
        _exec(engine, ["SELECT 1"])
    except Exception as exc:  # pragma: no cover — infra-dependent
        asyncio.run(engine.dispose())
        pytest.skip(f"test PostgreSQL unavailable: {exc}")
    request.getfixturevalue("test_database_lock")
    try:
        _exec(engine, ["CREATE EXTENSION IF NOT EXISTS vector"])
    except Exception as exc:  # pragma: no cover — infra-dependent
        asyncio.run(engine.dispose())
        pytest.skip(f"pgvector unavailable in test PostgreSQL: {exc}")

    _exec(engine, _SETUP_SQL)
    _exec(engine, _MEMORIES_SQL)
    yield engine
    asyncio.run(engine.dispose())


@pytest.fixture()
def db(memory_engine: AsyncEngine) -> Generator[AsyncEngine, None, None]:
    _exec(
        memory_engine,
        [
            "DELETE FROM coord.memory_records",
            "DELETE FROM coord.tenant_policies",
            "DELETE FROM coord.memory_jobs",
            "DELETE FROM coord.memories",
        ],
    )
    yield memory_engine


def _run[T](engine: AsyncEngine, fn: Callable[[AsyncSession], Awaitable[T]]) -> T:
    async def _go() -> T:
        maker = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
        async with maker() as session:
            result = await fn(session)
            await session.commit()
            return result

    return asyncio.run(_go())


def _sync(engine: AsyncEngine) -> dict[str, int]:
    return _run(engine, bridge_sync_once)


def _write_memory(
    engine: AsyncEngine,
    tenant_id: UUID | None,
    name: str,
    version: int,
    content: str,
    *,
    is_tombstone: bool = False,
) -> None:
    _exec(
        engine,
        [
            """
            INSERT INTO coord.memories
                (name, version, content, is_tombstone, tenant_id)
            VALUES (:name, :version, :content, :is_tombstone, :tenant_id)
            """
        ],
        name=name,
        version=version,
        content=content,
        is_tombstone=is_tombstone,
        tenant_id=tenant_id,
    )


def _bridged(engine: AsyncEngine, tenant_id: UUID) -> list[dict[str, Any]]:
    """Live bridged records for a tenant, as plain dicts."""

    async def _go(session: AsyncSession) -> list[dict[str, Any]]:
        records = await store.list_bridged_records(session, now=datetime.now(UTC))
        return [
            {"name": name, "memory_id": memory_id, "version": version}
            for (t, name), (memory_id, version) in records.items()
            if t == tenant_id
        ]

    return _run(engine, _go)


def _record_field(engine: AsyncEngine, memory_id: UUID, column: str) -> Any:
    return _scalar(
        engine,
        f"SELECT {column} FROM coord.memory_records WHERE memory_id = :m",
        m=memory_id,
    )


def _job_rows(engine: AsyncEngine, tenant_id: UUID) -> list[dict[str, Any]]:
    """The tenant's queued jobs — what the bridge now produces instead of
    vectors."""

    async def _go() -> list[dict[str, Any]]:
        async with engine.connect() as conn:
            rows = await conn.execute(
                text(
                    "SELECT job_id, kind, target_ids, input_texts, status "
                    "FROM coord.memory_jobs WHERE tenant_id = :t"
                ),
                {"t": tenant_id},
            )
            return [dict(r) for r in rows.mappings()]

    return asyncio.run(_go())


class TestBridgeUpsert:
    def test_initial_mirror_and_idempotent_rerun(self, db: AsyncEngine) -> None:
        tenant = uuid4()
        _write_memory(db, tenant, "proj_alpha_notes", 1, "alpha memory body")
        _write_memory(db, tenant, "feedback_beta", 1, "beta memory body")

        stats = _sync(db)
        assert stats == {
            "upserted": 2,
            "superseded": 0,
            "supersede_refused": 0,
            "tombstoned": 0,
            "enqueued": 1,
        }

        bridged = {r["name"]: r for r in _bridged(db, tenant)}
        assert set(bridged) == {"proj_alpha_notes", "feedback_beta"}
        record_id = bridged["proj_alpha_notes"]["memory_id"]
        assert _record_field(db, record_id, "kind") == "reference"
        assert _record_field(db, record_id, "scope") == "tenant"
        assert _record_field(db, record_id, "title") == "proj_alpha_notes"
        assert _record_field(db, record_id, "content") == "alpha memory body"
        assert _record_field(db, record_id, "source->>'bridge'") == "coord.memories"
        assert (
            _record_field(db, record_id, "source->>'memory_name'") == "proj_alpha_notes"
        )
        assert _record_field(db, record_id, "source->>'version'") == "1"
        # Bridged rows land UNVECTORIZED — the bridge loads no embedding
        # model. The vector arrives later, from a runner draining the
        # embedding job this pass enqueued.
        assert _record_field(db, record_id, "embedding") is None
        assert _record_field(db, record_id, "embedding_model") is None

        # Re-run: nothing to do, and no duplicate rows.
        stats = _sync(db)
        assert stats == {
            "upserted": 0,
            "superseded": 0,
            "supersede_refused": 0,
            "tombstoned": 0,
            "enqueued": 0,
        }
        count = _scalar(
            db,
            "SELECT count(*) FROM coord.memory_records WHERE tenant_id = :t",
            t=tenant,
        )
        assert count == 2

    def test_landed_rows_are_null_embedding_and_enqueued(self, db: AsyncEngine) -> None:
        """The bridge lands unvectorized rows + one embedding job.

        The vector is the runner's to pay for: this job loads no model.
        The rows stay FTS-retrievable meanwhile.
        """
        tenant = uuid4()
        _write_memory(db, tenant, "proj_alpha_notes", 1, "alpha memory body")
        _write_memory(db, tenant, "feedback_beta", 1, "beta memory body")

        stats = _sync(db)
        assert stats["upserted"] == 2
        assert stats["enqueued"] == 1

        landed = {r["memory_id"] for r in _bridged(db, tenant)}
        for memory_id in landed:
            assert _record_field(db, memory_id, "embedding") is None

        jobs = _job_rows(db, tenant)
        assert len(jobs) == 1
        assert jobs[0]["kind"] == "embedding"
        assert jobs[0]["status"] == "pending"
        assert {UUID(str(t)) for t in jobs[0]["target_ids"]} == landed
        assert sorted(jobs[0]["input_texts"]) == [
            "alpha memory body",
            "beta memory body",
        ]

    def test_repeated_tick_does_not_reenqueue(self, db: AsyncEngine) -> None:
        """The 15-minute cadence must not pile up duplicate embedding jobs.

        The compare-first pass returns early on an in-sync run, and the
        queue's live-status `input_hash` dedupe backstops the case where a
        run that upserts ANY name re-walks that tenant's whole list.
        """
        tenant = uuid4()
        _write_memory(db, tenant, "proj_alpha_notes", 1, "alpha memory body")
        assert _sync(db)["enqueued"] == 1

        # Tick 2: fully in sync → nothing enqueued.
        assert _sync(db)["enqueued"] == 0

        # Tick 3: a NEW name forces the tenant's list to be re-walked. The
        # already-queued row must not be enqueued a second time — only the
        # new row's job appears.
        _write_memory(db, tenant, "feedback_beta", 1, "beta memory body")
        assert _sync(db)["enqueued"] == 1

        jobs = _job_rows(db, tenant)
        assert len(jobs) == 2
        queued_targets = [t for j in jobs for t in j["target_ids"]]
        # No row is covered by two live jobs.
        assert len(queued_targets) == len(set(queued_targets))

    def test_version_bump_supersedes_prior_record(self, db: AsyncEngine) -> None:
        tenant = uuid4()
        _write_memory(db, tenant, "proj_alpha_notes", 1, "first body")
        _sync(db)
        (old,) = _bridged(db, tenant)

        _write_memory(db, tenant, "proj_alpha_notes", 2, "second body, revised")
        stats = _sync(db)
        assert stats["upserted"] == 1
        assert stats["superseded"] == 1

        (live,) = _bridged(db, tenant)
        assert live["version"] == 2
        assert live["memory_id"] != old["memory_id"]
        assert _record_field(db, old["memory_id"], "superseded_by") == live["memory_id"]
        assert _record_field(db, old["memory_id"], "valid_until") is not None

    def test_content_neutral_version_bump_dedups(self, db: AsyncEngine) -> None:
        tenant = uuid4()
        _write_memory(db, tenant, "feedback_beta", 1, "unchanged body")
        _sync(db)
        (before,) = _bridged(db, tenant)

        _write_memory(db, tenant, "feedback_beta", 2, "unchanged body")
        stats = _sync(db)
        assert stats["upserted"] == 1
        assert stats["superseded"] == 0  # same row, just a refreshed stamp

        (after,) = _bridged(db, tenant)
        assert after["memory_id"] == before["memory_id"]
        assert after["version"] == 2

        # Converged: the next run is a no-op.
        stats = _sync(db)
        assert stats == {
            "upserted": 0,
            "superseded": 0,
            "supersede_refused": 0,
            "tombstoned": 0,
            "enqueued": 0,
        }

    def test_tenants_are_isolated(self, db: AsyncEngine) -> None:
        tenant_a, tenant_b = uuid4(), uuid4()
        _write_memory(db, tenant_a, "a_memory", 1, "body for tenant a")
        _write_memory(db, tenant_b, "b_memory", 1, "body for tenant b")
        _sync(db)
        assert [r["name"] for r in _bridged(db, tenant_a)] == ["a_memory"]
        assert [r["name"] for r in _bridged(db, tenant_b)] == ["b_memory"]

    def test_a_name_held_by_two_tenants_is_bridged_for_both(
        self, db: AsyncEngine
    ) -> None:
        """Each tenant's latest version of a shared name is its own.

        The view ``coordmem_01`` replaced kept ONE row per name across all
        tenants, so tenant A's memory left the bridge's key set the moment
        tenant B wrote a higher version of the same name, and the bridge then
        tombstoned A's record.
        """
        tenant_a, tenant_b = uuid4(), uuid4()
        _write_memory(db, tenant_a, "shared_name", 1, "tenant a body")
        _write_memory(db, tenant_b, "shared_name", 2, "tenant b body")

        stats = _sync(db)
        assert stats["upserted"] == 2
        assert stats["tombstoned"] == 0
        assert [(r["name"], r["version"]) for r in _bridged(db, tenant_a)] == [
            ("shared_name", 1)
        ]
        assert [(r["name"], r["version"]) for r in _bridged(db, tenant_b)] == [
            ("shared_name", 2)
        ]

        # Converged, and nothing flaps: the next pass changes nothing.
        assert _sync(db) == {
            "upserted": 0,
            "superseded": 0,
            "supersede_refused": 0,
            "tombstoned": 0,
            "enqueued": 0,
        }

    def test_two_tenants_at_the_same_version_bridge_independently(
        self, db: AsyncEngine
    ) -> None:
        """Both tenants hold version 1 of one name (``coordmem_02``'s key).

        Under the old global ``UNIQUE (name, version)`` the second insert was a
        ``unique_violation``; coord numbers versions per tenant, so every
        tenant's first write of a name is version 1.
        """
        tenant_a, tenant_b = uuid4(), uuid4()
        _write_memory(db, tenant_a, "shared_name", 1, "tenant a body")
        _write_memory(db, tenant_b, "shared_name", 1, "tenant b body")

        stats = _sync(db)
        assert stats["upserted"] == 2
        assert stats["tombstoned"] == 0
        assert [(r["name"], r["version"]) for r in _bridged(db, tenant_a)] == [
            ("shared_name", 1)
        ]
        assert [(r["name"], r["version"]) for r in _bridged(db, tenant_b)] == [
            ("shared_name", 1)
        ]


class TestBridgeTombstone:
    def test_removed_memory_tombstones_bridged_record(self, db: AsyncEngine) -> None:
        tenant = uuid4()
        _write_memory(db, tenant, "proj_alpha_notes", 1, "alpha body")
        _sync(db)
        (bridged,) = _bridged(db, tenant)

        # Coord retracts the memory the way DELETE /coord/memory/:name does:
        # it appends ONE tombstone version. The view takes the latest version
        # per (tenant, name) and drops it when it is a tombstone, so the name
        # leaves the view and the bridge tombstones its record.
        _write_memory(db, tenant, "proj_alpha_notes", 2, "", is_tombstone=True)
        stats = _sync(db)
        assert stats["tombstoned"] == 1

        assert _record_field(db, bridged["memory_id"], "is_tombstone") is True
        assert _bridged(db, tenant) == []

        # Idempotent afterwards.
        stats = _sync(db)
        assert stats == {
            "upserted": 0,
            "superseded": 0,
            "supersede_refused": 0,
            "tombstoned": 0,
            "enqueued": 0,
        }

    def test_another_tenants_tombstone_leaves_a_live_record(
        self, db: AsyncEngine
    ) -> None:
        """A tombstone retracts only its own tenant's memory of that name."""
        tenant_a, tenant_b = uuid4(), uuid4()
        _write_memory(db, tenant_a, "shared_name", 1, "tenant a body")
        _sync(db)
        (bridged,) = _bridged(db, tenant_a)

        _write_memory(db, tenant_b, "shared_name", 2, "", is_tombstone=True)
        stats = _sync(db)
        assert stats["tombstoned"] == 0
        assert _record_field(db, bridged["memory_id"], "is_tombstone") is False
        assert [r["name"] for r in _bridged(db, tenant_a)] == ["shared_name"]
        assert _bridged(db, tenant_b) == []


def _set_hold(engine: AsyncEngine, memory_id: UUID, held: bool = True) -> None:
    """Flip ``source.lifecycle_hold`` on one existing bridged row."""
    _exec(
        engine,
        [
            """
            UPDATE coord.memory_records
            SET source = COALESCE(source, '{}'::jsonb)
                         || jsonb_build_object(
                                'lifecycle_hold', CAST(:held AS boolean))
            WHERE memory_id = :m
            """
        ],
        m=memory_id,
        held=held,
    )


class TestBridgeLifecycleHold:
    """``bridge_sync_once`` is AUTOMATIC (15-min cadence), so it must honour
    a hold.

    It reaches ``mark_superseded`` and ``tombstone_record``, neither of
    which honours the flag themselves — the API path uses them to LAND an
    adjudication and must be able to override a hold. The gate is on the
    bridge's own selector, ``list_bridged_records``: a held row never
    enters ``bridged``, which closes both automatic writes at once.

    Every held assertion is read from the RAW row, not via
    ``list_bridged_records`` — the gate is in that helper, so reading
    through it would be circular.
    """

    def test_held_record_is_not_superseded_by_a_version_bump(
        self, db: AsyncEngine
    ) -> None:
        tenant = uuid4()
        _write_memory(db, tenant, "proj_alpha_notes", 1, "first body")
        _sync(db)
        (old,) = _bridged(db, tenant)
        _set_hold(db, old["memory_id"])

        _write_memory(db, tenant, "proj_alpha_notes", 2, "second body, revised")
        stats = _sync(db)
        assert stats["superseded"] == 0

        assert _record_field(db, old["memory_id"], "superseded_by") is None
        assert _record_field(db, old["memory_id"], "valid_until") is None
        assert _record_field(db, old["memory_id"], "is_tombstone") is False

    def test_unheld_record_is_still_superseded_by_a_version_bump(
        self, db: AsyncEngine
    ) -> None:
        """Positive control: identical flow, ``lifecycle_hold: false``."""
        tenant = uuid4()
        _write_memory(db, tenant, "proj_alpha_notes", 1, "first body")
        _sync(db)
        (old,) = _bridged(db, tenant)
        _set_hold(db, old["memory_id"], held=False)

        _write_memory(db, tenant, "proj_alpha_notes", 2, "second body, revised")
        stats = _sync(db)
        assert stats["superseded"] == 1
        assert _record_field(db, old["memory_id"], "superseded_by") is not None

    def test_held_record_is_not_tombstoned_when_the_memory_is_retracted(
        self, db: AsyncEngine
    ) -> None:
        tenant = uuid4()
        _write_memory(db, tenant, "held_note", 1, "held body")
        _write_memory(db, tenant, "loose_note", 1, "loose body")
        _sync(db)
        by_name = {r["name"]: r for r in _bridged(db, tenant)}
        _set_hold(db, by_name["held_note"]["memory_id"])

        # Coord retracts BOTH memories.
        _exec(db, ["UPDATE coord.memories SET is_tombstone = true"])
        stats = _sync(db)

        # Only the unheld one is tombstoned — the positive control that
        # keeps this from passing on a row that was never a candidate.
        assert stats["tombstoned"] == 1
        assert (
            _record_field(db, by_name["held_note"]["memory_id"], "is_tombstone")
            is False
        )
        assert (
            _record_field(db, by_name["held_note"]["memory_id"], "valid_until") is None
        )
        assert (
            _record_field(db, by_name["loose_note"]["memory_id"], "is_tombstone")
            is True
        )


class TestBridgeRedaction:
    def test_planted_secret_is_redacted_before_storage(self, db: AsyncEngine) -> None:
        """Bridged coord.memories content passes through redact_text —
        the secret never lands in coord.memory_records, and the stored
        content_hash covers the REDACTED text (dedup keys line up with
        API-written rows)."""
        tenant = uuid4()
        _write_memory(
            db,
            tenant,
            "ops_creds_note",
            1,
            "the deploy key AKIAIOSFODNN7EXAMPLE was rotated yesterday",
        )
        stats = _sync(db)
        assert stats["upserted"] == 1

        (bridged,) = _bridged(db, tenant)
        content = _record_field(db, bridged["memory_id"], "content")
        assert "AKIAIOSFODNN7EXAMPLE" not in content
        assert "[REDACTED:aws_key]" in content
        stored_hash = _record_field(db, bridged["memory_id"], "content_hash")
        assert stored_hash == hashlib.sha256(str(content).encode("utf-8")).hexdigest()

        # Converged: the next run is a no-op (the version stamp matches).
        assert _sync(db) == {
            "upserted": 0,
            "superseded": 0,
            "supersede_refused": 0,
            "tombstoned": 0,
            "enqueued": 0,
        }


class TestBridgeSkips:
    def test_null_tenant_memories_are_skipped(self, db: AsyncEngine) -> None:
        _write_memory(db, None, "unbound_memory", 1, "no tenant binding")
        stats = _sync(db)
        assert stats == {
            "upserted": 0,
            "superseded": 0,
            "supersede_refused": 0,
            "tombstoned": 0,
            "enqueued": 0,
        }
        count = _scalar(db, "SELECT count(*) FROM coord.memory_records")
        assert count == 0
