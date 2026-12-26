"""Behaviour test for the ``acctwin_01_account_window_session_events`` revision.

Phase 2 of plan
``2026-12-24-account-window-limit-stops-and-compactions-leave-no-series-the-twin-can-read``.
coord's ingest and settler and the runner's emitter are built against these two
tables, so this module pins their columns, vocabularies and refusals.

Each refusal case names ONE constraint and proves it is the only one in the
way: the insert fails under that constraint, and the same insert succeeds once
that constraint alone is dropped (inside a transaction that is rolled back).
``test_every_constraint_has_a_refusal_case`` compares the cases with the
catalog, so a constraint added without a case fails here.
"""

from __future__ import annotations

import re
import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Connection, Engine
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
    load_revision_module,
    run_alembic,
    table_exists,
    upgrade_execute_calls,
)

_REVISION_ID = "acctwin_01_account_window_session_events"
_PARENT_REVISION_ID = "plan_library_tenant_axis_01"
_PATH = backend_root() / "alembic" / "versions" / f"{_REVISION_ID}.py"

_EVENTS = "account_window_session_events"
_READINGS = "account_window_event_readings"
_CK = f"ck_{_EVENTS}_"
_IX = f"ix_{_EVENTS}_"
_RCK = f"ck_{_READINGS}_"

_HASH = "0123456789abcdef" * 4
_SESSION = "11111111-2222-4333-8444-555555555555"
_TIMESTAMPTZ = "timestamp with time zone"

# (name, data type, NOT NULL, default) in declaration order.
_Column = tuple[str, str, bool, str | None]
_EVENT_COLUMNS: tuple[_Column, ...] = (
    ("event_id", "uuid", True, "gen_random_uuid()"),
    ("tenant_id", "uuid", True, None),
    ("device_id", "uuid", True, None),
    ("client_event_id", "text", True, None),
    ("kind", "text", True, None),
    ("occurred_at", _TIMESTAMPTZ, True, None),
    ("recorded_at", _TIMESTAMPTZ, True, "now()"),
    ("claude_code_session_id", "uuid", False, None),
    ("execution_ref", "text", False, None),
    ("population", "text", True, None),
    ("account_key", "text", False, None),
    ("account_key_kind", "text", False, None),
    ("runner_build", "text", False, None),
    ("runner_boot_at", _TIMESTAMPTZ, False, None),
    ("emitter_level", "integer", True, None),
    ("dropped_before", "integer", False, None),
    ("stage", "text", False, None),
    ("reason", "text", False, None),
    ("trigger", "text", False, None),
    ("stop_entry_id", "text", False, None),
    ("thread", "text", False, None),
    ("hosted", "boolean", False, None),
    ("window_family", "text", False, None),
    ("window_kind", "text", False, None),
    ("message_class", "text", False, None),
    ("reset_at", _TIMESTAMPTZ, False, None),
    ("reset_basis", "text", False, None),
    ("read_via", "text", False, None),
    ("read_via_seen", "text[]", False, None),
    ("secs_to_reset", "bigint", False, None),
    ("probe", "text", False, None),
    ("usable_targets", "integer", False, None),
    ("auto_migrate", "boolean", False, None),
    ("auto_continue", "boolean", False, None),
    ("due_at", _TIMESTAMPTZ, False, None),
    ("due_basis", "text", False, None),
    ("release_reason", "text", False, None),
    ("would_wait", "boolean", False, None),
    ("secs_since_last_response", "bigint", False, None),
    ("last_turn_human", "boolean", False, None),
    ("reset_came_as_named", "boolean", False, None),
    ("outcome", "text", False, None),
    ("attempts", "integer", False, None),
    ("move_kind", "text", False, None),
    ("from_account_key", "text", False, None),
    ("from_account_key_kind", "text", False, None),
    ("to_account_key", "text", False, None),
    ("to_account_key_kind", "text", False, None),
    ("model_carried", "boolean", False, None),
    ("effort_carried", "boolean", False, None),
    ("migrated_record_id", "text", False, None),
    ("pick_source", "text", False, None),
    ("selection_mode", "text", False, None),
    ("candidates", "integer", False, None),
    ("usable_candidates", "integer", False, None),
    ("rank_by_reset", "integer", False, None),
    ("rank_by_headroom", "integer", False, None),
    ("pre_size", "bigint", False, None),
    ("post_size", "bigint", False, None),
    ("duration_ms", "bigint", False, None),
    ("boundary_entry_id", "text", False, None),
)

