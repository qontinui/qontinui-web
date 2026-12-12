"""Behaviour test for the ``agent_launch_01_agent_launch_dispatches`` revision.

Phase 1.1 of plan
``2026-11-30-an-escalate-review-dispatch-that-never-starts-leaves-an-author-finished-pr-unlanded``.
The revision creates ``coord.agent_launch_dispatches``; its shape is the
contract coord's launch ledger (``agent_launch_ledger.rs``) and the runner's
replay/ack are built against, so this module pins it.

Without a database (always runs): chain wiring and docstring header; every
statement one static ``coord.``-qualified literal with the only DROPs in
``downgrade()``; table, comments and index in ONE transaction.

Against a real Postgres (skipped when none is reachable; a skip proves
nothing, set ``DATABASE_URL``): the declared columns, keys, CHECKs and partial
index; the payload CHECK refuses a ``jwt`` / ``jwt_exp`` top-level key (even
with a JSON null value) and a non-object payload while accepting a nested
``jwt``; a reason without ``refused_at``, an empty kind/source and a negative
``replay_count`` are refused; downgrade removes the table and a re-upgrade
restores it.
"""

from __future__ import annotations

import ast
import json
import re
import sys
import uuid
from collections.abc import Iterator
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    declared_parent_revision_id,
    ephemeral_database,
    index_exists,
    load_revision_module,
    run_alembic,
    table_exists,
    upgrade_execute_calls,
)

_REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(_REPO_ROOT / "scripts" / "ci"))

import check_coord_column_drops as guard  # noqa: E402

_REVISION_ID = "agent_launch_01_agent_launch_dispatches"
_PARENT_REVISION_ID = "controuted_01_gates_continuation_routed_mark"
_REVISION_FILENAME = "agent_launch_01_agent_launch_dispatches.py"

_SCHEMA = "coord"
_TABLE = "agent_launch_dispatches"
_INDEX = "ix_agent_launch_dispatches_pending"
_TIMESTAMPTZ = "timestamp with time zone"

# (name, information_schema data_type, nullable, default substring or None), in
# the contract's declaration order.
_COLUMNS: tuple[tuple[str, str, bool, str | None], ...] = (
    ("agent_id", "uuid", False, None),
    ("tenant_id", "uuid", False, None),
    ("target_device_id", "uuid", False, None),
    ("spawn_kind", "text", False, None),
    ("dispatch_source", "text", False, None),
    ("payload", "jsonb", False, None),
    # NULL = stamped, publish not yet decided; no default (coord sets it).
    ("published_at", _TIMESTAMPTZ, True, None),
    ("consumed_at", _TIMESTAMPTZ, True, None),
    ("refused_at", _TIMESTAMPTZ, True, None),
    ("refused_reason", "text", True, None),
    ("replay_count", "integer", False, "0"),
)

_CONSTRAINT_NAMES = frozenset(
    {
        "agent_launch_dispatches_pkey",
        "ck_agent_launch_dispatches_payload_tokenless",
        "ck_agent_launch_dispatches_spawn_kind_nonempty",
        "ck_agent_launch_dispatches_dispatch_source_nonempty",
        "ck_agent_launch_dispatches_refused_reason",
        "ck_agent_launch_dispatches_replay_count",
        "ck_agent_launch_dispatches_consumed_xor_refused",
    }
)

_UPGRADE_STATEMENTS: tuple[str, ...] = (
    "CREATE TABLE IF NOT EXISTS coord.agent_launch_dispatches (",
    "COMMENT ON TABLE coord.agent_launch_dispatches IS",
    "COMMENT ON COLUMN coord.agent_launch_dispatches.payload IS",
    f"CREATE INDEX IF NOT EXISTS {_INDEX} ON coord.agent_launch_dispatches (",
)

_DOWNGRADE_STATEMENTS: tuple[str, ...] = (
    f"DROP INDEX IF EXISTS coord.{_INDEX}",
    "DROP TABLE IF EXISTS coord.agent_launch_dispatches",
)

