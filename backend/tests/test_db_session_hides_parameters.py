"""Every database engine leaves a statement's bound values out of its errors.

A database error's text is logged (the error handler's ``db_unavailable`` and
``db_pool_exhausted`` lines carry ``error=str(exc)``), and an ERROR line
reaches Sentry. A statement can bind a credential: the redeem route looks its
pair code up by value, so a database failure mid-redeem would print a code that
is still redeemable. ``hide_parameters`` keeps the bound values out of
SQLAlchemy's part of that text, and no further: those lines' ``path`` still
names a redeem's code, which only Sentry's filters scrub, and the driver's own
message is left as it is.
"""

from __future__ import annotations

from typing import Any

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.exc import OperationalError

from app.db import session

_BOUND = "zz-bound-value-4c1d"


def _error_text(engine: Any) -> str:
    """The text of the error a statement binding :data:`_BOUND` raises, for a
    reason that has nothing to do with the value: the database does not echo
    it, so whatever names it is the engine's doing."""
    with pytest.raises(OperationalError) as exc_info, engine.connect() as connection:
        connection.execute(text("SELECT :value FROM no_such_table"), {"value": _BOUND})
    return str(exc_info.value)


def test_an_engine_built_as_the_app_builds_one_hides_bound_values() -> None:
    # The instrument: an engine left at the default prints the value ...
    assert _BOUND in _error_text(create_engine("sqlite://"))
    # ... and one built with the app's setting does not.
    hidden = _error_text(
        create_engine("sqlite://", hide_parameters=session.HIDE_PARAMETERS)
    )
    assert _BOUND not in hidden
    assert "no_such_table" in hidden


def test_the_app_engines_hide_bound_values() -> None:
    assert session.sync_engine.hide_parameters is True
    assert session.async_engine.sync_engine.hide_parameters is True


def test_a_task_loops_own_engine_hides_bound_values(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """``run_db_task_in_fresh_loop`` builds an engine per call, apart from the
    module's two."""
    built: list[dict[str, Any]] = []

    class _Engine:
        def __init__(self) -> None:
            self.sync_engine = create_engine("sqlite://")

        async def dispose(self) -> None:
            return None

    def create_async_engine(url: str, **kwargs: Any) -> _Engine:
        built.append(kwargs)
        return _Engine()

    async def core(maker: Any) -> str:
        return "ran"

    monkeypatch.setattr(session, "create_async_engine", create_async_engine)
    monkeypatch.setattr(session, "async_sessionmaker", lambda *a, **k: None)
    assert session.run_db_task_in_fresh_loop(core) == "ran"
    assert [kwargs.get("hide_parameters") for kwargs in built] == [True]
