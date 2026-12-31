"""A server without Cognito settings, and the bearers it can be handed.

The client is the real :class:`CognitoJWKSClient` with a blank issuer, so a test
sees the order of its own checks. It has no pool to ask, so a key fetch is a
defect: ``fetches`` counts them.
"""

from __future__ import annotations

import base64
import json
from typing import Any

import pytest

from app.api.v1.endpoints.auth import identities
from app.services import cognito_jwks
from app.services.cognito_jwks import CognitoJWKSClient, CognitoJWKSUnavailableError


class UnconfiguredCognitoClient(CognitoJWKSClient):
    def __init__(self) -> None:
        super().__init__(issuer="", allowed_audiences=[])
        self.fetches = 0

    async def _fetch_jwks(self) -> dict[str, Any]:
        self.fetches += 1
        raise CognitoJWKSUnavailableError("an unconfigured client asked for keys")


def unconfigure_cognito(monkeypatch: pytest.MonkeyPatch) -> UnconfiguredCognitoClient:
    client = UnconfiguredCognitoClient()
    monkeypatch.setattr(cognito_jwks, "cognito_jwks_client", client)
    # It binds the client at import; the sign-in path imports it per call.
    monkeypatch.setattr(identities, "cognito_jwks_client", client)
    return client


def _bearer(header: dict[str, Any]) -> str:
    """A JWT that parses. Nothing here gets as far as its signature."""
    parts = (json.dumps(header).encode(), b'{"token_use": "access"}', b"signature")
    return ".".join(
        base64.urlsafe_b64encode(part).rstrip(b"=").decode() for part in parts
    )


#: Only Cognito could check this one.
COGNITO_TOKEN = _bearer({"alg": "RS256", "kid": "aB3/cognito+pool+key="})

#: Bearers that are not Cognito's, whatever its settings are.
NOT_COGNITO_TOKENS = {
    "malformed": "not-a-jwt",
    "no-key-id": _bearer({"alg": "RS256"}),
    "coord-device": _bearer({"alg": "EdDSA", "kid": "coord-ed25519-v1"}),
}
