"""``PUT /plan-library/edges/{edge_id}`` — correct a recorded edge in place.

The correct-forward half of Phase 5 of plan
``2026-09-20-a-recorded-delivery-scope-is-permanent-so-a-mis-declared-phase-is-uncorrectable``;
the runner's ``PUT /plan-library/links/{id}`` forwards here and was answered 405.

The fixtures mirror ``tests/test_plan_library_followups.py``.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.crud import work_artifact as crud
from app.crud import work_artifact_edge_correction as correction_crud
from app.crud import work_artifact_followup_identity as identity_crud
from app.models.work_artifact import WORK_ARTIFACT_RELATIONS, WorkArtifactEdge
from app.schemas.plan_library import EDGE_REASON_MAX_CHARS
from app.schemas.plan_library_followups import (
    EdgeCorrectionConflict,
    PlanLibraryNotFound,
)
from tests._plan_library_followups_support import unique_slug

API_PREFIX = "/api/v1/plan-library"
REASON = "recorded with the wrong claim"

pytestmark = pytest.mark.asyncio


@pytest_asyncio.fixture()
async def api_user(async_db_session: AsyncSession):
    from app.models.user import User

    user = User(
        email=f"edgefix_{uuid4().hex[:8]}@example.com",
        username=f"edgefix_{uuid4().hex[:8]}",
        full_name="Edge Corrector",
        is_active=True,
        is_verified=True,
    )
    async_db_session.add(user)
    await async_db_session.commit()
    await async_db_session.refresh(user)
    return user


@pytest_asyncio.fixture()
async def client(async_db_session: AsyncSession, api_user):
    from app.api.deps import (
        current_active_user,
        current_active_user_optional,
        get_async_db,
    )
    from app.api.v1.endpoints.plan_library import router
    from app.api.v1.endpoints.plan_library_followups import router as followups_router

    app = FastAPI()
    app.dependency_overrides[current_active_user] = lambda: api_user
    app.dependency_overrides[current_active_user_optional] = lambda: api_user

    async def _db_override():
        yield async_db_session

    app.dependency_overrides[get_async_db] = _db_override
    app.include_router(followups_router, prefix=API_PREFIX)
    app.include_router(router, prefix=API_PREFIX)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as http_client:
        yield http_client


async def _artifact(client: httpx.AsyncClient, stem: str) -> str:
    resp = await client.post(
        API_PREFIX,
        json={
            "kind": "plan",
            "slug": unique_slug(stem),
            "title": stem,
            "status": "VETTED",
            "body": f"# {stem}\n\n{uuid4().hex}",
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["artifact"]["id"]


async def _link(
    client: httpx.AsyncClient,
    source: str,
    to_id: str | None,
    relation: str,
    note: str | None = None,
    **extra: object,
) -> str:
    resp = await client.post(
        f"{API_PREFIX}/{source}/edges",
        json={"relation": relation, "to_id": to_id, "note": note, **extra},
    )
    assert resp.status_code in (200, 201), resp.text
    return resp.json()["id"]


async def _raw_followup(
    db: AsyncSession, source: str, note: str, to_id: str | None = None
) -> str:
    """A bare follow-up (no anchors, no size class), written beneath the door."""
    edge_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO agent.work_artifact_edges (id, from_id, to_id, relation, note)"
            " VALUES (:id, :source, :to_id, 'spawned_followup', :note)"
        ),
        {
            "id": edge_id,
            "source": UUID(source),
            "to_id": UUID(to_id) if to_id else None,
            "note": note,
        },
    )
    await db.commit()
    return str(edge_id)


async def _put(
    client: httpx.AsyncClient,
    edge_id: str,
    relation: str,
    to_id: str | None,
    note: str | None,
    reason: str = REASON,
) -> httpx.Response:
    """The body the runner's ``correct_link_handler`` sends, key for key."""
    return await client.put(
        f"{API_PREFIX}/edges/{edge_id}",
        json={"relation": relation, "to_id": to_id, "note": note, "reason": reason},
    )


async def _stored(client: httpx.AsyncClient, source: str, edge_id: str) -> dict:
    resp = await client.get(f"{API_PREFIX}/{source}", params={"include_coord": False})
    assert resp.status_code == 200, resp.text
    [edge] = [e for e in resp.json()["edges"] if e["id"] == edge_id]
    return edge


def _refused(resp: httpx.Response, error: str) -> dict[str, Any]:
    assert resp.status_code == 409, resp.text
    declared = EdgeCorrectionConflict.model_validate(resp.json())
    assert declared.model_dump(mode="json") == resp.json()
    detail = resp.json()["detail"]
    assert detail["error"] == error, detail
    return detail


