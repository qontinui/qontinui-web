"""Behaviour test for the ``coord_harness_01`` revision.

Pins the contract coord's harness ingest, comparator and coverage sampler are
written against (plan
``2026-12-09-the-twin-cannot-say-what-configuration-a-session-ran-with``
Phase 4):

1. **Classifier shape** (static, no database) — static literals only, every
   index ``CONCURRENTLY IF NOT EXISTS`` in an ``autocommit_block``, and the one
   non-literal default isolated in its own statement.
2. **Shape** — exact columns, defaults, constraints and valid indexes.
3. **Constraints** — each CHECK and unique key refuses a violating row, by
   name, and the rows the writers must be able to store are accepted.
4. **The census widening** — a census row posted before the revision survives
   it un-rewritten, and an insert that names none of the new columns, as
   coord's CURRENT one does not, still works after it.
5. **Reversal** — down leaves no residue, and a second upgrade works.

Substrate comes from ``_alembic_harness``: an ephemeral database inside the
test Postgres, skipped when none is reachable. A skip proves nothing: point it
at a live instance with ``QONTINUI_TEST_PG_DSN``. The chain is walked once per
module.
"""

from __future__ import annotations

import json
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    column_info,
    declared_parent_revision_id,
    ephemeral_database,
    index_exists,
    run_alembic,
    scalar,
    table_exists,
    upgrade_execute_calls,
)
from tests._e6_mirror import destructive_words_outside_downgrade

_REVISION_ID = "coord_harness_01"
_REVISION_PATH = backend_root() / "alembic" / "versions" / f"{_REVISION_ID}.py"
# Parsed at runtime: coord re-points down_revision when the head moves.
_PARENT_REVISION_ID = declared_parent_revision_id(
    _REVISION_PATH.read_text(encoding="utf-8"), _REVISION_PATH.name
)

_SEGMENTS = "harness_segments"
_VERDICTS = "harness_verdicts"
_SAMPLES = "harness_coverage_samples"
_CENSUS = "session_census"
_CENSUS_DEVICE = "session_census_device"

_TS = "timestamp with time zone"

# The column contract shared with coord: name -> (data_type, nullable).
_COLUMNS: dict[str, dict[str, tuple[str, str]]] = {
    _SEGMENTS: {
        "id": ("bigint", "NO"),
        "tenant_id": ("uuid", "NO"),
        "device_id": ("uuid", "NO"),
        "claude_code_session_id": ("uuid", "NO"),
        "segment_key": ("bigint", "NO"),
        "through_offset": ("bigint", "NO"),
        "start_unknown": ("boolean", "NO"),
        "emitted_at": (_TS, "NO"),
        "started_at": (_TS, "NO"),
        "ended_at": (_TS, "YES"),
        "received_at": (_TS, "NO"),
        "harness_kind": ("text", "NO"),
        "entrypoint": ("text", "YES"),
        "cli_version": ("text", "YES"),
        "model_served": ("text", "YES"),
        "effort": ("text", "YES"),
        "ultracode": ("boolean", "YES"),
        "permission_mode": ("text", "YES"),
        "tool_digest": ("text", "YES"),
        "boundary": ("text", "NO"),
        "counts": ("jsonb", "NO"),
        "components": ("jsonb", "NO"),
        "terminal_id": ("text", "YES"),
        "reader_build": ("text", "NO"),
        "source_key": ("text", "NO"),
    },
    _VERDICTS: {
        "id": ("bigint", "NO"),
        "tenant_id": ("uuid", "NO"),
        "claude_code_session_id": ("uuid", "NO"),
        "emission_id": ("bigint", "NO"),
        "segment_key": ("bigint", "NO"),
        "evaluated_at": (_TS, "NO"),
        "drift_class": ("text", "NO"),
        "subclasses": ("ARRAY", "NO"),
        "d3_outcome": ("text", "NO"),
        "outcome_override_reason": ("text", "YES"),
        "coverage": ("double precision", "NO"),
        "staleness_seconds": ("integer", "YES"),
        "declared_digest": ("text", "NO"),
        "declared": ("jsonb", "NO"),
        "components": ("jsonb", "NO"),
        "trigger": ("text", "NO"),
    },
    _SAMPLES: {
        "device_id": ("uuid", "NO"),
        "sampled_at": (_TS, "NO"),
        "ingest_tenant_id": ("uuid", "YES"),
        "live_sessions": ("integer", "NO"),
        "observed_sessions": ("integer", "NO"),
        "sdk_cli_sessions": ("integer", "NO"),
        "unresolved_sessions": ("integer", "NO"),
        "reader_advertised": ("boolean", "NO"),
    },
}

