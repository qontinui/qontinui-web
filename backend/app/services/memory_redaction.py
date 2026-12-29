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
* ``provider_token`` — a bare token whose prefix names its provider, such as
                       ``ghp_``, ``sk-ant-`` or ``xoxb-``.
* ``url_userinfo``   — the password of ``scheme://user:<password>@host``, or
                       a user that is itself a token. Only that part is
                       replaced, so the rest of the URL stays readable.
* ``password_param`` — a ``password`` / ``passwd`` / ``pwd`` value, at any
                       length, in a URL query or in a connection string:
                       after a ``;``, first with ``;name=`` after it, or
                       beside another key of a ``host=… user=…`` string.
* ``bearer_token``   — the token after ``Bearer`` or ``Basic``.
* ``keyed_secret``   — ``api_key/secret/token/password[:=] <value>``
                       assignments (case-insensitive), including long
                       hex/base64 values following such keys. Also a quoted
                       key (``"password": "…"``), a name with a prefix
                       (``DB_TOKEN=…``), a lone ``Pwd=…`` and a URL query
                       parameter with such a name.

The first three are swept in that order, each over the text the last one
left. The others then all search the text those sweeps produced, and
everything any of them matched is replaced. None of these runs on
another's output, because a password replaced first can take with it the key
that marks the text after it as secret.

Where matches overlap, each one that hides more text adds its marker. So
``?password=<password>&x=1`` becomes two markers: ``x=1`` could be the end of
the password.

Not covered, because the shape is mostly ordinary text: ``user:<password>@host``
with no scheme, a lone ``Pwd=`` value under 8 characters, a URL password
holding a space, and a bare value with no digit after a prefixed lower-case
name (``auth_token = get_token``). A quoted value that holds a space is hidden
whole after a quoted key and in a connection string. After any other key only
the part before the space is, and only when that part is long enough.

Kept because it names or describes a secret: a word such as ``required``, a
label under a quoted key (``"password": "Enter your password"``), a path under
``pwd``, and a name with a provider's prefix but no random-looking part. Under
a quoted ``token``, ``secret`` or ``api_key`` and after a lone ``Pwd=``, only a
value that looks random is hidden (:func:`_is_random`). So a password made of
words or of parts under six characters is kept there. So is one with a slash
under ``pwd``, where it reads as a path. A quoted ``password`` hides all three.

Where a value ends. A password can hold any character, so a value runs to the
next whitespace, except that it stops where the quoted string around it is
closed and a JSON-like structure goes on (:class:`_StringCloser`). Text hidden
here is never stored, so running on through compact JSON would lose it for
good. In a doubtful case the value runs on. The known way to show the end of
a password is one pasted unescaped that holds a raw quote and then reads like
JSON, such as ``<part>","<rest>``, with a quote open before the key: nothing
in the text tells the two apart. A closed quote can also look open, as the
last one in ``"src/app/", password=``.

A marker counts once and keeps its first class, so ``secret = <jwt>`` is one
``jwt`` (:func:`_is_settled`). Fewer than eight characters after a marker are
kept, also when an author typed that marker. Redacting stored text again
normally changes nothing. It can still hide a little more, mostly where two markers touch.

