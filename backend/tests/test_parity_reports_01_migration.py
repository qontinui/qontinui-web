"""Behaviour test for the ``parity_reports_01`` revision.

Phase 1 of plan
``2026-12-27-coord-cannot-say-how-many-parity-defects-a-release-has``. coord's
ingest door and its parity count are built against this table, so this module
pins its columns, keys and refusals.

Each refusal case names ONE constraint and proves it is the only one in the
way: the insert fails under that constraint, and the same insert succeeds once
that constraint alone is dropped (inside a transaction that is rolled back).
``test_every_constraint_has_a_refusal_case`` compares the cases with the
catalog, so a constraint added without a case fails here.
"""

from __future__ import annotations

import re
import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    admin_url_or_skip,
    backend_root,
    constraint_state,
    declared_parent_revision_id,
    ephemeral_database,
    index_definition,
    index_exists,
    index_state,
    load_revision_module,
    run_alembic,
    table_exists,
    upgrade_execute_calls,
)

_REVISION_ID = "parity_reports_01"
_PARENT_REVISION_ID = "dev_action_02_restart_lkg_kind"
_PATH = backend_root() / "alembic" / "versions" / "parity_reports_01_parity_reports.py"

_TABLE = "parity_reports"
_CK = f"ck_{_TABLE}_"
_UNIQUE = f"uq_{_TABLE}_repo_run_platform"
_INDEX = f"ix_{_TABLE}_release_reading"
_TIMESTAMPTZ = "timestamp with time zone"

_SHA = "0123456789abcdef0123456789abcdef01234567"

# (name, data type, NOT NULL, default) in declaration order.
_COLUMNS: tuple[tuple[str, str, bool, str | None], ...] = (
    ("id", "uuid", True, "gen_random_uuid()"),
    ("tenant_id", "uuid", True, None),
    ("repo", "text", True, None),
    ("run_id", "bigint", True, None),
    ("run_event", "text", False, None),
    ("ref", "text", False, None),
    ("platform", "text", True, None),
    ("dev_sha", "text", False, None),
    ("published_sha", "text", False, None),
    ("published_tag", "text", False, None),
    ("skew_commits", "integer", False, None),
    ("report_version", "integer", False, None),
    ("generated_at", _TIMESTAMPTZ, False, None),
    ("received_at", _TIMESTAMPTZ, True, "now()"),
    ("report", "jsonb", True, None),
    ("routes", "jsonb", False, None),
)

# (constraint without its prefix, columns). Each row is refused by that
# constraint and by no other. The `unknown(...)` strings are the report's own
# spelling of a value it could not compute.
_REFUSALS: list[tuple[str, dict[str, Any]]] = [
    ("repo", {"repo": ""}),
    ("repo", {"repo": " \n\t"}),
    ("run_id", {"run_id": 0}),
    ("run_id", {"run_id": -1}),
    ("platform", {"platform": ""}),
    ("platform", {"platform": " \n\t"}),
    ("dev_sha", {"dev_sha": "unknown(not_computed)"}),
    ("dev_sha", {"dev_sha": _SHA[:-1]}),
    ("dev_sha", {"dev_sha": _SHA + "0"}),
    ("dev_sha", {"dev_sha": "0" + _SHA}),
    ("dev_sha", {"dev_sha": _SHA.upper()}),
    ("published_sha", {"published_sha": "unknown(no_published_tag)"}),
    ("published_sha", {"published_sha": _SHA + "0"}),
    ("published_tag", {"published_tag": "unknown(no_published_tag)"}),
    ("published_tag", {"published_tag": " \n\t"}),
    ("skew_commits", {"skew_commits": -1}),
    ("report", {"report": "[]"}),
    ("report", {"report": "null"}),
    ("routes", {"routes": "[]"}),
    ("routes", {"routes": "null"}),
]


def _row(**columns: Any) -> dict[str, Any]:
    return {
        "tenant_id": str(uuid.uuid4()),
        "repo": "example-org/example-repo",
        # Larger than an int4, as real run ids are.
        "run_id": 30_000_000_000,
        "platform": "windows",
        "dev_sha": _SHA,
        "published_sha": _SHA,
        "published_tag": "v1.0.13",
        "skew_commits": 0,
        "report_version": 2,
        "generated_at": "2026-12-27T00:00:00Z",
        "report": '{"report_version": 2}',
        "routes": '{"dev": "", "published": ""}',
        **columns,
    }


def _insert(conn: Connection, row: dict[str, Any]) -> None:
    # Names come from this module's own literals, never from input.
    columns = ", ".join(row)
    values = ", ".join(
        f"CAST(:{c} AS jsonb)" if c in ("report", "routes") else f":{c}" for c in row
    )
    conn.execute(text(f"INSERT INTO coord.{_TABLE} ({columns}) VALUES ({values})"), row)


def _assert_only_refusal(
    conn: Connection, constraint: str, row: dict[str, Any]
) -> None:
    """``row`` is refused by ``constraint``, and by nothing once it is gone."""
    savepoint = conn.begin_nested()
    with pytest.raises(IntegrityError) as excinfo:
        _insert(conn, row)
    savepoint.rollback()
    assert excinfo.value.orig.diag.constraint_name == constraint  # type: ignore[union-attr]
    conn.execute(text(f"ALTER TABLE coord.{_TABLE} DROP CONSTRAINT {constraint}"))
    _insert(conn, row)


# --- no database -----------------------------------------------------------


