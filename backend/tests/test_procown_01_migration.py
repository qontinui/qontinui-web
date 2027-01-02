"""Behaviour test for the ``procown_01_process_ownership_tables`` revision.

Phase 3 item 1 of plan
``2026-12-27-no-record-says-which-processes-outlived-their-owner-or-which-ports-opened``.
coord's computer report is built against these three tables, so this module pins
their columns, keys, vocabularies and refusals.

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

_REVISION_ID = "procown_01_process_ownership_tables"
_PARENT_REVISION_ID = "coord_ci_runs_head_sha_idx_02"
_PATH = backend_root() / "alembic" / "versions" / f"{_REVISION_ID}.py"

_LISTENERS = "computer_listeners"
_OUTLIVERS = "process_outlivers"
_COUNTS = "process_ownership_counts"
_TABLES = (_LISTENERS, _OUTLIVERS, _COUNTS)

_SESSION = "11111111-2222-4333-8444-555555555555"
_BOOT = "0d1c6a2e-0000-4000-8000-000000000001"
_T0 = "2027-01-01T10:00:00Z"
_T1 = "2027-01-01T10:05:00Z"
_EPOCH = "1970-01-01T00:00:00Z"
_TIMESTAMPTZ = "timestamp with time zone"

# (name, data type, NOT NULL, default) in declaration order.
_Column = tuple[str, str, bool, str | None]
_LIFETIME: tuple[_Column, ...] = (
    ("first_seen_at", _TIMESTAMPTZ, True, "now()"),
    ("last_seen_at", _TIMESTAMPTZ, True, "now()"),
    ("ended_at", _TIMESTAMPTZ, False, None),
    ("end_reason", "text", False, None),
)
_COLUMNS: dict[str, tuple[_Column, ...]] = {
    _LISTENERS: (
        ("listener_id", "uuid", True, "gen_random_uuid()"),
        ("tenant_id", "uuid", True, None),
        ("computer_id", "uuid", True, None),
        ("boot_id", "text", True, None),
        ("netns_inode", "bigint", True, None),
        ("address_class", "text", True, None),
        ("family", "text", True, None),
        ("port", "integer", True, None),
        ("socket_inode", "bigint", True, None),
        ("owner_class", "text", True, None),
        ("owner_name", "text", False, None),
        *_LIFETIME,
    ),
    _OUTLIVERS: (
        ("outliver_id", "uuid", True, "gen_random_uuid()"),
        ("tenant_id", "uuid", True, None),
        ("computer_id", "uuid", True, None),
        ("boot_id", "text", True, None),
        ("pid", "bigint", True, None),
        ("start_ticks", "bigint", True, None),
        ("owner_class", "text", True, None),
        ("session_id", "uuid", True, None),
        ("program", "text", False, None),
        *_LIFETIME,
    ),
    _COUNTS: (
        ("tenant_id", "uuid", True, None),
        ("computer_id", "uuid", True, None),
        ("hour", _TIMESTAMPTZ, True, None),
        ("what", "text", True, None),
        ("owner_class", "text", True, None),
        ("address_class", "text", True, None),
        ("named", "text", True, None),
        ("n", "bigint", False, None),
        ("boot_id", "text", False, None),
        ("booted_at", _TIMESTAMPTZ, False, None),
        ("last_reading_id", "uuid", False, None),
        ("last_complete_at", _TIMESTAMPTZ, False, None),
    ),
}

_OPEN = "(ended_at IS NULL)"
_ENDED = "(ended_at IS NOT NULL)"
_LISTENER_IDENTITY = (
    "netns_inode",
    "address_class",
    "family",
    "port",
    "socket_inode",
)
_COMPUTER_HISTORY = "(tenant_id, computer_id, first_seen_at DESC)"
# name -> (unique, key, predicate)
_INDEXES: dict[str, tuple[bool, str, str]] = {
    f"uq_{_LISTENERS}_open": (
        True,
        f"(tenant_id, computer_id, boot_id, {', '.join(_LISTENER_IDENTITY)})",
        _OPEN,
    ),
    f"ix_{_LISTENERS}_computer_first_seen": (False, _COMPUTER_HISTORY, ""),
    f"ix_{_LISTENERS}_ended_at": (False, "(ended_at)", _ENDED),
    f"uq_{_OUTLIVERS}_open": (
        True,
        "(tenant_id, computer_id, boot_id, pid, start_ticks)",
        _OPEN,
    ),
    f"ix_{_OUTLIVERS}_computer_first_seen": (False, _COMPUTER_HISTORY, ""),
    f"ix_{_OUTLIVERS}_ended_at": (False, "(ended_at)", _ENDED),
    f"ix_{_COUNTS}_tenant_what_hour": (False, "(tenant_id, what, hour)", ""),
    f"ix_{_COUNTS}_hour": (False, "(hour)", ""),
}

_OWNER_CLASSES = (
    "agent_session ci_job interactive_human orphan service container hidden unknown"
)
_ADDRESS_CLASSES = "loopback one_address every_address"
_END_REASONS = "gone machine_restarted session_resumed out_of_scope"
_NAMED = "yes no session_not_known"
_READINGS = ("reading_listeners", "reading_outlivers")

# The smallest accepted row of each ``what``.
_COUNT_ROWS: dict[str, dict[str, Any]] = {
    "listener": {"address_class": "loopback", "named": "n/a"},
    "outliver_open": {"address_class": "n/a", "named": "yes"},
    "outliver_seen": {"address_class": "n/a", "named": "yes"},
    **{
        what: {
            "hour": _EPOCH,
            "owner_class": "n/a",
            "address_class": "n/a",
            "named": "n/a",
            "n": None,
            "last_reading_id": "22222222-2222-4333-8444-555555555555",
        }
        for what in _READINGS
    },
}

# Every closed vocabulary as literals: (table, column, other columns, tokens).
_VOCABULARIES: list[tuple[str, str, dict[str, Any], str]] = [
    (_LISTENERS, "address_class", {}, _ADDRESS_CLASSES),
    (_LISTENERS, "family", {}, "ipv4 ipv6"),
    (_LISTENERS, "owner_class", {}, _OWNER_CLASSES),
    (_LISTENERS, "end_reason", {"ended_at": _T1}, _END_REASONS),
    (_OUTLIVERS, "owner_class", {}, _OWNER_CLASSES),
    (_OUTLIVERS, "end_reason", {"ended_at": _T1}, _END_REASONS),
    (_COUNTS, "owner_class", {"what": "listener"}, _OWNER_CLASSES),
    (_COUNTS, "owner_class", {"what": "outliver_open"}, _OWNER_CLASSES),
    (_COUNTS, "owner_class", {"what": "outliver_seen"}, _OWNER_CLASSES),
    (_COUNTS, "address_class", {"what": "listener"}, _ADDRESS_CLASSES),
    (_COUNTS, "named", {"what": "listener"}, f"{_NAMED} n/a"),
    (_COUNTS, "named", {"what": "outliver_open"}, _NAMED),
    (_COUNTS, "named", {"what": "outliver_seen"}, _NAMED),
]

# What each CHECK may mention: its tokens, and the ``what`` values it branches on.
_CHECK_TOKENS: dict[tuple[str, str], str] = {
    (_LISTENERS, "address_class"): _ADDRESS_CLASSES,
    (_LISTENERS, "family"): "ipv4 ipv6",
    (_LISTENERS, "owner_class"): _OWNER_CLASSES,
    (_LISTENERS, "end_reason"): _END_REASONS,
    (_OUTLIVERS, "owner_class"): _OWNER_CLASSES,
    (_OUTLIVERS, "end_reason"): _END_REASONS,
    (_COUNTS, "what"): " ".join(_COUNT_ROWS),
    (_COUNTS, "owner_class"): f"{_OWNER_CLASSES} n/a {' '.join(_READINGS)}",
    (_COUNTS, "address_class"): f"{_ADDRESS_CLASSES} n/a listener",
    (_COUNTS, "named"): f"{_NAMED} n/a listener outliver_open outliver_seen",
}


def _lifetime_refusals() -> list[tuple[str, dict[str, Any]]]:
    return [
        ("seen_order", {"first_seen_at": _T1, "last_seen_at": _T0}),
        (
            "end_order",
            {
                "first_seen_at": _T1,
                "last_seen_at": _T1,
                "ended_at": _T0,
                "end_reason": "gone",
            },
        ),
        ("end_paired", {"ended_at": _T1}),
        ("end_paired", {"end_reason": "gone"}),
        ("end_reason", {"ended_at": _T1, "end_reason": "killed"}),
    ]


# (table, constraint without its prefix, columns). Each row is refused by that
# constraint and by no other.
_REFUSALS: list[tuple[str, str, dict[str, Any]]] = [
    (_LISTENERS, "address_class", {"address_class": "10.0.0.1"}),
    (_LISTENERS, "address_class", {"address_class": "n/a"}),
    (_LISTENERS, "family", {"family": "unix"}),
    (_LISTENERS, "port", {"port": 0}),
    (_LISTENERS, "port", {"port": 65536}),
    (_LISTENERS, "owner_class", {"owner_class": "n/a"}),
    *(
        (_LISTENERS, "owner_name", {"owner_name": bad})
        for bad in (
            "/usr/bin/x",
            r"C:\x\a.exe",
            r"a\x2",
            "a b",
            "a\n",
            "",
            "a=b",
            "a" * 256,
        )
    ),
    *(
        (
            _LISTENERS,
            "owner_name_scope",
            {"owner_class": owner, "owner_name": "web.service"},
        )
        for owner in ("hidden", "unknown")
    ),
    *((_LISTENERS, name, columns) for name, columns in _lifetime_refusals()),
    (_OUTLIVERS, "pid", {"pid": 0}),
    (_OUTLIVERS, "owner_class", {"owner_class": "n/a"}),
    (_OUTLIVERS, "program", {"program": ""}),
    (_OUTLIVERS, "program", {"program": "a" * 16}),
    *((_OUTLIVERS, name, columns) for name, columns in _lifetime_refusals()),
    (_COUNTS, "what", {"what": "process", "named": "n/a"}),
    (_COUNTS, "owner_class", {"what": "listener", "owner_class": "n/a"}),
    (_COUNTS, "address_class", {"what": "listener", "address_class": "n/a"}),
    (_COUNTS, "named", {"what": "listener", "named": "maybe"}),
    (_COUNTS, "hour", {"what": "listener", "hour": "2027-01-01T10:00:01Z"}),
    (_COUNTS, "hour", {"what": "listener", "hour": "2027-01-01T10:00:00.4Z"}),
    (_COUNTS, "n", {"what": "listener", "n": None}),
    (_COUNTS, "n", {"what": "listener", "n": -1}),
    (_COUNTS, "reading", {"what": "listener", "last_reading_id": _SESSION}),
    (_COUNTS, "reading", {"what": "listener", "last_complete_at": _T0}),
    *(
        (_COUNTS, name, {"what": what, **columns})
        for what in ("outliver_open", "outliver_seen")
        for name, columns in (
            ("owner_class", {"owner_class": "n/a"}),
            ("address_class", {"address_class": "loopback"}),
            ("named", {"named": "n/a"}),
        )
    ),
    *(
        (_COUNTS, name, {"what": what, **columns})
        for what in _READINGS
        for name, columns in (
            ("owner_class", {"owner_class": "unknown"}),
            ("address_class", {"address_class": "loopback"}),
            ("named", {"named": "yes"}),
            ("hour", {"hour": _T0}),
            ("n", {"n": 0}),
            ("reading", {"last_reading_id": None}),
        )
    ),
]


def _insert(conn: Connection, table: str, row: dict[str, Any]) -> None:
    # Names come from this module's own literals, never from input.
    columns = ", ".join(row)
    values = ", ".join(f":{c}" for c in row)
    conn.execute(text(f"INSERT INTO coord.{table} ({columns}) VALUES ({values})"), row)


def _computer(conn: Connection, tenant: str | None = None) -> dict[str, Any]:
    """A computer's ``(tenant_id, computer_id)``, in a new tenant unless given."""
    if tenant is None:
        tenant = str(uuid.uuid4())
        _insert(
            conn,
            "tenants",
            {"tenant_id": tenant, "slug": f"po-{tenant[:8]}", "display_name": "po"},
        )
    computer = str(uuid.uuid4())
    _insert(
        conn,
        "computers",
        {
            "computer_id": computer,
            "tenant_id": tenant,
            "identity_hash": uuid.uuid4().hex * 2,
            "kind": "host",
        },
    )
    return {"tenant_id": tenant, "computer_id": computer}


