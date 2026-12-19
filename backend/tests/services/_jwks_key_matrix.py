"""Malformed JWKS keys, for the sweeps that say no key a verifier cannot load
raises past ``verify_token``.

Shared by ``test_coord_jwks.py`` and ``test_cognito_jwks.py``: each verifier
materializes a served key with ``PyJWK``, and a key it cannot load must be a
refusal of the token, never a 500.
"""

from __future__ import annotations

from typing import Any

ABSENT_FIELD = object()

#: Each JSON value a JWKS key's field can hold, and absence. ``"A" * 43`` and
#: ``"A" * 64`` decode to 32 and 48 zero bytes, an EC coordinate's length on
#: P-256 and on P-384, so a pair of them reaches cryptography's point check:
#: the zero point is on neither curve.
FIELD_VALUES: tuple[Any, ...] = (
    ABSENT_FIELD,
    None,
    0,
    10**40,
    1.5,
    True,
    [],
    ["x"],
    {},
    {"a": 1},
    "",
    "A",
    "AAAA",
    "%%%%",
    "\udc80",
    "A" * 43,
    "A" * 64,
    "A" * 344,
)

#: The key types PyJWK loads, and every field one of its loaders reads.
KEY_SHAPES: tuple[dict[str, Any], ...] = (
    {"kty": "oct"},
    {"kty": "RSA"},
    {"kty": "EC", "crv": "P-256"},
    {"kty": "EC", "crv": "P-384"},
    {"kty": "OKP", "crv": "Ed25519"},
)
KEY_FIELDS = ("kty", "crv", "alg", "k", "n", "e", "d", "x", "y")

#: The key types whose key material is two fields. Their loaders refuse a key
#: missing either before decoding the other, so one field set at a time never
#: reaches the decoding.
KEY_MATERIAL_PAIRS: tuple[tuple[dict[str, Any], str, str], ...] = (
    ({"kty": "RSA"}, "n", "e"),
    ({"kty": "EC", "crv": "P-256"}, "x", "y"),
    ({"kty": "EC", "crv": "P-384"}, "x", "y"),
)


def malformed_jwks_keys() -> list[dict[str, Any]]:
    """Each key type with one field set to each value in turn, then each
    two-field key with both fields set to every pair of present values."""
    keys: list[dict[str, Any]] = []
    for shape in KEY_SHAPES:
        for field in KEY_FIELDS:
            for value in FIELD_VALUES:
                key = {name: held for name, held in shape.items() if name != field}
                if value is not ABSENT_FIELD:
                    key[field] = value
                keys.append(key)
    present = [value for value in FIELD_VALUES if value is not ABSENT_FIELD]
    for shape, first, second in KEY_MATERIAL_PAIRS:
        for one in present:
            for other in present:
                keys.append({**shape, first: one, second: other})
    return keys


#: How many keys ``malformed_jwks_keys`` returns: 810 with one field set at a
#: time, and 867 with both key-material fields of a two-field key set.
MALFORMED_JWKS_KEY_COUNT = 810 + 867
