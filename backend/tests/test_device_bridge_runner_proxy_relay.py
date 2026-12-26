"""Tests for the remote-runner relay path of the device-bridge runner proxy.

Phase 1 of ``plans/2026-05-25-mobile-backend-remote-runner-relay.md`` adds a
relay mode to :func:`app.api.v1.endpoints.device_bridge_ws.runner_proxy`:
when the ``X-Qontinui-Device-Id`` header is present the request is relayed
HTTP-over-WebSocket through the runner's outbound ``/devices/ws`` connection
(via :meth:`CommandRelayService.dispatch_and_wait`) instead of the co-located
``127.0.0.1`` httpx path.

These tests mock the runner-websocket manager + its ``.relay`` so
``dispatch_and_wait`` returns a canned ``command_response``, and the device
lookup so ownership/connection state is controllable. They assert:

* the ``http_request`` envelope shape (top-level ``type``, method, path,
  query, base64 body) and that the ``authorization`` header is never
  forwarded;
* the response translation (status, decoded body, hop-by-hop header
  filtering);
* error mapping (504 on ``RunnerCommandTimeoutError``). NOTE: the relay's
  ONLY 503 is the ``ws_session_id IS NULL`` branch below. A former test here
  forced ``dispatch_and_wait`` to raise ``RunnerNotConnectedError`` and
  asserted a 503 — an outcome unreachable in production, because the dispatch
  passes ``require_local_connection=False`` and that is the flag the raise is
  gated on. Both the dead handler arm and that test are deleted (W3 of
  ``plans/2026-08-27-mobile-cloud-relay-unreachable-remediation.md``);
* the 413 oversize-body guard;
* the 404 when the device is not owned by the caller.
"""

from __future__ import annotations

import asyncio
import base64
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from redis.exceptions import ConnectionError as RedisConnectionError

from app.api.v1.endpoints import device_bridge_ws
from app.config.redis_config import RedisConfig
from app.core import redis_pubsub
from app.core.config import settings
from app.core.refusal import RefusalHTTPException
from app.services import runner_relay
from app.services.runner import (
    CommandRelayService,
    RunnerCommandTimeoutError,
    RunnerDispatchBusError,
)
from tests._stand_in_redis import stand_in_redis

DEVICE_ID = "11111111-1111-1111-1111-111111111111"
USER_ID = "22222222-2222-2222-2222-222222222222"


class _FakeURL:
    def __init__(self, query: str) -> None:
        self.query = query


class _FakeRequest:
    """Minimal Starlette-Request stand-in for the relay handler."""

    def __init__(
        self,
        *,
        method: str = "GET",
        headers: dict[str, str] | None = None,
        query: str = "",
        body: bytes = b"",
        request_id: str | None = None,
    ) -> None:
        self.method = method
        self.headers = headers or {}
        self.cookies: dict[str, str] = {}
        self.url = _FakeURL(query)
        self._body = body
        # ``RequestIDMiddleware`` stashes the per-request correlation id here.
        # Left unset by default so the no-middleware fallback stays covered;
        # pass ``request_id`` to model a request that went through it.
        self.state = SimpleNamespace()
        if request_id is not None:
            self.state.request_id = request_id

    async def body(self) -> bytes:
        return self._body


def _install_device_lookup(monkeypatch, row) -> None:
    """Patch the coord device-routing client so the relay lookup returns ``row``.

    Phase 3 of ``2026-05-30-web-coord-schema-boundary-decoupling.md``: the
    relay's ownership/ws-session lookup moved off the direct ``coord.devices``
    SQL read onto coord's ``GET /coord/devices/:id/routing`` (the
    :func:`app.services.coord_device.get_device_routing` client). ``row`` is
    the JSON-dict shape coord returns (``{"device_id", "ws_session_id"}``) or
    ``None`` for an unowned device.
    """

    async def _fake_get_device_routing(device_id, *, bearer, user_id):
        return row

    monkeypatch.setattr(
        device_bridge_ws.coord_device,
        "get_device_routing",
        _fake_get_device_routing,
        raising=True,
    )


def _install_manager(monkeypatch, *, dispatch) -> MagicMock:
    """Patch get_runner_websocket_manager + get_redis; return the relay mock.

    ``dispatch`` is the AsyncMock used for ``manager.relay.dispatch_and_wait``.
    ``get_redis`` is patched where the relay reads it: the relay moved into
    ``app/services/runner_relay.py`` (plan
    2026-11-08-save-per-tab-runner-session-lists-on-sessions-page-kept-14-days,
    Phase 2).
    """
    relay = MagicMock()
    relay.dispatch_and_wait = dispatch
    manager = SimpleNamespace(relay=relay)

    import app.services.runner_websocket_manager as mgr_mod

    monkeypatch.setattr(
        runner_relay,
        "get_redis",
        AsyncMock(return_value=MagicMock()),
        raising=True,
    )
    monkeypatch.setattr(
        mgr_mod,
        "get_runner_websocket_manager",
        AsyncMock(return_value=manager),
        raising=True,
    )
    return relay


