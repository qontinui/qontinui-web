"""Helpers for live migration walks live in ``_alembic_harness``, once.

Migration tests are written by copying the newest one, so a private helper
spreads: 73 modules carried their own "skip unless Postgres answers", and 55 of
them printed the database password. The harness owns that logic now
(``admin_url_or_skip``), and this ratchet holds the number of copies at zero.

The same goes for reading one named constraint out of ``pg_constraint``: 42
private readers disagreed on whether to scope the lookup to a table, and
``constraint_state`` replaced all but the two allowlisted below.
"""

from __future__ import annotations

import ast
import re
import textwrap
from collections.abc import Iterable, Iterator
from pathlib import Path

import pytest

_TESTS = Path(__file__).resolve().parent
_HARNESS = "_alembic_harness.py"

_Def = ast.FunctionDef | ast.AsyncFunctionDef


def _own_nodes(body: list[ast.stmt]) -> Iterator[ast.AST]:
    """The nodes of ``body`` itself: no nested defs, no decorators."""
    pending: list[ast.AST] = list(body)
    while pending:
        node = pending.pop()
        if isinstance(node, _Def | ast.ClassDef | ast.Lambda):
            continue
        yield node
        pending.extend(ast.iter_child_nodes(node))


def _calls(node: ast.AST, names: set[str]) -> bool:
    """Whether ``node`` is a call of one of ``names``: ``f()`` or ``module.f()``."""
    return isinstance(node, ast.Call) and ast.unparse(node.func) in names


def _spellings(tree: ast.AST, module: str, members: set[str]) -> set[str]:
    """Every way this module can write ``members`` of ``module``, aliases included."""
    prefixes = {module, module.rpartition(".")[2]}
    names: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            prefixes |= {a.asname for a in node.names if a.name == module and a.asname}
        elif isinstance(node, ast.ImportFrom):
            source = node.module or ""
            for alias in node.names:
                if source == module and alias.name in members:
                    names.add(alias.asname or alias.name)
                elif f"{source}.{alias.name}" == module:
                    prefixes.add(alias.asname or alias.name)
    return names | {f"{prefix}.{name}" for prefix in prefixes for name in members}


def _private_skip_helpers(source: str) -> list[str]:
    """``name:line`` of each scope that pairs a reachability check with a skip.

    A declarative ``skipif(not can_connect(...))`` mark is not one: it is a
    harness call with no copied logic.
    """
    tree = ast.parse(source)
    module_nodes = list(_own_nodes(tree.body))
    probes = {"can_connect"} | _spellings(
        tree, "tests._alembic_harness", {"can_connect"}
    )
    skips = _spellings(tree, "pytest", {"skip", "fail"})
    flags = {
        target.id
        for node in module_nodes
        if isinstance(node, ast.Assign | ast.AnnAssign)
        and node.value is not None
        and any(_calls(child, probes) for child in ast.walk(node.value))
        for target in (node.targets if isinstance(node, ast.Assign) else [node.target])
        if isinstance(target, ast.Name)
    } | {
        # A small predicate, `def up(): return can_connect(...)`.
        node.name
        for node in tree.body
        if isinstance(node, _Def)
        and any(_calls(child, probes) for child in _own_nodes(node.body))
    }
    scopes = [("<module>", 1, module_nodes)] + [
        (node.name, node.lineno, list(_own_nodes(node.body)))
        for node in ast.walk(tree)
        if isinstance(node, _Def)
    ]
    return [
        f"{name}:{line}"
        for name, line, nodes in scopes
        if any(_calls(node, skips) for node in nodes)
        and any(
            _calls(node, probes)
            or (
                isinstance(node, ast.Name)
                and isinstance(node.ctx, ast.Load)
                and node.id in flags
            )
            for node in nodes
        )
    ]


