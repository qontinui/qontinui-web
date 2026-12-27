"""Which qontinui-runner release do we stand behind?

Anyone who can push to the public runner repository can publish a GitHub
release, attach files to it and mark it latest. So nothing here believes the
``latest`` flag, a release title or a manifest: a release counts only when its
Windows installer verifies against the updater signing key AND the version that
key signed equals the release's tag. (Plan ``2026-12-08-installed-runners-update-
from-whatever-release-a-push-holder-marks-latest``, decisions D4 and D7.)

Two halves:

* :func:`refresh_verified_releases` runs on the scheduler, which holds a
  Postgres advisory lock per task, so one worker verifies at a time. It lists
  the releases, checks the newest ones and stores the outcome in Redis.
* :func:`load_state` and :func:`installer_problem` serve requests. They never
  verify or download anything; :func:`installer_problem` only asks GitHub
  whether the verified file is still the one behind the link.

What is stored in Redis, under ``releases:runner:v1:``:

* ``sig:<asset id>:<updated_at>`` - the text of a ``.sig`` asset.
* ``digest:<asset id>:<updated_at>`` - the hashes of an installer, so each file
  is downloaded once for all workers. Signatures are checked again from these
  on every refresh, which costs microseconds and means a changed key list or an
  edited tag takes effect without another download.
* ``state:<key list fingerprint>`` - what requests serve.
* ``high-water`` - the newest version ever verified. When that release is gone
  the state says ``verified_release_withdrawn`` instead of offering an older
  one. Publishing a newer signed release clears it. To accept an older one on
  purpose, delete this key.

Failure is closed. Before the first refresh finishes, or while Redis is down,
the answer is "unavailable" with the reason, never an unverified file. While
GitHub is down the last verified state is still served, with its
``checked_at``, but a download is refused because the link cannot be confirmed.
"""

from __future__ import annotations

import asyncio
import hashlib
import os
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Final, Literal

import httpx
import structlog
from pydantic import BaseModel, ValidationError
from redis.asyncio import Redis
from redis.exceptions import RedisError

from app.config.redis_config import get_redis
from app.core.config import settings
from app.core.single_flight_cache import SingleFlightCache
from app.services.updater_signature import (
    SignatureRefused,
    TrustedKey,
    VerifiedSignature,
    Version,
    format_version,
    parse_public_key,
    parse_version,
    read_signature,
)

logger = structlog.get_logger(__name__)

#: The updater keys we trust, as ``plugins.updater.pubkey`` in the runner's
#: ``tauri.conf.json`` spells them. Code, not configuration: whoever can edit
#: the deployment's settings must not be able to swap the root of trust. A list
#: so both keys can be held during a rotation.
TRUSTED_PUBKEYS: tuple[str, ...] = (
    # Key id C130B2A9508E8629.
    "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEMxMzBCMkE5NTA4RTg2MjkK"
    "UldRcGhvNVFxYkl3d1MzTDd5dkNYYTlNK0QvRXp6bXo3NG5DeitobmZyQW5LK1NmSUZoZktLZ1cK",
)

GITHUB_REPO: Final = "qontinui/qontinui-runner"
_API: Final = f"https://api.github.com/repos/{GITHUB_REPO}/releases"
_DOWNLOADS: Final = f"https://github.com/{GITHUB_REPO}/releases/download"
_INSTALLER_SUFFIX: Final = "_x64-setup.exe"

#: The scheduler's cadence: 12 list calls an hour of GitHub's anonymous 60.
REFRESH_INTERVAL_SECONDS: Final = 300.0
#: Every replica ticks on its own clock, so a tick this soon after a finished
#: refresh has nothing to do.
_MIN_REFRESH_GAP_SECONDS: Final = 240.0
#: How long one answer about a link is reused, at most 30 calls an hour.
RECHECK_TTL_SECONDS: Final = 120.0
#: How many earlier verified releases to offer beside the current one.
PREVIOUS_LIMIT: Final = 5

_PAGE_SIZE: Final = 100
_MAX_PAGES: Final = 5
_MAX_SIGNATURE_FETCHES_PER_RUN: Final = 40
_MAX_SIGNATURE_BYTES: Final = 8 * 1024
_MAX_INSTALLER_BYTES: Final = 1024**3
_CHUNK_BYTES: Final = 1024**2
_CACHE_TTL_SECONDS: Final = 90 * 24 * 3600
_API_TIMEOUT: Final = httpx.Timeout(10.0, connect=5.0)
_DOWNLOAD_TIMEOUT: Final = httpx.Timeout(30.0, connect=5.0)

