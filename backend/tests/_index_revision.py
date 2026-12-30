"""Static assertions a migration test makes about its revision file.

Two of them were copied from test to test: the revision is wired to a parent that
exists, and a revision that builds one index is one coord's migration classifier
admits. This module is the one copy of both. The test that calls them keeps its
own name and any assertion that is only its own::

    from tests._index_revision import assert_one_concurrent_index
    from tests._index_revision import assert_revision_wiring

    def test_revision_ids_are_wired_and_the_parent_is_a_real_sibling() -> None:
        assert_revision_wiring(_revision_path(), _REVISION_ID, _PARENT_REVISION_ID)

No database: both read files only. ``test_planner_probe_convention.py`` fails a
new test that spells the wiring assertions out again.
"""

from __future__ import annotations

import ast
import functools
import re
from pathlib import Path

from tests._alembic_harness import (
    _alembic_graph,
    declared_parent_revision_id,
    load_revision_module,
    upgrade_execute_calls,
)


def assert_revision_wiring(
    path: Path,
    revision: str,
    parent: str | None,
    *,
    parent_defined_once: bool = True,
    no_labels_or_dependencies: bool = True,
    docstring: bool = False,
    gate_parser: bool = False,
    no_fork: bool = False,
) -> None:
    """The revision file declares ``revision``, on ``parent``, which exists.

    ``parent`` is the id the test pins. ``None`` means the test follows
    ``down_revision`` wherever a re-point moves it, and only its existence is
    checked.

    Each keyword is one assertion some tests make and others do not:

    - ``parent_defined_once``: exactly one other file defines the parent. With
      ``False``, at least one does.
    - ``no_labels_or_dependencies``: ``branch_labels`` and ``depends_on`` are None.
    - ``docstring``: its ``Revision ID:`` and ``Revises:`` lines name the same ids.
    - ``gate_parser``: the head gate's own parser reads that one parent too.
    - ``no_fork``: no other revision hangs off the same parent.
    """
    source = path.read_text(encoding="utf-8")
    module = load_revision_module(path, f"_test_{path.stem}")
    assert module.revision == revision, (
        f"{path.name} declares {module.revision!r}, and this test pins {revision!r}"
    )
    if parent is None:
        parent = module.down_revision
        assert isinstance(parent, str) and parent, "down_revision must name ONE parent"
    else:
        assert module.down_revision == parent, (
            f"down_revision is {module.down_revision!r}, and this test pins "
            f"{parent!r}: a re-point moves down_revision, the docstring's `Revises:` "
            "line AND the test's pinned parent together"
        )

    others = {
        name: declared
        for name, declared in _revisions_in(path.parent).items()
        if name != path.name
    }
    siblings = sorted(name for name, (rev, _) in others.items() if rev == parent)
    assert siblings, f"down_revision {parent!r} names no existing revision"
    if parent_defined_once:
        assert len(siblings) == 1, (
            f"down_revision {parent!r} must name exactly one existing revision "
            f"(found {siblings})"
        )
    if no_fork:
        forks = sorted(name for name, (_, ups) in others.items() if parent in ups)
        assert not forks, (
            f"{forks} also declare {parent!r} as a parent: re-point this revision "
            "onto the current single head"
        )
    if no_labels_or_dependencies:
        assert module.branch_labels is None, module.branch_labels
        assert module.depends_on is None, module.depends_on
    if docstring:
        for line in (f"Revision ID: {revision}", f"Revises: {parent}"):
            assert re.search(rf"^{re.escape(line)}$", source, re.M), (
                f"the docstring has no line {line!r}"
            )
    if gate_parser:
        read = declared_parent_revision_id(source, path.name)
        assert read == parent, (
            f"the head gate reads the parent {read!r}, not {parent!r}"
        )


def assert_one_concurrent_index(path: Path, index: str, table: str) -> str:
    """The revision builds ``coord.<index>`` on ``coord.<table>``, nothing else.

    coord's migration classifier admits exactly this shape: one ``CREATE INDEX
    CONCURRENTLY IF NOT EXISTS`` literal in an autocommit block, undone by one
    ``DROP INDEX CONCURRENTLY IF EXISTS``. It rejects a non-concurrent build, a
    read through ``op.get_bind`` and a DROP on the upgrade path, and a Reject
    parks the PR on its author. So a build that was killed leaves an INVALID
    index the revision does not repair: that repair is a read plus a DROP.

    Returns the CREATE statement, upper-cased on one line, for a test that
    asserts more about it.
    """
    source = path.read_text(encoding="utf-8")
    module = ast.parse(source)
    functions = {
        n.name
        for n in module.body
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
    }
    assert functions == {"upgrade", "downgrade"}, (
        f"a module-level helper is read by the classifier as well: {sorted(functions)}"
    )
    assert not any(isinstance(n, ast.Lambda) for n in ast.walk(module)), (
        "a lambda is a helper the classifier reads as well"
    )
    attributes = [n for n in ast.walk(module) if isinstance(n, ast.Attribute)]
    binds = [n.lineno for n in attributes if n.attr == "get_bind"]
    assert not binds, f"get_bind anywhere in the revision, at lines {binds}"
    # An added `op.create_index` (a non-concurrent build) or `op.drop_index` is not
    # an `op.execute`, and would otherwise slip past the count below.
    op_calls = sorted(
        {
            n.attr
            for n in attributes
            if isinstance(n.value, ast.Name) and n.value.id == "op"
        }
    )
    assert op_calls == ["execute", "get_context"], f"op.* calls: {op_calls}"

    up = upgrade_execute_calls(path)
    assert len(up) == 1, "one CREATE INDEX, and nothing else on the upgrade path"
    assert up[0].sql is not None, "the execute argument is one static literal"
    assert up[0].in_autocommit_block, "CONCURRENTLY cannot run in a transaction"
    create = _one_line(up[0].sql).upper()
    assert create.startswith(
        f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {index} ON coord.{table} ".upper()
    ), create
    assert "DROP" not in create, create

    down = upgrade_execute_calls(path, function="downgrade")
    assert len(down) == 1, "one DROP INDEX, and nothing else on the downgrade path"
    assert down[0].sql is not None, "the execute argument is one static literal"
    assert down[0].in_autocommit_block, (
        "DROP ... CONCURRENTLY cannot run in a transaction"
    )
    assert _one_line(down[0].sql) == (
        f"DROP INDEX CONCURRENTLY IF EXISTS coord.{index}"
    ), "a plain DROP INDEX takes ACCESS EXCLUSIVE on a hot table"

    _alembic_graph()  # puts scripts/ci on sys.path
    import check_coord_column_drops as guard

    scan = guard.scan_source(source, path)
    assert not scan.drops, [(d.table, d.column) for d in scan.drops]
    assert not scan.unresolved, scan.unresolved
    assert not scan.violations, scan.violations
    return create


def _one_line(sql: str) -> str:
    return re.sub(r"\s+", " ", sql).strip()


@functools.cache
def _revisions_in(versions: Path) -> dict[str, tuple[str, tuple[str, ...]]]:
    """``{file name: (revision id, parent ids)}`` for one versions directory.

    Read with the head gate's parser, once per process: there are hundreds of
    files, and some forty tests ask. Not imported: that would run every one of
    them, and some need packages a test run may not have.
    """
    graph = _alembic_graph()
    declared = {}
    for file in sorted(versions.glob("*.py")):
        parsed = graph.parse_source(file.read_text(encoding="utf-8"))
        if parsed is not None:
            declared[file.name] = (parsed[0], tuple(graph.parent_refs(parsed[1])))
    return declared
