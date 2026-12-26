"""Two routes carry their credential in the request path, and no line this
backend writes carries it.

A redeem's pair code is still redeemable after a refused redeem or one that
failed at coord, and an Expo push token sends notifications to its device. Plan
``2026-12-19-credentials-in-request-paths-and-bound-values-reach-qontinui-webs-own-logs``,
D1 to D4. The Sentry half is in ``test_client_telemetry.py``.
"""

from __future__ import annotations

import io
import json
import logging
from collections.abc import AsyncIterator, Iterator
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import httpx
import pytest
import structlog
from sqlalchemy.exc import OperationalError
from sqlalchemy.exc import TimeoutError as PoolTimeoutError
from uvicorn.logging import AccessFormatter, DefaultFormatter
from uvicorn.protocols.utils import get_path_with_query_string

from app.config.logging_config import sanitize_event_dict
from app.core import log_sanitizer
from app.core.log_sanitizer import (
    REDACTED_VALUE,
    sanitize_request_target,
    sanitize_url,
)
from app.core.sentry_config import _scrub_path_credentials
from app.middleware import logging_middleware

_CODE = "ZZQ7PK"
_TOKEN = "ExponentPushToken[zz-sentinel-push-4c9a]"
_CODES = "/api/v1/devices/pair-codes"
_DEVICES = "/api/v1/devices/push-devices"
_UNREGISTER = "/api/v1/devices/push-devices/ExponentPushToken[zz-sentinel-push-4c9a]"


# --- the one list -------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        (f"{_CODES}/{_CODE}/redeem", f"{_CODES}/{REDACTED_VALUE}/redeem"),
        # Malformed requests: refused, with the code still redeemable.
        (f"{_CODES}/{_CODE}", f"{_CODES}/{REDACTED_VALUE}"),
        (f"{_CODES}/{_CODE}/", f"{_CODES}/{REDACTED_VALUE}/"),
        (f"{_CODES}//{_CODE}/redeem", f"{_CODES}//{REDACTED_VALUE}/redeem"),
        (f"{_CODES}/{_CODE}//redeem", f"{_CODES}/{REDACTED_VALUE}//redeem"),
        (f"{_CODES}/{_CODE}?a=1", f"{_CODES}/{REDACTED_VALUE}?a=1"),
        (f"{_DEVICES}/{_TOKEN}", f"{_DEVICES}/{REDACTED_VALUE}"),
        (f"{_DEVICES}/{_TOKEN}/", f"{_DEVICES}/{REDACTED_VALUE}/"),
        (
            f"{_DEVICES}/ExponentPushToken%5Bzz-sentinel-push-4c9a%5D?a=1#b",
            f"{_DEVICES}/{REDACTED_VALUE}?a=1#b",
        ),
        # Inside other text, and more than once.
        (
            f"refused POST {_CODES}/{_CODE} then '{_DEVICES}/{_TOKEN}'",
            f"refused POST {_CODES}/{REDACTED_VALUE} then '{_DEVICES}/{REDACTED_VALUE}'",
        ),
        (
            json.dumps({"path": f"{_CODES}/{_CODE}"}),
            json.dumps({"path": f"{_CODES}/{REDACTED_VALUE}"}),
        ),
        # What a decoded path can hold.
        (f"{_CODES}/ {_CODE}/redeem", f"{_CODES}/{REDACTED_VALUE}/redeem"),
        (f"{_CODES}/'{_CODE}'/redeem", f"{_CODES}/{REDACTED_VALUE}/redeem"),
        (f"{_CODES}/\n{_CODE}/redeem", f"{_CODES}/{REDACTED_VALUE}/redeem"),
        (f"{_CODES}/ZZ Q7PK/redeem", f"{_CODES}/{REDACTED_VALUE}/redeem"),
        (f"/Pair-Codes/{_CODE}/redeem", f"/Pair-Codes/{REDACTED_VALUE}/redeem"),
        # The collection routes, and any other path, are left as they are.
        (_CODES, _CODES),
        (f"{_CODES}/", f"{_CODES}/"),
        (f"{_DEVICES}?a=1", f"{_DEVICES}?a=1"),
        ("/api/v1/devices/abc/redeem", "/api/v1/devices/abc/redeem"),
    ],
)
def test_a_path_credential_is_redacted_in_every_form(text: str, expected: str) -> None:
    assert log_sanitizer.redact_path_credentials(text) == expected


