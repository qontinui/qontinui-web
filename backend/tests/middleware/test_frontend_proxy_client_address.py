"""The signed visitor address from the frontend proxy, and the two records that
used to take a caller-chosen ``X-Forwarded-For`` entry."""

import hashlib
import hmac
import time

import pytest
from starlette.requests import Request

from app.core.audit import AuditLogger
from app.core.config import settings
from app.middleware.frontend_proxy import HEADER, MAX_AGE_SECONDS
from app.middleware.rate_limit import peer_address, peer_ip
from app.services.device_fingerprint_service import DeviceFingerprintService

KEY = "k" * 32
PROXY = "127.0.0.1"
FRONTEND_HOST = "198.51.100.1"
VISITOR = "203.0.113.7"
FORGED = "6.6.6.6"


def _signed(address: str = VISITOR, key: str = KEY, age: int = 0) -> str:
    issued = int(time.time()) - age
    signature = hmac.new(
        key.encode(), f"v1;{issued};{address}".encode(), hashlib.sha256
    ).hexdigest()
    return f"{issued};{address};{signature}"


def _request(vouched: str | None = None) -> Request:
    headers = [(b"x-forwarded-for", f"{FORGED}, {FRONTEND_HOST}".encode())]
    headers.append((b"x-real-ip", FORGED.encode()))
    if vouched is not None:
        headers.append((HEADER.encode(), vouched.encode("latin-1")))
    return Request({"type": "http", "headers": headers, "client": (PROXY, 1)})


@pytest.fixture(autouse=True)
def _key(monkeypatch):
    monkeypatch.setattr(settings, "FRONTEND_PROXY_SIGNING_KEY", KEY)


def test_a_signed_address_is_the_caller():
    assert peer_address(_request(_signed())) == VISITOR
    assert peer_ip(_request(_signed())) == VISITOR


@pytest.mark.parametrize(
    "vouched",
    [
        None,
        VISITOR,
        _signed(key="x" * 32),
        _signed(age=MAX_AGE_SECONDS + 60),
        _signed(address="not-an-address"),
        "1;2;\xff",
    ],
    ids=["absent", "bare", "wrong-key", "stale", "not-an-address", "non-ascii"],
)
def test_anything_else_leaves_the_connection_address(vouched):
    assert peer_address(_request(vouched)) == FRONTEND_HOST


@pytest.mark.parametrize("key", [None, "", "short"])
def test_without_a_usable_key_the_header_is_ignored(monkeypatch, key):
    monkeypatch.setattr(settings, "FRONTEND_PROXY_SIGNING_KEY", key)
    assert peer_address(_request(_signed(key=key or KEY))) == FRONTEND_HOST


def test_audit_and_fingerprint_record_no_caller_chosen_entry():
    assert AuditLogger.get_ip_address(_request()) == FRONTEND_HOST
    info = DeviceFingerprintService.extract_device_info(_request())
    assert info["ip_address"] == FRONTEND_HOST
