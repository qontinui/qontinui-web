"""Behaviour test for the ``git_ref_events_default_branch_push_01`` revision.

The revision adds ``coord.git_ref_events.default_branch_push BOOLEAN NULL`` and
the partial index ``idx_git_ref_events_default_branch_advances`` on
``(repo, received_at) WHERE default_branch_push IS TRUE AND change_type <>
'delete'``, built ``CONCURRENTLY``. coord's repo_intake counts default-branch
advances through it (plan
``2026-11-30-repo-intake-holds-a-direct-push-repo-on-a-pr-backlog-its-work-cannot-deepen``
Phases 2 and 3; coord's half is qontinui-coord#4831).

What is asserted
================

1. **The upgrade path is what coord's migration classifier admits.** It is read
   statically, so it runs where the database walk skips. Every ``op.execute``
   argument is a static literal: the lock bound, ONE nullable ``ADD COLUMN``
   with no forbidden clause, its ``COMMENT``, the lock reset, then ONE ``CREATE
   INDEX CONCURRENTLY IF NOT EXISTS`` alone in an ``autocommit_block``. There is
   no backfill, no ``DROP`` and no ``get_bind``. The downgrade drops the index
   concurrently before the column. The ``Revises:`` docstring line names the
   parent ``down_revision`` declares.
2. Nothing exists at the parent revision.
3. **NULL is "not recorded".** After the upgrade the column is BOOLEAN,
   nullable and has no default. Its comment is the one the revision source
   writes, and every row written before the revision reads NULL.
4. The index is **``indisvalid``** and exactly the intended definition,
   predicate included.
5. **coord's reads ride it and count what they should.** The advance read
   (``DEFAULT_BRANCH_ADVANCES_SQL``) is planned both ways a bound read can be.
   The custom plan is planned with the bound values, which is how coord runs
   it: tokio-postgres ``query(&str)`` prepares the statement on each call. The
   generic plan is planned without them, which is what a cached statement can
   switch to, and it cannot lean on the values. The Phase 4 claim's per-gate
   shape is planned too. On a known set of rows the read counts a create and
   an update of the default branch, once per sha. It skips a delete, another
   branch, a tag, an unrecorded row and a row outside the window.
6. **A read that does not exclude deletes cannot use it.** Every other
   droppable index is gone and sequential scans are priced out, so assertion 5
   measures the partial predicate, not an index any ``repo`` read could ride.
   The seeded delete carries a sha, so such a read would also count one more.
7. **A re-run is safe.** It leaves a VALID index alone (same oid) and every
   recorded flag in place, and rebuilds a dropped index over flagged rows. It
   also keeps an INVALID index, which is why the revision's docstring has the
   post-deploy ``indisvalid`` read.
8. Downgrade removes the index and the column and leaves every row; a second
   upgrade re-applies.

Substrate comes from ``_alembic_harness``: an ephemeral database inside the
test Postgres, skipped when none is reachable. ⚠️ A skip proves nothing — point
it at a live instance with ``QONTINUI_TEST_PG_DSN`` (``ephemeral-db.sh start
pgvector``).
"""

from __future__ import annotations

import ast
import re
import warnings
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine

from tests._alembic_harness import (
    admin_database_url,
    alter_statement,
    backend_root,
    backfill_statements,
    can_connect,
    collapsed_upper,
    column_comment,
    column_info,
    comment_body_from_source,
    declared_parent_revision_id,
    drop_statements,
    ephemeral_database,
    forbidden_add_clauses,
    index_definition,
    index_exists,
    index_oid,
    index_state,
    invalidate_index,
    is_superuser,
    run_alembic,
    upgrade_execute_calls,
)

_REVISION_ID = "git_ref_events_default_branch_push_01"
_REVISION_FILENAME = f"{_REVISION_ID}.py"
_REVISION_PATH = backend_root() / "alembic" / "versions" / _REVISION_FILENAME
_SOURCE = _REVISION_PATH.read_text(encoding="utf-8")
# Read from the revision's own down_revision, which is re-pointed as main moves.
_PARENT_REVISION_ID = declared_parent_revision_id(_SOURCE, _REVISION_FILENAME)