@pytest.mark.parametrize(
    "sent",
    [_CODE, f" {_CODE}", f"'{_CODE}'", f'"{_CODE}', f"\\{_CODE}", "ZZ Q7PK"]
    + [f"?{_CODE}", f"#{_CODE}", f"\xa0{_CODE}", f"x/{_CODE}", f"\n{_CODE}"],
)
@pytest.mark.parametrize("end", ["/redeem", "", "/", "//redeem/"])
def test_a_request_path_keeps_nothing_of_its_credential(sent: str, end: str) -> None:
    path = f"{_CODES}/{sent}{end}"
    assert log_sanitizer.redact_path(path) == f"{_CODES}/{REDACTED_VALUE}{end}"
    event = sanitize_event_dict(None, "info", {"event": "e", "path": path})
    assert event["path"] == f"{_CODES}/{REDACTED_VALUE}{end}"
    reported: Any = {
        "request": {"url": f"http://test{path}"},
        "transaction": f"http://test{path}",
    }
    _scrub_path_credentials(reported)
    filtered = f"http://test{_CODES}/[Filtered]{end}"
    assert reported == {"request": {"url": filtered}, "transaction": filtered}


def test_a_path_with_no_credential_is_kept() -> None:
    for path in (_CODES, f"{_CODES}/", "/api/v1/devices/abc/redeem", ""):
        assert log_sanitizer.redact_path(path) == path


def test_redacting_a_value_copies_it() -> None:
    path = f"{_CODES}/{_CODE}/redeem"
    value = {"a": [path, {"b": (path, 7)}], "c": None}
    before = {"a": [path, {"b": (path, 7)}], "c": None}
    clean = f"{_CODES}/{REDACTED_VALUE}/redeem"
    assert log_sanitizer.redact_path_credentials_in(value) == {
        "a": [clean, {"b": (clean, 7)}],
        "c": None,
    }
    assert value == before


def test_a_value_that_cannot_be_shown_does_not_fail_the_log_call() -> None:
    class Detached:
        def __repr__(self) -> str:
            raise RuntimeError("the row is detached")

    event = sanitize_event_dict(None, "info", {"event": "saved", "row": Detached()})
    assert event == {"event": "saved", "row": "<unprintable Detached>"}


def test_a_url_loses_every_segment_after_its_marker() -> None:
    """The unhandled-exception line logs the whole URL, not a path."""
    shown = sanitize_url(f"http://api.test{_CODES}/x/{_CODE}/redeem?page=2")
    assert shown == f"http://api.test{_CODES}/{REDACTED_VALUE}/redeem?page=2"


def test_the_log_processor_redacts_every_field() -> None:
    path = f"{_DEVICES}/{_TOKEN}"
    event = sanitize_event_dict(
        None,
        "error",
        {
            "event": f"failed {path}",
            "exception": f"Traceback ...\nRuntimeError: {path}",
            "stack": f"Stack: {path}",
            "paths": [path],
            "nested": {"path": path},
            "error": RuntimeError(path),
            "url": httpx.URL(f"http://test{path}"),
            "by_path": {path: 1},
        },
    )
    assert "zz-sentinel" not in json.dumps(event, default=repr)
    assert event["event"] == f"failed {_DEVICES}/{REDACTED_VALUE}"