Every sweep runs in linear time. A record may hold 32 KiB and a request 100
records, so a pattern that rescans the text from each candidate start lets
one request hold a worker for a long time. A whole batch still takes a second
or two, and ten or more when its text is made of repeated keys, so async
callers use :func:`redact_texts_off_loop`.
"""

from __future__ import annotations

import asyncio
import re
from collections.abc import Callable, Iterator, Sequence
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

# --- Where a value ends ----------------------------------------------------

_WHITESPACE = re.compile(r"\s|\Z")
_LINE_END = re.compile(r"[\r\n]|\Z")
_ANY_QUOTE = re.compile(r"[\"'`]")

# A quote, with the backslashes that escape it, then the rest of a JSON-like
# structure: `,` or `:` and the start of another value, or closing brackets.
# An opening bracket counts only with a JSON-like start of its content. The
# runs are possessive: one that can be split two ways is quadratic.
_SCALAR = r"(?:-?\d[\d.eE+-]*|true|false|null|None|True|False)"
_NEXT_VALUE = (
    r"(?=\s|\Z|\\*[\"'`]|\{\s*+(?:\\*[\"'`}]|\Z)"
    r"|\[[\[\s]*+(?:\\*[\"'`{\]]|" + _SCALAR + r"|\Z)"
    r"|" + _SCALAR + r"(?:[,}\]\s]|\Z))"
)
_STRUCTURAL_CLOSER = re.compile(
    r"(?<!\\)\\*[\"'`]"
    r"(?=[,:]" + _NEXT_VALUE + r"|[}\])]++"
    r"(?:\s|\Z|,(?:" + _NEXT_VALUE + r")|\\*[\"'`](?:[,}\]\s]|\Z)))"
)
_MAX_QUOTE_ESCAPES = 3
# What may open a string: not the apostrophe of a word like `don't`.
_OPENING = re.compile(r"[\"`\n]|(?<![A-Za-z])'|'(?![A-Za-z])")
# The end of a quoted word, as in `said "hi" then`: no string is open there.
_CLOSES_A_WORD = re.compile(r"[\w.!?]\\*[\"'`][\s),:;]")


class _RunEnd:
    """The next match of ``pattern`` at or after a position.

    Positions must not decrease between calls: one search then serves every
    position in the run, which is what keeps repeated keys linear.
    """

    def __init__(self, text: str, pattern: re.Pattern[str]) -> None:
        self._text = text
        self._pattern = pattern
        self._end = -1

    def __call__(self, pos: int) -> int:
        if pos > self._end:
            match = self._pattern.search(self._text, pos)
            self._end = len(self._text) if match is None else match.start()
        return self._end


class _StringCloser:
    """Where the quoted string around a key or URL is closed by JSON.

    ``closer(start, value, end)`` finds the quote that opened the string
    holding ``start``, and returns the first structural copy of it in
    ``value..end``, or ``end`` when there is none. ``start`` must not decrease
    between calls.
    """

    def __init__(self, text: str) -> None:
        self._text = text
        self._seen = 0
        self._opener = ""
        self._found: dict[str, int] = {}

    def __call__(self, start: int, value: int, end: int) -> int:
        opener = self._opener_before(start)
        if not opener:
            return end
        closer = self._found.get(opener, -1)
        if closer < value:
            closer = end
            for m in _STRUCTURAL_CLOSER.finditer(self._text, value, end):
                if m.group() == opener:
                    closer = m.start()
                    break
            self._found[opener] = closer
        return min(closer, end)

    def _opener_before(self, start: int) -> str:
        """The last quote before ``start`` on its line, with its backslashes."""
        text = self._text
        quote = -1
        # One character past `start`, so that the pattern sees what follows.
        for match in _OPENING.finditer(text, self._seen, start + 1):
            if match.start() < start:
                quote = match.start()
        if quote >= self._seen:
            first = quote
            while (
                first > 0
                and text[first - 1] == "\\"
                and quote - first <= _MAX_QUOTE_ESCAPES
            ):
                first -= 1
            escapes = quote - first
            known = (
                text[quote] != "\n"
                and escapes <= _MAX_QUOTE_ESCAPES
                and not _CLOSES_A_WORD.match(text, max(first - 1, 0))
            )
            self._opener = text[first : quote + 1] if known else ""
        self._seen = max(self._seen, start)
        return self._opener


# --- Passwords in URLs -----------------------------------------------------

# The length cap keeps this linear: without it, every letter in a long
# `a.a.a.` run starts a scan to the run's end. JSON may write `/` as `\/`.
_URL_SCHEME = re.compile(r"[A-Za-z][A-Za-z0-9+.\-]{0,31}:(?:\\?/){2}")
# An earlier sweep's marker can be the user; its own `:` does not end it.
# A `"` ends the user, or it would run on through HTML and JSON. Two quoted
# forms are allowed: `"$U":` and the string join `"+u+":`.
_URL_USER = re.compile(
    r"(?:"
    r"\\*[\"'][^\s:/?#\"']{1,64}\\*[\"']"
    r"|\\*[\"']\+[\w.$()\[\]]{1,64}\+\\*[\"']"
    r'|(?:\[REDACTED:\w+\]|[^\s:/?#"])*+'
    r"):"
)
# In `http` a `/` ends the host, so only a database URL may hold one here.
_DATABASE_SCHEME = re.compile(
    r"[\w+.-]*(?:postgres(?:ql)?|mysql|mariadb|mssql|mongodb|rediss?|amqps?)"
    r"(?:\+[\w.]+)?:.{2,4}",
    re.IGNORECASE,
)
_URL_USER_WITH_SLASH = re.compile(r"[^\s:?#@\"'<>]{1,64}:")
# What may follow `scheme://host:` when no `@` stands before the closing quote.
_PORT = re.compile(
    r"(?:\d{1,5}|\$\{[^}\s]{1,64}\}|\$\w{1,64}|\{\{?[\w.]{1,64}\}?\}"
    r"|<[\w-]{1,64}>|%[sd])?(?:\\*/|[?#]|\Z)"
)
_IPV6_HOST = re.compile(r"\[[0-9A-Fa-f:.%]{2,64}\](?::\d{1,5})?(?:\\*/|[?#]|\Z)")
_HOST_WINDOW = 200

# --- Passwords in queries and connection strings ---------------------------

# `&` ends a URL query value and `;` a connection-string value. Neither ends
# the other's, so a password holding the other separator is hidden whole.
_QUERY_PASSWORD = re.compile(r"[?&](?:password|passwd|pwd)=(?=[^&\s])", re.IGNORECASE)
_QUERY_VALUE_END = re.compile(r"[&\s]|\Z")

_CONN_PASSWORD = re.compile(r";\s*(?:password|passwd|pwd)\s*=\s*", re.IGNORECASE)
# First in the string there is no `;` before the key, so the next `;name=`
# is what tells a connection string from prose. Code that reads the same way,
# `pwd = f(); x = 1`, is redacted too.
_CONN_PASSWORD_FIRST = re.compile(
    r"(?<![\w.-])(?:password|passwd|pwd)\s*=\s*", re.IGNORECASE
)
_CONN_NEXT_NAME = re.compile(r"[ \t]*;\s*[A-Za-z][\w ]{0,40}=")
_CONN_VALUE_END = re.compile(r"[;\s]|\Z")
# The rest of an unquoted value holding spaces, when a `;name=` ends it.
_CONN_SPACED_REST = re.compile(r"[ \t]++[^;=\r\n]{1,128}+(?=;\s*[A-Za-z][\w ]{0,40}=)")
_CONN_OPENER = re.compile(r"\\*[\"']|\{")
# A template variable. Its `}}` is not the doubled `}` of a braced value.
_CONN_TEMPLATE = re.compile(r"\{\{[\w. -]{1,64}\}\}(?=[;\s\"'`\\]|\Z)")

# --- Keyed values ----------------------------------------------------------

# `api_key: <value>` / `secret = <value>` / `password=<value>` — the value
# is any non-whitespace run of at least `_KEYED_MIN_VALUE` characters, which
# also covers hex/base64 strings following such keys.
_KEYED_MIN_VALUE = 8
_KEYED = re.compile(
    r"\b(?:api[_-]?key|secret|token|password)\b\s*[:=]\s*", re.IGNORECASE
)

# --- Values named or shaped as secrets --------------------------------------

_SECRET_NAME = (
    r"(?:password|passwd|pwd|passphrase|secret|token|api[_-]?key"
    r"|secret[_-]?key|access[_-]?key|private[_-]?key)"
)
_PASSWORD_NAME = re.compile(r"(?:password|passwd|pwd|passphrase)\Z", re.IGNORECASE)
# Values that stand in for a secret. Only the rules in this section skip them.
_PLACEHOLDER = re.compile(
    r"\s*(?:<[^<>]*>|\$\{[^}]*\}|\$\([^)]*\)|\$[A-Z_][A-Z0-9_]*"
    r"|\{\{?[\w. ]*\}?\}|%\w|[*.x\u2026-]+"
    r"|(?:string|str|text)(?:\s*\|\s*(?:null|none|undefined))?"
    r"|bool(?:ean)?|int(?:eger)?|number|varchar\(\d{1,5}\)|identifier"
    r"|password|passwd|secret|token|null|none|true|false|n/a"
    r"|changeme|required|optional|redacted|authentication"
    r"|(?:(?:Bearer|Basic)[ \t]+)?(?:\[REDACTED:\w+\])+)\s*[,;)\]}\"'`]*",
    re.IGNORECASE,
)
# Text about a password, as in a form label or a validation rule.
_DESCRIPTION = re.compile(
    r"\b(?:(?:your|the|a|new|confirm|forgot|enter)[ ]password\b|must[ ]be\b"
    r"|at[ ]least\b|characters\b|required(?=[ |,.]|\Z))",
    re.IGNORECASE,
)
# `pwd` also names the working directory.
_PWD_NAME = re.compile(r"pwd\Z", re.IGNORECASE)
_PLAIN_PATH = re.compile(r"(?:~|[A-Za-z]:)?(?:[\\/][\w. -]*+)++")
# Any path, also a relative one. Only for `pwd`: a password can look like it.
_ANY_PATH = re.compile(r"[\w.$~:@()\[\] -]*[\\/][\w.$~:@()\[\] \\/-]*")
_PATH_OR_VARIABLE = re.compile(r"[`*\"']{0,4}(?:[$/~<(\\]|[A-Za-z]:[\\/])")
# A part of a value with a digit, long enough to be from a random token. The
# parts of names (`v2`, `2026`, `OPENAI_API_KEY`) are shorter or have none.
_RANDOM_PART = re.compile(r"(?<![A-Za-z0-9])(?=[A-Za-z]*\d)[A-Za-z0-9]{6,}")
_SYMBOL = re.compile(r"[!@#$%^&*+=?]")
_LETTER = re.compile(r"[A-Za-z]")
_DIGIT = re.compile(r"\d")

# `"password": "<value>"`, also inside a JSON string, where the quotes are
# escaped. The cap on backslashes bounds how many openers can stay unclosed.
_QUOTED_KEY = re.compile(
    r"[\"'](?P<name>[\w.-]{0,40}?" + _SECRET_NAME + r")\\{0,7}[\"']"
    r"\s*[:=]\s*(?P<opener>\\{0,7}[\"'])",
    re.IGNORECASE,
)
# `DB_TOKEN=<value>`: the upper-case name is evidence enough.
_ENV_NAME = re.compile(
    r"(?<![A-Za-z0-9])[A-Z0-9]*_(?:PASSWORD|PASSWD|PWD|PASSPHRASE|SECRET|TOKEN"
    r"|API_?KEY|SECRET_KEY|ACCESS_KEY|PRIVATE_KEY)="
    r"(?P<opener>[\"']?)(?P<value>[^\s\"'`;|&)<>]{8,})"
)
# `auth_token = <value>`: code reads the same way, so a bare value needs a
# digit, and neither may be a call or an index.
_PREFIXED_NAME = re.compile(
    r"(?<=[A-Za-z0-9][_-])(?P<name>" + _SECRET_NAME + r")\b\s*[:=]\s*"
    r"(?P<opener>[\"']?)(?P<value>[^\s\"'`;|&(){}<>\[\]$,]{8,}+)",
    re.IGNORECASE,
)
_LONE_PASSWORD = re.compile(
    r"(?<![\w.$;-])(?P<name>pwd|passwd|passphrase)\s*[:=]\s*"
    r"(?P<opener>[\"']?)(?P<value>\S)",
    re.IGNORECASE,
)
# A libpq string separates its keys with spaces: `host=db password=<value>`.
_DSN_KEY = (
    r"(?:host|hostaddr|port|user|dbname|sslmode|connect_timeout"
    r"|application_name|options)"
)
_DSN_PASSWORD = re.compile(
    r"(?<![\w.-])(?:" + _DSN_KEY + r"=[^\s=]{1,128}[ \t]+"
    r"(?P<name>password|passwd|pwd)=(?P<after>[^\s\"'`]+)"
    r"|(?P<first_name>password|passwd|pwd)=(?P<before>[^\s\"'`=]{1,128})[ \t]+"
    + _DSN_KEY
    + r"=)",
    re.IGNORECASE,
)
_QUERY_SECRET = re.compile(
    r"[?&](?:[\w.-]{0,40}[_.-])?"
    r"(?:token|secret|signature|api[_-]?key|sig|passphrase|credential)="
    r"(?P<value>[^&\s\"'`<>)\]]{8,})",
    re.IGNORECASE,
)
# `key` alone is an ordinary word, so it needs a longer value with a digit.
_QUERY_KEY = re.compile(
    r"[?&]key=(?P<value>[A-Za-z0-9_-]{20,})(?![A-Za-z0-9_-])", re.IGNORECASE
)
_URL_TOKEN = re.compile(
    _URL_SCHEME.pattern + r"(?P<value>[A-Za-z0-9_~+=-]{20,256}+):?@"
)
_BEARER = re.compile(
    r"\bBearer[ \t]+(?P<value>[A-Za-z0-9._~+/=-]{20,})"
    r"|\bBasic[ \t]+(?P<base64>[A-Za-z0-9+/]{20,}+={0,2}+(?![\w-]))",
    re.IGNORECASE,
)
_PROVIDER_TOKEN = re.compile(
    r"(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9]{30,}"
    r"|github_pat_[A-Za-z0-9_]{30,}|glpat-[A-Za-z0-9_-]{20,}"
    r"|xox[abeoprs]-[A-Za-z0-9-]{20,}|sk-(?:ant|proj|svcacct)-[A-Za-z0-9_-]{20,}"
    r"|sk_live_[A-Za-z0-9]{20,}|AIza[A-Za-z0-9_-]{35}|npm_[A-Za-z0-9]{36}"
    r"|pypi-AgE[A-Za-z0-9_-]{37,}|ASIA[0-9A-Z]{16}(?![0-9A-Za-z]))"
)

# A name such as `sk-proj-key-rotation-2026-12` reads like a token with a `-`
# in it. A random token has an upper-case letter or a long mixed part.
_UPPER = re.compile(r"[A-Z]")
_TOKEN_PART = re.compile(r"[A-Za-z0-9]{10,}")

# --- Markers already in the text -------------------------------------------

_MARKERS = re.compile(r"(?:\[REDACTED:\w+\])+")
_MARKER_LEAD = re.compile(r"\\*[\"']?")
_MARKER_TRAIL = re.compile(r"[\\\"'`,;.)}\]]*")
# The classes written last. The pass that wrote one also saw what follows it.
_ENDS_WITH_FINAL_MARKER = re.compile(
    r"\[REDACTED:(?:url_userinfo|password_param|bearer_token|keyed_secret)\]\Z"
)


@dataclass(frozen=True)
class _Span:
    """Text to replace with ``cls``'s marker."""

    start: int
    end: int
    cls: str


