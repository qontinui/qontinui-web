"""No backend test may put a database URL on a command line.

Every account of the machine can read the command line of every process, and a
test database's URL holds its password. ``tests/_alembic_harness.py`` runs
alembic without one: ``run_alembic(..., expect_success=False)`` also serves a
migration that has to refuse.

The check reads the source of each test and needs no database. It looks for
``db_url=`` in what a call that starts a process is given, directly or through
a variable of the same function.
"""

from __future__ import annotations

import ast
from pathlib import Path

TESTS = Path(__file__).resolve().parent

STARTS_A_PROCESS = {
    "subprocess": {"run", "Popen", "call", "check_call", "check_output"},
    "asyncio": {"create_subprocess_exec", "create_subprocess_shell"},
}


def _starters(tree: ast.Module) -> set[str]:
    """What this file calls them, such as ``subprocess.run``, ``sp.run`` or ``run``."""
    names: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for module in node.names:
                for function in STARTS_A_PROCESS.get(module.name, ()):
                    names.add(f"{module.asname or module.name}.{function}")
        elif isinstance(node, ast.ImportFrom) and node.level == 0:
            for imported in node.names:
                if imported.name in STARTS_A_PROCESS.get(node.module or "", ()):
                    names.add(imported.asname or imported.name)
    return names


def _holds_url(node: ast.AST) -> bool:
    return any(
        isinstance(part, ast.Constant)
        and isinstance(part.value, str)
        and "db_url=" in part.value
        for part in ast.walk(node)
    )


def _own_nodes(scope: ast.AST) -> list[ast.AST]:
    """The nodes of a module or function, without those of the functions in it."""
    found: list[ast.AST] = []
    todo = list(ast.iter_child_nodes(scope))
    while todo:
        node = todo.pop()
        found.append(node)
        if not isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef):
            todo.extend(ast.iter_child_nodes(node))
    return found


def _given(call: ast.Call) -> list[ast.expr]:
    return [*call.args, *(keyword.value for keyword in call.keywords)]


def _names_with_url(nodes: list[ast.AST]) -> set[str]:
    """The variables that hold ``db_url=``, also those built in steps."""
    values: list[tuple[str, ast.expr]] = []
    for node in nodes:
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name):
                    values.append((target.id, node.value))
        elif isinstance(node, ast.AnnAssign | ast.AugAssign):
            if isinstance(node.target, ast.Name) and node.value is not None:
                values.append((node.target.id, node.value))
        elif (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr in {"append", "extend", "insert"}
            and isinstance(node.func.value, ast.Name)
        ):
            values.extend((node.func.value.id, value) for value in _given(node))
    names: set[str] = set()
    while more := {n for n, value in values if _has_url(value, names)} - names:
        names |= more
    return names


def _has_url(node: ast.AST, names: set[str]) -> bool:
    return _holds_url(node) or any(
        isinstance(part, ast.Name) and part.id in names for part in ast.walk(node)
    )


def urls_on_command_lines(source: str) -> list[int]:
    """The lines of the calls that start a process with ``db_url=`` in an argument."""
    if "db_url=" not in source:
        return []
    tree = ast.parse(source)
    starters = _starters(tree)
    lines: list[int] = []
    for scope in ast.walk(tree):
        if not isinstance(scope, ast.Module | ast.FunctionDef | ast.AsyncFunctionDef):
            continue
        nodes = _own_nodes(scope)
        names = _names_with_url(nodes)
        lines += [
            node.lineno
            for node in nodes
            if isinstance(node, ast.Call)
            and ast.unparse(node.func) in starters
            and any(_has_url(argument, names) for argument in _given(node))
        ]
    return sorted(lines)


def test_no_backend_test_puts_a_database_url_on_a_command_line() -> None:
    files = sorted(TESTS.rglob("*.py"))
    assert len(files) > 100, f"only {len(files)} files below {TESTS}"
    found = [
        f"{path.relative_to(TESTS.parent)}:{line}"
        for path in files
        for line in urls_on_command_lines(path.read_text(encoding="utf-8"))
    ]
    assert not found, (
        "every account of the machine can read this command line, and the URL "
        "holds the database password. Use run_alembic of tests/_alembic_harness.py: "
        + ", ".join(found)
    )


def test_each_way_to_start_a_process_is_seen() -> None:
    call = '(["python", "-m", "alembic", "-x", f"db_url={url}", "upgrade", "head"])'
    for start in (
        "import subprocess\nsubprocess.run",
        "import subprocess\nsubprocess.Popen",
        "import subprocess\nsubprocess.call",
        "import subprocess\nsubprocess.check_call",
        "import subprocess\nsubprocess.check_output",
        "import subprocess as sp\nsp.run",
        "from subprocess import run\nrun",
        "from subprocess import check_output as out\nout",
        "import asyncio\nasyncio.create_subprocess_exec",
        "from asyncio import create_subprocess_shell\ncreate_subprocess_shell",
    ):
        assert urls_on_command_lines(start + call) == [2], start


def test_a_command_line_in_a_variable_is_seen() -> None:
    for build in (
        'command = ["alembic", "-x", f"db_url={url}"]',
        'command = ["alembic"]; command += ["-x", f"db_url={url}"]',
        'command = ["alembic"]; command.extend(["-x", f"db_url={url}"])',
        'command = ["alembic", "-x"]; command.append(f"db_url={url}")',
        'option = f"db_url={url}"; command = ["alembic", "-x", option]',
    ):
        source = (
            "import subprocess\n"
            "def up(url):\n"
            f"    {build}\n"
            "    subprocess.run([*command, 'upgrade', 'head'])\n"
            "def down():\n"
            "    command = ['alembic', 'downgrade', 'base']\n"
            "    subprocess.run(command)\n"
        )
        assert urls_on_command_lines(source) == [4], build


def test_what_starts_no_process_is_left_alone() -> None:
    source = (
        "import subprocess\n"
        "subprocess.CompletedProcess(args=['alembic', '-x', f'db_url={masked}'], returncode=1)\n"
        "run_alembic(root, 'db_url=x')\n"
    )
    assert urls_on_command_lines(source) == []
