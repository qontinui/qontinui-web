"""Tests for the device machine key (``dmk_``) mint + exchange endpoints.

Phase 3 of plan ``2026-07-02-runner-device-machine-key-cold-start.md`` (4b):

* ``POST /api/v1/devices/{id}/machine-credential/mint`` — **user bearer**,
  must own the device (403 otherwise); returns the plaintext ``dmk_`` once.
* ``POST /api/v1/devices/{id}/machine-credential/exchange`` — authed by the
  ``X-Device-Machine-Key`` header; asserts the credential's device matches the
  path (403 on mismatch); rides web's trusted service token to coord's
  service-mint and returns the device JWT. 503 when coord is disabled.
* ``get_authenticated_device_credential`` — the ``dmk_`` header auth dep:
  malformed/unknown => 401, revoked/expired => 403.

Unit posture (``tests/conftest.py``): TestClient with dependency overrides +
patched coord/CoordServiceAccountClient calls; the auth dep is exercised directly.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI, HTTPException, status
from fastapi.testclient import TestClient

from app.crud import device_machine_credential_crud as dmk_crud
from app.models.devenv import DeviceMachineCredential
from app.services import coord_device
from app.services.coord_service_account import coord_service_account
from app.services.device_machine_key_automint import SELF_MINT_RENEWAL_WINDOW

API_PREFIX = "/api/v1/devices"
_USER_ID = uuid4()
_DEVICE_ID = uuid4()


# ---------------------------------------------------------------------------
# Test app / fixtures
# ---------------------------------------------------------------------------


def _fake_db() -> MagicMock:
    db = MagicMock()
    db.commit = AsyncMock()
    return db


def _mock_user() -> MagicMock:
    user = MagicMock()
    user.id = _USER_ID
    user.is_active = True
    return user


@pytest.fixture(autouse=True)
def _device_credential_not_revoked():
    """Every credential door now reads ``coord.devices.credential_revoked_at``
    (plan ``2026-09-26-authenticate-and-perpetually-renew-a-specific-runner-
    from-qontinui-web`` Phase 4). These tests run against a mock session, so
    the read is stubbed to "not revoked"; the revoked arm is covered in
    ``test_devices_operator_credential_controls.py``. ``/mint`` and
    ``/self-mint`` re-read the deny through the locked anchor read just
    before writing the key; that read is stubbed to "no row" (not revoked)
    here, and tests that need an anchor patch it themselves."""
    from app.crud import device_crud

    with (
        patch.object(
            device_crud, "get_credential_revoked_at", AsyncMock(return_value=None)
        ),
        patch.object(
            device_crud, "get_credential_anchor", AsyncMock(return_value=None)
        ),
    ):
        yield


def _patch_enabled(*, enabled: bool = True):
    return patch.object(
        coord_service_account,
        "_admin_secret",
        "test-secret" if enabled else None,
    )


# ---------------------------------------------------------------------------
# get_authenticated_device_credential — the dmk_ header auth dependency
# ---------------------------------------------------------------------------


class TestAuthDependency:
    @pytest.mark.asyncio
    async def test_malformed_prefix_is_401(self) -> None:
        from app.api.v1.endpoints.devices import (
            get_authenticated_device_credential,
        )

        with pytest.raises(HTTPException) as exc:
            await get_authenticated_device_credential(
                x_device_machine_key="notdmk_abc", db=_fake_db()
            )
        assert exc.value.status_code == status.HTTP_401_UNAUTHORIZED

    @pytest.mark.asyncio
    async def test_unknown_key_is_401(self) -> None:
        from app.api.v1.endpoints.devices import (
            get_authenticated_device_credential,
        )

        with patch.object(dmk_crud, "get_by_key", AsyncMock(return_value=None)):
            with pytest.raises(HTTPException) as exc:
                await get_authenticated_device_credential(
                    x_device_machine_key="dmk_whatever", db=_fake_db()
                )
        assert exc.value.status_code == status.HTTP_401_UNAUTHORIZED

    @pytest.mark.asyncio
    async def test_revoked_key_is_403(self) -> None:
        from app.api.v1.endpoints.devices import (
            get_authenticated_device_credential,
        )

        cred = DeviceMachineCredential(
            device_id=_DEVICE_ID,
            dmk_hash="x",
            dmk_prefix="dmk_x",
            expires_at=datetime.now(UTC) + timedelta(days=1),
            revoked_at=datetime.now(UTC),
        )
        with patch.object(dmk_crud, "get_by_key", AsyncMock(return_value=cred)):
            with pytest.raises(HTTPException) as exc:
                await get_authenticated_device_credential(
                    x_device_machine_key="dmk_whatever", db=_fake_db()
                )
        assert exc.value.status_code == status.HTTP_403_FORBIDDEN

    @pytest.mark.asyncio
    async def test_expired_key_is_403(self) -> None:
        from app.api.v1.endpoints.devices import (
            get_authenticated_device_credential,
        )

        cred = DeviceMachineCredential(
            device_id=_DEVICE_ID,
            dmk_hash="x",
            dmk_prefix="dmk_x",
            expires_at=datetime.now(UTC) - timedelta(seconds=1),
        )
        with patch.object(dmk_crud, "get_by_key", AsyncMock(return_value=cred)):
            with pytest.raises(HTTPException) as exc:
                await get_authenticated_device_credential(
                    x_device_machine_key="dmk_whatever", db=_fake_db()
                )
        assert exc.value.status_code == status.HTTP_403_FORBIDDEN

    @pytest.mark.asyncio
    async def test_valid_key_returns_credential(self) -> None:
        from app.api.v1.endpoints.devices import (
            get_authenticated_device_credential,
        )

        cred = DeviceMachineCredential(
            device_id=_DEVICE_ID,
            dmk_hash="x",
            dmk_prefix="dmk_x",
            expires_at=datetime.now(UTC) + timedelta(days=1),
        )
        with patch.object(dmk_crud, "get_by_key", AsyncMock(return_value=cred)):
            got = await get_authenticated_device_credential(
                x_device_machine_key="dmk_whatever", db=_fake_db()
            )
        assert got is cred


# ---------------------------------------------------------------------------
# POST /{id}/machine-credential/mint — user bearer, must own the device
# ---------------------------------------------------------------------------


class TestMintEndpoint:
    def _app(self) -> FastAPI:
        from app.api.deps import get_async_db, get_current_active_user_async
        from app.api.v1.endpoints.devices import router

        app = FastAPI()
        app.dependency_overrides[get_current_active_user_async] = _mock_user
        app.dependency_overrides[get_async_db] = _fake_db
        app.include_router(router, prefix=API_PREFIX)
        return app

    def test_owner_gets_plaintext_once(self) -> None:
        client = TestClient(self._app())
        tenant_id = uuid4()
        cred = MagicMock()
        cred.dmk_prefix = "dmk_abcdef1234"
        cred.expires_at = datetime.now(UTC) + timedelta(days=60)

        with (
            patch.object(
                coord_device,
                "get_owned_device",
                AsyncMock(return_value={"tenant_id": str(tenant_id)}),
            ),
            patch.object(
                dmk_crud,
                "mint",
                AsyncMock(return_value=("dmk_the-plaintext-secret", cred)),
            ) as mock_mint,
        ):
            resp = client.post(f"{API_PREFIX}/{_DEVICE_ID}/machine-credential/mint")

        assert resp.status_code == 201, resp.text
        body = resp.json()
        assert body["device_machine_key"] == "dmk_the-plaintext-secret"
        assert body["prefix"] == "dmk_abcdef1234"
        # tenant resolved server-side from the owned coord row, owner from JWT.
        kwargs = mock_mint.call_args.kwargs
        assert kwargs["owner_user_id"] == _USER_ID
        assert kwargs["tenant_id"] == tenant_id
        # The owner's mint still rotates a usable key, but never over a
        # revoked one (a concurrent operator revoke must win).
        assert kwargs["refuse_if_revoked"] is True
        assert kwargs["refuse_if_usable_beyond"] is None

    def test_non_owner_gets_403(self) -> None:
        client = TestClient(self._app())
        with (
            patch.object(
                coord_device,
                "get_owned_device",
                AsyncMock(
                    side_effect=HTTPException(
                        status_code=status.HTTP_404_NOT_FOUND, detail="nope"
                    )
                ),
            ),
            patch.object(dmk_crud, "mint", AsyncMock()) as mock_mint,
        ):
            resp = client.post(f"{API_PREFIX}/{_DEVICE_ID}/machine-credential/mint")
        assert resp.status_code == 403
        mock_mint.assert_not_called()


# ---------------------------------------------------------------------------
# POST /{id}/machine-credential/exchange — dmk_ auth -> coord service-mint
# ---------------------------------------------------------------------------


class TestExchangeEndpoint:
    def _app(self, cred: DeviceMachineCredential) -> FastAPI:
        from app.api.deps import get_async_db
        from app.api.v1.endpoints.devices import (
            get_authenticated_device_credential,
            router,
        )

        app = FastAPI()
        app.dependency_overrides[get_authenticated_device_credential] = lambda: cred
        app.dependency_overrides[get_async_db] = _fake_db
        app.include_router(router, prefix=API_PREFIX)
        return app

    def _cred(self, device_id=_DEVICE_ID) -> DeviceMachineCredential:
        return DeviceMachineCredential(
            device_id=device_id,
            owner_user_id=_USER_ID,
            dmk_hash="x",
            dmk_prefix="dmk_x",
            expires_at=datetime.now(UTC) + timedelta(days=60),
        )

    def test_valid_exchange_returns_token(self) -> None:
        client = TestClient(self._app(self._cred()))
        with (
            _patch_enabled(),
            patch.object(dmk_crud, "bump_last_used", AsyncMock()) as mock_bump,
            patch.object(
                coord_service_account,
                "mint_device_token",
                AsyncMock(return_value=(200, {"token": "device-jwt-xyz"})),
            ) as mock_mint,
        ):
            resp = client.post(f"{API_PREFIX}/{_DEVICE_ID}/machine-credential/exchange")

        assert resp.status_code == 200, resp.text
        assert resp.json()["token"] == "device-jwt-xyz"
        mock_bump.assert_awaited_once()
        # web calls coord service-mint acting-for the credential owner.
        args = mock_mint.call_args.args
        assert args[0] == str(_USER_ID)
        assert args[1] == str(_DEVICE_ID)

    def test_exchange_reaches_coord_on_the_path_it_serves(self) -> None:
        """The coord client is real and only its transport is faked, so a wrong
        path fails here as it does in production: coord's 404 comes back as
        the exchange's."""

        def coord(request: httpx.Request) -> httpx.Response:
            if (request.method, request.url.path) == (
                "POST",
                f"/devices/{_DEVICE_ID}/service-mint",
            ):
                return httpx.Response(200, json={"token": "device-jwt-xyz"})
            return httpx.Response(404, json={"error": "no_such_route"})

        real = httpx.AsyncClient
        client = TestClient(self._app(self._cred()))
        with (
            _patch_enabled(),
            patch.object(coord_service_account, "_token", "service-jwt"),
            patch.object(coord_service_account, "_exp", 2**40),
            patch.object(dmk_crud, "bump_last_used", AsyncMock()),
            patch.object(
                httpx,
                "AsyncClient",
                lambda **kw: real(transport=httpx.MockTransport(coord), **kw),
            ),
        ):
            resp = client.post(f"{API_PREFIX}/{_DEVICE_ID}/machine-credential/exchange")

        assert resp.status_code == 200, resp.text
        assert resp.json()["token"] == "device-jwt-xyz"

    def test_device_mismatch_returns_403(self) -> None:
        # Credential is for a DIFFERENT device than the path => anti-forgery.
        other_device = uuid4()
        client = TestClient(self._app(self._cred(device_id=other_device)))
        with (
            _patch_enabled(),
            patch.object(dmk_crud, "bump_last_used", AsyncMock()) as mock_bump,
            patch.object(
                coord_service_account, "mint_device_token", AsyncMock()
            ) as mock_mint,
        ):
            resp = client.post(f"{API_PREFIX}/{_DEVICE_ID}/machine-credential/exchange")
        assert resp.status_code == 403
        mock_bump.assert_not_called()
        mock_mint.assert_not_called()

    def test_coord_disabled_returns_503(self) -> None:
        client = TestClient(self._app(self._cred()))
        with (
            _patch_enabled(enabled=False),
            patch.object(dmk_crud, "bump_last_used", AsyncMock()),
            patch.object(
                coord_service_account, "mint_device_token", AsyncMock()
            ) as mock_mint,
        ):
            resp = client.post(f"{API_PREFIX}/{_DEVICE_ID}/machine-credential/exchange")
        assert resp.status_code == 503
        mock_mint.assert_not_called()

    def test_coord_4xx_propagates_as_client_error(self) -> None:
        client = TestClient(self._app(self._cred()))
        with (
            _patch_enabled(),
            patch.object(dmk_crud, "bump_last_used", AsyncMock()),
            patch.object(
                coord_service_account,
                "mint_device_token",
                AsyncMock(return_value=(400, {"error": "device_not_paired"})),
            ),
        ):
            resp = client.post(f"{API_PREFIX}/{_DEVICE_ID}/machine-credential/exchange")
        assert resp.status_code == 400
        detail = resp.json()["detail"]
        assert detail["code"] == "coord_mint_rejected"
        # A `{"error": <code>}` refusal still names itself, with web's own
        # sentence because coord sent none.
        assert detail["coord_code"] == "device_not_paired"
        assert "coord_reason" not in detail
        assert detail["message"] == "Coord rejected the device-token mint."

    def test_coord_revoked_refusal_keeps_its_code_and_message(self) -> None:
        client = TestClient(self._app(self._cred()))
        with (
            _patch_enabled(),
            patch.object(dmk_crud, "bump_last_used", AsyncMock()),
            patch.object(
                coord_service_account,
                "mint_device_token",
                AsyncMock(
                    return_value=(
                        403,
                        {
                            "error": "device_credential_revoked",
                            "code": "device_credential_revoked",
                            "message": "revoked by an operator",
                        },
                    )
                ),
            ),
        ):
            resp = client.post(f"{API_PREFIX}/{_DEVICE_ID}/machine-credential/exchange")
        assert resp.status_code == 403
        detail = resp.json()["detail"]
        assert detail["coord_code"] == "device_credential_revoked"
        assert detail["message"] == "revoked by an operator"

    def test_coord_owner_not_member_reason_reaches_the_client(self) -> None:
        coord_message = (
            "this device's owner is no longer a member of the tenant this token "
            "is for, so it is not re-minted; a tenant admin must restore the "
            "owner's membership"
        )
        client = TestClient(self._app(self._cred()))
        with (
            _patch_enabled(),
            patch.object(dmk_crud, "bump_last_used", AsyncMock()),
            patch.object(
                coord_service_account,
                "mint_device_token",
                AsyncMock(
                    return_value=(
                        403,
                        {
                            "error": "owner_not_member",
                            "code": "owner_not_member",
                            "reason": "no_membership",
                            "message": coord_message,
                        },
                    )
                ),
            ),
        ):
            resp = client.post(f"{API_PREFIX}/{_DEVICE_ID}/machine-credential/exchange")
        assert resp.status_code == 403
        detail = resp.json()["detail"]
        assert detail["code"] == "coord_mint_rejected"
        assert detail["coord_code"] == "owner_not_member"
        assert detail["coord_reason"] == "no_membership"
        assert detail["message"] == coord_message

    @pytest.mark.parametrize(
        "coord_body",
        [
            # What `_post` makes of a non-JSON answer from anything before coord.
            {"error": "<html>403 Forbidden</html>"},
            # What coord's `authorize_service_mint` answers: prose, not a code.
            {"error": "service principal not authorized for device mint"},
            # What `_post` makes of an empty body.
            None,
        ],
    )
    def test_coord_4xx_with_no_code_keeps_web_s_own_refusal(
        self, coord_body: dict[str, str] | None
    ) -> None:
        client = TestClient(self._app(self._cred()))
        with (
            _patch_enabled(),
            patch.object(dmk_crud, "bump_last_used", AsyncMock()),
            patch.object(
                coord_service_account,
                "mint_device_token",
                AsyncMock(return_value=(403, coord_body)),
            ),
        ):
            resp = client.post(f"{API_PREFIX}/{_DEVICE_ID}/machine-credential/exchange")
        assert resp.status_code == 403
        assert resp.json()["detail"] == {
            "error": "coord_mint_rejected",
            "code": "coord_mint_rejected",
            "message": "Coord rejected the device-token mint.",
        }