_Values = Iterator[tuple[int, int]]


def _private_keys(text: str) -> _Values:
    # Not one `BEGIN.*?END` regex: with no END line, that rescans the rest
    # of the text from every BEGIN line.
    pos = 0
    while (begin := _PEM_BEGIN.search(text, pos)) is not None:
        end = _PEM_END.search(text, begin.end())
        if end is None:
            break
        yield begin.start(), end.end()
        pos = end.end()


def _aws_keys(text: str) -> _Values:
    for match in _AWS_KEY.finditer(text):
        yield match.span()


def _jwts(text: str) -> _Values:
    # Equivalent to `\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_.-]*`, which
    # rescans a long `eyJ-eyJ-` run from every `eyJ` in it. All the starts in
    # one run share its end, so when the first is too short they all are.
    scan = 0
    while (start := _JWT_START.search(text, scan)) is not None:
        header = _JWT_HEADER.match(text, start.end())
        assert header is not None  # the pattern also matches the empty string
        scan = header.end()
        if len(header.group()) < _JWT_MIN_HEADER or not text.startswith(".", scan):
            continue
        rest = _JWT_REST.match(text, scan)
        assert rest is not None
        scan = rest.end()
        yield start.start(), scan


# Each function below yields the (start, end) of values to hide.


def _url_passwords(text: str) -> _Values:
    run_end = _RunEnd(text, _WHITESPACE)
    closer = _StringCloser(text)
    # The last `@` of the run that ends at `at_run`.
    last_at = at_run = -1
    pos = 0
    while (scheme := _URL_SCHEME.search(text, pos)) is not None:
        host = scheme.end()
        end = run_end(host)
        if end != at_run:
            last_at, at_run = text.rfind("@", host, end), end
        limit = closer(scheme.start(), host, end)
        user = _URL_USER.match(text, host, limit)
        if user is None and _DATABASE_SCHEME.fullmatch(text, scheme.start(), host):
            user = _URL_USER_WITH_SLASH.match(text, host, limit)
        if user is None:
            pos = host
            continue
        start = user.end()
        # The LAST `@`, because a password can hold an unencoded one. So a
        # later `@` in the path or query hides the text before it too, even
        # when `host:port` only looked like `user:password`.
        at = text.rfind("@", start, limit)
        if limit < end:
            if at >= 0:
                # A host holds no quote, so this `@` was inside the password.
                inside_password = _ANY_QUOTE.search(text, at, limit) is not None
            else:
                inside_password = not _is_port_or_ipv6(text, host, start, limit)
            if inside_password:
                at = last_at
        if at > start:
            yield start, at
        pos = max(limit, host, at)


