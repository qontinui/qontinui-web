"""Behaviour test for ``dependency_exposures_01_exposures_readings_reports``.

Phase 2 of plan
``2026-12-26-the-twin-cannot-say-how-long-a-known-vulnerable-version-stays-in-what-we-ship``.

Without a database (always runs): chain wiring and docstring header; every
statement is static ``coord.`` SQL in one transaction.

Against a real Postgres (skipped when none is reachable; a skip proves nothing):
the columns are the keys that the instrument writes; each CHECK refuses one row,
and no CHECK goes without a case; each key refuses a repeated row and lets the
same row in for a second tenant; an unknown reading keeps its counts NULL;
downgrade removes the tables and a re-upgrade restores them.
"""

from __future__ import annotations

import ast
import re
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    admin_database_url,
    admin_url_or_skip,
    backend_root,
    can_connect,
    declared_parent_revision_id,
    ephemeral_database,
    load_revision_module,
    run_alembic,
    table_exists,
    upgrade_execute_calls,
)

_REVISION_ID = "dependency_exposures_01_exposures_readings_reports"
_PARENT_REVISION_ID = "coord_hooks_04_drop_attempt_audits"
_REVISION_FILENAME = f"{_REVISION_ID}.py"

_EXPOSURES = "dependency_exposures"
_READINGS = "dependency_readings"
_REPORTS = "dependency_reports"
_TABLES = (_EXPOSURES, _READINGS, _REPORTS)

_TENANT = "11111111-1111-1111-1111-111111111111"
_OTHER_TENANT = "22222222-2222-2222-2222-222222222222"
_MOMENT = "2026-12-29T20:00:00Z"

# One valid row per table. The keys beside ``tenant_id`` are, for the first two,
# exactly those that ``daily.py`` (qontinui-research, 3a74591d) writes in
# ``_row`` and in the ``reading`` of ``_body``; for the third, D3 of the record
# plan. ``test_columns_are_the_keys_of_the_bodies`` holds the tables to them.
_ROWS: dict[str, dict[str, Any]] = {
    _EXPOSURES: {
        "tenant_id": _TENANT,
        "repo": "qontinui-factory/hub",
        "ecosystem": "npm",
        "surface": "default_branch",
        "source": "github",
        "advisory_id": "GHSA-aaaa-bbbb-cccc",
        "package": "left-pad",
        "entered_at": "2026-10-01T00:00:00Z",
        "lock_files": ["package-lock.json"],
        "versions": ["1.0.0", "2.0.0"],
        "origin": "advisory",
        "public_at": "2026-11-01T00:00:00Z",
        "listed_at": "2026-11-02T00:00:00Z",
        "reported_at": None,
        "fix_at": None,
        "compatible_fix_at": None,
        "fix_versions": ["1.0.1", None],
        "compatible_fix_versions": [None, None],
        "counted_from": "2026-11-01T00:00:00Z",
        "due_from": "2026-11-02T00:00:00Z",
        "ended_at": None,
        "entered_sha": "a" * 40,
        "ended_sha": None,
        "ended_by": None,
        "cleaned_at": None,
        "cleaned_sha": None,
        "severity": None,
        "development_only": None,
        "same_as": ["GHSA-aaaa-bbbb-cccc"],
        "accepted_until": None,
        "accepted_without_end": False,
        "accepted_in": None,
        "accepted_reason": None,
        "days_unlisted": 1.0,
        "days_unread": 57.833333333333336,
        "days_unfixable": 0.0,
        "days_untaken": 0.0,
        "days_unreleased": 0.0,
        "step_now": "unread",
    },
    _READINGS: {
        "tenant_id": _TENANT,
        "reader": "exposure_reading",
        "reader_name": "daily.py",
        "repo": "qontinui-factory/hub",
        "ecosystem": "npm",
        "surface": "default_branch",
        "source": "github",
        "read_at": _MOMENT,
        "state": "unknown",
        "reason": "the clone is shallow",
        "head_sha": None,
        "database_state": "osv sha256:00",
        "database_fetched_at": _MOMENT,
        "method": "3a74591d",
        "lock_files": [],
        "lock_entries": None,
        "unreadable_lock_files": None,
        "findings": None,
        "open_rows": None,
        "days_unlisted": None,
        "days_unread": None,
        "days_unfixable": None,
        "days_untaken": None,
        "days_unreleased": None,
        "acts": ["reports"],
        "fails_on": [],
        "development_packages": True,
    },
    _REPORTS: {
        "tenant_id": _TENANT,
        "repo": "qontinui-factory/hub",
        "ecosystem": "npm",
        "surface": "default_branch",
        "source": "github",
        "advisory_id": "GHSA-aaaa-bbbb-cccc",
        "package": "left-pad",
        "event": "told",
        "at": "2026-12-29T23:30:00Z",
        "reader": "census",
        "through": "work_unit",
        "ref": "129dc3f4-bba3-4197-bf2b-d5ae5fba827f",
        "session_id": None,
        "reason": None,
        "until": None,
        "severity": None,
    },
}

