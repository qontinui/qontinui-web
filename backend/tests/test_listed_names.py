"""A shard refuses a test whose name changed: ``_listed_names.py`` and its wiring.

The end-to-end cases list a small suite the way the job does, and then run it. Each
is a child pytest session with a conftest written here, not the backend's own.
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
from pathlib import Path, PurePosixPath
from types import SimpleNamespace
from typing import Any

import pytest
import yaml

from tests import conftest
from tests._listed_names import refuse_changed_names

BACKEND = Path(__file__).resolve().parents[1]
WORKFLOW = BACKEND.parent / ".github" / "workflows" / "backend-ci.yml"

LISTED = {
    "plain": "tests/test_a.py::TestA::test_plain",
    "blanks": "tests/test_a.py::TestA::test_case[two  words ]",
    "quotes": """tests/test_a.py::TestA::test_case[it's "quoted"]""",
    "escapes": r"tests/test_a.py::TestA::test_case[line\nbreak\x00\xe4]",
    "colons": "tests/test_a.py::TestA::test_case[a::b]",
}
CHANGED = "tests/test_a.py::TestA::test_case[7c9e6679]"

CONFTEST = """
from tests._listed_names import refuse_changed_names


def pytest_collection_finish(session):
    refuse_changed_names(session)
"""
SUITE = r"""
import uuid

import pytest


@pytest.mark.parametrize(
    "value",
    ["two  words ", "it's \"quoted\"", "line\nbreak\x00\u00e4", "a::b", "", {last}],
)
def test_case(value):
    pass
"""


@pytest.fixture
def listed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A job's list of its suite, and the variable that names it."""
    path = tmp_path / "collected-nodeids.txt"
    path.write_text(
        "\n".join([*LISTED.values(), "", "5 tests collected in 0.01s", ""]),
        encoding="utf-8",
    )
    monkeypatch.setenv("COLLECTED_NODEIDS", str(path))


def _session(*nodeids: str) -> Any:
    return SimpleNamespace(items=[SimpleNamespace(nodeid=nodeid) for nodeid in nodeids])


# --- the rule --------------------------------------------------------------


@pytest.mark.usefixtures("listed")
@pytest.mark.parametrize("nodeid", LISTED.values(), ids=LISTED)
def test_a_listed_name_passes_without_the_rest_of_the_list(nodeid: str) -> None:
    refuse_changed_names(_session(nodeid))


@pytest.mark.usefixtures("listed")
def test_a_name_that_is_not_listed_stops_the_run_and_is_named() -> None:
    with pytest.raises(pytest.UsageError) as stop:
        refuse_changed_names(_session(*LISTED.values(), CHANGED))
    summary, *named = str(stop.value).splitlines()
    assert summary.startswith("1 test(s) changed their name")
    assert named == [f"  {CHANGED}"]


@pytest.mark.usefixtures("listed")
def test_a_file_that_is_not_listed_passes() -> None:
    refuse_changed_names(_session("tests/_probe_cases.py::TestA::test_case[new]"))


@pytest.mark.parametrize("value", [None, ""], ids=["unset", "empty"])
def test_a_run_without_the_variable_passes(
    monkeypatch: pytest.MonkeyPatch, value: str | None
) -> None:
    monkeypatch.delenv("COLLECTED_NODEIDS", raising=False)
    if value is not None:
        monkeypatch.setenv("COLLECTED_NODEIDS", value)
    refuse_changed_names(_session(CHANGED))


# --- end to end ------------------------------------------------------------


def _job_step(name: str) -> dict[str, Any]:
    """A step of the job that runs the suite, with the directory it works in."""
    job = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))["jobs"]["test"]
    (step,) = [step for step in job["steps"] if step.get("name") == name]
    return {**job["defaults"]["run"], **step}


def _list_command() -> re.Match[str]:
    """The flags the job lists its suite with, and the file it writes."""
    command = re.search(
        r"pytest tests/ (?P<flags>--collect-only [^>\n]+) > (?P<file>[^\s;]+)",
        _job_step("Collect the test suite")["run"],
    )
    assert command, "the list step no longer has the form this test reads"
    return command


def _pytest(
    project: Path, *args: str, **variables: str
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-m", "pytest", *args],
        cwd=project,
        # Not the whole environment: it holds passwords, and a failure prints locals.
        env={
            **{k: os.environ[k] for k in ("PATH", "SYSTEMROOT") if k in os.environ},
            "PYTHONPATH": str(BACKEND),
            **variables,
        },
        capture_output=True,
        encoding="utf-8",
        errors="replace",
        timeout=300,
    )


def _list_then_run(project: Path, last: str) -> subprocess.CompletedProcess[str]:
    """List a suite, then run it in a new session, as a shard does."""
    (project / "pytest.ini").write_text("[pytest]\n")
    (project / "conftest.py").write_text(CONFTEST)
    (project / "test_suite.py").write_text(SUITE.format(last=last))
    listing = _pytest(project, *_list_command()["flags"].split())
    assert listing.returncode == 0, listing.stdout + listing.stderr
    names = project / "collected-nodeids.txt"
    names.write_text(listing.stdout, encoding="utf-8")
    return _pytest(project, COLLECTED_NODEIDS=str(names))


def test_a_random_name_ends_the_run_with_exit_4(tmp_path: Path) -> None:
    run = _list_then_run(tmp_path, "str(uuid.uuid4())")
    assert run.returncode == 4, run.stdout + run.stderr
    assert "1 test(s) changed their name" in run.stderr
    assert re.search(r"\n  test_suite\.py::test_case\[[0-9a-f-]{36}\]\n", run.stderr)


def test_a_fixed_name_runs_although_its_value_is_random(tmp_path: Path) -> None:
    run = _list_then_run(tmp_path, 'pytest.param(str(uuid.uuid4()), id="uuid")')
    assert run.returncode == 0, run.stdout + run.stderr
    assert "6 passed" in run.stdout


# --- the wiring ------------------------------------------------------------


@pytest.mark.usefixtures("listed")
def test_the_hook_of_the_backend_conftest_refuses_a_changed_name() -> None:
    with pytest.raises(pytest.UsageError, match="changed their name"):
        conftest.pytest_collection_finish(_session(CHANGED))


def test_a_shard_reads_the_list_that_its_job_wrote() -> None:
    directory = _job_step("Collect the test suite")["working-directory"]
    written = PurePosixPath(directory, _list_command()["file"])
    env = _job_step("Run tests with coverage")["env"]
    assert env.get("COLLECTED_NODEIDS") == "${{ github.workspace }}/" + str(written)
