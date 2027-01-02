"""``coord_tenant_fk_02``: a tenant delete RESTRICTs on four tables; offboarding purges them.

Plan ``2026-12-02-tenant-delete-restricts-on-four-coord-tables-with-an-offboarding-purge``
(coord finding ``5f6d8998``). These tests pin the following:

1. After the upgrade the four tenant keys are ``ON DELETE RESTRICT`` and validated.
2. Behaviour as well as declaration. Before the upgrade, deleting a tenant that
   owns a row in each table fails with ``not_null_violation`` (the SET NULL
   action cannot run). After it, the same delete fails with
   ``foreign_key_violation``. ``tenant_offboarding_counts`` names the rows,
   ``tenant_offboarding_purge`` removes exactly that tenant's rows (in batches
   smaller than the row count), and then the delete succeeds.
3. The purge refuses a wrong slug, an unknown tenant and a non-positive batch,
   and never deletes the tenant row itself.
4. A RESTRICT key left ``NOT VALID`` by an interrupted run is validated on the
   retry, a table with no tenant key gets one, and an interrupted downgrade
   (a SET NULL key left ``NOT VALID``) is finished by the retry.
5. A tenant key of a shape the revision never measured refuses the upgrade
   before ANY table is written.
6. A second run changes nothing (the same constraint rows, not rebuilt ones). A downgrade restores SET NULL and drops the
   offboarding objects; a re-upgrade restores RESTRICT.
7. ``PUBLIC`` may EXECUTE neither offboarding object.
8. The purge deletes at most ``batch_size`` rows per statement, and commits each
   batch in its own transaction.
9. Every key statement runs under the 3s ``lock_timeout``, and the revision
   itself resets it to the connection's default, also when it refuses.
10. An orphan row fails VALIDATE: the key stays RESTRICT ``NOT VALID``, and the
    retry validates it once the orphan is gone.

Substrate comes from ``_alembic_harness``: an ephemeral database inside the
test Postgres, skipped when none is reachable (set ``QONTINUI_TEST_PG_DSN``).
"""

from __future__ import annotations

import uuid
from pathlib import Path
from typing import Any

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import event, text
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.exc import DBAPIError

from tests._alembic_harness import (
    admin_url_or_skip,
    backend_root,
    declared_parent_revision_id,
    ephemeral_database,
    load_revision_module,
    run_alembic,
)

_REVISION_ID = "coord_tenant_fk_02_restrict_and_offboarding_purge"
_REVISION_FILENAME = f"{_REVISION_ID}.py"
_TABLES = ("memories", "agent_questions", "agent_worktrees", "agent_logs")
_REF = "FOREIGN KEY (tenant_id) REFERENCES coord.tenants(tenant_id)"
_RESTRICT = f"{_REF} ON DELETE RESTRICT"
_SET_NULL = f"{_REF} ON DELETE SET NULL"


def _revision_path() -> Path:
    return backend_root() / "alembic" / "versions" / _REVISION_FILENAME


# Parsed at runtime, never hardcoded: coord re-points ``down_revision`` at land.
_PARENT_REVISION_ID = declared_parent_revision_id(
    _revision_path().read_text(encoding="utf-8"), _REVISION_FILENAME
)


def test_the_executed_ddl_swaps_each_key_in_one_statement() -> None:
    module = load_revision_module(_revision_path(), "_rev_coord_tenant_fk_02")
    assert module.revision == _REVISION_ID
    assert module.TABLES == _TABLES
    for table in _TABLES:
        key = f"{table}_tenant_id_fkey"
        assert module.key_name(table) == key
        assert module.repoint_sql(table, "r") == (
            f"ALTER TABLE coord.{table} DROP CONSTRAINT {key}, "
            f"ADD CONSTRAINT {key} {_RESTRICT} NOT VALID"
        )
        assert module.validate_sql(table) == (
            f"ALTER TABLE coord.{table} VALIDATE CONSTRAINT {key}"
        )
    # The purge commits between batches, so it must be a PROCEDURE.
    assert "CREATE OR REPLACE PROCEDURE coord.tenant_offboarding_purge" in (
        module.CREATE_PURGE_SQL
    )
    assert "COMMIT;" in module.CREATE_PURGE_SQL
    assert "DELETE FROM coord.tenants" not in module.CREATE_PURGE_SQL
    # A reused ctid slot must never delete another tenant's row.
    assert "WHERE ctid = ANY ($1) AND tenant_id = $2" in module.CREATE_PURGE_SQL


