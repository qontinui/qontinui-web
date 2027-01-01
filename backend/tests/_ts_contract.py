"""Read a wire contract out of the frontend's TypeScript, for backend tests.

Shared by the guards that compare what the backend sends with the interfaces the
frontend declares. Every reader fails closed: a contract that is missing or
cannot be parsed fails the test instead of passing vacuously.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import pytest

# backend/tests/x.py -> parents[1] == backend, parents[2] == repo root.
_REPO_ROOT = Path(__file__).resolve().parents[2]
_BACKEND_CI = _REPO_ROOT / ".github" / "workflows" / "backend-ci.yml"

# `export interface <Name> {` ... up to the first `}` at column 0. Every
# interface pinned here is flat (no nested object literals), so a
# column-0 close is an exact body delimiter.
_INTERFACE_BODY = r"^export\s+interface\s+{name}\s*\{{\s*$(?P<body>.*?)^\}}\s*$"

# A top-level property line inside an interface body: two-space indent, a
# name, an optional `?`, then `:`. Excludes JSDoc lines (` * ...`), which
# can otherwise contain colons.
_PROPERTY = re.compile(r"^  (?P<name>[A-Za-z_][A-Za-z0-9_]*)(?P<optional>\?)?\s*:")


def _read_contract(path: Path) -> str:
    """Read a TS contract file, failing closed if it is missing/empty."""
    if not path.is_file():
        pytest.fail(
            f"Contract file not found: {path}\n"
            "This guard compares what the backend sends with the frontend "
            "interfaces that consume it. A missing "
            "contract file means the guard cannot run — treated as a failure, "
            "not a pass, so the check can never silently become a no-op. If the "
            "file moved, update the path the calling test reads."
        )
    src = path.read_text(encoding="utf-8")
    if not src.strip():
        pytest.fail(f"Contract file is empty: {path}")
    return src


def _interface_properties(src: str, name: str, path: Path) -> dict[str, bool]:
    """Return ``{property_name: is_optional}`` for one ``export interface``.

    Fails closed when the interface is absent or yields no properties — both
    mean the guard has stopped measuring what it claims to measure.
    """
    match = re.search(
        _INTERFACE_BODY.format(name=re.escape(name)),
        src,
        re.MULTILINE | re.DOTALL,
    )
    if match is None:
        pytest.fail(
            f"`export interface {name}` not found in {path}.\n"
            "It was renamed, removed, or reformatted (this guard expects the "
            "declaration and its closing brace at column 0). Retarget the "
            "guard rather than deleting it — the envelope it protects is still "
            "hand-written."
        )
    props: dict[str, bool] = {}
    for line in match.group("body").splitlines():
        prop = _PROPERTY.match(line)
        if prop is not None:
            props[prop.group("name")] = prop.group("optional") == "?"
    if not props:
        pytest.fail(
            f"Parsed zero properties out of `interface {name}` in {path}. "
            "The guard would vacuously pass, so it fails instead."
        )
    return props


def _string_union(src: str, name: str, path: Path) -> set[str]:
    """The members of ``export type <name> = "a" | "b";``, on one or more lines."""
    match = re.search(
        rf"^export\s+type\s+{re.escape(name)}\s*=(?P<body>[^;]*);", src, re.MULTILINE
    )
    if match is None:
        pytest.fail(f"`export type {name}` not found in {path}.")
    members = [m.strip() for m in match.group("body").split("|") if m.strip()]
    if not members or not all(re.fullmatch(r'"[^"]+"', m) for m in members):
        pytest.fail(f"`type {name}` in {path} is not a union of string literals.")
    return {m.strip('"') for m in members}


def _ci_paths(workflow: dict[str, Any], trigger: str) -> list[str]:
    """The ``paths:`` filter of one backend-ci trigger, failing closed."""
    # PyYAML (YAML 1.1) parses the bare key `on` as the boolean True.
    triggers = workflow.get("on", workflow.get(True))
    assert isinstance(triggers, dict), (
        f"Could not read the `on:` block of {_BACKEND_CI}. The guard cannot "
        "verify its own trigger, so it fails rather than passing vacuously."
    )
    block = triggers.get(trigger)
    assert isinstance(block, dict), (
        f"backend-ci.yml has no `on.{trigger}` mapping. If the trigger was "
        "restructured, retarget this guard — do not delete it."
    )
    paths = block.get("paths")
    assert isinstance(paths, list) and paths, (
        f"`on.{trigger}.paths` is missing or empty in {_BACKEND_CI}. An "
        "unfiltered trigger would actually be safe here, but it is far more "
        "likely the filter moved; assert loudly instead of guessing."
    )
    return [str(entry) for entry in paths]
