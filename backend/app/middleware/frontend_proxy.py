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

from starlette.requests import HTTPConnection

from app.core.config import settings

HEADER = "x-qontinui-client-address"
MAX_AGE_SECONDS = 300
MIN_KEY_LENGTH = 32


def vouched_client_address(connection: HTTPConnection) -> str | None:
    """The signed visitor address, or ``None`` when there is none to believe
    (no key configured, no header, or one that is malformed, stale or unsigned).
    """
    key = settings.FRONTEND_PROXY_SIGNING_KEY
    if not key or len(key) < MIN_KEY_LENGTH:
        return None
    parts = connection.headers.get(HEADER, "").split(";")
    if len(parts) != 3:
        return None
    issued, address, signature = parts
    expected = hmac.new(
        key.encode(), f"v1;{issued};{address}".encode(), hashlib.sha256
    ).hexdigest()
    # Compared as bytes: ``compare_digest`` raises on a non-ASCII str, and a
    # header may carry any latin-1 byte.
    if not hmac.compare_digest(expected.encode(), signature.encode()):
        return None
    try:
        age = time.time() - int(issued)
        ipaddress.ip_address(address)
    except ValueError:
        return None
    return address if abs(age) <= MAX_AGE_SECONDS else None
