"""Schema + behaviour tests for the ``coordrls_02_wave_a_stage`` revision.

Phase 5 (stage half) of plan
``2026-10-15-coord-tenant-isolation-has-no-database-enforcement`` puts wave A's
real row-level-security policies in place ``TO coord_tenant_preflight`` only,
admits ``coord_tenant`` through a ``USING (true)`` pass-through, enables
row-level security on the nine tables, and adds the ``system_only``
``coord.rls_canary_runs`` ledger. A passing ``upgrade`` shows none of that, so
these are the contract:

1. **The policies are exactly the contract**, per table and per command: names,
   roles, command, ``qual`` and ``with_check``, compared with the catalog's own
   rendering as literals. coord's oracle (``db_scope/table_shapes.rs``) and the
   coord canary are written against these names and shapes.
2. **Row-level security is ON and not FORCED** on exactly the nine tables: the
   owner — every connection today — must stay unfiltered (plan D1).
3. **Nothing a tenant sees changes**: under ``coord_tenant`` every row of both
   tenants is still visible (the pass-through).
4. **The preview role is filtered**: under ``coord_tenant_preflight`` only the
   scoped tenant's rows are visible, plus ``findings``' ``fleet-infra`` rows;
   an INSERT of another tenant's row fails ``42501``; UPDATE / DELETE of
   another tenant's rows touch nothing, and an UPDATE of a foreign
   ``fleet-infra`` finding errors (strict ``WITH CHECK``).
5. **The canary ledger is system_only**, its sequence included, although
   ``coordrls_01``'s default privileges grant every new coord table to both
   roles.
6. **Up -> down -> up is clean**, and a re-run of the upgrade is a no-op.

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

# Pinned rather than "head" so a later revision cannot change what this walks.
# MUST equal the revision's own down_revision (the first test enforces it).
_REVISION_ID = "coordrls_02_wave_a_stage"
_PARENT_REVISION_ID = "livehead_01"
_REVISION_FILENAME = "coordrls_02_wave_a_stage.py"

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
_STRICT_TABLES = tuple(t for t in _WAVE_A if t != "coord.findings")
_CANARY = "coord.rls_canary_runs"
_CANARY_SEQUENCE = "coord.rls_canary_runs_id_seq"

# The predicates as PostgreSQL 16 renders them in pg_policies.
_STRICT = (
    "(tenant_id = (NULLIF(current_setting('coord.tenant_id'::text, true), "
    "''::text))::uuid)"
)
_WIDENED = (
    "((tenant_id = (NULLIF(current_setting('coord.tenant_id'::text, true), "
    "''::text))::uuid) OR (scope = 'fleet-infra'::text))"
)


def _expected_policies(
    table: str,
) -> set[tuple[str, str, tuple[str, ...], str, str | None, str | None]]:
    """``(policyname, permissive, roles, cmd, qual, with_check)`` for ``table``."""
    read = _WIDENED if table == "coord.findings" else _STRICT
    preflight = (_PREFLIGHT,)
    return {
        ("coord_tenant_select", "PERMISSIVE", preflight, "SELECT", read, None),
        ("coord_tenant_insert", "PERMISSIVE", preflight, "INSERT", None, _STRICT),
        ("coord_tenant_update", "PERMISSIVE", preflight, "UPDATE", read, _STRICT),
        ("coord_tenant_delete", "PERMISSIVE", preflight, "DELETE", _STRICT, None),
        ("coord_tenant_stage", "PERMISSIVE", (_TENANT,), "ALL", "true", "true"),
    }


def _revision_path() -> Path:
    return backend_root() / "alembic" / "versions" / _REVISION_FILENAME


def _revision_source() -> str:
    return _revision_path().read_text(encoding="utf-8")


def _revision_module(name: str) -> ModuleType:
    return load_revision_module(_revision_path(), f"coordrls_02_{name}")


# ---------------------------------------------------------------------------
# Catalog reads.
# ---------------------------------------------------------------------------


def _policies(
    engine: Engine, table: str
) -> set[tuple[str, str, tuple[str, ...], str, str | None, str | None]]:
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
    """Every coord table with RLS enabled or forced: ``(relrowsecurity, relforcerowsecurity)``."""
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


def _coord_policy_count(engine: Engine) -> int:
    value = scalar(
        engine, "SELECT count(*) FROM pg_policies WHERE schemaname = 'coord'"
    )
    assert isinstance(value, int)
    return value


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


def test_the_revision_declares_what_this_test_pins() -> None:
    module = _revision_module("declares")
    assert module.revision == _REVISION_ID
    assert tuple(t for t, _ in module.WAVE_A) == _WAVE_A
    shapes = dict(module.WAVE_A)
    assert shapes["coord.findings"] == "tenant_or_column"
    assert {shapes[t] for t in _STRICT_TABLES} == {"strict"}
    assert module.CANARY_TABLE == _CANARY


def test_the_revision_never_forces_row_level_security() -> None:
    """The owner must stay unfiltered (plan D1): no FORCE anywhere."""
    assert "FORCE ROW LEVEL" not in _revision_source().upper()


def test_each_table_is_staged_in_one_transaction_of_its_own() -> None:
    """Rendered offline, each table's statement is ``BEGIN; lock_timeout; …; ENABLE …; COMMIT;``.

    Policies first and ENABLE last in the same transaction: an ENABLE without
    the ``coord_tenant`` policy beside it is a default-deny window (plan D5).
    """
    sql = run_alembic(
        backend_root(),
        "postgresql://nobody:nothing@127.0.0.1:1/coordrls_02_offline",
        "upgrade",
        f"{_PARENT_REVISION_ID}:{_REVISION_ID}",
        "--sql",
    ).stdout
    lines = [line.strip() for line in sql.splitlines()]
    for table in _WAVE_A:
        mine = [
            line
            for line in lines
            if line.startswith("BEGIN; SET LOCAL lock_timeout = '3s';")
            and "ENABLE ROW LEVEL SECURITY" in line
            and f"ALTER TABLE {table} ENABLE" in line
        ]
        assert len(mine) == 1, f"{table}: expected one staging transaction in:\n{sql}"
        statement = mine[0]
        assert statement.endswith(
            f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY; COMMIT;"
        )
        assert statement.count("CREATE POLICY") == 5, statement
        assert statement.count("DROP POLICY IF EXISTS") == 5, statement
        # Every drop, then every create, then the ENABLE — nothing enabled early.
        last_drop = statement.rindex("DROP POLICY IF EXISTS")
        first_create = statement.index("CREATE POLICY")
        last_create = statement.rindex("CREATE POLICY")
        enable = statement.index("ENABLE ROW LEVEL SECURITY")
        assert last_drop < first_create < last_create < enable, statement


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
    with ephemeral_database(_admin_url, "coordrls_02_ud") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        assert _coord_policy_count(engine) == 0
        assert _rls_tables(engine) == {}

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        # A re-run over its own result is a no-op, not an error.
        run_alembic(backend_root(), db_url, "stamp", _PARENT_REVISION_ID)
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        assert _coord_policy_count(engine) == 5 * len(_WAVE_A)
        assert set(_rls_tables(engine)) == set(_WAVE_A)

        run_alembic(backend_root(), db_url, "downgrade", _PARENT_REVISION_ID)
        assert _coord_policy_count(engine) == 0, "the downgrade left coord policies"
        assert _rls_tables(engine) == {}, "the downgrade left row-level security on"
        assert scalar(engine, "SELECT to_regclass(:t) IS NULL", t=_CANARY)
        assert scalar(engine, "SELECT to_regclass(:t) IS NULL", t=_CANARY_SEQUENCE)

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        for table in _WAVE_A:
            assert _policies(engine, table) == _expected_policies(table), table
        assert set(_rls_tables(engine)) == set(_WAVE_A)
        assert scalar(engine, "SELECT to_regclass(:t) IS NOT NULL", t=_CANARY)


# ---------------------------------------------------------------------------
# One database upgraded to this revision, seeded with two tenants.
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Seeded:
    engine: Engine
    tenant_a: str
    tenant_b: str
    #: Per tenant, the ids an INSERT template needs: device, two memory records.
    refs: dict[str, dict[str, str]]


#: One row of each wave-A table for ``:tenant``. ``findings`` takes ``:scope``.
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
        "VALUES (:tenant, 'coordrls-02-' || gen_random_uuid()::text, 'proposed')"
    ),
    "coord.findings": (
        "INSERT INTO coord.findings (tenant_id, scope, title, body, expires_at) "
        "VALUES (:tenant, :scope, 't', 'b', now() + interval '1 day')"
    ),
}

#: ``memory_links`` is unique on (tenant, source, target, relation), and every
#: link a tenant gets joins the same two records, so the n-th insert takes the
#: n-th relation.
_RELATIONS = ("depends_on", "implements", "supersedes", "related")

#: Rows seeded per tenant in every wave-A table (``findings``: ``tenant``-scoped).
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
    """The ``n``-th row of ``table`` for ``tenant`` (``n`` keeps links distinct)."""
    params: dict[str, str] = {"tenant": tenant, **refs}
    if table == "coord.findings":
        params["scope"] = scope
    if table == "coord.memory_links":
        params["relation"] = _RELATIONS[n]
    conn.execute(text(_INSERTS[table]), params)


@pytest.fixture(scope="module")
def seeded(_admin_url: str) -> Iterator[Seeded]:
    with ephemeral_database(_admin_url, "coordrls_02_ro") as (engine, db_url):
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
                        {"s": f"coordrls-02-{label}-{suffix}"},
                    ).scalar_one()
                )
                device = str(
                    conn.execute(
                        text(
                            "INSERT INTO coord.devices (name, hostname, tenant_id) "
                            "VALUES (:n, :n, :t) RETURNING device_id"
                        ),
                        {"n": f"coordrls-02-{label}-{suffix}", "t": tenant},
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
            # Tenant B's fleet-infra broadcast, which every tenant reads.
            _insert(
                conn, "coord.findings", tenant_b, refs[tenant_b], scope="fleet-infra"
            )
        yield Seeded(engine=engine, tenant_a=tenant_a, tenant_b=tenant_b, refs=refs)


def _tenant_rows(seeded: Seeded, table: str, tenant: str) -> int:
    """Rows of ``table`` owned by ``tenant``, read as the (unfiltered) owner."""
    value = scalar(
        seeded.engine, f"SELECT count(*) FROM {table} WHERE tenant_id = :t", t=tenant
    )
    assert isinstance(value, int)
    return value


def _tenant_b_rows(table: str) -> str:
    """Tenant B's rows no policy arm admits to another tenant (``:b`` bound)."""
    if table == "coord.findings":
        return "tenant_id = :b AND scope <> 'fleet-infra'"
    return "tenant_id = :b"