_ENDED = {
    "ended_at": _MOMENT,
    "ended_sha": "b" * 40,
    "ended_by": "updated",
    "step_now": None,
}
_PUT_OFF = {
    "event": "put_off",
    "through": "dossier",
    "ref": "dossier:left-pad",
    "reason": "no release yet",
    "until": "2027-03-29",
}

# (table, the CHECK without its ``ck_<table>_`` prefix, what makes the row wrong)
_REFUSED: list[tuple[str, str, dict[str, Any]]] = [
    (_EXPOSURES, "ecosystem", {"ecosystem": "crates.io"}),
    (_EXPOSURES, "surface", {"surface": "branch"}),
    (_EXPOSURES, "source", {"source": "osv"}),
    (_EXPOSURES, "origin", {"origin": "listed change"}),
    (_EXPOSURES, "severity", {"severity": "moderate"}),
    (_EXPOSURES, "ended_by", {**_ENDED, "ended_by": "lock removed"}),
    (_EXPOSURES, "step_now", {"step_now": "late"}),
    (_EXPOSURES, "open_or_ended", {"ended_at": _MOMENT}),
    (_EXPOSURES, "open_or_ended", {"step_now": None}),
    (_EXPOSURES, "open_or_ended", {**_ENDED, "ended_sha": None}),
    (_EXPOSURES, "fix_per_version", {"fix_versions": ["1.0.1"]}),
    (_EXPOSURES, "fix_per_version", {"compatible_fix_versions": []}),
    (_READINGS, "reader", {"reader": "trivy"}),
    (_READINGS, "ecosystem", {"ecosystem": "crates.io"}),
    (_READINGS, "surface", {"surface": "branch"}),
    (_READINGS, "source", {"source": "osv"}),
    (_READINGS, "state", {"state": "clean"}),
    (_READINGS, "reason", {"reason": None}),
    (_READINGS, "reason", {"state": "silent", "reason": None}),
    (_READINGS, "acts", {"acts": ["reports", "blocks"]}),
    (_READINGS, "fails_on", {"fails_on": ["moderate"]}),
    (_REPORTS, "ecosystem", {"ecosystem": "crates.io"}),
    (_REPORTS, "surface", {"surface": "branch"}),
    (_REPORTS, "source", {"source": "osv"}),
    (_REPORTS, "event", {"event": "seen"}),
    (_REPORTS, "reader", {"reader": "trivy"}),
    (_REPORTS, "through", {"through": "trial"}),
    (_REPORTS, "through", {"event": "held_back"}),
    (_REPORTS, "through", {**_PUT_OFF, "through": "message"}),
    (_REPORTS, "put_off", {**_PUT_OFF, "until": None}),
    (_REPORTS, "put_off", {"reason": "told rows have none"}),
    (_REPORTS, "until", {**_PUT_OFF, "until": "2027-03-30"}),
    (_REPORTS, "severity", {"severity": "moderate"}),
]

_ACCEPTED: list[tuple[str, dict[str, Any]]] = [
    (_EXPOSURES, {}),
    (_EXPOSURES, {**_ENDED, "severity": "medium", "accepted_until": "2027-01-26"}),
    (_READINGS, {}),
    (_READINGS, {"state": "not_applicable", "reason": None}),
    (_READINGS, {"reader": "ci_scan", "fails_on": ["critical", "high"]}),
    (_REPORTS, {}),
    (_REPORTS, {"event": "held_back", "through": "trial", "ref": "P-AE-2"}),
    (_REPORTS, _PUT_OFF),
    (_REPORTS, {**_PUT_OFF, "through": "work_unit"}),
]

