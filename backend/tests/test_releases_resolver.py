"""The runner download and updater routes serve only a key-verified release.

Anyone with push access to the runner repository can publish a release and mark
it latest, so the property under test is that GitHub's word decides nothing: a
release is offered only when our updater key signed its installer and the
version that key signed is the release's tag.

GitHub is an ``httpx.MockTransport``; Redis is a dict, and so is the high-water
mark, except in the tests that name the ``postgres`` fixture. The signatures come from
``fixtures/updater_signature`` (made by ``tauri signer sign``) and, for shapes
that tool cannot produce, from :class:`Signer`.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
from collections.abc import AsyncGenerator, Collection
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock

import httpx
import pytest
import pytest_asyncio
import structlog
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi import FastAPI
from fastapi.testclient import TestClient
from redis.exceptions import ConnectionError as RedisConnectionError
from sqlalchemy import delete, text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.api.v1.endpoints import releases as endpoint
from app.core.config import settings
from app.core.scheduler import SchedulerService, install_default_tasks
from app.models.build_record import GithubRateBudget
from app.models.runner_release import RunnerReleaseHighWater
from app.services import github_rate_budget
from app.services import runner_release_marks as mark_store
from app.services import runner_releases as resolver
from app.services.runner_release_marks import HighWater, MarkUnavailable
from app.services.updater_signature import (
    SignatureRefused,
    parse_public_key,
    read_signature,
)

VECTORS = Path(__file__).parent / "fixtures" / "updater_signature"
REPO = "qontinui/qontinui-runner"
API = f"/repos/{REPO}/releases"
LATEST = "/releases/runner/latest"
DOWNLOAD = "/releases/runner/download?platform=windows"
MANIFEST = "/releases/runner/updater/latest.json"


def vector(name: str) -> tuple[bytes, str]:
    return (VECTORS / name).read_bytes(), (VECTORS / f"{name}.sig").read_text()


BOUND = vector("bound-1.0.14.bin")
LEGACY = vector("legacy-1.0.13.bin")
UNTRUSTED = vector("untrusted-key-1.0.15.bin")


class Signer:
    """Makes minisign signatures, including ones ``tauri`` never would."""

    def __init__(self, key_id: bytes = b"testkey!") -> None:
        self._key = Ed25519PrivateKey.generate()
        self._id = key_id
        raw = b"Ed" + self._id + self._key.public_key().public_bytes_raw()
        self.pubkey = _wrap("untrusted comment: test key", _b64(raw))

    def sign(self, data: bytes, comment: str, *, algorithm: bytes = b"ED") -> str:
        signature = self._key.sign(hashlib.blake2b(data).digest())
        return _wrap(
            "untrusted comment: x",
            _b64(algorithm + self._id + signature),
            f"trusted comment: {comment}",
            _b64(self._key.sign(signature + comment.encode())),
        )

    def installer(self, version: str) -> tuple[bytes, str]:
        """A version-bound installer for ``version``."""
        data = f"installer {version}".encode()
        return data, self.sign(data, comment_for(version) + f"\tversion:{version}")


def comment_for(version: str) -> str:
    return f"timestamp:1\tfile:Qontinui Runner_{version}_x64-setup.exe"


def _b64(raw: bytes) -> str:
    return base64.b64encode(raw).decode()


def _wrap(*lines: str) -> str:
    return _b64(("\n".join(lines) + "\n").encode())


class FakeRedis:
    def __init__(self) -> None:
        self.data: dict[str, str] = {}
        #: The expiry each key was last set with.
        self.ex: dict[str, int | None] = {}
        self.down = False

    async def get(self, key: str) -> str | None:
        self._check()
        return self.data.get(key)

    async def set(
        self, key: str, value: str, ex: int | None = None, nx: bool = False
    ) -> bool | None:
        self._check()
        if nx and key in self.data:
            return None
        self.ex[key] = ex
        if ex != 0:
            self.data[key] = value
        return True

    async def expire(self, key: str, seconds: int) -> None:
        self._check()

    async def delete(self, key: str) -> None:
        self._check()
        self.data.pop(key, None)

    def evict(self, *kinds: str) -> None:
        for key in [k for k in self.data if any(f":{kind}:" in k for kind in kinds)]:
            del self.data[key]

    def _check(self) -> None:
        if self.down:
            raise RedisConnectionError("down")


class FakeMarks:
    """``runner_release_marks`` without a database."""

    def __init__(self) -> None:
        self.rows: dict[str, HighWater] = {}
        self.unreadable = False
        self.unwritable = False

    async def read_mark(self, key_ids: Collection[str]) -> HighWater | None:
        if self.unreadable:
            raise MarkUnavailable
        rows = [row for key, row in self.rows.items() if key in key_ids]
        return max(rows, default=None)

    async def raise_marks(self, marks: Collection[HighWater]) -> None:
        if self.unwritable:
            raise MarkUnavailable
        for mark in marks:
            self.rows[mark.key_id] = max(self.rows.get(mark.key_id, mark), mark)


class FakeGitHub:
    def __init__(self) -> None:
        self.releases: list[dict[str, Any]] = []
        self.files: dict[int, bytes] = {}
        self.latest_tag = ""
        self.down = False
        self.broken_downloads = False
        #: Reading one release by its id answers 502.
        self.broken_by_id = False
        #: Releases the list leaves out; they can still be read by id.
        self.unlisted: list[dict[str, Any]] = []
        #: Assets whose next download answers 200 with no body.
        self.empty_once: set[int] = set()
        self.asset_host = "release-assets.githubusercontent.com"
        self.authorized_hosts: set[str] = set()
        self.requests: list[str] = []
        #: What the API says is left of the hour's calls, and when they refill.
        self.rate_limit: dict[str, str] = {}
        self._next_id = 100

    def _asset(self, tag: str, name: str, data: bytes) -> dict[str, Any]:
        self._next_id += 1
        self.files[self._next_id] = data
        return {
            "id": self._next_id,
            "name": name,
            "state": "uploaded",
            "size": len(data),
            "digest": f"sha256:{hashlib.sha256(data).hexdigest()}",
            "content_type": "application/x-msdownload",
            "updated_at": f"2026-12-01T00:00:{self._next_id % 60:02d}Z",
            "browser_download_url": (
                f"https://github.com/{REPO}/releases/download/{tag}/{name}"
            ),
        }

    def publish(
        self,
        tag: str,
        signed: tuple[bytes, str],
        *,
        latest: bool = False,
        extra: tuple[str, ...] = (),
        **fields: Any,
    ) -> dict[str, Any]:
        self._next_id += 1
        installer = f"Qontinui.Runner_{tag.removeprefix('v')}_x64-setup.exe"
        data, signature = signed
        release = {
            "id": self._next_id,
            "tag_name": tag,
            "name": f"Qontinui Runner {tag}",
            "draft": False,
            "prerelease": False,
            "published_at": "2026-12-01T00:00:00Z",
            "html_url": f"https://github.com/{REPO}/releases/tag/{tag}",
            "assets": [
                self._asset(tag, installer, data),
                self._asset(tag, f"{installer}.sig", signature.encode()),
                *(self._asset(tag, name, b"unsigned") for name in extra),
            ],
            **fields,
        }
        self.releases.insert(0, release)
        if latest:
            self.latest_tag = tag
        return release

    def withdraw(self, release: dict[str, Any]) -> None:
        self.releases.remove(release)

    def replace_installer(self, release: dict[str, Any], data: bytes) -> None:
        """Delete the installer and upload other bytes under the same name."""
        old = release["assets"][0]
        release["assets"][0] = self._asset(release["tag_name"], old["name"], data)

    def swap(self, asset: dict[str, Any]) -> None:
        """Other bytes of the same length, while the listing stays as it was."""
        self.files[asset["id"]] = bytes(b ^ 1 for b in self.files[asset["id"]])

    def installer_downloads(self) -> int:
        return sum(
            "/releases/download/" in url and url.endswith(".exe")
            for url in self.requests
        )

    def fetch(self, url: str) -> bytes:
        """What a visitor who follows ``url`` receives."""
        return self.handle(httpx.Request("GET", url)).content

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(str(request.url))
        if self.down:
            raise httpx.ConnectError("down", request=request)
        if "authorization" in request.headers:
            self.authorized_hosts.add(request.url.host)
        path = request.url.path
        if request.url.host == "api.github.com":
            answer = self._api(path.removeprefix(API), request.url.params)
            answer.headers.update(self.rate_limit)
            return answer
        if self.broken_downloads:
            return httpx.Response(502)
        if request.url.host == self.asset_host:
            return self._bytes(int(path.removeprefix("/")))
        for asset in self._attached():
            if asset["browser_download_url"] == str(request.url):
                return self._bytes(asset["id"])
        return httpx.Response(404)

    def _bytes(self, asset_id: int) -> httpx.Response:
        if asset_id in self.empty_once:
            self.empty_once.remove(asset_id)
            return httpx.Response(200, content=b"")
        return httpx.Response(200, content=self.files[asset_id])

    def _attached(self) -> list[dict[str, Any]]:
        return [asset for release in self.releases for asset in release["assets"]]

    def _api(self, path: str, params: httpx.QueryParams) -> httpx.Response:
        if path == "":
            size, page = int(params["per_page"]), int(params["page"])
            listed = [r for r in self.releases if r not in self.unlisted]
            return httpx.Response(200, json=listed[size * (page - 1) : size * page])
        if path.startswith("/assets/"):
            asset_id = int(path.removeprefix("/assets/"))
            if all(asset["id"] != asset_id for asset in self._attached()):
                return httpx.Response(404, json={"message": "Not Found"})
            return httpx.Response(
                302, headers={"location": f"https://{self.asset_host}/{asset_id}"}
            )
        if self.broken_by_id:
            return httpx.Response(502)
        for release in self.releases:
            wanted = path in (f"/{release['id']}", f"/tags/{release['tag_name']}")
            if wanted or (path == "/latest" and release["tag_name"] == self.latest_tag):
                return httpx.Response(200, json=release)
        return httpx.Response(404, json={"message": "Not Found"})


@pytest.fixture
def github(monkeypatch: pytest.MonkeyPatch) -> FakeGitHub:
    fake = FakeGitHub()
    real = httpx.AsyncClient

    def client(**kwargs: Any) -> httpx.AsyncClient:
        return real(**kwargs, transport=httpx.MockTransport(fake.handle))

    monkeypatch.setattr(httpx, "AsyncClient", client)
    return fake


@pytest.fixture(autouse=True)
def marks(monkeypatch: pytest.MonkeyPatch) -> FakeMarks:
    fake = FakeMarks()
    monkeypatch.setattr(resolver, "read_mark", fake.read_mark)
    monkeypatch.setattr(resolver, "raise_marks", fake.raise_marks)
    return fake


@pytest_asyncio.fixture
async def postgres(
    test_engine: AsyncEngine, marks: FakeMarks, monkeypatch: pytest.MonkeyPatch
) -> AsyncGenerator[async_sessionmaker[AsyncSession], None]:
    """The real mark store, on an empty table."""
    sessions = async_sessionmaker(test_engine, expire_on_commit=False)
    monkeypatch.setattr(mark_store, "AsyncSessionLocal", sessions)
    use_the_real_mark_store(monkeypatch)
    async with sessions.begin() as db:
        await db.execute(delete(RunnerReleaseHighWater))
    yield sessions
    async with sessions.begin() as db:
        await db.execute(delete(RunnerReleaseHighWater))


def use_the_real_mark_store(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(resolver, "read_mark", mark_store.read_mark)
    monkeypatch.setattr(resolver, "raise_marks", mark_store.raise_marks)


@pytest.fixture(autouse=True)
def plenty_of_github_calls(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("GITHUB_TOKEN", raising=False)
    monkeypatch.delenv("GH_TOKEN", raising=False)
    monkeypatch.setattr(settings, "GITHUB_VISIBILITY_TOKEN", "")
    monkeypatch.setattr(resolver, "_budget_is_low", AsyncMock(return_value=False))


@pytest_asyncio.fixture
async def budget(
    test_engine: AsyncEngine,
    plenty_of_github_calls: None,
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncGenerator[async_sessionmaker[AsyncSession], None]:
    """The real ``web.github_rate_budget``, empty."""
    sessions = async_sessionmaker(test_engine, expire_on_commit=False)
    monkeypatch.setattr(resolver, "AsyncSessionLocal", sessions)
    monkeypatch.setattr(resolver, "_budget_is_low", BUDGET_IS_LOW)
    async with sessions.begin() as db:
        await db.execute(delete(GithubRateBudget))
    yield sessions
    async with sessions.begin() as db:
        await db.execute(delete(GithubRateBudget))


@pytest.fixture
def redis(monkeypatch: pytest.MonkeyPatch) -> FakeRedis:
    fake = FakeRedis()

    async def get_redis() -> FakeRedis:
        return fake

    monkeypatch.setattr(resolver, "get_redis", get_redis)
    monkeypatch.setattr(settings, "REDIS_ENABLED", True)
    return fake


@pytest.fixture(autouse=True)
def trust_the_test_key(monkeypatch: pytest.MonkeyPatch) -> None:
    trust(monkeypatch, (VECTORS / "test-key.pub").read_text())
    monkeypatch.setattr(resolver, "_MIN_REFRESH_GAP_SECONDS", 0)
    monkeypatch.setattr(resolver, "_LINK_RETRY_PAUSE_SECONDS", 0)


def trust(monkeypatch: pytest.MonkeyPatch, *pubkeys: str) -> None:
    monkeypatch.setattr(resolver, "TRUSTED_PUBKEYS", pubkeys)


@pytest.fixture
def signer(monkeypatch: pytest.MonkeyPatch) -> Signer:
    made = Signer()
    trust(monkeypatch, made.pubkey)
    return made


@pytest.fixture
def web(github: FakeGitHub, redis: FakeRedis) -> TestClient:
    app = FastAPI()
    app.include_router(endpoint.router, prefix="/releases")
    return TestClient(app, follow_redirects=False)


refresh = resolver.refresh_verified_releases
BUDGET_IS_LOW = resolver._budget_is_low
LINK_RETRY_PAUSE_SECONDS = resolver._LINK_RETRY_PAUSE_SECONDS


def assert_unavailable(web: TestClient, reason: str) -> None:
    """Every route says so, and none of them offers a link."""
    page = web.get(LATEST)
    assert page.status_code == 200
    body = page.json()
    assert (body["available"], body["verified"]) == (False, False)
    assert body["reason"] == reason
    assert body["assets"] == body["platforms"] == []
    assert body["html_url"] is None
    for route in (DOWNLOAD, MANIFEST):
        response = web.get(route)
        assert response.status_code == 503, route
        assert "location" not in response.headers
        assert response.json()["available"] is False
        assert response.json()["reason"] == reason


# --- the grant: "latest" decided what was served -----------------------------


@pytest.mark.asyncio
async def test_a_release_signed_by_another_key_is_not_served_though_latest(
    github: FakeGitHub, web: TestClient
) -> None:
    good = github.publish("v1.0.14", BOUND)
    github.publish("v1.0.15", UNTRUSTED, latest=True)
    await refresh()

    body = web.get(LATEST).json()
    assert body["tag"] == "v1.0.14"
    assert body["version"] == "1.0.14"
    assert (body["available"], body["verified"], body["reason"]) == (True, True, None)
    assert body["sha256"] == hashlib.sha256(BOUND[0]).hexdigest()
    assert body["authenticode"] is None
    assert body["checked_at"]
    assert body["platforms"] == ["windows"]
    assert body["html_url"].endswith("/releases/tag/v1.0.14")

    download = web.get(DOWNLOAD)
    assert download.status_code == 302
    assert github.fetch(download.headers["location"]) == BOUND[0]

    manifest = web.get(MANIFEST)
    assert manifest.status_code == 200
    assert manifest.json() == {
        "version": "1.0.14",
        "notes": f"See https://github.com/{REPO}/releases/tag/v1.0.14 for release notes.",
        "pub_date": "2026-12-01T00:00:00Z",
        "platforms": {
            "windows-x86_64": {
                "signature": BOUND[1],
                "url": good["assets"][0]["browser_download_url"],
            }
        },
    }


@pytest.mark.asyncio
async def test_the_page_link_goes_through_the_rechecking_redirect(
    github: FakeGitHub, web: TestClient
) -> None:
    github.publish("v1.0.14", BOUND)
    await refresh()

    [asset] = web.get(LATEST).json()["assets"]
    assert asset["url"].startswith("/api/v1/releases/runner/download?")
    assert web.get(asset["url"].removeprefix("/api/v1")).status_code == 302


@pytest.mark.asyncio
async def test_an_untrusted_release_costs_no_installer_download(
    github: FakeGitHub, redis: FakeRedis
) -> None:
    github.publish("v1.0.15", UNTRUSTED, latest=True)
    await refresh()
    assert github.installer_downloads() == 0


# --- the version rule ---------------------------------------------------------


@pytest.mark.asyncio
async def test_an_old_signed_installer_under_a_newer_tag_is_refused(
    github: FakeGitHub, web: TestClient
) -> None:
    github.publish("v9.9.9", BOUND, latest=True)
    github.publish("v9.9.8", LEGACY)
    await refresh()
    assert_unavailable(web, "no_verified_release")


@pytest.mark.asyncio
async def test_a_verified_release_whose_tag_is_edited_stops_being_served(
    github: FakeGitHub, web: TestClient
) -> None:
    release = github.publish("v1.0.14", BOUND)
    await refresh()
    release["tag_name"] = "v2.0.0"
    for asset in release["assets"]:
        for field in ("browser_download_url", "name"):
            asset[field] = asset[field].replace("1.0.14", "2.0.0")
    await refresh()
    assert_unavailable(web, "verified_release_withdrawn")


@pytest.mark.asyncio
async def test_a_legacy_release_is_on_the_page_but_not_in_the_manifest(
    github: FakeGitHub, web: TestClient
) -> None:
    github.publish("v1.0.13", LEGACY)
    await refresh()

    body = web.get(LATEST).json()
    assert (body["tag"], body["verified"]) == ("v1.0.13", True)
    assert web.get(DOWNLOAD).status_code == 302
    manifest = web.get(MANIFEST)
    assert manifest.status_code == 503
    assert manifest.json()["reason"] == "no_version_bound_release"


@pytest.mark.asyncio
async def test_the_manifest_names_the_newest_bound_release_below_a_legacy_one(
    github: FakeGitHub, web: TestClient, signer: Signer
) -> None:
    data = b"legacy 1.0.16"
    github.publish("v1.0.16", (data, signer.sign(data, comment_for("1.0.16"))))
    github.publish("v1.0.15", signer.installer("1.0.15"))
    await refresh()
    assert web.get(LATEST).json()["version"] == "1.0.16"
    assert web.get(MANIFEST).json()["version"] == "1.0.15"


@pytest.mark.asyncio
async def test_versions_are_ordered_as_numbers_and_earlier_ones_are_listed(
    github: FakeGitHub, web: TestClient, signer: Signer
) -> None:
    for version in ("1.0.9", "1.0.10", "1.0.2"):
        github.publish(f"v{version}", signer.installer(version))
    await refresh()

    body = web.get(LATEST).json()
    assert body["version"] == "1.0.10"
    assert [entry["version"] for entry in body["previous"]] == ["1.0.9", "1.0.2"]
    assert body["previous"][0] == {
        "version": "1.0.9",
        "published_at": "2026-12-01T00:00:00Z",
        "asset_name": "Qontinui.Runner_1.0.9_x64-setup.exe",
        "sha256": hashlib.sha256(b"installer 1.0.9").hexdigest(),
        "notes_url": f"https://github.com/{REPO}/releases/tag/v1.0.9",
    }


@pytest.mark.asyncio
async def test_a_release_pushed_onto_the_next_page_is_listed_once(
    github: FakeGitHub,
    web: TestClient,
    signer: Signer,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """One published between two page reads moves every other one down."""
    monkeypatch.setattr(resolver, "_PAGE_SIZE", 2)
    for version in ("1.0.1", "1.0.2", "1.0.3"):
        github.publish(f"v{version}", signer.installer(version))
    answer = github.handle

    def publish_after_first_page(request: httpx.Request) -> httpx.Response:
        response = answer(request)
        if len(github.releases) == 3 and request.url.params.get("page") == "1":
            github.publish("v1.0.4", signer.installer("1.0.4"))
        return response

    monkeypatch.setattr(github, "handle", publish_after_first_page)
    await refresh()
    body = web.get(LATEST).json()
    assert body["version"] == "1.0.3"
    assert [entry["version"] for entry in body["previous"]] == ["1.0.2", "1.0.1"]


@pytest.mark.asyncio
async def test_the_list_of_earlier_releases_is_bounded(
    github: FakeGitHub, web: TestClient, signer: Signer
) -> None:
    for patch in range(12):
        github.publish(f"v1.0.{patch}", signer.installer(f"1.0.{patch}"))
    await refresh()
    assert len(web.get(LATEST).json()["previous"]) == resolver.PREVIOUS_LIMIT
    assert github.installer_downloads() == resolver.PREVIOUS_LIMIT + 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "fields", [{"draft": True}, {"prerelease": True}, {"tag_name": "v1.0.14-rc.1"}]
)
async def test_drafts_and_prereleases_are_skipped(
    github: FakeGitHub, web: TestClient, fields: dict[str, Any]
) -> None:
    github.publish("v1.0.14", BOUND, latest=True, **fields)
    await refresh()
    assert_unavailable(web, "no_verified_release")


@pytest.mark.asyncio
async def test_other_platforms_are_never_offered(
    github: FakeGitHub, web: TestClient
) -> None:
    github.publish(
        "v1.0.14",
        BOUND,
        extra=("Qontinui.Runner_1.0.14_aarch64.dmg", "Qontinui.Runner_1.0.14_x64.msi"),
    )
    await refresh()

    body = web.get(LATEST).json()
    assert [asset["kind"] for asset in body["assets"]] == ["exe"]
    assert body["platforms"] == ["windows"]
    for platform in ("macos", "linux"):
        response = web.get(f"/releases/runner/download?platform={platform}")
        assert response.status_code == 404


@pytest.mark.asyncio
async def test_a_signature_for_other_bytes_is_refused(
    github: FakeGitHub, web: TestClient
) -> None:
    github.publish("v1.0.14", (b"not what was signed", BOUND[1]), latest=True)
    await refresh()
    assert_unavailable(web, "no_verified_release")


@pytest.mark.asyncio
async def test_only_the_installer_name_the_release_gives_it_counts(
    github: FakeGitHub, web: TestClient
) -> None:
    release = github.publish("v1.0.14", BOUND)
    for asset in release["assets"]:
        for field in ("browser_download_url", "name"):
            asset[field] = asset[field].replace("Qontinui.Runner", "Other.Runner")
    await refresh()
    assert_unavailable(web, "no_verified_release")


@pytest.mark.asyncio
async def test_a_version_bound_signature_for_another_file_is_refused(
    github: FakeGitHub, web: TestClient, signer: Signer
) -> None:
    data = b"a macOS bundle"
    comment = "timestamp:1\tfile:Qontinui Runner.app.tar.gz\tversion:1.0.14"
    github.publish("v1.0.14", (data, signer.sign(data, comment)))
    await refresh()
    assert_unavailable(web, "no_verified_release")


@pytest.mark.asyncio
async def test_installer_downloads_per_run_are_capped(
    github: FakeGitHub, web: TestClient, signer: Signer
) -> None:
    """Genuine signatures copied beside other bytes, the good release last."""
    for patch in range(1, 10):
        _, signature = signer.installer(f"1.0.{patch}")
        github.publish(f"v1.0.{patch}", (b"swapped", signature))
    github.publish("v1.0.0", signer.installer("1.0.0"))
    await refresh()
    assert github.installer_downloads() == resolver._MAX_INSTALLERS_PER_RUN
    assert_unavailable(web, "verification_pending")
    await refresh()
    assert web.get(LATEST).json()["version"] == "1.0.0"


# --- withdrawn, replaced, unreachable -----------------------------------------


@pytest.mark.asyncio
async def test_a_deleted_verified_release_is_reported_not_silently_replaced(
    github: FakeGitHub, web: TestClient
) -> None:
    github.publish("v1.0.13", LEGACY)
    newest = github.publish("v1.0.14", BOUND)
    await refresh()
    github.withdraw(newest)
    await refresh()

    assert_unavailable(web, "verified_release_withdrawn")
    previous = web.get(LATEST).json()["previous"]
    assert [entry["version"] for entry in previous] == ["1.0.13"]


@pytest.mark.asyncio
async def test_a_newer_signed_release_ends_the_withdrawn_state(
    github: FakeGitHub, web: TestClient, signer: Signer
) -> None:
    withdrawn = github.publish("v1.0.1", signer.installer("1.0.1"))
    await refresh()
    github.withdraw(withdrawn)
    await refresh()
    assert_unavailable(web, "verified_release_withdrawn")
    github.publish("v1.0.2", signer.installer("1.0.2"))
    await refresh()
    assert web.get(LATEST).json()["version"] == "1.0.2"


@pytest.mark.asyncio
async def test_losing_redis_does_not_bring_back_an_older_release(
    github: FakeGitHub, web: TestClient, redis: FakeRedis
) -> None:
    """Production's Redis keeps nothing across a restart."""
    github.publish("v1.0.13", LEGACY)
    newest = github.publish("v1.0.14", BOUND)
    await refresh()
    github.withdraw(newest)
    await refresh()
    assert_unavailable(web, "verified_release_withdrawn")
    redis.data.clear()
    await refresh()
    assert_unavailable(web, "verified_release_withdrawn")


