"""Every 429 this backend answers names the lane it was refused on.

Plan ``2026-11-23-an-exec-mode-pass-draws-an-unattributed-load-time-429``,
Phase 2. An exec-mode pass on qontinui.io drew a load-time 429 that no
instrument could attribute: the refusal body said ``RATE_LIMIT_EXCEEDED`` and
nothing else, so a reader could not tell WHICH limiter refused, or what kind of
key that limiter's bucket was keyed on (a bearer, a peer address, a user id, or
a proxy address every caller shares).

``rate_limit_exceeded_handler`` therefore stamps two headers on every refusal,
and logs one ``rate_limit_refused`` line carrying the same fields:

* ``X-RateLimit-Lane`` — ``<limiter>:<scope or route template>``: WHICH module
  limiter refused (``user``, ``default``, ``auth``, ``api``, ``refresh``; else
  ``unknown``), then the limit's scope when it has one, else the ROUTE
  TEMPLATE (``user:/api/v1/users/me``, ``user:/probe/{item_id}``) — never the
  concrete path, which can carry an id.
* ``X-RateLimit-Key-Kind`` — ``user`` | ``bearer`` | ``peer`` | ``ip``, the kind
  of key the refusing bucket is keyed on. Never the key itself: a key is a
  bearer digest, an address or a user id, and none of those belongs in a header
  a browser can read or a log line an operator ships.

The same two headers reach a client from every other 429 this backend
answers, and the last sections of this file enforce that over ``backend/app``
by walking its source:

* a 429 this backend builds itself (``status_code=429`` /
  ``status.HTTP_429_*``) passes ``headers=refusal_headers(...)``;
* a status passed through from an UPSTREAM answer (``<expr>.status_code`` —
  coord, or a runner) goes through ``app.middleware.upstream_refusal``, which
  on a 429 names the lane ``<upstream>:<route template>``, key kind
  ``upstream``, and the upstream's own ``Retry-After``. Re-renders of this
  app's own errors are listed by name with their reason.

A status held in a plain variable is outside what the walk can trace.

The tests assert on the fixture's LITERAL token, addresses and user id, so a
handler that leaked any of them fails here whatever shape the leak takes.
"""

from __future__ import annotations

import ast
import hashlib
import logging
import pathlib
from collections import Counter
from collections.abc import Mapping
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI, Request, WebSocket
from fastapi.testclient import TestClient
from slowapi.errors import RateLimitExceeded
from slowapi.util import get_remote_address
from starlette.middleware.base import BaseHTTPMiddleware
from structlog.testing import capture_logs

from app.middleware.rate_limit import (
    get_authorization_identifier,
    get_client_telemetry_global_identifier,
    get_peer_ip_identifier,
    get_user_identifier,
    rate_limit_exceeded_handler,
    user_limiter,
)

API_PREFIX = "/api/v1"

#: Fixture literals. Each one must appear in NO header and NO log line.
BEARER = "fixture-bearer-7d1e0c-never-echo"
BEARER_DIGEST = hashlib.sha256(BEARER.encode("utf-8")).hexdigest()[:32]
CLIENT_HOST = "203.0.113.77"
FORWARDED_LEFT = "198.51.100.23"
FORWARDED_RIGHT = "192.0.2.41"
USER_ID = "5b0c7a7e-9a4f-4c55-8d3e-0e1f2a3b4c5d"

SECRETS = (BEARER, BEARER_DIGEST, CLIENT_HOST, FORWARDED_LEFT, FORWARDED_RIGHT, USER_ID)


@pytest.fixture(autouse=True)
def _fresh_rate_limit_bucket():
    """Empty counters, and the probe routes this file registers on
    ``user_limiter`` removed again: slowapi keeps a route's limits on the
    limiter for its lifetime, so they would otherwise outlive the test."""
    route_limits = {k: list(v) for k, v in user_limiter._route_limits.items()}
    dynamic = {k: list(v) for k, v in user_limiter._dynamic_route_limits.items()}
    user_limiter.reset()
    yield
    user_limiter.reset()
    user_limiter._route_limits.clear()
    user_limiter._route_limits.update(route_limits)
    user_limiter._dynamic_route_limits.clear()
    user_limiter._dynamic_route_limits.update(dynamic)


def _headers() -> dict[str, str]:
    return {
        "Authorization": f"Bearer {BEARER}",
        "X-Forwarded-For": f"{FORWARDED_LEFT}, {FORWARDED_RIGHT}",
    }


def _assert_leaks_nothing(texts: list[str]) -> None:
    for text in texts:
        for secret in SECRETS:
            assert secret not in text, f"{secret!r} leaked into {text!r}"


# --------------------------------------------------------------------------
# (c) GET /api/v1/users/me — the real route, the real limiter
# --------------------------------------------------------------------------


def _users_app() -> FastAPI:
    from app.api.deps import get_current_active_user_async
    from app.api.v1.endpoints.users import router as users_router

    app = FastAPI()
    # A read-schema-valid user, so the 200 calls under the limit answer 200
    # rather than a response-validation 500.
    now = datetime.now(UTC)
    user = SimpleNamespace(
        id=UUID(USER_ID),
        email="fixture@example.com",
        username="fixture",
        is_active=True,
        is_superuser=False,
        is_verified=True,
        subscription_tier="free",
        created_at=now,
        updated_at=now,
    )
    app.dependency_overrides[get_current_active_user_async] = lambda: user
    app.add_exception_handler(RateLimitExceeded, rate_limit_exceeded_handler)  # type: ignore[arg-type]
    app.include_router(users_router, prefix=f"{API_PREFIX}/users")
    return app


def test_a_users_me_refusal_names_its_lane_and_key_kind() -> None:
    """``GET /api/v1/users/me`` is ``user_limiter.limit("200 per minute")``.
    The 201st call in one window is refused, and the refusal says where."""
    client = TestClient(_users_app(), client=(CLIENT_HOST, 50000))
    for n in range(200):
        resp = client.get(f"{API_PREFIX}/users/me", headers=_headers())
        assert resp.status_code == 200, (n, resp.status_code, resp.text)
    refused = client.get(f"{API_PREFIX}/users/me", headers=_headers())
    assert refused.status_code == 429
    assert refused.json()["error"] == "RATE_LIMIT_EXCEEDED"
    assert refused.headers["X-RateLimit-Lane"] == f"user:{API_PREFIX}/users/me"
    # `get_user_identifier` keys on the presented bearer's digest (plan Phase
    # 4): the bucket this refusal drew on is this caller's token, and the
    # header says so.
    assert refused.headers["X-RateLimit-Key-Kind"] == "bearer"
    _assert_leaks_nothing([f"{k}: {v}" for k, v in refused.headers.items()])


