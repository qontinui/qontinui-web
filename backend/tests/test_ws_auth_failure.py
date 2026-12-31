"""How a socket route closes when it cannot authenticate its Cognito user.

A token the server checked and refused closes 1008. A token the server could
not check (Cognito unreachable or not configured, account provisioning failed, a database error)
closes 1013 with the typed reason ``authentication_unavailable``. Expected codes
and texts are literals: they are what clients see.
"""

from __future__ import annotations

import ast
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from types import ModuleType, SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from fastapi_users_db_sqlalchemy import SQLAlchemyUserDatabase
from starlette.websockets import WebSocketDisconnect

from app.api.v1.endpoints import (
    automation_ws,
    collaboration_ws,
    device_bridge_ws,
    operations,
    project_sync,
    runner_chat_ws,
    runner_command_ws,
    runner_status_ws,
    runner_terminal_ws,
)
from app.config.redis_config import get_redis
from app.core.config import settings
from app.models.user import User
from app.services.cognito_jwks import (
    CognitoJWKSUnavailableError,
    CognitoTokenInvalidError,
)
from app.websockets import base
from app.websockets.auth_failure import classify_ws_auth_failure
from app.websockets.rate_limiter import RateLimiter
from tests._ops_patch import setattr_ops
from tests._unconfigured_cognito import (
    COGNITO_TOKEN,
    NOT_COGNITO_TOKENS,
    unconfigure_cognito,
)

TEMPORARY = "Temporary server failure, please try again"
TEMPORARY_REASON = (
    "authentication_unavailable: Temporary server failure, please try again"
)

# What provision-or-link raises when a new user's organization insert fails.
PROVISIONING_FAILED = HTTPException(
    503, {"error": "account_provisioning_failed", "message": "Please try again"}
)


# ---------------------------------------------------------------------------
# The rule
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("status_code", [400, 401, 403, 404, 422])
def test_a_client_error_is_a_refusal(status_code: int) -> None:
    assert classify_ws_auth_failure(HTTPException(status_code, "no")) is None


@pytest.mark.parametrize(
    ("exc", "status_code"),
    [
        (HTTPException(408, "x"), 408),
        (HTTPException(425, "x"), 425),
        (HTTPException(429, "x"), 429),
        (HTTPException(500, "x"), 500),
        (HTTPException(502, "x"), 502),
        (PROVISIONING_FAILED, 503),
        (HTTPException(504, "x"), 504),
        (ConnectionError("db password=hunter2 refused"), None),
        (ValueError("anything unexpected"), None),
    ],
)
def test_everything_else_is_a_temporary_failure(
    exc: Exception, status_code: int | None
) -> None:
    failure = classify_ws_auth_failure(exc)
    assert failure is not None
    assert failure.code == 1013
    assert failure.error_code == "authentication_unavailable"
    assert failure.message == TEMPORARY
    assert failure.reason == TEMPORARY_REASON
    assert failure.log_fields == {
        "error": str(exc),
        "error_type": type(exc).__name__,
        "status_code": status_code,
    }


# ---------------------------------------------------------------------------
# get_current_user_from_ws tells "refused" from "could not check"
# ---------------------------------------------------------------------------


class _Session:
    async def __aenter__(self) -> _Session:
        return self

    async def __aexit__(self, *_: Any) -> None:
        return None


def _checks_fail(monkeypatch: pytest.MonkeyPatch, error: Exception) -> None:
    """A configured Cognito client that answers every token with ``error``."""
    client = SimpleNamespace(
        jwks_url="https://cognito.invalid/jwks.json",
        verify_token=AsyncMock(side_effect=error),
    )
    monkeypatch.setattr("app.services.cognito_jwks.cognito_jwks_client", client)