def _exec(engine: Engine, sql: str, params: dict[str, Any] | None = None) -> Any:
    with engine.begin() as conn:
        return conn.execute(text(sql), params or {})


def _call(engine: Engine, sql: str, params: dict[str, Any] | None = None) -> None:
    """CALL outside a transaction block, as the procedure's COMMITs require."""
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
        conn.execute(text(sql), params or {})


def _keys(engine: Engine) -> dict[str, list[tuple[str, str, bool]]]:
    rows = _exec(
        engine,
        """
        SELECT r.relname, c.conname, pg_get_constraintdef(c.oid), c.convalidated
          FROM pg_constraint c
          JOIN pg_class r ON r.oid = c.conrelid
         WHERE r.relnamespace = 'coord'::regnamespace
           AND r.relname = ANY(:tables)
           AND c.contype = 'f'
           AND c.confrelid = 'coord.tenants'::regclass
         ORDER BY r.relname, c.conname
        """,
        {"tables": list(_TABLES)},
    ).fetchall()
    out: dict[str, list[tuple[str, str, bool]]] = {t: [] for t in _TABLES}
    for rel, name, definition, validated in rows:
        out[rel].append((name, definition, validated))
    return out


def _all(definition: str) -> dict[str, list[tuple[str, str, bool]]]:
    return {t: [(f"{t}_tenant_id_fkey", definition, True)] for t in _TABLES}


def _key_oids(engine: Engine) -> list[int]:
    rows = _exec(
        engine,
        """
        SELECT c.oid
          FROM pg_constraint c
          JOIN pg_class r ON r.oid = c.conrelid
         WHERE r.relnamespace = 'coord'::regnamespace
           AND r.relname = ANY(:tables)
           AND c.contype = 'f'
           AND c.confrelid = 'coord.tenants'::regclass
         ORDER BY r.relname
        """,
        {"tables": list(_TABLES)},
    ).fetchall()
    return [r[0] for r in rows]


def _offboarding_objects(engine: Engine) -> set[str]:
    rows = _exec(
        engine,
        "SELECT proname FROM pg_proc WHERE pronamespace = 'coord'::regnamespace "
        "AND proname LIKE 'tenant_offboarding%'",
    ).fetchall()
    return {r[0] for r in rows}


def _insert_tenant(engine: Engine) -> tuple[uuid.UUID, str]:
    tenant = uuid.uuid4()
    slug = f"tenantfk02-{tenant.hex[:8]}"
    _exec(
        engine,
        "INSERT INTO coord.tenants (tenant_id, slug, display_name) "
        "VALUES (:t, :s, 'coord_tenant_fk_02 test tenant')",
        {"t": tenant, "s": slug},
    )
    return tenant, slug


def _seed_rows(engine: Engine, tenant: uuid.UUID, logs: int = 1) -> None:
    """One row in each of the four tables (``logs`` rows in agent_logs)."""
    agent = uuid.uuid4()
    _exec(
        engine,
        "INSERT INTO coord.memories (tenant_id, name, version, content) "
        "VALUES (:t, :n, 1, 'x')",
        {"t": tenant, "n": f"m-{uuid.uuid4().hex[:8]}"},
    )
    _exec(
        engine,
        "INSERT INTO coord.agent_questions (tenant_id, agent_id, question, options) "
        "VALUES (:t, :a, 'q?', '[]'::jsonb)",
        {"t": tenant, "a": agent},
    )
    _exec(
        engine,
        "INSERT INTO coord.agent_worktrees "
        "(tenant_id, agent_id, repo, branch, parent_sha, worktree_path) "
        "VALUES (:t, :a, 'org/repo', :b, 'abc', :p)",
        {"t": tenant, "a": agent, "b": f"b-{agent.hex[:8]}", "p": f"wt/{agent.hex}"},
    )
    for _ in range(logs):
        _exec(
            engine,
            "INSERT INTO coord.agent_logs (tenant_id, agent_id, level, event) "
            "VALUES (:t, :a, 'info', 'test')",
            {"t": tenant, "a": agent},
        )


