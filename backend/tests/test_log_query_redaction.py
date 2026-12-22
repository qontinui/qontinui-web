"""Credential-bearing query parameters never reach the logs.

Signed object URLs carry their credential in the query string (the local
storage signer's ``signature``, S3's ``X-Amz-Signature`` / ``X-Amz-Credential``
...), as do OAuth callbacks (``code``). Two loggers print the query: the
``request_started`` event in ``RequestIDMiddleware`` and uvicorn's access log.
These tests pin the redaction in both. Split out of qontinui-web#1998 (which
adds the signed local-storage URLs) so it can land on its own.
"""

from __future__ import annotations

import logging

from fastapi.testclient import TestClient

# --- request logging redaction ----------------------------------------------


def test_query_params_with_credentials_are_redacted() -> None:
    from app.core.log_sanitizer import REDACTED_VALUE, sanitize_query_params

    out = sanitize_query_params(
        {
            "expires": "1",
            "signature": "s",
            "X-Amz-Signature": "s",
            "X-Amz-Credential": "c",
            "X-Amz-Security-Token": "t",
            "AWSAccessKeyId": "k",
            "code": "oauth",
            "page": "2",
        }
    )
    assert out["expires"] == "1" and out["page"] == "2"
    for name in (
        "signature",
        "X-Amz-Signature",
        "X-Amz-Credential",
        "X-Amz-Security-Token",
        "AWSAccessKeyId",
        "code",
    ):
        assert out[name] == REDACTED_VALUE


def test_request_id_middleware_does_not_log_a_signature(
    test_client: TestClient,
) -> None:
    from structlog.testing import capture_logs

    with capture_logs() as logs:
        test_client.get("/health?expires=99&signature=SECRETSIG&X-Amz-Signature=AMZ")
    started = [e for e in logs if e.get("event") == "request_started"]
    assert started, "request_started was not logged"
    assert all("SECRETSIG" not in str(e) and "AMZ" not in str(e) for e in logs)


# --- uvicorn access log -------------------------------------------------------


def _access_record(target: str) -> logging.LogRecord:
    return logging.LogRecord(
        "uvicorn.access",
        logging.INFO,
        __file__,
        1,
        '%s - "%s %s HTTP/%s" %d',
        ("127.0.0.1:5000", "GET", target, "1.1", 200),
        None,
    )


def test_access_log_filter_redacts_credential_query_params() -> None:
    from app.core.log_sanitizer import (
        REDACTED_VALUE,
        AccessLogQueryRedactionFilter,
    )

    record = _access_record(
        "/local-storage/a%20b.png?expires=99&signature=SECRETSIG"
        "&X-Amz-Signature=AMZSIG&X-Amz-Credential=AKIA%2F1&page=2"
    )
    assert AccessLogQueryRedactionFilter().filter(record) is True
    message = record.getMessage()
    for secret in ("SECRETSIG", "AMZSIG", "AKIA"):
        assert secret not in message
    assert "/local-storage/a%20b.png?expires=99" in message
    assert f"signature={REDACTED_VALUE}" in message
    assert message.endswith('page=2 HTTP/1.1" 200')


def test_access_log_filter_leaves_other_records_alone() -> None:
    from app.core.log_sanitizer import AccessLogQueryRedactionFilter

    plain = _access_record("/health")
    AccessLogQueryRedactionFilter().filter(plain)
    assert "/health" in plain.getMessage()
    other = logging.LogRecord("x", logging.INFO, __file__, 1, "hi %s", ("a",), None)
    assert AccessLogQueryRedactionFilter().filter(other) is True
    assert other.getMessage() == "hi a"


def test_logging_setup_installs_the_access_log_filter_once() -> None:
    import app.main  # noqa: F401  (runs configure_logging)
    from app.core.log_sanitizer import (
        AccessLogQueryRedactionFilter,
        install_access_log_redaction,
    )

    install_access_log_redaction()
    filters = [
        f
        for f in logging.getLogger("uvicorn.access").filters
        if isinstance(f, AccessLogQueryRedactionFilter)
    ]
    assert len(filters) == 1


# --- uvicorn WebSocket handshake lines (logged on uvicorn.error) -----------


def _ws_record(msg: str, args: tuple) -> logging.LogRecord:
    return logging.LogRecord(
        "uvicorn.error", logging.INFO, __file__, 1, msg, args, None
    )


def test_websocket_log_filter_redacts_the_token_query_param() -> None:
    from app.core.log_sanitizer import (
        REDACTED_VALUE,
        WebSocketLogQueryRedactionFilter,
    )

    flt = WebSocketLogQueryRedactionFilter()
    target = (
        "/api/v1/operations/coord-events/ws?subscribe=merge"
        "&token=eyJhbGc.SECRETPAYLOAD.SIG&active_tenant=t-1"
    )
    for msg, args in (
        ('%s - "WebSocket %s" [accepted]', ("10.0.0.1:5000", target)),
        ('%s - "WebSocket %s" 403', ("10.0.0.1:5000", target)),
        ('%s - "WebSocket %s" %d', ("10.0.0.1:5000", target, 500)),
    ):
        record = _ws_record(msg, args)
        assert flt.filter(record) is True
        message = record.getMessage()
        assert "SECRETPAYLOAD" not in message
        assert f"token={REDACTED_VALUE}" in message
        assert "subscribe=merge" in message and "active_tenant=t-1" in message


