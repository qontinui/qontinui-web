"""Behaviour test for the ``coord_pr_events_phantom_close_head_idx`` revision.

The revision adds the partial expression index ``idx_pr_events_phantom_close_head``
on ``coord.pr_events (repo, pr_number, (payload->>'head_sha'))`` restricted to
delivered ``phantom_close_notice`` markers, so the open-PR listing's
``PHANTOM_CLOSE_NOTICE_NOT_EXISTS`` probe (qontinui-coord
``crates/coord/src/pr_merge/mod.rs``) reaches only the markers of the PR's own
head instead of fetching every phantom notice of the PR from the heap (plan
``2026-12-01-phantom-close-notice-partial-index-for-the-open-pr-listing``
Phase 1, finding ``e1cba4d3``).

What is asserted
================

Without a database (always runs):

1. **Chain wiring.** ``revision`` / ``down_revision`` match the pins below, the
   parent names exactly one real sibling, no other revision declares the same
   parent (read through the head gate's own parser, so a fork is caught here
   too), and the docstring's ``Revises:`` header agrees with the assignment.
2. **The upgrade path is what coord's merge classifier auto-lands**: one static
   ``CREATE INDEX CONCURRENTLY IF NOT EXISTS`` literal in an autocommit block, and
   every call in ``upgrade()`` pinned (the block, ``op.execute``, nothing more);
   no ``get_bind`` anywhere, no module-level helper. The downgrade is one static
   ``DROP INDEX CONCURRENTLY IF EXISTS`` in an autocommit block, pinned the same
   way, and ``check_coord_column_drops`` finds nothing.
3. **The partial predicate spells the literals coord's NOT EXISTS spells.** The
   planner proves a partial index usable only when the statement's ``WHERE``
   implies the index's predicate, so both literals must match coord's.

Against a real Postgres (skipped when none is reachable):

4. Nothing exists at the parent revision.
5. After upgrade the index exists, is **``indisvalid``**, and is exactly the
   intended definition, the partial predicate included.
6. **The NOT EXISTS rides it, under BOTH a custom and a generic plan.**
   ``_PHANTOM_NOT_EXISTS`` below is a literal copy of coord's
   ``PHANTOM_CLOSE_NOTICE_NOT_EXISTS``, correlated against a seeded
   ``coord.repo_branches`` in the ``OR`` shape of the open-PR listing (which
   keeps it a sub-plan rather than an anti-join), run as a prepared statement
   with the repo array bound, as coord runs it. Each correlated PR carries a
   ``phantom_close_notice`` row at another head plus a long run of
   ``closed: false`` rows at its own head. On this seed both modes hash the
   sub-plan at both revisions: the no-index baseline is a sequential scan that
   reads every notice and rejects the ``closed: false`` runs in the heap. With
   the index the plan names it (never as an ``Index Only Scan``, see the
   revision's docstring) and its buffers are at least 3x lower than that
   baseline's. Production's prepared shape probed per row at the parent revision
   (per coord finding ``e1cba4d3``); assertion 7 covers that form, and the plan's
   Phase 3 EXPLAIN reads which form production takes after the deploy.
7. **The per-row probe rides it, under BOTH plan modes.** The NOT EXISTS's own
   body as one prepared statement, with ``rb.repo`` / ``rb.pr_number`` /
   ``rb.head_sha`` as bound ``$1`` / ``$2`` / ``$3`` (each execution of the
   correlated sub-plan is exactly this lookup), plans on this index with an
   ``Index Cond`` on all three key columns, the ``head_sha`` expression included.
8. **Implication, not cost.** With every other index dropped and sequential
   scans priced out, the NOT EXISTS still plans on it in both modes, and a variant
   without the ``closed`` conjunct, whose rows are not a subset of the index's,
   cannot.
9. A re-run leaves the VALID index untouched (same oid), and KEEPS an INVALID
   one while reporting success. There is deliberately no in-migration repair:
   coord's migration classifier rejects ``op.get_bind().execute`` and a ``DROP``
   on the upgrade path, so assertion 2 also pins that none is added. The
   post-deploy ``indisvalid`` read owns the repair.
10. Downgrade removes the index and leaves every row; a second upgrade
    re-applies.

The statement's answer over the seed is checked only so the plans above are
measured over rows it actually returns; that it returns the same rows with and
without the index is a property of Postgres. Phase 2 of the plan pins coord's
side (the real listing SQL, EXPLAINed against a copy of the table carrying only
this index); this test reddens if the revision's side moves.

Substrate comes from ``_alembic_harness``: an ephemeral database inside the
test Postgres, skipped when none is reachable (``QONTINUI_TEST_PG`` points it
at a non-default host:port).
"""

