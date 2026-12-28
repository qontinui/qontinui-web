"""deploy-frontend.yml's decisions, run from the workflow file itself.

The steps are extracted from the YAML and executed with stand-in ``docker``,
``sudo`` and smoke commands, so what is tested is the text that deploys.
"""

from __future__ import annotations

import http.server
import json
import os
import re
import shutil
import subprocess
import sys
import threading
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
            "ROLLBACK_MODE": "false",
            "NOT_REPEATED": "",
            "SMOKE_CREDENTIALS_FILE": "",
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
    tag\\ *) return {0 if kept else 1} ;;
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


OLD_ENV, NEW_ENV = "old-environment", "new-environment"


class Host:
    """A stand-in Nilan whose image tags survive from one step to the next.

    ``tag`` and ``kept`` are the serving commit's two names; ``ran`` is the image
    the container was started from.
    """

    def __init__(
        self, tmp_path: Path, serving: str, ran: str = OLD_ENV, state="up", **images
    ):
        self.tmp_path = tmp_path
        self.serving = serving
        self.ran = ran
        self.state = state
        self.tags = tmp_path / "tags"
        self.tags.mkdir()
        for name, environment in images.items():
            (self.tags / name).write_text(f"{environment}\n", encoding="utf-8")

    def run(self, step: str, deploy_rc: int = 0, **env: str):
        image = JOB["env"]["IMAGE"]
        return run(
            step,
            self.tmp_path,
            f"""
file() {{ case "$1" in *-pre-rebuild:{NEW}) echo "{self.tags.as_posix()}/kept" ;;
  *-pre-rebuild:*) echo "{self.tags.as_posix()}/kept-${{1##*:}}" ;;
  {image}:{NEW}) echo "{self.tags.as_posix()}/tag" ;; *) echo /nowhere/x ;; esac; }}
docker() {{
  echo "docker $*" >> "$CALLS"
  case "$1 $2" in
    "inspect -f")
      case "{self.state} $3" in
        "absent "*) return 1 ;;
        "down "*.State.Running*) echo; return ;;
        "unhealthy "*.State.Health.Status*) echo; return ;;
        "restarting "*.State.Restarting*) echo; return ;;
      esac
      case "$3" in *" {{{{.Image}}}}"*) echo "{image}:{self.serving} {self.ran}" ;;
        *) echo "{image}:{self.serving}" ;; esac ;;
    "image inspect") cat "$(file "${{@: -1}}")" 2>/dev/null ;;
    "image rm") rm "$(file "$3")" ;;
    "image ls")
      [ "$4" = "reference={image}-pre-rebuild" ] || return 1
      for f in "{self.tags.as_posix()}"/kept*; do
        [ -e "$f" ] || continue
        case "$f" in */kept) echo "{image}-pre-rebuild:{NEW}" ;;
          *) echo "{image}-pre-rebuild:${{f##*-}}" ;; esac
      done ;;
    "buildx build") echo "$BUILD_ENV_SHA256" > "$(file "{image}:{NEW}")" ;;
    tag\\ *) cp "$(file "$2")" "$(file "$3")" 2>/dev/null ;;
  esac
}}
bash() {{ echo pin; }}
sudo() {{ echo "sudo $*" >> "$CALLS"; return {deploy_rc}; }}
""",
            BUILD_ENV_FILE="/env",
            **env,
        )

    def build(self, environment: str = NEW_ENV) -> str:
        code, output, files = self.run(
            "Build the frontend image", BUILD_ENV_SHA256=environment
        )
        assert code == 0, output
        return files["CALLS"]

    def finish(self, smoke_rc: str = "") -> dict[str, str]:
        """Run the two always() steps that end the job."""
        for step in (PUT_BACK, "Clean up images"):
            assert STEPS[step]["if"] == "${{ always() }}"
            code, output, _ = self.run(step, SMOKE_RC=smoke_rc)
            assert code == 0, output
        return self.holds()

    def holds(self) -> dict[str, str]:
        return {
            file.name: file.read_text(encoding="utf-8").strip()
            for file in self.tags.iterdir()
        }


PUT_BACK = "Put the running image back on its tag"


@pytest.mark.parametrize("stopped_by", ["exit-2", "undo-refused", "cancelled"])
def test_a_rebuild_that_was_never_deployed_does_not_keep_the_tag(tmp_path, stopped_by):
    host = Host(tmp_path, NEW, tag=OLD_ENV)
    host.build()
    assert host.holds() == {"tag": NEW_ENV, "kept": OLD_ENV}
    if stopped_by == "exit-2":
        host.run("Deploy on Nilan", deploy_rc=2)
    # Refused or cancelled, the job goes from the build to its always() steps.
    assert host.finish() == {"tag": OLD_ENV}
    names = list(STEPS)
    assert names.index("Roll back") < names.index(PUT_BACK)
    assert names.index(PUT_BACK) < names.index("Clean up images")


