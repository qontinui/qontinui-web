"""Structural and round-trip test for alembic ``coord_specchain_01_invalidated_reason``.

Plan ``2026-09-20-merge-train-d1-is-re-measured-under-armed-chaining-before-any-cap-or-scheduler-change``
Phase A2b (DDL half): ``coord.speculative_chains`` gains a nullable
``invalidated_reason text`` so the D1 re-measurement can name WHY a speculative
entry was discarded.

Without a database (always runs):

1. Chain wiring: the parent is a real sibling and the ``Revises:`` header agrees
   with ``down_revision``.
2. The upgrade is one additive ``ADD COLUMN IF NOT EXISTS invalidated_reason
   text`` (no NOT NULL, no DEFAULT, no CHECK) plus a comment, on
   ``coord.speculative_chains`` only, and the column-drop guard reads it as
   dropping nothing.

With a database (skipped when none is reachable; a skip proves nothing). Point
the tests at a live instance with ``QONTINUI_TEST_PG=host:port`` or
``QONTINUI_TEST_PG_DSN``:

3. After upgrade the column exists and is ``text`` and nullable; before it, the
   column is absent. The upgrade is idempotent and the downgrade removes the
   column.
"""

from __future__ import annotations

import ast
import re
import sys
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine

from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    ephemeral_database,
    load_revision_module,
    run_alembic,
)

_REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(_REPO_ROOT / "scripts" / "ci"))

import check_coord_column_drops as guard  # noqa: E402

_REVISION_ID = "coord_specchain_01_invalidated_reason"
_REVISION_FILENAME = "coord_specchain_01_invalidated_reason.py"

# Pinned as a literal, not read back from the module, so a re-point of
# down_revision is a deliberate two-file change.
_PARENT_REVISION_ID = "coord_test_selection_02"

_needs_pg = pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason=(
        "test Postgres unreachable via DATABASE_URL (under pytest, conftest.py "
        "derives DATABASE_URL from QONTINUI_TEST_PG=host:port, so set that)"
    ),
)


def _revision_path() -> Path:
    return backend_root() / "alembic" / "versions" / _REVISION_FILENAME


def _revision_source() -> str:
    return _revision_path().read_text(encoding="utf-8")


def _function(name: str) -> ast.FunctionDef:
    tree = ast.parse(_revision_source(), filename=str(_revision_path()))
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name == name:
            return node
    raise AssertionError(f"{_REVISION_FILENAME} has no top-level {name}()")


def _sql(fn: ast.FunctionDef) -> str:
    doc = ast.get_docstring(fn, clean=False)
    return "\n".join(
        node.value
        for node in ast.walk(fn)
        if isinstance(node, ast.Constant)
        and isinstance(node.value, str)
        and node.value != doc
    )


# ---------------------------------------------------------------------------
# 1. chain wiring
# ---------------------------------------------------------------------------


def test_revision_ids_are_wired_and_the_parent_is_a_real_sibling() -> None:
    module = load_revision_module(_revision_path(), f"_test_{_REVISION_ID}")
    assert module.revision == _REVISION_ID
    assert module.down_revision == _PARENT_REVISION_ID
    versions_dir = backend_root() / "alembic" / "versions"
    pattern = re.compile(
        rf'^revision(?:: str)?\s*=\s*["\']{re.escape(_PARENT_REVISION_ID)}["\']',
        re.M,
    )
    siblings = [
        f
        for f in versions_dir.glob("*.py")
        if f.name != _REVISION_FILENAME
        and pattern.search(f.read_text(encoding="utf-8"))
    ]
    assert len(siblings) == 1, [f.name for f in siblings]
    assert module.branch_labels is None
    assert module.depends_on is None


def test_docstring_header_matches_the_identifiers() -> None:
    doc = ast.get_docstring(ast.parse(_revision_source()), clean=False)
    assert doc is not None
    assert f"Revision ID: {_REVISION_ID}" in doc
    assert f"Revises: {_PARENT_REVISION_ID}" in doc


# ---------------------------------------------------------------------------
# 2. the DDL is additive, nullable and confined to coord.speculative_chains
# ---------------------------------------------------------------------------


def test_upgrade_is_one_additive_nullable_text_column() -> None:
    up = _sql(_function("upgrade"))
    adds = re.findall(r"ADD COLUMN[^\n]*", up, re.I)
    assert adds == ["ADD COLUMN IF NOT EXISTS invalidated_reason text"], adds
    # `SET LOCAL lock_timeout = DEFAULT` is the only DEFAULT allowed: a column
    # DEFAULT would rewrite every row's value contract.
    column_sql = "\n".join(
        line for line in up.splitlines() if "lock_timeout" not in line
    )
    for forbidden in ("NOT NULL", "DEFAULT", "CHECK", "DROP"):
        assert forbidden not in column_sql.upper(), forbidden


def test_every_ddl_object_is_coord_speculative_chains() -> None:
    for name in ("upgrade", "downgrade"):
        sql = _sql(_function(name))
        # Capture the whole dotted name, so another schema or an unqualified
        # table fails the comparison instead of going unmatched.
        tables = set(re.findall(r"ALTER TABLE\s+([\w.]+)", sql)) | set(
            re.findall(r"ON COLUMN\s+([\w.]+)\.\w+", sql)
        )
        assert tables <= {"coord.speculative_chains"}, (name, tables)
        assert tables, name


def test_the_drop_guard_reads_the_upgrade_path_as_dropping_nothing() -> None:
    scan = guard.scan_source(_revision_source(), _revision_path())
    assert not scan.drops, [(d.table, d.column) for d in scan.drops]
    assert not scan.unresolved, scan.unresolved
    assert not scan.violations, scan.violations


# ---------------------------------------------------------------------------
# 3. round trip against a real database
# ---------------------------------------------------------------------------


def _column(engine: Engine) -> tuple[str, str] | None:
    with engine.connect() as conn:
        row = conn.execute(
            text(
                "SELECT data_type, is_nullable FROM information_schema.columns "
                "WHERE table_schema = 'coord' AND table_name = 'speculative_chains' "
                "AND column_name = 'invalidated_reason'"
            )
        ).fetchone()
    return None if row is None else (row[0], row[1])


@_needs_pg
def test_upgrade_adds_a_nullable_text_column_and_downgrade_removes_it() -> None:
    with ephemeral_database(admin_database_url(), "specchain01") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        assert _column(engine) is None

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        assert _column(engine) == ("text", "YES")

        run_alembic(backend_root(), db_url, "downgrade", _PARENT_REVISION_ID)
        assert _column(engine) is None


@_needs_pg
def test_upgrade_is_idempotent() -> None:
    with ephemeral_database(admin_database_url(), "specchain01_idem") as (
        engine,
        db_url,
    ):
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        run_alembic(backend_root(), db_url, "stamp", _PARENT_REVISION_ID)
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        assert _column(engine) == ("text", "YES")
