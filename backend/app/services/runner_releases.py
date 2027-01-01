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
* :func:`load_state` and :func:`installer_link` serve requests. They never
  verify or download anything; :func:`installer_link` asks GitHub for the
  address of the verified file itself.

What is stored in Redis, under ``releases:runner:v1:``:

* ``sig:<asset id>:<updated_at>`` - the text of a ``.sig`` asset.
* ``digest:<asset id>:<updated_at>`` - the hashes of an installer, so each file
  is downloaded once for all workers. Signatures are checked again from these
  on every refresh, which costs microseconds and means a changed key list or an
  edited tag takes effect without another download.
* ``state:<key list fingerprint>`` - what requests serve.
* ``attempted:<key list fingerprint>`` - when the last refresh started; expires
  when the next one is due.
* ``link:<release id>:<asset id>:<updated_at>`` - the last answer about the
  download link, shared by every process.

All of that can be lost and is then rebuilt. What must not be lost is in
Postgres (``web.runner_release_high_water``, one row per signing key): the newest
version ever verified, and its release id. That release is read by id when the
list does not show it, and checked before any other, so a flood of bogus
releases cannot push it out. When it is gone the state says
``verified_release_withdrawn`` instead of offering an older one. Publishing a
newer signed release clears it. To accept an older one on purpose, delete the
row of the key that signed the withdrawn release; the next refresh records what
it then finds.

Failure is closed. Before the first refresh finishes, while Redis is down, or
after a refresh that could not read or write the high-water mark, the answer is
"unavailable" with the reason, never an unverified file. While GitHub is down the
last verified state is still served, with its ``checked_at``, but a download is
refused because there is no link to give.

Unless a token is set, GitHub allows 60 API calls an hour per address. Files
are therefore fetched by their public URL, which costs none, and matched to the
asset by the SHA-256 digest GitHub publishes for it. Per hour, all replicas
together: 15 refreshes of 1 call (the list; 1 more when it leaves the current
release out, and 1 more for every further 100 releases) and 4 link answers of 2
calls (the release, the asset) make 23 to 38. A failed link answer is asked for
twice and kept for less time, so while every one fails they alone can cost up to
48, which with the refreshes is more than GitHub allows.

``github_repo_visibility`` and the sign-in code in
``api/v1/endpoints/auth/identities.py`` read GitHub from the same address. So
every answer's rate limit is recorded in ``github_rate_budget``, and a refresh is
skipped once that budget is down to ``RELEASE_POLL_RESERVE``, while a verified
release is being served or is known to be withdrawn. Two things still ask: a
download, because a visitor is waiting, and a refresh that has no such verdict
yet.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import os
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Final, Literal
from urllib.parse import urlsplit

import httpx
import structlog
from pydantic import BaseModel, Field, ValidationError
from redis.asyncio import Redis
from redis.exceptions import RedisError

from app.config.redis_config import get_redis
from app.core.config import settings
from app.db.session import AsyncSessionLocal
from app.services import github_rate_budget, github_repo_visibility
from app.services.runner_release_marks import (
    HighWater,
    MarkUnavailable,
    raise_marks,
    read_mark,
)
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
#: Where GitHub's API may send a request for a release file. The first is what
#: it answered on 2026-12-27; the second is also accepted.
_ASSET_HOSTS: Final = frozenset(
    {"release-assets.githubusercontent.com", "objects.githubusercontent.com"}
)

#: The rate-limit row is bookkeeping; a visitor's download never waits longer
#: than this for it.
_BUDGET_SECONDS: Final = 2.0

#: The scheduler's cadence.
REFRESH_INTERVAL_SECONDS: Final = 300.0
#: Every replica ticks on its own clock, so a tick this soon after another
#: refresh started does nothing, whether that one succeeded or failed. At most
#: 15 refreshes an hour, however many replicas there are.
_MIN_REFRESH_GAP_SECONDS: Final = 240
#: How long a download link is reused. It names the verified asset, not its file
#: name, so reusing it cannot lead to other bytes; GitHub's links expire an hour
#: after they are made (``se`` and the token's ``exp`` on a live one).
_LINK_TTL_SECONDS: Final = 900
#: How long "there is no link" is reused.
_NO_LINK_TTL_SECONDS: Final = 300
#: One process asks GitHub, twice at most and for this long each time. Its claim
#: outlasts both.
_LINK_ASK_SECONDS: Final = 12.0
_LINK_RETRY_PAUSE_SECONDS: Final = 0.5
_LINK_CLAIM_SECONDS: Final = 30
#: The others wait this long for its answer.
_LINK_WAIT_SECONDS: Final = 5.0
_LINK_POLL_SECONDS: Final = 0.25
#: How many earlier verified releases to offer beside the current one.
PREVIOUS_LIMIT: Final = 5

