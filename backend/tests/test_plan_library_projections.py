"""``projections`` on ``POST /plan-library`` and ``GET /plan-library/projections``.

Phase 5 (design decision D3) of
``2026-12-08-the-factory-rebuilds-a-component-from-intent-and-recorded-behaviour``.

What is asserted here
---------------------
1. **Provenance rides the upsert.** A push with ``projections`` records an
   output row and a build row; a push without records nothing; the head fields
   are never taken from an entry.
2. **A repeat touches, a change adds.** The same output from the same build on
   the same body bumps ``push_count`` and the last-seen times and adds no row —
   on a byte-identical body too. A changed output, build or writer adds one.
3. **One transaction.** Provenance precedes the upsert's only commit.
4. **The writer is the TOKEN's.** A payload cannot name one.
5. **``clean_only``** drops dirty, unknown and non-scan-root rows, each for its
   own reason; the unfiltered read keeps them all.
6. **The walk** pages to the end under the shared bounded-read keys.
"""

from __future__ import annotations

import hashlib
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from sqlalchemy import event, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import set_committed_value

from app.crud import work_artifact as crud
from app.middleware.error_handler import validation_exception_handler
from app.models.plan_scan_root import PlanScanRootObservation
from app.models.work_artifact import WorkArtifact
from app.models.work_artifact_projection import (
    WorkArtifactProjection,
    WorkArtifactProjectionBuild,
)
from app.schemas.plan_library_projections import (
    PROJECTION_BYTES_MAX,
    PROJECTION_DEPTH_MAX,
    WorkArtifactProjectionIn,
    compute_projection_sha256,
)
from app.services.plan_scan_root_health import (
    FRESH_WITHIN_SECS,
    fresh_since,
    observation_age_secs,
)

# ``owner`` and ``stub_device_jwt`` are fixtures, used by name.
from tests.test_plan_library_scan_roots import (  # noqa: F401
    DEVICE_A,
    DEVICE_B,
    TOKEN_A,
    TOKEN_B,
    TOKEN_NO_DEVICE_ID,
    _reading,
    owner,
    stub_device_jwt,
)

PLANS = "/api/v1/plan-library"
PROJECTIONS = f"{PLANS}/projections"
SCAN_ROOTS = f"{PLANS}/scan-roots"
SOURCE_REPO = "qontinui-dev-notes/plans"

pytestmark = pytest.mark.asyncio


def _entry(**overrides: Any) -> dict[str, Any]:
    entry: dict[str, Any] = {
        "producer": "parser",
        "producer_src_hash": "src-1",
        "git_sha": "abc1234",
        "git_dirty": "false",
        "rust_src_hash": "rust-1",
        "projection": {"status": "draft", "phases": [{"n": 1, "title": "é"}]},
    }
    entry.update(overrides)
    return entry


def _push(**overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "kind": "plan",
        "slug": f"proj-{uuid4().hex[:10]}",
        "title": "A plan",
        "status": "draft",
        "body": "# a plan",
        "source_repo": SOURCE_REPO,
        "captured_by": "runner_scan",
        "kind_is_heuristic": True,
        "projections": [_entry()],
    }
    body.update(overrides)
    return body


def _build_app(db: AsyncSession, *, cognito_user: Any = None) -> FastAPI:
    """The plan-library routers, in ``api.py``'s order."""
    from app.api.deps import current_active_user_optional, get_async_db
    from app.api.v1.endpoints import (
        plan_library,
        plan_library_projections,
        plan_library_scan_roots,
    )

    app = FastAPI()
    # The app's own 422 body: FastAPI's default echoes the refused input, which
    # for ``inf`` or a lone surrogate cannot itself be rendered as JSON.
    app.add_exception_handler(
        RequestValidationError,
        validation_exception_handler,  # type: ignore[arg-type]
    )
    app.dependency_overrides[current_active_user_optional] = lambda: cognito_user

    async def _db_override():
        yield db

    app.dependency_overrides[get_async_db] = _db_override
    for module in (plan_library_scan_roots, plan_library_projections, plan_library):
        app.include_router(module.router, prefix=PLANS)
    return app


def _client(app: FastAPI, token: str | None = None) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
        headers={"Authorization": f"Bearer {token}"} if token else {},
    )


@pytest_asyncio.fixture()
async def device_a(async_db_session: AsyncSession, stub_device_jwt):  # noqa: F811
    async with _client(_build_app(async_db_session), TOKEN_A) as client:
        yield client


