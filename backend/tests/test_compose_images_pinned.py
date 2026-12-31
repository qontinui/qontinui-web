"""Every compose image and every CI service image is pinned by digest.

A tag is whatever the registry serves at pull time: `redis:7-alpine` moved from
a BSD release to a source-available one (7.4, RSALv2/SSPLv1) without a line of
this repository changing. So each image is `<name>:<tag>@sha256:<digest>`, with
`# released: <date> pinned: <date>` beside it showing that the release had aged
at least 14 days when it was pinned, and the Redis-protocol service is Valkey
(BSD-3). Plan 2026-12-07-small-defects-found-by-the-in-house-services-triage,
Phase 19.

To move a pin, read `digest` and `tag_last_pushed` from
https://hub.docker.com/v2/repositories/<name>/tags/<tag> (`library/<name>` for
an official image); `released` is `tag_last_pushed`, `pinned` is today.
"""

from __future__ import annotations

import re
import shlex
import subprocess
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
WORKFLOW_DIR = ".github/workflows"
BACKEND_CI = f"{WORKFLOW_DIR}/backend-ci.yml"
COMPOSE_GLOBS = ("docker-compose*.yml", "backend/docker-compose*.yml")
# The backend composes are covered by the filter's `backend/**`.
ROOT_COMPOSE_FILTER = "docker-compose*.yml"
COOLDOWN = timedelta(days=14)

# Written by Redis 7. Valkey 9 exits at startup on the RDB or AOF Redis 7.4
# wrote ("Can't handle RDB format version 12"), so no Valkey service mounts one.
REDIS_7_VOLUMES = frozenset({"redis_data", "redis_staging_data"})

PINNED_IMAGE = re.compile(r"[a-z0-9][a-z0-9._/-]*:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}")
AGE_COMMENT = re.compile(
    r"\s# released: (\d{4}-\d{2}-\d{2}) pinned: (\d{4}-\d{2}-\d{2})\s*$"
)
# The two server images; group 1 is set for the bundle.
VALKEY_IMAGE = re.compile(r"(?:[\w.:-]+/)*valkey/valkey(-bundle)?(?=[:@]|$)")
REDIS_IMAGE = re.compile(r"(?:[a-z0-9.-]+/)*redis[:@]")


@dataclass(frozen=True)
class ImageLine:
    """One `services.<name>.image`, with the raw line it is written on."""

    where: str
    image: str
    raw: str