# Every value of every vocabulary goes in, so that none is misspelled or missing.
_PLACE = {
    "ecosystem": ("rust", "npm", "pypi"),
    "surface": ("default_branch", "published_release"),
    "source": ("github", "rustsec"),
}
_SEVERITIES = ("critical", "high", "medium", "low")
_READERS = ("exposure_reading", "census", "github_alerts", "ci_scan")
_STEPS = ("unlisted", "unread", "unfixable", "untaken", "unreleased")
_VOCABULARIES: dict[str, dict[str, tuple[str, ...]]] = {
    _EXPOSURES: {
        **_PLACE,
        "severity": _SEVERITIES,
        "origin": ("advisory", "listed_change", "unlisted_change"),
        "step_now": _STEPS,
    },
    _READINGS: {
        **_PLACE,
        "reader": _READERS,
        "state": ("read", "not_applicable", "unknown", "silent"),
    },
    _REPORTS: {
        **_PLACE,
        "severity": _SEVERITIES,
        "reader": _READERS,
        "through": ("work_unit", "finding", "pull_request", "message"),
    },
}
_ACCEPTED += [
    (table, {column: value})
    for table, vocabularies in _VOCABULARIES.items()
    for column, values in vocabularies.items()
    for value in values
]
_ACCEPTED += [
    (_EXPOSURES, {**_ENDED, "ended_by": "dropped"}),
    (_EXPOSURES, {**_ENDED, "ended_by": "lock_removed"}),
    (_READINGS, {"acts": ["reports", "fails_pull_request", "holds_train"]}),
    (_READINGS, {"fails_on": list(_SEVERITIES)}),
]

# Any column that is not named here is text.
_TYPES = {
    "uuid": {"tenant_id", "session_id"},
    "date": {"accepted_until", "until"},
    "boolean": {"development_only", "accepted_without_end", "development_packages"},
    "integer": {"lock_entries", "unreadable_lock_files", "findings", "open_rows"},
    "double precision": {f"days_{step}" for step in _STEPS},
    "ARRAY": {
        "lock_files",
        "versions",
        "fix_versions",
        "compatible_fix_versions",
        "same_as",
        "acts",
        "fails_on",
    },
    "timestamp with time zone": {
        "entered_at",
        "public_at",
        "listed_at",
        "reported_at",
        "fix_at",
        "compatible_fix_at",
        "counted_from",
        "due_from",
        "ended_at",
        "cleaned_at",
        "read_at",
        "database_fetched_at",
        "at",
    },
}
# What a writer may not know. Beside these, every column is NOT NULL.
_NULLABLE = {
    _EXPOSURES: {
        "listed_at",
        "reported_at",
        "fix_at",
        "compatible_fix_at",
        "due_from",
        "ended_at",
        "ended_sha",
        "ended_by",
        "cleaned_at",
        "cleaned_sha",
        "severity",
        "development_only",
        "accepted_until",
        "accepted_in",
        "accepted_reason",
        "step_now",
    },
    _READINGS: {
        "reason",
        "head_sha",
        "database_state",
        "database_fetched_at",
        "method",
        "development_packages",
        *_TYPES["integer"],
        *_TYPES["double precision"],
    },
    _REPORTS: {"session_id", "reason", "until", "severity"},
}

_KEYS = {
    _EXPOSURES: (
        "dependency_exposures_pkey",
        "(tenant_id, repo, ecosystem, surface, source, advisory_id, package, "
        "entered_at)",
    ),
    _READINGS: (
        "dependency_readings_pkey",
        "(tenant_id, reader, reader_name, repo, ecosystem, surface, source, read_at)",
    ),
    _REPORTS: (
        "dependency_reports_pkey",
        "(tenant_id, repo, ecosystem, surface, source, advisory_id, package, event, "
        "at, reader, through, ref)",
    ),
}
_PER_DAY = (
    "uq_dependency_reports_per_day",
    "(tenant_id, repo, ecosystem, surface, source, advisory_id, package, event, "
    "(((at AT TIME ZONE 'UTC'::text))::date), reader, through, ref)",
)

_needs_pg = pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason=(
        "Postgres not reachable at the conftest URL. CI provisions a postgres "
        "service; locally, bring one up or set QONTINUI_TEST_PG_DSN."
    ),
)


def _revision_path() -> Path:
    return backend_root() / "alembic" / "versions" / _REVISION_FILENAME


