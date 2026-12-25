"""
Log Sanitizer Module

Prevents logging of sensitive data by detecting and redacting fields
that may contain passwords, tokens, secrets, or other sensitive information.

This module helps comply with security best practices and regulations like
GDPR, PCI-DSS, and HIPAA by ensuring sensitive data is never written to logs.
"""

import logging
import re
from typing import Any
from urllib.parse import unquote_plus

from app.core.config import settings

#: The client-telemetry ingest (plan
#: ``2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry``,
#: D6): this backend logs and stores no address of its caller. The request log
#: (``LoggingMiddleware``), the request-id middleware's lines, the
#: ``uvicorn.access`` log, uvicorn's WebSocket handshake lines and the catch-all
#: exception handler each skip it, through :func:`is_unlogged_caller_path`. The Sentry filters
#: (``app.core.sentry_config``) compare it with the path of an event's URL, cut
#: off after the request's ``Host`` header, and look for it anywhere in the URL
#: only when they cannot cut it there.
CLIENT_TELEMETRY_INGEST_PATH = f"{settings.API_V1_STR}/client-telemetry/events"

#: Every path whose caller this backend never logs.
UNLOGGED_CALLER_PATHS = frozenset({CLIENT_TELEMETRY_INGEST_PATH})


def unlogged_caller_path(target: str) -> str | None:
    """The path of :data:`UNLOGGED_CALLER_PATHS` that ``target`` (a request
    path, a query string allowed) names; None when it names none.

    A trailing slash is ignored, as ``BodyLimitMiddleware`` ignores it: a
    ``/events/`` request is the same caller's request.
    """
    path = target.partition("?")[0].rstrip("/")
    return path if path in UNLOGGED_CALLER_PATHS else None


def is_unlogged_caller_path(target: str) -> bool:
    """Whether ``target`` (a request path, a query string allowed) is one whose
    caller this backend never logs (:func:`unlogged_caller_path`)."""
    return unlogged_caller_path(target) is not None


# Set of field names/patterns that indicate sensitive data
SENSITIVE_FIELDS = {
    "password",
    "passwd",
    "pwd",
    "secret",
    "token",
    "api_key",
    "apikey",
    "access_token",
    "refresh_token",
    "authorization",
    "auth",
    "private_key",
    "privatekey",
    "key",
    "credential",
    "credentials",
    "session",
    "cookie",
    "csrf",
    "ssn",
    "social_security",
    "credit_card",
    "card_number",
    "cvv",
    "pin",
    "otp",
    "totp",
    "mfa",
    "security_answer",
    "security_question",
    "hashed_password",
}

# Redaction marker
REDACTED_VALUE = "***REDACTED***"

#: Query-parameter names that carry a credential but match no SENSITIVE_FIELDS
#: substring, compared lower-cased and exactly (a substring rule on these
#: would redact ordinary fields such as ``error_code``). Covers the local
#: storage signer (``signature``), S3 SigV4/SigV2 presigned URLs, OAuth
#: authorization codes, and the legacy WebSocket ``?token=`` bearer (listed
#: explicitly even though ``token`` is also a SENSITIVE_FIELDS substring, so
#: the WS carrier does not depend on that broader list staying as it is).
CREDENTIAL_QUERY_PARAMS = {
    "token",
    "signature",
    "sig",
    "x-amz-signature",
    "x-amz-credential",
    "x-amz-security-token",
    "awsaccesskeyid",
    "code",
    "client_secret",
}


#: The path text that comes straight before a credential, one marker per route
#: that carries its credential in the request path:
#:
#: - the code a runner redeems at ``POST /api/v1/devices/pair-codes/{code}/redeem``
#:   ("the pair code IS the credential", ``app.api.v1.endpoints.pair_codes``).
#:   A redeem that fails at coord leaves its code redeemable, and so does a
#:   refused one.
#: - the Expo push token a device unregisters at
#:   ``DELETE /api/v1/devices/push-devices/{push_token}``. This backend sends to
#:   Expo with no access token (``app.services.push_notifications``), so whoever
#:   holds a device's token can send that device notifications.
#:
#: A new route that takes a credential in its path is added here, once: this one
#: list filters every log line this backend writes, uvicorn's access line and
#: every Sentry event (``app.core.sentry_config``).
_PATH_CREDENTIAL_MARKERS = ("/pair-codes", "/push-devices")

_MARKER = rf"(?:{'|'.join(map(re.escape, _PATH_CREDENTIAL_MARKERS))})/+"

#: A marker and the path segment after it, inside other text, where nothing says
#: where the path ends. Up to a ``/redeem`` the segment is whatever stands there,
#: a space or a quote included: a client can send either, and the logs hold the
#: decoded path. Otherwise it ends where a path written in text does. A malformed
#: request is filtered too: it is answered 404 or 405, and its code still works.
_PATH_CREDENTIALS = re.compile(
    rf"({_MARKER})(?:[\r\n]*[^/\r\n]+(?=/+redeem)|"
    r"""[ ]*['"]?[^/?#'"\\\s]+)""",
    re.IGNORECASE,
)

