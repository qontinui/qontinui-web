"""The PR-head tree attestation: ``.github/scripts/attest_tree.py``.

Plan ``2026-12-08-land-first-and-keep-only-what-the-twin-proves``, Phase 4d.
Each ``pull_request`` run of web's candidate-workflow set publishes which merge
commit, parents and tree it checked out, as a check run on the PR head. The plan
has coord license a land on it, so what matters here is that a WRONG attestation
is never published. This module pins:

1. **The decision**, one fixture field apart from a run that attests.
2. **The script end to end**, run as the workflow runs it, in a depth-1 clone of
   a real two-parent merge commit, against a loopback stub of the Checks API.
3. **The wiring**: the two workflows, the step's place, the job's token scope,
   and backend-ci's path filters.

The script's output is captured, never printed (the shard-log hazard,
``tests/setup_death_git.py``).
"""

from __future__ import annotations

import importlib.util
import json
import os
import re
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
import yaml

from tests.setup_death_git import GIT, PrRepo, base_env, run_git, shallow_clone

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT_REF = ".github/scripts/attest_tree.py"
SCRIPT = REPO_ROOT / SCRIPT_REF
WORKFLOWS = REPO_ROOT / ".github" / "workflows"

REPO = "qontinui/qontinui-web"
MERGE, BASE, HEAD, TREE = "c" * 40, "b" * 40, "a" * 40, "7" * 40
RAW = (
    f"tree {TREE}\nparent {BASE}\nparent {HEAD}\n"
    "author t <t@example.invalid> 0 +0000\n"
    "committer t <t@example.invalid> 0 +0000\n\n"
    f"Merge\n\nparent {'e' * 40}\n"
)

requires_git = pytest.mark.skipif(GIT is None, reason="git is not installed")


def _load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("attest_tree", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


attest_tree = _load()


def _pull(sha: str = HEAD, repo: str | None = REPO) -> dict[str, Any]:
    head_repo = None if repo is None else {"full_name": repo}
    return {"head": {"sha": sha, "repo": head_repo}}


def _decide(**overrides: Any) -> Any:
    facts: dict[str, Any] = {
        "event": "pull_request",
        "repo": REPO,
        "github_sha": MERGE,
        "pull": _pull(),
        "head": MERGE,
        "tree": TREE,
        "raw": RAW,
    }
    return attest_tree.decide(**{**facts, **overrides})


# --- 1. the decision -----------------------------------------------------------


def test_a_merge_of_this_prs_head_is_attested():
    attested = _decide()
    assert attested.merge_commit == MERGE
    assert attested.first_parent == BASE
    assert attested.second_parent == HEAD
    assert attested.tree == TREE


@pytest.mark.parametrize(
    "overrides",
    [
        pytest.param({"event": "push"}, id="push"),
        pytest.param({"event": "pull_request_target"}, id="pull_request_target"),
        pytest.param({"event": ""}, id="no-event"),
        pytest.param({"pull": _pull(repo="someone/qontinui-web")}, id="fork-head"),
        pytest.param({"pull": _pull(repo=None)}, id="deleted-fork"),
        pytest.param({"pull": {}}, id="no-payload"),
        pytest.param({"repo": "", "pull": _pull(repo="")}, id="no-repository"),
        pytest.param({"head": "d" * 40}, id="head-is-not-github-sha"),
        pytest.param({"head": "", "github_sha": ""}, id="no-github-sha"),
        pytest.param({"tree": "8" * 40}, id="tree-disagrees"),
        pytest.param({"pull": _pull(sha="d" * 40)}, id="merge-of-another-head"),
        pytest.param({"raw": RAW.replace(f"parent {HEAD}\n", "", 1)}, id="one-parent"),
        pytest.param(
            {"raw": RAW.replace("author", f"parent {'f' * 40}\nauthor", 1)},
            id="octopus",
        ),
        pytest.param({"raw": ""}, id="empty-object"),
        pytest.param({"raw": RAW.replace(BASE, "b" * 39, 1)}, id="short-parent"),
    ],
)
def test_one_wrong_fact_attests_nothing(overrides):
    with pytest.raises(attest_tree.NotAttestedError):
        _decide(**overrides)


def test_the_check_run_carries_the_contract_coord_parses():
    body = attest_tree.check_run_body(_decide(), "Spec CI", "123", "2")
    summary = body["output"].pop("summary")
    assert body == {
        "name": "land-licence/attested-tree (Spec CI)",
        "head_sha": HEAD,
        "external_id": "123/2",
        "status": "completed",
        "conclusion": "neutral",
        "output": {"title": TREE},
    }
    assert json.loads(summary) == {
        "merge_commit": MERGE,
        "first_parent": BASE,
        "second_parent": HEAD,
        "tree": TREE,
    }


@pytest.mark.parametrize(
    ("workflow", "run_id", "attempt"),
    [("", "1", "1"), ("Spec CI", "", "1"), ("Spec CI", "1", ""), ("Spec CI", "1", "0")],
)
def test_an_unidentified_run_attests_nothing(workflow, run_id, attempt):
    with pytest.raises(attest_tree.NotAttestedError):
        attest_tree.check_run_body(_decide(), workflow, run_id, attempt)


@pytest.mark.parametrize("writable", [True, False])
def test_main_exits_0_and_a_reason_adds_no_output_line(
    tmp_path, monkeypatch, capsys, writable
):
    def refuse() -> None:
        raise attest_tree.NotAttestedError("no\nattested=true")

    output = tmp_path / ("output" if writable else "absent/output")
    monkeypatch.setattr(attest_tree, "attest", refuse)
    monkeypatch.setenv("GITHUB_OUTPUT", str(output))
    assert attest_tree.main() == 0
    printed = capsys.readouterr().out.splitlines()
    assert printed[-1] == "attested=false: not attested: no attested=true"
    if writable:
        assert output.read_text(encoding="utf-8").splitlines() == [
            "attested=false",
            "check_run_id=",
            "reason=not attested: no attested=true",
        ]
    else:
        assert printed[0] == "outputs not written (FileNotFoundError)"


# --- 2. the script, end to end -------------------------------------------------


class _ChecksApi:
    """A loopback Checks API that records each request and answers as told."""

    def __init__(self, status: int, body: bytes):
        self.requests: list[tuple[str, str | None, dict[str, Any]]] = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:
                length = int(self.headers["Content-Length"])
                sent = json.loads(self.rfile.read(length))
                outer.requests.append(
                    (self.path, self.headers.get("Authorization"), sent)
                )
                self.send_response(status)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format: str, *args: Any) -> None:
                return

        self._server = HTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self._server.server_port}"
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)

    def __enter__(self) -> _ChecksApi:
        self._thread.start()
        return self

    def __exit__(self, *exc: object) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._thread.join()