#: GitHub's largest page: every page is a call on each refresh.
_PAGE_SIZE: Final = 100
_MAX_PAGES: Final = 4
#: The 15 releases there were on 2026-12-27 came to 0.26 MB. Whoever can publish
#: a release chooses how long its notes and file list are. A longer page counts as
#: unread, and what is kept of one is small (see ``_essentials``).
_MAX_JSON_BYTES: Final = 14 * 1024**2
_MAX_SIGNATURE_BYTES: Final = 8 * 1024
_MAX_INSTALLER_BYTES: Final = 512 * 1024**2
#: A genuine .sig can be copied beside other bytes, so having one does not
#: bound how many installers we are asked to download. This does.
_MAX_INSTALLERS_PER_RUN: Final = PREVIOUS_LIMIT + 1
_CHUNK_BYTES: Final = 1024**2
_CACHE_TTL_SECONDS: Final = 90 * 24 * 3600
_API_TIMEOUT: Final = httpx.Timeout(10.0, connect=5.0)
_DOWNLOAD_TIMEOUT: Final = httpx.Timeout(30.0, connect=5.0)

_PREFIX: Final = "releases:runner:v1:"

Reason = Literal[
    # No refresh has finished yet, or one could not reach every file.
    "verification_pending",
    # GitHub has not answered since these releases were last looked up.
    "github_unreachable",
    "no_verified_release",
    "verified_release_withdrawn",
    # Updater manifest only: a release is available, but none whose signature
    # carries ``version:``.
    "no_version_bound_release",
    # Postgres did not give or take the high-water mark. Nothing is offered,
    # because going on without it could mean offering an older release.
    "high_water_unavailable",
    # Redis, where the results live, did not answer.
    "verification_store_unavailable",
    # TRUSTED_PUBKEYS holds no usable key.
    "no_trusted_key",
    # Download time: the release no longer holds the verified file.
    "asset_changed",
    # Download time: GitHub gave no usable answer about it.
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
    #: The signature carries ``version:``. Runners that require a signed version
    #: refuse an update without it (every release signed before the CLI wrote
    #: one), so such a release is offered on the page and never in the manifest.
    version_bound: bool


class ReleaseState(BaseModel):
    """The outcome of the last refresh.

    ``reason`` is set iff ``current`` is not, ``updater_reason`` iff ``updater``
    is not.
    """

    checked_at: datetime | None = None
    reason: Reason | None = None
    current: VerifiedRelease | None = None
    updater: VerifiedRelease | None = None
    updater_reason: Reason | None = None
    previous: list[VerifiedRelease] = []
    #: The marked release that ``verified_release_withdrawn`` is about.
    withdrawn_id: int | None = None


class InstallerLink(BaseModel):
    """Where to send a visitor, or why not to send them anywhere."""

    url: str | None = None
    problem: Reason | None = None


class _Digests(BaseModel):
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    blake2b: str = Field(pattern=r"^[0-9a-f]{128}$")


@dataclass(frozen=True)
class _Candidate:
    version: Version
    release: dict[str, Any]
    installer: dict[str, Any]
    signature: dict[str, Any]


class _Unsettled(Exception):
    """This file could not be checked now; that is not a verdict on it."""


def _api_client(*, follow_redirects: bool = True) -> httpx.AsyncClient:
    """For api.github.com: every answer's rate limit is recorded."""
    return httpx.AsyncClient(
        timeout=_API_TIMEOUT,
        follow_redirects=follow_redirects,
        event_hooks={"response": [_record_rate_limit]},
    )


def _shares_the_budget() -> bool:
    """Whether our calls and the recorded budget are one allowance: GitHub's
    anonymous one. A token on either side has an allowance of its own."""
    return _token() is None and github_repo_visibility._token() is None


async def _record_rate_limit(resp: httpx.Response) -> None:
    remaining = resp.headers.get("x-ratelimit-remaining", "")
    if not remaining.isdigit() or not _shares_the_budget():
        return
    reset = resp.headers.get("x-ratelimit-reset", "")
    try:
        async with asyncio.timeout(_BUDGET_SECONDS), AsyncSessionLocal() as db:
            await github_rate_budget.record_reading(
                db,
                int(remaining),
                datetime.fromtimestamp(int(reset), UTC) if reset.isdigit() else None,
            )
            await db.commit()
    except Exception as e:  # bookkeeping; GitHub's answer is still good
        logger.warning("runner_release_budget_unrecorded", error=type(e).__name__)


async def _budget_is_low() -> bool:
    """Whether the calls left are for the other readers of GitHub."""
    if not _shares_the_budget():
        return False
    try:
        async with asyncio.timeout(_BUDGET_SECONDS), AsyncSessionLocal() as db:
            return await github_rate_budget.reserved(
                db, github_rate_budget.RELEASE_POLL_RESERVE
            )
    except Exception as e:  # unknown reserves nothing, as a stale reading does
        logger.warning("runner_release_budget_unreadable", error=type(e).__name__)
        return False


async def _read(resp: httpx.Response, limit: int) -> bytes:
    """The body, or :class:`_Unsettled` once it passes ``limit`` bytes."""
    body = bytearray()
    async for chunk in resp.aiter_bytes():
        body += chunk
        if len(body) > limit:
            raise _Unsettled(f"the answer is larger than {limit} bytes")
    return bytes(body)


async def _get_json(
    client: httpx.AsyncClient, url: str, params: dict[str, int] | None = None
) -> Any:
    """GitHub's JSON answer; ``None`` for a 404."""
    async with client.stream("GET", url, params=params, headers=_api_headers()) as resp:
        if resp.status_code == 404:
            return None
        resp.raise_for_status()
        body = await _read(resp, _MAX_JSON_BYTES)
    # Off the event loop, which is also serving requests.
    return await asyncio.to_thread(json.loads, body)


def _api_headers(accept: str = "application/vnd.github+json") -> dict[str, str]:
    headers = {"Accept": accept, "X-GitHub-Api-Version": "2022-11-28"}
    token = _token()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


def _token() -> str | None:
    """Optional: the repository is public, a token only raises the rate limit."""
    return os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN") or None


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


def _fingerprint(keys: Sequence[TrustedKey]) -> str:
    fingerprint = hashlib.sha256()
    for key in sorted(keys, key=lambda k: k.key_id):
        fingerprint.update(key.key_id_bytes + key.key.public_bytes_raw())
    return fingerprint.hexdigest()[:16]


def _state_key(keys: Sequence[TrustedKey]) -> str:
    """One state per key list, so a revoked key's verdicts are never served."""
    return f"{_PREFIX}state:{_fingerprint(keys)}"


def _nothing(reason: Reason, checked_at: datetime | None = None) -> ReleaseState:
    return ReleaseState(checked_at=checked_at, reason=reason, updater_reason=reason)


# --- reading -----------------------------------------------------------------


async def load_state() -> ReleaseState:
    """What the last refresh established. Never raises, never verifies."""
    keys = trusted_keys()
    if not keys:
        return _nothing("no_trusted_key")
    if not settings.REDIS_ENABLED:
        return _nothing("verification_store_unavailable")
    try:
        state = await _read_state(await get_redis(), keys)
    except (RedisError, OSError) as e:
        logger.warning("runner_release_state_unreadable", error=str(e))
        return _nothing("verification_store_unavailable")
    return state or _nothing("verification_pending")


async def _read_state(redis: Redis, keys: Sequence[TrustedKey]) -> ReleaseState | None:
    raw = await redis.get(_state_key(keys))
    if raw is None:
        return None
    try:
        return ReleaseState.model_validate_json(raw)
    except ValidationError as e:
        logger.warning("runner_release_state_malformed", error=str(e))
        return None


async def installer_link(release: VerifiedRelease) -> InstallerLink:
    """The address of the verified file itself, asked of GitHub by asset id.

    A release's files can be deleted, renamed and uploaded again under the same
    name, and the public URL follows the NAME. So a visitor is never sent there:
    the API gives out a short-lived address for one asset id, and a file that
    was replaced has another id.

    One answer is shared by every process through Redis, and one process at a
    time asks for it, so traffic cannot spend GitHub's rate limit.
    """
    key = (
        f"{_PREFIX}link:{release.release_id}:{release.asset_id}"
        f":{release.asset_updated_at}"
    )
    try:
        redis = await get_redis()
        for _ in range(int(_LINK_WAIT_SECONDS / _LINK_POLL_SECONDS)):
            known = _parse_link(await redis.get(key))
            if known is not None:
                return known
            if await redis.set(f"{key}:claim", "1", nx=True, ex=_LINK_CLAIM_SECONDS):
                stored = False
                try:
                    link = await _ask_for_link(release)
                    ttl = _LINK_TTL_SECONDS if link.url else _NO_LINK_TTL_SECONDS
                    await redis.set(key, link.model_dump_json(), ex=ttl)
                    stored = True
                    return link
                finally:
                    # Cancelled, say at shutdown: let another process ask.
                    if not stored:
                        with contextlib.suppress(RedisError, OSError):
                            await redis.delete(f"{key}:claim")
            await asyncio.sleep(_LINK_POLL_SECONDS)
    except (RedisError, OSError) as e:
        logger.warning("runner_release_link_store_failed", error=str(e))
        return InstallerLink(problem="verification_store_unavailable")
    return InstallerLink(problem="asset_recheck_failed")


def _parse_link(raw: str | None) -> InstallerLink | None:
    if raw is None:
        return None
    try:
        return InstallerLink.model_validate_json(raw)
    except ValidationError:
        return None


async def _ask_for_link(release: VerifiedRelease) -> InstallerLink:
    try:
        try:
            url = await _current_address(release)
        except (_Unsettled, httpx.HTTPError, TimeoutError, ValueError) as e:
            if _is_rate_limited(e):
                raise
            # A failure refuses every visitor for minutes, so one dropped
            # connection must not be enough.
            await asyncio.sleep(_LINK_RETRY_PAUSE_SECONDS)
            url = await _current_address(release)
    except (
        _Unsettled,
        httpx.HTTPError,
        TimeoutError,
        ValueError,
        TypeError,
        AttributeError,
    ) as e:
        logger.warning("runner_release_recheck_failed", tag=release.tag, error=str(e))
        return InstallerLink(problem="asset_recheck_failed")
    if url is None:
        logger.error(
            "runner_release_asset_changed", tag=release.tag, asset_id=release.asset_id
        )
        return InstallerLink(problem="asset_changed")
    return InstallerLink(url=url)


def _is_rate_limited(error: Exception) -> bool:
    """Asking again at once would only prolong it."""
    return isinstance(error, httpx.HTTPStatusError) and error.response.status_code in (
        403,
        429,
    )


async def _current_address(release: VerifiedRelease) -> str | None:
    """Where the verified file is now; ``None`` when it is gone or replaced."""
    # Redirects off: the answer wanted is the redirect itself, and our token goes
    # to api.github.com only.
    async with (
        asyncio.timeout(_LINK_ASK_SECONDS),
        _api_client(follow_redirects=False) as client,
    ):
        found = await _get_json(client, f"{_API}/{release.release_id}")
        if found is None or not _still_holds(found, release):
            return None
        return await _asset_address(client, release.asset_id)


async def _asset_address(client: httpx.AsyncClient, asset_id: int) -> str | None:
    """Where GitHub keeps this asset; ``None`` when it no longer exists."""
    async with client.stream(
        "GET",
        f"{_API}/assets/{asset_id}",
        headers=_api_headers("application/octet-stream"),
    ) as resp:
        if resp.status_code == 404:
            return None
        if resp.is_error:
            resp.raise_for_status()
        address: str = resp.headers.get("location", "")
        if resp.status_code != 302:
            raise _Unsettled(f"GitHub answered {resp.status_code} for the asset")
    parts = urlsplit(address)
    if parts.scheme != "https" or parts.netloc not in _ASSET_HOSTS:
        raise _Unsettled(f"GitHub pointed at an unexpected host: {parts.hostname}")
    return address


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
    """Whether GitHub's own digest of this asset is the hash we computed."""
    return asset.get("digest") == f"sha256:{sha256}"


# --- refreshing --------------------------------------------------------------


async def refresh_verified_releases() -> dict[str, Any]:
    """Look at the releases, verify what is new, store what may be served."""
    keys = trusted_keys()
    if not keys:
        return {"skipped": "no_trusted_key"}
    redis = await get_redis()
    now = datetime.now(UTC)
    if not await redis.set(
        f"{_PREFIX}attempted:{_fingerprint(keys)}",
        now.isoformat(),
        nx=True,
        ex=_MIN_REFRESH_GAP_SECONDS,
    ):
        return {"skipped": "attempted_recently"}
    try:
        mark = await read_mark([key.key_id for key in keys])
    except MarkUnavailable as e:
        logger.error("runner_release_high_water_unavailable", error=str(e))
        await _write_state(redis, keys, _nothing("high_water_unavailable", now))
        return {"failed": "high_water_unavailable"}
    before = await _read_state(redis, keys)
    if before is not None and before.reason == "high_water_unavailable":
        before = None  # The mark was just read, so that no longer holds.
    if (
        mark is not None
        and before is not None
        and before.current is not None
        and _version(before.current) < mark.version
    ):
        before = None  # The mark was raised, but the state after it was lost.
    if (
        before is not None
        and mark is not None
        # Another mark than the one behind this state means that one was deleted,
        # to accept an older release, so look again at once.
        and (
            _version(before.current) == mark.version
            if before.current
            else before.withdrawn_id == mark.release_id
        )
        and await _budget_is_low()
    ):
        # What is stored stays, with the time it was last checked, and a download
        # still asks GitHub about its own file. GitHub's window is an hour.
        return {"skipped": "github_budget_reserved"}
    try:
        releases, complete = await _list_releases()
    except (_Unsettled, httpx.HTTPError, ValueError) as e:
        # Whether the current release still stands is unknown, so what was
        # stored about it stays, with the time it was last checked.
        logger.warning("runner_release_lookup_failed", error=str(e))
        if before is None:
            await _write_state(redis, keys, _nothing("github_unreachable"))
        return {"failed": "github_unreachable"}
    mark_unread = False
    if mark and all(r.get("id") != mark.release_id for r in releases):
        try:
            async with _api_client() as client:
                marked = await _get_json(client, f"{_API}/{mark.release_id}")
        except (_Unsettled, httpx.HTTPError, ValueError) as e:
            # The list is still good for finding a newer release.
            logger.warning("runner_release_mark_lookup_failed", error=str(e))
            mark_unread = True
        else:
            if marked is not None:
                releases.append(_essentials(marked))
    return await _Refresh(
        redis,
        keys,
        now,
        mark,
        before,
        settled=complete and not mark_unread,
        mark_unread=mark_unread,
    ).run(releases)


async def _list_releases() -> tuple[list[dict[str, Any]], bool]:
    """The newest published releases, and whether that is all of them."""
    releases: list[dict[str, Any]] = []
    seen: set[Any] = set()
    async with _api_client() as client:
        for page in range(1, _MAX_PAGES + 1):
            try:
                found = await _get_json(
                    client, _API, {"per_page": _PAGE_SIZE, "page": page}
                )
            except _Unsettled as e:
                logger.warning(
                    "runner_release_list_cut_short",
                    releases_read=len(releases),
                    why=str(e),
                )
                return releases, False
            if not isinstance(found, list):
                raise ValueError("GitHub did not answer with a list of releases")
            # One published meanwhile pushes another onto the next page as well.
            releases.extend(_essentials(r) for r in found if r.get("id") not in seen)
            seen.update(r.get("id") for r in found)
            if len(found) < _PAGE_SIZE:
                return releases, True
    # While this lasts, a newer release may be out of sight, and a manifest with
    # nothing to offer says "verification_pending" and not why.
    logger.warning(
        "runner_release_list_cut_short",
        releases_read=len(releases),
        why=f"only {_MAX_PAGES} pages are read",
    )
    return releases, False


def _essentials(release: dict[str, Any]) -> dict[str, Any]:
    """What a refresh uses of a release. The rest, long notes above all, would
    stay in memory until every installer is checked."""
    fields = ("id", "tag_name", "name", "draft", "prerelease", "published_at")
    kept = {field: release.get(field) for field in fields}
    installer = _installer_name(release)
    kept["assets"] = [
        asset
        for asset in release.get("assets", [])
        if installer and asset.get("name") in (installer, f"{installer}.sig")
    ]
    return kept


def _tag_version(release: dict[str, Any]) -> Version | None:
    tag = str(release.get("tag_name"))
    return parse_version(tag.removeprefix("v")) if tag.startswith("v") else None


def _installer_name(release: dict[str, Any]) -> str | None:
    """The name ``release.yml`` gives this release's x64 Windows installer."""
    version = _tag_version(release)
    if version is None:
        return None
    return f"Qontinui.Runner_{format_version(version)}_x64-setup.exe"


def _candidates(releases: list[dict[str, Any]]) -> list[_Candidate]:
    """Signed x64 Windows installers of real releases, newest version first.

    One per release at most: the file with exactly the name ``release.yml``
    gives it. Any other name is ignored, however it is signed.
    """
    found: list[_Candidate] = []
    for release in releases:
        version, name = _tag_version(release), _installer_name(release)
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
            == f"{_DOWNLOADS}/{release['tag_name']}/{asset['name']}"
        }
        if name in assets and f"{name}.sig" in assets:
            found.append(
                _Candidate(version, release, assets[name], assets[f"{name}.sig"])
            )
    return sorted(found, key=lambda c: c.version, reverse=True)


