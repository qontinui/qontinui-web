#!/usr/bin/env python3
"""Print a poetry.lock as the `name==version` list pip-audit reads.

    python scripts/ci/poetry_lock_pins.py < backend/poetry.lock

pip-audit has no reader for poetry.lock, so scripts/ci/pip-audit-gate.mjs reads
each lock through this. It prints one JSON object:

    {"pins":    ["certifi==2026.11.20", ...],
     "groups":  {"certifi==2026.11.20": ["main"], ...},
     "skipped": ["qontinui-schemas (directory ../../qontinui-schemas)", ...]}

Names are PEP 503-normalized, so `Pillow` and `pillow` are one package. Every
package of the lock is in `pins` or in `skipped`: a package taken from a
directory is this organisation's own code, which no advisory database lists. A
package from any other source than an index (git, url, file) has a version no
index vouches for, so it is refused rather than audited under a guess.

`groups` is the lock's own per-package list (poetry 2.x writes it), by pin: a
lock may hold a package at several versions, each behind its own markers. A
package without groups is refused: whether production installs it would be
unknown.

Standard library only. Exit 0, or non-zero with the reason on stderr and
nothing on stdout.
"""

from __future__ import annotations

import json
import re
import sys
import tomllib
from typing import Any


def normalized(name: str) -> str:
    """The PEP 503 form of a package name."""
    return re.sub(r"[-_.]+", "-", name).lower()


def lock_pins(text: str) -> dict[str, Any]:
    """The pins, groups and skipped packages of a poetry.lock's text.

    Raises ValueError when the text is not such a lock, or holds a package this
    cannot state as one pin.
    """
    packages = tomllib.loads(text).get("package")
    if not isinstance(packages, list) or not packages:
        raise ValueError("the lock lists no [[package]]")
    pins: list[str] = []
    groups: dict[str, list[str]] = {}
    skipped: list[str] = []
    for package in packages:
        name = normalized(package["name"])
        source = package.get("source", {})
        kind = source.get("type", "legacy")
        if kind == "directory":
            skipped.append(f"{name} (directory {source.get('url', '?')})")
            continue
        if kind != "legacy":  # `legacy` is poetry's word for a named index
            raise ValueError(f"{name} comes from a {kind} source, not an index")
        if not package.get("groups"):
            raise ValueError(f"the lock gives no groups for {name}")
        pin = f"{name}=={package['version']}"
        if pin in groups:
            raise ValueError(f"the lock holds {pin} twice")
        groups[pin] = list(package["groups"])
        pins.append(pin)
    return {"pins": pins, "groups": groups, "skipped": skipped}


def main() -> int:
    try:
        result = lock_pins(sys.stdin.buffer.read().decode("utf-8"))
    except (ValueError, KeyError) as e:  # TOMLDecodeError is a ValueError
        print(f"poetry_lock_pins: {type(e).__name__}: {e}", file=sys.stderr)
        return 1
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
