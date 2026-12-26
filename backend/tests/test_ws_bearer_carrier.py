"""WebSocket bearer carriers: header, subprotocol, query, then (opt-in) cookie.

Plan ``2026-12-21-websocket-bearer-tokens-ride-the-url-query-and-reach-every-log-layer``
Phase 4. A ``?token=`` bearer lands in every proxy and access log, so every
``@router.websocket`` route resolves its bearer through
:func:`app.api.deps.resolve_ws_bearer`, which prefers the non-URL carriers,
counts which carrier each handshake used on ``ws_auth_carrier{route,carrier}``,
and accepts with the ``qontinui.bearer`` subprotocol only when it was offered.
"""

from __future__ import annotations

import ast
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.api import deps
from app.api.deps import (
    WS_BEARER_SUBPROTOCOL,
    accept_ws,
    resolve_ws_bearer,
    ws_bearer_subprotocol,
)
from app.core import ws_auth_metrics
from app.core.log_sanitizer import CREDENTIAL_QUERY_PARAMS, REDACTED_VALUE
from app.core.sentry_config import before_send_filter, before_send_transaction_filter
from tests._ops_patch import setattr_ops


class _FakeWS:
    """The handshake surface ``resolve_ws_bearer`` reads."""

    def __init__(
        self,
        *,
        headers: dict[str, str] | None = None,
        subprotocols: list[str] | None = None,
        cookies: dict[str, str] | None = None,
        query: dict[str, str] | None = None,
        route_path: str | None = "/api/v1/things/{thing_id}/ws",
    ) -> None:
        self.headers = headers or {}
        self.cookies = cookies or {}
        self.query_params = query or {}
        self.scope: dict[str, Any] = {"subprotocols": list(subprotocols or [])}
        if route_path is not None:
            self.scope["route"] = SimpleNamespace(path=route_path)
        self.accept_calls: list[dict[str, Any]] = []

    async def accept(self, **kwargs: Any) -> None:
        self.accept_calls.append(kwargs)


@pytest.fixture(autouse=True)
def _zero_counter() -> None:
    ws_auth_metrics.reset_ws_auth_carrier_counts()


# ---------------------------------------------------------------------------
# resolve_ws_bearer — each carrier, and the priority order between them
# ---------------------------------------------------------------------------


def test_resolver_reads_the_authorization_header() -> None:
    ws = _FakeWS(headers={"Authorization": "Bearer hdr-tok"})
    assert resolve_ws_bearer(ws) == ("hdr-tok", "header")  # type: ignore[arg-type]


def test_resolver_reads_the_bearer_subprotocol() -> None:
    ws = _FakeWS(subprotocols=[WS_BEARER_SUBPROTOCOL, "sub-tok"])
    assert resolve_ws_bearer(ws) == ("sub-tok", "subprotocol")  # type: ignore[arg-type]


def test_resolver_reads_the_access_token_cookie_when_the_route_allows_it() -> None:
    ws = _FakeWS(cookies={"access_token": "cookie-tok"})
    assert resolve_ws_bearer(ws, allow_cookie=True) == ("cookie-tok", "cookie")  # type: ignore[arg-type]


def test_resolver_ignores_the_cookie_by_default() -> None:
    ws = _FakeWS(cookies={"access_token": "cookie-tok"})
    assert resolve_ws_bearer(ws) == (None, "none")  # type: ignore[arg-type]


def test_query_beats_a_stale_cookie() -> None:
    ws = _FakeWS(cookies={"access_token": "stale-cookie"}, query={"token": "fresh"})
    assert resolve_ws_bearer(ws, allow_cookie=True) == ("fresh", "query")  # type: ignore[arg-type]


def test_resolver_falls_back_to_the_token_query_param() -> None:
    ws = _FakeWS(query={"token": "query-tok"})
    assert resolve_ws_bearer(ws) == ("query-tok", "query")  # type: ignore[arg-type]


def test_resolver_reports_none_when_no_carrier_has_a_token() -> None:
    assert resolve_ws_bearer(_FakeWS()) == (None, "none")  # type: ignore[arg-type]


