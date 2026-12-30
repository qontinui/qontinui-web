"""Schema + round-trip test for the ``overview_12_effort_entries`` revision.

Phase 5 of plan ``2026-09-20-overview-authoring-layer``. What this file pins:

* the four CHECKs refuse, for any writer, an entry of no hours or more than
  24, and a price missing any of its three parts. A person's total for a day
  spans rows, so no CHECK holds it: that rule is the API's alone;
* removing a phase keeps the time logged on it, without its phase;
* the three indexes arrive valid and on the columns they are for, and
  up → down → up leaves no residue;
* no code outside ``downgrade`` removes anything, which is what lets coord's
  alembic re-point move the revision onto a newer main head (its E6 clause).

Substrate comes from ``_alembic_harness``: an ephemeral database inside the
test Postgres, skipped when none is reachable. A skip proves nothing.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    admin_url_or_skip,
    backend_root,
    constraint_state,
    declared_parent_revision_id,
    ephemeral_database,
    index_definition,
    index_state,
    run_alembic,
    table_exists,
)
from tests._e6_mirror import destructive_words_outside_downgrade

_REVISION_ID = "overview_12_effort_entries"
_PARENT_REVISION_ID = "parity_reports_01"
_REVISION_FILENAME = "overview_12_effort_entries.py"

#: index -> its key, its predicate
_INDEXES = {
    "ix_overview_effort_entries_tenant_date": ("(tenant_id, work_date)", ""),
    "ix_overview_effort_entries_person": (
        "(tenant_id, person_user_id, work_date)",
        "",
    ),
    "ix_overview_effort_entries_phase": ("(phase_id)", "(phase_id IS NOT NULL)"),
}

_PRICE = {"rate": 800_000_000, "currency": "USD", "per_day": 8}

#: CHECK -> the rows it refuses, as changes to an accepted one
_REFUSED: tuple[tuple[str, dict[str, Any]], ...] = (
    ("ck_overview_effort_entries_hours", {"hours": 0}),
    ("ck_overview_effort_entries_hours", {"hours": 24.01}),
    ("ck_overview_effort_entries_rate", {**_PRICE, "rate": None}),
    ("ck_overview_effort_entries_rate", {**_PRICE, "currency": None}),
    ("ck_overview_effort_entries_rate", {**_PRICE, "per_day": None}),
    ("ck_overview_effort_entries_rate_amount", {**_PRICE, "rate": -1}),
    ("ck_overview_effort_entries_hours_per_day", {**_PRICE, "per_day": 0}),
    ("ck_overview_effort_entries_hours_per_day", {**_PRICE, "per_day": 25}),
)


def _revision_source() -> str:
    path = backend_root() / "alembic" / "versions" / _REVISION_FILENAME
    return path.read_text(encoding="utf-8")


def test_the_pinned_parent_matches_the_revisions_down_revision() -> None:
    assert declared_parent_revision_id(_revision_source(), _REVISION_FILENAME) == (
        _PARENT_REVISION_ID
    )


def test_nothing_outside_downgrade_removes_anything() -> None:
    # The mirror is stricter than E6: it reads the foreign key's own
    # ``ON DELETE SET NULL``, which E6 allows and which removes no row.
    source = _revision_source().replace("ON DELETE SET NULL", "")
    assert destructive_words_outside_downgrade(source) == []


@pytest.fixture(scope="module")
def _admin_url() -> str:
    return admin_url_or_skip()


def _log(conn, **changes: Any) -> UUID:
    """Log one entry, by default an accepted one without a price."""
    values = {
        "tenant": uuid4(),
        "hours": 7.5,
        "phase": None,
        "rate": None,
        "currency": None,
        "per_day": None,
        **changes,
    }
    return conn.execute(
        text(
            "INSERT INTO overview.effort_entries (tenant_id, work_date, person, "
            "hours, phase_id, rate_micros_used, rate_currency, hours_per_day_used) "
            "VALUES (:tenant, '2026-12-01', 'Ada', :hours, :phase, :rate, "
            ":currency, :per_day) RETURNING id"
        ),
        values,
    ).scalar_one()


def _phase(conn, tenant: UUID) -> UUID:
    estimate = conn.execute(
        text(
            "INSERT INTO overview.estimates (tenant_id, name, purpose) "
            "VALUES (:t, 'Baseline', 'budget') RETURNING id"
        ),
        {"t": tenant},
    ).scalar_one()
    return conn.execute(
        text(
            "INSERT INTO overview.phases (tenant_id, estimate_id, code, name) "
            "VALUES (:t, :e, 'A0', 'Discovery') RETURNING id"
        ),
        {"t": tenant, "e": estimate},
    ).scalar_one()


def _assert_shape(engine) -> None:
    for name in {check for check, _ in _REFUSED}:
        state = constraint_state(engine, "effort_entries", name, "overview")
        assert state is not None and state.validated, name
    for name, (key, predicate) in _INDEXES.items():
        assert index_state(engine, name, "overview") == (True, False, predicate)
        definition = index_definition(engine, name, "overview")
        assert f"USING btree {key}" in definition, definition


def test_upgrade_shape_and_a_clean_round_trip(_admin_url: str) -> None:
    with ephemeral_database(_admin_url, "overview_12_rtp") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        _assert_shape(engine)

        with engine.begin() as conn:
            _log(conn, hours=24)
            _log(conn, **_PRICE)
            _log(conn, **{**_PRICE, "rate": 0, "per_day": 24})
        for name, changes in _REFUSED:
            with pytest.raises(IntegrityError, match=f'"{name}"'):
                with engine.begin() as conn:
                    _log(conn, **changes)

        tenant = uuid4()
        with engine.begin() as conn:
            phase = _phase(conn, tenant)
            entry = _log(conn, tenant=tenant, phase=phase)
            conn.execute(
                text("DELETE FROM overview.phases WHERE id = :p"), {"p": phase}
            )
            kept = conn.execute(
                text("SELECT phase_id FROM overview.effort_entries WHERE id = :i"),
                {"i": entry},
            ).one()
        assert kept.phase_id is None

        run_alembic(backend_root(), db_url, "downgrade", _PARENT_REVISION_ID)
        assert not table_exists(engine, "overview", "effort_entries")

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        _assert_shape(engine)
