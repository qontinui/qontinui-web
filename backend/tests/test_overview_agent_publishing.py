"""Agents publish to the Project Overview — device principals and upsert-by-source.

Plan ``2026-10-07-agents-publish-documents-to-the-project-overview``:

* **Phase 1.3** — a coord DEVICE JWT acts as its owning user, with that user's
  roles, in a project the device is bound to and NAMES; it is refused anywhere
  else, refused on coord-backed resources, and an unusable bearer is a 401.
  The Cognito path is pinned by the existing overview suites, unchanged.
* **Phase 2.3** — a page published from a repository file is identified by its
  source: re-publishing updates it in place, the same sha is a no-op, a
  mismatched source is refused, a lost answer converges (and only a lost
  answer: different content is ``name_taken``), and every write says which
  device and which reported session made it.
* **Devices never touch the project settings** — ``project_admin`` refuses a
  device outright, as ``coord_admin`` does (coord finding
  e45abfce-c462-4a91-9f67-38fffc329fb8, decided at the pre-PR review of this
  plan's adoption).

Nothing here stubs the overview's own resolution. What is stood in for is
exactly what lives outside this process: coord's JWKS verdict
(``deps._verify_device_jwt``, or ``coord_jwks_client`` for the verifier's own
refusals), and coord's HTTP doors — the device-membership door (contract C1,
built in qontinui-coord in parallel) and the operator ``/admin/coord/me``,
which must never see a device bearer.
"""

from __future__ import annotations

import base64
import types
from collections.abc import AsyncIterator, Callable
from typing import Any
from uuid import UUID, uuid4

import httpx
import jwt as pyjwt
import pytest
import pytest_asyncio
from fastapi import FastAPI, HTTPException
from fastapi.security import HTTPAuthorizationCredentials
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.refusal import NextActionKind, RefusalCode, RefusalHTTPException

API = "/api/v1/overview"

pytestmark = pytest.mark.asyncio

TENANT_T = UUID("aaaaaaaa-0000-4000-8000-0000000000e1")
TENANT_T2 = UUID("bbbbbbbb-0000-4000-8000-0000000000e2")
DEVICE = UUID("dddddddd-0000-4000-8000-0000000000d1")
SESSION = "1d390724-33f3-42f8-98d4-a17ff7621116"

ADMIN_TOKEN = "device-token-admin"
VIEWER_TOKEN = "device-token-viewer"
UNLINKED_TOKEN = "device-token-unlinked"
OPERATOR_TOKEN = "device-token-operator"
#: A person's Cognito access token, as the browser's ``access_token`` cookie.
COGNITO_COOKIE = "cognito-access-token-of-the-signed-in-person"

REPO = "qontinui/qontinui-dev-notes"
PATH = "runbooks/2026-10-06-first-purpose-bought-ci-server-and-the-scale-out-path.md"


# ===========================================================================
# Coord, as seen from this process
# ===========================================================================


class FakeCoord:
    """Coord's two identity doors, on a mock transport.

    ``memberships`` maps a device bearer to the door's answer: a list of
    ``(tenant_id, roles)`` for a 200, or ``(status, error)`` for a refusal.
    Every request is kept, so a test can assert what was — and was not —
    sent where.
    """

    def __init__(self) -> None:
        self.memberships: dict[str, Any] = {}
        #: Every device bearer a test uses. None of them may EVER reach the
        #: operator door; the handler fails the test if one does.
        self.device_tokens: set[str] = set()
        self.requests: list[httpx.Request] = []
        #: Who the door says it answered for; the verified token's own
        #: device and user unless a test says otherwise.
        self.device_id: str = str(DEVICE)
        self.user_id: str | None = None

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        bearer = request.headers.get("Authorization", "").removeprefix("Bearer ")
        if request.url.path == "/coord/devices/me/memberships":
            answer = self.memberships.get(bearer)
            if answer is None:
                return httpx.Response(403, json={"error": "device_token_required"})
            if isinstance(answer, tuple):
                status, error = answer
                return httpx.Response(status, json={"error": error})
            return httpx.Response(
                200,
                json={
                    "device_id": self.device_id,
                    "user_id": self.user_id,
                    "memberships": [
                        {"tenant_id": str(t), "slug": f"t-{str(t)[:4]}", "roles": r}
                        for t, r in answer
                    ],
                },
            )
        if request.url.path == "/admin/coord/me":
            # Only a Cognito bearer may ever reach the operator door.
            if bearer in self.device_tokens or bearer in self.memberships:
                raise AssertionError(
                    f"a device bearer reached coord's operator door: {bearer!r}"
                )
            return httpx.Response(
                200,
                json={
                    "operator_id": str(uuid4()),
                    "home_tenant_id": str(TENANT_T),
                    "email": "operator@example.com",
                    "roles": ["admin"],
                    "tenants": [
                        {"tenant_id": str(TENANT_T), "slug": "t", "roles": ["admin"]}
                    ],
                    "is_admin": True,
                },
            )
        return httpx.Response(404, json={"error": "not_found"})

    def calls_to(self, path: str) -> list[httpx.Request]:
        return [r for r in self.requests if r.url.path == path]


def _patch_httpx(
    monkeypatch: pytest.MonkeyPatch, module: Any, coord: FakeCoord
) -> None:
    """Point ONE module's ``httpx.AsyncClient`` at the fake coord, leaving the
    real ``httpx`` (which this suite's own client uses) untouched."""
    real = httpx.AsyncClient

    def client(*args: Any, **kwargs: Any) -> httpx.AsyncClient:
        kwargs["transport"] = httpx.MockTransport(coord.handler)
        return real(*args, **kwargs)

    fake = types.SimpleNamespace(**{k: getattr(httpx, k) for k in dir(httpx)})
    fake.AsyncClient = client
    monkeypatch.setattr(module, "httpx", fake)


def _when_free(exc: RefusalHTTPException) -> dict[str, Any]:
    """A refusal's fields minus ``observed_at``, which stamps the moment each
    refusal was built and so differs between any two of them."""
    return exc.refusal.model_dump(exclude={"observed_at"})


async def _memberships_failing_with(
    monkeypatch: pytest.MonkeyPatch, error: type[httpx.TransportError]
) -> RefusalHTTPException:
    """Call coord's membership door through a transport that raises ``error``."""
    from app.services import coord_device_memberships

    class _Failing(FakeCoord):
        def handler(self, request: httpx.Request) -> httpx.Response:
            raise error("coord did not answer", request=request)

    _patch_httpx(monkeypatch, coord_device_memberships, _Failing())
    with pytest.raises(RefusalHTTPException) as caught:
        await coord_device_memberships.fetch_device_memberships("a-device-token")
    return caught.value


@pytest.fixture()
def coord(monkeypatch: pytest.MonkeyPatch, owner) -> FakeCoord:
    from app.services import coord_device_memberships, coord_identity

    fake = FakeCoord()
    fake.user_id = str(owner.id)
    fake.memberships[ADMIN_TOKEN] = [(TENANT_T, ["admin"])]
    # A member who may read but not edit. Coord has no ``viewer`` role: the
    # members page's "Viewer" is the coord role ``operator`` (a team role), and
    # a role outside the team is refused every read here except a marked one
    # (plan 2026-11-26-questions-only-another-party-can-answer-have-no-queue-
    # no-answerer-and-no-visibility, Phase 5; tests/test_overview_outside_read.py).
    fake.memberships[VIEWER_TOKEN] = [(TENANT_T, ["operator"])]
    fake.memberships[UNLINKED_TOKEN] = (403, "no_linked_operator")
    fake.memberships[OPERATOR_TOKEN] = [(TENANT_T, ["operator"])]
    fake.device_tokens.update(fake.memberships)
    _patch_httpx(monkeypatch, coord_device_memberships, fake)
    _patch_httpx(monkeypatch, coord_identity, fake)
    return fake


# ===========================================================================
# Harness
# ===========================================================================


async def _user(db: AsyncSession, label: str):
    from app.models.user import User

    user = User(
        email=f"{label}_{uuid4().hex[:8]}@example.com",
        username=f"{label}_{uuid4().hex[:8]}",
        full_name="Agent Owner",
        is_active=True,
        is_verified=True,
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


@pytest_asyncio.fixture()
async def owner(async_db_session: AsyncSession):
    return await _user(async_db_session, "agentowner")


@pytest.fixture()
def verified_devices(
    monkeypatch: pytest.MonkeyPatch, owner
) -> Callable[[dict[str, Any]], None]:
    """Stand in for coord's JWKS verdict: each known token verifies as a
    device JWT of ``owner``; anything else is the verifier's 401."""
    from app.api import deps

    tokens: dict[str, dict[str, Any]] = {
        token: {
            "sub_type": "device",
            "mint_provenance": "paired",
            "device_id": str(DEVICE),
            "user_id": str(owner.id),
            "tenant_id": str(TENANT_T2),  # never consulted for the tenant
        }
        for token in (ADMIN_TOKEN, VIEWER_TOKEN, UNLINKED_TOKEN, OPERATOR_TOKEN)
    }
    calls: list[str] = []

    async def _verify(token: str) -> tuple[dict, Any]:
        calls.append(token)
        claims = tokens.get(token)
        if claims is None:
            raise HTTPException(status_code=401, detail="Invalid token.")
        return claims, owner

    monkeypatch.setattr(deps, "_verify_device_jwt", _verify)

    def add(extra: dict[str, Any]) -> None:
        tokens.update(extra)

    add.calls = calls  # type: ignore[attr-defined]
    return add


def _app(db: AsyncSession) -> FastAPI:
    from app.api.deps import current_active_user_optional, get_async_db
    from app.api.v1.endpoints.overview import router as overview_router
    from app.overview.router import router as authoring_router

    app = FastAPI()
    # No Cognito user on any request here: the device arm is what is tested.
    app.dependency_overrides[current_active_user_optional] = lambda: None

    async def _db() -> AsyncIterator[AsyncSession]:
        yield db

    app.dependency_overrides[get_async_db] = _db
    app.include_router(overview_router, prefix=API)
    app.include_router(authoring_router, prefix=API)
    return app


def _client(
    app: FastAPI,
    *,
    token: str | None = ADMIN_TOKEN,
    tenant: UUID | str | None = TENANT_T,
    session: str | None = SESSION,
    cookie: str | None = None,
) -> httpx.AsyncClient:
    """``cookie`` is a person's ``access_token`` cookie, which both the user
    resolution and the operator-door forwarding read BEFORE the
    ``Authorization`` header."""
    headers = {"X-Overview-Source": "api"}
    if token is not None:
        headers["Authorization"] = f"Bearer {token}"
    if cookie is not None:
        headers["Cookie"] = f"access_token={cookie}"
    if tenant is not None:
        headers["X-Qontinui-Active-Tenant"] = str(tenant)
    if session is not None:
        headers["X-Overview-Session"] = session
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test", headers=headers
    )