def test_resolver_priority_is_header_subprotocol_query_cookie() -> None:
    every = {
        "headers": {"authorization": "Bearer hdr-tok"},
        "subprotocols": [WS_BEARER_SUBPROTOCOL, "sub-tok"],
        "cookies": {"access_token": "cookie-tok"},
        "query": {"token": "query-tok"},
    }
    expected = [
        ("headers", ("hdr-tok", "header")),
        ("subprotocols", ("sub-tok", "subprotocol")),
        ("query", ("query-tok", "query")),
        ("cookies", ("cookie-tok", "cookie")),
    ]
    remaining = dict(every)
    for carrier_key, want in expected:
        ws = _FakeWS(**remaining)  # type: ignore[arg-type]
        assert resolve_ws_bearer(ws, allow_cookie=True) == want  # type: ignore[arg-type]
        remaining.pop(carrier_key)


@pytest.mark.parametrize("value", ["Bearer ", "Bearer", "bearer    "])
def test_an_empty_bearer_header_is_the_header_carrier_not_a_fall_through(
    value: str,
) -> None:
    ws = _FakeWS(
        headers={"authorization": value},
        subprotocols=[WS_BEARER_SUBPROTOCOL, "sub-tok"],
        cookies={"access_token": "cookie-tok"},
        query={"token": "query-tok"},
    )
    assert resolve_ws_bearer(ws, allow_cookie=True) == (None, "header")  # type: ignore[arg-type]


def test_resolver_ignores_a_non_bearer_authorization_header() -> None:
    ws = _FakeWS(headers={"authorization": "Basic abc"}, query={"token": "q"})
    assert resolve_ws_bearer(ws) == ("q", "query")  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Subprotocol parsing
# ---------------------------------------------------------------------------


def test_subprotocol_token_is_the_item_right_after_the_marker() -> None:
    ws = _FakeWS(subprotocols=["graphql-ws", WS_BEARER_SUBPROTOCOL, "tok", "x"])
    assert resolve_ws_bearer(ws) == ("tok", "subprotocol")  # type: ignore[arg-type]


def test_subprotocol_marker_with_no_token_after_it_is_not_a_carrier() -> None:
    ws = _FakeWS(subprotocols=[WS_BEARER_SUBPROTOCOL], query={"token": "q"})
    assert resolve_ws_bearer(ws) == ("q", "query")  # type: ignore[arg-type]


def test_other_subprotocols_without_the_marker_carry_no_token() -> None:
    ws = _FakeWS(subprotocols=["graphql-ws", "not-a-token"])
    assert resolve_ws_bearer(ws) == (None, "none")  # type: ignore[arg-type]


def test_subprotocol_is_parsed_from_the_raw_header_when_scope_has_none() -> None:
    ws = _FakeWS(
        headers={"sec-websocket-protocol": f"chat, {WS_BEARER_SUBPROTOCOL}, raw-tok"}
    )
    ws.scope.pop("subprotocols")
    assert resolve_ws_bearer(ws) == ("raw-tok", "subprotocol")  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# accept_ws — select the marker only when offered, never the token
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_accept_selects_the_marker_when_the_client_offered_it() -> None:
    ws = _FakeWS(subprotocols=[WS_BEARER_SUBPROTOCOL, "secret-tok"])
    assert ws_bearer_subprotocol(ws) == WS_BEARER_SUBPROTOCOL  # type: ignore[arg-type]
    await accept_ws(ws)  # type: ignore[arg-type]
    assert ws.accept_calls == [{"subprotocol": WS_BEARER_SUBPROTOCOL}]
    assert "secret-tok" not in repr(ws.accept_calls)


@pytest.mark.asyncio
async def test_accept_passes_no_subprotocol_when_the_marker_was_not_offered() -> None:
    ws = _FakeWS(subprotocols=["graphql-ws"], query={"token": "q"})
    assert ws_bearer_subprotocol(ws) is None  # type: ignore[arg-type]
    await accept_ws(ws)  # type: ignore[arg-type]
    assert ws.accept_calls == [{}]


# ---------------------------------------------------------------------------
# ws_auth_carrier{route,carrier}
# ---------------------------------------------------------------------------