@pytest.mark.asyncio
async def test_an_installer_replaced_after_verification_is_not_redirected_to(
    github: FakeGitHub, web: TestClient
) -> None:
    release = github.publish("v1.0.14", BOUND)
    await refresh()
    github.replace_installer(release, b"something else")

    response = web.get(DOWNLOAD)
    assert response.status_code == 503
    assert response.json()["reason"] == "asset_changed"
    await refresh()
    assert_unavailable(web, "verified_release_withdrawn")


@pytest.mark.asyncio
async def test_a_file_swapped_in_under_the_same_name_is_never_reached(
    github: FakeGitHub, web: TestClient
) -> None:
    """The second visitor arrives while the first one's answer is still reused."""
    release = github.publish("v1.0.14", BOUND)
    await refresh()
    first = web.get(DOWNLOAD)
    assert github.fetch(first.headers["location"]) == BOUND[0]
    github.replace_installer(release, b"something else")

    second = web.get(DOWNLOAD)
    assert second.status_code == 302
    assert github.fetch(second.headers["location"]) == BOUND[0]


@pytest.mark.asyncio
async def test_a_renamed_original_does_not_hide_a_replacement(
    github: FakeGitHub, web: TestClient
) -> None:
    """The verified asset still exists; its NAME now belongs to other bytes."""
    release = github.publish("v1.0.14", BOUND)
    await refresh()
    original = dict(release["assets"][0])
    github.replace_installer(release, b"something else")
    release["assets"].append({**original, "name": "old.exe"})
    assert web.get(DOWNLOAD).json()["reason"] == "asset_changed"


