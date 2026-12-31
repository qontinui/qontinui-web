"""AWS Cognito JWKS fetcher + user-token JWT verification.

Phase 1 of the unified-Cognito-identity plan. The web backend must
accept AWS Cognito user-pool JWTs as a valid session *in addition to*
the existing FastAPI-Users local HS256 JWT (dual-accept). This module
is the Cognito half: it fetches the pool JWKS, refreshes it in the
background after 15 minutes and stops using it after 24 hours (so a key
Cognito withdraws stops being trusted without a restart), refreshes at once
on a ``kid``-miss (covers a newly added key), and verifies a presented token.

Design mirrors ``app/services/coord_jwks.py`` (coord device-token
verifier) and ``qontinui-coord/src/auth_sso.rs`` ``JwksCache`` /
``verify_token``: process-wide singleton, fetch-on-cold-start,
force-refresh on key-not-found. The caching rules are those of
:mod:`app.services.jwks_cache`, shared with the coord verifier: one fetch at
a time, and no lock held across it.

Verification gates (all must pass):

1. RS256 JWS signature against the JWK in the pool JWKS matching the
   token header ``kid``.
2. ``iss`` equals the configured pool issuer
   (``https://cognito-idp.<region>.amazonaws.com/<pool_id>``).
3. ``aud`` OR ``client_id`` is in the configured allowed-audience set.
   Cognito **ID tokens** carry the app-client id in ``aud``; Cognito
   **access tokens** carry it in ``client_id`` (and have no ``aud``).
   A token is accepted if *either* claim is in the allowed set.
4. ``exp`` is in the future (with a small clock-skew leeway).

We use ``PyJWT`` (with its ``cryptography`` backend) rather than
``python-jose`` to stay consistent with ``coord_jwks.py`` (the other
JWKS verifier in this codebase) and because ``PyJWK`` materializes a
Cognito RSA JWK directly. Both libs are already backend deps; we reuse
the one the sibling verifier uses.

Failure-mode discipline (per the coord verifier precedent): with no key set
young enough to use and Cognito unreachable, REJECT — never silently fall
back to "trust the token". The refusal is ``CognitoJWKSUnavailableError``,
which callers answer with a retryable 503, not a 401.
"""

from __future__ import annotations

import asyncio
import reprlib
from typing import Any

import httpx
import jwt as pyjwt
import structlog
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPublicKey
from jwt.exceptions import (
    InvalidTokenError,
    PyJWTError,
)

from app.core.config import cognito_issuer_setting_name, settings
from app.services.coord_jwks import COORD_KID_PREFIX
from app.services.jwks_cache import JWKSCache, http_phase_timeout_s

logger = structlog.get_logger(__name__)

# Minimum interval between FORCED (kid-miss-driven) JWKS refetches. Matches
# coord's `auth_sso::FORCED_REFRESH_COOLDOWN` and this package's own
# `coord_jwks._FORCED_REFRESH_COOLDOWN_S`, so all three doors throttle a
# stream of unknown kids identically.
_FORCED_REFRESH_COOLDOWN_S = 30

# A set older than this is replaced by a fetch behind the requests it still
# answers. Matches `coord_jwks._JWKS_REFRESH_AFTER_S`. With Cognito answering,
# a key it withdrew is dropped by the first request after this age.
_JWKS_REFRESH_AFTER_S = 900

# A set older than this is not used, so a withdrawn key is trusted no longer
# than this even while every refresh fails. Far above coord's hour on purpose:
# past it no one can sign in, so a Cognito outage of some hours must fit inside.
_JWKS_MAX_AGE_S = 86400

# The longest one verification waits for the pool's keys, over all its reads.
# Not less than one fetch's deadline (``http_timeout_s``): a waiter that gave up
# sooner would answer 503 for a fetch that went on to succeed. coord's memory
# client, which gives up after 10 s, never waits here: a coord ``kid`` is
# refused before any key read.
_JWKS_FETCH_WAIT_S = 10.0

