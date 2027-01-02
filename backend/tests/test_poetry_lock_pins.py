"""``scripts/ci/poetry_lock_pins.py`` states every package of a lock, or refuses.

The pip audit gate judges only what this prints, so a package it dropped
silently would be a package nobody audits.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "ci" / "poetry_lock_pins.py"


def _package(name: str, version: str = "1.0.0", groups: str = '["main"]') -> str:
    return f'[[package]]\nname = "{name}"\nversion = "{version}"\ngroups = {groups}\n\n'


def _run(lock: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-I", str(SCRIPT)],
        input=lock,
        capture_output=True,
        encoding="utf-8",
        timeout=60,
    )


def test_pins_groups_and_the_directory_source() -> None:
    result = _run(
        _package("Pillow", "13.0.0")
        + _package("virtualenv", "21.3.3", '["dev"]')
        + _package("typing_extensions", "4.16.0", '["main", "dev"]')
        + _package("qontinui-schemas")
        + '[package.source]\ntype = "directory"\nurl = "../../qontinui-schemas"\n'
    )

    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == {
        "pins": [
            "pillow==13.0.0",
            "virtualenv==21.3.3",
            "typing-extensions==4.16.0",
        ],
        "groups": {
            "pillow==13.0.0": ["main"],
            "virtualenv==21.3.3": ["dev"],
            "typing-extensions==4.16.0": ["main", "dev"],
        },
        "skipped": ["qontinui-schemas (directory ../../qontinui-schemas)"],
    }


@pytest.mark.parametrize(
    ("lock", "why"),
    [
        pytest.param("", "lists no [[package]]", id="empty"),
        pytest.param("not toml", "TOMLDecodeError", id="not-toml"),
        pytest.param(
            '[[package]]\nname = "a"\nversion = "1"\n',
            "no groups for a",
            id="no-groups",
        ),
        pytest.param(
            _package("a.b") + _package("A-B"),
            "holds a-b==1.0.0 twice",
            id="same-pin-twice",
        ),
        pytest.param(
            _package("a") + '[package.source]\ntype = "git"\nurl = "https://x"\n',
            "a comes from a git source",
            id="git-source",
        ),
    ],
)
def test_a_lock_it_cannot_state_is_refused_with_nothing_printed(
    lock: str, why: str
) -> None:
    result = _run(lock)

    assert result.returncode == 1
    assert why in result.stderr
    assert result.stdout == ""


def test_two_versions_of_a_package_are_two_pins_with_their_own_groups() -> None:
    result = _run(_package("a", "1.0.0", '["dev"]') + _package("a", "2.0.0"))

    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == {
        "pins": ["a==1.0.0", "a==2.0.0"],
        "groups": {"a==1.0.0": ["dev"], "a==2.0.0": ["main"]},
        "skipped": [],
    }


def test_every_package_of_the_backend_lock_is_pinned_or_skipped() -> None:
    lock = (SCRIPT.parents[2] / "backend" / "poetry.lock").read_text(encoding="utf-8")

    result = json.loads(_run(lock).stdout)

    assert len(result["pins"]) + len(result["skipped"]) == lock.count("[[package]]\n")
    assert [s.split(" ")[0] for s in result["skipped"]] == ["qontinui-schemas"]