async def _post(client: httpx.AsyncClient, body: dict[str, Any]) -> dict[str, Any]:
    resp = await client.post(PLANS, json=body)
    assert resp.status_code in (200, 201), resp.text
    return dict(resp.json())


async def _read(client: httpx.AsyncClient, **params: Any) -> dict[str, Any]:
    resp = await client.get(PROJECTIONS, params=params)
    assert resp.status_code == 200, resp.text
    return dict(resp.json())


async def _stored(
    db: AsyncSession, artifact_id: str
) -> tuple[list[WorkArtifactProjection], list[WorkArtifactProjectionBuild]]:
    outputs = list(
        (
            await db.execute(
                select(WorkArtifactProjection)
                .where(WorkArtifactProjection.artifact_id == UUID(artifact_id))
                .execution_options(populate_existing=True)
            )
        ).scalars()
    )
    builds = list(
        (
            await db.execute(
                select(WorkArtifactProjectionBuild)
                .where(
                    WorkArtifactProjectionBuild.projection_id.in_(
                        [o.id for o in outputs]
                    )
                )
                .execution_options(populate_existing=True)
            )
        ).scalars()
    )
    return outputs, builds


# ===========================================================================
# 1–2. What a push records
# ===========================================================================


async def test_a_push_without_projections_records_none(
    device_a: httpx.AsyncClient, async_db_session: AsyncSession
) -> None:
    body = _push()
    del body["projections"]
    artifact = (await _post(device_a, body))["artifact"]
    assert await _stored(async_db_session, artifact["id"]) == ([], [])


async def test_a_push_records_the_output_the_build_and_the_token_device(
    device_a: httpx.AsyncClient, async_db_session: AsyncSession
) -> None:
    push = _push()
    artifact = (await _post(device_a, push))["artifact"]
    [output], [build] = await _stored(async_db_session, artifact["id"])

    projection = push["projections"][0]["projection"]
    assert output.projection == projection
    assert output.content_sha256 == hashlib.sha256(b"# a plan").hexdigest()
    # Spelled out, not recomputed with the code under test: the canonical form
    # is what an outside reader has to reproduce.
    canonical = '{"phases":[{"n":1,"title":"é"}],"status":"draft"}'
    assert output.projection_sha256 == hashlib.sha256(canonical.encode()).hexdigest()

    assert build.projection_id == output.id
    assert build.writer_device_id == DEVICE_A
    assert (
        build.producer,
        build.producer_src_hash,
        build.git_sha,
        build.git_dirty,
        build.rust_src_hash,
        build.push_count,
    ) == ("parser", "src-1", "abc1234", "false", "rust-1", 1)


async def test_an_unchanged_push_attributes_the_tenant_and_records_provenance(
    async_db_session: AsyncSession,
) -> None:
    """One re-push does both: neither write may drop the other, and neither
    reports the row as edited (``changed``, ``updated_at``, the version)."""
    org, tenant, slug = uuid4(), uuid4(), f"proj-{uuid4().hex[:10]}"

    async def _upsert(**extra: Any) -> tuple[WorkArtifact, bool, bool]:
        return await crud.upsert_artifact(
            async_db_session,
            org_id=org,
            user_id=None,
            kind="plan",
            slug=slug,
            title="t",
            status="draft",
            body="# same",
            source_path=None,
            source_repo=SOURCE_REPO,
            work_unit_slug=slug,
            repos=[],
            authored_at=None,
            captured_by="runner_scan",
            change_description=None,
            kind_is_heuristic=True,
            **extra,
        )

    row, _, _ = await _upsert()
    before = row.updated_at
    healed, created, changed = await _upsert(
        tenant_id=tenant,
        tenant_source="declared",
        projections=[WorkArtifactProjectionIn(**_entry())],
        writer_device_id=DEVICE_A,
    )
    assert (created, changed) == (False, False)

    stored = (
        await async_db_session.execute(
            select(
                WorkArtifact.tenant_id,
                WorkArtifact.tenant_source,
                WorkArtifact.updated_at,
                WorkArtifact.current_version,
            ).where(WorkArtifact.id == healed.id)
        )
    ).one()
    assert tuple(stored) == (tenant, "declared", before, 1)
    [_output], [build] = await _stored(async_db_session, str(healed.id))
    assert (build.writer_device_id, build.push_count) == (DEVICE_A, 1)