_TABLE = "git_ref_events"
_COLUMN = "default_branch_push"
_QUALIFIED_COLUMN = f"coord.{_TABLE}.{_COLUMN}"
_INDEX_NAME = "idx_git_ref_events_default_branch_advances"
_ADVANCE_PREDICATE = "default_branch_push IS TRUE AND change_type <> 'delete'"
_EXPECTED_DEFINITION = (
    f"CREATE INDEX {_INDEX_NAME} ON coord.git_ref_events USING btree "
    "(repo, received_at) WHERE ((default_branch_push IS TRUE) AND "
    "(change_type <> 'delete'::text))"
)
# The repo whose rows `_seed_flagged` states exactly, and its expected
# (human, bot) advance count.
_HOT_REPO = "o/hot"
_HOT_ADVANCES = (3, 2)
# A seeded repo with about 430 default-branch advances in the window.
_BUSY_REPO = "o/repo-10"
# The two plans a bound read can get (see `_prepared`).
_CUSTOM = "force_custom_plan"
_GENERIC = "force_generic_plan"
_PLAN_MODES = (_CUSTOM, _GENERIC)

# coord `launch_budget_store.rs` DEFAULT_BRANCH_ADVANCES_SQL, as coord spells it
# (qontinui-coord#4831).
_ADVANCES = """
    SELECT repo,
           count(DISTINCT new_sha) FILTER (WHERE actor_is_bot IS NOT TRUE) AS human,
           count(DISTINCT new_sha) FILTER (WHERE actor_is_bot IS TRUE) AS bot
      FROM coord.git_ref_events
     WHERE repo = ANY($1) AND default_branch_push IS TRUE AND change_type <> 'delete'
       AND received_at >= $2
     GROUP BY repo
"""
# The per-gate advance subquery of coord's Phase 4 claim
# (`repo_intake_gates_open_on_direct_landing_repos_sql`), with its repo bound.
_CLAIM_ADVANCES = """
    SELECT count(DISTINCT e.new_sha) FILTER (WHERE e.actor_is_bot IS NOT TRUE) AS human,
           count(DISTINCT e.new_sha) FILTER (WHERE e.actor_is_bot IS TRUE) AS bot
      FROM coord.git_ref_events e
     WHERE e.repo = :repo AND e.default_branch_push IS TRUE
       AND e.change_type <> 'delete' AND e.received_at >= now() - interval '7 days'
"""
# Counts the default branch's pushes without excluding deletes: the index
# predicate cannot be proved from it.
_DELETES_INCLUDED = """
    SELECT count(DISTINCT new_sha) FROM coord.git_ref_events
     WHERE repo = :repo AND default_branch_push IS TRUE
       AND received_at >= now() - interval '7 days'
"""


def _seed_before(engine: Engine) -> None:
    """Rows written before the revision, as coord's oplog holds them today.

    200,000 ref events across twenty repos over about 139 days: one in ten a
    push to ``main``, the rest agent branches, with creates and deletes mixed
    in. That is enough rows that a read which cannot use the partial index pays
    for it.
    """
    with engine.begin() as conn:
        conn.execute(
            text(
                """
                INSERT INTO coord.git_ref_events
                    (repo, ref, ref_type, change_type, old_sha, new_sha,
                     actor_is_bot, received_at)
                SELECT 'o/repo-' || (g % 20),
                       CASE WHEN g % 10 = 0 THEN 'refs/heads/main'
                            ELSE 'refs/heads/agent/b-' || g END,
                       'branch',
                       CASE WHEN g % 7 = 0 THEN 'delete'
                            WHEN g % 5 = 0 THEN 'create' ELSE 'update' END,
                       md5('old:' || g), md5('new:' || g), g % 3 = 0,
                       now() - make_interval(mins => g)
                  FROM generate_series(1, 200000) AS g
                """
            )
        )


