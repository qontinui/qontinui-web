"""Who may write a build record: a person, or a paired device acting for one.

Plan ``2026-12-08-an-agent-cannot-publish-a-tenants-build-record`` Phase 1.
The four tenant-admin writes (define, publish, unpublish, reconcile) run here on
the REAL app through the REAL gate and the REAL coord proxies; only what lives
outside this process is faked: coord's JWKS verdict, coord's HTTP doors, and
GitHub's visibility answer.

The fake coord behaves like coord where it matters: it takes a DEVICE's tenant
from the token, never from a header, and a person's from the project they
selected. So a gate that let a token for one tenant act in another would really
compose from the wrong tenant's products here, and really take a page down.
"""

from __future__ import annotations

import copy
from collections.abc import Iterator
from dataclasses import dataclass, field
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints import build_records
from app.core.config import settings
from app.models.build_record import BuildRecordPublicSlug, BuildRecordSnapshot
from app.overview.permissions import OverviewPrincipal
from tests.test_build_records import _document, _now_rfc3339
from tests.test_overview_agent_publishing import _patch_httpx, _user

pytestmark = pytest.mark.asyncio

TENANT = UUID("aaaaaaaa-0000-4000-8000-0000000000c1")
OTHER = UUID("bbbbbbbb-0000-4000-8000-0000000000c2")
UNBOUND = UUID("cccccccc-0000-4000-8000-0000000000c3")
DEVICE = UUID("dddddddd-0000-4000-8000-0000000000c4")
TOKEN = "device-token-under-test"
PERSON_TOKEN = "cognito-token-of-a-person"
HEADER = "X-Qontinui-Active-Tenant"
REPO = "qontinui/qontinui-design-tokens"

MEMBERSHIPS = "/coord/devices/me/memberships"
ME = "/admin/coord/me"


def _slug(tenant: UUID) -> str:
    return f"record-{str(tenant)[:4]}"


#: Every admin write, as ``(method, path with {slug}, body)``.
WRITES: dict[str, tuple[str, str, Any]] = {
    "put": (
        "PUT",
        "/api/v1/build-records/products/{slug}",
        {"title": "t", "repos": [REPO], "is_public": False},
    ),
    "publish": ("POST", "/api/v1/build-records/{slug}/publish", None),
    "unpublish": ("DELETE", "/api/v1/build-records/{slug}/publish", None),
    "reconcile": ("POST", "/api/v1/build-records/reconcile", None),
}
every_write = pytest.mark.parametrize("write", list(WRITES))