def _signs_tag(signature: VerifiedSignature, tag_version: Version) -> bool:
    """D4, for both kinds of signature: what was signed is this version's x64
    Windows installer. A ``version:`` field, when there is one, must agree."""
    return signature.file_version == tag_version and signature.version in (
        None,
        tag_version,
    )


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
        mark: HighWater | None,
        before: ReleaseState | None,
        *,
        settled: bool,
        mark_unread: bool,
    ) -> None:
        self._redis = redis
        self._keys = keys
        self._started_at = started_at
        self._mark = mark
        self._before = before
        #: GitHub did not say whether the marked release still stands.
        self._mark_unread = mark_unread
        #: False once anything went unchecked, so "we could not look" is never
        #: reported as "there is none".
        self._settled = settled
        #: The marked release was looked at, whatever came of it.
        self._mark_settled = True
        #: Releases served now whose files are others in GitHub's listing.
        self._replaced: set[int] = set()
        self._verified: list[VerifiedRelease] = []
        self._installers_hashed = 0

    async def run(self, releases: list[dict[str, Any]]) -> dict[str, Any]:
        served = (
            [r for r in (self._before.current, self._before.updater) if r]
            if self._before
            else []
        )
        self._replaced = {
            offered.release_id
            for offered in served
            for r in releases
            if r.get("id") == offered.release_id and not _still_holds(r, offered)
        }
        # The marked release first: nothing published since can use up the
        # downloads it might need.
        for candidate in sorted(
            _candidates(releases), key=lambda c: not self._is_marked(c)
        ):
            if len(self._verified) > PREVIOUS_LIMIT:
                break
            tag = candidate.release["tag_name"]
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
                if self._is_marked(candidate):
                    self._mark_settled = False
                continue
            self._verified.append(verified)
            self._verified.sort(key=_version, reverse=True)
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

    def _is_marked(self, candidate: _Candidate) -> bool:
        return (
            self._mark is not None and candidate.release["id"] == self._mark.release_id
        )

    async def _verify(self, candidate: _Candidate) -> VerifiedRelease:
        release, installer = candidate.release, candidate.installer
        text = await self._signature_text(candidate.signature)
        signature = read_signature(text, self._keys)
        if not _signs_tag(signature, candidate.version):
            raise SignatureRefused("this is not a signature for the tag's installer")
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
        body = bytearray()
        await _download(asset, body.extend)
        text = body.decode("ascii", errors="replace").strip()
        await self._redis.set(key, text, ex=_CACHE_TTL_SECONDS)
        return text

    async def _digests(self, asset: dict[str, Any]) -> _Digests:
        key = f"{_PREFIX}digest:{asset['id']}:{asset['updated_at']}"
        cached = await self._cached(key)
        if cached is not None:
            try:
                return _Digests.model_validate_json(cached)
            except ValidationError as e:
                logger.warning("runner_release_digest_malformed", error=str(e))
        if asset["size"] > _MAX_INSTALLER_BYTES:
            raise SignatureRefused("the installer is too large")
        if self._installers_hashed >= _MAX_INSTALLERS_PER_RUN:
            raise _Unsettled("too many new installers for one run")
        self._installers_hashed += 1
        blake2b = hashlib.blake2b(digest_size=64)
        sha256 = await _download(asset, blake2b.update)
        digests = _Digests(sha256=sha256, blake2b=blake2b.hexdigest())
        await self._redis.set(key, digests.model_dump_json(), ex=_CACHE_TTL_SECONDS)
        return digests

    async def _publish(self, *, finished: bool) -> ReleaseState:
        """Raise the high-water mark and store what is known so far."""
        newest = self._verified[0] if self._verified else None
        settled = finished and self._settled
        try:
            # The mark first: if only one write lands, it must be the one that
            # stops an older release from being offered later. One per key, so
            # that a key's mark is right on its own if the other key is dropped.
            await raise_marks(
                {
                    r.key_id: HighWater(_version(r), r.key_id, r.release_id)
                    for r in reversed(self._verified)
                }.values()
            )
        except MarkUnavailable as e:
            logger.error("runner_release_high_water_unavailable", error=str(e))
            state = _nothing("high_water_unavailable", self._started_at)
        else:
            if newest is not None and (
                self._mark is None or _version(newest) >= self._mark.version
            ):
                state = self._offer(newest, settled=settled)
            elif (
                self._before is not None
                and (self._mark_unread or not self._mark_settled)
                and not self._was_replaced(self._before.current)
            ):
                # Nothing newer, and the marked release could not be looked at, so
                # what was stored stays, with the time it was last checked. Not
                # when the listing shows another file in its place: that one has
                # not been checked.
                if not self._was_replaced(self._before.updater):
                    return self._before
                state = self._before.model_copy(
                    update={"updater": None, "updater_reason": "verification_pending"}
                )
            else:
                state = self._withhold(finished=finished, settled=settled)
        await _write_state(self._redis, self._keys, state)
        if finished and state.reason is not None:
            logger.error(
                "runner_release_unavailable",
                reason=state.reason,
                high_water=format_version(self._mark.version) if self._mark else None,
            )
        return state

    def _was_replaced(self, release: VerifiedRelease | None) -> bool:
        return release is not None and release.release_id in self._replaced

    def _offer(self, newest: VerifiedRelease, *, settled: bool) -> ReleaseState:
        updater = next((r for r in self._verified if r.version_bound), None)
        state = ReleaseState(
            checked_at=self._started_at,
            current=newest,
            updater=updater,
            previous=self._verified[1 : PREVIOUS_LIMIT + 1],
        )
        if updater is None:
            state.updater_reason = (
                "no_version_bound_release" if settled else "verification_pending"
            )
        return state

    def _withhold(self, *, finished: bool, settled: bool) -> ReleaseState:
        reason: Reason
        if self._mark_unread:
            reason = "github_unreachable"
        elif self._mark is not None and finished and self._mark_settled:
            # The marked release was asked for by id, so this holds even when
            # the list was cut short.
            reason = "verified_release_withdrawn"
        elif settled:
            reason = "no_verified_release"
        else:
            reason = "verification_pending"
        state = _nothing(reason, self._started_at)
        state.previous = self._verified[:PREVIOUS_LIMIT]
        if reason == "verified_release_withdrawn" and self._mark is not None:
            state.withdrawn_id = self._mark.release_id
        return state


