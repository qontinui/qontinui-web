"""Behaviour test for the ``coord_data_truth_events_01`` revision.

Pins the contract coord's transition writer, hourly tally and history read rely
on (plan ``2026-12-24-nobody-can-say-how-long-a-row-invariant-stayed-broken-or-
how-often-its-check-went-unread`` Phase 1):

1. **Classifier shape** (static, no database) — static literals only, and the
   indexes built ``CONCURRENTLY IF NOT EXISTS`` inside an ``autocommit_block``.
2. **Shape** — both tables' exact columns, keys and constraints, no foreign
   key, valid indexes, and no column that could hold a count's value.
3. **Constraints** — each CHECK refuses a violating row, by name, and every
   row the writers must be able to store is accepted, the hourly flush's
   additive upsert included.
4. **Reversal** — the downgrade drops both tables and a second upgrade works,
   as does re-running ``upgrade()`` over tables that already exist.

The chain is walked once per module, in an ephemeral database; each test writes
rows under its own tenant.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterator

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine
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
    run_alembic,
    table_exists,
    upgrade_execute_calls,
)

_REVISION_ID = "coord_data_truth_events_01"
_REVISION_PATH = backend_root() / "alembic" / "versions" / f"{_REVISION_ID}.py"
# Parsed at runtime: coord re-points down_revision when the head moves.
_PARENT_REVISION_ID = declared_parent_revision_id(
    _REVISION_PATH.read_text(encoding="utf-8"), _REVISION_PATH.name
)

_TRANSITIONS = "data_truth_transitions"
_HOURLY = "data_truth_eval_hourly"
_INDEXES = {
    "idx_data_truth_transitions_subject_at": (
        "(tenant_id, subject_kind, subject_key, at DESC, id DESC)"
    ),
    "idx_data_truth_transitions_at": "(at)",
    "idx_data_truth_eval_hourly_hour": "(hour)",
}
_PLAN = (
    "2026-12-24-nobody-can-say-how-long-a-row-invariant-stayed-broken-"
    "or-how-often-its-check-went-unread"
)

_TS = "timestamp with time zone"

# ``ErrorKind::code`` in qontinui-coord crates/coord/src/count_query/eval.rs.
_ERROR_KINDS = (
    "no_tenant",
    "pool_unavailable",
    "statement_timeout",
    "query_failed",
    "undefined_result",
    "out_of_range",
    "arg_not_in_tenant",
    "arg_invalid",
    "fleet_scope_withheld",
    "computed_unsupported",
)
_COUNTERS = (
    "evaluations",
    "resolved",
    *(f"failed_{kind}" for kind in _ERROR_KINDS),
    "memo_hits",
    "duration_ms_sum",
    "duration_ms_max",
)

# The column contract shared with coord: name -> (data_type, nullable). Exact
# equality is also what keeps a value column out (plan D4).
_COLUMNS: dict[str, dict[str, tuple[str, str]]] = {
    _TRANSITIONS: {
        "id": ("bigint", "NO"),
        "tenant_id": ("uuid", "NO"),
        "subject_kind": ("text", "NO"),
        "subject_key": ("text", "NO"),
        "count_id": ("text", "NO"),
        "observer": ("text", "NO"),
        "from_state": ("text", "NO"),
        "to_state": ("text", "NO"),
        "reason": ("text", "YES"),
        "support_class": ("text", "YES"),
        "at": (_TS, "NO"),
    },
    _HOURLY: {
        "tenant_id": ("uuid", "NO"),
        "count_id": ("text", "NO"),
        "observer": ("text", "NO"),
        "hour": (_TS, "NO"),
        **dict.fromkeys(_COUNTERS, ("bigint", "NO")),
        "covered_secs": ("integer", "NO"),
    },
}

# name -> contype. Exact equality, so an added foreign key fails here.
_CONSTRAINTS: dict[str, dict[str, str]] = {
    _TRANSITIONS: {
        "data_truth_transitions_pkey": "p",
        "ck_data_truth_transitions_subject_kind": "c",
        "ck_data_truth_transitions_observer": "c",
        "ck_data_truth_transitions_from_state": "c",
        "ck_data_truth_transitions_to_state": "c",
        "ck_data_truth_transitions_state_changes": "c",
        "ck_data_truth_transitions_reason_only_unresolved": "c",
        "ck_data_truth_transitions_reason": "c",
        "ck_data_truth_transitions_support_class": "c",
    },
    _HOURLY: {
        "data_truth_eval_hourly_pkey": "p",
        "ck_data_truth_eval_hourly_observer": "c",
        "ck_data_truth_eval_hourly_whole_hour": "c",
        "ck_data_truth_eval_hourly_non_negative": "c",
        "ck_data_truth_eval_hourly_outcomes_within_evaluations": "c",
        "ck_data_truth_eval_hourly_max_within_sum": "c",
        "ck_data_truth_eval_hourly_covered_secs": "c",
    },
}

_PRIMARY_KEYS = {
    _TRANSITIONS: ("id",),
    _HOURLY: ("tenant_id", "count_id", "observer", "hour"),
}


def _insert(engine: Engine, table: str, row: dict[str, object]) -> None:
    values = ", ".join(f":{column}" for column in row)
    with engine.begin() as conn:
        conn.execute(
            text(f"INSERT INTO coord.{table} ({', '.join(row)}) VALUES ({values})"),
            row,
        )


def _transition(**overrides: object) -> dict[str, object]:
    """A well-formed change of verdict, as coord's writer would record it."""
    row: dict[str, object] = {
        "tenant_id": uuid.uuid4(),
        "subject_kind": "claim",
        "subject_key": "domain_spec/digital-twin/some-claim",
        "count_id": "devices_null_tenant",
        "observer": "claims_pass",
        "from_state": "clean",
        "to_state": "violated",
    }
    row.update(overrides)
    return row