_PREFIX: Final = "releases:runner:v1:"
_HIGH_WATER_KEY: Final = f"{_PREFIX}high-water"

Reason = Literal[
    # No refresh has finished yet, or one could not reach every file.
    "verification_pending",
    # GitHub has not answered since these releases were last looked up.
    "github_unreachable",
    "no_verified_release",
    "verified_release_withdrawn",
    # Redis, where the results live, did not answer.
    "verification_store_unavailable",
    # TRUSTED_PUBKEYS holds no usable key.
    "no_trusted_key",
    # Redirect time: the file behind the link is not the verified one.
    "asset_changed",
    # Redirect time: GitHub did not say whether it is.
    "asset_recheck_failed",
]


class VerifiedRelease(BaseModel):
    """A release whose installer verified and whose signed version is its tag."""

    version: str
    tag: str
    name: str | None
    published_at: str | None
    html_url: str
    release_id: int
    asset_id: int
    asset_name: str
    asset_updated_at: str
    asset_url: str
    size: int
    content_type: str | None
    sha256: str
    signature: str
    signature_url: str
    key_id: str
    #: The signature carries ``version:``. Without it (every release signed
    #: before the CLI wrote one) installed runners refuse the update, so such a
    #: release is offered on the page and never in the updater manifest.
    version_bound: bool


class ReleaseState(BaseModel):
    """The outcome of the last refresh. ``reason`` is set iff ``current`` is not."""

    checked_at: datetime | None = None
    reason: Reason | None = None
    current: VerifiedRelease | None = None
    updater: VerifiedRelease | None = None
    previous: list[VerifiedRelease] = []


class _HighWater(BaseModel):
    version: str
    key_id: str


class _Digests(BaseModel):
    sha256: str
    blake2b: str


@dataclass(frozen=True)
class _Candidate:
    version: Version
    release: dict[str, Any]
    installer: dict[str, Any]
    signature: dict[str, Any]


class _Unsettled(Exception):
    """This file could not be checked now; that is not a verdict on it."""


def _client_factory(timeout: httpx.Timeout) -> httpx.AsyncClient:
    """Module-level so tests can put an ``httpx.MockTransport`` behind it."""
    return httpx.AsyncClient(timeout=timeout, follow_redirects=True)


def _api_headers(accept: str = "application/vnd.github+json") -> dict[str, str]:
    headers = {"Accept": accept, "X-GitHub-Api-Version": "2022-11-28"}
    # Optional: the repository is public, a token only raises the rate limit.
    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


def trusted_keys() -> list[TrustedKey]:
    """The usable entries of :data:`TRUSTED_PUBKEYS`; a bad one is logged."""
    keys: list[TrustedKey] = []
    for position, text in enumerate(TRUSTED_PUBKEYS):
        try:
            keys.append(parse_public_key(text))
        except (SignatureRefused, ValueError) as e:
            logger.error(
                "runner_release_pubkey_unusable", position=position, error=str(e)
            )
    return keys


def _state_key(keys: Sequence[TrustedKey]) -> str:
    """One state per key list, so a revoked key's verdicts are never served."""
    fingerprint = hashlib.sha256()
    for key in sorted(keys, key=lambda k: k.key_id):
        fingerprint.update(key.key_id_bytes + key.key.public_bytes_raw())
    return f"{_PREFIX}state:{fingerprint.hexdigest()[:16]}"


# --- reading -----------------------------------------------------------------


async def load_state() -> ReleaseState:
    """What the last refresh established. Never raises, never verifies."""
    keys = trusted_keys()
    if not keys:
        return ReleaseState(reason="no_trusted_key")
    if not settings.REDIS_ENABLED:
        return ReleaseState(reason="verification_store_unavailable")
    try:
        state = await _read_state(await get_redis(), keys)
    except (RedisError, OSError) as e:
        logger.warning("runner_release_state_unreadable", error=str(e))
        return ReleaseState(reason="verification_store_unavailable")
    return state or ReleaseState(reason="verification_pending")


async def _read_state(redis: Redis, keys: Sequence[TrustedKey]) -> ReleaseState | None:
    raw = await redis.get(_state_key(keys))
    if raw is None:
        return None
    try:
        return ReleaseState.model_validate_json(raw)
    except ValidationError as e:
        logger.warning("runner_release_state_malformed", error=str(e))
        return None