class TestCorrect:
    async def test_the_claim_is_replaced_in_place_and_the_old_one_kept(
        self, client: httpx.AsyncClient, api_user
    ) -> None:
        source, wrong, right = [await _artifact(client, s) for s in ("s", "w", "r")]
        edge_id = await _link(client, source, wrong, "depends_on", "old note")
        before = await _stored(client, source, edge_id)
        assert before["source"] is None and before["corrected_replaced"] is None

        resp = await _put(client, edge_id, "supersedes", right, "new note")

        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["changed"] is True
        assert (body["relation"], body["to_id"], body["note"]) == (
            "supersedes",
            right,
            "new note",
        )
        for identity in ("id", "from_id", "created_at", "created_by"):
            assert body[identity] == before[identity]
        assert body["source"] == "corrected"
        assert body["corrected_reason"] == REASON
        assert body["corrected_at"] and body["corrected_by"]
        assert body["corrected_replaced"] == [
            {
                "relation": "depends_on",
                "to_id": wrong,
                "note": "old note",
                "corrected_at": None,
                "corrected_by": None,
                "corrected_reason": None,
            }
        ]
        # The artifact read serves the same row.
        stored = await _stored(client, source, edge_id)
        assert {k: body[k] for k in stored} == stored

    async def test_every_replaced_claim_is_kept_flat_and_in_order(
        self, client: httpx.AsyncClient
    ) -> None:
        source, a, b = [await _artifact(client, s) for s in ("s", "a", "b")]
        edge_id = await _link(client, source, a, "feeds", "one")
        await _put(client, edge_id, "feeds", b, "two", "first fix")
        resp = await _put(client, edge_id, "feeds", a, "three", "second fix")
        assert resp.status_code == 200, resp.text
        replaced = resp.json()["corrected_replaced"]
        assert [(c["note"], c["corrected_reason"]) for c in replaced] == [
            ("one", None),
            ("two", "first fix"),
        ]
        # The stored list, not only the instance the write returned.
        stored = await _stored(client, source, edge_id)
        assert stored["corrected_replaced"] == replaced

    async def test_restating_the_stored_claim_writes_nothing(
        self, client: httpx.AsyncClient
    ) -> None:
        source, a, b = [await _artifact(client, s) for s in ("s", "a", "b")]
        edge_id = await _link(client, source, a, "feeds")
        first = (await _put(client, edge_id, "feeds", b, None)).json()
        replay = await _put(client, edge_id, "feeds", b, None, "another reason")
        assert replay.status_code == 200, replay.text
        assert replay.json() == {**first, "changed": False}

    async def test_the_old_triple_is_free_again(
        self, client: httpx.AsyncClient
    ) -> None:
        source, a, b = [await _artifact(client, s) for s in ("s", "a", "b")]
        edge_id = await _link(client, source, a, "depends_on")
        assert (await _put(client, edge_id, "depends_on", b, None)).status_code == 200
        assert await _link(client, source, a, "depends_on") != edge_id