def _hour(**overrides: object) -> dict[str, object]:
    """A well-formed tally of one hour."""
    row: dict[str, object] = {
        "tenant_id": uuid.uuid4(),
        "count_id": "devices_null_tenant",
        "observer": "claims_pass",
        "hour": "2026-12-26T01:00:00Z",
        "evaluations": 12,
        "resolved": 11,
        "failed_statement_timeout": 1,
        "duration_ms_sum": 7400,
        "duration_ms_max": 7000,
        "covered_secs": 3600,
    }
    row.update(overrides)
    return row


@pytest.fixture(scope="module")
def migrated() -> Iterator[Engine]:
    """A database at this revision, reached from its parent."""
    admin_url = admin_url_or_skip(fail_in_ci=True)
    with ephemeral_database(admin_url, "datatruth01_test") as (engine, url):
        run_alembic(backend_root(), url, "upgrade", _PARENT_REVISION_ID)
        for table in _COLUMNS:
            assert not table_exists(engine, "coord", table), (
                f"{table} must be created by this revision, not an earlier one"
            )
        run_alembic(backend_root(), url, "upgrade", _REVISION_ID)
        yield engine


def test_upgrade_is_shaped_for_the_migration_classifier() -> None:
    """Static: the call shapes qontinui-coord's migration_classifier admits."""
    calls = upgrade_execute_calls(_REVISION_PATH)
    assert all(call.sql is not None for call in calls), (
        "an op.execute in upgrade() does not take ONE inline static literal — "
        "coord's classifier holds that as dynamic SQL"
    )
    statements = [(" ".join((c.sql or "").split()), c) for c in calls]
    tables = [s.split(" (")[0] for s, _ in statements if s.startswith("CREATE TABLE")]
    assert tables == [f"CREATE TABLE IF NOT EXISTS coord.{t}" for t in _COLUMNS]
    indexes = [(s, c) for s, c in statements if "INDEX" in s.split("(")[0]]
    assert len(indexes) == len(_INDEXES)
    for (statement, call), name in zip(indexes, _INDEXES, strict=True):
        assert statement.startswith(f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {name} ")
        assert call.in_autocommit_block, statement
    assert all(s.startswith(("CREATE ", "COMMENT ON TABLE ")) for s, _ in statements)


@pytest.mark.parametrize("table", list(_COLUMNS))
def test_table_has_its_columns_constraints_and_comment(
    migrated: Engine, table: str
) -> None:
    with migrated.connect() as conn:
        columns = conn.execute(
            text(
                """
                SELECT column_name, data_type, is_nullable
                  FROM information_schema.columns
                 WHERE table_schema = 'coord' AND table_name = :table
                """
            ),
            {"table": table},
        ).all()
        constraints = conn.execute(
            text(
                """
                SELECT constraint_name
                  FROM information_schema.table_constraints
                 WHERE table_schema = 'coord' AND table_name = :table
                   AND constraint_name NOT LIKE '%_not_null'
                """
            ),
            {"table": table},
        ).scalars()
        names = set(constraints)
        comment = conn.execute(
            text("SELECT obj_description(CAST(:table AS regclass), 'pg_class')"),
            {"table": f"coord.{table}"},
        ).scalar_one()

    assert {name: (dtype, null) for name, dtype, null in columns} == _COLUMNS[table]
    assert names == set(_CONSTRAINTS[table])
    for name, kind in _CONSTRAINTS[table].items():
        state = constraint_state(migrated, table, name)
        assert state is not None and (state.kind, state.validated) == (kind, True)
        if kind == "p":
            assert state.columns == _PRIMARY_KEYS[table]
    assert "Kept 400 days" in comment and _PLAN in comment


@pytest.mark.parametrize("name", list(_INDEXES))
def test_index_has_its_key_and_is_valid(migrated: Engine, name: str) -> None:
    assert index_definition(migrated, name).endswith(f" USING btree {_INDEXES[name]}")
    assert index_state(migrated, name) == (True, False, "")


@pytest.mark.parametrize(
    ("table", "row"),
    [
        *(
            pytest.param(
                _TRANSITIONS,
                _transition(from_state=before, to_state=after),
                id=f"{before}-to-{after}",
            )
            for before in ("unread", "clean", "violated", "unresolved")
            for after in ("clean", "violated", "unresolved", "retired")
            if before != after
        ),
        *(
            pytest.param(
                _TRANSITIONS,
                _transition(to_state="unresolved", reason=kind),
                id=f"reason-{kind}",
            )
            for kind in _ERROR_KINDS
        ),
        *(
            pytest.param(
                _TRANSITIONS,
                _transition(subject_kind=kind, observer=observer),
                id=f"{kind}-by-{observer}",
            )
            for kind, observer in (("roster", "reading_pass"), ("gate", "gate_sweep"))
        ),
        *(
            pytest.param(_TRANSITIONS, _transition(support_class=c), id=f"support-{c}")
            for c in ("empty", "non_empty", "unknown")
        ),
        *(
            pytest.param(_HOURLY, _hour(observer=observer), id=f"hour-by-{observer}")
            for observer in (
                "reading_pass",
                "claims_pass",
                "gate_sweep",
                "gate_progress",
                "on_demand",
            )
        ),
        *(
            pytest.param(
                _HOURLY,
                _hour(
                    resolved=0,
                    **{"failed_statement_timeout": 0, f"failed_{kind}": 12},
                ),
                id=f"hour-failed-{kind}",
            )
            for kind in _ERROR_KINDS
        ),
        pytest.param(_HOURLY, _hour(covered_secs=0), id="hour-barely-covered"),
        # A read that failed with an error kind newer than the revision.
        pytest.param(_HOURLY, _hour(resolved=10), id="hour-with-unknown-outcome"),
    ],
)
def test_a_row_the_writers_need_is_accepted(
    migrated: Engine, table: str, row: dict[str, object]
) -> None:
    _insert(migrated, table, row)


_T = "ck_data_truth_transitions_"
_H = "ck_data_truth_eval_hourly_"


@pytest.mark.parametrize(
    ("table", "row", "constraint"),
    [
        (_TRANSITIONS, _transition(subject_kind="count"), f"{_T}subject_kind"),
        (_TRANSITIONS, _transition(observer="on_demand"), f"{_T}observer"),
        (_TRANSITIONS, _transition(from_state="retired"), f"{_T}from_state"),
        (_TRANSITIONS, _transition(to_state="unread"), f"{_T}to_state"),
        (_TRANSITIONS, _transition(to_state="clean"), f"{_T}state_changes"),
        *(
            (
                _TRANSITIONS,
                _transition(from_state=before, to_state=after, reason="query_failed"),
                f"{_T}reason_only_unresolved",
            )
            for before, after in (
                ("violated", "clean"),
                ("clean", "violated"),
                ("clean", "retired"),
            )
        ),
        (
            _TRANSITIONS,
            _transition(to_state="unresolved", reason="other"),
            f"{_T}reason",
        ),
        (_TRANSITIONS, _transition(support_class="full"), f"{_T}support_class"),
        (_HOURLY, _hour(observer="hand"), f"{_H}observer"),
        (_HOURLY, _hour(hour="2026-12-26T01:00:01Z"), f"{_H}whole_hour"),
        # A whole hour in a half-hour zone is not a whole UTC hour.
        (_HOURLY, _hour(hour="2026-12-26T01:00:00+05:30"), f"{_H}whole_hour"),
        *(
            (_HOURLY, _hour(**{column: -1}), f"{_H}non_negative")
            for column in _COUNTERS
            # These two also break a sibling CHECK, and Postgres names only one.
            if column not in ("evaluations", "duration_ms_sum")
        ),
        (_HOURLY, _hour(resolved=12), f"{_H}outcomes_within_evaluations"),
        *(
            (
                _HOURLY,
                _hour(
                    resolved=0,
                    **{"failed_statement_timeout": 0, f"failed_{kind}": 13},
                ),
                f"{_H}outcomes_within_evaluations",
            )
            for kind in _ERROR_KINDS
        ),
        (_HOURLY, _hour(duration_ms_max=7401), f"{_H}max_within_sum"),
        (_HOURLY, _hour(covered_secs=-1), f"{_H}covered_secs"),
        (_HOURLY, _hour(covered_secs=3601), f"{_H}covered_secs"),
    ],
)
def test_a_violating_row_is_refused_by_its_constraint(
    migrated: Engine, table: str, row: dict[str, object], constraint: str
) -> None:
    with pytest.raises(IntegrityError) as refused:
        _insert(migrated, table, row)
    assert f'"{constraint}"' in str(refused.value.orig)


@pytest.mark.parametrize("column", ["evaluations", "duration_ms_sum"])
def test_a_negative_total_is_refused(migrated: Engine, column: str) -> None:
    with pytest.raises(IntegrityError):
        _insert(migrated, _HOURLY, _hour(**{column: -1}))


def test_an_idle_hour_is_a_row_of_zeros_with_its_coverage_stated(
    migrated: Engine,
) -> None:
    """Zeros by default, but never the coverage: the writer must say it."""
    key = {
        "tenant_id": uuid.uuid4(),
        "count_id": "devices_null_tenant",
        "observer": "claims_pass",
        "hour": "2026-12-26T01:00:00Z",
    }
    with pytest.raises(IntegrityError, match="covered_secs"):
        _insert(migrated, _HOURLY, key)
    _insert(migrated, _HOURLY, {**key, "covered_secs": 3600})
    with migrated.connect() as conn:
        counters = conn.execute(
            text(
                f"SELECT {', '.join(_COUNTERS)} FROM coord.{_HOURLY} "
                "WHERE tenant_id = :tenant_id"
            ),
            key,
        ).one()
    assert tuple(counters) == (0,) * len(_COUNTERS)


def test_one_hour_has_one_row_per_tenant_count_and_observer(migrated: Engine) -> None:
    row = _hour()
    _insert(migrated, _HOURLY, row)
    with pytest.raises(IntegrityError) as refused:
        _insert(migrated, _HOURLY, row)
    assert '"data_truth_eval_hourly_pkey"' in str(refused.value.orig)
    for other in (
        {"tenant_id": uuid.uuid4()},
        {"count_id": "open_gates"},
        {"observer": "gate_sweep"},
        {"hour": "2026-12-26T02:00:00Z"},
    ):
        _insert(migrated, _HOURLY, {**row, **other})


# The flush the migration docstring prescribes for coord's hourly writer.
_FLUSH = f"""
    INSERT INTO coord.{_HOURLY} AS h
           (tenant_id, count_id, observer, hour, evaluations, resolved,
            duration_ms_sum, duration_ms_max, covered_secs)
    VALUES (:tenant_id, 'c', 'claims_pass', '2026-12-26T01:00:00Z', :n, :n,
            :ms_sum, :ms_max, LEAST(:secs, 3600))
    ON CONFLICT (tenant_id, count_id, observer, hour) DO UPDATE SET
        evaluations = h.evaluations + EXCLUDED.evaluations,
        resolved = h.resolved + EXCLUDED.resolved,
        duration_ms_sum = h.duration_ms_sum + EXCLUDED.duration_ms_sum,
        duration_ms_max = GREATEST(h.duration_ms_max, EXCLUDED.duration_ms_max),
        covered_secs = LEAST(h.covered_secs + EXCLUDED.covered_secs, 3600)
"""


def test_two_flushes_of_one_hour_add_up(migrated: Engine) -> None:
    tenant = uuid.uuid4()
    first = {"tenant_id": tenant, "n": 7, "ms_sum": 7200, "ms_max": 7000, "secs": 3000}
    second = {"tenant_id": tenant, "n": 5, "ms_sum": 100, "ms_max": 60, "secs": 3700}
    with migrated.begin() as conn:
        conn.execute(text(_FLUSH), first)
        conn.execute(text(_FLUSH), second)
        row = conn.execute(
            text(
                "SELECT evaluations, resolved, duration_ms_sum, duration_ms_max, "
                f"covered_secs FROM coord.{_HOURLY} WHERE tenant_id = :t"
            ),
            {"t": tenant},
        ).one()
    assert tuple(row) == (12, 12, 7300, 7000, 3600)


def test_a_flush_must_be_valid_before_it_is_merged(migrated: Engine) -> None:
    """The hour-so-far maximum is refused, though the merged row would be legal."""
    first = {
        "tenant_id": uuid.uuid4(),
        "n": 7,
        "ms_sum": 7200,
        "ms_max": 7000,
        "secs": 60,
    }
    with migrated.begin() as conn:
        conn.execute(text(_FLUSH), first)
    with pytest.raises(IntegrityError, match=f"{_H}max_within_sum"):
        with migrated.begin() as conn:
            conn.execute(text(_FLUSH), {**first, "ms_sum": 100})


def test_a_whole_utc_hour_is_accepted_in_a_half_hour_session_zone(
    migrated: Engine,
) -> None:
    row = _hour()
    with migrated.begin() as conn:
        conn.execute(text("SET LOCAL timezone = 'Asia/Kolkata'"))
        conn.execute(
            text(
                f"INSERT INTO coord.{_HOURLY} ({', '.join(row)}) "
                f"VALUES ({', '.join(f':{c}' for c in row)})"
            ),
            row,
        )


def test_upgrade_re_runs_over_tables_that_already_exist(migrated: Engine) -> None:
    with migrated.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
        for call in upgrade_execute_calls(_REVISION_PATH):
            assert call.sql is not None
            conn.exec_driver_sql(call.sql)


def test_a_transition_is_stamped_and_ordered_by_the_database(migrated: Engine) -> None:
    """Rows of one transaction share ``at``; ``id`` still orders them."""
    tenant = uuid.uuid4()
    first = _transition(tenant_id=tenant, from_state="unread", to_state="clean")
    second = _transition(tenant_id=tenant)
    insert = text(
        f"INSERT INTO coord.{_TRANSITIONS} ({', '.join(first)}) "
        f"VALUES ({', '.join(f':{c}' for c in first)})"
    )
    with migrated.begin() as conn:
        conn.execute(insert, first)
        conn.execute(insert, second)
        rows = conn.execute(
            text(
                f"SELECT to_state, at = now() FROM coord.{_TRANSITIONS} "
                "WHERE tenant_id = :t ORDER BY at DESC, id DESC"
            ),
            {"t": tenant},
        ).all()
    assert [tuple(r) for r in rows] == [("violated", True), ("clean", True)]


def test_downgrade_drops_both_tables_and_a_second_upgrade_succeeds() -> None:
    root = backend_root()
    admin_url = admin_url_or_skip(fail_in_ci=True)
    with ephemeral_database(admin_url, "datatruth01_down") as (engine, url):
        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert all(table_exists(engine, "coord", t) for t in _COLUMNS)

        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        assert not any(table_exists(engine, "coord", t) for t in _COLUMNS)
        assert not any(index_exists(engine, i) for i in _INDEXES)

        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert all(table_exists(engine, "coord", t) for t in _COLUMNS)
        assert all(index_exists(engine, i) for i in _INDEXES)
