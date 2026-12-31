"""The device-session surface is gone, and nothing in the backend names it.

``DeviceSession``, ``SessionActivity`` and ``AnalyticsEvent`` had no writer left
once Cognito became the only login, so their models, the service, the
``/auth/devices`` routes and the health sections that read them were deleted.
The three tables and ``auth.users.email_verification_token`` are dropped by a
later migration, so a name that comes back here would read an object that is
about to vanish: a relationship naming a removed model fails SQLAlchemy's
mapper setup, and then every login answers HTTP 500.

qontinui-cloud-control runs inside this process and reaches the health service
through an attribute, which no import check sees, so its source is read too.
"""

import importlib.util
import os
import re
from pathlib import Path

import pytest

_APP = Path(__file__).resolve().parents[1] / "app"

_HEALTH_METHODS = ("get_security_warnings", "get_session_stats")
_REMOVED = (
    "DeviceSession",
    "SessionActivity",
    "AnalyticsEvent",
    "email_verification_token",
    "geolocation_service",
    "device_sessions",
    "session_activities",
    "analytics_events",
    *_HEALTH_METHODS,
)


def _uses(root: Path, names: tuple[str, ...]) -> list[str]:
    """Every line under ``root`` that holds one of ``names`` as a whole word."""
    pattern = re.compile(rf"\b({'|'.join(names)})\b")
    files = sorted(root.rglob("*.py"))
    assert files, f"no Python file under {root}: the check would pass on nothing"
    return [
        f"{path.relative_to(root)}:{number}: {line.strip()}"
        for path in files
        for number, line in enumerate(
            path.read_text(encoding="utf-8").splitlines(), start=1
        )
        if pattern.search(line)
    ]


def test_no_backend_module_names_the_removed_surface() -> None:
    uses = _uses(_APP, _REMOVED)
    assert not uses, "removed names are back in backend/app:\n" + "\n".join(uses)


def test_cloud_control_calls_no_removed_health_method() -> None:
    spec = importlib.util.find_spec("qontinui_cloud_control")
    if spec is None or not spec.submodule_search_locations:
        if os.environ.get("REQUIRE_CLOUD_CONTROL"):
            pytest.fail("REQUIRE_CLOUD_CONTROL is set, but cloud-control is absent")
        pytest.skip("qontinui-cloud-control is not installed here")
    uses = _uses(Path(next(iter(spec.submodule_search_locations))), _HEALTH_METHODS)
    assert not uses, "cloud-control calls removed methods:\n" + "\n".join(uses)


def test_the_search_finds_a_name_and_only_as_a_whole_word(tmp_path: Path) -> None:
    (tmp_path / "module.py").write_text(
        "class DeviceSession: ...\nclass DeviceSessionSummaryX: ...\n",
        encoding="utf-8",
    )
    assert _uses(tmp_path, _REMOVED) == ["module.py:1: class DeviceSession: ..."]