async def _download(asset: dict[str, Any], consume: Callable[[bytes], object]) -> str:
    """Stream an asset into ``consume``, a chunk at a time; returns its SHA-256.

    Fetched by URL, which follows the file's NAME, so the bytes could be those
    of a file swapped in meanwhile. They count as this asset only when their
    length and SHA-256 are what GitHub lists for its id. Anything else is a
    failed download, not a verdict.
    """
    sha256, size = hashlib.sha256(), 0

    def update(chunk: bytes) -> None:
        sha256.update(chunk)
        consume(chunk)

    async with httpx.AsyncClient(
        timeout=_DOWNLOAD_TIMEOUT, follow_redirects=True
    ) as client:
        async with client.stream("GET", asset["browser_download_url"]) as resp:
            resp.raise_for_status()
            async for chunk in resp.aiter_bytes(_CHUNK_BYTES):
                size += len(chunk)
                if size > asset["size"]:
                    break
                # Off the event loop, which is also serving requests.
                await asyncio.to_thread(update, chunk)
    if size != asset["size"]:
        raise _Unsettled("the download is not the size GitHub lists")
    if not _digest_agrees(asset, sha256.hexdigest()):
        raise _Unsettled("the download is not the file GitHub lists")
    return sha256.hexdigest()


def _version(release: VerifiedRelease) -> Version:
    version = parse_version(release.version)
    assert version is not None  # written by format_version
    return version