def _seed_flagged(engine: Engine) -> None:
    """Rows coord's Phase 3 writer records after the revision, flag set.

    A fortnight of pushes, flagged ``true`` for ``main`` and ``false`` for every
    other branch, plus a known set on ``_HOT_REPO`` whose advance count is
    ``_HOT_ADVANCES``.
    """
    with engine.begin() as conn:
        conn.execute(
            text(
                """
                INSERT INTO coord.git_ref_events
                    (repo, ref, ref_type, change_type, old_sha, new_sha,
                     actor_is_bot, received_at, default_branch_push)
                SELECT 'o/repo-' || (g % 20),
                       CASE WHEN g % 10 = 0 THEN 'refs/heads/main'
                            ELSE 'refs/heads/agent/f-' || g END,
                       'branch',
                       CASE WHEN g % 7 = 0 THEN 'delete'
                            WHEN g % 5 = 0 THEN 'create' ELSE 'update' END,
                       md5('fold:' || g), md5('fnew:' || g), g % 3 = 0,
                       now() - make_interval(mins => g),
                       g % 10 = 0
                  FROM generate_series(1, 20000) AS g
                """
            )
        )
        conn.execute(
            text(
                """
                INSERT INTO coord.git_ref_events
                    (repo, ref, ref_type, change_type, new_sha, actor_is_bot,
                     received_at, default_branch_push)
                VALUES
                    -- Advances. Two human updates, the second delivered twice
                    -- (one sha counts once), a human create of the default
                    -- branch, and two bot updates.
                    (:repo, 'refs/heads/main', 'branch', 'update', 'h1', false,
                     now() - interval '1 hour', true),
                    (:repo, 'refs/heads/main', 'branch', 'update', 'h2', false,
                     now() - interval '2 hours', true),
                    (:repo, 'refs/heads/main', 'branch', 'update', 'h2', false,
                     now() - interval '2 hours', true),
                    (:repo, 'refs/heads/main', 'branch', 'create', 'h3', false,
                     now() - interval '3 days', true),
                    (:repo, 'refs/heads/main', 'branch', 'update', 'b1', true,
                     now() - interval '4 hours', true),
                    (:repo, 'refs/heads/main', 'branch', 'update', 'b2', true,
                     now() - interval '5 days', true),
                    -- Not advances. A delete of the default branch (its sha
                    -- is non-NULL, so counting deletes would change the
                    -- count); another branch; a tag push; a create webhook
                    -- event (not recorded); a push a coord build that does
                    -- not set the flag wrote; and a push outside the window.
                    (:repo, 'refs/heads/main', 'branch', 'delete', 'd1', false,
                     now() - interval '1 day', true),
                    (:repo, 'refs/heads/agent/x', 'branch', 'update', 'x1', false,
                     now() - interval '1 hour', false),
                    (:repo, 'refs/tags/v1', 'tag', 'create', 'x2', false,
                     now() - interval '1 hour', false),
                    (:repo, 'refs/heads/main', 'branch', 'create', NULL, false,
                     now() - interval '1 hour', NULL),
                    (:repo, 'refs/heads/main', 'branch', 'update', 'x3', false,
                     now() - interval '1 hour', NULL),
                    (:repo, 'refs/heads/main', 'branch', 'update', 'x4', false,
                     now() - interval '30 days', true)
                """
            ),
            {"repo": _HOT_REPO},
        )


def _analyze(engine: Engine) -> None:
    with engine.begin() as conn:
        conn.execute(text("ANALYZE coord.git_ref_events"))


def _row_count(engine: Engine) -> int:
    with engine.connect() as conn:
        return int(
            conn.execute(text("SELECT count(*) FROM coord.git_ref_events")).scalar_one()
        )


