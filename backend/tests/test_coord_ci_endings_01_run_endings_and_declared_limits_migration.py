"""Schema + round-trip test for the ``coord_ci_endings_01`` revision.

Phase 1 of plan
``2026-12-24-a-run-is-stored-without-the-limit-it-ran-under-or-the-load-it-ran-in``
adds ``coord.ci_run_endings`` (how a long, unsuccessful CI run ended),
``coord.ci_declared_limits`` (every limit a workflow file declares, with its history)
and one index on the existing ``coord.pr_check_runs``. The contract a passing
``upgrade`` does not show:

1. **Names, types and nullability are a cross-repo interface**: coord writes these
   columns, and a misspelled one is a runtime failure there.
2. **Every CHECK refuses the row that breaks it, at its NAMED constraint.** A test
   compares the constraints in the database with the ones exercised here, so a new
   CHECK without a breaking row fails.
3. **An unread run never reads as a run that hit no limit**: ``ended_by`` is NULL
   exactly when ``read_state`` is not ``read``.
4. **The index on ``coord.pr_check_runs`` is built before the tables exist, and an
   INVALID one stops the upgrade before them**, because the plan's
   ``schema_object_exists`` gates read the tables as proof of the index.
5. **Every column carries its COMMENT, and a nullable one says what its NULL means.**
6. **Up -> down -> up** leaves nothing behind and loses no check-run row.

Substrate comes from ``_alembic_harness``; a skip proves nothing -- point
``QONTINUI_TEST_PG_DSN`` at a throwaway pgvector instance. The row tests share ONE
upgraded database.
"""

from __future__ import annotations

import re
import warnings
from collections.abc import Iterator
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    admin_url_or_skip,
    backend_root,
    column_comment,
    comment_body_from_source,
    declared_parent_revision_id,
    ephemeral_database,
    index_definition,
    index_exists,
    index_state,
    invalidate_index,
    is_superuser,
    run_alembic,
    scalar,
    table_exists,
    upgrade_execute_calls,
)

_REVISION_ID = "coord_ci_endings_01"
_PARENT_REVISION_ID = "plan_library_tenant_axis_01"
_REVISION_FILENAME = "coord_ci_endings_01_run_endings_and_declared_limits.py"
_ENDINGS = "ci_run_endings"
_LIMITS = "ci_declared_limits"
_CHECK_RUNS_INDEX = "idx_pr_check_runs_repo_name_completed"

_TS = "timestamp with time zone"
_FLOAT = "double precision"

# table -> (column, information_schema.data_type, is_nullable, has_default)
_EXPECTED: dict[str, tuple[tuple[str, str, str, bool], ...]] = {
    _ENDINGS: (
        ("id", "bigint", "NO", False),
        ("tenant_id", "uuid", "NO", False),
        ("repo", "text", "NO", False),
        ("check_run_id", "bigint", "NO", False),
        ("workflow_run_id", "bigint", "NO", False),
        ("run_attempt", "integer", "YES", False),
        ("workflow_name", "text", "YES", False),
        ("job_name", "text", "NO", False),
        ("head_sha", "text", "NO", False),
        ("head_branch", "text", "YES", False),
        ("conclusion", "text", "NO", False),
        ("started_at", _TS, "NO", False),
        ("ended_at", _TS, "NO", False),
        ("read_state", "text", "NO", False),
        ("read_at", _TS, "YES", False),
        ("observed_at", _TS, "NO", True),
        ("ended_by", "text", "YES", False),
        ("limit_step", "text", "YES", False),
        ("limit_secs", "integer", "YES", False),
        ("limit_basis", "text", "YES", False),
        ("used_secs", "integer", "YES", False),
        ("progress_share", _FLOAT, "YES", False),
        ("progress_basis", "text", "YES", False),
        ("pace", _FLOAT, "YES", False),
        ("stopped_item", "text", "YES", False),
        ("price_secs", _FLOAT, "YES", False),
        ("usual_secs", _FLOAT, "YES", False),
        ("runner_name", "text", "YES", False),
        ("computer_id", "uuid", "YES", False),
        ("ci_cores_min", _FLOAT, "YES", False),
        ("ci_cores_basis", "text", "YES", False),
        ("slots_busy", "integer", "YES", False),
        ("slots_total", "integer", "YES", False),
    ),
    _LIMITS: (
        ("id", "bigint", "NO", False),
        ("tenant_id", "uuid", "NO", False),
        ("repo", "text", "NO", False),
        ("workflow_path", "text", "NO", False),
        ("workflow_name", "text", "YES", False),
        ("job_key", "text", "NO", False),
        ("job_display", "text", "NO", False),
        ("step_name", "text", "YES", False),
        ("step_place", "integer", "YES", False),
        ("limit_on", "text", "NO", False),
        ("limit_minutes", "integer", "YES", False),
        ("limit_expr", "text", "YES", False),
        ("source_sha", "text", "NO", False),
        ("effective_at", _TS, "NO", False),
        ("replaced_at", _TS, "YES", False),
        ("first_seen_at", _TS, "NO", True),
    ),
}