_READING_COLUMNS: tuple[_Column, ...] = (
    ("event_id", "uuid", True, None),
    ("reading", "text", True, None),
    ("state", "text", True, None),
    ("unknown_reason", "text", False, None),
    ("value", "double precision", False, None),
    ("sample_count", "integer", False, None),
    ("settle_version", "integer", True, None),
    ("settled_at", _TIMESTAMPTZ, True, "now()"),
    ("rose", "boolean", False, None),
    ("week_pairs", "integer", False, None),
    ("week_pairs_rose", "integer", False, None),
    ("bracket_secs", "double precision", False, None),
    ("week_pairs_median_secs", "double precision", False, None),
)

# name -> (key, predicate)
_INDEXES: dict[str, tuple[str, str]] = {
    f"{_IX}tenant_occurred": ("(tenant_id, occurred_at DESC)", ""),
    f"{_IX}tenant_kind_occurred": ("(tenant_id, kind, occurred_at DESC)", ""),
    f"{_IX}session_occurred": (
        "(tenant_id, device_id, claude_code_session_id, occurred_at)",
        "",
    ),
    f"{_IX}account_occurred": (
        "(tenant_id, account_key, occurred_at DESC)",
        "((account_key IS NOT NULL) AND (account_key_kind = 'hash'::text))",
    ),
    f"{_IX}occurred_at": ("(occurred_at)", ""),
}

# The smallest accepted row of each kind.
_KINDS: dict[str, dict[str, Any]] = {
    "limit_stop": {"stop_entry_id": "entry-1"},
    "limit_skip": {},
    "park": {"stage": "parked"},
    "re_entry": {},
    "account_move": {"stage": "completed"},
    "account_pick": {},
    "compaction": {"stage": "completed"},
}

# Every closed vocabulary as literals: (kind, column, other columns, tokens).
_VOCABULARIES: list[tuple[str, str, dict[str, Any], str]] = [
    ("limit_stop", "population", {}, "interactive headless unknown"),
    ("limit_stop", "thread", {}, "main subagent unknown"),
    ("limit_stop", "window_family", {}, "seven_day five_hour"),
    ("limit_stop", "window_kind", {}, "weekly weekly_model five_hour"),
    (
        "limit_stop",
        "message_class",
        {},
        "weekly_limit hour_limit spend_limit other unread",
    ),
    (
        "limit_stop",
        "reset_basis",
        {},
        "stop_entry seven_day_probe five_hour_probe banner floor",
    ),
    ("limit_stop", "read_via", {}, "handler watcher exit_tail replay"),
    (
        "limit_skip",
        "reason",
        {},
        "finished transcript_unreadable continue_disabled migrate_disabled "
        "no_other_account migrated_since_stop disabled gateway_declared "
        "mover_holds_session account_unknown identity_unresolved "
        "headless_no_recovery other",
    ),
    ("limit_skip", "probe", {}, "unknown exhausted usable"),
    ("park", "stage", {}, "parked reparked released"),
    (
        "park",
        "reason",
        {},
        "probe-unknown not-yet-reset auto-migrate-off single-account "
        "migration-cap-reached no-usable-target continue-retry "
        "migration-nudge-wait other",
    ),
    (
        "park",
        "due_basis",
        {},
        "stop_reset probe_reset no_reset_default probe_unknown_backoff "
        "nudge_window refusal_cap reentry_retry continue_retry",
    ),
    (
        "park",
        "release_reason",
        {"stage": "released"},
        "re_entered resumed already_answered moved gave_up terminal_gone "
        "session_ended superseded other",
    ),
    ("re_entry", "trigger", {}, "hint reset_due first_sight"),
    ("re_entry", "outcome", {}, "continued gave_up"),
    ("account_move", "stage", {}, "held completed failed abandoned skipped stalled"),
    (
        "account_move",
        "reason",
        {},
        "migration-cap-reached no-usable-target identity_unresolved in_flight "
        "already_moved session_unknown session_closed writer_changed "
        "migration_failed spawn_failed cli_unavailable respawn_died unconfirmed "
        "old_pane_closed screen-unreadable unrecognised-screen "
        "limit-wait-on-exhausted-account limit-wait-exhaustion-unknown "
        "esc-not-delivered retry-gave-up submit-failed other",
    ),
    ("account_move", "move_kind", {}, "resume relaunch"),
    (
        "account_pick",
        "pick_source",
        {},
        "request_override picked_for_this_spawn least_usage_resolved "
        "least_usage_config_dir_fallback manual_config_dir "
        "rejected_no_credentials unconfigured model_gateway",
    ),
    (
        "account_pick",
        "selection_mode",
        {},
        "manual least_usage highest_expected_usage weighted_random alternating_handoff",
    ),
    ("compaction", "stage", {}, "started completed reopened"),
    ("compaction", "trigger", {}, "auto manual unknown"),
]


