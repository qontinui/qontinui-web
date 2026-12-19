"""The device-verification flow is retired, and stays retired.

Plan ``2026-12-07-the-factory-arq-path-enqueues-into-a-queue-nothing-reads``,
Phase 2. ``GET /api/v1/auth/verify-device/{token}`` and
``POST /api/v1/auth/resend-device-verification`` verified a device by a mailed
token. Nothing fed them: no code path creates a device row any more, the
mail went through ``TaskQueue`` into an ARQ queue no worker reads, and the
Phase 1 production read (qontinui-dev-notes ``investigation-results/2026-12-07-
the-factory-arq-path-enqueues-into-a-queue-nothing-reads/phase-1-production-read.md``)
found no caller of either path in the log window it could read, and no device
row newer than May 2026. They were deleted together with ``TaskQueue``
(``app/worker/queue.py``), the three ARQ mail tasks, the analytics report task,
the pre-Cognito password-reset and email-verification composers and their
templates.

What must hold, with the mutation that turns it red:

- re-including ``verification_router`` in ``app/api/v1/endpoints/auth/__init__.py``
  fails the route walk and the HTTP probe. The walk reads the live
  ``app.routes`` and the served OpenAPI document, never a grep. Each of the
  three reads carries a control that proves it sees the ``/api/v1/auth``
  router at all;
- restoring any of the files in ``RETIRED_FILES``, or a retired method, task,
  composer or the ``REQUIRE_DEVICE_VERIFICATION`` setting, fails the matching
  test below.

No test here imports ``app.worker`` directly, though ``app.main`` loads it
while it exists. The task check reads every module under ``app/worker`` as a
file, and passes once the worker package is deleted (the plan's D9).
"""

from __future__ import annotations

import ast
from pathlib import Path
from typing import Any

import pytest

BACKEND_DIR = Path(__file__).resolve().parent.parent
APP_DIR = BACKEND_DIR / "app"

RETIRED_PATHS = (
    "/api/v1/auth/verify-device/{token}",
    "/api/v1/auth/resend-device-verification",
)

#: Served today under the same ``/api/v1/auth`` router the retired routes were
#: included in. If the walk stops seeing it, the walk is vacuous.
CONTROL_PATH = "/api/v1/auth/users/me"

RETIRED_FILES = (
    "app/worker/queue.py",
    "app/api/v1/endpoints/auth/helpers.py",
    "app/api/v1/endpoints/auth/verification.py",
    "templates/emails/device_verification.html",
    "templates/emails/device_verification.txt",
    "templates/emails/email_verification.html",
    "templates/emails/email_verification.txt",
    "templates/emails/password_reset.html",
    "templates/emails/password_reset.txt",
    "templates/emails/resend_verification.html",
    "templates/emails/resend_verification.txt",
)


@pytest.fixture(scope="module")
def live_app() -> Any:
    from app.main import app

    return app


def _route_paths(routes: list[Any]) -> list[str]:
    paths: list[str] = []
    for route in routes:
        path = getattr(route, "path", None)
        if isinstance(path, str):
            paths.append(path)
        # A mounted sub-application exposes its own routes. An included router
        # does not reach this branch: FastAPI copies its routes into the
        # parent with their full paths.
        sub_routes = getattr(route, "routes", None)
        if sub_routes:
            prefix = path or ""
            paths.extend(prefix + p for p in _route_paths(list(sub_routes)))
    return paths


def _defined_names(path: Path) -> set[str]:
    """Every function, async function and class name defined anywhere in a file."""
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    return {
        node.name
        for node in ast.walk(tree)
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))
    }