_rechecks: SingleFlightCache[tuple[int, int, str], Reason | None] = SingleFlightCache(
    ttl_seconds=RECHECK_TTL_SECONDS, max_entries=16
)


async def installer_problem(release: VerifiedRelease) -> Reason | None:
    """Why the verified link must not be followed now; ``None`` when it may.

    A release's files can be deleted, renamed and uploaded again under the same
    name, which leaves the URL working and pointing at other bytes. So before a
    redirect GitHub is asked whether the release still holds the asset that was
    verified. One answer is reused for :data:`RECHECK_TTL_SECONDS`, failures
    included, so traffic cannot spend the rate limit.
    """

    async def ask() -> tuple[Reason | None, bool]:
        return await _recheck(release), True

    key = (release.release_id, release.asset_id, release.asset_updated_at)
    problem, _age = await _rechecks.get_or_load(key, ask)
    return problem


async def _recheck(release: VerifiedRelease) -> Reason | None:
    try:
        async with _client_factory(_API_TIMEOUT) as client:
            resp = await client.get(
                f"{_API}/{release.release_id}", headers=_api_headers()
            )
            if resp.status_code != 404:
                resp.raise_for_status()
                found = resp.json()
            else:
                found = {}
        unchanged = _still_holds(found, release)
    except (httpx.HTTPError, ValueError, TypeError, AttributeError) as e:
        logger.warning("runner_release_recheck_failed", tag=release.tag, error=str(e))
        return "asset_recheck_failed"
    if unchanged:
        return None
    logger.error(
        "runner_release_asset_changed", tag=release.tag, asset_id=release.asset_id
    )
    return "asset_changed"


def _still_holds(found: dict[str, Any], release: VerifiedRelease) -> bool:
    if (
        found.get("tag_name") != release.tag
        or found.get("draft") is not False
        or found.get("prerelease") is not False
    ):
        return False
    return any(
        asset.get("id") == release.asset_id
        and asset.get("name") == release.asset_name
        and asset.get("updated_at") == release.asset_updated_at
        and asset.get("size") == release.size
        and asset.get("browser_download_url") == release.asset_url
        and _digest_agrees(asset, release.sha256)
        for asset in found.get("assets", [])
    )


def _digest_agrees(asset: dict[str, Any], sha256: str) -> bool:
    """GitHub's own digest, where it sends one, must be the hash we computed."""
    digest = asset.get("digest")
    return digest is None or digest == f"sha256:{sha256}"


# --- refreshing --------------------------------------------------------------


async def refresh_verified_releases() -> dict[str, Any]:
    """Look at the releases, verify what is new, store what may be served."""
    keys = trusted_keys()
    if not keys:
        return {"skipped": "no_trusted_key"}
    redis = await get_redis()
    before = await _read_state(redis, keys)
    now = datetime.now(UTC)
    if (
        before is not None
        and before.checked_at is not None
        and (now - before.checked_at).total_seconds() < _MIN_REFRESH_GAP_SECONDS
    ):
        return {"skipped": "fresh"}
    try:
        releases, complete = await _list_releases()
    except (httpx.HTTPError, ValueError) as e:
        logger.warning("runner_release_list_failed", error=str(e))
        if before is None:
            await _write_state(redis, keys, ReleaseState(reason="github_unreachable"))
        return {"failed": "github_unreachable"}
    return await _Refresh(redis, keys, now, settled=complete).run(releases)


async def _list_releases() -> tuple[list[dict[str, Any]], bool]:
    """The published releases, and whether that is all of them."""
    releases: list[dict[str, Any]] = []
    async with _client_factory(_API_TIMEOUT) as client:
        for page in range(1, _MAX_PAGES + 1):
            resp = await client.get(
                _API,
                params={"per_page": _PAGE_SIZE, "page": page},
                headers=_api_headers(),
            )
            resp.raise_for_status()
            found = resp.json()
            if not isinstance(found, list):
                raise ValueError("GitHub did not answer with a list of releases")
            releases.extend(found)
            if len(found) < _PAGE_SIZE:
                return releases, True
    logger.warning("runner_release_list_truncated", pages=_MAX_PAGES)
    return releases, False


