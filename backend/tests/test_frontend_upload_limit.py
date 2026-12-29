"""The production frontend's own proxy limits against what lies on either side.

Browser uploads go through the Next.js server, which cuts a request body at
``experimental.middlewareClientMaxBodySize`` with only a warning in its own log.
So a cap here that is larger than that limit promises an upload that arrives
broken. It also gives up on an upstream that stays silent for
``experimental.proxyTimeout``. This suite reads source text: neither side is imported.
"""

from __future__ import annotations

import re
from math import prod
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIB = 1024 * 1024
#: Cloudflare refuses a larger request (413) on its Free and Pro plans, before it
#: reaches the frontend. https://developers.cloudflare.com/workers/platform/limits/
CLOUDFLARE_LIMIT = 100 * MIB

#: Caps the frontend's limit deliberately does not cover: it buffers every body
#: in memory, and Cloudflare refuses these sizes anyway.
NOT_COVERED = {
    "app/api/v1/endpoints/design_refs.py:MAX_BLOB_BYTES": "4 GiB per blob",
    "app/api/v1/endpoints/videos.py:MAX_VIDEO_FILE_SIZE": "500 MiB per video",
    "app/overview/files.py:MAX_PROJECT_BYTES": "a project's quota, not a request",
}

CAP = re.compile(
    r"^\s*(\w*MAX\w*(?:SIZE|BYTES)\w*)\b[^=\n]*= *(\d[\d_]*(?: *\* *\d[\d_]*)*)",
    re.MULTILINE,
)


def _product(text: str) -> int:
    return prod(int(factor) for factor in text.split("*"))


def _frontend_limit() -> int:
    config = (ROOT / "frontend/next.config.mjs").read_text(encoding="utf-8")
    found = re.findall(
        r"^\s*middlewareClientMaxBodySize: ([\d *]+),", config, re.MULTILINE
    )
    assert len(found) == 1, "next.config.mjs must set middlewareClientMaxBodySize once"
    return _product(found[0])


def _backend_caps() -> dict[str, int]:
    backend = ROOT / "backend"
    return {
        f"{file.relative_to(backend).as_posix()}:{name}": _product(value)
        for file in (backend / "app").rglob("*.py")
        for name, value in CAP.findall(file.read_text(encoding="utf-8"))
    }


def test_the_scan_sees_the_known_caps():
    caps = _backend_caps()
    assert caps["app/api/v1/endpoints/files_sharing.py:MAX_FILE_SIZE"] == 50 * MIB
    assert caps["app/overview/files.py:MAX_FILE_BYTES"] == 25 * MIB
    assert set(NOT_COVERED) <= set(caps), "an exception names a cap that is gone"


def test_no_upload_the_backend_accepts_is_cut_by_the_frontend():
    limit = _frontend_limit()
    cut = {
        name: cap
        for name, cap in _backend_caps().items()
        if cap >= limit and name not in NOT_COVERED
    }
    assert not cut, (
        f"not below the frontend's {limit}-byte limit: {cut}. Cloudflare refuses "
        "requests over 100 MB, so a larger upload needs a route around both."
    )


def test_the_limit_is_just_above_what_cloudflare_lets_through():
    # Routes with no cap of their own count on this, and more would only let one
    # request take more of the container's memory.
    assert CLOUDFLARE_LIMIT < _frontend_limit() <= CLOUDFLARE_LIMIT + 8 * MIB


def test_the_proxy_waits_longer_than_cloudflare():
    config = (ROOT / "frontend/next.config.mjs").read_text(encoding="utf-8")
    found = re.findall(r"^\s*proxyTimeout: ([\d_]+),", config, re.MULTILINE)
    assert len(found) == 1, "next.config.mjs must set proxyTimeout once"
    # Cloudflare's Proxy Read Timeout: 120 s, or 125 on some of its pages.
    assert int(found[0]) > 125_000


def test_a_change_to_either_side_runs_this_suite():
    workflow = (ROOT / ".github/workflows/backend-ci.yml").read_text(encoding="utf-8")
    assert workflow.count("- 'frontend/next.config.mjs'") == 2