@pytest.mark.parametrize("smoke_rc", ["2", "0"])
def test_a_rebuild_that_runs_keeps_the_tag(tmp_path, smoke_rc):
    host = Host(tmp_path, NEW, ran=NEW_ENV, tag=NEW_ENV, kept=OLD_ENV)
    kept = {} if smoke_rc == "0" else {"kept": OLD_ENV}
    assert host.finish(smoke_rc) == {"tag": NEW_ENV, **kept}


@pytest.mark.parametrize("state", ["down", "absent"])
def test_with_nothing_running_no_tag_moves(tmp_path, state):
    images = {"tag": NEW_ENV, "kept": OLD_ENV, f"kept-{OLD}": OLD_ENV}
    host = Host(tmp_path, NEW, state=state, **images)
    assert host.finish() == images


def test_clean_up_drops_the_images_kept_for_other_commits(tmp_path):
    images = {"tag": NEW_ENV, "kept": OLD_ENV, f"kept-{OLD}": OLD_ENV}
    host = Host(tmp_path, NEW, ran=NEW_ENV, **images)
    assert host.finish() == {"tag": NEW_ENV, "kept": OLD_ENV}


@pytest.mark.parametrize("state", ["down", "restarting", "unhealthy", "absent"])
def test_a_failed_first_deploy_is_not_kept(tmp_path, state):
    host = Host(tmp_path, NEW, state=state, tag=OLD_ENV)
    host.build()
    assert host.holds() == {"tag": NEW_ENV}


def test_a_container_that_is_down_is_not_what_served_before(tmp_path):
    _, _, files = Host(tmp_path, OLD, state="down").run("Deploy on Nilan")
    assert "previous=\n" in files["GITHUB_OUTPUT"]


@pytest.mark.parametrize("rc", [1, 3])
@pytest.mark.parametrize("attempts", [1, 2], ids=["same-run", "re-run"])
def test_a_bad_rebuild_of_the_serving_commit_restores_the_old_image(
    tmp_path, rc, attempts
):
    host = Host(tmp_path, NEW, tag=OLD_ENV)
    assert "buildx build" in host.build()
    if attempts == 2:
        # deploy.sh refused the first attempt; the second reuses its image.
        _, _, files = host.run("Deploy on Nilan", deploy_rc=2)
        assert "restore=" not in files["GITHUB_OUTPUT"]
        assert "buildx build" not in host.build()

    code, _, files = host.run("Deploy on Nilan", deploy_rc=rc)
    assert code == 1
    assert "restore=true" in files["GITHUB_OUTPUT"]
    assert "state=The rebuild of" in files["GITHUB_OUTPUT"]

    _, _, files = host.run("Roll back", PREVIOUS=NEW)
    assert f"frontend {NEW}" in files["CALLS"]
    assert host.holds() == {"tag": OLD_ENV}, "restored, and nothing left to misread"
    assert "buildx build" in host.build(), "the new environment is built again"


@pytest.mark.parametrize("rc", [0, 2])
def test_a_rebuild_that_did_not_fail_restores_nothing(tmp_path, rc):
    host = Host(tmp_path, NEW, tag=NEW_ENV, kept=OLD_ENV)
    _, _, files = host.run("Deploy on Nilan", deploy_rc=rc)
    assert "restore=" not in files["GITHUB_OUTPUT"]
    assert host.holds()["kept"] == OLD_ENV


@pytest.mark.parametrize(
    ("serving", "images"),
    [
        (OLD, {"tag": NEW_ENV, "kept": OLD_ENV}),
        (NEW, {"tag": OLD_ENV, "kept": OLD_ENV}),
        (NEW, {"tag": NEW_ENV}),
    ],
    ids=["other-commit-served", "tag-is-not-a-rebuild", "never-rebuilt"],
)
@pytest.mark.parametrize("rc", [1, 3])
def test_a_stale_kept_image_is_dropped_and_not_restored(tmp_path, serving, images, rc):
    host = Host(tmp_path, serving, **images)
    _, _, files = host.run("Deploy on Nilan", deploy_rc=rc)
    assert "restore=" not in files["GITHUB_OUTPUT"]
    assert host.holds() == {"tag": images["tag"]}
    if rc == 3:
        same = "the same image was started again" in files["GITHUB_OUTPUT"]
        assert same == (serving == NEW), "the state names what production is on"


def test_a_rollback_run_restores_nothing(tmp_path):
    host = Host(tmp_path, NEW, tag=NEW_ENV, kept=OLD_ENV)
    _, _, files = host.run("Deploy on Nilan", deploy_rc=3, ROLLBACK_MODE="true")
    assert "restore=" not in files["GITHUB_OUTPUT"], "a rollback is not rolled back"


def test_an_image_that_does_not_serve_is_not_kept(tmp_path):
    host = Host(tmp_path, OLD, tag=OLD_ENV)
    host.build()
    assert host.holds() == {"tag": NEW_ENV}


