"""``runner_release_hw_01`` creates its one table, drops it, and creates it again.

Whether the model describes the same table is ``test_models_match_migrations.py``.
"""

from __future__ import annotations

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    admin_url_or_skip,
    backend_root,
    declared_parent_revision_id,
    ephemeral_database,
    run_alembic,
    table_exists,
)

_REVISION = "runner_release_hw_01"
_FILE = "runner_release_hw_01_create.py"
_INSERT = text(
    "INSERT INTO web.runner_release_high_water "
    "(key_id, major, minor, patch, release_id) VALUES (:key_id, :major, 0, 14, 1)"
)


def test_runner_release_hw_01_upgrades_downgrades_and_upgrades_again() -> None:
    root = backend_root()
    source = (root / "alembic" / "versions" / _FILE).read_text(encoding="utf-8")
    parent = declared_parent_revision_id(source, _FILE)
    with ephemeral_database(admin_url_or_skip(fail_in_ci=True), "rrhw01") as (
        engine,
        url,
    ):

        def exists() -> bool:
            return table_exists(engine, "web", "runner_release_high_water")

        run_alembic(root, url, "upgrade", parent)
        assert not exists()
        run_alembic(root, url, "upgrade", _REVISION)
        assert exists()

        good = {"key_id": "C130B2A9508E8629", "major": 1}
        with engine.begin() as conn:
            conn.execute(_INSERT, good)
        for bad in ({"key_id": "not a key id"}, {"key_id": "A" * 16, "major": -1}):
            with pytest.raises(IntegrityError), engine.begin() as conn:
                conn.execute(_INSERT, {**good, **bad})

        run_alembic(root, url, "downgrade", parent)
        assert not exists()
        run_alembic(root, url, "upgrade", _REVISION)
        assert exists()

        # A database stamped back runs this again over the table already there.
        with engine.begin() as conn:
            conn.execute(_INSERT, good)
        run_alembic(root, url, "stamp", parent)
        run_alembic(root, url, "upgrade", _REVISION)
        with engine.connect() as conn:
            kept = conn.execute(
                text(
                    "SELECT major FROM web.runner_release_high_water "
                    "WHERE key_id = :key_id"
                ),
                {"key_id": good["key_id"]},
            ).scalar_one()
        assert kept == good["major"]