_READING_VOCABULARIES = {
    "reading": "move_rise_weekly move_rise_five_hour park_usable_other_share",
    "state": "measured unknown",
    "unknown_reason": "no_sample_before no_sample_after reset_in_bracket "
    "account_unmatched samples_expired owner_unresolved other",
}


def _account_refusals(who: str) -> list[tuple[str, str, dict[str, Any]]]:
    """The cases of one of a row's three accounts (``""``, ``from_``, ``to_``)."""
    key, kind = f"{who}account_key", f"{who}account_key_kind"
    bad_keys = ("C:/claude/.claude-someone", _HASH.upper(), _HASH[:-1], _HASH + "0")
    return [
        *((key, "account_move", {key: bad, kind: "hash"}) for bad in bad_keys),
        (kind, "account_move", {key: _HASH, kind: "label"}),
        (f"{who}account_paired", "account_move", {key: _HASH}),
        (f"{who}account_paired", "account_move", {kind: "hash"}),
    ]


# (constraint without its prefix, kind, columns). Each row is refused by that
# constraint and by no other.
_EVENT_REFUSALS: list[tuple[str, str, dict[str, Any]]] = [
    ("kind", "limit_stopped", {}),
    ("population", "limit_stop", {"population": "robot"}),
    ("emitter_level", "limit_stop", {"emitter_level": 0}),
    ("subject", "limit_stop", {"claude_code_session_id": None}),
    ("stage", "park", {"stage": None}),
    ("stage", "park", {"stage": "held"}),
    ("stage", "account_move", {"stage": None}),
    ("stage", "account_move", {"stage": "parked"}),
    ("stage", "compaction", {"stage": None}),
    ("stage", "compaction", {"stage": "parked"}),
    ("stage", "limit_stop", {"stage": "parked"}),
    # The one skip reason that writes no row, then other kinds' reasons.
    ("reason", "limit_skip", {"reason": "echoed"}),
    ("reason", "limit_skip", {"reason": "probe-unknown"}),
    ("reason", "park", {"reason": "finished"}),
    ("reason", "account_move", {"reason": "finished"}),
    ("reason", "limit_stop", {"reason": "other"}),
    ("trigger", "re_entry", {"trigger": "auto"}),
    ("trigger", "compaction", {"trigger": "hint"}),
    ("trigger", "park", {"trigger": "hint"}),
    ("release_reason", "park", {"stage": "released", "release_reason": "bored"}),
    ("release_reason", "park", {"stage": "parked", "release_reason": "moved"}),
    ("release_reason", "account_move", {"release_reason": "moved"}),
    ("thread", "limit_stop", {"thread": "side"}),
    ("window_family", "limit_stop", {"window_family": "Your weekly limit"}),
    ("window_kind", "limit_stop", {"window_kind": "seven_day"}),
    ("message_class", "limit_stop", {"message_class": "weekly"}),
    ("reset_basis", "limit_stop", {"reset_basis": "guess"}),
    ("read_via", "limit_stop", {"read_via": "screen"}),
    ("read_via_seen", "limit_stop", {"read_via_seen": ["handler", "screen"]}),
    ("read_via_seen", "limit_stop", {"read_via_seen": ["handler", None]}),
    ("stop_has_entry", "limit_stop", {"stop_entry_id": None}),
    ("stop_has_entry", "limit_stop", {"stop_entry_id": None, "read_via": "watcher"}),
    ("probe", "park", {"probe": "maybe"}),
    ("due_basis", "park", {"due_basis": "hourly"}),
    *(
        ("wait_rule_scope", kind, column)
        for kind in _KINDS
        if kind not in ("park", "account_move")
        for column in (
            {"would_wait": False},
            {"secs_since_last_response": 0},
            {"last_turn_human": False},
            {"reset_came_as_named": False},
        )
    ),
    ("since_response", "park", {"secs_since_last_response": -1}),
    ("outcome", "re_entry", {"outcome": "moved"}),
    ("move_kind", "account_move", {"move_kind": "fork"}),
    ("pick_source", "account_pick", {"pick_source": "dice"}),
    ("selection_mode", "account_pick", {"selection_mode": "round_robin"}),
    *(
        ("rank_scope", kind, {"candidates": 3, rank: 1})
        for kind in _KINDS
        if kind != "account_pick"
        for rank in ("rank_by_reset", "rank_by_headroom")
    ),
    *(
        (rank, "account_pick", {rank: value, "candidates": candidates})
        for rank in ("rank_by_reset", "rank_by_headroom")
        for value, candidates in ((4, 3), (0, 3), (1, None))
    ),
    *_account_refusals(""),
    *_account_refusals("from_"),
    *_account_refusals("to_"),
    *(
        (column, kind, {column: bad})
        for column, kind in (
            ("client_event_id", "limit_stop"),
            ("execution_ref", "limit_stop"),
            ("stop_entry_id", "limit_stop"),
            ("boundary_entry_id", "compaction"),
            ("migrated_record_id", "account_move"),
            ("runner_build", "limit_stop"),
        )
        for bad in ("a/b", "a\\b", "a b", "a\n", "")
    ),
]

