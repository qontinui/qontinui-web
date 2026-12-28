"""deploy-frontend.yml's decisions, run from the workflow file itself.

The steps are extracted from the YAML and executed with stand-in ``docker``,
``sudo`` and smoke commands, so what is tested is the text that deploys.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = yaml.safe_load(
    (ROOT / ".github/workflows/deploy-frontend.yml").read_text(encoding="utf-8")
)
JOB = WORKFLOW["jobs"]["deploy"]
STEPS = {step["name"]: step for step in JOB["steps"]}
NEW = "a" * 40
OLD = "b" * 40


def _bash() -> str | None:
    if os.name != "nt":
        return shutil.which("bash")
    # Not System32's WSL launcher, which cannot see this checkout's paths.
    for base in (os.environ.get("ProgramFiles", r"C:\Program Files"),):
        candidate = Path(base) / "Git/bin/bash.exe"
        if candidate.exists():
            return str(candidate)
    return None


BASH = _bash()
pytestmark = pytest.mark.skipif(BASH is None, reason="needs bash")


def run(step: str, tmp_path: Path, stubs: str, **env: str):
    """Run one step's script with ``stubs`` (shell functions) in front of it."""
    assert BASH is not None
    script = tmp_path / "step.sh"
    script.write_text(f"{stubs}\n{STEPS[step]['run']}", encoding="utf-8", newline="\n")
    names = ("GITHUB_OUTPUT", "GITHUB_ENV", "GITHUB_STEP_SUMMARY", "CALLS")
    files = {name: tmp_path / name for name in names}
    for file in files.values():
        file.write_text("", encoding="utf-8")
    result = subprocess.run(
        [BASH, "-e", script.as_posix()],
        cwd=tmp_path,
        env={
            **os.environ,
            "IMAGE": JOB["env"]["IMAGE"],
            "DEPLOY": JOB["env"]["DEPLOY"],
            "HOST_LOGS": "the host logs",
            "SMOKE_BASE_URL": "https://qontinui.io",
            "SMOKE_ENV_FILE": JOB["env"]["SMOKE_ENV_FILE"],
            "DEPLOY_SHA": NEW,
            **{name: file.as_posix() for name, file in files.items()},
            **env,
        },
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=120,
    )
    text = {name: file.read_text(encoding="utf-8") for name, file in files.items()}
    return result.returncode, result.stdout + result.stderr, text


def stubs(*, serving: str = NEW, kept: bool = False, deploy_rc: int = 0) -> str:
    return f"""
docker() {{
  echo "docker $*" >> "$CALLS"
  case "$1 $2" in
    "inspect -f") echo "qontinui-prod-frontend:{serving}" ;;
    "image inspect") return {0 if kept else 1} ;;
  esac
}}
sudo() {{ echo "sudo $*" >> "$CALLS"; return {deploy_rc}; }}
"""


@pytest.mark.parametrize("rc", [0, 1, 2, 3])
def test_deploy_reports_the_exit_code_and_what_served_before(tmp_path, rc):
    code, _, files = run("Deploy on Nilan", tmp_path, stubs(serving=OLD, deploy_rc=rc))
    assert code == (0 if rc == 0 else 1)
    assert f"previous={OLD}" in files["GITHUB_OUTPUT"]
    assert f"rc={rc}" in files["GITHUB_OUTPUT"]


ROLLBACK = "Roll back"


def test_a_failed_smoke_puts_the_previous_build_back(tmp_path):
    code, _, files = run(
        ROLLBACK, tmp_path, stubs(), PREVIOUS=OLD, ROLLBACK_MODE="false"
    )
    assert f"sudo -n {JOB['env']['DEPLOY']} frontend {OLD}" in files["CALLS"]
    assert f"state=Rolled back to {OLD}" in files["GITHUB_OUTPUT"]
    assert code == 1, "the run stays red after a rollback"


