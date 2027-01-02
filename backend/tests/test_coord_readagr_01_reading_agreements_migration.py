"""Behaviour test for the ``coord_readagr_01_reading_agreements`` revision.

Pins what coord's reading-agreement tools and ``GET /coord/agreed-counts`` rely
on (plan
``2027-01-02-one-outside-operator-runs-the-published-product-for-four-weeks``
Phase 4): the classifier shape (static), that each CHECK and foreign key refuses
a violating row by name, and that the downgrade reverses it.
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
    declared_parent_revision_id,
    ephemeral_database,
    index_exists,
    run_alembic,
    table_exists,
    upgrade_execute_calls,
)

_REVISION_ID = "coord_readagr_01_reading_agreements"
_REVISION_PATH = backend_root() / "alembic" / "versions" / f"{_REVISION_ID}.py"
_TABLE = "reading_agreements"
_INDEX = "idx_reading_agreements_tenant_reader"
_ALL_COUNTS = [
    "landed_pull_requests",
    "trust_calibration",
    "operator_inputs_per_shipped_unit",
    "sessions",
    "runner_versions",
    "coord_build",
    "last_lane_cycle",
    "input_emitting_devices",
]


def _tenant(engine: Engine) -> uuid.UUID:
    tenant = uuid.uuid4()
    with engine.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO coord.tenants (tenant_id, slug, display_name) "
                "VALUES (:id, :slug, 'fixture')"
            ),
            {"id": tenant, "slug": f"readagr-{tenant}"},
        )
    return tenant


def _insert(engine: Engine, **overrides: object) -> None:
    row: dict[str, object] = {
        "counts": ["sessions", "coord_build"],
        "recorded_by": uuid.uuid4(),
        "starts_at": "2027-01-02T00:00:00Z",
        "ends_at": "2027-01-30T00:00:00Z",
        "withdrawn_at": None,
        "withdrawn_by": None,
    }
    row.update(overrides)
    with engine.begin() as conn:
        conn.execute(
            text(
                f"INSERT INTO coord.{_TABLE} ({', '.join(row)}) "
                f"VALUES ({', '.join(f':{c}' for c in row)})"
            ),
            row,
        )


@pytest.fixture(scope="module")
def migrated() -> Iterator[Engine]:
    """A database at this revision, reached from its parent."""
    parent = declared_parent_revision_id(
        _REVISION_PATH.read_text(encoding="utf-8"), _REVISION_PATH.name
    )
    admin_url = admin_url_or_skip(fail_in_ci=True)
    with ephemeral_database(admin_url, "readagr01_test") as (engine, url):
        run_alembic(backend_root(), url, "upgrade", parent)
        assert not table_exists(engine, "coord", _TABLE)
        run_alembic(backend_root(), url, "upgrade", _REVISION_ID)
        assert table_exists(engine, "coord", _TABLE)
        assert index_exists(engine, _INDEX)
        run_alembic(backend_root(), url, "downgrade", parent)
        assert not table_exists(engine, "coord", _TABLE)
        run_alembic(backend_root(), url, "upgrade", _REVISION_ID)
        yield engine


def test_upgrade_is_shaped_for_the_migration_classifier() -> None:
    calls = upgrade_execute_calls(_REVISION_PATH)
    assert all(call.sql is not None for call in calls)
    statements = [" ".join((c.sql or "").split()) for c in calls]
    assert statements[0] == "SET LOCAL lock_timeout = '3s'"
    # The autocommit block ends the SET LOCAL, so the index stays last.
    assert statements[-1].startswith(
        f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {_INDEX}"
    )
    assert [c.in_autocommit_block for c in calls] == [False] * (len(calls) - 1) + [True]


def _count(engine: Engine, tenant: uuid.UUID) -> int:
    with engine.connect() as conn:
        return int(
            conn.execute(
                text(f"SELECT count(*) FROM coord.{_TABLE} WHERE tenant_id = :id"),
                {"id": tenant},
            ).scalar_one()
        )


@pytest.mark.parametrize("deleted", ["tenant", "reader"])
def test_an_agreement_goes_with_either_of_its_tenants(
    migrated: Engine, deleted: str
) -> None:
    tenant, reader = _tenant(migrated), _tenant(migrated)
    _insert(migrated, tenant_id=tenant, reader_tenant_id=reader)
    assert _count(migrated, tenant) == 1
    with migrated.begin() as conn:
        conn.execute(
            text("DELETE FROM coord.tenants WHERE tenant_id = :id"),
            {"id": tenant if deleted == "tenant" else reader},
        )
    assert _count(migrated, tenant) == 0


def test_every_count_and_the_longest_time_are_accepted(migrated: Engine) -> None:
    tenant, reader = _tenant(migrated), _tenant(migrated)
    _insert(
        migrated,
        tenant_id=tenant,
        reader_tenant_id=reader,
        counts=_ALL_COUNTS,
        ends_at="2028-01-03T00:00:00Z",
    )
    assert _count(migrated, tenant) == 1


@pytest.mark.parametrize(
    ("constraint", "overrides"),
    [
        ("ck_reading_agreements_counts", {"counts": []}),
        ("ck_reading_agreements_counts", {"counts": ["session_titles"]}),
        ("ck_reading_agreements_counts", {"counts": ["sessions", None]}),
        ("ck_reading_agreements_window", {"ends_at": "2027-01-02T00:00:00Z"}),
        ("ck_reading_agreements_window", {"ends_at": "2028-01-04T00:00:00Z"}),
        ("ck_reading_agreements_window", {"ends_at": "infinity"}),
        ("ck_reading_agreements_window", {"starts_at": "-infinity"}),
        (
            "ck_reading_agreements_withdrawn_pair",
            {"withdrawn_at": "2027-01-03T00:00:00Z"},
        ),
        ("ck_reading_agreements_withdrawn_pair", {"withdrawn_by": uuid.uuid4()}),
        ("fk_reading_agreements_reader_tenant", {"reader_tenant_id": uuid.uuid4()}),
    ],
)
def test_a_row_that_breaks_the_contract_is_refused(
    migrated: Engine, constraint: str, overrides: dict[str, object]
) -> None:
    row = {"tenant_id": _tenant(migrated), "reader_tenant_id": _tenant(migrated)}
    with pytest.raises(IntegrityError, match=constraint):
        _insert(migrated, **{**row, **overrides})


def test_a_tenant_makes_no_agreement_with_itself(migrated: Engine) -> None:
    tenant = _tenant(migrated)
    with pytest.raises(IntegrityError, match="ck_reading_agreements_two_tenants"):
        _insert(migrated, tenant_id=tenant, reader_tenant_id=tenant)