# index -> its key and predicate, as Postgres renders them.
_INDEX_TAILS = {
    _CHECK_RUNS_INDEX: (
        "ON coord.pr_check_runs USING btree (repo, name, completed_at DESC) "
        "WHERE (status = 'completed'::text)"
    ),
    "idx_ci_run_endings_repo_job_ended": (
        "ON coord.ci_run_endings USING btree (repo, job_name, ended_at)"
    ),
    "idx_ci_run_endings_tenant_observed": (
        "ON coord.ci_run_endings USING btree (tenant_id, observed_at)"
    ),
    "idx_ci_run_endings_pending": (
        "ON coord.ci_run_endings USING btree (read_state) "
        "WHERE (read_state = 'pending'::text)"
    ),
    "idx_ci_declared_limits_current_job": (
        "ON coord.ci_declared_limits USING btree (repo, workflow_path, job_key) "
        "WHERE (replaced_at IS NULL)"
    ),
}

_CREATE_INDEX = re.compile(r"\bCREATE\s+(UNIQUE\s+)?INDEX\b", re.IGNORECASE)

_SHA = "a" * 40
_TENANT = "c231d9da-0ca8-4fe4-bd81-0e3d6c20339a"
_REPO = "qontinui/qontinui-claude-config"

Row = dict[str, object]


def _revision_path() -> Path:
    return backend_root() / "alembic" / "versions" / _REVISION_FILENAME


def _revision_source() -> str:
    return _revision_path().read_text(encoding="utf-8")


def _expected_comment(table: str, column: str) -> str:
    return comment_body_from_source(_revision_source(), f"coord.{table}.{column}")


# ---------------------------------------------------------------------------
# Guards -- no database, so these never skip.
# ---------------------------------------------------------------------------


def test_the_pinned_parent_matches_the_revisions_down_revision() -> None:
    declared = declared_parent_revision_id(_revision_source(), _REVISION_FILENAME)
    assert declared == _PARENT_REVISION_ID, (
        f"{_REVISION_FILENAME} declares down_revision={declared!r} but this test "
        f"pins {_PARENT_REVISION_ID!r}; re-point both together"
    )


@pytest.mark.parametrize("table", [_ENDINGS, _LIMITS])
def test_every_column_is_commented_and_a_nullable_one_explains_its_null(
    table: str,
) -> None:
    for name, _, nullable, _ in _EXPECTED[table]:
        body = _expected_comment(table, name)
        assert body, f"coord.{table}.{name} has no COMMENT"
        if nullable == "YES":
            assert "NULL" in body, f"coord.{table}.{name} does not say what NULL means"
            if table == _ENDINGS:
                assert "NULL means not" in body, body


def test_statements_are_static_and_the_check_runs_index_comes_first() -> None:
    calls = upgrade_execute_calls(_revision_path())
    assert all(c.sql is not None for c in calls), (
        "every upgrade op.execute must be ONE static string literal "
        "(coord's migration classifier cannot read a computed statement)"
    )
    index_calls = [c for c in calls if _CREATE_INDEX.search(c.sql or "")]
    assert len(index_calls) == len(_INDEX_TAILS)
    for c in index_calls:
        assert c.in_autocommit_block, c.sql
        assert "CONCURRENTLY" in (c.sql or "").upper(), c.sql
    for index in _INDEX_TAILS:
        assert f'_require_valid("{index}")' in _revision_source(), index
    assert _CHECK_RUNS_INDEX in (calls[0].sql or ""), (
        "the pr_check_runs index must stand before the tables: their presence is "
        "read as proof that it was built"
    )