# Columns with a DEFAULT; every other column must have none, so a writer that
# forgets a fact fails instead of recording an invented one.
_DEFAULTS: dict[str, dict[str, str]] = {
    _SEGMENTS: {
        "id": "nextval('coord.harness_segments_id_seq'::regclass)",
        "start_unknown": "false",
        "received_at": "now()",
    },
    _VERDICTS: {"id": "nextval('coord.harness_verdicts_id_seq'::regclass)"},
    _SAMPLES: {},
}

# name -> contype. Exact equality, so an added foreign key fails here.
_CONSTRAINTS: dict[str, dict[str, str]] = {
    _SEGMENTS: {
        "harness_segments_pkey": "p",
        "uq_harness_segments_tenant_source_key": "u",
        "ck_harness_segments_segment_key": "c",
        "ck_harness_segments_through_offset": "c",
        "ck_harness_segments_started_before_ended": "c",
        "ck_harness_segments_boundary": "c",
    },
    _VERDICTS: {
        "harness_verdicts_pkey": "p",
        "ck_harness_verdicts_drift_class": "c",
        "ck_harness_verdicts_outcome_override": "c",
        "ck_harness_verdicts_coverage": "c",
        "ck_harness_verdicts_trigger": "c",
    },
    _SAMPLES: {
        "harness_coverage_samples_pkey": "p",
        "ck_harness_coverage_samples_observed": "c",
        "ck_harness_coverage_samples_sdk_cli": "c",
        "ck_harness_coverage_samples_unresolved": "c",
    },
}

_INDEXES = {
    "idx_harness_segments_session_segment": (
        "(tenant_id, claude_code_session_id, segment_key, emitted_at DESC)"
    ),
    "idx_harness_segments_device_emitted": "(tenant_id, device_id, emitted_at)",
    "idx_harness_segments_session_received": (
        "(claude_code_session_id, received_at DESC)"
    ),
    "uq_harness_verdicts_segment_emission": (
        "(tenant_id, emission_id) WHERE (trigger = 'segment'::text)"
    ),
    "idx_harness_verdicts_tenant_evaluated": "(tenant_id, evaluated_at)",
    "idx_harness_verdicts_session_segment": (
        "(tenant_id, claude_code_session_id, segment_key, evaluated_at DESC)"
    ),
}

_CENSUS_COLUMNS: dict[tuple[str, str], tuple[str, str, str | None]] = {
    (_CENSUS, "cli_version"): ("text", "YES", None),
    (_CENSUS, "first_seen_at"): (_TS, "NO", "now()"),
    (_CENSUS_DEVICE, "declared_host"): ("jsonb", "YES", None),
    (_CENSUS_DEVICE, "declared_host_dropped"): ("text", "YES", None),
}

_BOUNDARIES = (
    "start",
    "fallback",
    "model_change",
    "effort_change",
    "ultracode_enter",
    "ultracode_exit",
    "resume_binary",
    "permission_change",
    "settings_change",
    "tool_delta",
    "overflow",
    "end",
)
# coord twin_verdict.rs, CanonicalDriftClass::as_str.
_DRIFT_CLASSES = (
    "none",
    "benign_add",
    "pending",
    "in_place",
    "active_negation",
    "divergent",
    "unknown",
)

_OLD_DEVICE = uuid.UUID("3b1f6c2e-8d4a-4e7b-b9c0-5a2d7e9f1c63")
_T0 = datetime(2026, 12, 24, 9, 0, tzinfo=UTC)
_T1 = datetime(2026, 12, 24, 10, 0, tzinfo=UTC)

_needs_postgres = pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason=(
        "Postgres not reachable at the conftest URL. CI provisions a "
        "postgres service; locally, point QONTINUI_TEST_PG_DSN at a "
        "throwaway Postgres before running this test."
    ),
)


