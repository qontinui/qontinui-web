"""Behaviour test for the ``outcome_review_01_registrations`` revision.

Phase 1 of plan ``2026-12-09-outcome-review-coord-serves-the-promise-register``.
coord's registration doors are built against this table, so this module pins
its columns, keys and refusals.

Each refusal case names ONE constraint and proves it is the only one in the
way: the insert fails under that constraint, and the same insert succeeds once
that constraint alone is dropped (inside a transaction that is rolled back).
``test_every_constraint_has_a_refusal_case`` compares the cases with the
catalog, so a constraint added without a case fails here.
"""

from __future__ import annotations

import hashlib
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

_REVISION_ID = "outcome_review_01_registrations"
_PARENT_REVISION_ID = "push_devices_client_build_01"
_PATH = backend_root() / "alembic" / "versions" / f"{_REVISION_ID}.py"

_TABLE = "registrations"
_CK = f"ck_{_TABLE}_"
_UNIQUE = f"uq_{_TABLE}_subject"
_FOREIGN = f"fk_{_TABLE}_tenant"
_INDEX = f"ix_{_TABLE}_tenant_registered_at"
_TIMESTAMPTZ = "timestamp with time zone"

# Not ASCII, so a digest taken over another encoding would not verify.
_TEXT = "An operator can now see “kept” or “not kept” — on each promise"

# (name, data type, NOT NULL, default) in declaration order.
_COLUMNS: tuple[tuple[str, str, bool, str | None], ...] = (
    ("tenant_id", "uuid", True, None),
    ("registration_id", "uuid", True, "gen_random_uuid()"),
    ("subject_kind", "text", True, None),
    ("subject_key", "text", True, None),
    ("frozen_text", "text", True, None),
    ("frozen_digest", "text", True, None),
    ("payload", "jsonb", True, None),
    ("grammar_version", "text", False, None),
    ("registered_at", _TIMESTAMPTZ, True, None),
    ("registered_by", "text", True, None),
    ("amendments", "jsonb", True, "'[]'::jsonb"),
    ("source", "text", True, None),
)

_KINDS = ("promise", "client_summary", "preregister")
_SOURCES = ("authoring", "vet", "ledger_import", "metadata_import")


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


# (constraint without its prefix, columns). Each row is refused by that
# constraint and by no other.
_REFUSALS: list[tuple[str, dict[str, Any]]] = [
    ("subject_kind", {"subject_kind": "summary"}),
    ("subject_key", {"subject_key": ""}),
    ("subject_key", {"subject_key": " \n\t"}),
    ("frozen_text", {"frozen_text": "", "frozen_digest": _digest("")}),
    ("frozen_text", {"frozen_text": " \n\t", "frozen_digest": _digest(" \n\t")}),
    ("frozen_digest", {"frozen_digest": _digest(_TEXT + " ")}),
    ("frozen_digest", {"frozen_digest": _digest(_TEXT).upper()}),
    ("frozen_digest", {"frozen_digest": _digest(_TEXT)[:-1]}),
    ("frozen_digest", {"frozen_text": _TEXT + "\n"}),
    ("payload", {"payload": "[]"}),
    ("payload", {"payload": "null"}),
    ("grammar_version", {"grammar_version": None}),
    ("grammar_version", {"grammar_version": " \n\t"}),
    ("grammar_version", {"subject_kind": "preregister", "grammar_version": ""}),
    ("registered_by", {"registered_by": " \n\t"}),
    ("amendments", {"amendments": "{}"}),
    ("amendments", {"amendments": "null"}),
    ("source", {"source": "backfill"}),
]


def _tenant(conn: Connection) -> str:
    tenant_id = str(uuid.uuid4())
    conn.execute(
        text(
            "INSERT INTO coord.tenants (tenant_id, slug, display_name)"
            " VALUES (:id, :slug, 'registrations test')"
        ),
        {"id": tenant_id, "slug": f"registrations-{tenant_id}"},
    )
    return tenant_id


def _row(tenant_id: str, **columns: Any) -> dict[str, Any]:
    return {
        "tenant_id": tenant_id,
        "subject_kind": "promise",
        "subject_key": "2026-12-09-some-plan#1",
        "frozen_text": _TEXT,
        "frozen_digest": _digest(_TEXT),
        "payload": '{"kind": "new"}',
        "grammar_version": "v1",
        "registered_at": "2026-12-27T00:00:00Z",
        "registered_by": "session:test",
        "source": "authoring",
        **columns,
    }


