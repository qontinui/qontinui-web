"""Source-level + live test for the ``spawnprec_01_agent_logs_precedence_index`` revision.

Phase 3 of plan
``2026-12-12-merge-train-sessions-take-precedence-over-other-spawns``
(qontinui/qontinui-coord#5246) builds
``coord.idx_agent_logs_spawn_precedence_device`` on
``coord.agent_logs (device_id, tenant_id, occurred_at DESC)``, PARTIAL on
``event = 'spawn_precedence'``, for coord's per-take jump-count read.

What is asserted, and the mutation each assertion catches
==========================================================

Source-level (never skip):

* the pinned parent equals ``down_revision`` (re-point one without the other);
* upgrade builds exactly one index CONCURRENTLY IF NOT EXISTS with the pinned
  key and predicate (change the key, its order, or the event);
* an INVALID index is dropped before the CREATE, a VALID one left alone;
* both timeouts are zeroed before the first CONCURRENTLY step and RESET after
  the last, in both directions;
* downgrade drops exactly this index; neither direction writes rows;
* every ``op.execute`` is a static literal inside ``autocommit_block()``.

Live (skip without a reachable Postgres; a skip proves nothing -- set
``DATABASE_URL``):

* after upgrade the index is VALID and keyed as pinned; up -> down -> up leaves
  no residue and keeps rows; a stamp-back re-run converges;
* an INVALID index is rebuilt on a stamp-back re-run (superuser only);
* coord's jump-count read plans on the index: with #5246's bound parameter
  the Index Cond ranges on ``occurred_at`` too; a regression to a volatile
  window bound still plans on it, narrowing on the two equalities.
"""

from __future__ import annotations

import ast
import contextlib
import re
import uuid
from collections.abc import Iterator
from pathlib import Path
from types import ModuleType

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Connection, Engine

from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    collapsed_upper,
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

# Pinned explicitly rather than "head" so a later revision landing on top
# cannot silently change what this test walks. MUST equal the revision's own
# down_revision (the first test enforces it); re-point BOTH together.
_REVISION_ID = "spawnprec_01_agent_logs_precedence_index"
_PARENT_REVISION_ID = "twin_12_mobile_release_surfaces"
_REVISION_FILENAME = "spawnprec_01_agent_logs_spawn_precedence_index.py"

_INDEX_NAME = "idx_agent_logs_spawn_precedence_device"
_PRECEDENCE_EVENT = "spawn_precedence"
_KEY = "ON COORD.AGENT_LOGS (DEVICE_ID, TENANT_ID, OCCURRED_AT DESC)"


def _path() -> Path:
    return backend_root() / "alembic" / "versions" / _REVISION_FILENAME


def _source() -> str:
    return _path().read_text(encoding="utf-8")


def _module() -> ModuleType:
    return load_revision_module(_path(), f"_rev_{_REVISION_ID}")


def _recorded(
    monkeypatch: pytest.MonkeyPatch, step: str, *, index_invalid: bool = False
) -> list[str]:
    """Run ``upgrade``/``downgrade`` against a recording ``op``, collapsed upper.

    ``index_invalid`` is what the ``pg_index.indisvalid`` probe answers: True
    takes the failed-build repair branch.
    """
    module = _module()
    executed: list[str] = []

    class _Bind:
        @staticmethod
        def execute(*_args: object, **_kwargs: object) -> object:
            class _Result:
                @staticmethod
                def scalar() -> bool:
                    return index_invalid

            return _Result()

    class _Context:
        @staticmethod
        @contextlib.contextmanager
        def autocommit_block() -> Iterator[None]:
            yield

    class _RecordingOp:
        @staticmethod
        def execute(sql: object) -> None:
            executed.append(collapsed_upper(str(sql)))

        @staticmethod
        def get_context() -> _Context:
            return _Context()

        @staticmethod
        def get_bind() -> _Bind:
            return _Bind()

    monkeypatch.setattr(module, "op", _RecordingOp)
    getattr(module, step)()
    return executed


_DROP = f"DROP INDEX CONCURRENTLY IF EXISTS COORD.{_INDEX_NAME.upper()}"


def _exactly(statements: list[str], statement: str) -> int:
    hits = [i for i, s in enumerate(statements) if s == statement]
    assert len(hits) == 1, (statement, statements)
    return hits[0]


