"""Coord JWKS fetcher + device-token JWT verification.

Phase 5 of the Unified Devices Registry plan
(``D:/qontinui-root/plans/2026-05-18-unified-devices-registry.md``)
retires the runner-token (``qontinui_runner_<random>`` + Argon2)
authentication scheme. The new ``WS /api/v1/devices/ws`` endpoint
authenticates with a coord-issued device-token JWT that the runner
obtained via the OAuth-loopback pairing flow (``POST
/coord/devices/pair-complete``).

This module fetches coord's JWKS (``GET {coord_device_base()}/coord/auth/jwks``
-- the DEVICE-identity coord, which is ``COORD_DEVICE_URL`` when set and
``COORD_URL`` otherwise)
on demand, keeps it under the rules of :mod:`app.services.jwks_cache`, and
verifies presented device-token JWTs using ``PyJWT`` (with the
``cryptography`` backend, required for the ``EdDSA`` / Ed25519 algorithm coord
uses to sign). The set is refreshed in the background from 15 minutes old, and
keeps verifying while that fails, but never past 1 hour from the start of the
fetch that got it.

We use PyJWT instead of ``python-jose`` because the latter does not
support ``EdDSA`` (see ``python-jose`` ``ALGORITHMS.SUPPORTED`` — no
``EdDSA`` entry; surfaced as ``JWKError: Unable to find an algorithm
for key`` against any coord-minted token). PyJWT 2.x supports the
``OKP`` key type + ``EdDSA`` algorithm natively via ``cryptography``.

Failure mode (per plan): with no usable set -- a cold start, or a set past
its hour -- and coord unreachable, REJECT every token with a clear log. Never
silently fall back to "trust the token".
"""

from __future__ import annotations

import asyncio
import re
import reprlib
import time
from typing import Any

import httpx
import jwt as pyjwt
import structlog
from cryptography.hazmat.primitives.asymmetric.ec import EllipticCurvePublicKey
from cryptography.hazmat.primitives.asymmetric.ed448 import Ed448PublicKey
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPublicKey
from jwt.exceptions import (
    ExpiredSignatureError,
    ImmatureSignatureError,
    InvalidTokenError,
    PyJWTError,
)
from jwt.types import Options

from app.core.config import (
    coord_device_base,
    coord_device_setting_name,
    coord_device_split_active,
    settings,
)
from app.services.jwks_cache import JWKSCache, http_phase_timeout_s

logger = structlog.get_logger(__name__)

# The longest a fetched set is used (1h per plan), counted from the start of its
# fetch, so this is also the longest a key coord has withdrawn is accepted.
_JWKS_TTL_S = 3600

# From this age a verification still answers from the set, and starts a refresh
# in the background. While coord answers and verifications keep coming, a
# withdrawn key is accepted for about this long; with none in between, for up to
# the maximum age.
_JWKS_REFRESH_AFTER_S = 900

# The longest one verification waits for coord's keys, over all its reads.
_JWKS_FETCH_WAIT_S = 5.0

# Clock-skew tolerance for ``iat`` / ``exp`` validation. Coord and web
# may run on different machines (or in different docker containers on
# one machine, each with its own clock), and ``iat`` is truncated to
# whole seconds by coord — both factors can push a freshly-minted JWT
# into the "future" by up to ~1s from web's perspective. Standard
# JWT distributed-deployment practice is 30-60s; we pick 30s as a
# floor that covers normal NTP-drift but still rejects the obvious
# bad case (clocks hours apart).
_CLOCK_SKEW_LEEWAY_S = 30

# Cap on the attacker-controlled ``kid`` where it reaches an exception
# message (which callers log). Real coord kids are ~28 chars
# (``coord-ed25519-`` plus a 16-hex thumbprint); Cognito's are ~44.
_MAX_KID_CHARS = 64

# What reading a token's unverified header can raise for a bearer the caller
# chose. PyJWT answers most malformed headers with ``InvalidTokenError``, but
# two errors have left it as they are. ``json.loads`` raises ``RecursionError``
# (which PyJWT 2.15 wraps in a ``DecodeError`` and 2.13 did not)
# for a header nested past the interpreter's C recursion limit: 2,997 unclosed
# ``[`` do it on this backend's Python 3.12 on Windows, in a bearer of 4 KB.
# And encoding a token that holds a lone surrogate raises
# ``UnicodeEncodeError``, a ``ValueError``, before anything is parsed: an HTTP
# header cannot carry one (Starlette decodes headers as latin-1), but a JSON
# body can, such as the relay's grant. Either is a token that does not parse,
# never a 500.
_UNPARSEABLE_HEADER_ERRORS = (InvalidTokenError, ValueError, RecursionError)

# Cap on PyJWT's text where a refused header's error reaches an exception
# message, which callers log. PyJWT's own texts are shorter, but it echoes an
# unsupported ``crit`` entry whole ("Unsupported critical extension: <the
# caller's string>"), so without a cap a caller chooses the content and the
# size of a log write, as the kid could before `_MAX_KID_CHARS`.
_MAX_HEADER_ERROR_CHARS = 120