def _counts(engine: Engine, tenant: uuid.UUID) -> dict[str, int]:
    rows = _exec(
        engine,
        "SELECT table_name, row_count FROM coord.tenant_offboarding_counts(:t)",
        {"t": tenant},
    ).fetchall()
    return {r[0]: r[1] for r in rows}


def _delete_tenant_sqlstate(engine: Engine, tenant: uuid.UUID) -> str | None:
    """Delete the tenant; the SQLSTATE it fails with, or None on success."""
    try:
        _exec(engine, "DELETE FROM coord.tenants WHERE tenant_id = :t", {"t": tenant})
    except DBAPIError as exc:
        return getattr(exc.orig, "pgcode", None)
    return None


def _tenant_exists(engine: Engine, tenant: uuid.UUID) -> bool:
    return bool(
        _exec(
            engine,
            "SELECT EXISTS (SELECT 1 FROM coord.tenants WHERE tenant_id = :t)",
            {"t": tenant},
        ).scalar_one()
    )


def test_a_tenant_delete_restricts_and_the_purge_clears_the_way() -> None:
    admin_url = admin_url_or_skip()
    root = backend_root()
    with ephemeral_database(admin_url, "tenantfk02") as (engine, db_url):
        run_alembic(root, db_url, "upgrade", _PARENT_REVISION_ID)
        assert _keys(engine) == _all(_SET_NULL)

        gone, gone_slug = _insert_tenant(engine)
        kept, _ = _insert_tenant(engine)
        _seed_rows(engine, gone, logs=7)
        _seed_rows(engine, kept, logs=2)

        # Before: the SET NULL action cannot run on a NOT NULL column.
        assert _delete_tenant_sqlstate(engine, gone) == "23502"

        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        assert _keys(engine) == _all(_RESTRICT)
        assert _offboarding_objects(engine) == {
            "tenant_offboarding_counts",
            "tenant_offboarding_purge",
        }

        # After: a refusal that names itself.
        assert _delete_tenant_sqlstate(engine, gone) == "23503"
        assert _counts(engine, gone) == {
            "memories": 1,
            "agent_questions": 1,
            "agent_worktrees": 1,
            "agent_logs": 7,
        }

        # Batches smaller than the row count still purge everything.
        _call(
            engine,
            "CALL coord.tenant_offboarding_purge(:t, :s, 2)",
            {"t": gone, "s": gone_slug},
        )
        assert set(_counts(engine, gone).values()) == {0}
        # The purge never deletes the tenant row, and leaves other tenants alone.
        assert _tenant_exists(engine, gone)
        assert _counts(engine, kept) == {
            "memories": 1,
            "agent_questions": 1,
            "agent_worktrees": 1,
            "agent_logs": 2,
        }

        assert _delete_tenant_sqlstate(engine, gone) is None
        assert not _tenant_exists(engine, gone)

        # Second run: a no-op, not a rebuild (the same constraint rows).
        oids = _key_oids(engine)
        assert len(oids) == len(_TABLES)
        run_alembic(root, db_url, "stamp", _PARENT_REVISION_ID)
        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        assert _keys(engine) == _all(_RESTRICT)
        assert _key_oids(engine) == oids

        # Down restores SET NULL and drops the objects; re-up restores RESTRICT.
        run_alembic(root, db_url, "downgrade", _PARENT_REVISION_ID)
        assert _keys(engine) == _all(_SET_NULL)
        assert _offboarding_objects(engine) == set()
        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        assert _keys(engine) == _all(_RESTRICT)
        assert _counts(engine, kept)["agent_logs"] == 2