@pytest.mark.asyncio
async def test_a_link_github_cannot_confirm_is_not_followed(
    github: FakeGitHub, web: TestClient
) -> None:
    github.publish("v1.0.14", BOUND)
    await refresh()
    github.down = True

    response = web.get(DOWNLOAD)
    assert response.status_code == 503
    assert response.json()["reason"] == "asset_recheck_failed"
    # The page and the manifest keep the last verified answer: a runner checks
    # the signature itself, and the page says when it was checked.
    await refresh()
    assert web.get(LATEST).json()["tag"] == "v1.0.14"
    assert web.get(MANIFEST).status_code == 200


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure", [httpx.Response(502), httpx.Response(200, text="<html>")]
)
async def test_one_failed_recheck_does_not_refuse_a_download(
    github: FakeGitHub,
    web: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    failure: httpx.Response,
) -> None:
    github.publish("v1.0.14", BOUND)
    await refresh()
    answer, asked = github.handle, 0

    def fail_once(request: httpx.Request) -> httpx.Response:
        nonlocal asked
        asked += 1
        return failure if asked == 1 else answer(request)

    monkeypatch.setattr(github, "handle", fail_once)
    assert web.get(DOWNLOAD).status_code == 302
    assert asked == 3


@pytest.mark.asyncio
async def test_a_recheck_that_keeps_failing_is_tried_twice_then_remembered(
    github: FakeGitHub, web: TestClient
) -> None:
    github.publish("v1.0.14", BOUND)
    await refresh()
    github.down = True
    before = len(github.requests)
    for _ in range(3):
        assert web.get(DOWNLOAD).json()["reason"] == "asset_recheck_failed"
    assert len(github.requests) == before + 2


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [403, 429])
@pytest.mark.parametrize("asked_first", [0, 1], ids=["release", "asset"])
async def test_a_rate_limited_recheck_is_not_repeated(
    github: FakeGitHub,
    web: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    status: int,
    asked_first: int,
) -> None:
    github.publish("v1.0.14", BOUND)
    await refresh()
    answer, asked = github.handle, 0

    def limited(request: httpx.Request) -> httpx.Response:
        nonlocal asked
        asked += 1
        return answer(request) if asked <= asked_first else httpx.Response(status)

    monkeypatch.setattr(github, "handle", limited)
    assert web.get(DOWNLOAD).json()["reason"] == "asset_recheck_failed"
    assert asked == asked_first + 1