# Cap on what a refusal quotes of the JWKS URL's answer: a response that is
# not JSON, a body that is no JWK Set (quoted in its ``reprlib`` form, bounded
# in depth as well), and PyJWT's text for an entry it cannot load, which for
# some entries embeds the whole entry ("kty is not found: {...}"). Every
# caller logs the refusal, a fetch's at ERROR on every fetch, so a
# misconfigured URL serving a large page or entry would otherwise write all of
# it each time.
_MAX_SERVED_TEXT_CHARS = 200

# How many served kids a foreign-issuer refusal names, each cut to
# `_MAX_KID_CHARS`. Coord serves one key. A second entry, the same key under
# its legacy kid, appears only while coord's cutover alias is re-enabled, and
# a coord rotation does not overlap kids. The cap bounds what a misconfigured
# URL's set writes to the refusal and its ``served_kids`` log field, since
# that set chooses both how many kids it serves and how long each one is.
_MAX_SERVED_KIDS = 8

# The algorithms a coord key may sign with: coord signs with EdDSA today, and
# the asymmetric pair beside it lets a future RS256/ES256 cutover land without
# a paired web-side deploy. HMAC-family algorithms are deliberately absent —
# coord is a key-pair issuer. A token is verified with its KEY's algorithm,
# never with whichever of these its own header names (``verify_token``).
_COORD_SIGNING_ALGORITHMS = ("EdDSA", "RS256", "ES256")

# What a JWKS key may load as. A JWKS publishes PUBLIC keys; an entry that also
# carries its private half (``d``) loads as a private key, and is refused
# (``verify_token``).
_PUBLIC_KEY_TYPES = (
    Ed25519PublicKey,
    Ed448PublicKey,
    RSAPublicKey,
    EllipticCurvePublicKey,
)

# Minimum interval between FORCED (kid-miss-driven) JWKS re-fetches.
#
# A kid miss triggers a live re-fetch so a key-id change is picked up in
# seconds instead of at the next refresh. But `kid` is attacker-supplied,
# so an unbounded stream of unknown-kid bearers would otherwise let anyone
# drive one coord round-trip per request. The cooldown collapses that to at
# most one forced fetch per window, at the cost of at most one window of
# kid-miss rejections in the pathological single-key-swap case.
#
# 30s mirrors coord's own `auth_sso::FORCED_REFRESH_COOLDOWN`, which exists
# for exactly this reason. The sibling `cognito_jwks` no longer lacks a
# cooldown — web #1076 gave it this same 30s — so keep the two in step if
# this number moves. Both measure the window on `time.monotonic`, so neither
# is fooled by a clock step (`app.services.jwks_cache` says why that clock).
_FORCED_REFRESH_COOLDOWN_S = 30

#: Every ``kid`` coord mints carries this prefix — the current
#: ``coord-ed25519-<thumbprint>`` keys and the withdrawn ``coord-ed25519-v1``
#: alias alike. It is coord's own family test (``auth_sso::is_coord_issued_kid``,
#: which ``JwtKeys::classify_kid`` uses to tell another coord's key apart from
#: an OIDC one).
COORD_KID_PREFIX = "coord-"


def kid_outside_coord_family(token: str) -> bool:
    """True when the token's header names a ``kid`` coord never mints.

    Header-only and signature-unverified, so it can only REFUSE: such a token
    is not a coord token whatever else is true of it (a Cognito token that
    did not resolve, typically). :meth:`CoordJWKSClient.verify_token` refuses
    it before any key read, as :class:`CoordTokenForeignIssuerError`, and its
    terminal callers raise no ``coord_identity_mismatch`` alarm for it, which is
    about a token minted by ANOTHER coord
    (:attr:`CoordTokenForeignIssuerError.names_a_coord_key`). A caller that
    reads one bearer as either family may ask here first and answer such a
    token as an unauthenticated request without verifying it.

    ``False`` when the header does not parse or names no ``kid``: that is not
    a statement about anyone's key, so the verifier gives its own answer.
    """
    try:
        header = pyjwt.get_unverified_header(token)
    except _UNPARSEABLE_HEADER_ERRORS:
        return False
    kid = header.get("kid")
    if not kid:
        return False
    return not str(kid).startswith(COORD_KID_PREFIX)


class CoordJWKSUnavailableError(RuntimeError):
    """Raised when coord's JWKS could not be had to answer with: no usable set,
    or a ``kid`` miss while coord could not be asked."""


class CoordTokenInvalidError(RuntimeError):
    """Raised when a presented device-token JWT fails verification.

    Base class for the two more specific failures below, so any caller
    that only cares about "did this token verify" keeps working
    unchanged while callers that can act on the distinction may catch
    the subclasses first.
    """