async def test_the_digest_ignores_key_order_and_not_values() -> None:
    a = compute_projection_sha256({"x": {"b": 1, "a": 2}, "y": [1, 2]})
    assert a == compute_projection_sha256({"y": [1, 2], "x": {"a": 2, "b": 1}})
    assert a != compute_projection_sha256({"y": [2, 1], "x": {"a": 2, "b": 1}})


async def test_a_repeat_touches_and_adds_nothing(
    device_a: httpx.AsyncClient, async_db_session: AsyncSession
) -> None:
    push = _push()
    first = await _post(device_a, push)
    artifact_id = first["artifact"]["id"]
    [output], [build] = await _stored(async_db_session, artifact_id)
    before = (output.id, output.first_seen_at, output.last_seen_at)
    build_before = (build.id, build.first_seen_at, build.last_seen_at)

    again = await _post(device_a, push)
    # Provenance is not a change to the artifact.
    assert (again["created"], again["changed"]) == (False, False)
    assert again["artifact"]["updated_at"] == first["artifact"]["updated_at"]
    assert again["artifact"]["current_version"] == 1

    [output], [build] = await _stored(async_db_session, artifact_id)
    assert (output.id, output.first_seen_at) == before[:2]
    assert output.last_seen_at > before[2]
    assert (build.id, build.first_seen_at) == build_before[:2]
    assert build.last_seen_at > build_before[2]
    assert build.push_count == 2


async def test_a_body_stored_without_projections_gains_them_on_a_re_push(
    device_a: httpx.AsyncClient, async_db_session: AsyncSession
) -> None:
    """The runner's catch-up push: same body, provenance for the first time."""
    push = _push()
    bare = {k: v for k, v in push.items() if k != "projections"}
    artifact_id = (await _post(device_a, bare))["artifact"]["id"]
    assert (await _post(device_a, push))["changed"] is False
    outputs, builds = await _stored(async_db_session, artifact_id)
    assert (len(outputs), len(builds)) == (1, 1)


async def test_a_changed_output_on_an_unchanged_body_adds_an_output_row(
    device_a: httpx.AsyncClient, async_db_session: AsyncSession
) -> None:
    push = _push()
    artifact_id = (await _post(device_a, push))["artifact"]["id"]
    push["projections"] = [_entry(projection={"status": "vetted"})]
    assert (await _post(device_a, push))["changed"] is False

    outputs, builds = await _stored(async_db_session, artifact_id)
    assert len(outputs) == 2 and len(builds) == 2
    assert len({o.content_sha256 for o in outputs}) == 1
    assert {b.push_count for b in builds} == {1}


async def test_a_changed_body_adds_an_output_row_for_the_new_digest(
    device_a: httpx.AsyncClient, async_db_session: AsyncSession
) -> None:
    push = _push()
    artifact_id = (await _post(device_a, push))["artifact"]["id"]
    push["body"] = "# a plan, revised"
    assert (await _post(device_a, push))["artifact"]["current_version"] == 2

    outputs, _builds = await _stored(async_db_session, artifact_id)
    assert {o.content_sha256 for o in outputs} == {
        hashlib.sha256(b"# a plan").hexdigest(),
        hashlib.sha256(b"# a plan, revised").hexdigest(),
    }
    assert len({o.projection_sha256 for o in outputs}) == 1


@pytest.mark.parametrize(
    "moved",
    [
        {"producer_src_hash": "src-2"},
        {"git_sha": "def5678"},
        {"git_dirty": "unknown"},
        {"rust_src_hash": "rust-2"},
    ],
    ids=lambda m: next(iter(m)),
)
async def test_each_part_of_the_build_identity_adds_a_build_row(
    device_a: httpx.AsyncClient,
    async_db_session: AsyncSession,
    moved: dict[str, str],
) -> None:
    push = _push()
    artifact_id = (await _post(device_a, push))["artifact"]["id"]
    push["projections"] = [_entry(**moved)]
    await _post(device_a, push)
    outputs, builds = await _stored(async_db_session, artifact_id)
    assert (len(outputs), len(builds)) == (1, 2)


