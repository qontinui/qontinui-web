"""Public endpoints for the newest qontinui-runner release we can verify.

``app.services.runner_releases`` decides which release that is: the newest one
whose Windows installer verifies against the updater signing key and whose
signed version is its tag. GitHub's ``latest`` flag plays no part, because
anyone who can push to the runner repository can move it. These routes only
read the stored outcome; no request verifies or downloads anything.

- ``GET /api/v1/releases/runner/latest``   -> what the download pages show.
  Always 200; when nothing can be offered, ``available`` is false and
  ``reason`` says why.
- ``GET /api/v1/releases/runner/download`` -> 302 to the verified installer.
- ``GET /api/v1/releases/runner/updater/latest.json`` -> the manifest installed
  runners read (Tauri updater format).

The last two answer 503 with a JSON reason when there is nothing verified to
hand out. They never fall back to GitHub's release list. A browser that follows a
download link is sent back to the download page with the reason instead, because
it would show a person the JSON.
"""

from datetime import datetime
from typing import Any, Final, Literal

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel

from app.services.runner_releases import (
    Reason,
    ReleaseState,
    VerifiedRelease,
    installer_link,
    load_state,
)

router = APIRouter()

#: The one installer the updater key signs, and so the only one offered.
_PLATFORM: Final = "windows"
#: Our own redirect, which leads to the verified file. GitHub's public URL leads
#: to whatever file has that name now.
_DOWNLOAD_PATH: Final = (
    "/api/v1/releases/runner/download?platform=windows&kind=exe&arch=x64"
)
#: The pages with a download button. A closed list, so that nobody can make this
#: route redirect to an address of their choosing.
_PAGES: Final[dict[str, str]] = {
    "public": "/runner/download",
    "app": "/download",
}


class RunnerReleaseAsset(BaseModel):
    name: str
    #: A path on this API that redirects to the installer.
    url: str
    size: int
    content_type: str | None
    platform: Literal["windows", "macos", "linux"]
    kind: Literal["msi", "exe", "dmg", "appimage", "deb"]
    arch: Literal["x64", "arm64", "unknown"]
    sha256: str
    #: The updater signature file on GitHub (base64 of a minisign signature).
    signature_url: str


class PreviousRunnerRelease(BaseModel):
    version: str
    published_at: str | None
    asset_name: str
    sha256: str
    notes_url: str


class LatestRunnerRelease(BaseModel):
    version: str | None = None
    tag: str | None = None
    name: str | None = None
    published_at: str | None = None
    #: This release's own notes page; null when nothing is available.
    html_url: str | None = None
    prerelease: bool = False
    assets: list[RunnerReleaseAsset] = []
    available: bool
    #: Why nothing is available; null when something is.
    reason: Reason | None = None
    #: The installer's signature, and the version it signs, were checked.
    verified: bool
    sha256: str | None = None
    #: Whether the installer has a valid Authenticode signature. Null: unknown.
    authenticode: bool | None = None
    #: When GitHub's releases were last looked up and checked.
    checked_at: datetime | None = None
    #: The platforms that have a verified installer.
    platforms: list[Literal["windows", "macos", "linux"]] = []
    #: Earlier releases that also verified, newest first.
    previous: list[PreviousRunnerRelease] = []


class RunnerReleaseUnavailable(BaseModel):
    available: Literal[False] = False
    reason: Reason
    message: str
    checked_at: datetime | None = None


class UpdaterPlatform(BaseModel):
    signature: str
    url: str


class UpdaterManifest(BaseModel):
    version: str
    notes: str
    pub_date: str | None = None
    platforms: dict[str, UpdaterPlatform]


_MESSAGES: Final[dict[Reason, str]] = {
    "verification_pending": "The current release has not finished being checked yet.",
    "github_unreachable": "GitHub, which hosts the releases, could not be reached.",
    "no_verified_release": "No published release has a signature that passes every check.",
    "verified_release_withdrawn": "The newest verified release was withdrawn.",
    "no_version_bound_release": "No verified release has a signed version field yet.",
    "high_water_unavailable": "The record of the newest verified release could not be used.",
    "verification_store_unavailable": "The stored check results could not be read.",
    "no_trusted_key": "This server has no usable signing key to check against.",
    "asset_changed": "The installer changed after it was checked.",
    "asset_recheck_failed": "GitHub could not confirm the installer is unchanged.",
}

_UNAVAILABLE: Final[dict[int | str, dict[str, Any]]] = {
    503: {
        "model": RunnerReleaseUnavailable,
        "description": "Nothing verified can be handed out; `reason` says why.",
    }
}


def _unavailable(reason: Reason, checked_at: datetime | None) -> JSONResponse:
    body = RunnerReleaseUnavailable(
        reason=reason, message=_MESSAGES[reason], checked_at=checked_at
    )
    return JSONResponse(
        body.model_dump(mode="json"),
        status_code=503,
        headers={"Cache-Control": "no-store"},
    )