class CoordTokenExpiredError(CoordTokenInvalidError):
    """The token verified against a known key but its ``exp`` has passed.

    The client's remedy is to re-mint. Distinguished from a signature
    failure so an operator reading the rejection is not sent to check
    key wiring for what is simply a stale token.
    """


class CoordTokenNotYetValidError(CoordTokenInvalidError):
    """The token verified against a known key but is not valid YET.

    ``nbf`` / ``iat`` sit beyond ``_CLOCK_SKEW_LEEWAY_S`` in the future.
    This module's own leeway comment records why that is a live risk
    rather than a theoretical one: coord truncates ``iat`` to whole
    seconds and web may run on a different clock. The remedy is to fix
    clock drift, so it must not be reported as a bad signature — that
    would send the reader to check key wiring, the exact misdirection
    this split exists to remove.
    """


class CoordTokenForeignIssuerError(CoordTokenInvalidError):
    """No key in the configured coord's JWKS carries the token's ``kid``, or
    the ``kid`` is outside the family coord mints, which is refused before any
    key read (:func:`kid_outside_coord_family`).

    Called out separately because the historical failure was the
    opposite — coord stamped one hardcoded ``kid`` on every deployment's
    distinct signing key, so the lookup matched, the wrong key reached
    the crypto, and a foreign-but-genuine token was reported as a bad
    signature (i.e. as a forgery). See plan
    ``2026-08-25-coord-jwt-kid-collides-across-environments``.

    **Not inherently a fault.** For a caller that treats a rejection as
    terminal (``deps``, ``devices_ws``) a coord ``kid`` in this arm means the
    token was minted by a different coord than ``coord_device_base()``
    points at — a deployment-wiring bug worth an alarm. A ``kid`` outside
    coord's family was minted by no coord, so those callers raise no alarm
    for it (:attr:`names_a_coord_key`). But
    ``memory`` verifies every bearer here purely to decide whether it is
    coord-signed at all, and a Cognito token legitimately lands in this arm
    on the way to a SUCCESSFUL request. So this class carries the facts
    (``coord_url`` / ``served_kids``) and the terminal callers decide whether
    to raise the alarm — logging at the raise site would fire on routine
    successful traffic and bury the one line that matters.
    """

    def __init__(
        self, message: str, *, coord_url: str, token_kid: str, served_kids: list[str]
    ) -> None:
        super().__init__(message)
        self.coord_url = coord_url
        self.token_kid = token_kid
        self.served_kids = served_kids

    @property
    def names_a_coord_key(self) -> bool:
        """Whether the refused ``kid`` is in the family coord mints."""
        return self.token_kid.startswith(COORD_KID_PREFIX)


def _named_served_kids(jwks: dict[str, Any] | None) -> tuple[list[str], int]:
    """The kids ``jwks`` names, bounded for a refusal and its ``served_kids``
    log field (see ``_MAX_SERVED_KIDS``), and how many more it names.

    A served kid that is no string is named in its ``reprlib`` form, which
    bounds its depth as well as its length; no token's kid can equal one, since
    the header's kid is read as a string.
    """
    entries = jwks.get("keys", []) if jwks else []
    served_all = [k.get("kid") for k in entries if k.get("kid")]
    served = [
        (s if isinstance(s, str) else reprlib.repr(s))[:_MAX_KID_CHARS]
        for s in served_all[:_MAX_SERVED_KIDS]
    ]
    return served, len(served_all) - len(served)


def describe_token_rejection(exc: CoordTokenInvalidError) -> str:
    """Short, honest, presenter-facing reason for a rejected device token.

    Every caller used to render the single string ``"Invalid or expired
    device token."`` for all three failures below. When the real fault was
    a cross-coord ``kid`` collision that sentence was false in both of its
    terms, and it sent readers to check pairing state and token TTL —
    neither of which was wrong. Each arm now says only what is true.

    Kept under the RFC 6455 close-reason budget (123 bytes) so a WebSocket
    caller can pass the result straight through as a close reason.
    """
    if isinstance(exc, CoordTokenForeignIssuerError):
        return "Device token was not issued by the coord this backend verifies against."
    if isinstance(exc, CoordTokenExpiredError):
        return "Device token has expired."
    if isinstance(exc, CoordTokenNotYetValidError):
        return "Device token is not valid yet — check clock drift."
    # Deliberately does NOT name the signature. This arm is the residue:
    # a malformed token, an unusable JWK, a missing kid, a non-integer
    # exp. Claiming "the signature is invalid" for those would trade a
    # vague message for a confidently wrong one, which is the failure
    # this whole function exists to stop.
    return "Device token failed verification."


