"""Schema + behaviour tests for the ``coordrls_03_wave_a_arm`` revision.

Phase 5 (arm half) of plan
``2026-10-15-coord-tenant-isolation-has-no-database-enforcement`` widens wave
A's real policies to ``coord_tenant`` and drops the ``coord_tenant_stage``
pass-through, and adds a guard refusing a tenant-scoped change of
``coord.findings.tenant_id`` (finding ``0c3afdb7``). The contract:

1. **The policies are exactly the armed contract**, per table and command, and
   no pass-through is left; the downgrade restores ``coordrls_02``'s staged
   contract exactly.
2. **Enforcement under ``coord_tenant``**: an unfiltered read returns the
   scoped tenant's literal count, another tenant's rows read 0, an INSERT of
   another tenant's row fails ``42501``, UPDATE / DELETE of them touch nothing,
   and an unscoped checkout reads no tenant rows.
3. **``findings``**: another tenant's ``fleet-infra`` row is readable, a DELETE
   of it affects 0 rows, an UPDATE of it errors ``42501`` — and RE-TENANTING it
   errors ``42501`` under both tenant roles, while the owner may still do it.
4. **Up -> re-run -> down -> up is clean.**

Substrate comes from ``_alembic_harness``: an ephemeral database inside the
test Postgres, skipped when none is reachable. A skip proves nothing — set
``QONTINUI_TEST_PG_DSN`` (or ``QONTINUI_TEST_PG``) to point it at a live
instance.
"""

from __future__ import annotations

import contextlib
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from types import ModuleType

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.exc import DBAPIError

from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    declared_parent_revision_id,
    ephemeral_database,
    load_revision_module,
    run_alembic,
    scalar,
)

_REVISION_ID = "coordrls_03_wave_a_arm"
_PARENT_REVISION_ID = "overlord_06_label_written"
_REVISION_FILENAME = "coordrls_03_wave_a_arm.py"
_STAGE_REVISION_FILENAME = "coordrls_02_wave_a_stage.py"

_TENANT = "coord_tenant"
_PREFLIGHT = "coord_tenant_preflight"
_ROLES = (_TENANT, _PREFLIGHT)

_WAVE_A = (
    "coord.sessions",
    "coord.memory_records",
    "coord.memories",
    "coord.memory_jobs",
    "coord.memory_links",
    "coord.memory_observations",
    "coord.memory_anchor_observations",
    "coord.work_units",
    "coord.findings",
)

_STRICT = (
    "(tenant_id = (NULLIF(current_setting('coord.tenant_id'::text, true), "
    "''::text))::uuid)"
)
_WIDENED = (
    "((tenant_id = (NULLIF(current_setting('coord.tenant_id'::text, true), "
    "''::text))::uuid) OR (scope = 'fleet-infra'::text))"
)

_Policy = tuple[str, str, tuple[str, ...], str, str | None, str | None]


def _shape_policies(table: str, roles: tuple[str, ...]) -> set[_Policy]:
    read = _WIDENED if table == "coord.findings" else _STRICT
    return {
        ("coord_tenant_select", "PERMISSIVE", roles, "SELECT", read, None),
        ("coord_tenant_insert", "PERMISSIVE", roles, "INSERT", None, _STRICT),
        ("coord_tenant_update", "PERMISSIVE", roles, "UPDATE", read, _STRICT),
        ("coord_tenant_delete", "PERMISSIVE", roles, "DELETE", _STRICT, None),
    }


def _armed_policies(table: str) -> set[_Policy]:
    return _shape_policies(table, tuple(sorted(_ROLES)))


def _staged_policies(table: str) -> set[_Policy]:
    """``coordrls_02``'s contract, which the downgrade must restore."""
    return _shape_policies(table, (_PREFLIGHT,)) | {
        ("coord_tenant_stage", "PERMISSIVE", (_TENANT,), "ALL", "true", "true")
    }


def _revision_path(filename: str = _REVISION_FILENAME) -> Path:
    return backend_root() / "alembic" / "versions" / filename


def _revision_source() -> str:
    return _revision_path().read_text(encoding="utf-8")


def _revision_module(name: str, filename: str = _REVISION_FILENAME) -> ModuleType:
    return load_revision_module(_revision_path(filename), f"coordrls_03_{name}")


