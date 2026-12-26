"""Cases that stop the whole pytest run with a database URL in the message.

Not collected by a normal run, because the name does not match ``test_*.py``.
``test_dsn_redaction.py`` runs each case on its own in a subprocess, because
neither lets another test run after it.
"""

from __future__ import annotations

import os

import pytest

_DSN = os.environ["QONTINUI_REDACTION_PROBE_DSN"]


@pytest.fixture(scope="session", autouse=True)
def booted_app() -> None:
    """Overrides conftest's app boot, which these cases do not need."""


def test_exit() -> None:
    pytest.exit(f"exiting: {_DSN}")


def test_stop(request: pytest.FixtureRequest) -> None:
    request.session.shouldstop = f"stopping: {_DSN}"


def test_fail(request: pytest.FixtureRequest) -> None:
    request.session.shouldfail = f"failing: {_DSN}"


class _FailingHook:
    def pytest_runtest_logreport(self) -> None:
        raise RuntimeError(f"hook failed: {_DSN}")


def test_internal_error(request: pytest.FixtureRequest) -> None:
    request.config.pluginmanager.register(_FailingHook())
