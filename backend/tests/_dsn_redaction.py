"""Mask database passwords in text the test suite prints.

The test database's admin URL carries its password, and pytest prints whatever
a test puts in a skip reason, a node id, a local or an assertion message: to
the console (``-ra``, ``--showlocals``) and to the junit XML. Every place that
shows a URL goes through [`redacted_url`], so there is one implementation.

Kept out of ``_alembic_harness`` so ``conftest.py`` can import it without
importing alembic.
"""

from __future__ import annotations

import dataclasses
import json
import re
from collections.abc import Iterable
from typing import TYPE_CHECKING, Any
from urllib.parse import quote, unquote, urlsplit

from _pytest._io.saferepr import saferepr

if TYPE_CHECKING:
    import warnings

    import pytest

_MASK = "***"

# Each pattern starts at a fixed literal rather than at the URL's scheme: a
# scheme pattern rescans every long word of captured output from every offset.
#
# The authority ends at `/`, `?`, `#` or whitespace, and the greedy password
# splits it at its LAST `@`, as `urllib.parse.urlsplit` does, so an unencoded
# `@` in the password is masked rather than printed as part of the host.
_URL_PASSWORD = re.compile(r"(://[^\s/?#:]*:)[^\s/?#]+(@)")

# pytest shortens a long repr to `head...tail`. A cut inside a URL leaves half
# a password with no `@` after it, or half with no `://` before it. The tail it
# keeps is under 240 characters; the bound also keeps the second scan linear. A
# cut inside the `://` leaves one or two of its slashes before the user name.
_CUT_AFTER_PASSWORD_START = re.compile(r"(://[^\s/?#:]*:)[^\s/?#@]*?(\.\.\.)")
_CUT_BEFORE_PASSWORD_END = re.compile(
    r"(\.\.\.(?!\.)(?:/{1,2}[^\s/?#:]*:)?)[^\s/?#]{1,240}(@)"
)
# The same cut from inside the word "password" of a keyword DSN or a URL query to
# somewhere in its value, which leaves only the start of the key. It runs last,
# and leaves alone a `d='***'` that `_QUOTED_KEY` has already masked.
_CUT_IN_KEY = re.compile(
    r"([\s&?](?:password|passwor|passwo|passw|pass|pas|pa|p)\.\.\.)"
    r"(?!\w{0,8}=\\?['\"]\*\*\*)[^\s&'\"]{1,240}",
    re.IGNORECASE,
)
# The same cut from anywhere before a value's end in a keyword DSN. The libpq key
# that follows is all that says the tail was a value, so any value is masked. The
# keys are the parameter keywords in PostgreSQL's libpq documentation.
_CUT_BEFORE_LIBPQ_KEY = re.compile(
    r"(\.\.\.)(?!\.)(?!\w{0,8}=\\?['\"]?\*\*\*)[^\n]{1,240}?"
    r"(?=\s(?:host|hostaddr|port|dbname|user|passfile|require_auth|channel_binding"
    r"|connect_timeout|client_encoding|options|(?:fallback_)?application_name"
    r"|keepalives(?:_idle|_interval|_count)?|tcp_user_timeout|replication"
    r"|gssencmode|krbsrvname|gsslib|gssdelegation"
    r"|sslmode|requiressl|sslnegotiation|sslcompression|sslcert|sslkey"
    r"|sslkeylogfile|sslpassword|sslcertmode|sslrootcert|sslcrl|sslcrldir|sslsni"
    r"|requirepeer|(?:ssl_)?(?:min|max)_protocol_version"
    r"|scram_(?:client|server)_key|service|servicefile|target_session_attrs"
    r"|load_balance_hosts|oauth_(?:issuer|client_id|client_secret|scope))=)"
)
# The same cut inside a URL query's value, which only the next parameter shows.
_CUT_BEFORE_QUERY_KEY = re.compile(
    r"(\.\.\.)(?!\.)[^\s&'\"=]{1,240}={0,2}(?=&\w{1,40}=)"
)
# The same cut inside a quoted value. Only the next key after it says that this
# was a dict or an argument list, so a plain long string is left alone.
_CUT_QUOTED_VALUE = re.compile(
    r"(\.\.\.)(?!\.)[^\s'\"]{1,240}(['\"], (?:['\"]\w{1,40}['\"]:|\w{1,40}=))"
)

