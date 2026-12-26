"""Fixture tests for ``restructure/module_split.py``, the move-only split engine.

A toy module is split in ``tmp_path``. The tests prove what the real splits rely
on: statements move with their comments and guards, imports follow the names, a
second run is a no-op, and every refusal leaves the tree byte-identical.
"""

from __future__ import annotations

import importlib
import sys
from collections.abc import Iterator
from dataclasses import replace
from pathlib import Path

import pytest

from restructure import module_split
from restructure.module_split import SplitRefused, SplitSpec, Target, apply, plan_split

SOURCE = '''"""Toy."""

from __future__ import annotations

import json
import re
from typing import TYPE_CHECKING, Any, cast

import structlog

logger = structlog.get_logger(__name__)

# Shared limit.
LIMIT = 3

# The guard explains PATTERN.
if not re.fullmatch("[a-z]+", "abc"):
    raise ValueError("bad")

PATTERN = re.compile("x")


# ===========================================================================
# Section two
# ===========================================================================

# Why low exists.
def low(value: Any) -> str:
    logger.info("low")
    return json.dumps(cast("list[Any]", value))[:LIMIT]


def high(value: Any) -> str:
    return low(value) + str(PATTERN.pattern)
'''

PKG = "toysplit.mod"


@pytest.fixture
def root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    monkeypatch.setattr(module_split, "BACKEND_DIR", tmp_path)
    monkeypatch.syspath_prepend(str(tmp_path))
    pkg = tmp_path / "toysplit"
    pkg.mkdir()
    (pkg / "__init__.py").write_text("", encoding="utf-8")
    (pkg / "mod.py").write_bytes(SOURCE.encode())
    yield tmp_path
    for name in [n for n in sys.modules if n.split(".")[0] == "toysplit"]:
        del sys.modules[name]


def _tree(root: Path) -> dict[str, bytes]:
    return {
        p.relative_to(root).as_posix(): p.read_bytes()
        for p in root.rglob("*.py")
        if "__pycache__" not in p.parts
    }


WHOLE = SplitSpec(
    source=PKG,
    whole=True,
    init_docstring="Toy package.",
    targets=(
        Target(f"{PKG}.base", ("LIMIT", "PATTERN"), "Base."),
        Target(f"{PKG}.two", ("low", "high"), "Two.", banners=("Section two",)),
    ),
)

PARTIAL = SplitSpec(
    source=PKG,
    targets=(Target("toysplit.base", ("LIMIT", "low"), "Base."),),
)


def test_a_whole_split_becomes_a_package_that_still_works(root: Path) -> None:
    apply(plan_split(WHOLE))
    assert not (root / "toysplit/mod.py").exists()
    mod = importlib.import_module(PKG)
    assert mod.__all__ == ["LIMIT", "PATTERN", "high", "low"]
    assert mod.high([1, 2]) == "[1,x"


def test_comments_guards_and_banners_travel_with_their_code(root: Path) -> None:
    apply(plan_split(WHOLE))
    base = (root / "toysplit/mod/base.py").read_text(encoding="utf-8")
    two = (root / "toysplit/mod/two.py").read_text(encoding="utf-8")
    assert "# Shared limit.\nLIMIT = 3" in base
    assert "# The guard explains PATTERN.\nif not re.fullmatch" in base
    assert "# Section two" in two and "# Section two" not in base
    assert "# Why low exists.\ndef low" in two
    # Each module that logs gets its own logger; one that does not gets none.
    assert "logger = structlog" in two and "structlog" not in base


def test_a_second_run_is_a_no_op(root: Path) -> None:
    apply(plan_split(WHOLE))
    before = _tree(root)
    assert plan_split(WHOLE) == {}
    assert _tree(root) == before


def test_a_partial_split_leaves_the_rest_importing_what_moved(root: Path) -> None:
    apply(plan_split(PARTIAL))
    source = (root / "toysplit/mod.py").read_text(encoding="utf-8")
    assert "def low" not in source and "import json" not in source
    # Nothing read this import before the move, so the move leaves it alone.
    assert "TYPE_CHECKING" in source
    assert "from toysplit.base import low" in source
    assert importlib.import_module(PKG).high([1, 2]) == "[1,x"
    assert plan_split(PARTIAL) == {}


def test_a_rewrite_must_match_exactly_once(root: Path) -> None:
    spec = replace(WHOLE, rewrites={"high": (("low(value)", "mod.low(value)"),)})
    extra = replace(spec, extra_imports={"mod": f"from toysplit import {'mod'}"})
    apply(plan_split(extra))
    two = (root / "toysplit/mod/two.py").read_text(encoding="utf-8")
    assert "return mod.low(value)" in two and "from toysplit import mod" in two


@pytest.mark.parametrize(
    ("spec", "reason"),
    [
        (replace(WHOLE, targets=WHOLE.targets[:1]), "no destination"),
        (
            replace(WHOLE, rewrites={"high": (("absent(", "x("),)}),
            "rewrite matches 0x",
        ),
        (
            replace(PARTIAL, targets=(Target("toysplit.base", ("gone",), "B."),)),
            "not defined",
        ),
        (
            replace(PARTIAL, targets=(Target("toysplit.base", ("high",), "B."),)),
            "from the source",
        ),
        (
            replace(
                WHOLE,
                targets=(
                    Target(f"{PKG}.base", ("LIMIT", "high"), "B."),
                    Target(f"{PKG}.two", ("PATTERN", "low"), "T.", ("Section two",)),
                ),
            ),
            "import cycle",
        ),
        (
            replace(
                WHOLE, targets=(WHOLE.targets[0], replace(WHOLE.targets[1], banners=()))
            ),
            "banners with no destination",
        ),
    ],
)
def test_a_refusal_writes_nothing(root: Path, spec: SplitSpec, reason: str) -> None:
    before = _tree(root)
    with pytest.raises(SplitRefused, match=reason):
        plan_split(spec)
    assert _tree(root) == before


def test_a_failed_write_restores_every_file(
    root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    before = _tree(root)
    writes = plan_split(WHOLE)
    real = module_split.os.replace
    calls: list[object] = []

    def flaky(src: object, dst: object) -> None:
        calls.append(dst)
        if len(calls) == 2:
            raise OSError("disk full")
        real(src, dst)  # type: ignore[arg-type]

    monkeypatch.setattr(module_split.os, "replace", flaky)
    with pytest.raises(OSError, match="disk full"):
        apply(writes)
    assert _tree(root) == before
