"""Tests for ``app.services.coord_jwks`` — coord device-JWT verifier.

These tests pin the EdDSA / Ed25519 verification path against
regression. Prior to this work the verifier used ``python-jose``, which
does not support EdDSA (no entry in ``ALGORITHMS.SUPPORTED``); coord
mints Ed25519 device-tokens so every WS handshake was closed with
``1008 POLICY_VIOLATION`` after a ``JWKError: Unable to find an
algorithm for key`` raised inside ``jwt.decode``. The PyJWT rewrite
materializes the JWK via ``PyJWK`` and decodes via ``cryptography``'s
``Ed25519PublicKey`` backend.

Test strategy: mint a JWT in-process with a fresh Ed25519 keypair,
serialize the public side into a coord-shaped JWKS, stub
``CoordJWKSClient._fetch_jwks`` to return it, then exercise
``verify_token``. No live coord required.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from types import ModuleType
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import httpx
import jwt as pyjwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
)
from jwt.algorithms import RSAAlgorithm, get_default_algorithms

from app.config.logging_config import sanitize_event_dict
from app.core.config import settings
from app.core.log_sanitizer import REDACTED_VALUE
from app.services import coord_jwks as coord_jwks_module
from app.services.coord_jwks import (
    _MAX_KID_CHARS,
    CoordJWKSClient,
    CoordJWKSUnavailableError,
    CoordTokenExpiredError,
    CoordTokenForeignIssuerError,
    CoordTokenInvalidError,
    CoordTokenNotYetValidError,
    describe_token_rejection,
    identity_mismatch_remedy_fields,
    token_rejection_examples,
    warn_if_device_coord_split,
)
from tests.services._jwks_key_matrix import (
    MALFORMED_JWKS_KEY_COUNT,
    malformed_jwks_keys,
)

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _b64url_no_pad(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _ed25519_keypair() -> tuple[Ed25519PrivateKey, dict[str, Any]]:
    """Mint an Ed25519 keypair + return (private, JWK-public).

    The JWK shape mirrors what ``qontinui-coord/src/jwt.rs::jwks_json``
    emits in production: ``kty: OKP``, ``crv: Ed25519``, ``alg: EdDSA``,
    ``use: sig``, ``kid``, base64url-no-pad ``x``.
    """
    private = Ed25519PrivateKey.generate()
    public_bytes = private.public_key().public_bytes_raw()
    jwk = {
        "kty": "OKP",
        "crv": "Ed25519",
        "use": "sig",
        "alg": "EdDSA",
        "kid": "coord-ed25519-v1",
        "x": _b64url_no_pad(public_bytes),
    }
    return private, jwk


def _thumbprint_kid(thumbprint: str) -> str:
    """Build a coord thumbprint-style kid from its hex half.

    Split so no test carries the full id as one literal — see the note at
    the foreign-issuer test for why.
    """
    return "coord-ed25519-" + thumbprint


def _mint_jwt(private: Ed25519PrivateKey, claims: dict[str, Any]) -> str:
    """Mint an Ed25519 JWT with the canonical coord header shape."""
    return pyjwt.encode(
        claims,
        private,
        algorithm="EdDSA",
        headers={"kid": "coord-ed25519-v1", "typ": "JWT"},
    )


def _coord_claims(*, exp_in: int = 14400, iat_offset: int = 0) -> dict[str, Any]:
    """Build a claim-set in the shape coord's ``issue_device`` emits."""
    now = int(time.time())
    return {
        "iss": "qontinui-coord",
        "sub": "device:c79a07d5-7e40-49b4-87fa-554c749f9644",
        "sub_type": "device",
        "device_id": "c79a07d5-7e40-49b4-87fa-554c749f9644",
        "user_id": "301df86c-3e75-49f9-a667-c15d4cd2ec4b",
        "scopes": {
            "git_push": [],
            "git_read": [],
            "merge_propose": False,
            "build_submit": False,
            "strategy_admin": False,
            "nats_subjects_pub": [],
            "nats_subjects_sub": [],
        },
        "iat": now + iat_offset,
        "exp": now + iat_offset + exp_in,
        "jti": "0192f5d4-1234-7abc-9def-fedcba987654",
    }


class _FakeClient(CoordJWKSClient):
    """Bypass the HTTP fetch — use a pre-baked JWKS in-process, and count
    the fetches."""

    def __init__(self, jwks: dict[str, Any]) -> None:
        super().__init__(coord_url="http://test")
        self._baked = jwks
        self.fetch_count = 0

    async def _fetch_jwks(self) -> dict[str, Any]:
        self.fetch_count += 1
        return self._baked


# ---------------------------------------------------------------------------
# Success paths
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_verify_eddsa_token_succeeds() -> None:
    """The canonical coord-issued EdDSA token verifies cleanly.

    Regression guard: prior to the PyJWT rewrite, this raised
    ``JWKError: Unable to find an algorithm for key`` because python-jose
    has no EdDSA support.
    """
    private, jwk = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": [jwk]})

    token = _mint_jwt(private, _coord_claims())
    claims = await client.verify_token(token)

    assert claims["iss"] == "qontinui-coord"
    assert claims["device_id"] == "c79a07d5-7e40-49b4-87fa-554c749f9644"
    assert claims["user_id"] == "301df86c-3e75-49f9-a667-c15d4cd2ec4b"
    assert claims["sub"] == "device:c79a07d5-7e40-49b4-87fa-554c749f9644"


@pytest.mark.asyncio
async def test_verify_iat_in_future_within_leeway_succeeds() -> None:
    """Clock-skew tolerance: a token issued ~5s in the future is accepted.

    Coord and web may run on different clocks; coord truncates ``iat``
    to whole seconds. The verifier carries a 30s leeway floor.
    """
    private, jwk = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": [jwk]})

    token = _mint_jwt(private, _coord_claims(iat_offset=5))
    claims = await client.verify_token(token)

    assert claims["iss"] == "qontinui-coord"


# ---------------------------------------------------------------------------
# Failure paths
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_verify_expired_token_rejected() -> None:
    private, jwk = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": [jwk]})

    # iat=1h ago, exp=10min ago — definitely outside leeway.
    token = _mint_jwt(private, _coord_claims(iat_offset=-3600, exp_in=3000))

    with pytest.raises(CoordTokenInvalidError) as exc_info:
        await client.verify_token(token)
    assert "expired" in str(exc_info.value).lower()


@pytest.mark.asyncio
async def test_verify_wrong_signature_rejected() -> None:
    """A token signed by a key NOT in the JWKS is rejected."""
    minter_private, _ = _ed25519_keypair()
    _, jwk_in_set = _ed25519_keypair()  # different keypair in the JWKS
    client = _FakeClient(jwks={"keys": [jwk_in_set]})

    token = _mint_jwt(minter_private, _coord_claims())

    with pytest.raises(CoordTokenInvalidError) as exc_info:
        await client.verify_token(token)
    assert "verification failed" in str(exc_info.value).lower()


@pytest.mark.asyncio
async def test_verify_missing_kid_rejected() -> None:
    """A token without a ``kid`` header can't be matched to a JWK."""
    private, jwk = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": [jwk]})

    token = pyjwt.encode(
        _coord_claims(),
        private,
        algorithm="EdDSA",
        headers={"typ": "JWT"},  # no kid
    )

    with pytest.raises(CoordTokenInvalidError) as exc_info:
        await client.verify_token(token)
    assert "kid" in str(exc_info.value).lower()


@pytest.mark.asyncio
async def test_verify_unknown_kid_rejected() -> None:
    """A token with a coord ``kid`` not present in the JWKS is rejected."""
    private, jwk = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": [jwk]})
    absent = _thumbprint_kid("0123456789abcdef")

    token = pyjwt.encode(
        _coord_claims(),
        private,
        algorithm="EdDSA",
        headers={"kid": absent, "typ": "JWT"},
    )

    with pytest.raises(CoordTokenForeignIssuerError) as exc_info:
        await client.verify_token(token)
    assert absent in str(exc_info.value)
    assert exc_info.value.served_kids == [jwk["kid"]]


@pytest.mark.asyncio
async def test_verify_malformed_token_rejected() -> None:
    private, jwk = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": [jwk]})

    with pytest.raises(CoordTokenInvalidError):
        await client.verify_token("not-a-jwt")


def _with_header_alg(token: str, alg: str) -> str:
    """``token`` with its header's ``alg`` replaced; payload and signature kept."""
    header, payload, signature = token.split(".")
    fields = json.loads(base64.urlsafe_b64decode(header + "=" * (-len(header) % 4)))
    fields["alg"] = alg
    return f"{_b64url_no_pad(json.dumps(fields).encode())}.{payload}.{signature}"


@pytest.mark.parametrize("alg", ["RS256", "ES256"])
@pytest.mark.asyncio
async def test_a_header_naming_another_algorithm_for_coords_key_is_invalid(
    alg: str,
) -> None:
    """The algorithm follows the key. Coord's Ed25519 kid under a header naming
    RS256 or ES256 used to reach PyJWT, which raised a bare ``TypeError``
    preparing the Ed25519 key for that algorithm: a 500 at every caller (the
    memory routes, the device dependency, the client-telemetry window) where a
    401 belongs."""
    private, jwk = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": [jwk]})
    token = _with_header_alg(_mint_jwt(private, _coord_claims()), alg)

    with pytest.raises(CoordTokenInvalidError) as exc_info:
        await client.verify_token(token)
    assert "verification failed" in str(exc_info.value).lower()