@pytest.fixture
def pr(tmp_path: Path) -> tuple[PrRepo, Path]:
    """A PR's merge commit, and the depth-1 checkout of it a job gets."""
    home = tmp_path / "home"
    home.mkdir()
    repo = PrRepo(tmp_path / "origin", home, changes={"backend/app/main.py": "x = 1\n"})
    return repo, shallow_clone(repo, tmp_path / "checkout")


def _run(
    tmp_path: Path, repo: PrRepo, checkout: Path, api: _ChecksApi, **env: str
) -> dict[str, str]:
    """Run the script as the workflow step does; its parsed $GITHUB_OUTPUT."""
    assert GIT is not None
    event = tmp_path / "event.json"
    event.write_text(json.dumps({"pull_request": _pull(repo.head)}), encoding="utf-8")
    output = tmp_path / "output"
    output.touch()
    proc = subprocess.run(
        [sys.executable, "-I", "-B", str(SCRIPT)],
        cwd=checkout,
        env={
            **base_env(repo.home),
            "PATH": str(Path(GIT).parent),
            # Windows opens no socket without it; empty everywhere else.
            "SYSTEMROOT": os.environ.get("SYSTEMROOT", ""),
            "GITHUB_EVENT_NAME": "pull_request",
            "GITHUB_EVENT_PATH": str(event),
            "GITHUB_REPOSITORY": REPO,
            "GITHUB_SHA": repo.merge,
            "GITHUB_WORKFLOW": "Spec CI",
            "GITHUB_RUN_ID": "123",
            "GITHUB_RUN_ATTEMPT": "1",
            "GITHUB_API_URL": api.url,
            "GITHUB_OUTPUT": str(output),
            "GH_TOKEN": "t0ken",
            **env,
        },
        capture_output=True,
        timeout=60,
        check=False,
    )
    assert proc.returncode == 0
    assert b"t0ken" not in proc.stdout + proc.stderr
    lines = output.read_text(encoding="utf-8").splitlines()
    assert [line.split("=", 1)[0] for line in lines] == [
        "attested",
        "check_run_id",
        "reason",
    ]
    return dict(line.split("=", 1) for line in lines)