def identity_mismatch_remedy_fields() -> dict[str, str]:
    """Which knob a ``coord_identity_mismatch`` reader should actually turn.

    The alarm's whole value is that it names the coord this backend verifies
    against. Naming the wrong *setting* alongside it throws that away: this
    log line used to say "check COORD_URL" at both terminal callers, but the
    URL dialled comes from :func:`coord_device_base`, which follows
    ``COORD_DEVICE_URL`` when that is set. On a split box — the only
    deployment where the two differ, and the deployment ``COORD_DEVICE_URL``
    was added for — COORD_URL is precisely the knob that must NOT be moved:
    it is paired with ``COORD_ADMIN_SECRET``, and repointing it fail-fast-es
    the backend at boot (measured 2026-08-25; see :func:`coord_device_base`).

    So the advice is derived from the configuration in force rather than
    written out at each call site, where it had already gone stale once.
    """
    setting = coord_device_setting_name()
    if coord_device_split_active():
        remedy = (
            f"{setting} selects the coord whose JWKS this backend verifies "
            "against; correct THAT value. Do not repoint COORD_URL — it is "
            "paired with COORD_ADMIN_SECRET and repointing it fails this "
            "backend at startup."
        )
    else:
        remedy = (
            f"{setting} selects the coord whose JWKS this backend verifies "
            "against; either correct it, or set COORD_DEVICE_URL to the coord "
            "that issues device identities and leave COORD_URL on the "
            "admin/proxy bridge."
        )
    return {"coord_url_setting": setting, "remedy": remedy}


def warn_if_device_coord_split() -> bool:
    """Announce at boot the one configuration that cannot verify its own mints.

    ``COORD_DEVICE_URL`` split the VERIFY side of device identity off
    ``COORD_URL``. It did not — and structurally cannot — split the MINT
    side: every door that hands out a device JWT (the pairing doors and the
    machine-credential exchange) reaches coord through the admin bridge,
    which authenticates with ``COORD_ADMIN_SECRET``. That secret is paired
    with exactly ONE coord (measured 2026-08-25: 200 against the local coord,
    401 against the fleet coord), so those doors are bound to ``COORD_URL``
    and repointing them is not available.

    The consequence is real and was silent: while the split is active, a
    token minted *through this backend* is signed by ``COORD_URL``'s coord
    and presented back to a verifier reading ``COORD_DEVICE_URL``'s JWKS, so
    it lands in :class:`CoordTokenForeignIssuerError` — correctly classified,
    but only ever discovered at the first rejection.

    This is not repointed here, because repointing is the thing that 401s.
    Nor is it an error: a split box is expected to pair its runner *directly*
    with the device coord, which is a working configuration. What was missing
    is the announcement — the stated posture of plan
    ``2026-08-25-coord-jwt-kid-collides-across-environments`` ("make the
    misconfiguration announce itself") applied one layer earlier than the
    rejection.

    Returns True when the warning was emitted, so the posture is assertable
    without booting the app.
    """
    if not coord_device_split_active():
        return False
    logger.warning(
        "coord_device_url_split_active",
        device_coord_url=coord_device_base(),
        bridge_coord_url=settings.COORD_URL.rstrip("/"),
        note=(
            "device tokens are VERIFIED against device_coord_url but MINTED "
            "through the COORD_ADMIN_SECRET bridge at bridge_coord_url; a "
            "token this backend issues will be rejected here as a foreign "
            "issuer. Pair devices directly with device_coord_url."
        ),
    )
    return True


def _example_key(cls: type[CoordTokenInvalidError]) -> str:
    """``CoordTokenNotYetValidError`` -> ``not_yet_valid``.

    Purely mechanical, so a class added later gets a sensible key without
    anyone maintaining a name table alongside the hierarchy.
    """
    name = cls.__name__.removeprefix("CoordToken").removesuffix("Error")
    return re.sub(r"(?<!^)(?=[A-Z])", "_", name).lower()


def token_rejection_examples() -> dict[str, dict[str, Any]]:
    """OpenAPI ``examples`` for the 401 bodies a device-token door returns.

    DERIVED from :func:`describe_token_rejection` by walking the exception
    hierarchy — never transcribed from it. A transcription is exactly what
    went stale: ``events.py`` documented ``"Invalid or expired token"`` for
    ``POST /api/v1/events/phase-completed`` long after this module stopped
    emitting that sentence, and because the committed OpenAPI snapshots are
    generated from that declaration, the dead string reached every client
    generated from them. Deriving means the docs cannot say a thing this
    function does not.

    Walking ``__subclasses__()`` (as the budget test in
    ``tests/services/test_coord_jwks.py`` already does) also means a failure
    class added later is documented the moment it exists, rather than when
    somebody remembers to come back here. Keep every subclass defined in THIS
    module: ``__subclasses__()`` only sees classes already imported, and this
    runs at ``events`` import time, so a subclass living elsewhere would make
    the committed OpenAPI snapshot depend on import order.
    """
    examples: dict[str, dict[str, Any]] = {}
    for cls in [CoordTokenInvalidError, *CoordTokenInvalidError.__subclasses__()]:
        try:
            exc = cls("example")
        except TypeError:
            # A subclass whose ``__init__`` demands more than a message
            # (``CoordTokenForeignIssuerError`` does). This leans on
            # ``describe_token_rejection`` being a pure type-to-constant
            # dispatch: it never reads instance state, so an uninitialised
            # instance answers identically and this helper does not have to
            # know each signature. If that function ever starts reading an
            # attribute, this construction has to change with it — it will
            # say so by raising at import, not by returning something wrong.
            exc = cls.__new__(cls)
        # No ``summary``: the key already labels the arm, and sourcing one
        # from a docstring would make every prose edit churn the committed
        # OpenAPI snapshots — a second drift surface, which is the thing
        # this helper exists to close.
        examples[_example_key(cls)] = {
            "value": {"detail": describe_token_rejection(exc)}
        }
    return examples


