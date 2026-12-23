"""Helpers for live migration walks live in ``_alembic_harness``, once.

Migration tests are written by copying the newest one, so a private helper
spreads: 73 modules carried their own "skip unless Postgres answers", and 55 of
them printed the database password. The harness owns that logic now
(``admin_url_or_skip``), and this ratchet holds the number of copies at zero.
"""

from __future__ import annotations

import ast
import textwrap
from collections.abc import Iterator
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