# Cap on the attacker-controlled ``kid`` where it reaches an exception
# message, which ``cognito_user`` logs at WARNING on a PRE-AUTH path.
# Matches `coord_jwks._MAX_KID_CHARS`, for the same reason: the kid is read
# from an UNVERIFIED header and is otherwise unbounded, so without a cap a
# caller can choose the content of a log write and repeat it at will.
# Cognito's own kids are ~44 chars, so 64 truncates nothing real.
_MAX_KID_CHARS = 64

# What reading a token's unverified header can raise for a bearer the caller
# chose, as in `coord_jwks`: PyJWT answers most malformed headers with
# ``InvalidTokenError``, but lets encoding's ``UnicodeEncodeError`` (a lone
# surrogate, a ``ValueError``) leave as it is, and up to 2.13 also let
# ``json.loads``'s ``RecursionError`` (a header nested past the interpreter's C
# recursion limit, a bearer of a few KB). Either is a token that does not
# parse, never a 500.
_UNPARSEABLE_HEADER_ERRORS = (InvalidTokenError, ValueError, RecursionError)

# Cap on PyJWT's text where a refused header's error reaches an exception
# message, which `cognito_user` logs. Matches `coord_jwks._MAX_HEADER_ERROR_CHARS`,
# for the same reason: PyJWT echoes an unsupported ``crit`` entry whole.
_MAX_HEADER_ERROR_CHARS = 120

# Cap on what a refusal quotes of the JWKS URL's answer. Matches
# `coord_jwks._MAX_SERVED_TEXT_CHARS`: a response that is not JSON, a body
# that is no JWK Set in its ``reprlib`` form, bounded in depth as well, and
# PyJWT's text for an entry it cannot load, which can embed the whole entry,
# since each refusal is logged and a fetch's on every fetch.
_MAX_SERVED_TEXT_CHARS = 200

# Clock-skew tolerance for ``exp`` / ``iat`` validation. Web and Cognito
# run on different clocks; standard distributed-JWT practice is 30-60s.
# 30s matches the coord verifier's floor.
_CLOCK_SKEW_LEEWAY_S = 30

# Cognito signs user-pool tokens with RS256 exclusively. We pin the
# algorithm allowlist to RS256 (asymmetric, pool-key-pair) so a token
# cannot smuggle in an HMAC ("alg confusion") attack against the JWK.
_ALLOWED_ALGORITHMS = ["RS256"]


class CognitoJWKSUnavailableError(RuntimeError):
    """Raised when the pool JWKS could not be had to answer with: no set young
    enough to use, or a ``kid`` miss while Cognito could not be asked."""


class CognitoNotConfiguredError(CognitoJWKSUnavailableError):
    """Raised for a token only Cognito could check, on a server with no issuer.

    A subclass, because the token's holder is in the same position: the token
    was never checked. Only the operator's remedy differs.
    """


class CognitoTokenInvalidError(RuntimeError):
    """Raised when a presented Cognito JWT fails verification."""