from __future__ import annotations

import ast
import re
import sys
import warnings
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine

from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    declared_parent_revision_ids,
    ephemeral_database,
    index_definition,
    index_exists,
    index_oid,
    index_state,
    invalidate_index,
    is_superuser,
    load_revision_module,
    run_alembic,
    upgrade_execute_calls,
)

_REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(_REPO_ROOT / "scripts" / "ci"))

import check_coord_column_drops as guard  # noqa: E402

_REVISION_ID = "coord_pr_events_phantom_close_head_idx"
_PARENT_REVISION_ID = "agent_launch_01_agent_launch_dispatches"
_REVISION_FILENAME = f"{_REVISION_ID}.py"
_INDEX_NAME = "idx_pr_events_phantom_close_head"

_REPO = "o/phantom-idx-test"
# `_REPO`'s PRs: the rows the listing correlates. Each carries one delivered
# marker at another head and a long run of `closed: false` markers at its own
# head (a close PATCH that kept failing after the comment was posted): rows every
# no-index plan reads and rejects in the heap, and the index leaves out.
_LISTED_PRS = 30
_OTHER_HEADS_PER_PR = 1
_UNCLOSED_PER_PR = 30

_EXPECTED_DEFINITION = (
    f"CREATE INDEX {_INDEX_NAME} ON coord.pr_events USING btree "
    "(repo, pr_number, ((payload ->> 'head_sha'::text))) "
    "WHERE ((event_kind = 'phantom_close_notice'::text) AND "
    "(COALESCE((payload ->> 'closed'::text), 'true'::text) = 'true'::text))"
)

# `PHANTOM_CLOSE_NOTICE_NOT_EXISTS` in coord's `crates/coord/src/pr_merge/mod.rs`
# (~:22593 at coord 3d7ddd4dd), as coord spells it. A literal copy on purpose: the
# index serves coord only while the two predicates match. `rb` is the
# `coord.repo_branches` alias of the enclosing query.
_PHANTOM_NOT_EXISTS = (
    "NOT EXISTS ( "
    "SELECT 1 FROM coord.pr_events pce "
    "WHERE pce.repo = rb.repo AND pce.pr_number = rb.pr_number "
    "AND pce.event_kind = 'phantom_close_notice' "
    "AND pce.payload->>'head_sha' = rb.head_sha "
    "AND COALESCE(pce.payload->>'closed', 'true') = 'true' )"
)

# The same probe without the `closed` conjunct (the shape of readers that omit
# it). Its rows are not a subset of the index's, so the planner must not use it.
_CLOSED_CONJUNCT = " AND COALESCE(pce.payload->>'closed', 'true') = 'true'"
_PHANTOM_NOT_EXISTS_NO_CLOSED = _PHANTOM_NOT_EXISTS.replace(_CLOSED_CONJUNCT, "")
assert _PHANTOM_NOT_EXISTS_NO_CLOSED != _PHANTOM_NOT_EXISTS, "variant lost its cut"


def _listing_sql(not_exists: str) -> str:
    """The open-PR listing's shape around the probe, with the repo array as ``$1``.

    As in coord's ``query_open_prs_on``, the probe sits inside an ``OR`` arm for
    ``merged`` rows, which keeps it a sub-plan, and the repo scope is a
    bound array.
    """
    return (
        "SELECT rb.repo, rb.pr_number FROM coord.repo_branches rb "
        "WHERE rb.pr_number IS NOT NULL "
        "AND (rb.pr_state IN ('open', 'draft') "
        f"OR (rb.pr_state = 'merged' AND {not_exists})) "
        "AND rb.repo = ANY($1::text[]) "
        "ORDER BY rb.repo, rb.pr_number"
    )


