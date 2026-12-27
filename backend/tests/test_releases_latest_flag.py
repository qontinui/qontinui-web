"""GitHub's ``latest`` flag alone never gets a runner release offered.

Kept apart from ``test_releases_resolver.py``, whose imports are the resolver
itself: this file needs only the route and the network, so it still runs, and
fails on its assertion, against an endpoint that believes GitHub.

It does NOT cover verification: Redis is off here, so nothing would be offered
even if this release were signed. That a properly signed release is served, and
one signed by another key or for another version is not, is tested in
``test_releases_resolver.py``.
"""

from __future__ import annotations

from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1.endpoints import releases as endpoint
from app.core.config import settings

_NAME = "Qontinui.Runner_9.9.9_x64-setup.exe"
_UNSIGNED_LATEST: dict[str, Any] = {
    "id": 1,
    "tag_name": "v9.9.9",
    "name": "v9.9.9",
    "draft": False,
    "prerelease": False,
    "published_at": "2026-12-01T00:00:00Z",
    "html_url": "https://github.com/qontinui/qontinui-runner/releases/tag/v9.9.9",
    "assets": [
        {
            "id": 2,
            "name": _NAME,
            "size": 3,
            "state": "uploaded",
            "content_type": "application/octet-stream",
            "updated_at": "2026-12-01T00:00:00Z",
            "browser_download_url": (
                "https://github.com/qontinui/qontinui-runner/releases/download/"
                f"v9.9.9/{_NAME}"
            ),
        }
    ],
}


def test_a_release_marked_latest_but_unsigned_is_not_offered(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def github(request: httpx.Request) -> httpx.Response:
        one = request.url.path.endswith("/latest")
        return httpx.Response(200, json=_UNSIGNED_LATEST if one else [_UNSIGNED_LATEST])

    real = httpx.AsyncClient
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **kw: real(**kw, transport=httpx.MockTransport(github)),
    )
    monkeypatch.setattr(settings, "REDIS_ENABLED", False)
    app = FastAPI()
    app.include_router(endpoint.router, prefix="/releases")

    body = TestClient(app).get("/releases/runner/latest").json()

    assert body["available"] is False
    assert body["assets"] == []
