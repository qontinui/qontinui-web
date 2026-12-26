"""The one rule for how a socket reports a failed Cognito sign-in.

A socket route that calls ``get_current_user_from_ws``, or looks up that user's
coord tenant, closes in one of two ways when it cannot authenticate its client:

* **refused** — the server checked the token and said no. Close 1008.
* **temporary failure** — the server could not check. Close 1013 (Try Again
  Later) with the typed reason :data:`WS_AUTHENTICATION_UNAVAILABLE`.

An HTTP status below 500 is a refusal, except 408, 425 and 429. Everything else
is a temporary failure. Access is denied either way; only the explanation
differs. Sockets that check a coord device token instead (``devices_ws``) have
their own close codes.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from fastapi import HTTPException, status

WS_AUTHENTICATION_UNAVAILABLE = "authentication_unavailable"

# Fixed text: no internal detail may reach the client through it. The cause is
# in the server's error log.
_MESSAGE = "Temporary server failure, please try again"

# An upstream's error text can be a whole response body, and clients reconnect
# for as long as an outage lasts.
_MAX_LOGGED_ERROR = 500

# Below 500, but about the server's state or load rather than the token.
_RETRYABLE_CLIENT_STATUSES = frozenset(
    {
        status.HTTP_408_REQUEST_TIMEOUT,
        status.HTTP_425_TOO_EARLY,
        status.HTTP_429_TOO_MANY_REQUESTS,
    }
)


@dataclass(frozen=True)
class WsTemporaryFailure:
    """How to close a socket whose client the server could not check."""

    #: Log fields naming the real cause; never sent to the client.
    log_fields: dict[str, Any]
    code: int = status.WS_1013_TRY_AGAIN_LATER
    error_code: str = WS_AUTHENTICATION_UNAVAILABLE
    #: Text for the error frame.
    message: str = _MESSAGE
    #: Text for the close frame, in ``safe_send.reject``'s ``code: text`` form.
    reason: str = f"{WS_AUTHENTICATION_UNAVAILABLE}: {_MESSAGE}"


def classify_ws_auth_failure(exc: Exception) -> WsTemporaryFailure | None:
    """Return the temporary-failure close for ``exc``, or None for a refusal.

    ``exc`` is whatever ``get_current_user_from_ws`` or a socket's tenant
    lookup raised. None means the caller keeps its own 1008 refusal.
    """
    if (
        isinstance(exc, HTTPException)
        and exc.status_code < 500
        and exc.status_code not in _RETRYABLE_CLIENT_STATUSES
    ):
        return None
    return WsTemporaryFailure(
        log_fields={
            "error": str(exc)[:_MAX_LOGGED_ERROR],
            "error_type": type(exc).__name__,
            "status_code": getattr(exc, "status_code", None),
        }
    )