def _one(statements: list[str], needle: str) -> int:
    hits = [i for i, s in enumerate(statements) if needle in s]
    assert len(hits) == 1, (needle, statements)
    return hits[0]


# ---------------------------------------------------------------------------
# Source-level guards — no database needed, so they never skip.
# ---------------------------------------------------------------------------


def test_the_pinned_parent_matches_the_revisions_down_revision() -> None:
    module = _module()
    assert module.revision == _REVISION_ID
    assert module.down_revision == _PARENT_REVISION_ID, (
        "the revision was re-pointed onto a new chain head and "
        "`_PARENT_REVISION_ID` was not updated with it"
    )
    assert module._INDEX_NAME == _INDEX_NAME
    assert module._PRECEDENCE_EVENT == _PRECEDENCE_EVENT
    assert len(_INDEX_NAME) <= 63, "Postgres truncates names past 63"


def test_upgrade_builds_the_partial_precedence_index_concurrently(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Mutations: change the key, its column order, the DESC, or the event."""
    statements = _recorded(monkeypatch, "upgrade")
    create = statements[_one(statements, "CREATE INDEX")]
    assert "CREATE INDEX CONCURRENTLY IF NOT EXISTS" in create
    assert _INDEX_NAME.upper() in create
    assert _KEY in create, create
    predicate = re.search(r"WHERE EVENT = '([A-Z_]+)'", create)
    assert predicate, create
    assert predicate.group(1).lower() == _PRECEDENCE_EVENT


def test_an_invalid_index_is_dropped_before_the_create(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Mutation: delete the ``_index_is_invalid`` branch, or move it after the CREATE."""
    invalid = _recorded(monkeypatch, "upgrade", index_invalid=True)
    assert _exactly(invalid, _DROP) < _one(invalid, "CREATE INDEX")
    healthy = _recorded(monkeypatch, "upgrade", index_invalid=False)
    assert not any("DROP INDEX" in s for s in healthy), (
        "a VALID index must be left alone"
    )


@pytest.mark.parametrize("step", ["upgrade", "downgrade"])
@pytest.mark.parametrize("invalid", [False, True])
def test_the_concurrent_steps_run_with_no_timeout_and_reset_after(
    monkeypatch: pytest.MonkeyPatch, step: str, invalid: bool
) -> None:
    """Mutations: delete either SET (a timeout can fail the build and leave an
    INVALID index), or a RESET (statement_timeout = 0 leaks into later
    revisions; env.py does not reset it)."""
    statements = _recorded(monkeypatch, step, index_invalid=invalid)
    concurrent = [i for i, s in enumerate(statements) if "CONCURRENTLY" in s]
    assert concurrent
    assert _exactly(statements, "SET LOCK_TIMEOUT = 0") < min(concurrent)
    assert _exactly(statements, "SET STATEMENT_TIMEOUT = 0") < min(concurrent)
    assert _exactly(statements, "RESET STATEMENT_TIMEOUT") > max(concurrent)
    assert _exactly(statements, "RESET LOCK_TIMEOUT") > max(concurrent)


def test_downgrade_drops_exactly_this_index(monkeypatch: pytest.MonkeyPatch) -> None:
    statements = _recorded(monkeypatch, "downgrade")
    drops = [s for s in statements if "DROP" in s]
    assert drops == [_DROP], drops
    assert not any("CREATE" in s or "ALTER" in s for s in statements)


@pytest.mark.parametrize("step", ["upgrade", "downgrade"])
def test_neither_direction_writes_rows(
    monkeypatch: pytest.MonkeyPatch, step: str
) -> None:
    for invalid in (False, True):
        for sql in _recorded(monkeypatch, step, index_invalid=invalid):
            assert not re.search(r"\b(UPDATE|INSERT|DELETE|COPY)\b", sql), sql


def test_every_op_execute_is_static_and_autocommitted() -> None:
    """coord's migration classifier reads only static literals, and a
    CONCURRENTLY statement inside the migration transaction fails outright."""
    tree = ast.parse(_source())
    calls = [
        n
        for n in ast.walk(tree)
        if isinstance(n, ast.Call)
        and isinstance(n.func, ast.Attribute)
        and n.func.attr == "execute"
        and isinstance(n.func.value, ast.Name)
        and n.func.value.id == "op"
    ]
    assert calls
    for call in calls:
        assert len(call.args) == 1 and not call.keywords
        assert isinstance(call.args[0], ast.Constant)
        assert isinstance(call.args[0].value, str)

    for function in ("upgrade", "downgrade"):
        executes = upgrade_execute_calls(_path(), function=function)
        assert executes, function
        assert all(e.in_autocommit_block for e in executes), function


# ---------------------------------------------------------------------------
# Live-schema walks. These skip without a reachable Postgres; a skip proves
# nothing.
# ---------------------------------------------------------------------------


def _admin_url_or_skip() -> str:
    url = admin_database_url()
    if not can_connect(url):
        pytest.skip(f"no reachable Postgres at {url}; set DATABASE_URL")
    return url


def _assert_index_present(engine: Engine) -> None:
    assert index_exists(engine, _INDEX_NAME)
    valid, unique, predicate = index_state(engine, _INDEX_NAME)
    assert valid, "the precedence index is INVALID"
    assert not unique
    assert _PRECEDENCE_EVENT in predicate, predicate
    assert "(device_id, tenant_id, occurred_at DESC)" in index_definition(
        engine, _INDEX_NAME
    )


def _insert_tenant(conn: Connection) -> str:
    """``coord.agent_logs.tenant_id`` is NOT NULL and references coord.tenants."""
    tenant = str(uuid.uuid4())
    conn.execute(
        text(
            """
            INSERT INTO coord.tenants (tenant_id, slug, display_name)
            VALUES (:t, :slug, 'spawnprec_01 test tenant')
            """
        ),
        {"t": tenant, "slug": f"spawnprec-test-{uuid.uuid4().hex[:12]}"},
    )
    return tenant


def test_live_up_down_up_keeps_rows_and_rerun_converges() -> None:
    admin_url = _admin_url_or_skip()
    with ephemeral_database(admin_url, "spawnprecr") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        assert not index_exists(engine, _INDEX_NAME)
        device = uuid.uuid4()
        with engine.begin() as conn:
            conn.execute(
                text(
                    """
                    INSERT INTO coord.agent_logs
                        (agent_id, tenant_id, device_id, level, event, payload)
                    VALUES (gen_random_uuid(), :t, :d, 'info', :e,
                            '{"decision": "reserve_last_slot"}'::jsonb)
                    """
                ),
                {"t": _insert_tenant(conn), "d": str(device), "e": _PRECEDENCE_EVENT},
            )

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        _assert_index_present(engine)

        run_alembic(backend_root(), db_url, "downgrade", _PARENT_REVISION_ID)
        assert not index_exists(engine, _INDEX_NAME)
        with engine.connect() as conn:
            kept = conn.execute(
                text("SELECT count(*) FROM coord.agent_logs WHERE device_id = :d"),
                {"d": str(device)},
            ).scalar_one()
        assert kept == 1, "downgrade destroyed a pre-existing agent_logs row"

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        _assert_index_present(engine)
        before = index_oid(engine, _INDEX_NAME)

        # A stamp-back re-run over a VALID index leaves it untouched.
        run_alembic(backend_root(), db_url, "stamp", _PARENT_REVISION_ID)
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        _assert_index_present(engine)
        assert index_oid(engine, _INDEX_NAME) == before


def test_live_rerun_repairs_an_invalid_index() -> None:
    """Mutation: delete the ``_index_is_invalid`` branch -- IF NOT EXISTS keeps
    the INVALID index and the hot read never plans on it."""
    admin_url = _admin_url_or_skip()
    with ephemeral_database(admin_url, "spawnprecv") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        _assert_index_present(engine)
        if not is_superuser(engine):
            pytest.skip("the test role cannot write pg_index to invalidate an index")
        before = index_oid(engine, _INDEX_NAME)
        invalidate_index(engine, _INDEX_NAME)
        assert not index_state(engine, _INDEX_NAME)[0]

        run_alembic(backend_root(), db_url, "stamp", _PARENT_REVISION_ID)
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)

        _assert_index_present(engine)
        assert index_oid(engine, _INDEX_NAME) != before, (
            "the INVALID index must be dropped and rebuilt, not kept by IF NOT EXISTS"
        )