@pytest_asyncio.fixture()
async def agent(async_db_session, coord, verified_devices):
    async with _client(_app(async_db_session)) as client:
        yield client


def _publish(
    *,
    sha: str = "a" * 40,
    body: str = "# CI server runbook\n\nBuy one box first.\n",
    title: str = "CI server runbook",
    path: str = PATH,
) -> dict[str, Any]:
    return {
        "kind": "document",
        "title": title,
        "body_md": body,
        "source_repo": REPO,
        "source_path": path,
        "source_sha": sha,
    }


async def _create(
    client: httpx.AsyncClient, payload: dict[str, Any], *, key: str | None = None
) -> httpx.Response:
    headers = {"Idempotency-Key": key or uuid4().hex}
    return await client.post(f"{API}/pages", json=payload, headers=headers)


async def _log(db: AsyncSession, tenant: UUID = TENANT_T) -> list[Any]:
    from app.models.overview import ChangeLog

    rows = await db.execute(
        select(ChangeLog)
        .where(ChangeLog.tenant_id == tenant, ChangeLog.resource == "pages")
        .order_by(ChangeLog.created_at, ChangeLog.id)
    )
    return list(rows.scalars().all())


def _code(response: httpx.Response) -> str | None:
    body = response.json()
    detail = body.get("detail", body)
    if isinstance(detail, dict):
        return detail.get("code") or detail.get("error")
    return None


async def _rows(db: AsyncSession, resource: str, tenant: UUID = TENANT_T) -> list[Any]:
    """Every change-log row of one resource in a tenant, oldest first."""
    from app.models.overview import ChangeLog

    rows = await db.execute(
        select(ChangeLog)
        .where(ChangeLog.tenant_id == tenant, ChangeLog.resource == resource)
        .order_by(ChangeLog.created_at, ChangeLog.id)
    )
    return list(rows.scalars().all())


def _jwt_with_kid(kid: str) -> str:
    """A syntactically real JWT whose header names ``kid`` (signed with a
    throwaway HMAC key: nothing here may verify it)."""
    return pyjwt.encode(
        {"sub": "someone", "token_use": "access", "exp": 4_102_444_800},
        "a-throwaway-hmac-key-that-is-long-enough!",
        algorithm="HS256",
        headers={"kid": kid},
    )


# ===========================================================================
# Phase 1.3 — device principals
# ===========================================================================