async def test_a_second_producer_adds_its_rows_and_never_sets_a_head_field(
    device_a: httpx.AsyncClient, async_db_session: AsyncSession
) -> None:
    push = _push(
        title="From the serving parser",
        status="draft",
        projections=[
            _entry(),
            _entry(
                producer="plan-projection",
                projection={"title": "From the shadow", "status": "shipped"},
            ),
        ],
    )
    artifact = (await _post(device_a, push))["artifact"]
    assert (artifact["title"], artifact["status"]) == (
        "From the serving parser",
        "draft",
    )
    outputs, builds = await _stored(async_db_session, artifact["id"])
    by_id = {o.id: o.projection for o in outputs}
    assert {b.producer: by_id[b.projection_id]["status"] for b in builds} == {
        "parser": "draft",
        "plan-projection": "shipped",
    }


async def test_two_producers_agreeing_share_one_output_row(
    device_a: httpx.AsyncClient, async_db_session: AsyncSession
) -> None:
    push = _push(projections=[_entry(), _entry(producer="plan-projection")])
    artifact_id = (await _post(device_a, push))["artifact"]["id"]
    outputs, builds = await _stored(async_db_session, artifact_id)
    assert (len(outputs), len(builds)) == (1, 2)


# ===========================================================================
# 3–4. The transaction and the writer
# ===========================================================================


