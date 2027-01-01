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


def test_a_split_without_reexports_writes_a_docstring_only_init(root: Path) -> None:
    written = plan_split(replace(WHOLE, reexport=False))
    with_reexports = plan_split(WHOLE)
    init = root / "toysplit/mod/__init__.py"
    assert written[init] == '"""Toy package."""\n'
    # Only the package file differs; the code moves the same way.
    assert {p: t for p, t in written.items() if p != init} == {
        p: t for p, t in with_reexports.items() if p != init
    }


def test_a_second_run_without_reexports_still_checks_the_targets(root: Path) -> None:
    spec = replace(WHOLE, reexport=False)
    apply(plan_split(spec))
    assert plan_split(spec) == {}
    (root / "toysplit/mod/base.py").write_text("", encoding="utf-8")
    with pytest.raises(SplitRefused, match="no longer defines"):
        plan_split(spec)


def test_a_finished_split_that_lost_code_is_refused_not_a_no_op(root: Path) -> None:
    apply(plan_split(WHOLE))
    base = root / "toysplit/mod/base.py"
    intact = base.read_text(encoding="utf-8")
    base.write_text("", encoding="utf-8")
    with pytest.raises(SplitRefused, match="no longer defines"):
        plan_split(WHOLE)
    base.write_text("LIMIT = (", encoding="utf-8")
    with pytest.raises(SplitRefused, match="does not parse"):
        plan_split(WHOLE)
    base.write_text(intact, encoding="utf-8")
    (root / "toysplit/mod/__init__.py").write_text("", encoding="utf-8")
    with pytest.raises(SplitRefused, match="no longer defines"):
        plan_split(WHOLE)


def test_a_damaged_partial_split_is_refused(root: Path) -> None:
    apply(plan_split(PARTIAL))
    (root / "toysplit/base.py").write_text("LIMIT = 3\n", encoding="utf-8")
    with pytest.raises(SplitRefused, match="no longer defines .*low"):
        plan_split(PARTIAL)


def test_a_damaged_source_after_a_partial_split_is_refused(root: Path) -> None:
    apply(plan_split(PARTIAL))
    path = root / "toysplit/mod.py"
    source = path.read_text(encoding="utf-8")
    for broken in ("", source.replace("from toysplit.base import low\n", "")):
        path.write_bytes(broken.encode())
        with pytest.raises(SplitRefused, match="lost code or an import"):
            plan_split(PARTIAL)


@pytest.mark.parametrize("leftover", [False, True])
def test_a_target_in_a_new_package_gets_its_init(root: Path, leftover: bool) -> None:
    if leftover:
        (root / "toysplit/new/__pycache__").mkdir(parents=True)
    (root / "toysplit/__init__.py").unlink()  # a namespace package stays one
    spec = replace(
        PARTIAL, targets=(Target("toysplit.new.base", ("LIMIT", "low"), "Base."),)
    )
    apply(plan_split(spec))
    assert (root / "toysplit/new/__init__.py").read_bytes() == b""
    assert not (root / "toysplit/__init__.py").exists()
    assert importlib.import_module(PKG).high([1, 2]) == "[1,x"
    assert plan_split(spec) == {}


def test_a_comment_above_an_attached_docstring_is_kept(root: Path) -> None:
    source = SOURCE.replace("LIMIT = 3\n", 'LIMIT = 3\n# Kept.\n"""Doc."""\n')
    (root / "toysplit/mod.py").write_bytes(source.encode())
    apply(plan_split(WHOLE))
    base = (root / "toysplit/mod/base.py").read_text(encoding="utf-8")
    assert 'LIMIT = 3\n# Kept.\n"""Doc."""' in base


def test_a_partial_split_leaves_the_rest_importing_what_moved(root: Path) -> None:
    apply(plan_split(PARTIAL))
    source = (root / "toysplit/mod.py").read_text(encoding="utf-8")
    assert "def low" not in source and "import json" not in source
    # Nothing read this import before the move, so the move leaves it alone.
    assert "TYPE_CHECKING" in source
    assert "from toysplit.base import low" in source
    assert importlib.import_module(PKG).high([1, 2]) == "[1,x"
    assert plan_split(PARTIAL) == {}


