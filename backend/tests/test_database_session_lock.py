"""Two pytest sessions never share one test database.

``conftest.test_engine`` creates every table when a session starts and drops them
all when it ends, so a second session on the same database loses its tables
halfway through. ``conftest.test_database_lock`` refuses the second session.

The test drives real child pytest sessions, all on a scratch database: if the
guard is missing, the tables that get dropped are never the parent session's own.
"""

from __future__ import annotations

import os
import subprocess
import sys
import time
from pathlib import Path
from typing import IO, Any

from sqlalchemy import create_engine, make_url, text

from tests._alembic_harness import admin_database_url, ephemeral_database

_BACKEND = Path(__file__).resolve().parents[1]
_PROBE_DIR_ENV = "QONTINUI_TEST_LOCK_PROBE_DIR"
_CHILD_TIMEOUT_SECS = 300
# Longer than the second child may take: the holder must not give up first.
_RELEASE_TIMEOUT_SECS = _CHILD_TIMEOUT_SECS + 60


def test_probe(test_engine: Any) -> None:
    """This session's tables exist; a held child checks again after its rival ran.

    With ``QONTINUI_TEST_LOCK_PROBE_DIR`` set, it reports ``ready`` and keeps the
    database until ``release`` appears, and only then looks for its tables.
    """
    probe_dir = os.environ.get(_PROBE_DIR_ENV)
    if probe_dir:
        (Path(probe_dir) / "ready").touch()
        release = Path(probe_dir) / "release"
        deadline = time.monotonic() + _RELEASE_TIMEOUT_SECS
        while not release.exists():
            assert time.monotonic() < deadline, "the parent never released the probe"
            time.sleep(0.1)

    engine = create_engine(admin_database_url())
    try:
        with engine.connect() as connection:
            table = connection.execute(
                text("SELECT to_regclass('auth.users')::text")
            ).scalar()
    finally:
        engine.dispose()
    assert table is not None, "auth.users was dropped while this session was running"


def _start_child(
    database_url: str, output: IO[str], probe_dir: Path | None = None
) -> subprocess.Popen[str]:
    env = {
        name: value
        for name, value in os.environ.items()
        if name not in ("PYTEST_ADDOPTS", _PROBE_DIR_ENV)
        and not name.startswith(("PYTEST_XDIST_", "COV_CORE_"))
    }
    env["QONTINUI_TEST_PG_DSN"] = database_url
    if probe_dir is not None:
        env[_PROBE_DIR_ENV] = str(probe_dir)
    return subprocess.Popen(
        [
            sys.executable,
            "-m",
            "pytest",
            f"{Path(__file__).resolve()}::test_probe",
            # pytest.ini's addopts carry --cov: a child would overwrite the
            # parent run's coverage data.
            "-o",
            "addopts=",
            "--no-cov",
            "-p",
            "no:cacheprovider",
        ],
        cwd=_BACKEND,
        env=env,
        stdout=output,
        stderr=subprocess.STDOUT,
        text=True,
    )


def _run_child(database_url: str, output_path: Path) -> tuple[int, str]:
    with output_path.open("w", encoding="utf-8") as output:
        child = _start_child(database_url, output)
        try:
            returncode = child.wait(timeout=_CHILD_TIMEOUT_SECS)
        finally:
            child.kill()
            child.wait()
    return returncode, output_path.read_text(encoding="utf-8", errors="replace")


def _wait_until_ready(child: subprocess.Popen[str], ready: Path, output: Path) -> None:
    deadline = time.monotonic() + _CHILD_TIMEOUT_SECS
    while not ready.exists():
        assert child.poll() is None and time.monotonic() < deadline, (
            f"the holding session never got the database (exit {child.poll()})\n"
            + output.read_text(encoding="utf-8", errors="replace")
        )
        time.sleep(0.1)


def test_a_second_session_on_a_held_database_stops_before_touching_it(
    test_engine: Any, tmp_path: Path
) -> None:
    holder_output = tmp_path / "holder.txt"
    # The parent holds its own database throughout, and the holder still starts:
    # sessions on different databases do not contend.
    with (
        ephemeral_database(admin_database_url(), "session_lock") as (_, database_url),
        holder_output.open("w", encoding="utf-8") as output,
    ):
        # --showlocals prints this on a failure; a SQLAlchemy URL masks its password.
        url = make_url(database_url)
        holder = _start_child(database_url, output, probe_dir=tmp_path)
        try:
            _wait_until_ready(holder, tmp_path / "ready", holder_output)

            returncode, refusal = _run_child(database_url, tmp_path / "second.txt")
            assert returncode == 4, refusal
            assert (
                f"test database {url.host}:{url.port or 5432}/{url.database} is in use "
                "by another pytest session (qontinui-web-pytest:"
            ) in refusal
            assert "ephemeral-db.sh start pgvector" in refusal
            password_printed = f":{url.password}@" in refusal
            assert not password_printed, "the refusal printed the database password"

            (tmp_path / "release").touch()
            holder_returncode = holder.wait(timeout=_CHILD_TIMEOUT_SECS)
        finally:
            holder.kill()
            holder.wait()
        assert holder_returncode == 0, holder_output.read_text(
            encoding="utf-8", errors="replace"
        )

        returncode, after = _run_child(database_url, tmp_path / "after.txt")
        assert returncode == 0, after