def _row(table: str, owner: dict[str, Any], **columns: Any) -> dict[str, Any]:
    """The smallest accepted row of ``table``, with ``columns`` over it."""
    if table == _COUNTS:
        what = columns.get("what", "listener")
        base = {
            "hour": _T0,
            "what": what,
            "owner_class": "service",
            "n": 1,
            **_COUNT_ROWS.get(what, _COUNT_ROWS["outliver_open"]),
        }
    else:
        base = {
            "boot_id": _BOOT,
            "first_seen_at": _T0,
            "last_seen_at": _T0,
            **(
                {
                    "netns_inode": 4026531840,
                    "address_class": "loopback",
                    "family": "ipv4",
                    "port": 8000,
                    "socket_inode": 2**40,
                    "owner_class": "service",
                }
                if table == _LISTENERS
                else {
                    "pid": 4242,
                    "start_ticks": 2**40,
                    "owner_class": "agent_session",
                    "session_id": _SESSION,
                }
            ),
        }
    return {**owner, **base, **columns}


def _assert_only_refusal(
    conn: Connection, table: str, constraint: str, row: dict[str, Any]
) -> None:
    """``row`` is refused by ``constraint``, and by nothing once it is gone."""
    savepoint = conn.begin_nested()
    with pytest.raises(IntegrityError) as excinfo:
        _insert(conn, table, row)
    savepoint.rollback()
    assert excinfo.value.orig.diag.constraint_name == constraint  # type: ignore[union-attr]
    conn.execute(text(f"ALTER TABLE coord.{table} DROP CONSTRAINT {constraint}"))
    _insert(conn, table, row)


