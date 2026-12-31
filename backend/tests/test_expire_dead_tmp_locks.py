"""Killed pytest sessions' temp trees are reclaimed: ``_expire_dead_tmp_locks.py``.

Plan 2026-12-23-devops-killed-web-pytest-runs-leave-locked-basetemps-that-fill-tmp-inodes.

The cases run real child pytest sessions in a private temp root. The children
load a conftest written here rather than the backend's. They run under pytest's
default retention policy unless they are given ``SHIPPED_POLICY``.
"""

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import time
from collections.abc import Iterator
from pathlib import Path
from types import SimpleNamespace

import iniconfig
import pytest

BACKEND = Path(__file__).resolve().parents[1]
HOUR = 60 * 60
# Past the 6 h floor, and well short of the 3 days after which pytest itself
# would expire the lock.
OLD = 7 * HOUR

POLICY = iniconfig.IniConfig(str(BACKEND / "pytest.ini"))["pytest"][
    "tmp_path_retention_policy"
]
SHIPPED_POLICY = ("-o", f"tmp_path_retention_policy={POLICY}")

posix_only = pytest.mark.skipif(
    sys.platform == "win32", reason="no lock is expired on Windows"
)

CONFTEST = """
import json, os, sys
from pathlib import Path
import pytest
from tests._expire_dead_tmp_locks import expire_dead_tmp_locks, keep_session_dir

@pytest.hookimpl(tryfirst=True)
def pytest_sessionfinish(session):
    keep_session_dir(session.config)
    exec(os.environ.get("BEFORE_HOOK", ""), {"config": session.config})
    expired = expire_dead_tmp_locks(session.config)
    own = session.config._tmp_path_factory._basetemp
    Path(os.environ["REPORT"]).write_text(json.dumps({
        "expired": [path.name for path in expired],
        "own": own and own.name,
        "own_lock": own is not None and (own / ".lock").exists(),
    }))
"""


class Sandbox:
    """A private temp root, and the child sessions that use it."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self.temproot = path / "temproot"
        self.temproot.mkdir()
        self.report = path / "report.json"
        self.project = path / "project"
        self.project.mkdir()
        (self.project / "pytest.ini").write_text("[pytest]\n")
        (self.project / "conftest.py").write_text(CONFTEST)
        (self.project / "test_uses.py").write_text(
            "def test_uses(tmp_path):\n    (tmp_path / 'file').touch()\n"
        )
        (self.project / "test_no_tmp.py").write_text("def test_no_tmp():\n    pass\n")
        (self.project / "test_hangs.py").write_text(
            "import os, pathlib, time\n"
            "def test_hangs(tmp_path):\n"
            "    pathlib.Path(os.environ['PID_FILE'] + '.part').write_text(str(os.getpid()))\n"
            "    os.replace(os.environ['PID_FILE'] + '.part', os.environ['PID_FILE'])\n"
            "    time.sleep(120)\n"
        )
        self.run(hook=False)
        (self.sessions,) = self.temproot.iterdir()

    def _command(self, *args: str) -> list[str]:
        return [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", *args]

    def _env(self, **env: str) -> dict[str, str]:
        inherited = {
            key: value
            for key, value in os.environ.items()
            if not key.startswith(("PYTEST", "COV_"))
        }
        return inherited | {
            "PYTEST_DISABLE_PLUGIN_AUTOLOAD": "1",
            "PYTEST_DEBUG_TEMPROOT": str(self.temproot),
            "PYTHONPATH": str(BACKEND),
            "REPORT": str(self.report),
            **env,
        }

    def run(
        self,
        *args: str,
        hook: bool = True,
        test: str = "test_uses.py",
        before: str = "",
    ) -> dict[str, object]:
        """One child session that ends normally. Returns what its hook reported."""
        self.report.unlink(missing_ok=True)
        done = subprocess.run(
            self._command(*([] if hook else ["--noconftest"]), *args, test),
            cwd=self.project,
            env=self._env(BEFORE_HOOK=before),
            capture_output=True,
            text=True,
            timeout=60,
        )
        assert done.returncode == 0, done.stdout + done.stderr
        return json.loads(self.report.read_text()) if hook else {}

    def killed(self) -> Path:
        """The directory a SIGKILLed child session leaves."""
        before = set(self.sessions.iterdir())
        pid_file = self.path / "pid"
        child = subprocess.Popen(
            self._command("--noconftest", "test_hangs.py"),
            cwd=self.project,
            env=self._env(PID_FILE=str(pid_file)),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            deadline = time.monotonic() + 60
            while not pid_file.exists():
                assert child.poll() is None, "the child session ended by itself"
                assert time.monotonic() < deadline, "the child session never started"
                time.sleep(0.05)
            # The session's own pid, whatever `sys.executable` is.
            os.kill(int(pid_file.read_text()), signal.SIGKILL)
        finally:
            child.kill()
            child.wait()
        (left,) = {
            path
            for path in set(self.sessions.iterdir()) - before
            if not path.is_symlink()
        }
        return left

    def plant(self, name: str, content: str, age: float = OLD) -> Path:
        """A session directory with a lock, as a killed session leaves it."""
        directory = self.sessions / name
        directory.mkdir()
        write_lock(directory / ".lock", content, age)
        return directory


def write_lock(lock: Path, content: str, age: float = OLD) -> None:
    lock.write_text(content)
    stamp = time.time() - age
    os.utime(lock, (stamp, stamp))


@pytest.fixture
def sandbox(tmp_path: Path) -> Sandbox:
    return Sandbox(tmp_path)


@pytest.fixture(scope="module")
def dead_pid() -> str:
    child = subprocess.Popen([sys.executable, "-c", ""])
    child.wait()
    return str(child.pid)


@pytest.fixture
def live_pid() -> Iterator[str]:
    child = subprocess.Popen([sys.executable, "-c", "input()"], stdin=subprocess.PIPE)
    yield str(child.pid)
    child.communicate()


@posix_only
def test_a_killed_sessions_tree_goes_only_with_the_hook(sandbox: Sandbox) -> None:
    killed = sandbox.killed()
    assert (killed / ".lock").exists()
    stamp = time.time() - OLD
    os.utime(killed / ".lock", (stamp, stamp))

    # pytest keeps the newest 3 whatever their state, so make 4 newer ones.
    for _ in range(4):
        sandbox.run(hook=False)
    assert killed.exists()

    assert sandbox.run()["expired"] == [killed.name]
    assert not killed.exists()


@posix_only
def test_the_shipped_policy_reclaims_a_killed_sessions_tree(sandbox: Sandbox) -> None:
    killed = sandbox.killed()
    stamp = time.time() - OLD
    os.utime(killed / ".lock", (stamp, stamp))

    # Passing sessions have to take new numbers to push it out of the newest 3.
    for _ in range(4):
        sandbox.run(*SHIPPED_POLICY)
    assert not killed.exists()


def test_a_passing_session_keeps_its_number_but_no_test_tree(sandbox: Sandbox) -> None:
    """Else a session starting before this one exits takes the number, and loses
    its lock to this one's exit handler."""
    first = sandbox.run(*SHIPPED_POLICY)["own"]
    second = sandbox.run(*SHIPPED_POLICY)["own"]
    assert first != second
    for own in (first, second):
        assert list((sandbox.sessions / str(own)).iterdir()) == []