def _policies(engine: Engine, table: str) -> set[_Policy]:
    schema, name = table.split(".")
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT policyname, permissive, roles::text[], cmd, qual, with_check "
                "FROM pg_policies WHERE schemaname = :s AND tablename = :t"
            ),
            {"s": schema, "t": name},
        ).fetchall()
    return {(r[0], r[1], tuple(sorted(r[2])), r[3], r[4], r[5]) for r in rows}


def _rls_tables(engine: Engine) -> dict[str, tuple[bool, bool]]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                """
                SELECT format('%I.%I', n.nspname, c.relname),
                       c.relrowsecurity, c.relforcerowsecurity
                  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'coord'
                   AND (c.relrowsecurity OR c.relforcerowsecurity)
                """
            )
        ).fetchall()
    return {r[0]: (r[1], r[2]) for r in rows}


def _guard_present(engine: Engine) -> bool:
    value = scalar(
        engine,
        "SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal "
        "AND tgrelid = 'coord.findings'::regclass "
        "AND tgname = 'findings_refuse_retenant'",
    )
    function = scalar(
        engine,
        "SELECT to_regprocedure('coord.findings_refuse_retenant()') IS NOT NULL",
    )
    assert value in (0, 1)
    assert bool(value) == bool(function), "the guard trigger and its function drifted"
    return bool(value)


def _sqlstate(error: DBAPIError) -> str | None:
    return getattr(error.orig, "pgcode", None)


# ---------------------------------------------------------------------------
# Guards — no database, so these never skip.
# ---------------------------------------------------------------------------


def test_the_pinned_parent_matches_the_revisions_down_revision() -> None:
    declared = declared_parent_revision_id(_revision_source(), _REVISION_FILENAME)
    assert declared == _PARENT_REVISION_ID, (
        f"{_REVISION_FILENAME} declares down_revision={declared!r} but this test "
        f"pins {_PARENT_REVISION_ID!r}. Re-point both together, and the "
        f"`Revises:` header in the revision docstring with them."
    )


def test_the_revision_arms_exactly_what_coordrls_02_staged() -> None:
    module = _revision_module("declares")
    staged = _revision_module("stage", _STAGE_REVISION_FILENAME)
    assert module.revision == _REVISION_ID
    assert module.WAVE_A == _WAVE_A
    assert module.WAVE_A == tuple(t for t, _ in staged.WAVE_A)
    assert module.SHAPE_POLICIES == staged.SHAPE_POLICIES
    assert module.STAGE_POLICY == staged.STAGE_POLICY


def test_the_revision_never_forces_row_level_security() -> None:
    assert "FORCE ROW LEVEL" not in _revision_source().upper()


def test_each_table_is_armed_in_one_transaction_of_its_own() -> None:
    """Every widening, then the pass-through's drop, in one ``BEGIN … COMMIT``.

    ``findings``' transaction carries the re-tenant guard BEFORE its policies
    widen, so no committed state has the table armed without the guard.
    """
    sql = run_alembic(
        backend_root(),
        "postgresql://nobody:nothing@127.0.0.1:1/coordrls_03_offline",
        "upgrade",
        f"{_PARENT_REVISION_ID}:{_REVISION_ID}",
        "--sql",
    ).stdout
    statements = [
        chunk.strip()
        for chunk in sql.split("BEGIN; SET LOCAL lock_timeout = '3s';")[1:]
    ]
    assert len(statements) == len(_WAVE_A), sql
    for table, statement in zip(_WAVE_A, statements, strict=True):
        body = statement.split("COMMIT;", 1)[0]
        assert body.count(f"ON {table} TO coord_tenant, coord_tenant_preflight") == 4
        assert body.count("ALTER POLICY") == 4, body
        drop = body.index(f"DROP POLICY IF EXISTS coord_tenant_stage ON {table}")
        assert body.rindex("ALTER POLICY") < drop, body
        if table == "coord.findings":
            lock = body.index("LOCK TABLE coord.findings IN ACCESS EXCLUSIVE MODE")
            trigger = body.index("CREATE TRIGGER findings_refuse_retenant")
            assert lock < trigger < body.index("ALTER POLICY"), body
        else:
            assert "TRIGGER" not in body, body


