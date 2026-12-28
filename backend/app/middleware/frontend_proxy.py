"""The visitor address the frontend proxy vouches for.

A request the frontend host proxies (``frontend/next.config.mjs`` rewrites
``/api/:path*``) reaches the backend from that host's own address, so keyed on
the connection every anonymous visitor behind it is one caller. The frontend
middleware therefore states the visitor's address and signs it with a key both
sides hold (``FRONTEND_PROXY_SIGNING_KEY``). No ``X-Forwarded-For`` position is
read for this: a direct caller chooses those.

Header value: ``<unix seconds>;<address>;<hex HMAC-SHA256>`` over
``v1;<unix seconds>;<address>``. A signature rather than the key itself travels,
so a proxy that logs request headers records nothing that outlives
``MAX_AGE_SECONDS``. The writer is ``frontend/src/lib/client-address.ts``.
"""

import hashlib
import hmac
import ipaddress
import time

import structlog
from starlette.requests import HTTPConnection

from app.core.config import settings

HEADER = "x-qontinui-client-address"
MAX_AGE_SECONDS = 300
MIN_KEY_LENGTH = 32
WARNING_INTERVAL_SECONDS = 60

logger = structlog.get_logger(__name__)
# One slot per reason, so junk from a caller cannot hide a key or clock fault.
_last_warning: dict[str, float] = {}


def _warn_ignored(reason: str) -> None:
    """A wrong key setup must be visible; a caller sending junk must not be
    able to flood the log. Never logs the key or the header."""
    now = time.monotonic()
    if now - _last_warning.get(reason, float("-inf")) >= WARNING_INTERVAL_SECONDS:
        _last_warning[reason] = now
        logger.warning("frontend_client_address_ignored", reason=reason)


def vouched_client_address(connection: HTTPConnection) -> str | None:
    """The signed visitor address, or ``None`` when there is none to believe
    (no key configured, no header, or one that is malformed, stale or unsigned).
    """
    key = settings.FRONTEND_PROXY_SIGNING_KEY
    header = connection.headers.get(HEADER)
    if not key or header is None:
        return None
    if len(key) < MIN_KEY_LENGTH:
        _warn_ignored("key_too_short")
        return None
    parts = header.split(";")
    if len(parts) != 3:
        _warn_ignored("malformed")
        return None
    issued, address, signature = parts
    expected = hmac.new(
        key.encode(), f"v1;{issued};{address}".encode(), hashlib.sha256
    ).hexdigest()
    # Compared as bytes: ``compare_digest`` raises on a non-ASCII str, and a
    # header may carry any latin-1 byte.
    if not hmac.compare_digest(expected.encode(), signature.encode()):
        _warn_ignored("bad_signature")
        return None
    try:
        age = time.time() - int(issued)
        ipaddress.ip_address(address)
    except ValueError:
        _warn_ignored("malformed")
        return None
    if abs(age) > MAX_AGE_SECONDS:
        _warn_ignored("stale")
        return None
    return address
