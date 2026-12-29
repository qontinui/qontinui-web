"""Unit tests for the memory API's tenant principal resolution.

``get_memory_tenant`` (app/api/v1/endpoints/memory.py) accepts three
credential shapes — device JWT, coord service token, Cognito operator —
and is fail-closed: 401 with no credential, 403 when the credential is
valid but resolves to no tenant. Tenant NEVER comes from the request.

All coord/JWKS/Cognito interactions are mocked — no network, no DB.
"""

from __future__ import annotations

import asyncio
import base64
import json
import time
from collections.abc import Iterable
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID, uuid4

import jwt as pyjwt
import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi import HTTPException
from fastapi.security import HTTPAuthorizationCredentials
from fastapi_users_db_sqlalchemy import SQLAlchemyUserDatabase
from pydantic import AliasChoices, AliasPath, BaseModel, Field, ValidationError

from app.api.v1.endpoints import memory as memory_ep
from app.auth.cognito_user import (
    CognitoAuthError,
    verify_cognito_token_and_resolve_user,
)
from app.auth.config import get_jwt_strategy
from app.models.user import User
from app.schemas.memory import MemoryQueryRequest, MemoryRecordIn, SupersedeRequest
from app.services import cognito_jwks
from app.services.cognito_jwks import (
    CognitoJWKSClient,
    CognitoJWKSUnavailableError,
)
from app.services.coord_jwks import (
    CoordJWKSClient,
    CoordJWKSUnavailableError,
    CoordTokenExpiredError,
    CoordTokenForeignIssuerError,
    CoordTokenInvalidError,
    CoordTokenNotYetValidError,
)


def _creds(token: str = "some-bearer") -> HTTPAuthorizationCredentials:
    return HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)


def _user(user_id: UUID) -> MagicMock:
    """A stand-in for the ``auth.users`` row ``_verify_device_jwt`` resolves.

    ``.id`` has to be a real UUID: the device arm now reads it onto the
    principal, and a bare ``MagicMock()`` would let an assertion on
    ``principal.user_id`` pass against an attribute that is itself a mock.
    """
    user = MagicMock()
    user.id = user_id
    return user


class _FakeUsersTable:
    """Stands in for ``auth.users`` inside a fake session.

    ``_existing_provenance`` resolves the coord-service arm's asserted
    ``user_id`` against the table its FK points at, so this module — which
    is deliberately DB-free — needs a substrate for it. The fake answers
    the one query that function issues, honouring membership, so the real
    function (its SQL parameters, its NULL handling, its degradation
    branches and its logging) is what runs.

    ``auth.users`` ALONE, deliberately. The device id is not resolved:
    ``coord.devices`` is coord's schema and web's read boundary is closed
    against it (``test_coord_schema_boundary_guard.py``), so the device
    claim rides through and a dangling one is degraded on the insert side
    by ``_write_degrading_dangling_provenance`` instead.
    """

    def __init__(self, users: set[UUID]) -> None:
        self._users = users

    async def execute(self, _stmt: object, params: dict[str, Any]) -> MagicMock:
        # The one place the boundary is asserted about RUNTIME behaviour
        # rather than about source text: `test_coord_schema_boundary_guard`
        # scans string literals, which a computed query would slip past.
        # This fake receives the real statement, so it can simply refuse
        # to serve a read of coord's schema.
        assert "coord." not in str(_stmt), (
            "the provenance lookup must not read coord's schema — web reads "
            "coord state over coord's HTTP API. Got: " + str(_stmt)
        )
        assert "device" not in str(_stmt).lower(), (
            "the provenance lookup resolves auth.users ONLY; the device id "
            "rides through and is degraded at INSERT. Got: " + str(_stmt)
        )
        raw = params["user_id"]
        value = UUID(raw) if raw is not None else None
        row = (
            SimpleNamespace(user_id=value)
            if value is not None and value in self._users
            else None
        )
        result = MagicMock()
        result.one_or_none.return_value = row
        return result

    async def __aenter__(self) -> _FakeUsersTable:
        return self

    async def __aexit__(self, *_exc: object) -> bool:
        return False


def _users_exist(
    monkeypatch: pytest.MonkeyPatch,
    *,
    users: Iterable[UUID] = (),
) -> None:
    """Make exactly ``users`` exist for the provenance lookup."""
    known_users = set(users)
    monkeypatch.setattr(
        "app.db.session.AsyncSessionLocal",
        lambda: _FakeUsersTable(known_users),
    )


def _mock_verify(monkeypatch: pytest.MonkeyPatch, result) -> AsyncMock:
    mock = (
        AsyncMock(side_effect=result)
        if isinstance(result, Exception)
        else AsyncMock(return_value=result)
    )
    monkeypatch.setattr(memory_ep.coord_jwks_client, "verify_token", mock)
    return mock


@pytest.mark.asyncio
async def test_no_credential_no_user_is_401() -> None:
    with pytest.raises(HTTPException) as exc:
        await memory_ep.get_memory_tenant(
            request=MagicMock(), user=None, credentials=None
        )
    assert exc.value.status_code == 401