def _tracked(*globs: str) -> list[str]:
    out = subprocess.run(
        ["git", "ls-files", "--", *globs],
        cwd=REPO_ROOT,
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    # A file deleted in the working tree is still listed until it is staged.
    return [path for path in out.splitlines() if (REPO_ROOT / path).is_file()]


def _read(path: str) -> str:
    return (REPO_ROOT / path).read_text(encoding="utf-8")


def _load_raw(text: str) -> dict[str, Any]:
    return yaml.load(text, Loader=yaml.BaseLoader)


def _children(node: yaml.Node | None) -> Iterator[tuple[str, yaml.Node]]:
    if isinstance(node, yaml.MappingNode):
        for key, value in node.value:
            yield str(key.value), value


def _child(node: yaml.Node | None, name: str) -> yaml.Node | None:
    return next((value for key, value in _children(node) if key == name), None)


def _service_images(
    services: yaml.Node | None, path: str, text: str
) -> list[ImageLine]:
    lines = text.splitlines()
    found = []
    for _, service in _children(services):
        image = _child(service, "image")
        if image is not None:
            row = image.start_mark.line
            found.append(ImageLine(f"{path}:{row + 1}", str(image.value), lines[row]))
    return found


def compose_images(path: str, text: str) -> list[ImageLine]:
    root = yaml.compose(text, Loader=yaml.SafeLoader)
    return _service_images(_child(root, "services"), path, text)


def workflow_images(path: str, text: str) -> list[ImageLine]:
    root = yaml.compose(text, Loader=yaml.SafeLoader)
    return [
        image
        for _, job in _children(_child(root, "jobs"))
        for image in _service_images(_child(job, "services"), path, text)
    ]


def pin_problem(line: ImageLine, today: date) -> str | None:
    """Why this image line is not an aged digest pin, or None when it is."""
    if REDIS_IMAGE.match(line.image):
        return "is a Redis image; use valkey/valkey"
    if not PINNED_IMAGE.fullmatch(line.image):
        return "is not <name>:<tag>@sha256:<64 hex>"
    age = AGE_COMMENT.search(line.raw)
    if age is None:
        return "has no `# released: <date> pinned: <date>` comment"
    released, pinned = (date.fromisoformat(value) for value in age.groups())
    if pinned > today:
        return f"is pinned in the future ({pinned})"
    if pinned - released < COOLDOWN:
        return f"was pinned {(pinned - released).days} days after release, under 14"
    return None


def redis_7_mounts(doc: dict[str, Any]) -> list[str]:
    """`<service>: <volume>` for each Valkey service on a volume Redis 7 wrote."""
    return [
        f"{name}: {source}"
        for name, service in doc["services"].items()
        if VALKEY_IMAGE.match(str(service.get("image", "")))
        for volume in service.get("volumes") or []
        for source in [
            volume.get("source") if isinstance(volume, dict) else volume.split(":")[0]
        ]
        if source in REDIS_7_VOLUMES
    ]


def services_without_an_image(doc: dict[str, Any]) -> list[str]:
    """Services `compose_images` cannot see: no `image` or `build` written on them.

    `yaml.compose` does not apply a `<<` merge key, so an image that arrives
    through one is invisible to the line check. BaseLoader keeps `<<` as a plain
    key, so such a service lands here instead of passing unread.
    """
    return [
        name
        for name, service in doc["services"].items()
        if not {"image", "build"} & set(service)
    ]


def valkey_as_root(doc: dict[str, Any]) -> list[str]:
    """Valkey services that would run the server as root.

    The image's entrypoint drops to the `valkey` user when the command's first
    word is `valkey-server`; the `redis-server` alias in the image works, as
    root. A flag or a `.conf` file first is safe in `valkey/valkey` alone:
    `valkey/valkey-bundle` runs those as root. A service's own `entrypoint:`,
    an empty one included, replaces the script that drops root, so any is
    reported. A non-root `user:` needs no drop.
    """
    found = []
    for name, service in doc["services"].items():
        image = VALKEY_IMAGE.match(str(service.get("image", "")))
        user = str(service.get("user") or "root").split(":")[0]
        if image is None or user not in ("root", "0"):
            continue
        command = service.get("command") or ["valkey-server"]
        first = (shlex.split(command) if isinstance(command, str) else command)[0]
        drops_root = first == "valkey-server" or (
            image[1] is None and (first.startswith("-") or first.endswith(".conf"))
        )
        if service.get("entrypoint") is not None or not drops_root:
            found.append(name)
    return found


def _compose_files() -> list[str]:
    files = _tracked(*COMPOSE_GLOBS)
    assert files, f"no tracked compose file matches {COMPOSE_GLOBS}"
    return files


def _workflows_with_services() -> dict[str, list[ImageLine]]:
    images = {
        path: workflow_images(path, _read(path))
        for path in _tracked(f"{WORKFLOW_DIR}/*.yml", f"{WORKFLOW_DIR}/*.yaml")
    }
    found = {path: lines for path, lines in images.items() if lines}
    assert found, f"no workflow under {WORKFLOW_DIR} declares a service image"
    return found


def _problems(lines: list[ImageLine]) -> list[str]:
    today = datetime.now(UTC).date()
    return [
        f"{line.where}: {line.image} {problem}"
        for line in lines
        if (problem := pin_problem(line, today))
    ]


# --- the repository ----------------------------------------------------------


def test_every_compose_image_is_an_aged_digest_pin():
    lines = [
        line for path in _compose_files() for line in compose_images(path, _read(path))
    ]
    assert lines, "the tracked compose files declare no image"
    assert _problems(lines) == []


def test_every_workflow_service_image_is_an_aged_digest_pin():
    lines = [line for found in _workflows_with_services().values() for line in found]
    assert _problems(lines) == []


def test_no_valkey_service_mounts_a_volume_redis_7_wrote():
    mounts = [
        f"{path}: {mount}"
        for path in _compose_files()
        for mount in redis_7_mounts(yaml.safe_load(_read(path)))
    ]
    assert mounts == []


def test_no_valkey_service_runs_as_root():
    found = [
        f"{path}: {name}"
        for path in _compose_files()
        for name in valkey_as_root(yaml.safe_load(_read(path)))
    ]
    assert found == []


def test_every_compose_service_writes_its_own_image_or_build():
    found = [
        f"{path}: {name}"
        for path in _compose_files()
        for name in services_without_an_image(_load_raw(_read(path)))
    ]
    assert found == []


def test_backend_ci_runs_on_every_file_this_module_reads():
    # `on` is a YAML 1.1 boolean, so safe_load keys it as True.
    triggers = yaml.safe_load(_read(BACKEND_CI))[True]
    needed = {ROOT_COMPOSE_FILTER, "backend/**", *_workflows_with_services()}
    missing = {
        event: sorted(needed - set(triggers[event]["paths"]))
        for event in ("pull_request", "push")
    }
    assert missing == {"pull_request": [], "push": []}


# --- the checks can fail -----------------------------------------------------

DIGEST = "sha256:" + "a" * 64
AGED = "# released: 2026-01-01 pinned: 2026-01-15"
TODAY = date(2026, 2, 1)


@pytest.mark.parametrize(
    ("value", "problem"),
    [
        (f"valkey/valkey:9-alpine@{DIGEST} {AGED}", None),
        (f"redis:7-alpine {AGED}", "Redis image"),
        (f"redis:7-alpine@{DIGEST} {AGED}", "Redis image"),
        (f"docker.io/library/redis:7@{DIGEST} {AGED}", "Redis image"),
        (f"postgres:16-alpine {AGED}", "is not <name>"),
        (f"postgres@{DIGEST} {AGED}", "is not <name>"),
        (f"postgres:16@{DIGEST[:-1]} {AGED}", "is not <name>"),
        (f"postgres:16@{DIGEST}", "has no"),
        (
            f"postgres:16@{DIGEST} # released: 2026-01-01 pinned: 2026-01-14",
            "13 days after release",
        ),
        (f"postgres:16@{DIGEST} # released: 2026-01-01 pinned: 2026-02-02", "future"),
    ],
)
def test_pin_problem(value: str, problem: str | None):
    text = f"services:\n  one:\n    image: {value}\n"
    [line] = compose_images("compose.yml", text)
    found = pin_problem(line, TODAY)
    assert found is None if problem is None else problem in (found or "")


def test_workflow_images_reads_every_job_and_only_services():
    text = (
        "jobs:\n"
        "  one:\n    services:\n      db:\n        image: postgres:16\n"
        "  two:\n    container:\n      image: node:22\n"
        "  three:\n    services:\n      cache:\n        image: redis:7\n"
    )
    assert [(line.where, line.image) for line in workflow_images("w.yml", text)] == [
        ("w.yml:5", "postgres:16"),
        ("w.yml:12", "redis:7"),
    ]


def test_redis_7_mounts_reads_both_volume_spellings():
    services = {
        "short": {"image": "valkey/valkey:9", "volumes": ["redis_data:/data"]},
        "long": {
            "image": "valkey/valkey:9",
            "volumes": [{"type": "volume", "source": "redis_staging_data"}],
        },
        "registry": {
            "image": "docker.io/valkey/valkey:9",
            "volumes": ["redis_data:/data"],
        },
        "new": {"image": "valkey/valkey:9", "volumes": ["valkey_data:/data"]},
        "reverted": {"image": "redis:7-alpine", "volumes": ["redis_data:/data"]},
    }
    assert redis_7_mounts({"services": services}) == [
        "short: redis_data",
        "long: redis_staging_data",
        "registry: redis_data",
    ]


@pytest.mark.parametrize(
    ("service", "as_root"),
    [
        ({"command": "redis-server --save ''"}, True),
        ({"command": ["redis-server"]}, True),
        ({"command": "redis-server", "user": "0:0"}, True),
        ({"command": "redis-server", "user": "valkey"}, False),
        ({"entrypoint": "redis-server"}, True),
        ({"entrypoint": [], "command": "valkey-server"}, True),
        ({"entrypoint": None}, False),
        ({"image": "docker.io/valkey/valkey:9", "command": "redis-server"}, True),
        ({"image": "ghcr.io/a/valkey/valkey:9", "command": "redis-server"}, True),
        ({"image": "valkey/valkey-bundle:9", "command": "--save ''"}, True),
        ({"image": "valkey/valkey-bundle:9"}, False),
        ({"image": "valkey/valkey-admin:1", "command": "serve"}, False),
        ({"command": "valkey-server --save ''"}, False),
        ({"command": "--appendonly yes"}, False),
        ({"command": ["/etc/valkey.conf"]}, False),
        ({}, False),
        ({"image": "redis:7", "command": "redis-server"}, False),
    ],
)
def test_valkey_as_root(service: dict[str, Any], as_root: bool):
    services = {"one": {"image": "valkey/valkey:9", **service}}
    assert valkey_as_root({"services": services}) == (["one"] if as_root else [])


def test_an_image_from_a_merge_key_is_reported():
    text = (
        "x-cache: &cache\n  image: redis:7\n"
        "services:\n  merged:\n    <<: *cache\n  built:\n    build: .\n"
    )
    assert compose_images("compose.yml", text) == []
    assert services_without_an_image(_load_raw(text)) == ["merged"]
