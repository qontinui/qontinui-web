"""Vercel deploys qontinui-web's `main` only, with no preview lane.

Vercel reads `vercel.json` from the project's Root Directory (`frontend`) when
that directory holds one, so `frontend/vercel.json` is the file whose
`git.deploymentEnabled` steers deployments; the repo-root copy applies only
without it (plan 2026-12-07-small-defects-found-by-the-in-house-services-triage,
D8, Phases 10 and 27; finding f8d411f4). `{"main": true, "**": false}` keeps
every main land deploying to production and stops a deployment for every other
branch: Vercel deploys a branch when at least one matching rule is `true`, so
`main` matches both rules and still deploys.

backend-ci.yml lists `vercel.json` and `frontend/vercel.json` in both of its
`paths:` filters, so a pull request that edits only either file still runs
this test.
"""

import json
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
MAIN_ONLY = {"main": True, "**": False}


def _deployment_enabled(relative: str) -> object:
    config = json.loads((ROOT / relative).read_text(encoding="utf-8"))
    return config["git"]["deploymentEnabled"]


def test_vercel_deploys_main_only() -> None:
    assert _deployment_enabled("vercel.json") == MAIN_ONLY


def test_frontend_vercel_json_deploys_main_only() -> None:
    assert _deployment_enabled("frontend/vercel.json") == MAIN_ONLY


def test_the_two_vercel_json_maps_are_equal() -> None:
    assert _deployment_enabled("frontend/vercel.json") == _deployment_enabled(
        "vercel.json"
    )


def test_backend_ci_runs_this_test_when_vercel_json_changes() -> None:
    workflow = ROOT / ".github" / "workflows" / "backend-ci.yml"
    doc = yaml.safe_load(workflow.read_text(encoding="utf-8"))
    # PyYAML reads the bare `on:` key as the boolean True.
    triggers = doc.get("on", doc.get(True))
    for event in ("pull_request", "push"):
        for path in ("vercel.json", "frontend/vercel.json"):
            assert path in triggers[event]["paths"], (event, path)