def _insert(engine: Engine, table: str, row: dict[str, object]) -> None:
    """Insert one row, casting the JSON columns."""
    json_columns = {"counts", "components", "declared", "declared_host"}
    values = ", ".join(
        f"CAST(:{c} AS jsonb)" if c in json_columns else f":{c}" for c in row
    )
    with engine.begin() as conn:
        conn.execute(
            text(f"INSERT INTO coord.{table} ({', '.join(row)}) VALUES ({values})"),
            row,
        )


def _segment(**overrides: object) -> dict[str, object]:
    """A well-formed emission of an open segment."""
    row: dict[str, object] = {
        "tenant_id": uuid.uuid4(),
        "device_id": uuid.uuid4(),
        "claude_code_session_id": uuid.uuid4(),
        "segment_key": 4096,
        "through_offset": 8192,
        "emitted_at": _T1,
        "started_at": _T0,
        "harness_kind": "claude_code",
        "boundary": "start",
        "counts": "{}",
        "components": "{}",
        "reader_build": "abc123",
        "source_key": uuid.uuid4().hex,
    }
    row.update(overrides)
    return row


def _verdict(**overrides: object) -> dict[str, object]:
    """A well-formed verdict stored with its segment."""
    row: dict[str, object] = {
        "tenant_id": uuid.uuid4(),
        "claude_code_session_id": uuid.uuid4(),
        "emission_id": 1,
        "segment_key": 4096,
        "evaluated_at": _T1,
        "drift_class": "in_place",
        "subclasses": ["harness:effort_dropped"],
        "d3_outcome": "Failure",
        "coverage": 0.5,
        "declared_digest": "d1",
        "declared": "{}",
        "components": "{}",
        "trigger": "segment",
    }
    row.update(overrides)
    return row


def _sample(**overrides: object) -> dict[str, object]:
    row: dict[str, object] = {
        "device_id": uuid.uuid4(),
        "sampled_at": _T1,
        "live_sessions": 3,
        "observed_sessions": 2,
        "sdk_cli_sessions": 1,
        "unresolved_sessions": 0,
        "reader_advertised": True,
    }
    row.update(overrides)
    return row


def _census_device(**overrides: object) -> dict[str, object]:
    row: dict[str, object] = {
        "device_id": uuid.uuid4(),
        "observed_at": _T0,
        "row_count": 1,
        "account_homes": 1,
    }
    row.update(overrides)
    return row


def _census_session(device: uuid.UUID, **overrides: object) -> dict[str, object]:
    """A subset of the columns coord's ingest names today, none of them new."""
    row: dict[str, object] = {
        "device_id": device,
        "session_id": str(uuid.uuid4()),
        "pid": 100,
        "pid_alive": True,
    }
    row.update(overrides)
    return row


def _host_of_text_bytes(size: int) -> str:
    """A JSON object whose jsonb text rendering is exactly ``size`` bytes."""
    empty = json.dumps({"k": ""})  # `{"k": ""}`, spaced as jsonb renders it
    return json.dumps({"k": "x" * (size - len(empty))})


@pytest.fixture(scope="module")
def migrated() -> Iterator[Engine]:
    """A database at this revision, with a census row that predates it."""
    with ephemeral_database(admin_database_url(), "harness01_test") as (engine, url):
        root = backend_root()
        run_alembic(root, url, "upgrade", _PARENT_REVISION_ID)
        for table in _COLUMNS:
            assert not table_exists(engine, "coord", table), (
                f"{table} must be created by this revision, not an earlier one"
            )
        for table, column in _CENSUS_COLUMNS:
            assert column_info(engine, table, column) is None
        _insert(engine, _CENSUS_DEVICE, _census_device(device_id=_OLD_DEVICE))
        _insert(engine, _CENSUS, _census_session(_OLD_DEVICE))
        before = _census_filenodes(engine)

        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert _census_filenodes(engine) == before, (
            "the upgrade REWROTE a census table: every census post waits on it"
        )
        yield engine


