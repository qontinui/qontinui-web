"""An exception no handler names is answered inside the middleware stack.

Starlette runs an ``Exception`` handler in ServerErrorMiddleware, outside CORS
and outside the request-id layer, so a browser reads that answer as a CORS
failure and cannot see its request id. ``UnhandledExceptionMiddleware`` answers
from the innermost layer instead, and ``general_exception_handler`` stays behind
it for what fails outside that layer. Plan
``2026-12-08-web-production-unhandled-500-has-no-envelope-and-no-cors``.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import warnings
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from starlette.responses import StreamingResponse

from app.core import sentry_config
from app.core.config import settings

#: ``tests/conftest.py`` allows this origin.
ALLOWED_ORIGIN = "http://localhost:3000"
REQUEST_ID = "req-unhandled-500"
SECRET = "boom-secret-7f3a"
GENERIC_MESSAGE = "An unexpected error occurred"
ENVELOPE_KEYS = {"error", "message", "path", "timestamp", "request_id"}

_RAISING_PATH = "/_test/unhandled"
_OK_PATH = "/_test/ok"
_MID_STREAM_PATH = "/_test/unhandled-mid-stream"


class _Boom(Exception):
    pass


class _MidStream(Exception):
    pass


class _Recorder:
    """Stands in for a structlog logger: one ``(method, event, fields)`` each."""

    def __init__(self) -> None:
        self.events: list[tuple[str, str, dict[str, Any]]] = []

    def __getattr__(self, method: str) -> Any:
        def record(event: str, **fields: Any) -> None:
            self.events.append((method, event, fields))

        return record


@pytest.fixture(scope="module")
def routed_app() -> Iterator[Any]:
    """The real app and its real middleware stack, with three test routes."""
    from app.main import app

    async def _unhandled() -> None:
        raise _Boom(SECRET)

    async def _ok() -> dict[str, bool]:
        return {"ok": True}

    async def _mid_stream() -> StreamingResponse:
        async def body() -> Any:
            yield b"first"
            raise _MidStream("after the start")

        return StreamingResponse(body(), media_type="text/plain")

    routes = {
        _RAISING_PATH: _unhandled,
        _OK_PATH: _ok,
        _MID_STREAM_PATH: _mid_stream,
    }
    for path, endpoint in routes.items():
        app.add_api_route(path, endpoint, methods=["GET"], response_model=None)
    try:
        yield app
    finally:
        # The app object is shared session-wide.
        app.router.routes[:] = [
            r for r in app.router.routes if getattr(r, "path", None) not in routes
        ]


@pytest.fixture
def log(monkeypatch: pytest.MonkeyPatch) -> _Recorder:
    recorder = _Recorder()
    monkeypatch.setattr("app.middleware.error_handler.logger", recorder)
    return recorder


@pytest.fixture
def captured(monkeypatch: pytest.MonkeyPatch) -> list[tuple[Any, dict[str, Any]]]:
    calls: list[tuple[Any, dict[str, Any]]] = []
    monkeypatch.setattr(
        sentry_config,
        "capture_exception",
        lambda exc, **extra: calls.append((exc, extra)),
    )
    return calls


def _get(app: Any, path: str) -> httpx.Response:
    """GET through the whole stack. An exception that leaves the app was
    answered, if at all, outside CORS."""
    try:
        return TestClient(app).get(
            path, headers={"Origin": ALLOWED_ORIGIN, "X-Request-ID": REQUEST_ID}
        )
    except Exception as exc:
        pytest.fail(f"the exception left the app: {type(exc).__name__}")


@pytest.mark.parametrize("environment", ["staging", "production"])
def test_production_500_is_the_envelope_inside_the_stack(
    routed_app: Any,
    log: _Recorder,
    captured: list[Any],
    monkeypatch: pytest.MonkeyPatch,
    environment: str,
) -> None:
    monkeypatch.setattr(settings, "ENVIRONMENT", environment)
    response = _get(routed_app, _RAISING_PATH)

    assert response.status_code == 500
    assert response.headers.get("access-control-allow-origin") == ALLOWED_ORIGIN
    assert response.headers.get("x-request-id") == REQUEST_ID
    assert response.headers.get("x-qontinui-refusal-origin") == "web"
    body = response.json()
    assert set(body) == ENVELOPE_KEYS
    assert body["error"] == "INTERNAL_SERVER_ERROR"
    assert body["message"] == GENERIC_MESSAGE
    assert body["path"].endswith(_RAISING_PATH)
    assert isinstance(body["timestamp"], float)
    assert body["request_id"] == REQUEST_ID
    assert response.headers.get("x-content-type-options") == "nosniff"
    for detail in (SECRET, "_Boom", "Traceback"):
        assert detail not in response.text


def test_development_500_keeps_its_detail_inside_the_stack(
    routed_app: Any,
    log: _Recorder,
    captured: list[Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "ENVIRONMENT", "development")
    response = _get(routed_app, _RAISING_PATH)

    assert response.status_code == 500
    assert response.headers.get("access-control-allow-origin") == ALLOWED_ORIGIN
    assert response.headers.get("x-qontinui-refusal-origin") == "web"
    body = response.json()
    assert set(body) == ENVELOPE_KEYS | {"traceback"}
    assert body["message"] == SECRET
    assert "_Boom" in body["traceback"]
    assert body["request_id"] == REQUEST_ID


_CHILD = f"""
import json
from fastapi.testclient import TestClient
from app.main import app

async def unhandled():
    raise RuntimeError({SECRET!r})