def test_each_table_is_restaged_in_one_transaction_of_its_own() -> None:
    """The downgrade: pass-through, narrowing and (findings) guard drop in one ``BEGIN … COMMIT``."""
    sql = run_alembic(
        backend_root(),
        "postgresql://nobody:nothing@127.0.0.1:1/coordrls_03_offline",
        "downgrade",
        f"{_REVISION_ID}:{_PARENT_REVISION_ID}",
        "--sql",
    ).stdout
    statements = [
        chunk.strip()
        for chunk in sql.split("BEGIN; SET LOCAL lock_timeout = '3s';")[1:]
    ]
    assert len(statements) == len(_WAVE_A), sql
    for table, statement in zip(reversed(_WAVE_A), statements, strict=True):
        body = statement.split("COMMIT;", 1)[0]
        create = body.index(f"CREATE POLICY coord_tenant_stage ON {table}")
        assert body.count(f"ON {table} TO coord_tenant_preflight") == 4, body
        assert create < body.index("ALTER POLICY"), body
        if table == "coord.findings":
            assert "DROP TRIGGER IF EXISTS findings_refuse_retenant" in body, body
            assert "DROP FUNCTION IF EXISTS coord.findings_refuse_retenant()" in body, (
                body
            )
        else:
            assert "TRIGGER" not in body, body


# ---------------------------------------------------------------------------
# Walks.
# ---------------------------------------------------------------------------


@pytest.fixture(scope="module")
def _admin_url() -> str:
    url = admin_database_url()
    if not can_connect(url):
        pytest.skip(f"no test Postgres reachable at {url}")
    return url


def test_up_rerun_down_up_is_clean(_admin_url: str) -> None:
    with ephemeral_database(_admin_url, "coordrls_03_ud") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        for table in _WAVE_A:
            assert _policies(engine, table) == _staged_policies(table), table
        assert not _guard_present(engine)

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        run_alembic(backend_root(), db_url, "stamp", _PARENT_REVISION_ID)
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        for table in _WAVE_A:
            assert _policies(engine, table) == _armed_policies(table), table
        assert _guard_present(engine)
        assert _rls_tables(engine) == dict.fromkeys(_WAVE_A, (True, False))

        run_alembic(backend_root(), db_url, "downgrade", _PARENT_REVISION_ID)
        # A re-run of the downgrade over its own result is a no-op too.
        run_alembic(backend_root(), db_url, "stamp", _REVISION_ID)
        run_alembic(backend_root(), db_url, "downgrade", _PARENT_REVISION_ID)
        for table in _WAVE_A:
            assert _policies(engine, table) == _staged_policies(table), table
        assert not _guard_present(engine), "the downgrade left the re-tenant guard"
        assert _rls_tables(engine) == dict.fromkeys(_WAVE_A, (True, False))

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        for table in _WAVE_A:
            assert _policies(engine, table) == _armed_policies(table), table
        assert _guard_present(engine)


# ---------------------------------------------------------------------------
# One database upgraded to this revision, seeded with two tenants.
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Seeded:
    engine: Engine
    tenant_a: str
    tenant_b: str
    refs: dict[str, dict[str, str]]


_INSERTS: dict[str, str] = {
    "coord.sessions": (
        "INSERT INTO coord.sessions (tenant_id, device_id, session_kind, intent) "
        "VALUES (:tenant, :device, 'agentic', '{}'::jsonb)"
    ),
    "coord.memory_records": (
        "INSERT INTO coord.memory_records (tenant_id, kind, title, content, content_hash) "
        "VALUES (:tenant, 'fact', 't', 'c', gen_random_uuid()::text)"
    ),
    "coord.memories": (
        "INSERT INTO coord.memories (tenant_id, name, version, content) "
        "VALUES (:tenant, gen_random_uuid()::text, 1, 'c')"
    ),
    "coord.memory_jobs": (
        "INSERT INTO coord.memory_jobs (tenant_id, target_ids, input_texts, input_hash, kind) "
        "VALUES (:tenant, '{}', '[]'::jsonb, gen_random_uuid()::text, 'embedding')"
    ),
    "coord.memory_links": (
        "INSERT INTO coord.memory_links (tenant_id, source_id, target_id, relation) "
        "VALUES (:tenant, :src, :dst, :relation)"
    ),
    "coord.memory_observations": (
        "INSERT INTO coord.memory_observations "
        "(tenant_id, row_count, bytes, embedding_coverage, quota_utilization, drift_class) "
        "VALUES (:tenant, 0, 0, 0, 0, 'none')"
    ),
    "coord.memory_anchor_observations": (
        "INSERT INTO coord.memory_anchor_observations "
        "(tenant_id, anchored_records, fresh, moved, gone, unresolved, distinct_anchors) "
        "VALUES (:tenant, 0, 0, 0, 0, 0, 0)"
    ),
    "coord.work_units": (
        "INSERT INTO coord.work_units (tenant_id, slug, status) "
        "VALUES (:tenant, 'coordrls-03-' || gen_random_uuid()::text, 'proposed')"
    ),
    "coord.findings": (
        "INSERT INTO coord.findings (tenant_id, scope, title, body, expires_at) "
        "VALUES (:tenant, :scope, 't', 'b', now() + interval '1 day')"
    ),
}