_READING_REFUSALS: list[tuple[str, dict[str, Any]]] = [
    ("reading", {"reading": "move_rise_seven_day"}),
    ("state", {"state": "guessed"}),
    (
        "unknown_reason",
        {"state": "unknown", "value": None, "unknown_reason": "tired"},
    ),
    ("state_value", {"value": None}),
    ("state_value", {"unknown_reason": "other"}),
    ("state_value", {"state": "unknown", "value": None}),
    ("state_value", {"state": "unknown", "value": 0.0, "unknown_reason": "other"}),
    *(("value_finite", {"value": float(bad)}) for bad in ("nan", "inf", "-inf")),
]


def _insert(conn: Connection, table: str, row: dict[str, Any]) -> None:
    # Names come from this module's own literals, never from input.
    columns = ", ".join(row)
    values = ", ".join(f":{c}" for c in row)
    conn.execute(text(f"INSERT INTO coord.{table} ({columns}) VALUES ({values})"), row)


def _event(kind: str, **columns: Any) -> dict[str, Any]:
    return {
        "event_id": str(uuid.uuid4()),
        "tenant_id": str(uuid.uuid4()),
        "device_id": str(uuid.uuid4()),
        "client_event_id": "evt-1",
        "kind": kind,
        "occurred_at": "2026-12-26T00:00:00Z",
        "claude_code_session_id": _SESSION,
        "population": "interactive",
        "emitter_level": 1,
        **_KINDS.get(kind, {}),
        **columns,
    }


def _reading(event_id: str, **columns: Any) -> dict[str, Any]:
    return {
        "event_id": event_id,
        "reading": "move_rise_weekly",
        "state": "measured",
        "value": 1.0,
        "settle_version": 1,
        **columns,
    }


