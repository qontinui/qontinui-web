"""``POST /plan-library/tenant-settlements``: attribution by proof.

The evidence rules are ``tests/test_plan_library_tenant_proof.py``. Here: what
the door writes, what it refuses to overwrite, who may call it, and that a write
which lands between the proof and the lock wins. Coord is stubbed at the HTTP
helper, so the token the door forwards is asserted too.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI, HTTPException, status
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.crud import work_artifact as crud
from app.models.work_artifact import WorkArtifact, WorkArtifactVersion

pytestmark = pytest.mark.asyncio

URL = "/api/v1/plan-library/tenant-settlements"
TENANT_A = UUID("11111111-1111-4111-8111-111111111111")
TENANT_B = UUID("22222222-2222-4222-8222-222222222222")
WEB = "qontinui/qontinui-web"
NOTES = "qontinui/qontinui-dev-notes"

PAIRED = {"sub_type": "device", "mint_provenance": "paired"}
CLAIMS: dict[str, dict[str, Any]] = {
    "tenant-a": {**PAIRED, "tenant_id": str(TENANT_A)},
    "tenant-b": {**PAIRED, "tenant_id": str(TENANT_B)},
    "no-tenant": PAIRED,
    "bad-tenant": {**PAIRED, "tenant_id": "not-a-uuid"},
    "agent": {
        "sub_type": "agent",
        "mint_provenance": "paired",
        "tenant_id": str(TENANT_A),
    },
    "bootstrap": {
        "sub_type": "device",
        "mint_provenance": "bootstrap",
        "tenant_id": str(TENANT_A),
    },
}


@pytest_asyncio.fixture()
async def owner(async_db_session: AsyncSession):
    """The device's paired operator and their personal organization."""
    from app.models.organization import Organization
    from app.models.user import User

    stem = f"settle_{uuid4().hex[:8]}"
    user = User(
        email=f"{stem}@example.com",
        username=stem,
        full_name="Tenant Settlement",
        is_active=True,
        is_verified=True,
    )
    async_db_session.add(user)
    await async_db_session.commit()
    await async_db_session.refresh(user)
    org = Organization(
        name=stem,
        slug=f"personal-{uuid4().hex[:10]}",
        owner_id=user.id,
        settings={"is_personal": True},
    )
    async_db_session.add(org)
    await async_db_session.commit()
    await async_db_session.refresh(org)
    return user, org.id


class Coord:
    """Both coord doors. ``tenants`` maps a slug to its owner, or an error."""

    def __init__(self) -> None:
        self.tenants: dict[str, UUID | Exception] = {WEB: TENANT_A, NOTES: TENANT_A}
        self.calls: list[tuple[str, Any, str]] = []
        #: Runs after an ownership answer, before the door can lock anything.
        self.after_proof: Any = None

    async def get(self, path: str, *, params=None, headers=None, client=None) -> Any:
        assert client is not None
        self.calls.append((path, params, headers["Authorization"]))
        if path == "/coord/canonical-repos":
            return {"canonical_repos": [{"repo": r} for r in self.tenants]}
        answer = self.tenants[params["repo"]]
        if isinstance(answer, Exception):
            raise answer
        if self.after_proof is not None:
            await self.after_proof()
        return {"tenants": [{"tenant_id": str(answer), "role": "owner"}]}


@pytest.fixture()
def coord(monkeypatch) -> Coord:
    from app.api.v1.endpoints import plan_library_tenant_settlement as door

    fake = Coord()
    monkeypatch.setattr(door, "_proxy_coord_get", fake.get)
    return fake


@pytest.fixture()
def call(monkeypatch, async_db_session, owner):
    """POST through the real ``api_router``, as the named token."""
    from app.api import deps
    from app.api.v1.api import api_router

    user, _ = owner

    async def verify(token: str):
        if token not in CLAIMS:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid device token.")
        return {**CLAIMS[token], "device_id": str(uuid4())}, user

    monkeypatch.setattr(deps, "_verify_device_jwt", verify)

    async def post(
        body: dict[str, Any],
        token: str | None = "tenant-a",
        session: AsyncSession = async_db_session,
    ) -> httpx.Response:
        app = FastAPI()
        app.include_router(api_router, prefix="/api/v1")

        async def db():
            yield session

        app.dependency_overrides[deps.get_async_db] = db
        headers = {"Authorization": f"Bearer {token}"} if token else {}
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            return await client.post(URL, json=body, headers=headers)

    return post


