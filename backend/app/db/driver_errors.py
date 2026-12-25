"""What a database driver's error says, with no bound value in it.

A driver quotes the values it was given: a unique violation's DETAIL names the
key's value, a value asyncpg cannot encode is in its error and in its codec's,
and PostgreSQL quotes a text it cannot cast. Those texts are logged
(``request_failed``, uvicorn's own traceback) and reach Sentry, and a statement
can bind a credential (a pair code, a push token).

:func:`install_driver_error_scrub` replaces the text on an engine's errors.
Code that has to tell one failure from another reads :func:`sqlstate` and
:func:`violated_constraint`, never the text.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import suppress

from sqlalchemy import event
from sqlalchemy.engine import Engine, ExceptionContext
from sqlalchemy.ext.asyncio import AsyncEngine

UNIQUE_VIOLATION = "23505"
#: A foreign key's two refusals: 23503, and 23001 for ``ON DELETE RESTRICT`` on
#: PostgreSQL 18 and later.
FOREIGN_KEY_VIOLATIONS = ("23503", "23001")

#: SQLSTATEs, by prefix, whose primary message names no value and is the
#: diagnosis: connection, transaction rollback (deadlock, serialization),
#: insufficient resources, operator intervention (a timeout, a shutdown), a
#: column, table or function that does not exist, which is all a schema behind
#: its code has to show, and a permission denied. A missing function or table does
#: name a value a statement casts to ``regprocedure`` or ``regclass``, which no
#: statement here does with a value it must not show.
_MESSAGE_KEPT = ("08", "40", "53", "57", "42703", "42P01", "42883", "42501")

#: The packages whose exceptions an engine raises.
_DRIVER_PACKAGES = ("asyncpg", "psycopg2", "sqlalchemy")

#: An exception's own strings that repeat the driver's text. A value that is not
#: a string is left alone: ``StatementError.detail`` is a list SQLAlchemy renders.
_TEXT_ATTRIBUTES = ("message", "detail", "hint", "context")


class _ScrubbedText(str):
    """The text :func:`_scrub` wrote. An error scrubbed once can be met again, as
    the ``__context__`` of a later failure, and is then left as it is."""

    __slots__ = ()


def _field(exc: BaseException | None, *names: str) -> str | None:
    """The first of ``names`` ``exc`` carries: as its own attribute (asyncpg and
    SQLAlchemy's adapter) or on its ``diag`` (psycopg2)."""
    for source in (exc, getattr(exc, "diag", None)):
        for name in names:
            value = getattr(source, name, None)
            if isinstance(value, str) and value:
                return value
    return None


def _driver_field(exc: BaseException, *names: str) -> str | None:
    """``names`` read off the driver's error behind ``exc``, a SQLAlchemy error
    or the driver's own. SQLAlchemy's asyncpg adapter keeps the SQLSTATE and
    chains asyncpg's exception, which carries the rest."""
    orig = getattr(exc, "orig", None) or exc
    return _field(orig, *names) or _field(orig.__cause__, *names)


def sqlstate(exc: BaseException) -> str | None:
    """The SQLSTATE ``exc`` carries, or ``None``."""
    return _driver_field(exc, "sqlstate", "pgcode")


def violated_constraint(exc: BaseException) -> str | None:
    """The constraint or unique index ``exc`` violated, or ``None``."""
    return _driver_field(exc, "constraint_name")


def _in_driver(module: object) -> bool:
    return isinstance(module, str) and module.partition(".")[0] in _DRIVER_PACKAGES


def _is_driver_error(exc: BaseException) -> bool:
    return _in_driver(type(exc).__module__)


def _met_in_driver(exc: BaseException) -> bool:
    """Whether ``exc``, a ``__context__``, is the driver's: its own class, or one
    the driver caught, as asyncpg's ``inet`` codec catches a ``ValueError`` that
    quotes the value. Any other can be the application's own exception, being
    handled when the statement ran."""
    caught = exc.__traceback__
    return _is_driver_error(exc) or (
        caught is not None and _in_driver(caught.tb_frame.f_globals.get("__name__"))
    )


def _links(exc: BaseException) -> Iterator[Exception]:
    """``exc`` and every exception behind it that can repeat the driver's text.

    A ``BaseException`` that is no ``Exception`` is passed over: a cancelled
    request arrives here as a ``CancelledError``, and anyio knows its own
    cancellations by that exception's ``args``.
    """
    pending: list[BaseException | None] = [exc]
    seen: set[int] = set()
    while pending:
        link = pending.pop()
        if link is None or id(link) in seen:
            continue
        seen.add(id(link))
        if isinstance(link, Exception):
            yield link
        if isinstance(link, BaseExceptionGroup):
            pending.extend(link.exceptions)
        pending.append(link.__cause__)
        if link.__context__ is not None and _met_in_driver(link.__context__):
            pending.append(link.__context__)


def _describe(
    exc: BaseException, *, disconnect: bool = False, connecting: bool = False
) -> _ScrubbedText:
    """``exc`` in the fields that hold no value. An error met while
    ``connecting`` keeps its text: no statement has bound anything yet, and
    psycopg2 gives it no SQLSTATE to tell one failure from another by."""
    source = exc
    while type(source).__module__.startswith("sqlalchemy.") and source.__cause__:
        # SQLAlchemy's class, and its adapter's, say less than the driver's.
        source = source.__cause__
    parts = [f"{type(source).__module__}.{type(source).__qualname__}"]
    state = sqlstate(exc)
    if state:
        parts.append(f"[SQLSTATE {state}]")
    for label in ("constraint", "table", "column"):
        name = _driver_field(exc, f"{label}_name")
        if name:
            parts.append(f'{label} "{name}"')
    if disconnect:
        parts.append("disconnect")
    described = " ".join(parts)
    if connecting:
        return _ScrubbedText(f"{described}: {str(exc).strip()}")
    if state and state.startswith(_MESSAGE_KEPT):
        message = _driver_field(exc, "message", "message_primary")
        if message:
            return _ScrubbedText(f"{described}: {message}")
    return _ScrubbedText(f"{described} (driver text withheld)")


def describe_driver_error(exc: BaseException) -> str:
    """What to say of ``exc`` where no engine's scrub ran, as on a connection
    taken from asyncpg itself. An error that is not a driver's keeps its text."""
    return _describe(exc) if _is_driver_error(exc) else str(exc)


def _is_scrubbed(exc: BaseException) -> bool:
    return bool(exc.args) and isinstance(exc.args[0], _ScrubbedText)


def _scrub(context: ExceptionContext) -> None:
    """Replace the text of every error this failure raises, in place.

    By now each has copied it: SQLAlchemy's error renders the driver's, whose
    adapter rendered asyncpg's. All of them stay on the raised chain, where a
    traceback and Sentry print each one, so returning a clean exception would
    not be enough. The whole text goes, rather than the forms known to quote a
    value, so a form PostgreSQL adds is covered too.
    """
    original = context.original_exception
    connecting = context.connection is None
    described = _describe(
        original, disconnect=context.is_disconnect, connecting=connecting
    )
    # Every text is built before any is written: one link's is read off another.
    texts = [
        (
            link,
            described
            if link is original
            else _describe(
                link, disconnect=context.is_disconnect, connecting=connecting
            ),
        )
        for link in _links(original)
        if not _is_scrubbed(link)
    ]
    if context.sqlalchemy_exception is not None:
        texts.append(
            (
                context.sqlalchemy_exception,
                original.args[0] if _is_scrubbed(original) else described,
            )
        )
    for link, text in texts:
        link.args = (text,)
        # A note is printed after the message, by a traceback and by Sentry.
        getattr(link, "__notes__", []).clear()
        for name in _TEXT_ATTRIBUTES:
            if isinstance(getattr(link, name, None), str):
                # A class may make one read-only, as ``ExceptionGroup`` does its
                # ``message``. This listener must not raise: SQLAlchemy would
                # raise that in place of the database's error. A group's own
                # message is therefore kept, as is the one character a
                # ``UnicodeEncodeError`` prints from its fields.
                with suppress(AttributeError):
                    setattr(link, name, text if name == "message" else None)


def install_driver_error_scrub(engine: Engine | AsyncEngine) -> None:
    """Keep bound values out of the text of every error ``engine`` raises.

    Per engine, not on the ``Engine`` class, which would rewrite the errors of
    every other engine in the process too. An asyncpg connection that cannot be
    opened raises past the engine's events and keeps its text, which quotes no
    bound value. Whether an error is a disconnect is
    decided before the listener runs, from the original text.
    """
    # An async engine's events are its sync engine's.
    event.listen(getattr(engine, "sync_engine", engine), "handle_error", _scrub)