def test_no_device_verification_route_is_served(live_app: Any) -> None:
    paths = _route_paths(list(live_app.routes))

    assert CONTROL_PATH in paths, (
        f"control: {CONTROL_PATH} is not served; the route walk is not reading "
        "the app's /api/v1/auth router, so its silence proves nothing"
    )

    served = sorted(p for p in paths if p in RETIRED_PATHS)
    assert not served, (
        "a retired device-verification route is served again; nothing creates "
        "the device rows it verifies, and its mail went into a queue no worker "
        f"reads: {served}"
    )

    openapi_paths = live_app.openapi().get("paths", {})
    assert CONTROL_PATH in openapi_paths, (
        f"control: {CONTROL_PATH} is not in the OpenAPI document, so its "
        "silence about the retired routes proves nothing"
    )
    documented = sorted(p for p in openapi_paths if p in RETIRED_PATHS)
    assert not documented, (
        "the OpenAPI document still names retired device-verification routes: "
        f"{documented}"
    )


def test_resend_device_verification_is_not_found_over_http(live_app: Any) -> None:
    """The route walk proves absence from the table; this proves it at the HTTP
    boundary, through the app's own middleware stack. Before the deletion the
    route existed and refused the unauthenticated caller instead.
    """
    from fastapi.testclient import TestClient

    # No ``with`` block: the lifespan (DB/Redis startup) is not needed to route.
    client = TestClient(live_app, raise_server_exceptions=False)
    control = client.get(CONTROL_PATH)
    assert control.status_code != 404, (
        f"control: GET {CONTROL_PATH} answered 404, so this client reaches no "
        "/api/v1/auth route and a 404 below proves nothing"
    )
    response = client.post("/api/v1/auth/resend-device-verification", json={})
    # 404, not 401/405: either of those would mean some route still owns the path.
    assert response.status_code == 404, (
        "POST /api/v1/auth/resend-device-verification answered "
        f"{response.status_code}; the retired route must reach no handler"
    )


def test_retired_files_are_absent() -> None:
    present = [rel for rel in RETIRED_FILES if (BACKEND_DIR / rel).exists()]
    assert not present, f"retired device-verification files are back: {present}"


def test_device_session_service_defines_no_verification_method() -> None:
    names = _defined_names(APP_DIR / "services" / "device_session_service.py")
    retired = {
        "generate_verification_token",
        "verify_device_by_token",
        "get_device_session_by_token",
        "is_device_verified",
    }
    assert not names & retired, (
        "device_session_service.py defines retired device-verification methods: "
        f"{sorted(names & retired)}"
    )


def test_worker_package_defines_no_mail_or_report_task() -> None:
    worker_dir = APP_DIR / "worker"
    # Every module of the package, ``tasks.py`` among them, so a retired task
    # re-added in any module is caught. Once the package is deleted (the
    # plan's D9) there is nothing left to define them.
    modules = sorted(worker_dir.rglob("*.py")) if worker_dir.is_dir() else []
    retired = {
        "send_email_task",
        "send_verification_email_task",
        "send_password_reset_email_task",
        "send_analytics_report_task",
    }
    found = {
        module.relative_to(BACKEND_DIR).as_posix(): sorted(
            _defined_names(module) & retired
        )
        for module in modules
    }
    found = {path: names for path, names in found.items() if names}
    assert not found, f"app/worker defines retired ARQ mail or report tasks: {found}"


def test_email_composers_define_no_auth_composer() -> None:
    names = _defined_names(APP_DIR / "services" / "email" / "email_composers.py")
    retired = {
        "PasswordResetEmailComposer",
        "EmailVerificationComposer",
        "ResendVerificationEmailComposer",
    }
    assert not names & retired, (
        "email_composers.py defines retired pre-Cognito auth composers: "
        f"{sorted(names & retired)}"
    )


def test_require_device_verification_setting_is_gone() -> None:
    from app.core.config import Settings

    assert "REQUIRE_DEVICE_VERIFICATION" not in Settings.model_fields, (
        "Settings declares REQUIRE_DEVICE_VERIFICATION again; nothing reads it"
    )


def test_trust_device_has_no_email_verification_gate() -> None:
    """The verify-by-email flow is gone, so trusting must not demand it."""
    from app.core.config import Settings

    assert "DEVICE_VERIFICATION_REQUIRED_FOR_TRUSTED" not in Settings.model_fields, (
        "Settings declares DEVICE_VERIFICATION_REQUIRED_FOR_TRUSTED again; "
        "with no way to verify a device, trusting would always fail"
    )