def _usable_coord_jwks(body: Any, *, url: str) -> dict[str, Any]:
    """``body`` as a JWK Set whose ``keys`` holds only entries a lookup can read.

    A JWK Set is an object whose ``keys`` is an array of objects (RFC 7517
    section 5). A body that is not an object, or whose ``keys`` is absent or
    not an array, is no JWK Set: the fetch failed, and callers answer it as
    they answer a transport fault. An entry that is not an object is no JWK.
    It is dropped, as that section has a reader ignore a JWK it cannot use,
    and the other entries stay usable. Without this a ``null`` ``keys``, or a
    string among the entries, raised ``TypeError`` or ``AttributeError`` from
    the key lookup in ``verify_token``: a 500 at every caller for as long as
    the set stayed cached.

    A set with no key that has a ``kid`` to look it up by is a failed fetch
    too: coord always serves its own key, and a refresh that cached such an
    answer would replace good keys with none and refuse every device token.
    Beside a usable key, an entry whose ``kid`` is no string is kept, because a
    foreign-issuer refusal names the kids that were served.
    """
    if not isinstance(body, dict) or "keys" not in body:
        served = reprlib.repr(body)[:_MAX_SERVED_TEXT_CHARS]
        raise CoordJWKSUnavailableError(
            f"coord JWKS missing 'keys' field: url={url} {served}"
        )
    keys = body["keys"]
    if not isinstance(keys, list):
        raise CoordJWKSUnavailableError(
            f"coord JWKS 'keys' is not an array: url={url} type={type(keys).__name__}"
        )
    usable = [key for key in keys if isinstance(key, dict)]
    if len(usable) != len(keys):
        logger.warning(
            "coord_jwks_entries_dropped",
            url=url,
            dropped=len(keys) - len(usable),
            kept=len(usable),
        )
    if not any(isinstance(key.get("kid"), str) and key["kid"] for key in usable):
        raise CoordJWKSUnavailableError(
            f"coord JWKS has no usable key: url={url} entries={len(keys)}"
        )
    return {**body, "keys": usable}


