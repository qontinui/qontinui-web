"""Data and default test for alembic ``vga_grounding_alias_01``.

Plan ``2027-01-01-grounding-clients-ask-for-the-model-that-shipped`` Phase 2.

Without a database: the chain wiring (the parent is read from the source,
never pinned).

With a database: rows that store v5 follow the alias and lose their
``content_hash``; rows that store another name keep both; the column default
follows; the downgrade restores the default and changes no row.
"""

from __future__ import annotations

import re
import uuid

from sqlalchemy import text
from sqlalchemy.engine import Engine

from tests._alembic_harness import (
    admin_url_or_skip,
    backend_root,
    declared_parent_revision_id,
    ephemeral_database,
    load_revision_module,
    run_alembic,
    scalar,
)

_REVISION_ID = "vga_grounding_alias_01"
_REVISION_PATH = (
    backend_root()
    / "alembic"
    / "versions"
    / "vga_grounding_alias_01_follow_current_model.py"
)

_ALIAS = "qontinui-grounding"
_V5 = "qontinui-grounding-v5"

Row = tuple[str, str | None]


def _parent_revision_id() -> str:
    source = _REVISION_PATH.read_text(encoding="utf-8")
    return declared_parent_revision_id(source, _REVISION_PATH.name)


def _insert(engine: Engine, name: str, model: str | None, digest: str | None) -> None:
    """Insert one machine; ``model=None`` takes the column default."""
    columns = ["id", "name", "target_process", "target_os", "state_graph"]
    values = [":id", ":name", "'app.exe'", "'Windows'", "'{}'::jsonb"]
    params: dict[str, object] = {"id": uuid.uuid4(), "name": name, "digest": digest}
    columns.append("content_hash")
    values.append(":digest")
    if model is not None:
        columns.append("grounding_model")
        values.append(":model")
        params["model"] = model
    with engine.begin() as conn:
        conn.execute(
            text(
                f"INSERT INTO project.vga_state_machines ({', '.join(columns)}) "
                f"VALUES ({', '.join(values)})"
            ),
            params,
        )


def _rows(engine: Engine) -> dict[str, Row]:
    with engine.connect() as conn:
        result = conn.execute(
            text(
                "SELECT name, grounding_model, content_hash "
                "FROM project.vga_state_machines"
            )
        )
        return {name: (model, digest) for name, model, digest in result}


def _updated_at(engine: Engine, name: str) -> object:
    return scalar(
        engine,
        "SELECT updated_at FROM project.vga_state_machines WHERE name = :name",
        name=name,
    )


def test_revision_chains_off_its_parent() -> None:
    module = load_revision_module(_REVISION_PATH, f"_test_{_REVISION_ID}")
    parent = _parent_revision_id()
    assert module.revision == _REVISION_ID
    assert module.down_revision == parent
    source = _REVISION_PATH.read_text(encoding="utf-8")
    assert re.search(rf"^Revision ID: {re.escape(_REVISION_ID)}$", source, re.M)
    assert re.search(rf"^Revises: {re.escape(parent)}$", source, re.M)


def test_v5_machines_follow_the_alias_and_downgrade_restores_only_the_default() -> None:
    admin_url = admin_url_or_skip(fail_in_ci=True)
    with ephemeral_database(admin_url, "vga_alias_01") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _parent_revision_id())
        _insert(engine, "names v5", _V5, "digest-a")
        _insert(engine, "took the old default", None, "digest-b")
        _insert(engine, "names another model", "qontinui-grounding-v1", "digest-c")
        _insert(engine, "already on the alias", _ALIAS, "digest-d")
        assert _rows(engine)["took the old default"] == (_V5, "digest-b")
        edited_at = _updated_at(engine, "names v5")

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        migrated: dict[str, Row] = {
            "names v5": (_ALIAS, None),
            "took the old default": (_ALIAS, None),
            "names another model": ("qontinui-grounding-v1", "digest-c"),
            "already on the alias": (_ALIAS, "digest-d"),
        }
        assert _rows(engine) == migrated
        assert _updated_at(engine, "names v5") == edited_at

        _insert(engine, "new default", None, None)
        migrated["new default"] = (_ALIAS, None)
        assert _rows(engine) == migrated

        run_alembic(backend_root(), db_url, "downgrade", _parent_revision_id())
        assert _rows(engine) == migrated
        _insert(engine, "restored default", None, None)
        assert _rows(engine)["restored default"] == (_V5, None)

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        assert _rows(engine)["restored default"] == (_ALIAS, None)