# ---------------------------------------------------------------------------
# Live-schema walks.
# ---------------------------------------------------------------------------


def _ending(**overrides: object) -> Row:
    """A run stopped at a step limit, with everything known."""
    row: Row = {
        "tenant_id": _TENANT,
        "repo": _REPO,
        "check_run_id": 1,
        "workflow_run_id": 37071015311,
        "run_attempt": 1,
        "workflow_name": "lint-frontmatter",
        "job_name": "frontmatter (1)",
        "head_sha": _SHA,
        "head_branch": "main",
        "conclusion": "failure",
        "started_at": "2026-12-24T10:00:00Z",
        "ended_at": "2026-12-24T12:01:00Z",
        "read_state": "read",
        "read_at": "2026-12-24T12:02:00Z",
        "ended_by": "step_limit",
        "limit_step": "Run the roster",
        "limit_secs": 7200,
        "limit_basis": "github_annotation",
        "used_secs": 7200,
        "progress_share": 0.62,
        "progress_basis": "usual_time",
        "pace": 1.4,
        "stopped_item": "scripts/some-test.sh",
        "price_secs": 310.5,
        "usual_secs": 290.0,
        "runner_name": "nawa-3",
        "computer_id": "6d30f60b-ee90-4989-a627-8a6265c6f60d",
        "ci_cores_min": 9.6,
        "ci_cores_basis": "job_read",
        "slots_busy": 7,
        "slots_total": 8,
    }
    row.update(overrides)
    return row


def _unread(**overrides: object) -> Row:
    """What the webhook writes first: which run, and nothing about its end."""
    row: Row = {
        k: v
        for k, v in _ending().items()
        if k in {n for n, _, nullable, _ in _EXPECTED[_ENDINGS] if nullable == "NO"}
    }
    row["read_state"] = "pending"
    row.update(overrides)
    return row


def _limit(**overrides: object) -> Row:
    """A step limit of 120 minutes."""
    row: Row = {
        "tenant_id": _TENANT,
        "repo": _REPO,
        "workflow_path": ".github/workflows/lint-frontmatter.yml",
        "workflow_name": "lint-frontmatter",
        "job_key": "frontmatter",
        "job_display": "frontmatter (${{ matrix.shard }})",
        "step_name": "Run the roster",
        "step_place": 1,
        "limit_on": "step",
        "limit_minutes": 120,
        "limit_expr": None,
        "source_sha": _SHA,
        "effective_at": "2026-12-18T09:00:00Z",
        "replaced_at": None,
    }
    row.update(overrides)
    return row


_NO_STEP: Row = {"step_name": None, "step_place": None}
_NO_LIMIT: Row = {**_NO_STEP, "limit_on": "none", "limit_minutes": None}

_NAN = float("nan")
_INF = float("inf")