# The NOT EXISTS's body with its three correlated references bound, which is
# exactly the lookup each execution of the correlated sub-plan makes.
_PROBE_SQL = (
    "SELECT 1 FROM coord.pr_events pce "
    "WHERE pce.repo = $1 AND pce.pr_number = $2 "
    "AND pce.event_kind = 'phantom_close_notice' "
    "AND pce.payload->>'head_sha' = $3 "
    "AND COALESCE(pce.payload->>'closed', 'true') = 'true'"
)
_PROBE_PARAMS = "text, bigint, text"

_LISTING_SQL = _listing_sql(_PHANTOM_NOT_EXISTS)
_LISTING_NO_CLOSED_SQL = _listing_sql(_PHANTOM_NOT_EXISTS_NO_CLOSED)
_LISTING_PARAMS = "text[]"
_LISTING_ARGS = f"ARRAY['{_REPO}']::text[]"

# The NOT EXISTS's WHERE, as coord spells it, for the no-database check.
_COORD_PREDICATE = (
    "pce.event_kind = 'phantom_close_notice' "
    "AND COALESCE(pce.payload->>'closed', 'true') = 'true'"
)
assert all(part in _PHANTOM_NOT_EXISTS for part in _COORD_PREDICATE.split(" AND "))

_MODES = ("force_custom_plan", "force_generic_plan")

_NEEDS_PG = pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason=(
        "Postgres not reachable at the conftest URL. CI provisions a postgres "
        "service; locally, set QONTINUI_TEST_PG to a reachable host:port."
    ),
)


# ---------------------------------------------------------------------------
# source helpers
# ---------------------------------------------------------------------------


def _revision_path() -> Path:
    return backend_root() / "alembic" / "versions" / _REVISION_FILENAME


def _revision_source() -> str:
    return _revision_path().read_text(encoding="utf-8")


def _squash(sql: str) -> str:
    return re.sub(r"\s+", " ", sql).strip()


#: The only calls either function may make, as ``ast.unparse`` renders them:
#: the autocommit block, and the one ``op.execute`` inside it.
_ONLY_CALLS = ["op.execute", "op.get_context", "op.get_context().autocommit_block"]


def _calls_in(path: Path, function: str) -> list[str]:
    """Every call in ``function``, each callee unparsed, sorted."""
    module = ast.parse(path.read_text(encoding="utf-8"))
    body = next(
        n for n in module.body if isinstance(n, ast.FunctionDef) and n.name == function
    )
    return sorted(
        ast.unparse(n.func) for n in ast.walk(body) if isinstance(n, ast.Call)
    )


# ---------------------------------------------------------------------------
# 1-3. no database
# ---------------------------------------------------------------------------


def test_revision_ids_are_wired_and_the_parent_is_a_real_sibling() -> None:
    module = load_revision_module(_revision_path(), f"_test_{_REVISION_ID}")
    assert module.revision == _REVISION_ID
    assert module.down_revision == _PARENT_REVISION_ID, (
        "a re-point moves down_revision, the docstring's `Revises:` line AND "
        "_PARENT_REVISION_ID in this test together"
    )
    pattern = re.compile(
        rf'^revision(?:: str)?\s*=\s*["\']{re.escape(_PARENT_REVISION_ID)}["\']', re.M
    )
    siblings = [
        f
        for f in (backend_root() / "alembic" / "versions").glob("*.py")
        if f.name != _REVISION_FILENAME
        and pattern.search(f.read_text(encoding="utf-8"))
    ]
    assert len(siblings) == 1, (
        f"down_revision {_PARENT_REVISION_ID!r} must name exactly one existing "
        f"revision (found {[f.name for f in siblings]})"
    )
    # No other revision may hang off the same parent: that is a fork, two heads.
    # Read through the head gate's own parser, so a merge tuple or a wrapped
    # assignment is read the way the gate reads it.
    forks = [
        f.name
        for f in (backend_root() / "alembic" / "versions").glob("*.py")
        if f.name != _REVISION_FILENAME
        and _PARENT_REVISION_ID
        in (declared_parent_revision_ids(f.read_text(encoding="utf-8")) or [])
    ]
    assert not forks, (
        f"{forks} also declare {_PARENT_REVISION_ID!r} as a parent: re-point this "
        "revision onto the current single head"
    )
    assert module.branch_labels is None
    assert module.depends_on is None

    source = _revision_source()
    assert re.search(rf"^Revision ID: {re.escape(_REVISION_ID)}$", source, re.M)
    assert re.search(rf"^Revises: {re.escape(_PARENT_REVISION_ID)}$", source, re.M)