@contextlib.contextmanager
def _scoped(engine: Engine, role: str, tenant: str) -> Iterator[Connection]:
    """A connection acting as ``role`` scoped to ``tenant``, in a transaction that rolls back.

    ``SET LOCAL ROLE`` and a transaction-local GUC, so nothing leaks into the
    pool, and every write a test makes is undone.
    """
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


def test_every_policy_matches_the_contract(seeded: Seeded) -> None:
    for table in _WAVE_A:
        assert _policies(seeded.engine, table) == _expected_policies(table), table


def test_rls_is_on_and_not_forced_on_exactly_wave_a(seeded: Seeded) -> None:
    assert _rls_tables(seeded.engine) == dict.fromkeys(_WAVE_A, (True, False))


def test_the_seed_is_what_the_behaviour_tests_assume(seeded: Seeded) -> None:
    """Non-vacuous: both tenants hold rows in every table, as the owner reads them."""
    for table in _WAVE_A:
        assert _tenant_rows(seeded, table, seeded.tenant_a) >= _ROWS_A, table
        assert _tenant_rows(seeded, table, seeded.tenant_b) >= _ROWS_B, table


def test_the_tenant_role_still_sees_every_row(seeded: Seeded) -> None:
    """The pass-through: what coord_tenant sees is exactly what the owner sees."""
    for table in _WAVE_A:
        owner_total = scalar(seeded.engine, f"SELECT count(*) FROM {table}")
        seen = _count_as(
            seeded.engine, _TENANT, seeded.tenant_a, f"SELECT count(*) FROM {table}"
        )
        seen_b = _count_as(
            seeded.engine,
            _TENANT,
            seeded.tenant_a,
            f"SELECT count(*) FROM {table} WHERE tenant_id = :b",
            b=seeded.tenant_b,
        )
        assert seen == owner_total, f"{table}: coord_tenant saw {seen} of {owner_total}"
        assert seen_b == _tenant_rows(seeded, table, seeded.tenant_b) > 0, table


