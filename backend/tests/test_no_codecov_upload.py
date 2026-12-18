"""No workflow step uploads coverage to Codecov.

The Codecov uploads were a third-party upload of coverage that nothing read
(plan 2026-12-07-small-defects-found-by-the-in-house-services-triage, T33), and
Phase 13 of that plan removed both: backend-ci.yml's "Upload coverage to
Codecov" and e2e-tests.yml's "Upload backend coverage to Codecov". The coverage
XML stays, as backend-ci.yml's own "Upload coverage artifacts" artifact.

Reach: backend-ci.yml's path filters list both of those workflows, so a pull
request that re-adds the action to either one runs this test. A pull request
that adds it only to a workflow outside those filters is caught by
backend-ci.yml's nightly schedule run, a day later.
"""

from pathlib import Path

import yaml

WORKFLOWS = Path(__file__).resolve().parents[2] / ".github" / "workflows"
ACTION = "codecov/codecov-action"


def _steps() -> list[tuple[str, dict]]:
    found = []
    for path in sorted(WORKFLOWS.glob("*.y*ml")):
        doc = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        for job in (doc.get("jobs") or {}).values():
            for step in job.get("steps", []) or []:
                found.append((f"{path.name}: {step.get('name')}", step))
    return found


def test_the_workflow_walk_reaches_the_coverage_steps() -> None:
    # Guards the test below against passing vacuously after a move or a
    # rename: the walk must reach a step in each workflow Phase 13 edited.
    names = [name for name, _ in _steps()]
    assert "backend-ci.yml: Upload coverage artifacts" in names, names
    assert "e2e-tests.yml: Upload backend coverage HTML" in names, names


def test_no_step_uses_the_codecov_action() -> None:
    uploads = [
        name
        for name, step in _steps()
        if str(step.get("uses", "")).strip().lower().startswith(ACTION)
    ]
    assert uploads == [], (
        f"{len(uploads)} workflow step(s) use {ACTION}: {uploads}. Coverage "
        "stays in the job's own artifact; nothing reads a Codecov upload."
    )