def test_a_prepare_edit_runs_before_the_cut(root: Path) -> None:
    """The seam a function split needs: the new name exists only once edited."""
    spec = replace(
        PARTIAL,
        prepare=(
            ("    return low(value) +", "    return mid(value) +"),
            (
                "def high(",
                "def mid(value: Any) -> str:\n    return low(value)\n\n\ndef high(",
            ),
        ),
        targets=(Target("toysplit.base", ("LIMIT", "low", "mid"), "Base."),),
    )
    apply(plan_split(spec))
    assert "def mid" in (root / "toysplit/base.py").read_text(encoding="utf-8")
    assert importlib.import_module(PKG).high([1, 2]) == "[1,x"
    assert plan_split(spec) == {}


def test_a_rewrite_edits_the_moved_statement(root: Path) -> None:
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
            replace(WHOLE, rewrites={"low": (("value", "v"),)}),
            "rewrite matches 2x",
        ),
        (replace(PARTIAL, prepare=(("absent(", "x("),)), "prepare edit matches 0x"),
        (replace(PARTIAL, prepare=(("value", "v"),)), "prepare edit matches [2-9]x"),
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


@pytest.mark.parametrize("spec", [WHOLE, PARTIAL], ids=["whole", "partial"])
@pytest.mark.parametrize(
    ("old", "new", "reason"),
    [
        (
            "    logger.info",
            "    global LIMIT\n    LIMIT = 4\n    logger.info",
            "'global'",
        ),
        ("# Why low", "REG = {}\nREG[LIMIT] = 1\n# Why low", "unsupported top-level"),
        ("LIMIT = 3\n", "LIMIT = 3\r\n", "carriage return"),
        ("LIMIT = 3\n", "LIMIT = other = 3\n", "names that part"),
        ("import re\n", "# Why re.\nimport re\n", "inside the source's import block"),
        ("import re\n", "import re  # noqa: F401\n", "inside the source's import"),
        (
            "import re\n",
            "import re\nimport os.path\nimport os\n",
            "two imports bind os",
        ),
    ],
)
def test_a_source_that_cannot_move_intact_is_refused(
    root: Path, spec: SplitSpec, old: str, new: str, reason: str
) -> None:
    (root / "toysplit/mod.py").write_bytes(SOURCE.replace(old, new, 1).encode())
    before = _tree(root)
    with pytest.raises(SplitRefused, match=reason):
        plan_split(spec)
    assert _tree(root) == before


@pytest.mark.parametrize(
    ("old", "new", "reason"),
    [
        ("logger = ", "# Why.\nlogger = ", "above the logger"),
        ("from __future__", "# Top.\nfrom __future__", "import block"),
        ('"""Toy."""', '# Notice.\n"""Toy."""', "import block"),
        ('"""Toy."""', '"""Toy."""  # note', "import block"),
    ],
)
def test_a_whole_split_refuses_a_comment_it_would_drop(
    root: Path, old: str, new: str, reason: str
) -> None:
    (root / "toysplit/mod.py").write_bytes(SOURCE.replace(old, new, 1).encode())
    with pytest.raises(SplitRefused, match=reason):
        plan_split(WHOLE)


def test_a_header_comment_is_refused_without_any_import(root: Path) -> None:
    """With no import block to bound the check, the docstring bounds it."""
    path = root / "toysplit/mod.py"
    spec = replace(WHOLE, targets=(Target("toysplit.mod.base", ("LIMIT",), "Base."),))
    path.write_bytes(b'# Licence.\n"""Toy."""\n\nLIMIT = 3\n')
    with pytest.raises(SplitRefused, match="header"):
        plan_split(spec)
    # Below the docstring it belongs to the statement, and moves with it.
    path.write_bytes(b'"""Toy."""\n\n# Kept.\nLIMIT = 3\n')
    apply(plan_split(spec))
    base = (root / "toysplit/mod/base.py").read_text(encoding="utf-8")
    assert "# Kept.\nLIMIT = 3" in base


@pytest.mark.parametrize(
    ("source", "names", "reason"),
    [
        (b"import json\n\nLIMIT = 3\n", ("LIMIT",), "use whole=True"),
        (
            b"import json\n\nlogger = json\nLIMIT = 3\n",
            ("LIMIT", "logger"),
            "use whole=True",
        ),
        (b"LIMIT = 3\nOTHER = 4\n", ("LIMIT",), "needs an import block"),
        (
            b"from __future__ import annotations\n\nLIMIT = 3\nOTHER = 4\n",
            ("LIMIT",),
            "needs an import block",
        ),
    ],
)
def test_a_partial_split_it_could_not_finish_is_refused(
    root: Path, source: bytes, names: tuple[str, ...], reason: str
) -> None:
    (root / "toysplit/mod.py").write_bytes(source)
    spec = replace(PARTIAL, targets=(Target("toysplit.base", names, "Base."),))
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