# The key itself, whole or as the end of it that a cut left behind.
_KEY = r"(?:password|(?<=\.\.\.)(?:assword|ssword|sword|word|ord|rd|d|))"

# A password under its own name, as a failed connection leaves it in a driver's
# frame: `password='pw'` in a keyword DSN, `password   = 'pw'` from
# `--showlocals`, `'password': 'pw'` in a repr of the connect arguments. A
# backslash before the quote is how a repr of a quoted value reads, and a `b` is a
# bytes value. The value ends
# at its own quote, or at the end of the line when pytest cut that quote off.
_QUOTED_KEY = re.compile(
    rf"({_KEY}(?:\\?['\"])?[ \t]{{0,40}}[=:][ \t]{{0,40}}[bB]?(\\?['\"]))"
    r"(?:(?!\2)(?:\\.|[^\\\n]))+(\2|(?=\n)|$)",
    re.IGNORECASE,
)
# `password=pw` in a URL query or a libpq keyword DSN.
_BARE_KEY = re.compile(rf"({_KEY}=)(?![bB]?\\?['\"])[^\s&'\"]+", re.IGNORECASE)

# A string that is one whole URL, with or without its scheme. Everything from the
# first `:` of the userinfo to the last `@` is the password, whatever it holds.
_WHOLE_URL_PASSWORD = re.compile(
    r"\A((?:[a-z][a-z0-9+.-]*://|(?![a-z][a-z0-9+.-]*://))[^\s/?#:]*:).+@",
    re.IGNORECASE | re.DOTALL,
)


# The shortest password, and the shortest piece of a cut one, masked on sight.
_MIN_KNOWN_PASSWORD = 8
_MIN_KNOWN_PIECE = 4

# Matches the registered password, whole or cut. See `register_known_password`.
_known_password: re.Pattern[str] | None = None
# A password such as "dev_password" can also be a key's name, whole or cut, when
# `_KEY_MARK` follows it: `...v_password=other`. Only word characters and
# hyphens qualify: the patterns above would cut a password at a quote or a space.
_KEY_NAME = re.compile(r"[\w-]*password", re.IGNORECASE)
_KEY_MARK = re.compile(r"\\?['\"]?[ \t]{0,40}[=:]")


def _known_password_pattern(url: str) -> re.Pattern[str] | None:
    """What finds ``url``'s password in any text, or None if it is too ordinary."""
    try:
        parts = urlsplit(url)
        given, user, host = parts.password, parts.username, parts.hostname
    except ValueError:
        # The original error can quote the URL.
        raise ValueError("the test database URL cannot be parsed") from None
    password = unquote(given or "")
    names = [unquote(name or "") for name in (user, host, parts.path.lstrip("/"))]
    if len(password) < _MIN_KNOWN_PASSWORD or password in (*names, "password"):
        return None

    def distinctive(piece: str) -> bool:
        return not (
            "password".endswith(piece) or any(name.startswith(piece) for name in names)
        )

    def any_of(pieces: Iterable[str]) -> str:
        # Longest first, so a cut password is masked as far as it goes.
        ordered = sorted(set(pieces), key=lambda piece: (-len(piece), piece))
        return "|".join(map(re.escape, ordered)) or r"(?!)"

    # As written in the URL, decoded, fully encoded, and escaped by repr or JSON.
    forms = {given or "", password, quote(password, safe="")}
    forms |= {repr(password)[1:-1], json.dumps(password)[1:-1]}
    lengths = [(f, n) for f in forms for n in range(_MIN_KNOWN_PIECE, len(f))]
    starts = any_of(f[:n] for f, n in lengths if distinctive(f[:n]))
    ends = any_of(f[-n:] for f, n in lengths if distinctive(f[-n:]))
    # The number of pieces is fixed by the password, so a scan stays linear.
    return re.compile(rf"{any_of(forms)}|(?:{starts})(?=\.\.\.)|(?<=\.\.\.)(?:{ends})")