def _flag_counts(engine: Engine) -> tuple[int, int, int]:
    """``(true, false, NULL)`` row counts of the flag."""
    with engine.connect() as conn:
        row = conn.execute(
            text(
                """
                SELECT count(*) FILTER (WHERE default_branch_push IS TRUE),
                       count(*) FILTER (WHERE default_branch_push IS FALSE),
                       count(*) FILTER (WHERE default_branch_push IS NULL)
                  FROM coord.git_ref_events
                """
            )
        ).one()
    return int(row[0]), int(row[1]), int(row[2])


def _table_pages(engine: Engine) -> int:
    with engine.connect() as conn:
        return int(
            conn.execute(
                text(
                    "SELECT relpages FROM pg_class "
                    "WHERE oid = CAST('coord.git_ref_events' AS regclass)"
                )
            ).scalar_one()
        )


def _prepared(
    engine: Engine,
    sql: str,
    types: str,
    args: str,
    *,
    plan_mode: str,
    explain: str | None,
) -> list[Any]:
    """Run ``sql`` as a prepared statement under ``plan_cache_mode =
    <plan_mode>``: its rows, or its ``EXPLAIN <explain>`` lines.

    ``force_custom_plan`` plans it with its bound values, as coord runs its
    read. ``force_generic_plan`` plans it without them, as a cached statement
    can switch to.
    """
    assert plan_mode in _PLAN_MODES, plan_mode
    with engine.connect() as conn:
        tx = conn.begin()
        try:
            conn.execute(text(f"SET LOCAL plan_cache_mode = {plan_mode}"))
            conn.exec_driver_sql(f"PREPARE gre_adv ({types}) AS {sql}")
            prefix = "" if explain is None else f"EXPLAIN {explain}"
            rows = conn.exec_driver_sql(f"{prefix} EXECUTE gre_adv ({args})").all()
            conn.exec_driver_sql("DEALLOCATE gre_adv")
            return list(rows)
        finally:
            tx.rollback()


def _advance_plan(
    engine: Engine, repo: str, *, plan_mode: str = _GENERIC, analyze: bool = False
) -> str:
    options = "(ANALYZE, BUFFERS)" if analyze else ""
    rows = _prepared(
        engine,
        _ADVANCES,
        "text[], timestamptz",
        f"ARRAY['{repo}'], now() - interval '7 days'",
        plan_mode=plan_mode,
        explain=options,
    )
    return "\n".join(str(r[0]) for r in rows)


def _advances(
    engine: Engine, repo: str, *, plan_mode: str = _GENERIC
) -> dict[str, tuple[int, int]]:
    rows = _prepared(
        engine,
        _ADVANCES,
        "text[], timestamptz",
        f"ARRAY['{repo}'], now() - interval '7 days'",
        plan_mode=plan_mode,
        explain=None,
    )
    return {str(r[0]): (int(r[1]), int(r[2])) for r in rows}


def _explain(engine: Engine, sql: str, params: dict[str, Any]) -> str:
    with engine.connect() as conn:
        rows = conn.execute(text(f"EXPLAIN {sql}"), params).all()
    return "\n".join(str(r[0]) for r in rows)


def _plan_with_no_alternative(engine: Engine, sql: str, params: dict[str, Any]) -> str:
    """The plan of a read when this index is the only droppable index left.

    Every other droppable index goes, inside a transaction that is rolled back,
    and a sequential scan is priced out. If the partial predicate can be proved
    from the read's clauses the planner may name this index; if it cannot, no
    cost can make it.
    """
    with engine.connect() as conn:
        tx = conn.begin()
        try:
            others = conn.execute(
                text(
                    """
                    SELECT i.indexrelid::regclass::text
                      FROM pg_index i
                     WHERE i.indrelid = 'coord.git_ref_events'::regclass
                       AND i.indexrelid <> CAST(:idx AS regclass)
                       AND NOT EXISTS (
                           SELECT 1 FROM pg_constraint c WHERE c.conindid = i.indexrelid)
                    """
                ),
                {"idx": f"coord.{_INDEX_NAME}"},
            ).scalars()
            for name in list(others):
                conn.execute(text(f"DROP INDEX {name}"))
            conn.execute(text("SET LOCAL enable_seqscan = off"))
            rows = conn.execute(text(f"EXPLAIN {sql}"), params).all()
            return "\n".join(str(r[0]) for r in rows)
        finally:
            tx.rollback()