class TestRefusedInput:
    @pytest.mark.parametrize(
        "relation", [r for r in WORK_ARTIFACT_RELATIONS if r != "spawned_followup"]
    )
    async def test_a_two_ended_relation_needs_a_target(
        self, client: httpx.AsyncClient, relation: str
    ) -> None:
        source, a = [await _artifact(client, s) for s in ("s", "a")]
        edge_id = await _link(client, source, a, "feeds")
        resp = await _put(client, edge_id, relation, None, "n")
        assert resp.status_code == 422, resp.text
        assert (await _stored(client, source, edge_id))["source"] is None

    @pytest.mark.parametrize("missing", ["relation", "to_id", "note", "reason"])
    async def test_every_key_is_required(
        self, client: httpx.AsyncClient, missing: str
    ) -> None:
        source, a = [await _artifact(client, s) for s in ("s", "a")]
        edge_id = await _link(client, source, a, "feeds")
        body = {"relation": "feeds", "to_id": a, "note": None, "reason": REASON}
        del body[missing]
        resp = await client.put(f"{API_PREFIX}/edges/{edge_id}", json=body)
        assert resp.status_code == 422, resp.text

    async def test_bad_values_are_refused(self, client: httpx.AsyncClient) -> None:
        source, a = [await _artifact(client, s) for s in ("s", "a")]
        edge_id = await _link(client, source, a, "feeds")
        url = f"{API_PREFIX}/edges/{edge_id}"
        good = {"relation": "supersedes", "to_id": a, "note": None, "reason": REASON}
        for bad in (
            {"reason": " \n"},
            {"reason": "x" * (EDGE_REASON_MAX_CHARS + 1)},
            {"relation": "nonsense"},
            {"from_id": a},
            {"to_id": source},
            {"relation": "spawned_followup", "note": "\t \n"},
        ):
            resp = await client.put(url, json={**good, **bad})
            assert resp.status_code == 422, (bad, resp.text)
        assert (await client.put(url, json=good)).status_code == 200

    async def test_an_unknown_edge_or_target_is_a_404(
        self, client: httpx.AsyncClient
    ) -> None:
        source, a = [await _artifact(client, s) for s in ("s", "a")]
        edge_id = await _link(client, source, a, "feeds")
        for resp in (
            await _put(client, str(uuid4()), "feeds", a, None),
            await _put(client, edge_id, "feeds", str(uuid4()), None),
        ):
            assert resp.status_code == 404, resp.text
            PlanLibraryNotFound.model_validate(resp.json())

    async def test_another_organizations_edge_and_target_are_404s(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        async def foreign(stem: str):
            artifact, _, _ = await crud.upsert_artifact(
                async_db_session,
                org_id=uuid4(),
                user_id=None,
                kind="plan",
                slug=unique_slug(stem),
                title=stem,
                status="VETTED",
                body=stem,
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

        theirs, other = await foreign("theirs"), await foreign("other")
        their_edge, _ = await crud.create_edge(
            async_db_session,
            from_artifact=theirs,
            to_artifact=other,
            relation="feeds",
            note=None,
            created_by="test",
        )
        source, a = [await _artifact(client, s) for s in ("s", "a")]
        mine = await _link(client, source, a, "feeds")
        assert (
            await _put(client, str(their_edge.id), "feeds", a, None)
        ).status_code == 404
        assert (
            await _put(client, mine, "feeds", str(theirs.id), None)
        ).status_code == 404


class TestDuplicates:
    async def test_another_edges_triple_is_a_conflict_naming_it(
        self, client: httpx.AsyncClient
    ) -> None:
        source, a, b = [await _artifact(client, s) for s in ("s", "a", "b")]
        holder = await _link(client, source, a, "depends_on")
        edge_id = await _link(client, source, b, "depends_on")
        detail = _refused(
            await _put(client, edge_id, "depends_on", a, "n"),
            "edge_correction_conflict",
        )
        assert (detail["edge_id"], detail["existing_edge_id"]) == (edge_id, holder)
        assert (await _stored(client, source, edge_id))["to_id"] == b

    @pytest.mark.parametrize("holder_state", ["open", "owned", "resolved"])
    async def test_a_note_already_recorded_is_a_conflict_whatever_its_state(
        self,
        client: httpx.AsyncClient,
        async_db_session: AsyncSession,
        holder_state: str,
    ) -> None:
        """The note is the identity: no guard index covers an open row against
        an owned or resolved one, only the lookup does."""
        source, owner = [await _artifact(client, s) for s in ("s", "o")]
        holder = await _raw_followup(
            async_db_session,
            source,
            "the finding",
            owner if holder_state == "owned" else None,
        )
        if holder_state == "resolved":
            resp = await client.post(
                f"{API_PREFIX}/edges/{holder}/resolution",
                json={"resolution": "dismissed", "resolution_note": "not real"},
            )
            assert resp.status_code == 200, resp.text
        edge_id = await _raw_followup(async_db_session, source, "typo")
        detail = _refused(
            await _put(client, edge_id, "spawned_followup", None, "\t the finding\n"),
            "edge_correction_conflict",
        )
        assert detail["existing_edge_id"] == holder

    async def test_another_relation_entering_a_taken_note_is_a_conflict(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        source, a = [await _artifact(client, s) for s in ("s", "a")]
        holder = await _raw_followup(async_db_session, source, "the finding")
        edge_id = await _link(client, source, a, "feeds", "the finding")
        detail = _refused(
            await _put(client, edge_id, "spawned_followup", a, "the finding"),
            "edge_correction_conflict",
        )
        assert detail["existing_edge_id"] == holder

    async def test_legacy_copies_under_other_owners_do_not_block_an_owner_fix(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        source, a, b, c = [await _artifact(client, s) for s in ("s", "a", "b", "c")]
        first = await _raw_followup(async_db_session, source, "n", a)
        second = await _raw_followup(async_db_session, source, "n", b)
        # b already holds it, so moving the first copy there is refused...
        detail = _refused(
            await _put(client, first, "spawned_followup", b, "n"),
            "edge_correction_conflict",
        )
        assert detail["existing_edge_id"] == second
        # ...and moving it to an owner who does not is not.
        resp = await _put(client, first, "spawned_followup", c, "n")
        assert resp.status_code == 200, resp.text


class TestFollowups:
    async def test_a_note_fix_keeps_the_followups_facts(
        self, client: httpx.AsyncClient
    ) -> None:
        source = await _artifact(client, "s")
        edge_id = await _link(
            client,
            source,
            None,
            "spawned_followup",
            "tpyo",
            anchors=[{"repo": "qontinui/qontinui-web", "path": "backend/app/main.py"}],
            size_class="small",
        )
        before = await _stored(client, source, edge_id)
        resp = await _put(client, edge_id, "spawned_followup", None, "typo")
        assert resp.status_code == 200, resp.text
        assert resp.json()["followup"] == before["followup"]
        assert resp.json()["followup"]["state"] == "open"

    async def test_carried_state_refuses_another_relation(
        self, client: httpx.AsyncClient
    ) -> None:
        source, a = [await _artifact(client, s) for s in ("s", "a")]
        edge_id = await _link(
            client,
            source,
            None,
            "spawned_followup",
            "n",
            anchors=[{"repo": "qontinui/qontinui-web", "path": "backend/app/main.py"}],
            size_class="small",
        )
        detail = _refused(
            await _put(client, edge_id, "depends_on", a, "n"),
            "edge_correction_refused",
        )
        assert "anchors" in detail["message"] and "size class" in detail["message"]
        assert (await _stored(client, source, edge_id))["source"] is None

    async def test_a_resolved_followup_cannot_be_given_an_owner(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        source, a = [await _artifact(client, s) for s in ("s", "a")]
        edge_id = await _raw_followup(async_db_session, source, "n")
        resp = await client.post(
            f"{API_PREFIX}/edges/{edge_id}/resolution",
            json={"resolution": "dismissed", "resolution_note": "not real"},
        )
        assert resp.status_code == 200, resp.text
        detail = _refused(
            await _put(client, edge_id, "spawned_followup", a, "n"),
            "edge_correction_refused",
        )
        assert "dismissed" in detail["message"]

    async def test_a_wrong_owner_is_corrected_and_can_be_returned_to_the_queue(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        source, a, b = [await _artifact(client, s) for s in ("s", "a", "b")]
        edge_id = await _raw_followup(async_db_session, source, "n", a)
        resp = await _put(client, edge_id, "spawned_followup", b, "n")
        assert resp.json()["followup"]["state"] == "claimed", resp.text
        resp = await _put(client, edge_id, "spawned_followup", None, "n")
        assert resp.json()["followup"]["state"] == "open", resp.text

    async def test_a_bare_followup_can_become_another_relation(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        source, a = [await _artifact(client, s) for s in ("s", "a")]
        edge_id = await _raw_followup(async_db_session, source, "n")
        resp = await _put(client, edge_id, "depends_on", a, None)
        assert resp.status_code == 200, resp.text
        assert resp.json()["followup"] is None


class TestStaleReads:
    """The caller's read is not the row: another writer committed in between."""

    async def _read(self, db: AsyncSession, edge_id: str) -> WorkArtifactEdge:
        """A detached copy, so the row can move underneath it."""
        edge = await db.get(WorkArtifactEdge, UUID(edge_id), populate_existing=True)
        assert edge is not None
        return WorkArtifactEdge(
            id=edge.id,
            from_id=edge.from_id,
            to_id=edge.to_id,
            relation=edge.relation,
            note=edge.note,
        )

    async def test_a_claim_since_the_read_is_not_undone(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        source, owner = [await _artifact(client, s) for s in ("s", "o")]
        edge_id = await _raw_followup(async_db_session, source, "tpyo")
        stale = await self._read(async_db_session, edge_id)
        await identity_crud.claim_followup(async_db_session, UUID(edge_id), UUID(owner))
        with pytest.raises(correction_crud.EdgeChangedConcurrently):
            await correction_crud.correct_edge(
                async_db_session,
                stale,
                relation="spawned_followup",
                to_id=None,
                note="typo",
                reason=REASON,
                actor=None,
            )
        assert (await _stored(client, source, edge_id))["to_id"] == owner

    async def test_a_target_deleted_since_it_was_resolved_is_a_404(
        self,
        client: httpx.AsyncClient,
        async_db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        source, a, gone = [await _artifact(client, s) for s in ("s", "a", "gone")]
        edge_id = await _link(client, source, a, "feeds")
        real = correction_crud.correct_edge

        async def deleted_first(db, *args, **kwargs):
            await db.execute(
                text("DELETE FROM agent.work_artifacts WHERE id = :id"),
                {"id": UUID(gone)},
            )
            return await real(db, *args, **kwargs)

        monkeypatch.setattr(correction_crud, "correct_edge", deleted_first)
        resp = await _put(client, edge_id, "feeds", gone, None)
        assert resp.status_code == 404, resp.text
        assert gone in resp.json()["detail"]
        assert (await _stored(client, source, edge_id))["to_id"] == a

    async def test_a_note_changed_since_the_read_is_a_retry_not_an_overwrite(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        source = await _artifact(client, "s")
        edge_id = await _raw_followup(async_db_session, source, "one")
        stale = await self._read(async_db_session, edge_id)
        await _put(client, edge_id, "spawned_followup", None, "two")
        with pytest.raises(correction_crud.EdgeChangedConcurrently):
            await correction_crud.correct_edge(
                async_db_session,
                stale,
                relation="spawned_followup",
                to_id=None,
                note="three",
                reason=REASON,
                actor=None,
            )

    async def test_a_deleted_edge_is_vanished(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        source = await _artifact(client, "s")
        edge_id = await _raw_followup(async_db_session, source, "one")
        stale = await self._read(async_db_session, edge_id)
        await async_db_session.execute(
            text("DELETE FROM agent.work_artifact_edges WHERE id = :id"),
            {"id": UUID(edge_id)},
        )
        with pytest.raises(identity_crud.FollowupVanished):
            await correction_crud.correct_edge(
                async_db_session,
                stale,
                relation="spawned_followup",
                to_id=None,
                note="two",
                reason=REASON,
                actor=None,
            )

    async def test_a_claim_of_an_edge_corrected_to_another_relation_is_refused(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        """The claim route's relation check runs before the lock; this is the
        one under it."""
        source, a = [await _artifact(client, s) for s in ("s", "a")]
        edge_id = await _link(client, source, a, "feeds")
        with pytest.raises(identity_crud.EdgeNotAFollowup) as refused:
            await identity_crud.claim_followup(async_db_session, UUID(edge_id), UUID(a))
        assert refused.value.relation == "feeds"

    async def test_the_claim_route_answers_that_refusal_as_its_422(
        self,
        client: httpx.AsyncClient,
        async_db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        source, a = [await _artifact(client, s) for s in ("s", "a")]
        edge_id = await _raw_followup(async_db_session, source, "n")
        real = identity_crud.claim_followup

        async def corrected_first(db, edge, to_id):
            await db.execute(
                text(
                    "UPDATE agent.work_artifact_edges "
                    "SET relation = 'feeds', to_id = :to WHERE id = :id"
                ),
                {"to": UUID(a), "id": edge},
            )
            return await real(db, edge, to_id)

        monkeypatch.setattr(identity_crud, "claim_followup", corrected_first)
        resp = await client.patch(f"{API_PREFIX}/edges/{edge_id}", json={"to_id": a})
        assert resp.status_code == 422, resp.text
        assert "'feeds'" in resp.json()["detail"]

    async def test_a_key_taken_after_the_lookup_is_the_same_conflict(
        self,
        client: httpx.AsyncClient,
        async_db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        source, a, b = [await _artifact(client, s) for s in ("s", "a", "b")]
        holder = await _link(client, source, a, "depends_on")
        edge_id = await _link(client, source, b, "depends_on")
        real, calls = correction_crud._holder, []

        async def blind_once(*args, **kwargs):
            calls.append(1)
            return None if len(calls) == 1 else await real(*args, **kwargs)

        monkeypatch.setattr(correction_crud, "_holder", blind_once)
        detail = _refused(
            await _put(client, edge_id, "depends_on", a, None),
            "edge_correction_conflict",
        )
        assert detail["existing_edge_id"] == holder and len(calls) == 2
        # Only the savepoint rolled back: the session still works, unchanged.
        assert (await _stored(client, source, edge_id))["to_id"] == b


async def test_the_real_router_serves_put_beside_the_other_edge_doors() -> None:
    from app.api.v1.api import api_router

    doors = {
        (method, route.path)
        for route in api_router.routes
        for method in getattr(route, "methods", None) or ()
    }
    assert ("PUT", "/plan-library/edges/{edge_id}") in doors
    assert ("PATCH", "/plan-library/edges/{edge_id}") in doors
    assert ("PUT", "/plan-library/edges/{edge_id}/anchors") in doors