@dataclass
class FakeCoord:
    """coord's identity doors and build-record doors, on a mock transport."""

    #: device bearer -> the tenant it acts in here. For a claimless token that
    #: is another tenant than the one named, the worst case for the gate (coord
    #: itself refuses a claimless token of a device bound to several tenants).
    token_tenant: dict[str, UUID] = field(default_factory=dict)
    products: dict[UUID, list[dict[str, Any]]] = field(default_factory=dict)
    #: The membership door's answer: entries, a ready response, or an error.
    memberships: Any = field(default_factory=list)
    device_id: str = str(DEVICE)
    user_id: str = ""
    #: The person's roles in their home tenant (``TENANT``), and elsewhere.
    person_roles: tuple[str, ...] = ("admin",)
    person_elsewhere: dict[UUID, tuple[str, ...]] = field(default_factory=dict)
    #: Overrides the product PUT's answer.
    put_answer: httpx.Response | None = None
    requests: list[httpx.Request] = field(default_factory=list)

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path = request.url.path
        bearer = request.headers.get("Authorization", "").removeprefix("Bearer ")
        if path == MEMBERSHIPS:
            if isinstance(self.memberships, type):
                raise self.memberships("coord did not answer", request=request)
            if isinstance(self.memberships, httpx.Response):
                return self.memberships
            return httpx.Response(
                200,
                json={
                    "device_id": self.device_id,
                    "user_id": self.user_id,
                    "memberships": [
                        {"tenant_id": str(t), "slug": "s", "roles": list(roles)}
                        for t, roles in self.memberships
                    ],
                },
            )
        if path == ME:
            assert bearer != TOKEN, "a device bearer reached coord's operator door"
            tenants = {TENANT: self.person_roles, **self.person_elsewhere}
            every_role = [role for roles in tenants.values() for role in roles]
            return httpx.Response(
                200,
                json={
                    "operator_id": str(uuid4()),
                    "home_tenant_id": str(TENANT),
                    "email": "person@example.com",
                    "roles": every_role,
                    "tenants": [
                        {"tenant_id": str(t), "slug": _slug(t), "roles": list(roles)}
                        for t, roles in tenants.items()
                    ],
                    "is_admin": "admin" in every_role,
                },
            )
        tenant = self.token_tenant.get(bearer)
        if bearer == PERSON_TOKEN:
            selected = UUID(request.headers[HEADER])
            tenant = selected if selected in self.person_elsewhere else TENANT
        if tenant is None:
            return httpx.Response(401, json={"error": "unknown_bearer"})
        if path == "/coord/build-record-products":
            return httpx.Response(200, json={"products": self.products.get(tenant, [])})
        slug = path.rsplit("/", 1)[1]
        if request.method == "PUT":
            if self.put_answer is not None:
                return self.put_answer
            return httpx.Response(
                200, json={"slug": slug, "tenant_id": str(tenant), "repos": [REPO]}
            )
        for product in self.products.get(tenant, []):
            if product["slug"] == slug:
                doc = _document(slug)
                doc["generated_at"] = _now_rfc3339()
                doc["product"]["repos"] = [REPO]
                return httpx.Response(200, json=doc)
        return httpx.Response(404, json={"error": "build_record_product_not_found"})

    @property
    def build_record_requests(self) -> list[httpx.Request]:
        return [r for r in self.requests if r.url.path.startswith("/coord/build-rec")]


@dataclass
class World:
    app: FastAPI
    db: AsyncSession
    coord: FakeCoord
    owner: Any
    #: The verified claims of ``TOKEN``; a test edits them.
    claims: dict[str, Any]

    def bind(self, *entries: tuple[UUID, str], claim: Any = TENANT) -> None:
        """The device is bound to ``entries`` and holds a token for ``claim``."""
        self.coord.memberships = [(t, (role,)) for t, role in entries]
        self.claims["tenant_id"] = str(claim) if isinstance(claim, UUID) else claim
        self.coord.token_tenant[TOKEN] = claim if isinstance(claim, UUID) else OTHER

    async def call(
        self,
        write: str,
        *,
        tenant: UUID = TENANT,
        header: str | None = "",
        bearer: str | None = TOKEN,
        cookie: str | None = None,
        body: Any = None,
    ) -> httpx.Response:
        """``header`` overrides the named tenant; ``None`` sends none."""
        method, path, default_body = WRITES[write]
        headers: dict[str, str] = {}
        if bearer is not None:
            headers["Authorization"] = f"Bearer {bearer}"
        if cookie is not None:
            headers["Cookie"] = f"access_token={cookie}"
        if header is not None:
            headers[HEADER] = header or str(tenant)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=self.app), base_url="http://test"
        ) as client:
            return await client.request(
                method,
                path.format(slug=_slug(tenant)),
                json=body if body is not None else default_body,
                headers=headers,
            )

    async def state(self) -> dict[str, tuple[bool, int]]:
        """Per public slug: is it live, and how many snapshots it has."""
        owners = (
            await self.db.execute(
                select(
                    BuildRecordPublicSlug.public_slug,
                    BuildRecordPublicSlug.unpublished_at,
                )
            )
        ).all()
        versions = (
            (await self.db.execute(select(BuildRecordSnapshot.public_slug)))
            .scalars()
            .all()
        )
        return {slug: (at is None, versions.count(slug)) for slug, at in owners}


