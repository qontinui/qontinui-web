"""Behaviour test for the ``repair_flake_reasons_01_partial_idx`` revision.

The revision adds the partial index ``idx_pr_events_repair_flake_reasons`` on
``coord.pr_events``. It lets coord's 14-day acceptance count
``false_flake_on_all_attempts_failed_test_14d`` read only qontinui-coord's
flake-reason decisions instead of every qontinui-coord ``repair_decision`` row
in its window, which on production ran 63 s cold against a 7 s bound. Plan
``2026-12-04-false-flake-acceptance-count-times-out``, Phase 1. coord's own
``tests::the_false_flake_query_spells_its_reasons_token_repo_and_window`` pins
the STATEMENT's side. This file pins the INDEX against a byte copy of that
statement. Neither test sees the other side's file.

What is asserted
================

Without a database (always runs):

1. **Chain wiring.** ``revision`` / ``down_revision`` match the pins below, the
   parent names exactly one real sibling, and the docstring's ``Revises:`` header
   agrees with the assignment. The docstring's post-deploy identity check quotes
   ``_EXPECTED_DEFINITION`` verbatim. Its repair runbook's lock calls are, in
   source order, a take and then two releases, each spelling
   ``MIGRATION_LOCK_KEY``. The take sits in step 1, one release in step 3 beside
   its STOP, and the other in step 6.
2. **The upgrade path is what coord's merge classifier auto-lands**: one static
   ``CREATE INDEX CONCURRENTLY IF NOT EXISTS`` literal in an autocommit block, no
   other ``op.*`` call, no ``get_bind``, no module-level helper. The downgrade is
   one ``DROP INDEX CONCURRENTLY IF EXISTS`` in an autocommit block, and
   ``check_coord_column_drops`` finds nothing.
3. **The statement's literals imply the partial predicate.** Postgres uses a
   partial index only when it can prove that the statement's ``WHERE`` implies
   the index's predicate. The ``event_kind`` conjunct, with the statement's ``e.``
   alias, must be a top-level conjunct of the statement, spelled the same way.
   The ``reason`` conjunct is an ``IN`` list on both sides, and implication holds
   arm by arm, so coord's reason set must be a SUBSET of the index's (order is
   free). The index key must be the repo the statement pins and the column its
   14-day window bounds. The conjunct splitter refuses a top-level ``OR``,
   matched as a keyword rather than by its spaces; two parametrised tests pin
   both sides.

Against a real Postgres (skipped when none is reachable):

4. Nothing exists at the parent revision.
5. After upgrade the index exists, is **``indisvalid``**, and is exactly the
   intended definition, the partial predicate included.
6. **The statement rides it both as a one-shot and as a prepared statement,**
   with every other index gone and sequential scans priced out, so the plan names
   it only because the predicate is proved, not on cost. The statement binds no
   parameter, so a prepared execution always gets the generic plan, whatever
   ``plan_cache_mode`` says (``plancache.c`` ``choose_custom_plan`` returns false
   with no bound parameters); the one-shot ``EXPLAIN`` is the custom-plan arm.
7. **The index is what makes the statement cheap,** in both arms. A window of
   30,000 decisions, of other reasons and of other repos' flake reasons, costs a
   handful of buffers after the upgrade and many times more at the parent
   revision, where the planner walks every qontinui-coord decision in the window.
8. **Each literal is load-bearing, and the subset rule is what Postgres does.**
   With the reason array (or the event kind) bound as ``$1``, the statement
   cannot use the index under a generic plan, and can under a custom one, which
   shows the instrument can tell "cannot" from "did not". A statement naming a
   strict subset of the reasons still proves; one naming a reason outside the
   index's set does not.
9. **A re-run leaves the VALID index alone (same oid), and keeps an INVALID one.**
10. Downgrade removes the index and leaves every row; a second upgrade re-applies.

Substrate comes from ``_alembic_harness``: an ephemeral database inside the test
Postgres, skipped when none is reachable (``QONTINUI_TEST_PG`` points it at a
non-default host:port).
"""

from __future__ import annotations

import ast
import re
import sys
import warnings
from pathlib import Path
from types import ModuleType
from typing import cast

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine

from app.db.migration_lock import MIGRATION_LOCK_KEY
from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    ephemeral_database,
    index_definition,
    index_exists,
    index_oid,
    index_state,
    invalidate_index,
    is_superuser,
    load_revision_module,
    run_alembic,
    scalar,
    upgrade_execute_calls,
)

_REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(_REPO_ROOT / "scripts" / "ci"))

import check_coord_column_drops as guard  # noqa: E402

_REVISION_ID = "repair_flake_reasons_01_partial_idx"
_PARENT_REVISION_ID = "coord_pr_holds_03_idle_parked"
_REVISION_FILENAME = f"{_REVISION_ID}.py"
_INDEX_NAME = "idx_pr_events_repair_flake_reasons"

# The statement pins this repo as a literal, so the seed's matching rows use it.
_COORD_REPO = "qontinui/qontinui-coord"
_PEER_REPO = "qontinui/qontinui-claude-config"

# Taken from Postgres 16's own `pg_get_indexdef` output for the revision's index.
_EXPECTED_DEFINITION = (
    f"CREATE INDEX {_INDEX_NAME} ON coord.pr_events USING btree (repo, created_at) "
    "WHERE ((event_kind = 'repair_decision'::text) AND "
    "((payload ->> 'reason'::text) = ANY (ARRAY['main_flake_possible'::text, "
    "'main_flake_beside_uncompared'::text, 'flake_rerun_spent'::text])))"
)

# A BYTE COPY of qontinui-coord's `FALSE_FLAKE_ON_ALL_ATTEMPTS_FAILED_TEST_14D_SQL`
# (`crates/coord/src/pr_merge/repair_test_verdicts.rs` at `655990865`, read
# 2026-12-04), with the Rust string's `\` line continuations resolved: each one
# drops the newline and the next line's leading whitespace, so one space
# separates the pieces. A literal copy on purpose: the index serves coord only
# while coord's reason set stays a subset of the index's, and this is what
# reddens when the revision's side moves. A coord change to the statement must
# be copied here in the same window.
_FALSE_FLAKE_SQL = (
    "SELECT count(*) FROM coord.pr_events e "
    "WHERE e.event_kind = 'repair_decision' "
    "AND e.repo = 'qontinui/qontinui-coord' "
    "AND e.created_at > now() - interval '14 days' "
    "AND e.payload->>'reason' IN "
    "('main_flake_possible', 'main_flake_beside_uncompared', 'flake_rerun_spent') "
    "AND jsonb_typeof(e.payload->'evidence') = 'array' "
    "AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(e.payload->'evidence') AS ev(item) "
    "WHERE ev.item LIKE 'deterministic_tests=%')"
)

# The statement's outer WHERE. The EXISTS sub-select carries a second WHERE, which
# the conjunct splitter keeps inside its parentheses.
_STATEMENT_WHERE = _FALSE_FLAKE_SQL.split(" WHERE ", 1)[1]

# The statement's reason list, as it spells it, for assertion 8's rewrites.
_REASON_IN = re.search(r"IN \(([^)]*)\)", _FALSE_FLAKE_SQL)
assert _REASON_IN is not None, "the copy no longer spells its reasons as an IN list"
_REASON_IN_SQL = _REASON_IN.group(0)
assert _FALSE_FLAKE_SQL.count(_REASON_IN_SQL) == 1, _REASON_IN_SQL
_EVENT_KIND_SQL = "e.event_kind = 'repair_decision'"
assert _FALSE_FLAKE_SQL.count(_EVENT_KIND_SQL) == 1, _EVENT_KIND_SQL

# The seed's bulk is 30,000 rows over ~5.2 days. Every `_FLAKE_EVERY`-th row is a
# flake-reason decision on qontinui-coord (the rows the index holds for the
# statement's repo), and every `_MATCH_EVERY`-th row (every 5th flake row) also
# carries the `deterministic_tests=` evidence the statement counts.
_BULK_ROWS = 30_000
_FLAKE_EVERY = 1_000
_MATCH_EVERY = 5_000

_FLAKE_REASONS = (
    "main_flake_possible",
    "main_flake_beside_uncompared",
    "flake_rerun_spent",
)