def _assert_duplicate(conn: Connection, table: str, row: dict[str, Any]) -> None:
    savepoint = conn.begin_nested()
    with pytest.raises(IntegrityError) as excinfo:
        _insert(conn, table, row)
    savepoint.rollback()
    expected = f"{_COUNTS}_pkey" if table == _COUNTS else f"uq_{table}_open"
    assert excinfo.value.orig.diag.constraint_name == expected  # type: ignore[union-attr]


def _count(conn: Connection, table: str, owner: dict[str, Any]) -> int:
    return conn.execute(
        text(f"SELECT count(*) FROM coord.{table} WHERE computer_id = :computer_id"),
        owner,
    ).scalar_one()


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


def test_every_statement_is_one_static_literal_in_one_transaction() -> None:
    calls = upgrade_execute_calls(_PATH)
    assert len(calls) == 1 + len(_TABLES) * 2 + len(_INDEXES)
    for call in calls:
        assert call.sql is not None, "every op.execute takes ONE static literal"
        assert call.in_autocommit_block is False, call.sql
        assert "CONCURRENTLY" not in call.sql.upper(), call.sql
        assert not re.search(r"\bDROP\b", call.sql, re.I), call.sql
    # Both directions lock coord.computers, so the wait is bounded first.
    down = upgrade_execute_calls(_PATH, function="downgrade")
    assert len(down) == 1 + len(_TABLES)
    for first in (calls[0], down[0]):
        assert first.sql == "SET LOCAL lock_timeout = '3s'"