# ---------------------------------------------------------------------------
# pair_cli auto-mint — every paired runner receives a dmk_ out-of-box
# ---------------------------------------------------------------------------


def _mock_httpx_response(status_code: int = 201, json_data=None) -> MagicMock:
    resp = MagicMock(spec=httpx.Response)
    resp.status_code = status_code
    resp.json.return_value = json_data
    resp.text = str(json_data) if json_data else ""
    return resp


_PAIR_TENANT = uuid4()


def _issued_device_jwt(tenant_id=_PAIR_TENANT) -> str:
    """A device JWT shaped like the one coord's pair-cli issues (the
    ``tenant_id`` claim is what pair-cli reads; the signature is not)."""
    import jwt as pyjwt

    claims = {"sub": f"device:{_DEVICE_ID}", "device_id": str(_DEVICE_ID)}
    if tenant_id is not None:
        claims["tenant_id"] = str(tenant_id)
    return pyjwt.encode(claims, "test-only-signing-key-32-bytes-long!", "HS256")


class TestPairCliAutoMint:
    """pair-cli runs the shared auto-mint against a mock session: the device
    anchor read is stubbed (``_anchor``) and coord's pair-cli answers with a
    device JWT whose ``tenant_id`` claim names the pairing tenant."""

    def _app(self) -> FastAPI:
        from app.api.deps import get_async_db, get_current_active_user_async
        from app.api.v1.endpoints.devices import router

        app = FastAPI()
        app.dependency_overrides[get_current_active_user_async] = _mock_user
        app.dependency_overrides[get_async_db] = _fake_db
        app.include_router(router, prefix=API_PREFIX)
        return app

    _BODY = {"device_id": str(_DEVICE_ID), "hostname": "spaceship"}

    def _pair(
        self,
        *,
        mint: AsyncMock,
        token: str | None = None,
        device_tenant=_PAIR_TENANT,
    ) -> tuple[httpx.Response, list[str]]:
        from app.crud import device_crud
        from app.services import device_machine_key_automint as automint_mod

        recorder = MagicMock()
        self.recorder = recorder
        anchor = device_crud.DeviceCredentialAnchor(
            tenant_id=device_tenant, credential_revoked_at=None
        )
        client = TestClient(self._app())
        with (
            _patch_enabled(),
            patch("app.services.coord_proxy.httpx.AsyncClient") as MockClient,
            patch.object(dmk_crud, "mint", mint),
            patch.object(
                device_crud, "get_credential_anchor", AsyncMock(return_value=anchor)
            ) as anchor_read,
            patch.object(automint_mod, "logger", recorder),
        ):
            instance = AsyncMock()
            instance.__aenter__ = AsyncMock(return_value=instance)
            instance.__aexit__ = AsyncMock(return_value=False)
            MockClient.return_value = instance
            instance.post.return_value = _mock_httpx_response(
                json_data={
                    "device_id": str(_DEVICE_ID),
                    "token": token if token is not None else _issued_device_jwt(),
                }
            )
            resp = client.post(
                f"{API_PREFIX}/pair-cli",
                json=self._BODY,
                headers={"Authorization": "Bearer cognito-tok"},
            )
        # pair-cli holds no pair-code lock, so it locks the device row.
        assert anchor_read.call_args.kwargs == {"lock_for_share": True}
        outcomes = [
            c.kwargs["outcome"]
            for c in recorder.info.call_args_list + recorder.warning.call_args_list
            if c.args and c.args[0] == "device_machine_key_automint"
        ]
        return resp, outcomes

    def test_pairing_returns_auto_minted_dmk(self) -> None:
        cred = MagicMock()
        cred.dmk_prefix = "dmk_abcdef1234"
        mint = AsyncMock(return_value=("dmk_auto-minted-secret", cred))
        resp, outcomes = self._pair(mint=mint)

        assert resp.status_code == 201, resp.text
        body = resp.json()
        assert body["device_machine_key"] == "dmk_auto-minted-secret"
        assert outcomes == ["minted"]
        # pair-cli lets the helper commit, so its minted line is post-commit.
        (minted_line,) = [
            c.kwargs
            for c in self.recorder.info.call_args_list
            if c.args and c.args[0] == "device_machine_key_automint"
        ]
        assert minted_line["committed"] is True
        kwargs = mint.call_args.kwargs
        assert kwargs["owner_user_id"] == _USER_ID
        assert kwargs["tenant_id"] == _PAIR_TENANT
        assert kwargs["refuse_if_revoked"] is True
        assert kwargs["refuse_if_usable_beyond"] == SELF_MINT_RENEWAL_WINDOW

    def test_mint_failure_does_not_break_pairing(self) -> None:
        resp, outcomes = self._pair(mint=AsyncMock(side_effect=RuntimeError("db down")))
        # Pairing still succeeds; the dmk_ is simply absent.
        assert resp.status_code == 201, resp.text
        assert resp.json()["device_machine_key"] is None
        assert outcomes == ["failed"]

    def test_a_usable_key_is_kept(self) -> None:
        resp, outcomes = self._pair(
            mint=AsyncMock(
                side_effect=dmk_crud.DeviceMachineKeyStillUsableError(_DEVICE_ID)
            )
        )
        assert resp.status_code == 201, resp.text
        assert resp.json()["device_machine_key"] is None
        assert outcomes == ["kept_usable_key"]

    def test_a_lost_insert_race_is_reported_as_such(self) -> None:
        resp, outcomes = self._pair(
            mint=AsyncMock(
                side_effect=dmk_crud.DeviceMachineKeyConcurrentMintError(_DEVICE_ID)
            )
        )
        assert resp.status_code == 201, resp.text
        assert resp.json()["device_machine_key"] is None
        assert outcomes == ["lost_insert_race"]

    def test_a_pairing_into_another_tenant_mints_nothing(self) -> None:
        """A pairing whose tenant is not the device's home tenant (a second
        tenant binding, or someone else's device) never touches its key."""
        mint = AsyncMock()
        resp, outcomes = self._pair(mint=mint, device_tenant=uuid4())
        assert resp.status_code == 201, resp.text
        assert resp.json()["token"]
        assert resp.json()["device_machine_key"] is None
        assert outcomes == ["foreign_tenant_key"]
        mint.assert_not_called()

    @pytest.mark.parametrize(
        "token",
        ["not-a-jwt", _issued_device_jwt(tenant_id=None)],
        ids=["unparseable", "no_tenant_claim"],
    )
    def test_an_unknown_pairing_tenant_mints_nothing(self, token: str) -> None:
        mint = AsyncMock()
        resp, outcomes = self._pair(mint=mint, token=token)
        assert resp.status_code == 201, resp.text
        assert resp.json()["device_machine_key"] is None
        assert outcomes == ["pairing_tenant_unknown"]
        mint.assert_not_called()

    def test_an_unknown_device_tenant_mints_nothing(self) -> None:
        mint = AsyncMock()
        resp, outcomes = self._pair(mint=mint, device_tenant=None)
        assert resp.status_code == 201, resp.text
        assert resp.json()["device_machine_key"] is None
        assert outcomes == ["device_tenant_unknown"]
        mint.assert_not_called()