async def seed(
    db: AsyncSession,
    org_id: UUID | None,
    *,
    source_repo: str | None = "qontinui-dev-notes/plans",
    repos: list[str] | None = None,
    slug: str | None = None,
    **tenancy: Any,
) -> UUID:
    row, _, _ = await crud.upsert_artifact(
        db,
        org_id=org_id,
        user_id=None,
        kind="plan",
        slug=slug or f"settle-{uuid4().hex[:10]}",
        title="t",
        status="VETTED",
        body="# a body",
        source_path=None,
        source_repo=source_repo,
        work_unit_slug=None,
        repos=repos or [],
        authored_at=None,
        captured_by="agent",
        change_description=None,
        **tenancy,
    )
    return row.id


async def stored(db: AsyncSession, artifact_id: UUID) -> tuple[Any, ...]:
    """The columns themselves, never a cached ORM row."""
    return tuple(
        (
            await db.execute(
                select(
                    WorkArtifact.tenant_id,
                    WorkArtifact.tenant_source,
                    WorkArtifact.updated_at,
                    WorkArtifact.current_version,
                ).where(WorkArtifact.id == artifact_id)
            )
        ).one()
    )


def outcomes(resp: httpx.Response) -> list[str]:
    assert resp.status_code == 200, resp.text
    return [r["outcome"] for r in resp.json()["results"]]


async def test_a_proven_row_is_attributed_and_not_reported_as_edited(
    async_db_session, owner, coord, call
) -> None:
    artifact_id = await seed(async_db_session, owner[1])
    before = await stored(async_db_session, artifact_id)
    assert before[:2] == (None, "unknown")

    resp = await call({"artifact_ids": [str(artifact_id)], "dry_run": False})

    assert resp.status_code == 200, resp.text
    assert resp.json() == {
        "dry_run": False,
        "tenant_id": str(TENANT_A),
        "counts": {"settled": 1},
        "results": [
            {"artifact_id": str(artifact_id), "outcome": "settled", "repos": [NOTES]}
        ],
    }
    after = await stored(async_db_session, artifact_id)
    assert after == (TENANT_A, "derived_repo", *before[2:])
    versions = (
        await async_db_session.execute(
            select(WorkArtifactVersion.version_number).where(
                WorkArtifactVersion.document_id == artifact_id
            )
        )
    ).all()
    assert len(versions) == 1
    # Coord was asked under the verified token, about a registered slug.
    assert {auth for _, _, auth in coord.calls} == {"Bearer tenant-a"}
    assert [p for _, p, _ in coord.calls] == [None, {"repo": NOTES}]


async def test_the_default_is_a_dry_run_that_writes_nothing(
    async_db_session, owner, coord, call
) -> None:
    artifact_id = await seed(async_db_session, owner[1])
    before = await stored(async_db_session, artifact_id)
    resp = await call({"artifact_ids": [str(artifact_id)]})
    assert outcomes(resp) == ["would_settle"]
    assert resp.json()["dry_run"] is True
    assert await stored(async_db_session, artifact_id) == before


async def test_a_declared_or_contested_row_is_never_overwritten(
    async_db_session, owner, coord, call
) -> None:
    org = owner[1]
    declared = await seed(
        async_db_session, org, tenant_id=TENANT_B, tenant_source="declared"
    )
    contested_slug = f"contested-{uuid4().hex[:8]}"
    for tenant in (TENANT_A, TENANT_B):
        contested = await seed(
            async_db_session,
            org,
            slug=contested_slug,
            tenant_id=tenant,
            tenant_source="declared",
        )
    mine = await seed(
        async_db_session, org, tenant_id=TENANT_A, tenant_source="derived_repo"
    )
    ids = [declared, contested, mine]
    before = [await stored(async_db_session, i) for i in ids]
    assert before[1][1] == "ambiguous"

    resp = await call({"artifact_ids": [str(i) for i in ids], "dry_run": False})

    assert outcomes(resp) == ["already_attributed", "contested", "already_attributed"]
    assert [await stored(async_db_session, i) for i in ids] == before
    assert coord.calls == []