def _assert_only_refusal(
    conn: Connection, table: str, constraint: str, row: dict[str, Any]
) -> None:
    """``row`` is refused by ``constraint``, and by nothing once it is gone."""
    savepoint = conn.begin_nested()
    with pytest.raises(IntegrityError) as excinfo:
        _insert(conn, table, row)
    savepoint.rollback()
    assert excinfo.value.orig.diag.constraint_name == constraint  # type: ignore[union-attr]
    conn.execute(text(f"ALTER TABLE coord.{table} DROP CONSTRAINT {constraint}"))
    _insert(conn, table, row)


def _constraint_names(engine: Engine, table: str) -> set[str]:
    """Every declared constraint, without the catalog's NOT NULL entries."""
    with engine.connect() as conn:
        names = conn.execute(
            text(
                "SELECT constraint_name FROM information_schema.table_constraints"
                " WHERE table_schema = 'coord' AND table_name = :t"
            ),
            {"t": table},
        ).scalars()
        return {name for name in names if not name.endswith("_not_null")}


# --- no database -----------------------------------------------------------


def test_the_revision_is_wired_to_its_parent() -> None:
    source = _PATH.read_text(encoding="utf-8")
    module = load_revision_module(_PATH, f"_test_{_REVISION_ID}")
    assert module.revision == _REVISION_ID
    assert module.down_revision == _PARENT_REVISION_ID, (
        "a re-point moves down_revision, the docstring's `Revises:` line AND "
        "_PARENT_REVISION_ID in this test together"
    )
    assert declared_parent_revision_id(source, _PATH.name) == _PARENT_REVISION_ID
    assert re.search(rf"^Revision ID: {_REVISION_ID}$", source, re.M)
    assert re.search(rf"^Revises: {_PARENT_REVISION_ID}$", source, re.M)


def test_every_statement_is_one_static_literal_in_one_transaction() -> None:
    calls = upgrade_execute_calls(_PATH)
    assert len(calls) == 9
    for call in calls:
        assert call.sql is not None, "every op.execute takes ONE static literal"
        assert call.in_autocommit_block is False, call.sql
        assert "CONCURRENTLY" not in call.sql.upper(), call.sql
        assert not re.search(r"\bDROP\b", call.sql, re.I), call.sql


# --- real Postgres ---------------------------------------------------------


@pytest.fixture(scope="module")
def db() -> Iterator[Engine]:
    """One database at the revision. Tests roll back whatever they write."""
    admin_url = admin_url_or_skip(fail_in_ci=True)
    with ephemeral_database(admin_url, "acctwin01") as (engine, url):
        run_alembic(backend_root(), url, "upgrade", _REVISION_ID)
        yield engine


@pytest.fixture
def conn(db: Engine) -> Iterator[Connection]:
    with db.connect() as connection:
        transaction = connection.begin()
        yield connection
        transaction.rollback()


@pytest.mark.parametrize(
    ("table", "columns"),
    [(_EVENTS, _EVENT_COLUMNS), (_READINGS, _READING_COLUMNS)],
    ids=[_EVENTS, _READINGS],
)
def test_the_columns_are_the_contract(
    conn: Connection, table: str, columns: tuple[_Column, ...]
) -> None:
    rows = conn.execute(
        text(
            """
            SELECT a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull,
                   pg_get_expr(d.adbin, d.adrelid)
              FROM pg_attribute a
              LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
             WHERE a.attrelid = to_regclass('coord.' || :t)
               AND a.attnum > 0 AND NOT a.attisdropped
             ORDER BY a.attnum
            """
        ),
        {"t": table},
    ).all()
    assert [tuple(r) for r in rows] == list(columns)


def test_the_keys(db: Engine) -> None:
    unique = constraint_state(db, _EVENTS, f"uq_{_EVENTS}_client_event")
    assert unique is not None
    assert unique.kind == "u"
    assert unique.columns == ("tenant_id", "device_id", "client_event_id")
    primary = constraint_state(db, _READINGS, f"{_READINGS}_pkey")
    assert primary is not None
    assert primary.kind == "p"
    assert primary.columns == ("event_id", "reading")
    foreign = constraint_state(db, _READINGS, f"fk_{_READINGS}_event")
    assert foreign is not None
    assert foreign.on_delete == "c"