_needs_pg = pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason=(
        "Postgres not reachable at the conftest URL. CI provisions a postgres "
        "service; locally, bring one up or set DATABASE_URL."
    ),
)


# ---------------------------------------------------------------------------
# source helpers
# ---------------------------------------------------------------------------


def _revision_path() -> Path:
    return backend_root() / "alembic" / "versions" / _REVISION_FILENAME


def _revision_source() -> str:
    return _revision_path().read_text(encoding="utf-8")


def _revision_module() -> ModuleType:
    return load_revision_module(_revision_path(), f"_test_{_REVISION_ID}")


def _collapsed(sql: str | None) -> str:
    """``sql`` with every whitespace run collapsed to one space."""
    assert sql is not None, "every op.execute takes ONE static string literal"
    return " ".join(sql.split())


# ---------------------------------------------------------------------------
# no database
# ---------------------------------------------------------------------------


def test_revision_ids_are_wired_and_the_parent_is_a_real_revision() -> None:
    module = _revision_module()
    assert module.revision == _REVISION_ID
    assert module.down_revision == _PARENT_REVISION_ID, (
        "a re-point moves down_revision, the docstring's `Revises:` line AND "
        "_PARENT_REVISION_ID in this test together"
    )
    assert (
        declared_parent_revision_id(_revision_source(), _REVISION_FILENAME)
        == _PARENT_REVISION_ID
    ), "the head gate's own parser must read the same parent"
    pattern = re.compile(
        rf'^revision(?:: str)?\s*=\s*["\']{re.escape(_PARENT_REVISION_ID)}["\']', re.M
    )
    parents = [
        f.name
        for f in (backend_root() / "alembic" / "versions").glob("*.py")
        if f.name != _REVISION_FILENAME
        and pattern.search(f.read_text(encoding="utf-8"))
    ]
    assert len(parents) == 1, (
        f"down_revision {_PARENT_REVISION_ID!r} must name exactly one existing "
        f"revision (found {parents})"
    )
    assert module.branch_labels is None
    assert module.depends_on is None


def test_docstring_header_matches_the_identifiers() -> None:
    source = _revision_source()
    assert re.search(rf"^Revision ID: {re.escape(_REVISION_ID)}$", source, re.M)
    assert re.search(rf"^Revises: {re.escape(_PARENT_REVISION_ID)}$", source, re.M)


def test_every_statement_is_static_coord_sql_and_drops_live_in_downgrade() -> None:
    for call in upgrade_execute_calls(_revision_path()):
        sql = _collapsed(call.sql)
        assert " coord." in f" {sql}", sql
        assert not re.search(r"\bDROP\b", sql, re.I), sql
        # No driver placeholder can hide in a static literal.
        assert "%" not in sql and "?" not in sql, sql
    downgrade_calls = upgrade_execute_calls(_revision_path(), function="downgrade")
    assert tuple(_collapsed(c.sql) for c in downgrade_calls) == _DOWNGRADE_STATEMENTS

    scan = guard.scan_source(_revision_source(), _revision_path())
    assert not scan.drops, [(d.table, d.column) for d in scan.drops]
    assert not scan.unresolved, scan.unresolved
    assert not scan.violations, scan.violations


def test_table_comments_and_index_are_built_in_one_transaction() -> None:
    calls = upgrade_execute_calls(_revision_path())
    assert len(calls) == len(_UPGRADE_STATEMENTS), [_collapsed(c.sql) for c in calls]
    for call, head in zip(calls, _UPGRADE_STATEMENTS, strict=True):
        sql = _collapsed(call.sql)
        assert sql.startswith(head), (head, call.sql)
        assert "CONCURRENTLY" not in sql.upper(), sql
        assert call.in_autocommit_block is False, head

    tree = ast.parse(_revision_source())
    upgrade = next(
        n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "upgrade"
    )
    assert not [n for n in ast.walk(upgrade) if isinstance(n, ast.With)]
    attrs = {n.attr for n in ast.walk(tree) if isinstance(n, ast.Attribute)}
    assert "get_bind" not in attrs, "coord's migration classifier rejects bind reads"