async def test_provenance_is_written_before_the_only_commit_on_every_arm(
    async_db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Insert, unchanged, changed, stale read, lost insert race: one commit
    each, after the provenance.

    Asserted as an ORDER because the outcome is not observable here: this
    session sits in the fixture's outer transaction, whose rollback would
    erase an artifact that production had already committed.
    """
    events: list[str] = []
    real_commit = async_db_session.commit
    real_record = crud.record_projections

    async def _record(*args: Any, **kwargs: Any) -> None:
        # The real one runs, so a commit inside it would show as an event.
        await real_record(*args, **kwargs)
        events.append("record")

    async def _commit() -> None:
        events.append("commit")
        await real_commit()

    monkeypatch.setattr(crud, "record_projections", _record)
    monkeypatch.setattr(async_db_session, "commit", _commit)
    slug = f"atomic-{uuid4().hex[:10]}"

    async def _upsert(body: str) -> tuple[WorkArtifact, bool, bool]:
        events.clear()
        return await crud.upsert_artifact(
            async_db_session,
            org_id=None,
            user_id=None,
            kind="plan",
            slug=slug,
            title="t",
            status="draft",
            body=body,
            source_path=None,
            source_repo=None,
            work_unit_slug=None,
            repos=[],
            authored_at=None,
            captured_by="agent",
            change_description=None,
            projections=[WorkArtifactProjectionIn(**_entry())],
        )

    for body in ("one", "one", "two"):
        artifact, _, _ = await _upsert(body)
        assert events == ["record", "commit"], body

    # Another writer stored this body between our read and our row lock.
    real_get = crud.get_by_identity

    async def _stale(*args: Any, **kwargs: Any) -> WorkArtifact | None:
        found = await real_get(*args, **kwargs)
        assert found is not None
        set_committed_value(found, "content_sha256", "stale")
        return found

    monkeypatch.setattr(crud, "get_by_identity", _stale)
    locks: list[str] = []

    def _capture(_conn, _cursor, statement: str, *_rest: Any) -> None:
        if " FOR " in statement:
            locks.append(statement.rsplit(" FOR ", 1)[1])

    sync_connection = (await async_db_session.connection()).sync_connection
    event.listen(sync_connection, "before_cursor_execute", _capture)
    settled, created, changed = await _upsert("two")
    assert (settled.id, created, changed) == (artifact.id, False, False)
    assert events == ["record", "commit"]
    # FOR UPDATE here would block, and could deadlock with, the KEY SHARE a
    # concurrent push's new projection row takes on the artifact.
    assert [lock.split(" OF ")[0].strip() for lock in locks] == ["NO KEY UPDATE"]

    # A concurrent writer won the insert race: the flush fails, the session is
    # rolled back, and the second read finds their row. Both are stood in for,
    # because a real rollback would end the fixture's outer transaction.
    reads = 0

    async def _absent_then_found(*args: Any, **kwargs: Any) -> WorkArtifact | None:
        nonlocal reads
        reads += 1
        return None if reads == 1 else await real_get(*args, **kwargs)

    real_flush = async_db_session.flush

    async def _lose_once(*args: Any, **kwargs: Any) -> None:
        monkeypatch.setattr(async_db_session, "flush", real_flush)
        raise IntegrityError("insert", {}, Exception("uq_work_artifacts_identity"))

    async def _forget_the_insert() -> None:
        for pending in list(async_db_session.new):
            async_db_session.expunge(pending)

    monkeypatch.setattr(crud, "get_by_identity", _absent_then_found)
    monkeypatch.setattr(async_db_session, "flush", _lose_once)
    monkeypatch.setattr(async_db_session, "rollback", _forget_the_insert)
    settled, created, _ = await _upsert("two")
    assert (settled.id, created, reads) == (artifact.id, False, 2)
    assert events == ["record", "commit"]


async def test_each_writer_gets_its_own_build_row(
    async_db_session: AsyncSession,
    owner,  # noqa: F811
    stub_device_jwt,  # noqa: F811
) -> None:
    """Two devices, a device token naming no device, and an operator. The last
    two both write NULL — one row between them (``NULLS NOT DISTINCT``)."""
    user, _org = owner
    push = _push()
    app = _build_app(async_db_session)
    for token in (TOKEN_A, TOKEN_B, TOKEN_NO_DEVICE_ID):
        async with _client(app, token) as client:
            artifact_id = (await _post(client, push))["artifact"]["id"]
    async with _client(_build_app(async_db_session, cognito_user=user)) as operator:
        await _post(operator, push)

    outputs, builds = await _stored(async_db_session, artifact_id)
    assert len(outputs) == 1
    assert {b.writer_device_id: b.push_count for b in builds} == {
        DEVICE_A: 1,
        DEVICE_B: 1,
        None: 2,
    }


@pytest.mark.parametrize(
    ("projections", "why"),
    [
        ([_entry(writer_device_id=str(DEVICE_B))], "extra_forbidden"),
        ([_entry(git_dirty=False)], "git_dirty"),
        ([_entry(git_dirty="no")], "git_dirty"),
        ([_entry(git_sha="")], "git_sha"),
        ([_entry(), _entry(git_sha="other")], "more than once: parser"),
        ([_entry(projection={"a": ["x\x00y"]})], "U+0000"),
        ([_entry(projection={"a\x00": 1})], "U+0000"),
        ([_entry(producer="p\x00")], "U+0000"),
        ([_entry(producer=f"p{i}") for i in range(17)], "too_long"),
    ],
    ids=[
        "names-a-writer",
        "boolean-dirty",
        "unlisted-dirty",
        "empty-sha",
        "producer-twice",
        "nul-value",
        "nul-key",
        "nul-producer",
        "too-many",
    ],
)
async def test_a_bad_entry_is_a_422_and_writes_nothing(
    device_a: httpx.AsyncClient,
    async_db_session: AsyncSession,
    projections: list[dict[str, Any]],
    why: str,
) -> None:
    push = _push(projections=projections)
    resp = await device_a.post(PLANS, json=push)
    assert resp.status_code == 422, resp.text
    assert why in resp.text
    found = await async_db_session.execute(
        select(WorkArtifact.id).where(WorkArtifact.slug == push["slug"])
    )
    assert found.first() is None


@pytest.mark.parametrize("raw", ["NaN", "Infinity", "1e999", '"\\ud800"'])
async def test_json_that_postgres_cannot_hold_is_a_422(
    device_a: httpx.AsyncClient, raw: str
) -> None:
    """``json.loads`` accepts all four. JSONB rejects three; the fourth,
    ``1e999``, has by then become ``inf``, which has no JSON form."""
    import json

    text = json.dumps(_push(projections=[_entry(projection={"a": "@@"})]))
    resp = await device_a.post(
        PLANS,
        content=text.replace('"@@"', raw),
        headers={"Content-Type": "application/json"},
    )
    assert resp.status_code == 422, resp.text


# ===========================================================================
# 5. clean_only
# ===========================================================================


async def _report(client: httpx.AsyncClient, **overrides: Any) -> dict[str, Any]:
    resp = await client.post(SCAN_ROOTS, json=_reading(**overrides))
    assert resp.status_code in (200, 201), resp.text
    return dict(resp.json())


async def test_the_scan_root_acknowledgement_advertises_projections(
    device_a: httpx.AsyncClient,
) -> None:
    assert (await _report(device_a))["accepts_projections"] is True


async def test_clean_only_keeps_clean_rows_from_scan_root_writers(
    async_db_session: AsyncSession,
    stub_device_jwt,  # noqa: F811
) -> None:
    app = _build_app(async_db_session)
    slugs = {
        name: f"{name}-{uuid4().hex[:8]}"
        for name in ("clean", "dirty", "maybe", "nosha", "elsewhere", "other")
    }
    async with _client(app, TOKEN_A) as a, _client(app, TOKEN_B) as b:
        for name, over in {
            "clean": {},
            "dirty": {"git_dirty": "true"},
            "maybe": {"git_dirty": "unknown"},
            "nosha": {"git_sha": "unknown"},
        }.items():
            await _post(a, _push(slug=slugs[name], projections=[_entry(**over)]))
        # A source repo device A does not scan, and a device that scans nothing.
        await _post(a, _push(slug=slugs["elsewhere"], source_repo="other/plans"))
        await _post(b, _push(slug=slugs["other"]))

        # No device has reported: nothing qualifies, and the page says why.
        empty = await _read(a, clean_only=True)
        assert (empty["items"], empty["fresh_scan_root_devices"]) == ([], 0)

        await _report(a, source_repo=SOURCE_REPO)
        clean = await _read(a, clean_only=True)
        assert [i["slug"] for i in clean["items"]] == [slugs["clean"]]
        assert clean["fresh_scan_root_devices"] == 1

        everything = await _read(a)
        assert {i["slug"]: i["writer_is_scan_root"] for i in everything["items"]} == {
            slugs["clean"]: True,
            slugs["dirty"]: True,
            slugs["maybe"]: True,
            slugs["nosha"]: True,
            slugs["elsewhere"]: False,
            slugs["other"]: False,
        }


async def test_a_stale_reading_takes_its_writer_out_of_clean_only(
    device_a: httpx.AsyncClient, async_db_session: AsyncSession
) -> None:
    await _post(device_a, _push())
    await _report(device_a, source_repo=SOURCE_REPO)

    async def _age(seconds: int) -> int:
        await async_db_session.execute(
            update(PlanScanRootObservation)
            .where(PlanScanRootObservation.device_id == DEVICE_A)
            .values(received_at=datetime.now(UTC) - timedelta(seconds=seconds))
        )
        await async_db_session.commit()
        return len((await _read(device_a, clean_only=True))["items"])

    assert await _age(FRESH_WITHIN_SECS - 60) == 1
    assert await _age(FRESH_WITHIN_SECS + 60) == 0


async def test_fresh_since_agrees_with_the_age_the_scan_roots_route_judges() -> None:
    now = datetime.now(UTC)
    for age, fresh in ((2700.0, True), (2700.9, True), (2701.0, False)):
        row = PlanScanRootObservation(received_at=now - timedelta(seconds=age))
        assert (observation_age_secs(row, now=now) <= FRESH_WITHIN_SECS) is fresh
        assert (row.received_at > fresh_since(now)) is fresh, age


async def test_a_superseded_reading_takes_its_writer_out_of_clean_only(
    device_a: httpx.AsyncClient,
) -> None:
    """A declined out-of-order report refreshes ``received_at`` over a reading
    it did not replace, so the row looks fresh and describes the past."""
    await _post(device_a, _push())
    await _report(device_a, source_repo=SOURCE_REPO)
    before = await _read(device_a, clean_only=True)
    assert (before["shown"], before["fresh_scan_root_devices"]) == (1, 1)

    earlier = (datetime.now(UTC) - timedelta(hours=1)).isoformat()
    declined = await _report(
        device_a, source_repo="moved/plans", observed_at=earlier, behind=1
    )
    assert declined["applied"] is False
    after = await _read(device_a, clean_only=True)
    assert (after["shown"], after["fresh_scan_root_devices"]) == (0, 0)


async def test_a_reading_that_names_no_source_repo_is_not_a_possible_writer(
    device_a: httpx.AsyncClient, async_db_session: AsyncSession
) -> None:
    await _post(device_a, _push())
    await _report(device_a, source_repo=SOURCE_REPO)
    await async_db_session.execute(
        update(PlanScanRootObservation)
        .where(PlanScanRootObservation.device_id == DEVICE_A)
        .values(source_repo=None)
    )
    await async_db_session.commit()
    page = await _read(device_a, clean_only=True)
    assert (page["items"], page["fresh_scan_root_devices"]) == ([], 0)


async def test_another_organizations_rows_and_readings_are_invisible(
    device_a: httpx.AsyncClient, async_db_session: AsyncSession
) -> None:
    from tests.test_plan_library_scan_roots import _make_personal_org, _make_user

    await _post(device_a, _push())
    await _report(device_a)
    stranger = await _make_user(async_db_session, "projstranger")
    await _make_personal_org(async_db_session, stranger)
    async with _client(_build_app(async_db_session, cognito_user=stranger)) as other:
        page = await _read(other)
    assert (page["items"], page["fresh_scan_root_devices"]) == ([], 0)


# ===========================================================================
# 6. The route
# ===========================================================================


async def test_the_walk_pages_to_the_end_and_a_touch_does_not_move_a_row(
    device_a: httpx.AsyncClient,
) -> None:
    pushes = [_push() for _ in range(5)]
    for push in pushes:
        await _post(device_a, push)

    seen: list[str] = []
    cursor: str | None = None
    for expected in (2, 2, 1):
        params: dict[str, Any] = {"limit": 2}
        if cursor:
            params["cursor"] = cursor
        page = await _read(device_a, **params)
        assert page["shown"] == len(page["items"]) == expected
        seen.extend(i["slug"] for i in page["items"])
        cursor = page["next_cursor"]
        # Re-pushing the first row mid-walk must not send it to the end.
        await _post(device_a, pushes[0])
    assert seen == [p["slug"] for p in pushes]
    assert (cursor, page["truncated"]) == (None, False)


async def test_rows_of_one_push_share_a_time_and_all_survive_paging(
    device_a: httpx.AsyncClient,
) -> None:
    """One push stamps one time, so only the id separates its rows."""
    producers = {"one", "two", "three"}
    await _post(
        device_a,
        _push(projections=[_entry(producer=name) for name in sorted(producers)]),
    )
    rows: list[dict[str, Any]] = []
    cursor: str | None = None
    for _ in producers:
        params = {"limit": 1, **({"cursor": cursor} if cursor else {})}
        page = await _read(device_a, **params)
        rows.extend(page["items"])
        cursor = page["next_cursor"]
    assert len({row["first_seen_at"] for row in rows}) == 1
    assert {row["producer"] for row in rows} == producers
    assert (len(rows), cursor) == (3, None)


async def test_a_page_of_large_projections_ends_early_and_the_walk_continues(
    device_a: httpx.AsyncClient,
    async_db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.crud import work_artifact_projections as projections_crud

    monkeypatch.setattr(projections_crud, "PAGE_BYTES_MAX", 2500)
    read = 0
    real_stream = async_db_session.stream

    class _Counted:
        def __init__(self, result: Any) -> None:
            self.result = result

        async def __aiter__(self) -> Any:
            nonlocal read
            async for row in self.result:
                read += 1
                yield row

        async def close(self) -> None:
            await self.result.close()

    async def _stream(*args: Any, **kwargs: Any) -> _Counted:
        # What the driver buffers before the budget can judge any of it.
        assert args[0].get_execution_options()["yield_per"] <= 4
        return _Counted(await real_stream(*args, **kwargs))

    monkeypatch.setattr(async_db_session, "stream", _stream)
    slugs = []
    # The last is over the whole budget by itself and must still be served.
    for size in (1000, 1000, 1000, 5000):
        push = _push(projections=[_entry(projection={"a": "x" * size})])
        slugs.append(push["slug"])
        await _post(device_a, push)
    pages = []
    reads = []
    cursor: str | None = None
    while not pages or cursor:
        page = await _read(device_a, **({"cursor": cursor} if cursor else {}))
        assert page["shown"] == len(page["items"])
        assert page["truncated"] is bool(page["next_cursor"])
        pages.append([item["slug"] for item in page["items"]])
        reads.append(read)
        read = 0
        cursor = page["next_cursor"]
    assert pages == [slugs[:2], slugs[2:3], slugs[3:]]
    # Each page takes its rows plus the one that ended it, never the whole walk.
    assert reads == [3, 2, 1]


async def test_outputs_are_written_in_one_order_whatever_order_they_arrive_in(
    async_db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two pushes locking the same rows in opposite orders would deadlock."""
    from app.crud import work_artifact_projections as projections_crud

    written: list[str] = []
    real = projections_crud.projection_upsert_statement

    def _spy(**kwargs: Any) -> Any:
        written.append(kwargs["projection_sha256"])
        return real(**kwargs)

    monkeypatch.setattr(projections_crud, "projection_upsert_statement", _spy)
    artifact = WorkArtifact(
        kind="plan", slug=f"order-{uuid4().hex[:8]}", content_sha256="c"
    )
    async_db_session.add(artifact)
    await async_db_session.flush()
    entries = [
        WorkArtifactProjectionIn(**_entry(producer=f"p{n}", projection={"n": n}))
        for n in range(4)
    ]
    orders = []
    for arrival in (entries, entries[::-1]):
        written.clear()
        await projections_crud.record_projections(
            async_db_session,
            artifact_id=artifact.id,
            content_sha256="c",
            projections=arrival,
            writer_device_id=None,
        )
        orders.append(list(written))
    assert len(set(orders[0])) == 4
    assert orders[0] == orders[1]


async def test_a_page_that_fills_exactly_is_complete(
    device_a: httpx.AsyncClient,
) -> None:
    for _ in range(2):
        await _post(device_a, _push())
    page = await _read(device_a, limit=2)
    assert (page["shown"], page["truncated"], page["next_cursor"]) == (2, False, None)


async def test_the_filters_are_exact_and_bind_the_cursor(
    device_a: httpx.AsyncClient,
) -> None:
    await _post(device_a, _push(projections=[_entry(), _entry(producer="shadow")]))
    await _post(device_a, _push(projections=[_entry(git_sha="def5678")]))
    await _post(device_a, _push(kind="handoff"))

    assert len((await _read(device_a))["items"]) == 4
    assert len((await _read(device_a, producer="shadow"))["items"]) == 1
    assert len((await _read(device_a, git_sha="def5678"))["items"]) == 1
    assert len((await _read(device_a, kind="handoff"))["items"]) == 1

    cursor = (await _read(device_a, limit=1))["next_cursor"]
    for other in ({"producer": "parser"}, {"clean_only": True}, {"kind": "plan"}):
        resp = await device_a.get(PROJECTIONS, params={"cursor": cursor, **other})
        assert resp.status_code == 400, resp.text
        assert "cursor_malformed" in resp.text


async def test_the_route_is_authenticated_and_refuses_an_unknown_filter(
    device_a: httpx.AsyncClient, async_db_session: AsyncSession
) -> None:
    async with _client(_build_app(async_db_session)) as anonymous:
        assert (await anonymous.get(PROJECTIONS)).status_code == 401
    assert (await device_a.get(PROJECTIONS, params={"sha": "x"})).status_code == 422


async def test_the_app_router_reaches_this_route_before_the_artifact_id_one() -> None:
    """Through the REAL ``api_router``: ``GET /{artifact_id}`` would answer 422."""
    from starlette.routing import Match

    from app.api.v1.api import api_router

    scope = {"type": "http", "method": "GET", "path": "/plan-library/projections"}
    matched = [
        route.path  # type: ignore[attr-defined]
        for route in api_router.routes
        if route.matches(scope)[0] is Match.FULL
    ]
    assert matched[:2] == ["/plan-library/projections", "/plan-library/{artifact_id}"]


def _nested(depth: int) -> dict[str, Any]:
    projection: dict[str, Any] = {}
    for _ in range(depth - 1):
        projection = {"a": projection}
    return projection


async def test_a_projection_too_deep_to_serve_is_a_422(
    device_a: httpx.AsyncClient,
) -> None:
    """Past ~255 levels (~100 on Windows) a stored row would fail every page that holds it."""
    deepest = _nested(PROJECTION_DEPTH_MAX)
    await _post(device_a, _push(projections=[_entry(projection=deepest)]))
    page = await _read(device_a)
    assert [item["projection"] for item in page["items"]] == [deepest]

    for depth in (PROJECTION_DEPTH_MAX + 1, 300):
        refused = _push(projections=[_entry(projection=_nested(depth))])
        resp = await device_a.post(PLANS, json=refused)
        assert resp.status_code == 422, resp.text
        assert "deeper than" in resp.text


async def test_an_oversized_projection_is_a_422(device_a: httpx.AsyncClient) -> None:
    room = PROJECTION_BYTES_MAX - len('{"a":""}')
    await _post(device_a, _push(projections=[_entry(projection={"a": "x" * room})]))
    over = _entry(projection={"a": "x" * (room + 1)})
    resp = await device_a.post(PLANS, json=_push(projections=[over]))
    assert resp.status_code == 422, resp.text
    assert "the limit is" in resp.text


async def test_a_nul_in_a_filter_is_a_422(device_a: httpx.AsyncClient) -> None:
    for path in (PROJECTIONS, PLANS):
        resp = await device_a.get(path, params={"kind": "a\x00b"})
        assert resp.status_code == 422, resp.text
        assert "invalid_query_parameter" in resp.text