# coord's jump-count read (qontinui-coord#5246, JUMP_COUNTS_SQL's agent_logs
# arm), with its window parameters folded in. ``{bound}`` is the window's
# anchor: #5246 binds it as a parameter, which makes the window an Index Cond;
# a VOLATILE ``clock_timestamp()`` bound is kept as the regression guard, where
# the window can only be a Filter.
_JUMP_COUNT_READ = """
    SELECT count(*) FROM coord.agent_logs a
     WHERE a.device_id = :d AND a.tenant_id = :t
       AND a.event = 'spawn_precedence'
       AND a.payload->>'decision' = 'reserve_last_slot'
       AND a.occurred_at > {bound} - (600 * interval '1 second')
"""
_VOLATILE_BOUND = "COALESCE(CAST(NULL AS timestamptz), clock_timestamp())"
_BOUND_PARAM = "CAST(:anchor AS timestamptz)"


def _index_cond(plan: str) -> str:
    conds = [ln for ln in plan.splitlines() if "Index Cond:" in ln]
    assert len(conds) == 1, plan
    return conds[0]


def test_live_the_jump_count_read_plans_on_the_index() -> None:
    """Mutations: drop ``tenant_id`` or ``occurred_at`` from the key, or change
    the predicate's event."""
    admin_url = _admin_url_or_skip()
    with ephemeral_database(admin_url, "spawnpreci") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        _assert_index_present(engine)

        devices = [uuid.uuid4() for _ in range(50)]
        with engine.begin() as conn:
            tenant = _insert_tenant(conn)
            # The bulk of the log: other events, which the partial index omits.
            conn.execute(
                text(
                    """
                    INSERT INTO coord.agent_logs
                        (agent_id, tenant_id, device_id, level, event, occurred_at)
                    SELECT gen_random_uuid(), :t, NULL, 'info', 'tool_call',
                           now() - (g || ' seconds')::interval
                      FROM generate_series(1, 20000) AS g
                    """
                ),
                {"t": tenant},
            )
            for device in devices:
                conn.execute(
                    text(
                        """
                        INSERT INTO coord.agent_logs
                            (agent_id, tenant_id, device_id, level, event,
                             payload, occurred_at)
                        SELECT gen_random_uuid(), :t, :d, 'info', :e,
                               jsonb_build_object(
                                   'decision',
                                   CASE WHEN g % 2 = 0
                                        THEN 'reserve_last_slot'
                                        ELSE 'bootstrap_order' END),
                               now() - (g || ' minutes')::interval
                          FROM generate_series(1, 20) AS g
                        """
                    ),
                    {"t": tenant, "d": str(device), "e": _PRECEDENCE_EVENT},
                )
            conn.execute(text("ANALYZE coord.agent_logs"))

        params = {"d": str(devices[7]), "t": tenant}
        volatile = _JUMP_COUNT_READ.format(bound=_VOLATILE_BOUND)
        bound = _JUMP_COUNT_READ.format(bound=_BOUND_PARAM)
        with engine.connect() as conn:
            conn.execute(text("SET enable_seqscan = off"))

            def explain(sql: str, extra: dict[str, object]) -> str:
                return "\n".join(
                    str(r[0])
                    for r in conn.execute(text(f"EXPLAIN {sql}"), {**params, **extra})
                )

            volatile_plan = explain(volatile, {})
            anchor = conn.execute(text("SELECT clock_timestamp()")).scalar_one()
            bound_plan = explain(bound, {"anchor": anchor})
            count = conn.execute(text(volatile), params).scalar_one()
            bound_count = conn.execute(
                text(bound), {**params, "anchor": anchor}
            ).scalar_one()

        # Regression guard (a volatile bound, not #5246's spelling): the index
        # still narrows on both equalities; the window can only be a Filter.
        assert _INDEX_NAME in volatile_plan, volatile_plan
        cond = _index_cond(volatile_plan)
        assert "device_id" in cond and "tenant_id" in cond, volatile_plan
        assert "occurred_at" not in cond, volatile_plan
        # #5246's spelling, a bound parameter: occurred_at is a true range.
        assert _INDEX_NAME in bound_plan, bound_plan
        cond = _index_cond(bound_plan)
        assert all(c in cond for c in ("device_id", "tenant_id", "occurred_at"))
        # g in 1..20 minutes, even g only, inside 10 minutes: g = 2,4,6,8.
        assert count == 4, count
        assert bound_count == 4, bound_count