@pytest.mark.asyncio
async def test_long_notes_and_other_files_are_not_kept(github: FakeGitHub) -> None:
    """Whoever can publish a release would otherwise choose how much memory a
    refresh holds while it downloads installers."""
    github.publish("v1.0.14", BOUND, extra=("a.bin", "b.bin"), body="n" * 100_000)
    releases, complete = await resolver._list_releases()
    assert complete
    assert len(json.dumps(releases)) < 2_000
    assert len(releases[0]["assets"]) == 2


def test_the_claim_outlasts_both_tries() -> None:
    both = 2 * resolver._LINK_ASK_SECONDS + LINK_RETRY_PAUSE_SECONDS
    assert both < resolver._LINK_CLAIM_SECONDS


BROWSER = {"accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("query", "page"),
    [("", "/runner/download"), ("&page=app", "/download")],
    ids=["public", "app"],
)
async def test_a_refused_browser_returns_to_its_page_with_the_reason(
    github: FakeGitHub, web: TestClient, query: str, page: str
) -> None:
    """A person who pressed the button would otherwise be shown raw JSON."""
    unchecked = web.get(DOWNLOAD + query, headers=BROWSER)
    assert unchecked.status_code == 302
    assert unchecked.headers["location"] == f"{page}?refused=verification_pending"
    assert unchecked.headers["cache-control"] == "no-store"

    release = github.publish("v1.0.14", BOUND)
    await refresh()
    github.replace_installer(release, b"something else")
    changed = web.get(DOWNLOAD + query, headers=BROWSER)
    assert changed.headers["location"] == f"{page}?refused=asset_changed"
    # Anything that is not a person still gets the reason as data.
    assert web.get(DOWNLOAD + query, headers={"accept": "*/*"}).status_code == 503


def test_a_refusal_cannot_be_aimed_at_another_address(web: TestClient) -> None:
    aimed = web.get(DOWNLOAD + "&page=https://example.test", headers=BROWSER)
    assert aimed.status_code == 422


@pytest.mark.asyncio
async def test_a_browser_is_given_the_verified_installer(
    github: FakeGitHub, web: TestClient
) -> None:
    github.publish("v1.0.14", BOUND)
    await refresh()
    response = web.get(DOWNLOAD, headers=BROWSER)
    assert github.fetch(response.headers["location"]) == BOUND[0]


@pytest.mark.asyncio
async def test_one_recheck_answer_is_reused(
    github: FakeGitHub, web: TestClient
) -> None:
    github.publish("v1.0.14", BOUND)
    await refresh()
    before = len(github.requests)
    for _ in range(5):
        assert web.get(DOWNLOAD).status_code == 302
    # The release by id, then the asset by id.
    assert len(github.requests) == before + 2