# --------------------------------------------------------------------------
# (d) every key function: the kind is named, the key never is
# --------------------------------------------------------------------------


class _AttachUser(BaseHTTPMiddleware):
    """Sets ``request.state.user``, which ``get_user_identifier`` must ignore:
    a user id must never reach a key (or a header, or a log)."""

    async def dispatch(self, request: Request, call_next: Any) -> Any:
        request.state.user = SimpleNamespace(id=USER_ID)
        return await call_next(request)


def _probe_app(
    key_func: Any,
    *,
    attach_user: bool = False,
    limit: str = "1 per minute",
    shared_scope: str | None = None,
    request_id_middleware: bool = False,
) -> FastAPI:
    app = FastAPI()
    app.add_exception_handler(RateLimitExceeded, rate_limit_exceeded_handler)  # type: ignore[arg-type]
    if attach_user:
        app.add_middleware(_AttachUser)
    if request_id_middleware:
        from app.middleware.request_id import RequestIDMiddleware

        app.add_middleware(RequestIDMiddleware)

    async def probe(request: Request, item_id: str) -> dict[str, str]:
        return {"ok": item_id}

    # slowapi registers a route's limits under `<module>.<function name>` and
    # EXTENDS that list on every decoration, so each probe gets its own name
    # rather than inheriting the previous parametrization's limit.
    probe.__name__ = f"probe_{uuid4().hex}"
    decorator = (
        user_limiter.limit(limit, key_func=key_func)
        if shared_scope is None
        else user_limiter.shared_limit(limit, scope=shared_scope, key_func=key_func)
    )
    limited = decorator(probe)
    app.get("/probe/{item_id}")(limited)
    return app


@pytest.mark.parametrize(
    ("key_func", "attach_user", "kind"),
    [
        (get_authorization_identifier, False, "bearer"),
        (get_peer_ip_identifier, False, "peer"),
        (get_remote_address, False, "ip"),
        (get_user_identifier, False, "bearer"),
        # `request.state.user` is no longer read: a set user changes nothing,
        # and the user id never reaches the key.
        (get_user_identifier, True, "bearer"),
        # The client-telemetry ingest's one shared bucket. Unregistered, the
        # `global:` prefix reads `unknown`; registered but missing from
        # REFUSAL_KEY_KINDS, `refusal_headers` raises and the refusal is a 500.
        (get_client_telemetry_global_identifier, False, "global"),
    ],
    ids=[
        "bearer",
        "peer",
        "remote-address",
        "user-fn-bearer",
        "user-fn-ignores-state-user",
        "global",
    ],
)
def test_the_refusal_names_the_key_kind_and_never_the_key(
    key_func: Any, attach_user: bool, kind: str
) -> None:
    client = TestClient(
        _probe_app(key_func, attach_user=attach_user), client=(CLIENT_HOST, 50000)
    )
    _assert_refusal_names_kind_and_leaks_nothing(client, _headers(), kind)


def test_a_set_state_user_with_no_bearer_keys_on_the_peer() -> None:
    """With no credential presented, ``get_user_identifier`` keys on the peer
    even when ``request.state.user`` is set: it never reads that attribute."""
    client = TestClient(
        _probe_app(get_user_identifier, attach_user=True), client=(CLIENT_HOST, 50000)
    )
    headers = {k: v for k, v in _headers().items() if k != "Authorization"}
    _assert_refusal_names_kind_and_leaks_nothing(client, headers, "peer")