_PATH_MARKER = re.compile(_MARKER, re.IGNORECASE)


def _names_a_path_credential(text: str) -> bool:
    lowered = text.lower()
    return any(known in lowered for known in _PATH_CREDENTIAL_MARKERS)


def redact_path_credentials(text: str, marker: str = REDACTED_VALUE) -> str:
    """``text`` with the credential in every path :data:`_PATH_CREDENTIAL_MARKERS`
    names replaced by ``marker``, wherever in the text the path stands. A string
    that is a request's path and nothing else goes to :func:`redact_path`."""
    if not _names_a_path_credential(text):
        return text
    return _PATH_CREDENTIALS.sub(lambda match: f"{match.group(1)}{marker}", text)


def redact_path(path: str, marker: str = REDACTED_VALUE) -> str:
    """A request's path with everything after a marker replaced by ``marker``,
    except a closing ``/redeem``: its end is known, so no character and no extra
    segment lets part of a credential through."""
    found = _PATH_MARKER.search(path)
    if found is None or found.end() == len(path):
        return path
    rest = path[found.end() :]
    kept = len(rest.rstrip("/"))
    if rest[:kept].lower().endswith("/redeem"):
        kept = len(rest[: kept - len("/redeem")].rstrip("/"))
    return f"{path[: found.end()]}{marker}{rest[kept:]}"