@pytest.mark.asyncio
async def test_coord_service_token_resolves_tenant(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tenant_id = uuid4()
    device_id = uuid4()
    _mock_verify(
        monkeypatch,
        {
            "token_kind": "coord_service",
            "sub": "coord-memory-proxy",
            "tenant_id": str(tenant_id),
            "device_id": str(device_id),
        },
    )
    # No `user_id` claim, so `_existing_provenance` short-circuits and
    # opens no session at all; this stub is here only so that a regression
    # which DID query would hit the fake rather than a real engine.
    _users_exist(monkeypatch)
    principal = await memory_ep.get_memory_tenant(
        request=MagicMock(), user=None, credentials=_creds()
    )
    assert principal.tenant_id == tenant_id
    # Load-bearing: this is the assertion that catches the `user_id is
    # None` early return being mis-written as `return None, None`, which
    # would silently drop the device id on every unattributed call.
    assert principal.device_id == device_id
    assert principal.actor == "coord_service"


@pytest.mark.asyncio
async def test_coord_service_token_wrong_subject_is_401(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _mock_verify(
        monkeypatch,
        {
            "token_kind": "coord_service",
            "sub": "someone-else",
            "tenant_id": str(uuid4()),
        },
    )
    with pytest.raises(HTTPException) as exc:
        await memory_ep.get_memory_tenant(
            request=MagicMock(), user=None, credentials=_creds()
        )
    assert exc.value.status_code == 401


@pytest.mark.asyncio
async def test_coord_service_token_without_tenant_is_403(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _mock_verify(
        monkeypatch,
        {"token_kind": "coord_service", "sub": "coord-memory-proxy"},
    )
    with pytest.raises(HTTPException) as exc:
        await memory_ep.get_memory_tenant(
            request=MagicMock(), user=None, credentials=_creds()
        )
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_device_token_resolves_device_tenant(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tenant_id = uuid4()
    device_id = uuid4()
    device_claims = {
        "user_id": str(uuid4()),
        "device_id": str(device_id),
        "tenant_id": str(tenant_id),
    }
    # A coord-signed token that is NOT a service token routes to the
    # canonical device verification from app.api.deps.
    _mock_verify(monkeypatch, device_claims)
    monkeypatch.setattr(
        memory_ep,
        "_verify_device_jwt",
        AsyncMock(return_value=(device_claims, _user(UUID(device_claims["user_id"])))),
    )
    principal = await memory_ep.get_memory_tenant(
        request=MagicMock(), user=None, credentials=_creds()
    )
    assert principal.tenant_id == tenant_id
    assert principal.device_id == device_id
    assert principal.actor == "device"


@pytest.mark.asyncio
async def test_device_token_without_tenant_claim_is_403(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    device_claims = {"user_id": str(uuid4()), "device_id": str(uuid4())}
    _mock_verify(monkeypatch, device_claims)
    monkeypatch.setattr(
        memory_ep,
        "_verify_device_jwt",
        AsyncMock(return_value=(device_claims, _user(UUID(device_claims["user_id"])))),
    )
    with pytest.raises(HTTPException) as exc:
        await memory_ep.get_memory_tenant(
            request=MagicMock(), user=None, credentials=_creds()
        )
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_jwks_unavailable_is_503(monkeypatch: pytest.MonkeyPatch) -> None:
    _mock_verify(monkeypatch, CoordJWKSUnavailableError("cold start"))
    with pytest.raises(HTTPException) as exc:
        await memory_ep.get_memory_tenant(
            request=MagicMock(), user=None, credentials=_creds()
        )
    assert exc.value.status_code == 503


@pytest.mark.asyncio
async def test_operator_user_resolves_home_tenant(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tenant_id = uuid4()
    # Bearer is a Cognito token — coord JWKS rejects it, we fall through
    # to the operator path.
    _mock_verify(monkeypatch, CoordTokenInvalidError("not coord-signed"))
    identity = MagicMock()
    identity.home_tenant_id = tenant_id
    monkeypatch.setattr(
        memory_ep, "get_coord_identity", AsyncMock(return_value=identity)
    )
    principal = await memory_ep.get_memory_tenant(
        request=MagicMock(), user=MagicMock(), credentials=_creds()
    )
    assert principal.tenant_id == tenant_id
    assert principal.device_id is None
    assert principal.actor == "operator"


@pytest.mark.asyncio
async def test_operator_without_home_tenant_is_403(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _mock_verify(monkeypatch, CoordTokenInvalidError("not coord-signed"))
    identity = MagicMock()
    identity.home_tenant_id = None
    monkeypatch.setattr(
        memory_ep, "get_coord_identity", AsyncMock(return_value=identity)
    )
    with pytest.raises(HTTPException) as exc:
        await memory_ep.get_memory_tenant(
            request=MagicMock(), user=MagicMock(), credentials=_creds()
        )
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_unverifiable_bearer_and_no_user_is_401(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _mock_verify(monkeypatch, CoordTokenInvalidError("garbage"))
    with pytest.raises(HTTPException) as exc:
        await memory_ep.get_memory_tenant(
            request=MagicMock(), user=None, credentials=_creds()
        )
    assert exc.value.status_code == 401


class _BakedJWKSClient(CoordJWKSClient):
    """The real verifier over a JWKS held in memory (no fetch)."""

    def __init__(self, jwks: dict[str, Any]) -> None:
        super().__init__(coord_url="http://coord.test")
        self._baked = jwks

    async def _fetch_jwks(self) -> dict[str, Any]:
        return self._baked


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


@pytest.mark.asyncio
async def test_coords_kid_under_an_rs256_header_is_401_not_a_500(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Runs the REAL verifier, not a mock. A bearer naming RS256 in its
    header for coord's Ed25519 kid used to reach PyJWT, which raised a bare
    ``TypeError`` preparing the Ed25519 key for RS256: a 500 on every memory
    route. The verifier now takes the algorithm from the key, so the bearer
    is simply not coord-signed and, with no operator user, a 401."""
    private = Ed25519PrivateKey.generate()
    kid = "coord-ed25519-memory-test"
    jwk = {
        "kty": "OKP",
        "crv": "Ed25519",
        "use": "sig",
        "alg": "EdDSA",
        "kid": kid,
        "x": _b64url(private.public_key().public_bytes_raw()),
    }
    monkeypatch.setattr(
        memory_ep, "coord_jwks_client", _BakedJWKSClient({"keys": [jwk]})
    )
    now = int(time.time())
    token = pyjwt.encode(
        {"sub": "coord-memory-proxy", "token_kind": "coord_service", "iat": now},
        private,
        algorithm="EdDSA",
        headers={"kid": kid},
    )
    _, payload, signature = token.split(".")
    header = _b64url(json.dumps({"alg": "RS256", "kid": kid, "typ": "JWT"}).encode())

    with pytest.raises(HTTPException) as exc:
        await memory_ep.get_memory_tenant(
            request=MagicMock(),
            user=None,
            credentials=_creds(f"{header}.{payload}.{signature}"),
        )
    assert exc.value.status_code == 401


class _UnreachableJWKSClient(CoordJWKSClient):
    """The real verifier whose every key fetch fails, and is counted."""

    def __init__(self) -> None:
        super().__init__(coord_url="http://coord.test")
        self.fetches = 0

    async def _fetch_jwks(self) -> dict[str, Any]:
        self.fetches += 1
        raise CoordJWKSUnavailableError("coord does not answer")


@pytest.mark.asyncio
async def test_a_cognito_bearer_resolves_the_operator_while_coords_keys_are_unreachable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Runs the REAL verifier. Every bearer reaches it first, and a Cognito
    ``kid`` is one coord never mints, so it is refused before any key read and
    falls through to the operator path whether or not coord's key endpoint
    answers. It used to force a fetch, and answer 503 when that failed."""
    header = _b64url(
        json.dumps({"alg": "RS256", "kid": "aB3/cognito+pool+key="}).encode()
    )
    payload = _b64url(json.dumps({"token_use": "access"}).encode())
    client = _UnreachableJWKSClient()
    monkeypatch.setattr(memory_ep, "coord_jwks_client", client)
    tenant_id, user_id = uuid4(), uuid4()
    identity = MagicMock()
    identity.home_tenant_id = tenant_id
    monkeypatch.setattr(
        memory_ep, "get_coord_identity", AsyncMock(return_value=identity)
    )

    principal = await memory_ep.get_memory_tenant(
        request=MagicMock(),
        user=_user(user_id),
        credentials=_creds(f"{header}.{payload}.{_b64url(b'signature')}"),
    )

    assert principal.actor == "operator"
    assert principal.tenant_id == tenant_id
    assert principal.user_id == user_id
    assert client.fetches == 0


# ---------------------------------------------------------------------------
# A coord outage, seen from the door itself. The memory routes try the Cognito
# sign-in and then the coord verifier on every bearer, so both of these run the
# real clients behind the real dependencies.
# ---------------------------------------------------------------------------


class _SwitchableJWKSClient(_BakedJWKSClient):
    """The real verifier whose key endpoint can stop answering."""

    def __init__(self, jwks: dict[str, Any]) -> None:
        super().__init__(jwks)
        self.answers = True
        self.fetches = 0

    async def _fetch_jwks(self) -> dict[str, Any]:
        self.fetches += 1
        if not self.answers:
            raise CoordJWKSUnavailableError("coord does not answer")
        return await super()._fetch_jwks()


def _coord_service_token(tenant_id: UUID) -> tuple[str, dict[str, Any]]:
    """A service token coord would mint, and the key set that verifies it."""
    private = Ed25519PrivateKey.generate()
    kid = "coord-ed25519-outage-test"
    jwk = {
        "kty": "OKP",
        "crv": "Ed25519",
        "use": "sig",
        "alg": "EdDSA",
        "kid": kid,
        "x": _b64url(private.public_key().public_bytes_raw()),
    }
    now = int(time.time())
    token = pyjwt.encode(
        {
            "sub": "coord-memory-proxy",
            "token_kind": "coord_service",
            "tenant_id": str(tenant_id),
            "iat": now,
            "exp": now + 14_400,
        },
        private,
        algorithm="EdDSA",
        headers={"kid": kid},
    )
    return token, {"keys": [jwk]}


@pytest.mark.asyncio
async def test_a_device_bearer_keeps_resolving_after_coords_key_endpoint_stops(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The key set is fetched again while coord still answers, so a token keeps
    resolving after coord stops. A set left as first fetched would run out an
    hour later and refuse every device bearer until coord answered again."""
    skew = 0.0
    real_monotonic = time.monotonic
    monkeypatch.setattr(time, "monotonic", lambda: real_monotonic() + skew)
    tenant_id = uuid4()
    token, jwks = _coord_service_token(tenant_id)
    client = _SwitchableJWKSClient(jwks)
    monkeypatch.setattr(memory_ep, "coord_jwks_client", client)

    async def resolve() -> UUID:
        principal = await memory_ep.get_memory_tenant(
            request=MagicMock(), user=None, credentials=_creds(token)
        )
        # Let a fetch that runs behind the request finish.
        for _ in range(20):
            await asyncio.sleep(0)
        return principal.tenant_id

    assert await resolve() == tenant_id
    skew = 1_000.0
    assert await resolve() == tenant_id
    client.answers = False
    skew = 4_000.0  # past an hour since the first fetch, not since the second
    assert await resolve() == tenant_id


@pytest.mark.asyncio
async def test_device_bearers_share_one_fetch_while_coord_does_not_answer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Five requests at once, with no key set yet, ask coord once."""
    token, _ = _coord_service_token(uuid4())
    client = _UnreachableJWKSClient()
    monkeypatch.setattr(memory_ep, "coord_jwks_client", client)

    async def resolve() -> int:
        with pytest.raises(HTTPException) as exc:
            await memory_ep.get_memory_tenant(
                request=MagicMock(), user=None, credentials=_creds(token)
            )
        return exc.value.status_code

    assert await asyncio.gather(*(resolve() for _ in range(5))) == [503] * 5
    assert client.fetches == 1


class _CountingCognitoClient(CognitoJWKSClient):
    """The real Cognito verifier whose key fetches are counted and fail."""

    def __init__(self) -> None:
        super().__init__(
            issuer="https://cognito.test/pool", allowed_audiences=["client-id"]
        )
        self.fetches = 0

    async def _fetch_jwks(self) -> dict[str, Any]:
        self.fetches += 1
        raise CognitoJWKSUnavailableError("Cognito does not answer")


@pytest.mark.asyncio
async def test_a_device_bearer_starts_no_cognito_key_fetch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A coord ``kid`` is one Cognito never signs, so the sign-in try that runs
    before the device check costs no fetch and cannot wait on Cognito."""
    token, _ = _coord_service_token(uuid4())
    client = _CountingCognitoClient()
    monkeypatch.setattr(cognito_jwks, "cognito_jwks_client", client)

    with pytest.raises(CognitoAuthError):
        await verify_cognito_token_and_resolve_user(token, MagicMock())
    assert client.fetches == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("configured", [True, False])
async def test_a_device_bearer_resolves_whatever_state_cognito_is_in(
    monkeypatch: pytest.MonkeyPatch, configured: bool
) -> None:
    """A route that takes either family asks Cognito first. Neither unreadable
    Cognito keys nor a missing Cognito setup may refuse a device token there."""
    tenant_id = uuid4()
    token, jwks = _coord_service_token(tenant_id)
    client = _CountingCognitoClient()
    if not configured:
        monkeypatch.setattr(client, "_issuer", "")
    monkeypatch.setattr(cognito_jwks, "cognito_jwks_client", client)
    monkeypatch.setattr(memory_ep, "coord_jwks_client", _SwitchableJWKSClient(jwks))

    manager: Any = SimpleNamespace(user_db=SQLAlchemyUserDatabase(MagicMock(), User))
    user = await get_jwt_strategy().read_token(token, manager)
    assert user is None
    principal = await memory_ep.get_memory_tenant(
        request=MagicMock(), user=user, credentials=_creds(token)
    )
    assert principal.tenant_id == tenant_id


@pytest.mark.asyncio
async def test_cognito_bearers_share_one_fetch_while_cognito_does_not_answer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Five sign-ins at once, with no pool key yet, ask Cognito once."""
    header = _b64url(
        json.dumps({"alg": "RS256", "kid": "aB3/cognito+pool+key="}).encode()
    )
    payload = _b64url(json.dumps({"token_use": "access"}).encode())
    token = f"{header}.{payload}.{_b64url(b'signature')}"
    client = _CountingCognitoClient()
    monkeypatch.setattr(cognito_jwks, "cognito_jwks_client", client)

    async def resolve() -> int:
        with pytest.raises(HTTPException) as failure:
            await verify_cognito_token_and_resolve_user(token, MagicMock())
        return failure.value.status_code

    assert await asyncio.gather(*(resolve() for _ in range(5))) == [503] * 5
    assert client.fetches == 1


# ---------------------------------------------------------------------------
# WHICH coord failures fall through to Cognito, and which stop here.
#
# The fall-through is a PROBE: `get_memory_tenant` runs every bearer through
# the coord verifier purely to ask "is this coord-signed?", so a Cognito
# bearer necessarily fails it on the way to a SUCCESSFUL request. That makes
# swallowing the failure correct for the arms that prove nothing.
#
# It is NOT correct for the two arms reached only after the signature
# verified against a key this coord serves. Those prove the bearer IS
# coord-signed, so falling through reports a stale device JWT as the generic
# "Authentication required." — the same misdiagnosis the error split in
# `coord_jwks` exists to remove, just relocated one layer up.
#
# Each test below pins the SIDE of that line, and the two stopping tests pass
# `user=MagicMock()` deliberately: with an operator user present the
# fall-through path would otherwise SUCCEED, so a regression that reinstates
# it fails these tests loudly instead of silently downgrading a device
# caller to an operator principal.
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_expired_coord_token_is_401_naming_expiry_not_fallthrough(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An expired device JWT must say so, not fall through to Cognito.

    `CoordTokenExpiredError` is raised only after PyJWT verified the
    signature against a JWK this coord published, so the bearer is provably
    coord-signed and cannot also be a Cognito token. The presenter's remedy
    is to re-mint, which "Authentication required." does not convey.
    """
    _mock_verify(monkeypatch, CoordTokenExpiredError("token expired: ..."))
    identity = MagicMock()
    identity.home_tenant_id = uuid4()
    monkeypatch.setattr(
        memory_ep, "get_coord_identity", AsyncMock(return_value=identity)
    )

    with pytest.raises(HTTPException) as exc:
        await memory_ep.get_memory_tenant(
            request=MagicMock(), user=MagicMock(), credentials=_creds()
        )

    assert exc.value.status_code == 401
    assert exc.value.detail == "Device token has expired."


@pytest.mark.asyncio
async def test_not_yet_valid_coord_token_is_401_naming_clock_drift(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A not-yet-valid device JWT must point at clock drift.

    Same proof as the expired arm — the signature verified — but a different
    remedy, so it must not be collapsed into the expired message either.
    """
    _mock_verify(monkeypatch, CoordTokenNotYetValidError("token not yet valid: ..."))
    identity = MagicMock()
    identity.home_tenant_id = uuid4()
    monkeypatch.setattr(
        memory_ep, "get_coord_identity", AsyncMock(return_value=identity)
    )

    with pytest.raises(HTTPException) as exc:
        await memory_ep.get_memory_tenant(
            request=MagicMock(), user=MagicMock(), credentials=_creds()
        )

    assert exc.value.status_code == 401
    assert "clock drift" in exc.value.detail


@pytest.mark.asyncio
async def test_foreign_issuer_still_falls_through_to_the_operator_path(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The foreign-issuer arm MUST keep falling through.

    This is the regression guard on the narrowness of the two tests above.
    A Cognito bearer carries a Cognito `kid`, which is absent from coord's
    JWKS, so EVERY successful operator request lands in this arm first.
    Promoting it to a hard 401 alongside the expired/not-yet-valid arms
    would 401 the entire dashboard.
    """
    tenant_id = uuid4()
    _mock_verify(
        monkeypatch,
        CoordTokenForeignIssuerError(
            "no JWK with kid=...",
            coord_url="http://localhost:9870",
            token_kid="cognito-rsa-key-id",
            served_kids=["coord-ed25519-v1"],
        ),
    )
    identity = MagicMock()
    identity.home_tenant_id = tenant_id
    monkeypatch.setattr(
        memory_ep, "get_coord_identity", AsyncMock(return_value=identity)
    )

    principal = await memory_ep.get_memory_tenant(
        request=MagicMock(), user=MagicMock(), credentials=_creds()
    )

    assert principal.tenant_id == tenant_id
    assert principal.actor == "operator"


# ---------------------------------------------------------------------------
# Every failure class must be CONSCIOUSLY classified at this door.
#
# The handler above enumerates `(CoordTokenExpiredError,
# CoordTokenNotYetValidError)` by hand. That list is correct today and has no
# way to notice tomorrow: a fourth `CoordTokenInvalidError` subclass that also
# proves the bearer is coord-signed would silently fall through to Cognito and
# be answered "Authentication required." — reinstating exactly the defect this
# door was just fixed for, with no test failing.
#
# So the walk is over the HIERARCHY and the expectation table lives here. A new
# subclass fails this test until someone states which side of the line it is
# on, which is a judgement (does reaching this arm prove coord signed it?) that
# cannot be derived mechanically — but the PROMPT for it can be.
# ---------------------------------------------------------------------------

_STOPS_HERE = "stops"
_FALLS_THROUGH = "falls_through"

# What each class means at THIS door, and why.
_CLASSIFICATION = {
    # Reached before any signature check proved anything — a Cognito bearer
    # lands here on the way to a successful request.
    CoordTokenInvalidError: _FALLS_THROUGH,
    # Same: a Cognito `kid` is absent from coord's JWKS by construction.
    CoordTokenForeignIssuerError: _FALLS_THROUGH,
    # Reached only AFTER the signature verified against a coord-served key,
    # so the bearer is provably coord-signed and cannot also be Cognito.
    CoordTokenExpiredError: _STOPS_HERE,
    CoordTokenNotYetValidError: _STOPS_HERE,
}


def _instance(cls: type[CoordTokenInvalidError]) -> CoordTokenInvalidError:
    if cls is CoordTokenForeignIssuerError:
        return CoordTokenForeignIssuerError(
            "no JWK with kid=...",
            coord_url="http://localhost:9870",
            token_kid="cognito-rsa-key-id",
            served_kids=["coord-ed25519-v1"],
        )
    return cls("example")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "cls",
    [CoordTokenInvalidError, *CoordTokenInvalidError.__subclasses__()],
    ids=lambda c: c.__name__,
)
async def test_every_failure_class_is_classified_at_the_memory_door(
    cls: type, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Each class either stops with its reason named, or probes on to Cognito.

    A failure on the membership assertion below means a new failure class
    exists and nobody decided what the memory door should do with it. Decide,
    add the row, and wire the handler if it belongs on the stopping side.
    """
    assert cls in _CLASSIFICATION, (
        f"{cls.__name__} is a CoordTokenInvalidError subclass that "
        f"get_memory_tenant has never been told how to treat. Does reaching "
        f"this arm PROVE the bearer was coord-signed? If yes it must stop "
        f"here (add it to the handler); if no it must fall through so a "
        f"Cognito bearer still gets its turn."
    )

    tenant_id = uuid4()
    _mock_verify(monkeypatch, _instance(cls))
    identity = MagicMock()
    identity.home_tenant_id = tenant_id
    monkeypatch.setattr(
        memory_ep, "get_coord_identity", AsyncMock(return_value=identity)
    )

    if _CLASSIFICATION[cls] is _STOPS_HERE:
        with pytest.raises(HTTPException) as exc:
            await memory_ep.get_memory_tenant(
                request=MagicMock(), user=MagicMock(), credentials=_creds()
            )
        assert exc.value.status_code == 401
        # The whole point: the reason is NAMED, not flattened into the
        # generic no-credential message at the bottom of the function.
        assert exc.value.detail != "Authentication required."
    else:
        principal = await memory_ep.get_memory_tenant(
            request=MagicMock(), user=MagicMock(), credentials=_creds()
        )
        assert principal.actor == "operator"
        assert principal.tenant_id == tenant_id


# ---------------------------------------------------------------------------
# PROVENANCE FACETS — `MemoryPrincipal.user_id`
#
# Plan `2026-08-06-user-and-device-facets-on-memories-and-findings`, Phase 2
# (web half). SECURITY SURFACE: `user_id` is the key of the one read path
# that can return a row from a tenant other than the caller's
# (`applies_at='user'`, §6), so where it comes from is the security-critical
# line of the whole plan. It is resolved HERE, from a verified credential,
# and nowhere else.
#
# The tests below pin three things that are easy to break and silent when
# broken:
#
#   1. the device arm actually CARRIES the user it already resolves (it used
#      to bind it to `_device_user` and throw it away);
#   2. a coord-service token with no `user_id` claim is FAIL-SOFT — `None`,
#      never a 401. coord does not mint that claim yet, so a strict read here
#      would 401 every proxied memory write in the fleet. "A memory that
#      fails to save is worse than one that is coarsely scoped" (§4.1);
#   3. a coord-service token that DOES carry the claim yields it, which is
#      what coord's deferred half will start sending.
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_device_principal_carries_the_resolved_user(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The device arm stops discarding the user `_verify_device_jwt` resolved.

    This is the one arm on which the facet resolves today, and the user is
    free: `_verify_device_jwt` has already 401'd a token with no `user_id`
    claim, a malformed one, an unknown user or an inactive one, so by the
    time the principal is built the value is fully verified.
    """
    user_id = uuid4()
    device_claims = {
        "user_id": str(user_id),
        "device_id": str(uuid4()),
        "tenant_id": str(uuid4()),
    }
    _mock_verify(monkeypatch, device_claims)
    monkeypatch.setattr(
        memory_ep,
        "_verify_device_jwt",
        AsyncMock(return_value=(device_claims, _user(user_id))),
    )

    principal = await memory_ep.get_memory_tenant(
        request=MagicMock(), user=None, credentials=_creds()
    )

    assert principal.actor == "device"
    assert principal.user_id == user_id


@pytest.mark.asyncio
async def test_coord_service_token_without_user_claim_is_fail_soft(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """No `user_id` claim → `user_id is None`, and NOT a 401.

    This is today's live shape: coord's `MemoryProxyClaims` carries
    `{sub, token_kind, tenant_id, device_id, iat, exp}` and no user, so
    every proxied write lands here. Turning the absence into a rejection
    would take out `coord_memory_record` fleet-wide for a facet that is
    nice to have.
    """
    tenant_id, device_id = uuid4(), uuid4()
    _mock_verify(
        monkeypatch,
        {
            "token_kind": "coord_service",
            "sub": "coord-memory-proxy",
            "tenant_id": str(tenant_id),
            "device_id": str(device_id),
        },
    )
    _users_exist(monkeypatch)

    principal = await memory_ep.get_memory_tenant(
        request=MagicMock(), user=None, credentials=_creds()
    )

    assert principal.actor == "coord_service"
    assert principal.tenant_id == tenant_id
    assert principal.user_id is None


@pytest.mark.asyncio
async def test_coord_service_token_with_user_claim_carries_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A `user_id` CLAIM is honoured — the deferred coord half's wire shape.

    Once coord mints `user_id` into `MemoryProxyClaims`, this is the arm
    that starts resolving. It reads the VERIFIED claim, the same way
    `tenant_id` and `device_id` already do; nothing here reads the body.
    """
    user_id, device_id = uuid4(), uuid4()
    _mock_verify(
        monkeypatch,
        {
            "token_kind": "coord_service",
            "sub": "coord-memory-proxy",
            "tenant_id": str(uuid4()),
            "device_id": str(device_id),
            "user_id": str(user_id),
        },
    )
    _users_exist(monkeypatch, users=[user_id])

    principal = await memory_ep.get_memory_tenant(
        request=MagicMock(), user=None, credentials=_creds()
    )

    assert principal.user_id == user_id


@pytest.mark.asyncio
async def test_coord_service_user_that_does_not_exist_degrades_to_none(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A claimed `user_id` with no `auth.users` row is NULL, not a 500.

    `coord.memory_records.user_id REFERENCES auth.users(id)`, so a dangling
    id does not land a NULL — it raises `ForeignKeyViolation` and takes the
    whole write to a 500. On this arm the id is an unverified ASSERTION by
    coord, and coord carries its own operator-id keyspace, so "coord starts
    minting user_id and it is the wrong kind of id" would break every
    proxied memory write in the fleet at once.

    Shape is checked by `_claim_uuid`; EXISTENCE is checked here. The
    degradation is the plan's own rule: never reject a write for missing
    provenance (§4.1 item 3).
    """
    device_id = uuid4()
    _mock_verify(
        monkeypatch,
        {
            "token_kind": "coord_service",
            "sub": "coord-memory-proxy",
            "tenant_id": str(uuid4()),
            "device_id": str(device_id),
            # Well-formed, and names nobody.
            "user_id": str(uuid4()),
        },
    )
    _users_exist(monkeypatch, users=[])

    principal = await memory_ep.get_memory_tenant(
        request=MagicMock(), user=None, credentials=_creds()
    )

    assert principal.user_id is None
    # The device facet is not resolved here at all, so it rides through
    # untouched. Degrading the user must not disturb it.
    assert principal.device_id == device_id


@pytest.mark.asyncio
async def test_coord_service_device_is_not_resolved_here(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """`device_id` rides through this arm UNRESOLVED — read why before editing.

    Not an oversight and not a gap: `coord.devices` is coord's schema, and
    web's read boundary is closed against `coord.*`
    (`test_coord_schema_boundary_guard.py`, whose `READ_BOUNDARY_CLOSED`
    invariant is the empty set). Web reads coord state over coord's HTTP
    API, and putting that round trip on the fleet's hottest write path to
    pre-empt a check a raced deletion defeats anyway is a cost this arm
    declines — exactly as the device arm already did.

    So this arm now matches the device arm: the claimed `device_id` is
    carried verbatim onto the principal even when no such device exists.
    What makes that safe is the insert side —
    `_write_degrading_dangling_provenance` wraps every insert in a
    savepoint and retries unattributed on a provenance FK violation, for
    every arm — covered end-to-end over real Postgres by
    `test_provfacets_01_migration.py`'s
    `test_the_savepoint_fallback_lands_the_row_unattributed`.

    The USER column is still resolved here, and the asymmetry is the
    point: `auth.users` is web's OWN schema, and coord's user ids are the
    ones that could be systematically wrong (a different keyspace), which
    is the failure this lookup exists to make visible.
    """
    user_id = uuid4()
    # Bound rather than inlined: the assertion below is about this exact
    # id surviving, not merely about "something non-None" coming back.
    claimed_device_id = uuid4()
    _mock_verify(
        monkeypatch,
        {
            "token_kind": "coord_service",
            "sub": "coord-memory-proxy",
            "tenant_id": str(uuid4()),
            "device_id": str(claimed_device_id),
            "user_id": str(user_id),
        },
    )
    _users_exist(monkeypatch, users=[user_id])

    principal = await memory_ep.get_memory_tenant(
        request=MagicMock(), user=None, credentials=_creds()
    )

    assert principal.device_id == claimed_device_id, (
        "the coord-service arm must carry its claimed device_id verbatim — "
        "resolving it would breach web's closed read boundary against "
        "`coord.*`. A dangling id is degraded at INSERT, not here."
    )
    assert principal.user_id == user_id


@pytest.mark.asyncio
async def test_unresolvable_reference_table_degrades_rather_than_raise(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The lookup ITSELF failing must not fail the request either.

    The check exists to stop a provenance facet from killing a write. A
    version of it that raises when the reference table is unreachable
    would just move the outage rather than remove it, so every failure
    degrades the USER facet to unattributed.

    The device facet is untouched by this: it is never resolved on this
    arm (web's read boundary is closed against ``coord.*``), so an
    unreachable ``auth.users`` cannot make it any less trustworthy than
    it already is. It rides through and the insert side degrades it if it
    dangles.
    """

    def _explode() -> None:
        raise RuntimeError("reference table unreachable")

    claimed_device_id = uuid4()
    _mock_verify(
        monkeypatch,
        {
            "token_kind": "coord_service",
            "sub": "coord-memory-proxy",
            "tenant_id": str(uuid4()),
            "device_id": str(claimed_device_id),
            "user_id": str(uuid4()),
        },
    )
    monkeypatch.setattr("app.db.session.AsyncSessionLocal", _explode)

    principal = await memory_ep.get_memory_tenant(
        request=MagicMock(), user=None, credentials=_creds()
    )

    assert principal.actor == "coord_service"
    assert principal.user_id is None
    assert principal.device_id == claimed_device_id


@pytest.mark.asyncio
async def test_device_arm_does_not_pay_for_the_existence_lookup(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Pins a DELIBERATE ASYMMETRY, not an oversight — read why before editing.

    This arm skips `_existing_provenance` entirely, and the two facets are
    not in the same position:

    * `user_id` genuinely needs no check. `_verify_device_jwt` has ALREADY
      read and validated the `auth.users` row (it 401s a token whose user
      claim is missing, malformed, unknown or inactive), so re-reading it
      would buy nothing.
    * `device_id` is **as unverified as the coord-service arm's** —
      `_verify_device_jwt` never touches `coord.devices` — and it lands in
      the identical FK column. Leaving it unresolved is a cost decision
      taken with eyes open: this is the fleet's hottest write path, and a
      lookup here would add a session and a round trip to a check that a
      raced deletion defeats anyway.

    What makes that decision safe is NOT this test: it is
    `_write_degrading_dangling_provenance`, which wraps every insert in a
    savepoint and retries unattributed on a provenance FK violation, so a
    dangling `device_id` degrades the request's PROVENANCE rather than
    500ing the request — on this arm and every other. (Degraded to the
    whole REQUEST, not one row: provenance is request-level, so on the
    batch path every record in the call is written unattributed.) `test_provfacets_01_migration.py`
    proves that against real Postgres, including the constraint name the
    fallback matches on.

    So this test says "the lookup is scoped, and scoping it is correct"; it
    does not say "a dangling device_id cannot happen". "Make it uniform" is
    a plausible-looking future edit that would quietly double the
    per-request DB work of every runner memory call for a guarantee that is
    already made exactly, one layer down.
    """
    user_id, device_id = uuid4(), uuid4()
    device_claims = {
        "user_id": str(user_id),
        "device_id": str(device_id),
        "tenant_id": str(uuid4()),
    }
    _mock_verify(monkeypatch, device_claims)
    monkeypatch.setattr(
        memory_ep,
        "_verify_device_jwt",
        AsyncMock(return_value=(device_claims, _user(user_id))),
    )
    # Nothing exists in the users table. The `user_id` assertion below is
    # the discriminating one: if this arm consulted the table it would come
    # back None. (The device assertion cannot discriminate — nothing
    # resolves a device any more — but the fake now REFUSES a statement
    # mentioning a device, so a re-added lookup fails loudly there.)
    _users_exist(monkeypatch, users=[])

    principal = await memory_ep.get_memory_tenant(
        request=MagicMock(), user=None, credentials=_creds()
    )

    assert principal.user_id == user_id
    assert principal.device_id == device_id


@pytest.mark.asyncio
async def test_coord_service_token_with_malformed_user_claim_is_401(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A present-but-unparseable `user_id` is a 401, not a silent None.

    Fail-SOFT is about ABSENCE. A claim that is there and malformed is a
    broken minter, and `_claim_uuid` already treats `device_id` that way;
    swallowing it would attribute the record to nobody while reporting
    success.
    """
    _mock_verify(
        monkeypatch,
        {
            "token_kind": "coord_service",
            "sub": "coord-memory-proxy",
            "tenant_id": str(uuid4()),
            "user_id": "not-a-uuid",
        },
    )

    with pytest.raises(HTTPException) as exc:
        await memory_ep.get_memory_tenant(
            request=MagicMock(), user=None, credentials=_creds()
        )

    assert exc.value.status_code == 401


@pytest.mark.asyncio
async def test_operator_principal_carries_the_authenticated_user(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The operator arm attributes to the `auth.users` row it authenticated.

    Deliberately `user.id` and not `identity.operator_id`: `user_id` FKs to
    `auth.users(id)`, and coord's operator id is a different keyspace.
    """
    user_id = uuid4()
    _mock_verify(monkeypatch, CoordTokenInvalidError("not coord-signed"))
    identity = MagicMock()
    identity.home_tenant_id = uuid4()
    monkeypatch.setattr(
        memory_ep, "get_coord_identity", AsyncMock(return_value=identity)
    )

    principal = await memory_ep.get_memory_tenant(
        request=MagicMock(), user=_user(user_id), credentials=_creds()
    )

    assert principal.actor == "operator"
    assert principal.user_id == user_id


# ---------------------------------------------------------------------------
# THE PROHIBITION — provenance arrives as a verified claim or not at all.
#
# §6 requirement 5(b): a `user_id` accepted from a request body would let any
# device write or read any human's cross-tenant memory corpus. Every request
# model on this path is `extra="forbid"`, so the refusal is STRUCTURAL —
# there is no rejection to write, only a field not to declare.
#
# These tests exist because that protection is invisible: it is the ABSENCE
# of three field declarations, which nothing stops a future author from
# adding for convenience. They fail the moment one is added, which is the
# point at which someone has to argue for it.
#
# All THREE doors are enumerated in one place, because a model left out of
# the list is a door left open and nothing else in the suite would notice:
#
#   * `MemoryRecordIn`      — the write door.
#   * `MemoryQueryRequest`  — the READ half of the same hole: a honoured
#     `user_id` would let any holder of a device token select another
#     human's user-altitude rows across every tenant that human belongs to.
#   * `SupersedeRequest`    — also record-CREATING (the successor is a new
#     row, with this caller's provenance), so it is a third write door and
#     was missing from this list until the 2026-09-19 review.
# ---------------------------------------------------------------------------

_FORBIDDEN_PROVENANCE_KEYS = ("user_id", "device_id", "applies_at")

#: Each model with a minimal body that validates without the forbidden key.
_PROVENANCE_FORBIDDING_MODELS: tuple[tuple[type[BaseModel], dict[str, Any]], ...] = (
    (MemoryRecordIn, {"title": "t", "content": "c", "kind": "fact"}),
    (MemoryQueryRequest, {"query_text": "q"}),
    (SupersedeRequest, {"title": "t", "content": "c"}),
)

_MODEL_IDS = [m.__name__ for m, _ in _PROVENANCE_FORBIDDING_MODELS]


@pytest.mark.parametrize("key", _FORBIDDEN_PROVENANCE_KEYS)
@pytest.mark.parametrize(
    ("model", "minimal_body"), _PROVENANCE_FORBIDDING_MODELS, ids=_MODEL_IDS
)
def test_request_body_cannot_declare_provenance(
    model: type[BaseModel], minimal_body: dict[str, Any], key: str
) -> None:
    """Every memory request model must 422 a provenance key, not honour it."""
    body = {
        **minimal_body,
        key: str(uuid4()) if key != "applies_at" else "fleet",
    }
    with pytest.raises(ValidationError) as exc:
        model.model_validate(body)
    assert key in str(exc.value)


def _alias_strings(alias: object) -> set[str]:
    """Every wire key an `alias=` / `validation_alias=` value can accept.

    Pydantic v2 spells an alias FOUR ways and only one of them is a bare
    `str`. The 2026-09-19 review found this test reading
    `isinstance(alias, str)` and therefore blind to the two shapes a real
    author would reach for:

    * `AliasChoices("provenance_user", "user_id")` — accepts EITHER key,
      and its `.choices` may itself hold `AliasPath`s;
    * `AliasPath("user_id", 0)` — its FIRST segment is the top-level wire
      key, so a nested path still opens the door at the key this test
      cares about.

    The body-level test above would catch an aliased key on one of the
    three models it enumerates. This one is the belt to that braces — it
    reads the DECLARATION rather than a probe body, so it keeps working
    for a model added to `_PROVENANCE_FORBIDDING_MODELS` with no minimal
    body worth probing, and it names the offending alias in the failure
    instead of reporting only "no ValidationError raised". Reading one
    alias shape out of four made that second guarantee hollow.
    """
    if isinstance(alias, str):
        return {alias}
    if isinstance(alias, AliasPath):
        # Only the first segment is a top-level request key; the rest index
        # into it. `path` holds `str | int`.
        head = alias.path[0] if alias.path else None
        return {head} if isinstance(head, str) else set()
    if isinstance(alias, AliasChoices):
        out: set[str] = set()
        for choice in alias.choices:
            out |= _alias_strings(choice)
        return out
    return set()


def _generated_aliases(model: type[BaseModel], field_name: str) -> set[str]:
    """Wire keys an `alias_generator` in `model_config` would mint.

    A generator is the one way a forbidden key can appear on the wire with
    NOTHING on the field declaration to show for it — `alias_generator`
    lives in `model_config`, so a reviewer reading the field list sees a
    clean model. Both spellings are handled: a bare callable, and
    `AliasGenerator(alias=..., validation_alias=...)`.
    """
    generator = model.model_config.get("alias_generator")
    if generator is None:
        return set()
    out: set[str] = set()
    candidates: list[object] = []
    if callable(generator):
        candidates.append(generator)
    else:  # pydantic.AliasGenerator
        candidates.extend(
            fn
            for fn in (
                getattr(generator, "alias", None),
                getattr(generator, "validation_alias", None),
            )
            if callable(fn)
        )
    for fn in candidates:
        try:
            out |= _alias_strings(fn(field_name))  # type: ignore[operator]
        except Exception:  # pragma: no cover — a generator that rejects a name
            continue
    return out


def _accepted_wire_keys(model: type[BaseModel]) -> set[str]:
    """Every top-level request key ``model`` would bind to a field.

    Field names, plus every alias shape, plus anything a `model_config`
    `alias_generator` mints. Factored out of the test below so it can be
    exercised against a deliberately leaky model — an alias check nothing
    ever proves catching an alias is the same unfalsifiable guard it
    exists to replace.
    """
    keys = set(model.model_fields)
    for field_name, field in model.model_fields.items():
        keys |= _alias_strings(field.alias)
        keys |= _alias_strings(field.validation_alias)
        keys |= _generated_aliases(model, field_name)
    return keys


def test_no_schema_on_the_memory_write_path_declares_a_provenance_field() -> None:
    """Belt and braces: the field set itself, not just one rejected body.

    A future author could re-open the hole by relaxing `extra="forbid"` on
    one model while the others keep it, or by declaring the field under
    another NAME and binding it to the wire key with an alias —
    `provenance_user: UUID = Field(alias="user_id")` sails straight past a
    check on `model_fields`, because those are field names. So the alias
    set is checked too, and a leak in EITHER is the same open door.

    "The alias set" means all FOUR pydantic-v2 alias shapes plus a
    `model_config` `alias_generator`, not just the bare string this check
    read until the 2026-09-19 review — see `_alias_strings` for why
    `AliasChoices("provenance_user", "user_id")` is the realistic spelling
    and was sailing straight through.
    """
    for model, _minimal_body in _PROVENANCE_FORBIDDING_MODELS:
        assert model.model_config.get("extra") == "forbid", model.__name__
        leaked = _accepted_wire_keys(model) & set(_FORBIDDEN_PROVENANCE_KEYS)
        assert not leaked, (
            f"{model.__name__} accepts {sorted(leaked)} (as a field name or "
            f"an alias). Provenance is resolved server-side from a verified "
            f"credential (get_memory_tenant -> MemoryPrincipal) and must "
            f"never be accepted from a request body — plan "
            f"2026-08-06-user-and-device-facets-on-memories-and-findings "
            f"§6 requirement 1. A body-supplied user_id lets any device "
            f"read or write any human's cross-tenant memory corpus."
        )


def test_the_alias_check_catches_the_shapes_an_author_would_actually_use() -> None:
    """Mutation test for the guard above — it must FAIL on a leaky model.

    Until the 2026-09-19 review the guard flattened only a bare `str`
    alias, so `AliasChoices("provenance_user", "user_id")` — the realistic
    spelling, and the only one that lets a model accept BOTH its own field
    name and the forbidden wire key — sailed straight through a check whose
    docstring claimed to cover it. A guard that has never been shown to
    catch anything is indistinguishable from one that cannot.

    Each model below leaks `user_id` through a different alias shape and
    none of them declares a field with that NAME, so the field-name half of
    the check cannot be what notices.
    """

    class _ViaAliasChoices(BaseModel):
        model_config = {"extra": "forbid"}
        provenance_user: str | None = Field(
            default=None, validation_alias=AliasChoices("provenance_user", "user_id")
        )

    class _ViaPlainAlias(BaseModel):
        model_config = {"extra": "forbid"}
        provenance_user: str | None = Field(default=None, alias="user_id")

    class _ViaAliasPath(BaseModel):
        model_config = {"extra": "forbid"}
        provenance_user: str | None = Field(
            default=None, validation_alias=AliasPath("user_id", 0)
        )

    class _ViaAliasGenerator(BaseModel):
        model_config = {
            "extra": "forbid",
            "alias_generator": lambda name: (
                "user_id" if name == "provenance_user" else name
            ),
            "populate_by_name": True,
        }
        provenance_user: str | None = None

    for leaky in (
        _ViaAliasChoices,
        _ViaPlainAlias,
        _ViaAliasPath,
        _ViaAliasGenerator,
    ):
        assert "user_id" not in set(leaky.model_fields), leaky.__name__
        assert "user_id" in _accepted_wire_keys(leaky), (
            f"{leaky.__name__} binds the wire key 'user_id' to a field and "
            f"the guard did not see it — the guard is the shape of the "
            f"hole it is meant to close."
        )

    # ...and it must not cry wolf on a model that genuinely declares none.
    class _Clean(BaseModel):
        model_config = {"extra": "forbid"}
        title: str = ""

    assert not (_accepted_wire_keys(_Clean) & set(_FORBIDDEN_PROVENANCE_KEYS))
