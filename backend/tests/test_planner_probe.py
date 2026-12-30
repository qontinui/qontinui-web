"""The contract of ``_planner_probe``, and the PostgreSQL behaviour it rests on.

Every database test runs on one pinned backend (``pool_size=1``), because the
question is always what a probe leaves behind on the connection the next
statement gets.
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import column, create_engine, select, table, text
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.exc import DBAPIError

from tests import _planner_probe
from tests._alembic_harness import (
    admin_url_or_skip,
    ephemeral_database,
    index_oid,
    index_state,
    invalidate_index,
    is_superuser,
    table_indexes,
)
from tests._planner_probe import explain, plan_text, prepared, query, top_buffers

_TABLE = "t"
_PARTIAL = "t_partial"
_BY_K = "SELECT id FROM coord.t WHERE k = 'x'"
_BY_K_BOUND = "SELECT id FROM coord.t WHERE k = $1"

_SCHEMA = """
CREATE SCHEMA coord;
CREATE TABLE coord.t (id int PRIMARY KEY, k text NOT NULL, u int UNIQUE, v int);
INSERT INTO coord.t SELECT n, CASE WHEN n % 50 = 0 THEN 'x' ELSE 'y' END, n, n % 7
  FROM generate_series(1, 2000) AS n;
CREATE INDEX t_partial ON coord.t (id) WHERE k = 'x';
CREATE TABLE coord.three (id int PRIMARY KEY, a int, b int, c int, u int UNIQUE);
INSERT INTO coord.three SELECT n, n, n, n, n FROM generate_series(1, 500) AS n;
CREATE INDEX three_a ON coord.three (a);
CREATE INDEX three_b ON coord.three (b);
CREATE INDEX three_c ON coord.three (c);
CREATE TABLE coord.pair (id int PRIMARY KEY, a int, b int, u int UNIQUE);
CREATE INDEX pair_a ON coord.pair (a);
CREATE INDEX pair_b ON coord.pair (b);
CREATE SCHEMA other;
CREATE TABLE other.t (id int PRIMARY KEY, a int);
CREATE INDEX t_a ON other.t (a);
CREATE INDEX t_a2 ON other.t (a, id);
ANALYZE;
"""


@pytest.fixture(scope="module")
def database() -> Iterator[tuple[Engine, Engine]]:
    """The pinned engine, and a second one for the other session."""
    with ephemeral_database(admin_url_or_skip(), "planner_probe_test") as (other, url):
        with other.begin() as conn:
            conn.execute(text(_SCHEMA))
        pinned = create_engine(url, pool_size=1, max_overflow=0)
        try:
            yield pinned, other
        finally:
            pinned.dispose()


@pytest.fixture
def engine(database: tuple[Engine, Engine]) -> Engine:
    return database[0]


@pytest.fixture
def other(database: tuple[Engine, Engine]) -> Engine:
    return database[1]


def _one(bind: Engine | Connection, sql: str) -> Any:
    if isinstance(bind, Connection):
        return bind.execute(text(sql)).scalar()
    with bind.connect() as conn:
        return conn.execute(text(sql)).scalar()


def _prepared_count(bind: Engine | Connection) -> int:
    """How many statements named as the module names them, ``probe_<hex>``."""
    sql = "SELECT count(*) FROM pg_prepared_statements WHERE name LIKE 'probe%'"
    return int(_one(bind, sql))


# ---------------------------------------------------------------------------
# What PostgreSQL does. The module's design follows from these three answers.
# ---------------------------------------------------------------------------


def test_the_pinned_engine_is_one_backend(engine: Engine) -> None:
    pids = {_one(engine, "SELECT pg_backend_pid()") for _ in range(3)}
    assert len(pids) == 1


def test_a_prepared_statement_survives_a_rollback(engine: Engine) -> None:
    with engine.connect() as conn:
        tx = conn.begin()
        conn.exec_driver_sql("PREPARE probe_survivor AS SELECT 1")
        tx.rollback()
        try:
            assert _prepared_count(conn) == 1
        finally:
            conn.exec_driver_sql("DEALLOCATE probe_survivor")


def test_rolling_back_a_savepoint_undoes_settings_drops_and_locks(
    engine: Engine, other: Engine
) -> None:
    with engine.connect() as conn, conn.begin():
        savepoint = conn.begin_nested()
        conn.execute(text("SET LOCAL enable_seqscan = off"))
        conn.execute(text("DROP INDEX coord.three_a"))
        assert _one(conn, "SHOW enable_seqscan") == "off"
        with pytest.raises(DBAPIError, match="could not obtain lock"):
            with other.begin() as second:
                second.execute(text("LOCK TABLE coord.three NOWAIT"))
        savepoint.rollback()

        assert _one(conn, "SHOW enable_seqscan") == "on"
        assert _one(conn, "SELECT to_regclass('coord.three_a')") is not None
        with other.begin() as second:
            second.execute(text("LOCK TABLE coord.three NOWAIT"))


def test_only_a_custom_plan_proves_a_partial_predicate_from_a_bound_value(
    engine: Engine,
) -> None:
    """The claim every custom/generic pair in the migration tests rests on."""
    plans = {
        mode: plan_text(
            prepared(
                engine,
                sql=_BY_K_BOUND,
                types="text",
                args="'x'",
                plan_cache_mode=mode,
                explain_options="",
                no_alternative=_PARTIAL,
            )
        )
        for mode in ("force_custom_plan", "force_generic_plan")
    }
    assert _PARTIAL in plans["force_custom_plan"], plans
    assert _PARTIAL not in plans["force_generic_plan"], plans
    assert "$1" in plans["force_generic_plan"], plans


# ---------------------------------------------------------------------------
# explain, query
# ---------------------------------------------------------------------------


def test_explain_options(engine: Engine) -> None:
    plain = explain(engine, _BY_K)
    assert "cost=" in plain and "actual" not in plain
    analyzed = explain(engine, _BY_K, options="ANALYZE, BUFFERS")
    assert "actual time=" in analyzed and "Buffers: shared" in analyzed
    assert "cost=" not in explain(engine, _BY_K, options="COSTS OFF")


def test_binds_casts_and_percent_signs_reach_postgres(engine: Engine) -> None:
    sql = "SELECT id FROM coord.t WHERE k LIKE :k || '%' AND id < 101::int ORDER BY id"
    assert [r.id for r in query(engine, sql, {"k": "x"})] == [50, 100]
    assert "Sort" in explain(engine, sql, {"k": "x"}, disable=("indexscan",))


def test_disable_prices_out_a_method_and_nothing_survives(engine: Engine) -> None:
    assert "Seq Scan" in explain(engine, "SELECT * FROM coord.t WHERE id > 0")
    plan = explain(
        engine, "SELECT * FROM coord.t WHERE id > 0", disable=("seqscan", "bitmapscan")
    )
    assert "Index Scan using t_pkey" in plan, plan
    settings = (
        "SELECT current_setting('enable_seqscan') || current_setting('lock_timeout')"
    )
    assert query(engine, settings, disable=("seqscan",))[0][0] == "off10s"
    assert _one(engine, settings) == "on0"


def test_an_unknown_or_malformed_method_is_refused(engine: Engine) -> None:
    with pytest.raises(DBAPIError, match="enable_seqscn"):
        explain(engine, _BY_K, disable=("seqscn",))
    for name in ("seqscan = off; --", "Seqscan", ""):
        with pytest.raises(ValueError, match="not the name of a planner method"):
            explain(engine, _BY_K, disable=(name,))
    assert _one(engine, "SHOW enable_seqscan") == "on"


def test_explain_takes_a_sqlalchemy_statement(engine: Engine) -> None:
    rows = table("t", column("id"), column("k"), schema="coord")
    statement = select(rows.c.id).where(rows.c.k.like("x%"), rows.c.id < 7)
    plan = explain(engine, statement, disable=("seqscan", "bitmapscan"))
    assert "Index Scan using t_pkey" in plan, plan
    assert "(id < 7)" in plan and "x%" in plan, plan
    with pytest.raises(ValueError, match="carries its own parameters"):
        explain(engine, statement, {"id_1": 9})


def test_a_format_option_is_refused(engine: Engine) -> None:
    for options in ("FORMAT JSON", "ANALYZE, format yaml"):
        with pytest.raises(ValueError, match="text format only"):
            explain(engine, _BY_K, options=options)
        with pytest.raises(ValueError, match="text format only"):
            prepared(
                engine,
                sql=_BY_K,
                plan_cache_mode="force_custom_plan",
                explain_options=options,
            )


def test_a_statement_timeout_ends_the_probe_and_no_later_statement(
    engine: Engine,
) -> None:
    slow = "SELECT pg_sleep(0.4)"
    with pytest.raises(DBAPIError) as caught:
        explain(engine, slow, options="ANALYZE", statement_timeout="100ms")
    assert getattr(caught.value.orig, "pgcode", None) == "57014"
    assert "actual time=" in explain(
        engine, slow, options="ANALYZE", statement_timeout="30s"
    )
    assert _one(engine, "SHOW statement_timeout") == "0"
    for value in ("5", "5 s", "5s'; --", ""):
        with pytest.raises(ValueError, match="not a timeout"):
            explain(engine, _BY_K, statement_timeout=value)


# ---------------------------------------------------------------------------
# prepared
# ---------------------------------------------------------------------------


def test_prepared_returns_the_statements_rows_every_time(engine: Engine) -> None:
    for _ in range(2):
        rows = prepared(
            engine,
            sql="SELECT id, k FROM coord.t WHERE k = $1 AND id < $2 ORDER BY id",
            types="text, int",
            args="'x', 101",
            plan_cache_mode="force_generic_plan",
        )
        assert rows == [(50, "x"), (100, "x")]


def test_prepared_without_parameters(engine: Engine) -> None:
    rows = prepared(
        engine, sql="SELECT 7 AS seven", plan_cache_mode="force_custom_plan"
    )
    assert rows == [(7,)]


def test_prepared_explain_options(engine: Engine) -> None:
    def plan(options: str) -> str:
        return plan_text(
            prepared(
                engine,
                sql=_BY_K,
                plan_cache_mode="force_custom_plan",
                explain_options=options,
            )
        )

    assert "cost=" in plan("") and "actual" not in plan("")
    assert "Buffers: shared" in plan("ANALYZE, BUFFERS")
    assert "cost=" not in plan("COSTS OFF")


def test_prepared_leaves_a_percent_sign_alone(engine: Engine) -> None:
    rows = prepared(
        engine,
        sql="SELECT id FROM coord.t WHERE k LIKE $1 || '%' AND k LIKE $2 AND id < 101 "
        "ORDER BY id",
        types="text, text",
        args="'x', '%'",
        plan_cache_mode="force_custom_plan",
    )
    assert rows == [(50,), (100,)]


def test_prepared_refuses_a_mode_that_leaves_the_choice_open(engine: Engine) -> None:
    with pytest.raises(ValueError, match="plan_cache_mode must be one of"):
        prepared(engine, sql="SELECT 1", plan_cache_mode="auto")


def test_no_prepared_statement_is_left_behind(engine: Engine) -> None:
    prepared(engine, sql="SELECT 1", plan_cache_mode="force_custom_plan")
    assert _prepared_count(engine) == 0
    # PREPARE succeeds and EXECUTE fails: the case the copies leaked.
    with pytest.raises(DBAPIError, match="division by zero"):
        prepared(
            engine,
            sql="SELECT 1 / $1",
            types="int",
            args="0",
            plan_cache_mode="force_generic_plan",
        )
    assert _prepared_count(engine) == 0
    with pytest.raises(DBAPIError, match="syntax error"):
        prepared(engine, sql="SELEC 1", plan_cache_mode="force_custom_plan")
    assert _prepared_count(engine) == 0


# ---------------------------------------------------------------------------
# no_alternative
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("table", "index", "kept"),
    [
        ("t", "t_partial", {"t_pkey", "t_u_key"}),
        ("pair", "pair_a", {"pair_pkey", "pair_u_key"}),
        ("three", "three_a", {"three_pkey", "three_u_key"}),
    ],
    ids=["no-other-index", "one-other", "two-others"],
)
def test_no_alternative_leaves_the_target_and_the_constraints(
    engine: Engine, table: str, index: str, kept: set[str]
) -> None:
    before = {name: index_oid(engine, name) for name in table_indexes(engine, table)}
    elsewhere = set(table_indexes(engine, "three" if table == "t" else "t"))
    inside = query(
        engine,
        "SELECT tablename::text AS on_table, indexname::text AS name FROM pg_indexes "
        "WHERE schemaname = 'coord'",
        no_alternative=index,
    )
    assert {r.name for r in inside if r.on_table == table} == kept | {index}
    assert {r.name for r in inside if r.on_table != table} >= elsewhere
    assert query(engine, "SHOW enable_seqscan", no_alternative=index)[0][0] == "off"

    after = {name: index_oid(engine, name) for name in table_indexes(engine, table)}
    assert after == before


def test_no_alternative_reads_the_schema_it_is_given(engine: Engine) -> None:
    inside = query(
        engine,
        "SELECT indexname::text AS name FROM pg_indexes WHERE schemaname = 'other'",
        no_alternative="t_a",
        schema="other",
    )
    assert {r.name for r in inside} == {"t_pkey", "t_a"}
    with pytest.raises(ValueError, match="names no index: coord.t_a"):
        explain(engine, _BY_K, no_alternative="t_a")


def test_no_alternative_refuses_a_target_postgres_never_plans(engine: Engine) -> None:
    for name in ("absent", _TABLE):
        with pytest.raises(ValueError, match=f"names no index: coord.{name}"):
            explain(engine, _BY_K, no_alternative=name)

    if not is_superuser(engine):
        pytest.skip("not a superuser: cannot mark an index INVALID")
    invalidate_index(engine, "pair_b")
    assert index_state(engine, "pair_b")[0] is False
    with pytest.raises(ValueError, match="names an INVALID index: coord.pair_b"):
        explain(engine, "SELECT * FROM coord.pair", no_alternative="pair_b")


def test_a_lock_held_elsewhere_fails_the_probe(
    engine: Engine, other: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(_planner_probe, "LOCK_TIMEOUT", "200ms")
    with other.connect() as holder, holder.begin(), engine.connect() as conn:
        holder.execute(text("SELECT count(*) FROM coord.three"))
        # A probe that would wait for ever ends here with another SQLSTATE.
        conn.execute(text("SET LOCAL statement_timeout = '10s'"))
        with pytest.raises(DBAPIError) as caught:
            explain(conn, "SELECT * FROM coord.three", no_alternative="three_a")
    assert getattr(caught.value.orig, "pgcode", None) == "55P03"


# ---------------------------------------------------------------------------
# Connection binds
# ---------------------------------------------------------------------------


def _pair_indexes(conn: Connection) -> list[Any]:
    sql = "SELECT indexrelid FROM pg_index WHERE indrelid = 'coord.pair'::regclass"
    return sorted(conn.execute(text(sql)).scalars())


def test_a_probe_on_a_connection_keeps_the_callers_transaction(engine: Engine) -> None:
    count = "SELECT count(*) FROM coord.pair"
    with engine.connect() as conn:
        tx = conn.begin()
        conn.execute(text("SET LOCAL enable_hashjoin = off"))
        conn.execute(text("INSERT INTO coord.pair VALUES (1, 1, 1, 1)"))
        before = _pair_indexes(conn)

        assert query(conn, count)[0][0] == 1
        assert prepared(conn, sql=count, plan_cache_mode="force_custom_plan") == [(1,)]
        assert "Index" in explain(conn, count, disable=("seqscan",))
        with pytest.raises(DBAPIError, match="division by zero"):
            prepared(conn, sql="SELECT 1/0", plan_cache_mode="force_generic_plan")
        # PREPARE itself fails, so the DEALLOCATE that follows fails too.
        with pytest.raises(DBAPIError, match="syntax error"):
            prepared(conn, sql="SELEC 1", plan_cache_mode="force_custom_plan")
        with pytest.raises(DBAPIError, match="does not exist"):
            explain(conn, "SELECT nothing FROM coord.pair", disable=("seqscan",))
        explain(conn, count, no_alternative="pair_a")
        assert _pair_indexes(conn) == before
        with pytest.raises(DBAPIError, match="does not exist"):
            explain(conn, "SELECT nothing FROM coord.pair", no_alternative="pair_a")
        assert _pair_indexes(conn) == before

        assert tx.is_active
        assert _one(conn, count) == 1
        assert _one(conn, "SHOW enable_seqscan") == "on"
        assert _one(conn, "SHOW enable_hashjoin") == "off"
        assert _prepared_count(conn) == 0
        tx.rollback()
    assert _one(engine, count) == 0


def test_autocommit_is_refused_before_any_statement(engine: Engine) -> None:
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
        for probe in (explain, query):
            with pytest.raises(ValueError, match="this is AUTOCOMMIT"):
                probe(conn, "SELECT 1", no_alternative="three_a")
        with pytest.raises(ValueError, match="this is AUTOCOMMIT"):
            prepared(conn, sql="SELECT 1", plan_cache_mode="force_custom_plan")
        assert _prepared_count(conn) == 0
    autocommit = engine.execution_options(isolation_level="AUTOCOMMIT")
    with pytest.raises(ValueError, match="this is AUTOCOMMIT"):
        explain(autocommit, "SELECT 1")


# ---------------------------------------------------------------------------
# plan_text, top_buffers: no database
# ---------------------------------------------------------------------------


def test_plan_text_joins_the_first_column() -> None:
    assert plan_text([("Limit",), ("  ->  Seq Scan", 1)]) == "Limit\n  ->  Seq Scan"
    assert plan_text([]) == ""


@pytest.mark.parametrize(
    ("plan", "buffers"),
    [
        ("  Buffers: shared hit=5", 5),
        ("  Buffers: shared read=3", 3),
        ("  Buffers: shared hit=5 read=2 dirtied=1", 7),
        (
            "Limit\n  Buffers: shared hit=9\n  ->  Seq Scan on t\n"
            "        Buffers: shared hit=4\nPlanning:\n  Buffers: shared hit=70",
            9,
        ),
    ],
    ids=["hit", "read", "both", "top-node-first"],
)
def test_top_buffers_reads_the_whole_statements_line(plan: str, buffers: int) -> None:
    assert top_buffers(plan) == buffers


def test_top_buffers_without_a_buffers_line_fails() -> None:
    with pytest.raises(AssertionError, match="Seq Scan on t"):
        top_buffers("Seq Scan on t")
