"""What the post-deploy check of the frontend does when the game at `/play` is missing.

The page has an off switch, so the public smoke also looks whether it is there
(`frontend/tests/spec-ci/play-live-check.ts`). When it is not, the job of
`verify-frontend-run.yml` has to end red, and nothing else may change: the authed
smoke still runs, because a deploy that breaks the signed-in pages has to be rolled
back whatever `/play` does, and nothing is rolled back for the page itself.

These tests read the conditions of the job's own steps and play them through, and
run the two short shell bodies with a stand-in for the smoke script.
"""

from __future__ import annotations

import re
import subprocess
from pathlib import Path
from typing import Any

import pytest
import yaml

WORKFLOW = (
    Path(__file__).resolve().parents[2] / ".github/workflows/verify-frontend-run.yml"
)
ROLLBACK = "Auto-rollback on behavioral smoke failure"
PAGE = "Page on frontend rollback / un-rollable failure"
PLAY_MISSING = "Fail when /play is missing"

Result = tuple[str, dict[str, str]]
PASSED: Result = ("success", {})
FOUND: Result = ("failure", {})
MISSING: Result = ("success", {"play_missing": "true", "play_why": "answers 404"})
HARNESS: Result = ("failure", {"harness_error": "1"})


def _steps() -> list[dict[str, Any]]:
    doc = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
    steps: list[dict[str, Any]] = doc["jobs"]["verify"]["steps"]
    return steps


def _step(key: str) -> dict[str, Any]:
    [step] = [s for s in _steps() if key in (s.get("id"), s.get("name"))]
    return step


def _holds(condition: str, status: str, results: dict[str, Result]) -> bool:
    """A step's `if:`, as GitHub reads it: without a status function, `success()` is meant too."""
    text = condition.strip().removeprefix("${{").removesuffix("}}")
    if not re.search(r"\b(success|failure|cancelled|always)\(\)", text):
        text = f"success() && ({text})"

    def value(match: re.Match[str]) -> str:
        outcome, outputs = results.get(match[1], ("skipped", {}))
        return repr(outputs.get(match[3], "") if match[3] else outcome)

    text = re.sub(
        r"steps\.(\w+)\.(outcome|conclusion|outputs\.(\w+))\b",
        value,
        text,
    )
    text = re.sub(r"!(?!=)", " not ", text)
    text = " ".join(text.replace("&&", " and ").replace("||", " or ").split())
    asks = {
        "success": lambda: status == "success",
        "failure": lambda: status == "failure",
        "cancelled": lambda: status == "cancelled",
        "always": lambda: True,
    }
    # The repo's own workflow file, and no name but these four.
    return bool(eval(text, {"__builtins__": {}}, asks))


def _play_through(**smokes: Result) -> tuple[list[str], str]:
    """The steps that run from the first smoke on, and how the job ends."""
    results: dict[str, Result] = {
        "token": ("success", {"token_missing": "0"}),
        "prior": ("success", {"prior_found": "1"}),
        "alias": ("success", {"alias_action": "proceed"}),
    }
    steps = _steps()
    first = next(i for i, step in enumerate(steps) if step.get("id") == "smoke")
    ran: list[str] = []
    status = "success"
    for step in steps[first:]:
        key = step.get("id") or step["name"]
        if not _holds(step.get("if", "success()"), status, results):
            results[key] = ("skipped", {})
            continue
        ran.append(step["name"])
        result = smokes.get(key, PASSED)
        if step["name"] in (ROLLBACK, PLAY_MISSING):
            result = ("failure", result[1])
        results[key] = result
        if result[0] == "failure" and not step.get("continue-on-error"):
            status = "failure"
    return ran, status


AUTHED = _step("authed_smoke")["name"]


def test_a_missing_game_ends_the_job_red_and_rolls_nothing_back() -> None:
    ran, status = _play_through(smoke=MISSING, authed_smoke=PASSED)
    assert AUTHED in ran
    assert ROLLBACK not in ran
    assert PAGE not in ran
    assert ran[-1] == PLAY_MISSING
    assert status == "failure"


def test_a_missing_game_does_not_keep_broken_signed_in_pages_live() -> None:
    ran, status = _play_through(smoke=MISSING, authed_smoke=FOUND)
    assert ran.index(AUTHED) < ran.index(ROLLBACK) < ran.index(PLAY_MISSING)
    assert status == "failure"


def test_it_is_the_last_step_of_the_job() -> None:
    assert _steps()[-1]["name"] == PLAY_MISSING


@pytest.mark.parametrize(
    ("smoke", "authed", "rolls_back", "ends"),
    [
        (PASSED, PASSED, False, "success"),
        (FOUND, PASSED, True, "failure"),
        (PASSED, FOUND, True, "failure"),
        (HARNESS, PASSED, False, "failure"),
        (PASSED, ("failure", {"authed_harness": "1"}), False, "failure"),
    ],
)
def test_without_it_the_job_ends_as_before(
    smoke: Result, authed: Result, rolls_back: bool, ends: str
) -> None:
    ran, status = _play_through(smoke=smoke, authed_smoke=authed)
    assert (ROLLBACK in ran) is rolls_back
    assert PLAY_MISSING not in ran
    assert status == ends


def _run(body: str, tmp_path: Path, **env: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", "-e", "-c", body],
        env={"PATH": f"{tmp_path}:/usr/bin:/bin", **env},
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )


@pytest.mark.parametrize(
    ("script_ends", "step_ends", "outputs"),
    [
        (0, 0, "play_missing=true\n"),
        (1, 1, "play_missing=true\n"),
        (2, 1, "play_missing=true\nharness_error=1\n"),
    ],
)
def test_the_public_smoke_keeps_its_exit_codes(
    tmp_path: Path, script_ends: int, step_ends: int, outputs: str
) -> None:
    npx = tmp_path / "npx"
    npx.write_text(
        f'#!/bin/sh\necho play_missing=true >> "$GITHUB_OUTPUT"\nexit {script_ends}\n'
    )
    npx.chmod(0o755)
    written = tmp_path / "outputs"
    done = _run(
        _step("smoke")["run"],
        tmp_path,
        SMOKE_BASE_URL="http://127.0.0.1:1",
        GITHUB_OUTPUT=str(written),
    )
    assert done.returncode == step_ends, done.stderr
    assert written.read_text() == outputs
    assert ("harness error" in done.stdout) is (script_ends == 2)


def test_the_last_step_says_what_is_missing(tmp_path: Path) -> None:
    step = _step(PLAY_MISSING)
    # By the environment, so that nothing the page answers becomes a command.
    assert step["env"] == {"PLAY_WHY": "${{ steps.smoke.outputs.play_why }}"}
    done = _run(
        step["run"],
        tmp_path,
        PLAY_WHY="answers 404 while / still links to it",
        PROD_PUBLIC_URL="https://example.test",
    )
    assert done.returncode == 1
    [line] = done.stdout.splitlines()
    assert line.startswith("::error title=/play is missing::")
    assert "The game at /play answers 404 while / still links to it" in line
    assert "harness" not in line