def register_known_password(url: str) -> None:
    """Mask the password of ``url`` wherever it appears from now on.

    The patterns above find a password by what surrounds it. A cut can remove all
    of that, so ``conftest.py`` also names the one password that it knows. It is
    masked whole, and as an end of it after ``...`` or a start of it before one.

    An ordinary word must survive, or reports lose text that is not a secret. So a
    password is not registered when it is under eight characters, is the word
    ``password`` or repeats the URL's user, host or database, as in the throwaway
    database's ``postgres:postgres``. A piece is left alone when it is under four
    characters, ends the word ``password``, or starts one of those three names.
    """
    global _known_password
    _known_password = _known_password_pattern(url)


def redact_known_password(text: str) -> str:
    """``text`` with only the registered password masked, not whatever looks like one."""
    if _known_password is None:
        return text
    result = _known_password.sub(_MASK, text)
    return text if result == text else result


def _mask_unless_key(match: re.Match[str]) -> str:
    is_key = _KEY_NAME.fullmatch(match[0]) and _KEY_MARK.match(
        match.string, match.end()
    )
    return match[0] if is_key else _MASK


def redact_dsn_passwords(text: str) -> str:
    """``text`` with every URL password and ``password=`` value masked.

    The registered password is masked wherever it is; see
    [`register_known_password`]. Any other is found by its surroundings.

    Idempotent. Returns the very same object when there was nothing to mask, so
    a caller can test ``result is text``.

    A password holding an unencoded ``/``, ``?``, ``#`` or whitespace is NOT
    found by its surroundings: in free text nothing marks where such a URL ends.
    ``conftest.py`` refuses a test DSN with one. A scheme-less ``user:pw@host/db``
    is not matched either. [`redacted_url`] masks both.

    Nor is the end of an unregistered password when pytest cut away everything
    before it and nothing after it says what it was: the LAST quoted value of a
    dict or call, ``{'host': 'h...cret'}``, the last setting of a keyword DSN, or
    the last parameter of a URL query.

    Masking errs toward too much: compact text such as
    ``http://localhost:3000","mail":"a@b.c"`` reads as a URL with a password,
    because a real password may hold a quote or a comma.
    """
    result = text
    if _known_password is not None:
        # First, because a password may hold characters that end a pattern below.
        result = _known_password.sub(_mask_unless_key, result)
    result = _URL_PASSWORD.sub(rf"\1{_MASK}\2", result)
    result = _CUT_AFTER_PASSWORD_START.sub(rf"\1{_MASK}\2", result)
    result = _CUT_BEFORE_PASSWORD_END.sub(rf"\1{_MASK}\2", result)
    result = _CUT_QUOTED_VALUE.sub(rf"\1{_MASK}\2", result)
    result = _QUOTED_KEY.sub(rf"\1{_MASK}\3", result)
    # Before `_BARE_KEY`, which would replace the `...` that these two start from.
    result = _CUT_BEFORE_LIBPQ_KEY.sub(rf"\1{_MASK}", result)
    result = _CUT_BEFORE_QUERY_KEY.sub(rf"\1{_MASK}", result)
    result = _BARE_KEY.sub(rf"\1{_MASK}", result)
    result = _CUT_IN_KEY.sub(rf"\1{_MASK}", result)
    # Now those that read as a key's name: the patterns have masked its value.
    result = redact_known_password(result)
    return text if result == text else result


def redacted_url(url: object) -> str:
    """A database URL safe to print: host, port, user and database survive.

    Accepts a ``str`` or a SQLAlchemy ``URL``, and also the scheme-less
    ``user:pw@host/db`` tail that ``conftest.py`` builds its URLs from. Never
    raises on a malformed URL, because its callers are about to skip.
    """
    return redact_dsn_passwords(_WHOLE_URL_PASSWORD.sub(rf"\1{_MASK}@", str(url)))


def _redact_strings(value: object, seen: set[int]) -> object:
    """``value`` with every string it reaches masked, objects changed in place."""
    if isinstance(value, str):
        return redact_dsn_passwords(value)
    if isinstance(value, tuple):
        return tuple(_redact_strings(item, seen) for item in value)
    if id(value) in seen:
        return value
    seen.add(id(value))
    if isinstance(value, list):
        value[:] = [_redact_strings(item, seen) for item in value]
    elif type(value).__module__.startswith("_pytest."):
        for name, item in list(vars(value).items()):
            setattr(value, name, _redact_strings(item, seen))
    return value