@pytest.mark.parametrize("query", ["", "?a=1"])
def test_a_request_target_loses_its_path_credential(query: str) -> None:
    """With no query, which is how both routes are called, and with one."""
    assert (
        sanitize_request_target(f"{_CODES}/{_CODE}/redeem{query}")
        == f"{_CODES}/{REDACTED_VALUE}/redeem{query}"
    )


# --- both routes, through the app ----------------------------------------------


@pytest.fixture
def written(
    booted_app: Any, monkeypatch: pytest.MonkeyPatch
) -> Iterator[dict[str, Any]]:
    """What a request makes this backend write: ``log``, every line rendered by
    the formatter ``configure_logging`` installed; ``access``, uvicorn's own
    line; ``uvicorn``, its traceback of an exception; ``velocity``, each velocity
    entry; ``events``, the name of each line in ``log``."""
    root = logging.getLogger()
    formatter = next(
        h.formatter
        for h in root.handlers
        if isinstance(h.formatter, structlog.stdlib.ProcessorFormatter)
    )
    log, access, uvicorn = io.StringIO(), io.StringIO(), io.StringIO()
    log_handler, access_handler = (
        logging.StreamHandler(log),
        logging.StreamHandler(access),
    )
    log_handler.setFormatter(formatter)
    access_handler.setFormatter(
        AccessFormatter('"%(request_line)s" %(status_code)s', use_colors=False)
    )
    access_logger = logging.getLogger("uvicorn.access")
    velocity: list[dict[str, Any]] = []
    events: list[str] = []

    def note_event(record: logging.LogRecord) -> bool:
        if isinstance(record.msg, dict):
            events.append(record.msg["event"])
        return True

    log_handler.addFilter(note_event)
    monkeypatch.setattr(logging_middleware, "_write_velocity_entry", velocity.append)
    monkeypatch.setattr(access_logger, "level", logging.INFO)
    monkeypatch.setattr(access_logger, "disabled", False)
    # uvicorn's own handler, with the formatter it is given by default.
    error_logger = logging.getLogger("uvicorn.error")
    error_handler = logging.StreamHandler(uvicorn)
    error_handler.setFormatter(
        DefaultFormatter("%(levelprefix)s %(message)s", use_colors=False)
    )
    monkeypatch.setattr(error_logger, "disabled", False)
    root.addHandler(log_handler)
    access_logger.addHandler(access_handler)
    error_logger.addHandler(error_handler)
    try:
        yield {
            "log": log,
            "access": access,
            "uvicorn": uvicorn,
            "velocity": velocity,
            "events": events,
        }
    finally:
        root.removeHandler(log_handler)
        access_logger.removeHandler(access_handler)
        error_logger.removeHandler(error_handler)


def _failure(kind: str, path: str) -> Exception | None:
    if kind == "db_unavailable":
        return OperationalError("SELECT 1", {}, Exception("connection refused"))
    if kind == "db_pool_exhausted":
        return PoolTimeoutError("QueuePool limit reached")
    if kind == "unhandled_exception":
        return RuntimeError(f"broke while serving {path}")
    return None


async def _call(method: str, path: str, failure: Exception | None) -> int:
    """Send one request through the whole app, and write uvicorn's access line
    for it as uvicorn does."""
    from app.api.deps import get_async_db, get_current_active_user_async
    from app.main import app

    async def db() -> AsyncIterator[Any]:
        if failure is not None:
            raise failure
        session = MagicMock()
        session.commit = session.rollback = AsyncMock()
        session.execute = AsyncMock(
            return_value=MagicMock(scalar_one_or_none=lambda: None)
        )
        yield session

    scopes: list[Any] = []

    async def recording(scope: Any, receive: Any, send: Any) -> None:
        scopes.append(scope)
        try:
            await app(scope, receive, send)
        except Exception:
            # As uvicorn does with an exception the app raised again.
            logging.getLogger("uvicorn.error").exception(
                "Exception in ASGI application\n"
            )
            raise

    overrides = {
        get_async_db: db,
        get_current_active_user_async: lambda: MagicMock(id=uuid4()),
    }
    saved = dict(app.dependency_overrides)
    app.dependency_overrides.update(overrides)
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=recording, raise_app_exceptions=False),
            base_url="http://test",
        ) as client:
            response = await client.request(
                method,
                path,
                json={"device_id": str(uuid4()), "hostname": "h"}
                if method == "POST"
                else None,
            )
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(saved)
    logging.getLogger("uvicorn.access").info(
        '%s - "%s %s HTTP/%s" %d',
        "127.0.0.1:5000",
        method,
        get_path_with_query_string(scopes[0]),
        "1.1",
        response.status_code,
    )
    return response.status_code