async def _socket_auth_failure(
    monkeypatch: pytest.MonkeyPatch, token: str
) -> HTTPException:
    from app.api.deps import get_current_user_from_ws

    monkeypatch.setattr("app.db.session.AsyncSessionLocal", _Session)
    with pytest.raises(HTTPException) as failure:
        await get_current_user_from_ws(token)
    return failure.value


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("error", "status_code"),
    [
        (CognitoJWKSUnavailableError("timeout"), 503),
        (CognitoTokenInvalidError("expired"), 401),
    ],
    ids=["jwks-unreachable", "token-invalid"],
)
async def test_socket_auth_status(
    monkeypatch: pytest.MonkeyPatch, error: Exception, status_code: int
) -> None:
    _checks_fail(monkeypatch, error)
    failure = await _socket_auth_failure(monkeypatch, "a-token")
    assert failure.status_code == status_code


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("token", "status_code"),
    [(COGNITO_TOKEN, 503), *((token, 401) for token in NOT_COGNITO_TOKENS.values())],
    ids=["cognito", *NOT_COGNITO_TOKENS],
)
async def test_socket_auth_status_when_cognito_is_not_configured(
    monkeypatch: pytest.MonkeyPatch, token: str, status_code: int
) -> None:
    cognito = unconfigure_cognito(monkeypatch)
    failure = await _socket_auth_failure(monkeypatch, token)
    assert failure.status_code == status_code
    assert cognito.fetches == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("token", NOT_COGNITO_TOKENS.values(), ids=NOT_COGNITO_TOKENS)
async def test_a_token_that_is_not_cognitos_is_still_denied_over_http_when_cognito_is_not_configured(
    monkeypatch: pytest.MonkeyPatch, token: str
) -> None:
    """``None``, not a 503: a route that also takes device tokens tries it there."""
    from app.auth import cognito_user
    from app.auth.config import CognitoJWTStrategy

    cognito = unconfigure_cognito(monkeypatch)
    resolve = AsyncMock(wraps=cognito_user.verify_cognito_token_and_resolve_user)
    monkeypatch.setattr(cognito_user, "verify_cognito_token_and_resolve_user", resolve)
    # A real one: the strategy denies anything else before it checks the token.
    session: Any = _Session()
    user_manager: Any = SimpleNamespace(user_db=SQLAlchemyUserDatabase(session, User))
    strategy: Any = CognitoJWTStrategy(secret="unused", lifetime_seconds=60)
    assert await strategy.read_token(token, user_manager) is None
    resolve.assert_awaited_once()
    assert cognito.fetches == 0


# ---------------------------------------------------------------------------
# Every route that signs a Cognito user in, over a real socket
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Route:
    module: ModuleType
    path: str
    #: The frame and close reason of a refused token.
    refused_frame: dict[str, Any]
    refused_reason: str
    #: The frame of a temporary failure; its close reason is TEMPORARY_REASON.
    temporary_frame: dict[str, Any]


def _message(module: ModuleType, path: str, refused: str) -> Route:
    """A route that closes through ``safe_send.reject``."""
    return Route(
        module,
        path,
        {"type": "error", "message": refused},
        refused,
        {"type": "error", "message": TEMPORARY},
    )


def _error(path: str, module: ModuleType = operations) -> Route:
    """A route whose frame carries ``error`` instead of ``message``."""
    return Route(
        module,
        path,
        {"type": "error", "error": "Authentication failed"},
        "Authentication failed",
        {"type": "error", "error": TEMPORARY},
    )


_ID = "7f0c1f6e-6f5d-4d43-9f0a-2f0f7a1f3b11"