app.add_api_route({_RAISING_PATH!r}, unhandled, methods=["GET"])
response = TestClient(app).get(
    {_RAISING_PATH!r},
    headers={{"Origin": {ALLOWED_ORIGIN!r}, "X-Request-ID": {REQUEST_ID!r}}},
)
print("ANSWER " + json.dumps(
    {{"status": response.status_code, "headers": dict(response.headers), "text": response.text}}
))
"""


def test_the_production_stack_answers_the_envelope() -> None:
    """What a deployed process builds at import. The suite's own app is built
    as development, so a registration that depends on ENVIRONMENT shows only
    in a process of its own."""
    env = {
        **os.environ,
        "ENVIRONMENT": "staging",
        # The settings validators refuse these two outside development.
        "QONTINUI_DEV_LOCAL_AUTH": "false",
        "COGNITO_ISSUER": "https://cognito-idp.eu-central-1.amazonaws.com/test-pool",
        "BACKEND_CORS_ORIGINS": json.dumps([ALLOWED_ORIGIN]),
    }
    child = subprocess.run(
        [sys.executable, "-c", _CHILD],
        cwd=Path(__file__).resolve().parents[2],
        env=env,
        capture_output=True,
        text=True,
        timeout=300,
    )
    assert child.returncode == 0, child.stderr[-3000:]
    (line,) = [ln for ln in child.stdout.splitlines() if ln.startswith("ANSWER ")]
    answer = json.loads(line.removeprefix("ANSWER "))
    assert answer["status"] == 500
    assert answer["headers"].get("access-control-allow-origin") == ALLOWED_ORIGIN
    assert answer["headers"].get("x-qontinui-refusal-origin") == "web"
    body = json.loads(answer["text"])
    assert set(body) == ENVELOPE_KEYS
    assert body["request_id"] == REQUEST_ID
    assert SECRET not in answer["text"]


def test_unhandled_exception_is_logged_with_its_traceback(
    routed_app: Any,
    log: _Recorder,
    captured: list[Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "ENVIRONMENT", "staging")
    _get(routed_app, f"{_RAISING_PATH}?token=log-secret-9c1e")

    ((method, event, fields),) = log.events
    assert (method, event) == ("exception", "unhandled_exception")
    assert fields["error_type"] == "_Boom"
    assert isinstance(fields["exc_info"], _Boom)
    assert fields["request_id"] == REQUEST_ID
    assert _RAISING_PATH in fields["url"]
    assert "log-secret-9c1e" not in fields["url"]


def test_unhandled_exception_is_captured_once(
    routed_app: Any, log: _Recorder, captured: list[tuple[Any, dict[str, Any]]]
) -> None:
    _get(routed_app, _RAISING_PATH)

    ((exc, extra),) = captured
    assert isinstance(exc, _Boom)
    assert extra == {"request_id": REQUEST_ID}


def test_a_failure_after_the_response_started_is_re_raised_unchanged(
    routed_app: Any, log: _Recorder, captured: list[Any]
) -> None:
    """The status has left: there is no second answer to give, so the server
    must see the failure and cut the connection."""
    with pytest.raises(_MidStream):
        TestClient(routed_app).get(_MID_STREAM_PATH)

    assert captured == []
    # The backstop's line, and no second one from the layer.
    assert [event for _, event, _ in log.events] == ["unhandled_exception"]


def test_an_exception_outside_the_new_layer_gets_the_backstop_envelope(
    routed_app: Any,
    log: _Recorder,
    captured: list[Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def broken_log(*args: Any, **kwargs: Any) -> None:
        raise _Boom(SECRET)

    monkeypatch.setattr(settings, "ENVIRONMENT", "staging")
    monkeypatch.setattr("app.middleware.logging_middleware.log_request", broken_log)
    response = TestClient(routed_app, raise_server_exceptions=False).get(
        _OK_PATH, headers={"Origin": ALLOWED_ORIGIN, "X-Request-ID": REQUEST_ID}
    )

    assert response.status_code == 500
    assert response.headers.get("x-qontinui-refusal-origin") == "web"
    body = response.json()
    assert set(body) == ENVELOPE_KEYS
    assert body["request_id"] == REQUEST_ID
    assert SECRET not in response.text
    # Outside CORS, which is why the layer inside it exists.
    assert "access-control-allow-origin" not in response.headers


def test_a_failing_report_does_not_stop_the_answer(
    routed_app: Any, log: _Recorder, monkeypatch: pytest.MonkeyPatch
) -> None:
    def sentry_down(exc: Exception, **extra: Any) -> None:
        raise RuntimeError("sentry-down")

    monkeypatch.setattr(sentry_config, "capture_exception", sentry_down)
    response = _get(routed_app, _RAISING_PATH)

    assert response.status_code == 500
    assert response.json()["request_id"] == REQUEST_ID
    assert response.headers.get("access-control-allow-origin") == ALLOWED_ORIGIN
    assert [event for _, event, _ in log.events] == ["unhandled_exception"]


@pytest.mark.parametrize(
    "call",
    [
        lambda: sentry_config.capture_exception(_Boom(SECRET), request_id=REQUEST_ID),
        lambda: sentry_config.capture_message("hello", request_id=REQUEST_ID),
    ],
    ids=["capture_exception", "capture_message"],
)
def test_the_sentry_helpers_use_no_deprecated_api(call: Any) -> None:
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        call()
    assert [w for w in caught if issubclass(w.category, DeprecationWarning)] == []