# (overrides on a row that is otherwise admitted, the CHECK that must refuse it)
_BROKEN_ENDINGS: list[tuple[Row, str]] = [
    ({"conclusion": "success"}, "conclusion"),
    ({"conclusion": ""}, "conclusion"),
    ({"read_state": "READ", "ended_by": None, "read_at": None}, "read_state"),
    ({"ended_by": "timeout"}, "ended_by"),
    ({"ended_by": ""}, "ended_by"),
    ({"ended_by": None}, "ended_by_iff_read"),
    ({"read_state": "pending", "read_at": None}, "ended_by_iff_read"),
    (
        {"read_state": "unreadable", "ended_by": "not_a_limit", "read_at": None},
        "ended_by_iff_read",
    ),
    ({"read_at": None}, "read_at_iff_read"),
    (
        {"read_state": "pending", "ended_by": None},
        "read_at_iff_read",
    ),
    ({"limit_basis": "duration"}, "limit_basis"),
    ({"progress_basis": "suites"}, "progress_basis"),
    ({"ci_cores_basis": "guess"}, "ci_cores_basis"),
    ({"head_sha": "abc"}, "head_sha"),
    ({"head_sha": "A" * 40}, "head_sha"),
    ({"ended_at": "2026-12-24T09:59:59Z"}, "times_ordered"),
    ({"limit_secs": 0}, "limit_secs"),
    ({"used_secs": -1}, "used_secs"),
    ({"progress_share": -0.01}, "progress_share"),
    ({"progress_share": 1.01}, "progress_share"),
    ({"progress_share": _NAN}, "progress_share"),
    ({"pace": 0}, "pace"),
    ({"pace": _NAN}, "pace"),
    ({"pace": _INF}, "pace"),
    ({"price_secs": -1, "usual_secs": None}, "item_secs"),
    ({"price_secs": _NAN, "usual_secs": None}, "item_secs"),
    ({"price_secs": None, "usual_secs": -1}, "item_secs"),
    ({"price_secs": None, "usual_secs": _NAN}, "item_secs"),
    ({"ci_cores_min": 0}, "ci_cores_min"),
    ({"ci_cores_min": _INF}, "ci_cores_min"),
    ({"slots_busy": -1, "slots_total": None}, "slots"),
    ({"slots_busy": None, "slots_total": -1}, "slots"),
]

_BROKEN_LIMITS: list[tuple[Row, str]] = [
    ({**_NO_STEP, "limit_on": "workflow"}, "limit_on"),
    ({"limit_minutes": None}, "one_value_iff_limit"),
    ({"limit_expr": "${{ inputs.minutes }}"}, "one_value_iff_limit"),
    ({**_NO_LIMIT, "limit_minutes": 360}, "one_value_iff_limit"),
    ({**_NO_LIMIT, "limit_expr": "${{ inputs.minutes }}"}, "one_value_iff_limit"),
    ({"step_place": None}, "step_place_iff_step"),
    ({**_NO_STEP, "limit_on": "job", "step_place": 1}, "step_place_iff_step"),
    ({**_NO_STEP, "limit_on": "job", "step_name": "x"}, "step_name_only_on_step"),
    ({"limit_minutes": 0}, "limit_minutes"),
    ({"step_place": 0}, "step_place"),
    ({"source_sha": "a" * 39}, "source_sha"),
]

_BROKEN = [(_ENDINGS, o, c) for o, c in _BROKEN_ENDINGS] + [
    (_LIMITS, o, c) for o, c in _BROKEN_LIMITS
]


def _insert(engine: Engine, table: str, row: Row) -> None:
    cols = ", ".join(row)
    vals = ", ".join(f":{k}" for k in row)
    with engine.begin() as conn:
        conn.execute(text(f"INSERT INTO coord.{table} ({cols}) VALUES ({vals})"), row)


def _refused_at(engine: Engine, table: str, row: Row, constraint: str) -> None:
    """Insert, and require the refusal to name EXACTLY ``constraint``.

    Equality on ``diag.constraint_name``, not a substring of the message:
    ``ck_ci_run_endings_ended_by`` is a prefix of ``..._ended_by_iff_read``.
    """
    with pytest.raises(IntegrityError) as excinfo:
        _insert(engine, table, row)
    diag = getattr(excinfo.value.orig, "diag", None)
    got = getattr(diag, "constraint_name", None)
    assert got == constraint, f"refused at {got!r}, expected {constraint!r}"


@pytest.fixture(scope="module")
def endings_db() -> Iterator[Engine]:
    """One ephemeral database upgraded to the revision, shared by the row tests."""
    url = admin_url_or_skip()
    with ephemeral_database(url, "coord_ci_endings_01") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        yield engine


@pytest.mark.parametrize("table", [_ENDINGS, _LIMITS])
def test_the_column_contract_and_comments(endings_db: Engine, table: str) -> None:
    engine = endings_db
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                """
                SELECT column_name, data_type, is_nullable, column_default,
                       identity_generation
                  FROM information_schema.columns
                 WHERE table_schema = 'coord' AND table_name = :t
                 ORDER BY ordinal_position
                """
            ),
            {"t": table},
        ).fetchall()
    got = tuple((r[0], r[1], r[2], r[3] is not None) for r in rows)
    assert got == _EXPECTED[table]
    assert [r[0] for r in rows if r[4] == "ALWAYS"] == ["id"]
    assert {r[3] for r in rows if r[3] is not None} == {"now()"}
    for name, *_ in _EXPECTED[table]:
        assert column_comment(engine, table, name) == _expected_comment(table, name)
    table_comment = scalar(
        engine, "SELECT obj_description(to_regclass(:t))", t=f"coord.{table}"
    )
    assert table_comment == comment_body_from_source(
        _revision_source(), f"coord.{table}", object_kind="TABLE"
    )


