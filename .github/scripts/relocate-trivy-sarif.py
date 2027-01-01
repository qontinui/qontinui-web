#!/usr/bin/env python3
"""Point Trivy's SARIF results at the real file and the real line.

Trivy scans `backend/`, so it writes paths relative to it: a finding in
`backend/poetry.lock` arrives at code scanning as `poetry.lock`, which is a
different file at the repo root. It also gives every poetry.lock finding line 1.
Code scanning calls an alert new on a pull request when the alert's line is in
the diff, so changing the root lock's header line made 87 old alerts read as new
(#2661).

The script does two jobs, both in place. First, with `--base`, it leaves out each
finding that a scan of the pull request's base has too: same file, package,
version and advisory. When a lock file changes so much that GitHub serves no
patch for it, code scanning cannot see which lines are in the diff, and it calls
the base's old alerts new. A finding that names no package, such as a secret,
always stays. If the base's report cannot be used, every finding stays and a
warning says why.

Then it rewrites:
  * each path, to be relative to the repo root;
  * each poetry.lock line, to the `name = "<package>"` line of the package the
    finding is about. That line changes only when the package is added or
    removed, not when a version is bumped or the header is regenerated.

No finding is ever added. One whose lock line cannot be found keeps its line and
is counted in a warning.

Usage: relocate-trivy-sarif.py [--base <sarif>] <sarif> <scanned dir, relative to the repo root>
Run from the repo root. An empty `--base` compares nothing.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from itertools import groupby
from pathlib import Path
from typing import NamedTuple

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


class Finding(NamedTuple):
    """What makes two findings the same. `file` is the path as Trivy wrote it."""

    file: str
    package: str
    version: str
    advisory: str


def package_of(result: dict) -> tuple[str, str] | None:
    """The (canonical name, version) a finding is about, None if it names none."""
    match = MESSAGE.search(result["message"]["text"])
    return (canonical(match["name"]), match["version"]) if match else None


def identify(result: dict) -> Finding | None:
    """What a finding says, None if it names no package or not exactly one file."""
    package = package_of(result)
    files = {
        location["physicalLocation"]["artifactLocation"]["uri"]
        for location in result.get("locations") or []
    }
    if package is None or len(files) != 1:
        return None
    return Finding(files.pop(), *package, result["ruleId"])


def base_findings(path: Path) -> set[Finding | None]:
    """What the scan of the base reports. Raises if `path` is no such report."""
    runs = json.loads(path.read_text(encoding="utf-8"))["runs"]
    if not runs:
        raise ValueError("`runs` is empty")
    return {identify(result) for run in runs for result in run["results"]}


def leave_out(sarif: dict, known: set[Finding | None]) -> tuple[int, list[Finding]]:
    """Remove the `known` findings from `sarif`; return (findings read, those removed).

    `rules` stays whole, because the findings that stay point into it by number.
    """
    read = 0
    removed: list[Finding] = []
    for run in sarif.get("runs", []):
        results = run.get("results") or []
        read += len(results)
        kept = []
        for result in results:
            finding = identify(result)
            # One that cannot be identified cannot be compared, so it stays.
            if finding is None or finding not in known:
                kept.append(result)
            else:
                removed.append(finding)
        results[:] = kept
    return read, removed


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
                package = package_of(result)
                line = package and locks[path].get(package)
                if line:
                    physical["region"] = {"startLine": line, "endLine": line}
                else:
                    missed += 1
    return moved, missed


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--base", default="", metavar="SARIF")
    parser.add_argument("sarif", type=Path)
    parser.add_argument("scanned")
    args = parser.parse_args(argv[1:])
    scanned = args.scanned.strip("/")

    known: set[Finding | None] = set()
    if args.base:
        try:
            known = base_findings(Path(args.base))
        except (OSError, ValueError, KeyError, TypeError) as error:
            # It is missing, cut off, or JSON that is no Trivy report.
            print(
                "::warning title=No base scan::the report of the base cannot be used "
                f"({type(error).__name__}: {error}), so every finding stays."
            )

    sarif = json.loads(args.sarif.read_text(encoding="utf-8"))
    # Before the paths move: both reports still have them as Trivy wrote them.
    read, removed = leave_out(sarif, known)
    moved, missed = relocate(sarif, Path.cwd(), scanned)
    args.sarif.write_text(json.dumps(sarif, indent=2), encoding="utf-8")

    for (file, package, version), group in groupby(sorted(removed), lambda f: f[:3]):
        print(
            f"relocate-trivy-sarif: the base already has {package} {version} "
            f"in {scanned}/{file}: {', '.join(f.advisory for f in group)}"
        )
    print(
        f"relocate-trivy-sarif: read {read} finding(s), left out {len(removed)} "
        f"that the base already has, kept {read - len(removed)}"
    )
    print(f"relocate-trivy-sarif: {moved} location(s) made repo-relative")
    if missed:
        print(
            f"::warning title=Trivy alert lines::{missed} poetry.lock finding(s) "
            "name a package this script did not find in the lock; they keep Trivy's line."
        )
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
