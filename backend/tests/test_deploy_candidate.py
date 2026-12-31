"""``QONTINUI_WEB_CANDIDATE=1``: the image proves it can start, and writes nothing.

qontinui-stack's ``deploy.sh`` starts the new image beside the serving container
before it replaces it. ``startup_event`` is awaited directly here, with TESTING
off and every collaborator replaced, so no second lifespan is run.
"""

from __future__ import annotations

import builtins
import os
import py_compile
import signal
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest

import app.main as app_main
from app.core.config import settings
from app.db.init_db import init_db
from app.services.coord_service_account import (
    CoordServiceTokenRefusedError,
    CoordServiceTokenUnavailableError,
)
from scripts.check_compiled_bytecode import imported_sources, is_compiled

BACKEND = Path(app_main.__file__).resolve().parents[1]


@pytest.fixture
def boot(monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    """The startup collaborators, replaced; TESTING off, as in a real start."""
    from app.core.scheduler import scheduler
    from app.services import recording_pipeline_subscriber, wrapper_sync_service
    from app.services.coord_service_account import coord_service_account

    monkeypatch.delenv("TESTING")
    monkeypatch.delenv("SENTRY_DSN", raising=False)
    monkeypatch.setattr(settings, "REDIS_ENABLED", False)
    monkeypatch.setattr(settings, "ENABLE_QUERY_LOGGING", False)
    monkeypatch.setattr(settings, "FIRST_SUPERUSER_EMAIL", "first@example.com")

    found = MagicMock()
    found.scalar_one_or_none.return_value = None
    db = MagicMock(
        execute=AsyncMock(return_value=found), commit=AsyncMock(), refresh=AsyncMock()
    )
    session = MagicMock()
    session.return_value.__aenter__ = AsyncMock(return_value=db)
    session.return_value.__aexit__ = AsyncMock(return_value=False)
    monkeypatch.setattr(app_main, "AsyncSessionLocal", session)

    calls = SimpleNamespace(
        db=db,
        scheduler=AsyncMock(),
        registry=MagicMock(return_value=None),
        recovery=AsyncMock(),
        mint=AsyncMock(),
        refresh=MagicMock(),
        account=coord_service_account,
    )
    monkeypatch.setattr(scheduler, "start", calls.scheduler)
    monkeypatch.setattr(wrapper_sync_service, "start_sync_job", calls.registry)
    monkeypatch.setattr(
        recording_pipeline_subscriber, "recover_running_runs_on_boot", calls.recovery
    )
    monkeypatch.setattr(coord_service_account, "_admin_secret", "test-secret")
    monkeypatch.setattr(coord_service_account, "_mint", calls.mint)
    monkeypatch.setattr(coord_service_account, "_refresh_task", None)

    async def no_loop() -> None:
        calls.refresh()

    monkeypatch.setattr(coord_service_account, "_refresh_loop", no_loop)
    return calls


@pytest.mark.asyncio
async def test_a_candidate_runs_the_fatal_steps_and_nothing_that_writes(
    boot: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("QONTINUI_WEB_CANDIDATE", "1")
    await app_main.startup_event()

    boot.db.execute.assert_awaited_once()
    boot.mint.assert_awaited_once()
    boot.db.add.assert_not_called()
    boot.db.commit.assert_not_awaited()
    boot.scheduler.assert_not_awaited()
    boot.registry.assert_not_called()
    boot.recovery.assert_not_awaited()
    assert boot.account._refresh_task is None


@pytest.mark.parametrize("value", [None, "", "0", "true", "yes"])
@pytest.mark.asyncio
async def test_any_other_value_is_a_real_start(
    boot: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, value: str | None
) -> None:
    """The control for the test above: the same boot does all of it."""
    if value is None:
        monkeypatch.delenv("QONTINUI_WEB_CANDIDATE", raising=False)
    else:
        monkeypatch.setenv("QONTINUI_WEB_CANDIDATE", value)
    await app_main.startup_event()

    boot.db.add.assert_called_once()
    boot.db.commit.assert_awaited_once()
    boot.scheduler.assert_awaited_once()
    boot.registry.assert_called_once()
    boot.recovery.assert_awaited_once()
    boot.mint.assert_awaited_once()
    assert boot.account._refresh_task is not None
    await boot.account._refresh_task


@pytest.mark.parametrize("step", ["select", "a refused mint"])
@pytest.mark.asyncio
async def test_a_failing_fatal_step_ends_the_candidate(
    boot: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, step: str
) -> None:
    monkeypatch.setenv("QONTINUI_WEB_CANDIDATE", "1")
    if step == "select":
        boot.db.execute.side_effect = RuntimeError(step)
    else:
        boot.mint.side_effect = CoordServiceTokenRefusedError(step)
    with pytest.raises(RuntimeError, match=step):
        await app_main.startup_event()


@pytest.mark.parametrize("candidate", ["1", "0"])
@pytest.mark.asyncio
async def test_a_coord_that_does_not_answer_ends_no_start(
    boot: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, candidate: str
) -> None:
    monkeypatch.setenv("QONTINUI_WEB_CANDIDATE", candidate)
    boot.mint.side_effect = CoordServiceTokenUnavailableError("stalled")
    await app_main.startup_event()

    boot.mint.assert_awaited_once()
    task = boot.account._refresh_task
    assert (task is None) == (candidate == "1")
    if task is not None:
        await task


@pytest.mark.asyncio
async def test_a_module_a_real_start_dies_on_ends_the_candidate_too(
    boot: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    """app.main does not import the registry sync itself; startup does."""
    real_import = builtins.__import__

    def broken(name: str, *args: Any, **kwargs: Any) -> Any:
        if name == "app.services.wrapper_sync_service":
            raise NameError("broken module")
        return real_import(name, *args, **kwargs)

    monkeypatch.setenv("QONTINUI_WEB_CANDIDATE", "1")
    monkeypatch.setattr(builtins, "__import__", broken)
    with pytest.raises(NameError, match="broken module"):
        await app_main.startup_event()


@pytest.mark.asyncio
async def test_init_db_seeds_only_when_asked(boot: SimpleNamespace) -> None:
    await init_db(boot.db, seed=False)
    boot.db.add.assert_not_called()
    await init_db(boot.db)
    boot.db.add.assert_called_once()


@pytest.mark.skipif(not hasattr(signal, "SIGUSR1"), reason="no SIGUSR1 here")
def test_sigusr1_prints_a_stack_and_the_process_goes_on() -> None:
    """Sent from inside the first import after the handler, so this also fails
    when the handler is registered later than that."""
    code = (
        "import builtins, os, signal\n"
        "real = builtins.__import__\n"
        "def hook(name, *a, **k):\n"
        "    if name == 'asyncio':\n"
        "        builtins.__import__ = real\n"
        "        os.kill(os.getpid(), signal.SIGUSR1)\n"
        "        print('alive', flush=True)\n"
        "        os._exit(7)\n"
        "    return real(name, *a, **k)\n"
        "builtins.__import__ = hook\n"
        "import app.main\n"
    )
    done = subprocess.run(
        [sys.executable, "-c", code],
        cwd=BACKEND,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert (done.returncode, done.stdout) == (7, "alive\n"), done.stderr
    assert "most recent call first" in done.stderr
    assert os.path.join("app", "main.py") in done.stderr


def test_the_app_imports_without_a_real_stderr() -> None:
    code = (
        "import io, os, sys\n"
        "sys.stderr = io.StringIO()\n"
        "import builtins\n"
        "real = builtins.__import__\n"
        "def hook(name, *a, **k):\n"
        "    if name == 'asyncio':\n"
        "        os._exit(7)\n"
        "    return real(name, *a, **k)\n"
        "builtins.__import__ = hook\n"
        "import app.main\n"
    )
    done = subprocess.run([sys.executable, "-c", code], cwd=BACKEND, timeout=60)
    assert done.returncode == 7


def test_the_image_and_the_workflow_keep_their_side_of_the_contract() -> None:
    """deploy.sh skips the candidate, silently, on an image without the label."""
    dockerfile = (BACKEND / "Dockerfile").read_text(encoding="utf-8")
    final_stage = dockerfile[dockerfile.rindex("\nFROM ") :].splitlines()
    assert "LABEL org.qontinui.web-candidate=1" in final_stage
    assert "RUN python scripts/check_compiled_bytecode.py" in final_stage

    workflow = BACKEND.parent / ".github" / "workflows" / "deploy-web.yml"
    text = workflow.read_text(encoding="utf-8")
    arm = text[
        text.index(" 4) echo ") : text.index(" *) echo ", text.index(" 4) echo "))
    ]
    assert "production still serves the previous build" in arm
    assert "$refused" in arm
    assert "exit 1 ;;" in arm


def test_only_unchecked_hash_bytecode_counts(tmp_path: Path) -> None:
    source = tmp_path / "mod.py"
    source.write_text("x = 1\n", encoding="utf-8")
    assert not is_compiled(source)
    for mode, ok in (
        (py_compile.PycInvalidationMode.TIMESTAMP, False),
        (py_compile.PycInvalidationMode.CHECKED_HASH, False),
        (py_compile.PycInvalidationMode.UNCHECKED_HASH, True),
    ):
        py_compile.compile(str(source), invalidation_mode=mode)
        assert is_compiled(source) is ok, mode


def test_the_check_looks_at_the_app_itself() -> None:
    sources = imported_sources(list(sys.modules.values()))
    assert Path(app_main.__file__) in sources
    assert not any(s.suffix != ".py" for s in sources)