@pytest_asyncio.fixture()
async def world(async_db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> Any:
    """One live public page in each tenant, and coord listing each as public."""
    from app.api import deps
    from app.api.deps import get_async_db
    from app.api.v1.endpoints import operations
    from app.auth.config import current_active_user, current_active_user_optional
    from app.main import app
    from app.services import coord_device_memberships, coord_identity
    from app.services.github_repo_visibility import Visibility, VisibilityAnswer

    monkeypatch.setattr(settings, "COORD_URL", "http://coord.test")
    owner = await _user(async_db_session, "buildrecordowner")
    coord = FakeCoord(user_id=str(owner.id))
    for module in (coord_device_memberships, coord_identity, operations):
        _patch_httpx(monkeypatch, module, coord)

    claims: dict[str, Any] = {
        "sub_type": "device",
        "mint_provenance": "paired",
        "device_id": str(DEVICE),
        "user_id": str(owner.id),
    }
    # Kept for the tests that need coord's real verifier back.
    monkeypatch.setattr(
        deps, "_real_verify_device_jwt", deps._verify_device_jwt, raising=False
    )

    async def verify(token: str) -> tuple[dict[str, Any], Any]:
        assert token == TOKEN
        return copy.deepcopy(claims), owner

    monkeypatch.setattr(deps, "_verify_device_jwt", verify)

    async def public(_repo: str, **_: Any) -> Any:
        return VisibilityAnswer(Visibility.PUBLIC, None)

    monkeypatch.setattr(build_records, "check_repo", public)

    for tenant in (TENANT, OTHER, UNBOUND):
        slug = _slug(tenant)
        coord.products[tenant] = [
            {
                "slug": slug,
                "is_public": True,
                "tenant_id": str(tenant),
                "repos": [REPO],
            }
        ]
        doc = _document(slug)
        doc["product"]["repos"] = [REPO]
        async_db_session.add(BuildRecordPublicSlug(public_slug=slug, tenant_id=tenant))
        await async_db_session.flush()
        async_db_session.add(
            BuildRecordSnapshot(
                tenant_id=tenant,
                public_slug=slug,
                version=1,
                document=doc,
                content_sha256=build_records.canonical_sha256(doc),
                generated_at=build_records.datetime(
                    2026, 10, 9, 12, tzinfo=build_records.UTC
                ),
                allowlist_version=build_records.ALLOWLIST_VERSION,
            )
        )
    await async_db_session.commit()

    async def db_override() -> Any:
        yield async_db_session

    app.dependency_overrides[get_async_db] = db_override
    built = World(app, async_db_session, coord, owner, claims)
    built.bind((TENANT, "admin"))
    yield built
    for dependency in (get_async_db, current_active_user, current_active_user_optional):
        app.dependency_overrides.pop(dependency, None)


@pytest.fixture()
def person(world: World) -> Iterator[Any]:
    """A signed-in web user: the session, not the coord gate."""
    from app.auth.config import current_active_user, current_active_user_optional

    user = SimpleNamespace(id=uuid4(), email="person@example.com", is_superuser=False)
    world.app.dependency_overrides[current_active_user] = lambda: user
    world.app.dependency_overrides[current_active_user_optional] = lambda: user
    yield user


async def _refused(
    world: World, write: str, status: int, code: str, **call: Any
) -> httpx.Response:
    """The write answers ``status``/``code``, coord is asked for no build
    record, and every page and snapshot is exactly as it was."""
    before = await world.state()
    response = await world.call(write, **call)
    assert (response.status_code, response.json().get("error")) == (status, code), (
        response.text
    )
    assert world.coord.build_record_requests == []
    assert await world.state() == before
    return response


# ===========================================================================
# A device that may
# ===========================================================================


class TestAdmittedDevice:
    async def test_publishes_the_next_version_with_its_own_token(
        self, world: World
    ) -> None:
        r = await world.call("publish")
        assert r.status_code == 201, r.text
        assert r.json()["version"] == 2
        stored = (
            await world.db.execute(
                select(BuildRecordSnapshot).where(
                    BuildRecordSnapshot.public_slug == _slug(TENANT),
                    BuildRecordSnapshot.version == 2,
                )
            )
        ).scalar_one()
        assert stored.tenant_id == TENANT
        assert r.json()["content_sha256"] == build_records.canonical_sha256(
            stored.document
        )

        # Listing, document, listing again — each on the device's own bearer.
        assert [(q.method, q.url.path) for q in world.coord.build_record_requests] == [
            ("GET", "/coord/build-record-products"),
            ("GET", f"/coord/build-records/{_slug(TENANT)}"),
            ("GET", "/coord/build-record-products"),
        ]

    async def test_what_a_device_publishes_is_what_anybody_reads(
        self, world: World
    ) -> None:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=world.app), base_url="http://test"
        ) as client:
            published = await client.post(
                "/api/v1/build-records/record-aaaa/publish",
                headers={"Authorization": f"Bearer {TOKEN}", HEADER: str(TENANT)},
            )
            assert published.status_code == 201, published.text
            read = await client.get("/api/v1/public/build-records/record-aaaa")
        assert read.status_code == 200, read.text
        for key in ("version", "content_sha256"):
            assert read.json()[key] == published.json()[key]

    @every_write
    async def test_every_write_reaches_only_the_closed_doors(
        self, world: World, write: str
    ) -> None:
        r = await world.call(write)
        assert r.status_code in (200, 201), r.text
        assert [q.url.path for q in world.coord.requests].count(MEMBERSHIPS) == 1
        for q in world.coord.requests:
            assert q.headers["Authorization"] == f"Bearer {TOKEN}"
            assert q.url.path == MEMBERSHIPS or q in world.coord.build_record_requests

    async def test_unpublish_then_reactivate(self, world: World) -> None:
        assert (await world.call("unpublish")).status_code == 200
        assert (await world.state())[_slug(TENANT)] == (False, 1)
        assert world.coord.build_record_requests == []
        r = await world.call("publish", body={"reactivate": True})
        assert r.status_code == 201, r.text
        assert (await world.state())[_slug(TENANT)] == (True, 2)

    async def test_reconcile_retracts_only_what_its_own_tenant_dropped(
        self, world: World
    ) -> None:
        r = await world.call("reconcile")
        assert r.json() == {"retracted": []}
        world.coord.products[TENANT] = []
        r = await world.call("reconcile")
        assert r.json() == {"retracted": [_slug(TENANT)]}
        assert (await world.state())[_slug(OTHER)] == (True, 1)

    async def test_admin_of_one_tenant_uses_that_tenants_token_among_several(
        self, world: World
    ) -> None:
        world.bind((OTHER, "operator"), (TENANT, "admin"))
        assert (await world.call("publish")).status_code == 201

    @pytest.mark.parametrize("cookie", [None, "a-dead-session"])
    async def test_a_dead_cookie_never_replaces_the_verified_token(
        self, world: World, cookie: str | None
    ) -> None:
        r = await world.call("publish", cookie=cookie)
        assert r.status_code == 201, r.text
        sent = {q.headers["Authorization"] for q in world.coord.requests}
        assert sent == {f"Bearer {TOKEN}"}