# --- real Postgres ---------------------------------------------------------


@pytest.fixture(scope="module")
def db() -> Iterator[Engine]:
    """One database at the revision. Tests roll back whatever they write."""
    admin_url = admin_url_or_skip(fail_in_ci=True)
    with ephemeral_database(admin_url, "procown01") as (engine, url):
        run_alembic(backend_root(), url, "upgrade", _REVISION_ID)
        yield engine


@pytest.fixture
def conn(db: Engine) -> Iterator[Connection]:
    with db.connect() as connection:
        transaction = connection.begin()
        yield connection
        transaction.rollback()


@pytest.mark.parametrize("table", _TABLES)
def test_the_columns_are_the_contract(conn: Connection, table: str) -> None:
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
        {"t": table},
    ).all()
    assert [tuple(r) for r in rows] == list(_COLUMNS[table])


def test_the_keys(db: Engine) -> None:
    for table, key in (
        (_LISTENERS, ("listener_id",)),
        (_OUTLIVERS, ("outliver_id",)),
        (
            _COUNTS,
            (
                "tenant_id",
                "computer_id",
                "hour",
                "what",
                "owner_class",
                "address_class",
                "named",
            ),
        ),
    ):
        primary = constraint_state(db, table, f"{table}_pkey")
        assert primary is not None, table
        assert (primary.kind, primary.columns) == ("p", key), table
        foreign = constraint_state(db, table, f"fk_{table}_computer")
        assert foreign is not None, table
        assert foreign.columns == ("tenant_id", "computer_id"), table
        assert foreign.on_delete == "c", table
        assert (
            "REFERENCES coord.computers(tenant_id, computer_id)" in foreign.definition
        )