@pytest.mark.asyncio
async def test_processes_that_ask_at_once_share_one_answer(
    github: FakeGitHub, redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(resolver, "_LINK_POLL_SECONDS", 0.01)
    github.publish("v1.0.14", BOUND)
    await refresh()
    current = (await resolver.load_state()).current
    assert current is not None
    before = len(github.requests)
    links = await asyncio.gather(*(resolver.installer_link(current) for _ in range(8)))
    assert len({link.url for link in links}) == 1
    assert links[0].url is not None
    assert len(github.requests) == before + 2


@pytest.mark.asyncio
async def test_the_link_and_the_claim_on_asking_for_it_expire(
    github: FakeGitHub, web: TestClient, redis: FakeRedis
) -> None:
    github.publish("v1.0.14", BOUND)
    await refresh()
    assert web.get(DOWNLOAD).status_code == 302
    expiries = {
        key.rsplit("Z", 1)[1]: seconds
        for key, seconds in redis.ex.items()
        if ":link:" in key
    }
    # GitHub's own address dies after an hour.
    assert expiries == {"": 900, ":claim": 30}


@pytest.mark.asyncio
async def test_an_unanswered_claim_does_not_hang_or_offer_a_link(
    github: FakeGitHub, redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(resolver, "_LINK_POLL_SECONDS", 0.01)
    monkeypatch.setattr(resolver, "_LINK_WAIT_SECONDS", 0.05)
    github.publish("v1.0.14", BOUND)
    await refresh()
    current = (await resolver.load_state()).current
    assert current is not None
    redis.set = AsyncMock(return_value=None)  # type: ignore[method-assign]
    link = await resolver.installer_link(current)
    assert (link.url, link.problem) == (None, "asset_recheck_failed")


@pytest.mark.asyncio
async def test_a_cancelled_ask_does_not_block_the_next_one(
    github: FakeGitHub, redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    github.publish("v1.0.14", BOUND)
    await refresh()
    current = (await resolver.load_state()).current
    assert current is not None
    asking = asyncio.Event()

    async def hang(*_: object) -> None:
        asking.set()
        await asyncio.Event().wait()

    with monkeypatch.context() as slow:
        slow.setattr(resolver, "_get_json", hang)
        visitor = asyncio.create_task(resolver.installer_link(current))
        await asking.wait()
        visitor.cancel()
        with pytest.raises(asyncio.CancelledError):
            await visitor
    assert (await resolver.installer_link(current)).url is not None


@pytest.mark.asyncio
async def test_a_slow_github_gives_no_link_and_says_so(
    github: FakeGitHub, redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    github.publish("v1.0.14", BOUND)
    await refresh()
    current = (await resolver.load_state()).current
    assert current is not None

    async def hang(*_: object) -> None:
        await asyncio.Event().wait()

    monkeypatch.setattr(resolver, "_get_json", hang)
    monkeypatch.setattr(resolver, "_LINK_ASK_SECONDS", 0.01)
    link = await resolver.installer_link(current)
    assert (link.url, link.problem) == (None, "asset_recheck_failed")


@pytest.mark.asyncio
async def test_a_redirect_to_an_unknown_host_is_not_passed_on(
    github: FakeGitHub, web: TestClient
) -> None:
    github.publish("v1.0.14", BOUND)
    await refresh()
    github.asset_host = "release-assets.githubusercontent.com.example.test"
    response = web.get(DOWNLOAD)
    assert response.status_code == 503
    assert response.json()["reason"] == "asset_recheck_failed"


@pytest.mark.asyncio
async def test_the_github_token_goes_to_the_api_only(
    github: FakeGitHub, web: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("GITHUB_TOKEN", "test-token")
    github.publish("v1.0.14", BOUND)
    await refresh()
    response = web.get(DOWNLOAD)
    assert response.status_code == 302
    assert github.authorized_hosts == {"api.github.com"}
    assert "test-token" not in str(response.headers)


def test_before_the_first_refresh_nothing_is_offered(
    github: FakeGitHub, web: TestClient
) -> None:
    github.publish("v1.0.14", BOUND, latest=True)
    assert_unavailable(web, "verification_pending")
    assert github.requests == []


@pytest.mark.asyncio
async def test_github_down_from_the_start(github: FakeGitHub, web: TestClient) -> None:
    github.down = True
    await refresh()
    assert_unavailable(web, "github_unreachable")


@pytest.mark.asyncio
async def test_a_failed_download_is_pending_not_a_verdict(
    github: FakeGitHub, web: TestClient
) -> None:
    github.publish("v1.0.14", BOUND)
    github.broken_downloads = True
    await refresh()
    assert_unavailable(web, "verification_pending")
    github.broken_downloads = False
    await refresh()
    assert web.get(LATEST).json()["tag"] == "v1.0.14"


@pytest.mark.asyncio
async def test_a_truncated_download_is_pending_not_a_verdict(
    github: FakeGitHub, web: TestClient
) -> None:
    release = github.publish("v1.0.14", BOUND)
    github.files[release["assets"][0]["id"]] = BOUND[0][:-1]
    await refresh()
    assert_unavailable(web, "verification_pending")


@pytest.mark.asyncio
@pytest.mark.parametrize("position", [0, 1], ids=["installer", "signature"])
async def test_bytes_swapped_for_others_of_the_same_size_are_not_accepted(
    github: FakeGitHub, web: TestClient, redis: FakeRedis, position: int
) -> None:
    asset = github.publish("v1.0.14", BOUND)["assets"][position]
    github.swap(asset)
    await refresh()
    # Pending, not refused: these were never the bytes of the listed file.
    assert_unavailable(web, "verification_pending")
    assert not any(f":{asset['id']}:" in key for key in redis.data)
    github.swap(asset)
    await refresh()
    assert web.get(LATEST).json()["tag"] == "v1.0.14"


@pytest.mark.asyncio
async def test_an_empty_signature_download_is_not_remembered(
    github: FakeGitHub, web: TestClient
) -> None:
    release = github.publish("v1.0.14", BOUND)
    github.empty_once.add(release["assets"][1]["id"])
    await refresh()
    assert_unavailable(web, "verification_pending")
    await refresh()
    assert web.get(LATEST).json()["tag"] == "v1.0.14"


# --- a push holder flooding or shadowing the release list ----------------------


def flood(github: FakeGitHub, count: int | None = None) -> None:
    """More bogus releases than are read, unless ``count`` says how many."""
    if count is None:
        count = resolver._PAGE_SIZE * resolver._MAX_PAGES + 5
    for patch in range(count):
        github.publish(f"v9.0.{patch}", UNTRUSTED, latest=True)


@pytest.mark.asyncio
async def test_bogus_newer_releases_do_not_use_up_the_checks_the_current_one_needs(
    github: FakeGitHub, web: TestClient, redis: FakeRedis
) -> None:
    github.publish("v1.0.14", BOUND)
    await refresh()
    flood(github)
    redis.evict("sig", "digest")
    await refresh()
    body = web.get(LATEST).json()
    assert (body["reason"], body["tag"]) == (None, "v1.0.14")


@pytest.mark.asyncio
async def test_bogus_newer_releases_do_not_hide_the_first_one_ever_verified(
    github: FakeGitHub, web: TestClient
) -> None:
    github.publish("v1.0.14", BOUND)
    flood(github, 250)
    await refresh()
    body = web.get(LATEST).json()
    assert (body["reason"], body["tag"]) == (None, "v1.0.14")


@pytest.mark.asyncio
async def test_the_current_release_stays_when_the_list_leaves_it_out(
    github: FakeGitHub, web: TestClient
) -> None:
    release = github.publish("v1.0.14", BOUND)
    await refresh()
    github.unlisted.append(release)
    await refresh()
    body = web.get(LATEST).json()
    assert (body["reason"], body["tag"]) == (None, "v1.0.14")


@pytest.mark.asyncio
async def test_a_newer_release_is_served_while_the_current_one_cannot_be_read(
    github: FakeGitHub, web: TestClient, signer: Signer
) -> None:
    current = github.publish("v1.0.1", signer.installer("1.0.1"))
    await refresh()
    github.unlisted.append(current)
    github.publish("v1.0.0", signer.installer("1.0.0"))
    github.broken_by_id = True
    stored = await resolver.load_state()
    await refresh()
    # Only an older one is in reach, so what was known stays as it was.
    assert await resolver.load_state() == stored

    github.publish("v1.0.2", signer.installer("1.0.2"))
    await refresh()
    body = web.get(LATEST).json()
    assert (body["reason"], body["version"]) == (None, "1.0.2")


@pytest.mark.asyncio
async def test_redis_down_fails_closed_without_an_error(
    github: FakeGitHub, web: TestClient, redis: FakeRedis
) -> None:
    github.publish("v1.0.14", BOUND)
    await refresh()
    redis.down = True
    assert_unavailable(web, "verification_store_unavailable")


@pytest.mark.asyncio
async def test_redis_disabled_fails_closed(
    web: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "REDIS_ENABLED", False)
    assert_unavailable(web, "verification_store_unavailable")


@pytest.mark.asyncio
async def test_a_deleted_release_is_withdrawn_even_when_the_list_is_flooded(
    github: FakeGitHub, web: TestClient
) -> None:
    release = github.publish("v1.0.14", BOUND)
    await refresh()
    github.withdraw(release)
    flood(github)
    await refresh()
    assert_unavailable(web, "verified_release_withdrawn")


@pytest.mark.asyncio
async def test_an_oversized_list_is_pending_and_never_none(
    github: FakeGitHub, web: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    release = github.publish("v1.0.14", BOUND)
    monkeypatch.setattr(resolver, "_MAX_JSON_BYTES", 4000)
    padded = github.publish("v9.0.0", UNTRUSTED, body="x" * 5000)
    await refresh()
    assert_unavailable(web, "verification_pending")

    github.withdraw(padded)
    await refresh()
    github.publish("v9.0.0", UNTRUSTED, body="x" * 5000)
    await refresh()
    assert web.get(LATEST).json()["tag"] == release["tag_name"]


@pytest.mark.asyncio
async def test_earlier_releases_stay_bounded_when_the_newest_is_withdrawn(
    github: FakeGitHub, web: TestClient, signer: Signer
) -> None:
    for patch in range(8):
        newest = github.publish(f"v1.0.{patch}", signer.installer(f"1.0.{patch}"))
    await refresh()
    github.withdraw(newest)
    await refresh()
    assert_unavailable(web, "verified_release_withdrawn")
    assert len(web.get(LATEST).json()["previous"]) == resolver.PREVIOUS_LIMIT


@pytest.mark.asyncio
@pytest.mark.parametrize("stored", ["{", '{"sha256": "x", "blake2b": "zz"}'])
async def test_a_damaged_digest_is_computed_again(
    github: FakeGitHub, web: TestClient, redis: FakeRedis, stored: str
) -> None:
    github.publish("v1.0.14", BOUND)
    await refresh()
    [key] = [key for key in redis.data if ":digest:" in key]
    redis.data[key] = stored
    await refresh()
    assert github.installer_downloads() == 2
    assert web.get(LATEST).json()["tag"] == "v1.0.14"


@pytest.mark.asyncio
@pytest.mark.parametrize("fault", ["unreadable", "unwritable"])
async def test_nothing_is_offered_without_the_high_water_mark(
    github: FakeGitHub, web: TestClient, marks: FakeMarks, fault: str
) -> None:
    github.publish("v1.0.14", BOUND)
    await refresh()
    setattr(marks, fault, True)
    await refresh()
    assert_unavailable(web, "high_water_unavailable")
    # GitHub being down as well does not turn that into something else.
    github.down = True
    await refresh()
    assert web.get(LATEST).json()["available"] is False
    github.down = False
    setattr(marks, fault, False)
    await refresh()
    assert web.get(LATEST).json()["tag"] == "v1.0.14"


# --- the high-water mark in Postgres -------------------------------------------


@pytest.mark.asyncio
async def test_the_stored_mark_outlives_redis_until_an_operator_deletes_it(
    github: FakeGitHub,
    web: TestClient,
    redis: FakeRedis,
    postgres: async_sessionmaker[AsyncSession],
) -> None:
    github.publish("v1.0.13", LEGACY)
    newest = github.publish("v1.0.14", BOUND)
    await refresh()
    github.withdraw(newest)
    redis.data.clear()
    await refresh()
    assert_unavailable(web, "verified_release_withdrawn")

    async with postgres.begin() as db:
        await db.execute(delete(RunnerReleaseHighWater))
    await refresh()
    assert web.get(LATEST).json()["tag"] == "v1.0.13"


@pytest.mark.asyncio
async def test_a_stored_mark_never_goes_down(
    postgres: async_sessionmaker[AsyncSession],
) -> None:
    a, b = "A" * 16, "B" * 16
    first = HighWater((1, 10, 0), a, 1)
    await mark_store.raise_marks([first])
    for lower in ((1, 9, 99), (0, 99, 99), (1, 2, 0)):
        await mark_store.raise_marks([HighWater(lower, a, 2)])
        assert await mark_store.read_mark([a]) == first
    # The same version published again, under another release id.
    again = first._replace(release_id=3)
    await mark_store.raise_marks([again])
    assert await mark_store.read_mark([a]) == again

    other = HighWater((1, 9, 0), b, 4)
    await mark_store.raise_marks([HighWater((1, 10, 1), a, 5), other])
    assert await mark_store.read_mark([a, b]) == ((1, 10, 1), a, 5)
    assert await mark_store.read_mark([b]) == other
    assert await mark_store.read_mark(["C" * 16]) is None


@pytest.mark.asyncio
async def test_a_process_without_the_new_key_does_not_lower_its_mark(
    github: FakeGitHub,
    web: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    postgres: async_sessionmaker[AsyncSession],
) -> None:
    """A key rotation: old and new processes run side by side."""
    old, new = Signer(b"old key!"), Signer(b"new key!")
    github.publish("v1.0.1", old.installer("1.0.1"))
    rotated = github.publish("v1.1.0", new.installer("1.1.0"))
    trust(monkeypatch, old.pubkey, new.pubkey)
    await refresh()
    assert web.get(LATEST).json()["version"] == "1.1.0"
    trust(monkeypatch, old.pubkey)
    await refresh()
    assert web.get(LATEST).json()["version"] == "1.0.1"

    github.withdraw(rotated)
    trust(monkeypatch, old.pubkey, new.pubkey)
    await refresh()
    assert_unavailable(web, "verified_release_withdrawn")


@pytest.mark.asyncio
async def test_each_keys_mark_is_recorded_even_when_the_other_signed_the_newest(
    github: FakeGitHub,
    web: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    postgres: async_sessionmaker[AsyncSession],
) -> None:
    kept, dropped = Signer(b"kept key"), Signer(b"leaked k")
    github.publish("v1.0.0", kept.installer("1.0.0"))
    newest_kept = github.publish("v1.0.1", kept.installer("1.0.1"))
    github.publish("v1.1.0", dropped.installer("1.1.0"))
    trust(monkeypatch, kept.pubkey, dropped.pubkey)
    await refresh()

    trust(monkeypatch, kept.pubkey)
    github.withdraw(newest_kept)
    await refresh()
    assert_unavailable(web, "verified_release_withdrawn")


@pytest.mark.asyncio
async def test_a_missing_mark_table_fails_closed(
    github: FakeGitHub,
    web: TestClient,
    postgres: async_sessionmaker[AsyncSession],
) -> None:
    github.publish("v1.0.14", BOUND)
    await refresh()
    table = "web.runner_release_high_water"
    async with postgres.begin() as db:
        await db.execute(text(f"ALTER TABLE {table} RENAME TO moved_away"))
    try:
        with pytest.raises(MarkUnavailable):
            await mark_store.read_mark(["A" * 16])
        await refresh()
        assert_unavailable(web, "high_water_unavailable")
    finally:
        async with postgres.begin() as db:
            await db.execute(
                text(f"ALTER TABLE web.moved_away RENAME TO {table.split('.')[1]}")
            )
    await refresh()
    assert web.get(LATEST).json()["tag"] == "v1.0.14"


@pytest.mark.asyncio
async def test_an_unreachable_database_fails_closed(
    github: FakeGitHub, web: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Port 1 refuses the connection.
    engine = create_async_engine("postgresql+asyncpg://u:p@127.0.0.1:1/none")
    monkeypatch.setattr(mark_store, "AsyncSessionLocal", async_sessionmaker(engine))
    use_the_real_mark_store(monkeypatch)
    with pytest.raises(MarkUnavailable):
        await mark_store.read_mark(["A" * 16])
    github.publish("v1.0.14", BOUND)
    await refresh()
    assert_unavailable(web, "high_water_unavailable")
    await engine.dispose()


# --- keys ---------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_bad_key_entry_does_not_disable_a_good_one(
    github: FakeGitHub, web: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    trust(monkeypatch, "not a key", (VECTORS / "test-key.pub").read_text())
    github.publish("v1.0.14", BOUND)
    await refresh()
    assert web.get(LATEST).json()["tag"] == "v1.0.14"


@pytest.mark.asyncio
async def test_no_usable_key_only_makes_these_routes_unavailable(
    github: FakeGitHub, web: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    trust(monkeypatch, "not a key")
    github.publish("v1.0.14", BOUND)
    await refresh()
    assert_unavailable(web, "no_trusted_key")


@pytest.mark.asyncio
async def test_dropping_a_key_drops_its_verdicts_and_its_high_water_mark(
    github: FakeGitHub, web: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    github.publish("v1.0.14", BOUND)
    await refresh()
    replacement = Signer()
    trust(monkeypatch, replacement.pubkey)
    assert_unavailable(web, "verification_pending")
    github.publish("v1.0.2", replacement.installer("1.0.2"))
    await refresh()
    assert web.get(LATEST).json()["version"] == "1.0.2"


def test_the_shipped_key_is_the_updater_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.undo()
    assert [key.key_id for key in resolver.trusted_keys()] == ["C130B2A9508E8629"]


# --- the refresh itself -------------------------------------------------------


@pytest.mark.asyncio
async def test_each_installer_is_downloaded_once(
    github: FakeGitHub, redis: FakeRedis
) -> None:
    github.publish("v1.0.14", BOUND)
    await refresh()
    await refresh()
    assert github.installer_downloads() == 1


@pytest.mark.asyncio
async def test_a_second_worker_soon_after_does_nothing(
    github: FakeGitHub, redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(resolver, "_MIN_REFRESH_GAP_SECONDS", 240)
    github.publish("v1.0.14", BOUND)
    await refresh()
    before = len(github.requests)
    assert await refresh() == {"skipped": "attempted_recently"}
    assert len(github.requests) == before


@pytest.mark.asyncio
@pytest.mark.parametrize("verified_before", [True, False])
async def test_a_failed_refresh_also_waits_before_the_next_one(
    github: FakeGitHub,
    redis: FakeRedis,
    monkeypatch: pytest.MonkeyPatch,
    verified_before: bool,
) -> None:
    github.publish("v1.0.14", BOUND)
    if verified_before:
        await refresh()
    monkeypatch.setattr(resolver, "_MIN_REFRESH_GAP_SECONDS", 240)
    github.down = True
    assert await refresh() == {"failed": "github_unreachable"}
    before = len(github.requests)
    assert await refresh() == {"skipped": "attempted_recently"}
    assert len(github.requests) == before
    assert 240 in redis.ex.values()


# --- the hourly GitHub calls, shared with the build-record pages ------------


def calls_left(
    count: int, *, refill: timedelta = timedelta(minutes=30)
) -> dict[str, str]:
    reset = int((datetime.now(UTC) + refill).timestamp())
    return {"x-ratelimit-remaining": str(count), "x-ratelimit-reset": str(reset)}


@pytest.mark.asyncio
async def test_a_refresh_leaves_the_last_calls_to_the_other_readers(
    github: FakeGitHub,
    web: TestClient,
    budget: async_sessionmaker[AsyncSession],
) -> None:
    github.publish("v1.0.14", BOUND)
    github.rate_limit = calls_left(41)
    await refresh()
    github.rate_limit = calls_left(40)
    assert (await refresh())["current"] == "1.0.14"
    before = len(github.requests)
    assert await refresh() == {"skipped": "github_budget_reserved"}
    assert len(github.requests) == before
    # Still served, and the other readers see what we saw.
    assert web.get(LATEST).json()["version"] == "1.0.14"
    async with budget() as db:
        assert await github_rate_budget.reserved(db, 40)
        assert not await github_rate_budget.reserved(db, 39)


@pytest.mark.asyncio
async def test_a_withdrawn_release_also_leaves_the_last_calls(
    github: FakeGitHub,
    web: TestClient,
    budget: async_sessionmaker[AsyncSession],
) -> None:
    release = github.publish("v1.0.14", BOUND)
    await refresh()
    github.withdraw(release)
    github.rate_limit = calls_left(40)
    await refresh()
    assert_unavailable(web, "verified_release_withdrawn")
    before = len(github.requests)
    assert await refresh() == {"skipped": "github_budget_reserved"}
    assert len(github.requests) == before


@pytest.mark.asyncio
async def test_deleting_the_mark_takes_effect_though_few_calls_are_left(
    github: FakeGitHub,
    web: TestClient,
    marks: FakeMarks,
    signer: Signer,
    budget: async_sessionmaker[AsyncSession],
) -> None:
    github.publish("v1.0.1", signer.installer("1.0.1"))
    withdrawn = github.publish("v1.0.2", signer.installer("1.0.2"))
    await refresh()
    github.withdraw(withdrawn)
    github.rate_limit = calls_left(3)
    await refresh()
    assert_unavailable(web, "verified_release_withdrawn")
    marks.rows.clear()
    assert (await refresh())["current"] == "1.0.1"


@pytest.mark.asyncio
@pytest.mark.parametrize("withdrawal_seen", [True, False])
async def test_deleting_one_keys_mark_takes_effect_though_few_calls_are_left(
    github: FakeGitHub,
    web: TestClient,
    marks: FakeMarks,
    budget: async_sessionmaker[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
    withdrawal_seen: bool,
) -> None:
    """In a key rotation the other key's mark is still there."""
    old, new = Signer(b"old-key!"), Signer(b"new-key!")
    monkeypatch.setattr(resolver, "TRUSTED_PUBKEYS", (old.pubkey, new.pubkey))
    github.publish("v1.0.1", old.installer("1.0.1"))
    withdrawn = github.publish("v1.1.0", new.installer("1.1.0"))
    await refresh()
    github.rate_limit = calls_left(3)
    if withdrawal_seen:
        github.withdraw(withdrawn)
        await refresh()
        assert_unavailable(web, "verified_release_withdrawn")
    else:
        await refresh()
        github.withdraw(withdrawn)
    assert (await refresh()) == {"skipped": "github_budget_reserved"}
    newest = max(marks.rows.values())
    del marks.rows[newest.key_id]
    assert (await refresh())["current"] == "1.0.1"


@pytest.mark.asyncio
async def test_a_low_budget_does_not_outlast_its_window(
    github: FakeGitHub, redis: FakeRedis, budget: async_sessionmaker[AsyncSession]
) -> None:
    github.publish("v1.0.14", BOUND)
    github.rate_limit = calls_left(3, refill=-timedelta(seconds=1))
    await refresh()
    assert (await refresh())["current"] == "1.0.14"


@pytest.mark.asyncio
async def test_a_low_budget_does_not_stop_the_search_for_a_first_release(
    github: FakeGitHub, redis: FakeRedis, budget: async_sessionmaker[AsyncSession]
) -> None:
    github.rate_limit = calls_left(3)
    assert (await refresh())["current"] is None
    github.publish("v1.0.14", BOUND)
    assert (await refresh())["current"] == "1.0.14"


@pytest.mark.asyncio
async def test_a_refusal_for_the_rate_limit_is_recorded(
    github: FakeGitHub,
    redis: FakeRedis,
    budget: async_sessionmaker[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(github, "_api", lambda *_: httpx.Response(403))
    github.rate_limit = calls_left(0)
    assert await refresh() == {"failed": "github_unreachable"}
    async with budget() as db:
        assert await github_rate_budget.reserved(db, 0)


@pytest.mark.asyncio
@pytest.mark.parametrize("whose", ["ours", "theirs"])
async def test_a_token_has_calls_of_its_own(
    github: FakeGitHub,
    redis: FakeRedis,
    budget: async_sessionmaker[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
    whose: str,
) -> None:
    if whose == "ours":
        monkeypatch.setenv("GITHUB_TOKEN", "test-token")
    else:
        monkeypatch.setattr(settings, "GITHUB_VISIBILITY_TOKEN", "test-token")
    github.publish("v1.0.14", BOUND)
    github.rate_limit = calls_left(3)
    await refresh()
    async with budget() as db:
        assert not await github_rate_budget.reserved(db, 60)
        await github_rate_budget.record_reading(db, 3, None)
        await db.commit()
    assert (await refresh())["current"] == "1.0.14"


@pytest.mark.asyncio
async def test_without_the_budget_table_releases_are_still_checked(
    github: FakeGitHub,
    redis: FakeRedis,
    budget: async_sessionmaker[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def broken() -> AsyncSession:
        raise OSError("no database")

    monkeypatch.setattr(resolver, "AsyncSessionLocal", broken)
    github.publish("v1.0.14", BOUND)
    github.rate_limit = calls_left(3)
    await refresh()
    assert (await refresh())["current"] == "1.0.14"


@pytest.mark.asyncio
async def test_a_busy_database_does_not_hold_up_a_download(
    github: FakeGitHub,
    web: TestClient,
    budget: async_sessionmaker[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    github.publish("v1.0.14", BOUND)
    await refresh()

    class NoConnectionFree:
        async def __aenter__(self) -> None:
            await asyncio.Event().wait()

        async def __aexit__(self, *_: object) -> None: ...

    monkeypatch.setattr(resolver, "AsyncSessionLocal", NoConnectionFree)
    monkeypatch.setattr(resolver, "_BUDGET_SECONDS", 0.01)
    github.rate_limit = calls_left(3)
    assert web.get(DOWNLOAD).status_code == 302


@pytest.mark.asyncio
async def test_a_failed_second_download_keeps_the_verified_release(
    github: FakeGitHub, web: TestClient, redis: FakeRedis
) -> None:
    github.publish("v1.0.14", BOUND)
    await refresh()
    redis.evict("sig", "digest")
    github.broken_downloads = True
    await refresh()
    assert web.get(LATEST).json()["version"] == "1.0.14"
    # Not a verdict that sticks: once it can be looked at, it is.
    github.broken_downloads = False
    assert (await refresh())["installers_hashed"] == 1


@pytest.mark.asyncio
async def test_a_replaced_file_that_cannot_be_downloaded_is_not_kept(
    github: FakeGitHub, web: TestClient
) -> None:
    """The listing alone shows that the verified file is gone."""
    release = github.publish("v1.0.14", BOUND)
    await refresh()
    github.replace_installer(release, b"something else")
    github.broken_downloads = True
    await refresh()
    assert_unavailable(web, "verification_pending")
    github.broken_downloads = False
    await refresh()
    assert_unavailable(web, "verified_release_withdrawn")


@pytest.mark.asyncio
async def test_a_replaced_update_is_not_announced_while_the_installer_stays(
    github: FakeGitHub, web: TestClient, signer: Signer
) -> None:
    update = github.publish("v1.0.14", signer.installer("1.0.14"))
    data = b"installer without a version field"
    github.publish("v1.0.15", (data, signer.sign(data, comment_for("1.0.15"))))
    await refresh()
    state = await resolver.load_state()
    assert state.current and state.updater
    assert (state.current.version, state.updater.version) == ("1.0.15", "1.0.14")

    github.replace_installer(update, b"something else")
    github.unlisted.append(github.releases.pop(0))
    github.broken_by_id = True
    await refresh()
    state = await resolver.load_state()
    assert state.current and state.current.version == "1.0.15"
    assert (state.updater, state.updater_reason) == (None, "verification_pending")


@pytest.mark.asyncio
@pytest.mark.parametrize("github_down", [True, False])
async def test_a_state_older_than_the_mark_is_not_kept(
    github: FakeGitHub,
    web: TestClient,
    marks: FakeMarks,
    monkeypatch: pytest.MonkeyPatch,
    github_down: bool,
) -> None:
    release = github.publish("v1.0.14", BOUND)
    await refresh()
    # A newer one was verified and marked, but storing that state failed.
    [mark] = marks.rows.values()
    marks.rows[mark.key_id] = HighWater((1, 0, 15), mark.key_id, release["id"] + 99)
    monkeypatch.setattr(resolver, "_budget_is_low", AsyncMock(return_value=True))
    github.down = github_down
    await refresh()
    assert_unavailable(
        web, "github_unreachable" if github_down else "verified_release_withdrawn"
    )


@pytest.mark.asyncio
async def test_a_missing_link_is_asked_for_again_sooner_than_a_link(
    github: FakeGitHub, web: TestClient, redis: FakeRedis
) -> None:
    release = github.publish("v1.0.14", BOUND)
    await refresh()
    github.withdraw(release)
    assert web.get(DOWNLOAD).status_code == 503
    assert [s for k, s in redis.ex.items() if ":link:" in k and "claim" not in k] == [
        300
    ]


@pytest.mark.asyncio
async def test_a_list_that_was_cut_short_is_logged(
    github: FakeGitHub, redis: FakeRedis
) -> None:
    github.publish("v1.0.13", LEGACY)
    with structlog.testing.capture_logs() as logs:
        await refresh()
    assert "runner_release_list_cut_short" not in [log["event"] for log in logs]

    flood(github)
    with structlog.testing.capture_logs() as logs:
        await refresh()
    # The manifest's reason stays "pending" while this lasts; this says why.
    assert (await resolver.load_state()).updater_reason == "verification_pending"
    [cut] = [log for log in logs if log["event"] == "runner_release_list_cut_short"]
    assert (cut["log_level"], cut["releases_read"]) == ("warning", 400)


@pytest.mark.asyncio
@pytest.mark.parametrize("count", [30, 100, 250])
async def test_a_long_list_is_read_to_its_end(
    github: FakeGitHub, redis: FakeRedis, count: int
) -> None:
    """Releases only add up, so a list that is cut short would stay cut short."""
    github.publish("v1.0.13", LEGACY)
    await refresh()
    flood(github, count)
    with structlog.testing.capture_logs() as logs:
        await refresh()
    assert "runner_release_list_cut_short" not in [log["event"] for log in logs]
    assert (await resolver.load_state()).updater_reason == "no_version_bound_release"


@pytest.mark.asyncio
async def test_the_newest_release_is_served_while_earlier_ones_are_hashed(
    github: FakeGitHub, web: TestClient, signer: Signer, monkeypatch: pytest.MonkeyPatch
) -> None:
    for version in ("1.0.1", "1.0.2"):
        github.publish(f"v{version}", signer.installer(version))
    seen: list[str | None] = []
    download = resolver._download

    async def spy(asset: dict[str, Any], consume: Any) -> str:
        if asset["name"].endswith(".exe"):
            seen.append((await resolver.load_state()).reason)
        return await download(asset, consume)

    monkeypatch.setattr(resolver, "_download", spy)
    await refresh()
    assert seen == ["verification_pending", None]


def test_the_scheduler_runs_the_refresh_with_redis_outside_development(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for environment, redis_enabled in (
        ("staging", True),
        ("staging", False),
        ("development", True),
    ):
        monkeypatch.setattr(settings, "REDIS_ENABLED", redis_enabled)
        monkeypatch.setattr(settings, "ENVIRONMENT", environment)
        enabled = redis_enabled and environment != "development"
        service = SchedulerService()
        install_default_tasks(service)
        task = service._tasks.get("runner_release_verify")
        assert (task is not None) is enabled
        if task is not None:
            assert task.run_at_boot
            assert task.interval_seconds == timedelta(minutes=5).total_seconds()


# --- the signature format -----------------------------------------------------


def test_the_shared_vectors_verify() -> None:
    keys = [parse_public_key((VECTORS / "test-key.pub").read_text())]
    bound = read_signature(BOUND[1], keys)
    assert bound.version == bound.file_version == (1, 0, 14)
    assert bound.covers(hashlib.blake2b(BOUND[0]).digest())
    assert not bound.covers(hashlib.blake2b(LEGACY[0]).digest())
    legacy = read_signature(LEGACY[1], keys)
    assert (legacy.version, legacy.file_version) == (None, (1, 0, 13))
    assert legacy.covers(hashlib.blake2b(LEGACY[0]).digest())
    with pytest.raises(SignatureRefused, match="trusted key"):
        read_signature(UNTRUSTED[1], keys)


def test_an_edited_trusted_comment_is_refused() -> None:
    keys = [parse_public_key((VECTORS / "test-key.pub").read_text())]
    text = base64.b64decode(BOUND[1]).replace(b"version:1.0.14", b"version:9.9.9")
    with pytest.raises(SignatureRefused, match="trusted key"):
        read_signature(_b64(text), keys)


@pytest.mark.parametrize(
    "comment",
    [
        comment_for("1.0.1") + "\tversion:1.0.1\tversion:9.9.9",
        comment_for("1.0.1") + "\tversion:",
        comment_for("1.0.1") + "\tversion:v1.0.1",
        comment_for("1.0.1") + "\tversion:1.0.01",
        comment_for("1.0.1") + "\tversion:1.0.1-rc.1",
        comment_for("1.0.1") + "\tversion:1.0.1\r",
        comment_for("1.0.1") + "\tversion:1.0.1\u2028",
        comment_for("1.0.1") + "\t",
        "file:Qontinui Runner_1.0.1_x64-setup.exe",
        "timestamp:1\tversion:1.0.1",
        "timestamp:soon\tfile:a",
        "",
    ],
)
def test_a_malformed_trusted_comment_is_refused_even_when_signed(comment: str) -> None:
    signer = Signer()
    with pytest.raises(SignatureRefused):
        read_signature(signer.sign(b"x", comment), [parse_public_key(signer.pubkey)])


def test_another_spelling_of_the_same_base64_is_refused() -> None:
    keys = [parse_public_key((VECTORS / "test-key.pub").read_text())]
    lines = base64.b64decode(BOUND[1]).decode().split("\n")
    assert lines[1].endswith("o=")
    respelled = lines[1][:-2] + "p="
    assert base64.b64decode(respelled) == base64.b64decode(lines[1])
    lines[1] = respelled
    with pytest.raises(SignatureRefused, match="canonical"):
        read_signature(_b64("\n".join(lines).encode()), keys)


@pytest.mark.parametrize("text", ["", "%%%", _b64(b"\xff\xfe"), _wrap("a", "b")])
def test_a_file_that_is_not_a_signature_is_refused(text: str) -> None:
    with pytest.raises(SignatureRefused):
        read_signature(text, [parse_public_key(Signer().pubkey)])


def test_the_unhashed_algorithm_is_refused() -> None:
    signer = Signer()
    text = signer.sign(b"x", comment_for("1.0.1"), algorithm=b"Ed")
    with pytest.raises(SignatureRefused, match="prehashed"):
        read_signature(text, [parse_public_key(signer.pubkey)])


@pytest.mark.parametrize(
    "file",
    [
        "Qontinui Runner_1.0.1_aarch64.app.tar.gz",
        "Evil Qontinui Runner_1.0.1_x64-setup.exe",
        "Qontinui Runner_1.0.1_x64-setup.exe.bak",
    ],
)
def test_a_legacy_file_name_of_another_shape_gives_no_version(file: str) -> None:
    signer = Signer()
    signature = read_signature(
        signer.sign(b"x", f"timestamp:1\tfile:{file}"),
        [parse_public_key(signer.pubkey)],
    )
    assert (signature.version, signature.file_version) == (None, None)
