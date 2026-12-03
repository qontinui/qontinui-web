"""Identified-but-unowned follow-ups — the one-ended ``spawned_followup`` edge.

Phase 7 of ``2026-08-16-plan-corpus-authority-and-run-provenance``.

A plan routinely surfaces work it deliberately does not do ("worth its own
plan"). Before this phase that lived only as prose in the plan body: no
relation expressed it, an edge needed two endpoints, and nothing could answer
"show me follow-ups with no owning plan". These tests pin the three halves of
the fix — the write, the read, and the claim — plus the regression that would
make the relaxation dangerous.

The regression, spelled out because it is the reason the phase is risky:
``GET /plan-library/candidates`` computes each plan's UNMET dependencies by
joining ``depends_on`` edges through ``to_id``. A ``depends_on`` row with a
null target would drop out of that join and a blocked plan would read as ready.
So :class:`TestNullTargetIsRejectedForEveryOtherRelation` tries each of the five
pre-existing relations INDIVIDUALLY, at the HTTP layer, where the 422 has to
come from the endpoint rather than from an IntegrityError the DB CHECK raises.

Plan ``2026-10-10-small-followups-are-recorded-but-nothing-burns-them-down``
Phase 3 extends the follow-up with a closure state and file anchors, and the
second half of this file pins it: the new write fields are optional and stored
(the note-only shape is still accepted until Phase 6 step 6), anchor paths are
refused with a reason when not normalized, every (state, target) pair of the
transition table is either legal or a 409 naming the state, a claim on a
resolved row is a 409, ``match`` returns exactly the rows anchored on the
requested paths, a resolved row leaves the open queue (and its total), each
state view reads its own rows, and the four new doors are not captured by
``/{artifact_id}`` through the REAL ``api_router``.

Layering mirrors ``tests/test_plan_library_api.py``: ``httpx.AsyncClient`` over
``ASGITransport`` so the handler shares the test's asyncio loop and session.
"""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from pydantic import BaseModel
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
)

from app.crud import work_artifact as crud
from app.models.work_artifact import (
    NOTE_TRIM_CHARS,
    SPAWNED_FOLLOWUP_RELATION,
    WORK_ARTIFACT_RELATIONS,
    WorkArtifact,
    WorkArtifactEdge,
)
from app.schemas.plan_library_followups import (
    FollowupClaimConflict,
    FollowupEdgeConflict,
    PlanLibraryNotFound,
)

API_PREFIX = "/api/v1/plan-library"

pytestmark = pytest.mark.asyncio

#: Every relation that existed before ``plan_library_03_spawned_followup``.
#: All five must still refuse a null target.
TWO_ENDED_RELATIONS = (
    "produced_report",
    "feeds",
    "authored_plan",
    "supersedes",
    "depends_on",
)

#: Every two-ended relation, including ``refutes`` — added by
#: ``plan_library_04_diagnostic_refutes`` AFTER the one-ended relaxation, so it
#: must be shown to have inherited the fence rather than assumed to.
ALL_TWO_ENDED_RELATIONS = (*TWO_ENDED_RELATIONS, "refutes")


def _slug(stem: str) -> str:
    return f"{stem}-{uuid4().hex[:10]}"


def _build_app(*, db_session: AsyncSession, user) -> FastAPI:
    """Mount both plan-library routers — the follow-up doors FIRST, exactly as
    ``app/api/v1/api.py`` orders them — with the db + both auth dependencies
    overridden."""
    from app.api.deps import (
        current_active_user,
        current_active_user_optional,
        get_async_db,
    )
    from app.api.v1.endpoints.plan_library import router as plan_library_router
    from app.api.v1.endpoints.plan_library_followups import (
        router as followups_router,
    )

    app = FastAPI()
    app.dependency_overrides[current_active_user] = lambda: user
    app.dependency_overrides[current_active_user_optional] = lambda: user

    async def _db_override():
        yield db_session

    app.dependency_overrides[get_async_db] = _db_override
    app.include_router(followups_router, prefix=API_PREFIX)
    app.include_router(plan_library_router, prefix=API_PREFIX)
    return app


@pytest_asyncio.fixture()
async def api_user(async_db_session: AsyncSession):
    from app.models.user import User

    user = User(
        email=f"followup_{uuid4().hex[:8]}@example.com",
        username=f"followup_{uuid4().hex[:8]}",
        full_name="Follow-up Tester",
        is_active=True,
        is_verified=True,
    )
    async_db_session.add(user)
    await async_db_session.commit()
    await async_db_session.refresh(user)
    return user


@pytest_asyncio.fixture()
async def client(async_db_session: AsyncSession, api_user):
    app = _build_app(db_session=async_db_session, user=api_user)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://test"
    ) as http_client:
        yield http_client