def test_the_pending_index_is_partial_on_unconsumed_unrefused_rows() -> None:
    # Mutant killed: dropping the WHERE clause (a full index on every launch
    # ever published) or keying it on tenant instead of the target device.
    index_sql = _collapsed(upgrade_execute_calls(_revision_path())[-1].sql)
    assert index_sql == (
        f"CREATE INDEX IF NOT EXISTS {_INDEX} ON coord.agent_launch_dispatches "
        "(target_device_id) WHERE consumed_at IS NULL AND refused_at IS NULL "
        "AND published_at IS NOT NULL"
    )


_COLUMN_DECL = re.compile(
    r"[(,]\s*([a-z_][a-z0-9_]*)\s+(uuid|text|jsonb|timestamptz|integer|bigint)\b"
)


def _declared_columns(create_sql: str) -> list[str]:
    """The column names the CREATE TABLE literal declares, in order.

    ``--`` comments are stripped BEFORE collapsing, so a column written on the
    line after a comment still follows its separating comma.
    """
    without_comments = re.sub(r"--[^\n]*", "", create_sql)
    return [name for name, _ in _COLUMN_DECL.findall(_collapsed(without_comments))]


def test_the_create_table_declares_exactly_the_contract_columns() -> None:
    # Mutant killed: any column added to (or dropped from) the CREATE TABLE
    # literal -- in particular a `jwt text,` / `token_jti text,` beside the
    # payload (plan D2). The parse reads the revision's SQL, not _COLUMNS.
    create_sql = upgrade_execute_calls(_revision_path())[0].sql
    assert create_sql is not None
    declared = _declared_columns(create_sql)
    assert declared == [c[0] for c in _COLUMNS]
    for forbidden in ("jwt", "jwt_exp", "token", "token_jti"):
        assert forbidden not in declared


def test_the_column_parser_sees_an_injected_token_column() -> None:
    # Proves the test above can fail: the same parser over the real SQL with
    # a `jwt text,` declaration spliced in (after a comment line, the hardest
    # placement) reports it.
    create_sql = upgrade_execute_calls(_revision_path())[0].sql
    assert create_sql is not None
    anchor = "replay_count      integer"
    assert anchor in create_sql
    mutated = create_sql.replace(
        anchor, "-- a planted token\n            jwt text,\n            " + anchor
    )
    assert "jwt" in _declared_columns(mutated)


# ---------------------------------------------------------------------------
# real Postgres
# ---------------------------------------------------------------------------


@pytest.fixture(scope="module")
def launches_db() -> Iterator[Engine]:
    """One ephemeral database upgraded to the revision, shared by the PG tests."""
    if not can_connect(admin_database_url()):
        pytest.skip("Postgres not reachable at the conftest URL")
    with ephemeral_database(admin_database_url(), "alaunch01") as (engine, url):
        run_alembic(backend_root(), url, "upgrade", _REVISION_ID)
        yield engine


_INSERT = text(
    """
    INSERT INTO coord.agent_launch_dispatches
        (agent_id, tenant_id, target_device_id, spawn_kind, dispatch_source,
         payload, published_at, consumed_at, refused_at, refused_reason,
         replay_count)
    VALUES (:a, :t, :d, :spawn_kind, :dispatch_source, CAST(:payload AS jsonb),
            CAST(:published_at AS timestamptz), CAST(:consumed_at AS timestamptz),
            CAST(:refused_at AS timestamptz),
            :refused_reason, :replay_count)
    """
)


