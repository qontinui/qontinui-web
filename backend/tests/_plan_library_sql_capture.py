"""SQL capture shared by the plan-library test modules.

The body-free reads are pinned by the SQL a query emits, and their tests sit
beside each reader's own tests in four modules; the capture lives here so there
is one copy of it.
"""

from __future__ import annotations

import re
from collections.abc import Iterator, Sequence
from contextlib import contextmanager

import pytest
from sqlalchemy import event
from sqlalchemy.exc import InvalidRequestError
from sqlalchemy.ext.asyncio import AsyncConnection

from app.models.work_artifact import WorkArtifact

#: A head-body column, on the table or on an alias SQLAlchemy numbered.
_HEAD_BODY = re.compile(r"work_artifacts(_\d+)?\.body\b")


@contextmanager
def captured_sql(connection: AsyncConnection) -> Iterator[list[str]]:
    """Every SQL statement the connection executes inside the block."""
    statements: list[str] = []

    def record(_conn, _cursor, statement, _params, _context, _many) -> None:
        statements.append(statement)

    target = connection.sync_connection
    event.listen(target, "before_cursor_execute", record)
    try:
        yield statements
    finally:
        event.remove(target, "before_cursor_execute", record)


def assert_loaded_without_body(
    statements: Sequence[str], rows: Sequence[WorkArtifact]
) -> None:
    """``rows`` came from a captured SELECT that names no head ``body``.

    The title check proves the row SELECT went through the capture, so the
    body check is not vacuous. The SQL is the same without ``raiseload=True``,
    so only the last check pins that.
    """
    assert rows
    assert any("work_artifacts.title" in sql for sql in statements)
    assert [sql for sql in statements if _HEAD_BODY.search(sql)] == []
    for row in rows:
        with pytest.raises(InvalidRequestError, match="raiseload"):
            _ = row.body