def test_the_first_kept_image_survives_a_second_rebuild(tmp_path):
    host = Host(tmp_path, NEW, tag=NEW_ENV, kept=OLD_ENV)
    host.build("third-environment")
    assert host.holds() == {"tag": "third-environment", "kept": OLD_ENV}


@pytest.mark.parametrize(
    ("rc", "says"),
    [(1, "FAILED on"), (2, "UNVERIFIED"), (3, "does not serve")],
)
def test_each_smoke_exit_states_what_production_is_in(tmp_path, rc, says):
    # The step runs the smoke through `bash`.
    code, _, files = run(
        "Smoke the public site", tmp_path, f"bash() {{ return {rc}; }}"
    )
    assert code == 1
    assert f"rc={rc}" in files["GITHUB_OUTPUT"]
    assert says in files["GITHUB_OUTPUT"]


def test_every_stated_failure_pages():
    step = STEPS["Page on a failed deploy"]
    for source in ("undo", "deploy", "smoke"):
        assert f"steps.{source}.outputs.state" in step["if"]
    assert re.findall(r"steps\.(\w+)\.outputs\.state", step["env"]["STATE"]) == [
        "rollback",
        "smoke",
        "deploy",
        "undo",
    ]


UNDO = "Refuse to undo a rollback that ran while this was queued"
CREATED = "2026-01-01T10:00:00Z"
LATER = "2026-01-01T10:05:00Z"
EARLIER = "2026-01-01T09:00:00Z"


def undo_step(tmp_path, *runs, readable: bool = True, started: str = CREATED):
    """Run the undo check against a stand-in GitHub API."""

    class Api(http.server.BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            body = (
                {"created_at": CREATED, "run_started_at": started}
                if self.path.endswith("/actions/runs/1")
                else {"workflow_runs": list(runs)}
            )
            self.send_response(200 if readable else 500)
            self.end_headers()
            self.wfile.write(json.dumps(body).encode())

        def log_message(self, *_):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Api)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        return run(
            UNDO,
            tmp_path,
            f'python3() {{ "{Path(sys.executable).as_posix()}" "$@"; }}',
            GITHUB_API_URL=f"http://127.0.0.1:{server.server_port}",
            GITHUB_REPOSITORY="o/r",
            GITHUB_RUN_ID="1",
            GH_TOKEN="x",
        )
    finally:
        server.shutdown()


def a_run(title="Deploy frontend [rollback]", **fields):
    return {
        "display_title": title,
        "status": "completed",
        "conclusion": "success",
        "updated_at": LATER,
        "html_url": "https://run.test/2",
        **fields,
    }


@pytest.mark.parametrize(
    "rollback",
    [
        a_run(),
        a_run(conclusion="failure"),
        a_run(status="in_progress", conclusion=None, updated_at=EARLIER),
    ],
    ids=["done", "failed", "running"],
)
def test_a_queued_deploy_does_not_undo_a_rollback(tmp_path, rollback):
    code, _, files = undo_step(tmp_path, a_run(title="Deploy frontend"), rollback)
    assert code == 1
    assert "state=" in files["GITHUB_OUTPUT"]
    assert "NOT deployed" in files["GITHUB_OUTPUT"]


@pytest.mark.parametrize(
    "other",
    [
        a_run(updated_at=EARLIER),
        a_run(title="Deploy frontend"),
        a_run(conclusion="cancelled"),
        a_run(status="queued", conclusion=None),
    ],
    ids=["earlier", "not-a-rollback", "cancelled", "still-queued"],
)
def test_any_other_run_does_not_stop_a_deploy(tmp_path, other):
    code, output, _ = undo_step(tmp_path, other)
    assert code == 0, output


def test_a_re_run_deploys_only_when_started_after_the_rollback(tmp_path):
    code, output, _ = undo_step(tmp_path, a_run(), started="2026-01-01T10:06:00Z")
    assert code == 0, output
    code, _, _ = undo_step(tmp_path, a_run(), started="2026-01-01T10:04:00Z")
    assert code == 1


def test_an_unreadable_run_list_deploys_nothing(tmp_path):
    code, _, files = undo_step(tmp_path, readable=False)
    assert code == 1
    assert "could not read" in files["GITHUB_OUTPUT"]


def test_the_undo_check_guards_the_deploy():
    names = list(STEPS)
    assert names.index(UNDO) + 1 == names.index("Deploy on Nilan")
    assert "run_attempt" not in STEPS[UNDO]["if"], "re-runs are checked too"
    assert "[rollback]" in WORKFLOW["run-name"]


def test_a_rollback_and_a_deploy_do_not_cancel_each_other():
    assert JOB["concurrency"] == {
        "group": "${{ inputs.rollback == 'true' && 'deploy-frontend-rollback'"
        " || 'deploy-frontend' }}",
        "cancel-in-progress": False,
    }


def test_only_a_known_bad_build_reaches_the_rollback():
    assert STEPS[ROLLBACK]["if"] == (
        "${{ failure() && (steps.smoke.outputs.rc == '1' || "
        "steps.deploy.outputs.restore == 'true') }}"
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
