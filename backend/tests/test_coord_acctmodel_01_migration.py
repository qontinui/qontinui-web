"""Behaviour test for the ``coord_acctmodel_01`` revision.

Pins what coord's ``dispatch_placement`` module relies on (plan
``2026-12-09-coord-dispatch-placement-is-model-blind-so-spawns-land-on-capped-accounts``
Phase 3):

1. **Shape**: the observation table exactly, and exactly eight columns, four
   vocabulary CHECKs plus the reservation CHECK, and two partial indexes added
   to ``coord.launch_ledger``. The rest of the ledger is unchanged, and all of
   it is gone after downgrade.
2. **NULL is "not recorded"**: a ledger row written before or without the new
   columns keeps every one of them NULL.
3. **Refusals, each by its named constraint**: a reservation on a launcher that
   is not coord's, a value outside a vocabulary, a scope that disagrees with the
   model, and a hold longer than seven days.
4. **Re-running is harmless** with rows present.

Substrate comes from ``_alembic_harness``: an ephemeral database inside the
test Postgres, skipped when none is reachable.
"""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy import TextClause, text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    declared_parent_revision_id,
    ephemeral_database,
    run_alembic,
    table_exists,
)

_REVISION_ID = "coord_acctmodel_01"
_REVISION_FILENAME = "coord_acctmodel_01_placement_booking.py"


def _parent_revision_id() -> str:
    """Parse this revision's own ``down_revision`` at runtime (it gets re-pointed)."""
    source = (backend_root() / "alembic" / "versions" / _REVISION_FILENAME).read_text(
        encoding="utf-8"
    )
    return declared_parent_revision_id(source, _REVISION_FILENAME)


_PARENT_REVISION_ID = _parent_revision_id()

_OBSERVATIONS = "account_model_observations"
_LEDGER = "launch_ledger"
_TIMESTAMPTZ = "timestamp with time zone"

# name -> (data type, nullable, default)
_EXPECTED_OBSERVATION_COLUMNS: dict[str, tuple[str, str, str | None]] = {
    "id": (
        "bigint",
        "NO",
        "nextval('coord.account_model_observations_id_seq'::regclass)",
    ),
    "account_key": ("text", "NO", None),
    "reporting_tenant_id": ("uuid", "NO", None),
    "reporting_device_id": ("uuid", "NO", None),
    "scope": ("text", "NO", None),
    "model_family": ("text", "YES", None),
    "rate_limit_type": ("text", "YES", None),
    "hold_until": (_TIMESTAMPTZ, "NO", None),
    "source": ("text", "NO", None),
    "evidence": ("jsonb", "NO", None),
    "observed_at": (_TIMESTAMPTZ, "NO", "now()"),
}

_ADDED_LEDGER_COLUMNS: dict[str, tuple[str, str, str | None]] = {
    "spawn_intent_id": ("uuid", "YES", None),
    "crew_id": ("uuid", "YES", None),
    "model_family": ("text", "YES", None),
    "model_basis": ("text", "YES", None),
    "basis": ("text", "YES", None),
    "reserved_until": (_TIMESTAMPTZ, "YES", None),
    "placement_verdict": ("text", "YES", None),
    "launch_alternatives": ("smallint", "YES", None),
}

_FAMILIES = "ARRAY['fable'::text, 'opus'::text, 'sonnet'::text, 'haiku'::text]"

_EXPECTED_OBSERVATION_CONSTRAINTS: dict[str, str] = {
    "account_model_observations_pkey": "PRIMARY KEY (id)",
    "ck_account_model_observations_scope": (
        "CHECK ((scope = ANY (ARRAY['account'::text, 'model'::text])))"
    ),
    "ck_account_model_observations_model_family": (
        f"CHECK ((model_family = ANY ({_FAMILIES})))"
    ),
    "ck_account_model_observations_family_matches_scope": (
        "CHECK ((((scope = 'account'::text) AND (model_family IS NULL)) OR "
        "((scope = 'model'::text) AND (model_family IS NOT NULL))))"
    ),
    "ck_account_model_observations_hold_within_7_days": (
        "CHECK ((hold_until <= (observed_at + '7 days'::interval)))"
    ),
    "ck_account_model_observations_source": (
        "CHECK ((source = ANY (ARRAY['runner_limit'::text, "
        "'result_limit_hit'::text, 'usage_probe'::text, 'drill'::text])))"
    ),
}

