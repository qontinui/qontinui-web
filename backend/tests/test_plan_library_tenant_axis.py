"""Plan & Prompt Library — the corpus records WHICH COORD TENANT wrote a row.

Plan
``2026-09-22-the-plan-corpus-has-no-tenant-axis-so-a-multi-bound-device-cannot-scope-its-plans``,
Phases 1-3.

``agent.work_artifacts`` had no tenant axis, and every plan-library route
derives its scope from the caller's PERSONAL ORGANIZATION. A device bound to N
coord tenants and operated by one person therefore resolves to ONE
organization and ONE corpus: the tenants' plans fuse, and a shared stem under
one ``source_repo`` overwrites across them on the identity index.

What is asserted here, and why each one earns its place
-------------------------------------------------------
1. **The OPERATOR arm still works.** This is the regression the vet of the
   plan caught: the draft resolved the tenant through
   ``get_authenticated_device``, which is built on
   ``HTTPBearer(auto_error=True)`` and raises before the handler on every
   browser request that has no bearer. That spelling would have 401'd the
   operator arm of thirteen dual-auth routes, and nothing else in this suite
   would have said which change did it. Pinned FIRST for that reason.
2. **A device token WITH a tenant claim** records ``declared`` + that tenant.
3. **A device token WITHOUT one** records ``unknown`` + NULL, and is a **200**.
   Coord mints ``Claims.tenant_id`` as an ``Option``, so a tenant-less device
   token is a supported credential; ``GET /devices/me``'s 401-on-missing is
   right there (the tenant IS its answer) and wrong here, where it would turn
   a currently-working push into a hard failure.
4. **A MALFORMED claim is a 401** on both arms of the accessor. A broken
   credential silently filed as ``unknown`` would put a real tenant's plan in
   the unattributed bucket — the one outcome ``tenant_source`` exists to
   prevent, so the two absences must NOT collapse.
5. **The body is not a source of tenancy at all.** ``WorkArtifactUpsert``
   carries no ``tenant_id`` field and ``extra="forbid"`` makes sending one a
   **422 rather than a silent drop** — on BOTH arms, exactly as
   ``organization_id`` is refused. An earlier draft let the operator declare
   one and recorded it as ``declared``, indistinguishable from a verified
   claim in a vocabulary with no word for "asserted by a person".
6. **The read filters** narrow within the caller's org and never widen it.

Layering matches ``tests/test_plan_library_device_auth.py``:
``httpx.AsyncClient`` + ``ASGITransport`` (NOT ``TestClient``) so handlers run
in the SAME asyncio loop as the shared session, and the device JWT is stubbed
at ``deps._verify_device_jwt`` — coord's JWKS is not under test, the dependency
wiring is.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

API_PREFIX = "/api/v1/plan-library"

pytestmark = pytest.mark.asyncio

DEVICE_BEARER_WITH_TENANT = "device-jwt-carrying-a-tenant"
DEVICE_BEARER_NO_TENANT = "device-jwt-with-no-tenant-claim"
DEVICE_BEARER_BAD_TENANT = "device-jwt-with-a-malformed-tenant"

TENANT_A = UUID("11111111-1111-4111-8111-111111111111")
TENANT_B = UUID("22222222-2222-4222-8222-222222222222")


def _slug(stem: str) -> str:
    return f"{stem}-{uuid4().hex[:10]}"


def _payload(**overrides: Any) -> dict:
    body = {
        "kind": "plan",
        "slug": _slug("tenantaxis"),
        "title": "Captured by the runner scan",
        "status": "VETTED",
        "body": "# a plan the scan found on disk",
    }
    body.update(overrides)
    return body


async def _make_user(db: AsyncSession, stem: str):
    from app.models.user import User

    user = User(
        email=f"{stem}_{uuid4().hex[:8]}@example.com",
        username=f"{stem}_{uuid4().hex[:8]}",
        full_name="Plan Library Tenant Axis",
        is_active=True,
        is_verified=True,
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


async def _make_personal_org(db: AsyncSession, user):
    from app.models.organization import Organization

    org = Organization(
        name=f"Personal {uuid4().hex[:6]}",
        slug=f"personal-{uuid4().hex[:10]}",
        owner_id=user.id,
        settings={"is_personal": True},
    )
    db.add(org)
    await db.commit()
    await db.refresh(org)
    return org


def _build_app(*, db_session: AsyncSession, cognito_user=None) -> FastAPI:
    from app.api.deps import (
        current_active_user,
        current_active_user_optional,
        get_async_db,
    )
    from app.api.v1.endpoints.plan_library import router as plan_library_router

    app = FastAPI()
    app.dependency_overrides[current_active_user_optional] = lambda: cognito_user
    if cognito_user is not None:
        app.dependency_overrides[current_active_user] = lambda: cognito_user

    async def _db_override():
        yield db_session

    app.dependency_overrides[get_async_db] = _db_override
    app.include_router(plan_library_router, prefix=API_PREFIX)
    return app


@pytest_asyncio.fixture()
async def device_owner(async_db_session: AsyncSession):
    user = await _make_user(async_db_session, "tenantaxis_device")
    org = await _make_personal_org(async_db_session, user)
    return user, org


@pytest.fixture()
def stub_device_jwt(monkeypatch, device_owner):
    """Three tokens, one paired operator, three different tenant claims.

    One operator deliberately: that IS the defect's shape. Two coord tenants
    reached through one person's device resolve to one personal organization,
    so the org cannot separate them and only the claim can.
    """
    from app.api import deps

    user, _org = device_owner
    claims_by_token = {
        DEVICE_BEARER_WITH_TENANT: {
            "device_id": str(uuid4()),
            "user_id": str(user.id),
            "tenant_id": str(TENANT_A),
        },
        # No ``tenant_id`` key at all — coord's Claims.tenant_id is an Option.
        DEVICE_BEARER_NO_TENANT: {
            "device_id": str(uuid4()),
            "user_id": str(user.id),
        },
        DEVICE_BEARER_BAD_TENANT: {
            "device_id": str(uuid4()),
            "user_id": str(user.id),
            "tenant_id": "not-a-uuid",
        },
    }

    async def _fake_verify(token: str):
        claims = claims_by_token.get(token)
        if claims is None:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid or expired device token.",
            )
        return (claims, user)

    monkeypatch.setattr(deps, "_verify_device_jwt", _fake_verify)


def _device_client(db_session: AsyncSession, bearer: str):
    app = _build_app(db_session=db_session, cognito_user=None)
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
        headers={"Authorization": f"Bearer {bearer}"},
    )


@pytest_asyncio.fixture()
async def cognito_client(async_db_session: AsyncSession):
    """A browser operator — a cookie session with NO Authorization header."""
    user = await _make_user(async_db_session, "tenantaxis_cognito")
    org = await _make_personal_org(async_db_session, user)
    app = _build_app(db_session=async_db_session, cognito_user=user)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        client.qontinui_user = user  # type: ignore[attr-defined]
        client.qontinui_org = org  # type: ignore[attr-defined]
        yield client


# ===========================================================================
# 1. The regression the vet caught — the OPERATOR arm still answers.
# ===========================================================================


async def test_operator_arm_still_writes_with_no_bearer_at_all(cognito_client) -> None:
    """A browser POST carrying NO Authorization header is still a 201/200.

    The plan's draft took the tenant from ``get_authenticated_device``, whose
    ``HTTPBearer(auto_error=True)`` raises before the handler runs on exactly
    this request. This test is the difference between the two spellings and it
    would have failed on the draft's.
    """
    assert "authorization" not in {k.lower() for k in cognito_client.headers}

    resp = await cognito_client.post(API_PREFIX, json=_payload())

    assert resp.status_code in (200, 201), resp.text
    artifact = resp.json()["artifact"]
    # No device credential asserted a tenant, and the personal organization is
    # NEVER used as a stand-in for one.
    assert artifact["tenant_id"] is None
    assert artifact["tenant_source"] == "unknown"


async def test_no_caller_may_declare_a_tenant_in_the_body(cognito_client) -> None:
    """The body is not a source of tenancy, for EITHER arm.

    An unverified UUID recorded as ``declared`` would be indistinguishable
    from a cryptographically verified device-JWT claim — the vocabulary has no
    word for "asserted by a person" — and that is the exact defect
    ``tenant_source`` exists to prevent. It would also hand any operator a way
    to stamp an arbitrary row ``ambiguous`` with an arbitrary UUID.

    ``organization_id`` is refused from a body for the same reason, and this
    is the same refusal. ``extra="forbid"`` makes it a **422 rather than a
    silent drop**, so a client that tries learns that it did not work.
    """
    resp = await cognito_client.post(API_PREFIX, json=_payload(tenant_id=str(TENANT_B)))
    assert resp.status_code == 422, resp.text
    assert "tenant_id" in resp.text


# ===========================================================================
# 2-3. The device arm: a claim is DECLARED, its absence is UNKNOWN.
# ===========================================================================


async def test_device_with_a_tenant_claim_records_it_as_declared(
    async_db_session: AsyncSession, stub_device_jwt
) -> None:
    async with _device_client(async_db_session, DEVICE_BEARER_WITH_TENANT) as client:
        resp = await client.post(API_PREFIX, json=_payload())

    assert resp.status_code in (200, 201), resp.text
    artifact = resp.json()["artifact"]
    assert artifact["tenant_id"] == str(TENANT_A)
    assert artifact["tenant_source"] == "declared"


async def test_device_without_a_tenant_claim_is_unknown_not_a_401(
    async_db_session: AsyncSession, stub_device_jwt
) -> None:
    """The V-3 regression: a tenant-less device token still WRITES.

    ``GET /devices/me`` 401s on this same absence because the tenant is the
    answer it owes. Copying that posture here would break every push from a
    device whose token carries no tenant claim — a regression introduced by a
    change whose whole purpose is to RECORD what is known.
    """
    async with _device_client(async_db_session, DEVICE_BEARER_NO_TENANT) as client:
        resp = await client.post(API_PREFIX, json=_payload())

    assert resp.status_code in (200, 201), resp.text
    artifact = resp.json()["artifact"]
    assert artifact["tenant_id"] is None
    assert artifact["tenant_source"] == "unknown"


async def test_device_with_a_malformed_tenant_claim_is_a_401(
    async_db_session: AsyncSession, stub_device_jwt
) -> None:
    """Missing and MALFORMED must not collapse onto one another.

    A token carrying a non-UUID tenant is a BROKEN credential. Filing its row
    as ``unknown`` would put a real tenant's plan in the unattributed bucket,
    which is exactly what ``tenant_source`` exists to prevent.
    """
    async with _device_client(async_db_session, DEVICE_BEARER_BAD_TENANT) as client:
        resp = await client.post(API_PREFIX, json=_payload())

    assert resp.status_code == 401, resp.text
    assert "tenant_id" in resp.text


# ===========================================================================
# 5. The body is not a source of tenancy — on either arm.
# ===========================================================================


async def test_a_device_body_tenant_is_refused_not_silently_ignored(
    async_db_session: AsyncSession, stub_device_jwt
) -> None:
    """A 422 is a stronger guarantee than "the claim wins".

    Silently discarding the field would leave a misconfigured client believing
    it had set the tenant, with nothing in the response to say otherwise.
    """
    async with _device_client(async_db_session, DEVICE_BEARER_WITH_TENANT) as client:
        resp = await client.post(API_PREFIX, json=_payload(tenant_id=str(TENANT_B)))

    assert resp.status_code == 422, resp.text


# ===========================================================================
# 6. The read side.
# ===========================================================================


async def test_list_filters_on_tenant_and_on_tenant_source(
    async_db_session: AsyncSession, stub_device_jwt
) -> None:
    repo = f"tenantfilter/{uuid4().hex[:8]}"
    async with _device_client(async_db_session, DEVICE_BEARER_WITH_TENANT) as client:
        declared = await client.post(
            API_PREFIX, json=_payload(source_repo=repo, slug=_slug("declared"))
        )
        assert declared.status_code in (200, 201), declared.text

    async with _device_client(async_db_session, DEVICE_BEARER_NO_TENANT) as client:
        unknown = await client.post(
            API_PREFIX, json=_payload(source_repo=repo, slug=_slug("unknown"))
        )
        assert unknown.status_code in (200, 201), unknown.text

        by_tenant = await client.get(
            API_PREFIX, params={"repo": repo, "tenant_id": str(TENANT_A)}
        )
        by_source = await client.get(
            API_PREFIX, params={"repo": repo, "tenant_source": "unknown"}
        )
        unfiltered = await client.get(API_PREFIX, params={"repo": repo})

    assert by_tenant.status_code == 200, by_tenant.text
    assert [r["slug"] for r in by_tenant.json()["items"]] == [
        declared.json()["artifact"]["slug"]
    ]

    assert by_source.status_code == 200, by_source.text
    assert [r["slug"] for r in by_source.json()["items"]] == [
        unknown.json()["artifact"]["slug"]
    ]

    # An ABSENT tenant filter is not a filter for the NULL tenant. Collapsing
    # the two would make "no filter" indistinguishable from "filter for
    # absence" — this is the assertion that keeps them apart.
    assert unfiltered.json()["total"] == 2


@pytest.mark.parametrize(
    "replayed_filter",
    [{"tenant_id": str(TENANT_A)}, {"tenant_source": "unknown"}],
    ids=["tenant_id", "tenant_source"],
)
async def test_a_cursor_is_refused_under_a_different_tenant_filter(
    async_db_session: AsyncSession, stub_device_jwt, replayed_filter: dict[str, str]
) -> None:
    """Both tenant filters are part of the list cursor's scope.

    Left out, a cursor minted by an unfiltered walk would be accepted under a
    tenant filter (or the reverse), resuming a walk of one population inside
    another and silently skipping rows.
    """
    repo = f"tenantcursor/{uuid4().hex[:8]}"
    async with _device_client(async_db_session, DEVICE_BEARER_WITH_TENANT) as client:
        for stem in ("one", "two"):
            made = await client.post(
                API_PREFIX, json=_payload(source_repo=repo, slug=_slug(stem))
            )
            assert made.status_code in (200, 201), made.text

        walk = {"repo": repo, "limit": "1"}
        first = await client.get(API_PREFIX, params=walk)
        cursor = first.json()["next_cursor"]
        assert cursor, first.text

        same = await client.get(API_PREFIX, params={**walk, "cursor": cursor})
        replayed = await client.get(
            API_PREFIX, params={**walk, **replayed_filter, "cursor": cursor}
        )

    assert same.status_code == 200, same.text
    assert replayed.status_code == 400, replayed.text


async def test_a_second_tenant_writing_the_same_row_stamps_it_ambiguous(
    async_db_session: AsyncSession, stub_device_jwt, monkeypatch
) -> None:
    """The Phase 3 measurement — and the shape correction it rests on.

    ``uq_work_artifacts_identity`` is UNIQUE over
    ``(organization, kind, slug, source_repo)``, so two tenants' copies of one
    stem CANNOT coexist as two rows: they arrive as two writes to ONE row,
    each overwriting the last. A "group by identity, having distinct tenants"
    query — the obvious spelling, and the one the plan's draft asked for —
    can therefore never return anything, and the Phase 4 gate would have
    opened on a corpus that only LOOKED clean.

    So the collision is caught where it happens. The second tenant still wins
    the row (nothing is refused, no behaviour moves), and the row is stamped
    ``ambiguous``: the sibling store's own word for writers that do not agree.
    """
    from app.api import deps

    repo = f"contested/{uuid4().hex[:8]}"
    slug = _slug("collide")

    async with _device_client(async_db_session, DEVICE_BEARER_WITH_TENANT) as client:
        first = await client.post(
            API_PREFIX,
            json=_payload(slug=slug, source_repo=repo, body="# tenant A's plan"),
        )
    assert first.status_code in (200, 201), first.text
    assert first.json()["artifact"]["tenant_source"] == "declared"
    assert first.json()["artifact"]["tenant_id"] == str(TENANT_A)

    # The SAME operator's device, acting for a DIFFERENT coord tenant. One
    # personal organization, one identity bucket — the fusion itself.
    second_bearer = "device-jwt-for-tenant-b"
    original = deps._verify_device_jwt
    user_holder: dict = {}

    async def _verify(token: str):
        if token == second_bearer:
            claims, user = await original(DEVICE_BEARER_WITH_TENANT)
            user_holder["u"] = user
            return ({**claims, "tenant_id": str(TENANT_B)}, user)
        return await original(token)

    monkeypatch.setattr(deps, "_verify_device_jwt", _verify)

    async with _device_client(async_db_session, second_bearer) as client:
        second = await client.post(
            API_PREFIX,
            json=_payload(slug=slug, source_repo=repo, body="# tenant B's plan"),
        )

    assert second.status_code in (200, 201), second.text
    artifact = second.json()["artifact"]
    # The write is RECORDED, not arbitrated: B still wins the row, exactly as
    # B's body does. What changed is that the corpus now SAYS so.
    assert artifact["tenant_id"] == str(TENANT_B)
    assert artifact["tenant_source"] == "ambiguous"

    async with _device_client(async_db_session, DEVICE_BEARER_WITH_TENANT) as client:
        resp = await client.get(f"{API_PREFIX}/divergent")

    assert resp.status_code == 200, resp.text
    payload = resp.json()
    contested = [r for r in payload["contested_tenants"] if r["slug"] == slug]
    assert len(contested) == 1, payload["contested_tenants"]
    assert contested[0]["source_repo"] == repo
    # Never folded into the digest-divergence key — a reader who disposed of
    # this by picking a winner would be performing the data loss.
    assert all(g["slug"] != slug for g in payload["groups"])
    # The row is self-describing: its own docstring tells a reader that
    # ``tenant_source``, not ``tenant_id``, is the answer to "whose is this",
    # so the field it points at has to be on the model.
    assert contested[0]["tenant_source"] == "ambiguous"
    # The counts that stop an empty OR A CLIPPED list reading as clean. The
    # list is capped; a truncation nobody is told about would defeat the one
    # report whose whole job is "an absence is not a verdict".
    assert payload["contested_tenant_total"] >= 1
    assert payload["contested_tenant_total"] >= len(payload["contested_tenants"])

    # THE TWO POPULATIONS ARE DISJOINT, and this is the assertion that says so.
    # `tenant_unattributed_count` used to count `ambiguous` as well, which made
    # it impossible to difference against the contested count — and inflated
    # the number that is supposed to mean "not yet measured" with rows that
    # HAVE been measured. Reverting that narrowing must fail here.
    unattributed_before = payload["tenant_unattributed_count"]
    async with _device_client(async_db_session, DEVICE_BEARER_WITH_TENANT) as client:
        # One more contested row in the same organization.
        other = _slug("collide2")
        await client.post(
            API_PREFIX,
            json=_payload(slug=other, source_repo=repo, body="# A2"),
        )
    async with _device_client(async_db_session, second_bearer) as client:
        await client.post(
            API_PREFIX,
            json=_payload(slug=other, source_repo=repo, body="# B2"),
        )
        after = (await client.get(f"{API_PREFIX}/divergent")).json()

    assert after["contested_tenant_total"] == payload["contested_tenant_total"] + 1
    assert after["tenant_unattributed_count"] == unattributed_before, (
        "a newly contested row must not move the UNATTRIBUTED count — the two "
        "populations are disjoint"
    )


async def test_an_uncontested_repush_is_not_stamped_ambiguous(
    async_db_session: AsyncSession, stub_device_jwt
) -> None:
    """One tenant pushing its own row twice is not a collision.

    The flag has to be earned by DISAGREEMENT, or every ordinary re-scan
    would raise it and the measurement would be noise.
    """
    repo = f"uncontested/{uuid4().hex[:8]}"
    slug = _slug("repush")

    async with _device_client(async_db_session, DEVICE_BEARER_WITH_TENANT) as client:
        await client.post(
            API_PREFIX, json=_payload(slug=slug, source_repo=repo, body="# v1")
        )
        again = await client.post(
            API_PREFIX, json=_payload(slug=slug, source_repo=repo, body="# v2")
        )

    assert again.status_code in (200, 201), again.text
    assert again.json()["artifact"]["tenant_source"] == "declared"


async def test_an_unattributed_row_is_not_contested_by_an_attributed_one(
    async_db_session: AsyncSession, stub_device_jwt
) -> None:
    """``unknown`` -> ``declared`` is the population HEALING, not a collision.

    Every pre-existing row is ``unknown``; the first Phase 2 push stamps it.
    Reading that as a contest would flag the entire corpus the moment the
    write path shipped.
    """
    repo = f"healing/{uuid4().hex[:8]}"
    slug = _slug("heal")

    async with _device_client(async_db_session, DEVICE_BEARER_NO_TENANT) as client:
        await client.post(
            API_PREFIX, json=_payload(slug=slug, source_repo=repo, body="# v1")
        )

    async with _device_client(async_db_session, DEVICE_BEARER_WITH_TENANT) as client:
        healed = await client.post(
            API_PREFIX, json=_payload(slug=slug, source_repo=repo, body="# v2")
        )

    assert healed.status_code in (200, 201), healed.text
    artifact = healed.json()["artifact"]
    assert artifact["tenant_source"] == "declared"
    assert artifact["tenant_id"] == str(TENANT_A)


# ===========================================================================
# 7. Silence is not evidence — an unattributed write preserves what is known.
# ===========================================================================


async def test_a_metadata_only_edit_does_not_blank_a_declared_tenant(
    async_db_session: AsyncSession, stub_device_jwt
) -> None:
    """The unchanged-digest arm preserves the tenant too.

    This is the path an editor correcting a ``status`` actually takes — the
    body is byte-identical, only metadata moves — and it settles through
    ``_settle_unchanged_digest`` rather than the version-bumping arm. Both go
    through ``_assign_head_metadata``, which is why one rule covers both, and
    this is the test that says so.
    """
    repo = f"metaonly/{uuid4().hex[:8]}"
    slug = _slug("metaonly")

    async with _device_client(async_db_session, DEVICE_BEARER_WITH_TENANT) as client:
        first = await client.post(
            API_PREFIX, json=_payload(slug=slug, source_repo=repo, body="# same")
        )
        assert first.json()["artifact"]["tenant_source"] == "declared"

    async with _device_client(async_db_session, DEVICE_BEARER_NO_TENANT) as client:
        again = await client.post(
            API_PREFIX,
            json=_payload(slug=slug, source_repo=repo, body="# same", status="SHIPPED"),
        )

    assert again.status_code in (200, 201), again.text
    artifact = again.json()["artifact"]
    assert artifact["status"] == "SHIPPED", "the metadata edit must still land"
    assert artifact["tenant_id"] == str(TENANT_A)
    assert artifact["tenant_source"] == "declared"


async def test_an_unattributed_push_does_not_blank_a_declared_tenant(
    async_db_session: AsyncSession, stub_device_jwt
) -> None:
    """``tenant_source='unknown'`` means "this WRITER could not attribute one".

    It does not mean "this ROW has no tenant". Letting an unattributed re-scan
    through would downgrade every ``declared`` row it touched back to
    ``unknown`` — and since a tenant-less device token is an ordinary
    credential (coord mints the claim as an ``Option``), that is not a rare
    path. Absence of evidence is not evidence of absence.
    """
    repo = f"preserve/{uuid4().hex[:8]}"
    slug = _slug("preserve")

    async with _device_client(async_db_session, DEVICE_BEARER_WITH_TENANT) as client:
        first = await client.post(
            API_PREFIX, json=_payload(slug=slug, source_repo=repo, body="# v1")
        )
    assert first.json()["artifact"]["tenant_source"] == "declared"

    async with _device_client(async_db_session, DEVICE_BEARER_NO_TENANT) as client:
        silent = await client.post(
            API_PREFIX, json=_payload(slug=slug, source_repo=repo, body="# v2")
        )

    assert silent.status_code in (200, 201), silent.text
    artifact = silent.json()["artifact"]
    assert artifact["tenant_id"] == str(TENANT_A)
    assert artifact["tenant_source"] == "declared"


async def test_an_unattributed_push_does_not_clear_a_contested_flag(
    async_db_session: AsyncSession, stub_device_jwt, monkeypatch
) -> None:
    """The measurement must survive the next ordinary re-scan.

    A flag that any unattributed writer can erase is not a measurement — and
    the erasure would be silent, on the one record of a collision whose own
    evidence the overwrite already destroyed.
    """
    from app.api import deps

    repo = f"latch/{uuid4().hex[:8]}"
    slug = _slug("latch")

    async with _device_client(async_db_session, DEVICE_BEARER_WITH_TENANT) as client:
        await client.post(
            API_PREFIX, json=_payload(slug=slug, source_repo=repo, body="# A")
        )

    second_bearer = "device-jwt-for-tenant-b-latch"
    original = deps._verify_device_jwt

    async def _verify(token: str):
        if token == second_bearer:
            claims, user = await original(DEVICE_BEARER_WITH_TENANT)
            return ({**claims, "tenant_id": str(TENANT_B)}, user)
        return await original(token)

    monkeypatch.setattr(deps, "_verify_device_jwt", _verify)

    async with _device_client(async_db_session, second_bearer) as client:
        contested = await client.post(
            API_PREFIX, json=_payload(slug=slug, source_repo=repo, body="# B")
        )
    assert contested.json()["artifact"]["tenant_source"] == "ambiguous"

    async with _device_client(async_db_session, DEVICE_BEARER_NO_TENANT) as client:
        rescan = await client.post(
            API_PREFIX, json=_payload(slug=slug, source_repo=repo, body="# C")
        )

    assert rescan.status_code in (200, 201), rescan.text
    assert rescan.json()["artifact"]["tenant_source"] == "ambiguous"


async def test_the_holding_tenant_repushing_does_not_clear_the_flag(
    async_db_session: AsyncSession, stub_device_jwt, monkeypatch
) -> None:
    """The LATCH clause itself, and the only test that reaches it.

    The distinction matters and is easy to get wrong. After A then B, the row
    holds **B**. If A pushes again, ``held != incoming`` is true and the
    contest is re-detected by the FIRST disjunct — that path is covered by
    ``test_the_other_tenant_repushing_does_not_clear_the_flag`` below and it
    exercises the latch clause not at all.

    The latch is only reached when the tenant that currently HOLDS the row
    pushes again: ``held == incoming``, so nothing about this write disagrees
    with anything, and only ``existing.tenant_source == "ambiguous"`` keeps
    the flag up. Delete that clause and this test fails while every other one
    still passes — which is exactly why it had to be written.

    It is also the likeliest real sequence: whichever tenant wrote last is the
    one whose scanner runs next.
    """
    from app.api import deps

    repo = f"latch2/{uuid4().hex[:8]}"
    slug = _slug("latch2")

    async with _device_client(async_db_session, DEVICE_BEARER_WITH_TENANT) as client:
        await client.post(
            API_PREFIX, json=_payload(slug=slug, source_repo=repo, body="# A")
        )

    second_bearer = "device-jwt-for-tenant-b-latch2"
    original = deps._verify_device_jwt

    async def _verify(token: str):
        if token == second_bearer:
            claims, user = await original(DEVICE_BEARER_WITH_TENANT)
            return ({**claims, "tenant_id": str(TENANT_B)}, user)
        return await original(token)

    monkeypatch.setattr(deps, "_verify_device_jwt", _verify)

    async with _device_client(async_db_session, second_bearer) as client:
        contested = await client.post(
            API_PREFIX, json=_payload(slug=slug, source_repo=repo, body="# B")
        )
    assert contested.json()["artifact"]["tenant_source"] == "ambiguous"

    # The HOLDING tenant (B) pushes again: held == incoming, so only the latch
    # clause can keep this contested.
    async with _device_client(async_db_session, second_bearer) as client:
        rescan = await client.post(
            API_PREFIX, json=_payload(slug=slug, source_repo=repo, body="# B2")
        )

    assert rescan.status_code in (200, 201), rescan.text
    artifact = rescan.json()["artifact"]
    assert artifact["tenant_source"] == "ambiguous", (
        "the holding tenant re-pushing must not settle the contest — this is "
        "the latch clause, and nothing else in the suite reaches it"
    )
    assert artifact["tenant_id"] == str(TENANT_B)


async def test_the_other_tenant_repushing_does_not_clear_the_flag(
    async_db_session: AsyncSession, stub_device_jwt, monkeypatch
) -> None:
    """The sibling path: the tenant that does NOT hold the row pushes again.

    Re-detected by the ``held != incoming`` disjunct rather than by the latch.
    Worth keeping separately so a future reader can see which clause each
    sequence exercises — collapsing them is how the latch went uncovered.
    """
    from app.api import deps

    repo = f"latch3/{uuid4().hex[:8]}"
    slug = _slug("latch3")

    async with _device_client(async_db_session, DEVICE_BEARER_WITH_TENANT) as client:
        await client.post(
            API_PREFIX, json=_payload(slug=slug, source_repo=repo, body="# A")
        )

    second_bearer = "device-jwt-for-tenant-b-latch3"
    original = deps._verify_device_jwt

    async def _verify(token: str):
        if token == second_bearer:
            claims, user = await original(DEVICE_BEARER_WITH_TENANT)
            return ({**claims, "tenant_id": str(TENANT_B)}, user)
        return await original(token)

    monkeypatch.setattr(deps, "_verify_device_jwt", _verify)

    async with _device_client(async_db_session, second_bearer) as client:
        await client.post(
            API_PREFIX, json=_payload(slug=slug, source_repo=repo, body="# B")
        )

    async with _device_client(async_db_session, DEVICE_BEARER_WITH_TENANT) as client:
        rescan = await client.post(
            API_PREFIX, json=_payload(slug=slug, source_repo=repo, body="# A2")
        )

    assert rescan.status_code in (200, 201), rescan.text
    artifact = rescan.json()["artifact"]
    assert artifact["tenant_source"] == "ambiguous"
    # The last writer still wins the row, exactly as its body does — what is
    # refused is the claim that the contest is over.
    assert artifact["tenant_id"] == str(TENANT_A)


async def test_the_detail_route_reports_the_stored_tenant(
    async_db_session: AsyncSession, stub_device_jwt
) -> None:
    """``GET /plan-library/{id}`` is assembled FIELD BY FIELD, not by
    ``model_validate(row)`` — so it is the one response that can silently omit
    a column and still typecheck, and it did: every artifact came back
    ``tenant_source: "unknown"`` whatever the row held. Nothing else in the
    suite reads this route's tenant fields.
    """
    async with _device_client(async_db_session, DEVICE_BEARER_WITH_TENANT) as client:
        created = await client.post(API_PREFIX, json=_payload())
        assert created.status_code in (200, 201), created.text
        artifact_id = created.json()["artifact"]["id"]

        detail = await client.get(f"{API_PREFIX}/{artifact_id}")

    assert detail.status_code == 200, detail.text
    body = detail.json()
    assert body["tenant_id"] == str(TENANT_A)
    assert body["tenant_source"] == "declared"


# ---------------------------------------------------------------------------
# The unchanged-body arm. Most rows gain their tenant here: the first re-push
# after the axis lands carries the bytes the corpus already holds.
# ---------------------------------------------------------------------------


async def _upsert(db: AsyncSession, *, org_id: UUID, slug: str, body: str, **tenancy):
    from app.crud import work_artifact as crud

    return await crud.upsert_artifact(
        db,
        org_id=org_id,
        user_id=None,
        kind="plan",
        slug=slug,
        title="t",
        status="VETTED",
        body=body,
        source_path=None,
        source_repo="race/plans",
        work_unit_slug=slug,
        repos=[],
        authored_at=None,
        captured_by="runner_scan",
        change_description=None,
        kind_is_heuristic=True,
        **tenancy,
    )


async def test_attributing_an_unchanged_row_does_not_report_it_as_edited(
    async_db_session: AsyncSession,
) -> None:
    """Healing ``unknown`` -> ``declared`` is stored, but is not an edit.

    Otherwise the first re-push after a deploy stamps the whole corpus with
    today's ``updated_at``.
    """
    from sqlalchemy import select

    from app.models.work_artifact import WorkArtifact

    org, slug = uuid4(), _slug("heal")
    row, _, _ = await _upsert(async_db_session, org_id=org, slug=slug, body="# same")
    before = row.updated_at

    healed, created, changed = await _upsert(
        async_db_session,
        org_id=org,
        slug=slug,
        body="# same",
        tenant_id=TENANT_A,
        tenant_source="declared",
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
    assert tuple(stored) == (TENANT_A, "declared", before, 1)


async def test_attributing_an_unchanged_row_keeps_the_citations_it_omits(
    async_db_session: AsyncSession,
) -> None:
    """A same-body push that only adds a tenant keeps ``intent_refs``.

    This write takes the row lock and re-reads the row before it settles the
    tenant, so it is a separate path from an ordinary unchanged re-post.
    """
    refs = ["success_metric/fleet-throughput"]
    org, slug = uuid4(), _slug("heal-cited")
    await _upsert(
        async_db_session, org_id=org, slug=slug, body="# same", intent_refs=refs
    )

    healed, created, changed = await _upsert(
        async_db_session,
        org_id=org,
        slug=slug,
        body="# same",
        tenant_id=TENANT_A,
        tenant_source="declared",
    )

    assert (created, changed) == (False, False)
    await async_db_session.refresh(healed)
    assert (healed.tenant_id, healed.tenant_source) == (TENANT_A, "declared")
    assert healed.intent_refs == refs


async def test_two_tenants_with_byte_identical_copies_are_contested(
    async_db_session: AsyncSession,
) -> None:
    """The flag records a shared IDENTITY, not that bytes were overwritten:
    one row cannot belong to both tenants once identity is re-keyed."""
    org, slug = uuid4(), _slug("twins")
    await _upsert(
        async_db_session,
        org_id=org,
        slug=slug,
        body="# same",
        tenant_id=TENANT_A,
        tenant_source="declared",
    )
    row, _, changed = await _upsert(
        async_db_session,
        org_id=org,
        slug=slug,
        body="# same",
        tenant_id=TENANT_B,
        tenant_source="declared",
    )
    assert (row.tenant_id, row.tenant_source) == (TENANT_B, "ambiguous")
    assert changed is False


@pytest.mark.parametrize("winner_body", ["# v1", "# v2"])
async def test_a_stale_read_cannot_hide_a_contest(test_engine, winner_body) -> None:
    """Tenant A read the row while it was ``unknown``; tenant B then committed.

    A's session still holds the stale row, so settling from it without a
    locked re-read stamps ``declared`` A - over B's claim, and in the ``v2``
    case onto B's body. Real sessions, real commits: one session would
    serialize the two writers by itself.
    """
    from sqlalchemy import delete, select
    from sqlalchemy.ext.asyncio import async_sessionmaker

    from app.models.work_artifact import WorkArtifact

    maker = async_sessionmaker(test_engine, expire_on_commit=False)
    org, slug = uuid4(), _slug("race")
    try:
        async with maker() as seed:
            await _upsert(seed, org_id=org, slug=slug, body="# v1")

        async with maker() as session_a, maker() as session_b:
            # Held in A's identity map, so A's own lookup returns THIS state.
            stale = (
                await session_a.execute(
                    select(WorkArtifact).where(WorkArtifact.organization_id == org)
                )
            ).scalar_one()
            assert stale.tenant_source == "unknown"

            await _upsert(
                session_b,
                org_id=org,
                slug=slug,
                body=winner_body,
                tenant_id=TENANT_B,
                tenant_source="declared",
            )
            row, _, _ = await _upsert(
                session_a,
                org_id=org,
                slug=slug,
                body="# v1",
                tenant_id=TENANT_A,
                tenant_source="declared",
            )

        assert (row.tenant_id, row.tenant_source) == (TENANT_A, "ambiguous")
        # The row A now names carries A's body, not B's.
        assert row.body == "# v1"
        assert row.current_version == (1 if winner_body == "# v1" else 3)
    finally:
        async with maker() as cleanup:
            await cleanup.execute(
                delete(WorkArtifact).where(WorkArtifact.organization_id == org)
            )
            await cleanup.commit()


async def test_a_stale_derived_read_cannot_clear_a_contest(test_engine) -> None:
    """Same tenant, better source: still a tenancy write, so still locked."""
    from sqlalchemy import delete, select
    from sqlalchemy.ext.asyncio import async_sessionmaker

    from app.models.work_artifact import WorkArtifact

    maker = async_sessionmaker(test_engine, expire_on_commit=False)
    org, slug = uuid4(), _slug("derived")
    write = {"org_id": org, "slug": slug, "body": "# same"}
    try:
        async with maker() as seed:
            await _upsert(
                seed, **write, tenant_id=TENANT_A, tenant_source="derived_repo"
            )
        async with maker() as session_a, maker() as session_b:
            stale = (
                await session_a.execute(
                    select(WorkArtifact).where(WorkArtifact.organization_id == org)
                )
            ).scalar_one()
            assert stale.tenant_source == "derived_repo"
            await _upsert(
                session_b, **write, tenant_id=TENANT_B, tenant_source="declared"
            )
            row, _, _ = await _upsert(
                session_a, **write, tenant_id=TENANT_A, tenant_source="declared"
            )
        assert (row.tenant_id, row.tenant_source) == (TENANT_A, "ambiguous")
    finally:
        async with maker() as cleanup:
            await cleanup.execute(
                delete(WorkArtifact).where(WorkArtifact.organization_id == org)
            )
            await cleanup.commit()


async def test_the_archive_manifest_names_the_stored_tenant(
    async_db_session: AsyncSession, stub_device_jwt
) -> None:
    import io
    import json
    import zipfile

    slug = _slug("manifest")
    async with _device_client(async_db_session, DEVICE_BEARER_WITH_TENANT) as client:
        await client.post(API_PREFIX, json=_payload(slug=slug))
        resp = await client.get(f"{API_PREFIX}/export", params={"slug": slug})
    assert resp.status_code == 200, resp.text
    manifest = json.loads(
        zipfile.ZipFile(io.BytesIO(resp.content)).read("manifest.json")
    )
    assert [(a["tenant_id"], a["tenant_source"]) for a in manifest["artifacts"]] == [
        (str(TENANT_A), "declared")
    ]


async def test_a_mistyped_tenant_source_is_refused_not_an_empty_page(
    async_db_session: AsyncSession, stub_device_jwt
) -> None:
    async with _device_client(async_db_session, DEVICE_BEARER_WITH_TENANT) as client:
        resp = await client.get(API_PREFIX, params={"tenant_source": "ambigious"})
    assert resp.status_code == 422, resp.text


async def test_the_filter_vocabulary_matches_the_check() -> None:
    """The ``Literal`` and the CHECK are two spellings of one vocabulary."""
    from typing import get_args

    from app.models.session_artifact import SESSION_TENANT_SOURCES
    from app.schemas.plan_library import ArtifactTenantSource

    assert set(get_args(ArtifactTenantSource)) == set(SESSION_TENANT_SOURCES)