@pytest.mark.parametrize(
    ("args", "message"),
    [
        ({"s": "not-the-slug", "b": 100}, "does not match"),
        ({"s": None, "b": 100}, "does not match"),
        ({"b": 0}, "batch size"),
    ],
)
def test_the_purge_refuses_before_it_deletes(
    args: dict[str, Any], message: str
) -> None:
    admin_url = admin_url_or_skip()
    root = backend_root()
    with ephemeral_database(admin_url, "tenantfk02p") as (engine, db_url):
        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        tenant, slug = _insert_tenant(engine)
        _seed_rows(engine, tenant)
        params = {"t": tenant, "s": args.get("s", slug), "b": args["b"]}
        with pytest.raises(DBAPIError, match=message):
            _call(engine, "CALL coord.tenant_offboarding_purge(:t, :s, :b)", params)
        assert set(_counts(engine, tenant).values()) == {1}


def test_the_purge_refuses_an_unknown_tenant() -> None:
    admin_url = admin_url_or_skip()
    root = backend_root()
    with ephemeral_database(admin_url, "tenantfk02u") as (engine, db_url):
        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        with pytest.raises(DBAPIError, match="no tenant"):
            _call(
                engine,
                "CALL coord.tenant_offboarding_purge(:t, 'x')",
                {"t": uuid.uuid4()},
            )


def test_a_restrict_key_left_not_valid_is_validated_on_the_retry() -> None:
    """The interrupted-run state: agent_logs swapped NOT VALID, not validated."""
    admin_url = admin_url_or_skip()
    root = backend_root()
    with ephemeral_database(admin_url, "tenantfk02nv") as (engine, db_url):
        run_alembic(root, db_url, "upgrade", _PARENT_REVISION_ID)
        module = load_revision_module(_revision_path(), "_rev_coord_tenant_fk_02_nv")
        _exec(engine, module.repoint_sql("agent_logs", "r"))
        keys = _keys(engine)
        assert keys["agent_logs"] == [
            ("agent_logs_tenant_id_fkey", _RESTRICT + " NOT VALID", False)
        ]
        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        assert _keys(engine) == _all(_RESTRICT)


def test_a_table_with_no_tenant_key_gets_the_restrict_key() -> None:
    admin_url = admin_url_or_skip()
    root = backend_root()
    with ephemeral_database(admin_url, "tenantfk02nk") as (engine, db_url):
        run_alembic(root, db_url, "upgrade", _PARENT_REVISION_ID)
        _exec(
            engine,
            "ALTER TABLE coord.agent_logs DROP CONSTRAINT agent_logs_tenant_id_fkey",
        )
        assert _keys(engine)["agent_logs"] == []
        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        assert _keys(engine) == _all(_RESTRICT)


def test_an_interrupted_downgrade_is_finished_on_the_retry() -> None:
    """The interrupted-downgrade state: agent_logs swapped back NOT VALID."""
    admin_url = admin_url_or_skip()
    root = backend_root()
    with ephemeral_database(admin_url, "tenantfk02dn") as (engine, db_url):
        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        module = load_revision_module(_revision_path(), "_rev_coord_tenant_fk_02_dn")
        _exec(engine, module.repoint_sql("agent_logs", "n"))
        assert _keys(engine)["agent_logs"] == [
            ("agent_logs_tenant_id_fkey", _SET_NULL + " NOT VALID", False)
        ]
        run_alembic(root, db_url, "downgrade", _PARENT_REVISION_ID)
        assert _keys(engine) == _all(_SET_NULL)
        assert _offboarding_objects(engine) == set()