class TestProductPut:
    PRODUCT = {"title": "t", "repos": [REPO], "is_public": True}

    async def test_defines_a_product(self, world: World) -> None:
        r = await world.call("put", body=self.PRODUCT)
        assert r.status_code == 200, r.text
        assert r.headers["X-Build-Record-Retracted"] == "false"
        (sent,) = world.coord.build_record_requests
        assert sent.method == "PUT"
        assert (await world.state())[_slug(TENANT)] == (True, 1)

    @pytest.mark.parametrize("is_public", [True, False])
    async def test_coords_refusal_passes_through_with_a_true_header(
        self, world: World, is_public: bool
    ) -> None:
        world.coord.put_answer = httpx.Response(
            403, json={"error": "tool_not_available_to_principal"}
        )
        r = await world.call("put", body={**self.PRODUCT, "is_public": is_public})
        assert r.status_code == 403
        assert r.json()["error"] == "tool_not_available_to_principal"
        # Making it private retracted the page before coord was asked.
        live = (await world.state())[_slug(TENANT)][0]
        assert live is is_public
        assert r.headers["X-Build-Record-Retracted"] == str(not live).lower()

    async def test_a_refused_narrowing_has_retracted_and_says_so(
        self, world: World
    ) -> None:
        """Retract first, whatever coord answers: the live snapshot names a repo
        the new list leaves out, so the page is down although coord kept the
        old definition, and the caller can bring it back."""
        world.coord.put_answer = httpx.Response(403, json={"error": "owner_unproven"})
        r = await world.call("put", body={**self.PRODUCT, "repos": ["other/typo"]})
        assert (r.status_code, r.json()["error"]) == (403, "owner_unproven")
        assert r.headers["X-Build-Record-Retracted"] == "true"
        assert (await world.state())[_slug(TENANT)] == (False, 1)
        assert (await world.state())[_slug(OTHER)] == (True, 1)
        r = await world.call("publish", body={"reactivate": True})
        assert r.status_code == 201, r.text

    @pytest.mark.parametrize(
        "row", [{"tenant_id": str(OTHER)}, {"slug": "no-tenant"}, ["not", "a", "row"]]
    )
    async def test_a_row_stored_under_another_tenant_is_not_a_success(
        self, world: World, row: Any, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        log = _Log()
        monkeypatch.setattr(build_records, "logger", log)
        world.coord.put_answer = httpx.Response(200, json=row)
        r = await world.call("put", body=self.PRODUCT)
        assert r.status_code == 409, r.text
        assert r.json()["error"] == "build_record_tenant_mismatch"
        assert r.json()["stored"] is True
        assert r.headers["X-Build-Record-Retracted"] == "false"
        events = dict(log.events)
        named = row.get("tenant_id") if isinstance(row, dict) else None
        unconfirmed = events["build_record_product_tenant_unconfirmed"]
        assert unconfirmed["stored_tenant_id"] == named
        failed = events["build_record_product_put_failed"]
        assert (failed["status_code"], failed["retracted"]) == (409, False)
        for event in (unconfirmed, failed):
            assert (event["tenant_id"], event["device_id"]) == (
                str(TENANT),
                str(DEVICE),
            )


# ===========================================================================
# Devices that may not — every refusal, on every write
# ===========================================================================


@every_write
class TestRefusedDevice:
    async def test_user_is_not_admin_in_the_named_tenant(
        self, world: World, write: str
    ) -> None:
        # Admin of TENANT, but the token is for, and the call names, OTHER.
        world.bind((TENANT, "admin"), (OTHER, "operator"), claim=OTHER)
        await _refused(world, write, 403, "not_coord_tenant_admin", tenant=OTHER)

    async def test_a_superuser_gets_no_bypass(self, world: World, write: str) -> None:
        world.owner.is_superuser = True
        world.bind((TENANT, "operator"))
        await _refused(world, write, 403, "not_coord_tenant_admin")

    async def test_the_named_tenant_is_not_one_of_its_memberships(
        self, world: World, write: str
    ) -> None:
        # The token IS for that tenant, so only the membership check refuses.
        world.bind((TENANT, "admin"), claim=UNBOUND)
        await _refused(world, write, 403, "tenant_not_bound", tenant=UNBOUND)

    @pytest.mark.parametrize("named", [None, "   ", "not-a-uuid", "s"])
    async def test_no_usable_tenant_is_named(
        self, world: World, write: str, named: str | None
    ) -> None:
        await _refused(world, write, 403, "tenant_not_bound", header=named)

    @pytest.mark.parametrize("claim", [OTHER, None, "", "not-a-uuid", 7, [str(TENANT)]])
    async def test_the_token_was_not_minted_for_the_named_tenant(
        self, world: World, write: str, claim: Any
    ) -> None:
        # Admin of both and bound to both: only the claim is wrong.
        world.bind((TENANT, "admin"), (OTHER, "admin"), claim=claim)
        await _refused(world, write, 403, "device_token_tenant_mismatch")

    async def test_the_token_carries_no_tenant_claim_at_all(
        self, world: World, write: str
    ) -> None:
        world.bind((TENANT, "admin"), (OTHER, "admin"), claim=None)
        del world.claims["tenant_id"]
        await _refused(world, write, 403, "device_token_tenant_mismatch")

    @pytest.mark.parametrize("sub_type", ["agent", "service", None])
    async def test_the_token_is_not_a_device_token(
        self, world: World, write: str, sub_type: str | None
    ) -> None:
        world.claims["sub_type"] = sub_type
        await _refused(world, write, 403, "not_a_device_principal")
        assert world.coord.requests == []

    @pytest.mark.parametrize("provenance", ["bootstrap", None])
    async def test_the_token_is_not_from_a_pairing(
        self, world: World, write: str, provenance: str | None
    ) -> None:
        world.claims["mint_provenance"] = provenance
        await _refused(world, write, 403, "device_token_provenance_refused")
        assert world.coord.requests == []

    @pytest.mark.parametrize("sub_type", ["device", "agent"])
    async def test_a_token_that_acts_for_nobody_is_401(
        self,
        world: World,
        write: str,
        sub_type: str,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        """coord's real verifier: the signature is good, ``user_id`` is not
        there, and that is what refuses it."""
        from app.api import deps
        from app.services import coord_jwks

        async def signature_ok(_token: str) -> dict[str, Any]:
            return {k: v for k, v in world.claims.items() if k != "user_id"} | {
                "sub_type": sub_type
            }

        monkeypatch.setattr(coord_jwks.coord_jwks_client, "verify_token", signature_ok)
        monkeypatch.setattr(deps, "_verify_device_jwt", deps._real_verify_device_jwt)
        before = await world.state()
        r = await world.call(write)
        assert r.status_code == 401, r.text
        assert "user_id" in r.text
        assert world.coord.requests == []
        assert await world.state() == before

    @pytest.mark.parametrize(
        ("answer", "status", "code"),
        [
            (httpx.Response(503, json={}), 503, "bindings_unavailable"),
            (httpx.Response(500, json={}), 502, "coord_memberships_unavailable"),
            (httpx.Response(404, json={}), 502, "coord_memberships_unavailable"),
            (httpx.Response(200, text="<html>"), 502, "coord_memberships_malformed"),
            (httpx.Response(200, json={}), 502, "coord_memberships_malformed"),
            (
                httpx.Response(
                    200,
                    json={
                        "memberships": [{"tenant_id": str(TENANT), "roles": "admin"}]
                    },
                ),
                502,
                "coord_memberships_malformed",
            ),
            (httpx.Response(401, json={}), 401, "device_token_rejected"),
            (
                httpx.Response(403, json={"error": "device_credential_revoked"}),
                403,
                "device_credential_revoked",
            ),
            (
                httpx.Response(403, json={"error": "no_linked_operator"}),
                403,
                "no_linked_operator",
            ),
            (httpx.RemoteProtocolError, 502, "coord_memberships_unavailable"),
        ],
    )
    async def test_the_membership_lookup_did_not_answer(
        self, world: World, write: str, answer: Any, status: int, code: str
    ) -> None:
        world.coord.memberships = answer
        await _refused(world, write, status, code)

    @pytest.mark.parametrize(
        ("error", "status"), [(httpx.ConnectError, 502), (httpx.ReadTimeout, 504)]
    )
    async def test_coord_is_unreachable_or_too_slow(
        self, world: World, write: str, error: Any, status: int
    ) -> None:
        world.coord.memberships = error
        before = await world.state()
        r = await world.call(write)
        assert r.status_code == status, r.text
        assert world.coord.build_record_requests == []
        assert await world.state() == before

    @pytest.mark.parametrize("name", ["device_id", "user_id"])
    async def test_coord_answered_for_somebody_else(
        self, world: World, write: str, name: str
    ) -> None:
        setattr(world.coord, name, str(uuid4()))
        await _refused(world, write, 502, "coord_memberships_malformed")


# ===========================================================================
# The person's path, through the real gate
# ===========================================================================


@every_write
class TestPerson:
    async def test_a_tenant_admin_is_admitted_on_their_own_bearer(
        self, world: World, person: Any, write: str
    ) -> None:
        r = await world.call(write, bearer=PERSON_TOKEN)
        assert r.status_code in (200, 201), r.text
        assert {q.headers["Authorization"] for q in world.coord.requests} == {
            f"Bearer {PERSON_TOKEN}"
        }
        assert MEMBERSHIPS not in [q.url.path for q in world.coord.requests]

    async def test_a_member_who_is_not_admin_is_refused(
        self, world: World, person: Any, write: str
    ) -> None:
        world.coord.person_roles = ("operator",)
        before = await world.state()
        r = await world.call(write, bearer=PERSON_TOKEN)
        assert r.status_code == 403
        assert "not_coord_tenant_admin" in r.text
        assert world.coord.build_record_requests == []
        assert await world.state() == before

    async def test_a_superuser_who_is_not_admin_is_admitted(
        self, world: World, person: Any, write: str
    ) -> None:
        person.is_superuser = True
        world.coord.person_roles = ("operator",)
        r = await world.call(write, bearer=PERSON_TOKEN)
        assert r.status_code in (200, 201), r.text

    async def test_the_write_lands_in_the_project_they_selected(
        self, world: World, person: Any, write: str
    ) -> None:
        """Home stays ``TENANT`` in this coord's answer, so only the gate's own
        resolution of the selection can name ``OTHER``."""
        world.coord.person_roles = ("operator",)
        world.coord.person_elsewhere = {OTHER: ("admin",)}
        world.coord.products[OTHER] = []
        r = await world.call(write, tenant=OTHER, bearer=PERSON_TOKEN)
        # OTHER's page is the one that goes: its product is gone from coord.
        assert r.status_code == (404 if write == "publish" else 200), r.text
        assert await world.state() == {
            _slug(TENANT): (True, 1),
            _slug(OTHER): (False, 1),
            _slug(UNBOUND): (True, 1),
        }

    async def test_admin_at_home_is_not_admin_in_the_selected_project(
        self, world: World, person: Any, write: str
    ) -> None:
        world.coord.person_elsewhere = {OTHER: ("operator",)}
        before = await world.state()
        r = await world.call(write, tenant=OTHER, bearer=PERSON_TOKEN)
        assert r.status_code == 403
        assert "not_coord_tenant_admin" in r.text
        assert world.coord.build_record_requests == []
        assert await world.state() == before

    async def test_nobody_is_401(self, world: World, write: str) -> None:
        before = await world.state()
        r = await world.call(write, bearer=None)
        assert r.status_code == 401
        assert world.coord.requests == []
        assert await world.state() == before

    async def test_a_session_beside_a_device_token_wins(
        self, world: World, person: Any, write: str
    ) -> None:
        r = await world.call(write, bearer=TOKEN, cookie=PERSON_TOKEN)
        assert r.status_code in (200, 201), r.text
        assert {q.headers["Authorization"] for q in world.coord.requests} == {
            f"Bearer {PERSON_TOKEN}"
        }


async def test_a_person_still_gets_a_put_row_that_names_no_tenant(
    world: World, person: Any
) -> None:
    """The row check is the device arm's; the operator path is unchanged."""
    world.coord.put_answer = httpx.Response(200, json={"slug": _slug(TENANT)})
    r = await world.call("put", bearer=PERSON_TOKEN)
    assert r.status_code == 200, r.text


# ===========================================================================
# Attribution, and the closed list
# ===========================================================================


class _Log:
    def __init__(self) -> None:
        self.events: list[tuple[str, dict[str, Any]]] = []

    def _record(self, event: str, **fields: Any) -> None:
        self.events.append((event, fields))

    info = warning = error = debug = _record


WRITE_EVENTS = {
    "put": "build_record_product_put",
    "publish": "build_record_published",
    "unpublish": "build_record_unpublished",
    "reconcile": "build_record_reconciled",
}


@every_write
@pytest.mark.parametrize("kind", ["device", "user"])
async def test_every_write_logs_who_made_it(
    world: World,
    write: str,
    kind: str,
    monkeypatch: pytest.MonkeyPatch,
    request: pytest.FixtureRequest,
) -> None:
    if kind == "user":
        who = {"user_id": str(request.getfixturevalue("person").id), "device_id": None}
    else:
        who = {"user_id": str(world.owner.id), "device_id": str(DEVICE)}
    log = _Log()
    monkeypatch.setattr(build_records, "logger", log)
    r = await world.call(write, bearer=TOKEN if kind == "device" else PERSON_TOKEN)
    assert r.status_code in (200, 201), r.text
    fields = dict(log.events)[WRITE_EVENTS[write]]
    expected = {"principal_kind": kind, "tenant_id": str(TENANT), **who}
    assert {k: fields[k] for k in expected} == expected
    assert TOKEN not in str(log.events)


async def test_a_refused_publish_that_retracts_logs_who_caused_it(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    log = _Log()
    monkeypatch.setattr(build_records, "logger", log)
    world.coord.products[TENANT] = []
    r = await world.call("publish")
    assert (r.status_code, r.json()["retracted"]) == (404, True)
    fields = dict(log.events)["build_record_publish_refused"]
    assert (fields["retracted"], fields["device_id"]) == (True, str(DEVICE))


class TestClosedDoors:
    @pytest.fixture()
    def admin(self) -> Any:
        return build_records.BuildRecordAdmin(
            tenant_id=TENANT,
            kind="device",
            user_id=None,
            device_id=DEVICE,
            device_token=TOKEN,
        )

    async def test_the_list(self) -> None:
        slug = "[a-z0-9][a-z0-9-]{0,62}"
        assert build_records.DEVICE_COORD_DOORS == (
            ("GET", "/coord/build-record-products"),
            ("PUT", f"/coord/build-record-products/{slug}"),
            ("GET", f"/coord/build-records/{slug}"),
        )

    @pytest.mark.parametrize(
        "path",
        [
            ME,
            "/coord/build-records",
            "/coord/build-records/a/b",
            "/coord/build-records/../../admin/coord/me",
            "/coord/build-records/a?x=1",
            "/coord/build-record-products/a",  # a PUT door, not a GET one
            "/coord/build-record-products-evil",
        ],
    )
    async def test_a_get_to_any_other_path_is_never_sent(
        self, world: World, admin: Any, path: str
    ) -> None:
        with pytest.raises(RuntimeError, match="must not reach"):
            await build_records._coord_get(path, admin)
        assert world.coord.requests == []

    @pytest.mark.parametrize(
        "path", ["/coord/build-record-products", "/coord/build-records/a", ME]
    )
    async def test_a_put_to_any_other_path_is_never_sent(
        self, world: World, admin: Any, path: str
    ) -> None:
        with pytest.raises(RuntimeError, match="must not reach"):
            await build_records._coord_put(path, {}, admin)
        assert world.coord.requests == []

    async def test_the_token_is_not_in_the_repr(self, admin: Any) -> None:
        principal = OverviewPrincipal(
            kind="device", user=SimpleNamespace(id=uuid4()), claims={}, token=TOKEN
        )
        assert principal.token == admin.device_token == TOKEN
        assert TOKEN not in repr(admin) + repr(principal)