def _is_port_or_ipv6(text: str, host: int, start: int, limit: int) -> bool:
    port = text[start : min(limit, start + _HOST_WINDOW)]
    if _PORT.match(port):
        return True
    # What an earlier pass left of a password and its `@`.
    if _MARKERS.fullmatch(text, start, limit):
        return True
    return _IPV6_HOST.match(text[host : min(limit, host + _HOST_WINDOW)]) is not None


def _value_limit(
    text: str, closer: _StringCloser, key: int, value: int, end: int
) -> int:
    """Where a value of a keyed or query rule ends: its string's closer, unless
    that would leave a quote or a very short value before it."""
    limit = closer(key, value, end)
    if limit - value < _KEYED_MIN_VALUE or _ANY_QUOTE.search(text, value, limit):
        return end
    return limit


def _query_passwords(text: str) -> _Values:
    value_end = _RunEnd(text, _QUERY_VALUE_END)
    closer = _StringCloser(text)
    pos = 0
    while (key := _QUERY_PASSWORD.search(text, pos)) is not None:
        start = key.end()
        pos = _value_limit(text, closer, key.start(), start, value_end(start))
        yield start, pos


class _QuotedValue:
    """Finds the end of a quoted or braced connection-string value.

    Such a value can hold `;` and spaces, and doubles its own closing
    character to hold that. It never crosses a line end. A failed search is
    remembered up to that line end, so repeated openers stay linear.
    """

    # How to read a quote after an odd number of backslashes. JSON strings
    # escape with a backslash, so it is content there; .NET ones do not. The
    # second reading is tried when the first finds no closer.
    _READINGS = ("escaped", "literal")

    def __init__(self, text: str) -> None:
        self._text = text
        self._line_end = _RunEnd(text, _LINE_END)
        self._failed: dict[tuple[str, str], int] = {}

    def end(self, pos: int) -> int | None:
        """The position after the closer, or ``None`` if ``pos`` opens none."""
        template = _CONN_TEMPLATE.match(self._text, pos)
        if template is not None:
            return template.end()
        opener = _CONN_OPENER.match(self._text, pos)
        if opener is None:
            return None
        start, value = opener.start(), opener.end()
        closer = "}" if opener.group() == "{" else opener.group()
        line_end = self._line_end(value)
        for reading in self._READINGS if closer in "\"'" else ("literal",):
            if self._failed.get((closer, reading), -1) > start:
                continue
            end = self._scan(closer, reading, value, line_end)
            if end is not None:
                return end
            self._failed[closer, reading] = line_end
        if self._failed.get((closer, "last"), -1) <= start:
            # Every closer on the line is doubled: one is the end of the value
            # and of the string around it, as in `"…Pwd="<value>""`.
            pair = re.compile(re.escape(closer * 2) + r"(?=[;\s]|\Z)")
            both = pair.search(self._text, value, line_end)
            if both is not None:
                return both.end()
            last = self._text.rfind(closer, value, line_end)
            if last >= 0:
                return last + len(closer)
            self._failed[closer, "last"] = line_end
        if len(closer) > 1 and self._failed.get((closer, "bare"), -1) <= start:
            # An escaped opener whose only closer is a bare quote.
            bare = self._text.find(closer[-1], value, line_end)
            if bare >= 0:
                return bare + 1
            self._failed[closer, "bare"] = line_end
        return None

    def _scan(self, closer: str, reading: str, value: int, line_end: int) -> int | None:
        text = self._text
        pos = value
        while (at := text.find(closer, pos, line_end)) >= 0:
            after = at + len(closer)
            if text.startswith(closer, after):
                pos = after + len(closer)
            elif reading == "escaped" and self._is_escaped(at, value):
                pos = after
            else:
                return after
        return None

    def _is_escaped(self, at: int, value: int) -> bool:
        first = at
        while first > value and self._text[first - 1] == "\\":
            first -= 1
        return (at - first) % 2 == 1