@pytest.mark.parametrize(
    ("name", "definition"),
    [
        # a second tenant key beside the expected one
        ("agent_logs_tenant_extra_fkey", _SET_NULL),
        # the expected action, but it also cascades updates
        (None, f"{_REF} ON UPDATE CASCADE ON DELETE SET NULL"),
        # an action the revision never moves from
        (None, f"{_REF} ON DELETE CASCADE"),
    ],
)
def test_a_tenant_key_this_revision_never_measured_refuses_before_it_writes(
    name: str | None, definition: str
) -> None:
    admin_url = admin_url_or_skip()
    root = backend_root()
    with ephemeral_database(admin_url, "tenantfk02odd") as (engine, db_url):
        run_alembic(root, db_url, "upgrade", _PARENT_REVISION_ID)
        if name is None:
            # Replace agent_logs' own key with the odd shape.
            name = "agent_logs_tenant_id_fkey"
            _exec(engine, f"ALTER TABLE coord.agent_logs DROP CONSTRAINT {name}")
        _exec(
            engine,
            f"ALTER TABLE coord.agent_logs ADD CONSTRAINT {name} {definition}",
        )
        before = _keys(engine)
        result = run_alembic(
            root, db_url, "upgrade", _REVISION_ID, expect_success=False
        )
        assert result.returncode != 0
        assert "never measured" in result.stderr + result.stdout
        # agent_logs is checked last, yet nothing was written to the other
        # three: the pre-flight reads every table before the first ALTER.
        assert _keys(engine) == before
        assert before["memories"] == [("memories_tenant_id_fkey", _SET_NULL, True)]


def test_public_may_execute_neither_offboarding_object() -> None:
    admin_url = admin_url_or_skip()
    root = backend_root()
    with ephemeral_database(admin_url, "tenantfk02acl") as (engine, db_url):
        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        rows = _exec(
            engine,
            "SELECT p.oid::regprocedure::text, "
            "       has_function_privilege('public', p.oid, 'EXECUTE') "
            "  FROM unnest(ARRAY["
            "       'coord.tenant_offboarding_counts(uuid)', "
            "       'coord.tenant_offboarding_purge(uuid,text,integer)'"
            "       ]::regprocedure[]) AS wanted(oid) "
            "  JOIN pg_proc p ON p.oid = wanted.oid",
        ).fetchall()
        assert {r[0]: r[1] for r in rows} == {
            "coord.tenant_offboarding_counts(uuid)": False,
            "coord.tenant_offboarding_purge(uuid,text,integer)": False,
        }


def test_the_purge_deletes_and_commits_one_batch_at_a_time() -> None:
    admin_url = admin_url_or_skip()
    root = backend_root()
    with ephemeral_database(admin_url, "tenantfk02b") as (engine, db_url):
        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        tenant, slug = _insert_tenant(engine)
        _seed_rows(engine, tenant, logs=7)

        # One row per DELETE statement: how many rows it took, and in which
        # transaction.
        _exec(
            engine,
            "CREATE TABLE coord.test_purge_batches "
            "(id bigserial PRIMARY KEY, deleted bigint, xid bigint)",
        )
        _exec(
            engine,
            """
            CREATE FUNCTION coord.test_record_purge_batch() RETURNS trigger
            LANGUAGE plpgsql AS $fn$
            BEGIN
                INSERT INTO coord.test_purge_batches (deleted, xid)
                SELECT count(*), txid_current() FROM gone;
                RETURN NULL;
            END
            $fn$
            """,
        )
        _exec(
            engine,
            "CREATE TRIGGER record_purge_batch AFTER DELETE ON coord.agent_logs "
            "REFERENCING OLD TABLE AS gone FOR EACH STATEMENT "
            "EXECUTE FUNCTION coord.test_record_purge_batch()",
        )

        _call(
            engine,
            "CALL coord.tenant_offboarding_purge(:t, :s, 3)",
            {"t": tenant, "s": slug},
        )
        batches = _exec(
            engine, "SELECT deleted, xid FROM coord.test_purge_batches ORDER BY id"
        ).fetchall()
        assert [b[0] for b in batches] == [3, 3, 1]
        assert len({b[1] for b in batches}) == 3
        assert set(_counts(engine, tenant).values()) == {0}


def _lock_timeout(conn: Connection) -> str:
    return str(conn.execute(text("SHOW lock_timeout")).scalar_one())