# ---------------------------------------------------------------------------
# no database
# ---------------------------------------------------------------------------


def test_revision_ids_are_wired_and_the_docstring_agrees() -> None:
    source = _revision_path().read_text(encoding="utf-8")
    module = load_revision_module(_revision_path(), f"_test_{_REVISION_ID}")
    assert module.revision == _REVISION_ID
    assert module.down_revision == _PARENT_REVISION_ID, (
        "a re-point moves down_revision, the docstring's `Revises:` line AND "
        "_PARENT_REVISION_ID in this test together"
    )
    assert (
        declared_parent_revision_id(source, _REVISION_FILENAME) == _PARENT_REVISION_ID
    )
    assert re.search(rf"^Revision ID: {re.escape(_REVISION_ID)}$", source, re.M)
    assert re.search(rf"^Revises: {re.escape(_PARENT_REVISION_ID)}$", source, re.M)


def test_every_statement_is_static_coord_sql_in_one_transaction() -> None:
    calls = upgrade_execute_calls(_revision_path())
    assert len(calls) == 9, "three tables, three comments, three indexes"
    for call in calls:
        assert call.sql is not None, "every op.execute takes ONE static literal"
        assert re.search(r"\bcoord\.dependency_", call.sql), call.sql
        assert not re.search(r"\b(DROP|CONCURRENTLY|REFERENCES)\b", call.sql, re.I)
        assert call.in_autocommit_block is False
    dropped = [
        call.sql
        for call in upgrade_execute_calls(_revision_path(), function="downgrade")
    ]
    assert dropped == [
        f"DROP TABLE IF EXISTS coord.{table}" for table in reversed(_TABLES)
    ]
    tree = ast.parse(_revision_path().read_text(encoding="utf-8"))
    attrs = {n.attr for n in ast.walk(tree) if isinstance(n, ast.Attribute)}
    assert "get_bind" not in attrs, "coord's migration classifier rejects bind reads"


# ---------------------------------------------------------------------------
# real Postgres
# ---------------------------------------------------------------------------


@pytest.fixture(scope="module")
def upgraded() -> Iterator[Engine]:
    """One ephemeral database at the revision. Every test rolls its rows back."""
    with ephemeral_database(admin_url_or_skip(), "depexp01") as (engine, url):
        run_alembic(backend_root(), url, "upgrade", _REVISION_ID)
        yield engine


def _insert(engine: Engine, table: str, *changes: dict[str, Any]) -> None:
    """Insert the valid row once per entry of ``changes``, then roll back."""
    with engine.connect() as conn:
        for change in changes:
            row = {**_ROWS[table], **change}
            columns, binds = ", ".join(row), ", ".join(f":{name}" for name in row)
            conn.execute(
                text(f"INSERT INTO coord.{table} ({columns}) VALUES ({binds})"), row
            )
        conn.rollback()


def _refusal(engine: Engine, table: str, *changes: dict[str, Any]) -> str:
    with pytest.raises(IntegrityError) as excinfo:
        _insert(engine, table, *changes)
    return str(excinfo.value.orig.diag.constraint_name)  # type: ignore[union-attr]


@_needs_pg
@pytest.mark.parametrize("table", _TABLES)
def test_columns_are_the_keys_of_the_bodies(upgraded: Engine, table: str) -> None:
    types = {name: kind for kind, names in _TYPES.items() for name in names}
    with upgraded.connect() as conn:
        columns = conn.execute(
            text(
                "SELECT column_name, data_type, is_nullable = 'YES' FROM "
                "information_schema.columns WHERE table_schema = 'coord' AND "
                "table_name = :t ORDER BY ordinal_position"
            ),
            {"t": table},
        ).all()
    assert [tuple(column) for column in columns] == [
        (name, types.get(name, "text"), name in _NULLABLE[table])
        for name in _ROWS[table]
    ]