def test_no_module_carries_its_own_live_database_skip() -> None:
    found = []
    for path in sorted(_TESTS.rglob("*.py")):
        source = path.read_text(encoding="utf-8")
        if path.name == _HARNESS or "can_connect" not in source:
            continue
        relative = path.relative_to(_TESTS).as_posix()
        found += [
            f"backend/tests/{relative}: {helper}"
            for helper in _private_skip_helpers(source)
        ]
    assert not found, (
        "these copy tests._alembic_harness.admin_url_or_skip(); call it instead:\n"
        + "\n".join(found)
    )


@pytest.mark.parametrize(
    ("snippet", "expected"),
    [
        pytest.param(
            """
            def _admin_url_or_skip():
                url = admin_database_url()
                if not can_connect(url):
                    pytest.skip("no Postgres")
                return url
            """,
            ["_admin_url_or_skip:1"],
            id="private helper",
        ),
        pytest.param(
            """
            _UP = can_connect(admin_database_url())

            @pytest.fixture
            def db():
                if not _UP:
                    pytest.skip("no Postgres")
            """,
            ["db:4"],
            id="through a module-level flag",
        ),
        pytest.param(
            """
            from pytest import skip
            _UP: bool = can_connect(admin_database_url())

            def db():
                if not _UP:
                    skip("no Postgres")
            """,
            ["db:4"],
            id="annotated flag, imported skip",
        ),
        pytest.param(
            """
            import pytest as pt
            from tests._alembic_harness import can_connect as cc

            def up():
                return cc(admin_database_url())

            def db():
                if not up():
                    pt.skip("no Postgres")
            """,
            ["db:7"],
            id="through a predicate, under aliases",
        ),
        pytest.param(
            """
            if not can_connect(admin_database_url()):
                pytest.skip("no Postgres", allow_module_level=True)
            """,
            ["<module>:1"],
            id="module body",
        ),
        pytest.param(
            """
            @pytest.mark.skipif(not can_connect(admin_database_url()), reason="no PG")
            def test_x():
                pytest.skip("for another reason")
            """,
            [],
            id="declarative mark",
        ),
        pytest.param(
            """
            def test_x():
                admin_url = admin_url_or_skip()
            """,
            [],
            id="the harness helper",
        ),
    ],
)
def test_the_skip_helper_detector(snippet: str, expected: list[str]) -> None:
    assert _private_skip_helpers(textwrap.dedent(snippet).strip()) == expected


# Each entry is `<module>:<def>`, with the reason `constraint_state` cannot serve it.
_CONSTRAINT_READERS_ALLOWED = {
    # Reads `confdelsetcols`, which exists only on Postgres 15 and later.
    "test_coord_computers_01_migration.py:_set_null_columns",
    # Reads a TEMP table's constraint, visible only to the connection that made it.
    "test_plan_library_11_followup_anchors_and_closure_migration.py:_model_defs",
}

_NAMED_CONSTRAINT = re.compile(
    r"\bconname(::\w+)?\s*(=|IN\b)|=\s*(\w+\.)?conname\b", re.IGNORECASE
)


def _is_fixture(node: _Def) -> bool:
    return any(
        re.search(r"\bfixture\b", ast.unparse(deco)) for deco in node.decorator_list
    )


def _strings(nodes: Iterable[ast.AST]) -> str:
    # A `;` between them, so that no pattern matches across two separate strings.
    return " ; ".join(
        node.value
        for node in nodes
        if isinstance(node, ast.Constant) and isinstance(node.value, str)
    )


def _private_constraint_readers(source: str) -> list[str]:
    """Names of helper defs whose SQL looks up a named ``pg_constraint`` row.

    The SQL is the helper's own strings and the module constants it names.
    """
    tree = ast.parse(source)
    constants = {
        ast.unparse(target): _strings(ast.walk(stmt.value))
        for stmt in tree.body
        if isinstance(stmt, ast.Assign | ast.AnnAssign) and stmt.value
        for target in (stmt.targets if isinstance(stmt, ast.Assign) else [stmt.target])
    }
    found = []
    for node in ast.walk(tree):
        if (
            not isinstance(node, _Def)
            or node.name.startswith("test")
            or _is_fixture(node)
        ):
            continue
        own = list(_own_nodes(node.body))
        used = {child.id for child in own if isinstance(child, ast.Name)}
        sql = " ; ".join([_strings(own), *(constants.get(name, "") for name in used)])
        if "pg_constraint" in sql and _NAMED_CONSTRAINT.search(sql):
            found.append(node.name)
    return found