def test_websocket_log_filter_leaves_other_error_records_alone() -> None:
    from app.core.log_sanitizer import WebSocketLogQueryRedactionFilter

    record = _ws_record("Started server process [%d]", (42,))
    assert WebSocketLogQueryRedactionFilter().filter(record) is True
    assert record.getMessage() == "Started server process [42]"


def test_logging_setup_installs_the_websocket_log_filter_once() -> None:
    import app.main  # noqa: F401  (runs configure_logging)
    from app.core.log_sanitizer import (
        WebSocketLogQueryRedactionFilter,
        install_access_log_redaction,
    )

    install_access_log_redaction()
    filters = [
        f
        for f in logging.getLogger("uvicorn.error").filters
        if isinstance(f, WebSocketLogQueryRedactionFilter)
    ]
    assert len(filters) == 1


def test_uvicorn_logs_a_real_websocket_handshake_without_its_token() -> None:
    """End to end: a real uvicorn server, a real WebSocket client, the real filter.

    Without the filter the ``[accepted]`` line carries the token; this proves the
    record uvicorn actually emits is the shape the filter rewrites.
    """
    import asyncio
    import socket

    import uvicorn
    import websockets
    from starlette.applications import Starlette
    from starlette.routing import WebSocketRoute

    from app.core.log_sanitizer import install_access_log_redaction

    async def endpoint(ws):  # type: ignore[no-untyped-def]
        await ws.accept()
        await ws.close()

    app = Starlette(routes=[WebSocketRoute("/ws", endpoint)])
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]

    seen: list[str] = []

    class _Capture(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            seen.append(record.getMessage())

    capture = _Capture()
    error_logger = logging.getLogger("uvicorn.error")

    async def run() -> None:
        config = uvicorn.Config(
            app, host="127.0.0.1", port=port, log_config=None, lifespan="off"
        )
        server = uvicorn.Server(config)
        task = asyncio.create_task(server.serve())
        while not server.started:
            if task.done():
                task.result()  # surface the startup failure
                raise AssertionError("uvicorn exited before it started")
            await asyncio.sleep(0.01)
        async with websockets.connect(
            f"ws://127.0.0.1:{port}/ws?token=SECRETTOKEN&x=1"
        ) as c:
            try:
                await c.recv()
            except websockets.ConnectionClosed:
                pass
        server.should_exit = True
        await task

    error_logger.addHandler(capture)
    old_level = error_logger.level
    error_logger.setLevel(logging.INFO)
    try:
        install_access_log_redaction()
        asyncio.run(asyncio.wait_for(run(), 30))
    finally:
        error_logger.removeHandler(capture)
        error_logger.setLevel(old_level)
    handshake = [m for m in seen if '"WebSocket /ws' in m]
    assert handshake, f"uvicorn logged no WebSocket handshake line: {seen}"
    assert all("SECRETTOKEN" not in m for m in seen)


def test_websocket_log_filter_redacts_the_debug_handshake_records() -> None:
    from app.core.log_sanitizer import (
        REDACTED_VALUE,
        WebSocketLogQueryRedactionFilter,
    )

    flt = WebSocketLogQueryRedactionFilter()
    line = _ws_record("< GET %s HTTP/1.1", ("/ws?token=SECRETQ&x=1",))
    flt.filter(line)
    assert "SECRETQ" not in line.getMessage() and "x=1" in line.getMessage()
    for name in ("Authorization", "Sec-WebSocket-Protocol", "Cookie"):
        header = _ws_record("< %s: %s", (name, "SECRETH"))
        flt.filter(header)
        assert header.getMessage() == f"< {name}: {REDACTED_VALUE}"
    plain = _ws_record("< %s: %s", ("Host", "example.test"))
    flt.filter(plain)
    assert plain.getMessage() == "< Host: example.test"


def test_websocket_log_filter_drops_a_handshake_to_an_unlogged_caller_path() -> None:
    """uvicorn logs a refused handshake with the caller's address; the
    client-telemetry ingest leaves no line naming its caller."""
    from app.core.log_sanitizer import (
        CLIENT_TELEMETRY_INGEST_PATH,
        WebSocketLogQueryRedactionFilter,
    )

    flt = WebSocketLogQueryRedactionFilter()
    message = '%s - "WebSocket %s" 403'
    for suffix in ("", "/", "?token=t"):
        target = CLIENT_TELEMETRY_INGEST_PATH + suffix
        assert flt.filter(_ws_record(message, ("203.0.113.9:1", target))) is False
    other = CLIENT_TELEMETRY_INGEST_PATH + "-other"
    assert flt.filter(_ws_record(message, ("203.0.113.9:1", other))) is True