ROUTES = {
    "automation": _message(
        automation_ws, f"/ws/automation/monitor/{_ID}", "Authentication failed"
    ),
    "bridge-device": _message(
        device_bridge_ws, "/ws/device-bridge/device", "Authentication failed."
    ),
    "bridge-tunnel": _message(
        device_bridge_ws, "/ws/device-bridge/tunnel/d-1", "Authentication failed."
    ),
    "runner-command": _message(
        runner_command_ws, f"/{_ID}/command", "Authentication failed"
    ),
    "runner-chat": _message(runner_chat_ws, f"/{_ID}/chat", "Authentication failed"),
    "runner-terminal": Route(
        runner_terminal_ws,
        f"/{_ID}/terminal",
        {
            "type": "error",
            "message": "Authentication failed",
            "code": "authentication_failed",
        },
        "authentication_failed: Authentication failed",
        {
            "type": "error",
            "message": TEMPORARY,
            "code": "authentication_unavailable",
        },
    ),
    "runner-status": _error("/runners/status", runner_status_ws),
    "device-status": _error("/device-status/ws"),
    "coord-events": _error("/coord-events/ws?subscribe=merge"),
    "ci-status": _error("/ci-status/ws"),
    "project-sync": Route(
        project_sync,
        "/ws/projects/p-1/sync",
        {"type": "ERROR", "message": "Authentication failed"},
        "authentication_failed: Authentication failed",
        {"type": "ERROR", "message": TEMPORARY},
    ),
    "base-handler": Route(
        base,
        "/ws/projects/p-1/collaboration",
        {"type": "error", "message": "Authentication failed"},
        "",
        {"type": "error", "message": TEMPORARY},
    ),
}


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setattr(settings, "REDIS_ENABLED", True)
    monkeypatch.setattr(
        RateLimiter, "check_connection_rate_limit", classmethod(lambda *a, **k: True)
    )
    app = FastAPI()
    app.dependency_overrides[get_redis] = lambda: MagicMock()
    for module in {r.module for r in ROUTES.values()} - {base} | {collaboration_ws}:
        app.include_router(module.router)
    return TestClient(app)


def _raising(exc: Exception) -> Callable[..., Awaitable[Any]]:
    async def fail(*_: Any, **__: Any) -> Any:
        raise exc

    return fail


def _open(
    client: TestClient, path: str, token: str = "a-token"
) -> tuple[dict[str, Any], int, str | None]:
    """The error frame, then the close frame."""
    # A header, so a path may carry its own query.
    with client.websocket_connect(
        path, headers={"Authorization": f"Bearer {token}"}
    ) as ws:
        frame = ws.receive_json()
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_json()
    frame.pop("timestamp", None)  # the base handler stamps its frames
    return frame, closed.value.code, closed.value.reason


def _spy_on_log(monkeypatch: pytest.MonkeyPatch, route: Route) -> MagicMock:
    log = MagicMock()
    owner = collaboration_ws.collaboration_handler if route.module is base else None
    monkeypatch.setattr(owner or route.module, "logger", log)
    return log


@pytest.mark.parametrize("name", ROUTES)
def test_a_refused_token_closes_as_failed_authentication(
    monkeypatch: pytest.MonkeyPatch, client: TestClient, name: str
) -> None:
    route = ROUTES[name]
    monkeypatch.setattr(
        route.module,
        "get_current_user_from_ws",
        _raising(HTTPException(401, "Invalid or expired token")),
    )
    frame, code, reason = _open(client, route.path)
    assert (frame, code, reason or "") == (
        route.refused_frame,
        1008,
        route.refused_reason,
    )


@pytest.mark.parametrize(
    ("exc", "status_code"),
    [(PROVISIONING_FAILED, 503), (ConnectionError("database is down"), None)],
    ids=["provisioning-503", "database-error"],
)
@pytest.mark.parametrize("name", ROUTES)
def test_an_unchecked_token_closes_as_a_temporary_failure(
    monkeypatch: pytest.MonkeyPatch,
    client: TestClient,
    name: str,
    exc: Exception,
    status_code: int | None,
) -> None:
    route = ROUTES[name]
    log = _spy_on_log(monkeypatch, route)
    monkeypatch.setattr(route.module, "get_current_user_from_ws", _raising(exc))

    assert _open(client, route.path) == (route.temporary_frame, 1013, TEMPORARY_REASON)

    log.error.assert_called_once()
    assert log.error.call_args.args[0].endswith("_auth_failed")
    fields = log.error.call_args.kwargs
    assert fields["error_type"] == type(exc).__name__
    assert fields["status_code"] == status_code


