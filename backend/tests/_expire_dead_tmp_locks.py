"""Let pytest reclaim the temp trees that killed sessions left behind.

A session's ``pytest-<N>`` directory holds a ``.lock`` with its pid, removed when
the process exits normally. A killed process leaves it, and pytest then keeps the
whole tree until the lock is 3 days old: it reads the lock's age, never the pid.

This removes only such locks. pytest's own exit-time cleanup, which runs after
``pytest_sessionfinish``, deletes the unlocked directories except the newest 3.

Plan 2026-12-23-devops-killed-web-pytest-runs-leave-locked-basetemps-that-fill-tmp-inodes.
"""

from __future__ import annotations

import os
import re
import stat
import sys
import time
from collections.abc import Callable
from pathlib import Path

import pytest

# A pid only means something in the pid namespace that wrote it: to a container
# sharing /tmp, a live run outside it looks dead. Sessions are expected to be far
# shorter than this; a longer one in another namespace could lose its lock.
MIN_LOCK_AGE_S = 6 * 60 * 60

_SESSION_DIR = re.compile(r"pytest-[0-9]+")
_PID = re.compile(rb"[1-9][0-9]*")


def _process_gone() -> Callable[[int], bool]:
    """``process_gone`` from ``scripts/ci``, which is not a package of this backend."""
    scripts_ci = str(Path(__file__).resolve().parents[2] / "scripts" / "ci")
    if scripts_ci not in sys.path:
        sys.path.insert(0, scripts_ci)
    from wait_for_http import process_gone

    return process_gone


def _expire(session_dir: Path, process_gone: Callable[[int], bool]) -> bool:
    """Unlink `session_dir`'s lock if its session is dead. True when it did."""
    if sys.platform == "win32":
        return False
    directory = session_dir.lstat()
    if not stat.S_ISDIR(directory.st_mode) or directory.st_uid != os.getuid():
        return False

    lock = session_dir / ".lock"
    try:
        before = lock.lstat()
    except FileNotFoundError:
        return False
    if not stat.S_ISREG(before.st_mode):
        return False
    if time.time() - before.st_mtime < MIN_LOCK_AGE_S:
        return False
    content = lock.read_bytes()
    if not _PID.fullmatch(content) or not process_gone(int(content)):
        return False

    # Session numbers are reused, so a new session may have locked this path.
    now = lock.lstat()
    if (now.st_ino, now.st_mtime_ns) != (before.st_ino, before.st_mtime_ns):
        return False
    lock.unlink()
    return True


def keep_session_dir(config: pytest.Config) -> None:
    """Stop pytest deleting this session's own ``pytest-<N>`` when every test passed.

    The ``failed`` policy deletes it before the process exits. A session starting
    in between reuses the number, and this process's exit handler then removes
    that live session's lock. Reused numbers also never push an old tree out of
    the newest 3. The policy has already done its work on each test's tmp_path.
    """
    # Absent under `-p no:tmpdir`.
    factory = getattr(config, "_tmp_path_factory", None)
    if factory is not None:
        factory._retention_policy = "all"


def expire_dead_tmp_locks(config: pytest.Config) -> list[Path]:
    """Expire dead sessions' locks beside this session's base temp.

    Returns the directories whose lock it removed. It deletes no directory.
    """
    # os.kill(pid, 0) is not an existence probe on Windows: 0 is CTRL_C_EVENT there.
    if sys.platform == "win32" or hasattr(config, "workerinput"):
        return []
    # Absent under `-p no:tmpdir`.
    factory = getattr(config, "_tmp_path_factory", None)
    if factory is None or factory._given_basetemp is not None:
        return []
    own: Path | None = factory._basetemp
    if own is None:
        return []

    process_gone = _process_gone()
    expired = []
    for name in sorted(os.listdir(own.parent)):
        if name == own.name or not _SESSION_DIR.fullmatch(name):
            continue
        session_dir = own.parent / name
        try:
            if _expire(session_dir, process_gone):
                expired.append(session_dir)
        except Exception:  # noqa: BLE001, S112
            # Whatever went wrong, the lock stays and the session's result stands.
            continue
    return expired