def _insert(engine: Engine, **overrides: Any) -> str:
    agent_id = str(uuid.uuid4())
    params: dict[str, Any] = {
        "a": agent_id,
        "t": str(uuid.uuid4()),
        "d": str(uuid.uuid4()),
        "spawn_kind": "escalate_review",
        "dispatch_source": "escalate_review_lane",
        "payload": {"agent_id": agent_id, "worktrees": []},
        "published_at": None,
        "consumed_at": None,
        "refused_at": None,
        "refused_reason": None,
        "replay_count": 0,
    }
    params.update(overrides)
    params["payload"] = json.dumps(params["payload"])
    with engine.begin() as conn:
        conn.execute(_INSERT, params)
    return str(params["a"])


def _violated(engine: Engine, **overrides: Any) -> str:
    with pytest.raises(IntegrityError) as excinfo:
        _insert(engine, **overrides)
    return str(excinfo.value.orig.diag.constraint_name)  # type: ignore[union-attr]


@_needs_pg
def test_upgrade_creates_every_column_in_contract_order(launches_db: Engine) -> None:
    with launches_db.connect() as conn:
        rows = conn.execute(
            text(
                """
                SELECT column_name, data_type, is_nullable, column_default
                  FROM information_schema.columns
                 WHERE table_schema = 'coord' AND table_name = :t
                 ORDER BY ordinal_position
                """
            ),
            {"t": _TABLE},
        ).all()
    assert [r.column_name for r in rows] == [c[0] for c in _COLUMNS]
    for row, (name, data_type, nullable, default) in zip(rows, _COLUMNS, strict=True):
        assert row.data_type == data_type, (name, row)
        assert (row.is_nullable == "YES") is nullable, (name, row)
        if default is None:
            assert row.column_default is None, (name, row)
        else:
            assert default in (row.column_default or ""), (name, row)


@_needs_pg
def test_upgrade_creates_the_keys_partial_index_and_comments(
    launches_db: Engine,
) -> None:
    with launches_db.connect() as conn:
        constraints = {
            r.conname: r.condef
            for r in conn.execute(
                text(
                    """
                    SELECT conname, pg_get_constraintdef(oid) AS condef
                      FROM pg_constraint
                     WHERE conrelid = to_regclass('coord.agent_launch_dispatches')
                    """
                )
            )
        }
        index = conn.execute(
            text(
                """
                SELECT pg_get_indexdef(i.indexrelid) AS indexdef, i.indisvalid
                  FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
                 WHERE c.relname = :name
                """
            ),
            {"name": _INDEX},
        ).one()
        table_comment = conn.execute(
            text(
                "SELECT obj_description("
                "to_regclass('coord.agent_launch_dispatches'), 'pg_class')"
            )
        ).scalar_one()
        payload_comment = conn.execute(
            text(
                """
                SELECT col_description(to_regclass('coord.agent_launch_dispatches'),
                                       a.attnum)
                  FROM pg_attribute a
                 WHERE a.attrelid = to_regclass('coord.agent_launch_dispatches')
                   AND a.attname = 'payload'
                """
            )
        ).scalar_one()

    assert set(constraints) == _CONSTRAINT_NAMES
    assert constraints["agent_launch_dispatches_pkey"] == "PRIMARY KEY (agent_id)"
    assert constraints["ck_agent_launch_dispatches_replay_count"] == (
        "CHECK ((replay_count >= 0))"
    )
    assert index.indisvalid is True
    assert index.indexdef == (
        f"CREATE INDEX {_INDEX} ON coord.agent_launch_dispatches "
        "USING btree (target_device_id) "
        "WHERE ((consumed_at IS NULL) AND (refused_at IS NULL) "
        "AND (published_at IS NOT NULL))"
    )
    assert table_comment and "never carries the agent JWT" in table_comment
    assert payload_comment and "jwt and jwt_exp removed" in payload_comment