def _census_filenodes(engine: Engine) -> list[object]:
    return [
        scalar(engine, "SELECT pg_relation_filenode(CAST(:t AS regclass))", t=t)
        for t in (f"coord.{_CENSUS}", f"coord.{_CENSUS_DEVICE}")
    ]


# ---------------------------------------------------------------------------
# Source-level guards — no database needed, so they never skip.
# ---------------------------------------------------------------------------


def test_upgrade_is_shaped_for_the_migration_classifier() -> None:
    """Static: the call shapes qontinui-coord's migration_classifier admits."""
    calls = upgrade_execute_calls(_REVISION_PATH)
    assert all(call.sql is not None for call in calls), (
        "an op.execute in upgrade() does not take ONE inline static literal — "
        "coord's classifier holds that as dynamic SQL"
    )
    statements = [(" ".join((c.sql or "").split()), c) for c in calls]
    assert statements[0][0] == "SET LOCAL lock_timeout = '5s'"
    tables = [s for s, _ in statements if s.startswith("CREATE TABLE")]
    assert [s.split(" (")[0] for s in tables] == [
        f"CREATE TABLE IF NOT EXISTS coord.{t}" for t in _COLUMNS
    ]
    indexes = [(s, c) for s, c in statements if "INDEX" in s.split("(")[0]]
    assert len(indexes) == len(_INDEXES)
    for statement, call in indexes:
        assert " INDEX CONCURRENTLY IF NOT EXISTS " in statement
        assert call.in_autocommit_block, statement
    alters = [s for s, _ in statements if s.startswith("ALTER TABLE")]
    # The ingest locks the device row first; the same order cannot deadlock.
    assert [s.split()[2] for s in alters] == [
        f"coord.{_CENSUS_DEVICE}",
        f"coord.{_CENSUS}",
        f"coord.{_CENSUS}",
    ]
    # The classifier refuses a function-call default; keep the refusal to one
    # statement that holds nothing else.
    assert [s for s in alters if "DEFAULT" in s] == [
        f"ALTER TABLE coord.{_CENSUS} ADD COLUMN IF NOT EXISTS "
        "first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()"
    ]


def test_no_destructive_words_outside_downgrade() -> None:
    source = _REVISION_PATH.read_text(encoding="utf-8")
    assert destructive_words_outside_downgrade(source) == []


# ---------------------------------------------------------------------------
# Live-schema walks. These skip without a reachable Postgres.
# ---------------------------------------------------------------------------


@_needs_postgres
@pytest.mark.parametrize("table", list(_COLUMNS))
def test_table_has_its_columns_defaults_and_constraints(
    migrated: Engine, table: str
) -> None:
    with migrated.connect() as conn:
        columns = conn.execute(
            text(
                """
                SELECT column_name, data_type, is_nullable, column_default
                  FROM information_schema.columns
                 WHERE table_schema = 'coord' AND table_name = :table
                """
            ),
            {"table": table},
        ).all()
        constraints = conn.execute(
            text(
                """
                SELECT conname, contype::text AS contype
                  FROM pg_constraint
                 WHERE conrelid = CAST(:table AS regclass)
                   AND contype <> 'n'
                """
            ),
            {"table": f"coord.{table}"},
        ).all()
    assert {name: (dtype, null) for name, dtype, null, _ in columns} == _COLUMNS[table]
    assert {n: d for n, _, _, d in columns if d is not None} == _DEFAULTS[table]
    assert {c.conname: c.contype for c in constraints} == _CONSTRAINTS[table]


@_needs_postgres
@pytest.mark.parametrize("name", sorted(_INDEXES))
def test_index_has_its_shape_and_is_valid(migrated: Engine, name: str) -> None:
    with migrated.connect() as conn:
        definition, valid, unique = conn.execute(
            text(
                """
                SELECT pg_get_indexdef(indexrelid), indisvalid, indisunique
                  FROM pg_index
                 WHERE indexrelid = CAST(:name AS regclass)
                """
            ),
            {"name": f"coord.{name}"},
        ).one()
    assert definition.endswith(_INDEXES[name]), definition
    assert valid is True, "the CONCURRENTLY build left an INVALID index"
    assert unique is name.startswith("uq_")