def _top_buffers(plan: str) -> int:
    """The buffers the whole statement touched: the plan's first Buffers line."""
    first = re.search(r"Buffers: shared(?: hit=(\d+))?(?: read=(\d+))?", plan)
    assert first is not None, plan
    return int(first.group(1) or 0) + int(first.group(2) or 0)


def _drop_index_concurrently(engine: Engine) -> None:
    """The docstring's remedy for an INVALID index, by hand."""
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
        conn.execute(text(f"DROP INDEX CONCURRENTLY coord.{_INDEX_NAME}"))


def test_the_upgrade_path_is_classifier_safe() -> None:
    """Coord's classifier admits static ``op.execute`` literals, a nullable ADD
    and a CONCURRENTLY build in an autocommit block. It rejects a read through
    ``op.get_bind().execute`` and a DROP on the upgrade path, and a Reject parks
    the PR on its author. An in-migration repair of an INVALID index is both,
    so this reddens if one comes back.
    """
    calls = upgrade_execute_calls(_REVISION_PATH)
    statements = [c.sql for c in calls if c.sql is not None]
    assert len(statements) == len(calls), (
        "every op.execute argument on the upgrade path is one static literal"
    )
    # The lock bound, the ADD, its COMMENT and the lock reset run in the
    # migration's transaction; the CONCURRENTLY build alone runs outside it.
    in_block = [False, False, False, False, True]
    assert [c.in_autocommit_block for c in calls] == in_block
    assert collapsed_upper(statements[0]) == "SET LOCAL LOCK_TIMEOUT = '3S'"
    add = alter_statement(statements, "coord", _TABLE, "ADD")
    assert add is statements[1]
    assert collapsed_upper(add) == (
        "ALTER TABLE COORD.GIT_REF_EVENTS "
        "ADD COLUMN IF NOT EXISTS DEFAULT_BRANCH_PUSH BOOLEAN"
    )
    assert not forbidden_add_clauses(add), "NULL is load-bearing: 'not recorded'"
    assert re.match(
        r"\s*COMMENT\s+ON\s+COLUMN\s+" + re.escape(_QUALIFIED_COLUMN) + r"\s+IS\b",
        statements[2],
    ), statements[2]
    assert collapsed_upper(statements[3]) == "SET LOCAL LOCK_TIMEOUT = DEFAULT"
    assert collapsed_upper(statements[4]) == (
        "CREATE INDEX CONCURRENTLY IF NOT EXISTS "
        "IDX_GIT_REF_EVENTS_DEFAULT_BRANCH_ADVANCES "
        "ON COORD.GIT_REF_EVENTS (REPO, RECEIVED_AT) "
        "WHERE DEFAULT_BRANCH_PUSH IS TRUE AND CHANGE_TYPE <> 'DELETE'"
    )
    assert not backfill_statements(statements), (
        "rows written before the revision must keep NULL"
    )
    assert not drop_statements(statements), drop_statements(statements)

    module = ast.parse(_SOURCE)
    functions = {
        n.name
        for n in module.body
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
    }
    assert functions == {"upgrade", "downgrade"}, (
        f"a module-level helper is read by the classifier as well: {sorted(functions)}"
    )
    assert not any(isinstance(n, ast.Lambda) for n in ast.walk(module)), (
        "a lambda is a helper the classifier reads as well"
    )
    binds = [
        node.lineno
        for node in ast.walk(module)
        if isinstance(node, ast.Attribute) and node.attr == "get_bind"
    ]
    assert not binds, f"get_bind anywhere in the revision, at lines {binds}"

    down = upgrade_execute_calls(_REVISION_PATH, function="downgrade")
    down_statements = [c.sql for c in down if c.sql is not None]
    assert len(down_statements) == len(down) == 4, down
    assert [c.in_autocommit_block for c in down] == [True, False, False, False]
    assert collapsed_upper(down_statements[0]) == (
        "DROP INDEX CONCURRENTLY IF EXISTS "
        "COORD.IDX_GIT_REF_EVENTS_DEFAULT_BRANCH_ADVANCES"
    )
    assert collapsed_upper(down_statements[2]) == (
        "ALTER TABLE COORD.GIT_REF_EVENTS DROP COLUMN IF EXISTS DEFAULT_BRANCH_PUSH"
    )