def _connection_passwords(text: str) -> _Values:
    yield from _connection_values(text, _CONN_PASSWORD, needs_next_name=False)
    yield from _connection_values(text, _CONN_PASSWORD_FIRST, needs_next_name=True)


def _connection_values(
    text: str, key_pattern: re.Pattern[str], *, needs_next_name: bool
) -> _Values:
    quoted = _QuotedValue(text)
    plain_end = _RunEnd(text, _CONN_VALUE_END)
    closer = _StringCloser(text)
    pos = 0
    while (key := key_pattern.search(text, pos)) is not None:
        start = key.end()
        quoted_end = quoted.end(start)
        plain = start if quoted_end is None else quoted_end
        end = plain_end(plain)
        limit = closer(key.start(), plain, end)
        if start < limit < end and not _ANY_QUOTE.search(text, plain, limit):
            end = limit
        elif quoted_end is None and not (
            "pwd" in key.group().lower() and _PLAIN_PATH.fullmatch(text, start, end)
        ):
            spaced = _CONN_SPACED_REST.match(text, end)
            if spaced is not None:
                end = spaced.end()
        pos = max(end, start)
        if end == start or (needs_next_name and not _CONN_NEXT_NAME.match(text, end)):
            continue
        yield start, end


def _keyed_values(text: str) -> _Values:
    run_end = _RunEnd(text, _WHITESPACE)
    closer = _StringCloser(text)
    pos = 0
    while (key := _KEYED.search(text, pos)) is not None:
        start = pos = key.end()
        end = run_end(start)
        if end - start < _KEYED_MIN_VALUE:
            continue
        pos = _value_limit(text, closer, key.start(), start, end)
        yield start, pos