def _refuse_download(
    request: Request, page: str, reason: Reason, checked_at: datetime | None
) -> RedirectResponse | JSONResponse:
    """Why there is no installer: on the download page for a browser, else JSON."""
    if not _is_browser(request):
        return _unavailable(reason, checked_at)
    # A relative address, which the browser resolves against the website it is on.
    return RedirectResponse(
        f"{_PAGES[page]}?refused={reason}",
        status_code=302,
        headers={"Cache-Control": "no-store"},
    )


def _is_browser(request: Request) -> bool:
    """Whether a person will look at the answer: only page loads ask for HTML."""
    return "text/html" in request.headers.get("accept", "")


def _previous(release: VerifiedRelease) -> PreviousRunnerRelease:
    return PreviousRunnerRelease(
        version=release.version,
        published_at=release.published_at,
        asset_name=release.asset_name,
        sha256=release.sha256,
        notes_url=release.html_url,
    )


def _latest_payload(state: ReleaseState) -> LatestRunnerRelease:
    previous = [_previous(release) for release in state.previous]
    release = state.current
    if release is None:
        return LatestRunnerRelease(
            available=False,
            verified=False,
            reason=state.reason or "verification_pending",
            checked_at=state.checked_at,
            previous=previous,
        )
    return LatestRunnerRelease(
        version=release.version,
        tag=release.tag,
        name=release.name,
        published_at=release.published_at,
        html_url=release.html_url,
        assets=[
            RunnerReleaseAsset(
                name=release.asset_name,
                url=_DOWNLOAD_PATH,
                size=release.size,
                content_type=release.content_type,
                platform=_PLATFORM,
                kind="exe",
                arch="x64",
                sha256=release.sha256,
                signature_url=release.signature_url,
            )
        ],
        available=True,
        verified=True,
        sha256=release.sha256,
        checked_at=state.checked_at,
        platforms=[_PLATFORM],
        previous=previous,
    )


async def _fetch_latest_release() -> LatestRunnerRelease:
    """The verified release as the download pages read it."""
    return _latest_payload(await load_state())


@router.get("/runner/latest", response_model=LatestRunnerRelease)
async def get_latest_runner_release() -> LatestRunnerRelease:
    """The newest verified release and its installer.

    Public, no auth. Always 200: a public page must not turn an upstream outage
    into a server error, so an unavailable release is stated in the body.
    """
    return await _fetch_latest_release()


@router.get(
    "/runner/download",
    status_code=302,
    response_class=RedirectResponse,
    response_model=None,
    responses=_UNAVAILABLE,
)
async def download_latest_runner(
    request: Request,
    platform: str = Query(..., pattern="^(windows|macos|linux)$"),
    kind: str | None = Query(None, pattern="^(msi|exe|dmg|appimage|deb)$"),
    arch: str | None = Query(None, pattern="^(x64|arm64)$"),
    page: str = Query("public", pattern="^(public|app)$"),
) -> RedirectResponse | JSONResponse:
    """302-redirect to the verified installer.

    Public, no auth. Used as the ``href`` of download buttons, so the URL is
    permanent and version-free. ``kind`` and ``arch`` are preferences: the one
    verified Windows installer is handed out whatever they say. ``page`` names the
    page the button is on, where a browser returns when the download is refused.
    """
    state = await load_state()
    release = state.current
    if release is None:
        return _refuse_download(
            request, page, state.reason or "verification_pending", state.checked_at
        )
    if platform != _PLATFORM:
        raise HTTPException(
            status_code=404,
            detail=(
                f"No installer available for platform={platform} "
                f"in release {release.tag}."
            ),
        )
    link = await installer_link(release)
    if link.url is None:
        return _refuse_download(
            request, page, link.problem or "asset_recheck_failed", state.checked_at
        )
    # 302 (not 301) so the redirect target follows future releases.
    return RedirectResponse(
        link.url, status_code=302, headers={"Cache-Control": "no-store"}
    )


@router.get(
    "/runner/updater/latest.json",
    response_model=UpdaterManifest,
    response_model_exclude_none=True,
    responses=_UNAVAILABLE,
)
async def get_runner_updater_manifest() -> UpdaterManifest | JSONResponse:
    """The Tauri updater manifest for the newest version-bound release.

    Public, no auth. Only a release whose signature carries ``version:`` is
    announced: runners that require a signed version refuse any other. 503 rather than 204 when
    there is none, because 204 tells the updater "you are up to date" while a
    503 sends it to its next endpoint.
    """
    state = await load_state()
    release = state.updater
    if release is None:
        return _unavailable(
            state.updater_reason or "verification_pending", state.checked_at
        )
    return UpdaterManifest(
        version=release.version,
        notes=f"See {release.html_url} for release notes.",
        pub_date=release.published_at,
        platforms={
            "windows-x86_64": UpdaterPlatform(
                signature=release.signature, url=release.asset_url
            )
        },
    )