def test_the_indexes(db: Engine) -> None:
    for name, (unique, key, predicate) in _INDEXES.items():
        assert index_state(db, name) == (True, unique, predicate), name
        assert f"USING btree {key}" in index_definition(db, name), name


@pytest.mark.parametrize("table", _TABLES)
def test_every_constraint_has_a_refusal_case(conn: Connection, table: str) -> None:
    names = conn.execute(
        text(
            "SELECT constraint_name FROM information_schema.table_constraints"
            " WHERE table_schema = 'coord' AND table_name = :t"
        ),
        {"t": table},
    ).scalars()
    assert {name for name in names if not name.endswith("_not_null")} == {
        f"{table}_pkey",
        f"fk_{table}_computer",
        *(f"ck_{table}_{name}" for t, name, _ in _REFUSALS if t == table),
    }


@pytest.mark.parametrize(("table", "column"), list(_CHECK_TOKENS))
def test_no_vocabulary_holds_a_token_the_contract_does_not_name(
    db: Engine, table: str, column: str
) -> None:
    state = constraint_state(db, table, f"ck_{table}_{column}")
    assert state is not None
    found = set(re.findall(r"'([^']*)'::text", state.definition))
    assert found == set(_CHECK_TOKENS[table, column].split())


@pytest.mark.parametrize(("table", "name", "columns"), _REFUSALS)
def test_a_row_is_refused_by_that_constraint_alone(
    conn: Connection, table: str, name: str, columns: dict[str, Any]
) -> None:
    row = _row(table, _computer(conn), **columns)
    _assert_only_refusal(conn, table, f"ck_{table}_{name}", row)


@pytest.mark.parametrize(("table", "column", "extra", "tokens"), _VOCABULARIES)
def test_every_token_is_accepted(
    conn: Connection, table: str, column: str, extra: dict[str, Any], tokens: str
) -> None:
    for token in tokens.split():
        _insert(conn, table, _row(table, _computer(conn), **{**extra, column: token}))


@pytest.mark.parametrize(
    "name", ["qontinui-runner.service", "a\\x2db@1:2.scope", "web_1", "a" * 255]
)
def test_unit_and_container_names_are_accepted(conn: Connection, name: str) -> None:
    _insert(conn, _LISTENERS, _row(_LISTENERS, _computer(conn), owner_name=name))


@pytest.mark.parametrize(
    ("table", "columns"),
    [
        (_LISTENERS, {"port": 1}),
        (_LISTENERS, {"port": 65535}),
        (_LISTENERS, {"ended_at": _T0, "end_reason": "gone"}),
        (_OUTLIVERS, {"pid": 1}),
        (_OUTLIVERS, {"ended_at": _T0, "end_reason": "gone"}),
        (_COUNTS, {"n": 0}),
    ],
)
def test_the_edge_of_each_range_is_accepted(
    conn: Connection, table: str, columns: dict[str, Any]
) -> None:
    _insert(conn, table, _row(table, _computer(conn), **columns))


def test_a_program_name_is_counted_in_characters(conn: Connection) -> None:
    for program in ("a" * 15, "\u00e9" * 15):
        row = _row(_OUTLIVERS, _computer(conn), program=program)
        _insert(conn, _OUTLIVERS, row)


def test_an_outliver_needs_its_session(conn: Connection) -> None:
    with pytest.raises(IntegrityError, match="session_id"):
        _insert(conn, _OUTLIVERS, _row(_OUTLIVERS, _computer(conn), session_id=None))