@pytest.mark.parametrize("name", ROUTES)
def test_an_unconfigured_server_closes_as_a_temporary_failure(
    monkeypatch: pytest.MonkeyPatch, client: TestClient, name: str
) -> None:
    unconfigure_cognito(monkeypatch)
    monkeypatch.setattr("app.db.session.AsyncSessionLocal", _Session)
    route = ROUTES[name]
    assert _open(client, route.path, COGNITO_TOKEN) == (
        route.temporary_frame,
        1013,
        TEMPORARY_REASON,
    )


# ---------------------------------------------------------------------------
# The three operations sockets also look the caller's tenant up
# ---------------------------------------------------------------------------

TENANT_ROUTES = ["device-status", "coord-events", "ci-status"]


def _tenant_lookup_fails(monkeypatch: pytest.MonkeyPatch, exc: Exception) -> None:
    async def user(_token: str) -> Any:
        return SimpleNamespace(id=uuid4())

    setattr_ops(monkeypatch, "get_current_user_from_ws", user)
    setattr_ops(monkeypatch, "get_coord_identity_for_token", _raising(exc))


@pytest.mark.parametrize("name", TENANT_ROUTES)
def test_a_refused_tenant_keeps_its_detail(
    monkeypatch: pytest.MonkeyPatch, client: TestClient, name: str
) -> None:
    _tenant_lookup_fails(monkeypatch, HTTPException(403, "tenant_not_resolved"))
    assert _open(client, ROUTES[name].path) == (
        {"type": "error", "error": "tenant_not_resolved"},
        1008,
        "tenant_not_resolved",
    )


@pytest.mark.parametrize("name", TENANT_ROUTES)
def test_a_long_refusal_detail_is_cut_to_the_close_frame_limit(
    monkeypatch: pytest.MonkeyPatch, client: TestClient, name: str
) -> None:
    """Over 123 bytes the server cannot send the close frame at all."""
    _tenant_lookup_fails(monkeypatch, HTTPException(403, "x" * 300))
    assert _open(client, ROUTES[name].path) == (
        {"type": "error", "error": "x" * 300},
        1008,
        "x" * 120 + "...",
    )


@pytest.mark.parametrize(
    ("exc", "status_code"),
    [
        (HTTPException(429, "slow down"), 429),
        (HTTPException(502, "coord said: " + "x" * 300), 502),
        (HTTPException(504, "coord timed out"), 504),
        (RuntimeError("unexpected"), None),
    ],
    ids=["429", "502", "504", "unexpected"],
)
@pytest.mark.parametrize("name", TENANT_ROUTES)
def test_a_tenant_that_could_not_be_looked_up_is_a_temporary_failure(
    monkeypatch: pytest.MonkeyPatch,
    client: TestClient,
    name: str,
    exc: Exception,
    status_code: int | None,
) -> None:
    log = _spy_on_log(monkeypatch, ROUTES[name])
    _tenant_lookup_fails(monkeypatch, exc)

    assert _open(client, ROUTES[name].path) == (
        {"type": "error", "error": TEMPORARY},
        1013,
        TEMPORARY_REASON,
    )

    log.error.assert_called_once()
    event = name.replace("-", "_") + "_ws_tenant_lookup_failed"
    assert log.error.call_args.args == (event,)
    fields = log.error.call_args.kwargs
    assert fields["error_type"] == type(exc).__name__
    assert fields["status_code"] == status_code
    assert fields["error"] == str(exc)


# ---------------------------------------------------------------------------
# A route added later must use the rule too
# ---------------------------------------------------------------------------

_APP_ROOT = Path(__file__).resolve().parents[1] / "app"


#: The two lookups whose failure the rule classifies, with today's call counts.
AUTH_LOOKUPS = [("get_current_user_from_ws", 12), ("get_coord_identity_for_token", 3)]