def _usable_cognito_jwks(body: Any, *, url: str) -> dict[str, Any]:
    """``body`` as a JWK Set whose ``keys`` holds only entries a lookup can read.

    A body that is not an object, or whose ``keys`` is absent or not an array,
    is no JWK Set (the fetch failed), and an entry that is not an object, or
    has no ``kid`` to look it up by, is dropped, as RFC 7517 section 5 has a
    reader ignore a JWK it cannot use.
    Without it a ``null`` ``keys`` was cached before anything read it, and a
    string entry stayed in the cached set. The lookup in ``_find_jwk`` then
    raised ``TypeError`` or ``AttributeError`` before the kid-miss refetch, and
    ``verify_token`` answers that as an unavailable JWKS, for every Cognito
    token, for as long as the set is cached.

    A set left with no entry is a failed fetch too: a user pool always has
    signing keys, and a refresh that cached such an answer would replace good
    keys with none and refuse every token as invalid.
    """
    if not isinstance(body, dict) or "keys" not in body:
        served = reprlib.repr(body)[:_MAX_SERVED_TEXT_CHARS]
        raise CognitoJWKSUnavailableError(
            f"Cognito JWKS missing 'keys' field: url={url} {served}"
        )
    keys = body["keys"]
    if not isinstance(keys, list):
        raise CognitoJWKSUnavailableError(
            f"Cognito JWKS 'keys' is not an array: url={url} type={type(keys).__name__}"
        )
    usable = [
        key
        for key in keys
        if isinstance(key, dict) and isinstance(key.get("kid"), str) and key["kid"]
    ]
    if len(usable) != len(keys):
        logger.warning(
            "cognito_jwks_entries_dropped",
            jwks_url=url,
            dropped=len(keys) - len(usable),
            kept=len(usable),
        )
    if not usable:
        raise CognitoJWKSUnavailableError(
            f"Cognito JWKS has no usable key: url={url} entries={len(keys)}"
        )
    return {**body, "keys": usable}