def _is_mixed(value: str) -> bool:
    """Whether ``value`` holds a letter and a digit, as a random token does."""
    return bool(_LETTER.search(value) and _DIGIT.search(value))


def _provider_tokens(text: str) -> _Values:
    for match in _PROVIDER_TOKEN.finditer(text):
        token = match.group()
        if _UPPER.search(token) or any(map(_is_mixed, _TOKEN_PART.findall(token))):
            yield match.span()


def _is_random(value: str) -> bool:
    """Whether ``value`` can be a random token: names, words, code and most
    paths are not."""
    return bool(
        _RANDOM_PART.search(value)
        or (" " not in value and _SYMBOL.search(value) and _is_mixed(value))
    )


def _is_description(value: str) -> bool:
    """Whether ``value`` talks about a password and holds nothing like one."""
    return bool(_DESCRIPTION.search(value) and not _RANDOM_PART.search(value))


def _is_working_directory(name: str, value: str) -> bool:
    return bool(_PWD_NAME.search(name) and _ANY_PATH.fullmatch(value.strip("`*'\",;")))


def _string_end(text: str, value: int, opener: str, line_end: int) -> int:
    """Where the string opened by ``opener`` just before ``value`` closes, or
    -1. The number of backslashes tells its own quote from an inner one."""
    escapes = len(opener) - 1
    quote = value - 1
    while (quote := text.find(opener[-1], quote + 1, line_end)) >= 0:
        first = quote
        while first > value and text[first - 1] == "\\":
            first -= 1
        extra = quote - first - escapes
        if extra >= 0 and extra % (2 * (escapes + 1)) == 0:
            return quote - escapes
    return -1