_RELATIONS = ("depends_on", "implements", "supersedes", "related")
_ROWS_A = 2
_ROWS_B = 1


def _insert(
    conn: Connection,
    table: str,
    tenant: str,
    refs: dict[str, str],
    scope: str = "tenant",
    n: int = 0,
) -> None:
    params: dict[str, str] = {"tenant": tenant, **refs}
    if table == "coord.findings":
        params["scope"] = scope
    if table == "coord.memory_links":
        params["relation"] = _RELATIONS[n]
    conn.execute(text(_INSERTS[table]), params)


@pytest.fixture(scope="module")
def seeded(_admin_url: str) -> Iterator[Seeded]:
    with ephemeral_database(_admin_url, "coordrls_03_ro") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        refs: dict[str, dict[str, str]] = {}
        tenants: list[str] = []
        with engine.begin() as conn:
            for label in ("a", "b"):
                suffix = uuid.uuid4().hex[:8]
                tenant = str(
                    conn.execute(
                        text(
                            "INSERT INTO coord.tenants (slug, display_name) "
                            "VALUES (:s, :s) RETURNING tenant_id"
                        ),
                        {"s": f"coordrls-03-{label}-{suffix}"},
                    ).scalar_one()
                )
                device = str(
                    conn.execute(
                        text(
                            "INSERT INTO coord.devices (name, hostname, tenant_id) "
                            "VALUES (:n, :n, :t) RETURNING device_id"
                        ),
                        {"n": f"coordrls-03-{label}-{suffix}", "t": tenant},
                    ).scalar_one()
                )
                records = [
                    str(
                        conn.execute(
                            text(
                                "INSERT INTO coord.memory_records "
                                "(tenant_id, kind, title, content, content_hash) "
                                "VALUES (:t, 'fact', 'ref', 'ref', gen_random_uuid()::text) "
                                "RETURNING memory_id"
                            ),
                            {"t": tenant},
                        ).scalar_one()
                    )
                    for _ in range(2)
                ]
                tenants.append(tenant)
                refs[tenant] = {"device": device, "src": records[0], "dst": records[1]}

            tenant_a, tenant_b = tenants
            for table in _WAVE_A:
                for tenant, rows in ((tenant_a, _ROWS_A), (tenant_b, _ROWS_B)):
                    for n in range(rows):
                        _insert(conn, table, tenant, refs[tenant], n=n)
            _insert(
                conn, "coord.findings", tenant_b, refs[tenant_b], scope="fleet-infra"
            )
        yield Seeded(engine=engine, tenant_a=tenant_a, tenant_b=tenant_b, refs=refs)


def _tenant_rows(seeded: Seeded, table: str, tenant: str) -> int:
    value = scalar(
        seeded.engine, f"SELECT count(*) FROM {table} WHERE tenant_id = :t", t=tenant
    )
    assert isinstance(value, int)
    return value


def _tenant_b_rows(table: str) -> str:
    if table == "coord.findings":
        return "tenant_id = :b AND scope <> 'fleet-infra'"
    return "tenant_id = :b"


@contextlib.contextmanager
def _scoped(engine: Engine, role: str, tenant: str) -> Iterator[Connection]:
    """``role`` scoped to ``tenant`` in a transaction that rolls back."""
    with engine.connect() as conn:
        transaction = conn.begin()
        try:
            conn.execute(text(f"SET LOCAL ROLE {role}"))
            conn.execute(
                text("SELECT set_config('coord.tenant_id', :t, true)"), {"t": tenant}
            )
            yield conn
        finally:
            transaction.rollback()