class CognitoJWKSClient(JWKSCache[CognitoJWKSUnavailableError]):
    """Cached verifier for Cognito user-pool JWTs.

    Lifetime: process-wide singleton (see module-level
    ``cognito_jwks_client`` below). The first verification after process
    start fetches the set, which is then used under the rules of
    :class:`~app.services.jwks_cache.JWKSCache`: refreshed in the background
    after ``_JWKS_REFRESH_AFTER_S``, not used past ``_JWKS_MAX_AGE_S``. A
    ``kid`` not present in it forces a single re-fetch (absorbs Cognito key
    rotation), then the token is rejected if the key is still absent. A
    request the cached set can answer never waits for a fetch.
    """

    _unavailable_error = CognitoJWKSUnavailableError

    def __init__(
        self,
        *,
        issuer: str,
        allowed_audiences: list[str],
        jwks_url: str | None = None,
        http_timeout_s: float = 10.0,
        fetch_wait_s: float = _JWKS_FETCH_WAIT_S,
    ) -> None:
        super().__init__(
            max_age_s=_JWKS_MAX_AGE_S,
            refresh_after_s=_JWKS_REFRESH_AFTER_S,
            fetch_wait_s=fetch_wait_s,
            forced_cooldown_s=_FORCED_REFRESH_COOLDOWN_S,
        )
        self._issuer = issuer.rstrip("/")
        self._allowed_audiences = set(allowed_audiences)
        self._jwks_url = jwks_url or f"{self._issuer}/.well-known/jwks.json"
        self._http_timeout_s = http_timeout_s

    @property
    def configured(self) -> bool:
        """Whether the issuer is configured (Cognito accept enabled)."""
        return bool(self._issuer)

    @property
    def issuer(self) -> str:
        return self._issuer

    @property
    def jwks_url(self) -> str:
        """The JWKS URL this client actually dials.

        Exposed for the same reason ``CoordJWKSClient.coord_url`` is: a
        handler logging a fetch failure needs the URL that was dialled
        without re-deriving it from settings — a re-derivation can disagree
        with the value in force, and then the log names a URL nobody called.
        """
        return self._jwks_url

    async def _fetch_jwks(self) -> Any:
        """Fetch the pool JWKS over HTTP and parse it. Raises on any failure.

        Its shape is ``_usable_cognito_jwks``'s to check, which ``_load_jwks``
        runs on whatever this returns. The request as a whole is bounded by
        ``http_timeout_s``: httpx's ``timeout=`` bounds each phase (connect, each
        read), not the total.

        Every raise names the URL dialled AND, for a transport fault, the
        underlying exception's concrete class — the same rule
        ``CoordJWKSClient._fetch_jwks`` follows, for the same reason:
        ``httpx.HTTPError`` covers ``ConnectTimeout``, ``ReadTimeout``,
        ``ConnectError``, ``ProxyError``… — states with completely different
        remedies that ``str(exc)`` frequently renders as the empty string.
        This door carried the pre-fix shape (``f"...: {exc}"``, no URL) after
        the coord door was repaired; it is a hand-copy, and it drifted.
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
            raise CognitoJWKSUnavailableError(
                f"Cognito JWKS fetch failed (transport): url={url} "
                f"timeout_s={self._http_timeout_s} "
                f"error_class={type(exc).__name__} error={exc}"
            ) from exc

        if resp.status_code != 200:
            raise CognitoJWKSUnavailableError(
                f"Cognito JWKS fetch failed: url={url} "
                f"HTTP {resp.status_code} {resp.text[:_MAX_SERVED_TEXT_CHARS]}"
            )

        # ``json.loads`` raises ``RecursionError``, not ``ValueError``, for a body
        # nested past the interpreter's C recursion limit.
        try:
            return resp.json()
        except (ValueError, RecursionError) as exc:
            raise CognitoJWKSUnavailableError(
                f"Cognito JWKS response not JSON: url={url} "
                f"{resp.text[:_MAX_SERVED_TEXT_CHARS]}"
            ) from exc

    async def _load_jwks(self) -> dict[str, Any]:
        return _usable_cognito_jwks(await self._fetch_jwks(), url=self._jwks_url)

    def _on_fetched(
        self, jwks: dict[str, Any], *, forced: bool, background: bool
    ) -> None:
        logger.info(
            "cognito_jwks_fetched",
            jwks_url=self._jwks_url,
            jwk_count=len(jwks.get("keys", [])),
            forced=forced,
            background=background,
        )

    def _on_refresh_failed(
        self,
        refusal: CognitoJWKSUnavailableError,
        *,
        keys_age_s: float,
        usable_for_s: float,
    ) -> None:
        logger.warning(
            "cognito_jwks_refresh_failed",
            jwks_age_s=round(keys_age_s),
            usable_for_s=round(usable_for_s),
            **cognito_jwks_failure_log_fields(refusal),
        )

    def _on_fetch_failed(self, refusal: CognitoJWKSUnavailableError) -> None:
        logger.warning(
            "cognito_jwks_fetch_failed", **cognito_jwks_failure_log_fields(refusal)
        )

    async def _get_jwks(self, *, force_refresh: bool) -> dict[str, Any]:
        """The key set, under the rules of :mod:`app.services.jwks_cache`.

        A ``kid``-miss is handled by the caller passing ``force_refresh=True``.

        Forced refetches are RATE-LIMITED. ``kid`` is read from an
        unverified header, so it is attacker-controlled: without a
        cooldown, any unauthenticated caller could drive one outbound
        Cognito round-trip per request simply by presenting a token with
        an unknown ``kid`` — an amplification vector. The cooldown collapses
        a stream of unknown kids to at most one fetch per window, at the
        cost of at most one window of kid-miss rejections in the pathological
        single-key-rotation case. While the last fetch failed, such a miss
        raises instead of being answered from the old set.

        Mirrors coord's own ``auth_sso::FORCED_REFRESH_COOLDOWN`` and the
        sibling ``coord_jwks`` client, which already do exactly this.
        """
        return await self._read_jwks(force_refresh=force_refresh)

    def _find_jwk(self, jwks: dict[str, Any], kid: str) -> dict[str, Any] | None:
        return next(
            (k for k in jwks.get("keys", []) if k.get("kid") == kid),
            None,
        )

    async def verify_token(self, token: str) -> dict[str, Any]:
        """Verify a Cognito user-pool JWT and return its decoded claims.

        Raises:
            CognitoNotConfiguredError: no issuer is configured, and the token
                is not one of those refused below whatever the settings are:
                malformed, without a ``kid``, or with one of coord's.
            CognitoJWKSUnavailableError: no JWKS could be had, or the wait
                for one passed ``fetch_wait_s``, or the token names a ``kid``
                not in it while Cognito could not be asked.
            CognitoTokenInvalidError: Token failed signature / claim
                validation (bad signature, expired, wrong issuer/audience,
                unknown ``kid``, malformed, etc.), or its ``kid`` is one of
                coord's.
        """
        # Parse the header to pick the JWK by ``kid``. Signature-unverified;
        # the ``kid`` is only used for key lookup and ``decode`` below
        # re-validates the algorithm against the allowlist before any crypto.
        try:
            header = pyjwt.get_unverified_header(token)
        except _UNPARSEABLE_HEADER_ERRORS as exc:
            raise CognitoTokenInvalidError(
                f"token header malformed: {str(exc)[:_MAX_HEADER_ERROR_CHARS]}"
            ) from exc

        kid = header.get("kid")
        if not kid:
            raise CognitoTokenInvalidError("token header missing 'kid'")
        # Coerce and cap before the kid can reach the unknown-kid exception
        # message below, which `cognito_user` logs. Same treatment as the
        # sibling `coord_jwks`; see `_MAX_KID_CHARS`.
        kid = str(kid)[:_MAX_KID_CHARS]
        # A coord device token reaches this door on routes that take either
        # family. Cognito never signs a coord kid, so no fetch could find it.
        if kid.startswith(COORD_KID_PREFIX):
            raise CognitoTokenInvalidError(
                f"kid={kid!r} is a coord key id, which Cognito never signs"
            )

        # After the checks above, so a bearer that is not Cognito's is still
        # refused as such and a route that also takes device tokens tries it
        # there. Before the key reads: with no issuer there is no pool to ask.
        if not self.configured:
            raise CognitoNotConfiguredError("Cognito issuer not configured")

        # First pass against the cached set; on a kid-miss, force one
        # refresh to absorb Cognito signing-key rotation. One wait bound covers
        # both reads.
        try:
            async with self._bounded_key_reads(url=self._jwks_url):
                jwks = await self._get_jwks(force_refresh=False)
                jwk_dict = self._find_jwk(jwks, kid)
                if jwk_dict is None:
                    jwks = await self._get_jwks(force_refresh=True)
                    jwk_dict = self._find_jwk(jwks, kid)
        except CognitoJWKSUnavailableError:
            raise
        except Exception as exc:  # defensive
            raise CognitoJWKSUnavailableError(str(exc)) from exc

        if jwk_dict is None:
            raise CognitoTokenInvalidError(f"no JWK with kid={kid!r} in Cognito JWKS")

        # PyJWK refuses a key it cannot load with more than PyJWKError: an
        # InvalidKeyError, a TypeError, a KeyError, a NotImplementedError or (up
        # to PyJWT 2.13) a ValueError, as `coord_jwks.verify_token` lists, and a
        # RecursionError when the text naming an entry nested deeper than the C
        # stack can repr overflows it. Each is a key no token verifies with, so
        # each refuses the token rather than answering it 500. Some of those
        # texts embed the whole entry, so the refusal quotes at most
        # `_MAX_SERVED_TEXT_CHARS` of it.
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
            raise CognitoTokenInvalidError(
                f"JWK materialization failed: {str(exc)[:_MAX_SERVED_TEXT_CHARS]}"
            ) from exc

        # Cognito signs RS256 with RSA key pairs, so a key that loads as anything
        # but an RSA public key is refused before PyJWT sees it. PyJWT raised a
        # bare TypeError preparing an EC or Ed25519 key for an RS256 header, and
        # an entry that carries its private half loads as a private key, which
        # PyJWT's RSA verify cannot use (an AttributeError). Each was a 500 at
        # every caller where a 401 belongs; `coord_jwks.verify_token` refuses both.
        if not isinstance(jwk.key, RSAPublicKey):
            raise CognitoTokenInvalidError(
                f"JWK kid={kid!r} loads as {type(jwk.key).__name__}, which is not "
                f"an RSA public key"
            )

        # Verify signature + iss + exp. Audience is checked manually below
        # because Cognito splits the app-client id across ``aud`` (ID
        # tokens) and ``client_id`` (access tokens); PyJWT's built-in
        # ``aud`` check only inspects ``aud``.
        try:
            claims = pyjwt.decode(
                token,
                jwk.key,
                algorithms=_ALLOWED_ALGORITHMS,
                issuer=self._issuer,
                options={"verify_aud": False, "require": ["exp", "iss"]},
                leeway=_CLOCK_SKEW_LEEWAY_S,
            )
        except PyJWTError as exc:
            raise CognitoTokenInvalidError(f"token verification failed: {exc}") from exc

        if not isinstance(claims, dict):
            raise CognitoTokenInvalidError("decoded JWT is not a JSON object")

        self._check_audience(claims)
        return claims

    def _check_audience(self, claims: dict[str, Any]) -> None:
        """Accept the token if ``aud`` OR ``client_id`` is allowed.

        An empty allowed-audience set means "do not constrain audience"
        (dev / single-client deployments); production always configures
        the set. ``aud`` may be a string or a list per RFC 7519.
        """
        if not self._allowed_audiences:
            return

        candidates: set[str] = set()
        aud = claims.get("aud")
        if isinstance(aud, str):
            candidates.add(aud)
        elif isinstance(aud, list):
            candidates.update(str(a) for a in aud)
        client_id = claims.get("client_id")
        if isinstance(client_id, str):
            candidates.add(client_id)

        if candidates & self._allowed_audiences:
            return

        raise CognitoTokenInvalidError(
            "token audience not allowed: "
            f"aud/client_id={sorted(candidates)} not in allowed set"
        )


def _build_default_client() -> CognitoJWKSClient:
    """Wire the process-wide client from settings."""
    return CognitoJWKSClient(
        issuer=settings.COGNITO_ISSUER,
        allowed_audiences=settings.cognito_allowed_audiences_list,
    )


# Process-wide singleton — wired at import time. Re-created lazily only
# in tests via the constructor.
cognito_jwks_client = _build_default_client()


def cognito_jwks_failure_log_fields(exc: CognitoJWKSUnavailableError) -> dict[str, Any]:
    """The structured fields every terminating Cognito-JWKS-unavailable handler logs.

    The Cognito twin of ``coord_jwks.jwks_failure_log_fields``, and kept
    beside its client for the same reason that one is: each handler answers
    its caller with a deliberately vague message (discriminators
    ``cognito_identity_check_unavailable`` on the identity-link route and
    ``cognito_sign_in_unavailable`` at sign-in) — so the *log line*
    is the whole diagnostic surface, and ``str(exc)`` alone cannot separate a
    wrong issuer (a config fix) from an unreachable Cognito (an outage).

    ``jwks_url`` names the URL the process-wide :data:`cognito_jwks_client`
    resolved at construction — the client both handlers verify against, so
    it is the URL that was actually dialled.

    ``issuer_setting`` names the SETTING that produced it, DERIVED via
    :func:`cognito_issuer_setting_name` rather than written out: an explicit
    ``COGNITO_ISSUER`` and a derived ``COGNITO_REGION`` +
    ``COGNITO_USER_POOL_ID`` both produce the issuer and they are not
    interchangeable, so the URL alone leaves the reader guessing which knob
    to turn.
    """
    return {
        "error": str(exc),
        "failure": type(exc).__name__,
        "cause": type(exc.__cause__).__name__ if exc.__cause__ else None,
        "jwks_url": cognito_jwks_client.jwks_url,
        "issuer_setting": cognito_issuer_setting_name(),
    }
