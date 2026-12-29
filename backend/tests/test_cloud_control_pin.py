"""Every CI lane tests the cloud-control commit that ships.

``frontend/cloud-control.pin`` is what the deploy builds against. The workflows
read it through ``.github/scripts/cloud-control-pin.sh``; the runner's CI lane
can only read ``.github/sibling-pins.conf``, so that file carries a copy.
"""

import re
import shutil
import subprocess
import tomllib
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
REPO = "qontinui/qontinui-cloud-control"
SCRIPT = ROOT / ".github/scripts/cloud-control-pin.sh"
SHA = "0123456789abcdef0123456789abcdef01234567"

# Either repo named as `<owner>/<repo>`, however the line spells the checkout: a
# clone URL, `gh repo clone`, a loop item or an actions/checkout `repository:`.
# A name assembled from a variable is not seen.
_CLONE = re.compile(
    r"(?<![\w.-])(?:qontinui|jspinak)/qontinui(?:-cloud-control)?(?:\.git)?(?![\w./-])"
)


def _resolve(tmp_path: Path, pin: str) -> subprocess.CompletedProcess[str]:
    """Run a copy of the script on ``pin``, both named relative to the cwd.

    On Windows ``bash`` can be WSL's, which opens no ``C:/`` path but does
    translate the cwd. Starting WSL has taken over 30 seconds on a loaded box.
    """
    shutil.copy(SCRIPT, tmp_path)
    (tmp_path / "pin").write_text(pin, encoding="utf-8")
    return subprocess.run(
        ["bash", SCRIPT.name, "--pin-file", "pin"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        timeout=120,
    )


def _workflow_files() -> list[Path]:
    files = [
        *(ROOT / ".github/workflows").glob("*.yml"),
        *(ROOT / ".github/actions").glob("*/action.yml"),
    ]
    assert len(files) > 10, "the workflow tree was not found"
    return files


def _unpinned(text: str) -> list[str]:
    lines = text.splitlines()
    bad = []
    for i, line in enumerate(lines):
        if line.lstrip().startswith("#") or not _CLONE.search(line):
            continue
        ref = "\n".join(lines[i : i + 4])
        if "needs.cloud-control-pin.outputs.sha" not in ref:
            bad.append(line.strip())
    return bad


def test_the_runner_lane_pin_equals_the_deploy_pin(tmp_path: Path) -> None:
    resolved = _resolve(
        tmp_path, (ROOT / "frontend/cloud-control.pin").read_text(encoding="utf-8")
    )
    assert resolved.returncode == 0, resolved.stderr
    rows = [
        line.split("#")[0].split()
        for line in (ROOT / ".github/sibling-pins.conf")
        .read_text(encoding="utf-8")
        .splitlines()
    ]
    assert [row[1:] for row in rows if row[:1] == [REPO]] == [
        [resolved.stdout.strip()]
    ], "copy the sha of frontend/cloud-control.pin into .github/sibling-pins.conf"


def test_the_runner_lane_reads_its_pin_file() -> None:
    manifest = tomllib.loads((ROOT / ".qontinui/ci.toml").read_text(encoding="utf-8"))
    assert [s["pin"] for s in manifest["siblings"] if s["repo"] == REPO] == ["pin-file"]


def test_no_workflow_checks_out_cloud_control_or_the_core_repo_unpinned() -> None:
    bad = {
        path.relative_to(ROOT).as_posix(): found
        for path in _workflow_files()
        if (found := _unpinned(path.read_text(encoding="utf-8")))
    }
    assert not bad, (
        "check cloud-control out with .github/scripts/cloud-control-pin.sh --clone; "
        f"nothing reads the qontinui core repo: {bad}"
    )


def test_a_pull_request_that_edits_a_pin_user_runs_this_module() -> None:
    on = yaml.safe_load(
        (ROOT / ".github/workflows/backend-ci.yml").read_text(encoding="utf-8")
    )[True]
    paths = on["pull_request"]["paths"]
    users = [
        path.relative_to(ROOT).as_posix()
        for path in _workflow_files()
        if "cloud-control-pin.sh" in path.read_text(encoding="utf-8")
    ]
    assert len(users) > 5
    needed = {*users, ".qontinui/ci.toml", ".github/sibling-pins.conf"}
    assert needed <= set(paths), sorted(needed - set(paths))


@pytest.mark.parametrize(
    "line",
    [
        "git clone --depth 1 https://github.com/qontinui/qontinui-cloud-control.git",
        "git clone --depth 1 https://github.com/jspinak/qontinui.git",
        '  "qontinui/qontinui-cloud-control" \\',
        "repository: qontinui/qontinui-cloud-control # note",
        "repository: 'qontinui/qontinui-cloud-control'",
        "git clone git@github.com:qontinui/qontinui-cloud-control.git",
        "gh repo clone qontinui/qontinui-cloud-control",
        "for r in qontinui/qontinui qontinui/ui-bridge; do",
    ],
)
def test_the_scan_sees_each_unpinned_form(line: str) -> None:
    assert _unpinned(line) == [line.strip()]


@pytest.mark.parametrize(
    "line",
    [
        "git clone --depth 1 https://github.com/qontinui/qontinui-schemas.git",
        "# https://github.com/qontinui/qontinui-cloud-control.git",
        "https://github.com/qontinui/qontinui-web/actions",
    ],
)
def test_the_scan_ignores_other_repos_and_comments(line: str) -> None:
    assert _unpinned(line) == []


def test_the_pin_is_read_past_comments(tmp_path: Path) -> None:
    resolved = _resolve(tmp_path, f"# why\n\n{SHA}  # note\n")
    assert resolved.stdout.strip() == SHA


@pytest.mark.parametrize("body", ["# nothing\n", "main\n", f"{SHA}\n{SHA}\n", SHA[:12]])
def test_anything_but_one_full_sha_is_refused(tmp_path: Path, body: str) -> None:
    result = _resolve(tmp_path, body)
    assert result.returncode == 1
    assert result.stdout == ""