class CoordJWKSClient(JWKSCache[CoordJWKSUnavailableError]):
    """Cached verifier for coord-issued JWTs.

    Lifetime: process-wide singleton (see module-level
    ``coord_jwks_client`` below). The first verification after process start
    fetches the set; later ones reuse it under the rules of
    :class:`~app.services.jwks_cache.JWKSCache`, with ``ttl_s`` as its maximum
    age. With no usable set and no answer from coord, every token is rejected
    per the plan's failure-mode discipline.
    """

    _unavailable_error = CoordJWKSUnavailableError

    def __init__(
        self,
        coord_url: str,
        *,
        ttl_s: int = _JWKS_TTL_S,
        refresh_after_s: int = _JWKS_REFRESH_AFTER_S,
        fetch_wait_s: float = _JWKS_FETCH_WAIT_S,
        http_timeout_s: float = 10.0,
        forced_cooldown_s: float = _FORCED_REFRESH_COOLDOWN_S,
    ) -> None:
        super().__init__(
            max_age_s=ttl_s,
            refresh_after_s=refresh_after_s,
            fetch_wait_s=fetch_wait_s,
            forced_cooldown_s=forced_cooldown_s,
        )
        self._coord_url = coord_url.rstrip("/")
        self._http_timeout_s = http_timeout_s

    @property
    def coord_url(self) -> str:
        """The coord base URL this client resolved at construction time.

        Exposed so a rejection handler can name the URL it actually dialled.
        A wrong/unset ``COORD_DEVICE_URL`` and a genuinely unreachable coord
        produce the same operator-facing message otherwise, and the first is
        a config fix while the second is an outage.
        """
        return self._coord_url

    @property
    def _jwks_url(self) -> str:
        return f"{self._coord_url}/coord/auth/jwks"

    async def _fetch_jwks(self) -> Any:
        """Fetch coord's JWKS over HTTP and parse it. Raises on any failure.

        Its shape is ``_usable_coord_jwks``'s to check, which ``_load_jwks`` runs
        on whatever this returns. The request as a whole is bounded by
        ``http_timeout_s``: httpx's ``timeout=`` bounds each phase (connect, each
        read), not the total.

        Every raise names the resolved URL AND, for a transport fault, the
        underlying exception's concrete class. ``httpx.HTTPError`` covers
        ``ConnectTimeout``, ``ReadTimeout``, ``ConnectError``,
        ``ProxyError``… — states with completely different remedies that
        ``str(exc)`` frequently renders as the empty string.
        """
        url = self._jwks_url
        try:
            async with (
                asyncio.timeout(self._http_timeout_s),
                httpx.AsyncClient(
                    timeout=http_phase_timeout_s(self._http_timeout_s)
                ) as c,
            ):
                resp = await c.get(url)
        except (httpx.HTTPError, TimeoutError) as exc:
            raise CoordJWKSUnavailableError(
                f"coord JWKS fetch failed (transport): url={url} "
                f"timeout_s={self._http_timeout_s} "
                f"error_class={type(exc).__name__} error={exc}"
            ) from exc

        if resp.status_code != 200:
            raise CoordJWKSUnavailableError(
                f"coord JWKS fetch failed: url={url} "
                f"HTTP {resp.status_code} {resp.text[:_MAX_SERVED_TEXT_CHARS]}"
            )

        # ``json.loads`` raises ``RecursionError``, not ``ValueError``, for a body
        # nested past the interpreter's C recursion limit.
        try:
            return resp.json()
        except (ValueError, RecursionError) as exc:
            raise CoordJWKSUnavailableError(
                f"coord JWKS response not JSON: url={url} "
                f"{resp.text[:_MAX_SERVED_TEXT_CHARS]}"
            ) from exc

    async def _load_jwks(self) -> dict[str, Any]:
        return _usable_coord_jwks(await self._fetch_jwks(), url=self._jwks_url)

    def _on_fetched(
        self, jwks: dict[str, Any], *, forced: bool, background: bool
    ) -> None:
        logger.info(
            "coord_jwks_fetched",
            coord_url=self._coord_url,
            forced=forced,
            background=background,
            jwk_count=len(jwks.get("keys", [])),
            ttl_s=self._max_age_s,
        )

    def _on_refresh_failed(
        self,
        refusal: CoordJWKSUnavailableError,
        *,
        keys_age_s: float,
        usable_for_s: float,
    ) -> None:
        logger.warning(
            "coord_jwks_refresh_failed",
            jwks_age_s=round(keys_age_s),
            usable_for_s=round(usable_for_s),
            **jwks_failure_log_fields(refusal),
        )

    def _on_fetch_failed(self, refusal: CoordJWKSUnavailableError) -> None:
        logger.warning("coord_jwks_fetch_failed", **jwks_failure_log_fields(refusal))

    async def get_jwks(self, *, force_refresh: bool = False) -> dict[str, Any]:
        """The key set, under the rules of :mod:`app.services.jwks_cache`.

        ``force_refresh`` is the kid-miss path: the presented token names a
        key this cache has never seen, which is exactly what a coord key-id
        change looks like from here. Without it, a verifier holding a set
        from before the change rejects every legitimately-issued token until
        the next refresh — ``1008 "Invalid or expired device token."``,
        textually indistinguishable from the incident this module's error
        split exists to diagnose. Rate-limited by
        ``_FORCED_REFRESH_COOLDOWN_S``; when the cooldown is in force the
        cached copy is served and the caller's lookup fails as it would have,
        unless the last fetch failed, when this raises instead.
        """
        return await self._read_jwks(force_refresh=force_refresh)

    async def verify_token(
        self, token: str, *, expired_grace_s: int | None = None
    ) -> dict[str, Any]:
        """Verify a coord-issued JWT and return its decoded claims.

        ``expired_grace_s`` is an explicit OPT-IN, and ``None`` (the default)
        leaves verification exactly as it has always been: ``exp`` enforced
        with only the clock-skew leeway. When set, the token's SIGNATURE,
        ``kid`` and ``nbf``/``iat`` are verified as usual, it MUST still carry
        a numeric ``exp``, and it is accepted until ``exp + expired_grace_s``
        (never less than the normal leeway). Past that it raises
        :class:`CoordTokenExpiredError`. It exists for exactly one door — the
        ``/pending-redeem`` poll, whose whole premise is that the caller's
        device JWT has expired (plan
        ``2026-09-26-authenticate-and-perpetually-renew-a-specific-runner-from-qontinui-web``
        Phase 2); every other caller omits it.

        Raises:
            CoordJWKSUnavailableError: no usable JWKS could be had, or the
                wait for one passed ``fetch_wait_s``, or the token names a
                ``kid`` not in it while coord could not be asked.
            CoordTokenInvalidError: Token failed signature / claim
                validation (bad signature, expired, malformed, etc.).
            CoordTokenForeignIssuerError: (a ``CoordTokenInvalidError``) no
                served key carries the ``kid``. A ``kid`` outside coord's
                family raises it before any key read, so it costs no fetch
                and is answered while coord's key endpoint does not answer.
        """
        # A kid coord never mints (a Cognito bearer handed to a door that also
        # reads device tokens, typically) is refused here: no fetch can turn up
        # a key for it. A header that does not parse, or names no kid, says
        # nothing about anyone's key and takes the path below.
        if kid_outside_coord_family(token):
            foreign = str(pyjwt.get_unverified_header(token)["kid"])[:_MAX_KID_CHARS]
            served, _ = _named_served_kids(self._jwks)
            # The message cuts the kid's repr as well: a character repr
            # escapes takes up to ten characters there.
            raise CoordTokenForeignIssuerError(
                f"kid={repr(foreign)[: _MAX_KID_CHARS + 2]} is no coord key id "
                f"(every one starts {COORD_KID_PREFIX!r}), so the coord at "
                f"{self._coord_url} did not sign this token",
                coord_url=self._coord_url,
                token_kid=foreign,
                served_kids=served,
            )

        # One wait bound over both key reads (the second follows a kid miss).
        async with self._bounded_key_reads(url=self._jwks_url):
            try:
                jwks = await self.get_jwks()
            except CoordJWKSUnavailableError:
                raise
            except Exception as exc:  # defensive
                raise CoordJWKSUnavailableError(str(exc)) from exc

            # Parse the header to pick the right JWK by ``kid``. This is
            # signature-unverified; we only trust the resulting ``kid`` for
            # key-lookup, and PyJWT.decode below refuses any algorithm but the
            # matched key's own before doing any crypto.
            try:
                header = pyjwt.get_unverified_header(token)
            except _UNPARSEABLE_HEADER_ERRORS as exc:
                raise CoordTokenInvalidError(
                    f"token header malformed: {str(exc)[:_MAX_HEADER_ERROR_CHARS]}"
                ) from exc

            kid = header.get("kid")
            if not kid:
                raise CoordTokenInvalidError("token header missing 'kid'")
            # The kid is attacker-supplied (read from an UNVERIFIED header) and
            # otherwise unbounded, and it flows into an exception message that
            # callers log. Coerce and cap it so a caller cannot turn a rejection
            # into a log-write amplifier with content of its own choosing.
            kid = str(kid)[:_MAX_KID_CHARS]

            jwk_dict = next(
                (k for k in jwks.get("keys", []) if k.get("kid") == kid),
                None,
            )
            if jwk_dict is None:
                # A kid we have never seen is what a coord key-id change looks
                # like from here, so re-fetch ONCE and re-check before declaring
                # the token foreign. Without this, a set fetched before the
                # change rejects every legitimate token until its next refresh.
                # A refetch that fails is an unavailable JWKS, as the first
                # read's is.
                try:
                    jwks = await self.get_jwks(force_refresh=True)
                except CoordJWKSUnavailableError:
                    raise
                except Exception as exc:  # defensive
                    raise CoordJWKSUnavailableError(str(exc)) from exc
                jwk_dict = next(
                    (k for k in jwks.get("keys", []) if k.get("kid") == kid),
                    None,
                )

        if jwk_dict is None:
            served, unnamed = _named_served_kids(jwks)
            more = f" and {unnamed} more" if unnamed else ""
            raise CoordTokenForeignIssuerError(
                f"no JWK with kid={kid!r} in the JWKS served by "
                f"{self._coord_url} (it serves {served!r}{more}) — the token was "
                f"minted by a different coord than this backend verifies "
                f"against",
                coord_url=self._coord_url,
                token_kid=kid,
                served_kids=served,
            )

        # Materialize the JWK into a key object PyJWT can use. PyJWK
        # accepts our dict shape directly (``kty``/``crv``/``x``/``alg``)
        # and routes to the right backend (``Ed25519PublicKey`` for OKP).
        # PyJWT raises PyJWKError for an algorithm it lacks, InvalidKeyError (a
        # PyJWTError, not a PyJWKError) for an unsupported kty or crv or
        # malformed key material, NotImplementedError for ``"alg": "none"``,
        # TypeError for an unhashable ``alg`` (a falsy one reads as absent, and a
        # number is a PyJWKError), and KeyError for an ``oct`` key with no ``k``
        # (HMAC's loader reads it unguarded). Up to PyJWT 2.13 a key field that
        # is no string was a TypeError, and bytes it cannot decode or
        # cryptography refuses (an RSA exponent out of range, an EC point off
        # its curve) a ValueError; 2.15 wraps both in InvalidKeyError. Each is a
        # key no token verifies with. Some of those texts embed the whole entry, so
        # the refusal quotes at most `_MAX_SERVED_TEXT_CHARS` of it, and
        # building one for an entry nested deeper than the C stack can repr
        # raises RecursionError, which is caught for the same reason.
        try:
            jwk = pyjwt.PyJWK(jwk_dict)
        except (
            PyJWTError,
            ValueError,
            NotImplementedError,
            TypeError,
            KeyError,
            RecursionError,
        ) as exc:
            raise CoordTokenInvalidError(
                f"JWK materialization failed: {str(exc)[:_MAX_SERVED_TEXT_CHARS]}"
            ) from exc

        # The algorithm follows the KEY: the JWKS names it (``alg``, else
        # PyJWK derives it from ``kty``/``crv``), and the token is verified
        # with that one alone. Handing PyJWT the whole allowlist let a header
        # name RS256 or ES256 for coord's Ed25519 key, and PyJWT then raised a
        # bare TypeError preparing that key — a 500 at every caller where a
        # 401 belongs.
        if jwk.algorithm_name not in _COORD_SIGNING_ALGORITHMS:
            raise CoordTokenInvalidError(
                f"JWK kid={kid!r} names algorithm {jwk.algorithm_name!r}, "
                f"which coord does not sign with"
            )
        # An entry that carries its private half loads as a private key. PyJWT's
        # RSA verify cannot use one (an AttributeError, a 500 at every caller),
        # and its EC and EdDSA verifies use the public half they derive from
        # it. Either way the key is no longer secret, so anyone could have
        # signed the token: it is refused.
        if not isinstance(jwk.key, _PUBLIC_KEY_TYPES):
            raise CoordTokenInvalidError(
                f"JWK kid={kid!r} loads as {type(jwk.key).__name__}, which is not "
                f"a public key"
            )
        decode_options: Options = {"verify_aud": False}
        if expired_grace_s is not None:
            # Expiry is checked by hand below, against the widened window;
            # ``require`` keeps a token with NO exp from slipping through.
            decode_options["verify_exp"] = False
            decode_options["require"] = ["exp"]
        try:
            claims = pyjwt.decode(
                token,
                jwk.key,
                algorithms=[jwk.algorithm_name],
                options=decode_options,
                leeway=_CLOCK_SKEW_LEEWAY_S,
            )
        except ImmatureSignatureError as exc:
            # nbf/iat beyond the leeway. The signature DID verify, so this
            # is clock drift, not a key problem.
            raise CoordTokenNotYetValidError(f"token not yet valid: {exc}") from exc
        except ExpiredSignatureError as exc:
            # Verified against a key we know — it is simply stale. Kept
            # distinct from the signature arm so "expired" is only ever
            # claimed when the token really did expire.
            raise CoordTokenExpiredError(f"token expired: {exc}") from exc
        except PyJWTError as exc:
            raise CoordTokenInvalidError(f"token verification failed: {exc}") from exc

        if not isinstance(claims, dict):
            raise CoordTokenInvalidError("decoded JWT is not a JSON object")

        if expired_grace_s is not None:
            _check_exp_within_grace(claims, expired_grace_s)

        return claims


