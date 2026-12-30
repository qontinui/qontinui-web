"""Shape test for the ``devconn_ver_01_runner_version`` revision.

It adds ``coord.device_connections.runner_version`` and the partial index the
device list reads each device's newest primary connection through. Pinned
against the catalog: absent at the parent, a nullable ``text`` with no default,
a VALID index of the declared shape, a re-run over its own output, and a
downgrade that removes exactly what it added.

Substrate: ``_alembic_harness`` — an ephemeral DB inside the test Postgres,
skipped (NOT passed) when none is reachable.
"""

from __future__ import annotations

import re

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine

from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    column_info,
    declared_parent_revision_id,
    ephemeral_database,
    index_exists,
    run_alembic,
)

_REVISION_ID = "devconn_ver_01_runner_version"
_REVISION_FILENAME = f"{_REVISION_ID}.py"
_TABLE = "device_connections"
_COLUMN = "runner_version"
_INDEX = "ix_device_connections_newest_non_secondary"


def _source() -> str:
    return (backend_root() / "alembic" / "versions" / _REVISION_FILENAME).read_text(
        encoding="utf-8"
    )


def _parent() -> str:
    return declared_parent_revision_id(_source(), _REVISION_FILENAME)


def test_the_down_revision_is_on_one_line() -> None:
    """Coord's line-scoped alembic-graph parser must see the parent."""
    pattern = r'^down_revision[^=\n]*=\s*"' + re.escape(_parent()) + r'"\s*$'
    assert re.search(pattern, _source(), re.MULTILINE)


def _index_state(engine: Engine) -> tuple[bool, str]:
    with engine.connect() as conn:
        row = conn.execute(
            text(
                "SELECT indisvalid, pg_get_indexdef(indexrelid) FROM pg_index "
                "WHERE indexrelid = CAST(:name AS regclass)"
            ),
            {"name": f"coord.{_INDEX}"},
        ).one()
    return row[0], row[1]


@pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason=(
        "Postgres not reachable at the conftest URL, so the runner_version "
        "column and its index were NOT verified. This skip is not a pass."
    ),
)
def test_devconn_ver_01_adds_the_column_and_index() -> None:
    """Walk parent → revision → stamp+re-run → downgrade → re-upgrade."""
    root = backend_root()
    parent = _parent()
    with ephemeral_database(admin_database_url(), "devconn_ver_01_test") as (
        engine,
        url,
    ):
        run_alembic(root, url, "upgrade", parent)
        assert column_info(engine, _TABLE, "instance_role") is not None
        assert column_info(engine, _TABLE, _COLUMN) is None
        assert not index_exists(engine, _INDEX)

        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert column_info(engine, _TABLE, _COLUMN) == ("text", "YES", None)
        valid, definition = _index_state(engine)
        assert valid is True
        assert "(device_id, id DESC)" in definition
        assert "instance_role IS DISTINCT FROM 'secondary'::text" in definition

        # A re-run is a no-op, except that it rebuilds an index a failed
        # CONCURRENTLY build left INVALID.
        with engine.begin() as conn:
            conn.execute(
                text(
                    "UPDATE pg_index SET indisvalid = false "
                    "WHERE indexrelid = CAST(:name AS regclass)"
                ),
                {"name": f"coord.{_INDEX}"},
            )
        run_alembic(root, url, "stamp", parent)
        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert _index_state(engine)[0] is True

        run_alembic(root, url, "downgrade", parent)
        assert column_info(engine, _TABLE, _COLUMN) is None
        assert not index_exists(engine, _INDEX)

        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert column_info(engine, _TABLE, _COLUMN) == ("text", "YES", None)
        assert index_exists(engine, _INDEX)