def _quoted_key_values(text: str) -> _Values:
    line_end = _RunEnd(text, _LINE_END)
    for key in _QUOTED_KEY.finditer(text):
        start = key.end()
        end = _string_end(text, start, key["opener"], line_end(start))
        if end < 0:
            space = _WHITESPACE.search(text, start)
            assert space is not None  # the pattern also matches the end
            end = space.start()
        value = text[start:end]
        if _PASSWORD_NAME.search(key["name"]):
            if _is_description(value) or _is_working_directory(key["name"], value):
                continue
            shortest = 1
        elif not _is_random(value):
            continue
        else:
            shortest = _KEYED_MIN_VALUE
        if end - start >= shortest and not _PLACEHOLDER.fullmatch(text, start, end):
            yield start, end


def _prefixed_values(text: str) -> _Values:
    yield from _assigned_values(text, _ENV_NAME, _is_env_value)
    yield from _assigned_values(text, _PREFIXED_NAME, _is_prefixed_value)


def _is_env_value(match: re.Match[str]) -> bool:
    return _PATH_OR_VARIABLE.match(match["value"]) is None


def _is_prefixed_value(match: re.Match[str]) -> bool:
    # Checked here, not by a lookahead: every key inside one long value would
    # scan to that value's end again.
    if match.string.startswith(("(", "["), match.end()):
        return False
    if not match["opener"]:
        return _is_mixed(match["value"])
    return bool(_PASSWORD_NAME.search(match["name"])) or _is_random(match["value"])


def _assigned_values(
    text: str, pattern: re.Pattern[str], accepts: Callable[[re.Match[str]], bool]
) -> _Values:
    line_end = _RunEnd(text, _LINE_END)
    run_end = _RunEnd(text, _WHITESPACE)
    closer = _StringCloser(text)
    pos = 0
    while (match := pattern.search(text, pos)) is not None:
        start, pos = match.span("value")
        if not accepts(match) or _PLACEHOLDER.fullmatch(match["value"]):
            continue
        end = -1
        if match["opener"]:
            end = _string_end(text, start, match["opener"], line_end(start))
        if end < 0:
            end = _value_limit(text, closer, match.start(), start, run_end(start))
        yield start, end
        pos = max(pos, end)


def _lone_passwords(text: str) -> _Values:
    if not _LONE_PASSWORD.search(text):
        return
    # A password in a connection string is not alone: that rule keeps the rest
    # of the string, and this one would run on through it.
    connected = {start for start, _ in _connection_passwords(text)}
    run_end = _RunEnd(text, _WHITESPACE)
    closer = _StringCloser(text)
    pos = 0
    while (match := _LONE_PASSWORD.search(text, pos)) is not None:
        start = pos = match.start("value")
        end = run_end(start)
        if (
            match.start("opener") in connected
            or _PATH_OR_VARIABLE.match(text, start)
            or closer(match.start(), start, end) - start < _KEYED_MIN_VALUE
        ):
            continue
        pos = _value_limit(text, closer, match.start(), start, end)
        # Going on from `pos` skips no secret: a key later in a value that is
        # not random has no random value either, and a path holds no key.
        value = text[start:pos]
        if _is_random(value) and not _is_working_directory(match["name"], value):
            yield start, pos


def _dsn_passwords(text: str) -> _Values:
    for match in _DSN_PASSWORD.finditer(text):
        group = "before" if match["after"] is None else "after"
        name = match["name"] or match["first_name"]
        if not (
            _PLACEHOLDER.fullmatch(match[group])
            or _is_working_directory(name, match[group])
        ):
            yield match.span(group)


def _query_secrets(text: str) -> _Values:
    for match in _QUERY_SECRET.finditer(text):
        if not _PLACEHOLDER.fullmatch(match["value"]):
            yield match.span("value")
    for match in _QUERY_KEY.finditer(text):
        if _DIGIT.search(match["value"]):
            yield match.span("value")


def _url_tokens(text: str) -> _Values:
    for match in _URL_TOKEN.finditer(text):
        if _is_mixed(match["value"]):
            yield match.span("value")


def _bearer_tokens(text: str) -> _Values:
    for match in _BEARER.finditer(text):
        group = "value" if match["base64"] is None else "base64"
        if _is_mixed(match[group]):
            yield match.span(group)


# These all search one text, and the union of what they find is replaced.
_VALUE_RULES: tuple[tuple[str, Callable[[str], _Values]], ...] = (
    ("provider_token", _provider_tokens),
    ("url_userinfo", _url_passwords),
    ("url_userinfo", _url_tokens),
    ("password_param", _query_passwords),
    ("password_param", _connection_passwords),
    ("password_param", _dsn_passwords),
    ("bearer_token", _bearer_tokens),
    ("keyed_secret", _query_secrets),
    ("keyed_secret", _quoted_key_values),
    ("keyed_secret", _prefixed_values),
    ("keyed_secret", _lone_passwords),
    ("keyed_secret", _keyed_values),
)