@requires_git
def test_a_depth_1_checkout_publishes_one_attestation(tmp_path, pr):
    repo, checkout = pr
    with _ChecksApi(201, b'{"id": 77}') as api:
        outputs = _run(tmp_path, repo, checkout, api)
    assert (outputs["attested"], outputs["check_run_id"]) == ("true", "77")
    [(path, authorization, body)] = api.requests
    assert path == f"/repos/{REPO}/check-runs"
    assert authorization == "Bearer t0ken"
    assert body["head_sha"] == repo.head
    tree = run_git(repo.root, "rev-parse", f"{repo.merge}^{{tree}}", home=repo.home)
    assert body["output"]["title"] == tree
    assert json.loads(body["output"]["summary"]) == {
        "merge_commit": repo.merge,
        "first_parent": repo.base,
        "second_parent": repo.head,
        "tree": tree,
    }


@requires_git
def test_a_replace_ref_does_not_stand_in_for_the_merge_commit(tmp_path, pr):
    repo, checkout = pr
    other = run_git(
        checkout, "commit-tree", "HEAD^{tree}", "-m", "other", home=repo.home
    )
    run_git(checkout, "replace", "HEAD", other.strip(), home=repo.home)
    with _ChecksApi(201, b'{"id": 77}') as api:
        outputs = _run(tmp_path, repo, checkout, api)
    assert outputs["attested"] == "true"
    [(_, _, body)] = api.requests
    assert json.loads(body["output"]["summary"])["first_parent"] == repo.base


@requires_git
@pytest.mark.parametrize(
    "env",
    [
        pytest.param({"GH_TOKEN": ""}, id="no-token"),
        pytest.param({"GITHUB_REPOSITORY": "other/repo"}, id="fork-head"),
        pytest.param({"GITHUB_SHA": "d" * 40}, id="head-is-not-github-sha"),
        pytest.param({"GITHUB_EVENT_NAME": "push"}, id="push"),
        pytest.param({"GITHUB_EVENT_PATH": "absent.json"}, id="no-event-file"),
        pytest.param({"PATH": ""}, id="no-git"),
    ],
)
def test_a_run_that_cannot_know_posts_nothing(tmp_path, pr, env):
    repo, checkout = pr
    if "PATH" in env:
        env = {"PATH": str(tmp_path)}
    with _ChecksApi(201, b'{"id": 77}') as api:
        outputs = _run(tmp_path, repo, checkout, api, **env)
    assert (outputs["attested"], outputs["check_run_id"]) == ("false", "")
    assert api.requests == []


@requires_git
def test_a_checkout_moved_off_the_merge_commit_posts_nothing(tmp_path, pr):
    repo, checkout = pr
    run_git(checkout, "commit", "-q", "--allow-empty", "-m", "moved", home=repo.home)
    with _ChecksApi(201, b'{"id": 77}') as api:
        outputs = _run(tmp_path, repo, checkout, api)
    assert outputs["attested"] == "false"
    assert api.requests == []


@requires_git
@pytest.mark.parametrize(
    ("status", "body"),
    [(403, b"{}"), (500, b""), (201, b"not json"), (201, b"{}"), (201, b"[]")],
)
def test_a_refused_or_unreadable_answer_is_not_attested(tmp_path, pr, status, body):
    repo, checkout = pr
    with _ChecksApi(status, body) as api:
        outputs = _run(tmp_path, repo, checkout, api)
    assert outputs["attested"] == "false"
    assert len(api.requests) == 1, "the POST is never retried"


# --- 3. the wiring -------------------------------------------------------------

#: Web's candidate-workflow set, and the job whose checkout attests for it. Web
#: declares no `Candidate CI`, so coord selects the set from run durations
#: (`coord_query_merge_economics` `candidate_workflows`). A workflow coord adds
#: to that set needs the step and a row here.
TWINS = {
    "e2e-tests.yml": ("E2E Integration Tests", "backend-tests"),
    "spec-ci.yml": ("Spec CI", "spec-ci"),
}