#: Bearers whose unverified header PyJWT cannot read, and the error its parse
#: raises for each: 50,000 unclosed ``[``, past every platform's C recursion
#: limit inside ``json.loads`` (a bare ``RecursionError`` in PyJWT 2.13, a
#: ``DecodeError`` in the locked 2.15), and a lone surrogate, which a JSON body
#: (the relay's grant) can carry and encoding refuses.
_HEADERS_PYJWT_CANNOT_READ = [
    pytest.param(
        f"{_b64url_no_pad(b'[' * 50_000)}.e30.c2ln", pyjwt.DecodeError, id="nested"
    ),
    pytest.param("\ud800.e30.c2ln", UnicodeEncodeError, id="lone-surrogate"),
]


@pytest.mark.parametrize(("token", "escapes_as"), _HEADERS_PYJWT_CANNOT_READ)
@pytest.mark.asyncio
async def test_a_header_pyjwt_cannot_read_is_invalid_and_names_no_family(
    token: str, escapes_as: type[Exception]
) -> None:
    """Each of these errors has left PyJWT's header parse unwrapped, and
    reached every caller as a 500: the client-telemetry window, which anyone can call,
    the device dependency, the memory routes, the overview's family check and
    the relay's grant. Each is a token that does not parse."""
    from app.services.coord_jwks import kid_outside_coord_family

    with pytest.raises(escapes_as):
        pyjwt.get_unverified_header(token)  # what the verifier must catch
    _, jwk = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": [jwk]})

    with pytest.raises(CoordTokenInvalidError) as exc_info:
        await client.verify_token(token)
    assert "header malformed" in str(exc_info.value)
    assert kid_outside_coord_family(token) is False


@pytest.mark.asyncio
async def test_a_header_error_pyjwt_echoes_is_capped_in_the_refusal() -> None:
    """PyJWT names an unsupported ``crit`` entry in its error whole, and the
    refusal's message, which callers log, carried that text: a caller chose the
    content and the size of a log write, as the kid could before it was capped.
    The text is cut at ``_MAX_HEADER_ERROR_CHARS``."""
    header = {"alg": "EdDSA", "typ": "JWT", "crit": ["crit-" + "x" * 5000]}
    token = f"{_b64url_no_pad(json.dumps(header).encode())}.e30.c2ln"
    with pytest.raises(pyjwt.InvalidTokenError, match="Unsupported critical"):
        pyjwt.get_unverified_header(token)  # what echoes the entry
    _, jwk = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": [jwk]})

    with pytest.raises(CoordTokenInvalidError) as exc_info:
        await client.verify_token(token)
    message = str(exc_info.value)
    assert message.startswith("token header malformed: Unsupported critical")
    assert "x" * 200 not in message
    cap = coord_jwks_module._MAX_HEADER_ERROR_CHARS
    assert len(message) <= len("token header malformed: ") + cap


@pytest.mark.asyncio
async def test_an_rs256_key_in_the_jwks_still_verifies_its_own_tokens() -> None:
    """The asymmetric cutover the allowlist keeps open: a JWKS key that names
    RS256 verifies an RS256 token, with no web-side change."""
    private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    jwk = RSAAlgorithm.to_jwk(private.public_key(), as_dict=True)
    jwk.update({"kid": "coord-rsa-v1", "alg": "RS256", "use": "sig"})
    client = _FakeClient(jwks={"keys": [jwk]})
    token = pyjwt.encode(
        _coord_claims(),
        private,
        algorithm="RS256",
        headers={"kid": "coord-rsa-v1", "typ": "JWT"},
    )

    claims = await client.verify_token(token)
    assert claims["sub_type"] == "device"


def _mutated_pem(private: rsa.RSAPrivateKey) -> bytes:
    """An RSA public key's PEM with CRLF line endings and extra whitespace: the
    same key to a PEM parser, other bytes to a check that looks for the PEM."""
    pem = private.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    return b" \r\n" + pem.replace(b"\n", b" \r\n") + b"\r\n "


def _hs256_token(secret: bytes, kid: str) -> str:
    """An HS256 token signed by hand, as an attacker would: ``pyjwt.encode``
    itself refuses a PEM as an HMAC secret."""
    header = _b64url_no_pad(json.dumps({"alg": "HS256", "kid": kid}).encode())
    payload = _b64url_no_pad(json.dumps(_coord_claims()).encode())
    signed = f"{header}.{payload}"
    signature = hmac.new(secret, signed.encode(), hashlib.sha256).digest()
    return f"{signed}.{_b64url_no_pad(signature)}"


@pytest.mark.asyncio
async def test_an_hs256_token_signed_with_an_rs256_public_key_is_refused() -> None:
    """Algorithm confusion against the served key (GHSA-ffc3-869f-jxw9's
    shape): the public key is public, so an HMAC keyed on its PEM proves
    nothing, however the PEM's whitespace is mutated."""
    private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    jwk = RSAAlgorithm.to_jwk(private.public_key(), as_dict=True)
    jwk.update({"kid": "coord-rsa-v1", "alg": "RS256", "use": "sig"})
    client = _FakeClient(jwks={"keys": [jwk]})

    with pytest.raises(CoordTokenInvalidError, match="token verification failed"):
        await client.verify_token(_hs256_token(_mutated_pem(private), "coord-rsa-v1"))


def test_the_locked_pyjwt_refuses_a_whitespace_mutated_pem_as_an_hmac_secret() -> None:
    """The library guard GHSA-ffc3-869f-jxw9 bypassed. ``algorithms`` admits
    both families here, the misuse the guard exists for; the verifiers above
    never do that."""
    pem = _mutated_pem(rsa.generate_private_key(public_exponent=65537, key_size=2048))

    with pytest.raises(pyjwt.InvalidKeyError):
        pyjwt.decode(_hs256_token(pem, "k"), pem, algorithms=["HS256", "RS256"])


def _private_signing_key(algorithm: str) -> Any:
    if algorithm == "RS256":
        return rsa.generate_private_key(public_exponent=65537, key_size=2048)
    if algorithm == "ES256":
        return ec.generate_private_key(ec.SECP256R1())
    return Ed25519PrivateKey.generate()


@pytest.mark.asyncio
@pytest.mark.parametrize("algorithm", ["RS256", "ES256", "EdDSA"])
async def test_a_jwks_key_that_carries_its_private_half_is_refused(
    algorithm: str,
) -> None:
    """A JWKS publishes public keys; this entry carries ``d`` too, and the
    token is signed with that very key. PyJWT's RSA verify cannot use the
    private key it loads (an ``AttributeError``, a 500 at every caller), and
    its EC and EdDSA verifies accept the token through the public half they
    derive. A key that is no longer secret proves nothing about who signed."""
    private = _private_signing_key(algorithm)
    jwk = get_default_algorithms()[algorithm].to_jwk(private, as_dict=True)
    assert "d" in jwk
    jwk.update({"kid": "coord-private", "alg": algorithm})
    client = _FakeClient(jwks={"keys": [jwk]})
    token = pyjwt.encode(
        _coord_claims(),
        private,
        algorithm=algorithm,
        headers={"kid": "coord-private", "typ": "JWT"},
    )

    with pytest.raises(CoordTokenInvalidError) as exc_info:
        await client.verify_token(token)
    assert "not a public key" in str(exc_info.value)


@pytest.mark.asyncio
async def test_a_jwks_key_coord_does_not_sign_with_is_refused() -> None:
    """An HMAC key in the JWKS verifies nothing: coord is a key-pair issuer."""
    secret = b"k" * 32
    jwk = {
        "kty": "oct",
        "k": _b64url_no_pad(secret),
        "kid": "coord-hmac",
        "alg": "HS256",
    }
    client = _FakeClient(jwks={"keys": [jwk]})
    token = pyjwt.encode(
        _coord_claims(), secret, algorithm="HS256", headers={"kid": "coord-hmac"}
    )

    with pytest.raises(CoordTokenInvalidError) as exc_info:
        await client.verify_token(token)
    assert "does not sign with" in str(exc_info.value)


@pytest.mark.parametrize(
    ("unusable", "raised_by"),
    [
        ({"kty": "OKP", "crv": "X25519", "x": "AAAA"}, "InvalidKeyError"),
        ({"kty": "ZZZ"}, "InvalidKeyError"),
        ({"kty": "OKP", "crv": "Ed25519", "x": "AAAA"}, "InvalidKeyError"),
        ({"kty": "RSA", "n": "AQAB", "e": "AQAB"}, "InvalidKeyError"),
        ({"kty": "OKP", "crv": "Ed25519", "x": "AAAA", "alg": "HS999"}, "PyJWKError"),
        (
            {"kty": "OKP", "crv": "Ed25519", "x": "AAAA", "alg": "none"},
            "NotImplementedError",
        ),
        ({"kty": "OKP", "crv": "Ed25519", "x": "AAAA", "alg": ["EdDSA"]}, "TypeError"),
        ({"kty": "oct"}, "KeyError"),
    ],
)
@pytest.mark.asyncio
async def test_a_jwks_key_no_token_can_verify_with_is_invalid(
    unusable: dict[str, Any], raised_by: str
) -> None:
    """Each error PyJWK raises for a key it cannot use is a refusal of the
    token, never the 500 an uncaught ``InvalidKeyError``,
    ``NotImplementedError``, ``TypeError`` or ``KeyError`` would be at every
    caller."""
    private, _ = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": [{**unusable, "kid": "coord-unusable"}]})
    token = pyjwt.encode(
        _coord_claims(),
        private,
        algorithm="EdDSA",
        headers={"kid": "coord-unusable", "typ": "JWT"},
    )

    with pytest.raises(CoordTokenInvalidError) as exc_info:
        await client.verify_token(token)
    assert "JWK materialization failed" in str(exc_info.value)
    assert type(exc_info.value.__cause__).__name__ == raised_by