def test_no_module_carries_its_own_named_constraint_reader() -> None:
    found = set()
    for path in sorted(_TESTS.rglob("*.py")):
        source = path.read_text(encoding="utf-8")
        if path.name == _HARNESS or "pg_constraint" not in source:
            continue
        relative = path.relative_to(_TESTS).as_posix()
        found |= {f"{relative}:{name}" for name in _private_constraint_readers(source)}
    assert not found - _CONSTRAINT_READERS_ALLOWED, (
        "these copy tests._alembic_harness.constraint_state(); call it instead, or "
        "allowlist a helper that never queries:\n"
        + "\n".join(sorted(found - _CONSTRAINT_READERS_ALLOWED))
    )
    assert not _CONSTRAINT_READERS_ALLOWED - found, (
        "these no longer read pg_constraint; delete their allowlist entries:\n"
        + "\n".join(sorted(_CONSTRAINT_READERS_ALLOWED - found))
    )


@pytest.mark.parametrize(
    ("snippet", "expected"),
    [
        pytest.param(
            """
            def _constraint_def(engine, name):
                return scalar(
                    engine,
                    "SELECT pg_get_constraintdef(oid) FROM pg_constraint "
                    "WHERE conname = :n",
                    n=name,
                )
            """,
            ["_constraint_def"],
            id="one name",
        ),
        pytest.param(
            """
            def _checks(engine):
                return rows(engine, "SELECT 1 FROM pg_constraint WHERE conname = ANY(:n)")
            """,
            ["_checks"],
            id="a set of names",
        ),
        pytest.param(
            """
            _SQL = text("SELECT 1 FROM pg_constraint WHERE conname::text = :n")

            def _has(engine, name):
                return scalar(engine, _SQL, n=name)
            """,
            ["_has"],
            id="SQL in a module constant",
        ),
        pytest.param(
            """
            def _has(engine, name):
                return scalar(engine, "SELECT 1 FROM pg_constraint c WHERE :n = c.conname")
            """,
            ["_has"],
            id="the name on the left",
        ),
        pytest.param(
            """
            def _all_constraints(engine, table):
                return rows(engine, "SELECT conname FROM pg_constraint WHERE conrelid = :t")
            """,
            [],
            id="every constraint of a table",
        ),
        pytest.param(
            """
            def _all(engine, oid):
                sql = f"SELECT conname FROM pg_constraint WHERE conrelid = {oid}"
                return {row["conname"] for row in rows(engine, sql)}
            """,
            [],
            id="every constraint of a table, by row key",
        ),
        pytest.param(
            """
            @pytest.mark.usefixtures("db")
            def _has(engine):
                return scalar(engine, "SELECT 1 FROM pg_constraint WHERE conname = 'c'")
            """,
            ["_has"],
            id="a usefixtures mark is not a fixture",
        ),
        pytest.param(
            """
            def test_x(engine):
                scalar(engine, "SELECT 1 FROM pg_constraint WHERE conname = 'c'")

            @pytest.fixture
            def ready(engine):
                scalar(engine, "SELECT 1 FROM pg_constraint WHERE conname = 'c'")
            """,
            [],
            id="a test body and a fixture",
        ),
        pytest.param(
            """
            def _definition(engine, name):
                state = constraint_state(engine, "t", name)
                return None if state is None else state.definition
            """,
            [],
            id="a wrapper over the harness reader",
        ),
    ],
)
def test_the_constraint_reader_detector(snippet: str, expected: list[str]) -> None:
    assert _private_constraint_readers(textwrap.dedent(snippet)) == expected