def _workflow(name: str) -> dict[Any, Any]:
    doc = yaml.safe_load((WORKFLOWS / name).read_text(encoding="utf-8"))
    assert isinstance(doc, dict)
    return doc


def _triggers(name: str) -> dict[str, Any]:
    doc = _workflow(name)
    # PyYAML (YAML 1.1) parses the bare key `on` as the boolean True.
    triggers = doc.get("on", doc.get(True))
    assert isinstance(triggers, dict)
    return triggers


def _attesting_steps(name: str) -> list[tuple[str, int]]:
    return [
        (job_id, index)
        for job_id, job in _workflow(name)["jobs"].items()
        for index, step in enumerate(job.get("steps") or [])
        if SCRIPT_REF in str(step.get("run", ""))
    ]


def test_exactly_the_twins_attest_once_each():
    found = {
        path.name: [job_id for job_id, _ in steps]
        for path in sorted(WORKFLOWS.glob("*.yml"))
        if (steps := _attesting_steps(path.name))
    }
    assert found == {name: [job_id] for name, (_, job_id) in TWINS.items()}


@pytest.mark.parametrize("name", list(TWINS))
def test_every_pr_head_gets_a_run_of_the_twin(name):
    """A path-filtered trigger would leave some heads unattested."""
    assert _workflow(name)["name"] == TWINS[name][0]
    assert not {"paths", "paths-ignore"} & set(_triggers(name)["pull_request"])
    job = _workflow(name)["jobs"][TWINS[name][1]]
    assert "if" not in job and "needs" not in job
    matrix = (job.get("strategy") or {}).get("matrix") or {}
    assert all(len(values) == 1 for values in matrix.values()), "one check per run"


@pytest.mark.parametrize("name", list(TWINS))
def test_the_step_follows_the_checkout_and_cannot_red_the_job(name):
    job = _workflow(name)["jobs"][TWINS[name][1]]
    [(_, index)] = _attesting_steps(name)
    checkout, step = job["steps"][index - 1], job["steps"][index]
    assert str(checkout.get("uses", "")).startswith("actions/checkout@")
    # The default ref is GITHUB_SHA; another one is not what the run attests.
    assert checkout.get("with") == {"persist-credentials": False}
    assert step["if"] == "github.event_name == 'pull_request'"
    assert step["continue-on-error"] is True
    assert step["timeout-minutes"] == 2
    assert step["env"] == {"GH_TOKEN": "${{ github.token }}"}
    assert re.fullmatch(rf"python3 -I -B {re.escape(SCRIPT_REF)}", step["run"])


@pytest.mark.parametrize("name", list(TWINS))
def test_only_the_attesting_job_may_write_checks(name):
    doc = _workflow(name)
    assert doc["permissions"] == {"contents": "read", "actions": "read"}
    writers = {
        job_id: job["permissions"]
        for job_id, job in doc["jobs"].items()
        if "write" in (job.get("permissions") or {}).values()
    }
    assert writers == {
        TWINS[name][1]: {"contents": "read", "actions": "read", "checks": "write"}
    }


@pytest.mark.parametrize("name", list(TWINS))
def test_no_node_step_is_handed_the_token_that_can_write_checks(name):
    """An npm dependency holding it could post a false attestation."""
    doc = _workflow(name)
    job = doc["jobs"][TWINS[name][1]]
    token = re.compile(r"github\.token|secrets\.GITHUB_TOKEN")
    assert not token.search(f"{doc.get('env')}{job.get('env')}")
    for step in job["steps"]:
        if re.search(r"\b(npm|npx|node|pnpm|yarn)\b", step.get("run", "")):
            assert not token.search(f"{step['run']}{step.get('env')}"), step["name"]


@pytest.mark.parametrize("trigger", ["pull_request", "push"])
def test_backend_ci_runs_this_module_when_the_script_or_a_twin_changes(trigger):
    """A PR adding the step to another workflow is not covered: backend-ci does
    not run for most workflow files, so the next backend run catches that one."""
    paths = _triggers("backend-ci.yml")[trigger]["paths"]
    for read in [SCRIPT_REF, *(f".github/workflows/{name}" for name in TWINS)]:
        assert read in paths, f"add `{read}` to backend-ci's {trigger} filter"