@_needs_pg
def test_a_minimal_insert_is_stamped_but_not_yet_published(
    launches_db: Engine,
) -> None:
    # Mutant killed: restoring `published_at NOT NULL DEFAULT now()`, which
    # would make a just-stamped row look published before authorization decides.
    agent_id = _insert(launches_db)
    with launches_db.connect() as conn:
        row = conn.execute(
            text(
                """
                SELECT published_at, consumed_at, refused_at, refused_reason,
                       replay_count
                  FROM coord.agent_launch_dispatches
                 WHERE agent_id = CAST(:a AS uuid)
                """
            ),
            {"a": agent_id},
        ).one()
    assert (row.published_at, row.consumed_at, row.refused_at) == (None, None, None)
    assert (row.refused_reason, row.replay_count) == (None, 0)


_PENDING_FOR_DEVICE = text(
    """
    SELECT agent_id::text AS agent_id
      FROM coord.agent_launch_dispatches
     WHERE target_device_id = CAST(:d AS uuid)
       AND consumed_at IS NULL AND refused_at IS NULL
       AND published_at IS NOT NULL
     ORDER BY agent_id
    """
)


@_needs_pg
def test_only_an_authorized_launch_is_pullable(launches_db: Engine) -> None:
    # The pending read (the index predicate) must not serve a row whose publish
    # authorization has not decided, nor a refused or consumed one.
    device = str(uuid.uuid4())
    stamped = _insert(launches_db, d=device)
    published = _insert(launches_db, d=device, published_at="2026-11-30T00:00:00Z")
    _insert(
        launches_db,
        d=device,
        published_at="2026-11-30T00:00:00Z",
        consumed_at="2026-11-30T00:00:01Z",
    )
    # Published too, so only the refused_at IS NULL term excludes it.
    _insert(
        launches_db,
        d=device,
        published_at="2026-11-30T00:00:00Z",
        refused_at="2026-11-30T00:00:01Z",
    )
    with launches_db.connect() as conn:
        pending = [r.agent_id for r in conn.execute(_PENDING_FOR_DEVICE, {"d": device})]
    assert pending == [published]

    with launches_db.begin() as conn:
        conn.execute(
            text(
                "UPDATE coord.agent_launch_dispatches SET published_at = now() "
                "WHERE agent_id = CAST(:a AS uuid) AND published_at IS NULL"
            ),
            {"a": stamped},
        )
    with launches_db.connect() as conn:
        pending = [r.agent_id for r in conn.execute(_PENDING_FOR_DEVICE, {"d": device})]
    assert pending == sorted([published, stamped])


@_needs_pg
def test_agent_id_is_the_primary_key(launches_db: Engine) -> None:
    agent_id = _insert(launches_db)
    assert _violated(launches_db, a=agent_id) == "agent_launch_dispatches_pkey"


@_needs_pg
@pytest.mark.parametrize(
    "payload",
    [
        {"agent_id": "x", "jwt": "eyJ.secret"},
        {"agent_id": "x", "jwt_exp": 1767225600},
        # A present key with a JSON null is still a token field (D2).
        {"agent_id": "x", "jwt": None},
        ["not", "an", "object"],
    ],
)
def test_the_payload_check_refuses_token_keys_and_non_objects(
    launches_db: Engine, payload: object
) -> None:
    # Mutant killed: a CHECK that tests only `jwt`, or that tests the value
    # (`payload->>'jwt' IS NULL`) and so admits `{"jwt": null}`.
    assert (
        _violated(launches_db, payload=payload)
        == "ck_agent_launch_dispatches_payload_tokenless"
    )


@_needs_pg
def test_the_payload_check_is_top_level_only(launches_db: Engine) -> None:
    # A nested `jwt` (e.g. inside an unrelated sub-object) is not the agent token.
    _insert(launches_db, payload={"agent_id": "x", "context": {"jwt": "n/a"}})