@posix_only
def test_a_live_sessions_lock_is_kept(
    sandbox: Sandbox, live_pid: str, dead_pid: str
) -> None:
    live = sandbox.plant("pytest-100", live_pid)
    sandbox.plant("pytest-101", dead_pid)
    assert sandbox.run()["expired"] == ["pytest-101"]
    assert (live / ".lock").exists()


@posix_only
def test_a_young_lock_is_kept(sandbox: Sandbox, dead_pid: str) -> None:
    young = sandbox.plant("pytest-100", dead_pid, age=5 * HOUR)
    sandbox.plant("pytest-101", dead_pid)
    assert sandbox.run()["expired"] == ["pytest-101"]
    assert (young / ".lock").exists()


@posix_only
@pytest.mark.parametrize("name", ["pytest-abc", "pytest-1x", "other-100"])
def test_a_directory_with_another_name_is_kept(
    sandbox: Sandbox, dead_pid: str, name: str
) -> None:
    foreign = sandbox.plant(name, dead_pid)
    sandbox.plant("pytest-101", dead_pid)
    assert sandbox.run()["expired"] == ["pytest-101"]
    assert (foreign / ".lock").exists()


@posix_only
def test_a_symlinked_directory_is_kept(sandbox: Sandbox, dead_pid: str) -> None:
    target = sandbox.path / "elsewhere"
    target.mkdir()
    write_lock(target / ".lock", dead_pid)
    (sandbox.sessions / "pytest-100").symlink_to(target)
    sandbox.plant("pytest-101", dead_pid)
    assert sandbox.run()["expired"] == ["pytest-101"]
    assert (target / ".lock").exists()


@posix_only
def test_a_symlinked_lock_is_kept(sandbox: Sandbox, dead_pid: str) -> None:
    target = sandbox.path / "elsewhere"
    write_lock(target, dead_pid)
    lock = sandbox.sessions / "pytest-100" / ".lock"
    lock.parent.mkdir()
    lock.symlink_to(target)
    stamp = time.time() - OLD
    os.utime(lock, (stamp, stamp), follow_symlinks=False)
    sandbox.plant("pytest-101", dead_pid)
    assert sandbox.run()["expired"] == ["pytest-101"]
    assert lock.is_symlink()


@posix_only
def test_another_users_directory_is_kept(sandbox: Sandbox, dead_pid: str) -> None:
    sandbox.plant("pytest-100", dead_pid)
    before = "import os; uid = os.getuid(); os.getuid = lambda: uid + 1"
    assert sandbox.run(before=before)["expired"] == []