@pytest.mark.asyncio
async def test_relay_builds_http_request_envelope_and_translates_response(
    monkeypatch,
):
    """Happy path: envelope shape + response translation + header filtering."""
    _install_device_lookup(
        monkeypatch, {"device_id": DEVICE_ID, "ws_session_id": 12345}
    )

    resp_body = b'{"ok":true}'
    dispatch = AsyncMock(
        return_value={
            "type": "command_response",
            "request_id": "ignored-by-caller",
            "status": 201,
            "headers": {
                "content-type": "application/json",
                # hop-by-hop headers must be stripped from the response
                "transfer-encoding": "chunked",
                "connection": "keep-alive",
                "content-length": "999",
            },
            "body_b64": base64.b64encode(resp_body).decode("ascii"),
        }
    )
    _install_manager(monkeypatch, dispatch=dispatch)

    req_body = b'{"q":"value"}'
    request = _FakeRequest(
        method="POST",
        headers={
            "X-Qontinui-Device-Id": DEVICE_ID,
            "content-type": "application/json",
            "authorization": "Bearer super-secret-user-token",
            "host": "demo.example",
            "content-length": str(len(req_body)),
        },
        query="foo=bar&baz=1",
        body=req_body,
    )

    response = await device_bridge_ws.runner_proxy(
        request, "ui-bridge/state", user=SimpleNamespace(id=USER_ID)
    )

    # (a) envelope shape passed to dispatch_and_wait
    assert dispatch.await_count == 1
    call = dispatch.await_args
    sent_device_id = call.args[0]
    envelope = call.args[1]
    assert sent_device_id == DEVICE_ID
    assert call.kwargs["require_local_connection"] is False
    assert "request_id" in call.kwargs and call.kwargs["request_id"]

    assert envelope["type"] == "http_request"  # top-level, NOT wrapped
    assert envelope["method"] == "POST"
    assert envelope["path"] == "ui-bridge/state"
    assert envelope["query"] == "foo=bar&baz=1"
    assert base64.b64decode(envelope["body_b64"]) == req_body
    # authorization must NEVER be forwarded to the runner
    assert "authorization" not in envelope["headers"]
    assert "host" not in envelope["headers"]
    assert "content-length" not in envelope["headers"]
    assert envelope["headers"]["content-type"] == "application/json"

    # (b) response translation
    assert response.status_code == 201
    assert response.body == resp_body
    # hop-by-hop response headers stripped
    hdr_keys = {k.lower() for k in response.headers.keys()}
    assert "transfer-encoding" not in hdr_keys
    assert "connection" not in hdr_keys
    assert response.headers["content-type"] == "application/json"


@pytest.mark.asyncio
async def test_relay_never_forwards_ambient_credentials(monkeypatch):
    """No header that authenticates a caller to THIS backend crosses the relay.

    The browser's httpClient sends the session cookie (``credentials:
    "include"``) and a CSRF token on every state-changing relay call; machine
    keys and the coord admin secret are accepted by other endpoints. None of
    them may reach the runner, whatever their spelling.
    """
    _install_device_lookup(
        monkeypatch, {"device_id": DEVICE_ID, "ws_session_id": 12345}
    )
    dispatch = AsyncMock(
        return_value={"type": "command_response", "status": 200, "headers": {}}
    )
    _install_manager(monkeypatch, dispatch=dispatch)

    credentials = {
        "Authorization": "Bearer user-token",
        "Proxy-Authorization": "Basic cHJveHk=",
        "Cookie": "session=abc; refresh=def",
        "X-CSRF-Token": "csrf-123",
        "X-Machine-Key": "mk_secret",
        "X-Device-Machine-Key": "dmk_secret",
        "X-Coord-Admin-Secret": "admin-secret",
    }
    request = _FakeRequest(
        method="POST",
        headers={
            "X-Qontinui-Device-Id": DEVICE_ID,
            "content-type": "application/json",
            **credentials,
        },
        body=b"{}",
    )
    await device_bridge_ws.runner_proxy(
        request, "settings/general", user=SimpleNamespace(id=USER_ID)
    )

    forwarded = {
        k.lower(): v for k, v in dispatch.await_args.args[1]["headers"].items()
    }
    for name, value in credentials.items():
        assert name.lower() not in forwarded, name
        assert value not in forwarded.values(), name
    # Ordinary headers still cross.
    assert forwarded["content-type"] == "application/json"


@pytest.mark.asyncio
async def test_relay_empty_body_envelope(monkeypatch):
    """A bodyless GET produces an empty body_b64 string."""
    _install_device_lookup(
        monkeypatch, {"device_id": DEVICE_ID, "ws_session_id": 12345}
    )
    dispatch = AsyncMock(
        return_value={
            "type": "command_response",
            "status": 200,
            "headers": {},
            "body_b64": "",
        }
    )
    _install_manager(monkeypatch, dispatch=dispatch)

    request = _FakeRequest(
        headers={"X-Qontinui-Device-Id": DEVICE_ID},
    )
    response = await device_bridge_ws.runner_proxy(
        request, "health", user=SimpleNamespace(id=USER_ID)
    )

    envelope = dispatch.await_args.args[1]
    assert envelope["body_b64"] == ""
    assert envelope["query"] == ""
    assert response.status_code == 200
    assert response.body == b""


@pytest.mark.asyncio
async def test_relay_timeout_maps_504(monkeypatch):
    _install_device_lookup(
        monkeypatch, {"device_id": DEVICE_ID, "ws_session_id": 12345}
    )
    dispatch = AsyncMock(
        side_effect=RunnerCommandTimeoutError(DEVICE_ID, "req-1", 30.0)
    )
    _install_manager(monkeypatch, dispatch=dispatch)

    request = _FakeRequest(headers={"X-Qontinui-Device-Id": DEVICE_ID})
    response = await device_bridge_ws.runner_proxy(
        request, "health", user=SimpleNamespace(id=USER_ID)
    )
    assert response.status_code == 504


@pytest.mark.asyncio
async def test_relay_oversize_request_body_maps_413(monkeypatch):
    _install_device_lookup(
        monkeypatch, {"device_id": DEVICE_ID, "ws_session_id": 12345}
    )
    dispatch = AsyncMock()
    _install_manager(monkeypatch, dispatch=dispatch)

    big = b"x" * (runner_relay.RELAY_MAX_BODY_BYTES + 1)
    request = _FakeRequest(
        method="POST",
        headers={"X-Qontinui-Device-Id": DEVICE_ID},
        body=big,
    )
    response = await device_bridge_ws.runner_proxy(
        request, "upload", user=SimpleNamespace(id=USER_ID)
    )
    assert response.status_code == 413
    # dispatch must NOT have been called — we reject before relaying
    dispatch.assert_not_awaited()


@pytest.mark.asyncio
async def test_relay_device_not_owned_maps_404(monkeypatch):
    # No row returned -> device not found / not owned by caller.
    _install_device_lookup(monkeypatch, None)
    dispatch = AsyncMock()
    _install_manager(monkeypatch, dispatch=dispatch)

    request = _FakeRequest(headers={"X-Qontinui-Device-Id": DEVICE_ID})
    response = await device_bridge_ws.runner_proxy(
        request, "health", user=SimpleNamespace(id=USER_ID)
    )
    assert response.status_code == 404
    dispatch.assert_not_awaited()