def _candidates(releases: list[dict[str, Any]]) -> list[_Candidate]:
    """Signed x64 Windows installers of real releases, newest version first."""
    found: list[_Candidate] = []
    for release in releases:
        tag = str(release.get("tag_name"))
        version = parse_version(tag.removeprefix("v")) if tag.startswith("v") else None
        if (
            version is None
            or release.get("draft") is not False
            or release.get("prerelease") is not False
        ):
            continue
        assets = {
            asset["name"]: asset
            for asset in release.get("assets", [])
            if asset.get("state") == "uploaded"
            and asset.get("browser_download_url")
            == f"{_DOWNLOADS}/{tag}/{asset['name']}"
        }
        found.extend(
            _Candidate(version, release, asset, assets[f"{name}.sig"])
            for name, asset in assets.items()
            if name.endswith(_INSTALLER_SUFFIX) and f"{name}.sig" in assets
        )
    return sorted(found, key=lambda c: c.version, reverse=True)


def _signs_tag(signature: VerifiedSignature, tag_version: Version) -> bool:
    """D4: ``version:`` decides when it is there, else the signed file name."""
    signed = signature.version or signature.file_version
    return signed == tag_version


async def _write_state(
    redis: Redis, keys: Sequence[TrustedKey], state: ReleaseState
) -> None:
    await redis.set(_state_key(keys), state.model_dump_json())


