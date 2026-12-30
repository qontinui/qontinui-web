"""What migration tests share has one home each: a ratchet.

``_planner_probe`` asks PostgreSQL which plan a statement gets,
``_index_revision`` checks that a revision is wired to its parent, and
``_alembic_harness`` reads a revision's parent and its SQL. Before they existed,
each new migration test copied them from the one before it. This module fails a
test file that spells one out again.

Four counts are taken from the source of every ``tests/**/*.py``:

* **Probe sites**: string constants (docstrings aside) and f-strings with a
  statement that starts with ``EXPLAIN``, ``PREPARE``, ``EXECUTE`` or
  ``DEALLOCATE``, or that sets a planner setting (``enable_*``,
  ``plan_cache_mode``).
* **Private wiring bodies**: functions whose name starts with
  ``test_revision_ids_are_wired`` and whose body does not call
  ``assert_revision_wiring``. A copy under any other name is not found.
* **Parent readers**: a ``return`` or an assignment of ``<x>.down_revision``. It
  can disagree with the head gate about what the parent is. Comparing the
  attribute with an expected value is not a read. A regex reader is found by
  ``test_alembic_head_gate.py`` instead.
* **SQL walkers**: outside the tests themselves, a loop over ``ast.walk(...)``
  that keeps the string constants it meets. It returns the SQL and says nothing
  of an ``op.alter_column`` or a computed argument beside it. A reader that
  looks only at an ``op.execute`` call's arguments is not counted.

``planner_probe_baseline.toml`` holds what is allowed:

* ``[strict.phase5]`` and ``[strict.phase6]`` (probe sites) and
  ``[strict.phase8]`` (wiring bodies) are exact counts of files not converted
  yet. More is a new copy. Fewer is a stale allowance, lowered in the same
  change. ``QONTINUI_PLANNER_PROBE_REBASELINE=1`` rewrites the listed counts and
  never adds a file.
* ``[strict.phase8_other_names]`` counts the same way. Its wiring tests have a
  name of their own, and no phase of the plan converts them.
* ``[strict.parent_readers]`` and ``[strict.sql_walkers]`` count the same way.
* ``[in_flight]`` names files that are on an open pull request, or on main but
  not on the branch that wrote the entry. They may be absent or hold any count.
  When one has landed, convert it and delete its entry.
* ``[allowed]`` names files that keep their probe sites, and why.

Plans: 2026-12-03-web-migration-tests-share-one-planner-probe-module, and
2026-12-08-alembic-migration-tests-sweep-private-parent-and-sql-literal-helpers-onto-the-harness
for the last two counts.
"""

from __future__ import annotations

import ast
import functools
import os
import re
import tomllib
from collections.abc import Callable
from pathlib import Path
from typing import Any, NamedTuple

import pytest

_TESTS = Path(__file__).resolve().parent
_BASELINE = _TESTS / "planner_probe_baseline.toml"
_REBASELINE = "QONTINUI_PLANNER_PROBE_REBASELINE"

_PROBE_SKIPS = {
    "_planner_probe.py",
    "test_planner_probe.py",
    Path(__file__).name,
}
_WIRING_SKIPS = _PROBE_SKIPS | {"_index_revision.py", "test_index_revision.py"}

#: The one reads a parent for `assert_revision_wiring`; the other a re-point
#: advice's `down_revision` field, which is no parent.
_PARENT_SKIPS = {"_index_revision.py", "test_alembic_head_gate.py"}

#: The scan reads hundreds of files; a glob that finds a few has broken.
_FEWEST_FILES = 600

# Case-sensitive on purpose: these are SQL keywords as the tests write them, and
# "explains" or "execute on line" in a sentence is not a probe.
# `EXECUTE FUNCTION` belongs to CREATE TRIGGER, and `UPDATE t SET enable_x` to a
# table with such a column.
_STATEMENT = re.compile(
    r"(?:^|;)\s*(EXPLAIN|PREPARE|EXECUTE(?!\s+(?:FUNCTION|PROCEDURE)\b)|DEALLOCATE)\b"
)
_SETTING = re.compile(
    r"(?:^|;)\s*(SET|RESET)\s+(?:LOCAL\s+|SESSION\s+)?(enable_\w+|plan_cache_mode)\b"
    r"|\bset_config\(\s*'(enable_\w+|plan_cache_mode)'"
)

_WIRING_TESTS = "test_revision_ids_are_wired"
_WIRING_HELPER = "assert_revision_wiring"

_Def = ast.FunctionDef | ast.AsyncFunctionDef


# ---------------------------------------------------------------------------
# The detectors
# ---------------------------------------------------------------------------