async def _make_artifact(
    client: httpx.AsyncClient, *, stem: str, kind: str = "plan"
) -> str:
    """Create one artifact through the HTTP door and return its id."""
    resp = await client.post(
        API_PREFIX,
        json={
            "kind": kind,
            "slug": _slug(stem),
            "title": f"{stem} title",
            "status": "VETTED",
            "body": f"# {stem}\n\n{uuid4().hex}",
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["artifact"]["id"]


async def _spawn(
    client: httpx.AsyncClient, artifact_id: str, note: str
) -> httpx.Response:
    """POST the one-ended form exactly as the binding contract spells it."""
    return await client.post(
        f"{API_PREFIX}/{artifact_id}/edges",
        json={"relation": "spawned_followup", "note": note, "to_id": None},
    )


# ===========================================================================
# The write
# ===========================================================================


class TestOneEndedWrite:
    async def test_spawned_followup_is_accepted_with_a_null_target(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="origin")

        created = await _spawn(client, plan, "the constraint engine needs a plan")
        assert created.status_code == 201, created.text
        body = created.json()
        assert body["relation"] == "spawned_followup"
        assert body["to_id"] is None
        assert body["from_id"] == plan
        assert body["direction"] == "outgoing"
        assert body["note"] == "the constraint engine needs a plan"
        # There is no far end, so there is nothing to denormalize.
        assert body["peer_kind"] is None
        assert body["peer_slug"] is None

    async def test_the_edge_is_visible_on_the_originating_artifact(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="visible")
        await _spawn(client, plan, "surfaced work")

        detail = await client.get(f"{API_PREFIX}/{plan}")
        assert detail.status_code == 200, detail.text
        edges = detail.json()["edges"]
        assert len(edges) == 1
        assert edges[0]["relation"] == "spawned_followup"
        assert edges[0]["to_id"] is None

    async def test_a_plan_may_surface_several_distinct_followups(
        self, client: httpx.AsyncClient
    ) -> None:
        """Two DIFFERENT notes are two findings, not a duplicate."""
        plan = await _make_artifact(client, stem="several")

        first = await _spawn(client, plan, "first finding")
        second = await _spawn(client, plan, "second finding")
        assert first.status_code == 201, first.text
        assert second.status_code == 201, second.text
        assert first.json()["id"] != second.json()["id"]

        listing = await client.get(f"{API_PREFIX}/followups")
        assert listing.json()["total"] == 2

    async def test_reposting_the_same_note_is_idempotent(
        self, client: httpx.AsyncClient
    ) -> None:
        """The corpus is fed by repeatable writers; a re-post is not a row.

        Keyed on ``(from_id, relation, btrim(note))`` — the grain of the partial
        unique index, up to the server-version-dependent trim-set difference
        documented at ``NOTE_TRIM_CHARS`` — so a difference in space, tab or
        newline folds too.
        """
        plan = await _make_artifact(client, stem="repost")

        first = await _spawn(client, plan, "one finding")
        assert first.status_code == 201, first.text

        again = await _spawn(client, plan, "  one finding  ")
        assert again.status_code == 200, again.text
        assert again.json()["id"] == first.json()["id"]

        listing = await client.get(f"{API_PREFIX}/followups")
        assert listing.json()["total"] == 1

    @pytest.mark.parametrize("note", ["", "   ", "\n\t "])
    async def test_a_blank_note_is_rejected(
        self, client: httpx.AsyncClient, note: str
    ) -> None:
        """With no far end the note IS the payload — a blank one is a dead row."""
        plan = await _make_artifact(client, stem="blanknote")
        resp = await _spawn(client, plan, note)
        assert resp.status_code == 422, resp.text
        assert "note" in resp.text

    async def test_a_missing_note_is_rejected(self, client: httpx.AsyncClient) -> None:
        plan = await _make_artifact(client, stem="nonote")
        resp = await client.post(
            f"{API_PREFIX}/{plan}/edges",
            json={"relation": "spawned_followup", "to_id": None},
        )
        assert resp.status_code == 422, resp.text

    async def test_from_id_is_rejected_because_the_relation_is_outgoing(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="wrongdir")
        other = await _make_artifact(client, stem="wrongdir-peer")
        resp = await client.post(
            f"{API_PREFIX}/{plan}/edges",
            json={
                "relation": "spawned_followup",
                "from_id": other,
                "note": "backwards",
            },
        )
        assert resp.status_code == 422, resp.text
        assert "OUTGOING" in resp.text

    async def test_a_followup_may_also_be_written_already_owned(
        self, client: httpx.AsyncClient
    ) -> None:
        """``to_id`` supplied up front is legal and is NOT an open follow-up."""
        plan = await _make_artifact(client, stem="preowned")
        owner = await _make_artifact(client, stem="preowned-target")

        resp = await client.post(
            f"{API_PREFIX}/{plan}/edges",
            json={
                "relation": "spawned_followup",
                "to_id": owner,
                "note": "already has a home",
            },
        )
        assert resp.status_code == 201, resp.text
        assert resp.json()["to_id"] == owner

        listing = await client.get(f"{API_PREFIX}/followups")
        assert listing.json()["total"] == 0


# ===========================================================================
# The regression guard — every other relation still needs a target
# ===========================================================================


class TestNullTargetIsRejectedForEveryOtherRelation:
    """One test per relation, because a failure must name the relation.

    ``depends_on`` is the one with teeth: ``/candidates`` joins it through
    ``to_id`` to compute unmet dependencies, and a null-target row would drop
    out of the join and report a blocked plan as ready. The others are checked
    for the same reason it is worth checking a fence along its whole length.
    """

    @pytest.mark.parametrize("relation", ALL_TWO_ENDED_RELATIONS)
    async def test_null_target_is_a_422(
        self, client: httpx.AsyncClient, relation: str
    ) -> None:
        plan = await _make_artifact(client, stem=f"guard-{relation}")

        resp = await client.post(
            f"{API_PREFIX}/{plan}/edges",
            json={"relation": relation, "to_id": None, "note": "no target"},
        )
        assert resp.status_code == 422, (
            f"{relation} accepted a null target: {resp.status_code} {resp.text}"
        )
        # The endpoint answers, not the database — a 500 IntegrityError would
        # also "reject" it, and that is not the same guarantee.
        assert relation in resp.text
        assert "spawned_followup" in resp.text

    @pytest.mark.parametrize("relation", ALL_TWO_ENDED_RELATIONS)
    async def test_the_two_ended_form_still_works(
        self, client: httpx.AsyncClient, relation: str
    ) -> None:
        """The negative above must not be passing because the relation broke."""
        plan = await _make_artifact(client, stem=f"ok-{relation}")
        peer = await _make_artifact(client, stem=f"ok-{relation}-peer")

        resp = await client.post(
            f"{API_PREFIX}/{plan}/edges",
            json={"relation": relation, "to_id": peer},
        )
        assert resp.status_code == 201, resp.text
        assert resp.json()["to_id"] == peer


class TestRefutesEdge:
    """``refutes`` — a measurement that FALSIFIES a standing claim.

    Plan ``2026-09-06-work-artifacts-kinds-and-edges-cannot-express-a-refutation``.
    Two-ended: the refuted artifact must exist. ``supersedes`` was the near
    miss and means "a newer version of the same thing", which is why this is a
    new member of the vocabulary rather than a re-use.
    """

    async def test_a_diagnostic_can_refute_a_plan(
        self, client: httpx.AsyncClient
    ) -> None:
        diagnostic = await _make_artifact(client, stem="measured", kind="diagnostic")
        claim = await _make_artifact(client, stem="claim")

        resp = await client.post(
            f"{API_PREFIX}/{diagnostic}/edges",
            json={
                "relation": "refutes",
                "to_id": claim,
                "note": "25,253 consults, 0 dispatched — arming the flag is inert",
            },
        )
        assert resp.status_code == 201, resp.text
        body = resp.json()
        assert body["relation"] == "refutes"
        assert body["from_id"] == diagnostic
        assert body["to_id"] == claim
        assert body["direction"] == "outgoing"
        assert body["peer_kind"] == "plan"

        # Visible from BOTH ends — the refuted claim can see what refuted it.
        seen_from_claim = await client.get(f"{API_PREFIX}/{claim}")
        assert seen_from_claim.status_code == 200, seen_from_claim.text
        incoming = [
            e for e in seen_from_claim.json()["edges"] if e["relation"] == "refutes"
        ]
        assert len(incoming) == 1
        assert incoming[0]["direction"] == "incoming"
        assert incoming[0]["peer_kind"] == "diagnostic"

    async def test_refutes_is_two_ended(self, client: httpx.AsyncClient) -> None:
        """A refutation with nothing to refute is a 422 from the endpoint.

        Covered by the parametrised fence above as well; stated on its own
        because it is the one property the plan asks a reviewer to verify.
        """
        diagnostic = await _make_artifact(client, stem="dangling", kind="diagnostic")
        resp = await client.post(
            f"{API_PREFIX}/{diagnostic}/edges",
            json={"relation": "refutes", "to_id": None, "note": "refutes nothing"},
        )
        assert resp.status_code == 422, resp.text
        assert "refutes" in resp.text

        # Nothing was written; the open-follow-ups queue is untouched.
        detail = await client.get(f"{API_PREFIX}/{diagnostic}")
        assert detail.json()["edges"] == []

    async def test_refutes_never_lists_as_an_open_followup(
        self, client: httpx.AsyncClient
    ) -> None:
        diagnostic = await _make_artifact(
            client, stem="not-a-followup", kind="diagnostic"
        )
        claim = await _make_artifact(client, stem="not-a-followup-claim")
        resp = await client.post(
            f"{API_PREFIX}/{diagnostic}/edges",
            json={"relation": "refutes", "to_id": claim},
        )
        assert resp.status_code == 201, resp.text

        listing = await client.get(f"{API_PREFIX}/followups")
        assert listing.status_code == 200, listing.text
        assert listing.json()["total"] == 0


# ===========================================================================
# The read
# ===========================================================================


class TestOpenFollowupRead:
    async def test_only_unclaimed_rows_are_returned(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="readopen")
        owner = await _make_artifact(client, stem="readopen-owner")

        open_edge = (await _spawn(client, plan, "still open")).json()["id"]
        claimed_edge = (await _spawn(client, plan, "about to be claimed")).json()["id"]

        claim = await client.patch(
            f"{API_PREFIX}/edges/{claimed_edge}", json={"to_id": owner}
        )
        assert claim.status_code == 200, claim.text

        listing = await client.get(f"{API_PREFIX}/followups")
        assert listing.status_code == 200, listing.text
        payload = listing.json()
        assert payload["total"] == 1
        assert [item["edge_id"] for item in payload["items"]] == [open_edge]

    async def test_the_row_carries_the_originating_artifact_and_an_age(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="rowshape")
        detail = (await client.get(f"{API_PREFIX}/{plan}")).json()
        await _spawn(client, plan, "needs its own investigation")

        item = (await client.get(f"{API_PREFIX}/followups")).json()["items"][0]
        assert item["from_id"] == plan
        assert item["from_slug"] == detail["slug"]
        assert item["from_kind"] == "plan"
        assert item["from_title"] == detail["title"]
        assert item["note"] == "needs its own investigation"
        assert item["created_by"]
        assert item["age_days"] >= 0.0

    async def test_ordering_is_oldest_first_and_declared(
        self, client: httpx.AsyncClient
    ) -> None:
        """An OLD unowned follow-up is the interesting one."""
        plan = await _make_artifact(client, stem="ordering")
        first = (await _spawn(client, plan, "older")).json()["id"]
        second = (await _spawn(client, plan, "newer")).json()["id"]

        payload = (await client.get(f"{API_PREFIX}/followups")).json()
        assert payload["ordering"] == "oldest_first"
        assert [i["edge_id"] for i in payload["items"]] == [first, second]

    async def test_paging_reports_the_unpaged_total(
        self, client: httpx.AsyncClient
    ) -> None:
        """A bounded page must never read as the whole queue."""
        plan = await _make_artifact(client, stem="paging")
        for n in range(3):
            assert (await _spawn(client, plan, f"finding {n}")).status_code == 201

        page = (await client.get(f"{API_PREFIX}/followups?limit=2")).json()
        assert len(page["items"]) == 2
        # ``count`` is THIS page's length; ``total`` counts from the page's
        # start, which on the first page is the whole queue.
        assert page["count"] == 2
        assert page["total"] == 3
        assert page["limit"] == 2
        assert page["truncated"] is True

        rest = (
            await client.get(
                f"{API_PREFIX}/followups",
                params={"limit": 2, "cursor": page["next_cursor"]},
            )
        ).json()
        assert len(rest["items"]) == 1
        assert rest["count"] == 1
        assert rest["total"] == 1
        assert rest["truncated"] is False
        assert rest["next_cursor"] is None
        assert {i["edge_id"] for i in page["items"]}.isdisjoint(
            {i["edge_id"] for i in rest["items"]}
        )

    async def test_candidates_folds_in_work_that_has_no_plan_yet(
        self, client: httpx.AsyncClient
    ) -> None:
        """Additive: ``items`` keeps its shape, ``open_followups`` is new."""
        plan = await _make_artifact(client, stem="candfold")
        await _spawn(client, plan, "unowned work")

        resp = await client.get(f"{API_PREFIX}/candidates?include_coord=false")
        assert resp.status_code == 200, resp.text
        payload = resp.json()

        assert payload["open_followup_total"] == 1
        assert len(payload["open_followups"]) == 1
        assert payload["count"] == len(payload["items"]) >= 1
        assert payload["open_followups"][0]["note"] == "unowned work"
        # The existing candidate shape is untouched.
        assert payload["ordering"] == "oldest_captured_first"
        assert any(item["id"] == plan for item in payload["items"])
        assert "spawned_followups" not in payload["items"][0]


# ===========================================================================
# The claim
# ===========================================================================


class TestClaim:
    async def test_claiming_sets_the_target_and_keeps_the_trail(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="claim")
        owner = await _make_artifact(client, stem="claim-owner")
        edge_id = (await _spawn(client, plan, "claim me")).json()["id"]

        claimed = await client.patch(
            f"{API_PREFIX}/edges/{edge_id}", json={"to_id": owner}
        )
        assert claimed.status_code == 200, claimed.text
        body = claimed.json()
        assert body["id"] == edge_id
        assert body["to_id"] == owner
        assert body["from_id"] == plan
        assert body["peer_slug"]

        # Dropped from the open list …
        assert (await client.get(f"{API_PREFIX}/followups")).json()["total"] == 0

        # … but still traceable from the artifact that surfaced it, and now
        # visible from the owner's side too. Nothing was deleted.
        origin_edges = (await client.get(f"{API_PREFIX}/{plan}")).json()["edges"]
        assert [e["id"] for e in origin_edges] == [edge_id]
        assert origin_edges[0]["to_id"] == owner
        assert origin_edges[0]["direction"] == "outgoing"

        owner_edges = (await client.get(f"{API_PREFIX}/{owner}")).json()["edges"]
        assert [e["id"] for e in owner_edges] == [edge_id]
        assert owner_edges[0]["direction"] == "incoming"

    async def test_double_claim_is_a_409(self, client: httpx.AsyncClient) -> None:
        """Not idempotent across targets — the second claim must not win."""
        plan = await _make_artifact(client, stem="double")
        first_owner = await _make_artifact(client, stem="double-a")
        second_owner = await _make_artifact(client, stem="double-b")
        edge_id = (await _spawn(client, plan, "contested")).json()["id"]

        assert (
            await client.patch(
                f"{API_PREFIX}/edges/{edge_id}", json={"to_id": first_owner}
            )
        ).status_code == 200

        conflict = await client.patch(
            f"{API_PREFIX}/edges/{edge_id}", json={"to_id": second_owner}
        )
        assert conflict.status_code == 409, conflict.text
        detail = _declared(conflict, FollowupClaimConflict)
        assert detail["error"] == "followup_already_claimed"
        assert detail["to_id"] == first_owner

        # The original claim survived.
        origin_edges = (await client.get(f"{API_PREFIX}/{plan}")).json()["edges"]
        assert origin_edges[0]["to_id"] == first_owner

    async def test_claiming_with_a_nonexistent_target_is_a_422(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="badtarget")
        edge_id = (await _spawn(client, plan, "target will not exist")).json()["id"]

        resp = await client.patch(
            f"{API_PREFIX}/edges/{edge_id}", json={"to_id": str(uuid4())}
        )
        assert resp.status_code == 422, resp.text

        # Nothing was written — it is still open.
        assert (await client.get(f"{API_PREFIX}/followups")).json()["total"] == 1

    async def test_claiming_an_unknown_edge_is_a_404(
        self, client: httpx.AsyncClient
    ) -> None:
        owner = await _make_artifact(client, stem="noedge")
        resp = await client.patch(
            f"{API_PREFIX}/edges/{uuid4()}", json={"to_id": owner}
        )
        assert resp.status_code == 404, resp.text

    async def test_a_two_ended_edge_cannot_be_claimed(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="notfollowup")
        peer = await _make_artifact(client, stem="notfollowup-peer")
        other = await _make_artifact(client, stem="notfollowup-other")

        edge_id = (
            await client.post(
                f"{API_PREFIX}/{plan}/edges",
                json={"relation": "depends_on", "to_id": peer},
            )
        ).json()["id"]

        resp = await client.patch(
            f"{API_PREFIX}/edges/{edge_id}", json={"to_id": other}
        )
        assert resp.status_code == 422, resp.text
        assert "depends_on" in resp.text

    async def test_the_origin_cannot_claim_its_own_followup(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="selfclaim")
        edge_id = (await _spawn(client, plan, "self")).json()["id"]

        resp = await client.patch(f"{API_PREFIX}/edges/{edge_id}", json={"to_id": plan})
        assert resp.status_code == 422, resp.text


# ===========================================================================
# The ORM metadata must mirror the migration
# ===========================================================================


class TestMetadataMirrorsTheMigration:
    """``conftest`` builds the test database from ``Base.metadata``, not alembic.

    So a guard that exists only in ``plan_library_03_spawned_followup`` is
    absent from every test here — and the API-level 422s above would then be
    the ONLY thing standing between a malformed edge and the store. These
    assertions read the live test database and pin that the model declares the
    same fences the migration does.
    """

    async def test_to_id_is_nullable(self, async_db_session: AsyncSession) -> None:
        nullable = (
            await async_db_session.execute(
                text(
                    """
                    SELECT is_nullable
                      FROM information_schema.columns
                     WHERE table_schema = 'agent'
                       AND table_name = 'work_artifact_edges'
                       AND column_name = 'to_id'
                    """
                )
            )
        ).scalar_one()
        assert nullable == "YES"

    async def test_both_guard_checks_exist(
        self, async_db_session: AsyncSession
    ) -> None:
        names = set(
            (
                await async_db_session.execute(
                    text(
                        """
                        SELECT con.conname
                          FROM pg_constraint con
                          JOIN pg_class rel ON rel.oid = con.conrelid
                          JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
                         WHERE nsp.nspname = 'agent'
                           AND rel.relname = 'work_artifact_edges'
                           AND con.contype = 'c'
                        """
                    )
                )
            )
            .scalars()
            .all()
        )
        assert "ck_work_artifact_edges_open_target" in names
        assert "ck_work_artifact_edges_followup_note" in names

    async def test_the_duplicate_guard_index_exists_and_is_partial(
        self, async_db_session: AsyncSession
    ) -> None:
        definition = (
            await async_db_session.execute(
                text(
                    """
                    SELECT indexdef
                      FROM pg_indexes
                     WHERE schemaname = 'agent'
                       AND indexname = 'uq_work_artifact_edges_open_followup'
                    """
                )
            )
        ).scalar_one()
        assert "UNIQUE" in definition.upper()
        assert "to_id IS NULL" in definition
        # The TWO-argument btrim. One-argument btrim strips spaces only, so a
        # tab-or-newline variant would slip past the guard as a distinct key.
        assert "btrim(note," in definition


# ===========================================================================
# CRUD layer — the pieces the HTTP tests cannot show directly
# ===========================================================================


class TestCrudLayer:
    async def test_claimed_followups_do_not_pollute_unmet_dependencies(
        self, async_db_session: AsyncSession
    ) -> None:
        """``load_depends_on`` must not widen to the new relation.

        A ``spawned_followup`` is NOT a dependency — the plan that surfaced the
        work is not blocked on it. If the relation leaked into the dependency
        walk, every plan that recorded a follow-up would become permanently
        unready in ``/candidates``.
        """
        origin = await _crud_artifact(async_db_session, "dep-origin")
        target = await _crud_artifact(async_db_session, "dep-target")

        await crud.create_edge(
            async_db_session,
            from_artifact=origin,
            to_artifact=None,
            relation="spawned_followup",
            note="not a dependency",
            created_by="test",
        )
        edge, _ = await crud.create_edge(
            async_db_session,
            from_artifact=origin,
            to_artifact=target,
            relation="spawned_followup",
            note="also not a dependency",
            created_by="test",
        )
        assert edge.to_id == target.id

        deps = await crud.load_depends_on(async_db_session, [origin.id])
        assert deps[origin.id] == []

    async def test_get_edge_is_scoped_by_the_originating_artifact(
        self, async_db_session: AsyncSession
    ) -> None:
        """Edges carry no org of their own; the scope is inherited.

        Without the join an edge id would be a global handle and the claim
        route's authorization would end at the artifact routes.
        """
        origin = await _crud_artifact(async_db_session, "scoped")
        edge, _ = await crud.create_edge(
            async_db_session,
            from_artifact=origin,
            to_artifact=None,
            relation="spawned_followup",
            note="scoped finding",
            created_by="test",
        )

        assert await crud.get_edge(async_db_session, edge.id, org_id=None) is not None
        assert await crud.get_edge(async_db_session, edge.id, org_id=uuid4()) is None

    async def test_claim_followup_rejects_a_second_claim(
        self, async_db_session: AsyncSession
    ) -> None:
        origin = await _crud_artifact(async_db_session, "crud-claim")
        first = await _crud_artifact(async_db_session, "crud-claim-a")
        second = await _crud_artifact(async_db_session, "crud-claim-b")

        edge, _ = await crud.create_edge(
            async_db_session,
            from_artifact=origin,
            to_artifact=None,
            relation="spawned_followup",
            note="crud contested",
            created_by="test",
        )

        claimed, changed = await crud.claim_followup(
            async_db_session, edge.id, first.id
        )
        assert claimed.to_id == first.id
        assert changed is True

        with pytest.raises(crud.FollowupAlreadyClaimed) as excinfo:
            await crud.claim_followup(async_db_session, edge.id, second.id)
        assert excinfo.value.to_id == first.id


async def _crud_artifact(db: AsyncSession, stem: str) -> WorkArtifact:
    artifact, _, _ = await crud.upsert_artifact(
        db,
        org_id=None,
        user_id=None,
        kind="plan",
        slug=_slug(stem),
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


# ===========================================================================
# Closure states and anchors — plan
# 2026-10-10-small-followups-are-recorded-but-nothing-burns-them-down Phase 3
# ===========================================================================

REPO = "acme/widgets"
OTHER_REPO = "acme/gadgets"

#: Every follow-up state a resolution can put a row in.
_STATES = ("open", "fixing", "fixed", "already_fixed", "dismissed")

#: D1's forward transitions plus the correction verb (a resting state back to
#: open, with a reason). Everything else is a 409.
_LEGAL = {
    ("open", "fixing"),
    ("open", "already_fixed"),
    ("open", "dismissed"),
    ("fixing", "fixed"),
    ("fixing", "open"),
    ("fixed", "open"),
    ("already_fixed", "open"),
    ("dismissed", "open"),
}

#: A VALID body for each target — valid as a request; whether it is legal
#: depends only on the row's current state. Its values differ from the ones
#: ``_drive`` uses, so restating a state with them CONTRADICTS what is stored.
_BODY: dict[str, dict[str, object]] = {
    "open": {"resolution": "open", "resolution_note": "reopened by the test"},
    "fixing": {"resolution": "fixing", "resolution_pr": f"{REPO}#2"},
    "fixed": {"resolution": "fixed", "resolution_commit": "def5678"},
    "already_fixed": {"resolution": "already_fixed", "resolution_commit": "def5678"},
    "dismissed": {"resolution": "dismissed", "resolution_note": "another reason"},
}


def _anchor(path: str, repo: str = REPO, **hints: object) -> dict[str, object]:
    return {"repo": repo, "path": path, **hints}


async def _spawn_with(
    client: httpx.AsyncClient, artifact_id: str, note: str, **fields: object
) -> httpx.Response:
    return await client.post(
        f"{API_PREFIX}/{artifact_id}/edges",
        json={"relation": "spawned_followup", "note": note, "to_id": None, **fields},
    )


async def _resolve(
    client: httpx.AsyncClient, edge_id: str, body: Mapping[str, object]
) -> httpx.Response:
    return await client.post(f"{API_PREFIX}/edges/{edge_id}/resolution", json=body)


async def _drive(client: httpx.AsyncClient, edge_id: str, state: str) -> None:
    """Move an OPEN follow-up into ``state`` through the door itself."""
    steps: dict[str, list[dict[str, object]]] = {
        "open": [],
        "fixing": [{"resolution": "fixing", "resolution_pr": f"{REPO}#1"}],
        "fixed": [
            {"resolution": "fixing", "resolution_pr": f"{REPO}#1"},
            {"resolution": "fixed", "resolution_commit": "abc1234"},
        ],
        "already_fixed": [
            {"resolution": "already_fixed", "resolution_commit": "abc1234"}
        ],
        "dismissed": [{"resolution": "dismissed", "resolution_note": "not worth it"}],
    }
    for body in steps[state]:
        resp = await _resolve(client, edge_id, body)
        assert resp.status_code == 200, resp.text
        assert resp.json()["changed"] is True


async def _followups(client: httpx.AsyncClient, **params: str | int) -> dict:
    resp = await client.get(f"{API_PREFIX}/followups", params=params)
    assert resp.status_code == 200, resp.text
    return resp.json()


class TestNewFieldsAreOptionalOnTheWriteDoor:
    """D3, re-vet: ``anchors`` / ``size_class`` / ``unanchored_reason`` are
    ACCEPTED and STORED now, and the note-only shape is still accepted — the
    refusal is Phase 6 step 6, after every writer sends the new shape."""

    async def test_note_only_is_still_accepted_and_reads_unanchored(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="noteonly")
        resp = await _spawn(client, plan, "a finding with no file")
        assert resp.status_code == 201, resp.text
        followup = resp.json()["followup"]
        assert followup["state"] == "open"
        assert followup["anchors"] == []
        assert followup["size_class"] is None
        assert followup["unanchored_reason"] is None
        assert followup["resolution_history"] == []

    async def test_anchors_and_size_class_are_stored_and_read_back(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="anchored")
        resp = await _spawn_with(
            client,
            plan,
            "fix the docstring",
            anchors=[
                _anchor("backend/app/a.py", line_start=10, line_end=12, symbol="A.run"),
                # Repo is case-folded: GitHub resolves owner/name case-insensitively.
                _anchor("frontend/src/b.ts", repo="Acme/Gadgets"),
            ],
            size_class="trivial",
        )
        assert resp.status_code == 201, resp.text
        followup = resp.json()["followup"]
        assert followup["size_class"] == "trivial"
        assert followup["size_class_source"] == "declared"
        assert {(a["repo"], a["path"]) for a in followup["anchors"]} == {
            (REPO, "backend/app/a.py"),
            (OTHER_REPO, "frontend/src/b.ts"),
        }
        a = next(x for x in followup["anchors"] if x["path"] == "backend/app/a.py")
        assert (a["line_start"], a["line_end"], a["symbol"]) == (10, 12, "A.run")

        # The queue row and the artifact's edge list carry the same facts.
        item = (await _followups(client))["items"][0]
        assert item["edge_id"] == resp.json()["id"]
        assert len(item["anchors"]) == 2
        detail = (await client.get(f"{API_PREFIX}/{plan}")).json()
        assert detail["edges"][0]["followup"]["size_class"] == "trivial"

    async def test_unanchored_reason_is_stored(self, client: httpx.AsyncClient) -> None:
        plan = await _make_artifact(client, stem="unanchored")
        resp = await _spawn_with(
            client, plan, "a process finding", unanchored_reason="no file is involved"
        )
        assert resp.status_code == 201, resp.text
        assert resp.json()["followup"]["unanchored_reason"] == "no file is involved"

    async def test_a_two_ended_edge_carries_no_followup_block(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="noblock")
        peer = await _make_artifact(client, stem="noblock-peer")
        resp = await client.post(
            f"{API_PREFIX}/{plan}/edges", json={"relation": "depends_on", "to_id": peer}
        )
        assert resp.status_code == 201, resp.text
        assert resp.json()["followup"] is None

    @pytest.mark.parametrize(
        ("path", "reason"),
        [
            ("/abs/path.py", "absolute"),
            ("dir/", "directory"),
            ("a//b.py", "empty segment"),
            ("a\\b.py", "backslash"),
            ("../escape.py", "'..'"),
            ("a/./b.py", "'.'"),
            (" lead.py", "whitespace"),
            ("new\nline.py", "control character"),
            ("", "empty"),
        ],
    )
    async def test_an_unnormalized_anchor_path_is_refused_with_its_reason(
        self, client: httpx.AsyncClient, path: str, reason: str
    ) -> None:
        plan = await _make_artifact(client, stem="badpath")
        resp = await _spawn_with(client, plan, "bad path", anchors=[_anchor(path)])
        assert resp.status_code == 422, resp.text
        assert reason in resp.text
        # Nothing was written.
        assert (await _followups(client))["total"] == 0

    async def test_a_bare_repo_name_is_refused(self, client: httpx.AsyncClient) -> None:
        plan = await _make_artifact(client, stem="barerepo")
        resp = await _spawn_with(
            client, plan, "bare", anchors=[_anchor("a.py", repo="widgets")]
        )
        assert resp.status_code == 422, resp.text
        assert "owner/name" in resp.text

    async def test_contradictory_or_misplaced_facts_are_refused(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="contradict")
        peer = await _make_artifact(client, stem="contradict-peer")
        both = await _spawn_with(
            client,
            plan,
            "both",
            anchors=[_anchor("a.py")],
            unanchored_reason="but also none",
        )
        assert both.status_code == 422, both.text
        blank = await _spawn_with(client, plan, "blank", unanchored_reason=" \t")
        assert blank.status_code == 422, blank.text
        duplicate = await _spawn_with(
            client, plan, "dup", anchors=[_anchor("a.py"), _anchor("a.py")]
        )
        assert duplicate.status_code == 422, duplicate.text
        assert "duplicate anchor" in duplicate.text
        wrong_relation = await client.post(
            f"{API_PREFIX}/{plan}/edges",
            json={"relation": "depends_on", "to_id": peer, "size_class": "small"},
        )
        assert wrong_relation.status_code == 422, wrong_relation.text
        assert "spawned_followup" in wrong_relation.text
        assert (await _followups(client))["total"] == 0

    async def test_a_repost_fills_what_the_row_lacks_and_overwrites_nothing(
        self, client: httpx.AsyncClient
    ) -> None:
        """Before anchors existed every follow-up was note-only; a writer
        re-posting one WITH anchors is how they arrive — not silently dropped.
        A row that already has anchors keeps them (PUT is the replace door)."""
        plan = await _make_artifact(client, stem="repostfill")
        first = await _spawn(client, plan, "a finding")
        edge_id = first.json()["id"]

        filled = await _spawn_with(
            client, plan, "a finding", anchors=[_anchor("x.py")], size_class="small"
        )
        assert filled.status_code == 200, filled.text
        assert filled.json()["id"] == edge_id
        assert [a["path"] for a in filled.json()["followup"]["anchors"]] == ["x.py"]
        assert filled.json()["followup"]["size_class"] == "small"

        again = await _spawn_with(
            client, plan, "a finding", anchors=[_anchor("y.py")], size_class="trivial"
        )
        assert again.status_code == 200, again.text
        assert [a["path"] for a in again.json()["followup"]["anchors"]] == ["x.py"]
        assert again.json()["followup"]["size_class"] == "small"

    async def test_reposting_a_resolved_followups_note_returns_it_resolved(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="repostresolved")
        edge_id = (await _spawn(client, plan, "resolved finding")).json()["id"]
        await _drive(client, edge_id, "dismissed")

        again = await _spawn(client, plan, "resolved finding")
        assert again.status_code == 200, again.text
        assert again.json()["id"] == edge_id
        assert again.json()["followup"]["state"] == "dismissed"
        assert (await _followups(client))["total"] == 0


class TestTransitions:
    @pytest.mark.parametrize("current", _STATES)
    @pytest.mark.parametrize("target", _STATES)
    async def test_the_transition_matrix(
        self, client: httpx.AsyncClient, current: str, target: str
    ) -> None:
        """Every (state, target) pair: legal → moved; restating ``open`` → a
        no-op; anything else → 409 naming the state the row is in."""
        plan = await _make_artifact(client, stem=f"mx-{current}-{target}")
        edge_id = (await _spawn(client, plan, f"{current}->{target}")).json()["id"]
        await _drive(client, edge_id, current)

        resp = await _resolve(client, edge_id, _BODY[target])
        if (current, target) in _LEGAL:
            assert resp.status_code == 200, resp.text
            assert resp.json()["changed"] is True
            assert resp.json()["followup"]["state"] == target
        elif current == target == "open":
            assert resp.status_code == 200, resp.text
            assert resp.json()["changed"] is False
        else:
            assert resp.status_code == 409, resp.text
            detail = resp.json()["detail"]
            assert detail["error"] == "followup_transition_conflict"
            assert detail["current_state"] == current
            assert detail["requested"] == target
            assert current in detail["message"]

    async def test_a_replay_is_idempotent_and_appends_no_history(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="replay")
        edge_id = (await _spawn(client, plan, "replayed")).json()["id"]
        body = {"resolution": "fixing", "resolution_pr": f"{REPO}#7"}
        assert (await _resolve(client, edge_id, body)).json()["changed"] is True
        again = await _resolve(client, edge_id, body)
        assert again.status_code == 200, again.text
        assert again.json()["changed"] is False
        assert len(again.json()["followup"]["resolution_history"]) == 1

    async def test_history_records_every_move_in_order(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="history")
        edge_id = (await _spawn(client, plan, "tracked")).json()["id"]
        for body in (
            {"resolution": "fixing", "resolution_pr": f"{REPO}#1"},
            {"resolution": "open", "resolution_note": "PR closed unlanded"},
            {"resolution": "fixing", "resolution_pr": f"{REPO}#2"},
            {"resolution": "fixed", "resolution_commit": "ABC1234"},
        ):
            assert (await _resolve(client, edge_id, body)).status_code == 200

        followup = (await _followups(client, state="fixed"))["items"][0]
        assert followup["state"] == "fixed"
        assert followup["resolution_pr"] == f"{REPO}#2"
        # A commit is stored lower-cased.
        assert followup["resolution_commit"] == "abc1234"
        assert followup["resolved_by"]
        assert followup["resolved_at"]
        history = followup["resolution_history"]
        assert [(h["from"], h["to"]) for h in history] == [
            ("open", "fixing"),
            ("fixing", "open"),
            ("open", "fixing"),
            ("fixing", "fixed"),
        ]
        # The reopen entry keeps the PR it left, and its reason.
        assert history[1]["pr"] == f"{REPO}#1"
        assert history[1]["note"] == "PR closed unlanded"
        assert history[3]["commit"] == "abc1234"
        assert all(h["by"] for h in history)

    async def test_reopen_clears_the_current_state_columns(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="reopen")
        edge_id = (await _spawn(client, plan, "reopen me")).json()["id"]
        await _drive(client, edge_id, "already_fixed")
        resp = await _resolve(
            client,
            edge_id,
            {"resolution": "open", "resolution_note": "that commit did not fix it"},
        )
        assert resp.status_code == 200, resp.text
        followup = resp.json()["followup"]
        assert followup["state"] == "open"
        for column in (
            "resolution",
            "resolution_pr",
            "resolution_commit",
            "resolution_note",
            "resolved_by",
            "resolved_at",
        ):
            assert followup[column] is None, column
        assert (await _followups(client))["total"] == 1

    @pytest.mark.parametrize(
        ("body", "needle"),
        [
            ({"resolution": "fixing"}, "resolution_pr"),
            ({"resolution": "already_fixed"}, "resolution_commit"),
            ({"resolution": "fixed"}, "resolution_commit"),
            ({"resolution": "dismissed", "resolution_note": "  "}, "resolution_note"),
            ({"resolution": "fixing", "resolution_pr": "widgets#1"}, "owner/name"),
            ({"resolution": "already_fixed", "resolution_commit": "xyz"}, "sha"),
            (
                {
                    "resolution": "fixing",
                    "resolution_pr": f"{REPO}#1",
                    "resolution_commit": "abc1234",
                },
                "does not apply",
            ),
            ({"resolution": "claimed"}, "resolution"),
        ],
    )
    async def test_an_incomplete_or_malformed_request_is_a_422(
        self, client: httpx.AsyncClient, body: dict[str, object], needle: str
    ) -> None:
        plan = await _make_artifact(client, stem="badbody")
        edge_id = (await _spawn(client, plan, "bad body")).json()["id"]
        resp = await _resolve(client, edge_id, body)
        assert resp.status_code == 422, resp.text
        assert needle in resp.text

    async def test_reopening_a_resting_state_needs_a_reason(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="reopenreason")
        edge_id = (await _spawn(client, plan, "dismissed one")).json()["id"]
        await _drive(client, edge_id, "dismissed")
        resp = await _resolve(client, edge_id, {"resolution": "open"})
        assert resp.status_code == 422, resp.text
        assert "why the closure was wrong" in resp.text

    async def test_fixed_must_name_the_pr_it_is_fixing_under(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="fixedpr")
        edge_id = (await _spawn(client, plan, "under one pr")).json()["id"]
        await _drive(client, edge_id, "fixing")
        resp = await _resolve(
            client,
            edge_id,
            {
                "resolution": "fixed",
                "resolution_pr": f"{REPO}#99",
                "resolution_commit": "abc1234",
            },
        )
        assert resp.status_code == 409, resp.text
        assert resp.json()["detail"]["resolution_pr"] == f"{REPO}#1"

    async def test_a_claimed_followup_has_no_closure_state(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="claimedclose")
        owner = await _make_artifact(client, stem="claimedclose-owner")
        edge_id = (await _spawn(client, plan, "owned")).json()["id"]
        assert (
            await client.patch(f"{API_PREFIX}/edges/{edge_id}", json={"to_id": owner})
        ).status_code == 200
        resp = await _resolve(client, edge_id, _BODY["dismissed"])
        assert resp.status_code == 409, resp.text
        assert resp.json()["detail"]["current_state"] == "claimed"

    async def test_a_two_ended_edge_and_an_unknown_edge(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="notfu")
        peer = await _make_artifact(client, stem="notfu-peer")
        edge_id = (
            await client.post(
                f"{API_PREFIX}/{plan}/edges",
                json={"relation": "depends_on", "to_id": peer},
            )
        ).json()["id"]
        resp = await _resolve(client, edge_id, _BODY["dismissed"])
        assert resp.status_code == 422, resp.text
        assert "depends_on" in resp.text
        missing = await _resolve(client, str(uuid4()), _BODY["dismissed"])
        assert missing.status_code == 404, missing.text

    @pytest.mark.parametrize("state", ["fixing", "fixed", "already_fixed", "dismissed"])
    async def test_a_resolved_followup_cannot_be_claimed(
        self, client: httpx.AsyncClient, state: str
    ) -> None:
        plan = await _make_artifact(client, stem=f"claimres-{state}")
        owner = await _make_artifact(client, stem=f"claimres-{state}-owner")
        edge_id = (await _spawn(client, plan, f"resolved {state}")).json()["id"]
        await _drive(client, edge_id, state)
        resp = await client.patch(
            f"{API_PREFIX}/edges/{edge_id}", json={"to_id": owner}
        )
        assert resp.status_code == 409, resp.text
        detail = _declared(resp, FollowupClaimConflict)
        assert detail["error"] == "followup_resolved"
        assert detail["resolution"] == state
        # Still unclaimed.
        origin_edges = (await client.get(f"{API_PREFIX}/{plan}")).json()["edges"]
        assert origin_edges[0]["to_id"] is None


class TestResolvedRowsLeaveTheOpenQueue:
    async def test_a_fixed_row_leaves_the_open_queue_and_the_total_drops(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="dropsout")
        keep = (await _spawn(client, plan, "stays open")).json()["id"]
        move = (await _spawn(client, plan, "gets fixed")).json()["id"]

        before = await client.get(f"{API_PREFIX}/candidates?include_coord=false")
        assert before.json()["open_followup_total"] == 2
        await _drive(client, move, "fixed")

        after = await client.get(f"{API_PREFIX}/candidates?include_coord=false")
        assert after.json()["open_followup_total"] == 1
        assert [f["edge_id"] for f in after.json()["open_followups"]] == [keep]
        assert [i["edge_id"] for i in (await _followups(client))["items"]] == [keep]
        fixed = await _followups(client, state="fixed")
        assert [i["edge_id"] for i in fixed["items"]] == [move]
        assert fixed["items"][0]["state"] == "fixed"

    async def test_each_state_view_reads_its_own_rows(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="views")
        ids = {}
        for state in _STATES:
            ids[state] = (await _spawn(client, plan, f"in {state}")).json()["id"]
            await _drive(client, ids[state], state)

        for state in _STATES:
            page = await _followups(client, state=state)
            assert [i["edge_id"] for i in page["items"]] == [ids[state]], state
            assert page["filters"]["state"] == state
        resolved = await _followups(client, state="resolved")
        assert {i["edge_id"] for i in resolved["items"]} == {
            ids["fixed"],
            ids["already_fixed"],
            ids["dismissed"],
        }

    async def test_an_unknown_state_is_a_422(self, client: httpx.AsyncClient) -> None:
        resp = await client.get(f"{API_PREFIX}/followups", params={"state": "claimed"})
        assert resp.status_code == 422, resp.text


class TestFollowupFilters:
    async def test_repo_size_class_and_anchored_filters(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="filters")
        in_repo = (
            await _spawn_with(
                client, plan, "in repo", anchors=[_anchor("a.py")], size_class="trivial"
            )
        ).json()["id"]
        other = (
            await _spawn_with(
                client, plan, "other repo", anchors=[_anchor("b.py", repo=OTHER_REPO)]
            )
        ).json()["id"]
        bare = (await _spawn(client, plan, "no anchor")).json()["id"]

        def ids(page: dict) -> set[str]:
            return {i["edge_id"] for i in page["items"]}

        assert ids(await _followups(client, repo=REPO)) == {in_repo}
        # The repo filter is case-folded like the stored anchors.
        assert ids(await _followups(client, repo="ACME/Widgets")) == {in_repo}
        assert ids(await _followups(client, anchored="true")) == {in_repo, other}
        assert ids(await _followups(client, anchored="false")) == {bare}
        assert ids(await _followups(client, size_class="trivial")) == {in_repo}
        assert ids(await _followups(client, size_class="unclassified")) == {
            other,
            bare,
        }
        page = await _followups(
            client, repo=REPO, size_class="trivial", anchored="true"
        )
        assert ids(page) == {in_repo}
        assert page["filters"] == {
            "state": "open",
            "repo": REPO,
            "size_class": "trivial",
            "anchored": True,
        }

    async def test_a_cursor_is_bound_to_its_filters(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="cursorbind")
        for n in range(3):
            assert (await _spawn(client, plan, f"finding {n}")).status_code == 201
        first = await _followups(client, limit=1)
        assert first["next_cursor"]
        replayed = await client.get(
            f"{API_PREFIX}/followups",
            params={"limit": 1, "cursor": first["next_cursor"], "state": "fixing"},
        )
        assert replayed.status_code == 400, replayed.text
        assert "cursor_malformed" in replayed.text

    async def test_a_malformed_repo_filter_is_a_422(
        self, client: httpx.AsyncClient
    ) -> None:
        resp = await client.get(f"{API_PREFIX}/followups", params={"repo": "widgets"})
        assert resp.status_code == 422, resp.text


class TestReplaceAnchors:
    async def test_put_replaces_the_set_and_a_restatement_changes_nothing(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="putset")
        edge_id = (
            await _spawn_with(client, plan, "put me", anchors=[_anchor("old.py")])
        ).json()["id"]
        body = {"anchors": [_anchor("new.py", line_start=4), _anchor("two.py")]}
        resp = await client.put(f"{API_PREFIX}/edges/{edge_id}/anchors", json=body)
        assert resp.status_code == 200, resp.text
        assert resp.json()["changed"] is True
        assert {a["path"] for a in resp.json()["followup"]["anchors"]} == {
            "new.py",
            "two.py",
        }
        again = await client.put(f"{API_PREFIX}/edges/{edge_id}/anchors", json=body)
        assert again.status_code == 200, again.text
        assert again.json()["changed"] is False

    async def test_a_lineless_and_a_lined_anchor_on_one_path_put_cleanly(
        self, client: httpx.AsyncClient
    ) -> None:
        """One path carrying a line-less anchor beside a lined one: the stored
        and requested sets hold ``None`` and an ``int`` in the same tuple slot,
        which a sorted comparison cannot order — every PUT 500ed."""
        plan = await _make_artifact(client, stem="putmixed")
        mixed = [_anchor("mixed.py"), _anchor("mixed.py", line_start=7, line_end=9)]
        created = await _spawn_with(client, plan, "mixed lines", anchors=mixed)
        assert created.status_code == 201, created.text
        edge_id = created.json()["id"]

        # The row as POST stored it already holds the pair; a PUT must read it.
        body = {"anchors": [*mixed, _anchor("mixed.py", line_start=20)]}
        resp = await client.put(f"{API_PREFIX}/edges/{edge_id}/anchors", json=body)
        assert resp.status_code == 200, resp.text
        assert resp.json()["changed"] is True
        stored = resp.json()["followup"]["anchors"]
        assert sorted(
            (a["line_start"] is None, a["line_start"] or 0) for a in stored
        ) == [(False, 7), (False, 20), (True, 0)]

        again = await client.put(f"{API_PREFIX}/edges/{edge_id}/anchors", json=body)
        assert again.status_code == 200, again.text
        assert again.json()["changed"] is False

    async def test_an_empty_set_needs_a_reason_and_a_set_clears_it(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="putempty")
        edge_id = (
            await _spawn_with(client, plan, "empty me", anchors=[_anchor("a.py")])
        ).json()["id"]
        bare = await client.put(
            f"{API_PREFIX}/edges/{edge_id}/anchors", json={"anchors": []}
        )
        assert bare.status_code == 422, bare.text
        assert "unanchored_reason" in bare.text

        emptied = await client.put(
            f"{API_PREFIX}/edges/{edge_id}/anchors",
            json={"anchors": [], "unanchored_reason": "the file was deleted"},
        )
        assert emptied.status_code == 200, emptied.text
        followup = emptied.json()["followup"]
        assert followup["anchors"] == []
        assert followup["unanchored_reason"] == "the file was deleted"

        refilled = await client.put(
            f"{API_PREFIX}/edges/{edge_id}/anchors",
            json={"anchors": [_anchor("b.py")]},
        )
        assert refilled.json()["followup"]["unanchored_reason"] is None
        contradiction = await client.put(
            f"{API_PREFIX}/edges/{edge_id}/anchors",
            json={"anchors": [_anchor("b.py")], "unanchored_reason": "none"},
        )
        assert contradiction.status_code == 422, contradiction.text

    async def test_size_class_travels_with_its_source_and_is_kept_when_omitted(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="putclass")
        edge_id = (
            await _spawn_with(
                client,
                plan,
                "class me",
                anchors=[_anchor("a.py")],
                size_class="trivial",
            )
        ).json()["id"]
        half = await client.put(
            f"{API_PREFIX}/edges/{edge_id}/anchors",
            json={"anchors": [_anchor("a.py")], "size_class": "small"},
        )
        assert half.status_code == 422, half.text
        swept = await client.put(
            f"{API_PREFIX}/edges/{edge_id}/anchors",
            json={
                "anchors": [_anchor("a.py")],
                "size_class": "plan_sized",
                "size_class_source": "sweep",
            },
        )
        assert swept.status_code == 200, swept.text
        assert swept.json()["followup"]["size_class"] == "plan_sized"
        assert swept.json()["followup"]["size_class_source"] == "sweep"
        kept = await client.put(
            f"{API_PREFIX}/edges/{edge_id}/anchors",
            json={"anchors": [_anchor("c.py")]},
        )
        assert kept.json()["followup"]["size_class"] == "plan_sized"

    async def _classified(
        self,
        client: httpx.AsyncClient,
        stem: str,
        *,
        size_class: str | None,
        source: str | None,
    ) -> str:
        """A follow-up whose class is (size_class, source) — via PUT for sweep."""
        plan = await _make_artifact(client, stem=stem)
        kwargs: dict[str, object] = {}
        if source == "declared":
            kwargs["size_class"] = size_class
        edge_id = (
            await _spawn_with(
                client, plan, "class me", anchors=[_anchor("a.py")], **kwargs
            )
        ).json()["id"]
        if source == "sweep":
            swept = await client.put(
                f"{API_PREFIX}/edges/{edge_id}/anchors",
                json={
                    "anchors": [_anchor("a.py")],
                    "size_class": size_class,
                    "size_class_source": "sweep",
                },
            )
            assert swept.status_code == 200, swept.text
        return edge_id

    async def test_clear_size_class_clears_a_sweep_set_class(
        self, client: httpx.AsyncClient
    ) -> None:
        edge_id = await self._classified(
            client, "clrsweep", size_class="small", source="sweep"
        )
        resp = await client.put(
            f"/api/v1/plan-library/edges/{edge_id}/anchors",
            json={"anchors": [_anchor("a.py")], "clear_size_class": True},
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["changed"] is True
        assert resp.json()["followup"]["size_class"] is None
        assert resp.json()["followup"]["size_class_source"] is None
        again = await client.put(
            f"/api/v1/plan-library/edges/{edge_id}/anchors",
            json={"anchors": [_anchor("a.py")], "clear_size_class": True},
        )
        assert again.status_code == 200, again.text
        assert again.json()["changed"] is False

    async def test_clear_size_class_refuses_a_declared_class(
        self, client: httpx.AsyncClient
    ) -> None:
        edge_id = await self._classified(
            client, "clrdecl", size_class="trivial", source="declared"
        )
        resp = await client.put(
            f"{API_PREFIX}/edges/{edge_id}/anchors",
            json={
                "anchors": [_anchor("b.py")],
                "clear_size_class": True,
            },
        )
        assert resp.status_code == 422, resp.text
        assert "size_class_not_sweep_set" in resp.text
        # Row unchanged: class kept AND the anchors were not replaced.
        got = await client.get(f"{API_PREFIX}/followups")
        row = next(i for i in got.json()["items"] if i["edge_id"] == edge_id)
        assert row["size_class"] == "trivial"
        assert row["size_class_source"] == "declared"
        assert [a["path"] for a in row["anchors"]] == ["a.py"]

    async def test_clear_size_class_on_an_unclassified_row_changes_nothing(
        self, client: httpx.AsyncClient
    ) -> None:
        edge_id = await self._classified(
            client, "clrnone", size_class=None, source=None
        )
        resp = await client.put(
            f"{API_PREFIX}/edges/{edge_id}/anchors",
            json={"anchors": [_anchor("a.py")], "clear_size_class": True},
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["changed"] is False
        assert resp.json()["followup"]["size_class"] is None

    async def test_clear_size_class_contradicts_a_supplied_class(
        self, client: httpx.AsyncClient
    ) -> None:
        edge_id = await self._classified(
            client, "clrboth", size_class="small", source="sweep"
        )
        for extra in (
            {"size_class": "trivial", "size_class_source": "sweep"},
            {"size_class": "trivial"},
            {"size_class_source": "sweep"},
        ):
            resp = await client.put(
                f"{API_PREFIX}/edges/{edge_id}/anchors",
                json={
                    "anchors": [_anchor("a.py")],
                    "clear_size_class": True,
                    **extra,
                },
            )
            assert resp.status_code == 422, resp.text
        # Explicit false is the default: the class is left alone.
        kept = await client.put(
            f"{API_PREFIX}/edges/{edge_id}/anchors",
            json={"anchors": [_anchor("c.py")], "clear_size_class": False},
        )
        assert kept.status_code == 200, kept.text
        assert kept.json()["followup"]["size_class"] == "small"
        assert kept.json()["followup"]["size_class_source"] == "sweep"

    async def test_put_refuses_a_two_ended_edge_and_an_unknown_one(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="putnotfu")
        peer = await _make_artifact(client, stem="putnotfu-peer")
        edge_id = (
            await client.post(
                f"{API_PREFIX}/{plan}/edges",
                json={"relation": "depends_on", "to_id": peer},
            )
        ).json()["id"]
        body = {"anchors": [_anchor("a.py")]}
        resp = await client.put(f"{API_PREFIX}/edges/{edge_id}/anchors", json=body)
        assert resp.status_code == 422, resp.text
        missing = await client.put(f"{API_PREFIX}/edges/{uuid4()}/anchors", json=body)
        assert missing.status_code == 404, missing.text


class TestMatch:
    async def test_match_on_two_paths_returns_exactly_the_anchored_rows(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="match")
        on_a = (
            await _spawn_with(
                client,
                plan,
                "about a",
                anchors=[_anchor("src/a.py", line_start=3), _anchor("src/z.py")],
                size_class="trivial",
            )
        ).json()["id"]
        on_b = (
            await _spawn_with(client, plan, "about b", anchors=[_anchor("src/b.py")])
        ).json()["id"]
        on_c = (
            await _spawn_with(client, plan, "about c", anchors=[_anchor("src/c.py")])
        ).json()["id"]
        elsewhere = (
            await _spawn_with(
                client,
                plan,
                "same path, other repo",
                anchors=[_anchor("src/a.py", repo=OTHER_REPO)],
            )
        ).json()["id"]
        await _spawn(client, plan, "names no file")
        fixed = (
            await _spawn_with(
                client, plan, "already done", anchors=[_anchor("src/a.py")]
            )
        ).json()["id"]
        await _drive(client, fixed, "fixed")

        resp = await client.post(
            f"{API_PREFIX}/followups/match",
            json={"repo": REPO, "paths": ["src/a.py", "src/b.py", "src/b.py"]},
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert [i["edge_id"] for i in body["items"]] == [on_a, on_b]
        assert body["matched_total"] == 2
        assert body["truncated"] is False
        assert body["paths_requested"] == 2
        a = body["items"][0]
        # Only the anchor the request hit is a MATCHED anchor.
        assert [(m["path"], m["line_start"]) for m in a["matched_anchors"]] == [
            ("src/a.py", 3)
        ]
        assert len(a["anchors"]) == 2
        assert a["size_class"] == "trivial"
        # The zero-is-self-describing totals: a, b and c are open and anchored
        # in this repo (the fixed one is not open); one names no file.
        assert body["repo_anchored_open_total"] == 3
        assert body["unanchored_open_total"] == 1
        assert on_c not in {i["edge_id"] for i in body["items"]}
        assert elsewhere not in {i["edge_id"] for i in body["items"]}

    async def test_a_fixing_followup_still_matches_and_says_so(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="matchfixing")
        edge_id = (
            await _spawn_with(client, plan, "held by a pr", anchors=[_anchor("f.py")])
        ).json()["id"]
        await _drive(client, edge_id, "fixing")
        body = (
            await client.post(
                f"{API_PREFIX}/followups/match",
                json={"repo": REPO, "paths": ["f.py"]},
            )
        ).json()
        assert [i["edge_id"] for i in body["items"]] == [edge_id]
        assert body["items"][0]["state"] == "fixing"
        assert body["items"][0]["resolution_pr"] == f"{REPO}#1"

    async def test_an_empty_or_missing_match_is_self_describing(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="matchnone")
        await _spawn_with(client, plan, "elsewhere", anchors=[_anchor("e.py")])
        await _spawn(client, plan, "no file")
        for paths in ([], ["nothing/here.py"]):
            body = (
                await client.post(
                    f"{API_PREFIX}/followups/match",
                    json={"repo": REPO, "paths": paths},
                )
            ).json()
            assert body["items"] == []
            assert body["matched_total"] == 0
            assert body["repo_anchored_open_total"] == 1
            assert body["unanchored_open_total"] == 1

    async def test_a_malformed_match_request_is_a_422(
        self, client: httpx.AsyncClient
    ) -> None:
        bad_path = await client.post(
            f"{API_PREFIX}/followups/match", json={"repo": REPO, "paths": ["/abs.py"]}
        )
        assert bad_path.status_code == 422, bad_path.text
        too_many = await client.post(
            f"{API_PREFIX}/followups/match",
            json={"repo": REPO, "paths": [f"f{n}.py" for n in range(501)]},
        )
        assert too_many.status_code == 422, too_many.text


class TestArming:
    """Phase 3's Arming, end to end: a follow-up recorded with an anchor on
    ``owner/repo:path`` is returned by ``/followups/match`` for that path, and
    moving it to ``fixing`` removes it from ``GET /followups``."""

    async def test_anchor_match_then_fixing_leaves_the_open_queue(
        self, client: httpx.AsyncClient
    ) -> None:
        plan = await _make_artifact(client, stem="arming")
        edge_id = (
            await _spawn_with(
                client, plan, "reword the docstring", anchors=[_anchor("pkg/mod.py")]
            )
        ).json()["id"]
        matched = await client.post(
            f"{API_PREFIX}/followups/match",
            json={"repo": REPO, "paths": ["pkg/mod.py"]},
        )
        assert [i["edge_id"] for i in matched.json()["items"]] == [edge_id]
        assert (await _followups(client))["total"] == 1

        moved = await _resolve(
            client, edge_id, {"resolution": "fixing", "resolution_pr": f"{REPO}#42"}
        )
        assert moved.status_code == 200, moved.text
        assert (await _followups(client))["total"] == 0
        fixing = await _followups(client, state="fixing")
        assert [i["edge_id"] for i in fixing["items"]] == [edge_id]


class TestRouteOrder:
    """The follow-up doors are registered BEFORE ``plan_library``'s
    ``/{artifact_id}`` routes, through the REAL ``api_router``."""

    def test_the_followup_routes_precede_the_artifact_id_routes(self) -> None:
        from app.api.v1.api import api_router

        paths = [getattr(r, "path", None) for r in api_router.routes]
        first_artifact_route = min(
            i
            for i, p in enumerate(paths)
            if isinstance(p, str) and p.startswith("/plan-library/{artifact_id}")
        )
        for path in (
            "/plan-library/edges/{edge_id}/anchors",
            "/plan-library/edges/{edge_id}/resolution",
            "/plan-library/followups/match",
            "/plan-library/followups/reconcile",
        ):
            assert paths.index(path) < first_artifact_route, path

    async def test_each_door_reaches_its_handler_through_api_router(
        self, async_db_session: AsyncSession, api_user, monkeypatch
    ) -> None:
        from app.api.deps import (
            current_active_user,
            current_active_user_optional,
            get_async_db,
        )
        from app.api.v1 import api as api_module
        from app.api.v1.endpoints import plan_library_followups

        async def _no_tenant(request, *, actor_kind):
            del request, actor_kind
            return None

        monkeypatch.setattr(plan_library_followups, "_soft_tenant_id", _no_tenant)

        app = FastAPI()
        app.dependency_overrides[current_active_user] = lambda: api_user
        app.dependency_overrides[current_active_user_optional] = lambda: api_user

        async def _db_override():
            yield async_db_session

        app.dependency_overrides[get_async_db] = _db_override
        app.include_router(api_module.api_router, prefix="/api/v1")

        missing = uuid4()
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as http:
            match = await http.post(
                f"{API_PREFIX}/followups/match", json={"repo": REPO, "paths": []}
            )
            reconcile = await http.post(f"{API_PREFIX}/followups/reconcile")
            anchors = await http.put(
                f"{API_PREFIX}/edges/{missing}/anchors",
                json={"anchors": [_anchor("a.py")]},
            )
            resolution = await http.post(
                f"{API_PREFIX}/edges/{missing}/resolution", json=_BODY["dismissed"]
            )

        # A 405, or a 422 naming artifact_id, would be /{artifact_id} answering.
        assert match.status_code == 200, match.text
        assert "unanchored_open_total" in match.json()
        assert reconcile.status_code == 200, reconcile.text
        assert reconcile.json()["examined"] == 0
        for resp in (anchors, resolution):
            assert resp.status_code == 404, resp.text
            assert "Work artifact edge not found" in resp.text


class TestClosureMetadataMirrorsTheMigration:
    """``conftest`` builds this database from ``Base.metadata``; the closure
    fences and indexes must be in the MODEL, not only in
    ``plan_library_11_followup_anchors_and_closure`` (whose own test proves the
    two declare the same predicates)."""

    async def test_every_closure_check_exists(
        self, async_db_session: AsyncSession
    ) -> None:
        from app.models.work_artifact import (
            FOLLOWUP_ANCHOR_CHECKS,
            FOLLOWUP_EDGE_CHECKS,
        )

        names = set(
            (
                await async_db_session.execute(
                    text(
                        """
                        SELECT con.conname
                          FROM pg_constraint con
                          JOIN pg_class rel ON rel.oid = con.conrelid
                          JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
                         WHERE nsp.nspname = 'agent'
                           AND rel.relname IN
                               ('work_artifact_edges', 'work_artifact_edge_anchors')
                           AND con.contype = 'c'
                        """
                    )
                )
            )
            .scalars()
            .all()
        )
        expected = {
            name for name, _ in (*FOLLOWUP_EDGE_CHECKS, *FOLLOWUP_ANCHOR_CHECKS)
        }
        assert expected <= names, sorted(expected - names)

    async def test_the_open_queue_index_is_partial_on_the_open_predicate(
        self, async_db_session: AsyncSession
    ) -> None:
        definition = (
            await async_db_session.execute(
                text(
                    "SELECT indexdef FROM pg_indexes WHERE schemaname = 'agent' "
                    "AND indexname = "
                    "'ix_work_artifact_edges_open_followup_queue_created_id'"
                )
            )
        ).scalar_one()
        assert "(created_at, id)" in definition
        assert "resolution IS NULL" in definition
        assert "to_id IS NULL" in definition


# ===========================================================================
# A follow-up is identified by the edge itself and by its note — never by the
# pair of artifacts it connects.
#
# Plan 2026-11-08-a-plan-can-own-many-followups-from-one-source-plan; the defect
# is coord finding 10df5763-550d-493b-b44d-ab93955c9c2b (topic ``plan-library``),
# which reports one source plan that surfaced nine follow-ups and one new plan
# that owned all nine: the first claim answered 200 and the other eight 409,
# with a message saying the edge was "already claimed by <the new owner>" while
# it was still open. Its cause, read from the code: the old pair index
# (``uq_work_artifact_edges_from_to_relation``) was written for two-ended
# relations and refused the second row of any ``(source, owner,
# 'spawned_followup')`` pair, and ``claim_followup`` then named the REQUESTED
# owner as the claimant.
#
# ``conftest`` builds this database from ``Base.metadata``, so these tests
# exercise the MODEL's indexes. That the migration declares the same ones is
# ``test_plan_library_12_followup_identity_migration``'s job.
# ===========================================================================

#: Every relation whose ``(from_id, to_id, relation)`` triple stays unique in the
#: database: the whole vocabulary but ``spawned_followup``. Read from the model
#: constant so the list cannot lag it again (``ALL_TWO_ENDED_RELATIONS`` above
#: still names six of the twelve).
PAIR_UNIQUE_RELATIONS: tuple[str, ...] = tuple(
    relation
    for relation in WORK_ARTIFACT_RELATIONS
    if relation != SPAWNED_FOLLOWUP_RELATION
)


def _constraint_of(exc: IntegrityError) -> str | None:
    """The constraint or unique index an ``IntegrityError`` names, as the
    driver reports it (asyncpg carries it on the exception SQLAlchemy wraps)."""
    orig = exc.orig
    cause = getattr(orig, "__cause__", None)
    return getattr(cause, "constraint_name", None) or getattr(
        orig, "constraint_name", None
    )


def _declared(resp: httpx.Response, model: type[BaseModel]) -> dict[str, object]:
    """The 409 ``detail`` of ``resp``, after proving the BODY is exactly what the
    route's ``responses=`` documents: ``model`` forbids unknown keys and
    discriminates on ``detail.error``, so a served body that drifts from the
    published contract fails here."""
    model.model_validate(resp.json())
    detail: dict[str, object] = resp.json()["detail"]
    return detail


async def _claim(client: httpx.AsyncClient, edge_id: str, owner: str) -> httpx.Response:
    return await client.patch(f"{API_PREFIX}/edges/{edge_id}", json={"to_id": owner})


async def _post_owned(
    client: httpx.AsyncClient, source: str, owner: str, note: str
) -> httpx.Response:
    """A follow-up written already owned: the two-ended form of the relation."""
    return await client.post(
        f"{API_PREFIX}/{source}/edges",
        json={"relation": "spawned_followup", "to_id": owner, "note": note},
    )


async def _raw_followup(
    db: AsyncSession,
    *,
    source: str,
    owner: str | None,
    note: str,
    hours_old: int = 0,
) -> str:
    """One ``spawned_followup`` row inserted raw, ``hours_old`` hours in the past."""
    edge_id = str(uuid4())
    await db.execute(
        text(
            "INSERT INTO agent.work_artifact_edges "
            "(id, from_id, to_id, relation, note, created_at) "
            "VALUES (:id, :source, :owner, 'spawned_followup', :note, "
            "now() - make_interval(hours => :hours))"
        ),
        {
            "id": edge_id,
            "source": source,
            "owner": owner,
            "note": note,
            "hours": hours_old,
        },
    )
    return edge_id


async def _ghost_open_twin(db: AsyncSession, *, source: str, note: str) -> str:
    """An OPEN copy of ``note`` beside the row that already owns it.

    The shape ``create_edge`` used to leave behind: its one-ended lookup read
    only OPEN rows, so re-posting a claimed note inserted a fresh open row next
    to the owned one. The door no longer writes it, so the ghost is inserted
    raw — it is the only way to put the shape in front of the claim route.
    """
    return await _raw_followup(db, source=source, owner=None, note=note)


class TestAFollowupIsIdentifiedByItsNote:
    async def test_one_owner_can_claim_every_followup_a_source_surfaced(
        self, client: httpx.AsyncClient
    ) -> None:
        """T1 — three follow-ups off one source, all claimed for one owner."""
        source = await _make_artifact(client, stem="many-source")
        owner = await _make_artifact(client, stem="many-owner")
        edge_ids = [
            (await _spawn(client, source, f"finding number {n}")).json()["id"]
            for n in range(3)
        ]
        open_before = (await _followups(client))["total"]
        assert open_before == 3

        for edge_id in edge_ids:
            claimed = await _claim(client, edge_id, owner)
            assert claimed.status_code == 200, (
                f"claiming {edge_id} for {owner} answered "
                f"{claimed.status_code}: {claimed.text}"
            )
            assert claimed.json()["to_id"] == owner

        owner_edges = (await client.get(f"{API_PREFIX}/{owner}")).json()["edges"]
        incoming = {
            e["id"]
            for e in owner_edges
            if e["relation"] == "spawned_followup" and e["direction"] == "incoming"
        }
        assert incoming == set(edge_ids)

        source_edges = (await client.get(f"{API_PREFIX}/{source}")).json()["edges"]
        outgoing = {
            e["id"]: e["to_id"]
            for e in source_edges
            if e["relation"] == "spawned_followup" and e["direction"] == "outgoing"
        }
        assert outgoing == dict.fromkeys(edge_ids, owner)

        assert (await _followups(client))["total"] == open_before - 3

    async def test_claiming_an_open_twin_of_an_owned_note_names_the_twin(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        """T3 — the misreport itself, reproduced.

        The owner already owns this note off this source; an OPEN copy of it
        exists. Claiming the copy for the same owner is refused, and the 409
        must say WHY: that the owner holds a duplicate, naming it — not that
        the copy "is already claimed by" an owner it does not have.
        """
        source = await _make_artifact(client, stem="twin-source")
        owner = await _make_artifact(client, stem="twin-owner")
        note = "a finding that its owner already holds"
        owned = await _post_owned(client, source, owner, note)
        assert owned.status_code == 201, owned.text
        ghost = await _ghost_open_twin(async_db_session, source=source, note=note)

        conflict = await _claim(client, ghost, owner)
        assert conflict.status_code == 409, conflict.text
        detail = _declared(conflict, FollowupClaimConflict)
        assert not (
            detail["error"] == "followup_already_claimed" and detail["to_id"] == owner
        ), (
            "the 409 names the REQUESTED owner as the claimant of an edge "
            f"nobody owns: {detail}"
        )
        assert detail["error"] == "followup_duplicate_owned", detail
        assert detail["edge_id"] == ghost
        assert detail["existing_edge_id"] == owned.json()["id"]
        assert detail["to_id"] == owner
        assert "dismiss" in detail["message"]

        # Nothing was written: the copy is still the only open follow-up.
        queue = await _followups(client)
        assert [item["edge_id"] for item in queue["items"]] == [ghost]

    async def test_two_owned_followups_for_one_owner_are_two_rows(
        self, client: httpx.AsyncClient
    ) -> None:
        """T5 — the write path applied the same pair identity and lost data."""
        source = await _make_artifact(client, stem="owned-source")
        owner = await _make_artifact(client, stem="owned-owner")

        first = await _post_owned(client, source, owner, "first owned finding")
        second = await _post_owned(client, source, owner, "second owned finding")
        assert first.status_code == 201, first.text
        assert second.status_code == 201, (
            "a DIFFERENT finding for the same owner answered "
            f"{second.status_code} with {second.json()['note']!r}: {second.text}"
        )
        assert second.json()["id"] != first.json()["id"]
        assert second.json()["note"] == "second owned finding"
        assert second.json()["to_id"] == owner

        again = await _post_owned(client, source, owner, "second owned finding")
        assert again.status_code == 200, again.text
        assert again.json()["id"] == second.json()["id"]
        assert again.json()["followup"]["state"] == "claimed"

    async def test_reposting_a_claimed_note_returns_the_claimed_row(
        self, client: httpx.AsyncClient
    ) -> None:
        """T6 — a claimed note is still that follow-up's identity."""
        source = await _make_artifact(client, stem="claimed-source")
        owner = await _make_artifact(client, stem="claimed-owner")
        note = "a finding that gets an owner"
        edge_id = (await _spawn(client, source, note)).json()["id"]
        assert (await _claim(client, edge_id, owner)).status_code == 200
        open_before = (await _followups(client))["total"]
        assert open_before == 0

        again = await _spawn(client, source, note)
        assert again.status_code == 200, (
            f"re-posting a claimed note answered {again.status_code}: {again.text}"
        )
        assert again.json()["id"] == edge_id
        assert again.json()["to_id"] == owner
        assert again.json()["followup"]["state"] == "claimed"
        assert (await _followups(client))["total"] == open_before
        # The response shows the STORED owner: its peer fields are not null
        # beside a set ``to_id``.
        owner_slug = (await client.get(f"{API_PREFIX}/{owner}")).json()["slug"]
        assert again.json()["peer_slug"] == owner_slug
        assert again.json()["peer_kind"] == "plan"

    @pytest.mark.parametrize("relation", PAIR_UNIQUE_RELATIONS)
    async def test_a_duplicate_triple_is_idempotent_and_refused_by_the_database(
        self,
        client: httpx.AsyncClient,
        async_db_session: AsyncSession,
        relation: str,
    ) -> None:
        """T7 — the pins. Every relation but ``spawned_followup`` keeps the
        database-level uniqueness the pair index gave it, one at a time so a
        failure names the relation."""
        source = await _make_artifact(client, stem=f"pin-{relation}")
        peer = await _make_artifact(client, stem=f"pin-{relation}-peer")
        body = {"relation": relation, "to_id": peer}

        first = await client.post(f"{API_PREFIX}/{source}/edges", json=body)
        assert first.status_code == 201, first.text
        again = await client.post(f"{API_PREFIX}/{source}/edges", json=body)
        assert again.status_code == 200, again.text
        assert again.json()["id"] == first.json()["id"]

        # A writer that bypasses the door meets the database.
        with pytest.raises(IntegrityError) as refused:
            async with async_db_session.begin_nested():
                await async_db_session.execute(
                    text(
                        "INSERT INTO agent.work_artifact_edges "
                        "(from_id, to_id, relation) "
                        "VALUES (:source, :peer, :relation)"
                    ),
                    {"source": source, "peer": peer, "relation": relation},
                )
        constraint = _constraint_of(refused.value) or ""
        assert constraint.startswith("uq_work_artifact_edges_from_to_relation"), (
            constraint,
            str(refused.value),
        )

    async def test_a_claimed_followup_names_its_current_owner_and_a_replay_is_a_200(
        self, client: httpx.AsyncClient
    ) -> None:
        """T2 — ``followup_already_claimed`` still names the CURRENT owner, and
        claiming for the owner an edge already has is an idempotent replay."""
        source = await _make_artifact(client, stem="current-source")
        first_owner = await _make_artifact(client, stem="current-first")
        second_owner = await _make_artifact(client, stem="current-second")
        edge_id = (await _spawn(client, source, "a contested finding")).json()["id"]
        assert (await _claim(client, edge_id, first_owner)).status_code == 200

        conflict = await _claim(client, edge_id, second_owner)
        assert conflict.status_code == 409, conflict.text
        detail = _declared(conflict, FollowupClaimConflict)
        assert detail["error"] == "followup_already_claimed"
        assert detail["edge_id"] == edge_id
        # The owner the row HAS — never the one that was asked for.
        assert detail["to_id"] == first_owner != second_owner

        replay = await _claim(client, edge_id, first_owner)
        assert replay.status_code == 200, replay.text
        assert replay.json()["id"] == edge_id
        assert replay.json()["to_id"] == first_owner
        assert replay.json()["followup"]["state"] == "claimed"
        assert replay.json()["peer_slug"]

        # Nothing moved, and nothing was added.
        edges = (await client.get(f"{API_PREFIX}/{source}")).json()["edges"]
        assert [(e["id"], e["to_id"]) for e in edges] == [(edge_id, first_owner)]

    async def test_the_same_note_owned_by_another_artifact_is_not_a_duplicate(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        """Identity is (source, OWNER, note): an open copy of a note that
        another artifact owns can be claimed by a different one, and each
        owner's re-post of its own edge is then idempotent."""
        source = await _make_artifact(client, stem="other-owner-source")
        owner = await _make_artifact(client, stem="other-owner-a")
        other = await _make_artifact(client, stem="other-owner-b")
        note = "a finding two plans could take"
        first = await _post_owned(client, source, owner, note)
        assert first.status_code == 201, first.text
        ghost = await _ghost_open_twin(async_db_session, source=source, note=note)

        claimed = await _claim(client, ghost, other)
        assert claimed.status_code == 200, claimed.text
        assert claimed.json()["id"] == ghost
        assert claimed.json()["to_id"] == other

        # Two rows now own the note, one per owner. Each owner's re-post of its
        # OWN edge is answered with its own row, never refused as claimed by the
        # other. Both owners re-post, so whichever row the lookup would
        # otherwise read first (created_at, then id), one of them is the case.
        for who, row in ((owner, first.json()["id"]), (other, ghost)):
            again = await _post_owned(client, source, who, note)
            assert again.status_code == 200, again.text
            assert (again.json()["id"], again.json()["to_id"]) == (row, who)

    async def test_a_twin_is_a_twin_however_its_whitespace_is_spelled(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        source = await _make_artifact(client, stem="ws-source")
        owner = await _make_artifact(client, stem="ws-owner")
        owned = await _post_owned(client, source, owner, "a spaced finding")
        assert owned.status_code == 201, owned.text
        # Tab, space and newline: in the trim set of the twin lookup AND of the
        # owned-note index. (On PostgreSQL 16 a vertical tab or a letter v is in
        # only one of the two - the sets differ on those there; see
        # NOTE_TRIM_CHARS.)
        ghost = await _ghost_open_twin(
            async_db_session, source=source, note="\t a spaced finding \n"
        )

        conflict = await _claim(client, ghost, owner)
        assert conflict.status_code == 409, conflict.text
        detail = _declared(conflict, FollowupClaimConflict)
        assert detail["error"] == "followup_duplicate_owned", detail
        assert detail["existing_edge_id"] == owned.json()["id"]

    @pytest.mark.parametrize("claimed", [0, 1, 3])
    async def test_zero_one_and_many_claims_per_source(
        self, client: httpx.AsyncClient, claimed: int
    ) -> None:
        """T8 — the enumeration: no claim, one, and several for one owner."""
        source = await _make_artifact(client, stem=f"enum-source-{claimed}")
        owner = await _make_artifact(client, stem=f"enum-owner-{claimed}")
        edge_ids = [
            (await _spawn(client, source, f"enumerated finding {n}")).json()["id"]
            for n in range(3)
        ]
        for edge_id in edge_ids[:claimed]:
            resp = await _claim(client, edge_id, owner)
            assert resp.status_code == 200, resp.text

        owner_edges = (await client.get(f"{API_PREFIX}/{owner}")).json()["edges"]
        assert {e["id"] for e in owner_edges} == set(edge_ids[:claimed])
        still_open = await _followups(client)
        assert still_open["total"] == 3 - claimed
        assert {i["edge_id"] for i in still_open["items"]} == set(edge_ids[claimed:])

    async def test_a_two_ended_post_of_an_open_note_names_the_open_row(
        self, client: httpx.AsyncClient
    ) -> None:
        """T6 — never a second copy, and never a silent claim from a POST."""
        source = await _make_artifact(client, stem="exists-source")
        owner = await _make_artifact(client, stem="exists-owner")
        note = "a finding that nobody owns yet"
        open_id = (await _spawn(client, source, note)).json()["id"]

        refused = await _post_owned(client, source, owner, f"  {note}\n")
        assert refused.status_code == 409, refused.text
        detail = _declared(refused, FollowupEdgeConflict)
        assert detail["error"] == "followup_exists_unowned"
        assert detail["existing_edge_id"] == open_id
        # The owner the POST asked for. It is NOT called ``to_id``: in
        # ``followup_already_claimed`` that name means the CURRENT owner.
        assert detail["requested_to_id"] == owner
        assert "to_id" not in detail
        assert f"PATCH /plan-library/edges/{open_id}" in detail["message"]

        # The row is still open and unowned: the POST moved nothing.
        queue = await _followups(client)
        assert [item["edge_id"] for item in queue["items"]] == [open_id]

    async def test_a_two_ended_post_of_a_note_another_artifact_owns_names_that_owner(
        self, client: httpx.AsyncClient
    ) -> None:
        source = await _make_artifact(client, stem="foreign-source")
        owner = await _make_artifact(client, stem="foreign-owner")
        other = await _make_artifact(client, stem="foreign-other")
        note = "a finding that already has a home"
        owned = await _post_owned(client, source, owner, note)
        assert owned.status_code == 201, owned.text

        refused = await _post_owned(client, source, other, note)
        assert refused.status_code == 409, refused.text
        detail = _declared(refused, FollowupEdgeConflict)
        assert detail["error"] == "followup_already_claimed"
        assert detail["edge_id"] == owned.json()["id"]
        # The STORED owner, not the one this post asked for.
        assert detail["to_id"] == owner != other

    async def test_a_two_ended_post_of_a_resolved_note_names_the_resolution(
        self, client: httpx.AsyncClient
    ) -> None:
        source = await _make_artifact(client, stem="resolved-source")
        owner = await _make_artifact(client, stem="resolved-owner")
        note = "a finding that was dismissed"
        edge_id = (await _spawn(client, source, note)).json()["id"]
        await _drive(client, edge_id, "dismissed")

        refused = await _post_owned(client, source, owner, note)
        assert refused.status_code == 409, refused.text
        detail = _declared(refused, FollowupEdgeConflict)
        assert detail["error"] == "followup_resolved"
        assert detail["edge_id"] == edge_id
        assert detail["resolution"] == "dismissed"

    async def test_a_repost_over_an_open_and_an_owned_copy_answers_with_the_owned_row(
        self, client: httpx.AsyncClient, async_db_session: AsyncSession
    ) -> None:
        """The lookup is ordered owned-first, so a pair that already holds both
        (the ghost an earlier build wrote) is answered deterministically. The
        OPEN copy is made the OLDER row, so ``created_at`` alone would pick it."""
        source = await _make_artifact(client, stem="order-source")
        owner = await _make_artifact(client, stem="order-owner")
        other = await _make_artifact(client, stem="order-other")
        note = "a finding that exists twice"
        ghost = await _raw_followup(
            async_db_session, source=source, owner=None, note=note, hours_old=2
        )
        owned = await _raw_followup(
            async_db_session, source=source, owner=owner, note=note
        )

        one_ended = await _spawn(client, source, note)
        assert one_ended.status_code == 200, one_ended.text
        assert one_ended.json()["id"] == owned != ghost
        assert one_ended.json()["followup"]["state"] == "claimed"

        two_ended = await _post_owned(client, source, owner, note)
        assert two_ended.status_code == 200, two_ended.text
        assert two_ended.json()["id"] == owned

        refused = await _post_owned(client, source, other, note)
        assert refused.status_code == 409, refused.text
        detail = _declared(refused, FollowupEdgeConflict)
        assert detail["error"] == "followup_already_claimed"
        assert detail["to_id"] == owner

    async def test_an_edge_deleted_before_the_lock_is_a_404_not_a_claim_conflict(
        self,
        client: httpx.AsyncClient,
        async_db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        """A vanished edge was once reported as "already claimed by <the
        requested owner>". The route read it a moment before the lock; the row
        is gone by then, and the answer is the one an unknown edge id gets."""
        source = await _make_artifact(client, stem="vanish-source")
        owner = await _make_artifact(client, stem="vanish-owner")
        edge_id = (await _spawn(client, source, "about to vanish")).json()["id"]
        stale = await crud.get_edge(async_db_session, UUID(edge_id), org_id=None)
        assert stale is not None
        await async_db_session.execute(
            text("DELETE FROM agent.work_artifact_edges WHERE id = :e"),
            {"e": edge_id},
        )

        async def stale_get_edge(db: AsyncSession, edge: UUID, *, org_id):
            return stale

        monkeypatch.setattr(crud, "get_edge", stale_get_edge)

        resp = await _claim(client, edge_id, owner)
        assert resp.status_code == 404, resp.text
        assert "Work artifact edge not found" in resp.text
        assert "followup_already_claimed" not in resp.text


async def test_the_identity_indexes_the_crud_classifies_by_are_the_models() -> None:
    """The CRUD tells "a racing writer took the slot" from "something else is
    wrong" by constraint NAME. A rename in the model that did not reach that
    set would silently turn the classification off."""
    model_names = {index.name for index in WorkArtifactEdge.__table__.indexes}
    assert crud._EDGE_IDENTITY_INDEXES <= model_names, sorted(
        crud._EDGE_IDENTITY_INDEXES - model_names
    )
    assert crud._OWNED_FOLLOWUP_INDEX in crud._EDGE_IDENTITY_INDEXES


class TestFollowupIdentityUnderRaces:
    """The CRUD layer's answers when the database, not the lookup, decides.

    ``conftest`` binds the session to an OUTER transaction, so a plain
    ``rollback()`` after a refused write would discard every row a test seeded.
    Each test here therefore also asserts that what it seeded is still readable
    after the refusal: that is what separates a SAVEPOINT from a rollback.
    """

    async def _owned_pair(
        self, db: AsyncSession, stem: str, note: str
    ) -> tuple[WorkArtifact, WorkArtifact, WorkArtifactEdge, str]:
        """A source, an owner, the owned follow-up, and an open ghost twin."""
        source = await _crud_artifact(db, f"{stem}-source")
        owner = await _crud_artifact(db, f"{stem}-owner")
        owned, created = await crud.create_edge(
            db,
            from_artifact=source,
            to_artifact=owner,
            relation="spawned_followup",
            note=note,
            created_by="test",
        )
        assert created
        ghost = await _ghost_open_twin(db, source=str(source.id), note=note)
        return source, owner, owned, ghost

    async def test_the_claim_judges_the_row_as_locked_not_as_the_caller_read_it(
        self, async_db_session: AsyncSession
    ) -> None:
        """The route reads the edge, then claims it; a concurrent claimer can
        win in between. The locked read must refresh what the session cached."""
        db = async_db_session
        source = await _crud_artifact(db, "stale-source")
        winner = await _crud_artifact(db, "stale-winner")
        loser = await _crud_artifact(db, "stale-loser")
        edge, _ = await crud.create_edge(
            db,
            from_artifact=source,
            to_artifact=None,
            relation="spawned_followup",
            note="a stale read",
            created_by="test",
        )
        read = await crud.get_edge(db, edge.id, org_id=None)
        assert read is not None and read[0].to_id is None
        # Another session claims it. A Core UPDATE never touches this session's
        # identity map, so the cached ``to_id`` is stale exactly as in the route.
        await db.execute(
            text("UPDATE agent.work_artifact_edges SET to_id = :o WHERE id = :e"),
            {"o": winner.id, "e": edge.id},
        )
        assert read[0].to_id is None

        with pytest.raises(crud.FollowupAlreadyClaimed) as excinfo:
            await crud.claim_followup(db, edge.id, loser.id)
        assert excinfo.value.to_id == winner.id

        stored = (
            await db.execute(
                text("SELECT to_id FROM agent.work_artifact_edges WHERE id = :e"),
                {"e": edge.id},
            )
        ).scalar_one()
        assert stored == winner.id

    async def test_claiming_an_edge_deleted_before_the_lock_raises_vanished(
        self, async_db_session: AsyncSession
    ) -> None:
        db = async_db_session
        source = await _crud_artifact(db, "gone-source")
        owner = await _crud_artifact(db, "gone-owner")
        edge, _ = await crud.create_edge(
            db,
            from_artifact=source,
            to_artifact=None,
            relation="spawned_followup",
            note="deleted under the claimer",
            created_by="test",
        )
        await db.execute(
            text("DELETE FROM agent.work_artifact_edges WHERE id = :e"),
            {"e": edge.id},
        )
        with pytest.raises(crud.FollowupVanished) as excinfo:
            await crud.claim_followup(db, edge.id, owner.id)
        assert isinstance(excinfo.value, LookupError)
        assert excinfo.value.edge_id == edge.id

    async def test_a_racing_twin_is_still_a_duplicate_and_the_session_survives(
        self, async_db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """T4 — the pre-check misses (a writer took the slot after it ran), so
        the DATABASE refuses the claim; it is still reported as the duplicate it
        is, naming the twin."""
        db = async_db_session
        _, owner, owned, ghost = await self._owned_pair(db, "race", "a raced finding")

        real = crud._owned_twin
        calls: list[int] = []

        async def miss_once(*args, **kwargs):
            calls.append(1)
            return None if len(calls) == 1 else await real(*args, **kwargs)

        monkeypatch.setattr(crud, "_owned_twin", miss_once)

        with pytest.raises(crud.FollowupDuplicateOwned) as excinfo:
            await crud.claim_followup(db, UUID(ghost), owner.id)
        assert excinfo.value.existing_edge_id == owned.id
        assert excinfo.value.edge_id == UUID(ghost)
        assert excinfo.value.to_id == owner.id
        assert len(calls) == 2, "the backstop must look the twin up again"

        # Only the SAVEPOINT rolled back: what this test seeded is still there,
        # and the refused claim left the ghost open.
        assert await crud.get_edge(db, owned.id, org_id=None) is not None
        found = await crud.get_edge(db, UUID(ghost), org_id=None)
        assert found is not None and found[0].to_id is None

    async def test_an_integrity_error_with_no_twin_behind_it_is_not_a_claim_conflict(
        self, async_db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """T4 — the database refused the claim and the lookup finds no twin to
        name: the original error propagates, labelled as nothing it is not."""
        db = async_db_session
        _, owner, owned, ghost = await self._owned_pair(db, "notwin", "an unnamed twin")

        async def never(*args, **kwargs):
            return None

        monkeypatch.setattr(crud, "_owned_twin", never)

        with pytest.raises(IntegrityError) as excinfo:
            await crud.claim_followup(db, UUID(ghost), owner.id)
        assert (
            crud._violated_constraint(excinfo.value)
            == "uq_work_artifact_edges_owned_followup"
        )
        assert await crud.get_edge(db, owned.id, org_id=None) is not None

    async def test_an_unrelated_violation_is_not_named_a_duplicate(
        self, async_db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """A claim of an artifact that no longer exists trips the foreign key,
        not the owned-note guard. Even with a lookup that WOULD name a twin, the
        constraint says what happened, and the lookup is not consulted again."""
        db = async_db_session
        source = await _crud_artifact(db, "fk-source")
        edge, _ = await crud.create_edge(
            db,
            from_artifact=source,
            to_artifact=None,
            relation="spawned_followup",
            note="claimed for a deleted artifact",
            created_by="test",
        )
        # Read before the claim: its rolled-back savepoint expires ``edge``.
        edge_id = edge.id

        class _Twin:
            id = uuid4()

        calls: list[int] = []

        async def liar(*args, **kwargs):
            calls.append(1)
            return None if len(calls) == 1 else _Twin()

        monkeypatch.setattr(crud, "_owned_twin", liar)

        with pytest.raises(IntegrityError) as excinfo:
            await crud.claim_followup(db, edge_id, uuid4())
        assert crud._violated_constraint(excinfo.value) == (
            "work_artifact_edges_to_id_fkey"
        )
        assert len(calls) == 1, "a foreign-key violation is not a twin to look for"
        assert await crud.get_edge(db, edge_id, org_id=None) is not None

    async def test_a_racing_post_resolves_to_the_row_that_won(
        self, async_db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """The write path's backstop, one-ended and owned: the lookup misses,
        the INSERT is refused by the guard, and the post returns the winner."""
        db = async_db_session
        source = await _crud_artifact(db, "post-race-source")
        owner = await _crud_artifact(db, "post-race-owner")
        for to_artifact in (None, owner):
            note = f"a finding two posts race for {to_artifact is None}"
            winner, created = await crud.create_edge(
                db,
                from_artifact=source,
                to_artifact=to_artifact,
                relation="spawned_followup",
                note=note,
                created_by="first",
            )
            assert created

            real = crud._find_existing_edge
            calls: list[int] = []

            async def miss_once(*args, _real=real, _calls=calls, **kwargs):
                _calls.append(1)
                return None if len(_calls) == 1 else await _real(*args, **kwargs)

            with monkeypatch.context() as patch:
                patch.setattr(crud, "_find_existing_edge", miss_once)
                edge, created = await crud.create_edge(
                    db,
                    from_artifact=source,
                    to_artifact=to_artifact,
                    relation="spawned_followup",
                    note=f"  {note} ",
                    created_by="second",
                )
            assert created is False
            assert edge.id == winner.id
            assert len(calls) == 2

            # The savepoint kept the session, and what it held, alive.
            assert await crud.get_edge(db, winner.id, org_id=None) is not None

    async def test_an_unrelated_violation_on_a_post_is_neither_retried_nor_a_duplicate(
        self, async_db_session: AsyncSession
    ) -> None:
        db = async_db_session
        source = await _crud_artifact(db, "post-fk-source")
        vanished = WorkArtifact(id=uuid4())  # never inserted: the FK has no row
        with pytest.raises(IntegrityError) as excinfo:
            await crud.create_edge(
                db,
                from_artifact=source,
                to_artifact=vanished,
                relation="depends_on",
                note=None,
                created_by="test",
            )
        assert crud._violated_constraint(excinfo.value) == (
            "work_artifact_edges_to_id_fkey"
        )
        # The source this test seeded survived the refused write.
        assert await crud.get_artifact(db, source.id, org_id=None) is not None

    async def test_a_violation_reports_the_constraint_the_database_named(
        self, async_db_session: AsyncSession
    ) -> None:
        db = async_db_session
        source = await _crud_artifact(db, "named-source")
        peer = await _crud_artifact(db, "named-peer")
        await crud.create_edge(
            db,
            from_artifact=source,
            to_artifact=peer,
            relation="depends_on",
            note=None,
            created_by="test",
        )
        with pytest.raises(IntegrityError) as excinfo:
            async with db.begin_nested():
                await db.execute(
                    text(
                        "INSERT INTO agent.work_artifact_edges "
                        "(from_id, to_id, relation) VALUES (:s, :p, 'depends_on')"
                    ),
                    {"s": source.id, "p": peer.id},
                )
        assert crud._violated_constraint(excinfo.value) == (
            "uq_work_artifact_edges_from_to_relation_non_followup"
        )


class TestClaimReplay:
    """An idempotent replay writes nothing, and says so."""

    async def test_claim_reports_whether_it_changed_anything(
        self, async_db_session: AsyncSession
    ) -> None:
        db = async_db_session
        source = await _crud_artifact(db, "replay-source")
        owner = await _crud_artifact(db, "replay-owner")
        edge, _ = await crud.create_edge(
            db,
            from_artifact=source,
            to_artifact=None,
            relation="spawned_followup",
            note="claimed twice by one owner",
            created_by="test",
        )

        claimed, changed = await crud.claim_followup(db, edge.id, owner.id)
        assert changed is True and claimed.to_id == owner.id

        again, changed_again = await crud.claim_followup(db, edge.id, owner.id)
        assert changed_again is False
        assert again.id == edge.id and again.to_id == owner.id

    async def test_a_replay_is_logged_as_a_replay_not_as_a_claim(
        self, client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        from app.api.v1.endpoints import plan_library as route

        events: list[str] = []

        class _Recorder:
            def __getattr__(self, level: str):
                def record(event: str, **fields: object) -> None:
                    events.append(event)

                return record

        monkeypatch.setattr(route, "logger", _Recorder())

        source = await _make_artifact(client, stem="replaylog-source")
        owner = await _make_artifact(client, stem="replaylog-owner")
        edge_id = (await _spawn(client, source, "a finding claimed twice")).json()["id"]
        assert (await _claim(client, edge_id, owner)).status_code == 200
        assert (await _claim(client, edge_id, owner)).status_code == 200

        claim_events = [
            e for e in events if e.startswith("plan_library.followup_claim")
        ]
        assert claim_events == [
            "plan_library.followup_claimed",
            "plan_library.followup_claim_replayed",
        ]


class TestConflictBodiesAreDeclared:
    """``responses=`` puts the 404 and 409 bodies - ``detail.error`` included - in
    the OpenAPI snapshot and the generated client."""

    @staticmethod
    def _spec() -> dict:
        # OpenAPI generation resolves no dependency, so none is supplied.
        return _build_app(db_session=None, user=None).openapi()  # type: ignore[arg-type]

    @staticmethod
    def _declared_codes(spec: dict, operation: dict) -> set[str]:
        ref = operation["responses"]["409"]["content"]["application/json"]["schema"]
        wrapper = spec["components"]["schemas"][ref["$ref"].rsplit("/", 1)[1]]
        return set(wrapper["properties"]["detail"]["discriminator"]["mapping"])

    async def test_the_claim_door_declares_its_404_and_its_three_409s(self) -> None:
        spec = self._spec()
        operation = spec["paths"][f"{API_PREFIX}/edges/{{edge_id}}"]["patch"]
        assert {"404", "409"} <= set(operation["responses"])
        assert self._declared_codes(spec, operation) == {
            "followup_already_claimed",
            "followup_duplicate_owned",
            "followup_resolved",
        }
        not_found = operation["responses"]["404"]["content"]["application/json"]
        assert not_found["schema"]["$ref"].endswith("/PlanLibraryNotFound")

    async def test_the_edge_create_door_declares_its_404_and_its_three_409s(
        self,
    ) -> None:
        spec = self._spec()
        operation = spec["paths"][f"{API_PREFIX}/{{artifact_id}}/edges"]["post"]
        assert {"404", "409"} <= set(operation["responses"])
        assert self._declared_codes(spec, operation) == {
            "followup_already_claimed",
            "followup_exists_unowned",
            "followup_resolved",
        }

    async def test_the_declared_bodies_name_what_each_to_id_means(self) -> None:
        schemas = self._spec()["components"]["schemas"]
        assert (
            "CURRENT owner"
            in schemas["FollowupAlreadyClaimedBody"]["properties"]["to_id"][
                "description"
            ]
        )
        assert "requested_to_id" in schemas["FollowupExistsUnownedBody"]["properties"]
        assert "to_id" not in schemas["FollowupExistsUnownedBody"]["properties"]

    async def test_every_conflict_the_crud_raises_is_declared_by_a_door_that_can_raise_it(
        self,
    ) -> None:
        """The route maps a crud exception to a body through ``_followup_conflict``.
        Each must produce a body the documented models accept, and one of the two
        doors must declare it."""
        from app.api.v1.endpoints.plan_library import _followup_conflict

        a, b, c = uuid4(), uuid4(), uuid4()
        raised = {
            "claim": [
                crud.FollowupAlreadyClaimed(edge_id=a, to_id=b),
                crud.FollowupDuplicateOwned(edge_id=a, existing_edge_id=b, to_id=c),
                crud.FollowupResolved(edge_id=a, resolution="dismissed"),
            ],
            "create": [
                crud.FollowupAlreadyClaimed(edge_id=a, to_id=b),
                crud.FollowupExistsUnowned(existing_edge_id=a, requested_to_id=c),
                crud.FollowupResolved(edge_id=a, resolution="fixing"),
            ],
        }
        models = {"claim": FollowupClaimConflict, "create": FollowupEdgeConflict}
        for door, excs in raised.items():
            for exc in excs:
                response = _followup_conflict(exc)
                assert response.status_code == 409
                models[door].model_validate({"detail": response.detail})

    async def test_a_404_is_declared_as_a_plain_detail_string(self) -> None:
        PlanLibraryNotFound.model_validate(
            {"detail": "Work artifact edge not found: x"}
        )


# ===========================================================================
# REAL concurrency: separate sessions, separate connections, transactions that
# COMMIT. The tests above simulate a lost race by patching a lookup inside ONE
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
    is the one ``crud`` takes for ``(source, note)``, computed by ``crud``'s own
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
                    text("SELECT " + crud._FOLLOWUP_IDENTITY_KEY_SQL),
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
                slug=_slug(stem),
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
        assert isinstance(losses[0], crud.FollowupAlreadyClaimed), results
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
            assert isinstance(other, crud.FollowupExistsUnowned), other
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

        real_twin = crud._owned_twin

        async def positioned_claim(*args, **kwargs):
            await gate.arrive()  # the claim holds the edge's ROW lock here
            return await real_twin(*args, **kwargs)

        monkeypatch.setattr(crud, "_owned_twin", positioned_claim)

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
                return await crud.claim_followup(session, edge_id, owner.id)

        results = await asyncio.gather(repost(), claim(), return_exceptions=True)

        assert gate.proved_something(), f"released by {gate.released_by!r}"
        errors = [r for r in results if isinstance(r, BaseException)]
        assert not errors, errors
        stored = [e for e in await world.edges_of(source) if e.id == edge_id]
        assert len(stored) == 1
        assert stored[0].to_id == owner.id and stored[0].size_class == "small"
