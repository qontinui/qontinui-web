"""CI reads public sibling repos with the job's token, and tries again.

GitHub at times refuses anonymous git reads from the self-hosted runners, which
failed two production deploys on 2026-12-31. ``.github/scripts/github-git.sh``
is the one way the self-hosted jobs clone, fetch or list a github.com repo.
"""

import base64
import os
import re
import subprocess
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / ".github/scripts/github-git.sh"
SELF_HOSTED = [
    "deploy-web.yml",
    "memory-recall-eval.yml",
    "migration-reversal.yml",
    "spec-ci.yml",
    "style-gate.yml",
]
# A read of github.com by URL, or a fetch in a clone that an earlier line made.
_BARE_READ = re.compile(
    r"(?<![\w.-])git (?:-C \S+ )?(?:(?:clone|ls-remote)\b.*github\.com|fetch\b)"
)
_TOKEN = "${{ github.token }}"

# Fails until the file `left` counts down to 0, and records what it was given.
FAKE_GIT = """#!/usr/bin/env bash
echo "$*" >> "$STATE/calls"
env | grep '^GIT_' | sort > "$STATE/env"
left=$(cat "$STATE/left")
if [ "$left" -gt 0 ]; then
  echo $((left - 1)) > "$STATE/left"
  echo partial
  echo "fatal: could not read Username for 'https://github.com'" >&2
  exit 128
fi
echo answer
"""


def _run(
    tmp_path: Path, failures: int, *args: str, **env: str
) -> subprocess.CompletedProcess[str]:
    git = tmp_path / "bin/git"
    git.parent.mkdir()
    git.write_text(FAKE_GIT)
    git.chmod(0o755)
    (tmp_path / "left").write_text(str(failures))
    base = {k: v for k, v in os.environ.items() if not k.startswith(("GIT", "GH_"))}
    return subprocess.run(
        ["bash", str(SCRIPT), *args],
        env={
            **base,
            "PATH": f"{git.parent}:{base['PATH']}",
            "STATE": str(tmp_path),
            "GITHUB_GIT_RETRY_DELAY": "0",
            **env,
        },
        capture_output=True,
        text=True,
        timeout=30,
    )


def _calls(tmp_path: Path) -> list[str]:
    return (tmp_path / "calls").read_text().splitlines()


def test_a_refused_read_is_tried_again_and_only_the_good_answer_is_printed(
    tmp_path: Path,
) -> None:
    result = _run(tmp_path, 3, "ls-remote", "https://github.com/o/r.git")
    assert (result.returncode, result.stdout) == (0, "answer\n")
    assert _calls(tmp_path) == ["ls-remote https://github.com/o/r.git"] * 4


def test_the_last_failure_keeps_gits_exit_code_and_prints_nothing(
    tmp_path: Path,
) -> None:
    result = _run(tmp_path, 9, "clone", "https://github.com/o/r.git")
    assert (result.returncode, result.stdout) == (128, "")
    assert len(_calls(tmp_path)) == 4
    assert "could not read Username" in result.stderr


def test_the_token_reaches_git_by_environment_only(tmp_path: Path) -> None:
    result = _run(tmp_path, 0, "clone", "u", GH_TOKEN="s3cret", GITHUB_ACTIONS="true")
    encoded = base64.b64encode(b"x-access-token:s3cret").decode()
    env = (tmp_path / "env").read_text()
    assert "GIT_CONFIG_KEY_0=http.https://github.com/.extraheader\n" in env
    assert f"GIT_CONFIG_VALUE_0=AUTHORIZATION: basic {encoded}\n" in env
    assert _calls(tmp_path) == ["clone u"]
    assert result.stdout == "answer\n"
    assert f"::add-mask::{encoded}" in result.stderr


def test_a_callers_own_git_config_survives(tmp_path: Path) -> None:
    _run(
        tmp_path,
        0,
        "clone",
        "u",
        GH_TOKEN="s3cret",
        GIT_CONFIG_COUNT="1",
        GIT_CONFIG_KEY_0="user.name",
        GIT_CONFIG_VALUE_0="me",
    )
    env = (tmp_path / "env").read_text()
    assert "GIT_CONFIG_COUNT=2\n" in env
    assert "GIT_CONFIG_KEY_0=user.name\n" in env
    assert "GIT_CONFIG_KEY_1=http.https://github.com/.extraheader\n" in env


def test_without_a_token_the_read_is_anonymous(tmp_path: Path) -> None:
    assert _run(tmp_path, 0, "clone", "u").returncode == 0
    assert "GIT_CONFIG" not in (tmp_path / "env").read_text()


def _steps(name: str) -> list[dict]:
    workflow = yaml.safe_load((ROOT / ".github/workflows" / name).read_text())
    return [step for job in workflow["jobs"].values() for step in job.get("steps", [])]


def _sibling_reads(name: str) -> list[dict]:
    return [
        step
        for step in _steps(name)
        if "github-git.sh" in step.get("run", "")
        or 'cloud-control-pin.sh" --clone' in step.get("run", "")
        or "cloud-control-pin.sh --clone" in step.get("run", "")
    ]


@pytest.mark.parametrize("name", SELF_HOSTED)
def test_every_sibling_read_has_the_token_and_goes_through_the_helper(
    name: str,
) -> None:
    steps = _sibling_reads(name)
    assert steps
    for step in steps:
        assert step.get("env", {}).get("GH_TOKEN") == _TOKEN, step["name"]
        script = step["run"].replace("\\\n", " ")
        bare = [
            line.strip()
            for line in script.splitlines()
            if not line.lstrip().startswith("#") and _BARE_READ.search(line)
        ]
        assert bare == [], step["name"]


@pytest.mark.parametrize("name", SELF_HOSTED)
def test_no_other_step_reads_github_by_url(name: str) -> None:
    for step in _steps(name):
        script = step.get("run", "").replace("\\\n", " ")
        for line in script.splitlines():
            if not line.lstrip().startswith("#") and "github.com" in line:
                assert not _BARE_READ.search(line), line


def test_the_web_image_build_gets_the_token_as_a_secret() -> None:
    (build,) = [
        step
        for step in _steps("deploy-web.yml")
        if "-f backend/Dockerfile" in step.get("run", "")
    ]
    assert build["env"]["GH_TOKEN"] == _TOKEN
    assert "--secret id=github_token,env=GH_TOKEN" in build["run"]
    dockerfile = (ROOT / "backend/Dockerfile").read_text()
    assert dockerfile.count("git clone https://github.com/") == 2
    assert dockerfile.count("RUN --mount=type=secret,id=github_token") == 2