_needs_pg = pytest.mark.skipif(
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


def _revision_module() -> ModuleType:
    return load_revision_module(_revision_path(), f"_test_{_REVISION_ID}")


def _squash(sql: str) -> str:
    return re.sub(r"\s+", " ", sql).strip()


# The OR keyword, in any case, wherever both of these hold:
# - the lookbehind: the character before is not a word character, `$` or `.`,
#   which keeps out `color`, `a$or` and `e.or`;
# - the lookahead: the character after is not a word character or `$`, which
#   keeps out `ORDER`, `e.ORDER`, `or_flag` and `or$x`.
# So `OR(x)`, `)OR` and `'x'OR` match.
_TOP_LEVEL_OR = re.compile(r"(?<![\w$.])OR(?![\w$])", re.IGNORECASE)


def _top_level_conjuncts(where: str) -> list[str]:
    """Split ``where`` on its top-level ``AND`` s, refusing a top-level ``OR``.

    ``where`` is first squashed (each whitespace run becomes one space, and the
    ends are stripped). One walk then tracks parenthesis depth and quoting; a
    ``'`` toggles quoting, so a doubled ``''`` inside a literal toggles twice and
    leaves it unchanged. At depth 0 outside quotes, the walk:

    - raises ``ValueError`` (its message names a top-level OR) where
      ``_TOP_LEVEL_OR`` matches;
    - splits where `` AND `` stands, one space on each side, in any case.

    A clause with a top-level ``OR`` is not a conjunction. Its pieces are not
    conjuncts, and a partial-index predicate cannot be proved from them.
    Without the raise, an ``OR`` appended to the statement's ``WHERE`` would
    leave every predicate conjunct "found" and the always-run predicate test
    green.
    """
    parts: list[str] = []
    depth = 0
    in_quote = False
    start = 0
    i = 0
    squashed = _squash(where)
    while i < len(squashed):
        ch = squashed[i]
        if ch == "'":
            in_quote = not in_quote
        elif not in_quote and ch == "(":
            depth += 1
        elif not in_quote and ch == ")":
            depth -= 1
        elif not in_quote and depth == 0 and _TOP_LEVEL_OR.match(squashed, i):
            raise ValueError(
                f"a top-level OR at offset {i} of {squashed!r}: the clause is not "
                "a conjunction, so a partial-index predicate cannot be proved "
                "from its parts"
            )
        elif not in_quote and depth == 0 and squashed[i : i + 5].upper() == " AND ":
            parts.append(squashed[start:i].strip())
            start = i + len(" AND ")
            i = start
            continue
        i += 1
    parts.append(squashed[start:].strip())
    return parts


_REASON_CONJUNCT = re.compile(r"^(e\.)?payload->>'reason' IN \(([^()]*)\)$")


def _in_list(items: str) -> list[str]:
    """The quoted literals of an ``IN`` list body, refusing anything else."""
    values = [v.strip() for v in items.split(",")]
    for value in values:
        assert re.fullmatch(r"'[a-z_]+'", value), (
            f"an IN-list item that is not a plain literal: {value!r}"
        )
    return [v.strip("'") for v in values]


# ---------------------------------------------------------------------------
# 1-3. no database
# ---------------------------------------------------------------------------


def test_revision_ids_are_wired_and_the_parent_is_a_real_sibling() -> None:
    module = _revision_module()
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
    assert module.branch_labels is None
    assert module.depends_on is None

    source = _revision_source()
    assert re.search(rf"^Revision ID: {re.escape(_REVISION_ID)}$", source, re.M)
    assert re.search(rf"^Revises: {re.escape(_PARENT_REVISION_ID)}$", source, re.M)
    # The docstring's post-deploy identity check compares production's
    # `pg_get_indexdef` against a definition it quotes; that quote must be this
    # test's pinned one, or the check compares against a stale string.
    assert _EXPECTED_DEFINITION in source, (
        "the docstring's post-deploy check must quote _EXPECTED_DEFINITION verbatim"
    )
    # The repair runbook's lock calls, in source order, are one take and then two
    # releases, each spelling the key. A key that drifts from the one every
    # migrator takes would not serialize the repair with them, and a missing
    # release leaves a hold that times every migrator out.
    calls = re.findall(
        r"\b(pg_try_advisory_lock|pg_advisory_lock|pg_advisory_unlock)\((\d+)\)",
        source,
    )
    assert [name for name, _ in calls] == [
        "pg_try_advisory_lock",
        "pg_advisory_unlock",
        "pg_advisory_unlock",
    ], f"the runbook's lock calls changed shape: {calls}"
    for name, key in calls:
        assert int(key) == MIGRATION_LOCK_KEY, (
            f"the docstring's runbook calls {name}({key}), but MIGRATION_LOCK_KEY is "
            f"{MIGRATION_LOCK_KEY}"
        )

    def runbook_step(number: int) -> str:
        step = re.search(
            rf"^{number}\. (.*?)(?=^{number + 1}\. |^The revision has no)",
            source,
            re.M | re.S,
        )
        assert step is not None, f"runbook step {number} not found"
        return step.group(1)

    unlock = f"pg_advisory_unlock({MIGRATION_LOCK_KEY})"
    assert f"pg_try_advisory_lock({MIGRATION_LOCK_KEY})" in runbook_step(1)
    assert unlock in runbook_step(3) and "STOP" in runbook_step(3), (
        "step 3 must release the lock where it STOPs"
    )
    assert unlock in runbook_step(6), "step 6 must release the lock"


def test_the_upgrade_and_downgrade_paths_are_classifier_safe() -> None:
    """coord's classifier rejects a non-concurrent ``CREATE INDEX``, a read through
    ``op.get_bind``, and a DROP on the upgrade path; a Reject parks the PR on its
    author. A killed build leaves an INVALID index the revision deliberately does not
    repair, because that repair is a read plus a DROP.
    """
    path = _revision_path()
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
    op_calls = sorted(
        {
            node.attr
            for node in ast.walk(module)
            if isinstance(node, ast.Attribute)
            and isinstance(node.value, ast.Name)
            and node.value.id == "op"
        }
    )
    assert op_calls == ["execute", "get_context"], f"op.* calls: {op_calls}"

    up = upgrade_execute_calls(path)
    assert len(up) == 1, "one CREATE INDEX, and nothing else on the upgrade path"
    assert up[0].sql is not None, "the execute argument is one static literal"
    assert up[0].in_autocommit_block, "CONCURRENTLY cannot run in a transaction"
    create = _squash(up[0].sql).upper()
    assert create.startswith(
        f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {_INDEX_NAME.upper()} "
        "ON COORD.PR_EVENTS "
    ), create
    assert "DROP" not in create, create
    assert " SET " not in f" {create} ", "no session-level SET on the upgrade path"

    down = upgrade_execute_calls(path, function="downgrade")
    assert len(down) == 1
    assert down[0].sql is not None
    assert down[0].in_autocommit_block, (
        "DROP ... CONCURRENTLY cannot run in a transaction"
    )
    assert _squash(down[0].sql) == (
        f"DROP INDEX CONCURRENTLY IF EXISTS coord.{_INDEX_NAME}"
    ), "a plain DROP INDEX takes ACCESS EXCLUSIVE on a hot table"

    scan = guard.scan_source(_revision_source(), path)
    assert not scan.drops, [(d.table, d.column) for d in scan.drops]
    assert not scan.unresolved, scan.unresolved
    assert not scan.violations, scan.violations


def test_the_statements_literals_imply_the_partial_predicate() -> None:
    """The statement proves the predicate, and its reason set is a subset.

    Postgres matches a partial index by proving implication from the statement's
    clauses. ``x IN (a, b)`` becomes ``x = ANY (ARRAY[a, b])``, and for a constant
    array it is proved arm by arm: each of the statement's reasons must be one of
    the index's, in any order. A reason coord adds or renames makes the index
    invisible to the count with no error anywhere. The statement's other
    conjuncts (the repo, the window, the evidence test) may stay index conditions
    or heap filters: implication needs only the predicate's own.
    """
    sql = upgrade_execute_calls(_revision_path())[0].sql
    assert sql is not None
    match = re.search(r"\bON coord\.pr_events \(([\w, ]+)\) WHERE\b(.*)$", _squash(sql))
    assert match is not None, sql
    key, predicate = match.group(1), match.group(2).strip()

    statement_conjuncts = _top_level_conjuncts(_STATEMENT_WHERE)
    predicate_conjuncts = _top_level_conjuncts(predicate)
    assert len(predicate_conjuncts) == 2, predicate_conjuncts
    kind_conjunct, reason_conjunct = predicate_conjuncts

    assert f"e.{kind_conjunct}" in statement_conjuncts, (
        f"the index predicate's {kind_conjunct!r} is not spelled by the statement, "
        f"whose top-level conjuncts are {statement_conjuncts!r}"
    )

    index_reasons = _REASON_CONJUNCT.match(reason_conjunct)
    assert index_reasons is not None and index_reasons.group(1) is None, reason_conjunct
    index_set = _in_list(index_reasons.group(2))
    assert sorted(index_set) == sorted(_FLAKE_REASONS), index_set

    statement_reasons = [
        m for c in statement_conjuncts if (m := _REASON_CONJUNCT.match(c)) is not None
    ]
    assert len(statement_reasons) == 1, (
        f"the statement must carry exactly one top-level reason IN list: "
        f"{statement_conjuncts!r}"
    )
    assert statement_reasons[0].group(1) == "e.", statement_reasons[0].group(0)
    statement_set = _in_list(statement_reasons[0].group(2))
    missing = sorted(set(statement_set) - set(index_set))
    assert not missing, (
        f"coord's statement names reasons {missing} the index predicate does not "
        "carry, so Postgres cannot prove the predicate and the count walks the "
        "ledger again: add them to the index in the same window"
    )

    assert key == "repo, created_at", key
    assert f"e.repo = '{_COORD_REPO}'" in statement_conjuncts, (
        "the index's leading key must be the repo the statement pins"
    )
    assert "e.created_at > now() - interval '14 days'" in statement_conjuncts, (
        "the index's second key must be the column the statement's window bounds"
    )


@pytest.mark.parametrize(
    "where",
    [
        "e.a = 1 OR true",
        "e.a = 1 or true",
        "e.a = 1 OR(true)",
        "(e.a = 1)OR e.b = 2",
        "e.a = 'x'OR true",
    ],
)
def test_the_conjunct_splitter_refuses_a_top_level_or(where: str) -> None:
    """A top-level ``OR`` raises, with or without spaces around the keyword."""
    with pytest.raises(ValueError, match="top-level OR"):
        _top_level_conjuncts(where)


@pytest.mark.parametrize(
    ("where", "expected"),
    [
        ("e.a = 1 AND e.b = 2 ORDER BY e.c", ["e.a = 1", "e.b = 2 ORDER BY e.c"]),
        ("e.reason = ' OR ' AND e.b = 2", ["e.reason = ' OR '", "e.b = 2"]),
        ("(e.a = 1 OR e.b = 2) AND e.c = 3", ["(e.a = 1 OR e.b = 2)", "e.c = 3"]),
        (
            "color = 1 AND or_flag AND e.ORDER = 2",
            ["color = 1", "or_flag", "e.ORDER = 2"],
        ),
        ("e.or = 1 AND a$or = 1 AND or$x = 1", ["e.or = 1", "a$or = 1", "or$x = 1"]),
        (
            "e.a = 1 AND EXISTS (SELECT 1 FROM t WHERE x = 1 OR y = 2)",
            ["e.a = 1", "EXISTS (SELECT 1 FROM t WHERE x = 1 OR y = 2)"],
        ),
    ],
)
def test_the_conjunct_splitter_lets_every_other_or_through(
    where: str, expected: list[str]
) -> None:
    """``ORDER``, a quoted or parenthesised ``OR``, and identifiers do not raise."""
    assert _top_level_conjuncts(where) == expected


# ---------------------------------------------------------------------------
# 4-10. real Postgres
# ---------------------------------------------------------------------------


def _seed(engine: Engine) -> int:
    """A decision ledger shaped like production's, and the count the statement expects.

    30,000 ``repair_decision`` rows span the last ~5.2 days, in time order, so the
    window holds all of them. Most carry non-flake reasons and alternate between
    qontinui-coord and a peer repo, so at the parent revision the planner must
    visit every qontinui-coord decision. Every 1,000th row is a flake-reason
    decision on qontinui-coord (30 rows, the ones the index holds for this repo),
    and every 5,000th row (every 5th of those) also carries ``deterministic_tests=``
    evidence: those six rows are the answer. Every 1,000th row offset by 500 is a
    flake-reason decision on the PEER repo with that same evidence, which the index
    holds and the statement's repo condition rejects. Near-misses on each side of
    the predicate must stay out of the answer.
    """
    with engine.begin() as conn:
        conn.execute(
            text(
                """
                INSERT INTO coord.pr_events (repo, pr_number, event_kind, payload, created_at)
                SELECT CASE WHEN k % :flake = 0 THEN :coord
                            WHEN k % :flake = :flake / 2 THEN :peer
                            WHEN (k / 7) % 2 = 0 THEN :coord
                            ELSE :peer END,
                       1 + k % 40,
                       'repair_decision',
                       CASE WHEN k % :flake = 0 OR k % :flake = :flake / 2 THEN
                                jsonb_build_object(
                                    'reason',
                                    (CAST(:flake_reasons AS text[]))[1 + (k / :flake) % 3],
                                    'evidence',
                                    CASE WHEN k % :every = 0 OR k % :flake = :flake / 2
                                         THEN jsonb_build_array(
                                                  'attempts=2',
                                                  'deterministic_tests=t::a(2/2)')
                                         ELSE jsonb_build_array(
                                                  'attempts=2', 'flaky_tests=t::b(1/2)')
                                    END)
                            ELSE
                                jsonb_build_object(
                                    'reason', (CAST(:reasons AS text[]))[1 + k % 4],
                                    'evidence', jsonb_build_array(
                                        'deterministic_tests=t::c(2/2)',
                                        'filler-so-rows-are-realistically-wide-'
                                        || repeat('x', 200)))
                       END,
                       now() - make_interval(secs => k * 15)
                  FROM generate_series(1, :rows) AS k
                 ORDER BY k DESC
                """
            ),
            {
                "coord": _COORD_REPO,
                "peer": _PEER_REPO,
                "flake": _FLAKE_EVERY,
                "every": _MATCH_EVERY,
                "rows": _BULK_ROWS,
                "flake_reasons": list(_FLAKE_REASONS),
                "reasons": [
                    "conflict_only",
                    "deterministic_test_failure",
                    "stale_base",
                    "not_a_verdict_rerun_spent",
                ],
            },
        )
        conn.execute(
            text(
                """
                INSERT INTO coord.pr_events (repo, pr_number, event_kind, payload, created_at)
                VALUES
                    -- In the index; the statement's other clauses reject each one.
                    (:coord, 901, 'repair_decision',
                     jsonb_build_object('reason', 'flake_rerun_spent',
                                        'evidence', jsonb_build_array(
                                            'deterministic_tests=t::d(2/2)')),
                     now() - interval '15 days'),
                    (:coord, 902, 'repair_decision',
                     jsonb_build_object('reason', 'main_flake_possible',
                                        'evidence', jsonb_build_object(
                                            'deterministic_tests', 't::e(2/2)')),
                     now()),
                    (:coord, 903, 'repair_decision',
                     jsonb_build_object('reason', 'main_flake_possible'),
                     now()),
                    -- Outside the predicate itself.
                    (:coord, 904, 'predicate_eval',
                     jsonb_build_object('reason', 'main_flake_possible',
                                        'evidence', jsonb_build_array(
                                            'deterministic_tests=t::f(2/2)')),
                     now()),
                    (:coord, 905, 'repair_decision',
                     jsonb_build_object('reason', 'infra_rerun_spent',
                                        'evidence', jsonb_build_array(
                                            'deterministic_tests=t::g(2/2)')),
                     now())
                """
            ),
            {"coord": _COORD_REPO},
        )
        conn.execute(text("ANALYZE coord.pr_events"))

    return _BULK_ROWS // _MATCH_EVERY


def _prepared(
    engine: Engine,
    *,
    sql: str,
    params: str | None = None,
    args: str | None = None,
    plan_cache_mode: str,
    explain: str | None,
    no_alternative: bool = False,
) -> list[tuple[object, ...]]:
    """Run ``sql`` as a prepared statement under ``plan_cache_mode``.

    ``plan_cache_mode`` ``one_shot`` runs ``sql`` unprepared instead, which plans it
    once with every value known: the custom-plan arm of a statement that binds no
    parameter (a prepared one always plans generically).

    ``explain`` is ``None`` to execute it, or the EXPLAIN options to plan it. With
    ``no_alternative`` every other droppable index on the table goes and sequential
    scans are priced out, inside a transaction that is rolled back: if the partial
    predicate can be proved from the statement's clauses the plan names this index,
    and if it cannot, no cost can make it.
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
            # SQLAlchemy hands psycopg2 an empty parameter mapping, so psycopg2
            # treats `%` as a format marker: double it so the statement's
            # `LIKE '...%'` reaches Postgres as written.
            escaped = sql.replace("%", "%%")
            prefix = f"EXPLAIN ({explain}) " if explain is not None else ""
            if plan_cache_mode == "one_shot":
                assert params is None and args is None, "a one-shot binds nothing"
                return [
                    tuple(r) for r in conn.exec_driver_sql(f"{prefix}{escaped}").all()
                ]
            conn.exec_driver_sql(f"SET LOCAL plan_cache_mode = {plan_cache_mode}")
            signature = f"({params})" if params is not None else ""
            conn.exec_driver_sql(f"PREPARE flake_count{signature} AS {escaped}")
            call = f"({args})" if args is not None else ""
            rows = [
                tuple(r)
                for r in conn.exec_driver_sql(
                    f"{prefix}EXECUTE flake_count{call}"
                ).all()
            ]
            conn.exec_driver_sql("DEALLOCATE flake_count")
            return rows
        finally:
            tx.rollback()


def _plan(rows: list[tuple[object, ...]]) -> str:
    return "\n".join(str(r[0]) for r in rows)


def _top_buffers(plan: str) -> int:
    """The buffers the whole statement touched: the plan's first Buffers line."""
    first = re.search(r"Buffers: shared(?: hit=(\d+))?(?: read=(\d+))?", plan)
    assert first is not None, plan
    return int(first.group(1) or 0) + int(first.group(2) or 0)


def _index_is_valid(engine: Engine) -> bool:
    return index_state(engine, _INDEX_NAME)[0]


def _row_count(engine: Engine) -> int:
    return cast(int, scalar(engine, "SELECT count(*) FROM coord.pr_events"))


def _statement_buffers(engine: Engine, mode: str) -> tuple[int, str]:
    """Buffers, and the plan, of the statement under ``mode``."""
    plan = _plan(
        _prepared(
            engine,
            sql=_FALSE_FLAKE_SQL,
            plan_cache_mode=mode,
            explain="ANALYZE, BUFFERS",
        )
    )
    return _top_buffers(plan), plan


def _uses_index(
    engine: Engine, sql: str, mode: str, params: str | None, args: str | None
) -> tuple[bool, str]:
    plan = _plan(
        _prepared(
            engine,
            sql=sql,
            params=params,
            args=args,
            plan_cache_mode=mode,
            explain="COSTS OFF",
            no_alternative=True,
        )
    )
    return _INDEX_NAME in plan, plan


# The parameter-free statement's two arms: unprepared (custom) and prepared, which
# with no bound parameter is always generic.
_MODES = ("one_shot", "force_generic_plan")


@_needs_pg
def test_repair_flake_reasons_01_partial_idx_serves_the_acceptance_count() -> None:
    root = backend_root()

    with ephemeral_database(admin_database_url(), "repair_flake_idx_test") as (
        engine,
        url,
    ):
        # 4. Parent revision: no index yet. Seed so the build runs over rows.
        run_alembic(root, url, "upgrade", _PARENT_REVISION_ID)
        assert not index_exists(engine, _INDEX_NAME)
        expected = _seed(engine)
        rows = _row_count(engine)

        # The statement's cost before the index, for assertion 7.
        before = {mode: _statement_buffers(engine, mode)[0] for mode in _MODES}

        # 5. Apply: valid, and exactly the definition the statement relies on.
        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert index_exists(engine, _INDEX_NAME)
        assert _index_is_valid(engine), (
            "a killed CONCURRENTLY build leaves an INVALID index that "
            "IF NOT EXISTS would skip on re-run; existence is not enough"
        )
        assert index_definition(engine, _INDEX_NAME) == _EXPECTED_DEFINITION
        with engine.begin() as conn:
            conn.execute(text("ANALYZE coord.pr_events"))

        # The statement's answer over this seed, so the plans below are measured
        # over rows it actually counts.
        answer = _prepared(
            engine,
            sql=_FALSE_FLAKE_SQL,
            plan_cache_mode="one_shot",
            explain=None,
        )
        assert answer == [(expected,)], answer

        for mode in _MODES:
            # 6. The statement can prove the predicate: with no other index and
            #    sequential scans priced out, it names this one.
            used, plan = _uses_index(engine, _FALSE_FLAKE_SQL, mode, None, None)
            assert used, f"{mode}: the statement cannot use the index:\n{plan}"

            # 7. The index is what makes it cheap: 30 qontinui-coord flake rows,
            #    where the parent revision walked every qontinui-coord decision.
            after, plan = _statement_buffers(engine, mode)
            assert _INDEX_NAME in plan, (
                f"{mode}: the planner does not choose the index:\n{plan}"
            )
            assert after < 60, (
                f"{mode}: {after} buffers for {_BULK_ROWS // _FLAKE_EVERY} "
                f"qontinui-coord flake rows: the count still grows with the "
                f"decision ledger:\n{plan}"
            )
            assert before[mode] > 10 * after, (
                f"{mode}: {before[mode]} buffers at the parent against {after} with "
                "the index: the seed no longer shows the walk the index removes"
            )

        # 8. Sensitivity. Either predicate literal bound as `$1` cannot use the
        #    index under a generic plan, and can under a custom one.
        bound = (
            (
                _FALSE_FLAKE_SQL.replace(_REASON_IN_SQL, "= ANY ($1::text[])"),
                "text[]",
                "ARRAY[" + ", ".join(f"'{r}'" for r in _FLAKE_REASONS) + "]",
            ),
            (
                _FALSE_FLAKE_SQL.replace(_EVENT_KIND_SQL, "e.event_kind = $1"),
                "text",
                "'repair_decision'",
            ),
        )
        for bound_sql, params, args in bound:
            assert "$1" in bound_sql, bound_sql
            used, plan = _uses_index(
                engine, bound_sql, "force_generic_plan", params, args
            )
            assert not used, (
                f"a bound literal must NOT be provable against the partial "
                f"predicate:\n{bound_sql}\n{plan}"
            )
            used, plan = _uses_index(
                engine, bound_sql, "force_custom_plan", params, args
            )
            assert used, (
                f"the instrument must see the index when the literal is known at "
                f"plan time:\n{bound_sql}\n{plan}"
            )

        #    The subset rule is what Postgres does, in a generic plan: a strict
        #    subset of the reasons, in another order, still proves the predicate;
        #    a reason outside the index's set does not.
        subset_sql = _FALSE_FLAKE_SQL.replace(
            _REASON_IN_SQL, "IN ('flake_rerun_spent', 'main_flake_possible')"
        )
        used, plan = _uses_index(engine, subset_sql, "force_generic_plan", None, None)
        assert used, f"a subset of the reasons must still prove:\n{plan}"
        superset_sql = _FALSE_FLAKE_SQL.replace(
            _REASON_IN_SQL,
            "IN ('main_flake_possible', 'main_flake_beside_uncompared', "
            "'flake_rerun_spent', 'infra_rerun_spent')",
        )
        used, plan = _uses_index(engine, superset_sql, "force_generic_plan", None, None)
        assert not used, f"a reason outside the index's set must not prove:\n{plan}"

        # 9. A re-run leaves the VALID index untouched...
        oid_before = index_oid(engine, _INDEX_NAME)
        run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert _index_is_valid(engine), "a re-run must leave a VALID index"
        assert index_oid(engine, _INDEX_NAME) == oid_before, (
            "a re-run must leave a VALID index untouched, not drop and rebuild it"
        )

        # ...and keeps an INVALID one, reporting success, which is why the docstring
        # tells a reader to check `indisvalid` after the deploy. Marking the index
        # INVALID takes a superuser, which CI's database role is; elsewhere this step
        # is skipped and the rest still runs.
        if is_superuser(engine):
            invalidate_index(engine, _INDEX_NAME)
            run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
            run_alembic(root, url, "upgrade", _REVISION_ID)
            assert not _index_is_valid(engine), (
                "IF NOT EXISTS keeps an INVALID index and the upgrade reports success: "
                "the post-deploy indisvalid read is the only thing that sees this"
            )
        else:
            warnings.warn(
                "not a superuser: the INVALID-index half of assertion 9 did not run",
                stacklevel=1,
            )

        # 10. Downgrade removes the index; every row survives. Re-upgrade works.
        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        assert not index_exists(engine, _INDEX_NAME)
        assert _row_count(engine) == rows, "downgrade must not touch a row"
        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert _index_is_valid(engine), "re-applied index must be VALID"
        assert index_definition(engine, _INDEX_NAME) == _EXPECTED_DEFINITION