@pytest.mark.parametrize(
    "key_func", [get_peer_ip_identifier, get_user_identifier], ids=["peer", "user-fn"]
)
def test_a_trusted_proxy_peers_forwarded_address_never_leaks(
    key_func: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Behind a trusted proxy the key is the RIGHTMOST forwarded address;
    that address must not reach a header, the body or a log either."""
    from app.middleware import rate_limit as rate_limit_module

    monkeypatch.setattr(
        rate_limit_module.settings,
        "RATE_LIMIT_TRUSTED_PROXY_CIDRS",
        f"{CLIENT_HOST}/32",
    )
    headers = {k: v for k, v in _headers().items() if k != "Authorization"}
    # The trusted path really ran: the key is the rightmost forwarded entry.
    probe = Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/",
            "headers": [(k.lower().encode(), v.encode()) for k, v in headers.items()],
            "client": (CLIENT_HOST, 50000),
        }
    )
    assert rate_limit_module.peer_ip(probe) == FORWARDED_RIGHT
    client = TestClient(_probe_app(key_func), client=(CLIENT_HOST, 50000))
    _assert_refusal_names_kind_and_leaks_nothing(client, headers, "peer")


def _assert_refusal_names_kind_and_leaks_nothing(
    client: TestClient, headers: dict[str, str], kind: str
) -> None:
    item = str(uuid4())
    with capture_logs() as logs:
        assert client.get(f"/probe/{item}", headers=headers).status_code == 200
        refused = client.get(f"/probe/{item}", headers=headers)
    assert refused.status_code == 429
    assert refused.headers["X-RateLimit-Key-Kind"] == kind
    # The route TEMPLATE: the concrete path carries the item id.
    assert refused.headers["X-RateLimit-Lane"] == "user:/probe/{item_id}"
    body = refused.json()
    assert body["lane"] == "user:/probe/{item_id}"
    assert body["key_kind"] == kind

    lines = [entry for entry in logs if entry.get("event") == "rate_limit_refused"]
    assert len(lines) == 1, logs
    assert lines[0]["lane"] == "user:/probe/{item_id}"
    assert lines[0]["bucket_kind"] == kind

    _assert_leaks_nothing(
        [f"{k}: {v}" for k, v in refused.headers.items()]
        + [repr(entry) for entry in logs]
        + [refused.text]
    )
    assert item not in refused.headers["X-RateLimit-Lane"]


# --------------------------------------------------------------------------
# The handler is registered whatever RATE_LIMIT_ENABLED says
# --------------------------------------------------------------------------


def test_main_registers_the_429_handler_unconditionally() -> None:
    """``user_limiter`` has no ``enabled=`` and limits whatever
    ``RATE_LIMIT_ENABLED`` says, so its 429 must carry the lane whatever that
    setting says too. Asserted on the module's AST: the registration is a
    top-level statement of ``app/main.py``, not nested under an ``if``."""
    main_py = pathlib.Path(__file__).resolve().parents[2] / "app" / "main.py"
    tree = ast.parse(main_py.read_text(encoding="utf-8"))

    def registers_handler(node: ast.stmt) -> bool:
        return (
            isinstance(node, ast.Expr)
            and isinstance(node.value, ast.Call)
            and isinstance(node.value.func, ast.Attribute)
            and node.value.func.attr == "add_exception_handler"
            and len(node.value.args) == 2
            and isinstance(node.value.args[0], ast.Name)
            and node.value.args[0].id == "RateLimitExceeded"
        )

    assert any(registers_handler(node) for node in tree.body), (
        "app.add_exception_handler(RateLimitExceeded, ...) must be a top-level "
        "statement of app/main.py"
    )

    from app.main import app

    assert app.exception_handlers.get(RateLimitExceeded) is rate_limit_exceeded_handler


def test_both_headers_are_cors_published() -> None:
    from app.main import CORS_EXPOSE_HEADERS

    assert "X-RateLimit-Lane" in CORS_EXPOSE_HEADERS
    assert "X-RateLimit-Key-Kind" in CORS_EXPOSE_HEADERS


# --------------------------------------------------------------------------
# Lane from a shared limit's scope; Retry-After from the bucket's reset
# --------------------------------------------------------------------------


def test_a_shared_limit_scope_is_the_lane() -> None:
    client = TestClient(
        _probe_app(get_peer_ip_identifier, shared_scope="fixture-shared-lane"),
        client=(CLIENT_HOST, 50000),
    )
    item = str(uuid4())
    assert client.get(f"/probe/{item}").status_code == 200
    refused = client.get(f"/probe/{item}")
    assert refused.status_code == 429
    assert refused.headers["X-RateLimit-Lane"] == "user:fixture-shared-lane"
    assert refused.json()["lane"] == "user:fixture-shared-lane"


@pytest.mark.parametrize(
    ("limit", "window_seconds"),
    [("1 per hour", 3600), ("1 per minute", 60), ("1 per day", 86400)],
)
def test_retry_after_is_bounded_by_the_limits_window_not_an_invented_60(
    limit: str, window_seconds: int
) -> None:
    """Refused straight after the first hit, the wait is (almost) the whole
    window — whatever its length, never a fixed 60."""
    client = TestClient(
        _probe_app(get_peer_ip_identifier, limit=limit), client=(CLIENT_HOST, 50000)
    )
    item = str(uuid4())
    with capture_logs() as logs:
        assert client.get(f"/probe/{item}").status_code == 200
        refused = client.get(f"/probe/{item}")
    assert refused.status_code == 429
    retry_after = int(refused.headers["Retry-After"])
    assert window_seconds - 5 <= retry_after <= window_seconds
    lines = [entry for entry in logs if entry.get("event") == "rate_limit_refused"]
    assert [line["retry_after"] for line in lines] == [str(retry_after)]


def test_retry_after_is_the_time_until_this_keys_window_resets(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Ten minutes into a ``1 per hour`` window, the caller waits the 50
    minutes left — read from the limiter's own (memory) storage — not the
    window's full hour."""
    import time as time_module

    client = TestClient(
        _probe_app(get_peer_ip_identifier, limit="1 per hour"),
        client=(CLIENT_HOST, 50000),
    )
    item = str(uuid4())
    started = time_module.time()
    assert client.get(f"/probe/{item}").status_code == 200
    monkeypatch.setattr(time_module, "time", lambda: started + 600)
    refused = client.get(f"/probe/{item}")
    assert refused.status_code == 429
    # ceil() of the 50 minutes left, measured from the first hit.
    assert 2995 <= int(refused.headers["Retry-After"]) <= 3001


def test_retry_after_falls_back_to_the_window_when_storage_cannot_say(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def unreadable(*args: Any, **kwargs: Any) -> Any:
        raise ConnectionError("storage unreachable")

    monkeypatch.setattr(user_limiter.limiter, "get_window_stats", unreadable)
    client = TestClient(
        _probe_app(get_peer_ip_identifier, limit="1 per hour"),
        client=(CLIENT_HOST, 50000),
    )
    item = str(uuid4())
    assert client.get(f"/probe/{item}").status_code == 200
    refused = client.get(f"/probe/{item}")
    assert refused.status_code == 429
    assert refused.headers["Retry-After"] == "3600"


# --------------------------------------------------------------------------
# Key kinds the probe cannot reach, and the UNKNOWN arms
# --------------------------------------------------------------------------


def _bare_request() -> Request:
    return Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/probe/x",
            "headers": [],
            "query_string": b"",
            "client": (CLIENT_HOST, 50000),
            "server": ("testserver", 80),
            "scheme": "http",
        }
    )


def test_a_refresh_token_subject_key_reads_as_user() -> None:
    """``_get_refresh_token_subject`` keys ``refresh-user:<sub>``."""
    from app.middleware.rate_limit import _refusal_key_kind

    assert (
        _refusal_key_kind(_bare_request(), lambda request: f"refresh-user:{USER_ID}")
        == "user"
    )


def test_a_key_function_that_raises_reads_as_unknown() -> None:
    from app.middleware.rate_limit import _refusal_key_kind

    def broken(request: Request) -> str:
        raise RuntimeError(BEARER)

    assert _refusal_key_kind(_bare_request(), broken) == "unknown"


@pytest.mark.asyncio
async def test_a_refusal_with_no_limit_reads_as_unknown() -> None:
    from limits import parse
    from slowapi.wrappers import Limit

    exc = RateLimitExceeded(
        Limit(
            parse("1 per minute"),
            get_remote_address,
            None,
            False,
            None,
            None,
            None,
            1,
            False,
        )
    )
    exc.limit = None  # type: ignore[assignment]
    response = await rate_limit_exceeded_handler(_bare_request(), exc)
    assert response.status_code == 429
    assert response.headers["X-RateLimit-Key-Kind"] == "unknown"
    assert response.headers["X-RateLimit-Lane"] == "unknown:unknown"
    assert response.headers["Retry-After"] == "60"


# --------------------------------------------------------------------------
# The refusal line carries only its own fields, through the REAL log chain
# --------------------------------------------------------------------------