def _check_exp_within_grace(claims: dict[str, Any], expired_grace_s: int) -> None:
    """Reject a token whose ``exp`` is more than ``expired_grace_s`` past.

    ``pyjwt.decode`` already required ``exp`` to be present; this rejects a
    non-numeric one (PyJWT validates its type only when it verifies it) and
    applies the widened window.
    """
    exp = claims.get("exp")
    if isinstance(exp, bool) or not isinstance(exp, int | float):
        raise CoordTokenInvalidError("token 'exp' claim is not a number")
    window = max(int(expired_grace_s), _CLOCK_SKEW_LEEWAY_S)
    if time.time() > float(exp) + window:
        raise CoordTokenExpiredError(
            f"token expired more than {int(expired_grace_s)}s ago"
        )


# Process-wide singleton — wired at import time.
coord_jwks_client = CoordJWKSClient(coord_url=coord_device_base())


def jwks_failure_log_fields(exc: CoordJWKSUnavailableError) -> dict[str, Any]:
    """The structured fields every terminating JWKS-unavailable handler logs.

    Each handler answers its caller with a deliberately vague message —
    ``"Device authentication temporarily unavailable."`` on the WS handshake
    and the device-token dependency, ``"Memory authentication temporarily
    unavailable."`` on the memory router — so the *log line* is the whole
    diagnostic surface. ``str(exc)`` alone has repeatedly failed to separate
    a wrong ``COORD_DEVICE_URL`` (a config fix) from a genuinely unreachable
    coord (an outage), because httpx renders many transport faults with an
    empty ``str()``.

    Kept here rather than spelled out at each handler because the duplicated
    version already drifted: the field set shipped to two of the three
    handlers and the third kept logging ``error=str(exc)`` alone, which is
    exactly the undiagnosable state this replaced.

    ``coord_url`` names the URL the process-wide :data:`coord_jwks_client`
    resolved at construction — the same client all three handlers verify
    against, so it is the URL that was actually dialled.

    ``coord_url_setting`` names the SETTING that produced that URL, DERIVED via
    :func:`coord_device_setting_name` rather than written out: two settings can
    produce it (``COORD_URL`` on a single-coord deployment, ``COORD_DEVICE_URL``
    on a split box) and they are not interchangeable, so the URL alone leaves
    the reader guessing which knob to turn.
    """
    return {
        "error": str(exc),
        "failure": type(exc).__name__,
        "cause": type(exc.__cause__).__name__ if exc.__cause__ else None,
        "coord_url": coord_jwks_client.coord_url,
        "coord_url_setting": coord_device_setting_name(),
    }