def _redacted_longrepr(longrepr: object) -> object:
    """A failure's repr with passwords masked, still structured when possible.

    The structure is what gives the short summary and the junit ``message`` their
    one-line reason, so plain text is only the fallback for a repr that still
    shows a password after its own strings are masked.
    """
    rendered = str(longrepr)
    if redact_dsn_passwords(rendered) is rendered:
        return longrepr
    _redact_strings(longrepr, set())
    rendered = str(longrepr)
    redacted = redact_dsn_passwords(rendered)
    return longrepr if redacted is rendered else redacted


def _redacted_subtest_value(value: object) -> object:
    """A subtest's keyword argument, or its masked text if showing it leaks."""
    if isinstance(value, str):
        value = redact_dsn_passwords(value)
    shown = saferepr(value)
    masked = redact_dsn_passwords(shown)
    return value if masked is shown else masked


def _redacted_property_value(value: object) -> object:
    """A ``record_property`` value, or its masked text if junit's ``str()`` leaks."""
    try:
        shown = str(value)
    except Exception:
        return "<property withheld: it could not be shown>"
    masked = redact_dsn_passwords(shown)
    return value if masked is shown else masked


def redact_report(report: pytest.TestReport | pytest.CollectReport) -> None:
    """Mask database passwords in what pytest will print from ``report``.

    ``conftest.py`` runs this on every report before a terminal, junit or xdist
    consumer sees it. It covers what no single test controls: ``--showlocals``
    locals, assertion diffs, captured output and third-party skip reasons.
    """
    longrepr = report.longrepr
    if isinstance(longrepr, tuple):
        # A skip. pytest asserts the `(path, line, reason)` shape, so keep it.
        path, line, reason = longrepr
        report.longrepr = (path, line, redact_dsn_passwords(reason))
    elif longrepr is not None:
        try:
            report.longrepr = _redacted_longrepr(longrepr)
        except Exception:
            # Fail closed: never print a report this could not check.
            report.longrepr = (
                "<failure report withheld: it could not be rendered to check it "
                "for database passwords>"
            )
    report.sections = [
        (name, redact_dsn_passwords(content)) for name, content in report.sections
    ]
    # None when a mark says `reason=None`.
    if isinstance(getattr(report, "wasxfail", None), str):
        report.wasxfail = redact_dsn_passwords(report.wasxfail)  # type: ignore[union-attr]
    if hasattr(report, "user_properties"):
        report.user_properties = [
            (name, _redacted_property_value(value))
            for name, value in report.user_properties
        ]
    context: Any = getattr(report, "context", None)
    if context is not None:
        # A subtest's: a frozen dataclass whose message and arguments are printed.
        report.context = dataclasses.replace(  # type: ignore[union-attr]
            context,
            msg=None if context.msg is None else redact_dsn_passwords(str(context.msg)),
            kwargs={
                name: _redacted_subtest_value(value)
                for name, value in context.kwargs.items()
            },
        )


def redact_warning(warning_message: warnings.WarningMessage) -> None:
    """Mask a recorded warning's text. Its category still says what it was."""
    text = str(warning_message.message)
    masked = redact_dsn_passwords(text)
    if masked is not text:
        warning_message.message = masked


def redact_exception_message(error: BaseException) -> None:
    """Mask the text of an exception that pytest prints outside a report."""
    error.args = tuple(
        redact_dsn_passwords(arg) if isinstance(arg, str) else arg for arg in error.args
    )
    message = getattr(error, "msg", None)  # what `pytest.exit` raises prints this
    if isinstance(message, str):
        error.msg = redact_dsn_passwords(message)  # type: ignore[attr-defined]


def redact_exception_repr(excrepr: object) -> None:
    """Mask pytest's rendering of an exception in place."""
    _redact_strings(excrepr, set())


def redact_item_id(item: pytest.Item) -> None:
    """Mask the registered password in a test's id, which every report repeats.

    Only that password: a test may use a made-up URL as a parameter, and its id
    must stay as written.
    """
    if redact_known_password(item.nodeid) is item.nodeid:
        return
    path, line, name = item.location
    item.name = redact_known_password(item.name)
    item._nodeid = redact_known_password(item.nodeid)
    item.location = (path, line, redact_known_password(name))  # type: ignore[misc]
