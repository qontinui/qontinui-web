"""Backend tests ignore the coord address of the shell that runs them.

A runner session exports the production coord URL and a developer's ``.env`` can
name it too. Each case runs in its own process, because settings load once, at
import.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

_BACKEND = Path(__file__).resolve().parents[1]

_FROM_SHELL = "https://from-shell.invalid"
_FROM_DOTENV = "https://from-dotenv.invalid"

_REPORT = """
import json, os
from app.core.config import settings
names = ["COORD_URL", "COORD_DEVICE_URL", "COORD_ADMIN_SECRET"]
print(json.dumps({
    "settings": {n: getattr(settings, n) for n in names},
    "env": {n: os.environ.get(n) for n in ["COORD_HTTP_URL", "RUNNER_DATABASE_URL"]},
}))
"""


@pytest.fixture
def dotenv_dir(tmp_path: Path) -> Path:
    """A working directory whose ``.env`` names another coord."""
    (tmp_path / ".env").write_text(
        f"COORD_URL={_FROM_DOTENV}\nCOORD_DEVICE_URL={_FROM_DOTENV}\n"
    )
    return tmp_path


def _child_env(extra: dict[str, str]) -> dict[str, str]:
    inherited = {
        k: v
        for k, v in os.environ.items()
        if not k.startswith("COORD_") and k not in {"RUNNER_DATABASE_URL", "TESTING"}
    }
    return {**inherited, "PYTHONPATH": str(_BACKEND), **extra}


def _run(program: str, cwd: Path, extra: dict[str, str]) -> dict[str, dict[str, str]]:
    # No local here holds the environment: pytest prints locals on a failure.
    done = subprocess.run(
        [sys.executable, "-c", program],
        cwd=cwd,
        env=_child_env(extra),
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert done.returncode == 0, done.stderr[-2000:]
    report: dict[str, dict[str, str]] = json.loads(done.stdout.splitlines()[-1])
    return report


def test_the_shell_and_dotenv_do_not_reach_test_settings(dotenv_dir: Path) -> None:
    report = _run(
        "import tests.conftest\n" + _REPORT,
        dotenv_dir,
        {
            "COORD_URL": _FROM_SHELL,
            "COORD_HTTP_URL": _FROM_SHELL,
            "COORD_DEVICE_URL": _FROM_SHELL,
            "COORD_ADMIN_SECRET": "from-shell",
            "RUNNER_DATABASE_URL": "postgresql://from-shell.invalid/db",
        },
    )
    assert report == {
        "settings": {
            "COORD_URL": "http://localhost:9870",
            "COORD_DEVICE_URL": None,
            "COORD_ADMIN_SECRET": None,
        },
        "env": {"COORD_HTTP_URL": None, "RUNNER_DATABASE_URL": None},
    }


def test_outside_a_test_run_dotenv_is_still_read(dotenv_dir: Path) -> None:
    report = _run(_REPORT, dotenv_dir, {"ENVIRONMENT": "development"})
    assert report["settings"]["COORD_URL"] == _FROM_DOTENV
    assert report["settings"]["COORD_DEVICE_URL"] == _FROM_DOTENV