def test_every_index_is_valid_and_is_the_intended_one(endings_db: Engine) -> None:
    for name, tail in _INDEX_TAILS.items():
        assert index_state(endings_db, name)[0], f"{name} is not valid"
        assert index_definition(endings_db, name) == f"CREATE INDEX {name} {tail}"


@pytest.mark.parametrize("table", [_ENDINGS, _LIMITS])
def test_every_check_in_the_database_has_a_row_that_breaks_it(
    endings_db: Engine, table: str
) -> None:
    with endings_db.connect() as conn:
        live = set(
            conn.execute(
                text(
                    "SELECT conname::text FROM pg_constraint "
                    "WHERE conrelid = to_regclass(:t) AND contype = 'c'"
                ),
                {"t": f"coord.{table}"},
            ).scalars()
        )
    broken = {f"ck_{table}_{c}" for t, _, c in _BROKEN if t == table}
    assert live == broken


@pytest.mark.parametrize(("table", "overrides", "check"), _BROKEN)
def test_a_row_that_breaks_a_check_is_refused_at_that_check(
    endings_db: Engine, table: str, overrides: Row, check: str
) -> None:
    base = _ending(check_run_id=1000) if table == _ENDINGS else _limit()
    _refused_at(endings_db, table, {**base, **overrides}, f"ck_{table}_{check}")


def test_every_word_and_boundary_value_is_admitted(endings_db: Engine) -> None:
    admitted: list[Row] = [
        {},
        *({"conclusion": w} for w in ("cancelled", "timed_out")),
        *(
            {"ended_by": w, "limit_step": None, "limit_basis": "program_report"}
            for w in ("job_limit", "self_stop")
        ),
        # A lost runner leaves nothing; an ordinary failure may still report its limit.
        {
            "ended_by": "runner_lost",
            "limit_step": None,
            "limit_secs": None,
            "limit_basis": None,
            "used_secs": None,
        },
        {"ended_by": "not_a_limit", "limit_basis": "program_report", "used_secs": 900},
        {"limit_basis": "program_report", "progress_basis": "count"},
        {"ci_cores_basis": "device_samples", "ci_cores_min": 0.5},
        {"progress_share": 0, "price_secs": 0, "usual_secs": 0, "used_secs": 0},
        {"progress_share": 1, "slots_busy": 0, "slots_total": 0},
        # One wrong value of a job's report becomes NULL and must not cost the row.
        {"progress_basis": None, "ci_cores_basis": None, "slots_total": None},
        {"progress_share": None, "ci_cores_min": None, "limit_secs": None},
    ]
    for i, overrides in enumerate(admitted):
        _insert(endings_db, _ENDINGS, _ending(**{"check_run_id": 2000 + i} | overrides))
    _insert(endings_db, _ENDINGS, _unread(check_run_id=2100))
    _insert(endings_db, _ENDINGS, _unread(check_run_id=2101, read_state="unreadable"))
    for overrides in (
        {},
        {"step_name": None, "step_place": 2},
        {"limit_minutes": None, "limit_expr": "${{ inputs.minutes }}"},
        {**_NO_STEP, "limit_on": "job"},
        _NO_LIMIT,
        {"workflow_name": None, "replaced_at": "2026-12-20T00:00:00Z"},
        # Committer times are not ordered, so the history may run backwards.
        {"replaced_at": "2026-12-01T00:00:00Z"},
    ):
        _insert(endings_db, _LIMITS, _limit(**overrides))


