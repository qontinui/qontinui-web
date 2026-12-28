"""Mask database passwords in text the test suite prints.

The test database's admin URL carries its password, and pytest prints whatever
a test puts in a skip reason, a node id, a local or an assertion message: to
the console (``-ra``, ``--showlocals``) and to the junit XML. Every place that
shows a URL goes through [`redacted_url`], so there is one implementation.

Kept out of ``_alembic_harness`` so ``conftest.py`` can import it without
importing alembic.
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING

if TYPE_CHECKING:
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
# that follows is all that says the tail was a value, so any value is masked.
_CUT_BEFORE_LIBPQ_KEY = re.compile(
    r"(\.\.\.)(?!\.)(?!\w{0,8}=\\?['\"]?\*\*\*)[^\n]{1,240}?"
    r"(?=\s(?:host|hostaddr|port|dbname|user|options|connect_timeout"
    r"|application_name|client_encoding|sslmode)=)"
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


def redact_dsn_passwords(text: str) -> str:
    """``text`` with every URL password and ``password=`` value masked.

    Idempotent. Returns the very same object when there was nothing to mask, so
    a caller can test ``result is text``.

    A password holding an unencoded ``/``, ``?``, ``#`` or whitespace is NOT
    masked here: in free text nothing marks where such a URL ends. ``conftest.py``
    refuses a test DSN with one. A scheme-less ``user:pw@host/db`` is not matched
    either. [`redacted_url`] masks both.

    Nor is the end of a password when pytest cut away everything before it and
    nothing after it says what it was: the LAST quoted value of a dict or call,
    ``{'host': 'h...cret'}``, or the last setting of a keyword DSN (or one that
    a setting missing from ``_CUT_BEFORE_LIBPQ_KEY`` follows). Nor is a quoted
    password when the cut falls just before its opening quote, or the end of a URL
    query's ``password=`` value when another parameter follows it.

    Masking errs toward too much: compact text such as
    ``http://localhost:3000","mail":"a@b.c"`` reads as a URL with a password,
    because a real password may hold a quote or a comma.
    """
    result = _URL_PASSWORD.sub(rf"\1{_MASK}\2", text)
    result = _CUT_AFTER_PASSWORD_START.sub(rf"\1{_MASK}\2", result)
    result = _CUT_BEFORE_PASSWORD_END.sub(rf"\1{_MASK}\2", result)
    result = _CUT_QUOTED_VALUE.sub(rf"\1{_MASK}\2", result)
    result = _QUOTED_KEY.sub(rf"\1{_MASK}\3", result)
    result = _BARE_KEY.sub(rf"\1{_MASK}", result)
    result = _CUT_IN_KEY.sub(rf"\1{_MASK}", result)
    result = _CUT_BEFORE_LIBPQ_KEY.sub(rf"\1{_MASK}", result)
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


def redact_report(report: pytest.TestReport | pytest.CollectReport) -> None:
    """Mask database passwords in everything pytest will print from ``report``.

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
    if hasattr(report, "wasxfail"):
        report.wasxfail = redact_dsn_passwords(report.wasxfail)