class TestDevicePrincipal:
    async def test_a_device_whose_user_administers_t_creates_a_page_in_t(
        self, agent: httpx.AsyncClient, coord: FakeCoord, owner, async_db_session
    ) -> None:
        response = await _create(agent, _publish())
        assert response.status_code == 201, response.text
        item = response.json()["item"]
        assert item["created_by"] == owner.email
        assert item["via_device"] == str(DEVICE)
        assert item["via_session"] == SESSION

        # The device's own bearer went to the device door, and nowhere else.
        door = coord.calls_to("/coord/devices/me/memberships")
        assert door and all(
            r.headers["Authorization"] == f"Bearer {ADMIN_TOKEN}" for r in door
        )
        assert coord.calls_to("/admin/coord/me") == []

        rows = await _log(async_db_session)
        assert [r.action for r in rows] == ["create"]
        assert rows[0].actor == owner.email and rows[0].actor_user_id == owner.id

    async def test_the_device_jwt_is_verified_once_and_coord_asked_once_per_request(
        self, agent: httpx.AsyncClient, coord: FakeCoord, verified_devices
    ) -> None:
        response = await _create(agent, _publish())
        assert response.status_code == 201, response.text
        assert verified_devices.calls == [ADMIN_TOKEN]  # type: ignore[attr-defined]
        assert len(coord.calls_to("/coord/devices/me/memberships")) == 1

    async def test_the_same_device_is_refused_in_a_project_it_is_not_bound_to(
        self, async_db_session, coord: FakeCoord, verified_devices
    ) -> None:
        async with _client(_app(async_db_session), tenant=TENANT_T2) as client:
            response = await _create(client, _publish())
        assert response.status_code == 403, response.text
        assert _code(response) == "tenant_not_bound"

    @pytest.mark.parametrize("tenant", [None, "", "not-a-uuid", "t-aaaa"])
    async def test_a_device_that_names_no_valid_project_is_refused_not_degraded(
        self, async_db_session, coord: FakeCoord, verified_devices, tenant
    ) -> None:
        """Absent, blank, malformed, or a slug: never the home tenant, never
        the token's own ``tenant_id`` claim — and no coord round-trip."""
        async with _client(_app(async_db_session), tenant=tenant) as client:
            response = await client.get(f"{API}/pages")
        assert response.status_code == 403, response.text
        assert _code(response) == "tenant_not_bound"
        assert coord.requests == []

    async def test_a_device_of_a_non_editor_may_read_but_not_write(
        self, async_db_session, coord: FakeCoord, verified_devices
    ) -> None:
        async with _client(_app(async_db_session), token=VIEWER_TOKEN) as client:
            listing = await client.get(f"{API}/pages")
            assert listing.status_code == 200, listing.text
            assert listing.json()["can_edit"] is False
            response = await _create(client, _publish())
        assert response.status_code == 403, response.text
        assert response.json()["detail"]["error"] == "not_permitted"

    async def test_a_device_whose_user_has_no_linked_operator_is_refused(
        self, async_db_session, coord: FakeCoord, verified_devices
    ) -> None:
        async with _client(_app(async_db_session), token=UNLINKED_TOKEN) as client:
            response = await _create(client, _publish())
        assert response.status_code == 403, response.text
        assert _code(response) == "no_linked_operator"

    async def test_an_unmeasurable_binding_read_is_a_503_never_an_empty_grant(
        self, async_db_session, coord: FakeCoord, verified_devices
    ) -> None:
        coord.memberships[ADMIN_TOKEN] = (503, "bindings_unavailable")
        async with _client(_app(async_db_session)) as client:
            response = await client.get(f"{API}/pages")
        assert response.status_code == 503, response.text
        assert _code(response) == "bindings_unavailable"

    @pytest.mark.parametrize("field", ["device_id", "user_id"])
    async def test_an_answer_about_another_device_or_user_is_a_502(
        self, async_db_session, coord: FakeCoord, verified_devices, field: str
    ) -> None:
        setattr(coord, field, str(uuid4()))
        async with _client(_app(async_db_session)) as client:
            response = await _create(client, _publish())
        assert response.status_code == 502, response.text
        assert _code(response) == "coord_memberships_malformed"

    async def test_a_coord_without_the_door_is_a_502_never_an_empty_grant(
        self, async_db_session, coord: FakeCoord, verified_devices
    ) -> None:
        coord.memberships[ADMIN_TOKEN] = (404, "not_found")
        async with _client(_app(async_db_session)) as client:
            response = await client.get(f"{API}/pages")
        assert response.status_code == 502, response.text

    async def test_an_agent_token_without_user_id_is_a_401(
        self, async_db_session, coord: FakeCoord, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """The REAL verifier: coord's JWKS accepts the signature, and the
        missing ``user_id`` is what refuses it."""
        from app.services import coord_jwks

        async def _verify_token(_token: str) -> dict[str, Any]:
            return {"sub_type": "agent", "device_id": str(DEVICE)}

        monkeypatch.setattr(coord_jwks.coord_jwks_client, "verify_token", _verify_token)
        async with _client(_app(async_db_session), token="agent-token") as client:
            response = await _create(client, _publish())
        assert response.status_code == 401, response.text
        assert "user_id" in response.json()["detail"]
        assert coord.requests == []

    async def test_an_unparseable_bearer_is_a_401(
        self, async_db_session, coord: FakeCoord, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        from app.services import coord_jwks

        async def _jwks() -> dict[str, Any]:
            return {"keys": []}

        monkeypatch.setattr(coord_jwks.coord_jwks_client, "get_jwks", _jwks)
        async with _client(_app(async_db_session), token="not.a.jwt") as client:
            response = await _create(client, _publish())
        assert response.status_code == 401, response.text
        assert coord.requests == []

    async def test_a_bearer_whose_header_pyjwt_cannot_read_is_a_401(
        self, async_db_session, coord: FakeCoord, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """A header nested past the C recursion limit makes PyJWT's
        ``json.loads`` raise ``RecursionError``, which left the family check
        and the verifier alike: a 500 on a door any bearer reaches. It is a
        bearer that does not parse."""
        from app.services import coord_jwks

        async def _jwks() -> dict[str, Any]:
            return {"keys": []}

        monkeypatch.setattr(coord_jwks.coord_jwks_client, "get_jwks", _jwks)
        nested = base64.urlsafe_b64encode(b"[" * 50_000).rstrip(b"=").decode("ascii")
        app = _app(async_db_session)
        async with _client(app, token=f"{nested}.e30.c2ln") as client:
            response = await _create(client, _publish())
        assert response.status_code == 401, response.text
        assert coord.requests == []

    async def test_a_bearer_whose_header_pyjwt_cannot_read_is_asked_to_sign_in(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """The family check cannot read the header, so it leaves the bearer to
        coord's verifier, which refuses it as ``failed_verification``: the
        stale sign-in an unparseable bearer gets, not a ``RecursionError``."""
        from app.overview.permissions import get_overview_principal
        from app.services import coord_jwks

        async def _jwks() -> dict[str, Any]:
            return {"keys": []}

        monkeypatch.setattr(coord_jwks.coord_jwks_client, "get_jwks", _jwks)
        nested = base64.urlsafe_b64encode(b"[" * 50_000).rstrip(b"=").decode("ascii")
        bearer = HTTPAuthorizationCredentials(
            scheme="Bearer", credentials=f"{nested}.e30.c2ln"
        )
        with pytest.raises(RefusalHTTPException) as caught:
            await get_overview_principal(user=None, credentials=bearer)
        refusal = caught.value.refusal
        assert caught.value.status_code == 401
        assert refusal.code == RefusalCode.authentication_required
        assert refusal.next_action.kind == NextActionKind.sign_in
        assert refusal.discriminator == "failed_verification"

    async def test_an_unparseable_bearer_is_asked_to_sign_in(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """It has no ``kid`` for the family check to read, so coord's verifier
        refuses it as ``failed_verification``. On this door, as on deps'
        dual-auth path, that is a stale sign-in, not a defect to report."""
        from app.overview.permissions import get_overview_principal
        from app.services import coord_jwks

        async def _jwks() -> dict[str, Any]:
            return {"keys": []}

        monkeypatch.setattr(coord_jwks.coord_jwks_client, "get_jwks", _jwks)
        bearer = HTTPAuthorizationCredentials(scheme="Bearer", credentials="not.a.jwt")
        with pytest.raises(RefusalHTTPException) as caught:
            await get_overview_principal(user=None, credentials=bearer)
        refusal = caught.value.refusal
        assert caught.value.status_code == 401
        assert refusal.code == RefusalCode.authentication_required
        assert refusal.next_action.kind == NextActionKind.sign_in
        assert refusal.discriminator == "failed_verification"

    async def test_a_foreign_issuer_still_reports_a_defect(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """Past the family check a ``coord-`` kid this coord does not serve is
        a device token another coord minted: a wiring fault a sign-in cannot
        fix, so the verifier's ``report_defect`` passes through unchanged."""
        from app.api import deps
        from app.overview.permissions import get_overview_principal
        from app.services import coord_jwks

        kid = "coord-ed25519-deadbeefdeadbeef"

        async def _foreign(_token: str) -> tuple[dict, Any]:
            exc = coord_jwks.CoordTokenForeignIssuerError(
                "no served key carries this kid",
                coord_url="https://coord.example",
                token_kid=kid,
                served_kids=[],
            )
            raise deps._token_rejection_refusal(
                exc, coord_jwks.describe_token_rejection(exc)
            )

        monkeypatch.setattr(deps, "_verify_device_jwt", _foreign)
        bearer = HTTPAuthorizationCredentials(
            scheme="Bearer", credentials=_jwt_with_kid(kid)
        )
        with pytest.raises(RefusalHTTPException) as caught:
            await get_overview_principal(user=None, credentials=bearer)
        refusal = caught.value.refusal
        assert refusal.code == RefusalCode.credential_rejected
        assert refusal.next_action.kind == NextActionKind.report_defect
        assert refusal.discriminator == "foreign_issuer"

    async def test_no_credential_at_all_is_a_401(
        self, async_db_session, coord: FakeCoord, verified_devices
    ) -> None:
        async with _client(_app(async_db_session), token=None) as client:
            response = await client.get(f"{API}/pages")
        assert response.status_code == 401, response.text

    async def test_a_cognito_user_wins_over_a_device_bearer_beside_it(
        self, async_db_session, coord: FakeCoord, verified_devices, owner
    ) -> None:
        """Cognito first: the operator path runs on the PERSON's credential
        (the ``access_token`` cookie they resolved from) and the device door is
        not asked, even with a device bearer in the Authorization header."""
        from app.api.deps import current_active_user_optional

        app = _app(async_db_session)
        app.dependency_overrides[current_active_user_optional] = lambda: owner
        async with _client(app, cookie=COGNITO_COOKIE) as client:
            response = await _create(client, _publish())
        assert response.status_code == 201, response.text
        assert response.json()["item"]["via_device"] is None
        assert coord.calls_to("/coord/devices/me/memberships") == []
        sent = [r.headers["Authorization"] for r in coord.calls_to("/admin/coord/me")]
        assert sent == [f"Bearer {COGNITO_COOKIE}"]
        assert verified_devices.calls == []  # type: ignore[attr-defined]

    async def test_the_fake_operator_door_fails_on_a_device_bearer(
        self, coord: FakeCoord
    ) -> None:
        """The guard the other tests lean on: a device bearer at coord's
        operator door is a test failure, never a 200."""
        request = httpx.Request(
            "GET",
            "http://coord.test/admin/coord/me",
            headers={"Authorization": f"Bearer {ADMIN_TOKEN}"},
        )
        with pytest.raises(AssertionError, match="operator door"):
            coord.handler(request)

    @pytest.mark.parametrize("sub_type", ["agent", "service", None])
    async def test_a_verified_token_that_is_not_a_device_principal_is_refused(
        self, async_db_session, coord: FakeCoord, verified_devices, owner, sub_type
    ) -> None:
        """``device_id`` and ``user_id`` alone never prove a paired device: an
        agent credential carries both. The refusal comes before anything is
        forwarded to coord."""
        claims: dict[str, Any] = {"device_id": str(DEVICE), "user_id": str(owner.id)}
        if sub_type is not None:
            claims["sub_type"] = sub_type
        verified_devices({"not-a-device": claims})
        coord.memberships["not-a-device"] = [(TENANT_T, ["admin"])]
        async with _client(_app(async_db_session), token="not-a-device") as client:
            response = await _create(client, _publish())
        assert response.status_code == 403, response.text
        assert _code(response) == "not_a_device_principal"
        assert coord.requests == []

    @pytest.mark.parametrize("provenance", ["bootstrap", "unknown", None])
    async def test_only_a_pairing_issued_device_token_is_a_device(
        self, async_db_session, coord: FakeCoord, verified_devices, owner, provenance
    ) -> None:
        """The same allowlist as ``deps.get_paired_device``, decided here and
        not left to coord's memberships door alone."""
        claims: dict[str, Any] = {
            "sub_type": "device",
            "device_id": str(DEVICE),
            "user_id": str(owner.id),
        }
        if provenance is not None:
            claims["mint_provenance"] = provenance
        verified_devices({"unpaired": claims})
        coord.memberships["unpaired"] = [(TENANT_T, ["admin"])]
        async with _client(_app(async_db_session), token="unpaired") as client:
            response = await _create(client, _publish())
        assert response.status_code == 403, response.text
        assert _code(response) == "device_token_provenance_refused"
        assert coord.requests == []

    async def test_a_superusers_device_gets_only_its_bindings_roles(
        self, async_db_session, coord: FakeCoord, verified_devices, owner
    ) -> None:
        """Staff's cross-project edit belongs to the person, not to every
        device acting for them."""
        owner.is_superuser = True
        await async_db_session.commit()
        async with _client(_app(async_db_session), token=VIEWER_TOKEN) as client:
            listing = await client.get(f"{API}/pages")
            assert listing.json()["can_edit"] is False
            response = await _create(client, _publish())
        assert response.status_code == 403, response.text
        assert response.json()["detail"]["error"] == "not_permitted"

    async def test_a_non_coord_token_is_a_plain_401_that_never_reaches_the_verifier(
        self, async_db_session, coord: FakeCoord, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """A Cognito token that did not resolve as a user arrives here with a
        kid outside coord's family. Verifying it would log
        ``coord_identity_mismatch`` — the alarm for a token from ANOTHER coord —
        so it is answered as unauthenticated before the verifier runs."""
        from structlog.testing import capture_logs

        from app.api import deps

        async def _never(_token: str) -> tuple[dict, Any]:
            raise AssertionError("a non-coord token reached coord's verifier")

        monkeypatch.setattr(deps, "_verify_device_jwt", _never)
        cognito = _jwt_with_kid("us-east-1_TestPool-signing-key")
        with capture_logs() as logs:
            async with _client(_app(async_db_session), token=cognito) as client:
                response = await client.get(f"{API}/pages")
        assert response.status_code == 401, response.text
        assert [e for e in logs if e.get("event") == "coord_identity_mismatch"] == []
        assert coord.requests == []

    async def test_a_coord_family_kid_still_reaches_the_verifier(
        self, async_db_session, coord: FakeCoord, verified_devices
    ) -> None:
        """The shortcut refuses only what coord never mints: a ``coord-`` kid,
        even one this coord does not serve, is the verifier's to judge."""
        token = _jwt_with_kid("coord-ed25519-deadbeefdeadbeef")
        async with _client(_app(async_db_session), token=token) as client:
            response = await client.get(f"{API}/pages")
        assert response.status_code == 401, response.text
        assert verified_devices.calls == [token]  # type: ignore[attr-defined]

    @pytest.mark.parametrize(
        "code",
        [
            "device_not_paired",
            "device_user_mismatch",
            "device_credential_revoked",
            "a_code_coord_adds_later",
        ],
    )
    async def test_coords_own_403_codes_pass_through(
        self, async_db_session, coord: FakeCoord, verified_devices, code: str
    ) -> None:
        coord.memberships[ADMIN_TOKEN] = (403, code)
        async with _client(_app(async_db_session)) as client:
            response = await client.get(f"{API}/pages")
        assert response.status_code == 403, response.text
        assert _code(response) == code

    @pytest.mark.parametrize("error", [None, "Forbidden: go away!"])
    async def test_a_403_without_a_readable_code_is_device_memberships_refused(
        self, async_db_session, coord: FakeCoord, verified_devices, error
    ) -> None:
        coord.memberships[ADMIN_TOKEN] = (403, error)
        async with _client(_app(async_db_session)) as client:
            response = await client.get(f"{API}/pages")
        assert response.status_code == 403, response.text
        assert _code(response) == "device_memberships_refused"

    async def test_roles_that_are_not_a_list_is_a_502_never_fewer_rights(
        self, async_db_session, coord: FakeCoord, verified_devices
    ) -> None:
        """A string iterated per character would read "admin" as five roles."""
        coord.memberships[ADMIN_TOKEN] = [(TENANT_T, "admin")]
        async with _client(_app(async_db_session)) as client:
            response = await client.get(f"{API}/pages")
        assert response.status_code == 502, response.text
        assert _code(response) == "coord_memberships_malformed"


class TestMembershipAnswers:
    """``coord_device_memberships`` read directly, for the answers a route
    test cannot easily produce."""

    @pytest.mark.parametrize(
        "entry_roles",
        ["admin", None, {"admin": True}, ["admin", 7], "<missing>"],
        ids=["string", "null", "object", "non-string-item", "missing"],
    )
    async def test_roles_that_are_not_a_list_of_names_are_malformed(
        self, entry_roles: Any
    ) -> None:
        from app.services.coord_device_memberships import parse_memberships

        entry: dict[str, Any] = {"tenant_id": str(TENANT_T), "slug": "t"}
        if entry_roles != "<missing>":
            entry["roles"] = entry_roles
        with pytest.raises(HTTPException) as caught:
            parse_memberships({"memberships": [entry]})
        assert caught.value.status_code == 502
        assert caught.value.detail["code"] == "coord_memberships_malformed"

    async def test_a_list_of_role_names_parses(self) -> None:
        from app.services.coord_device_memberships import parse_memberships

        parsed = parse_memberships(
            {"memberships": [{"tenant_id": str(TENANT_T), "slug": "t", "roles": []}]}
        )
        assert parsed.membership(TENANT_T).roles == ()  # type: ignore[union-attr]

    async def test_any_other_transport_failure_is_a_502_not_a_500(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        from app.services import coord_device_memberships

        class _Dropping(FakeCoord):
            def handler(self, request: httpx.Request) -> httpx.Response:
                raise httpx.RemoteProtocolError(
                    "peer closed connection", request=request
                )

        _patch_httpx(monkeypatch, coord_device_memberships, _Dropping())
        with pytest.raises(HTTPException) as caught:
            await coord_device_memberships.fetch_device_memberships("a-device-token")
        assert caught.value.status_code == 502
        assert caught.value.detail["code"] == "coord_memberships_unavailable"

    async def test_an_unreachable_coord_is_the_proxys_own_502(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """Built as the operations proxy builds it, and compared with the
        proxy's own helper, so the two cannot drift apart unnoticed."""
        from app.api.v1.endpoints.operations import _coord_unreachable

        caught = await _memberships_failing_with(monkeypatch, httpx.ConnectError)
        proxy = _coord_unreachable()
        assert caught.status_code == proxy.status_code
        assert _when_free(caught) == _when_free(proxy)

    async def test_a_slow_coord_is_the_proxys_own_read_timeout(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """The membership call is a GET, so it is the timeout's READ arm."""
        from app.api.v1.endpoints.operations import _coord_timeout

        caught = await _memberships_failing_with(monkeypatch, httpx.ReadTimeout)
        proxy = _coord_timeout(write=False)
        assert caught.status_code == proxy.status_code
        assert _when_free(caught) == _when_free(proxy)


class TestCoordBackedResources:
    @pytest.fixture()
    def untouchable_store(self, async_db_session):
        """The intent-document store must never run for a device."""
        from app.overview.intent_documents import intent_document_store

        class _Refuse:
            def __getattr__(self, name: str) -> Any:
                raise AssertionError(f"the coord store ran for a device: {name}")

        return intent_document_store, _Refuse

    async def test_the_catalog_says_a_device_cannot_edit_them(
        self, agent: httpx.AsyncClient
    ) -> None:
        catalog = (await agent.get(f"{API}/resources")).json()
        by_name = {r["name"]: r for r in catalog["resources"]}
        assert by_name["intent_documents"]["can_edit"] is False
        assert by_name["pages"]["can_edit"] is True

    @pytest.mark.parametrize(
        ("method", "path", "body"),
        [
            ("GET", "/intent-documents", None),
            ("GET", "/intent-documents/initiative:launch", None),
            (
                "POST",
                "/intent-documents",
                {"kind": "initiative", "name": "launch", "body": "# Launch\n"},
            ),
            ("PATCH", "/intent-documents/initiative:launch", {"body": "# Again\n"}),
            ("GET", "/change-log?resource=intent_documents", None),
            # The objectives read is built from the same coord-backed
            # documents, so it carries their rule.
            ("GET", "/objectives", None),
        ],
    )
    async def test_every_request_is_refused_before_the_store_runs(
        self,
        async_db_session,
        coord: FakeCoord,
        verified_devices,
        untouchable_store,
        method: str,
        path: str,
        body: dict[str, Any] | None,
    ) -> None:
        dependency, refuse = untouchable_store
        app = _app(async_db_session)
        app.dependency_overrides[dependency] = refuse
        async with _client(app) as client:
            response = await client.request(
                method,
                f"{API}{path}",
                json=body,
                headers={"If-Match": '"1"'} if method == "PATCH" else None,
            )
        assert response.status_code == 403, response.text
        assert _code(response) == "device_not_supported_for_coord_backed_resource"
        # Refused from the verified token alone: coord was not asked at all,
        # so no operator route — and not even the device door — saw the bearer.
        assert coord.requests == []


class TestDeviceFiles:
    async def test_a_device_uploads_a_file_through_the_same_door(
        self, agent: httpx.AsyncClient
    ) -> None:
        pdf = b"%PDF-1.7\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"
        response = await agent.post(
            f"{API}/files",
            files={"file": ("runbook.pdf", pdf, "application/pdf")},
            headers={"Idempotency-Key": uuid4().hex},
        )
        assert response.status_code == 201, response.text


class TestSettingsReadsStayCognitoOnly:
    async def test_a_device_cannot_read_the_settings_route(
        self, agent: httpx.AsyncClient, coord: FakeCoord
    ) -> None:
        response = await agent.get(f"{API}/settings")
        assert response.status_code == 401, response.text
        assert coord.requests == []


class TestProjectSettingsRefuseDevices:
    """``project_admin`` refuses a device outright: the settings decide who
    else may edit, and a device acts for its user with nobody watching."""

    _WIDEN = {"editing_roles": ["admin", "operator"], "base_currency": "EUR"}

    async def test_a_device_cannot_write_the_settings_even_as_an_admin(
        self, agent: httpx.AsyncClient, coord: FakeCoord, async_db_session
    ) -> None:
        from app.models.overview import OverviewSettings

        response = await agent.put(f"{API}/settings", json=self._WIDEN)
        assert response.status_code == 403, response.text
        assert _code(response) == "device_not_supported_for_project_admin"
        assert await async_db_session.get(OverviewSettings, TENANT_T) is None
        assert await _rows(async_db_session, "settings") == []
        # Refused from the verified token alone, before the project is
        # resolved: coord was not asked at all.
        assert coord.requests == []

    async def test_the_refusal_does_not_depend_on_coord_being_up(
        self, async_db_session, coord: FakeCoord, verified_devices
    ) -> None:
        """A refusal decided by the token needs nothing from coord, so an
        unmeasurable binding read cannot turn it into a 503."""
        coord.memberships[ADMIN_TOKEN] = (503, "bindings_unavailable")
        async with _client(_app(async_db_session)) as client:
            response = await client.put(f"{API}/settings", json=self._WIDEN)
        assert response.status_code == 403, response.text
        assert _code(response) == "device_not_supported_for_project_admin"

    async def test_a_person_with_a_device_bearer_beside_them_may_still_write(
        self, async_db_session, coord: FakeCoord, verified_devices, owner
    ) -> None:
        """The refusal keys on the RESOLVED principal: a signed-in person whose
        request also carries a device bearer is a person, so their own admin
        role decides, through coord's operator door on their cookie."""
        from app.api.deps import current_active_user_optional
        from app.models.overview import OverviewSettings

        app = _app(async_db_session)
        app.dependency_overrides[current_active_user_optional] = lambda: owner
        async with _client(app, cookie=COGNITO_COOKIE) as client:
            response = await client.put(f"{API}/settings", json=self._WIDEN)
        assert response.status_code == 200, response.text
        stored = await async_db_session.get(OverviewSettings, TENANT_T)
        assert stored is not None
        assert list(stored.editing_roles) == ["admin", "operator"]
        assert coord.calls_to("/coord/devices/me/memberships") == []
        sent = [r.headers["Authorization"] for r in coord.calls_to("/admin/coord/me")]
        assert sent == [f"Bearer {COGNITO_COOKIE}"]
        assert verified_devices.calls == []  # type: ignore[attr-defined]

    async def test_a_device_cannot_read_the_settings_history(
        self, agent: httpx.AsyncClient, coord: FakeCoord
    ) -> None:
        response = await agent.get(f"{API}/change-log", params={"resource": "settings"})
        assert response.status_code == 403, response.text
        assert _code(response) == "device_not_supported_for_project_admin"
        assert coord.requests == []

    async def test_the_catalog_says_a_device_cannot_edit_the_settings(
        self, agent: httpx.AsyncClient
    ) -> None:
        catalog = (await agent.get(f"{API}/resources")).json()
        by_name = {r["name"]: r for r in catalog["resources"]}
        assert by_name["settings"]["can_edit"] is False

    async def test_an_admin_device_cannot_widen_the_editors_for_an_operator_device(
        self, async_db_session, coord: FakeCoord, verified_devices
    ) -> None:
        """The escalation the refusal closes: an operator's device may not
        write; an admin's device asks to add ``operator`` to editing_roles;
        the operator's device must still be refused afterwards."""
        async with _client(_app(async_db_session), token=OPERATOR_TOKEN) as operator:
            before = await _create(operator, _publish(path="runbooks/before.md"))
        assert before.status_code == 403, before.text
        assert before.json()["detail"]["error"] == "not_permitted"

        async with _client(_app(async_db_session)) as admin_device:
            widen = await admin_device.put(f"{API}/settings", json=self._WIDEN)
        assert widen.status_code == 403, widen.text
        assert _code(widen) == "device_not_supported_for_project_admin"

        async with _client(_app(async_db_session), token=OPERATOR_TOKEN) as operator:
            after = await _create(operator, _publish(path="runbooks/after.md"))
        assert after.status_code == 403, after.text
        assert after.json()["detail"]["error"] == "not_permitted"


# ===========================================================================
# Phase 2.3 — provenance and upsert-by-source
# ===========================================================================


class TestUpsertBySource:
    async def _find(self, client: httpx.AsyncClient, path: str = PATH) -> list[dict]:
        listing = await client.get(
            f"{API}/pages", params={"source_repo": REPO, "source_path": path}
        )
        assert listing.status_code == 200, listing.text
        items: list[dict] = listing.json()["items"]
        return items

    async def test_republishing_the_same_source_updates_in_place(
        self, agent: httpx.AsyncClient
    ) -> None:
        made = (await _create(agent, _publish(sha="a" * 40))).json()["item"]
        found = await self._find(agent)
        assert [p["id"] for p in found] == [made["id"]]
        assert found[0]["source_sha"] == "a" * 40

        updated = await agent.patch(
            f"{API}/pages/{made['id']}",
            json={
                "source_repo": REPO,
                "source_path": PATH,
                "source_sha": "b" * 40,
                "body_md": "# CI server runbook\n\nBuy one box, then scale out.\n",
            },
            headers={"If-Match": '"1"'},
        )
        assert updated.status_code == 200, updated.text
        item = updated.json()["item"]
        assert item["version"] == 2
        assert item["source_sha"] == "b" * 40
        assert [p["id"] for p in await self._find(agent)] == [made["id"]]

        versions = (await agent.get(f"{API}/pages/{made['id']}/versions")).json()
        assert [(v["version"], v["source_sha"]) for v in versions["versions"]] == [
            (2, "b" * 40),
            (1, "a" * 40),
        ]

    async def test_the_list_filter_is_exact(self, agent: httpx.AsyncClient) -> None:
        await _create(agent, _publish())
        assert await self._find(agent, path=PATH[:-3]) == []
        assert len(await self._find(agent)) == 1

    async def test_a_repo_filter_with_nothing_usable_matches_nothing(
        self, agent: httpx.AsyncClient
    ) -> None:
        await _create(agent, _publish())
        listing = await agent.get(
            f"{API}/pages", params={"source_repo": "  ", "source_path": PATH}
        )
        assert listing.status_code == 200, listing.text
        assert listing.json()["items"] == []

    async def test_new_content_without_a_sha_no_longer_claims_the_old_commit(
        self, agent: httpx.AsyncClient
    ) -> None:
        made = (await _create(agent, _publish(sha="a" * 40))).json()["item"]
        edited = await agent.patch(
            f"{API}/pages/{made['id']}",
            json={
                "source_repo": REPO,
                "source_path": PATH,
                "body_md": "# CI server runbook\n\nEdited by hand.\n",
            },
            headers={"If-Match": '"1"'},
        )
        assert edited.status_code == 200, edited.text
        assert edited.json()["item"]["source_sha"] is None
        # A change that leaves the body alone keeps the commit it mirrors.
        made2 = (
            await _create(
                agent,
                _publish(sha="c" * 40, path="runbooks/other.md", title="Other"),
            )
        ).json()["item"]
        retitled = await agent.patch(
            f"{API}/pages/{made2['id']}",
            json={"title": "Other runbook"},
            headers={"If-Match": '"1"'},
        )
        assert retitled.status_code == 200, retitled.text
        assert retitled.json()["item"]["source_sha"] == "c" * 40

    async def test_the_same_sha_is_a_no_op(
        self, agent: httpx.AsyncClient, async_db_session
    ) -> None:
        payload = _publish()
        made = (await _create(agent, payload)).json()["item"]
        again = await agent.patch(
            f"{API}/pages/{made['id']}",
            json={k: payload[k] for k in ("source_repo", "source_path", "source_sha")}
            | {"title": payload["title"], "body_md": payload["body_md"]},
            headers={"If-Match": '"1"'},
        )
        assert again.status_code == 200, again.text
        assert again.json()["item"]["version"] == 1
        assert [r.action for r in await _log(async_db_session)] == ["create"]

    async def test_a_new_sha_is_content_even_when_the_body_is_unchanged(
        self, agent: httpx.AsyncClient
    ) -> None:
        payload = _publish(sha="a" * 40)
        made = (await _create(agent, payload)).json()["item"]
        moved = await agent.patch(
            f"{API}/pages/{made['id']}",
            json={
                "source_repo": REPO,
                "source_path": PATH,
                "source_sha": "c" * 40,
                "body_md": payload["body_md"],
            },
            headers={"If-Match": '"1"'},
        )
        assert moved.status_code == 200, moved.text
        assert moved.json()["item"]["version"] == 2
        assert moved.json()["item"]["source_sha"] == "c" * 40

    async def test_a_patch_naming_a_source_is_refused_on_a_handwritten_document(
        self, agent: httpx.AsyncClient
    ) -> None:
        handwritten = await agent.post(
            f"{API}/pages",
            json={"kind": "document", "title": "Notes", "body_md": "mine"},
        )
        assert handwritten.status_code == 201, handwritten.text
        page = handwritten.json()["item"]
        response = await agent.patch(
            f"{API}/pages/{page['id']}",
            json={"source_repo": REPO, "source_path": PATH, "body_md": "theirs"},
            headers={"If-Match": '"1"'},
        )
        assert response.status_code == 409, response.text
        assert response.json()["error"] == "source_mismatch"
        kept = (await agent.get(f"{API}/pages/{page['id']}")).json()["item"]
        assert kept["body_md"] == "mine" and kept["version"] == 1

    async def test_a_patch_naming_another_source_is_refused(
        self, agent: httpx.AsyncClient
    ) -> None:
        made = (await _create(agent, _publish())).json()["item"]
        response = await agent.patch(
            f"{API}/pages/{made['id']}",
            json={
                "source_repo": REPO,
                "source_path": "runbooks/other.md",
                "body_md": "x",
            },
            headers={"If-Match": '"1"'},
        )
        assert response.status_code == 409, response.text
        assert response.json()["error"] == "source_mismatch"

    async def test_a_patch_without_a_source_still_edits_a_mirrored_document(
        self, agent: httpx.AsyncClient
    ) -> None:
        """The source rule binds a PUBLISH. A person's edit names no source."""
        made = (await _create(agent, _publish())).json()["item"]
        response = await agent.patch(
            f"{API}/pages/{made['id']}",
            json={"doc_status": "Draft"},
            headers={"If-Match": '"1"'},
        )
        assert response.status_code == 200, response.text
        assert response.json()["item"]["source_repo"] == REPO

    @pytest.mark.parametrize(
        ("field", "value"),
        [
            ("source_repo", "qontinui-dev-notes"),
            ("source_repo", "qontinui/dev notes"),
            ("source_repo", "a/b/c"),
            ("source_sha", "abc123"),
            ("source_sha", "g" * 40),
            ("source_sha", "a" * 41),
            ("source_path", "/runbooks/ci.md"),
            ("source_path", "./runbooks/ci.md"),
            ("source_path", "runbooks\\ci.md"),
            ("source_path", "runbooks//ci.md"),
            ("source_path", "runbooks/../secrets.md"),
            ("source_path", ".."),
            ("source_path", "plans/"),
            ("source_path", "plans/./x.md"),
            ("source_repo", "../.."),
            ("source_repo", "qontinui/.."),
            ("source_repo", "qontinui/."),
            ("source_repo", "qontinui/a..b"),
            ("source_repo", "-qontinui/x"),
            ("source_repo", "qon.tinui/x"),
            ("source_repo", "qontinui/"),
            ("source_path", "runbooks/ci.md\nX-Injected: yes"),
            ("source_path", "runbooks/ci\x00.md"),
            ("source_path", "runbooks/\tci.md"),
            ("source_path", "runbooks/ci\x85.md"),
            ("source_path", "runbooks/\x9bci.md"),
            ("source_path", "runbooks/ci\u2028.md"),
            ("source_path", "runbooks/ci\u2029.md"),
            ("source_path", "runbooks/ci\u202e.md"),
            ("source_path", "runbooks/\u2066ci.md"),
            ("source_path", "runbooks/ci\u200b.md"),
            ("source_path", "\ufeffrunbooks/ci.md"),
            ("source_path", "runbooks/ci\u200e.md"),
            ("source_path", "runbooks/\u061cci.md"),
            ("source_path", "runbooks/ci\U000e0041.md"),
            ("source_path", "runbooks/ci\u206a.md"),
            ("source_path", "runbooks/\u180eci.md"),
            ("source_path", "runbooks/ci\U0001d173.md"),
            ("source_path", "runbooks/ci\U000e0002.md"),
            ("source_path", "runbooks/ci\ufff0.md"),
        ],
    )
    async def test_a_malformed_source_is_a_422(
        self, agent: httpx.AsyncClient, field: str, value: str
    ) -> None:
        payload = _publish()
        payload[field] = value
        response = await _create(agent, payload)
        assert response.status_code == 422, response.text

    @pytest.mark.parametrize(
        "path",
        [
            "docs/\u06a9\u062a\u0627\u0628\u200c\u0647\u0627.md",  # Persian, with ZWNJ
            "docs/\U0001f469\u200d\U0001f4bb-onboarding.md",  # an emoji ZWJ sequence
            "docs/hy\u00adphen.md",  # a soft hyphen
            "docs/\u845b\U000e0100.md",  # an ideographic variation selector
        ],
    )
    async def test_a_path_spelled_with_joiners_or_a_soft_hyphen_is_publishable(
        self, agent: httpx.AsyncClient, path: str
    ) -> None:
        """The format characters ordinary spellings need, and a variation
        selector, are stored as given."""
        made = await _create(agent, _publish(path=path))
        assert made.status_code == 201, made.text
        assert made.json()["item"]["source_path"] == path

    async def test_the_only_format_characters_a_path_may_hold_are_the_named_ones(
        self,
    ) -> None:
        """Fail-closed, enumerated over every code point: the whole refused set
        (controls, separators, format characters outside the allowlist, and the
        reserved default-ignorable unassigned code points) and the format (Cf)
        characters a path may hold are spelled out here independently of
        sourced.py, so that changing either is deliberate."""
        import unicodedata

        from app.overview.sourced import is_path_forbidden_char

        allowed = {0x00AD, 0x200C, 0x200D, 0x0600, 0x0601, 0x0602, 0x0603}
        allowed |= {0x0604, 0x0605, 0x06DD, 0x070F, 0x0890, 0x0891, 0x08E2}
        allowed |= {0x110BD, 0x110CD}
        refused = {cp for cp in range(0x110000) if is_path_forbidden_char(chr(cp))}
        expected = set()
        for cp in range(0x110000):
            category = unicodedata.category(chr(cp))
            if category in ("Cc", "Zl", "Zp") or (
                category == "Cf" and cp not in allowed
            ):
                expected.add(cp)
            elif category == "Cn" and (
                cp == 0x2065 or 0xFFF0 <= cp <= 0xFFF8 or 0xE0000 <= cp <= 0xE0FFF
            ):
                expected.add(cp)
        assert refused == expected, sorted(f"U+{cp:04X}" for cp in refused ^ expected)
        accepted_format = {
            cp
            for cp in range(0x110000)
            if unicodedata.category(chr(cp)) == "Cf" and cp not in refused
        }
        assert accepted_format == allowed, sorted(
            f"U+{cp:04X}" for cp in accepted_format ^ allowed
        )
        for cp in (0x0000, 0x0085, 0x2028, 0x2029, 0x200B, 0x200E, 0x202E):
            assert is_path_forbidden_char(chr(cp)), f"U+{cp:04X}"
        for cp in (0x2060, 0x2066, 0x206A, 0x180E, 0xFEFF, 0xE0001, 0xE0041):
            assert is_path_forbidden_char(chr(cp)), f"U+{cp:04X}"

    async def test_the_repo_and_sha_are_stored_lowercased_and_the_filter_matches(
        self, agent: httpx.AsyncClient
    ) -> None:
        payload = _publish(sha="A" * 64)
        payload["source_repo"] = "Qontinui/Qontinui-Dev-Notes"
        made = await _create(agent, payload)
        assert made.status_code == 201, made.text
        item = made.json()["item"]
        assert (item["source_repo"], item["source_sha"]) == (REPO, "a" * 64)
        listing = await agent.get(
            f"{API}/pages",
            params={"source_repo": "QONTINUI/qontinui-dev-notes", "source_path": PATH},
        )
        assert [p["id"] for p in listing.json()["items"]] == [item["id"]]
        # A PATCH spelling the repo in another case is the same source.
        patched = await agent.patch(
            f"{API}/pages/{item['id']}",
            json={
                "source_repo": "QONTINUI/QONTINUI-DEV-NOTES",
                "source_path": PATH,
                "source_sha": "b" * 40,
                "body_md": "moved on",
            },
            headers={"If-Match": '"1"'},
        )
        assert patched.status_code == 200, patched.text

    @pytest.mark.parametrize(
        "repo", ["qontinui/.github", "octo_acme/repo.name", "a/b", "jspinak/qontinui"]
    )
    async def test_real_repository_slugs_are_accepted(
        self, agent: httpx.AsyncClient, repo: str
    ) -> None:
        payload = _publish()
        payload["source_repo"] = repo
        response = await _create(agent, payload)
        assert response.status_code == 201, response.text
        assert response.json()["item"]["source_repo"] == repo

    @pytest.mark.parametrize("sha", [None, "", "b" * 40])
    async def test_a_patch_carrying_source_sha_must_name_the_source(
        self, agent: httpx.AsyncClient, sha: str | None
    ) -> None:
        """Even a null: it would clear the commit a mirrored page records."""
        made = (await _create(agent, _publish(sha="a" * 40))).json()["item"]
        response = await agent.patch(
            f"{API}/pages/{made['id']}",
            json={"source_sha": sha, "body_md": "edited"},
            headers={"If-Match": '"1"'},
        )
        assert response.status_code == 422, response.text
        kept = (await agent.get(f"{API}/pages/{made['id']}")).json()["item"]
        assert (kept["source_sha"], kept["version"]) == ("a" * 40, 1)

    async def test_half_a_source_is_rejected(self, agent: httpx.AsyncClient) -> None:
        payload = _publish()
        del payload["source_path"]
        response = await _create(agent, payload)
        assert response.status_code == 422, response.text

    async def test_a_slug_collision_with_a_handwritten_document_is_name_taken(
        self, agent: httpx.AsyncClient
    ) -> None:
        handwritten = await agent.post(
            f"{API}/pages",
            json={"kind": "document", "title": "CI server runbook", "body_md": "mine"},
        )
        assert handwritten.status_code == 201, handwritten.text
        response = await _create(agent, _publish(title="CI server runbook"))
        assert response.status_code == 409, response.text
        assert response.json()["error"] == "name_taken"

    async def test_a_lost_answer_retry_converges_on_one_document(
        self, agent: httpx.AsyncClient, async_db_session
    ) -> None:
        """The first publish landed; the tool never saw the answer and runs
        again (a new invocation, a new key). The create collides on the source
        and is answered with the page already there."""
        first = await _create(agent, _publish(), key="first-invocation")
        assert first.status_code == 201, first.text
        retry = await _create(agent, _publish(), key="second-invocation")
        assert retry.status_code == 200, retry.text
        assert retry.headers["Idempotent-Replayed"] == "true"
        assert retry.json()["item"]["id"] == first.json()["item"]["id"]
        # And a retry under the SAME key is a plain replay.
        replay = await _create(agent, _publish(), key="first-invocation")
        assert replay.status_code == 200, replay.text
        assert replay.json()["item"]["id"] == first.json()["item"]["id"]
        assert len(await self._find(agent)) == 1
        # The adopt wrote nothing: the one create row is the real create.
        rows = await _log(async_db_session)
        assert [(r.action, r.idempotency_key) for r in rows] == [
            ("create", "first-invocation")
        ]

    @pytest.mark.parametrize(
        "change",
        [
            {"body_md": "v2 body, from a newer commit\n", "source_sha": "b" * 40},
            {"source_sha": "b" * 40},
            {"body_md": "the same commit, other words\n"},
            {"title": "CI server runbook, revised"},
            {"doc_status": "Approved"},
            {"related": ["other-document"]},
        ],
        ids=["newer-commit", "sha-only", "body-only", "title", "doc-meta", "related"],
    )
    async def test_a_keyed_create_with_other_content_is_name_taken_not_adopted(
        self, agent: httpx.AsyncClient, async_db_session, change: dict[str, Any]
    ) -> None:
        """A second publisher (or a newer commit) arriving as a create is NOT
        a lost answer: adopting it would answer "done" and drop its content.
        It gets the 409, reads the page, and PATCHes it."""
        first = await _create(agent, _publish(sha="a" * 40), key="first-publisher")
        assert first.status_code == 201, first.text
        second = await _create(
            agent, _publish(sha="a" * 40) | change, key="second-publisher"
        )
        assert second.status_code == 409, second.text
        assert second.json()["error"] == "name_taken"
        assert "update it instead" in second.json()["message"]
        page = first.json()["item"]
        stored = (await agent.get(f"{API}/pages/{page['id']}")).json()["item"]
        assert (stored["version"], stored["source_sha"], stored["body_md"]) == (
            1,
            "a" * 40,
            page["body_md"],
        )
        rows = await _log(async_db_session)
        assert [(r.action, r.idempotency_key) for r in rows] == [
            ("create", "first-publisher")
        ]

    async def test_a_related_list_keeps_one_order_everywhere(
        self, agent: httpx.AsyncClient, async_db_session
    ) -> None:
        """``ci-server`` / ``cicd-pipeline`` is the pair the database's default
        collation (en_US.utf8: punctuation ignored at first) orders opposite to
        Python's code-point order. Every read must agree with the payload's
        order, or an identical retry reads as new content (409) and resending
        the same set writes a version."""
        related = ["cicd-pipeline", "ci-server"]
        payload = _publish() | {"related": related}
        first = await _create(agent, payload, key="first-invocation")
        assert first.status_code == 201, first.text
        made = first.json()["item"]
        assert made["related"] == ["ci-server", "cicd-pipeline"]
        read = (await agent.get(f"{API}/pages/{made['id']}")).json()["item"]
        listed = (await agent.get(f"{API}/pages")).json()["items"]
        assert read["related"] == made["related"]
        assert [p["related"] for p in listed] == [made["related"]]

        retry = await _create(agent, payload, key="second-invocation")
        assert retry.status_code == 200, retry.text
        assert retry.headers["Idempotent-Replayed"] == "true"

        same = await agent.patch(
            f"{API}/pages/{made['id']}",
            json={"related": related},
            headers={"If-Match": '"1"'},
        )
        assert same.status_code == 200, same.text
        assert same.json()["item"]["version"] == 1
        assert [r.action for r in await _log(async_db_session)] == ["create"]

    async def test_delete_then_republish_the_same_sha_makes_a_new_record(
        self, agent: httpx.AsyncClient
    ) -> None:
        made = (await _create(agent, _publish())).json()["item"]
        gone = await agent.delete(
            f"{API}/pages/{made['id']}", headers={"If-Match": '"1"'}
        )
        assert gone.status_code == 204, gone.text
        assert (await agent.get(f"{API}/pages/{made['id']}")).status_code == 404
        again = await _create(agent, _publish())
        assert again.status_code == 201, again.text
        assert again.json()["item"]["id"] != made["id"]
        assert again.json()["item"]["version"] == 1


class TestProvenance:
    async def test_the_change_log_carries_the_device_and_the_reported_session(
        self, agent: httpx.AsyncClient, async_db_session
    ) -> None:
        made = (await _create(agent, _publish(sha="a" * 40))).json()["item"]
        await agent.patch(
            f"{API}/pages/{made['id']}",
            json={
                "source_repo": REPO,
                "source_path": PATH,
                "source_sha": "b" * 40,
                "body_md": "changed",
            },
            headers={"If-Match": '"1"'},
        )
        rows = await _log(async_db_session)
        assert [(r.action, r.source) for r in rows] == [
            ("create", "api"),
            ("update", "api"),
        ]
        assert all(r.via_device == DEVICE for r in rows)
        assert all(r.via_session == SESSION for r in rows)

        served = (
            await agent.get(
                f"{API}/change-log",
                params={"resource": "pages", "record_id": made["id"], "source": "api"},
            )
        ).json()["entries"]
        assert [e["action"] for e in served] == ["update", "create"]
        assert {e["via_device"] for e in served} == {str(DEVICE)}
        assert {e["via_session"] for e in served} == {SESSION}

        none_from_ui = (
            await agent.get(
                f"{API}/change-log", params={"resource": "pages", "source": "ui"}
            )
        ).json()["entries"]
        assert none_from_ui == []

    @pytest.mark.parametrize(
        "session", ["not-a-uuid", SESSION.upper(), f"{SESSION}x", ""]
    )
    async def test_a_malformed_session_is_ignored_never_refused(
        self, async_db_session, coord, verified_devices, session: str
    ) -> None:
        async with _client(_app(async_db_session), session=session) as client:
            response = await _create(client, _publish())
        assert response.status_code == 201, response.text
        assert response.json()["item"]["via_session"] is None
        rows = await _log(async_db_session)
        assert rows[-1].via_session is None
        assert rows[-1].via_device == DEVICE

    async def test_a_page_read_serves_who_wrote_its_current_version(
        self, async_db_session, coord, verified_devices, owner
    ) -> None:
        """A device publishes; a person then edits. The read follows the
        CURRENT version: the device's line goes when the person's edit lands."""
        from app.api.deps import current_active_user_optional

        async with _client(_app(async_db_session)) as client:
            made = (await _create(client, _publish())).json()["item"]
            read = (await client.get(f"{API}/pages/{made['id']}")).json()["item"]
            assert (read["via_device"], read["via_session"]) == (str(DEVICE), SESSION)
            listed = (await client.get(f"{API}/pages")).json()["items"]
            assert (listed[0]["via_device"], listed[0]["via_session"]) == (
                str(DEVICE),
                SESSION,
            )

        from app.overview.permissions import OverviewCaller, get_overview_caller

        person = _app(async_db_session)
        person.dependency_overrides[current_active_user_optional] = lambda: owner
        person.dependency_overrides[get_overview_caller] = lambda: OverviewCaller(
            tenant_id=TENANT_T, roles=("admin",)
        )
        async with _client(person, token=None, session=None) as client:
            edited = await client.patch(
                f"{API}/pages/{made['id']}",
                json={"body_md": "edited by hand"},
                headers={"If-Match": '"1"'},
            )
            assert edited.status_code == 200, edited.text
            assert edited.json()["item"]["via_device"] is None
            read = (await client.get(f"{API}/pages/{made['id']}")).json()["item"]
            assert (read["via_device"], read["via_session"]) == (None, None)


# ===========================================================================
# Every other device-admitted overview write
# ===========================================================================


def _estimate_body() -> dict[str, Any]:
    """A baseline estimate with two consecutive phases."""
    return {
        "name": "Plan",
        "purpose": "budget",
        "is_baseline": True,
        "content": {
            "roles": [],
            "phases": [
                {
                    "code": "A0",
                    "name": "Phase A0",
                    "planned_start": "2026-01-05",
                    "planned_end": "2026-01-30",
                    "gate_criteria": "Gate A0 demonstrated",
                },
                {
                    "code": "A1",
                    "name": "Phase A1",
                    "planned_start": "2026-02-02",
                    "planned_end": "2026-02-27",
                    "gate_criteria": "Gate A1 demonstrated",
                },
            ],
        },
    }


class TestDeviceWritesBeyondPages:
    """Estimates, milestones and phase progress admit a device exactly as
    pages do (``editing_roles``), and every write says which device and which
    reported session made it."""

    @staticmethod
    def _attributed(rows: list[Any]) -> bool:
        return bool(rows) and all(
            r.via_device == DEVICE and r.via_session == SESSION for r in rows
        )

    async def test_a_device_creates_and_revises_an_estimate(
        self, agent: httpx.AsyncClient, async_db_session
    ) -> None:
        made = await agent.post(f"{API}/estimates", json=_estimate_body())
        assert made.status_code == 201, made.text
        estimate = made.json()["item"]
        revised = await agent.patch(
            f"{API}/estimates/{estimate['id']}",
            json={"notes": "Priced by the publishing agent."},
            headers={"If-Match": '"1"'},
        )
        assert revised.status_code == 200, revised.text
        assert revised.json()["item"]["version"] == 2
        rows = await _rows(async_db_session, "estimates")
        assert [r.action for r in rows] == ["create", "update"]
        assert self._attributed(rows)

    async def test_a_device_creates_revises_and_deletes_a_milestone(
        self, agent: httpx.AsyncClient, async_db_session
    ) -> None:
        made = await agent.post(
            f"{API}/milestones",
            json={"title": "Pilot live", "target_date": "2026-03-02"},
        )
        assert made.status_code == 201, made.text
        milestone = made.json()["item"]
        moved = await agent.patch(
            f"{API}/milestones/{milestone['id']}",
            json={"target_date": "2026-03-09"},
            headers={"If-Match": '"1"'},
        )
        assert moved.status_code == 200, moved.text
        gone = await agent.delete(
            f"{API}/milestones/{milestone['id']}", headers={"If-Match": '"2"'}
        )
        assert gone.status_code == 204, gone.text
        rows = await _rows(async_db_session, "milestones")
        assert [r.action for r in rows] == ["create", "update", "delete"]
        assert self._attributed(rows)

    async def test_a_device_records_a_phase_gate(
        self, agent: httpx.AsyncClient, async_db_session
    ) -> None:
        made = await agent.post(f"{API}/estimates", json=_estimate_body())
        assert made.status_code == 201, made.text
        phase_id = made.json()["item"]["content"]["phases"][0]["id"]
        recorded = await agent.patch(
            f"{API}/phase-progress/{phase_id}",
            json={"gate_status": "passed", "gate_decided_at": "2026-01-30"},
            headers={"If-Match": '"1"'},
        )
        assert recorded.status_code == 200, recorded.text
        assert recorded.json()["item"]["gate_status"] == "passed"
        rows = await _rows(async_db_session, "phase_progress")
        assert [r.action for r in rows] == ["update"]
        assert self._attributed(rows)

    async def test_a_viewer_device_writes_none_of_them(
        self, async_db_session, coord: FakeCoord, verified_devices
    ) -> None:
        async with _client(_app(async_db_session), token=VIEWER_TOKEN) as viewer:
            estimate = await viewer.post(f"{API}/estimates", json=_estimate_body())
            milestone = await viewer.post(
                f"{API}/milestones",
                json={"title": "Pilot live", "target_date": "2026-03-02"},
            )
        for response in (estimate, milestone):
            assert response.status_code == 403, response.text
            assert response.json()["detail"]["error"] == "not_permitted"


class TestCostLedgerDeviceWrites:
    """The cost ledger (categories, recurring costs and cost entries) is
    ``editing_roles`` content (operator decision 2026-11-01: agents enter the
    project's costs): a device reads and writes it exactly as its owning user
    would, every write is change-logged against the device, and a device whose
    user may not edit is refused. A person's own write is unchanged."""

    _RESOURCES = ("cost_categories", "recurring_costs", "cost_entries")
    #: A harmless edit per resource (a category has no ``notes``).
    _EDITS: dict[str, dict[str, Any]] = {
        "cost-categories": {"description": "edited"},
        "recurring-costs": {"notes": "edited"},
        "cost-entries": {"notes": "edited"},
    }

    @staticmethod
    def _bodies(category_id: str) -> dict[str, dict[str, Any]]:
        return {
            "cost-categories": {"name": "Cloud"},
            "recurring-costs": {
                "name": "Build server",
                "amount_micros": 40_000_000,
                "currency": "EUR",
                "start_date": "2026-01-10",
                "category_id": category_id,
            },
            "cost-entries": {
                "incurred_on": "2026-10-20",
                "description": "Spare SSD",
                "amount_micros": 89_000_000,
                "currency": "EUR",
                "category_id": category_id,
            },
        }

    @staticmethod
    def _person(db: AsyncSession, owner: Any) -> httpx.AsyncClient:
        """The owner signed in as a person (their cookie; coord's operator
        door answers admin of TENANT_T), with no device bearer at all."""
        from app.api.deps import current_active_user_optional

        app = _app(db)
        app.dependency_overrides[current_active_user_optional] = lambda: owner
        return _client(app, token=None, cookie=COGNITO_COOKIE)

    async def _seed(self, db: AsyncSession, owner: Any) -> dict[str, dict[str, Any]]:
        """One record per ledger resource, written by the person."""
        made: dict[str, dict[str, Any]] = {}
        async with self._person(db, owner) as person:
            category = await person.post(
                f"{API}/cost-categories", json={"name": "Hardware"}
            )
            assert category.status_code == 201, category.text
            made["cost-categories"] = category.json()["item"]
            bodies = self._bodies(made["cost-categories"]["id"])
            for path in ("recurring-costs", "cost-entries"):
                response = await person.post(f"{API}/{path}", json=bodies[path])
                assert response.status_code == 201, response.text
                made[path] = response.json()["item"]
        return made

    async def test_a_device_reads_the_ledger_and_is_offered_its_edit(
        self, async_db_session, coord: FakeCoord, verified_devices, owner
    ) -> None:
        made = await self._seed(async_db_session, owner)
        async with _client(_app(async_db_session)) as device:
            for path, record in made.items():
                listed = await device.get(f"{API}/{path}")
                assert listed.status_code == 200, listed.text
                assert [i["id"] for i in listed.json()["items"]] == [record["id"]]
                assert listed.json()["can_edit"] is True
                one = await device.get(f"{API}/{path}/{record['id']}")
                assert one.status_code == 200, one.text
                assert one.json()["can_edit"] is True
            summary = await device.get(f"{API}/costs/summary")
            assert summary.status_code == 200, summary.text
            catalog = (await device.get(f"{API}/resources")).json()
        by_name = {r["name"]: r for r in catalog["resources"]}
        for name in self._RESOURCES:
            assert by_name[name]["can_edit"] is True, name

    async def test_an_admin_device_creates_updates_and_deletes_the_ledger(
        self, async_db_session, coord: FakeCoord, verified_devices, owner
    ) -> None:
        async with _client(_app(async_db_session)) as device:
            category = await device.post(
                f"{API}/cost-categories", json={"name": "Hardware"}
            )
            assert category.status_code == 201, category.text
            made = {"cost-categories": category.json()["item"]}
            bodies = self._bodies(made["cost-categories"]["id"])
            for path in ("recurring-costs", "cost-entries"):
                created = await device.post(f"{API}/{path}", json=bodies[path])
                assert created.status_code == 201, created.text
                made[path] = created.json()["item"]
            for path, record in made.items():
                edited = await device.patch(
                    f"{API}/{path}/{record['id']}",
                    json=self._EDITS[path],
                    headers={"If-Match": '"1"'},
                )
                assert edited.status_code == 200, edited.text
                # The device acts as its owning user.
                item = edited.json()["item"]
                assert item["created_by"] == item["updated_by"] == owner.email
            # Children before the category they reference.
            for path in ("cost-entries", "recurring-costs", "cost-categories"):
                gone = await device.delete(
                    f"{API}/{path}/{made[path]['id']}", headers={"If-Match": '"2"'}
                )
                assert gone.status_code == 204, gone.text
            served = (
                await device.get(
                    f"{API}/change-log", params={"resource": "cost_entries"}
                )
            ).json()["entries"]
        # Every write is attributed to the device it came through.
        for name in self._RESOURCES:
            rows = await _rows(async_db_session, name)
            assert [r.action for r in rows] == ["create", "update", "delete"], name
            assert all(r.via_device == DEVICE for r in rows), name
        assert [e["action"] for e in served] == ["delete", "update", "create"]
        assert {e["via_device"] for e in served} == {str(DEVICE)}

    async def test_a_viewer_device_writes_nothing_to_the_ledger(
        self, async_db_session, coord: FakeCoord, verified_devices, owner
    ) -> None:
        made = await self._seed(async_db_session, owner)
        logged = {
            name: len(await _rows(async_db_session, name)) for name in self._RESOURCES
        }
        bodies = self._bodies(made["cost-categories"]["id"])
        attempts: list[httpx.Response] = []
        async with _client(_app(async_db_session), token=VIEWER_TOKEN) as viewer:
            for path, record in made.items():
                item = f"{API}/{path}/{record['id']}"
                attempts += [
                    await viewer.post(f"{API}/{path}", json=bodies[path]),
                    await viewer.patch(
                        item, json=self._EDITS[path], headers={"If-Match": '"1"'}
                    ),
                    await viewer.delete(item, headers={"If-Match": '"1"'}),
                ]
                listed = await viewer.get(f"{API}/{path}")
                assert listed.json()["can_edit"] is False
        assert len(attempts) == 9
        for response in attempts:
            assert response.status_code == 403, response.text
            assert response.json()["detail"]["error"] == "not_permitted"
        for name in self._RESOURCES:
            assert len(await _rows(async_db_session, name)) == logged[name], name

    async def test_a_person_still_writes_the_ledger(
        self, async_db_session, coord: FakeCoord, verified_devices, owner
    ) -> None:
        made = await self._seed(async_db_session, owner)
        async with self._person(async_db_session, owner) as person:
            for path, record in made.items():
                edited = await person.patch(
                    f"{API}/{path}/{record['id']}",
                    json=self._EDITS[path],
                    headers={"If-Match": '"1"'},
                )
                assert edited.status_code == 200, edited.text
            # Children before the category they reference.
            for path in ("cost-entries", "recurring-costs", "cost-categories"):
                gone = await person.delete(
                    f"{API}/{path}/{made[path]['id']}", headers={"If-Match": '"2"'}
                )
                assert gone.status_code == 204, gone.text
        for name in self._RESOURCES:
            rows = await _rows(async_db_session, name)
            assert [r.action for r in rows] == ["create", "update", "delete"], name
            assert all(r.via_device is None for r in rows), name
        assert coord.calls_to("/coord/devices/me/memberships") == []
        assert verified_devices.calls == []  # type: ignore[attr-defined]


# ===========================================================================
# The spend agent door — ``spend_admin`` admits an admin's paired device
# (plan 2026-10-03-provider-reported-spend-collection-alerts-and-mobile;
# coord finding 548c4034-ec90-46a1-8378-4de2be102487)
# ===========================================================================

SPEND = f"{API}/spend"


class TestSpendAgentDoor:
    """Vendors, spend rules and import tokens are ``spend_admin``: an admin's
    device writes them, every write names the device, an operator's device
    is refused, and the settings stay person-only."""

    async def test_an_admin_device_configures_spend_end_to_end(
        self, agent: httpx.AsyncClient, async_db_session
    ) -> None:
        vendor = await agent.post(
            f"{SPEND}/vendors",
            json={
                "name": "GitHub",
                "category": "source_hosting",
                "connector": "github_billing",
                "connector_config": {"org": "example-org"},
            },
        )
        assert vendor.status_code == 201, vendor.text
        vendor_id = vendor.json()["item"]["id"]

        rule = await agent.post(
            f"{SPEND}/rules",
            json={
                "vendor_id": vendor_id,
                "monthly_ceiling_micros": 750_000_000,
                "mtd_thresholds_pct": [50, 75, 90, 100],
                "daily_abs_micros": 50_000_000,
            },
        )
        assert rule.status_code == 201, rule.text

        minted = await agent.post(
            f"{SPEND}/import-tokens", json={"name": "fleet importer"}
        )
        assert minted.status_code == 201, minted.text
        token, token_id = minted.json()["token"], minted.json()["id"]
        assert (await agent.get(f"{SPEND}/import-tokens")).status_code == 200
        revoked = await agent.delete(f"{SPEND}/import-tokens/{token_id}")
        assert revoked.status_code == 204, revoked.text

        for resource, actions in (
            ("vendors", ["create"]),
            ("spend_rules", ["create"]),
            ("spend_import_tokens", ["create", "delete"]),
        ):
            rows = await _rows(async_db_session, resource)
            assert [r.action for r in rows] == actions, resource
            assert all(r.via_device == DEVICE for r in rows), resource
            assert all(r.via_session == SESSION for r in rows), resource
            # The token's value is never audited, only its read shape.
            assert all(token not in repr((r.before, r.after)) for r in rows)

    async def test_the_catalog_offers_spend_edits_to_an_admin_device(
        self, agent: httpx.AsyncClient
    ) -> None:
        catalog = (await agent.get(f"{API}/resources")).json()
        by_name = {r["name"]: r for r in catalog["resources"]}
        assert by_name["vendors"]["can_edit"] is True
        assert by_name["spend_rules"]["can_edit"] is True
        assert by_name["settings"]["can_edit"] is False

    async def test_an_operator_device_is_refused_every_spend_write(
        self, async_db_session, coord: FakeCoord, verified_devices
    ) -> None:
        async with _client(_app(async_db_session), token=OPERATOR_TOKEN) as device:
            vendor = await device.post(
                f"{SPEND}/vendors", json={"name": "X", "category": "other"}
            )
            token = await device.post(f"{SPEND}/import-tokens", json={"name": "t"})
            listed = await device.get(f"{SPEND}/import-tokens")
        for response in (vendor, token, listed):
            assert response.status_code == 403, response.text
            assert _code(response) == "not_permitted"
        assert await _rows(async_db_session, "vendors") == []
        assert await _rows(async_db_session, "spend_import_tokens") == []

    async def test_editing_roles_does_not_widen_spend_admin(
        self, async_db_session, coord: FakeCoord, verified_devices
    ) -> None:
        """A project whose editing_roles admits ``operator`` still keeps spend
        configuration admin-only."""
        from app.models.overview import OverviewSettings

        async_db_session.add(
            OverviewSettings(tenant_id=TENANT_T, editing_roles=["admin", "operator"])
        )
        await async_db_session.commit()
        async with _client(_app(async_db_session), token=OPERATOR_TOKEN) as device:
            vendor = await device.post(
                f"{SPEND}/vendors", json={"name": "X", "category": "other"}
            )
        assert vendor.status_code == 403, vendor.text
        assert _code(vendor) == "not_permitted"

    async def test_an_admin_device_still_cannot_touch_the_settings(
        self, agent: httpx.AsyncClient
    ) -> None:
        response = await agent.put(
            f"{API}/settings", json={"editing_roles": ["admin", "operator"]}
        )
        assert response.status_code == 403, response.text
        assert _code(response) == "device_not_supported_for_project_admin"

    async def test_a_superuser_device_without_admin_gets_no_staff_bypass(
        self, async_db_session, coord: FakeCoord, verified_devices, owner
    ) -> None:
        owner.is_superuser = True
        await async_db_session.commit()
        async with _client(_app(async_db_session), token=OPERATOR_TOKEN) as device:
            vendor = await device.post(
                f"{SPEND}/vendors", json={"name": "X", "category": "other"}
            )
            token = await device.post(f"{SPEND}/import-tokens", json={"name": "t"})
        for response in (vendor, token):
            assert response.status_code == 403, response.text
            assert _code(response) == "not_permitted"

    async def test_an_unbound_tenant_is_refused_on_the_spend_doors(
        self, async_db_session, coord: FakeCoord, verified_devices
    ) -> None:
        async with _client(_app(async_db_session), tenant=TENANT_T2) as device:
            vendor = await device.post(
                f"{SPEND}/vendors", json={"name": "X", "category": "other"}
            )
            token = await device.post(f"{SPEND}/import-tokens", json={"name": "t"})
        for response in (vendor, token):
            assert response.status_code == 403, response.text
            assert _code(response) == "tenant_not_bound"

    async def test_a_team_members_device_reads_spend_configuration(
        self, async_db_session, coord: FakeCoord, verified_devices
    ) -> None:
        """A device is its user: a team member who reads spend configuration
        in a browser reads it through their device too (no longer refused
        outright as it was under ``project_admin``)."""
        async with _client(_app(async_db_session), token=OPERATOR_TOKEN) as device:
            vendors = await device.get(f"{SPEND}/vendors")
            rules = await device.get(f"{SPEND}/rules")
        assert vendors.status_code == 200, vendors.text
        assert rules.status_code == 200, rules.text
