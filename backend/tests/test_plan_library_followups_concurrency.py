"""Real concurrent writers for the follow-up identity and claim doors.

Split from ``test_plan_library_followups`` (Phase 7 of
``2026-11-08-a-plan-can-own-many-followups-from-one-source-plan``): separate
sessions, separate connections, transactions that COMMIT.
"""

from __future__ import annotations

import asyncio
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from app.crud import work_artifact as crud
from app.crud import work_artifact_followup_identity as identity_crud
from app.models.work_artifact import (
    NOTE_TRIM_CHARS,
    WorkArtifact,
    WorkArtifactEdge,
)
from tests._plan_library_followups_support import unique_slug

pytestmark = pytest.mark.asyncio


# ===========================================================================
# REAL concurrency: separate sessions, separate connections, transactions that
# COMMIT. The tests in ``test_plan_library_followups`` simulate a lost race by patching a lookup inside ONE
# session bound to an outer transaction; they cannot show that the database
# actually serializes anything, which is what the advisory lock is for.
# ===========================================================================


class _Rendezvous:
    """Hold the first writer at the door until BOTH have done their lookup.

    Forces the interleaving that makes a lookup-only identity unsound: two
    writers each look a finding up, each find nothing, and only then write. When
    the code under test serializes them the second writer cannot reach its lookup
    while the first holds the lock, so the first is released as soon as a writer
    is SEEN blocked on THIS finding's advisory lock (``pg_locks``), not after a
    timeout for a partner that cannot arrive. Only that one lock counts: the key
    is the one ``identity_crud`` takes for ``(source, note)``, computed by ``identity_crud``'s own
    SQL, so an unrelated backend waiting on some other advisory lock in the same
    database (a migration lock, a parallel test) cannot open the door before the
    second writer has looked up. ``released_by`` records which way the door
    opened; ``"cap"`` means neither happened, and the test then proved nothing.
    """

    CAP_SECONDS = 20.0
    BOTH = "both writers reached the door"
    BLOCKED = "a writer is blocked on this finding's advisory lock"
    CAP = "cap"

    def __init__(
        self,
        engine: AsyncEngine,
        *,
        source: WorkArtifact,
        note: str,
        parties: int = 2,
    ) -> None:
        self.engine = engine
        self.source_id = source.id
        self.note = note
        self.parties = parties
        self.arrived = 0
        self.released = asyncio.Event()
        self.released_by: str | None = None

    def _open(self, how: str) -> None:
        if self.released_by is None:
            self.released_by = how
        self.released.set()

    async def arrive(self) -> None:
        self.arrived += 1
        if self.arrived >= self.parties:
            self._open(self.BOTH)
            return
        loop = asyncio.get_running_loop()
        deadline = loop.time() + self.CAP_SECONDS
        async with self.engine.connect() as probe:
            key = (
                await probe.execute(
                    text("SELECT " + identity_crud._FOLLOWUP_IDENTITY_KEY_SQL),
                    {
                        "from_id": str(self.source_id),
                        "note": self.note,
                        "chars": NOTE_TRIM_CHARS,
                    },
                )
            ).scalar_one()
            # pg_locks shows a one-bigint advisory key as classid = its high 32
            # bits and objid = its low 32 bits, both unsigned, with objsubid 1.
            high, low = (key >> 32) & 0xFFFFFFFF, key & 0xFFFFFFFF
            while not self.released.is_set():
                blocked = (
                    await probe.execute(
                        text(
                            "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' "
                            "AND NOT granted AND objsubid = 1 "
                            "AND classid = CAST(:high AS oid) "
                            "AND objid = CAST(:low AS oid) "
                            "AND database = (SELECT oid FROM "
                            "pg_database WHERE datname = current_database())"
                        ),
                        {"high": high, "low": low},
                    )
                ).scalar_one()
                if blocked:
                    self._open(self.BLOCKED)
                    return
                if loop.time() > deadline:
                    self._open(self.CAP)
                    return
                await asyncio.sleep(0.02)

    def proved_something(self) -> bool:
        return self.released_by in {self.BOTH, self.BLOCKED}