@pytest.mark.asyncio
async def test_relay_runner_not_connected_when_ws_session_null_maps_503(monkeypatch):
    # Row exists but ws_session_id IS NULL -> 503 before dispatch.
    _install_device_lookup(monkeypatch, {"device_id": DEVICE_ID, "ws_session_id": None})
    # The 503 branch decorates its body with ``last_seen_at`` from a second
    # coord read; stub it so this test attempts no network.
    _install_owned_device(monkeypatch, {"device_id": DEVICE_ID, "last_seen_at": None})
    dispatch = AsyncMock()
    _install_manager(monkeypatch, dispatch=dispatch)

    request = _FakeRequest(headers={"X-Qontinui-Device-Id": DEVICE_ID})
    response = await device_bridge_ws.runner_proxy(
        request, "health", user=SimpleNamespace(id=USER_ID)
    )
    assert response.status_code == 503
    dispatch.assert_not_awaited()


def _install_owned_device(monkeypatch, row, *, raises: Exception | None = None) -> None:
    """Patch the full-row coord read the 503 branch uses for its liveness clocks.

    The relay service reads it with the caller's bearer
    (``coord_device.get_owned_device_with_bearer``), not from the request.
    """

    async def _fake_get_owned_device(device_id, *, bearer, user_id):
        if raises is not None:
            raise raises
        return row

    monkeypatch.setattr(
        device_bridge_ws.coord_device,
        "get_owned_device_with_bearer",
        _fake_get_owned_device,
        raising=True,
    )


def _body(response) -> dict:
    import json

    return json.loads(bytes(response.body).decode())


