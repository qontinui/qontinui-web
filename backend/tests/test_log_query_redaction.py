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
