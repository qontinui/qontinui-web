"""Verify the minisign signatures the Tauri updater trusts.

``tauri build`` signs each installer with the updater key. The ``.sig`` file is
base64 of a minisign signature file, which has four lines::

    untrusted comment: <anything>
    base64(algorithm[2] || key id[8] || Ed25519 signature[64])
    trusted comment: timestamp:<t>\\tfile:<name>[\\tversion:<v>]
    base64(Ed25519 signature[64] over signature || trusted comment)

The second signature (the "global" one) is what makes the trusted comment
trustworthy, so :func:`read_signature` checks it before it reads anything from
the comment. It does not need the installer: a ``.sig`` made with another key,
or one whose comment was edited, is refused before a download starts.

``version:`` is written by ``@tauri-apps/cli`` 2.12 and later. Older signatures
carry only the file name, which holds the version too.

Only the prehashed algorithm ``ED`` (Ed25519 over BLAKE2b-512) is accepted. The
older ``Ed`` signs the whole file at once, so checking it would need the whole
installer in memory; current ``tauri`` writes ``ED``.
"""

from __future__ import annotations

import base64
import binascii
import re
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Final

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

type Version = tuple[int, int, int]

_NUMBER: Final = r"(0|[1-9][0-9]{0,5})"
_VERSION: Final = rf"{_NUMBER}\.{_NUMBER}\.{_NUMBER}"
_VERSION_RE: Final = re.compile(_VERSION)
#: The installer name Tauri signs. GitHub turns the space into a dot when the
#: file is uploaded; the signed name keeps whichever the signer saw.
_SIGNED_FILE_RE: Final = re.compile(rf"Qontinui[ .]Runner_({_VERSION})_x64-setup\.exe")
_UNTRUSTED_PREFIX: Final = "untrusted comment: "
_TRUSTED_PREFIX: Final = "trusted comment: "


class SignatureRefused(Exception):
    """The signature, its comment or the key is not one we accept."""


@dataclass(frozen=True)
class TrustedKey:
    key_id: str
    key: Ed25519PublicKey
    key_id_bytes: bytes


@dataclass(frozen=True)
class VerifiedSignature:
    """A signature whose trusted comment is proven to come from ``key``.

    It says nothing about a file until :meth:`covers` is asked.
    """

    key: TrustedKey
    signature: bytes
    #: The signed ``version:`` field; ``None`` on a legacy signature.
    version: Version | None
    #: The version inside the signed file name, when that is the name of the x64
    #: Windows installer.
    file_version: Version | None

    def covers(self, blake2b_digest: bytes) -> bool:
        """Whether the file with this BLAKE2b-512 digest is the signed one."""
        return _verifies(self.key.key, self.signature, blake2b_digest)


def parse_version(text: str) -> Version | None:
    """``MAJOR.MINOR.PATCH`` and nothing else (no ``v``, no suffix)."""
    match = _VERSION_RE.fullmatch(text)
    if match is None:
        return None
    major, minor, patch = match.groups()
    return int(major), int(minor), int(patch)


def format_version(version: Version) -> str:
    return ".".join(map(str, version))


def _verifies(key: Ed25519PublicKey, signature: bytes, message: bytes) -> bool:
    try:
        key.verify(signature, message)
    except InvalidSignature:
        return False
    return True


def _b64(text: str, what: str, length: int | None = None) -> bytes:
    try:
        raw = base64.b64decode(text, validate=True)
    except (binascii.Error, ValueError) as e:
        raise SignatureRefused(f"{what} is not base64") from e
    if base64.b64encode(raw).decode() != text:
        # Unused bits set: another spelling of the same bytes, which other
        # readers may refuse.
        raise SignatureRefused(f"{what} is not canonical base64")
    if length is not None and len(raw) != length:
        raise SignatureRefused(f"{what} has the wrong length")
    return raw


def _lines(wrapped: str, what: str, count: int) -> list[str]:
    """The lines of a base64-wrapped minisign file, one trailing newline allowed.

    Split on ``\\n`` only: ``str.splitlines`` also breaks on characters that
    other minisign readers treat as part of the comment.
    """
    try:
        text = _b64(wrapped.strip(), what).decode("utf-8")
    except UnicodeDecodeError as e:
        raise SignatureRefused(f"{what} is not UTF-8") from e
    lines = text.removesuffix("\n").split("\n")
    if len(lines) != count:
        raise SignatureRefused(f"{what} does not have {count} lines")
    return lines


def parse_public_key(wrapped: str) -> TrustedKey:
    """Read a key as ``plugins.updater.pubkey`` in ``tauri.conf.json`` holds it."""
    raw = _b64(_lines(wrapped, "public key", 2)[1], "public key", 42)
    if raw[:2] != b"Ed":
        raise SignatureRefused("public key is not Ed25519")
    # minisign prints the id as a little-endian number.
    key_id = raw[2:10][::-1].hex().upper()
    return TrustedKey(key_id, Ed25519PublicKey.from_public_bytes(raw[10:]), raw[2:10])


def _comment_fields(comment: str) -> dict[str, str]:
    """The tab-separated ``name:value`` fields; a repeated name is refused.

    The updater plugin reads the FIRST ``version:`` field, so two of them would
    let two readers disagree about what was signed.
    """
    fields: dict[str, str] = {}
    for field in comment.split("\t"):
        name, colon, value = field.partition(":")
        if not colon or not name or not value or not field.isprintable():
            raise SignatureRefused("trusted comment has a malformed field")
        if name in fields:
            raise SignatureRefused(f"trusted comment repeats {name!r}")
        fields[name] = value
    if not re.fullmatch(r"[0-9]+", fields.get("timestamp", "")):
        raise SignatureRefused("trusted comment has no timestamp")
    if "file" not in fields:
        raise SignatureRefused("trusted comment has no file name")
    return fields


def read_signature(wrapped: str, keys: Iterable[TrustedKey]) -> VerifiedSignature:
    """Check the global signature, then read the trusted comment."""
    untrusted, packed, trusted, packed_global = _lines(wrapped, "signature", 4)
    if not untrusted.startswith(_UNTRUSTED_PREFIX):
        raise SignatureRefused("signature has no untrusted comment")
    if not trusted.startswith(_TRUSTED_PREFIX):
        raise SignatureRefused("signature has no trusted comment")
    raw = _b64(packed, "signature", 74)
    global_signature = _b64(packed_global, "global signature", 64)
    algorithm, key_id, signature = raw[:2], raw[2:10], raw[10:]
    if algorithm != b"ED":
        raise SignatureRefused("signature is not prehashed Ed25519")
    comment = trusted.removeprefix(_TRUSTED_PREFIX)

    signer = next(
        (
            key
            for key in keys
            if key.key_id_bytes == key_id
            and _verifies(key.key, global_signature, signature + comment.encode())
        ),
        None,
    )
    if signer is None:
        raise SignatureRefused("signature was not made by a trusted key")

    # Only from here on is the comment known to be what the key holder signed.
    fields = _comment_fields(comment)
    version = None
    if "version" in fields:
        version = parse_version(fields["version"])
        if version is None:
            raise SignatureRefused("signed version is not MAJOR.MINOR.PATCH")
    file_match = _SIGNED_FILE_RE.fullmatch(fields["file"])
    return VerifiedSignature(
        key=signer,
        signature=signature,
        version=version,
        file_version=parse_version(file_match.group(1)) if file_match else None,
    )