def test_the_docstring_and_comment_agree_with_the_code() -> None:
    """The ``Revises:`` line names the declared parent (the file is re-pointed
    as main moves, and a stale line misleads the next re-point), and the column
    comment states the advance predicate the index is built on."""
    docstring = ast.get_docstring(ast.parse(_SOURCE)) or ""
    assert re.findall(r"^Revision ID: (\S+)$", docstring, re.M) == [_REVISION_ID]
    assert re.findall(r"^Revises: (\S+)$", docstring, re.M) == [_PARENT_REVISION_ID], (
        "the docstring's Revises: line must name the parent down_revision declares"
    )
    comment = comment_body_from_source(_SOURCE, _QUALIFIED_COLUMN)
    assert _ADVANCE_PREDICATE in comment, comment
    assert "NULL never means false" in comment, comment


@pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason=(
        "Postgres not reachable at the conftest URL. CI provisions a postgres "
        "service; locally, set QONTINUI_TEST_PG_DSN to a reachable instance."
    ),
)
def test_git_ref_events_default_branch_push_01_records_and_serves_advances() -> None:
    root = backend_root()
    expected_comment = comment_body_from_source(_SOURCE, _QUALIFIED_COLUMN)

    with ephemeral_database(admin_database_url(), "git_ref_events_dbp_test") as (
        engine,
        url,
    ):
        # 2. Parent revision: neither the column nor the index exists yet.
        run_alembic(root, url, "upgrade", _PARENT_REVISION_ID)
        assert column_info(engine, _TABLE, _COLUMN) is None
        assert not index_exists(engine, _INDEX_NAME)
        _seed_before(engine)
        rows_before = _row_count(engine)

        # 3. Apply: a nullable BOOLEAN with no default, its comment, every
        # existing row NULL ("not recorded", never false).
        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert column_info(engine, _TABLE, _COLUMN) == ("boolean", "YES", None)
        assert column_comment(engine, _TABLE, _COLUMN) == expected_comment
        assert _flag_counts(engine) == (0, 0, rows_before), (
            "nothing is backfilled: a row written before the revision reads NULL"
        )

        # 4. The index is VALID and exactly the definition the reads rely on.
        assert index_exists(engine, _INDEX_NAME)
        assert index_state(engine, _INDEX_NAME)[0], (
            "a killed CONCURRENTLY build leaves an INVALID index that "
            "IF NOT EXISTS would skip on re-run; existence is not enough"
        )
        assert index_definition(engine, _INDEX_NAME) == _EXPECTED_DEFINITION

        # 5. coord's writer starts flagging rows. Its advance read rides the
        # index with its values and without them, bounded well below the
        # table...
        _seed_flagged(engine)
        _analyze(engine)
        rows_total = _row_count(engine)
        pages = _table_pages(engine)
        for plan_mode in _PLAN_MODES:
            plan = _advance_plan(engine, _BUSY_REPO, plan_mode=plan_mode, analyze=True)
            assert _INDEX_NAME in plan, (
                f"the advance read must plan on the index ({plan_mode}):\n{plan}"
            )
            buffers = _top_buffers(plan)
            assert buffers * 4 < pages, (
                f"the advance read ({plan_mode}) touched {buffers} buffers of a "
                f"{pages}-page table: not index-bounded:\n{plan}"
            )
            # ...and counts what it should, through that plan.
            assert _advances(engine, _HOT_REPO, plan_mode=plan_mode) == {
                _HOT_REPO: _HOT_ADVANCES
            }, plan_mode
        # The Phase 4 claim's per-gate shape rides it and counts the same.
        plan = _explain(engine, _CLAIM_ADVANCES, {"repo": _HOT_REPO})
        assert _INDEX_NAME in plan, f"the claim's advance read must plan on it:\n{plan}"
        with engine.connect() as conn:
            row = conn.execute(text(_CLAIM_ADVANCES), {"repo": _HOT_REPO}).one()
        assert (int(row[0]), int(row[1])) == _HOT_ADVANCES

        # 6. Sensitivity: a read that does not exclude deletes cannot prove the
        # predicate, so assertion 5 measures the predicate.
        plan = _plan_with_no_alternative(engine, _DELETES_INCLUDED, {"repo": _HOT_REPO})
        assert _INDEX_NAME not in plan, (
            f"a read that keeps deletes must NOT match this partial index:\n{plan}"
        )
        # The seeded delete carries a sha, so the count above can fail: a read
        # that kept deletes would count it.
        with engine.connect() as conn:
            kept = conn.execute(
                text(_DELETES_INCLUDED), {"repo": _HOT_REPO}
            ).scalar_one()
        assert int(kept) == sum(_HOT_ADVANCES) + 1, kept

        # 7. A re-run leaves the VALID index untouched and every flag in place.
        oid_before = index_oid(engine, _INDEX_NAME)
        flags_before = _flag_counts(engine)
        run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert index_state(engine, _INDEX_NAME)[0], "a re-run must leave a VALID index"
        assert index_oid(engine, _INDEX_NAME) == oid_before, (
            "a re-run must leave a VALID index untouched, not drop and rebuild it"
        )
        assert _flag_counts(engine) == flags_before, (
            "ADD COLUMN IF NOT EXISTS must keep every recorded flag"
        )
        assert column_comment(engine, _TABLE, _COLUMN) == expected_comment

        # The docstring's remedy (drop the index by hand, re-run the CREATE)
        # rebuilds it over rows that already carry flags.
        _drop_index_concurrently(engine)
        run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert index_state(engine, _INDEX_NAME)[0], "a rebuilt index must be VALID"
        assert index_definition(engine, _INDEX_NAME) == _EXPECTED_DEFINITION
        assert index_oid(engine, _INDEX_NAME) != oid_before
        _analyze(engine)
        assert _INDEX_NAME in _advance_plan(engine, _BUSY_REPO)
        assert _advances(engine, _HOT_REPO) == {_HOT_REPO: _HOT_ADVANCES}

        # A re-run keeps an INVALID index and reports success, which is why the
        # revision's docstring has the post-deploy indisvalid read. Marking the
        # index INVALID takes a superuser, which CI's database role is;
        # elsewhere this step is skipped and the rest still runs.
        if is_superuser(engine):
            invalidate_index(engine, _INDEX_NAME)
            run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
            run_alembic(root, url, "upgrade", _REVISION_ID)
            assert not index_state(engine, _INDEX_NAME)[0], (
                "IF NOT EXISTS keeps an INVALID index and the upgrade reports "
                "success: the post-deploy indisvalid read is the only thing "
                "that sees this"
            )
        else:
            warnings.warn(
                "not a superuser: the INVALID-index half of assertion 7 did not run",
                stacklevel=1,
            )

        # 8. Downgrade removes the index and the column; every row survives.
        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        assert not index_exists(engine, _INDEX_NAME)
        assert column_info(engine, _TABLE, _COLUMN) is None
        assert _row_count(engine) == rows_total, "downgrade must not touch a row"

        # Re-applying leaves no residue: a VALID index, and every row NULL again
        # (the downgrade discarded the flags, as its docstring says).
        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert index_state(engine, _INDEX_NAME)[0], "re-applied index must be VALID"
        assert index_definition(engine, _INDEX_NAME) == _EXPECTED_DEFINITION
        assert column_info(engine, _TABLE, _COLUMN) == ("boolean", "YES", None)
        assert _flag_counts(engine) == (0, 0, rows_total)