def test_the_upgrade_path_is_one_concurrent_create() -> None:
    """One static CREATE INDEX CONCURRENTLY in an autocommit block, nothing else."""
    path = _revision_path()
    calls = upgrade_execute_calls(path)
    assert len(calls) == 1, "one CREATE INDEX, and nothing else on the upgrade path"
    call = calls[0]
    assert call.sql is not None, "the execute argument is one static literal"
    assert call.in_autocommit_block, "CONCURRENTLY cannot run in a transaction"
    create = _squash(call.sql).upper()
    assert create.startswith(
        f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {_INDEX_NAME.upper()} "
        "ON COORD.PR_EVENTS "
    ), create
    assert "DROP" not in create, create
    assert "INCLUDE" not in create, (
        "INCLUDE (payload) was rejected: a whole jsonb per index entry"
    )

    module = ast.parse(_revision_source())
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
    # Every call in upgrade(), not only op.execute: a repair through
    # op.drop_index, or raw SQL through
    # op.get_context().connection.exec_driver_sql(...), reddens here.
    assert _calls_in(path, "upgrade") == _ONLY_CALLS, _calls_in(path, "upgrade")


def test_the_downgrade_path_is_one_concurrent_drop() -> None:
    """The rollback is one static, non-blocking, idempotent DROP of this index."""
    path = _revision_path()
    calls = upgrade_execute_calls(path, function="downgrade")
    assert len(calls) == 1, "one DROP INDEX, and nothing else on the downgrade path"
    call = calls[0]
    assert call.sql is not None, "the execute argument is one static literal"
    assert call.in_autocommit_block, "CONCURRENTLY cannot run in a transaction"
    assert _squash(call.sql) == (
        f"DROP INDEX CONCURRENTLY IF EXISTS coord.{_INDEX_NAME}"
    ), "a plain DROP INDEX takes ACCESS EXCLUSIVE on a hot table"
    assert _calls_in(path, "downgrade") == _ONLY_CALLS, _calls_in(path, "downgrade")

    scan = guard.scan_source(_revision_source(), path)
    assert not scan.drops, [(d.table, d.column) for d in scan.drops]
    assert not scan.unresolved, scan.unresolved
    assert not scan.violations, scan.violations


def test_the_partial_predicate_spells_coords_literals() -> None:
    """The index's WHERE, with coord's ``pce.`` alias added, is coord's conjuncts.

    Postgres matches a partial index by proving implication from the query's
    clauses, so a predicate that differs from the statement's (another literal,
    another COALESCE default, an added conjunct) makes the index invisible to the
    read with no error anywhere.
    """
    sql = upgrade_execute_calls(_revision_path())[0].sql
    assert sql is not None
    match = re.search(r"\bWHERE\b(.*)$", _squash(sql), re.S)
    assert match is not None, sql
    predicate = match.group(1).strip()
    aliased = re.sub(r"\b(event_kind|payload)\b", r"pce.\1", predicate)
    assert aliased == _COORD_PREDICATE, (
        f"the index predicate {predicate!r} no longer matches coord's "
        f"PHANTOM_CLOSE_NOTICE_NOT_EXISTS conjuncts {_COORD_PREDICATE!r}"
    )
    key = re.search(r"\bON coord\.pr_events \((.*?)\) WHERE\b", _squash(sql))
    assert key is not None, sql
    assert _squash(key.group(1)) == "repo, pr_number, (payload->>'head_sha')", (
        "the key must be the NOT EXISTS's three equality columns"
    )