class _CommittingWorld:
    """Sessions whose transactions really commit, in an organization bucket of
    their own (``organization_id`` has no FK), so that nothing a test leaves
    behind - even when interrupted - is visible to any other test's queue."""

    def __init__(self, engine: AsyncEngine) -> None:
        self.engine = engine
        self.org_id = uuid4()
        self.sessions = async_sessionmaker(engine, expire_on_commit=False)

    async def artifact(self, stem: str) -> WorkArtifact:
        async with self.sessions() as session:
            artifact, _, _ = await crud.upsert_artifact(
                session,
                org_id=self.org_id,
                user_id=None,
                kind="plan",
                slug=unique_slug(stem),
                title=stem,
                status="VETTED",
                body=f"# {stem}\n{uuid4().hex}",
                source_path=None,
                source_repo=None,
                work_unit_slug=None,
                repos=[],
                authored_at=None,
                captured_by="agent",
                change_description=None,
                created_by="test",
            )
            return artifact

    async def raw_open_followup(self, source: WorkArtifact, note: str) -> UUID:
        """An OPEN follow-up inserted raw and COMMITTED - the open twin an earlier
        build left, which the door no longer writes."""
        edge_id = uuid4()
        async with self.sessions() as session:
            await session.execute(
                text(
                    "INSERT INTO agent.work_artifact_edges "
                    "(id, from_id, to_id, relation, note) "
                    "VALUES (:id, :source, NULL, 'spawned_followup', :note)"
                ),
                {"id": edge_id, "source": source.id, "note": note},
            )
            await session.commit()
        return edge_id

    async def edges_of(self, source: WorkArtifact) -> list[WorkArtifactEdge]:
        async with self.sessions() as session:
            rows = await session.execute(
                select(WorkArtifactEdge).where(WorkArtifactEdge.from_id == source.id)
            )
            return list(rows.scalars())

    async def cleanup(self) -> None:
        async with self.engine.begin() as conn:
            await conn.execute(
                text("DELETE FROM agent.work_artifacts WHERE organization_id = :org"),
                {"org": self.org_id},
            )


@pytest_asyncio.fixture()
async def committing_world(test_engine: AsyncEngine):
    world = _CommittingWorld(test_engine)
    try:
        yield world
    finally:
        await world.cleanup()