@pytest.mark.parametrize(
    ("table", "identity"),
    [
        (
            _LISTENERS,
            {
                "netns_inode": 7,
                "address_class": "every_address",
                "family": "ipv6",
                "port": 8001,
                "socket_inode": 7,
            },
        ),
        (_OUTLIVERS, {"pid": 7, "start_ticks": 7}),
    ],
)
def test_one_open_row_per_identity(
    conn: Connection, table: str, identity: dict[str, Any]
) -> None:
    owner = _computer(conn)
    first = _row(table, owner)
    _insert(conn, table, first)
    _assert_duplicate(conn, table, first)
    # Any one part that differs is another thing; so is the same one after a boot.
    for column, value in {**identity, "boot_id": "another-boot"}.items():
        _insert(conn, table, {**first, column: value})
    # Another computer of the tenant, and another tenant, have rows of their own.
    _insert(conn, table, {**first, **_computer(conn, owner["tenant_id"])})
    _insert(conn, table, {**first, **_computer(conn)})

    # Once it has ended, the same identity may open again, and end again.
    end = text(
        f"UPDATE coord.{table} SET ended_at = :at, end_reason = 'out_of_scope'"
        " WHERE computer_id = :computer_id AND ended_at IS NULL"
    )
    for _ in range(2):
        conn.execute(end, {"at": _T1, **owner})
        _insert(conn, table, first)
        _assert_duplicate(conn, table, first)


def test_a_count_is_one_row_per_hour_and_class(conn: Connection) -> None:
    owner = _computer(conn)
    first = _row(_COUNTS, owner, what="listener")
    _insert(conn, _COUNTS, first)
    _assert_duplicate(conn, _COUNTS, {**first, "n": 9})
    for column, value in {
        "hour": "2027-01-01T11:00:00Z",
        "owner_class": "hidden",
        "address_class": "every_address",
        "named": "no",
    }.items():
        _insert(conn, _COUNTS, {**first, column: value})


def test_a_computer_has_one_row_per_kind_of_reading(conn: Connection) -> None:
    owner = _computer(conn)
    for what in _READINGS:
        row = _row(_COUNTS, owner, what=what)
        # An incomplete first reading: last_complete_at is still NULL.
        _insert(conn, _COUNTS, row)
        _assert_duplicate(
            conn,
            _COUNTS,
            {**row, "last_reading_id": str(uuid.uuid4()), "last_complete_at": _T0},
        )
    _insert(
        conn,
        _COUNTS,
        _row(
            _COUNTS,
            _computer(conn),
            what=_READINGS[0],
            last_complete_at=_T0,
            boot_id=_BOOT,
            booted_at=_T0,
        ),
    )


@pytest.mark.parametrize("table", _TABLES)
def test_rows_belong_to_a_computer_of_their_tenant_and_go_with_it(
    conn: Connection, table: str
) -> None:
    owner, other = _computer(conn), _computer(conn)
    _insert(conn, table, _row(table, owner))
    _insert(conn, table, _row(table, other))
    conn.execute(
        text("DELETE FROM coord.computers WHERE computer_id = :computer_id"), owner
    )
    assert _count(conn, table, owner) == 0
    assert _count(conn, table, other) == 1

    # An existing computer under another tenant's id is refused.
    crossed = {**other, "tenant_id": _computer(conn)["tenant_id"]}
    _assert_only_refusal(conn, table, f"fk_{table}_computer", _row(table, crossed))


def test_downgrade_removes_all_and_a_second_upgrade_is_a_no_op() -> None:
    root = backend_root()
    admin_url = admin_url_or_skip(fail_in_ci=True)
    with ephemeral_database(admin_url, "procown01d") as (engine, url):
        run_alembic(root, url, "upgrade", _REVISION_ID)
        with engine.begin() as conn:
            owner = _computer(conn)
            for table in _TABLES:
                _insert(conn, table, _row(table, owner))
        # Alembic skips an applied revision, so stamp back to run the SQL again.
        run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
        run_alembic(root, url, "upgrade", _REVISION_ID)
        with engine.connect() as conn:
            assert [_count(conn, table, owner) for table in _TABLES] == [1, 1, 1]

        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        for table in _TABLES:
            assert not table_exists(engine, "coord", table), table
        for name in _INDEXES:
            assert not index_exists(engine, name), name
        # The parent's tables and rows are untouched.
        with engine.connect() as conn:
            assert _count(conn, "computers", owner) == 1