# ---------------------------------------------------------------------------
# 4-10. real Postgres
# ---------------------------------------------------------------------------


def _seed(engine: Engine) -> set[tuple[str, int]]:
    """A phantom-notice history shaped like production's, and the expected answer.

    ``_LISTED_PRS`` PRs of ``_REPO``, each at head ``h-<pr>``, merged but for every
    tenth (open). Each carries ``_OTHER_HEADS_PER_PR`` delivered markers at OTHER
    heads and ``_UNCLOSED_PER_PR`` ``closed: false`` markers at its own head,
    interleaved with other-kind events and wide enough that a few fill a page, so
    one PR's notices are spread over the heap. Every third PR also has a delivered
    marker at its own head (``closed: true``), every fifth a LEGACY one (no
    ``closed`` key, read as delivered); both are suppressed from the answer.

    There is no notice outside the listing's scope, as in production, where the
    listing covers every enrolled repo. A large population of delivered markers the
    listing does not ask for is a different shape: the planner, pricing this index
    at a default-selectivity handful of rows, can hash the NOT EXISTS over a full
    scan of it and pay a heap fetch per out-of-scope marker.

    The planner may evaluate the NOT EXISTS per row (production's prepared shape
    at the parent revision: a probe through ``idx_pr_events_repo_pr_kind_created``
    that rejects each notice in the heap) or hash it (one scan of every notice; it
    takes the JSON ``COALESCE`` at a default selectivity, so that scan looks
    cheap), and which one it picks moves with the table's size. The seed is shaped
    so the index pays in either form: without it both read the ``closed: false``
    runs, with it neither does. That is what the buffer comparison measures.
    """
    with engine.begin() as conn:
        conn.execute(
            text(
                """
                INSERT INTO coord.repo_branches
                    (repo, branch, head_sha, pr_number, pr_state)
                SELECT :r, 'agent/b-' || pr, 'h-' || pr, pr,
                       CASE WHEN pr % 10 = 0 THEN 'open' ELSE 'merged' END
                  FROM generate_series(1, :listed) AS pr
                """
            ),
            {"r": _REPO, "listed": _LISTED_PRS},
        )
        # `_REPO`: delivered markers at other heads and closed:false ones at its
        # own head, each beside a filler event of another kind.
        conn.execute(
            text(
                """
                INSERT INTO coord.pr_events
                    (repo, pr_number, event_kind, payload, created_at)
                SELECT :r, pr, kind,
                       CASE
                         WHEN kind <> 'phantom_close_notice' THEN
                           jsonb_build_object('head_sha', 'h-' || pr,
                                              'filler', w.filler)
                         WHEN k <= :unclosed THEN
                           jsonb_build_object('head_sha', 'h-' || pr,
                                              'closed', 'false',
                                              'filler', w.filler)
                         ELSE
                           jsonb_build_object('head_sha', 'old-' || pr || '-' || k,
                                              'closed', 'true',
                                              'filler', w.filler)
                       END,
                       now() - make_interval(mins => k * 7 + pr)
                  FROM generate_series(1, :listed) AS pr,
                       generate_series(1, :per_pr) AS k,
                       (VALUES ('phantom_close_notice'), ('predicate_eval')) AS v(kind),
                       -- ~1.4 kB, below the TOAST threshold, so it stays inline and
                       -- a page holds about five rows.
                       LATERAL (SELECT repeat(md5(pr || '-' || k || kind), 45)
                                    AS filler) AS w
                 ORDER BY k, pr
                """
            ),
            {
                "r": _REPO,
                "listed": _LISTED_PRS,
                "unclosed": _UNCLOSED_PER_PR,
                "per_pr": _UNCLOSED_PER_PR + _OTHER_HEADS_PER_PR,
            },
        )
        # Delivered markers at the PR's own head: closed:true on every third PR,
        # legacy (no `closed` key) on every fifth.
        conn.execute(
            text(
                """
                INSERT INTO coord.pr_events
                    (repo, pr_number, event_kind, payload, created_at)
                SELECT :r, pr, 'phantom_close_notice',
                       CASE WHEN pr % 3 = 0
                            THEN jsonb_build_object('head_sha', 'h-' || pr,
                                                    'closed', 'true')
                            ELSE jsonb_build_object('head_sha', 'h-' || pr) END,
                       now()
                  FROM generate_series(1, :listed) AS pr
                 WHERE pr % 3 = 0 OR pr % 5 = 0
                """
            ),
            {"r": _REPO, "listed": _LISTED_PRS},
        )
        conn.execute(text("ANALYZE coord.pr_events"))
        conn.execute(text("ANALYZE coord.repo_branches"))

    return {
        (_REPO, pr)
        for pr in range(1, _LISTED_PRS + 1)
        if pr % 10 == 0 or (pr % 3 != 0 and pr % 5 != 0)
    }