class _RecordingLogger:
    """Capture structlog-style calls without depending on the app's logging
    configuration (structlog is not wired to stdlib ``logging`` under pytest,
    so ``caplog`` would silently see nothing)."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str, dict]] = []

    def _record(self, level):
        def _call(event, **kw):
            self.calls.append((level, event, kw))

        return _call

    def __getattr__(self, level):
        return self._record(level)

    def events(self) -> list[str]:
        return [event for _lvl, event, _kw in self.calls]

    def kw_for(self, event: str) -> dict:
        for _lvl, ev, kw in self.calls:
            if ev == event:
                return kw
        raise AssertionError(f"no {event!r} log line; saw {self.events()}")


@pytest.mark.asyncio
async def test_relay_not_connected_503_body_carries_device_id_and_last_seen(
    monkeypatch,
):
    """W-A + W-B: the not-connected 503 is observable and self-describing.

    W-A — a structured ``runner_proxy_relay_not_connected`` line naming the
    device. W-B — ``device_id`` plus BOTH liveness clocks in the body so the
    client can render "last seen N min ago" instead of a bare failure string.
    ``detail`` is unchanged, so an older mobile build is unaffected.
    """
    _install_device_lookup(monkeypatch, {"device_id": DEVICE_ID, "ws_session_id": None})
    _install_owned_device(
        monkeypatch,
        {
            "device_id": DEVICE_ID,
            "ws_connected_at": "2026-08-27T09:20:00+00:00",
            "last_seen_at": "2026-08-27T09:15:00+00:00",
        },
    )
    _install_manager(monkeypatch, dispatch=AsyncMock())
    rec = _RecordingLogger()
    monkeypatch.setattr(device_bridge_ws, "logger", rec, raising=True)

    request = _FakeRequest(headers={"X-Qontinui-Device-Id": DEVICE_ID})
    response = await device_bridge_ws.runner_proxy(
        request, "usage", user=SimpleNamespace(id=USER_ID)
    )

    assert response.status_code == 503
    body = _body(response)
    # Additive only — the pre-existing key keeps its exact value.
    assert body["detail"] == "runner not connected"
    assert body["device_id"] == DEVICE_ID
    # Two clocks, each under its own name. Distinct values here on purpose:
    # a single "last seen" would have to pick one and silently mean the other
    # half the time, which is the ambiguity this body exists to remove.
    assert body["ws_connected_at"] == "2026-08-27T09:20:00+00:00"
    assert body["last_seen_at"] == "2026-08-27T09:15:00+00:00"
    assert isinstance(body["request_id"], str) and body["request_id"]
    # D2: the typed envelope rides beside the unchanged fields. A runner the
    # relay has seen before is expected back, so the next action is a retry.
    refusal = body["refusal"]
    assert refusal["code"] == "device_not_connected"
    assert refusal["discriminator"] == "runner_not_connected"
    assert refusal["next_action"] == {"kind": "retry_later"}
    assert refusal["glossary_terms"] == ["runner", "device"]
    assert refusal["detail"] == "runner not connected"

    # W-A: the branch is no longer silent, and the line carries the fields a
    # server-side debugger needs to find the device without the client.
    logged = rec.kw_for("runner_proxy_relay_not_connected")
    assert logged["device_id"] == DEVICE_ID
    assert logged["user_id"] == USER_ID
    assert logged["path"] == "usage"
    assert logged["ws_connected_at"] == "2026-08-27T09:20:00+00:00"
    assert logged["last_seen_at"] == "2026-08-27T09:15:00+00:00"
    # The body's request_id is greppable in the log.
    assert logged["request_id"] == body["request_id"]


@pytest.mark.asyncio
async def test_relay_503_request_id_is_the_middleware_request_id(monkeypatch):
    """The echoed id is the request's OWN id, not a fresh one.

    ``RequestIDMiddleware`` binds ``request_id`` into the structlog
    contextvars for every line of the request and returns it as
    ``X-Request-ID``. Minting a fresh ``uuid4()`` here would put a different
    value in the body than in that header, and — because an explicit log
    kwarg overrides the contextvar of the same name — would make this line
    the ONLY one carrying it, so grepping the id the client shows would find
    nothing else about the request. Which is the opposite of the point.
    """
    _install_device_lookup(monkeypatch, {"device_id": DEVICE_ID, "ws_session_id": None})
    _install_owned_device(monkeypatch, {"device_id": DEVICE_ID})
    _install_manager(monkeypatch, dispatch=AsyncMock())
    rec = _RecordingLogger()
    monkeypatch.setattr(device_bridge_ws, "logger", rec, raising=True)

    request = _FakeRequest(
        headers={"X-Qontinui-Device-Id": DEVICE_ID},
        request_id="req-from-middleware",
    )
    response = await device_bridge_ws.runner_proxy(
        request, "usage", user=SimpleNamespace(id=USER_ID)
    )

    assert response.status_code == 503
    assert _body(response)["request_id"] == "req-from-middleware"
    assert rec.kw_for("runner_proxy_relay_not_connected")["request_id"] == (
        "req-from-middleware"
    )


@pytest.mark.asyncio
async def test_relay_503_request_id_falls_back_without_middleware(monkeypatch):
    """No middleware-set id still yields a non-empty one, never a 500.

    This runs on an error path, so reading the id must not be able to raise.
    """
    _install_device_lookup(monkeypatch, {"device_id": DEVICE_ID, "ws_session_id": None})
    _install_owned_device(monkeypatch, {"device_id": DEVICE_ID})
    _install_manager(monkeypatch, dispatch=AsyncMock())

    request = _FakeRequest(headers={"X-Qontinui-Device-Id": DEVICE_ID})
    response = await device_bridge_ws.runner_proxy(
        request, "usage", user=SimpleNamespace(id=USER_ID)
    )

    assert response.status_code == 503
    assert _body(response)["request_id"]


@pytest.mark.asyncio
async def test_relay_404_device_not_owned_is_logged(monkeypatch):
    """W-A's second arm: the 404 is no longer silent either.

    The plan folded this into W-A rather than leaving one silent arm beside
    the newly-observable 503 — a stale device id on the phone and a device
    that was never asked for looked identical server-side.
    """
    _install_device_lookup(monkeypatch, None)
    _install_manager(monkeypatch, dispatch=AsyncMock())
    rec = _RecordingLogger()
    monkeypatch.setattr(device_bridge_ws, "logger", rec, raising=True)

    request = _FakeRequest(
        headers={"X-Qontinui-Device-Id": DEVICE_ID},
        request_id="req-404",
    )
    response = await device_bridge_ws.runner_proxy(
        request, "usage", user=SimpleNamespace(id=USER_ID)
    )

    assert response.status_code == 404
    body = _body(response)
    # ``detail`` unchanged; the rest is additive.
    assert body["detail"] == "device not found or not owned by caller"
    assert body["device_id"] == DEVICE_ID
    assert body["request_id"] == "req-404"
    assert body["refusal"]["code"] == "not_found"
    assert body["refusal"]["discriminator"] == "device_not_owned"
    assert body["refusal"]["next_action"] == {"kind": "pair_device"}

    logged = rec.kw_for("runner_proxy_relay_device_not_owned")
    assert logged["device_id"] == DEVICE_ID
    assert logged["user_id"] == USER_ID
    assert logged["path"] == "usage"
    assert logged["request_id"] == "req-404"


@pytest.mark.asyncio
async def test_relay_not_connected_503_survives_liveness_lookup_failure(monkeypatch):
    """A coord fault while decorating the 503 must not change the status.

    The 503 is already the right answer; the timestamps are a nicety, so a
    failed full-row read still returns 503, never a 502/504.

    It must also not report the clocks as ``null``. ``null`` is already
    spoken for on this body — it means the column is NULL, i.e. the runner
    has NEVER registered — and a lookup that failed has established no such
    thing. The keys are therefore OMITTED, which is the wire spelling of
    "unknown". Both are falsy, so this is precisely the distinction a
    consumer loses if the two are allowed to collapse.
    """
    from fastapi import HTTPException

    _install_device_lookup(monkeypatch, {"device_id": DEVICE_ID, "ws_session_id": None})
    _install_owned_device(
        monkeypatch, None, raises=HTTPException(status_code=502, detail="down")
    )
    _install_manager(monkeypatch, dispatch=AsyncMock())

    request = _FakeRequest(headers={"X-Qontinui-Device-Id": DEVICE_ID})
    response = await device_bridge_ws.runner_proxy(
        request, "usage", user=SimpleNamespace(id=USER_ID)
    )

    assert response.status_code == 503
    body = _body(response)
    assert body["detail"] == "runner not connected"
    assert body["device_id"] == DEVICE_ID
    # Absent, NOT null — see the docstring.
    assert "ws_connected_at" not in body
    assert "last_seen_at" not in body
    # The request id is still there: it is what joins this response to the
    # ``runner_proxy_relay_liveness_lookup_failed`` line naming the fault.
    assert body["request_id"]


@pytest.mark.asyncio
async def test_relay_503_absent_and_null_clocks_are_different_answers(monkeypatch):
    """The two unknown-looking cases must be distinguishable on the wire.

    A successful read of a row whose ``ws_connected_at`` is NULL is a real
    fact — never registered — and is sent as ``null``. A read that failed
    knows nothing and omits the key. This test holds both shapes side by side
    so a future change cannot quietly make them identical again.
    """
    from fastapi import HTTPException

    _install_manager(monkeypatch, dispatch=AsyncMock())
    _install_device_lookup(monkeypatch, {"device_id": DEVICE_ID, "ws_session_id": None})
    request = _FakeRequest(headers={"X-Qontinui-Device-Id": DEVICE_ID})

    # Read succeeded, column is NULL -> an assertion of "never registered".
    _install_owned_device(
        monkeypatch, {"device_id": DEVICE_ID, "ws_connected_at": None}
    )
    known = _body(
        await device_bridge_ws.runner_proxy(
            request, "usage", user=SimpleNamespace(id=USER_ID)
        )
    )

    # Read failed -> no assertion at all.
    _install_owned_device(
        monkeypatch, None, raises=HTTPException(status_code=502, detail="down")
    )
    unknown = _body(
        await device_bridge_ws.runner_proxy(
            request, "usage", user=SimpleNamespace(id=USER_ID)
        )
    )

    assert "ws_connected_at" in known and known["ws_connected_at"] is None
    assert "ws_connected_at" not in unknown


@pytest.mark.asyncio
async def test_relay_503_log_line_matches_the_body_about_what_was_known(monkeypatch):
    """The log surface must not re-introduce the ambiguity the body removed.

    The log is what an operator greps. If the failed-lookup case logged
    ``ws_connected_at=None``, a query for this event with a null clock would
    return the never-registered population and the coord-outage population
    together — exactly the collapse the body now avoids. ``liveness_known``
    is present either way so a row says which population it is in.
    """
    from fastapi import HTTPException

    _install_device_lookup(monkeypatch, {"device_id": DEVICE_ID, "ws_session_id": None})
    _install_owned_device(
        monkeypatch, None, raises=HTTPException(status_code=502, detail="down")
    )
    _install_manager(monkeypatch, dispatch=AsyncMock())
    rec = _RecordingLogger()
    monkeypatch.setattr(device_bridge_ws, "logger", rec, raising=True)

    request = _FakeRequest(headers={"X-Qontinui-Device-Id": DEVICE_ID})
    response = await device_bridge_ws.runner_proxy(
        request, "usage", user=SimpleNamespace(id=USER_ID)
    )

    body = _body(response)
    logged = rec.kw_for("runner_proxy_relay_not_connected")

    assert logged["liveness_known"] is False
    assert "ws_connected_at" not in logged
    assert "last_seen_at" not in logged
    # The two surfaces agree about what was known.
    assert ("ws_connected_at" in logged) == ("ws_connected_at" in body)
    # And the id still joins this line to the one naming the fault.
    assert logged["request_id"] == body["request_id"]


@pytest.mark.asyncio
async def test_relay_503_ws_connected_at_null_means_never_registered(monkeypatch):
    """A row with no ``ws_connected_at`` reports ``null``, not a wrong time.

    "Never registered" and "flapping right now" are the two cases the 503
    body exists to separate, and ``ws_connected_at`` is the field that
    separates them: absent here, recent in the flapping case. A heartbeat
    that is present anyway must not be borrowed to fill it in.
    """
    _install_device_lookup(monkeypatch, {"device_id": DEVICE_ID, "ws_session_id": None})
    _install_owned_device(
        monkeypatch,
        {
            "device_id": DEVICE_ID,
            "ws_connected_at": None,
            "last_seen_at": "2026-08-27T09:15:00+00:00",
        },
    )
    _install_manager(monkeypatch, dispatch=AsyncMock())

    request = _FakeRequest(headers={"X-Qontinui-Device-Id": DEVICE_ID})
    response = await device_bridge_ws.runner_proxy(
        request, "usage", user=SimpleNamespace(id=USER_ID)
    )

    body = _body(response)
    assert body["ws_connected_at"] is None
    assert body["last_seen_at"] == "2026-08-27T09:15:00+00:00"
    # Never registered. The device IS paired (this arm needs an owned row),
    # so re-pairing is a finished step and the next action is not
    # pair_device. Its runner has never opened the relay, and waiting will
    # not open it. Someone has to start that runner, sign it in, and turn
    # its cloud relay on.
    refusal = body["refusal"]
    assert refusal["discriminator"] == "runner_never_registered"
    assert refusal["next_action"] == {
        "kind": "set_setting",
        "target": runner_relay.RELAY_SETTING_TARGET,
    }
    assert refusal["next_action"]["kind"] != "pair_device"
    assert "start the runner on that device" in refusal["detail"]
    assert "sign it in" in refusal["detail"]
    # The pre-existing key keeps its exact value for older mobile builds.
    assert body["detail"] == "runner not connected"


@pytest.mark.asyncio
async def test_relay_device_lookup_failure_is_a_500_that_says_report_defect(
    monkeypatch,
):
    """An unexpected lookup error is OUR fault: the 500 keeps its ``detail``
    and its envelope says so (``report_defect``) rather than inviting a retry
    or a re-pair that cannot help."""

    async def _boom(device_id, *, bearer, user_id):
        raise RuntimeError("unexpected")

    monkeypatch.setattr(
        device_bridge_ws.coord_device, "get_device_routing", _boom, raising=True
    )
    _install_manager(monkeypatch, dispatch=AsyncMock())

    request = _FakeRequest(headers={"X-Qontinui-Device-Id": DEVICE_ID})
    response = await device_bridge_ws.runner_proxy(
        request, "usage", user=SimpleNamespace(id=USER_ID)
    )

    assert response.status_code == 500
    body = _body(response)
    assert body["detail"] == "device lookup failed"
    assert body["refusal"]["code"] == "internal_error"
    assert body["refusal"]["discriminator"] == "device_lookup_failed"
    assert body["refusal"]["next_action"] == {"kind": "report_defect"}


@pytest.mark.asyncio
async def test_relay_malformed_device_id_maps_400(monkeypatch):
    dispatch = AsyncMock()
    _install_manager(monkeypatch, dispatch=dispatch)

    request = _FakeRequest(headers={"X-Qontinui-Device-Id": "not-a-uuid"})
    response = await device_bridge_ws.runner_proxy(
        request, "health", user=SimpleNamespace(id=USER_ID)
    )
    assert response.status_code == 400
    dispatch.assert_not_awaited()


@pytest.mark.asyncio
async def test_relay_timeout_header_clamped(monkeypatch):
    """X-Qontinui-Timeout-Ms is parsed + clamped and converted to seconds."""
    _install_device_lookup(
        monkeypatch, {"device_id": DEVICE_ID, "ws_session_id": 12345}
    )
    dispatch = AsyncMock(return_value={"status": 200, "headers": {}, "body_b64": ""})
    _install_manager(monkeypatch, dispatch=dispatch)

    # Above the 120000 ms cap -> clamps to 120.0 s.
    request = _FakeRequest(
        headers={
            "X-Qontinui-Device-Id": DEVICE_ID,
            "X-Qontinui-Timeout-Ms": "999999",
        }
    )
    await device_bridge_ws.runner_proxy(
        request, "health", user=SimpleNamespace(id=USER_ID)
    )
    assert dispatch.await_args.kwargs["timeout_s"] == pytest.approx(120.0)


class _BodyRecordingRequest(_FakeRequest):
    """A request that records whether anything read its body."""

    def __init__(self, **kwargs) -> None:
        super().__init__(**kwargs)
        self.body_reads = 0

    async def body(self) -> bytes:
        self.body_reads += 1
        return await super().body()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("row", "path", "expected_status"),
    [
        (None, "health", 404),
        ({"device_id": DEVICE_ID, "ws_session_id": None}, "health", 503),
        ({"device_id": DEVICE_ID, "ws_session_id": 12345}, "bad path?", 400),
    ],
    ids=["not-owned", "not-connected", "unsafe-path"],
)
async def test_a_refused_relay_request_never_reads_its_body(
    monkeypatch, row, path, expected_status
):
    """The body is read only once the device is reachable and the path is safe.

    Plan 2026-11-08-save-per-tab-runner-session-lists-on-sessions-page-kept-14-days
    moved the relay into ``app/services/runner_relay.py``; the route hands it
    the body's reader, not the bytes, so a refused request is never buffered
    (the order the inline relay always had).
    """
    _install_device_lookup(monkeypatch, row)
    _install_owned_device(monkeypatch, {"device_id": DEVICE_ID})
    dispatch = AsyncMock()
    _install_manager(monkeypatch, dispatch=dispatch)

    request = _BodyRecordingRequest(
        method="POST",
        headers={"X-Qontinui-Device-Id": DEVICE_ID},
        body=b"x" * 1024,
    )
    response = await device_bridge_ws.runner_proxy(
        request, path, user=SimpleNamespace(id=USER_ID)
    )

    assert response.status_code == expected_status
    assert request.body_reads == 0
    dispatch.assert_not_awaited()


@pytest.mark.asyncio
async def test_an_accepted_relay_request_reads_its_body_once(monkeypatch):
    _install_device_lookup(
        monkeypatch, {"device_id": DEVICE_ID, "ws_session_id": 12345}
    )
    dispatch = AsyncMock(return_value={"status": 200, "headers": {}, "body_b64": ""})
    _install_manager(monkeypatch, dispatch=dispatch)

    request = _BodyRecordingRequest(
        method="POST",
        headers={"X-Qontinui-Device-Id": DEVICE_ID},
        body=b'{"k": 1}',
    )
    response = await device_bridge_ws.runner_proxy(
        request, "settings/general", user=SimpleNamespace(id=USER_ID)
    )

    assert response.status_code == 200
    assert request.body_reads == 1
    assert base64.b64decode(dispatch.await_args.args[1]["body_b64"]) == b'{"k": 1}'


@pytest.mark.asyncio
async def test_relay_log_lines_name_runner_proxy_as_their_caller(monkeypatch):
    """The relay service is shared with the saved-session-lists capture, so
    every line it logs names its caller: runner-proxy traffic stays countable
    on its own."""
    _install_device_lookup(
        monkeypatch, {"device_id": DEVICE_ID, "ws_session_id": 12345}
    )
    dispatch = AsyncMock(return_value={"status": 200, "headers": {}, "body_b64": ""})
    _install_manager(monkeypatch, dispatch=dispatch)
    rec = _RecordingLogger()
    monkeypatch.setattr(runner_relay, "logger", rec, raising=True)

    await device_bridge_ws.runner_proxy(
        _FakeRequest(headers={"X-Qontinui-Device-Id": DEVICE_ID}),
        "health",
        user=SimpleNamespace(id=USER_ID),
    )

    assert rec.kw_for("runner_proxy_relay_dispatch")["caller"] == "runner_proxy"
    assert rec.kw_for("runner_proxy_relay")["caller"] == "runner_proxy"


# ---------------------------------------------------------------------------
# Who answered, and whether the request reached the runner
# ---------------------------------------------------------------------------


async def _relay(
    monkeypatch,
    *,
    dispatch: AsyncMock | None = None,
    path: str = "health",
    device_id: str = DEVICE_ID,
    row: dict | None = None,
    **request_kwargs,
):
    """One relayed request whose device is connected unless ``row`` says not."""
    _install_device_lookup(
        monkeypatch, row or {"device_id": DEVICE_ID, "ws_session_id": 12345}
    )
    _install_manager(monkeypatch, dispatch=dispatch or AsyncMock())
    request = _FakeRequest(
        headers={"X-Qontinui-Device-Id": device_id},
        request_id="req-http",
        **request_kwargs,
    )
    return await device_bridge_ws.runner_proxy(
        request, path, user=SimpleNamespace(id=USER_ID)
    )


def _origins(response) -> list[bytes]:
    return [
        value
        for name, value in response.raw_headers
        if name.lower() == b"x-qontinui-refusal-origin"
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "expected"),
    [(200, []), (302, []), (400, [b"runner"]), (500, [b"runner"]), (504, [b"runner"])],
)
@pytest.mark.parametrize(
    "spelling", ["X-Qontinui-Refusal-Origin", "x-qontinui-refusal-origin"]
)
async def test_relay_says_the_runner_answered_an_error(
    monkeypatch, status, expected, spelling
):
    """The relay sets the origin, and drops the one the runner sent."""
    response = await _relay(
        monkeypatch,
        dispatch=AsyncMock(
            return_value={
                "status": status,
                "headers": {"content-type": "text/plain", spelling: "web"},
                "body_b64": base64.b64encode(b"theirs").decode("ascii"),
            }
        ),
    )
    assert response.status_code == status
    assert response.body == b"theirs"
    assert _origins(response) == expected


def _bus_error(*, may_have_been_sent: bool) -> RunnerDispatchBusError:
    cause = RedisConnectionError("Too many connections")
    error = RunnerDispatchBusError(
        DEVICE_ID, "req-1", may_have_been_sent=may_have_been_sent, cause=cause
    )
    error.__cause__ = cause
    return error


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("dispatch", "status", "detail", "code", "action", "discriminator", "reached"),
    [
        (
            AsyncMock(side_effect=_bus_error(may_have_been_sent=False)),
            502,
            "the cloud relay could not send the request",
            "upstream_unavailable",
            "retry_later",
            "relay_bus_unavailable",
            "no",
        ),
        (
            AsyncMock(side_effect=_bus_error(may_have_been_sent=True)),
            502,
            "the cloud relay failed while the request was on its way",
            "upstream_unavailable",
            "retry_later",
            "relay_bus_unavailable",
            "unknown",
        ),
        (
            AsyncMock(side_effect=RunnerCommandTimeoutError(DEVICE_ID, "req-1", 30.0)),
            504,
            "runner did not respond in time",
            "upstream_timeout",
            "retry_later",
            "runner_reply_timeout",
            "unknown",
        ),
        (
            AsyncMock(return_value={"status": 200, "headers": {}, "body_b64": "a"}),
            502,
            "runner returned an undecodable body",
            "upstream_unavailable",
            "report_defect",
            "runner_reply_undecodable",
            "yes",
        ),
        (
            AsyncMock(
                return_value={
                    "status": 200,
                    "headers": {},
                    "body_b64": base64.b64encode(
                        b"x" * (runner_relay.RELAY_MAX_BODY_BYTES + 1)
                    ).decode("ascii"),
                }
            ),
            413,
            "runner response exceeds relay size cap",
            "upstream_unavailable",
            "report_defect",
            "runner_reply_too_large",
            "yes",
        ),
    ],
    ids=["bus-before", "bus-after", "timeout", "undecodable", "too-large"],
)
async def test_relay_failure_after_the_lookup_is_typed(
    monkeypatch, dispatch, status, detail, code, action, discriminator, reached
):
    response = await _relay(monkeypatch, dispatch=dispatch)

    assert response.status_code == status
    body = _body(response)
    assert body["detail"] == detail
    assert body["request_id"] == "req-http"
    assert body["reached_runner"] == reached
    assert body["refusal"]["code"] == code
    assert body["refusal"]["next_action"] == {"kind": action}
    assert body["refusal"]["discriminator"] == discriminator
    assert _origins(response) == [b"web"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("redis_goes", "timeout_ms", "status", "discriminator", "reached"),
    [
        ("before the subscribe", 10_000, 502, "relay_bus_unavailable", "no"),
        ("during the wait", 10_000, 502, "relay_bus_unavailable", "unknown"),
        ("for the whole wait", 2_000, 502, "relay_bus_unavailable", "unknown"),
        ("nowhere", 2_000, 504, "runner_reply_timeout", "unknown"),
    ],
)
async def test_a_redis_that_is_away_is_not_a_runner_that_is_silent(
    monkeypatch, redis_goes, timeout_ms, status, discriminator, reached
):
    """Runs the real dispatch, which reports each of these as a kind of timeout."""
    monkeypatch.setattr(device_bridge_ws, "_RELAY_TIMEOUT_MS_DEFAULT", timeout_ms)
    async with stand_in_redis() as server:
        monkeypatch.setattr(settings, "REDIS_URL", server.url)
        await RedisConfig.close()
        try:
            client = await RedisConfig.get_client()
            relay = CommandRelayService(
                client, await RedisConfig.get_subscriber_client(), registry=MagicMock()
            )
            publish, published = client.publish, asyncio.Event()

            async def publish_and_tell(*args):
                await publish(*args)
                published.set()

            monkeypatch.setattr(client, "publish", publish_and_tell)
            if redis_goes == "before the subscribe":
                monkeypatch.setattr(redis_pubsub, "SUBSCRIBE_TIMEOUT_SECONDS", 0.3)
                server.stop()
            relayed = asyncio.create_task(
                _relay(monkeypatch, dispatch=relay.dispatch_and_wait)
            )
            if redis_goes in ("during the wait", "for the whole wait"):
                await asyncio.wait_for(published.wait(), 5)
                server.stop()
            if redis_goes == "during the wait":
                await server.start()
            response = await relayed
        finally:
            await RedisConfig.close()

    assert response.status_code == status
    body = _body(response)
    assert body["refusal"]["discriminator"] == discriminator
    assert body["reached_runner"] == reached


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("dispatch", "target"),
    [
        (_bus_error(may_have_been_sent=False), None),
        (_bus_error(may_have_been_sent=True), "whether the change was applied"),
        (
            RunnerCommandTimeoutError(DEVICE_ID, "req-1", 30.0),
            "whether the change was applied",
        ),
    ],
    ids=["bus-before", "bus-after", "timeout"],
)
async def test_a_write_that_may_have_arrived_says_what_to_check_first(
    monkeypatch, dispatch, target
):
    """A blind repeat could apply the write twice."""
    response = await _relay(
        monkeypatch, dispatch=AsyncMock(side_effect=dispatch), method="POST"
    )
    expected = {"kind": "retry_later"}
    if target is not None:
        expected["target"] = target
    assert _body(response)["refusal"]["next_action"] == expected


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("request_kwargs", "status", "discriminator"),
    [
        ({"device_id": "not-a-uuid"}, 400, "device_id_invalid"),
        ({"path": "a@b"}, 400, "relay_path_invalid"),
        (
            {
                "method": "POST",
                "body": b"x" * (runner_relay.RELAY_MAX_BODY_BYTES + 1),
            },
            413,
            "request_body_too_large",
        ),
    ],
    ids=["device-id", "path", "body"],
)
async def test_relay_request_refused_before_sending_is_typed(
    monkeypatch, request_kwargs, status, discriminator
):
    response = await _relay(monkeypatch, **request_kwargs)

    assert response.status_code == status
    body = _body(response)
    assert body["detail"] == body["refusal"]["detail"]
    assert body["request_id"] == "req-http"
    assert body["reached_runner"] == "no"
    assert body["refusal"]["code"] == "invalid_request"
    assert body["refusal"]["next_action"] == {"kind": "fix_request"}
    assert body["refusal"]["discriminator"] == discriminator
    assert _origins(response) == [b"web"]


@pytest.mark.asyncio
async def test_relay_not_connected_says_the_request_did_not_reach_the_runner(
    monkeypatch,
):
    async def _owned(device_id, *, bearer, user_id):
        return {"device_id": str(device_id)}

    monkeypatch.setattr(
        device_bridge_ws.coord_device,
        "get_owned_device_with_bearer",
        _owned,
        raising=True,
    )
    response = await _relay(
        monkeypatch, row={"device_id": DEVICE_ID, "ws_session_id": None}
    )
    assert response.status_code == 503
    assert _body(response)["reached_runner"] == "no"
    assert _origins(response) == [b"web"]


@pytest.mark.asyncio
async def test_relay_not_owned_says_nothing_about_that_computer(monkeypatch):
    """A stranger learns nothing about a device, not even that the request did
    not reach it."""
    _install_device_lookup(monkeypatch, None)
    _install_manager(monkeypatch, dispatch=AsyncMock())
    response = await device_bridge_ws.runner_proxy(
        _FakeRequest(headers={"X-Qontinui-Device-Id": DEVICE_ID}),
        "health",
        user=SimpleNamespace(id=USER_ID),
    )
    assert response.status_code == 404
    assert "reached_runner" not in _body(response)
    assert _origins(response) == [b"web"]


@pytest.mark.asyncio
async def test_relay_lookup_failure_carries_the_request_id(monkeypatch):
    async def _boom(device_id, *, bearer, user_id):
        raise RuntimeError("unexpected")

    monkeypatch.setattr(
        device_bridge_ws.coord_device, "get_device_routing", _boom, raising=True
    )
    response = await device_bridge_ws.runner_proxy(
        _FakeRequest(
            headers={"X-Qontinui-Device-Id": DEVICE_ID}, request_id="req-http"
        ),
        "usage",
        user=SimpleNamespace(id=USER_ID),
    )
    assert response.status_code == 500
    assert _body(response)["request_id"] == "req-http"
    assert _body(response)["reached_runner"] == "no"
    assert _origins(response) == [b"web"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "detail", "code", "action"),
    [
        (
            502,
            "coord is not reachable",
            "upstream_unavailable",
            "retry_later",
        ),
        (504, "timeout waiting for coord", "upstream_timeout", "retry_later"),
        (401, "expired", "credential_rejected", "sign_in"),
        (403, "forbidden", "permission_denied", "request_access"),
        (429, "slow down", "rate_limited", "retry_later"),
        (400, "", "upstream_unavailable", "report_defect"),
    ],
)
async def test_relay_device_lookup_that_coord_refused_is_typed(
    monkeypatch, status, detail, code, action
):
    """Coord's own answer about the device keeps its status, text and headers,
    and says that nothing reached the runner."""

    async def _refused(device_id, *, bearer, user_id):
        raise HTTPException(
            status_code=status, detail=detail, headers={"Retry-After": "7"}
        )

    monkeypatch.setattr(
        device_bridge_ws.coord_device, "get_device_routing", _refused, raising=True
    )
    request = _FakeRequest(
        headers={"X-Qontinui-Device-Id": DEVICE_ID}, request_id="req-http"
    )
    with pytest.raises(RefusalHTTPException) as exc_info:
        await device_bridge_ws.runner_proxy(
            request, "health", user=SimpleNamespace(id=USER_ID)
        )

    exc = exc_info.value
    assert exc.status_code == status
    assert exc.headers == {"Retry-After": "7"}
    body = exc.body()
    assert body["message"] == (
        detail or "the device lookup failed before anything was sent to the runner"
    )
    assert body["request_id"] == "req-http"
    assert body["reached_runner"] == "no"
    assert body["refusal"]["code"] == code
    assert body["refusal"]["next_action"]["kind"] == action
    assert body["refusal"]["discriminator"] == "device_lookup_upstream"


@pytest.mark.asyncio
@pytest.mark.parametrize("fails_in", ["get_redis", "dispatch"])
async def test_relay_bus_failure_is_logged_with_its_cause(monkeypatch, fails_in):
    """The failure no longer reaches the catch-all, so the relay logs it. The
    line passes no ``request_id`` (the bound one is the HTTP request's) and
    names the frame's id, which joins it to ``dispatch_publish_failed``."""
    cause = RedisConnectionError("Too many connections")
    dispatch = AsyncMock(side_effect=_bus_error(may_have_been_sent=True))
    _install_device_lookup(
        monkeypatch, {"device_id": DEVICE_ID, "ws_session_id": 12345}
    )
    _install_manager(monkeypatch, dispatch=dispatch)
    if fails_in == "get_redis":
        monkeypatch.setattr(runner_relay, "get_redis", AsyncMock(side_effect=cause))
    rec = _RecordingLogger()
    monkeypatch.setattr(runner_relay, "logger", rec, raising=True)

    response = await device_bridge_ws.runner_proxy(
        _FakeRequest(headers={"X-Qontinui-Device-Id": DEVICE_ID}),
        "health",
        user=SimpleNamespace(id=USER_ID),
    )

    reached = "no" if fails_in == "get_redis" else "unknown"
    assert _body(response)["reached_runner"] == reached
    line = dict(rec.kw_for("runner_proxy_relay_bus_failed"))
    assert isinstance(line.pop("exc_info"), RedisConnectionError)
    dispatch_id = line.pop("dispatch_id")
    if fails_in == "dispatch":
        assert dispatch_id == dispatch.await_args.kwargs["request_id"]
    assert line == {
        "caller": "runner_proxy",
        "device_id": DEVICE_ID,
        "path": "health",
        "error_type": "ConnectionError",
        "error": "Too many connections",
        "reached_runner": reached,
        "method": "GET",
    }


@pytest.mark.asyncio
async def test_relay_log_lines_keep_the_id_of_the_http_request(monkeypatch):
    """The answer carries the HTTP request's id, so a line that overrode the
    bound ``request_id`` with the frame's id could not be found by it."""
    rec = _RecordingLogger()
    monkeypatch.setattr(runner_relay, "logger", rec, raising=True)
    dispatch = AsyncMock(side_effect=RunnerCommandTimeoutError(DEVICE_ID, "x", 30.0))
    await _relay(monkeypatch, dispatch=dispatch)

    frame_id = dispatch.await_args.kwargs["request_id"]
    for event in ("runner_proxy_relay_dispatch", "runner_proxy_relay_timeout"):
        assert "request_id" not in rec.kw_for(event)
        assert rec.kw_for(event)["dispatch_id"] == frame_id


def test_a_refused_device_lookup_is_served_through_the_app(monkeypatch):
    """The refusal is raised, so the exception handler renders it. This enters
    by HTTP and reads what a caller gets."""
    from app.api.deps import current_active_user
    from app.main import app

    async def _refused(device_id, *, bearer, user_id):
        raise HTTPException(
            status_code=502, detail="coord is down", headers={"Retry-After": "7"}
        )

    monkeypatch.setattr(
        device_bridge_ws.coord_device, "get_device_routing", _refused, raising=True
    )
    monkeypatch.setitem(
        app.dependency_overrides,
        current_active_user,
        lambda: SimpleNamespace(id=USER_ID, is_superuser=False),
    )
    response = TestClient(app).get(
        "/api/v1/device-bridge/runner-proxy/health",
        headers={"X-Qontinui-Device-Id": DEVICE_ID},
    )

    assert response.status_code == 502
    assert response.headers.get_list("x-qontinui-refusal-origin") == ["web"]
    assert response.headers["retry-after"] == "7"
    body = response.json()
    assert body["message"] == "coord is down"
    assert body["reached_runner"] == "no"
    assert body["request_id"] == response.headers["x-request-id"]
    assert body["refusal"]["discriminator"] == "device_lookup_upstream"