async def test_a_wrong_derived_attribution_is_corrected_by_the_proven_owner(
    async_db_session, owner, coord, call
) -> None:
    """The door's own earlier reading is not a writer's assertion, so a proof
    for the right tenant replaces it. Without one it stays."""
    artifact_id = await seed(
        async_db_session, owner[1], tenant_id=TENANT_A, tenant_source="derived_repo"
    )
    body = {"artifact_ids": [str(artifact_id)], "dry_run": False}

    assert outcomes(await call(body, "tenant-b")) == ["owner_not_proven_for_caller"]
    assert (await stored(async_db_session, artifact_id))[0] == TENANT_A

    coord.tenants[NOTES] = TENANT_B
    assert outcomes(await call(body, "tenant-b")) == ["settled"]
    after = await stored(async_db_session, artifact_id)
    assert after[:2] == (TENANT_B, "derived_repo")


async def test_one_batch_reports_each_row_and_asks_about_each_repo_once(
    async_db_session, owner, coord, call
) -> None:
    org = owner[1]
    coord.tenants |= {
        "other/theirs": TENANT_B,
        "other/broken": HTTPException(503, "tenant_repos_unavailable"),
    }
    rows = [
        (await seed(async_db_session, org), "settled"),
        (await seed(async_db_session, org, source_repo=NOTES), "settled"),
        (
            await seed(async_db_session, org, source_repo=None, repos=[WEB, NOTES]),
            "settled",
        ),
        (
            await seed(
                async_db_session, org, source_repo=None, repos=[WEB, "other/theirs"]
            ),
            "repos_disagree",
        ),
        (await seed(async_db_session, org, source_repo=None), "no_repo_named"),
        (
            await seed(async_db_session, org, source_repo="theirs/plans"),
            "owner_not_proven_for_caller",
        ),
        (
            await seed(async_db_session, org, source_repo="broken/plans"),
            "coord_unavailable",
        ),
        (await seed(async_db_session, uuid4()), "not_found"),
        (uuid4(), "not_found"),
    ]
    ids = [str(i) for i, _ in rows]

    resp = await call({"artifact_ids": [*ids, ids[0]], "dry_run": False})

    assert outcomes(resp) == [expected for _, expected in rows]
    assert resp.json()["counts"]["settled"] == 3
    asked = [p["repo"] for _, p, _ in coord.calls if p]
    assert sorted(asked) == sorted(set(asked))
    for artifact_id, expected in rows[:-1]:
        source = (await stored(async_db_session, artifact_id))[1]
        assert source == ("derived_repo" if expected == "settled" else "unknown")


async def test_an_unreachable_coord_settles_nothing(
    async_db_session, owner, monkeypatch, call
) -> None:
    """Through the real helper: a connect error is UNKNOWN, tried once."""
    from app.api.v1.endpoints import plan_library_tenant_settlement as door

    tries = 0

    class Dead:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *_):
            return None

        async def get(self, *_, **__):
            nonlocal tries
            tries += 1
            raise httpx.ConnectError("refused")

    ids = [await seed(async_db_session, owner[1]) for _ in range(3)]

    async def real(path, *, params=None, headers=None, client=None):
        return await door_get(path, params=params, headers=headers, client=Dead())

    door_get = door._proxy_coord_get
    monkeypatch.setattr(door, "_proxy_coord_get", real)
    resp = await call({"artifact_ids": [str(i) for i in ids], "dry_run": False})
    assert outcomes(resp) == ["coord_unavailable"] * 3
    assert tries == 1
    for i in ids:
        assert (await stored(async_db_session, i))[1] == "unknown"


