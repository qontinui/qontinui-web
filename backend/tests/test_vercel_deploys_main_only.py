"""Vercel deploys qontinui-web's `main` only, with no preview lane.

The repo-root `vercel.json` is the file Vercel's Git integration reads for
`git.deploymentEnabled` (plan
2026-12-07-small-defects-found-by-the-in-house-services-triage, D8 and
Phase 10). `{"main": true, "**": false}` keeps every main land deploying to
production and stops a deployment for every other branch: Vercel deploys a
branch when at least one matching rule is `true`, so `main` matches both rules
and still deploys.

backend-ci.yml lists `vercel.json` in both of its `paths:` filters, so a pull
request that edits only that file still runs this test.
"""

import json
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]


def test_vercel_deploys_main_only() -> None:
    config = json.loads((ROOT / "vercel.json").read_text(encoding="utf-8"))
    assert config["git"]["deploymentEnabled"] == {"main": True, "**": False}


def test_backend_ci_runs_this_test_when_vercel_json_changes() -> None:
    workflow = ROOT / ".github" / "workflows" / "backend-ci.yml"
    doc = yaml.safe_load(workflow.read_text(encoding="utf-8"))
    # PyYAML reads the bare `on:` key as the boolean True.
    triggers = doc.get("on", doc.get(True))
    for event in ("pull_request", "push"):
        assert "vercel.json" in triggers[event]["paths"], event