def test_counter_increments_by_route_template_and_carrier() -> None:
    route = "/api/v1/ws/projects/{project_id}/sync"
    resolve_ws_bearer(_FakeWS(route_path=route, query={"token": "a"}))  # type: ignore[arg-type]
    resolve_ws_bearer(_FakeWS(route_path=route, query={"token": "b"}))  # type: ignore[arg-type]
    resolve_ws_bearer(
        _FakeWS(route_path=route, headers={"authorization": "Bearer c"})  # type: ignore[arg-type]
    )
    resolve_ws_bearer(_FakeWS(route_path=None))  # type: ignore[arg-type]
    counts = ws_auth_metrics.ws_auth_carrier_counts()
    assert counts == {
        (route, "query"): 2,
        (route, "header"): 1,
        ("unknown", "none"): 1,
    }


def test_counter_log_event_carries_no_token_value(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    events: list[tuple[str, dict[str, Any]]] = []
    monkeypatch.setattr(
        ws_auth_metrics.logger,
        "info",
        lambda event, **kw: events.append((event, kw)),
    )
    resolve_ws_bearer(_FakeWS(subprotocols=[WS_BEARER_SUBPROTOCOL, "hush-tok"]))  # type: ignore[arg-type]
    assert events == [
        (
            "ws_auth_carrier",
            {"route": "/api/v1/things/{thing_id}/ws", "carrier": "subprotocol"},
        )
    ]


# ---------------------------------------------------------------------------
# get_current_user_from_ws resolves from the socket when given no token
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_get_current_user_from_ws_resolves_the_socket_bearer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import app.auth.cognito_user as cognito_user

    seen: list[str] = []
    user = SimpleNamespace(id=uuid4(), is_active=True)

    async def _verify(token: str, db: Any) -> Any:
        seen.append(token)
        return user

    class _Session:
        async def __aenter__(self) -> Any:
            return SimpleNamespace(commit=AsyncMock())

        async def __aexit__(self, *exc: object) -> None:
            return None

    import app.db.session as db_session

    monkeypatch.setattr(cognito_user, "verify_cognito_token_and_resolve_user", _verify)
    monkeypatch.setattr(db_session, "AsyncSessionLocal", lambda: _Session())

    ws = _FakeWS(headers={"authorization": "Bearer from-header"})
    assert await deps.get_current_user_from_ws(websocket=ws) is user  # type: ignore[arg-type]
    assert seen == ["from-header"]


# ---------------------------------------------------------------------------
# Route integration: the runner chat relay over a real TestClient handshake
# ---------------------------------------------------------------------------

_CHAT_ROUTE = "/api/v1/runners/{runner_id}/chat"


class _NoDevices:
    """``AsyncSessionLocal`` whose device lookup finds nothing — the handshake
    gets past auth and is refused at the ownership check."""

    def __call__(self) -> _NoDevices:
        return self

    async def __aenter__(self) -> _NoDevices:
        return self

    async def __aexit__(self, *exc: object) -> None:
        return None

    async def execute(self, stmt: Any) -> MagicMock:
        result = MagicMock()
        result.scalar_one_or_none = MagicMock(return_value=None)
        return result


@pytest.fixture
def chat_client(monkeypatch: pytest.MonkeyPatch) -> tuple[TestClient, list[str]]:
    from app.api.v1.endpoints import runner_chat_ws

    seen: list[str] = []

    async def _user(token: str) -> Any:
        seen.append(token)
        return SimpleNamespace(id=uuid4())

    monkeypatch.setattr(runner_chat_ws, "get_current_user_from_ws", _user)
    monkeypatch.setattr(runner_chat_ws, "AsyncSessionLocal", _NoDevices())
    app = FastAPI()
    app.include_router(runner_chat_ws.router, prefix="/api/v1/runners")
    return TestClient(app), seen


def _open_chat(
    client: TestClient, path_suffix: str = "", **kwargs: Any
) -> tuple[str | None, dict[str, Any]]:
    url = f"/api/v1/runners/{uuid4()}/chat{path_suffix}"
    with client.websocket_connect(url, **kwargs) as ws:
        frame = ws.receive_json()
        accepted = ws.accepted_subprotocol
        with pytest.raises(WebSocketDisconnect):
            ws.receive_json()
    return accepted, frame


def test_chat_route_authenticates_by_header(
    chat_client: tuple[TestClient, list[str]],
) -> None:
    client, seen = chat_client
    accepted, frame = _open_chat(client, headers={"Authorization": "Bearer h-tok"})
    assert seen == ["h-tok"]
    assert accepted is None
    assert frame == {"type": "error", "message": "Runner not found or not owned by you"}
    assert ws_auth_metrics.ws_auth_carrier_counts() == {(_CHAT_ROUTE, "header"): 1}


def test_chat_route_authenticates_by_subprotocol_and_selects_only_the_marker(
    chat_client: tuple[TestClient, list[str]],
) -> None:
    client, seen = chat_client
    accepted, _frame = _open_chat(client, subprotocols=[WS_BEARER_SUBPROTOCOL, "s-tok"])
    assert seen == ["s-tok"]
    assert accepted == WS_BEARER_SUBPROTOCOL
    assert ws_auth_metrics.ws_auth_carrier_counts() == {(_CHAT_ROUTE, "subprotocol"): 1}


def test_chat_route_still_authenticates_by_query(
    chat_client: tuple[TestClient, list[str]],
) -> None:
    client, seen = chat_client
    accepted, _frame = _open_chat(client, "?token=q-tok")
    assert seen == ["q-tok"]
    assert accepted is None
    assert ws_auth_metrics.ws_auth_carrier_counts() == {(_CHAT_ROUTE, "query"): 1}


def test_chat_route_with_no_bearer_is_refused_and_counted_as_none(
    chat_client: tuple[TestClient, list[str]],
) -> None:
    client, seen = chat_client
    _accepted, frame = _open_chat(client)
    assert seen == []
    assert frame == {"type": "error", "message": "Authentication required."}
    assert ws_auth_metrics.ws_auth_carrier_counts() == {(_CHAT_ROUTE, "none"): 1}


def test_chat_route_still_authenticates_by_its_pre_existing_cookie(
    chat_client: tuple[TestClient, list[str]],
) -> None:
    client, seen = chat_client
    _accepted, _frame = _open_chat(client, headers={"Cookie": "access_token=c-tok"})
    assert seen == ["c-tok"]
    assert ws_auth_metrics.ws_auth_carrier_counts() == {(_CHAT_ROUTE, "cookie"): 1}


def test_a_cookie_only_handshake_to_an_operations_route_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The operations bridges never read the cookie: a browser attaches it to
    a cross-site handshake, and no route checks Origin."""
    from app.api.v1.endpoints import operations

    called: list[str] = []

    async def _user(token: str) -> Any:
        called.append(token)
        return SimpleNamespace(id=uuid4())

    setattr_ops(monkeypatch, "get_current_user_from_ws", _user)
    route = "/api/v1/operations/device-status/ws"
    app = FastAPI()
    app.add_api_websocket_route(route, operations.websocket_device_status)
    with TestClient(app).websocket_connect(
        route, headers={"Cookie": "access_token=c-tok"}
    ) as ws:
        frame = ws.receive_json()
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_json()
    assert frame == {"type": "error", "error": "Missing authentication token"}
    assert closed.value.code == 1008
    assert called == []
    assert ws_auth_metrics.ws_auth_carrier_counts() == {(route, "none"): 1}


_ANNOTATIONS_ROUTE = "/api/v1/ws/annotations/{annotation_set_id}"


class _NoUsers:
    """``AsyncSessionLocal`` for the base handler: the user re-fetch finds no
    row, so an authenticated handshake ends at "User not found" (1008)."""

    def __call__(self) -> _NoUsers:
        return self

    async def execute(self, stmt: Any) -> MagicMock:
        result = MagicMock()
        result.scalar_one_or_none = MagicMock(return_value=None)
        return result

    async def close(self) -> None:
        return None

    async def rollback(self) -> None:
        return None


@pytest.fixture
def annotations_client(monkeypatch: pytest.MonkeyPatch) -> tuple[TestClient, list[str]]:
    from app.api.v1.endpoints import annotations_ws
    from app.websockets import base
    from app.websockets.rate_limiter import RateLimiter

    seen: list[str] = []

    async def _user(token: str) -> Any:
        seen.append(token)
        return SimpleNamespace(id=uuid4())

    monkeypatch.setattr(base, "get_current_user_from_ws", _user)
    monkeypatch.setattr(base, "AsyncSessionLocal", _NoUsers())
    monkeypatch.setattr(
        RateLimiter, "check_connection_rate_limit", classmethod(lambda *a, **k: True)
    )
    app = FastAPI()
    app.include_router(annotations_ws.router, prefix="/api/v1")
    return TestClient(app), seen


def _open_annotations(client: TestClient, **kwargs: Any) -> tuple[dict[str, Any], int]:
    with client.websocket_connect("/api/v1/ws/annotations/set-1", **kwargs) as ws:
        frame = ws.receive_json()
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_json()
    return frame, closed.value.code


def test_annotations_route_with_no_bearer_gets_an_error_frame_and_1008(
    annotations_client: tuple[TestClient, list[str]],
) -> None:
    client, seen = annotations_client
    frame, code = _open_annotations(client)
    assert frame["type"] == "error"
    assert "Authentication required" in frame["message"]
    assert code == 1008
    assert seen == []
    assert ws_auth_metrics.ws_auth_carrier_counts() == {(_ANNOTATIONS_ROUTE, "none"): 1}


def test_annotations_route_authenticates_a_cookie_only_handshake(
    annotations_client: tuple[TestClient, list[str]],
) -> None:
    """Base let the cookie through behind an empty ``?token=``; it still does."""
    client, seen = annotations_client
    frame, code = _open_annotations(client, headers={"Cookie": "access_token=c-tok"})
    assert seen == ["c-tok"]
    assert frame["type"] == "error" and frame["message"] == "User not found"
    assert code == 1008
    assert ws_auth_metrics.ws_auth_carrier_counts() == {
        (_ANNOTATIONS_ROUTE, "cookie"): 1
    }


# ---------------------------------------------------------------------------
# Every websocket route resolves through the one resolver
# ---------------------------------------------------------------------------

_APP_ROOT = Path(__file__).resolve().parents[1] / "app"


def _websocket_route_functions() -> list[tuple[Path, ast.AsyncFunctionDef]]:
    found = []
    for path in _APP_ROOT.rglob("*.py"):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if not isinstance(node, ast.AsyncFunctionDef):
                continue
            for dec in node.decorator_list:
                if (
                    isinstance(dec, ast.Call)
                    and isinstance(dec.func, ast.Attribute)
                    and dec.func.attr == "websocket"
                ):
                    found.append((path, node))
    return found


_AUTH_CALLS = frozenset(
    {"handle_connection", "resolve_ws_bearer", "get_current_user_from_ws"}
)


def _calls_with_the_socket(fn: ast.AsyncFunctionDef) -> set[str]:
    """Names of the auth entry points ``fn`` actually CALLS with its socket."""
    socket = fn.args.args[0].arg if fn.args.args else "websocket"
    called: set[str] = set()
    for node in ast.walk(fn):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        name = (
            func.attr
            if isinstance(func, ast.Attribute)
            else func.id
            if isinstance(func, ast.Name)
            else None
        )
        if name not in _AUTH_CALLS:
            continue
        passes_socket = any(
            isinstance(a, ast.Name) and a.id == socket for a in node.args
        ) or any(
            k.arg == "websocket"
            and isinstance(k.value, ast.Name)
            and k.value.id == socket
            for k in node.keywords
        )
        if passes_socket:
            called.add(name)
    return called


def test_every_websocket_route_resolves_its_bearer_through_the_resolver() -> None:
    routes = _websocket_route_functions()
    # Non-vacuity floor. 15 until the writer-less testing store and its
    # ``testing_ws.py`` route were deleted (verification-stores plan, Phase 3);
    # 14 until ``collaboration_ws.py`` was (plan
    # ``2026-12-23-remove-the-unreachable-realtime-project-collaboration-layer``).
    assert len(routes) >= 13
    for path, fn in routes:
        source = ast.unparse(fn)
        assert "websocket.accept()" not in source, (
            f"{path.name}:{fn.name} accepts without accept_ws"
        )
        assert 'query_params.get("token")' not in source
        assert "query_params.get('token')" not in source
        args = [a.arg for a in fn.args.args + fn.args.kwonlyargs]
        assert "token" not in args, f"{path.name}:{fn.name} still takes ?token="
        assert _calls_with_the_socket(fn), (
            f"{path.name}:{fn.name} does not hand its socket to resolve_ws_bearer, "
            "get_current_user_from_ws or a handler's handle_connection"
        )


def test_the_socket_guard_ignores_a_name_that_is_only_mentioned() -> None:
    fn = ast.parse(
        "async def r(websocket):\n"
        "    note = 'handle_connection resolve_ws_bearer'\n"
        "    resolve_ws_bearer(other)\n"
    ).body[0]
    assert isinstance(fn, ast.AsyncFunctionDef)
    assert _calls_with_the_socket(fn) == set()


_COOKIE_ROUTES = {
    # Routes that read the access_token cookie before the resolver existed
    # (verified against 9e10112aa); every other route must not.
    "automation_ws.py",
    "project_sync.py",
    "runner_chat_ws.py",
    "runner_command_ws.py",
    "runner_terminal_ws.py",
    "base.py",
}


def test_only_the_pre_existing_cookie_routes_opt_into_the_cookie() -> None:
    opted = set()
    for path in _APP_ROOT.rglob("*.py"):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Name)
                and node.func.id == "resolve_ws_bearer"
                and any(
                    k.arg == "allow_cookie"
                    and isinstance(k.value, ast.Constant)
                    and k.value.value is True
                    for k in node.keywords
                )
            ):
                opted.add(path.name)
    assert opted == _COOKIE_ROUTES


# ---------------------------------------------------------------------------
# Sentry scrub + log sanitizer
# ---------------------------------------------------------------------------


def _ws_event(**extra: Any) -> Any:
    return {
        **extra,
        "request": {
            "url": "https://api.example/api/v1/ws/x?token=t1&keep=1&id_token=t2#frag",
            "query_string": "access_token=t3&keep=1&Token=t4",
            "headers": {
                "Sec-WebSocket-Protocol": f"{WS_BEARER_SUBPROTOCOL}, t5",
                "User-Agent": "ua",
            },
        },
    }


def _assert_ws_scrubbed(request: dict[str, Any]) -> None:
    assert request["headers"] == {"User-Agent": "ua"}
    assert request["query_string"] == "[Filtered]"
    assert request["url"] == f"https://api.example/api/v1/ws/x?{REDACTED_VALUE}#frag"
    for secret in ("t1", "t2", "t3", "t4", "t5"):
        assert secret not in str(request)


def test_sentry_scrub_drops_the_subprotocol_header_and_redacts_query_tokens() -> None:
    out = before_send_filter(_ws_event(), {})
    assert out is not None
    _assert_ws_scrubbed(out["request"])


def test_sentry_transaction_events_are_scrubbed_too() -> None:
    out = before_send_transaction_filter(_ws_event(type="transaction"), {})
    assert out is not None
    assert out["type"] == "transaction"
    _assert_ws_scrubbed(out["request"])


def test_sentry_init_wires_the_transaction_scrub(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import sentry_sdk

    from app.core import sentry_config

    captured: dict[str, Any] = {}
    monkeypatch.delenv("TESTING", raising=False)
    monkeypatch.setattr(sentry_sdk, "init", lambda **kw: captured.update(kw))
    sentry_config.configure_sentry(dsn="https://k@example.invalid/1")
    assert captured["before_send_transaction"] is before_send_transaction_filter


def test_sentry_scrub_leaves_a_url_without_a_bearer_alone() -> None:
    event: Any = {
        "request": {"url": "https://a/x?page=2#f", "query_string": "page=2&q=a"}
    }
    out = before_send_filter(event, {})
    assert out is not None
    assert out["request"] == {
        "url": "https://a/x?page=2#f",
        # Every route's query string is filtered, whatever it names.
        "query_string": "[Filtered]",
    }


def test_sentry_scrub_tolerates_an_event_without_a_request() -> None:
    assert before_send_filter({"message": "x"}, {}) == {"message": "x"}  # type: ignore[arg-type]


def test_token_is_a_credential_query_param() -> None:
    assert "token" in CREDENTIAL_QUERY_PARAMS


def test_a_host_header_with_a_token_query_cannot_hide_the_ingest_from_the_scrub() -> (
    None
):
    """The WebSocket scrub rewrites the URL from its first ``?``. Run before the
    ingest's own scrub, it would cut away the path that names the ingest."""
    host = "api.example:?token=x"
    path = "/api/v1/client-telemetry/events"

    def event() -> Any:
        return {
            "request": {
                "url": f"https://{host}{path}",
                "method": "POST",
                "headers": {"Host": host, "User-Agent": "ua"},
            }
        }

    out = before_send_filter(event(), {})
    assert out is not None
    assert out["request"] == {"url": path, "method": "POST"}
    assert before_send_transaction_filter(event(), {}) is None
