"""How ``_alembic_harness`` asks whether the test Postgres is there.

About 250 modules turn ``can_connect(...)`` into a skip at import. So one wrong
or slow answer decides hundreds of tests, and in CI a False would be a green run
that tested nothing. No live database is needed here.
"""

from __future__ import annotations

import os
import secrets
import socket
import subprocess
import sys
import time
from collections.abc import Iterator

import pytest
from sqlalchemy.exc import OperationalError

from tests import _alembic_harness
from tests._alembic_harness import (
    admin_url_or_skip,
    backend_root,
    can_connect,
    connection_refusal,
)

pytestmark = pytest.mark.usefixtures("fresh_connection_answers")

_MARKED_MODULE = "tests/test_coord_wu_write_log_01_migration.py"


@pytest.fixture(autouse=True)
def _outside_ci(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)


@pytest.fixture
def silent_server() -> Iterator[int]:
    """A port that accepts connections and never says anything."""
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen(8)
        yield listener.getsockname()[1]


@pytest.fixture
def refused_port() -> Iterator[int]:
    """A port nothing listens on, held so that no one else takes it."""
    with socket.socket() as holder:
        holder.bind(("127.0.0.1", 0))
        yield holder.getsockname()[1]


def _url(port: int, password: str = "pw") -> str:
    return f"postgresql://probe:{password}@127.0.0.1:{port}/db"


class _Engines:
    """Stands in for ``create_engine``: counts connects and disposals."""

    def __init__(self, *failures: Exception) -> None:
        self.failures = list(failures)
        self.connects = 0
        self.disposed = 0

    def __call__(self, *_args: object, **_kwargs: object) -> _Engines:
        return self

    def connect(self) -> _Engines:
        self.connects += 1
        if self.failures:
            raise self.failures.pop(0)
        return self

    def __enter__(self) -> _Engines:
        return self

    def __exit__(self, *_exc: object) -> None:
        return None

    def execute(self, _statement: object) -> None:
        return None

    def dispose(self) -> None:
        self.disposed += 1


def _refused() -> OperationalError:
    return OperationalError("SELECT 1", {}, Exception("refused"))


def _use(monkeypatch: pytest.MonkeyPatch, *failures: Exception) -> _Engines:
    engines = _Engines(*failures)
    monkeypatch.setattr(_alembic_harness, "create_engine", engines)
    return engines


def test_a_refused_port_is_false(refused_port: int) -> None:
    assert can_connect(_url(refused_port)) is False


@pytest.mark.parametrize("refusals", [0, 1, 2])
def test_the_engine_is_disposed_whatever_the_answer(
    monkeypatch: pytest.MonkeyPatch, refusals: int
) -> None:
    engines = _use(monkeypatch, *(_refused() for _ in range(refusals)))
    assert can_connect(_url(1)) is (refusals < 2)
    assert engines.disposed == 1


def test_a_server_that_never_answers_is_given_up_on(
    silent_server: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    # libpq rounds a timeout below 2 s up to 2.
    monkeypatch.setattr(_alembic_harness, "_CONNECT_TIMEOUT_SECS", 2)
    started = time.monotonic()
    assert can_connect(_url(silent_server)) is False
    # Two attempts, and room for a busy machine. Without a limit it never returns.
    assert time.monotonic() - started < 30


def test_the_second_attempt_decides(monkeypatch: pytest.MonkeyPatch) -> None:
    engines = _use(monkeypatch, _refused())
    assert can_connect(_url(1)) is True
    assert engines.connects == 2


def test_the_answer_is_remembered_per_url(monkeypatch: pytest.MonkeyPatch) -> None:
    engines = _use(monkeypatch)
    assert can_connect(_url(1)) and can_connect(_url(1))
    assert engines.connects == 1
    assert can_connect(_url(2))
    assert engines.connects == 2


def test_an_error_that_is_not_the_servers_answer_surfaces(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    engines = _use(monkeypatch, TypeError("a harness bug"))
    with pytest.raises(TypeError, match="a harness bug"):
        can_connect(_url(1))
    assert engines.disposed == 1


def test_in_ci_a_missing_database_is_an_error_for_both_callers(
    monkeypatch: pytest.MonkeyPatch, refused_port: int
) -> None:
    password = secrets.token_hex(12)
    url = _url(refused_port, password)
    monkeypatch.setenv("DATABASE_URL", url)
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    messages = []
    for ask in (lambda: can_connect(url), admin_url_or_skip):
        with pytest.raises(RuntimeError) as caught:
            ask()
        messages.append(str(caught.value))
    assert messages[0] == messages[1]
    leaked = password in messages[0]
    assert not leaked
    assert f"probe:***@127.0.0.1:{refused_port}/db" in messages[0]
    refusal = connection_refusal(url)
    assert refusal and refusal in messages[0]


@pytest.mark.parametrize("in_ci", [True, False])
def test_a_marked_module_does_not_pass_in_ci_without_its_database(
    refused_port: int, in_ci: bool
) -> None:
    password = secrets.token_hex(12)
    env = {k: v for k, v in os.environ.items() if k != "PYTEST_ADDOPTS"}
    env["QONTINUI_TEST_PG_DSN"] = _url(refused_port, password)
    env["PYTHONIOENCODING"] = "utf-8"
    if in_ci:
        env["GITHUB_ACTIONS"] = "true"
    run = subprocess.run(
        [sys.executable, "-m", "pytest", _MARKED_MODULE, "--collect-only", "-q"]
        + ["-p", "no:cacheprovider", "--no-cov"],
        cwd=backend_root(),
        env=env,
        capture_output=True,
        encoding="utf-8",
        errors="replace",
        timeout=600,
    )
    output = run.stdout + run.stderr
    leaked = password in output
    assert not leaked
    if in_ci:
        assert run.returncode != 0
        assert "so this is a broken CI database" in output
    else:
        assert run.returncode == 0, output[-2000:]