@_needs_postgres
@pytest.mark.parametrize(("table", "column"), list(_CENSUS_COLUMNS))
def test_census_column_has_its_type_and_default(
    migrated: Engine, table: str, column: str
) -> None:
    assert column_info(migrated, table, column) == _CENSUS_COLUMNS[(table, column)]


@_needs_postgres
@pytest.mark.parametrize(
    ("table", "row"),
    [
        *(
            pytest.param(_SEGMENTS, _segment(boundary=b), id=f"boundary-{b}")
            for b in _BOUNDARIES
        ),
        pytest.param(
            _SEGMENTS, _segment(segment_key=0, through_offset=0), id="offset-zero"
        ),
        pytest.param(_SEGMENTS, _segment(ended_at=_T0), id="ends-as-it-starts"),
        *(
            pytest.param(_VERDICTS, _verdict(drift_class=c), id=f"class-{c}")
            for c in _DRIFT_CLASSES
        ),
        pytest.param(
            _VERDICTS,
            _verdict(
                d3_outcome="Contradiction", outcome_override_reason="harness_safety"
            ),
            id="safety-override",
        ),
        pytest.param(_VERDICTS, _verdict(coverage=0), id="coverage-zero"),
        pytest.param(_VERDICTS, _verdict(coverage=1), id="coverage-one"),
        pytest.param(
            _SAMPLES,
            _sample(live_sessions=0, observed_sessions=0, sdk_cli_sessions=0),
            id="idle-device",
        ),
        pytest.param(
            _SAMPLES,
            _sample(live_sessions=1, observed_sessions=1, unresolved_sessions=9),
            id="unresolved-is-beside-live",
        ),
        pytest.param(
            _CENSUS_DEVICE,
            _census_device(declared_host=_host_of_text_bytes(16384)),
            id="declared-host-at-the-bound",
        ),
        pytest.param(
            _CENSUS_DEVICE,
            _census_device(declared_host_dropped="oversize"),
            id="declared-host-dropped",
        ),
    ],
)
def test_a_row_the_writers_need_is_accepted(
    migrated: Engine, table: str, row: dict[str, object]
) -> None:
    _insert(migrated, table, row)


@_needs_postgres
@pytest.mark.parametrize(
    ("table", "row", "constraint"),
    [
        (_SEGMENTS, _segment(segment_key=-1), "ck_harness_segments_segment_key"),
        (
            _SEGMENTS,
            _segment(segment_key=10, through_offset=9),
            "ck_harness_segments_through_offset",
        ),
        (
            _SEGMENTS,
            _segment(started_at=_T1, ended_at=_T0),
            "ck_harness_segments_started_before_ended",
        ),
        (_SEGMENTS, _segment(boundary="other"), "ck_harness_segments_boundary"),
        (
            _VERDICTS,
            _verdict(drift_class="drifted"),
            "ck_harness_verdicts_drift_class",
        ),
        # The override needs BOTH halves.
        (
            _VERDICTS,
            _verdict(outcome_override_reason="harness_safety"),
            "ck_harness_verdicts_outcome_override",
        ),
        (
            _VERDICTS,
            _verdict(
                drift_class="divergent",
                d3_outcome="Contradiction",
                outcome_override_reason="harness_safety",
            ),
            "ck_harness_verdicts_outcome_override",
        ),
        (_VERDICTS, _verdict(coverage=-0.01), "ck_harness_verdicts_coverage"),
        (_VERDICTS, _verdict(coverage=1.01), "ck_harness_verdicts_coverage"),
        (_VERDICTS, _verdict(coverage=float("nan")), "ck_harness_verdicts_coverage"),
        (_VERDICTS, _verdict(trigger="manual"), "ck_harness_verdicts_trigger"),
        (
            _SAMPLES,
            _sample(live_sessions=1, observed_sessions=2),
            "ck_harness_coverage_samples_observed",
        ),
        (
            _SAMPLES,
            _sample(observed_sessions=-1),
            "ck_harness_coverage_samples_observed",
        ),
        (
            _SAMPLES,
            _sample(sdk_cli_sessions=-1),
            "ck_harness_coverage_samples_sdk_cli",
        ),
        (
            _SAMPLES,
            _sample(unresolved_sessions=-1),
            "ck_harness_coverage_samples_unresolved",
        ),
        (
            _CENSUS_DEVICE,
            _census_device(declared_host=_host_of_text_bytes(16385)),
            "ck_session_census_device_declared_host_size",
        ),
        (
            _CENSUS_DEVICE,
            _census_device(declared_host_dropped="other"),
            "ck_session_census_device_declared_host_dropped",
        ),
        (
            _CENSUS,
            _census_session(_OLD_DEVICE, cli_version="9" * 65),
            "ck_session_census_cli_version_length",
        ),
    ],
)
def test_a_violating_row_is_refused_by_its_constraint(
    migrated: Engine, table: str, row: dict[str, object], constraint: str
) -> None:
    with pytest.raises(IntegrityError) as refused:
        _insert(migrated, table, row)
    assert f'"{constraint}"' in str(refused.value.orig)