# ---------------------------------------------------------------------------
# POST /{id}/machine-credential/self-mint — live PAIRED device JWT, own device
#
# Plan ``2026-09-24-runner-coord-credential-stranded-after-outage`` Phase 3.
# The auth dep (``deps.get_paired_device``) runs for real; only the JWKS
# verification (``deps._verify_device_jwt`` / ``coord_jwks_client``) and the
# DB reads are stubbed.
# ---------------------------------------------------------------------------


_TENANT_ID = uuid4()


def _device_claims(**overrides):
    claims = {
        "sub": f"device:{_DEVICE_ID}",
        "sub_type": "device",
        "device_id": str(_DEVICE_ID),
        "user_id": str(_USER_ID),
        "tenant_id": str(uuid4()),  # a slot tenant — must NOT be used
        "mint_provenance": "paired",
    }
    claims.update(overrides)
    return {k: v for k, v in claims.items() if v is not None}


class TestSelfMintEndpoint:
    _URL = f"{API_PREFIX}/{_DEVICE_ID}/machine-credential/self-mint"
    _AUTH = {"Authorization": "Bearer device-jwt"}

    def _app(self) -> FastAPI:
        from app.api.deps import get_async_db
        from app.api.v1.endpoints.devices import router

        app = FastAPI()
        app.dependency_overrides[get_async_db] = _fake_db
        app.include_router(router, prefix=API_PREFIX)
        return app

    def _served_app(self) -> FastAPI:
        """:meth:`_app` plus the production HTTP exception handler, for the
        tests that assert the served body (top-level ``error`` and the nested
        ``refusal``) rather than the bare ``detail``."""
        from starlette.exceptions import HTTPException as StarletteHTTPException

        from app.middleware.error_handler import http_exception_handler

        app = self._app()
        app.add_exception_handler(StarletteHTTPException, http_exception_handler)
        return app

    def _verify(self, claims):
        return patch(
            "app.api.deps._verify_device_jwt",
            AsyncMock(return_value=(claims, _mock_user())),
        )

    def _coord(
        self, *, status_code=200, json_data=None, get_side_effect=None, non_json=False
    ):
        """Mock coord's ``GET /coord/devices/:id/state`` at the HTTP layer
        (``httpx.AsyncClient`` inside ``app.services.coord_device``)."""
        patcher = patch("app.services.coord_device.httpx.AsyncClient")

        class _Ctx:
            def __enter__(ctx_self):
                MockClient = patcher.start()
                instance = AsyncMock()
                instance.__aenter__ = AsyncMock(return_value=instance)
                instance.__aexit__ = AsyncMock(return_value=False)
                MockClient.return_value = instance
                if get_side_effect is not None:
                    instance.get.side_effect = get_side_effect
                else:
                    body = (
                        json_data
                        if json_data is not None
                        else {
                            "device_id": str(_DEVICE_ID),
                            "tenant_id": str(_TENANT_ID),
                        }
                    )
                    resp = _mock_httpx_response(status_code=status_code, json_data=body)
                    if non_json:
                        resp.json.side_effect = ValueError("not json")
                    instance.get.return_value = resp
                ctx_self.get = instance.get
                return ctx_self

            def __exit__(ctx_self, *exc):
                patcher.stop()
                return False

        return _Ctx()

    def _mint(self):
        cred = MagicMock()
        cred.dmk_prefix = "dmk_selfmint12"
        cred.expires_at = datetime.now(UTC) + timedelta(days=60)
        return patch.object(
            dmk_crud,
            "mint",
            AsyncMock(return_value=("dmk_self-minted-secret", cred)),
        )

    def _mint_refusing(self, exc):
        return patch.object(dmk_crud, "mint", AsyncMock(side_effect=exc))

    def test_matching_live_device_jwt_mints(self) -> None:
        client = TestClient(self._app())
        with (
            self._verify(_device_claims()),
            self._coord() as coord,
            self._mint() as mock_mint,
        ):
            resp = client.post(self._URL, headers=self._AUTH)

        assert resp.status_code == 201, resp.text
        # coord /state was asked on the caller's own verified device JWT.
        url = coord.get.call_args.args[0]
        assert url.endswith(f"/coord/devices/{_DEVICE_ID}/state")
        headers = coord.get.call_args.kwargs["headers"]
        assert headers["Authorization"] == "Bearer device-jwt"
        body = resp.json()
        assert body["device_id"] == str(_DEVICE_ID)
        assert body["device_machine_key"] == "dmk_self-minted-secret"
        assert body["prefix"] == "dmk_selfmint12"
        assert body["expires_at"] is not None
        kwargs = mock_mint.call_args.kwargs
        assert kwargs["device_id"] == _DEVICE_ID
        assert kwargs["owner_user_id"] == _USER_ID
        # Tenant from coord /state (coord.devices.tenant_id), never the claim.
        assert kwargs["tenant_id"] == _TENANT_ID
        # Normal TTL: the helper does not override the crud default.
        assert "ttl_days" not in kwargs
        # Key-state guards are delegated to the locked read in dmk_crud.mint.
        assert kwargs["refuse_if_revoked"] is True
        assert kwargs["refuse_if_usable_beyond"] == timedelta(days=7)

    def test_still_usable_key_is_409_not_rotated(self) -> None:
        client = TestClient(self._app())
        with (
            self._verify(_device_claims()),
            self._coord(),
            self._mint_refusing(dmk_crud.DeviceMachineKeyStillUsableError(_DEVICE_ID)),
        ):
            resp = client.post(self._URL, headers=self._AUTH)
        assert resp.status_code == 409, resp.text
        assert resp.json()["detail"]["code"] == "machine_key_still_usable"

    def test_expired_device_jwt_is_401(self) -> None:
        from app.services.coord_jwks import CoordTokenExpiredError, coord_jwks_client

        client = TestClient(self._app())
        with (
            patch.object(
                coord_jwks_client,
                "verify_token",
                AsyncMock(side_effect=CoordTokenExpiredError("token expired")),
            ),
            self._mint() as mock_mint,
        ):
            resp = client.post(self._URL, headers=self._AUTH)
        assert resp.status_code == 401, resp.text
        mock_mint.assert_not_called()

    def test_no_auth_is_401(self) -> None:
        client = TestClient(self._app())
        with self._mint() as mock_mint:
            resp = client.post(self._URL)
        assert resp.status_code == 401, resp.text
        mock_mint.assert_not_called()

    def test_foreign_device_id_is_403(self) -> None:
        client = TestClient(self._app())
        other = uuid4()
        with (
            self._verify(_device_claims(device_id=str(other), sub=f"device:{other}")),
            self._coord(),
            self._mint() as mock_mint,
        ):
            resp = client.post(self._URL, headers=self._AUTH)
        assert resp.status_code == 403, resp.text
        assert resp.json()["detail"]["code"] == "device_mismatch"
        mock_mint.assert_not_called()

    @pytest.mark.parametrize("provenance", ["bootstrap", "unknown", None])
    def test_non_paired_provenance_is_403(self, provenance) -> None:
        client = TestClient(self._served_app())
        with (
            self._verify(_device_claims(mint_provenance=provenance)),
            self._coord(),
            self._mint() as mock_mint,
        ):
            resp = client.post(self._URL, headers=self._AUTH)
        assert resp.status_code == 403, resp.text
        body = resp.json()
        assert body["error"] == "device_token_provenance_refused"
        assert body["refusal"]["discriminator"] == "device_token_provenance_refused"
        assert body["refusal"]["next_action"]["kind"] == "pair_device"
        mock_mint.assert_not_called()

    @pytest.mark.parametrize("sub_type", ["agent", "attach_grant", "create_grant"])
    def test_non_device_principal_is_403(self, sub_type) -> None:
        # The anonymous /agents/credential mint names the device in ``sub``
        # but is an ``agent``; grants carry their SOURCE device_id.
        client = TestClient(self._served_app())
        with (
            self._verify(_device_claims(sub_type=sub_type)),
            self._coord(),
            self._mint() as mock_mint,
        ):
            resp = client.post(self._URL, headers=self._AUTH)
        assert resp.status_code == 403, resp.text
        body = resp.json()
        assert body["error"] == "not_a_device_principal"
        assert body["refusal"]["discriminator"] == "not_a_device_principal"
        mock_mint.assert_not_called()

    def test_coord_404_is_403_device_not_owned(self) -> None:
        client = TestClient(self._app())
        with (
            self._verify(_device_claims()),
            self._coord(status_code=404, json_data={"error": "no device"}),
            self._mint() as mock_mint,
        ):
            resp = client.post(self._URL, headers=self._AUTH)
        assert resp.status_code == 403, resp.text
        assert resp.json()["detail"]["code"] == "device_not_owned"
        mock_mint.assert_not_called()

    def test_coord_row_for_other_device_is_403_mismatch(self) -> None:
        client = TestClient(self._app())
        with (
            self._verify(_device_claims()),
            self._coord(
                json_data={"device_id": str(uuid4()), "tenant_id": str(_TENANT_ID)}
            ),
            self._mint() as mock_mint,
        ):
            resp = client.post(self._URL, headers=self._AUTH)
        assert resp.status_code == 403, resp.text
        assert resp.json()["detail"]["code"] == "device_mismatch"
        mock_mint.assert_not_called()

    @pytest.mark.parametrize(
        "exc",
        [
            httpx.TimeoutException("slow"),
            httpx.ConnectError("down"),
            httpx.ReadError("reset"),
            httpx.RemoteProtocolError("garbled"),
        ],
        ids=["timeout", "unreachable", "read_error", "protocol_error"],
    )
    def test_coord_transport_failure_is_503_and_mints_nothing(self, exc) -> None:
        client = TestClient(self._app())
        with (
            self._verify(_device_claims()),
            self._coord(get_side_effect=exc),
            self._mint() as mock_mint,
        ):
            resp = client.post(self._URL, headers=self._AUTH)
        assert resp.status_code == 503, resp.text
        assert resp.json()["detail"]["code"] == "coord_device_lookup_unavailable"
        mock_mint.assert_not_called()

    def test_coord_5xx_is_503_and_mints_nothing(self) -> None:
        client = TestClient(self._app())
        with (
            self._verify(_device_claims()),
            self._coord(status_code=500, json_data={"error": "boom"}),
            self._mint() as mock_mint,
        ):
            resp = client.post(self._URL, headers=self._AUTH)
        assert resp.status_code == 503, resp.text
        assert resp.json()["detail"]["code"] == "coord_device_lookup_unavailable"
        mock_mint.assert_not_called()

    @pytest.mark.parametrize("coord_status", [401, 403])
    def test_coord_refusing_the_token_is_403(self, coord_status) -> None:
        client = TestClient(self._app())
        with (
            self._verify(_device_claims()),
            self._coord(status_code=coord_status, json_data={"error": "auth"}),
            self._mint() as mock_mint,
        ):
            resp = client.post(self._URL, headers=self._AUTH)
        assert resp.status_code == 403, resp.text
        assert resp.json()["detail"]["code"] == "coord_refused_device_token"
        mock_mint.assert_not_called()

    @pytest.mark.parametrize(
        "json_data",
        [
            {"device_id": str(_DEVICE_ID)},
            {"device_id": str(_DEVICE_ID), "tenant_id": None},
            {"device_id": str(_DEVICE_ID), "tenant_id": "not-a-uuid"},
        ],
        ids=["missing", "null", "unparseable"],
    )
    def test_bad_tenant_id_is_502_malformed(self, json_data) -> None:
        client = TestClient(self._app())
        with (
            self._verify(_device_claims()),
            self._coord(json_data=json_data),
            self._mint() as mock_mint,
        ):
            resp = client.post(self._URL, headers=self._AUTH)
        assert resp.status_code == 502, resp.text
        assert resp.json()["detail"]["code"] == "coord_device_state_malformed"
        mock_mint.assert_not_called()

    def test_non_json_200_is_502_malformed(self) -> None:
        client = TestClient(self._app())
        with (
            self._verify(_device_claims()),
            self._coord(non_json=True),
            self._mint() as mock_mint,
        ):
            resp = client.post(self._URL, headers=self._AUTH)
        assert resp.status_code == 502, resp.text
        assert resp.json()["detail"]["code"] == "coord_device_state_malformed"
        mock_mint.assert_not_called()

    def test_non_object_200_is_502_malformed(self) -> None:
        client = TestClient(self._app())
        with (
            self._verify(_device_claims()),
            self._coord(json_data=["not", "an", "object"]),
            self._mint() as mock_mint,
        ):
            resp = client.post(self._URL, headers=self._AUTH)
        assert resp.status_code == 502, resp.text
        assert resp.json()["detail"]["code"] == "coord_device_state_malformed"
        mock_mint.assert_not_called()

    def test_only_the_header_token_is_forwarded_not_a_cookie(self) -> None:
        client = TestClient(self._app())
        client.cookies.set("access_token", "cognito-cookie-token")
        with (
            self._verify(_device_claims()) as verify,
            self._coord() as coord,
            self._mint(),
        ):
            resp = client.post(self._URL, headers=self._AUTH)
        assert resp.status_code == 201, resp.text
        # The verified token is the header one, and it is the one forwarded.
        assert verify.call_args.args[0] == "device-jwt"
        headers = coord.get.call_args.kwargs["headers"]
        assert headers["Authorization"] == "Bearer device-jwt"

    def test_coord_429_is_transient_503(self) -> None:
        client = TestClient(self._app())
        with (
            self._verify(_device_claims()),
            self._coord(status_code=429, json_data={"error": "slow down"}),
            self._mint() as mock_mint,
        ):
            resp = client.post(self._URL, headers=self._AUTH)
        assert resp.status_code == 503, resp.text
        assert resp.json()["detail"]["code"] == "coord_device_lookup_unavailable"
        mock_mint.assert_not_called()

    def test_coord_400_is_403_refused(self) -> None:
        client = TestClient(self._app())
        with (
            self._verify(_device_claims()),
            self._coord(status_code=400, json_data={"error": "bad"}),
            self._mint() as mock_mint,
        ):
            resp = client.post(self._URL, headers=self._AUTH)
        assert resp.status_code == 403, resp.text
        assert resp.json()["detail"]["code"] == "coord_refused_device_token"
        mock_mint.assert_not_called()

    @pytest.mark.parametrize("coord_status", [204, 302], ids=["204", "302"])
    def test_non_200_success_class_is_502_malformed(self, coord_status) -> None:
        # Even with a well-formed JSON row in the body, only 200 counts.
        client = TestClient(self._app())
        with (
            self._verify(_device_claims()),
            self._coord(status_code=coord_status),
            self._mint() as mock_mint,
        ):
            resp = client.post(self._URL, headers=self._AUTH)
        assert resp.status_code == 502, resp.text
        assert resp.json()["detail"]["code"] == "coord_device_state_malformed"
        mock_mint.assert_not_called()

    def test_revoked_key_is_not_reminted(self) -> None:
        client = TestClient(self._app())
        with (
            self._verify(_device_claims()),
            self._coord(),
            self._mint_refusing(dmk_crud.DeviceMachineKeyRevokedError(_DEVICE_ID)),
        ):
            resp = client.post(self._URL, headers=self._AUTH)
        assert resp.status_code == 403, resp.text
        assert resp.json()["detail"]["code"] == "device_machine_key_revoked"