async def test_the_door_is_mounted_and_closed_to_a_caller_without_a_token(
    call,
) -> None:
    """401, not the 404 or 405 of a path the real router does not serve."""
    resp = await call({"artifact_ids": [str(uuid4())]}, None)
    assert resp.status_code == 401, resp.text


@pytest.mark.parametrize(
    ("token", "code", "message"),
    [
        (None, 401, None),
        ("garbage", 401, None),
        ("bad-tenant", 401, None),
        ("agent", 403, "only a paired device token"),
        ("bootstrap", 403, "mint_provenance=paired"),
        ("no-tenant", 403, "names no tenant"),
    ],
)
async def test_only_a_paired_device_naming_its_tenant_may_settle(
    async_db_session, owner, coord, call, token, code, message
) -> None:
    artifact_id = await seed(async_db_session, owner[1])
    resp = await call({"artifact_ids": [str(artifact_id)], "dry_run": False}, token)
    assert resp.status_code == code, resp.text
    assert message is None or message in resp.text
    assert coord.calls == []
    assert (await stored(async_db_session, artifact_id))[1] == "unknown"


@pytest.mark.parametrize(
    "extra",
    [
        {"tenant_id": str(TENANT_B)},
        {"repo": WEB},
        {"artifact_ids": []},
        {"artifact_ids": [str(uuid4()) for _ in range(201)]},
    ],
)
async def test_the_body_cannot_bring_evidence_or_an_unbounded_batch(
    coord, call, extra
) -> None:
    resp = await call({"artifact_ids": [str(uuid4())], **extra})
    assert resp.status_code == 422, resp.text
    assert coord.calls == []


@pytest.mark.parametrize("change", ["declared_push", "repo_moved"])
async def test_a_write_that_lands_after_the_proof_wins(
    test_engine, owner, coord, call, change
) -> None:
    """Coord is asked before the lock, so a peer can commit in between. Real
    sessions, real commits: one session would serialize the two by itself.

    The ``owner`` fixture's organization lives in the shared test transaction,
    so these sessions cannot see it and resolve to the NULL organization scope.
    """
    org = None
    maker = async_sessionmaker(test_engine, expire_on_commit=False)
    slug = f"race-{uuid4().hex[:10]}"
    try:
        async with maker() as setup:
            artifact_id = await seed(setup, org, slug=slug)

        async def peer() -> None:
            async with maker() as other:
                if change == "declared_push":
                    await seed(
                        other,
                        org,
                        slug=slug,
                        tenant_id=TENANT_B,
                        tenant_source="declared",
                    )
                else:
                    row = await other.get(WorkArtifact, artifact_id)
                    assert row is not None
                    row.repos = ["qontinui-web"]
                    await other.commit()

        coord.after_proof = peer
        async with maker() as session:
            resp = await call(
                {"artifact_ids": [str(artifact_id)], "dry_run": False},
                session=session,
            )
        assert outcomes(resp) == ["row_changed"]
        async with maker() as check:
            assert (await stored(check, artifact_id))[:2] == (
                (TENANT_B, "declared")
                if change == "declared_push"
                else (None, "unknown")
            )
    finally:
        async with maker() as cleanup:
            await cleanup.execute(delete(WorkArtifact).where(WorkArtifact.slug == slug))
            await cleanup.commit()


@pytest.mark.parametrize(
    ("tenant", "source"), [(TENANT_A, "declared"), (TENANT_B, "ambiguous")]
)
async def test_a_later_push_upgrades_or_contests_a_derived_row(
    async_db_session, owner, coord, call, tenant, source
) -> None:
    slug = f"later-{uuid4().hex[:10]}"
    artifact_id = await seed(async_db_session, owner[1], slug=slug)
    resp = await call({"artifact_ids": [str(artifact_id)], "dry_run": False})
    assert outcomes(resp) == ["settled"]
    await seed(
        async_db_session,
        owner[1],
        slug=slug,
        tenant_id=tenant,
        tenant_source="declared",
    )
    assert (await stored(async_db_session, artifact_id))[:2] == (tenant, source)