def _insert(conn: Connection, row: dict[str, Any]) -> None:
    # Names come from this module's own literals, never from input.
    columns = ", ".join(row)
    values = ", ".join(
        f"CAST(:{c} AS jsonb)" if c in ("payload", "amendments") else f":{c}"
        for c in row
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
    assert len(calls) == 6
    assert calls[0].sql == "SET LOCAL lock_timeout = '3s'"
    for call in calls:
        assert call.sql is not None, "every op.execute takes ONE static literal"
        assert call.in_autocommit_block is False, call.sql
        assert not text(call.sql)._bindparams, "a :word in the SQL is read as a bind"
        assert "CONCURRENTLY" not in call.sql.upper(), call.sql
        assert not re.search(r"\bDROP\b", call.sql, re.I), call.sql


# --- real Postgres ---------------------------------------------------------


@pytest.fixture(scope="module")
def db() -> Iterator[Engine]:
    """One database at the revision. Tests roll back whatever they write."""
    admin_url = admin_url_or_skip(fail_in_ci=True)
    with ephemeral_database(admin_url, "outcomereview01") as (engine, url):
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
    assert (primary.kind, primary.columns) == ("p", ("registration_id",))
    unique = constraint_state(db, _TABLE, _UNIQUE)
    assert unique is not None
    assert unique.kind == "u"
    assert unique.columns == ("tenant_id", "subject_kind", "subject_key")
    foreign = constraint_state(db, _TABLE, _FOREIGN)
    assert foreign is not None
    assert foreign.on_delete == "c"
    assert index_state(db, _INDEX) == (True, False, "")
    assert "USING btree (tenant_id, registered_at)" in index_definition(db, _INDEX)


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
        _FOREIGN,
        *(f"{_CK}{name}" for name, _ in _REFUSALS),
    }


@pytest.mark.parametrize(("name", "columns"), _REFUSALS)
def test_a_row_is_refused_by_that_constraint_alone(
    conn: Connection, name: str, columns: dict[str, Any]
) -> None:
    _assert_only_refusal(conn, f"{_CK}{name}", _row(_tenant(conn), **columns))


def test_a_row_needs_its_tenant(conn: Connection) -> None:
    _assert_only_refusal(conn, _FOREIGN, _row(str(uuid.uuid4())))


@pytest.mark.parametrize(
    ("name", "values"), [("subject_kind", _KINDS), ("source", _SOURCES)]
)
def test_the_vocabulary_is_closed(
    db: Engine, name: str, values: tuple[str, ...]
) -> None:
    state = constraint_state(db, _TABLE, f"{_CK}{name}")
    assert state is not None
    assert sorted(re.findall(r"'(\w+)'", state.definition)) == sorted(values)


def test_every_kind_and_source_is_accepted(conn: Connection) -> None:
    tenant_id = _tenant(conn)
    for kind in _KINDS:
        for source in _SOURCES:
            key = f"2026-12-09-some-plan#{source}"
            row = _row(tenant_id, subject_kind=kind, subject_key=key, source=source)
            _insert(conn, row)


def test_only_a_promise_needs_a_grammar_version(conn: Connection) -> None:
    tenant_id = _tenant(conn)
    for kind in ("client_summary", "preregister"):
        _insert(conn, _row(tenant_id, subject_kind=kind, grammar_version=None))


def test_a_row_without_registered_at_is_refused(conn: Connection) -> None:
    row = _row(_tenant(conn))
    del row["registered_at"]
    with pytest.raises(IntegrityError) as excinfo:
        _insert(conn, row)
    assert excinfo.value.orig.diag.column_name == "registered_at"  # type: ignore[union-attr]


def test_a_subject_is_registered_once_per_tenant_and_kind(conn: Connection) -> None:
    first = _row(_tenant(conn))
    _insert(conn, first)
    for other in (
        {"tenant_id": _tenant(conn)},
        {"subject_kind": "client_summary"},
        {"subject_key": "2026-12-09-some-plan#2"},
    ):
        _insert(conn, {**first, **other})
    _assert_only_refusal(conn, _UNIQUE, first)


def test_the_amendments_check_admits_appends(conn: Connection) -> None:
    row = _row(_tenant(conn))
    _insert(conn, row)
    for amended in ("first", "second"):
        conn.execute(
            text(
                f"UPDATE coord.{_TABLE} SET amendments = amendments"
                " || jsonb_build_array(jsonb_build_object('text', CAST(:v AS text)))"
                " WHERE tenant_id = :t"
            ),
            {"v": amended, "t": row["tenant_id"]},
        )
    stored = conn.execute(
        text(f"SELECT amendments FROM coord.{_TABLE} WHERE tenant_id = :t"),
        {"t": row["tenant_id"]},
    ).one()
    assert [a["text"] for a in stored.amendments] == ["first", "second"]


def test_rows_go_with_their_tenant(conn: Connection) -> None:
    tenant_id = _tenant(conn)
    _insert(conn, _row(tenant_id))
    conn.execute(
        text("DELETE FROM coord.tenants WHERE tenant_id = :t"), {"t": tenant_id}
    )
    left = conn.execute(
        text(f"SELECT count(*) FROM coord.{_TABLE} WHERE tenant_id = :t"),
        {"t": tenant_id},
    )
    assert left.scalar_one() == 0


def test_downgrade_removes_it_and_a_second_upgrade_is_a_no_op() -> None:
    root = backend_root()
    admin_url = admin_url_or_skip(fail_in_ci=True)
    with ephemeral_database(admin_url, "outcomereview01d") as (engine, url):
        run_alembic(root, url, "upgrade", _REVISION_ID)
        with engine.begin() as conn:
            tenant_id = _tenant(conn)
            _insert(conn, _row(tenant_id))
        # Alembic skips an applied revision, so stamp back to run the SQL again.
        run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
        run_alembic(root, url, "upgrade", _REVISION_ID)
        with engine.connect() as conn:
            kept = conn.execute(
                text(f"SELECT count(*) FROM coord.{_TABLE} WHERE tenant_id = :t"),
                {"t": tenant_id},
            )
            assert kept.scalar_one() == 1

        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        assert not table_exists(engine, "coord", _TABLE)
        assert not index_exists(engine, _INDEX)
