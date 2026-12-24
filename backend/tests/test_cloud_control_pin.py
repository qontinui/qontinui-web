"""Every CI lane tests the cloud-control commit that ships.

``frontend/cloud-control.pin`` is what the deploy builds against. The workflows
read it through ``.github/scripts/cloud-control-pin.sh``; the runner's CI lane
can only read ``.github/sibling-pins.conf``, so that file carries a copy.
"""

import re
import subprocess
import tomllib
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
REPO = "qontinui/qontinui-cloud-control"
SCRIPT = ROOT / ".github/scripts/cloud-control-pin.sh"
SHA = "0123456789abcdef0123456789abcdef01234567"

# A clone or an actions/checkout of either repo. The quoted form is a clone
# loop's item, as in e2e-playwright-stack.yml.
_CLONE = re.compile(
    r"github\.com/(?:qontinui|jspinak)/(qontinui(?:-cloud-control)?)(?:\.git)?(?![\w.-])"
    r"|\"(?:qontinui|jspinak)/(qontinui(?:-cloud-control)?)\""
    r"|repository:\s*(?:qontinui|jspinak)/(qontinui(?:-cloud-control)?)\s*$"
)


def _resolve(pin_file: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", str(SCRIPT), "--pin-file", str(pin_file)],
        capture_output=True,
        text=True,
        timeout=30,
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
        m = _CLONE.search(line)
        if not m or line.lstrip().startswith("#"):
            continue
        ref = "\n".join(lines[i : i + 4])
        if "needs.cloud-control-pin.outputs.sha" not in ref:
            bad.append(line.strip())
    return bad


def test_the_runner_lane_pin_equals_the_deploy_pin() -> None:
    resolved = _resolve(ROOT / "frontend/cloud-control.pin")
    assert resolved.returncode == 0, resolved.stderr
    rows = [
        line.split("#")[0].split()
        for line in (ROOT / ".github/sibling-pins.conf").read_text().splitlines()
    ]
    assert [row[1:] for row in rows if row[:1] == [REPO]] == [
        [resolved.stdout.strip()]
    ], "copy the sha of frontend/cloud-control.pin into .github/sibling-pins.conf"


def test_the_runner_lane_reads_its_pin_file() -> None:
    manifest = tomllib.loads((ROOT / ".qontinui/ci.toml").read_text())
    assert [s["pin"] for s in manifest["siblings"] if s["repo"] == REPO] == ["pin-file"]


def test_no_workflow_checks_out_cloud_control_or_the_core_repo_unpinned() -> None:
    bad = {
        str(path.relative_to(ROOT)): found
        for path in _workflow_files()
        if (found := _unpinned(path.read_text()))
    }
    assert not bad, (
        "check cloud-control out with .github/scripts/cloud-control-pin.sh --clone; "
        f"nothing reads the qontinui core repo: {bad}"
    )


@pytest.mark.parametrize(
    "line",
    [
        "git clone --depth 1 https://github.com/qontinui/qontinui-cloud-control.git",
        "git clone --depth 1 https://github.com/jspinak/qontinui.git",
        '  "qontinui/qontinui-cloud-control" \\',
        "    repository: qontinui/qontinui-cloud-control",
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
    pin = tmp_path / "pin"
    pin.write_text(f"# why\n\n{SHA}  # note\n")
    assert _resolve(pin).stdout.strip() == SHA


@pytest.mark.parametrize("body", ["# nothing\n", "main\n", f"{SHA}\n{SHA}\n", SHA[:12]])
def test_anything_but_one_full_sha_is_refused(tmp_path: Path, body: str) -> None:
    pin = tmp_path / "pin"
    pin.write_text(body)
    result = _resolve(pin)
    assert result.returncode == 1
    assert result.stdout == ""