def _prepared(
    engine: Engine,
    *,
    sql: str,
    plan_cache_mode: str,
    explain: str | None,
    no_alternative: bool = False,
) -> list[tuple[object, ...]]:
    """Run ``sql`` as coord does, a prepared statement, under ``plan_cache_mode``.

    ``explain`` is ``None`` to execute it, or the EXPLAIN options to plan it. With
    ``no_alternative`` every other droppable index on ``coord.pr_events`` goes and
    sequential scans are priced out, inside a transaction that is rolled back: if
    the partial predicate can be proved from the statement's clauses the plan names
    this index, and if it cannot, no cost can make it.
    """
    with engine.connect() as conn:
        tx = conn.begin()
        try:
            conn.exec_driver_sql("DEALLOCATE ALL")
            if no_alternative:
                others = conn.execute(
                    text(
                        """
                        SELECT i.indexrelid::regclass::text
                          FROM pg_index i
                         WHERE i.indrelid = 'coord.pr_events'::regclass
                           AND i.indexrelid <> CAST(:idx AS regclass)
                           AND NOT EXISTS (
                               SELECT 1 FROM pg_constraint c
                                WHERE c.conindid = i.indexrelid)
                        """
                    ),
                    {"idx": f"coord.{_INDEX_NAME}"},
                ).scalars()
                for name in list(others):
                    conn.exec_driver_sql(f"DROP INDEX {name}")
                conn.exec_driver_sql("SET LOCAL enable_seqscan = off")
            conn.exec_driver_sql(f"SET LOCAL plan_cache_mode = {plan_cache_mode}")
            conn.exec_driver_sql(f"PREPARE open_prs({_LISTING_PARAMS}) AS {sql}")
            prefix = f"EXPLAIN ({explain}) " if explain is not None else ""
            rows = [
                tuple(r)
                for r in conn.exec_driver_sql(
                    f"{prefix}EXECUTE open_prs({_LISTING_ARGS})"
                ).all()
            ]
            conn.exec_driver_sql("DEALLOCATE open_prs")
            return rows
        finally:
            tx.rollback()


def _probe_plan(engine: Engine, mode: str, repo: str, pr: int, head: str) -> str:
    """The plan of one per-row probe, prepared and executed under ``mode``."""
    with engine.connect() as conn:
        tx = conn.begin()
        try:
            conn.exec_driver_sql("DEALLOCATE ALL")
            conn.exec_driver_sql(f"SET LOCAL plan_cache_mode = {mode}")
            conn.exec_driver_sql(f"PREPARE probe({_PROBE_PARAMS}) AS {_PROBE_SQL}")
            args = ", ".join(
                [
                    "'" + repo.replace("'", "''") + "'",
                    str(int(pr)),
                    "'" + head.replace("'", "''") + "'",
                ]
            )
            rows = conn.exec_driver_sql(
                f"EXPLAIN (ANALYZE, BUFFERS) EXECUTE probe({args})"
            ).all()
            conn.exec_driver_sql("DEALLOCATE probe")
            return "\n".join(str(r[0]) for r in rows)
        finally:
            tx.rollback()