def test_the_refused_line_carries_no_request_context(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """``RequestIDMiddleware`` binds ``client_host`` and the concrete ``path``
    into structlog's context, and the app's ``configure_logging`` chain merges
    that context into every line. The refusal line must not inherit them.

    Run through ``configure_logging``'s own processor chain and its own
    console formatter, not ``capture_logs`` (which replaces the chain and so
    never merges context). Only the formatter's output stream is ours: a
    private buffer, so no global handler is left pointing at a test's stream.
    Logger caching is switched off for the test's duration, and the two
    module loggers the request path logs through are fresh proxies, so no
    logger built on the production chain is cached anywhere: restoring the
    previous handlers and structlog configuration afterwards restores the
    logging state the test found.
    """
    import io
    import json
    import logging

    import structlog

    import app.middleware.rate_limit as rate_limit_module
    import app.middleware.request_id as request_id_module
    from app.config.logging_config import configure_logging

    root = logging.getLogger()
    previous_handlers = list(root.handlers)
    previous_level = root.level
    previous_config = structlog.get_config()
    buffer = io.StringIO()
    try:
        configure_logging("production")
        structlog.configure(cache_logger_on_first_use=False)
        capture = logging.StreamHandler(buffer)
        capture.setFormatter(root.handlers[0].formatter)
        root.handlers = [capture]
        # The module's proxy may have cached a logger built under an earlier
        # configuration; a fresh proxy binds to this one.
        monkeypatch.setattr(
            rate_limit_module,
            "logger",
            structlog.get_logger(rate_limit_module.__name__),
        )
        monkeypatch.setattr(
            request_id_module,
            "logger",
            structlog.get_logger(request_id_module.__name__),
        )
        client = TestClient(
            _probe_app(get_peer_ip_identifier, request_id_middleware=True),
            client=(CLIENT_HOST, 50000),
        )
        item = str(uuid4())
        request_id = f"req-{uuid4().hex}"
        assert client.get(f"/probe/{item}").status_code == 200
        assert (
            client.get(
                f"/probe/{item}", headers={"X-Request-ID": request_id}
            ).status_code
            == 429
        )
    finally:
        root.handlers = previous_handlers
        root.setLevel(previous_level)
        structlog.configure(**previous_config)
        structlog.contextvars.clear_contextvars()
    out = buffer.getvalue()

    records = [json.loads(line) for line in out.splitlines() if line.startswith("{")]
    refused = [r for r in records if r.get("event") == "rate_limit_refused"]
    assert len(refused) == 1, out
    line = refused[0]
    assert line["lane"] == "user:/probe/{item_id}"
    # `bucket_kind`, not `key_kind`: the sanitizer redacts any `*key*` field.
    assert line["bucket_kind"] == "peer"
    raw = json.dumps(line)
    assert CLIENT_HOST not in raw
    assert item not in raw
    assert "client_host" not in line
    assert "path" not in line
    # The request id identifies the request, not the caller: it stays, so the
    # refusal joins the request's own started/completed lines.
    assert line["request_id"] == request_id
    # Positive control: this request's request_started line carries
    # client_host, so the context WAS bound when the refusal logged — its
    # absence above is the set-aside, not a context that was never there.
    started = [
        r
        for r in records
        if r.get("event") == "request_started" and r.get("request_id") == request_id
    ]
    assert [r.get("client_host") for r in started] == [CLIENT_HOST], out
    # And the refusal joins the request's completion line by request_id.
    assert any(
        r.get("event") == "request_completed" and r.get("request_id") == request_id
        for r in records
    ), out
    # slowapi's own refusal warning names the bucket KEY and the concrete path
    # ("ratelimit 1 per 1 minute (peer:<addr>) exceeded at endpoint: /probe/<id>").
    # The refusal line above replaces it; it must not be emitted.
    assert not [r for r in records if r.get("logger") == "slowapi"], out


def test_the_handler_restores_the_request_context_it_set_aside() -> None:
    import structlog

    structlog.contextvars.clear_contextvars()
    structlog.contextvars.bind_contextvars(client_host=CLIENT_HOST, path="/probe/x")
    try:
        from app.middleware.rate_limit import _log_refusal

        _log_refusal(
            lane="/probe/{item_id}",
            bucket_kind="peer",
            limit="1 per 1 minute",
            method="GET",
            retry_after="60",
        )
        assert structlog.contextvars.get_contextvars() == {
            "client_host": CLIENT_HOST,
            "path": "/probe/x",
        }
    finally:
        structlog.contextvars.clear_contextvars()


def test_the_handler_restores_the_context_when_the_log_call_raises(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import structlog

    import app.middleware.rate_limit as rate_limit_module

    class _Raising:
        def warning(self, *args: Any, **kwargs: Any) -> None:
            raise RuntimeError("log sink failed")

    monkeypatch.setattr(rate_limit_module, "logger", _Raising())
    structlog.contextvars.clear_contextvars()
    structlog.contextvars.bind_contextvars(
        request_id="req-1", client_host=CLIENT_HOST, path="/probe/x"
    )
    try:
        with pytest.raises(RuntimeError, match="log sink failed"):
            rate_limit_module._log_refusal(lane="/probe/{item_id}")
        assert structlog.contextvars.get_contextvars() == {
            "request_id": "req-1",
            "client_host": CLIENT_HOST,
            "path": "/probe/x",
        }
    finally:
        structlog.contextvars.clear_contextvars()


# --------------------------------------------------------------------------
# Which limiter refused: every module Limiter is enumerated and named
# --------------------------------------------------------------------------


def test_every_limiter_in_the_module_is_enumerated_and_named() -> None:
    """The module's ``Limiter(...)`` assignments, read from its SOURCE, are
    exactly the limiters the handler enumerates, each with a lane name. A new
    limiter that is not enumerated, or has no name, fails here."""
    import ast
    import inspect

    import app.middleware.rate_limit as rate_limit_module

    tree = ast.parse(inspect.getsource(rate_limit_module))
    declared = {
        target.id
        for node in tree.body
        if isinstance(node, ast.Assign)
        and isinstance(node.value, ast.Call)
        and isinstance(node.value.func, ast.Name)
        and node.value.func.id == "Limiter"
        for target in node.targets
        if isinstance(target, ast.Name)
    }
    assert declared, "no Limiter(...) assignment found"
    enumerated = rate_limit_module._module_limiters()
    assert {variable for variable, _name, _obj in enumerated} == declared
    names = [name for _variable, name, _obj in enumerated]
    assert len(set(names)) == len(names), names
    assert all(name and name != "unknown" for name in names), names
    assert {v: n for v, n, _ in enumerated} == {
        "limiter": "default",
        "user_limiter": "user",
        "auth_limiter": "auth",
        "api_limiter": "api",
        "refresh_limiter": "refresh",
    }


def test_a_dynamic_limit_still_names_its_limiter() -> None:
    """A callable limit string is held in ``_dynamic_route_limits``, and
    slowapi builds a fresh ``Limit`` from it per request."""
    app = FastAPI()
    app.add_exception_handler(RateLimitExceeded, rate_limit_exceeded_handler)  # type: ignore[arg-type]

    async def probe(request: Request, item_id: str) -> dict[str, str]:
        return {"ok": item_id}

    probe.__name__ = f"probe_{uuid4().hex}"
    limited = user_limiter.limit(
        lambda: "1 per minute", key_func=get_peer_ip_identifier
    )(probe)
    app.get("/probe/{item_id}")(limited)
    client = TestClient(app, client=(CLIENT_HOST, 50000))
    item = str(uuid4())
    assert client.get(f"/probe/{item}").status_code == 200
    refused = client.get(f"/probe/{item}")
    assert refused.status_code == 429
    assert refused.headers["X-RateLimit-Lane"] == "user:/probe/{item_id}"


def test_a_limit_no_module_limiter_holds_reads_as_unknown_limiter() -> None:
    from slowapi import Limiter

    stray = Limiter(key_func=get_peer_ip_identifier, storage_uri="memory://")
    app = FastAPI()
    app.add_exception_handler(RateLimitExceeded, rate_limit_exceeded_handler)  # type: ignore[arg-type]

    async def probe(request: Request, item_id: str) -> dict[str, str]:
        return {"ok": item_id}

    probe.__name__ = f"probe_{uuid4().hex}"
    app.get("/probe/{item_id}")(stray.limit("1 per minute")(probe))
    client = TestClient(app, client=(CLIENT_HOST, 50000))
    item = str(uuid4())
    assert client.get(f"/probe/{item}").status_code == 200
    refused = client.get(f"/probe/{item}")
    assert refused.status_code == 429
    assert refused.headers["X-RateLimit-Lane"] == "unknown:/probe/{item_id}"


# --------------------------------------------------------------------------
# Key functions are called the way slowapi calls them
# --------------------------------------------------------------------------


def test_a_key_function_without_a_request_parameter_is_called_without_one() -> None:
    """slowapi calls a key function with the request only when it declares a
    parameter named ``request``; otherwise with no arguments."""
    from app.middleware.rate_limit import _refusal_key_kind

    def no_request() -> str:
        return "bearer:fixture"

    assert _refusal_key_kind(_bare_request(), no_request) == "bearer"


# --------------------------------------------------------------------------
# slowapi's own refusal line is dropped; its other warnings are not
# --------------------------------------------------------------------------


class _Collect(logging.Handler):
    def __init__(self) -> None:
        super().__init__(level=logging.DEBUG)
        self.records: list[logging.LogRecord] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.records.append(record)


def test_slowapis_refusal_line_is_dropped_and_its_storage_warnings_kept() -> None:
    import app.middleware.rate_limit  # noqa: F401  (installs the filter)

    slowapi_logger = logging.getLogger("slowapi")
    collect = _Collect()
    slowapi_logger.addHandler(collect)
    try:
        slowapi_logger.warning(
            "ratelimit %s (%s) exceeded at endpoint: %s",
            "1 per 1 minute",
            f"peer:{CLIENT_HOST}",
            "/probe/x",
        )
        slowapi_logger.warning(
            "Rate limit storage unreachable - falling back to in-memory storage"
        )
        slowapi_logger.warning("Rate limit storage recovered")
        slowapi_logger.error(
            "Skipping limit: %s. Empty value found in parameters.", "x"
        )
    finally:
        slowapi_logger.removeHandler(collect)
    assert [r.getMessage() for r in collect.records] == [
        "Rate limit storage unreachable - falling back to in-memory storage",
        "Rate limit storage recovered",
        "Skipping limit: x. Empty value found in parameters.",
    ]


# --------------------------------------------------------------------------
# Every 429 in backend/app names its lane — not only slowapi's
# --------------------------------------------------------------------------


def _is_429(node: ast.expr) -> bool:
    if isinstance(node, ast.Constant) and node.value == 429:
        return True
    return isinstance(node, ast.Attribute) and node.attr.startswith("HTTP_429")


def _headers_from_refusal_helper(call: ast.Call) -> bool:
    for keyword in call.keywords:
        if keyword.arg != "headers":
            continue
        value = keyword.value
        return (
            isinstance(value, ast.Call)
            and isinstance(value.func, ast.Name)
            and value.func.id == "refusal_headers"
        )
    return False


#: Calls that BUILD an answer (an exception or a response) — the only calls
#: whose ``status_code`` reaches a client.
def _is_builder(call: ast.Call) -> bool:
    name = (
        call.func.id
        if isinstance(call.func, ast.Name)
        else call.func.attr
        if isinstance(call.func, ast.Attribute)
        else ""
    )
    return (
        name.endswith("Response")
        or name.endswith("HTTPException")
        or name == "refusal_error"
    )


def _call_name(call: ast.Call) -> str:
    if isinstance(call.func, ast.Name):
        return call.func.id
    if isinstance(call.func, ast.Attribute):
        return call.func.attr
    return ""


#: The helpers that build an answer from an UPSTREAM's status
#: (``app.middleware.upstream_refusal``): on a 429 they attach the upstream's
#: lane, key kind ``upstream`` and Retry-After.
UPSTREAM_HELPERS = frozenset({"upstream_http_exception", "upstream_json_response"})

#: Builders that take ``<expr>.status_code`` from something that is NOT an
#: upstream answer — this app's own already-built error, re-rendered. Keyed
#: ``<path under app/>:<enclosing function>``; the bool says the re-render
#: must forward the original's ``headers=`` (a coord refusal re-worded, whose
#: lane would otherwise be dropped).
#:
#: The tuple names EACH exempted call site by its status expression's source
#: text (``ast.unparse``), one entry per site. The walk compares it with the
#: sites it finds in that function as a multiset, so the exemption covers the
#: listed status expressions, each by count, and nothing else: a coord or
#: runner pass-through ADDED later to an exempted function — under a new
#: expression, or under the same one again — fails the walk instead of
#: inheriting the exemption. (A site REPLACED by another with the same
#: expression text is indistinguishable by text and still passes.)
RERENDERS: dict[str, tuple[str, bool, tuple[str, ...]]] = {
    "app/api/deps.py:_as_sign_in_refusal": (
        "re-words this app's own auth refusal; never a 429",
        False,
        ("exc.status_code",),
    ),
    "app/api/v1/endpoints/fleet_targets.py:_reraise_coord_refusal": (
        "re-words an HTTPException the coord proxy helper already built",
        True,
        ("exc.status_code", "exc.status_code"),
    ),
    "app/api/v1/endpoints/operations/__init__.py:_readable_coord_refusal": (
        "re-words an HTTPException the coord proxy helper already built",
        True,
        ("exc.status_code",),
    ),
    "app/api/v1/endpoints/workflow_dispatch.py:dispatch_workflow": (
        "DispatchError carries this app's own literal statuses; never a 429",
        False,
        ("err.status_code",),
    ),
    "app/middleware/error_handler.py:app_exception_handler": (
        "renders this app's own AppException",
        False,
        ("exc.status_code",),
    ),
    "app/middleware/error_handler.py:http_exception_handler": (
        "renders an HTTPException, forwarding its headers",
        True,
        ("exc.status_code", "exc.status_code"),
    ),
    "app/overview/http.py:refused": (
        "renders this app's own StoreRefused",
        False,
        ("exc.status_code",),
    ),
    "app/api/v1/endpoints/device_bridge_ws.py:runner_proxy": (
        "transparent runner proxy: builds raw_headers itself (a repeated "
        "Set-Cookie must survive) and appends upstream_refusal_headers",
        False,
        ("resp.status_code",),
    ),
    "app/api/v1/endpoints/device_bridge_ws.py:_runner_proxy_relay": (
        "runner_relay.InvalidRequest carries the relay's own literal 400/413 "
        "(an unsafe path, an oversized body); no frame reached the runner, so "
        "never an upstream 429",
        False,
        ("outcome.status_code",),
    ),
}


def _builders_with_location(
    app_root: pathlib.Path,
) -> list[tuple[str, str, ast.Call]]:
    """``(file:line, file:function, call)`` for every builder call in app."""
    found: list[tuple[str, str, ast.Call]] = []
    for path in sorted(app_root.rglob("*.py")):
        rel = path.relative_to(app_root.parent).as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"))

        def visit(node: ast.AST, function: str, rel: str = rel) -> None:
            for child in ast.iter_child_nodes(node):
                inner = (
                    child.name
                    if isinstance(child, ast.FunctionDef | ast.AsyncFunctionDef)
                    else function
                )
                if isinstance(child, ast.Call):
                    found.append((f"{rel}:{child.lineno}", f"{rel}:{function}", child))
                visit(child, inner)

        visit(tree, "<module>")
    return found


def _status_values(call: ast.Call) -> list[ast.expr]:
    return [k.value for k in call.keywords if k.arg == "status_code"] + list(
        call.args[:1]
    )


def test_every_429_emitted_in_app_carries_the_refusal_headers() -> None:
    """Every call in ``backend/app`` that builds a LITERAL 429 —
    ``HTTPException`` or any response class, the status as ``status_code=``
    or the first positional argument, spelled ``429`` or
    ``status.HTTP_429_*`` — passes ``headers=refusal_headers(...)``.

    A status taken from an upstream answer is the next test's.
    """
    app_root = pathlib.Path(__file__).resolve().parents[2] / "app"
    emissions: list[str] = []
    missing: list[str] = []
    for where, _function, node in _builders_with_location(app_root):
        if not any(_is_429(c) for c in _status_values(node)):
            continue
        emissions.append(where)
        if not _headers_from_refusal_helper(node):
            missing.append(where)
    # Positive control: the walk finds the 429s it exists to police. 3 since
    # 2026-12-19 (from 4): the resend-device-verification refusal left with
    # ``endpoints/auth/verification.py``, deleted by plan
    # 2026-12-07-the-factory-arq-path-enqueues-into-a-queue-nothing-reads
    # Phase 2. A deletion; every remaining 429 still carries the headers.
    assert len(emissions) >= 3, emissions
    assert not missing, "429 without headers=refusal_headers(...): " + ", ".join(
        missing
    )


def _forwards_headers(call: ast.Call) -> bool:
    return any(k.arg == "headers" for k in call.keywords)


def _upstream_pass_through_walk(
    app_root: pathlib.Path,
    rerenders: Mapping[str, tuple[str, bool, tuple[str, ...]]],
) -> tuple[list[str], list[str]]:
    """``(pass_throughs, violations)`` for every builder under ``app_root``
    whose status is ``<expr>.status_code``.

    A builder inside a ``rerenders`` function is exempt only as one of the
    sites that entry lists: per function, the status expressions found must
    equal the listed ones as a multiset. An unlisted site, or a listed site
    that is gone, is a violation naming the function and the difference.
    """
    pass_throughs: list[str] = []
    violations: list[str] = []
    rerender_sites: dict[str, list[tuple[str, str, ast.Call]]] = {
        function: [] for function in rerenders
    }
    for where, function, node in _builders_with_location(app_root):
        name = _call_name(node)
        if name in UPSTREAM_HELPERS:
            # The helper takes the upstream answer itself and reads its
            # status (and, on a 429 only, its headers).
            pass_throughs.append(where)
            continue
        status = next(
            (
                v
                for v in _status_values(node)
                if isinstance(v, ast.Attribute) and v.attr == "status_code"
            ),
            None,
        )
        if status is None or not _is_builder(node):
            continue
        headers = next((k.value for k in node.keywords if k.arg == "headers"), None)
        if (
            isinstance(headers, ast.Call)
            and _call_name(headers) == "upstream_refusal_headers"
        ):
            pass_throughs.append(where)
            continue
        if function in rerenders:
            rerender_sites[function].append((where, ast.unparse(status), node))
            continue
        violations.append(where)
    for function, (reason, must_forward, expected) in rerenders.items():
        found = rerender_sites[function]
        if Counter(text for _, text, _ in found) != Counter(expected):
            violations.append(
                f"{function}: exempted sites {sorted(expected)} but found "
                f"{sorted(f'{text} at {where}' for where, text, _ in found)} "
                f"({reason}) — a new <expr>.status_code builder in an "
                "exempted function is not exempt; route it through the "
                "upstream refusal helper, or list it here with its reason"
            )
        if must_forward:
            violations.extend(
                f"{where} (re-render drops headers: {reason})"
                for where, _, node in found
                if not _forwards_headers(node)
            )
    return pass_throughs, violations


def test_every_upstream_status_pass_through_goes_through_the_helper() -> None:
    """Every builder whose status is ``<expr>.status_code`` — an upstream's
    answer passed through, which a coord or runner 429 would leave unnamed —
    is an ``upstream_http_exception`` / ``upstream_json_response`` call, or
    passes ``headers=upstream_refusal_headers(...)``. The only exceptions
    are re-renders of this app's own errors, each SITE listed with its
    function's reason in ``RERENDERS``; one that re-words a coord refusal
    must forward ``headers=``. Fails with the file and line of each site
    that does not, and with the function of each exemption whose sites
    differ from the listed ones.

    Scope: a status spelled ``<expr>.status_code``. A status held in a plain
    variable is the helpers' own internals, and is not traced.
    """
    app_root = pathlib.Path(__file__).resolve().parents[2] / "app"
    pass_throughs, violations = _upstream_pass_through_walk(app_root, RERENDERS)
    assert not violations, (
        "upstream status passed through without the upstream refusal helper: "
        + ", ".join(violations)
    )
    # Positive control: the coord and runner proxies are found.
    assert len(pass_throughs) >= 20, pass_throughs


_EXEMPTED_FUNCTION = """\
from fastapi import HTTPException
from fastapi.responses import JSONResponse


def handler(exc, resp):
    rendered = JSONResponse({"detail": "x"}, status_code=exc.status_code)
{mutant}    return rendered
"""


@pytest.mark.parametrize(
    ("mutant", "must_fail"),
    [
        ("", False),
        # A runner pass-through under a NEW status expression.
        ("    HTTPException(status_code=resp.status_code)\n", True),
        # A second site under the SAME expression as the exempted one.
        ("    JSONResponse({}, status_code=exc.status_code)\n", True),
        # A pass-through through the helper stays fine in an exempted function.
        (
            "    JSONResponse({}, status_code=resp.status_code,"
            " headers=upstream_refusal_headers(resp))\n",
            False,
        ),
    ],
    ids=["control", "new-expression", "same-expression", "via-helper"],
)
def test_an_exemption_covers_its_listed_sites_only(
    tmp_path: pathlib.Path, mutant: str, must_fail: bool
) -> None:
    """The RERENDERS exemption is keyed to each call site, not to the
    enclosing function: a bare pass-through added to an exempted function
    fails the walk (plan 2026-11-23-an-exec-mode-pass-draws-an-unattributed-
    load-time-429, residual of Phase 2)."""
    app_root = tmp_path / "app"
    app_root.mkdir()
    (app_root / "proxy.py").write_text(
        _EXEMPTED_FUNCTION.replace("{mutant}", mutant), encoding="utf-8"
    )
    table = {
        "app/proxy.py:handler": (
            "re-renders this app's own error",
            False,
            ("exc.status_code",),
        )
    }
    _, violations = _upstream_pass_through_walk(app_root, table)
    assert bool(violations) is must_fail, violations
    if must_fail:
        assert any("app/proxy.py:handler" in v for v in violations), violations


def test_a_listed_site_that_is_gone_fails_the_walk(tmp_path: pathlib.Path) -> None:
    """An exemption listing more sites than the function holds is stale."""
    app_root = tmp_path / "app"
    app_root.mkdir()
    (app_root / "proxy.py").write_text(
        _EXEMPTED_FUNCTION.replace("{mutant}", ""), encoding="utf-8"
    )
    table = {
        "app/proxy.py:handler": ("r", False, ("exc.status_code", "exc.status_code")),
        "app/proxy.py:gone": ("r", False, ("exc.status_code",)),
    }
    _, violations = _upstream_pass_through_walk(app_root, table)
    assert len(violations) == 2, violations


def test_refusal_headers_name_the_lane_and_key_kind() -> None:
    from app.middleware.rate_limit import refusal_headers

    assert refusal_headers("memory-quota:tenant", "tenant") == {
        "X-RateLimit-Lane": "memory-quota:tenant",
        "X-RateLimit-Key-Kind": "tenant",
    }
    assert refusal_headers("cognito:admin-api", "upstream", retry_after="5") == {
        "X-RateLimit-Lane": "cognito:admin-api",
        "X-RateLimit-Key-Kind": "upstream",
        "Retry-After": "5",
    }
    with pytest.raises(ValueError, match="key kind"):
        refusal_headers("x:y", "token")


def test_a_cognito_throttle_names_its_lane() -> None:
    from app.api.v1.endpoints.operations import _cognito_http_error
    from app.services.cognito_admin import CognitoThrottledError

    exc = _cognito_http_error(
        CognitoThrottledError("TooManyRequestsException", retry_after="7"),
        log_event="fixture",
        fallback_detail="fixture",
    )
    assert exc.status_code == 429
    assert exc.headers == {
        "X-RateLimit-Lane": "cognito:admin-api",
        "X-RateLimit-Key-Kind": "upstream",
        "Retry-After": "7",
    }


# --------------------------------------------------------------------------
# An upstream (coord / runner) 429 passed through names the upstream's lane
# --------------------------------------------------------------------------


def _coord_answers(
    monkeypatch: pytest.MonkeyPatch, status: int, headers: dict[str, str]
) -> None:
    """Every ``httpx.AsyncClient`` the proxies open answers ``status``."""
    import httpx

    real = httpx.AsyncClient

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json={"error": "coord_says"}, headers=headers)

    def client(*args: Any, **kwargs: Any) -> httpx.AsyncClient:
        kwargs["transport"] = httpx.MockTransport(handler)
        return real(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", client)


def _proxy_app(call: Any) -> FastAPI:
    from app.middleware.upstream_refusal import RouteScopeMiddleware

    app = FastAPI()
    app.add_middleware(RouteScopeMiddleware)

    @app.get("/probe/{item_id}")
    async def probe(item_id: str) -> Any:
        return await call()

    return app


def test_a_coord_429_raised_through_the_proxy_names_the_coord_lane(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.api.v1.endpoints import operations

    _coord_answers(monkeypatch, 429, {"retry-after": "12"})
    client = TestClient(
        _proxy_app(lambda: operations._proxy_coord_get("/coord/fixture"))
    )
    resp = client.get(f"/probe/{uuid4()}")
    assert resp.status_code == 429
    assert resp.headers["X-RateLimit-Lane"] == "coord:/probe/{item_id}"
    assert resp.headers["X-RateLimit-Key-Kind"] == "upstream"
    assert resp.headers["Retry-After"] == "12"


def test_a_coord_429_returned_through_the_proxy_names_the_coord_lane(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.api.v1.endpoints import operations

    _coord_answers(monkeypatch, 429, {"retry-after": "9"})
    client = TestClient(
        _proxy_app(
            lambda: operations._proxy_coord_passthrough(
                "GET", "/coord/fixture", tenant_id=uuid4()
            )
        )
    )
    resp = client.get(f"/probe/{uuid4()}")
    assert resp.status_code == 429
    assert resp.headers["X-RateLimit-Lane"] == "coord:/probe/{item_id}"
    assert resp.headers["X-RateLimit-Key-Kind"] == "upstream"
    assert resp.headers["Retry-After"] == "9"


def test_a_coord_error_that_is_not_a_429_names_no_lane(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.api.v1.endpoints import operations

    _coord_answers(monkeypatch, 503, {"retry-after": "3"})
    client = TestClient(
        _proxy_app(lambda: operations._proxy_coord_get("/coord/fixture"))
    )
    resp = client.get(f"/probe/{uuid4()}")
    assert resp.status_code == 503
    assert "X-RateLimit-Lane" not in resp.headers
    assert "X-RateLimit-Key-Kind" not in resp.headers


def test_an_upstream_429_outside_a_routed_request_reads_unknown_route() -> None:
    from app.middleware.upstream_refusal import upstream_http_exception

    exc = upstream_http_exception(
        SimpleNamespace(status_code=429, headers={}), upstream="coord", detail="x"
    )
    assert exc.headers == {
        "X-RateLimit-Lane": "coord:unknown",
        "X-RateLimit-Key-Kind": "upstream",
    }


def test_an_upstream_answer_that_is_not_a_429_has_its_headers_left_unread() -> None:
    """A mocked or partial upstream answer with no ``headers`` still passes
    through on any status but a 429: the helper reads headers only there."""
    from app.middleware.upstream_refusal import upstream_http_exception

    exc = upstream_http_exception(
        SimpleNamespace(status_code=403), upstream="coord", detail="refused"
    )
    assert exc.status_code == 403
    assert exc.headers is None


def test_a_websocket_route_names_its_template() -> None:
    """A helper reached from a websocket handler names the websocket route,
    not ``unknown``."""
    from app.middleware.upstream_refusal import (
        RouteScopeMiddleware,
        upstream_refusal_headers,
    )

    app = FastAPI()
    app.add_middleware(RouteScopeMiddleware)

    @app.websocket("/ws/{item_id}")
    async def ws(websocket: WebSocket, item_id: str) -> None:
        await websocket.accept()
        headers = upstream_refusal_headers(
            "coord", SimpleNamespace(status_code=429, headers={})
        )
        await websocket.send_text(headers["X-RateLimit-Lane"])
        await websocket.close()

    with TestClient(app).websocket_connect(f"/ws/{uuid4()}") as socket:
        assert socket.receive_text() == "coord:/ws/{item_id}"


@pytest.mark.parametrize(
    ("sent", "forwarded"),
    [
        ("12", "12"),
        ("Wed, 21 Oct 2026 07:28:00 GMT", "Wed, 21 Oct 2026 07:28:00 GMT"),
        ("soon", None),
        ("-5", None),
        ("１２", None),  # full-width digits: not delta-seconds
        ("☃", None),  # not latin-1 at all
        ("", None),
        ("0012", "12"),  # leading zeros normalised
        ("4294967295", "4294967295"),  # u32 max
        ("4294967296", None),  # past the envelope's u32
        ("9" * 5000, None),  # int() of this raises past 4300 digits
        ("21 Oct 2026 07:28:00", None),  # no weekday, no zone
        ("Wed, 21 Oct 26 07:28:00 GMT", None),  # two-digit year
        ("Wed, 21 Oct 2026 07:28:00 +0200", None),  # not GMT
        ("Wed, 32 Oct 2026 07:28:00 GMT", None),  # no such day
        ("Wed, 21 Oct 0000 07:28:00 GMT", None),  # no year 0
        ("Mon, 21 Oct 2026 07:28:00 GMT", None),  # 21 Oct 2026 is a Wednesday
        ("Thu, 29 Feb 2024 00:00:00 GMT", "Thu, 29 Feb 2024 00:00:00 GMT"),
        ("Wed, 29 Feb 2023 00:00:00 GMT", None),  # 2023 is not a leap year
        ("Wed, 31 Dec 2025 23:59:60 GMT", "Wed, 31 Dec 2025 23:59:60 GMT"),
        ("Wed, 31 Dec 2025 23:59:61 GMT", None),
        ("Wed, 21 Oct 2026 24:00:00 GMT", None),
        ("Wed, 21 Oct 2026 07:28:00 GMT\x00", None),
    ],
)
def test_an_upstream_retry_after_is_forwarded_only_when_it_is_valid(
    sent: str, forwarded: str | None
) -> None:
    """Retry-After is delta-seconds or an HTTP-date (RFC 9110 §10.2.3);
    anything else is omitted while the lane and key kind stay."""
    from app.middleware.upstream_refusal import upstream_refusal_headers

    headers = upstream_refusal_headers(
        "coord", SimpleNamespace(status_code=429, headers={"retry-after": sent})
    )
    assert headers["X-RateLimit-Lane"] == "coord:unknown"
    assert headers["X-RateLimit-Key-Kind"] == "upstream"
    assert headers.get("Retry-After") == forwarded


def test_a_coord_429_with_a_non_latin1_retry_after_is_still_a_429(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Forwarded verbatim, a UTF-8 Retry-After cannot be encoded by Starlette
    and the refusal would leave as a 500."""
    import httpx

    from app.api.v1.endpoints import operations

    real = httpx.AsyncClient

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            429,
            json={"error": "coord_says"},
            headers=[(b"retry-after", "☃".encode())],
        )

    def client(*args: Any, **kwargs: Any) -> httpx.AsyncClient:
        kwargs["transport"] = httpx.MockTransport(handler)
        return real(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", client)
    app_client = TestClient(
        _proxy_app(lambda: operations._proxy_coord_get("/coord/fixture")),
        raise_server_exceptions=False,
    )
    resp = app_client.get(f"/probe/{uuid4()}")
    assert resp.status_code == 429
    assert resp.headers["X-RateLimit-Lane"] == "coord:/probe/{item_id}"
    assert "Retry-After" not in resp.headers


def test_a_runner_429_is_a_retry_later_refusal() -> None:
    """The constraints proxy's envelope for a runner 429 says rate_limited /
    retry_later — matching its lane and Retry-After — not fix_request."""
    import httpx

    from app.api.v1.endpoints.constraints import _runner_answered_error
    from app.core.refusal import NextActionKind, RefusalCode

    exc = _runner_answered_error(
        httpx.Response(429, text="slow down", headers={"retry-after": "4"})
    )
    assert exc.status_code == 429
    assert exc.refusal.code is RefusalCode.rate_limited
    assert exc.refusal.next_action.kind is NextActionKind.retry_later
    assert exc.headers is not None
    assert exc.headers["X-RateLimit-Key-Kind"] == "upstream"
    assert exc.headers["Retry-After"] == "4"
    assert exc.refusal.next_action.retry_after_s == 4


def test_a_runner_429_with_an_oversized_retry_after_is_still_a_429() -> None:
    """A delta-seconds value past the envelope's u32 is dropped from both the
    header and the envelope instead of failing the refusal."""
    import httpx

    from app.api.v1.endpoints.constraints import _runner_answered_error

    exc = _runner_answered_error(
        httpx.Response(429, text="slow down", headers={"retry-after": "9" * 5000})
    )
    assert exc.status_code == 429
    assert exc.refusal.next_action.retry_after_s is None
    assert exc.headers is not None
    assert "Retry-After" not in exc.headers