@_needs_pg
@pytest.mark.parametrize(
    ("overrides", "constraint"),
    [
        ({"spawn_kind": ""}, "ck_agent_launch_dispatches_spawn_kind_nonempty"),
        (
            {"dispatch_source": ""},
            "ck_agent_launch_dispatches_dispatch_source_nonempty",
        ),
        (
            {"refused_reason": "spawn-failed"},
            "ck_agent_launch_dispatches_refused_reason",
        ),
        ({"replay_count": -1}, "ck_agent_launch_dispatches_replay_count"),
        # A launch the runner acked as started is not a refusal.
        (
            {
                "consumed_at": "2026-11-30T00:00:00Z",
                "refused_at": "2026-11-30T00:00:01Z",
            },
            "ck_agent_launch_dispatches_consumed_xor_refused",
        ),
    ],
)
def test_each_check_refuses_its_bad_row(
    launches_db: Engine, overrides: dict[str, Any], constraint: str
) -> None:
    assert _violated(launches_db, **overrides) == constraint


@_needs_pg
def test_a_refusal_may_carry_a_reason_or_none(launches_db: Engine) -> None:
    _insert(
        launches_db, refused_at="2026-11-30T00:00:00Z", refused_reason="publish refused"
    )
    _insert(launches_db, refused_at="2026-11-30T00:00:00Z", refused_reason=None)


@_needs_pg
def test_a_consumed_launch_is_accepted_and_a_refusal_stamp_on_it_is_refused(
    launches_db: Engine,
) -> None:
    # Mutant killed: dropping ck_agent_launch_dispatches_consumed_xor_refused,
    # which would let a late spawn-failed turn a started launch into a refusal.
    agent_id = _insert(launches_db, consumed_at="2026-11-30T00:00:00Z")
    with pytest.raises(IntegrityError) as excinfo:
        with launches_db.begin() as conn:
            conn.execute(
                text(
                    "UPDATE coord.agent_launch_dispatches SET refused_at = now() "
                    "WHERE agent_id = CAST(:a AS uuid)"
                ),
                {"a": agent_id},
            )
    assert excinfo.value.orig.diag.constraint_name == (  # type: ignore[union-attr]
        "ck_agent_launch_dispatches_consumed_xor_refused"
    )
    # coord's own guarded stamp is a no-op on a consumed row, not an error.
    with launches_db.begin() as conn:
        updated = conn.execute(
            text(
                "UPDATE coord.agent_launch_dispatches SET refused_at = now() "
                "WHERE agent_id = CAST(:a AS uuid) AND consumed_at IS NULL"
            ),
            {"a": agent_id},
        ).rowcount
    assert updated == 0


_TENANT_ROLES = ("coord_tenant", "coord_tenant_preflight")


@_needs_pg
def test_the_tenant_roles_can_use_the_new_table(launches_db: Engine) -> None:
    """``coordrls_01``'s default privileges must reach the new table, or the
    first tenant-scoped coord write is a ``42501``."""
    with launches_db.connect() as conn:
        for role in _TENANT_ROLES:
            for privilege in ("SELECT", "INSERT", "UPDATE", "DELETE"):
                granted = conn.execute(
                    text("SELECT has_table_privilege(:r, :rel, :p)"),
                    {"r": role, "rel": f"coord.{_TABLE}", "p": privilege},
                ).scalar_one()
                assert granted is True, (role, privilege)


@_needs_pg
def test_downgrade_removes_the_table_and_re_upgrade_restores_it() -> None:
    root = backend_root()
    with ephemeral_database(admin_database_url(), "alaunch01d") as (engine, url):
        run_alembic(root, url, "upgrade", _PARENT_REVISION_ID)
        assert not table_exists(engine, _SCHEMA, _TABLE)
        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert table_exists(engine, _SCHEMA, _TABLE)
        assert index_exists(engine, _INDEX)
        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        assert not table_exists(engine, _SCHEMA, _TABLE)
        assert not index_exists(engine, _INDEX)
        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert table_exists(engine, _SCHEMA, _TABLE)
        assert index_exists(engine, _INDEX)
