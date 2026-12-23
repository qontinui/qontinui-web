"""Server-side secret redaction for tenant agentic-memory writes.

Phase 1 of ``D:/qontinui-root/plans/2026-07-10-tenant-agentic-memory-web-backend.md``.

Every memory record's title/content passes through :func:`redact_text`
before hashing/embedding/insert, so secret-shaped substrings never land
in ``coord.memory_records``. Matches are replaced with
``[REDACTED:<class>]`` markers; when anything was redacted the caller
logs a warning with per-class COUNTS only (log-not-store: the secret
itself is never logged).

Why not reuse ``app/core/log_sanitizer.py``: that module is field-NAME
based (redacts dict values whose key looks sensitive when building log
payloads). Memory content is free text — it needs a content-shape regex
sweep, which is what this module provides.

Redaction classes:

* ``private_key``    — PEM private-key blocks.
* ``aws_key``        — AWS access-key ids (``AKIA`` + 16 uppercase/digit).
* ``jwt``            — JWT-looking blobs (``eyJ…`` base64url header + dot).
* ``url_userinfo``   — the password of ``scheme://user:<password>@host``.
                       Only the password is replaced, so the rest of the URL
                       stays readable.
* ``password_param`` — a ``password`` / ``passwd`` / ``pwd`` value, at any
                       length, in a URL query or in a connection string:
                       after a ``;``, or first with ``;name=`` after it.
* ``keyed_secret``   — ``api_key/secret/token/password[:=] <value>``
                       assignments (case-insensitive), including long
                       hex/base64 values following such keys.

The first three are swept in that order, each over the text the last one
left. The other three then all search the text those sweeps produced, and
everything any of them matched is replaced. None of the three runs on
another's output, because a password replaced first can take with it the key
that marks the text after it as secret.

Where matches overlap, each one that hides more text adds its marker. So
``?password=<password>&x=1`` becomes two markers: ``x=1`` could be the end of
the password.

``keyed_secret`` re-claims a marker of the first three classes that follows a
key, so ``secret = <jwt>`` counts both ``jwt`` and ``keyed_secret``. A value
that is nothing but markers of the other three is left alone, so redacting
stored text again does not count it again.

Every sweep runs in linear time. A record may hold 32 KiB and a request 100
records, so a pattern that rescans the text from each candidate start lets
one request hold a worker for a long time.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass, field

import structlog

logger = structlog.get_logger(__name__)


def _marker(cls: str) -> str:
    return f"[REDACTED:{cls}]"


_PEM_BEGIN = re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")
_PEM_END = re.compile(r"-----END [A-Z0-9 ]*PRIVATE KEY-----")

_AWS_KEY = re.compile(r"\bAKIA[0-9A-Z]{16}\b")

_JWT_START = re.compile(r"\beyJ")
_JWT_HEADER = re.compile(r"[A-Za-z0-9_-]*")
_JWT_REST = re.compile(r"[A-Za-z0-9_.-]*")
_JWT_MIN_HEADER = 20

# The length cap keeps this linear: without it, every letter in a long
# `a.a.a.` run starts a scan to the run's end. JSON may write `/` as `\/`.
# An earlier sweep's marker can be the user; its own `:` does not end it.
# A `"` ends the user: in compact JSON it closes the URL's string, and the next
# field's `:` and a later email's `@` would read as a password.
_URL_USERINFO = re.compile(
    r"[A-Za-z][A-Za-z0-9+.\-]{0,31}:(?:\\?/){2}"
    r'(?:\[REDACTED:\w+\]|[^\s:/?#"])*+:(?P<rest>\S+)'
)

# `&` ends a URL query value and `;` a connection-string value. Neither ends
# the other's, so a password holding the other separator is hidden whole.
_QUERY_PASSWORD = re.compile(
    r"[?&](?:password|passwd|pwd)=(?P<value>[^&\s]+)", re.IGNORECASE
)
# A quoted or braced value can hold `;` and spaces, and doubles its own
# closing character to hold that. JSON may write its quotes as `\"`. The caps
# on braces are for time: each unclosed one would scan to the line's end.
_CONN_VALUE = (
    r"(?P<value>(?=[^;\s])"
    r"""(?:\\?"(?:[^"\r\n]|"")*"|'(?:[^'\r\n]|'')*'"""
    r"|\{[^}\r\n]{0,256}+(?:\}\}[^}\r\n]{0,256}+){0,4}+\})?"
    r"[^;\s]*)"
)
_CONN_PASSWORD = re.compile(
    rf";\s*(?:password|passwd|pwd)\s*=\s*{_CONN_VALUE}", re.IGNORECASE
)
# First in the string there is no `;` before the key, so the next `;name=`
# is what tells a connection string from prose. Code that reads the same way,
# `pwd = f(); x = 1`, is redacted too. The name is a separate match: as a
# lookahead it would retry at every length of the value.
_CONN_PASSWORD_FIRST = re.compile(
    rf"(?<![\w.-])(?:password|passwd|pwd)\s*=\s*{_CONN_VALUE}",
    re.IGNORECASE,
)
_CONN_NEXT_NAME = re.compile(r";\s*[A-Za-z][\w ]{0,40}=")