_ADDED_LEDGER_CONSTRAINTS: dict[str, str] = {
    "ck_launch_ledger_model_family": f"CHECK ((model_family = ANY ({_FAMILIES})))",
    "ck_launch_ledger_model_basis": (
        "CHECK ((model_basis = ANY (ARRAY['resolved'::text, 'inherited'::text, "
        "'unresolved'::text])))"
    ),
    "ck_launch_ledger_basis": (
        "CHECK ((basis = ANY (ARRAY['pinned'::text, 'steered'::text])))"
    ),
    "ck_launch_ledger_reservation_is_coords": (
        "CHECK (((reserved_until IS NULL) OR (launcher ~~ 'coord:%'::text)))"
    ),
    "ck_launch_ledger_placement_verdict": (
        "CHECK ((placement_verdict = ANY (ARRAY['LAUNCH'::text, 'UNKNOWN'::text, "
        "'FULL'::text, 'HOLD'::text])))"
    ),
}

_EXPECTED_OBSERVATION_INDEXES: dict[str, str] = {
    "account_model_observations_pkey": (
        "CREATE UNIQUE INDEX account_model_observations_pkey "
        "ON coord.account_model_observations USING btree (id)"
    ),
    "ix_account_model_observations_key_hold": (
        "CREATE INDEX ix_account_model_observations_key_hold "
        "ON coord.account_model_observations USING btree "
        "(account_key, hold_until DESC)"
    ),
}

_OPEN_COORD = "WHERE ((finished_at IS NULL) AND (launcher ~~ 'coord:%'::text))"

_ADDED_LEDGER_INDEXES: dict[str, str] = {
    "ix_launch_ledger_open_coord_hash": (
        "CREATE INDEX ix_launch_ledger_open_coord_hash ON coord.launch_ledger "
        f"USING btree (account_hash) {_OPEN_COORD}"
    ),
    "ix_launch_ledger_open_coord_device_label": (
        "CREATE INDEX ix_launch_ledger_open_coord_device_label "
        "ON coord.launch_ledger USING btree (device_id, account_label) "
        f"{_OPEN_COORD}"
    ),
}

_COMMENTED_COLUMNS: tuple[tuple[str, str], ...] = (
    (_OBSERVATIONS, "account_key"),
    (_OBSERVATIONS, "rate_limit_type"),
    (_LEDGER, "model_family"),
    (_LEDGER, "model_basis"),
    (_LEDGER, "basis"),
    (_LEDGER, "reserved_until"),
    (_LEDGER, "placement_verdict"),
    (_LEDGER, "launch_alternatives"),
)

_TENANT = uuid.UUID("5d2a7f10-3c84-4b6e-9a21-0f7e6c3b8d42")
_DEVICE = uuid.UUID("a8c3e1f5-6b27-4d90-8e14-2f5b7c9a0d63")
_T0 = "2026-12-28T10:00:00+00:00"

_INSERT_OBSERVATION = text(
    """
    INSERT INTO coord.account_model_observations
        (account_key, reporting_tenant_id, reporting_device_id, scope,
         model_family, rate_limit_type, hold_until, source, evidence, observed_at)
    VALUES (:key, :tid, :device, :scope, :family, :limit_type, :hold_until,
            :source, CAST('{}' AS jsonb), :observed_at)
    """
)

# What every launcher writes today: none of the new columns is named.
_INSERT_PLAIN_LAUNCH = text(
    """
    INSERT INTO coord.launch_ledger
        (tenant_id, device_id, account_label, launcher, label, launched_at)
    VALUES (:tid, :device, '.claude-a', 'vet-imp-sweep', 'some-plan', :at)
    """
)

_INSERT_BOOKING = text(
    """
    INSERT INTO coord.launch_ledger
        (tenant_id, device_id, account_label, launcher, label, launched_at,
         model_family, model_basis, basis, reserved_until, placement_verdict,
         launch_alternatives)
    VALUES (:tid, :device, '.claude-a', :launcher, 'gate:1', :at,
            :family, :model_basis, :basis, :reserved_until, :verdict, :alternatives)
    """
)


def _observation(**overrides: object) -> dict[str, object]:
    params: dict[str, object] = {
        "key": "ab" * 32,
        "tid": _TENANT,
        "device": _DEVICE,
        "scope": "model",
        "family": "fable",
        "limit_type": "seven_day_fable",
        "hold_until": "2027-01-04T10:00:00+00:00",
        "source": "runner_limit",
        "observed_at": _T0,
    }
    params.update(overrides)
    return params


def _booking(**overrides: object) -> dict[str, object]:
    params: dict[str, object] = {
        "tid": _TENANT,
        "device": _DEVICE,
        "launcher": "coord:gate_continuation",
        "at": _T0,
        "family": "fable",
        "model_basis": "resolved",
        "basis": "pinned",
        "reserved_until": "2026-12-28T10:30:00+00:00",
        "verdict": "LAUNCH",
        "alternatives": 2,
    }
    params.update(overrides)
    return params