@pytest.mark.parametrize(
    ("kwargs", "previous", "mode", "says"),
    [
        ({"serving": OLD}, OLD, "false", "Not rolled back"),
        ({}, OLD, "true", "STILL LIVE"),
        ({}, "", "false", "no previous image"),
        ({}, NEW, "false", "no previous image"),
    ],
    ids=["superseded", "already-a-rollback", "first-deploy", "same-commit"],
)
def test_no_rollback_is_loud_and_changes_nothing(
    tmp_path, kwargs, previous, mode, says
):
    code, output, files = run(
        ROLLBACK, tmp_path, stubs(**kwargs), PREVIOUS=previous, ROLLBACK_MODE=mode
    )
    assert code == 1
    assert says in files["GITHUB_OUTPUT"]
    assert "::error::" in output
    assert "sudo" not in files["CALLS"]


def test_a_rebuild_of_the_serving_commit_rolls_back_to_the_kept_image(tmp_path):
    _, _, files = run(
        ROLLBACK, tmp_path, stubs(kept=True), PREVIOUS=NEW, ROLLBACK_MODE="false"
    )
    image = JOB["env"]["IMAGE"]
    assert f"docker tag {image}-pre-rebuild:{NEW} {image}:{NEW}" in files["CALLS"]
    assert f"frontend {NEW}" in files["CALLS"]


def test_only_a_known_bad_build_reaches_the_rollback():
    assert STEPS[ROLLBACK]["if"] == (
        "${{ failure() && (steps.smoke.outputs.rc == '1' || "
        "(steps.deploy.outputs.rc == '1' && "
        "steps.deploy.outputs.previous == env.DEPLOY_SHA)) }}"
    )


def test_a_skipped_signed_in_smoke_is_named_in_the_summary(tmp_path):
    env = {"DEPLOY_RC": "0", "BUILD": "expected", "PUBLIC": "clean"}
    _, output, files = run(
        "Summarize", tmp_path, "", AUTHED="skipped", ROLLBACK_STATE="", **env
    )
    assert "SKIPPED, not a pass" in files["GITHUB_STEP_SUMMARY"]
    assert "::warning::" in output

    _, output, files = run(
        "Summarize", tmp_path, "", AUTHED="clean", ROLLBACK_STATE="", **env
    )
    assert "SKIPPED" not in files["GITHUB_STEP_SUMMARY"]
    assert "::warning::" not in output


def test_a_skipped_signed_in_smoke_does_not_close_the_issue():
    condition = STEPS["Close the open bad-deploy issue"]["if"]
    assert "steps.smoke.outputs.authed == 'clean'" in condition


@pytest.mark.parametrize(
    "origin",
    ["https://evil.example", "http://qontinui.io", "https://qontinui.io.evil.example"],
)
def test_the_smoke_origin_must_be_ours(tmp_path, origin):
    code, _, files = run(
        "Pick the commit to deploy",
        tmp_path,
        stubs(),
        SMOKE_BASE_URL=origin,
        GITHUB_SHA=NEW,
        ROLLBACK="false",
        SOURCE="",
    )
    assert code == 1
    assert files["GITHUB_ENV"] == ""


def test_the_skip_check_covers_every_push_path():
    paths = WORKFLOW[True]["push"]["paths"]  # YAML 1.1 reads the key `on` as True
    script = STEPS["Skip if a newer deploy-relevant commit is on main"]["run"]
    assert paths == ["frontend/**", ".github/workflows/deploy-frontend.yml"]
    for path in paths:
        assert f'"{path.removesuffix("**")}"' in script


def test_coords_rollback_dispatch_sends_only_declared_inputs():
    declared = WORKFLOW[True]["workflow_dispatch"]["inputs"]
    assert {
        "rollback",
        "source_image_or_commit",
        "target_environment",
        "correlation_id",
        "dispatch_id",
    } <= set(declared)
    assert re.search(r"\[dispatch:\{0\}\]", WORKFLOW["run-name"])