_ROUTES = [
    pytest.param(
        "POST",
        f"{_CODES}/{_CODE}/redeem",
        _CODE,
        f"{_CODES}/{{code}}/redeem",
        id="redeem",
    ),
    pytest.param(
        "DELETE",
        f"{_DEVICES}/{_TOKEN}",
        "zz-sentinel",
        f"{_DEVICES}/{{push_token}}",
        id="push",
    ),
]


@pytest.mark.parametrize(
    ("line", "status"),
    [
        (None, None),
        ("db_unavailable", 503),
        ("db_pool_exhausted", 503),
        ("unhandled_exception", 500),
    ],
)
@pytest.mark.parametrize(("method", "path", "credential", "template"), _ROUTES)
@pytest.mark.asyncio
async def test_neither_route_writes_its_credential_to_any_line(
    written: dict[str, Any],
    method: str,
    path: str,
    credential: str,
    template: str,
    line: str | None,
    status: int | None,
) -> None:
    got = await _call(method, path, _failure(line or "", path))
    assert got == (status or (404 if method == "POST" else 200))

    log = written["log"].getvalue()
    # Each line that names the path was written ...
    expected = ["request_started", "http_request"]
    if line is not None:
        expected.append(line)
    events = written["events"]
    assert [name for name in expected if events.count(name) != 1] == []
    # The app answers its own failure, so no layer sees an exception pass.
    assert not {"request_failed", "application_error"} & set(events)
    assert REDACTED_VALUE in log
    (access,) = written["access"].getvalue().splitlines()
    assert access.startswith(f'"{method} {path.partition("/devices")[0]}/devices/')
    (entry,) = written["velocity"]
    assert entry["attributes"]["http.route"] == template
    if line == "unhandled_exception":
        assert "broke while serving" in log
    # ... none of them names the credential, and uvicorn has nothing to add.
    assert written["uvicorn"].getvalue() == ""
    for text in (log, access, json.dumps(entry)):
        assert credential not in text


@pytest.mark.asyncio
async def test_a_served_unregister_writes_its_token_to_no_line(
    written: dict[str, Any],
) -> None:
    """The push case above, by a URL written out in full: the arming record names
    this test, and its check reads the route a test enters by from the source."""
    assert await _call("DELETE", _UNREGISTER, None) == 200
    assert "http_request" in written["log"].getvalue()
    for text in (
        written["log"].getvalue(),
        written["access"].getvalue(),
        json.dumps(written["velocity"]),
    ):
        assert text and "zz-sentinel" not in text


@pytest.mark.parametrize(
    "path",
    [f"{_CODES}/{_CODE}", f"{_CODES}//{_CODE}/redeem", f"{_CODES}/%20{_CODE}"],
)
@pytest.mark.asyncio
async def test_a_malformed_redeem_writes_its_code_to_no_line(
    written: dict[str, Any], path: str
) -> None:
    """No route matches, so the velocity entry has no template to carry."""
    assert await _call("POST", path, None) in (404, 405)
    (entry,) = written["velocity"]
    assert REDACTED_VALUE in entry["attributes"]["http.route"]
    for text in (
        written["log"].getvalue(),
        written["access"].getvalue(),
        json.dumps(entry),
    ):
        assert REDACTED_VALUE in text
        assert _CODE not in text
