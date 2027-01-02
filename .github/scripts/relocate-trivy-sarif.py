#!/usr/bin/env python3
"""Point Trivy's SARIF results at the real file and the real line.

Trivy scans `backend/`, so it writes paths relative to it: a finding in
`backend/poetry.lock` arrives at code scanning as `poetry.lock`, a repo-root
path where this repo has no file. It also gives every poetry.lock finding line 1.
Code scanning calls an alert new on a pull request when the alert's line is in
the diff, so changing the root lock's header line made 87 old alerts read as new
(#2661).

This rewrites, in place:
  * each path, to be relative to the repo root;
  * each poetry.lock line, to the `name = "<package>"` line of the package the
    finding is about. That line changes only when the package is added or
    removed, not when a version is bumped or the header is regenerated.

Findings are never added or dropped. One whose lock line cannot be found keeps
its line and is counted in a warning.

Usage: relocate-trivy-sarif.py <sarif> <scanned dir, relative to the repo root>
Run from the repo root.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

MESSAGE = re.compile(
    r"^Package: (?P<name>\S+)\nInstalled Version: (?P<version>\S+)$", re.M
)
LOCK_PACKAGE = re.compile(r'^name = "(?P<name>[^"]+)"$')
LOCK_VERSION = re.compile(r'^version = "(?P<version>[^"]+)"$')


def canonical(name: str) -> str:
    """A package name in its PEP 503 form."""
    return re.sub(r"[-_.]+", "-", name).lower()


def lock_lines(text: str) -> dict[tuple[str, str], int]:
    """Map (canonical name, version) to the 1-based line of the `name =` key."""
    found: dict[tuple[str, str], int] = {}
    in_header = False
    name: tuple[str, int] | None = None
    for number, line in enumerate(text.splitlines(), start=1):
        if line.startswith("["):
            in_header = line == "[[package]]"
            name = None
        elif in_header and (match := LOCK_PACKAGE.match(line)):
            name = (canonical(match["name"]), number)
        elif in_header and name and (match := LOCK_VERSION.match(line)):
            found.setdefault((name[0], match["version"]), name[1])
    return found


def relocate(sarif: dict, root: Path, scanned: str) -> tuple[int, int]:
    """Rewrite `sarif` in place; return (locations moved, lock lines not found)."""
    moved = missed = 0
    locks: dict[str, dict[tuple[str, str], int]] = {}
    for run in sarif.get("runs", []):
        for result in run.get("results") or []:
            for location in result.get("locations") or []:
                physical = location["physicalLocation"]
                artifact = physical["artifactLocation"]
                path = f"{scanned}/{artifact['uri']}"
                if not (root / path).is_file():
                    continue
                artifact["uri"] = path
                # Its base is the scanned directory, which the path now includes.
                artifact.pop("uriBaseId", None)
                moved += 1
                if Path(path).name != "poetry.lock":
                    continue
                if path not in locks:
                    locks[path] = lock_lines((root / path).read_text(encoding="utf-8"))
                match = MESSAGE.search(result["message"]["text"])
                line = match and locks[path].get(
                    (canonical(match["name"]), match["version"])
                )
                if line:
                    physical["region"] = {"startLine": line, "endLine": line}
                else:
                    missed += 1
    return moved, missed


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        print(__doc__, file=sys.stderr)
        return 2
    sarif_path = Path(argv[1])
    sarif = json.loads(sarif_path.read_text(encoding="utf-8"))
    moved, missed = relocate(sarif, Path.cwd(), argv[2].strip("/"))
    sarif_path.write_text(json.dumps(sarif, indent=2), encoding="utf-8")
    print(f"relocate-trivy-sarif: {moved} location(s) made repo-relative")
    if missed:
        print(
            f"::warning title=Trivy alert lines::{missed} poetry.lock finding(s) "
            "name a package this script did not find in the lock; they keep Trivy's line."
        )
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
