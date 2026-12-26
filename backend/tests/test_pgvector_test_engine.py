"""``conftest.pgvector_test_engine``: a missing database skips locally, fails in CI.

Nine memory suites carried a private probe that skipped everywhere, so a broken CI
database left their contracts unchecked behind a green run.
"""

from __future__ import annotations

import ast
import secrets
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from tests import conftest

_TESTS = Path(__file__).resolve().parent
_OUTCOMES = [
    pytest.param(None, pytest.skip.Exception, id="local"),
    pytest.param("true", pytest.fail.Exception, id="ci"),
]


@pytest.fixture
def password(monkeypatch: pytest.MonkeyPatch) -> str:
    """A random password in ``TEST_DATABASE_URL``, on a port nothing listens on."""
    value = secrets.token_hex(12)
    monkeypatch.setattr(
        conftest,
        "TEST_DATABASE_URL",
        f"postgresql+asyncpg://probe:{value}@127.0.0.1:1/probe_db",
    )
    return value


def _refusal(
    monkeypatch: pytest.MonkeyPatch,
    github_actions: str | None,
    outcome: type[BaseException],
) -> tuple[str, list[str]]:
    """The reason the engine was refused, and the fixtures requested before that."""
    if github_actions is None:
        monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    else:
        monkeypatch.setenv("GITHUB_ACTIONS", github_actions)
    requested: list[str] = []
    request: Any = SimpleNamespace(getfixturevalue=requested.append)
    # Both are caught, because a skip that escaped would skip this test, not fail it.
    with pytest.raises((pytest.skip.Exception, pytest.fail.Exception)) as caught:
        next(conftest.pgvector_test_engine(request, ["SELECT 1"]))
    assert caught.type is outcome
    return str(caught.value), requested


@pytest.mark.parametrize(("github_actions", "outcome"), _OUTCOMES)
def test_an_unreachable_database(
    monkeypatch: pytest.MonkeyPatch,
    password: str,
    github_actions: str | None,
    outcome: type[BaseException],
) -> None:
    reason, requested = _refusal(monkeypatch, github_actions, outcome)
    # Compared as a boolean, so a failure here does not print the password.
    leaked = password in reason
    assert not leaked
    assert "test PostgreSQL unavailable" in reason
    assert "probe:***@127.0.0.1:1/probe_db" in reason
    assert requested == []


@pytest.mark.parametrize(("github_actions", "outcome"), _OUTCOMES)
def test_a_database_without_pgvector(
    monkeypatch: pytest.MonkeyPatch,
    password: str,
    github_actions: str | None,
    outcome: type[BaseException],
) -> None:
    def run_sql(_engine: object, statements: list[str]) -> None:
        if "EXTENSION" in statements[0]:
            # A driver error that quotes the URL it was given.
            raise RuntimeError(f"no vector on {conftest.TEST_DATABASE_URL}")

    monkeypatch.setattr(conftest, "_run_sql", run_sql)
    reason, requested = _refusal(monkeypatch, github_actions, outcome)
    leaked = password in reason
    assert not leaked
    assert "pgvector unavailable" in reason
    assert "RuntimeError: no vector on" in reason
    # The lock comes before the first DDL.
    assert requested == ["test_database_lock"]


def _private_probes(source: str) -> list[str]:
    """Functions that both use ``TEST_DATABASE_URL`` and call a ``skip``."""
    return [
        node.name
        for node in ast.walk(ast.parse(source))
        if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef)
        and any(
            (isinstance(child, ast.Name) and child.id == "TEST_DATABASE_URL")
            or (isinstance(child, ast.Attribute) and child.attr == "TEST_DATABASE_URL")
            for child in ast.walk(node)
        )
        and any(
            isinstance(child, ast.Call)
            and ast.unparse(child.func).rpartition(".")[2] == "skip"
            for child in ast.walk(node)
        )
    ]


def test_no_module_probes_the_test_database_itself() -> None:
    found = [
        f"{path.relative_to(_TESTS).as_posix()}: {name}"
        for path in sorted(_TESTS.rglob("*.py"))
        if path.name != "conftest.py"
        and "TEST_DATABASE_URL" in (source := path.read_text(encoding="utf-8"))
        for name in _private_probes(source)
    ]
    assert not found, (
        "these copy tests.conftest.pgvector_test_engine(); call it instead:\n"
        + "\n".join(found)
    )


def test_the_private_probe_detector() -> None:
    assert _private_probes(
        "def memory_engine():\n"
        "    engine = create_async_engine(TEST_DATABASE_URL)\n"
        "    try:\n"
        "        probe(engine)\n"
        "    except Exception as exc:\n"
        "        pytest.skip(str(exc))\n"
    ) == ["memory_engine"]
    assert (
        _private_probes("def engine():\n    return connect(TEST_DATABASE_URL)\n") == []
    )