@_needs_postgres
def test_source_key_is_unique_per_tenant(migrated: Engine) -> None:
    row = _segment()
    _insert(migrated, _SEGMENTS, row)
    with pytest.raises(IntegrityError) as refused:
        _insert(migrated, _SEGMENTS, row)
    assert '"uq_harness_segments_tenant_source_key"' in str(refused.value.orig)
    _insert(migrated, _SEGMENTS, {**row, "tenant_id": uuid.uuid4()})


@_needs_postgres
def test_one_segment_verdict_per_emission_and_any_number_of_later_ones(
    migrated: Engine,
) -> None:
    row = _verdict()
    _insert(migrated, _VERDICTS, row)
    with pytest.raises(IntegrityError) as refused:
        _insert(migrated, _VERDICTS, row)
    assert '"uq_harness_verdicts_segment_emission"' in str(refused.value.orig)
    for trigger in ("declared_late", "declared_late", "recheck", "recheck"):
        _insert(migrated, _VERDICTS, {**row, "trigger": trigger})
    _insert(migrated, _VERDICTS, {**row, "tenant_id": uuid.uuid4()})


@_needs_postgres
def test_a_device_has_one_sample_per_instant(migrated: Engine) -> None:
    row = _sample()
    _insert(migrated, _SAMPLES, row)
    with pytest.raises(IntegrityError) as refused:
        _insert(migrated, _SAMPLES, row)
    assert '"harness_coverage_samples_pkey"' in str(refused.value.orig)


@_needs_postgres
def test_first_seen_at_defaults_to_the_insert_not_the_migration(
    migrated: Engine,
) -> None:
    """The default is live: a value frozen at migration time would be equal."""
    session = _census_session(_OLD_DEVICE, cli_version="9" * 64)
    _insert(migrated, _CENSUS, session)
    sql = "SELECT first_seen_at FROM coord.session_census WHERE session_id = :s"
    old = scalar(
        migrated,
        "SELECT min(first_seen_at) FROM coord.session_census WHERE device_id = :d",
        d=_OLD_DEVICE,
    )
    new = scalar(migrated, sql, s=session["session_id"])
    assert isinstance(old, datetime) and isinstance(new, datetime)
    assert old < new


@_needs_postgres
def test_down_leaves_no_residue_and_a_second_upgrade_succeeds() -> None:
    root = backend_root()
    with ephemeral_database(admin_database_url(), "harness01_down") as (engine, url):
        run_alembic(root, url, "upgrade", _REVISION_ID)
        device = _census_device()
        _insert(engine, _CENSUS_DEVICE, device)
        _insert(
            engine,
            _CENSUS,
            _census_session(uuid.UUID(str(device["device_id"])), cli_version="2.1.0"),
        )

        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        assert not any(table_exists(engine, "coord", t) for t in _COLUMNS)
        assert not any(index_exists(engine, i) for i in _INDEXES)
        assert all(column_info(engine, t, c) is None for t, c in _CENSUS_COLUMNS)
        assert scalar(engine, "SELECT count(*) FROM coord.session_census") == 1, (
            "downgrade destroyed a pre-existing census row"
        )

        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert all(table_exists(engine, "coord", t) for t in _COLUMNS)
        assert all(index_exists(engine, i) for i in _INDEXES)
        assert all(column_info(engine, t, c) for t, c in _CENSUS_COLUMNS)