def test_the_revision_is_wired_to_its_parent() -> None:
    source = _PATH.read_text(encoding="utf-8")
    module = load_revision_module(_PATH, f"_test_{_REVISION_ID}")
    assert module.revision == _REVISION_ID
    assert module.down_revision == _PARENT_REVISION_ID, (
        "a re-point moves down_revision, the docstring's `Revises:` line AND "
        "_PARENT_REVISION_ID in this test together"
    )
    assert declared_parent_revision_id(source, _PATH.name) == _PARENT_REVISION_ID
    assert re.search(rf"^Revision ID: {_REVISION_ID}$", source, re.M)
    assert re.search(rf"^Revises: {_PARENT_REVISION_ID}$", source, re.M)


def test_the_docstring_names_every_column() -> None:
    docstring = load_revision_module(_PATH, f"_test_{_REVISION_ID}_doc").__doc__
    assert docstring is not None
    documented = re.findall(r"^``(\w+)``$", docstring, re.M)
    assert documented == [name for name, *_ in _COLUMNS]


def test_every_statement_is_one_static_literal_in_one_transaction() -> None:
    calls = upgrade_execute_calls(_PATH)
    assert len(calls) == 4
    for call in calls:
        assert call.sql is not None, "every op.execute takes ONE static literal"
        assert call.in_autocommit_block is False, call.sql
        assert not text(call.sql)._bindparams, "a :word in the SQL is read as a bind"
        assert not re.search(r"\bDROP\b", call.sql, re.I), call.sql


# --- real Postgres ---------------------------------------------------------


@pytest.fixture(scope="module")
def db() -> Iterator[Engine]:
    """One database at the revision. Tests roll back whatever they write."""
    admin_url = admin_url_or_skip(fail_in_ci=True)
    with ephemeral_database(admin_url, "parityreports01") as (engine, url):
        run_alembic(backend_root(), url, "upgrade", _REVISION_ID)
        yield engine


@pytest.fixture
def conn(db: Engine) -> Iterator[Connection]:
    with db.connect() as connection:
        transaction = connection.begin()
        yield connection
        transaction.rollback()


def test_the_columns_are_the_contract(conn: Connection) -> None:
    rows = conn.execute(
        text(
            """
            SELECT a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull,
                   pg_get_expr(d.adbin, d.adrelid)
              FROM pg_attribute a
              LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
             WHERE a.attrelid = to_regclass('coord.' || :t)
               AND a.attnum > 0 AND NOT a.attisdropped
             ORDER BY a.attnum
            """
        ),
        {"t": _TABLE},
    ).all()
    assert [tuple(r) for r in rows] == list(_COLUMNS)


def test_the_keys_and_the_index(db: Engine) -> None:
    primary = constraint_state(db, _TABLE, f"{_TABLE}_pkey")
    assert primary is not None
    assert (primary.kind, primary.columns) == ("p", ("id",))
    unique = constraint_state(db, _TABLE, _UNIQUE)
    assert unique is not None
    assert (unique.kind, unique.columns) == ("u", ("repo", "run_id", "platform"))
    assert index_state(db, _INDEX) == (True, False, "")
    assert (
        "USING btree (tenant_id, repo, published_tag, platform, generated_at)"
        in index_definition(db, _INDEX)
    )


def test_every_constraint_has_a_refusal_case(conn: Connection) -> None:
    names = conn.execute(
        text(
            "SELECT constraint_name FROM information_schema.table_constraints"
            " WHERE table_schema = 'coord' AND table_name = :t"
        ),
        {"t": _TABLE},
    ).scalars()
    # Without the catalog's NOT NULL entries.
    assert {name for name in names if not name.endswith("_not_null")} == {
        f"{_TABLE}_pkey",
        _UNIQUE,
        *(f"{_CK}{name}" for name, _ in _REFUSALS),
    }


@pytest.mark.parametrize(("name", "columns"), _REFUSALS)
def test_a_row_is_refused_by_that_constraint_alone(
    conn: Connection, name: str, columns: dict[str, Any]
) -> None:
    _assert_only_refusal(conn, f"{_CK}{name}", _row(**columns))


def test_an_unknown_reading_is_stored_as_null(conn: Connection) -> None:
    """A report that could not say what it compared is kept, and is never 0."""
    unknown = ("dev_sha", "published_sha", "published_tag", "skew_commits", "routes")
    row = _row()
    for column in unknown:
        del row[column]
    _insert(conn, row)
    stored = conn.execute(
        text(f"SELECT {', '.join(unknown)} FROM coord.{_TABLE} WHERE tenant_id = :t"),
        {"t": row["tenant_id"]},
    ).one()
    assert list(stored) == [None] * len(unknown)


def test_a_run_reports_once_per_platform(conn: Connection) -> None:
    first = _row()
    _insert(conn, first)
    for other in (
        {"repo": "example-org/other-repo"},
        {"run_id": 30_000_000_001},
        {"platform": "linux"},
    ):
        _insert(conn, {**first, **other})
    # The tenant is not part of the key: a run belongs to one repository.
    _assert_only_refusal(conn, _UNIQUE, {**first, "tenant_id": str(uuid.uuid4())})


def test_downgrade_removes_it_and_a_second_upgrade_is_a_no_op() -> None:
    root = backend_root()
    admin_url = admin_url_or_skip(fail_in_ci=True)
    with ephemeral_database(admin_url, "parityreports01d") as (engine, url):
        run_alembic(root, url, "upgrade", _REVISION_ID)
        row = _row()
        with engine.begin() as conn:
            _insert(conn, row)
        # Alembic skips an applied revision, so stamp back to run the SQL again.
        run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
        run_alembic(root, url, "upgrade", _REVISION_ID)
        with engine.connect() as conn:
            kept = conn.execute(
                text(f"SELECT count(*) FROM coord.{_TABLE} WHERE tenant_id = :t"),
                {"t": row["tenant_id"]},
            )
            assert kept.scalar_one() == 1

        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        assert not table_exists(engine, "coord", _TABLE)
        assert not index_exists(engine, _INDEX)