@posix_only
@pytest.mark.parametrize(
    "content",
    # kill(0, 0) and kill(-n, 0) ask about process groups, and the last one
    # does not fit a pid, so probing it raises.
    ["", "abc", "0", "-{dead}", "+{dead}", "{dead} {dead}", str(10**30)],
)
def test_a_malformed_lock_is_kept(
    sandbox: Sandbox, dead_pid: str, content: str
) -> None:
    malformed = sandbox.plant("pytest-100", content.format(dead=dead_pid))
    sandbox.plant("pytest-101", dead_pid)
    assert sandbox.run()["expired"] == ["pytest-101"]
    assert (malformed / ".lock").exists()


REPLACED_DURING_THE_PROBE = """
import os, sys
sys.path.insert(0, {scripts_ci!r})
import wait_for_http
from pathlib import Path

lock = Path({lock!r})

def process_gone(pid):
    old = lock.stat()
    if {new_inode}:
        other = lock.with_name("other")
        other.write_bytes(lock.read_bytes())
        os.utime(other, ns=(old.st_mtime_ns, old.st_mtime_ns))
        other.replace(lock)
    else:
        os.utime(lock, ns=(old.st_mtime_ns, old.st_mtime_ns - 1))
    return True

wait_for_http.process_gone = process_gone
"""


@posix_only
@pytest.mark.parametrize("new_inode", [True, False])
def test_a_lock_replaced_during_the_probe_is_kept(
    sandbox: Sandbox, dead_pid: str, new_inode: bool
) -> None:
    lock = sandbox.plant("pytest-100", dead_pid) / ".lock"
    before = REPLACED_DURING_THE_PROBE.format(
        scripts_ci=str(BACKEND.parent / "scripts" / "ci"),
        lock=str(lock),
        new_inode=new_inode,
    )
    assert sandbox.run(before=before)["expired"] == []
    assert lock.exists()


@posix_only
def test_the_sessions_own_lock_is_kept(sandbox: Sandbox, dead_pid: str) -> None:
    sandbox.plant("pytest-0101", dead_pid)
    # Only the "own" guard can keep a lock that looks this dead.
    before = (
        "import os; lock = config._tmp_path_factory._basetemp / '.lock'; "
        f"lock.write_text('{dead_pid}'); os.utime(lock, (1, 1))"
    )
    report = sandbox.run(before=before)
    assert (report["expired"], report["own_lock"]) == (["pytest-0101"], True)


@posix_only
def test_a_given_basetemp_expires_nothing(sandbox: Sandbox, dead_pid: str) -> None:
    sandbox.plant("pytest-100", dead_pid)
    given = f"--basetemp={sandbox.sessions / 'pytest-200'}"
    assert sandbox.run(given)["expired"] == []


@posix_only
def test_an_xdist_worker_expires_nothing(sandbox: Sandbox, dead_pid: str) -> None:
    sandbox.plant("pytest-100", dead_pid)
    assert sandbox.run(before="config.workerinput = {}")["expired"] == []


@posix_only
def test_a_session_without_a_base_temp_expires_nothing(
    sandbox: Sandbox, dead_pid: str
) -> None:
    sandbox.plant("pytest-100", dead_pid)
    assert sandbox.run(test="test_no_tmp.py")["expired"] == []


@posix_only
def test_an_unlocked_directory_is_left_to_pytest(
    sandbox: Sandbox, dead_pid: str
) -> None:
    newest = sandbox.sessions / "pytest-100"
    newest.mkdir()
    old = sandbox.sessions / "pytest-50"
    old.mkdir()
    # Neither is expired; pytest keeps the newest 3 and deletes the rest.
    assert sandbox.run()["expired"] == []
    assert newest.exists()
    assert not old.exists()


def test_the_backend_suite_keeps_only_failed_tests_trees() -> None:
    assert POLICY == "failed"


def test_the_backend_conftest_runs_the_expiry(monkeypatch: pytest.MonkeyPatch) -> None:
    from tests import conftest

    seen: list[tuple[str, object]] = []
    for name in ("keep_session_dir", "expire_dead_tmp_locks"):
        monkeypatch.setattr(
            conftest, name, lambda config, n=name: seen.append((n, config))
        )
    config = object()
    session = SimpleNamespace(config=config, shouldfail=False)
    conftest.pytest_sessionfinish(session)  # type: ignore[arg-type]
    assert seen == [("keep_session_dir", config), ("expire_dead_tmp_locks", config)]


def test_a_failing_expiry_does_not_replace_the_sessions_result(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    from tests import conftest

    def fail(config: object) -> None:
        raise ImportError("no process_gone")

    monkeypatch.setattr(conftest, "expire_dead_tmp_locks", fail)
    config = SimpleNamespace(_tmp_path_factory=None)
    session = SimpleNamespace(config=config, shouldfail=False)
    conftest.pytest_sessionfinish(session)  # type: ignore[arg-type]
    assert "no process_gone" in capsys.readouterr().err


def test_pytest_still_has_the_private_attributes_the_hook_reads(
    pytestconfig: pytest.Config, tmp_path: Path
) -> None:
    factory = pytestconfig._tmp_path_factory  # type: ignore[attr-defined]
    assert hasattr(factory, "_given_basetemp")
    assert factory._retention_policy in ("all", "failed", "none")
    assert factory._basetemp in tmp_path.parents