class _Refresh:
    """One pass over the releases."""

    def __init__(
        self,
        redis: Redis,
        keys: Sequence[TrustedKey],
        started_at: datetime,
        *,
        settled: bool,
    ) -> None:
        self._redis = redis
        self._keys = keys
        self._started_at = started_at
        #: False once anything went unchecked, so "we could not look" is never
        #: reported as "there is none".
        self._settled = settled
        self._verified: list[VerifiedRelease] = []
        self._signature_fetches = 0
        self._installers_hashed = 0

    async def run(self, releases: list[dict[str, Any]]) -> dict[str, Any]:
        for candidate in _candidates(releases):
            if len(self._verified) > PREVIOUS_LIMIT:
                break
            tag = candidate.release["tag_name"]
            if any(found.tag == tag for found in self._verified):
                continue
            hashed_before = self._installers_hashed
            try:
                verified = await self._verify(candidate)
            except SignatureRefused as e:
                logger.warning(
                    "runner_release_refused",
                    tag=tag,
                    asset=candidate.installer["name"],
                    why=str(e),
                )
                continue
            except (_Unsettled, httpx.HTTPError) as e:
                logger.warning("runner_release_unchecked", tag=tag, error=str(e))
                self._settled = False
                continue
            self._verified.append(verified)
            if self._installers_hashed > hashed_before:
                # Hashing the earlier releases can take minutes on a cold
                # start; the newest one is worth serving meanwhile.
                await self._publish(finished=False)
        state = await self._publish(finished=True)
        return {
            "reason": state.reason,
            "current": state.current.version if state.current else None,
            "updater": state.updater.version if state.updater else None,
            "installers_hashed": self._installers_hashed,
        }

    async def _verify(self, candidate: _Candidate) -> VerifiedRelease:
        release, installer = candidate.release, candidate.installer
        text = await self._signature_text(candidate.signature)
        signature = read_signature(text, self._keys)
        if not _signs_tag(signature, candidate.version):
            raise SignatureRefused("the signed version is not the release's tag")
        # Everything above needed only the .sig, so a release our key did not
        # sign can never make this server download an installer.
        digests = await self._digests(installer)
        if not signature.covers(bytes.fromhex(digests.blake2b)):
            raise SignatureRefused("the signature is for another file")
        return VerifiedRelease(
            version=format_version(candidate.version),
            tag=release["tag_name"],
            name=release.get("name"),
            published_at=release.get("published_at"),
            html_url=f"https://github.com/{GITHUB_REPO}/releases/tag/{release['tag_name']}",
            release_id=release["id"],
            asset_id=installer["id"],
            asset_name=installer["name"],
            asset_updated_at=installer["updated_at"],
            asset_url=installer["browser_download_url"],
            size=installer["size"],
            content_type=installer.get("content_type"),
            sha256=digests.sha256,
            signature=text,
            signature_url=candidate.signature["browser_download_url"],
            key_id=signature.key.key_id,
            version_bound=signature.version is not None,
        )

    async def _cached(self, key: str) -> str | None:
        value: str | None = await self._redis.get(key)
        if value is not None:
            # In use, so keep it: an expired digest means another download.
            await self._redis.expire(key, _CACHE_TTL_SECONDS)
        return value

    async def _signature_text(self, asset: dict[str, Any]) -> str:
        key = f"{_PREFIX}sig:{asset['id']}:{asset['updated_at']}"
        cached = await self._cached(key)
        if cached is not None:
            return cached
        if asset["size"] > _MAX_SIGNATURE_BYTES:
            raise SignatureRefused("the .sig file is too large")
        if self._signature_fetches >= _MAX_SIGNATURE_FETCHES_PER_RUN:
            raise _Unsettled("too many new signatures for one run")
        self._signature_fetches += 1
        body = bytearray()
        async with _client_factory(_DOWNLOAD_TIMEOUT) as client:
            async with client.stream("GET", asset["browser_download_url"]) as resp:
                resp.raise_for_status()
                async for chunk in resp.aiter_bytes():
                    body += chunk
                    if len(body) > _MAX_SIGNATURE_BYTES:
                        raise _Unsettled("the .sig file is larger than GitHub said")
        text = body.decode("ascii", errors="replace").strip()
        await self._redis.set(key, text, ex=_CACHE_TTL_SECONDS)
        return text

    async def _digests(self, asset: dict[str, Any]) -> _Digests:
        key = f"{_PREFIX}digest:{asset['id']}:{asset['updated_at']}"
        cached = await self._cached(key)
        if cached is not None:
            return _Digests.model_validate_json(cached)
        digests = await self._hash_installer(asset)
        self._installers_hashed += 1
        await self._redis.set(key, digests.model_dump_json(), ex=_CACHE_TTL_SECONDS)
        return digests

    async def _hash_installer(self, asset: dict[str, Any]) -> _Digests:
        """Stream the file through both hashes, one chunk in memory at a time.

        Fetched by asset id, not by its URL: the URL follows the file NAME, so
        a file swapped in under the same name during the download would
        otherwise be recorded as this asset.
        """
        if asset["size"] > _MAX_INSTALLER_BYTES:
            raise SignatureRefused("the installer is too large")
        sha256, blake2b, size = hashlib.sha256(), hashlib.blake2b(digest_size=64), 0

        def update(chunk: bytes) -> None:
            sha256.update(chunk)
            blake2b.update(chunk)

        async with _client_factory(_DOWNLOAD_TIMEOUT) as client:
            async with client.stream(
                "GET",
                f"{_API}/assets/{asset['id']}",
                headers=_api_headers("application/octet-stream"),
            ) as resp:
                resp.raise_for_status()
                async for chunk in resp.aiter_bytes(_CHUNK_BYTES):
                    size += len(chunk)
                    if size > asset["size"]:
                        break
                    # Off the event loop, which is also serving requests.
                    await asyncio.to_thread(update, chunk)
        if size != asset["size"]:
            raise _Unsettled("the download is not the size GitHub said")
        if not _digest_agrees(asset, sha256.hexdigest()):
            raise _Unsettled("the download is not the file GitHub described")
        return _Digests(sha256=sha256.hexdigest(), blake2b=blake2b.hexdigest())

    async def _publish(self, *, finished: bool) -> ReleaseState:
        """Store what is known so far and raise the high-water mark."""
        newest = self._verified[0] if self._verified else None
        mark = await self._high_water()
        state = ReleaseState(checked_at=self._started_at)
        if newest is not None and (mark is None or _version(newest) >= mark):
            state.current = newest
            state.updater = next((r for r in self._verified if r.version_bound), None)
            state.previous = self._verified[1:]
        else:
            state.previous = self._verified
            if not (finished and self._settled):
                state.reason = "verification_pending"
            elif mark is not None:
                state.reason = "verified_release_withdrawn"
            else:
                state.reason = "no_verified_release"
        # The mark first: if only one write lands, it must be the one that
        # stops an older release from being offered later.
        if state.current is not None:
            await self._redis.set(
                _HIGH_WATER_KEY,
                _HighWater(
                    version=state.current.version, key_id=state.current.key_id
                ).model_dump_json(),
            )
        await _write_state(self._redis, self._keys, state)
        if finished and state.reason is not None:
            logger.error(
                "runner_release_unavailable",
                reason=state.reason,
                high_water=format_version(mark) if mark else None,
            )
        return state

    async def _high_water(self) -> Version | None:
        """The newest version ever verified by a key we still trust.

        A mark left by a key that was since dropped is ignored, so a leaked key
        cannot block every later release by signing a very high version.
        """
        raw = await self._redis.get(_HIGH_WATER_KEY)
        if raw is None:
            return None
        mark = _HighWater.model_validate_json(raw)
        if mark.key_id not in {key.key_id for key in self._keys}:
            return None
        return parse_version(mark.version)


def _version(release: VerifiedRelease) -> Version:
    version = parse_version(release.version)
    assert version is not None  # written by format_version
    return version