def _count_as(engine: Engine, role: str, tenant: str, sql: str, **params: str) -> int:
    with _scoped(engine, role, tenant) as conn:
        value = conn.execute(text(sql), params).scalar_one()
    assert isinstance(value, int)
    return value


def test_every_policy_matches_the_armed_contract(seeded: Seeded) -> None:
    for table in _WAVE_A:
        assert _policies(seeded.engine, table) == _armed_policies(table), table


def test_the_seed_is_what_the_behaviour_tests_assume(seeded: Seeded) -> None:
    for table in _WAVE_A:
        assert _tenant_rows(seeded, table, seeded.tenant_a) >= _ROWS_A, table
        assert _tenant_rows(seeded, table, seeded.tenant_b) >= _ROWS_B, table


@pytest.mark.parametrize("role", _ROLES)
def test_each_tenant_role_sees_only_its_own_tenant(seeded: Seeded, role: str) -> None:
    for table in _WAVE_A:
        expected = _tenant_rows(seeded, table, seeded.tenant_a)
        if table == "coord.findings":
            expected += 1  # tenant B's fleet-infra broadcast
        seen = _count_as(
            seeded.engine, role, seeded.tenant_a, f"SELECT count(*) FROM {table}"
        )
        seen_b = _count_as(
            seeded.engine,
            role,
            seeded.tenant_a,
            f"SELECT count(*) FROM {table} WHERE {_tenant_b_rows(table)}",
            b=seeded.tenant_b,
        )
        assert seen == expected, f"{role} {table}: saw {seen}, expected {expected}"
        assert seen_b == 0, f"{role} {table}: read {seen_b} of tenant B's rows"


@pytest.mark.parametrize("role", _ROLES)
def test_an_unscoped_tenant_role_sees_no_tenant_rows(seeded: Seeded, role: str) -> None:
    for table in _WAVE_A:
        seen = _count_as(seeded.engine, role, "", f"SELECT count(*) FROM {table}")
        expected = 1 if table == "coord.findings" else 0
        assert seen == expected, f"{role} {table}: an unscoped read saw {seen}"


def test_an_insert_of_another_tenants_row_fails_42501(seeded: Seeded) -> None:
    for table in _WAVE_A:
        with _scoped(seeded.engine, _TENANT, seeded.tenant_a) as conn:
            with pytest.raises(DBAPIError) as caught:
                _insert(
                    conn,
                    table,
                    seeded.tenant_b,
                    seeded.refs[seeded.tenant_b],
                    n=_ROWS_B,
                )
        assert _sqlstate(caught.value) == "42501", (table, str(caught.value))


def test_an_insert_of_its_own_tenants_row_succeeds(seeded: Seeded) -> None:
    """Positive control: the 42501 above is the policy, not a missing grant."""
    for table in _WAVE_A:
        with _scoped(seeded.engine, _TENANT, seeded.tenant_a) as conn:
            _insert(
                conn, table, seeded.tenant_a, seeded.refs[seeded.tenant_a], n=_ROWS_A
            )


def test_update_and_delete_of_another_tenants_rows_touch_nothing(
    seeded: Seeded,
) -> None:
    for table in _WAVE_A:
        b_rows = _tenant_rows(seeded, table, seeded.tenant_b)
        where = _tenant_b_rows(table)
        with _scoped(seeded.engine, _TENANT, seeded.tenant_a) as conn:
            updated = conn.execute(
                text(f"UPDATE {table} SET tenant_id = tenant_id WHERE {where}"),
                {"b": seeded.tenant_b},
            ).rowcount
            deleted = conn.execute(
                text(f"DELETE FROM {table} WHERE {where}"), {"b": seeded.tenant_b}
            ).rowcount
        assert (updated, deleted) == (0, 0), f"{table}: {updated=} {deleted=}"
        assert _tenant_rows(seeded, table, seeded.tenant_b) == b_rows


