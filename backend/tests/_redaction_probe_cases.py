"""Cases that print a database URL every way pytest renders one.

Not collected by a normal run, because the name does not match ``test_*.py``.
``test_dsn_redaction.py`` runs this file in a subprocess with a random password
and asserts that the password is in none of the output.
"""

from __future__ import annotations

import asyncio
import os
import subprocess
import warnings
from collections.abc import Callable

import asyncpg
import psycopg2
import pytest

_DSN = os.environ["QONTINUI_REDACTION_PROBE_DSN"]
_PASSWORD = _DSN.split(":")[2].split("@")[0]


@pytest.fixture(scope="session", autouse=True)
def booted_app() -> None:
    """Overrides conftest's app boot, which these cases do not need."""


def test_a_failure_shows_the_url() -> None:
    # One test, because only a failing test's locals and output are printed.
    url = _DSN
    completed = subprocess.CompletedProcess(args=["alembic", url], returncode=0)
    print(f"connecting to {url}")
    print(f"only the end of it: ...{_PASSWORD[-10:]}")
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


@pytest.mark.parametrize("case", [pytest.param(1, id=_PASSWORD)])
def test_an_id_shows_the_password(case: int) -> None:
    assert case == 2


def test_a_subtest_shows_the_url(subtests: pytest.Subtests) -> None:
    # pytest adds the message, arguments and output after the report hooks ran.
    with subtests.test(f"message {_DSN}", url=_DSN):
        print(f"printed in a subtest: {_DSN}")
        assert not _DSN


def test_properties_show_the_url(
    record_property: Callable[[str, object], None],
) -> None:
    record_property("text", _DSN)
    record_property("list", [_DSN])


def test_a_warning_shows_the_url() -> None:
    warnings.warn(f"warned about {_DSN}", stacklevel=1)