# `api_key: <value>` / `secret = <value>` / `password=<value>` — the value
# is any non-whitespace run of at least `_KEYED_MIN_VALUE` characters, which
# also covers hex/base64 strings following such keys. The optional quote
# lets `token = "abcd1234..."` redact the quoted value too.
_KEYED_MIN_VALUE = 8
_KEYED_SECRET = re.compile(
    r"""(?P<key>\b(?:api[_-]?key|secret|token|password)\b\s*[:=]\s*)"""
    rf"""["']?(?P<value>\S{{{_KEYED_MIN_VALUE},}})""",
    re.IGNORECASE,
)

_MARKERS = re.compile(r"(?:\[REDACTED:\w+\])+")
_FINAL_MARKERS = re.compile(
    r"(?:\[REDACTED:(?:url_userinfo|password_param|keyed_secret)\])+"
)


@dataclass(frozen=True)
class _Span:
    """Text to replace with ``cls``'s marker."""

    start: int
    end: int
    cls: str


def _sweep_private_key(text: str) -> tuple[str, int]:
    # Not one `BEGIN.*?END` regex: with no END line, that rescans the rest
    # of the text from every BEGIN line.
    parts: list[str] = []
    pos = 0
    while (begin := _PEM_BEGIN.search(text, pos)) is not None:
        end = _PEM_END.search(text, begin.end())
        if end is None:
            break
        parts += (text[pos : begin.start()], _marker("private_key"))
        pos = end.end()
    return "".join((*parts, text[pos:])), len(parts) // 2


def _sweep_aws_key(text: str) -> tuple[str, int]:
    return _AWS_KEY.subn(_marker("aws_key"), text)


def _sweep_jwt(text: str) -> tuple[str, int]:
    # Equivalent to `\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_.-]*`, which
    # rescans a long `eyJ-eyJ-` run from every `eyJ` in it. All the starts in
    # one run share its end, so when the first is too short they all are.
    parts: list[str] = []
    pos = scan = 0
    while (start := _JWT_START.search(text, scan)) is not None:
        header = _JWT_HEADER.match(text, start.end())
        assert header is not None  # the pattern also matches the empty string
        scan = header.end()
        if len(header.group()) < _JWT_MIN_HEADER or not text.startswith(".", scan):
            continue
        rest = _JWT_REST.match(text, scan)
        assert rest is not None
        parts += (text[pos : start.start()], _marker("jwt"))
        pos = scan = rest.end()
    return "".join((*parts, text[pos:])), len(parts) // 2


def _password_spans(text: str) -> list[_Span]:
    """Passwords in URLs and connection strings."""
    spans = []
    for m in _URL_USERINFO.finditer(text):
        # The LAST `@`, because a password can hold an unencoded one. So a
        # later `@` in the path or query hides the text before it too, even
        # when `host:port` only looked like `user:password`.
        at = text.rfind("@", m.start("rest"), m.end("rest"))
        if at > m.start("rest"):
            spans.append(_Span(m.start("rest"), at, "url_userinfo"))
    for pattern in (_QUERY_PASSWORD, _CONN_PASSWORD, _CONN_PASSWORD_FIRST):
        for m in pattern.finditer(text):
            if pattern is _CONN_PASSWORD_FIRST and not _CONN_NEXT_NAME.match(
                text, m.end()
            ):
                continue
            spans.append(_Span(m.start("value"), m.end("value"), "password_param"))
    return [s for s in spans if not _MARKERS.fullmatch(text, s.start, s.end)]


def _keyed_spans(text: str) -> list[_Span]:
    """Values that follow a key."""
    spans = [
        _Span(m.end("key"), m.end("value"), "keyed_secret")
        for m in _KEYED_SECRET.finditer(text)
    ]
    return [s for s in spans if not _FINAL_MARKERS.fullmatch(text, s.start, s.end)]


def _replace(text: str, spans: list[_Span], counts: dict[str, int]) -> str:
    """Replace the union of ``spans``, counting each marker written."""
    parts: list[str] = []
    pos = 0
    # At one start, `keyed_secret` goes last: it adds to the others.
    for s in sorted(spans, key=lambda s: (s.start, s.cls == "keyed_secret", -s.end)):
        if s.end <= pos:
            continue
        parts += (text[pos : s.start], _marker(s.cls))
        counts[s.cls] = counts.get(s.cls, 0) + 1
        pos = s.end
    return "".join((*parts, text[pos:]))


_SWEEPS: tuple[tuple[str, Callable[[str], tuple[str, int]]], ...] = (
    ("private_key", _sweep_private_key),
    ("aws_key", _sweep_aws_key),
    ("jwt", _sweep_jwt),
)


@dataclass
class RedactionResult:
    """Outcome of one :func:`redact_text` pass."""

    text: str
    counts: dict[str, int] = field(default_factory=dict)

    @property
    def redacted(self) -> bool:
        return bool(self.counts)

    @property
    def total(self) -> int:
        return sum(self.counts.values())


def redact_text(text: str) -> RedactionResult:
    """Sweep ``text`` for secret shapes, replacing each with a marker.

    Returns the redacted text plus per-class match counts. Never raises;
    never logs the matched secret (callers log counts only).
    """
    counts: dict[str, int] = {}
    for cls, sweep in _SWEEPS:
        text, n = sweep(text)
        if n:
            counts[cls] = n
    text = _replace(text, _password_spans(text) + _keyed_spans(text), counts)
    return RedactionResult(text=text, counts=counts)


def log_redactions(context: str, counts: dict[str, int]) -> None:
    """Warn that secrets were redacted — counts only, never the values."""
    if counts:
        logger.warning(
            "memory_content_redacted",
            context=context,
            total=sum(counts.values()),
            **{f"class_{cls}": n for cls, n in counts.items()},
        )
