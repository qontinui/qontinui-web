"""Behaviour test for the ``project_proposals_01`` revision.

The revision creates ``web.project_proposals`` and its index.

Without a database (always runs):

1. **Chain wiring.** ``revision`` / ``down_revision`` match the pins below, the
   parent names exactly one real sibling, and the docstring's ``Revision ID:``
   / ``Revises:`` header agrees (a re-point is three coupled edits: the
   assignment, that header, and ``_PARENT_REVISION_ID`` here).
2. **Every op names ``schema="web"``**: the forbid-public-schema rule, read off
   the revision's own AST.

Against a real Postgres (skipped when none is reachable):

3. **Upgrade from the parent creates the declared shape**: every column's type,
   length and nullability, agreeing with the SQLAlchemy model, and nothing
   beyond them (no address and no user agent of the visitor is stored); the
   key; the index by definition.
4. **Downgrade removes the table and its index, and a re-upgrade restores
   them.**
5. **Each direction can be run again** over what it has already done.

Substrate comes from ``_alembic_harness``: an ephemeral database inside the
test Postgres.
"""

from __future__ import annotations

import ast
import re
from pathlib import Path
from types import ModuleType

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine

from app.models.project_proposal import ProjectProposal
from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    ephemeral_database,
    index_exists,
    load_revision_module,
    run_alembic,
    table_exists,
)

_REVISION_ID = "project_proposals_01"
_PARENT_REVISION_ID = "push_devices_client_build_01"
_REVISION_FILENAME = "project_proposals_01_table.py"

_SCHEMA = "web"
_TABLE = "project_proposals"
_INDEX = "ix_project_proposals_received_at_reference"

# (name, information_schema data_type, length, nullable)
_EXPECTED_COLUMNS: list[tuple[str, str, int | None, bool]] = [
    ("reference", "character varying", 9, False),
    ("name", "character varying", 120, False),
    ("email", "character varying", 254, False),
    ("company", "character varying", 160, True),
    ("proposal", "text", None, False),
    ("received_at", "timestamp with time zone", None, False),
    ("notified_at", "timestamp with time zone", None, True),
    ("submission_id", "uuid", None, True),
]

_needs_pg = pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason="Postgres not reachable at the conftest URL",
)


def _revision_path() -> Path:
    return backend_root() / "alembic" / "versions" / _REVISION_FILENAME


def _revision_source() -> str:
    return _revision_path().read_text(encoding="utf-8")


def _revision_module() -> ModuleType:
    return load_revision_module(_revision_path(), f"_test_{_REVISION_ID}")


# ---------------------------------------------------------------------------
# 1-2. no database
# ---------------------------------------------------------------------------


def test_revision_ids_are_wired_and_the_parent_is_a_real_sibling() -> None:
    module = _revision_module()
    assert module.revision == _REVISION_ID
    assert module.down_revision == _PARENT_REVISION_ID, (
        "a re-point moves down_revision, the docstring's `Revises:` line AND "
        "_PARENT_REVISION_ID in this test together"
    )
    pattern = re.compile(
        rf'^revision(?:: str)?\s*=\s*["\']{re.escape(_PARENT_REVISION_ID)}["\']', re.M
    )
    siblings = [
        f
        for f in (backend_root() / "alembic" / "versions").glob("*.py")
        if f.name != _REVISION_FILENAME
        and pattern.search(f.read_text(encoding="utf-8"))
    ]
    assert len(siblings) == 1, (
        f"down_revision {_PARENT_REVISION_ID!r} must name exactly one existing "
        f"revision (found {[f.name for f in siblings]})"
    )
    assert module.branch_labels is None
    assert module.depends_on is None


def test_docstring_header_matches_the_identifiers() -> None:
    source = _revision_source()
    assert re.search(rf"^Revision ID: {re.escape(_REVISION_ID)}$", source, re.M)
    assert re.search(rf"^Revises: {re.escape(_PARENT_REVISION_ID)}$", source, re.M)


def test_every_op_names_the_web_schema() -> None:
    op_calls = [
        node
        for node in ast.walk(ast.parse(_revision_source()))
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and isinstance(node.func.value, ast.Name)
        and node.func.value.id == "op"
    ]
    assert len(op_calls) == 4, "2 creates in upgrade, 2 drops in downgrade"
    for call in op_calls:
        schemas = [
            kw.value.value
            for kw in call.keywords
            if kw.arg == "schema" and isinstance(kw.value, ast.Constant)
        ]
        assert schemas == [_SCHEMA], ast.unparse(call)


# ---------------------------------------------------------------------------
# 3-5. against Postgres
# ---------------------------------------------------------------------------


def _columns(engine: Engine) -> list[tuple[str, str, int | None, bool]]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT column_name, data_type, character_maximum_length, "
                "is_nullable = 'YES' FROM information_schema.columns "
                "WHERE table_schema = :schema AND table_name = :table "
                "ORDER BY ordinal_position"
            ),
            {"schema": _SCHEMA, "table": _TABLE},
        )
        return [(row[0], row[1], row[2], row[3]) for row in rows]


def _constraints_and_index(engine: Engine) -> tuple[list[tuple[str, str]], str | None]:
    with engine.connect() as conn:
        constraints = conn.execute(
            text(
                "SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint "
                "WHERE conrelid = 'web.project_proposals'::regclass "
                # PostgreSQL 18 also lists NOT NULL here.
                "AND contype <> 'n' ORDER BY conname"
            )
        )
        index = conn.execute(
            text(
                "SELECT indexdef FROM pg_indexes "
                "WHERE schemaname = :schema AND indexname = :index"
            ),
            {"schema": _SCHEMA, "index": _INDEX},
        )
        return [(row[0], row[1]) for row in constraints], index.scalar()


@_needs_pg
def test_upgrade_creates_the_shape_and_downgrade_removes_it() -> None:
    root = backend_root()
    with ephemeral_database(admin_database_url(), "projprop01") as (engine, url):
        run_alembic(root, url, "upgrade", _PARENT_REVISION_ID)
        assert not table_exists(engine, _SCHEMA, _TABLE)

        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert _columns(engine) == _EXPECTED_COLUMNS
        # The migration and the model the app reads through agree.
        assert [
            (c.name, getattr(c.type, "length", None), c.nullable)
            for c in ProjectProposal.__table__.columns
        ] == [(name, length, null) for name, _type, length, null in _EXPECTED_COLUMNS]
        assert _constraints_and_index(engine) == (
            [
                ("project_proposals_pkey", "PRIMARY KEY (reference)"),
                ("project_proposals_submission_id_key", "UNIQUE (submission_id)"),
            ],
            f"CREATE INDEX {_INDEX} ON web.project_proposals "
            "USING btree (received_at, reference)",
        )

        # A run that was cut off before alembic recorded it is repeated over
        # what it left behind.
        run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert _columns(engine) == _EXPECTED_COLUMNS

        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        assert not table_exists(engine, _SCHEMA, _TABLE)
        assert not index_exists(engine, _INDEX, schema=_SCHEMA)
        run_alembic(root, url, "stamp", _REVISION_ID)
        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)

        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert table_exists(engine, _SCHEMA, _TABLE)
        assert index_exists(engine, _INDEX, schema=_SCHEMA)