class TestRealConcurrentWriters:
    """Each test runs two writers on two real connections and forces the
    interleaving that a lookup-only identity cannot survive."""

    @staticmethod
    def _gate_lookup(
        monkeypatch: pytest.MonkeyPatch,
        engine: AsyncEngine,
        attribute: str,
        *,
        source: WorkArtifact,
        note: str,
    ) -> _Rendezvous:
        """Make ``crud.<attribute>`` hold each writer after its lookup."""
        gate = _Rendezvous(engine, source=source, note=note)
        real = getattr(crud, attribute)

        async def gated(*args, **kwargs):
            found = await real(*args, **kwargs)
            await gate.arrive()
            return found

        monkeypatch.setattr(crud, attribute, gated)
        return gate

    async def test_two_owners_posting_one_finding_at_once_cannot_both_win(
        self,
        committing_world: _CommittingWorld,
        test_engine: AsyncEngine,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        """C6 - ``(S, A, note)`` and ``(S, B, note)``: the database keys owned
        rows by owner, so it refuses neither; only the lock can."""
        world = committing_world
        source = await world.artifact("c6-source")
        owner_a = await world.artifact("c6-owner-a")
        owner_b = await world.artifact("c6-owner-b")
        note = "a finding two plans post at the same moment"
        gate = self._gate_lookup(
            monkeypatch, test_engine, "_find_existing_edge", source=source, note=note
        )

        async def post(owner: WorkArtifact, spelling: str):
            async with world.sessions() as session:
                return await crud.create_edge(
                    session,
                    from_artifact=source,
                    to_artifact=owner,
                    relation="spawned_followup",
                    note=spelling,
                    created_by="test",
                )

        # The second writer pads the same words with tab, space and newline -
        # characters in the trim set of the lookup, of the lock key AND of both
        # guard indexes - so each of them reads it as the SAME finding.
        results = await asyncio.gather(
            post(owner_a, note),
            post(owner_b, f"\t{note} \n"),
            return_exceptions=True,
        )

        assert gate.proved_something(), f"released by {gate.released_by!r}"
        wins = [r for r in results if isinstance(r, tuple)]
        losses = [r for r in results if isinstance(r, BaseException)]
        assert len(wins) == 1 and wins[0][1] is True, results
        assert len(losses) == 1, results
        assert isinstance(losses[0], identity_crud.FollowupAlreadyClaimed), results
        # The loser is told who owns the finding: the winner's owner.
        assert losses[0].to_id == wins[0][0].to_id
        assert [e.id for e in await world.edges_of(source)] == [wins[0][0].id]

    async def test_an_open_and_an_owned_post_of_one_finding_at_once_cannot_both_insert(
        self,
        committing_world: _CommittingWorld,
        test_engine: AsyncEngine,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        """C7 - a one-ended and a two-ended post of one note: the open guard and
        the owned guard cover disjoint populations, so only the lock stops both."""
        world = committing_world
        source = await world.artifact("c7-source")
        owner = await world.artifact("c7-owner")
        note = "a finding posted open and owned at the same moment"
        gate = self._gate_lookup(
            monkeypatch, test_engine, "_find_existing_edge", source=source, note=note
        )

        async def post(to_artifact: WorkArtifact | None):
            async with world.sessions() as session:
                return await crud.create_edge(
                    session,
                    from_artifact=source,
                    to_artifact=to_artifact,
                    relation="spawned_followup",
                    note=note,
                    created_by="test",
                )

        results = await asyncio.gather(post(None), post(owner), return_exceptions=True)

        assert gate.proved_something(), f"released by {gate.released_by!r}"
        created = [
            i for i, r in enumerate(results) if isinstance(r, tuple) and r[1] is True
        ]
        assert len(created) == 1, results
        winner = results[created[0]][0]
        other = results[1 - created[0]]
        if isinstance(other, tuple):
            # The one-ended post that came second is answered with the owned row.
            assert other[1] is False and other[0].id == winner.id
        else:
            # The owned post that came second is told to claim the open one.
            assert isinstance(other, identity_crud.FollowupExistsUnowned), other
            assert other.existing_edge_id == winner.id
        assert [e.id for e in await world.edges_of(source)] == [winner.id]

    async def test_a_claim_and_a_repost_of_the_same_finding_do_not_deadlock(
        self,
        committing_world: _CommittingWorld,
        test_engine: AsyncEngine,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        """Why ``claim_followup`` takes NO advisory lock. ``create_edge`` holds the
        advisory lock and then needs the edge's ROW lock to fill a re-post's
        facts; the claim holds the row lock. A claim that also took the advisory
        lock (after its row lock, the only place it can know the key) would wait
        for the first while the first waits for it. The hazardous order is
        FORCED, not left to scheduling: the re-post takes the advisory lock
        first and the claim only starts once it has, then each holds its lock
        until both are in place - and both must finish."""
        world = committing_world
        source = await world.artifact("deadlock-source")
        owner = await world.artifact("deadlock-owner")
        note = "a finding claimed while it is re-posted"
        edge_id = await world.raw_open_followup(source, note)
        gate = _Rendezvous(test_engine, source=source, note=note)
        repost_holds_the_advisory_lock = asyncio.Event()

        real_twin = identity_crud._owned_twin

        async def positioned_claim(*args, **kwargs):
            await gate.arrive()  # the claim holds the edge's ROW lock here
            return await real_twin(*args, **kwargs)

        monkeypatch.setattr(identity_crud, "_owned_twin", positioned_claim)

        async def fill_a_fact(edge: WorkArtifactEdge, created: bool) -> bool:
            repost_holds_the_advisory_lock.set()
            await gate.arrive()  # the re-post holds the ADVISORY lock here
            edge.size_class = "small"
            edge.size_class_source = "declared"
            return True

        async def repost():
            async with world.sessions() as session:
                return await crud.create_edge(
                    session,
                    from_artifact=source,
                    to_artifact=None,
                    relation="spawned_followup",
                    note=note,
                    created_by="test",
                    on_write=fill_a_fact,
                )

        async def claim():
            # Only now can the claim's row lock meet an advisory lock already held.
            await asyncio.wait_for(repost_holds_the_advisory_lock.wait(), timeout=20)
            async with world.sessions() as session:
                return await identity_crud.claim_followup(session, edge_id, owner.id)

        results = await asyncio.gather(repost(), claim(), return_exceptions=True)

        assert gate.proved_something(), f"released by {gate.released_by!r}"
        errors = [r for r in results if isinstance(r, BaseException)]
        assert not errors, errors
        stored = [e for e in await world.edges_of(source) if e.id == edge_id]
        assert len(stored) == 1
        assert stored[0].to_id == owner.id and stored[0].size_class == "small"