def _probes(sql: str) -> bool:
    return bool(_STATEMENT.search(sql) or _SETTING.search(sql))


def _docstrings(tree: ast.AST) -> set[ast.AST]:
    return {
        node.body[0].value
        for node in ast.walk(tree)
        if isinstance(node, _Def | ast.ClassDef | ast.Module)
        and node.body
        and isinstance(node.body[0], ast.Expr)
        and isinstance(node.body[0].value, ast.Constant)
    }


def probe_sites(tree: ast.AST) -> list[int]:
    """The line of each string that spells a planner probe.

    An f-string is one string. It is read part by part, for
    ``f"{prefix}EXECUTE …"``, and whole with a word for each interpolation, for
    ``f"SET LOCAL enable_{method} = off"``.
    """
    lines = []
    seen = _docstrings(tree)
    for node in ast.walk(tree):
        if not isinstance(node, ast.JoinedStr):
            continue
        parts = [v.value if isinstance(v, ast.Constant) else None for v in node.values]
        seen.update(node.values)
        whole = "".join("X" if part is None else str(part) for part in parts)
        if any(_probes(part) for part in (*parts, whole) if isinstance(part, str)):
            lines.append(node.lineno)
    lines += [
        node.lineno
        for node in ast.walk(tree)
        if isinstance(node, ast.Constant)
        and isinstance(node.value, str)
        and node not in seen
        and _probes(node.value)
    ]
    return sorted(lines)


def private_wiring_bodies(tree: ast.AST) -> list[int]:
    """The line of each wiring test that does not call the shared assertion."""
    return [
        node.lineno
        for node in ast.walk(tree)
        if isinstance(node, _Def)
        and node.name.startswith(_WIRING_TESTS)
        and not any(
            isinstance(call, ast.Call)
            and ast.unparse(call.func).rpartition(".")[2] == _WIRING_HELPER
            for call in ast.walk(node)
        )
    ]


def parent_readers(tree: ast.AST) -> list[int]:
    """The line of each ``down_revision`` attribute that is returned or assigned."""
    return sorted(
        node.lineno
        for node in ast.walk(tree)
        if isinstance(node, ast.Return | ast.Assign | ast.AnnAssign | ast.NamedExpr)
        and isinstance(node.value, ast.Attribute)
        and node.value.attr == "down_revision"
    )


def _walk_loops(node: ast.AST) -> list[str]:
    """The names ``node`` binds to each node of an ``ast.walk(...)``."""
    if isinstance(node, ast.ListComp | ast.SetComp | ast.GeneratorExp):
        loops = [(part.target, part.iter) for part in node.generators]
    elif isinstance(node, ast.For):
        loops = [(node.target, node.iter)]
    else:
        return []
    return [
        target.id
        for target, source in loops
        if isinstance(target, ast.Name)
        and isinstance(source, ast.Call)
        and ast.unparse(source.func).rpartition(".")[2] == "walk"
    ]


def _kept(loop: ast.AST) -> list[ast.expr]:
    """What a loop collects: a comprehension's element, or what it appends."""
    if isinstance(loop, ast.ListComp | ast.SetComp | ast.GeneratorExp):
        return [loop.elt]
    return [
        arg
        for call in ast.walk(loop)
        if isinstance(call, ast.Call)
        and isinstance(call.func, ast.Attribute)
        and call.func.attr in ("append", "add")
        for arg in call.args
    ]


def sql_walkers(tree: ast.AST) -> list[int]:
    """The line of each loop, outside a test, that keeps every string constant.

    An f-string around the constant is a message about it, and not the SQL.
    """
    return sorted(
        {
            loop.lineno
            for fn in ast.walk(tree)
            if isinstance(fn, _Def) and not fn.name.startswith("test_")
            for loop in ast.walk(fn)
            for name in _walk_loops(loop)
            if f"isinstance({name}, ast.Constant)" in ast.unparse(loop)
            and any(
                not isinstance(kept, ast.Compare | ast.BoolOp | ast.JoinedStr)
                and (
                    ast.unparse(kept) == name
                    or re.search(rf"\b{name}\.value\b", ast.unparse(kept))
                )
                for kept in _kept(loop)
            )
        }
    )


# ---------------------------------------------------------------------------
# The scan and the baseline
# ---------------------------------------------------------------------------


class _Scan(NamedTuple):
    """``{path under tests/: lines}`` for files with any, and files read."""

    found: dict[str, list[int]]
    read: int


class _Ratchet(NamedTuple):
    detect: Callable[[ast.AST], list[int]]
    skips: set[str]
    tables: tuple[str, ...]
    exempt: tuple[str, ...]
    remedy: str