@_needs_pg
def test_indexes_and_comments(upgraded: Engine) -> None:
    with upgraded.connect() as conn:
        indexes = dict(
            conn.execute(
                text(
                    "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = "
                    "'coord' AND tablename = ANY(:tables)"
                ),
                {"tables": list(_TABLES)},
            )
            .tuples()
            .all()
        )
        comments = {
            table: conn.execute(
                text("SELECT obj_description(to_regclass(:t), 'pg_class')"),
                {"t": f"coord.{table}"},
            ).scalar_one()
            for table in _TABLES
        }
    found = {name: ddl.split(" USING btree ")[1] for name, ddl in indexes.items()}
    assert found == {
        **dict([*_KEYS.values(), _PER_DAY]),
        "ix_dependency_exposures_tenant_due_open": (
            "(tenant_id, due_from) WHERE (ended_at IS NULL)"
        ),
        "ix_dependency_readings_place_read_at": (
            "(tenant_id, repo, ecosystem, surface, source, read_at DESC)"
        ),
    }
    assert all("UNIQUE" in indexes[name] for name, _ in [*_KEYS.values(), _PER_DAY])
    assert "can be built again" in comments[_EXPOSURES]
    assert "CANNOT be built again" in comments[_READINGS]
    assert "CANNOT be built again" in comments[_REPORTS]
    assert all("Joins no retention" in comment for comment in comments.values())


@_needs_pg
def test_every_table_has_a_primary_key_as_its_replica_identity(
    upgraded: Engine,
) -> None:
    """``d`` (the default) identifies a row by the primary key, and by nothing
    when there is none: a publication then refuses UPDATE and DELETE."""
    with upgraded.connect() as conn:
        found = {
            table: conn.execute(
                text(
                    "SELECT c.relreplident::text, k.conname FROM pg_class c LEFT "
                    "JOIN pg_constraint k ON k.conrelid = c.oid AND k.contype = 'p' "
                    "WHERE c.oid = to_regclass(:t)"
                ),
                {"t": f"coord.{table}"},
            )
            .tuples()
            .one()
            for table in _TABLES
        }
    assert found == {table: ("d", f"{table}_pkey") for table in _TABLES}


@_needs_pg
def test_every_check_has_a_refused_row(upgraded: Engine) -> None:
    with upgraded.connect() as conn:
        checks = set(
            conn.execute(
                text(
                    "SELECT conname FROM pg_constraint WHERE contype = 'c' AND "
                    "conrelid = ANY(ARRAY[to_regclass(:a), to_regclass(:b), "
                    "to_regclass(:c)])"
                ),
                dict(zip("abc", (f"coord.{t}" for t in _TABLES), strict=True)),
            ).scalars()
        )
    assert checks == {f"ck_{table}_{name}" for table, name, _ in _REFUSED}


@_needs_pg
@pytest.mark.parametrize(("table", "check", "change"), _REFUSED)
def test_each_check_refuses_a_row(
    upgraded: Engine, table: str, check: str, change: dict[str, Any]
) -> None:
    assert _refusal(upgraded, table, change) == f"ck_{table}_{check}"


@_needs_pg
@pytest.mark.parametrize(("table", "change"), _ACCEPTED)
def test_valid_rows_go_in(upgraded: Engine, table: str, change: dict[str, Any]) -> None:
    _insert(upgraded, table, change)


@_needs_pg
@pytest.mark.parametrize("table", _TABLES)
def test_the_key_refuses_a_repeat_and_admits_a_second_tenant(
    upgraded: Engine, table: str
) -> None:
    _insert(upgraded, table, {}, {"tenant_id": _OTHER_TENANT})
    assert _refusal(upgraded, table, {}, {}) == _KEYS[table][0]


@_needs_pg
def test_a_report_is_kept_once_per_utc_day(upgraded: Engine) -> None:
    """The row's ``at`` is 23:30 UTC, so a day in any other zone would differ."""
    _insert(upgraded, _REPORTS, {}, {"at": "2026-12-30T00:00:00Z"})
    same_day = {
        "at": "2026-12-29T00:00:00Z",
        "session_id": str(uuid.uuid4()),
        "severity": "high",
    }
    assert _refusal(upgraded, _REPORTS, {}, same_day) == _PER_DAY[0]


@_needs_pg
def test_downgrade_removes_the_tables_and_re_upgrade_restores_them() -> None:
    root = backend_root()
    with ephemeral_database(admin_database_url(), "depexp01d") as (engine, url):
        for target, verb, there in (
            (_REVISION_ID, "upgrade", True),
            (_PARENT_REVISION_ID, "downgrade", False),
            (_REVISION_ID, "upgrade", True),
        ):
            run_alembic(root, url, verb, target)
            assert [table_exists(engine, "coord", t) for t in _TABLES] == [there] * 3