def test_the_preflight_role_sees_only_its_own_tenant(seeded: Seeded) -> None:
    for table in _WAVE_A:
        expected = _tenant_rows(seeded, table, seeded.tenant_a)
        if table == "coord.findings":
            # Plus every OTHER tenant's fleet-infra broadcast.
            foreign_broadcasts = scalar(
                seeded.engine,
                "SELECT count(*) FROM coord.findings "
                "WHERE scope = 'fleet-infra' AND tenant_id <> :a",
                a=seeded.tenant_a,
            )
            assert foreign_broadcasts == 1
            expected += 1
        seen = _count_as(
            seeded.engine, _PREFLIGHT, seeded.tenant_a, f"SELECT count(*) FROM {table}"
        )
        seen_b = _count_as(
            seeded.engine,
            _PREFLIGHT,
            seeded.tenant_a,
            f"SELECT count(*) FROM {table} WHERE {_tenant_b_rows(table)}",
            b=seeded.tenant_b,
        )
        assert seen == expected, f"{table}: preflight saw {seen}, expected {expected}"
        assert seen_b == 0, f"{table}: preflight read {seen_b} of tenant B's rows"


def test_the_preflight_role_with_no_tenant_sees_no_tenant_rows(seeded: Seeded) -> None:
    for table in _WAVE_A:
        seen = _count_as(seeded.engine, _PREFLIGHT, "", f"SELECT count(*) FROM {table}")
        expected = 1 if table == "coord.findings" else 0  # B's fleet-infra row
        assert seen == expected, f"{table}: an unscoped preflight read saw {seen}"