@pytest.mark.asyncio
async def test_no_malformed_jwks_key_raises_past_verify_token() -> None:
    """Each key type with one field set to each JSON value in turn (810 keys),
    and each RSA and EC key with both of its key-material fields set to every
    pair of those values (867 more), down to the EC point check: every one is
    a refusal of the token. An error that escaped ``verify_token`` would be a
    500 at every caller, and the list above names the errors PyJWK raises; this
    sweep is what says a key PyJWK cannot load raises nothing ``verify_token``
    does not catch. A key it does load, carrying its private half, is the test
    above's."""
    private, _ = _ed25519_keypair()
    token = pyjwt.encode(
        _coord_claims(),
        private,
        algorithm="EdDSA",
        headers={"kid": "coord-sweep", "typ": "JWT"},
    )
    keys = malformed_jwks_keys()
    assert len(keys) == MALFORMED_JWKS_KEY_COUNT
    escaped: list[tuple[dict[str, Any], str]] = []
    for key in keys:
        client = _FakeClient(jwks={"keys": [{**key, "kid": "coord-sweep"}]})
        try:
            await client.verify_token(token)
        except CoordTokenInvalidError:
            continue
        except Exception as exc:  # noqa: BLE001 - what the sweep looks for
            escaped.append((key, type(exc).__name__))
        else:
            escaped.append((key, "verified"))
    assert escaped == []