def test_the_indexes(db: Engine) -> None:
    for name, (key, predicate) in _INDEXES.items():
        assert index_state(db, name) == (True, False, predicate), name
        assert f"USING btree {key}" in index_definition(db, name), name


def test_every_constraint_has_a_refusal_case(db: Engine) -> None:
    assert _constraint_names(db, _EVENTS) == {
        f"{_EVENTS}_pkey",
        f"uq_{_EVENTS}_client_event",
        *(f"{_CK}{name}" for name, _, _ in _EVENT_REFUSALS),
    }
    assert _constraint_names(db, _READINGS) == {
        f"{_READINGS}_pkey",
        f"fk_{_READINGS}_event",
        *(f"{_RCK}{name}" for name, _ in _READING_REFUSALS),
    }


def test_no_vocabulary_holds_a_token_the_contract_does_not_name(db: Engine) -> None:
    def definition(table: str, name: str) -> str:
        state = constraint_state(db, table, name)
        assert state is not None, name
        return state.definition

    def tokens(sql: str) -> set[str]:
        return set(re.findall(r"'([^']*)'::text", sql))

    per_kind: dict[str, dict[str, set[str]]] = {
        "stage": {},
        "reason": {},
        "trigger": {},
    }
    flat: dict[str, set[str]] = {
        "kind": set(_KINDS),
        "read_via_seen": {"handler", "watcher", "exit_tail", "replay"},
        **{
            f"{who}account_key_kind": {"hash", "device_key"}
            for who in ("", "from_", "to_")
        },
    }
    for kind, column, _, words in _VOCABULARIES:
        if column in per_kind:
            per_kind[column][kind] = set(words.split())
        elif column != "window_family":  # a pattern, not a vocabulary
            flat[column] = set(words.split())
    # Its CHECK also names the one kind and stage it applies to.
    flat["release_reason"] |= {"park", "released"}

    for column, expected in per_kind.items():
        arms = re.split(r"WHEN '(\w+)'::text THEN", definition(_EVENTS, _CK + column))[
            1:
        ]
        found = {k: tokens(sql) for k, sql in zip(arms[::2], arms[1::2], strict=True)}
        assert found == expected, column
    for column, expected_tokens in flat.items():
        assert tokens(definition(_EVENTS, _CK + column)) == expected_tokens, column
    for column, words in _READING_VOCABULARIES.items():
        reading_tokens = tokens(definition(_READINGS, _RCK + column))
        assert reading_tokens == set(words.split()), column


@pytest.mark.parametrize(("name", "kind", "columns"), _EVENT_REFUSALS)
def test_an_event_is_refused_by_that_constraint_alone(
    conn: Connection, name: str, kind: str, columns: dict[str, Any]
) -> None:
    _assert_only_refusal(conn, _EVENTS, f"{_CK}{name}", _event(kind, **columns))


@pytest.mark.parametrize(("name", "columns"), _READING_REFUSALS)
def test_a_reading_is_refused_by_that_constraint_alone(
    conn: Connection, name: str, columns: dict[str, Any]
) -> None:
    event = _event("account_move")
    _insert(conn, _EVENTS, event)
    row = _reading(event["event_id"], **columns)
    _assert_only_refusal(conn, _READINGS, f"{_RCK}{name}", row)


@pytest.mark.parametrize(
    ("kind", "column", "extra", "tokens"),
    _VOCABULARIES,
    ids=[f"{kind}-{column}" for kind, column, _, _ in _VOCABULARIES],
)
def test_every_token_is_accepted(
    conn: Connection, kind: str, column: str, extra: dict[str, Any], tokens: str
) -> None:
    for token in tokens.split():
        _insert(conn, _EVENTS, _event(kind, **{**extra, column: token}))


@pytest.mark.parametrize("kind", list(_KINDS))
def test_what_a_row_does_not_say_stays_null(conn: Connection, kind: str) -> None:
    row = _event(kind)
    _insert(conn, _EVENTS, row)
    result = conn.execute(
        text(f"SELECT * FROM coord.{_EVENTS} WHERE event_id = :id"),
        {"id": row["event_id"]},
    )
    stored = result.mappings().one()
    assert {c for c, v in stored.items() if v is not None} == {*row, "recorded_at"}