def _index_cond(plan: str, index: str) -> str:
    """The ``Index Cond`` of the scan node on ``index``; fails when there is none.

    The node's own detail lines are the ones indented deeper than its header, so
    the search stops at the first line back at the header's depth or shallower.
    A plain or index-only scan prints ``using <index> on``; a bitmap scan prints
    ``Bitmap Index Scan on <index>``. Both carry the ``Index Cond`` beneath.
    """
    header = re.compile(rf"(?:using|Bitmap Index Scan on) {re.escape(index)}\b")
    lines = plan.splitlines()
    for i, line in enumerate(lines):
        if header.search(line):
            depth = len(line) - len(line.lstrip(" -"))
            for detail in lines[i + 1 :]:
                if len(detail) - len(detail.lstrip(" -")) <= depth:
                    break
                if "Index Cond:" in detail:
                    return detail.split("Index Cond:", 1)[1].strip()
            raise AssertionError(f"no Index Cond on {index}:\n{plan}")
    raise AssertionError(f"the plan does not scan {index}:\n{plan}")


def _plan(rows: list[tuple[object, ...]]) -> str:
    return "\n".join(str(r[0]) for r in rows)


def _top_buffers(plan: str) -> int:
    """The buffers the whole statement touched: the plan's first Buffers line."""
    first = re.search(r"Buffers: shared(?: hit=(\d+))?(?: read=(\d+))?", plan)
    assert first is not None, plan
    return int(first.group(1) or 0) + int(first.group(2) or 0)


def _listing_buffers(engine: Engine, mode: str) -> tuple[int, str]:
    """Buffers, and the plan, of the listing under ``mode``."""
    plan = _plan(
        _prepared(
            engine,
            sql=_LISTING_SQL,
            plan_cache_mode=mode,
            explain="ANALYZE, BUFFERS",
        )
    )
    return _top_buffers(plan), plan


def _row_count(engine: Engine) -> int:
    with engine.connect() as conn:
        return int(
            conn.execute(text("SELECT count(*) FROM coord.pr_events")).scalar_one()
        )


@_NEEDS_PG
def test_coord_pr_events_phantom_close_head_idx_serves_the_not_exists() -> None:
    root = backend_root()

    with ephemeral_database(admin_database_url(), "pr_events_phantom_idx_test") as (
        engine,
        url,
    ):
        # 4. Parent revision: no index yet. Seed so the build runs over rows, and
        #    measure the listing without the index, the baseline assertion 6 beats.
        run_alembic(root, url, "upgrade", _PARENT_REVISION_ID)
        assert not index_exists(engine, _INDEX_NAME)
        expected = _seed(engine)
        baseline = {}
        for mode in _MODES:
            buffers, plan = _listing_buffers(engine, mode)
            assert _INDEX_NAME not in plan
            baseline[mode] = buffers

        # 5. Apply: valid, and exactly the definition the NOT EXISTS relies on.
        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert index_exists(engine, _INDEX_NAME)
        assert index_state(engine, _INDEX_NAME)[0], (
            "a killed CONCURRENTLY build leaves an INVALID index that "
            "IF NOT EXISTS would skip on re-run; existence is not enough"
        )
        assert index_definition(engine, _INDEX_NAME) == _EXPECTED_DEFINITION
        with engine.begin() as conn:
            conn.execute(text("ANALYZE coord.pr_events"))

        # The statement's answer over this seed, so the plans below are measured
        # over rows it actually returns.
        answer = {
            (str(r[0]), int(str(r[1])))
            for r in _prepared(
                engine,
                sql=_LISTING_SQL,
                plan_cache_mode="force_custom_plan",
                explain=None,
            )
        }
        assert answer == expected

        for mode in _MODES:
            # 6. With every index present, the NOT EXISTS chooses this one, and
            #    costs a fraction of the baseline's heap-filtered walk.
            after, plan = _listing_buffers(engine, mode)
            assert _INDEX_NAME in plan, (
                f"{mode}: the NOT EXISTS does not use the index:\n{plan}"
            )
            assert f"Index Only Scan using {_INDEX_NAME}" not in plan, (
                f"{mode}: the revision's docstring says this index cannot be "
                f"index-only; update it if Postgres now disagrees:\n{plan}"
            )
            assert baseline[mode] >= 3 * after, (
                f"{mode}: baseline {baseline[mode]} buffers without the index vs "
                f"{after} with it: the seed does not exercise the heap-filter "
                f"shape, or the index stopped removing it:\n{plan}"
            )

            # 7. The per-row probe, as the correlated sub-plan runs it, rides the
            #    index on all three key columns, under this plan mode. PR 1 has a
            #    delivered marker only at another head, so the probe finds none;
            #    PR 3 has one at its own head, so it finds that one.
            for pr in (1, 3):
                plan = _probe_plan(engine, mode, _REPO, pr, f"h-{pr}")
                cond = _index_cond(plan, _INDEX_NAME)
                assert f"Index Only Scan using {_INDEX_NAME}" not in plan, plan
                assert re.search(r"\brepo = ", cond), (mode, cond)
                assert re.search(r"\bpr_number = ", cond), (mode, cond)
                assert re.search(r"payload ->> 'head_sha'::text\)+ = ", cond), (
                    f"{mode}: the head_sha expression is not an index condition: "
                    f"{cond}\n{plan}"
                )
                found = re.search(r"actual time=\S+ rows=(\d+)", plan)
                assert found is not None, plan
                assert int(found.group(1)) == (1 if pr == 3 else 0), plan

            # 8. Implication: the NOT EXISTS can use it with no alternative; a
            #    variant without the `closed` conjunct cannot.
            plan = _plan(
                _prepared(
                    engine,
                    sql=_LISTING_SQL,
                    plan_cache_mode=mode,
                    explain="COSTS OFF",
                    no_alternative=True,
                )
            )
            assert _INDEX_NAME in plan, (
                f"{mode}: the NOT EXISTS's predicate must imply the index "
                f"predicate:\n{plan}"
            )
            plan = _plan(
                _prepared(
                    engine,
                    sql=_LISTING_NO_CLOSED_SQL,
                    plan_cache_mode=mode,
                    explain="COSTS OFF",
                    no_alternative=True,
                )
            )
            assert _INDEX_NAME not in plan, (
                f"{mode}: a probe without the `closed` conjunct must NOT match "
                f"this partial index:\n{plan}"
            )


