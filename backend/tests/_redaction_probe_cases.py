"""Cases that print a database URL every way pytest renders one.

Not collected by a normal run, because the name does not match ``test_*.py``.
``test_dsn_redaction.py`` runs this file in a subprocess with a random password
and asserts that the password is in none of the output.
"""

from __future__ import annotations

import asyncio
import os
import subprocess

import asyncpg
import psycopg2
import pytest

_DSN = os.environ["QONTINUI_REDACTION_PROBE_DSN"]


@pytest.fixture(scope="session", autouse=True)
def booted_app() -> None:
    """Overrides conftest's app boot, which these cases do not need."""


def test_a_failure_shows_the_url() -> None:
    # One test, because only a failing test's locals and output are printed.
    url = _DSN
    completed = subprocess.CompletedProcess(args=["alembic", url], returncode=0)
    print(f"connecting to {url}")
    assert url == "another value", completed


def test_a_failed_psycopg2_connection() -> None:
    # The driver's frames hold the password as a dict entry; `password` is a local.
    kwargs = psycopg2.extensions.parse_dsn(_DSN)
    password = kwargs.pop("password")
    psycopg2.connect(password=password, **kwargs)


def test_a_failed_asyncpg_connection() -> None:
    asyncio.run(asyncpg.connect(_DSN))


def test_a_skip_reason_shows_the_url() -> None:
    pytest.skip(f"no Postgres at {_DSN}")


def test_an_xfail_reason_shows_the_url() -> None:
    pytest.xfail(f"no Postgres at {_DSN}")