def _is_settled(text: str, start: int, end: int) -> bool:
    """Whether a value starts with a marker that already covers it.

    After a marker of the classes written last, a short rest was seen and kept
    by the pass that wrote it. After an earlier sweep's marker, any more text
    may be the rest of the secret.
    """
    lead = _MARKER_LEAD.match(text, start)
    assert lead is not None  # the pattern also matches the empty string
    markers = _MARKERS.match(text, lead.end())
    if markers is None:
        return False
    if markers.end() >= end or _MARKER_TRAIL.fullmatch(text, markers.end(), end):
        return True
    return (
        end - markers.end() < _KEYED_MIN_VALUE
        and _ENDS_WITH_FINAL_MARKER.search(markers.group()) is not None
    )


# Each stage searches the text the one before it left.
_STAGES: tuple[tuple[tuple[str, Callable[[str], _Values]], ...], ...] = (
    (("private_key", _private_keys),),
    (("aws_key", _aws_keys),),
    (("jwt", _jwts),),
    _VALUE_RULES,
)


def _find(
    text: str, rules: tuple[tuple[str, Callable[[str], _Values]], ...]
) -> list[_Span]:
    """What ``rules`` hide in ``text``, in order and without overlaps: one
    span for each marker to write."""
    found = [
        _Span(start, end, cls)
        for cls, rule in rules
        for start, end in rule(text)
        if not _is_settled(text, start, end)
    ]
    spans: list[_Span] = []
    pos = 0
    # At one start, `keyed_secret` goes last: it adds to the others.
    for s in sorted(found, key=lambda s: (s.start, s.cls == "keyed_secret", -s.end)):
        if s.end > pos:
            spans.append(_Span(max(pos, s.start), s.end, s.cls))
            pos = s.end
    return spans


def _replace(text: str, spans: list[_Span]) -> str:
    parts: list[str] = []
    pos = 0
    for s in spans:
        parts += (text[pos : s.start], _marker(s.cls))
        pos = s.end
    return "".join((*parts, text[pos:]))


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
    for rules in _STAGES:
        spans = _find(text, rules)
        text = _replace(text, spans)
        for span in spans:
            counts[span.cls] = counts.get(span.cls, 0) + 1
    return RedactionResult(text=text, counts=counts)


@dataclass(frozen=True)
class SecretHit:
    """One value :func:`redact_text` would hide, and where it stands."""

    cls: str
    line: int
    # Kept out of the repr, so that a log line or a failed assertion cannot
    # print it.
    value: str = field(repr=False)


def locate_secrets(text: str) -> list[SecretHit]:
    """What :func:`redact_text` would hide: one hit for each marker it writes.

    Lines count from 1 in ``text`` as given. A value one stage hides can also
    be part of a longer one a later stage hides.
    """
    current = text
    # Character i of `current` stands for text[starts[i]:ends[i]]. Each character
    # of a marker stands for the whole value the marker replaced.
    starts = list(range(len(text)))
    ends = list(range(1, len(text) + 1))
    hits: list[SecretHit] = []
    for rules in _STAGES:
        spans = _find(current, rules)
        if not spans:
            continue
        new_starts: list[int] = []
        new_ends: list[int] = []
        pos = counted_to = 0
        line = 1
        for span in spans:
            start, end = starts[span.start], ends[span.end - 1]
            line += text.count("\n", counted_to, start)
            counted_to = start
            hits.append(
                SecretHit(
                    cls=span.cls,
                    line=line,
                    value=text[start:end],
                )
            )
            size = len(_marker(span.cls))
            new_starts += [*starts[pos : span.start], *[start] * size]
            new_ends += [*ends[pos : span.start], *[end] * size]
            pos = span.end
        starts = new_starts + starts[pos:]
        ends = new_ends + ends[pos:]
        current = _replace(current, spans)
    return hits


async def redact_texts_off_loop(texts: Sequence[str]) -> list[RedactionResult]:
    """:func:`redact_text` over ``texts``, in one worker thread.

    For async callers: a full request takes seconds, and the event loop has to
    keep answering meanwhile.
    """
    return await asyncio.to_thread(lambda: [redact_text(t) for t in texts])


def merge_counts(results: Sequence[RedactionResult]) -> dict[str, int]:
    """The per-class counts of ``results``, added up."""
    merged: dict[str, int] = {}
    for result in results:
        for cls, n in result.counts.items():
            merged[cls] = merged.get(cls, 0) + n
    return merged


def log_redactions(context: str, counts: dict[str, int]) -> None:
    """Warn that secrets were redacted — counts only, never the values."""
    if counts:
        logger.warning(
            "memory_content_redacted",
            context=context,
            total=sum(counts.values()),
            **{f"class_{cls}": n for cls, n in counts.items()},
        )