def test_repo_and_check_run_is_the_conflict_target(endings_db: Engine) -> None:
    engine = endings_db
    _insert(engine, _ENDINGS, _unread(check_run_id=3000))
    _refused_at(
        engine,
        _ENDINGS,
        _unread(check_run_id=3000),
        "uq_ci_run_endings_repo_check_run",
    )
    _insert(engine, _ENDINGS, _unread(check_run_id=3000, repo="qontinui/other"))
    # The webhook writes the pending row; the read then settles that same row.
    row = _ending(check_run_id=3000)
    cols = ", ".join(row)
    vals = ", ".join(f":{k}" for k in row)
    with engine.begin() as conn:
        conn.execute(
            text(
                f"INSERT INTO coord.{_ENDINGS} ({cols}) VALUES ({vals}) "
                "ON CONFLICT (repo, check_run_id) DO UPDATE SET "
                "read_state = EXCLUDED.read_state, read_at = EXCLUDED.read_at, "
                "ended_by = EXCLUDED.ended_by"
            ),
            row,
        )
        got = conn.execute(
            text(
                f"SELECT read_state, ended_by FROM coord.{_ENDINGS} "
                "WHERE repo = :r AND check_run_id = 3000"
            ),
            {"r": _REPO},
        ).fetchall()
    assert [tuple(r) for r in got] == [("read", "step_limit")]


def test_an_invalid_index_stops_the_upgrade_and_the_round_trip_is_clean() -> None:
    root = backend_root()
    url = admin_url_or_skip()
    with ephemeral_database(url, "coord_ci_endings_01_rt") as (engine, db_url):
        run_alembic(root, db_url, "upgrade", _PARENT_REVISION_ID)
        assert not index_exists(engine, _CHECK_RUNS_INDEX)
        with engine.begin() as conn:
            conn.execute(
                text(
                    """
                    INSERT INTO coord.pr_check_runs
                        (repo, head_sha, check_id, name, status, completed_at)
                    SELECT 'o/r', 'sha-' || k, k, 'ci / test',
                           CASE WHEN k % 5 = 0 THEN 'queued' ELSE 'completed' END,
                           CASE WHEN k % 5 = 0 THEN NULL
                                ELSE now() - make_interval(mins => k) END
                      FROM generate_series(1, 200) AS k
                    """
                )
            )

        def assert_applied() -> None:
            for table in (_ENDINGS, _LIMITS):
                assert table_exists(engine, "coord", table)
            for index in _INDEX_TAILS:
                assert index_state(engine, index)[0], f"{index} is not valid"

        def assert_absent() -> None:
            for table in (_ENDINGS, _LIMITS):
                assert not table_exists(engine, "coord", table), table

        # A killed CONCURRENTLY build: the index is there, INVALID, and nothing else.
        if is_superuser(engine):
            create = upgrade_execute_calls(_revision_path())[0].sql
            assert create is not None
            with engine.connect().execution_options(
                isolation_level="AUTOCOMMIT"
            ) as conn:
                conn.execute(text(create))
            invalidate_index(engine, _CHECK_RUNS_INDEX)
            refused = run_alembic(
                root, db_url, "upgrade", _REVISION_ID, expect_success=False
            )
            assert f"coord.{_CHECK_RUNS_INDEX} is INVALID" in refused.stderr
            assert_absent()
            with engine.begin() as conn:
                conn.execute(text(f"DROP INDEX coord.{_CHECK_RUNS_INDEX}"))
        else:
            warnings.warn(
                "not a superuser: the INVALID-index refusal did not run", stacklevel=1
            )

        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        assert_applied()
        run_alembic(root, db_url, "downgrade", _PARENT_REVISION_ID)
        assert_absent()
        for index in _INDEX_TAILS:
            assert not index_exists(engine, index), f"{index} survived the downgrade"
        assert scalar(engine, "SELECT count(*) FROM coord.pr_check_runs") == 200
        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        assert_applied()

        # A re-run over an applied schema keeps the tables and their rows.
        _insert(engine, _ENDINGS, _ending())
        _insert(engine, _LIMITS, _limit())
        run_alembic(root, db_url, "stamp", _PARENT_REVISION_ID)
        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        assert_applied()
        for table in (_ENDINGS, _LIMITS):
            assert scalar(engine, f"SELECT count(*) FROM coord.{table}") == 1, table