_PROBE_RATCHET = _Ratchet(
    probe_sites,
    _PROBE_SKIPS,
    ("phase5", "phase6"),
    ("in_flight", "allowed"),
    "Ask through tests/_planner_probe.py (explain, query, prepared): it undoes "
    "every setting, dropped index and prepared statement. A string that is no "
    f"probe goes in {_BASELINE.name}'s [allowed], with the reason.",
)
_WIRING_RATCHET = _Ratchet(
    private_wiring_bodies,
    _WIRING_SKIPS,
    ("phase8", "phase8_other_names"),
    ("in_flight",),
    f"Call tests/_index_revision.py's {_WIRING_HELPER} instead of copying its body.",
)
_PARENT_RATCHET = _Ratchet(
    parent_readers,
    _PARENT_SKIPS,
    ("parent_readers",),
    ("in_flight",),
    "Read the parent with tests/_alembic_harness.py's "
    "declared_parent_revision_id(source, label), which is the head gate's parser.",
)
_SQL_RATCHET = _Ratchet(
    sql_walkers,
    set(),
    ("sql_walkers",),
    ("in_flight",),
    "Read the statements with tests/_alembic_harness.py's statement_shape(fn), "
    "or their exact text with executed_sql(path, function=...).",
)
_RATCHETS = {
    "probe-sites": _PROBE_RATCHET,
    "wiring-bodies": _WIRING_RATCHET,
    "parent-readers": _PARENT_RATCHET,
    "sql-walkers": _SQL_RATCHET,
}


@functools.cache
def _scans() -> dict[str, _Scan]:
    """One pass, one file at a time: the trees of all files take 500 MB."""
    found: dict[str, dict[str, list[int]]] = {key: {} for key in _RATCHETS}
    read = dict.fromkeys(_RATCHETS, 0)
    for path in _TESTS.glob("**/*.py"):
        name = path.relative_to(_TESTS).as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for key, ratchet in _RATCHETS.items():
            if name in ratchet.skips:
                continue
            read[key] += 1
            if lines := ratchet.detect(tree):
                found[key][name] = lines
    return {key: _Scan(found[key], read[key]) for key in _RATCHETS}


def _baseline() -> dict[str, Any]:
    return tomllib.loads(_BASELINE.read_text(encoding="utf-8"))


def _allowance(baseline: dict[str, Any], ratchet: _Ratchet) -> dict[str, int]:
    return {
        name: count
        for table in ratchet.tables
        for name, count in baseline["strict"][table].items()
    }


def _violations(
    ratchet: _Ratchet, found: dict[str, list[int]], baseline: dict[str, Any]
) -> list[str]:
    exempt = {name for table in ratchet.exempt for name in baseline[table]}
    allowance = _allowance(baseline, ratchet)
    problems = []
    for name in sorted((found.keys() | allowance.keys()) - exempt):
        lines, allowed = found.get(name, []), allowance.get(name, 0)
        if len(lines) > allowed:
            problems.append(
                f"{name}: {len(lines)} at lines {lines}, {allowed} allowed. "
                f"{ratchet.remedy}"
            )
        elif len(lines) < allowed:
            problems.append(
                f"{name}: {len(lines)} found, {allowed} allowed: a stale allowance. "
                f"Lower or delete its row in {_BASELINE.name}, or run this test "
                f"with {_REBASELINE}=1."
            )
    return problems


def _rebaseline(ratchet: _Ratchet, found: dict[str, list[int]], toml: str) -> str:
    """``toml`` with this ratchet's listed counts set to what was found."""
    lines, table = [], ""
    for line in toml.splitlines():
        if header := re.fullmatch(r"\[(.+)\]", line):
            table = header.group(1)
        row = re.fullmatch(r'"(.+)" = \d+', line)
        if row and table in {f"strict.{name}" for name in ratchet.tables}:
            count = len(found.get(row.group(1), []))
            if count == 0:
                continue
            line = f'"{row.group(1)}" = {count}'
        lines.append(line)
    return "\n".join(lines) + "\n"


@pytest.mark.parametrize("key", _RATCHETS)
def test_no_test_file_carries_its_own_copy(key: str) -> None:
    ratchet, found = _RATCHETS[key], _scans()[key].found
    if os.environ.get(_REBASELINE) == "1":
        toml = _BASELINE.read_text(encoding="utf-8")
        _BASELINE.write_text(_rebaseline(ratchet, found, toml), encoding="utf-8")
    problems = _violations(ratchet, found, _baseline())
    assert not problems, "\n".join(problems)