def test_a_preflight_insert_of_another_tenants_row_fails_42501(seeded: Seeded) -> None:
    for table in _WAVE_A:
        with _scoped(seeded.engine, _PREFLIGHT, seeded.tenant_a) as conn:
            with pytest.raises(DBAPIError) as caught:
                _insert(
                    conn,
                    table,
                    seeded.tenant_b,
                    seeded.refs[seeded.tenant_b],
                    n=_ROWS_B,
                )
        assert _sqlstate(caught.value) == "42501", (table, str(caught.value))


def test_a_preflight_insert_of_its_own_tenants_row_succeeds(seeded: Seeded) -> None:
    """The positive control: the 42501 above is the policy, not a missing grant."""
    for table in _WAVE_A:
        with _scoped(seeded.engine, _PREFLIGHT, seeded.tenant_a) as conn:
            _insert(
                conn, table, seeded.tenant_a, seeded.refs[seeded.tenant_a], n=_ROWS_A
            )


def test_preflight_update_and_delete_of_another_tenants_rows_touch_nothing(
    seeded: Seeded,
) -> None:
    for table in _WAVE_A:
        b_rows = _tenant_rows(seeded, table, seeded.tenant_b)
        where = _tenant_b_rows(table)
        with _scoped(seeded.engine, _PREFLIGHT, seeded.tenant_a) as conn:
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
    """``tenant_or_column``: the widened read arm never widens a write (plan fact 16)."""
    with _scoped(seeded.engine, _PREFLIGHT, seeded.tenant_a) as conn:
        deleted = conn.execute(
            text("DELETE FROM coord.findings WHERE scope = 'fleet-infra'")
        ).rowcount
        assert deleted == 0, "a preflight DELETE removed another tenant's broadcast"
        with pytest.raises(DBAPIError) as caught:
            conn.execute(
                text(
                    "UPDATE coord.findings SET title = 'x' WHERE scope = 'fleet-infra'"
                )
            )
    assert _sqlstate(caught.value) == "42501", str(caught.value)


def test_the_canary_ledger_is_system_only(seeded: Seeded) -> None:
    with seeded.engine.connect() as conn:
        for role in _ROLES:
            for privilege in (
                "SELECT",
                "INSERT",
                "UPDATE",
                "DELETE",
                "TRUNCATE",
                "REFERENCES",
                "TRIGGER",
            ):
                assert not conn.execute(
                    text("SELECT has_table_privilege(:r, :t, :p)"),
                    {"r": role, "t": _CANARY, "p": privilege},
                ).scalar_one(), f"{role} holds {privilege} on {_CANARY}"
            for privilege in ("USAGE", "SELECT", "UPDATE"):
                assert not conn.execute(
                    text("SELECT has_sequence_privilege(:r, :s, :p)"),
                    {"r": role, "s": _CANARY_SEQUENCE, "p": privilege},
                ).scalar_one(), f"{role} holds {privilege} on {_CANARY_SEQUENCE}"
    for role in _ROLES:
        with _scoped(seeded.engine, role, seeded.tenant_a) as conn:
            with pytest.raises(DBAPIError) as caught:
                conn.execute(text(f"SELECT count(*) FROM {_CANARY}"))
        assert _sqlstate(caught.value) == "42501", (role, str(caught.value))


def test_the_canary_ledger_has_its_columns_and_index(seeded: Seeded) -> None:
    with seeded.engine.connect() as conn:
        columns = conn.execute(
            text(
                """
                SELECT column_name, data_type, is_nullable, coalesce(column_default, '')
                  FROM information_schema.columns
                 WHERE table_schema = 'coord' AND table_name = 'rls_canary_runs'
                 ORDER BY ordinal_position
                """
            )
        ).fetchall()
        index = conn.execute(
            text(
                "SELECT indexdef FROM pg_indexes WHERE schemaname = 'coord' "
                "AND indexname = 'rls_canary_runs_ran_at_idx'"
            )
        ).scalar_one()
    assert [tuple(c) for c in columns] == [
        ("id", "bigint", "NO", "nextval('coord.rls_canary_runs_id_seq'::regclass)"),
        ("ran_at", "timestamp with time zone", "NO", "now()"),
        ("fleet_min_level", "text", "NO", ""),
        ("tables_expected", "integer", "NO", ""),
        ("tables_nonempty", "integer", "NO", ""),
        ("tables_conclusive", "integer", "NO", ""),
        ("leaks", "integer", "NO", ""),
        ("positive_control_failures", "integer", "NO", ""),
        ("inconclusive", "integer", "NO", ""),
        ("detail", "jsonb", "NO", "'{}'::jsonb"),
    ]
    assert index == (
        "CREATE INDEX rls_canary_runs_ran_at_idx ON coord.rls_canary_runs "
        "USING btree (ran_at DESC)"
    )
