"""The backend's upload caps against what the way in lets through.

Browser uploads pass Cloudflare, which refuses a request over 100 MB, so a
larger cap here promises an upload that cannot arrive. The frontend's own server
passes just over that much (``frontend/src/app/proxy-limits.config.test.ts``).
This suite reads source text; nothing is imported.
"""

from __future__ import annotations

import re
from math import prod
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
MIB = 1024 * 1024
#: Cloudflare refuses a larger request (413) on its Free and Pro plans.
#: https://developers.cloudflare.com/workers/platform/limits/
CLOUDFLARE_LIMIT = 100 * MIB

#: Caps above it: these uploads cannot be used at full size through Cloudflare.
NOT_COVERED = {
    "app/api/v1/endpoints/design_refs.py:MAX_BLOB_BYTES": "4 GiB per blob",
    "app/api/v1/endpoints/videos.py:MAX_VIDEO_FILE_SIZE": "500 MiB per video",
    "app/overview/files.py:MAX_PROJECT_BYTES": "a project's quota, not a request",
}

#: Routes that take a file and check no size: Cloudflare's limit is their only one.
NO_CAP = {
    "annotations.py",
    "capture.py",
    "execution.py",
    "recordings.py",
    "training_datasets.py",
}

CAP = re.compile(
    r"^\s*(\w*MAX\w*(?:SIZE|BYTES)\w*)\b[^=\n]*= *(\d[\d_]*(?: *\* *\d[\d_]*)*)",
    re.MULTILINE,
)
#: A size check of the route's own, or the service that makes one for it.
CHECK = re.compile(r"MAX_\w*(?:SIZE|BYTES)|validate_file_size|avatar_service")


def _backend_caps() -> dict[str, int]:
    return {
        f"{file.relative_to(BACKEND).as_posix()}:{name}": prod(
            int(factor) for factor in value.split("*")
        )
        for file in (BACKEND / "app").rglob("*.py")
        for name, value in CAP.findall(file.read_text(encoding="utf-8"))
    }


def test_the_scan_sees_the_known_caps():
    caps = _backend_caps()
    assert caps["app/api/v1/endpoints/files_sharing.py:MAX_FILE_SIZE"] == 50 * MIB
    assert caps["app/overview/files.py:MAX_FILE_BYTES"] == 25 * MIB
    assert set(NOT_COVERED) <= set(caps), "an exception names a cap that is gone"


def test_no_cap_is_larger_than_what_can_arrive():
    too_large = {
        name: cap
        for name, cap in _backend_caps().items()
        if cap > CLOUDFLARE_LIMIT and name not in NOT_COVERED
    }
    assert not too_large, (
        f"above the 100 MB Cloudflare lets through: {too_large}. "
        "A larger upload needs a route around it."
    )


def test_the_routes_without_a_cap_are_the_listed_ones():
    without = set()
    for file in (BACKEND / "app/api/v1/endpoints").rglob("*.py"):
        text = file.read_text(encoding="utf-8")
        if re.search(r"\bUploadFile\b", text) and not CHECK.search(text):
            without.add(file.name)
    assert without == NO_CAP