@pytest.mark.asyncio
@pytest.mark.parametrize("keys", [None, "coord-ed25519-v1", 7, {"kid": "coord-x"}])
async def test_a_jwks_whose_keys_is_no_array_is_unavailable_every_time(
    keys: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A set whose ``keys`` is no array is no JWK Set, so the fetch failed:
    every caller answers it as an unavailable JWKS, and nothing is cached. The
    failure is remembered for 10 s, after which the next request fetches again.
    Before, a ``null`` ``keys`` was cached as the fetch logged its size, and the
    second request's key lookup raised ``TypeError``: a 500 for the rest of the
    TTL."""
    fake = _FakeMonotonic()
    monkeypatch.setattr(time, "monotonic", fake)
    private, _ = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": keys})
    token = _mint_jwt(private, _coord_claims())
    for _ in range(2):
        with pytest.raises(CoordJWKSUnavailableError, match="'keys' is not an array"):
            await client.verify_token(token)
    assert client.fetch_count == 1

    fake.advance(10)
    with pytest.raises(CoordJWKSUnavailableError, match="'keys' is not an array"):
        await client.verify_token(token)
    assert client.fetch_count == 2


@pytest.mark.asyncio
async def test_a_jwks_entry_that_is_no_object_is_dropped_and_the_rest_still_verify() -> (
    None
):
    """RFC 7517 section 5 has a reader ignore a JWK it cannot use. An entry
    that is not an object is dropped: a token whose key is among the other
    entries verifies, and a token whose key is not is refused as foreign,
    never a 500. Before, the key lookup read each entry with ``.get`` and
    raised ``AttributeError`` at the first that was not an object."""
    private, jwk = _ed25519_keypair()
    _, other_jwk = _ed25519_keypair()
    other_jwk["kid"] = "coord-ed25519-another"
    junk: list[Any] = [None, "coord-ed25519-v1", 7, ["coord-ed25519-v1"], True]
    token = _mint_jwt(private, _coord_claims())

    claims = await _FakeClient(jwks={"keys": [*junk, jwk, *junk]}).verify_token(token)
    assert claims["iss"] == "qontinui-coord"

    with pytest.raises(CoordTokenForeignIssuerError):
        await _FakeClient(jwks={"keys": [*junk, other_jwk]}).verify_token(token)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "keys", [[], [None, "x"], [{}]], ids=["empty", "no-object", "no-kid"]
)
async def test_a_jwks_with_no_usable_key_is_unavailable(keys: list[Any]) -> None:
    """coord always serves its own key, so a set without one is a failed
    fetch. Before, it was cached, and every token was refused as foreign."""
    private, _ = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": keys})

    with pytest.raises(CoordJWKSUnavailableError, match="no usable key") as raised:
        await client.verify_token(_mint_jwt(private, _coord_claims()))

    assert f"url={client._jwks_url} entries={len(keys)}" in str(raised.value)


@pytest.mark.asyncio
async def test_the_cache_door_keeps_only_a_jwks_object_entries() -> None:
    """``get_jwks`` caches a served set with every entry that is not an object
    dropped, so no key lookup meets one."""
    _, jwk = _ed25519_keypair()
    junk: list[Any] = [None, "coord-ed25519-v1", 7, ["coord-ed25519-v1"], True]
    client = _FakeClient(jwks={"keys": [*junk, jwk, *junk]})

    assert (await client.get_jwks())["keys"] == [jwk]


@pytest.mark.asyncio
async def test_a_served_body_that_is_no_jwk_set_is_quoted_only_in_part() -> None:
    """The refusal of a body with no ``keys`` quotes it, and every caller logs
    that refusal at ERROR on every fetch, since nothing is cached. It quotes at
    most ``_MAX_SERVED_TEXT_CHARS`` of the body's ``reprlib`` form, as the
    not-JSON refusal quotes the response. Before, it quoted the body's whole
    repr: all of a large page a misconfigured URL serves, each time."""
    page = {"error": "x" * 100_000, "rows": [[["cell"] * 1_000] * 100]}
    client = _FakeClient(jwks=page)

    with pytest.raises(CoordJWKSUnavailableError) as raised:
        await client.get_jwks()

    message = str(raised.value)
    assert "x" * 1_000 not in message
    prefix = f"coord JWKS missing 'keys' field: url={client._jwks_url} "
    assert message.startswith(prefix)
    assert len(message) - len(prefix) <= coord_jwks_module._MAX_SERVED_TEXT_CHARS


@pytest.mark.asyncio
async def test_an_entry_pyjwt_cannot_load_is_quoted_only_in_part() -> None:
    """PyJWT's text for an entry it cannot load can embed the whole entry
    ("kty is not found: {...}"), and both terminal callers log the refusal on
    every request whose token names that entry's kid. The refusal quotes at
    most ``_MAX_SERVED_TEXT_CHARS`` of the text. Before, it quoted all of it:
    the whole of an entry a misconfigured URL serves, each time."""
    private, jwk = _ed25519_keypair()
    del jwk["kty"]
    client = _FakeClient(jwks={"keys": [{**jwk, "x5c": ["x" * 100_000]}]})

    with pytest.raises(CoordTokenInvalidError) as raised:
        await client.verify_token(_mint_jwt(private, _coord_claims()))

    message = str(raised.value)
    assert "x" * 1_000 not in message
    prefix = "JWK materialization failed: kty is not found: "
    assert message.startswith(prefix)
    assert (
        len(message) - len("JWK materialization failed: ")
        <= coord_jwks_module._MAX_SERVED_TEXT_CHARS
    )


@pytest.mark.asyncio
async def test_an_entry_too_deep_to_name_is_a_refusal_not_a_500() -> None:
    """PyJWT names an entry it cannot load in its text ("kty is not found:
    {...}"), and building that text for an entry nested deeper than the C
    stack can repr raises RecursionError. It is a refusal, as every other key
    PyJWT cannot use is. Before, it escaped ``verify_token`` as a 500 at every
    coord-token route whose token named that entry's kid."""
    private, jwk = _ed25519_keypair()
    del jwk["kty"]
    nested: Any = "x"
    for _ in range(100_000):
        nested = [nested]
    client = _FakeClient(jwks={"keys": [{**jwk, "x5c": nested}]})

    with pytest.raises(CoordTokenInvalidError, match="JWK materialization failed"):
        await client.verify_token(_mint_jwt(private, _coord_claims()))


@pytest.mark.asyncio
async def test_a_foreign_issuer_refusal_names_the_served_kids_only_in_part() -> None:
    """The foreign-issuer refusal names the kids the JWKS serves, and both
    terminal callers log it and its ``served_kids``. The served set chooses how
    many kids it serves and how long each one is, so the refusal names at most
    ``_MAX_SERVED_KIDS``, each cut to ``_MAX_KID_CHARS``, and counts the rest.
    A kid that is no string is named in its ``reprlib`` form. Before, every
    served kid was named whole."""
    private, jwk = _ed25519_keypair()
    nested: Any = "k"
    for _ in range(200):
        nested = [nested]
    served = [{**jwk, "kid": nested}]
    served += [{**jwk, "kid": f"{i:02d}" + "q" * 1_000} for i in range(20)]
    client = _FakeClient(jwks={"keys": served})

    with pytest.raises(CoordTokenForeignIssuerError) as raised:
        await client.verify_token(_mint_jwt(private, _coord_claims()))

    exc = raised.value
    cap = coord_jwks_module._MAX_SERVED_KIDS
    assert len(exc.served_kids) == cap
    assert all(len(kid) <= _MAX_KID_CHARS for kid in exc.served_kids)
    assert exc.served_kids[0].startswith("[[[")
    assert exc.served_kids[1] == "00" + "q" * (_MAX_KID_CHARS - 2)
    assert "q" * 1_000 not in str(exc)
    assert f" and {len(served) - cap} more) " in str(exc)


def _serving(*bodies: bytes) -> type:
    """An ``httpx.AsyncClient`` stand-in whose GETs answer 200 with each body
    in turn, parsed by httpx's own ``Response.json``."""
    served = list(bodies)

    class _Client:
        def __init__(self, *a: Any, **kw: Any) -> None:
            pass

        async def __aenter__(self) -> Any:
            return self

        async def __aexit__(self, *a: Any) -> bool:
            return False

        async def get(self, url: str) -> httpx.Response:
            request = httpx.Request("GET", url)
            return httpx.Response(200, content=served.pop(0), request=request)

    return _Client


@pytest.mark.asyncio
async def test_a_refetched_jwks_nested_past_the_recursion_limit_is_unavailable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A kid miss refetches the JWKS outside the first read's guard.
    ``json.loads`` raises ``RecursionError``, not ``ValueError``, for a body
    nested past the C recursion limit, and the fetch caught only
    ``ValueError``, so such a body on the refetch reached every caller as a
    500. It is a body that is not JSON: the JWKS is unavailable, and the
    message names the URL, as the fetch's other refusals do."""
    nested = b"[" * 50_000
    with pytest.raises(RecursionError):
        json.loads(nested)  # what the fetch must catch
    private, served_jwk = _ed25519_keypair()
    served_jwk["kid"] = _thumbprint_kid("00ff00ff00ff00ff")  # not the token's
    monkeypatch.setattr(
        "app.services.coord_jwks.httpx.AsyncClient",
        _serving(json.dumps({"keys": [served_jwk]}).encode(), nested),
    )
    client = CoordJWKSClient(coord_url="https://coord.example.test")

    with pytest.raises(CoordJWKSUnavailableError, match="not JSON") as exc_info:
        await client.verify_token(_mint_jwt(private, _coord_claims()))
    assert "https://coord.example.test/coord/auth/jwks" in str(exc_info.value)


# ---------------------------------------------------------------------------
# JWKS-cache discipline
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_jwks_cached_within_ttl() -> None:
    """Multiple verifies within TTL only fetch JWKS once."""
    private, jwk = _ed25519_keypair()

    fetch_count = 0

    class _CountingClient(CoordJWKSClient):
        def __init__(self) -> None:
            super().__init__(coord_url="http://test", ttl_s=3600)

        async def _fetch_jwks(self) -> dict[str, Any]:
            nonlocal fetch_count
            fetch_count += 1
            return {"keys": [jwk]}

    client = _CountingClient()
    token = _mint_jwt(private, _coord_claims())

    await client.verify_token(token)
    await client.verify_token(token)
    await client.verify_token(token)

    assert fetch_count == 1


# ---------------------------------------------------------------------------
# Failure CLASSIFICATION — plan
# 2026-08-25-coord-jwt-kid-collides-across-environments, Phase 2.
#
# All three failures below used to collapse into one
# ``CoordTokenInvalidError`` that every caller rendered as "Invalid or
# expired device token." These pin that they stay distinguishable, so a
# reader is never told "expired" about a token that is not.
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_unknown_kid_raises_foreign_issuer_error() -> None:
    """A kid absent from the JWKS means a DIFFERENT coord minted the token.

    That is a deployment-wiring fault, not a bad client, so it gets its
    own type carrying the coord URL and the kids actually served.
    """
    private, jwk = _ed25519_keypair()  # JWKS serves kid=coord-ed25519-v1
    client = _FakeClient(jwks={"keys": [jwk]})

    # Bound to a name rather than repeated inline: a coord thumbprint kid is
    # PUBLIC by construction (it is served on the unauthenticated JWKS
    # route), but `assert exc.token_kid == "<32 chars>"` puts the substring
    # "token" next to a long literal, which is exactly what gitleaks'
    # generic-api-key rule looks for. Naming it keeps the scanner honest
    # instead of allowlisting a pattern that could hide a real secret later.
    foreign = _thumbprint_kid("0011223344556677")

    token = pyjwt.encode(
        _coord_claims(),
        private,
        algorithm="EdDSA",
        headers={"kid": foreign, "typ": "JWT"},
    )

    with pytest.raises(CoordTokenForeignIssuerError) as exc_info:
        await client.verify_token(token)

    exc = exc_info.value
    assert exc.token_kid == foreign
    assert exc.served_kids == ["coord-ed25519-v1"]
    assert exc.coord_url == "http://test"
    # The message must name the mismatch, not merely describe a symptom.
    assert "http://test" in str(exc)
    # Still a CoordTokenInvalidError, so existing broad handlers keep working.
    assert isinstance(exc, CoordTokenInvalidError)


@pytest.mark.asyncio
async def test_unknown_kid_is_capped_before_it_reaches_the_message() -> None:
    """The foreign-issuer message must not carry an unbounded caller kid.

    `kid` is read from an UNVERIFIED header on a PRE-AUTH path, and both
    terminal callers log the resulting message (`deps`, `devices_ws`) plus the
    `token_kid` attribute. Uncapped, the caller chooses the content and the
    size of a log write and can repeat it at will.

    The cap shipped with the classification but with no test of its own, so a
    later edit to this raise site could drop it silently. Asserted on the
    message AND on `token_kid`, because both reach a log.
    """
    private, jwk = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": [jwk]})

    oversized = _thumbprint_kid("B" * 400)
    token = pyjwt.encode(
        _coord_claims(),
        private,
        algorithm="EdDSA",
        headers={"kid": oversized, "typ": "JWT"},
    )

    with pytest.raises(CoordTokenForeignIssuerError) as exc_info:
        await client.verify_token(token)

    exc = exc_info.value
    assert len(exc.token_kid) == _MAX_KID_CHARS
    assert oversized.startswith(exc.token_kid)
    assert oversized not in str(exc)


@pytest.mark.asyncio
async def test_expired_token_raises_expired_subclass() -> None:
    private, jwk = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": [jwk]})

    token = _mint_jwt(private, _coord_claims(iat_offset=-3600, exp_in=3000))

    with pytest.raises(CoordTokenExpiredError) as exc_info:
        await client.verify_token(token)
    assert isinstance(exc_info.value, CoordTokenInvalidError)


@pytest.mark.asyncio
async def test_same_kid_different_key_is_not_classified_as_foreign() -> None:
    """The incident itself, pinned as a test.

    Two coord deployments both stamp the hardcoded ``coord-ed25519-v1``
    on their own distinct signing keys. The kid lookup therefore SUCCEEDS
    and the wrong key reaches the crypto, so a foreign-but-genuine token
    is reported as a bad signature — i.e. as a forgery.

    Phase 2 alone cannot classify this correctly; only distinct kids
    (Phase 1, coord-side) can. This test exists to pin that limit
    honestly rather than imply Phase 2 closed it, and should be updated
    to expect ``CoordTokenForeignIssuerError`` once every coord in the
    fleet serves a thumbprint kid.
    """
    prod_private, _ = _ed25519_keypair()
    _, local_jwk = _ed25519_keypair()  # different key, SAME kid
    assert local_jwk["kid"] == "coord-ed25519-v1"

    client = _FakeClient(jwks={"keys": [local_jwk]})
    token = _mint_jwt(prod_private, _coord_claims())

    with pytest.raises(CoordTokenInvalidError) as exc_info:
        await client.verify_token(token)
    # Exactly the base class: not foreign-issuer (the colliding kid hides
    # the real cause), and not any other subclass either — a looser
    # `not isinstance(..., ForeignIssuer)` would also pass on a wrong
    # classification.
    assert type(exc_info.value) is CoordTokenInvalidError
    # And this is the user-visible residue Phase 1 has to remove: a
    # genuine token from another coord still reads as a verification
    # failure rather than as "another coord issued this".
    assert "not issued by the coord" not in describe_token_rejection(exc_info.value)


def test_describe_token_rejection_says_only_what_is_true() -> None:
    """Each arm gets its own sentence, and none claims the others' fault."""
    foreign = CoordTokenForeignIssuerError(
        "x", coord_url="http://test", token_kid="a", served_kids=["b"]
    )
    expired = CoordTokenExpiredError("x")
    bad_sig = CoordTokenInvalidError("x")

    foreign_msg = describe_token_rejection(foreign)
    expired_msg = describe_token_rejection(expired)
    bad_sig_msg = describe_token_rejection(bad_sig)

    assert len({foreign_msg, expired_msg, bad_sig_msg}) == 3
    assert "not issued by the coord" in foreign_msg
    assert "expired" in expired_msg.lower()
    # The historical catch-all claimed two causes at once; no arm may do
    # that, in either direction.
    assert "expired" not in foreign_msg.lower()
    assert "expired" not in bad_sig_msg.lower()
    assert "not issued" not in bad_sig_msg.lower()
    assert "signature" not in foreign_msg.lower()
    # The generic arm must NOT name the signature: it is the residue arm
    # (malformed token, unusable JWK, missing kid), and naming a specific
    # cause there trades a vague message for a confidently wrong one.
    assert "signature" not in bad_sig_msg.lower()


@pytest.mark.asyncio
async def test_rejection_text_never_leaks_deployment_internals() -> None:
    """The presenter-facing string stays coarser than the log.

    ``str(exc)`` carries COORD_URL, the token kid and the served kids, and
    both call sites pass it to the logger one line above passing
    ``describe_token_rejection(exc)`` into the response. Nothing stops a
    future edit from conflating the two, so pin the separation as an
    invariant rather than a convention.
    """
    # Raised for real, so the message under test is the one the call sites
    # actually log rather than a placeholder a test invented.
    private, jwk = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": [jwk]})
    token = pyjwt.encode(
        _coord_claims(),
        private,
        algorithm="EdDSA",
        headers={"kid": _thumbprint_kid("deadbeefdeadbeef"), "typ": "JWT"},
    )

    with pytest.raises(CoordTokenForeignIssuerError) as exc_info:
        await client.verify_token(token)
    exc = exc_info.value
    msg = describe_token_rejection(exc)

    assert exc.coord_url not in msg
    assert exc.token_kid not in msg
    for served in exc.served_kids:
        assert served not in msg
    # ...and the detail really does carry them, or the log is the one lying.
    assert exc.coord_url in str(exc)
    assert exc.token_kid in str(exc)


def test_rejection_reasons_fit_the_websocket_close_budget() -> None:
    """RFC 6455 caps a close reason at 123 bytes.

    ``devices_ws`` passes these straight through as the close reason, and
    an over-long reason would be truncated or refused by the WS layer —
    turning the honest message back into an unreadable one.
    """
    built = {
        CoordTokenForeignIssuerError: CoordTokenForeignIssuerError(
            "x", coord_url="http://test", token_kid="a", served_kids=["b"]
        ),
    }
    # Derived from the hierarchy, not a hardcoded list: a subclass added
    # later must not escape the budget check by simply not being listed.
    subclasses = CoordTokenInvalidError.__subclasses__()
    assert CoordTokenNotYetValidError in subclasses, (
        "sanity: the hierarchy walk must actually see the subclasses"
    )
    for cls in [CoordTokenInvalidError, *subclasses]:
        exc = built.get(cls) or cls("x")
        assert len(describe_token_rejection(exc).encode("utf-8")) <= 123, cls


@pytest.mark.asyncio
async def test_clock_skew_beyond_leeway_is_not_reported_as_a_bad_signature() -> None:
    """``iat``/``nbf`` in the future is drift, not a key problem.

    This module's own leeway comment records why that is a live risk:
    coord truncates ``iat`` to whole seconds and web may run on another
    clock. Reporting it as a signature failure would send the reader to
    check key wiring — the misdirection this whole split exists to remove.
    """
    private, jwk = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": [jwk]})

    # Well beyond the 30s leeway floor.
    token = _mint_jwt(private, _coord_claims(iat_offset=3600))

    with pytest.raises(CoordTokenNotYetValidError) as exc_info:
        await client.verify_token(token)
    msg = describe_token_rejection(exc_info.value)
    assert "signature" not in msg.lower()
    assert "clock" in msg.lower()


@pytest.mark.asyncio
async def test_oversized_kid_is_truncated_before_it_reaches_a_message() -> None:
    """The kid is attacker-supplied and otherwise unbounded.

    It reaches an exception message that both terminal callers log, so an
    unauthenticated caller could otherwise write a log line of its own
    size and content on every request.
    """
    private, jwk = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": [jwk]})

    token = pyjwt.encode(
        _coord_claims(),
        private,
        algorithm="EdDSA",
        headers={"kid": "A" * 4000, "typ": "JWT"},
    )

    with pytest.raises(CoordTokenForeignIssuerError) as exc_info:
        await client.verify_token(token)

    assert len(exc_info.value.token_kid) <= 64
    assert len(str(exc_info.value)) < 500


@pytest.mark.parametrize(
    "kid",
    ["abc123XYZ/Example=", _thumbprint_kid("0011223344556677")],
    ids=["outside-coords-family", "coords-family-unserved"],
)
@pytest.mark.asyncio
async def test_verify_token_does_not_raise_the_identity_alarm_itself(
    monkeypatch: pytest.MonkeyPatch, kid: str
) -> None:
    """``coord_identity_mismatch`` belongs to the TERMINAL callers only.

    ``app.api.v1.endpoints.memory`` runs every bearer through
    ``verify_token`` purely to decide whether it is coord-signed, and
    falls through to Cognito on ``CoordTokenInvalidError`` — see
    ``tests/test_memory_auth.py``. A Cognito token carries a Cognito kid,
    so it lands in the foreign-issuer arm on the way to a SUCCESSFUL
    request. Logging the alarm at the raise site therefore fired at
    WARNING on routine successful traffic, which buries the one line the
    alarm exists to surface. ``deps`` and ``devices_ws`` raise it instead,
    because for them a rejection really is terminal. Both raise sites are
    covered: a kid outside coord's family is refused before any key read, and
    a coord kid the set does not serve after the lookup.

    Observes the module logger directly. The `structlog.configure` capture
    this test shipped with could not fail: the app configures structlog with
    `cache_logger_on_first_use=True` (`app/core/logging_helpers.py`), so a
    module logger that has already emitted keeps its original processor
    chain and a later reconfigure captures nothing — leaving a negative
    assertion that passes for the wrong reason. Found while adding the
    positive assertions below, which do not survive that.
    """
    private, jwk = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": [jwk]})

    token = pyjwt.encode(
        _coord_claims(),
        private,
        algorithm="EdDSA",
        headers={"kid": kid, "typ": "JWT"},
    )

    recorder = _record(monkeypatch)
    with pytest.raises(CoordTokenForeignIssuerError):
        await client.verify_token(token)

    emitted = [w["event"] for w in recorder.warnings]
    assert "coord_identity_mismatch" not in emitted, (
        f"verify_token must not raise the alarm itself; emitted={emitted}"
    )


# ---------------------------------------------------------------------------
# Forced re-fetch on a kid miss.
#
# Without this, a verifier holding a JWKS cached BEFORE a coord key-id change
# rejects every legitimately-issued token until the 1h TTL expires — emitting
# the very string this module's error split exists to make trustworthy
# (`1008 "Invalid or expired device token."`). There is no operator action
# that shortens that window: no admin route, no cache-invalidate method, no
# TTL override. Only a process restart or waiting it out.
# ---------------------------------------------------------------------------


class _RotatingClient(CoordJWKSClient):
    """Serves `first`, then `second` on every subsequent fetch."""

    def __init__(
        self, first: dict[str, Any], second: dict[str, Any], **kw: Any
    ) -> None:
        super().__init__(coord_url="http://test", **kw)
        self._first = first
        self._second = second
        self.fetches = 0

    async def _fetch_jwks(self) -> dict[str, Any]:
        self.fetches += 1
        return self._first if self.fetches == 1 else self._second


@pytest.mark.asyncio
async def test_kid_miss_refetches_and_recovers_within_the_ttl() -> None:
    """A key-id change is picked up in one round-trip, not in an hour."""
    old_private, old_jwk = _ed25519_keypair()
    new_private, new_jwk = _ed25519_keypair()
    new_jwk["kid"] = _thumbprint_kid("00ff00ff00ff00ff")

    client = _RotatingClient({"keys": [old_jwk]}, {"keys": [new_jwk]})

    # Warm the cache on the pre-change JWKS, as a live backend would have.
    await client.verify_token(_mint_jwt(old_private, _coord_claims()))
    assert client.fetches == 1

    # Now a token signed under the NEW kid arrives. The cache does not know
    # it, and the TTL has not expired.
    token = pyjwt.encode(
        _coord_claims(),
        new_private,
        algorithm="EdDSA",
        headers={"kid": new_jwk["kid"], "typ": "JWT"},
    )
    claims = await client.verify_token(token)

    assert claims["iss"] == "qontinui-coord"
    assert client.fetches == 2, "the kid miss must force exactly one re-fetch"


class _RefetchRaisesClient(CoordJWKSClient):
    """Serves ``first``, then raises ``error`` on every later fetch."""

    def __init__(self, first: dict[str, Any], error: Exception) -> None:
        super().__init__(coord_url="http://test")
        self._first = first
        self._error = error
        self.fetches = 0

    async def _fetch_jwks(self) -> dict[str, Any]:
        self.fetches += 1
        if self.fetches == 1:
            return self._first
        raise self._error


@pytest.mark.asyncio
async def test_a_kid_miss_refetch_that_raises_is_unavailable_as_the_first_read_is() -> (
    None
):
    """``verify_token`` answers any error from its first JWKS read as an
    unavailable JWKS. The kid miss's forced refetch had no such guard, so an
    error the fetch did not convert reached the caller as a 500."""
    private, served_jwk = _ed25519_keypair()
    served_jwk["kid"] = _thumbprint_kid("00ff00ff00ff00ff")  # not the token's
    client = _RefetchRaisesClient({"keys": [served_jwk]}, RuntimeError("refetch"))

    with pytest.raises(CoordJWKSUnavailableError, match="refetch"):
        await client.verify_token(_mint_jwt(private, _coord_claims()))
    assert client.fetches == 2


@pytest.mark.asyncio
async def test_forced_refetch_is_rate_limited() -> None:
    """`kid` is attacker-supplied, so it must not drive unbounded fetches.

    Without a cooldown, any caller could force one coord round-trip per
    request just by presenting an unknown kid. This follows coord's own Rust
    `FORCED_REFRESH_COOLDOWN`; the sibling `cognito_jwks` no longer lacks one
    either (web #1076 gave it the same 30s), though the two still read
    different clocks — see the constant's own comment.
    """
    _, jwk = _ed25519_keypair()
    private, _ = _ed25519_keypair()

    client = _RotatingClient({"keys": [jwk]}, {"keys": [jwk]}, forced_cooldown_s=300)

    unknown = pyjwt.encode(
        _coord_claims(),
        private,
        algorithm="EdDSA",
        headers={"kid": _thumbprint_kid("aaaabbbbccccdddd"), "typ": "JWT"},
    )

    for _ in range(5):
        with pytest.raises(CoordTokenForeignIssuerError):
            await client.verify_token(unknown)

    # 1 warm-up fetch + exactly 1 forced fetch, not 5.
    assert client.fetches == 2, f"expected 2 fetches, got {client.fetches}"


@pytest.mark.asyncio
async def test_forced_refetch_cooldown_expires() -> None:
    """The cooldown throttles; it must not permanently disable recovery."""
    old_private, old_jwk = _ed25519_keypair()
    new_private, new_jwk = _ed25519_keypair()
    new_jwk["kid"] = _thumbprint_kid("1234123412341234")

    # Zero cooldown = every miss may refetch, which is the boundary case.
    client = _RotatingClient(
        {"keys": [old_jwk]}, {"keys": [new_jwk]}, forced_cooldown_s=0
    )
    await client.verify_token(_mint_jwt(old_private, _coord_claims()))

    token = pyjwt.encode(
        _coord_claims(),
        new_private,
        algorithm="EdDSA",
        headers={"kid": new_jwk["kid"], "typ": "JWT"},
    )
    assert (await client.verify_token(token))["iss"] == "qontinui-coord"


# ---------------------------------------------------------------------------
# The TTL and the cooldown are measured on a clock that never steps.
#
# Both are "has enough time passed" questions, and both answer by SUPPRESSING
# a fetch. On the wall clock a single backward adjustment — an NTP step, a VM
# resume, a container host correcting its RTC — makes the elapsed term
# negative, so both suppressions engage for the whole size of the jump. That
# lands on the one path that exists to escape a stale JWKS, which is this
# module's own incident: hours of 401 / WS 1008 against a good token.
# ---------------------------------------------------------------------------


class _FakeMonotonic:
    """A monotonic clock the test advances by hand."""

    def __init__(self) -> None:
        self.now = 10_000.0

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


def _freeze_wall_clock_and_control_monotonic(
    monkeypatch: pytest.MonkeyPatch,
) -> _FakeMonotonic:
    """Pin `time.time` and hand the test `time.monotonic`.

    This pairing is what makes the assertions below DISCRIMINATING. Simply
    stepping `time.time` backwards proves nothing: with a TTL or cooldown of
    0 both clocks answer "expired", so such a test passes against the old
    wall-clock code too. Freezing `time.time` while advancing `monotonic`
    separates them — elapsed time exists on exactly one of the two clocks,
    so only a module reading `monotonic` can see it.
    """
    fake = _FakeMonotonic()
    monkeypatch.setattr(time, "monotonic", fake)
    # Frozen AT the real current instant, not at an arbitrary one: the
    # fixtures mint their tokens with `int(time.time())`, so a constant of
    # our own choosing would put `iat`/`exp` months away from the clock PyJWT
    # validates against and every token would fail as not-yet-valid or
    # expired — a green-looking test of the wrong thing.
    frozen = time.time()
    monkeypatch.setattr(time, "time", lambda: frozen)
    return fake


@pytest.mark.asyncio
async def test_ttl_is_measured_on_a_clock_that_never_steps(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An expired cache must refetch even when the wall clock has not moved.

    A frozen (or backward-stepped) wall clock is what an NTP correction or a
    VM resume looks like from inside the process. On `time.time` the cache
    then reads as fresh for the size of the jump, which is hours of `401` /
    `WS 1008` against a token that is perfectly good.
    """
    old_private, old_jwk = _ed25519_keypair()
    _, new_jwk = _ed25519_keypair()
    new_jwk["kid"] = _thumbprint_kid("beefbeefbeefbeef")

    fake = _freeze_wall_clock_and_control_monotonic(monkeypatch)
    # The second JWKS still carries the ORIGINAL kid. That is what isolates
    # the TTL: presenting a kid the cache does not know would drive the
    # FORCED re-fetch instead, and then the fetch count says nothing about
    # whether the TTL expired at all.
    client = _RotatingClient(
        {"keys": [old_jwk]}, {"keys": [old_jwk, new_jwk]}, ttl_s=60
    )

    token = _mint_jwt(old_private, _coord_claims())
    await client.verify_token(token)
    assert client.fetches == 1

    # 90s of real elapsed time — visible only on the monotonic clock.
    fake.advance(90)

    assert (await client.verify_token(token))["iss"] == "qontinui-coord"
    assert client.fetches == 2, (
        "the TTL must expire on elapsed time, not on the wall clock"
    )


# ---------------------------------------------------------------------------
# The DOCUMENTED 401 bodies must be the ones this module actually produces.
#
# `events.py` carried a hand-copied 401 example — "Invalid or expired token",
# over a description naming a "runner token" retired two plans ago — and the
# committed OpenAPI snapshots are generated from that declaration, so the dead
# sentence reached every generated client. Nothing failed when it went stale,
# because nothing connected the docs to the classifier. These tests are that
# connection.
# ---------------------------------------------------------------------------


def _all_failure_classes() -> list[type[CoordTokenInvalidError]]:
    """Base class + every subclass, discovered rather than listed."""
    subclasses = CoordTokenInvalidError.__subclasses__()
    assert CoordTokenNotYetValidError in subclasses, (
        "sanity: the hierarchy walk must actually see the subclasses"
    )
    return [CoordTokenInvalidError, *subclasses]


def test_examples_cover_every_failure_class_and_quote_the_classifier() -> None:
    """One example per class, and each one is the classifier's own string.

    Both halves matter. Missing a class means an arm this backend can return
    is undocumented; a string the classifier does not produce means the docs
    are lying, which is the exact defect being closed.
    """
    examples = token_rejection_examples()
    classes = _all_failure_classes()

    assert len(examples) == len(classes), (
        f"expected one example per failure class, got {sorted(examples)} "
        f"for {[c.__name__ for c in classes]}"
    )

    produced = set()
    for cls in classes:
        try:
            exc = cls("example")
        except TypeError:
            exc = cls.__new__(cls)
        produced.add(describe_token_rejection(exc))

    documented = {e["value"]["detail"] for e in examples.values()}
    assert documented == produced, (
        "the documented 401 bodies drifted from describe_token_rejection"
    )


def test_example_keys_are_the_slugs_the_snapshots_carry() -> None:
    """The keys are committed data, not an implementation detail.

    They are the only label an API-docs renderer shows, AND they are written
    verbatim into ``openapi-schema.json`` / ``openapi-schema.base.json``, so
    a change in ``_example_key`` churns both snapshots and reds the CI drift
    check. Pin them here, where the reason is legible, rather than letting a
    100k-line snapshot diff be the first notification.
    """
    assert set(token_rejection_examples()) == {
        "expired",
        "not_yet_valid",
        "foreign_issuer",
        # The base class is the residue arm; it must not be keyed as if it
        # were one of the specific ones.
        "invalid",
    }


def test_phase_completed_documents_exactly_the_401s_it_can_return() -> None:
    """The route's declared 401 examples equal the reachable bodies.

    `POST /api/v1/events/phase-completed` authenticates with
    `get_authenticated_device`, whose 401s are either `HTTPBearer`'s own
    "Not authenticated" (no header at all) or `describe_token_rejection`.
    Re-transcribing any of them here fails this test rather than silently
    baking a dead string into the OpenAPI snapshots.
    """
    from app.api.v1.endpoints import events as events_ep

    route = next(
        r
        for r in events_ep.router.routes
        if getattr(r, "path", None) == "/phase-completed"
    )
    examples = route.responses[401]["content"]["application/json"]["examples"]
    documented = {e["value"]["detail"] for e in examples.values()}

    reachable = {"Not authenticated"} | {
        e["value"]["detail"] for e in token_rejection_examples().values()
    }
    assert documented == reachable

    description = route.responses[401]["description"]
    assert "runner token" not in description.lower(), (
        "the legacy runner bearer was retired in Phase 5 of the unified "
        "devices registry; this door takes a coord-issued device-token JWT"
    )


@pytest.mark.asyncio
async def test_forced_cooldown_is_measured_on_the_same_clock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The cooldown must release on elapsed time too.

    This is the worse half: the cooldown gates the kid-miss recovery path,
    so a cooldown that never releases means a coord key-id change stays
    unrecoverable — with every rejection classified, correctly but
    uselessly, as a foreign issuer.
    """
    old_private, old_jwk = _ed25519_keypair()
    new_private, new_jwk = _ed25519_keypair()
    new_jwk["kid"] = _thumbprint_kid("c0ffeec0ffeec0ff")

    fake = _freeze_wall_clock_and_control_monotonic(monkeypatch)
    # A TTL long enough that only the FORCED path can drive a re-fetch.
    client = _RotatingClient(
        {"keys": [old_jwk]}, {"keys": [new_jwk]}, ttl_s=86_400, forced_cooldown_s=30
    )
    await client.verify_token(_mint_jwt(old_private, _coord_claims()))
    assert client.fetches == 1

    token = pyjwt.encode(
        _coord_claims(),
        new_private,
        algorithm="EdDSA",
        headers={"kid": new_jwk["kid"], "typ": "JWT"},
    )

    # First miss: one forced re-fetch, which happens to recover the key.
    assert (await client.verify_token(token))["iss"] == "qontinui-coord"
    assert client.fetches == 2

    # Still inside the cooldown: an unknown kid must NOT drive another fetch.
    fake.advance(5)
    unknown = pyjwt.encode(
        _coord_claims(),
        new_private,
        algorithm="EdDSA",
        headers={"kid": _thumbprint_kid("9999999999999999"), "typ": "JWT"},
    )
    with pytest.raises(CoordTokenForeignIssuerError):
        await client.verify_token(unknown)
    assert client.fetches == 2, "the cooldown must still be in force at +5s"

    # Past the cooldown: recovery is available again, on elapsed time alone.
    fake.advance(60)
    with pytest.raises(CoordTokenForeignIssuerError):
        await client.verify_token(unknown)
    assert client.fetches == 3, (
        "the cooldown must release on elapsed time, not on the wall clock"
    )


@pytest.mark.asyncio
async def test_a_kid_miss_just_after_boot_is_not_read_as_a_recent_refetch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The "never forced yet" sentinel must not look like "forced just now".

    `monotonic`'s origin is arbitrary and sits near host boot, so a `0.0`
    sentinel — safe while these stamps were wall-clock readings, where
    `now - 0.0` is ~1.8e9 — becomes a small number under `monotonic`. A kid
    miss arriving within the cooldown of boot would then read as "already
    refetched recently" and skip the single forced re-fetch that recovers
    from a coord key-id change. The cache guard does not cover it, because
    the forced stamp is set independently of the cache.
    """
    old_private, old_jwk = _ed25519_keypair()
    new_private, new_jwk = _ed25519_keypair()
    new_jwk["kid"] = _thumbprint_kid("0123456789abcdef")

    fake = _FakeMonotonic()
    fake.now = 5.0  # five seconds since boot, inside a 30s cooldown
    monkeypatch.setattr(time, "monotonic", fake)

    client = _RotatingClient(
        {"keys": [old_jwk]}, {"keys": [new_jwk]}, ttl_s=86_400, forced_cooldown_s=30
    )
    await client.verify_token(_mint_jwt(old_private, _coord_claims()))
    assert client.fetches == 1

    token = pyjwt.encode(
        _coord_claims(),
        new_private,
        algorithm="EdDSA",
        headers={"kid": new_jwk["kid"], "typ": "JWT"},
    )
    assert (await client.verify_token(token))["iss"] == "qontinui-coord", (
        "the first kid miss must force a re-fetch even moments after boot"
    )
    assert client.fetches == 2


# ---------------------------------------------------------------------------
# The identity alarm must name the knob that is actually in force.
# ---------------------------------------------------------------------------


def test_remedy_names_the_setting_in_force(monkeypatch: pytest.MonkeyPatch) -> None:
    """Unsplit and split boxes get different, individually-correct advice."""
    fields = identity_mismatch_remedy_fields()
    assert fields["coord_url_setting"] == "COORD_URL"
    assert "COORD_DEVICE_URL" in fields["remedy"], (
        "an unsplit box's remedy should offer the override as the way out"
    )

    monkeypatch.setattr(settings, "COORD_DEVICE_URL", "https://device-coord.example.io")
    fields = identity_mismatch_remedy_fields()
    assert fields["coord_url_setting"] == "COORD_DEVICE_URL"
    assert "Do not repoint COORD_URL" in fields["remedy"]


def test_split_remedy_never_sends_the_reader_to_coord_url(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The regression this closes, stated as the thing that must not recur.

    Both terminal callers used to log "check COORD_URL". On a split box that
    is the one setting bound to `COORD_ADMIN_SECRET`, so following the advice
    fail-fast-es the backend at boot — a rejection message that costs the
    reader an outage is worse than the vague one it replaced.
    """
    monkeypatch.setattr(settings, "COORD_DEVICE_URL", "https://device-coord.example.io")
    remedy = identity_mismatch_remedy_fields()["remedy"]

    # It may MENTION COORD_URL — it must, to say "not that one" — but never
    # as the value to correct.
    assert "correct THAT value" in remedy
    assert "COORD_DEVICE_URL selects" in remedy


def test_terminal_callers_emit_the_remedy(monkeypatch: pytest.MonkeyPatch) -> None:
    """Source-level pin on both `coord_identity_mismatch` sites.

    The advice is only useful where it is logged, and nothing else fails if a
    caller drops it: the alarm still fires, just without the knob. Pinned at
    the source because the alternative is exercising a WS handshake and a
    FastAPI dependency purely to read a log field.
    """
    import inspect

    from app.api import deps
    from app.api.v1.endpoints import devices_ws

    for func in (devices_ws.websocket_device_unified_endpoint, deps._verify_device_jwt):
        source = inspect.getsource(func)
        idx = source.index("coord_identity_mismatch")
        handler = source[idx : idx + 600]
        assert "identity_mismatch_remedy_fields()" in handler, (
            f"{func.__name__} must log which setting governs the URL it dialled"
        )
        assert "COORD_URL points at" not in handler, (
            f"{func.__name__} must not name COORD_URL as the knob to turn"
        )


def _refuse_as_foreign(
    monkeypatch: pytest.MonkeyPatch, kid: str, door: ModuleType
) -> _RecordingLogger:
    """Make the shared verifier refuse ``kid`` as another issuer's, and record
    what ``door`` logs."""
    refusal = CoordTokenForeignIssuerError(
        "foreign", coord_url="u", token_kid=kid, served_kids=[]
    )
    monkeypatch.setattr(
        coord_jwks_module.coord_jwks_client,
        "verify_token",
        AsyncMock(side_effect=refusal),
    )
    recorder = _RecordingLogger()
    monkeypatch.setattr(door, "logger", recorder)
    return recorder


def _assert_identity_alarm(recorder: _RecordingLogger, alarmed: bool) -> None:
    events = [w["event"] for w in recorder.warnings]
    assert ("coord_identity_mismatch" in events) is alarmed, events
    for alarm in recorder.events:
        if alarm["event"] == "coord_identity_mismatch":
            shown = sanitize_event_dict(None, "warning", dict(alarm))
            assert REDACTED_VALUE not in shown.values(), shown


# A bearer whose ``kid`` no coord could have minted (a Cognito one, say) is the
# wrong kind of token, not a token from the wrong coord.
_ANOTHER_COORDS_KID = "coord-ed25519-another-coord"
_NON_COORD_KID = "a-cognito-shaped-kid="
_FOREIGN_KIDS = [
    pytest.param(_ANOTHER_COORDS_KID, True, id="coord-kid"),
    pytest.param(_NON_COORD_KID, False, id="not-a-coord-kid"),
]


def _device_websocket() -> MagicMock:
    websocket = MagicMock()
    websocket.headers = {"authorization": "Bearer t"}
    websocket.query_params = {}
    websocket.accept = AsyncMock()
    websocket.send_json = AsyncMock()
    websocket.close = AsyncMock()
    return websocket


@pytest.mark.asyncio
async def test_a_non_coord_kid_raises_no_identity_alarm_at_the_websocket_door(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.api.v1.endpoints import devices_ws

    recorder = _refuse_as_foreign(monkeypatch, _NON_COORD_KID, devices_ws)
    websocket = _device_websocket()

    await devices_ws.websocket_device_unified_endpoint(websocket)

    websocket.close.assert_awaited()
    _assert_identity_alarm(recorder, False)


@pytest.mark.asyncio
async def test_another_coords_kid_raises_the_identity_alarm_at_the_websocket_door(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.api.v1.endpoints import devices_ws

    recorder = _refuse_as_foreign(monkeypatch, _ANOTHER_COORDS_KID, devices_ws)
    websocket = _device_websocket()

    await devices_ws.websocket_device_unified_endpoint(websocket)

    websocket.close.assert_awaited()
    _assert_identity_alarm(recorder, True)


@pytest.mark.parametrize(("kid", "alarmed"), _FOREIGN_KIDS)
@pytest.mark.asyncio
async def test_only_a_coord_kid_raises_the_identity_alarm_at_the_http_door(
    monkeypatch: pytest.MonkeyPatch, kid: str, alarmed: bool
) -> None:
    from fastapi import HTTPException

    from app.api import deps

    recorder = _refuse_as_foreign(monkeypatch, kid, deps)

    with pytest.raises(HTTPException):
        await deps._verify_device_jwt("t")

    _assert_identity_alarm(recorder, alarmed)


# ---------------------------------------------------------------------------
# The mint/verify split announces itself at boot.
# ---------------------------------------------------------------------------


class _RecordingLogger:
    """Stands in for the module logger.

    Deliberately NOT a `structlog.configure` processor: the app configures
    structlog with `cache_logger_on_first_use=True`
    (`app/core/logging_helpers.py`), so a module-level logger that has
    already emitted once keeps its original processor chain and a
    reconfigure silently captures nothing. A negative assertion still
    passes under that failure, which is exactly how it goes unnoticed.

    Records every level, not just ``warning``: the module also logs
    ``coord_jwks_fetched`` at INFO on the ordinary fetch path, and a stand-in
    that answers only one method turns an unrelated log call into an
    ``AttributeError`` inside the code under test.
    """

    def __init__(self) -> None:
        self.events: list[dict[str, Any]] = []

    def _record(self, level: str, event: str, **kw: Any) -> None:
        self.events.append({"level": level, "event": event, **kw})

    def debug(self, event: str, **kw: Any) -> None:
        self._record("debug", event, **kw)

    def info(self, event: str, **kw: Any) -> None:
        self._record("info", event, **kw)

    def warning(self, event: str, **kw: Any) -> None:
        self._record("warning", event, **kw)

    def error(self, event: str, **kw: Any) -> None:
        self._record("error", event, **kw)

    @property
    def warnings(self) -> list[dict[str, Any]]:
        return [e for e in self.events if e["level"] == "warning"]


def _record(monkeypatch: pytest.MonkeyPatch) -> _RecordingLogger:
    recorder = _RecordingLogger()
    monkeypatch.setattr(coord_jwks_module, "logger", recorder)
    return recorder


def test_no_split_warning_when_one_coord_serves_both(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Every existing deployment must boot exactly as silently as before."""
    recorder = _record(monkeypatch)
    assert warn_if_device_coord_split() is False
    assert recorder.warnings == []


def test_split_announces_itself_with_both_urls(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The split is only otherwise discovered at the first token rejection.

    `COORD_DEVICE_URL` split the VERIFY side off `COORD_URL`; the MINT doors
    stay on the admin bridge because `COORD_ADMIN_SECRET` is paired with one
    coord. So a token this backend issues does not verify here. That is a
    supported configuration — a split box pairs its runner directly with the
    device coord — but it must not be silent.
    """
    monkeypatch.setattr(settings, "COORD_DEVICE_URL", "https://device-coord.example.io")

    recorder = _record(monkeypatch)
    assert warn_if_device_coord_split() is True

    assert len(recorder.warnings) == 1
    event = recorder.warnings[0]
    assert event["event"] == "coord_device_url_split_active"
    assert event["device_coord_url"] == "https://device-coord.example.io"
    assert event["bridge_coord_url"] == settings.COORD_URL.rstrip("/")
    # Naming only one of the two URLs would leave the reader unable to tell
    # which half is wrong, which is the state this replaces.
    assert event["device_coord_url"] != event["bridge_coord_url"]


@pytest.mark.asyncio
async def test_missing_bearer_detail_is_the_string_the_docs_promise() -> None:
    """The one hand-written example is pinned to FastAPI's real behaviour.

    `HTTPBearer(auto_error=True)` raises this before any handler runs, so it
    is not a string this codebase owns — which is precisely why it needs a
    test rather than a comment.
    """
    from fastapi import HTTPException
    from fastapi.security import HTTPBearer
    from starlette.requests import Request

    scheme = HTTPBearer(auto_error=True)
    request = Request({"type": "http", "method": "POST", "path": "/x", "headers": []})

    with pytest.raises(HTTPException) as exc_info:
        await scheme(request)

    assert exc_info.value.status_code == 401
    assert exc_info.value.detail == "Not authenticated"


# ---------------------------------------------------------------------------
# Opt-in expired grace (``verify_token(..., expired_grace_s=...)``)
#
# Plan ``2026-09-26-authenticate-and-perpetually-renew-a-specific-runner-from-
# qontinui-web`` Phase 2: only the ``/pending-redeem`` poll opts in. Every
# other caller omits the argument, and the default must stay byte-identical.
# ---------------------------------------------------------------------------

_DAY_S = 86400
_GRACE_30D = 30 * _DAY_S


def _expired_claims(*, expired_ago_s: int) -> dict[str, Any]:
    """Claims whose ``exp`` was ``expired_ago_s`` seconds ago (4h token)."""
    return _coord_claims(iat_offset=-(expired_ago_s + 14400), exp_in=14400)


@pytest.mark.asyncio
async def test_default_still_rejects_an_expired_token() -> None:
    """No ``expired_grace_s`` → expiry enforced exactly as before, even for a
    token only minutes past ``exp`` (outside the 30 s skew leeway)."""
    private, jwk = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": [jwk]})
    token = _mint_jwt(private, _expired_claims(expired_ago_s=600))

    with pytest.raises(CoordTokenExpiredError):
        await client.verify_token(token)


@pytest.mark.asyncio
async def test_grace_admits_a_token_expired_inside_the_window() -> None:
    private, jwk = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": [jwk]})
    token = _mint_jwt(private, _expired_claims(expired_ago_s=10 * _DAY_S))

    claims = await client.verify_token(token, expired_grace_s=_GRACE_30D)

    assert claims["device_id"] == "c79a07d5-7e40-49b4-87fa-554c749f9644"


@pytest.mark.asyncio
async def test_grace_rejects_a_token_expired_past_the_window() -> None:
    private, jwk = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": [jwk]})
    token = _mint_jwt(private, _expired_claims(expired_ago_s=31 * _DAY_S))

    with pytest.raises(CoordTokenExpiredError):
        await client.verify_token(token, expired_grace_s=_GRACE_30D)


@pytest.mark.asyncio
async def test_grace_never_relaxes_the_signature() -> None:
    """The grace widens EXPIRY only: a foreign-key signature still fails."""
    minter_private, _ = _ed25519_keypair()
    _, jwk_in_set = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": [jwk_in_set]})
    token = _mint_jwt(minter_private, _expired_claims(expired_ago_s=_DAY_S))

    with pytest.raises(CoordTokenInvalidError) as exc_info:
        await client.verify_token(token, expired_grace_s=_GRACE_30D)
    assert not isinstance(exc_info.value, CoordTokenExpiredError)


@pytest.mark.asyncio
async def test_grace_requires_an_exp_claim() -> None:
    """A token with no ``exp`` is not "expired within grace" — it is invalid."""
    private, jwk = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": [jwk]})
    claims = _coord_claims()
    del claims["exp"]
    token = _mint_jwt(private, claims)

    with pytest.raises(CoordTokenInvalidError) as exc_info:
        await client.verify_token(token, expired_grace_s=_GRACE_30D)
    assert not isinstance(exc_info.value, CoordTokenExpiredError)


@pytest.mark.asyncio
async def test_grace_rejects_a_non_numeric_exp() -> None:
    private, jwk = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": [jwk]})
    claims = _coord_claims()
    claims["exp"] = "tomorrow"
    token = _mint_jwt(private, claims)

    with pytest.raises(CoordTokenInvalidError):
        await client.verify_token(token, expired_grace_s=_GRACE_30D)


@pytest.mark.asyncio
async def test_grace_still_enforces_not_yet_valid() -> None:
    """``iat`` beyond the skew leeway is still refused under the grace."""
    private, jwk = _ed25519_keypair()
    client = _FakeClient(jwks={"keys": [jwk]})
    token = _mint_jwt(private, _coord_claims(iat_offset=3600))

    with pytest.raises(CoordTokenNotYetValidError):
        await client.verify_token(token, expired_grace_s=_GRACE_30D)


# ---------------------------------------------------------------------------
# kid_outside_coord_family — the header-only refusal for a non-coord bearer
# ---------------------------------------------------------------------------


def _token_with_header(header: dict[str, Any]) -> str:
    return pyjwt.encode(
        {"sub": "x"},
        "a-throwaway-hmac-key-that-is-long-enough!",
        algorithm="HS256",
        headers=header,
    )


@pytest.mark.parametrize(
    ("token", "outside"),
    [
        # A Cognito user-pool key: the one shape this exists to refuse.
        (_token_with_header({"kid": "us-east-1_TestPool-signing-key"}), True),
        (_token_with_header({"kid": "abc123="}), True),
        # Coord's family, served here or not, is the verifier's to judge.
        (_token_with_header({"kid": "coord-ed25519-deadbeefdeadbeef"}), False),
        (_token_with_header({"kid": "coord-ed25519-v1"}), False),
        # No kid, or no parseable header: not a statement about anyone's key.
        (_token_with_header({}), False),
        ("not.a.jwt", False),
        ("device-token-admin", False),
    ],
)
def test_kid_outside_coord_family(token: str, outside: bool) -> None:
    from app.services.coord_jwks import kid_outside_coord_family

    assert kid_outside_coord_family(token) is outside


# ---------------------------------------------------------------------------
# A kid coord never mints is refused before any key read — plan
# 2026-12-28-web-key-cache-survives-coord-outage, Phase 3. No fetch can turn up
# a key for it, so it costs coord's key endpoint nothing and is answered while
# that endpoint does not.
# ---------------------------------------------------------------------------


class _UnreachableClient(CoordJWKSClient):
    """Every fetch fails, and is counted."""

    def __init__(self) -> None:
        super().__init__(coord_url="http://test")
        self.fetches = 0

    async def _fetch_jwks(self) -> dict[str, Any]:
        self.fetches += 1
        raise CoordJWKSUnavailableError("coord does not answer")


@pytest.mark.asyncio
async def test_a_kid_outside_coords_family_is_refused_without_a_fetch() -> None:
    client = _UnreachableClient()
    token = _token_with_header({"kid": "us-east-1_TestPool-signing-key"})

    with pytest.raises(CoordTokenForeignIssuerError) as exc_info:
        await client.verify_token(token)

    exc = exc_info.value
    assert client.fetches == 0
    assert exc.token_kid == "us-east-1_TestPool-signing-key"
    assert exc.coord_url == "http://test"
    assert exc.served_kids == []  # nothing cached, and nothing was read
    assert exc.token_kid in str(exc)
    assert "http://test" in str(exc)


@pytest.mark.asyncio
async def test_a_refusal_outside_coords_family_names_the_cached_kids_only_in_part() -> (
    None
):
    """With a set already cached, the refusal names its kids, bounded as the
    other foreign-issuer refusal bounds them, and starts no forced refetch."""
    private, jwk = _ed25519_keypair()
    served = [jwk] + [{**jwk, "kid": f"coord-{i:02d}" + "q" * 1_000} for i in range(20)]
    client = _FakeClient(jwks={"keys": served})
    await client.verify_token(_mint_jwt(private, _coord_claims()))
    assert client.fetch_count == 1

    with pytest.raises(CoordTokenForeignIssuerError) as exc_info:
        await client.verify_token(_token_with_header({"kid": "abc123="}))

    exc = exc_info.value
    assert client.fetch_count == 1, "no forced refetch for a kid coord never mints"
    assert exc.served_kids[0] == "coord-ed25519-v1"
    assert len(exc.served_kids) == coord_jwks_module._MAX_SERVED_KIDS
    assert all(len(kid) <= _MAX_KID_CHARS for kid in exc.served_kids)


@pytest.mark.asyncio
async def test_a_refusal_outside_coords_family_stays_short_whatever_the_kid() -> None:
    """The kid is attacker-supplied and reaches the terminal callers' logs. It
    is cut to ``_MAX_KID_CHARS``, and so is the text it takes in the message,
    since a character ``repr`` escapes takes up to ten characters there."""
    client = _UnreachableClient()

    with pytest.raises(CoordTokenForeignIssuerError) as exc_info:
        await client.verify_token(_token_with_header({"kid": "\U000e0001" * 200}))

    assert len(exc_info.value.token_kid) == _MAX_KID_CHARS
    assert len(str(exc_info.value)) < 500
    assert client.fetches == 0


@pytest.mark.parametrize(
    "token",
    ["not-a-jwt", _token_with_header({}), _token_with_header({"kid": ""})],
    ids=["unparseable-header", "no-kid", "empty-kid"],
)
@pytest.mark.asyncio
async def test_a_header_that_names_no_kid_takes_the_normal_path(token: str) -> None:
    """Neither says anything about whose key it needs, so the verifier reads
    coord's keys first and answers as it did."""
    client = _UnreachableClient()

    with pytest.raises(CoordJWKSUnavailableError):
        await client.verify_token(token)
    assert client.fetches == 1