def _run_step_recording_lock_timeout(
    engine: Engine, step: str, *, refuses: str | None = None
) -> tuple[list[tuple[str, str]], str, str]:
    """Run the revision's ``step`` directly, on one connection.

    Returns ``(statement, lock_timeout in force)`` for each ALTER TABLE, then
    the connection's ``lock_timeout`` before and after the step. Not through
    ``run_alembic``: ``alembic/env.py`` resets the setting after every revision,
    which would hide a revision that does not.
    """
    module = load_revision_module(_revision_path(), f"_rev_coord_tenant_fk_02_{step}")
    seen: list[tuple[str, str]] = []

    def record(
        _conn: Any, cursor: Any, statement: str, _params: Any, _ctx: Any, _many: bool
    ) -> None:
        if statement.startswith("ALTER TABLE"):
            with cursor.connection.cursor() as probe:
                probe.execute("SHOW lock_timeout")
                seen.append((statement, probe.fetchone()[0]))

    with engine.connect() as conn:
        before = _lock_timeout(conn)
        conn.rollback()
        event.listen(conn, "before_cursor_execute", record)
        context = MigrationContext.configure(conn)
        with Operations.context(context):
            if refuses is None:
                with context.begin_transaction():
                    getattr(module, step)()
            else:
                with pytest.raises(RuntimeError, match=refuses):
                    with context.begin_transaction():
                        getattr(module, step)()
        return seen, before, _lock_timeout(conn)


def test_every_key_statement_runs_under_the_lock_timeout_and_it_is_reset() -> None:
    admin_url = admin_url_or_skip()
    root = backend_root()
    with ephemeral_database(admin_url, "tenantfk02lt") as (engine, db_url):
        run_alembic(root, db_url, "upgrade", _PARENT_REVISION_ID)
        # A default of its own, so that a RESET differs from `SET lock_timeout = 0`.
        _exec(
            engine, f"ALTER DATABASE \"{engine.url.database}\" SET lock_timeout = '7s'"
        )
        engine.dispose()
        module = load_revision_module(_revision_path(), "_rev_coord_tenant_fk_02_lt")
        for step, action in (("upgrade", "r"), ("downgrade", "n")):
            seen, before, after = _run_step_recording_lock_timeout(engine, step)
            assert seen == [
                (statement, "3s")
                for table in _TABLES
                for statement in (
                    module.repoint_sql(table, action),
                    module.validate_sql(table),
                )
            ]
            assert (before, after) == ("7s", "7s")

        # A refusal leaves through the same reset.
        _exec(
            engine,
            "ALTER TABLE coord.agent_logs DROP CONSTRAINT agent_logs_tenant_id_fkey, "
            f"ADD CONSTRAINT agent_logs_tenant_id_fkey {_REF} ON DELETE CASCADE",
        )
        seen, before, after = _run_step_recording_lock_timeout(
            engine, "upgrade", refuses="never measured"
        )
        assert seen == []
        assert (before, after) == ("7s", "7s")


def test_an_orphan_row_fails_validate_and_the_retry_finishes() -> None:
    admin_url = admin_url_or_skip()
    root = backend_root()
    with ephemeral_database(admin_url, "tenantfk02or") as (engine, db_url):
        run_alembic(root, db_url, "upgrade", _PARENT_REVISION_ID)
        _exec(
            engine,
            "ALTER TABLE coord.agent_logs DROP CONSTRAINT agent_logs_tenant_id_fkey",
        )
        orphan = {"t": uuid.uuid4(), "a": uuid.uuid4()}
        _exec(
            engine,
            "INSERT INTO coord.agent_logs (tenant_id, agent_id, level, event) "
            "VALUES (:t, :a, 'info', 'orphan')",
            orphan,
        )

        result = run_alembic(
            root, db_url, "upgrade", _REVISION_ID, expect_success=False
        )
        assert "ForeignKeyViolation" in result.stderr
        # agent_logs comes last: the other three are finished, its own key is in
        # place but not validated, and the revision is not recorded as applied.
        expected = _all(_RESTRICT)
        expected["agent_logs"] = [
            ("agent_logs_tenant_id_fkey", _RESTRICT + " NOT VALID", False)
        ]
        assert _keys(engine) == expected
        assert _offboarding_objects(engine) == set()

        _exec(engine, "DELETE FROM coord.agent_logs WHERE tenant_id = :t", orphan)
        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        assert _keys(engine) == _all(_RESTRICT)
