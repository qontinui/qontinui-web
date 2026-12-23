"""``scripts/ci/export-backend-requirements.sh`` prints a file any machine can
``pip install -r``: no ``file://`` line, whatever ``poetry export`` writes.

``poetry`` is a stub here, so the test needs no export plugin and no network.
The lock the script reads is the committed ``backend/poetry.lock``, whose one
directory source is qontinui-schemas.
"""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

SCRIPT = (
    Path(__file__).resolve().parents[2]
    / "scripts"
    / "ci"
    / "export-backend-requirements.sh"
)
BASH = shutil.which("bash")
MARKER = ' ; python_version >= "3.12"'

pytestmark = pytest.mark.skipif(BASH is None, reason="runs the script under bash")


def _export(
    tmp_path: Path, exported: list[str], poetry_exit: int = 0
) -> subprocess.CompletedProcess[bytes]:
    """Run the script with a ``poetry`` that exports exactly ``exported``."""
    (tmp_path / "fixture.txt").write_text("\n".join(exported) + "\n", newline="\n")
    stub = tmp_path / "poetry"
    # The export's `-o <file>` is its last argument.
    stub.write_text(
        '#!/usr/bin/env bash\ncp "$(dirname "$0")/fixture.txt" "${@: -1}"\n'
        f"exit {poetry_exit}\n",
        newline="\n",
    )
    stub.chmod(0o755)
    env = {**os.environ, "PATH": f"{tmp_path}{os.pathsep}{os.environ['PATH']}"}
    assert BASH is not None
    return subprocess.run(
        [BASH, SCRIPT.as_posix()], env=env, capture_output=True, timeout=120
    )


@pytest.mark.parametrize(
    "directory_line",
    [
        f"-e file:///somewhere/qontinui-schemas{MARKER}",
        f"qontinui-schemas @ file:///somewhere/qontinui-schemas{MARKER}",
        f"qontinui_schemas @ file:///D:/somewhere/qontinui-schemas{MARKER}",
    ],
)
def test_a_directory_source_line_is_dropped_and_named(
    tmp_path: Path, directory_line: str
) -> None:
    kept = [f"certifi==2026.11.20{MARKER}", f"pyjwt==2.15.1{MARKER}"]

    result = _export(tmp_path, [kept[0], directory_line, kept[1]])

    assert result.returncode == 0, result.stderr
    # Bytes, so a CRLF ending written on Windows would show.
    assert result.stdout == "".join(f"{line}\n" for line in kept).encode()
    assert directory_line in result.stderr.decode()


@pytest.mark.parametrize(
    "exported",
    [
        pytest.param(
            [f"certifi==2026.11.20{MARKER}", "-e file:///somewhere/not-in-the-lock"],
            id="a-file-line-the-lock-does-not-explain",
        ),
        pytest.param([], id="nothing-exported"),
    ],
)
def test_an_export_it_cannot_make_portable_fails_with_no_output(
    tmp_path: Path, exported: list[str]
) -> None:
    result = _export(tmp_path, exported)

    assert result.returncode != 0
    assert result.stdout == b""
    assert b"refusing to export" in result.stderr


def test_a_failed_poetry_export_fails_the_script_with_no_output(tmp_path: Path) -> None:
    result = _export(tmp_path, [f"certifi==2026.11.20{MARKER}"], poetry_exit=3)

    assert result.returncode == 3
    assert result.stdout == b""