@_NEEDS_PG
def test_coord_pr_events_phantom_close_head_idx_lifecycle() -> None:
    root = backend_root()

    with ephemeral_database(
        admin_database_url(), "pr_events_phantom_idx_lifecycle"
    ) as (engine, url):
        run_alembic(root, url, "upgrade", _PARENT_REVISION_ID)
        _seed(engine)
        rows = _row_count(engine)
        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert index_state(engine, _INDEX_NAME)[0]

        # 9. A re-run leaves the VALID index untouched...
        oid_before = index_oid(engine, _INDEX_NAME)
        run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert index_state(engine, _INDEX_NAME)[0], "a re-run must leave a VALID index"
        assert index_oid(engine, _INDEX_NAME) == oid_before, (
            "a re-run must leave a VALID index untouched, not drop and rebuild it"
        )

        # ...and KEEPS an INVALID one, reporting success. That is deliberate (no
        # in-migration repair: coord's classifier rejects one, see the revision's
        # docstring), and it is why the post-deploy step reads `indisvalid`.
        # Marking the index INVALID takes a superuser, which CI's database role
        # is; elsewhere this step is skipped and the rest runs.
        if is_superuser(engine):
            invalidate_index(engine, _INDEX_NAME)
            run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
            run_alembic(root, url, "upgrade", _REVISION_ID)
            assert not index_state(engine, _INDEX_NAME)[0], (
                "IF NOT EXISTS keeps an INVALID index and the upgrade reports "
                "success: the post-deploy indisvalid read is what sees this"
            )
        else:
            warnings.warn(
                "not a superuser: the INVALID-index half of assertion 9 did not run",
                stacklevel=1,
            )

        # 10. Downgrade removes the index (INVALID or not); every row survives.
        #    Re-upgrade builds a VALID one.
        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        assert not index_exists(engine, _INDEX_NAME)
        assert _row_count(engine) == rows, "downgrade must not touch a row"
        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert index_state(engine, _INDEX_NAME)[0], "re-applied index must be VALID"