def _calls(node: ast.AST, name: str) -> list[ast.Call]:
    return [
        n
        for n in ast.walk(node)
        if isinstance(n, ast.Call)
        and (
            (isinstance(n.func, ast.Name) and n.func.id == name)
            or (isinstance(n.func, ast.Attribute) and n.func.attr == name)
        )
    ]


def _unclassified_auth_handlers(
    tree: ast.AST, lookup: str = "get_current_user_from_ws"
) -> tuple[int, list[int]]:
    """Count the ``lookup`` calls inside a ``try ... except``; list the bad arms.

    Bad: the arm does not start with ``if <x> := classify_ws_auth_failure(<exc>)``.
    """
    guarded, bad = 0, []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Try):
            continue
        # Only the innermost try: an outer one's arms never see this failure.
        inside = sum(
            len(_calls(statement, lookup))
            for statement in node.body
            if not isinstance(statement, ast.Try | ast.With | ast.AsyncWith | ast.If)
        )
        if not inside or not node.handlers:
            continue
        guarded += inside
        for handler in node.handlers:
            first = handler.body[0]
            checks = (
                _calls(first.test, "classify_ws_auth_failure")
                if isinstance(first, ast.If)
                else []
            )
            if not any(
                isinstance(arg, ast.Name) and arg.id == handler.name
                for call in checks
                for arg in call.args
            ):
                bad.append(handler.lineno)
    return guarded, bad


@pytest.mark.parametrize(("lookup", "floor"), AUTH_LOOKUPS)
def test_every_socket_auth_handler_applies_the_rule(lookup: str, floor: int) -> None:
    total = 0
    for path in _APP_ROOT.rglob("*.py"):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        guarded, bad = _unclassified_auth_handlers(tree, lookup)
        assert not bad, f"{path.name}:{bad} does not call classify_ws_auth_failure"
        # A call with no ``except`` around it would escape the check above.
        assert guarded == len(_calls(tree, lookup)), f"{path.name}: unguarded {lookup}"
        total += guarded
        # A renamed import would hide its calls from this guard.
        assert not [
            alias.asname
            for node in ast.walk(tree)
            if isinstance(node, ast.ImportFrom)
            for alias in node.names
            if alias.name == lookup and alias.asname not in (None, lookup)
        ], f"{path.name} renames {lookup}"
    assert total >= floor  # non-vacuity floor


def test_a_second_except_arm_does_not_hide_an_unguarded_call() -> None:
    tree = ast.parse(
        "async def r(websocket):\n"
        "    try:\n"
        "        user = await get_current_user_from_ws(token)\n"
        "    except HTTPException as e:\n"
        "        if failure := classify_ws_auth_failure(e): ...\n"
        "    except Exception as e:\n"
        "        if failure := classify_ws_auth_failure(e): ...\n"
        "    await get_current_user_from_ws(token)\n"
    )
    assert _unclassified_auth_handlers(tree) == (1, [])
    assert len(_calls(tree, "get_current_user_from_ws")) == 2


def test_the_guard_sees_a_call_through_the_module() -> None:
    tree = ast.parse(
        "async def r(websocket):\n"
        "    try:\n"
        "        user = await deps.get_current_user_from_ws(token)\n"
        "    except Exception as e:\n"
        "        await refuse(websocket)\n"
    )
    assert _unclassified_auth_handlers(tree) == (1, [4])


def test_the_guard_sees_a_handler_that_only_mentions_the_rule() -> None:
    tree = ast.parse(
        "async def r(websocket):\n"
        "    try:\n"
        "        user = await get_current_user_from_ws(token)\n"
        "    except Exception as e:\n"
        "        note = 'classify_ws_auth_failure'\n"
        "        classify_ws_auth_failure(other)\n"
    )
    assert _unclassified_auth_handlers(tree) == (1, [4])


def test_a_logged_cause_is_bounded() -> None:
    failure = classify_ws_auth_failure(HTTPException(502, "x" * 5000))
    assert failure is not None
    assert len(failure.log_fields["error"]) == 500