@pytest.mark.parametrize("key", _RATCHETS)
def test_the_scan_read_every_file(key: str) -> None:
    skips = _RATCHETS[key].skips
    on_disk = [p.relative_to(_TESTS).as_posix() for p in _TESTS.rglob("*.py")]
    assert skips <= set(on_disk)
    assert _scans()[key].read == len(on_disk) - len(skips) >= _FEWEST_FILES


def test_the_baseline_lists_each_file_once_and_says_why() -> None:
    baseline = _baseline()
    probes = [
        *_allowance(baseline, _PROBE_RATCHET),
        *baseline["in_flight"],
        *baseline["allowed"],
    ]
    assert sorted(probes) == sorted(set(probes)), "a file is in two tables"
    for key, ratchet in _RATCHETS.items():
        counts = _allowance(baseline, ratchet)
        assert all(count >= 1 for count in counts.values()), (key, counts)
    for name, sources in baseline["in_flight"].items():
        assert sources, name
        for source in sources:
            assert re.fullmatch(r"#\d+|main [0-9a-f]{9,40}", source), (name, source)
    for name, reason in baseline["allowed"].items():
        assert reason.strip(), name


# ---------------------------------------------------------------------------
# The detectors and the comparison, over synthetic sources
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "source",
    [
        'x = "EXPLAIN SELECT 1"',
        'x = """\n    EXPLAIN (ANALYZE)\n    SELECT 1"""',
        'x = "PREPARE p AS SELECT 1"',
        'x = "DEALLOCATE ALL"',
        'x = f"EXPLAIN {sql}"',
        'x = f"{prefix}EXECUTE p{args}"',
        'x = "SET LOCAL enable_seqscan = off"',
        'x = "SET enable_seqscan TO off"',
        'x = "SET SESSION plan_cache_mode = force_generic_plan"',
        'x = "RESET enable_sort"',
        'x = "BEGIN; SET LOCAL enable_seqscan = off"',
        'x = f"SET LOCAL enable_{method} = off"',
        'x = f"SET LOCAL plan_cache_mode = {mode}"',
        'x = "BEGIN; EXPLAIN SELECT 1"',
        "x = \"SELECT set_config('enable_seqscan', 'off', true)\"",
    ],
)
def test_a_probe_is_one_site(source: str) -> None:
    assert len(probe_sites(ast.parse(source))) == 1


@pytest.mark.parametrize(
    "source",
    [
        '"""EXPLAIN is what this module does."""',
        'def f():\n    """SET LOCAL enable_seqscan = off."""',
        'x = "EXPLAINS the plan"',
        'EXPLAINER_STEP = "EXPLAINER_STEP"',
        'x = "execute on line 3"',
        'x = "the planner\'s EXPLAIN output"',
        "x = \"SET LOCAL lock_timeout = '3s'\"",
        'x = "UPDATE coord.flags SET enable_sync = true"',
        'x = "EXECUTE FUNCTION coord.f()"',
        'x = "EXECUTE  PROCEDURE coord.f()"',
        "# EXPLAIN SELECT 1",
        "x = explain(engine, sql)",
    ],
)
def test_a_look_alike_is_not_a_site(source: str) -> None:
    assert probe_sites(ast.parse(source)) == []


def test_the_detector_reads_real_probes() -> None:
    source = (_TESTS / "_planner_probe.py").read_text(encoding="utf-8")
    assert len(probe_sites(ast.parse(source))) >= 5


@pytest.mark.parametrize(
    ("name", "body", "private"),
    [
        (_WIRING_TESTS, "assert module.revision == _ID", 1),
        (f"{_WIRING_TESTS}_to_a_parent", "assert module.revision == _ID", 1),
        (_WIRING_TESTS, f"{_WIRING_HELPER}(path, _ID, _PARENT)", 0),
        (_WIRING_TESTS, f"_index_revision.{_WIRING_HELPER}(path, _ID, _PARENT)", 0),
        (_WIRING_TESTS, f"x = {_WIRING_HELPER}", 1),
        ("test_something_else", "assert module.revision == _ID", 0),
    ],
    ids=[
        "copy",
        "longer-name",
        "call",
        "module-call",
        "named-not-called",
        "another-test",
    ],
)
def test_a_wiring_body_is_private_unless_it_calls_the_helper(
    name: str, body: str, private: int
) -> None:
    tree = ast.parse(f"def {name}() -> None:\n    {body}\n")
    assert len(private_wiring_bodies(tree)) == private