def test_accepted_rows_at_the_edges(conn: Connection) -> None:
    for row in (
        # A run whose transcript nobody tailed has no entry id.
        _event("limit_stop", stop_entry_id=None, read_via="exit_tail"),
        # A run with no harness session.
        _event("limit_stop", claude_code_session_id=None, execution_ref="exec-1"),
        _event(
            "limit_stop",
            read_via_seen=["handler", "watcher", "exit_tail", "replay"],
            client_event_id="stop:a_b.c+d-1",
        ),
        _event("park", would_wait=True, secs_since_last_response=0),
        _event("account_move", last_turn_human=False, reset_came_as_named=True),
        _event("account_pick", candidates=3, rank_by_reset=1, rank_by_headroom=3),
        _event(
            "account_move",
            account_key=_HASH,
            account_key_kind="hash",
            from_account_key=_HASH,
            from_account_key_kind="device_key",
            to_account_key=_HASH,
            to_account_key_kind="hash",
        ),
    ):
        _insert(conn, _EVENTS, row)


def test_the_client_event_id_is_unique_per_tenant_and_device(conn: Connection) -> None:
    first = _event("limit_stop")
    _insert(conn, _EVENTS, first)
    for other in ("tenant_id", "device_id"):
        fresh = {"event_id": str(uuid.uuid4()), other: str(uuid.uuid4())}
        _insert(conn, _EVENTS, {**first, **fresh})
    again = {**first, "event_id": str(uuid.uuid4())}
    _assert_only_refusal(conn, _EVENTS, f"uq_{_EVENTS}_client_event", again)


def test_readings_are_one_per_event_and_go_with_it(conn: Connection) -> None:
    event_id = _event("account_move")["event_id"]
    _insert(conn, _EVENTS, _event("account_move", event_id=event_id))
    for reading in _READING_VOCABULARIES["reading"].split():
        _insert(conn, _READINGS, _reading(event_id, reading=reading))
    _assert_only_refusal(conn, _READINGS, f"{_READINGS}_pkey", _reading(event_id))

    conn.execute(
        text(f"DELETE FROM coord.{_EVENTS} WHERE event_id = :id"), {"id": event_id}
    )
    left = conn.execute(
        text(f"SELECT count(*) FROM coord.{_READINGS} WHERE event_id = :id"),
        {"id": event_id},
    )
    assert left.scalar_one() == 0


def test_a_reading_needs_its_event(conn: Connection) -> None:
    row = _reading(str(uuid.uuid4()))
    _assert_only_refusal(conn, _READINGS, f"fk_{_READINGS}_event", row)


def test_every_unknown_reason_is_accepted(conn: Connection) -> None:
    for reason in _READING_VOCABULARIES["unknown_reason"].split():
        event = _event("account_move")
        _insert(conn, _EVENTS, event)
        row = _reading(
            event["event_id"], state="unknown", value=None, unknown_reason=reason
        )
        _insert(conn, _READINGS, row)


def test_downgrade_removes_both_and_a_second_upgrade_is_a_no_op() -> None:
    root = backend_root()
    admin_url = admin_url_or_skip(fail_in_ci=True)
    with ephemeral_database(admin_url, "acctwin01d") as (engine, url):
        run_alembic(root, url, "upgrade", _REVISION_ID)
        event = _event("limit_stop")
        with engine.begin() as conn:
            _insert(conn, _EVENTS, event)
        # Alembic skips an applied revision, so stamp back to run the SQL again.
        run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
        run_alembic(root, url, "upgrade", _REVISION_ID)
        with engine.connect() as conn:
            kept = conn.execute(
                text(f"SELECT count(*) FROM coord.{_EVENTS} WHERE event_id = :id"),
                {"id": event["event_id"]},
            )
            assert kept.scalar_one() == 1

        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        for table in (_EVENTS, _READINGS):
            assert not table_exists(engine, "coord", table), table
        for name in _INDEXES:
            assert not index_exists(engine, name), name