def _columns(engine: Engine, table: str) -> dict[str, tuple[str, str, str | None]]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                """
                SELECT column_name, data_type, is_nullable, column_default
                  FROM information_schema.columns
                 WHERE table_schema = 'coord' AND table_name = :table
                """
            ),
            {"table": table},
        ).all()
    return {name: (dtype, nullable, default) for name, dtype, nullable, default in rows}


def _constraints(engine: Engine, table: str) -> dict[str, str]:
    """Validated constraints only, so a ``NOT VALID`` one reads as missing."""
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                """
                SELECT conname, pg_get_constraintdef(oid)
                  FROM pg_constraint
                 WHERE conrelid = to_regclass('coord.' || :table)
                   AND contype <> 'n'
                   AND convalidated
                """
            ),
            {"table": table},
        ).all()
    return {str(name): str(definition) for name, definition in rows}


def _indexes(engine: Engine, table: str) -> dict[str, str]:
    """Valid indexes only, so an interrupted concurrent build reads as missing."""
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                """
                SELECT indexname, indexdef
                  FROM pg_indexes
                 WHERE schemaname = 'coord' AND tablename = :table
                   AND (SELECT indisvalid FROM pg_index
                         WHERE indexrelid = to_regclass('coord.' || indexname))
                """
            ),
            {"table": table},
        ).all()
    return {str(name): str(definition) for name, definition in rows}


_LedgerShape = tuple[
    dict[str, tuple[str, str, str | None]], dict[str, str], dict[str, str]
]


def _ledger_shape(engine: Engine) -> _LedgerShape:
    return (
        _columns(engine, _LEDGER),
        _constraints(engine, _LEDGER),
        _indexes(engine, _LEDGER),
    )


def _assert_applied(engine: Engine, before: _LedgerShape) -> None:
    """The observation table exactly; the ledger is ``before`` plus the additions."""
    assert _columns(engine, _OBSERVATIONS) == _EXPECTED_OBSERVATION_COLUMNS
    assert _constraints(engine, _OBSERVATIONS) == _EXPECTED_OBSERVATION_CONSTRAINTS
    assert _indexes(engine, _OBSERVATIONS) == _EXPECTED_OBSERVATION_INDEXES
    columns, constraints, indexes = before
    assert _ledger_shape(engine) == (
        columns | _ADDED_LEDGER_COLUMNS,
        constraints | _ADDED_LEDGER_CONSTRAINTS,
        indexes | _ADDED_LEDGER_INDEXES,
    )
    with engine.connect() as conn:
        comment = conn.execute(
            text("SELECT obj_description(to_regclass(:t), 'pg_class')"),
            {"t": f"coord.{_OBSERVATIONS}"},
        ).scalar_one()
        assert comment and "2026-12-09-coord-dispatch-placement" in comment
        for table, column in _COMMENTED_COLUMNS:
            note = conn.execute(
                text(
                    "SELECT col_description(attrelid, attnum) FROM pg_attribute "
                    "WHERE attrelid = to_regclass(:t) AND attname = :c"
                ),
                {"t": f"coord.{table}", "c": column},
            ).scalar_one()
            assert note, f"coord.{table}.{column} has no comment"


def _assert_reverted(engine: Engine, before: _LedgerShape) -> None:
    assert not table_exists(engine, "coord", _OBSERVATIONS)
    assert _ledger_shape(engine) == before


def _insert(engine: Engine, statement: TextClause, params: dict[str, object]) -> None:
    with engine.begin() as conn:
        conn.execute(statement, params)


def _refused(
    engine: Engine,
    statement: TextClause,
    params: dict[str, object],
    constraint: str,
) -> None:
    """The insert is refused, and by the named constraint, not by another one."""
    with pytest.raises(IntegrityError) as refusal, engine.begin() as conn:
        conn.execute(statement, params)
    refused_by = getattr(
        getattr(refusal.value.orig, "diag", None), "constraint_name", None
    )
    assert refused_by == constraint, (
        f"refused by {refused_by!r}, expected {constraint!r}"
    )


def _rows(engine: Engine) -> tuple[list[object], list[object]]:
    with engine.connect() as conn:
        observations = conn.execute(
            text("SELECT * FROM coord.account_model_observations ORDER BY id")
        ).all()
        ledger = conn.execute(
            text("SELECT * FROM coord.launch_ledger ORDER BY launcher, id")
        ).all()
    return list(observations), list(ledger)


@pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason=(
        "Postgres not reachable at the conftest URL. CI provisions a "
        "postgres service; locally, point QONTINUI_TEST_PG_DSN at a throwaway Postgres "
        "before running this test."
    ),
)
def test_coord_acctmodel_01_adds_the_booking_columns_and_the_observations() -> None:
    """Shape, NULL on existing rows, named refusals, re-run, reversal."""
    root = backend_root()

    with ephemeral_database(admin_database_url(), "acctmodel01_test") as (
        engine,
        url,
    ):
        # 1. Parent revision: no table, none of the columns, one existing run.
        run_alembic(root, url, "upgrade", _PARENT_REVISION_ID)
        assert not table_exists(engine, "coord", _OBSERVATIONS)
        before = _ledger_shape(engine)
        assert not set(before[0]) & set(_ADDED_LEDGER_COLUMNS)
        plain = {"tid": _TENANT, "device": _DEVICE, "at": _T0}
        _insert(engine, _INSERT_PLAIN_LAUNCH, plain)

        # 2. Apply: exact shape, and the existing run says "not recorded".
        run_alembic(root, url, "upgrade", _REVISION_ID)
        _assert_applied(engine, before)
        with engine.connect() as conn:
            recorded = conn.execute(
                text(
                    "SELECT num_nonnulls(spawn_intent_id, crew_id, model_family, "
                    "model_basis, basis, reserved_until, placement_verdict, "
                    "launch_alternatives) FROM coord.launch_ledger"
                )
            ).scalar_one()
        assert recorded == 0

        # 3. An unchanged writer still works, and so does a coord reservation.
        _insert(engine, _INSERT_PLAIN_LAUNCH, plain)
        _insert(engine, _INSERT_BOOKING, _booking())

        # 4. Only a coord launcher may hold a reservation; without one, any may
        #    record the rest.
        _refused(
            engine,
            _INSERT_BOOKING,
            _booking(launcher="vet-imp-sweep"),
            "ck_launch_ledger_reservation_is_coords",
        )
        _insert(
            engine,
            _INSERT_BOOKING,
            _booking(launcher="vet-imp-sweep", reserved_until=None),
        )

        # 5. Each vocabulary refuses a value outside it.
        for field, value, constraint in (
            ("family", "Fable", "ck_launch_ledger_model_family"),
            ("model_basis", "guessed", "ck_launch_ledger_model_basis"),
            ("basis", "random", "ck_launch_ledger_basis"),
            ("verdict", "launch", "ck_launch_ledger_placement_verdict"),
        ):
            _refused(engine, _INSERT_BOOKING, _booking(**{field: value}), constraint)

        # 6. A model hold and an account hold, the first at exactly seven days.
        _insert(engine, _INSERT_OBSERVATION, _observation())
        _insert(
            engine,
            _INSERT_OBSERVATION,
            _observation(scope="account", family=None, limit_type=None),
        )

        # 7. Scope and family must agree, and each vocabulary holds.
        for overrides, constraint in (
            (
                {"scope": "account"},
                "ck_account_model_observations_family_matches_scope",
            ),
            (
                {"family": None},
                "ck_account_model_observations_family_matches_scope",
            ),
            ({"family": "gpt"}, "ck_account_model_observations_model_family"),
            ({"source": "rumour"}, "ck_account_model_observations_source"),
            (
                {"hold_until": "2027-01-04T10:00:01+00:00"},
                "ck_account_model_observations_hold_within_7_days",
            ),
        ):
            _refused(engine, _INSERT_OBSERVATION, _observation(**overrides), constraint)
        # An unknown scope breaks two CHECKs; Postgres reports the first by name.
        _refused(
            engine,
            _INSERT_OBSERVATION,
            _observation(scope="fleet"),
            "ck_account_model_observations_family_matches_scope",
        )

        # 8. Re-running is harmless: rewind the stamp and apply again.
        rows_before = _rows(engine)
        run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
        run_alembic(root, url, "upgrade", _REVISION_ID)
        _assert_applied(engine, before)
        assert _rows(engine) == rows_before

        # 9. Downgrade: the ledger is what it was, and its rows survive.
        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        _assert_reverted(engine, before)
        with engine.connect() as conn:
            kept = conn.execute(
                text("SELECT count(*) FROM coord.launch_ledger")
            ).scalar_one()
        assert kept == len(rows_before[1])

        # 10. Re-apply: the downgrade left no residue.
        run_alembic(root, url, "upgrade", _REVISION_ID)
        _assert_applied(engine, before)