@pytest.mark.parametrize(
    ("source", "sites"),
    [
        ("def f():\n    return module.down_revision", 1),
        ("parent = load(path).down_revision", 1),
        ("parent: str = module.down_revision", 1),
        ("if parent := module.down_revision:\n    pass", 1),
        ("a = m.down_revision\nb = m.down_revision", 2),
        ("assert module.down_revision == _PARENT", 0),
        ("assert isinstance(module.down_revision, str)", 0),
        ('down_revision = "abc"', 0),
        ("parent = declared_parent_revision_id(source, name)", 0),
    ],
)
def test_a_parent_reader_takes_the_attribute(source: str, sites: int) -> None:
    assert len(parent_readers(ast.parse(source))) == sites


_IS_TEXT = "isinstance(n, ast.Constant) and isinstance(n.value, str)"


@pytest.mark.parametrize(
    ("body", "sites"),
    [
        (f"return [n.value for n in ast.walk(fn) if {_IS_TEXT}]", 1),
        (f"return [n for n in ast.walk(fn) if {_IS_TEXT}]", 1),
        (f"return [' '.join(n.value.split()) for n in walk(fn) if {_IS_TEXT}]", 1),
        (f"return '\\n'.join(n.value for n in ast.walk(fn) if {_IS_TEXT})", 1),
        (f"return [(n.lineno, n.value) for n in ast.walk(fn) if {_IS_TEXT}]", 1),
        (
            f"for n in ast.walk(fn):\n        if {_IS_TEXT}:\n            o.append(n.value)",
            1,
        ),
        (f"return any('DROP' in n.value for n in ast.walk(fn) if {_IS_TEXT})", 0),
        (f"return [n.lineno for n in ast.walk(fn) if {_IS_TEXT}]", 0),
        (f"for n in ast.walk(fn):\n        assert not ({_IS_TEXT})", 0),
        (f"return [n.value for n in call.args if {_IS_TEXT}]", 0),
        (
            f"return [f'{{n.lineno}}: {{n.value!r}}' for n in ast.walk(fn) if {_IS_TEXT}]",
            0,
        ),
        ("return statement_shape(fn)", 0),
    ],
)
def test_a_sql_walker_keeps_the_constants_it_meets(body: str, sites: int) -> None:
    helper, test = (f"def {name}(fn):\n    {body}\n" for name in ("_sql", "test_x"))
    assert len(sql_walkers(ast.parse(helper))) == sites
    assert sql_walkers(ast.parse(test)) == []


_SAMPLE = """\
[strict.phase5]
"listed.py" = 2

[strict.phase6]

[strict.phase8]
"listed.py" = 1

[strict.phase8_other_names]

[in_flight]
"flying.py" = ["#1"]

[allowed]
"kept.py" = "its reason"
"""


@pytest.mark.parametrize(
    ("found", "expected"),
    [
        ({"listed.py": [3, 4]}, None),
        ({"listed.py": [3, 4], "flying.py": [1], "kept.py": [1]}, None),
        ({"listed.py": [3, 4, 5]}, r"listed.py: 3 at lines \[3, 4, 5\], 2 allowed"),
        ({"listed.py": [3]}, "listed.py: 1 found, 2 allowed: a stale allowance"),
        ({}, "listed.py: 0 found, 2 allowed: a stale allowance"),
        ({"listed.py": [3, 4], "new.py": [9]}, r"new.py: 1 at lines \[9\], 0 allowed"),
    ],
    ids=["exact", "exempt", "more", "fewer", "gone", "unlisted"],
)
def test_the_comparison_is_exact(
    found: dict[str, list[int]], expected: str | None
) -> None:
    problems = _violations(_PROBE_RATCHET, found, tomllib.loads(_SAMPLE))
    if expected is None:
        assert problems == []
    else:
        assert len(problems) == 1 and re.match(expected, problems[0]), problems


def test_allowed_covers_probe_sites_and_not_wiring_bodies() -> None:
    found = {"listed.py": [1], "flying.py": [1], "kept.py": [1]}
    problems = _violations(_WIRING_RATCHET, found, tomllib.loads(_SAMPLE))
    assert len(problems) == 1 and problems[0].startswith("kept.py: 1 at lines [1]")


def test_a_rebaseline_rewrites_listed_counts_and_adds_no_file() -> None:
    lowered = _rebaseline(_PROBE_RATCHET, {"listed.py": [3], "new.py": [9]}, _SAMPLE)
    assert lowered == _SAMPLE.replace('"listed.py" = 2', '"listed.py" = 1')
    emptied = _rebaseline(_WIRING_RATCHET, {}, _SAMPLE)
    assert emptied == _SAMPLE.replace('"listed.py" = 1\n', "")