def test_a_foreign_fleet_infra_finding_is_readable_but_not_writable(
    seeded: Seeded,
) -> None:
    with _scoped(seeded.engine, _TENANT, seeded.tenant_a) as conn:
        deleted = conn.execute(
            text("DELETE FROM coord.findings WHERE scope = 'fleet-infra'")
        ).rowcount
        assert deleted == 0, "a tenant DELETE removed another tenant's broadcast"
        with pytest.raises(DBAPIError) as caught:
            conn.execute(
                text(
                    "UPDATE coord.findings SET title = 'x' WHERE scope = 'fleet-infra'"
                )
            )
    assert _sqlstate(caught.value) == "42501", str(caught.value)


_GUARD_MESSAGE = "a tenant-scoped checkout may not change coord.findings.tenant_id"

#: The two statements by which a tenant role reaches another tenant's
#: fleet-infra finding through the widened ``FOR UPDATE USING`` and moves it.
_RETENANT_STATEMENTS = {
    "update": (
        "UPDATE coord.findings SET tenant_id = :a "
        "WHERE scope = 'fleet-infra' AND tenant_id = :b"
    ),
    "upsert": (
        "INSERT INTO coord.findings (finding_id, tenant_id, scope, title, body, expires_at) "
        "SELECT finding_id, :a, scope, title, body, expires_at FROM coord.findings "
        "WHERE scope = 'fleet-infra' AND tenant_id = :b "
        "ON CONFLICT (finding_id) DO UPDATE SET tenant_id = EXCLUDED.tenant_id"
    ),
}


def _guard_refused(error: DBAPIError) -> bool:
    """True when ``error`` is the guard's own refusal, read from the server's message.

    ``str(error)`` embeds the SQL text, so it cannot tell the guard from a policy.
    """
    diag = getattr(error.orig, "diag", None)
    return getattr(diag, "message_primary", None) == _GUARD_MESSAGE


@pytest.mark.parametrize("statement", sorted(_RETENANT_STATEMENTS))
@pytest.mark.parametrize("role", _ROLES)
def test_a_tenant_cannot_retenant_a_foreign_fleet_infra_finding(
    seeded: Seeded, role: str, statement: str
) -> None:
    """Finding 0c3afdb7: the widened USING plus a strict WITH CHECK admit both without the guard."""
    with _scoped(seeded.engine, role, seeded.tenant_a) as conn:
        visible = conn.execute(
            text(
                "SELECT count(*) FROM coord.findings "
                "WHERE scope = 'fleet-infra' AND tenant_id = :b"
            ),
            {"b": seeded.tenant_b},
        ).scalar_one()
        assert visible == 1, "the statement would have no foreign row to reach"
        with pytest.raises(DBAPIError) as caught:
            conn.execute(
                text(_RETENANT_STATEMENTS[statement]),
                {"a": seeded.tenant_a, "b": seeded.tenant_b},
            )
    assert _sqlstate(caught.value) == "42501", (role, str(caught.value))
    assert _guard_refused(caught.value), f"not the re-tenant guard: {caught.value.orig}"
    owned = scalar(
        seeded.engine,
        "SELECT count(*) FROM coord.findings WHERE scope = 'fleet-infra' AND tenant_id = :b",
        b=seeded.tenant_b,
    )
    assert owned == 1


def test_a_tenant_can_still_update_its_own_findings(seeded: Seeded) -> None:
    """The guard fires on a tenant_id change only, never on an ordinary update."""
    with _scoped(seeded.engine, _TENANT, seeded.tenant_a) as conn:
        updated = conn.execute(
            text(
                "UPDATE coord.findings SET title = 'y', tenant_id = tenant_id "
                "WHERE tenant_id = :a"
            ),
            {"a": seeded.tenant_a},
        ).rowcount
    assert updated == _tenant_rows(seeded, "coord.findings", seeded.tenant_a) > 0


def test_the_owner_can_still_retenant_a_finding(seeded: Seeded) -> None:
    """coord's System scope and web are the owner: the guard does not bind them."""
    with seeded.engine.connect() as conn:
        transaction = conn.begin()
        try:
            moved = conn.execute(
                text(
                    "UPDATE coord.findings SET tenant_id = :a "
                    "WHERE scope = 'fleet-infra' AND tenant_id = :b"
                ),
                {"a": seeded.tenant_a, "b": seeded.tenant_b},
            ).rowcount
        finally:
            transaction.rollback()
    assert moved == 1