def redact_path_credentials_in(value: Any, marker: str = REDACTED_VALUE) -> Any:
    """``value`` with :func:`redact_path_credentials` applied to every string in
    it, through dicts, lists and tuples, and :func:`redact_path` to a ``path``
    field. Any other object that names a credential's path becomes its redacted
    ``repr``, which is what a renderer would write of it.

    Returns a copy and never writes to ``value``: a log event holds the caller's
    live objects.
    """
    if isinstance(value, str):
        return redact_path_credentials(value, marker)
    if isinstance(value, dict):
        return {
            redact_path_credentials(key, marker) if isinstance(key, str) else key: (
                redact_path(item, marker)
                if key == "path" and isinstance(item, str)
                else redact_path_credentials_in(item, marker)
            )
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [redact_path_credentials_in(item, marker) for item in value]
    if isinstance(value, tuple):
        return tuple(redact_path_credentials_in(item, marker) for item in value)
    if value is None or isinstance(value, int | float):
        return value
    try:
        shown = repr(value)
    except Exception:
        # Logging must not fail the request that logs, and a renderer could not
        # write this value either.
        return f"<unprintable {type(value).__name__}>"
    if _names_a_path_credential(shown):
        return redact_path_credentials(shown, marker)
    return value


def is_credential_query_param(name: str) -> bool:
    """True for a query parameter whose value must never be logged."""
    return name.lower() in CREDENTIAL_QUERY_PARAMS or is_sensitive_field(name)


def sanitize_query_params(params: dict[str, Any]) -> dict[str, Any]:
    """Copy of ``params`` with every credential-bearing value redacted."""
    return {
        name: REDACTED_VALUE if is_credential_query_param(name) else value
        for name, value in params.items()
    }


def sanitize_request_target(target: str) -> str:
    """A request target (``/path?query``) with the credential in its path
    (:func:`redact_path`) and credential query values redacted.

    Works on the raw, still-encoded string piece by piece, so everything that
    is not a credential is logged byte-for-byte as received.
    """
    path, sep, query = target.partition("?")
    path = redact_path(path)
    if not sep:
        return path
    pieces = []
    for piece in query.split("&"):
        name, eq, _value = piece.partition("=")
        if eq and is_credential_query_param(unquote_plus(name)):
            pieces.append(f"{name}={REDACTED_VALUE}")
        else:
            pieces.append(piece)
    return f"{path}?{'&'.join(pieces)}"


class AccessLogQueryRedactionFilter(logging.Filter):
    """Redact credentials in the path and query of ``uvicorn.access`` records.

    uvicorn logs ``'%s - "%s %s HTTP/%s" %d'`` with args
    ``(client_addr, method, full_path, http_version, status_code)``, and
    ``full_path`` carries the whole path - a redeem's pair code included - and
    the whole query string - a signed URL's ``signature`` / ``X-Amz-Signature``
    included. Never drops a record.
    """

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        if isinstance(args, tuple) and len(args) == 5 and isinstance(args[2], str):
            record.args = (
                args[0],
                args[1],
                sanitize_request_target(args[2]),
                *args[3:],
            )
        return True


class AccessLogUnloggedCallerFilter(logging.Filter):
    """Drop ``uvicorn.access`` records whose request names an unlogged-caller
    path (:func:`is_unlogged_caller_path`).

    uvicorn's access record carries the caller's address as ``client_addr``
    (``args[0]``), and behind a trusted proxy that is the forwarded client
    address. Redacting the field would still record that a request happened at
    that second; the client-telemetry ingest is meant to leave no line naming
    its caller at all, so the whole record is dropped. Every other record
    passes untouched.
    """

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        if isinstance(args, tuple) and len(args) == 5 and isinstance(args[2], str):
            return not is_unlogged_caller_path(args[2])
        return True


class WebSocketLogQueryRedactionFilter(logging.Filter):
    """Redact credential query params from uvicorn's WebSocket handshake lines.

    uvicorn does not log a WebSocket handshake on ``uvicorn.access``: every
    websockets / wsproto implementation logs ``'%s - "WebSocket %s" [accepted]'``
    (also ``... 403`` and ``... %d``) on ``uvicorn.error`` with args
    ``(client_addr, path_with_query_string, ...)``. The WebSocket routes take
    their bearer token as ``?token=``, so without this filter every accepted
    connection wrote a live Cognito ID token or device JWT into the log
    (finding d1971170, production web container).

    Drops one kind of record: a handshake to an unlogged-caller path
    (:func:`is_unlogged_caller_path`), whose line names its caller's address.
    """

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        msg = record.msg
        if not (isinstance(msg, str) and isinstance(args, tuple)):
            return True
        if '"WebSocket %s"' in msg and len(args) >= 2 and isinstance(args[1], str):
            if is_unlogged_caller_path(args[1]):
                return False
            record.args = (args[0], sanitize_request_target(args[1]), *args[2:])
        # At DEBUG the websockets library logs the raw handshake on this same
        # logger: the request line, then one record per header.
        elif msg == "< GET %s HTTP/1.1" and len(args) == 1 and isinstance(args[0], str):
            record.args = (sanitize_request_target(args[0]),)
        elif (
            msg == "< %s: %s"
            and len(args) == 2
            and isinstance(args[0], str)
            and args[0].lower() in _CREDENTIAL_HANDSHAKE_HEADERS
        ):
            record.args = (args[0], REDACTED_VALUE)
        return True


class ErrorLogTracebackRedactionFilter(logging.Filter):
    """Redact path credentials from the tracebacks uvicorn writes.

    An unhandled exception is raised again after the app has answered it, and
    uvicorn logs it on ``uvicorn.error`` through a handler of its own, which none
    of this app's log processors sees. Its text can quote the request's path.
    Never drops a record.
    """

    def filter(self, record: logging.LogRecord) -> bool:
        if record.exc_info and record.exc_info[0] is not None:
            shown = logging.Formatter().formatException(record.exc_info)
            redacted = redact_path_credentials(shown)
            if redacted != shown:
                # What a standard formatter writes in place of formatting anew.
                record.exc_text = redacted
        return True


#: Handshake headers whose value is a credential, lower-cased.
_CREDENTIAL_HANDSHAKE_HEADERS = {
    "authorization",
    "cookie",
    "sec-websocket-protocol",
    "x-api-key",
    "x-access-token",
    "x-machine-key",
    "x-device-machine-key",
    "x-coord-admin-secret",
    "x-csrf-token",
    "x-metrics-token",
}


def install_access_log_redaction() -> None:
    """Attach the log filters to uvicorn's loggers, once each.

    ``uvicorn.access`` carries HTTP request lines: an unlogged caller's record
    is dropped (:class:`AccessLogUnloggedCallerFilter`) and every other one has
    the credentials in its path and query redacted; ``uvicorn.error`` carries the
    WebSocket handshake lines (see :class:`WebSocketLogQueryRedactionFilter`) and
    the traceback of an unhandled exception
    (:class:`ErrorLogTracebackRedactionFilter`).
    """
    for name, filter_type in (
        ("uvicorn.access", AccessLogUnloggedCallerFilter),
        ("uvicorn.access", AccessLogQueryRedactionFilter),
        ("uvicorn.error", WebSocketLogQueryRedactionFilter),
        ("uvicorn.error", ErrorLogTracebackRedactionFilter),
    ):
        target = logging.getLogger(name)
        if not any(isinstance(f, filter_type) for f in target.filters):
            target.addFilter(filter_type())


def is_sensitive_field(field_name: str) -> bool:
    """
    Check if a field name indicates sensitive data.

    Args:
        field_name: The name of the field to check

    Returns:
        bool: True if the field is sensitive, False otherwise
    """
    if not isinstance(field_name, str):
        return False  # type: ignore[unreachable]

    field_lower = field_name.lower()

    # Check exact matches and substring matches
    return any(sensitive in field_lower for sensitive in SENSITIVE_FIELDS)


def sanitize_value(key: str, value: Any) -> Any:
    """
    Sanitize a single value if its key indicates sensitive data.

    Args:
        key: The field name
        value: The field value

    Returns:
        The original value if not sensitive, otherwise REDACTED_VALUE
    """
    if is_sensitive_field(key):
        return REDACTED_VALUE
    return value


def sanitize_log_data(data: dict) -> dict:
    """
    Recursively sanitize a dictionary of log data.

    Replaces sensitive field values with REDACTED_VALUE while preserving
    the structure of the data. Handles nested dictionaries and lists.

    Args:
        data: Dictionary containing log data

    Returns:
        dict: Sanitized copy of the data with sensitive fields redacted

    Example:
        >>> sanitize_log_data({"username": "john", "password": "secret123"})
        {"username": "john", "password": "***REDACTED***"}
    """
    if not isinstance(data, dict):
        return data  # type: ignore[unreachable]

    sanitized: dict[Any, Any] = {}

    for key, value in data.items():
        if is_sensitive_field(key):
            # Redact the entire value
            sanitized[key] = REDACTED_VALUE
        elif isinstance(value, dict):
            # Recursively sanitize nested dictionaries
            sanitized[key] = sanitize_log_data(value)
        elif isinstance(value, list):
            # Sanitize list items
            sanitized[key] = [
                sanitize_log_data(item) if isinstance(item, dict) else item
                for item in value
            ]
        else:
            # Keep non-sensitive values as-is
            sanitized[key] = value

    return sanitized


def sanitize_url(url: str) -> str:
    """
    Sanitize URL by removing sensitive query parameters and credentials.

    Args:
        url: URL string that may contain sensitive data

    Returns:
        str: Sanitized URL with sensitive parts redacted

    Example:
        >>> sanitize_url("http://user:pass@example.com/api?token=secret123")
        "http://***REDACTED***@example.com/api?token=***REDACTED***"
    """
    if not isinstance(url, str):
        return url  # type: ignore[unreachable]

    from urllib.parse import parse_qs, urlparse, urlunparse

    try:
        parsed = urlparse(url)

        # Redact userinfo (username:password)
        if parsed.username or parsed.password:
            netloc = parsed.hostname or ""
            if parsed.port:
                netloc += f":{parsed.port}"
            # Add redacted credentials marker
            netloc = f"{REDACTED_VALUE}@{netloc}"
        else:
            netloc = parsed.netloc

        # Sanitize query parameters
        if parsed.query:
            query_params = parse_qs(parsed.query)
            sanitized_params = []
            for key, values in query_params.items():
                if is_credential_query_param(key):
                    sanitized_params.append(f"{key}={REDACTED_VALUE}")
                else:
                    for value in values:
                        sanitized_params.append(f"{key}={value}")
            query = "&".join(sanitized_params)
        else:
            query = parsed.query

        # Reconstruct URL
        sanitized_url = urlunparse(
            (
                parsed.scheme,
                netloc,
                redact_path(parsed.path),
                parsed.params,
                query,
                parsed.fragment,
            )
        )

        return sanitized_url

    except Exception:
        # If parsing fails, return redacted placeholder
        return REDACTED_VALUE


def sanitize_headers(headers: dict) -> dict:
    """
    Sanitize HTTP headers by redacting sensitive values.

    Common sensitive headers:
    - Authorization
    - Cookie
    - Set-Cookie
    - X-API-Key
    - X-Auth-Token

    Args:
        headers: Dictionary of HTTP headers

    Returns:
        dict: Sanitized copy of headers with sensitive values redacted
    """
    if not isinstance(headers, dict):
        return headers  # type: ignore[unreachable]

    sanitized: dict[Any, Any] = {}

    for key, value in headers.items():
        if is_sensitive_field(key):
            sanitized[key] = REDACTED_VALUE
        else:
            sanitized[key] = value

    return sanitized


def sanitize_request_data(request_data: dict) -> dict:
    """
    Sanitize request data including body, headers, and query parameters.

    This is a convenience function that handles common request structures.

    Args:
        request_data: Dictionary containing request information

    Returns:
        dict: Sanitized copy of request data
    """
    if not isinstance(request_data, dict):
        return request_data  # type: ignore[unreachable]

    sanitized: dict[Any, Any] = {}

    for key, value in request_data.items():
        if key == "headers":
            sanitized[key] = sanitize_headers(value)
        elif key == "url":
            sanitized[key] = sanitize_url(value)
        elif key in ("body", "data", "json", "form"):
            sanitized[key] = (
                sanitize_log_data(value) if isinstance(value, dict) else value
            )
        elif is_sensitive_field(key):
            sanitized[key] = REDACTED_VALUE
        else:
            sanitized[key] = value

    return sanitized
