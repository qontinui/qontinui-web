"""Behaviour test for ``arming_proofs_01``: the two arming-proof tables.

The contracts pinned here are the ones coord's write door and summary read
(plan ``2026-12-24-test-runs-that-prove-nothing-leave-no-row-the-twin-can-read``
Phase 2) rely on:

1. **Shape** - both tables, their exact columns and their indexes exist after
   upgrade and are gone after downgrade.
2. **Every vocabulary is enumerated with literal words**, and a word outside it
   is refused.
3. **Each constraint refuses its own violation and nothing else does**: the
   refusal names the constraint, and with that one constraint dropped the same
   row is accepted.
4. **Keys** - a repeated proof or position is refused, a result needs its proof,
   and deleting a proof deletes its results.
5. **The tenant roles hold DML on both tables.**
6. **Re-running the upgrade is a no-op** that keeps existing rows.

Substrate comes from ``_alembic_harness``: an ephemeral database inside the
test Postgres, skipped when none is reachable.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterator

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    admin_url_or_skip,
    backend_root,
    declared_parent_revision_id,
    ephemeral_database,
    index_exists,
    run_alembic,
    scalar,
    table_exists,
)

_REVISION_ID = "arming_proofs_01"
_REVISION_FILENAME = "arming_proofs_01_arming_proofs.py"
_PARENT_REVISION_ID = declared_parent_revision_id(
    (backend_root() / "alembic" / "versions" / _REVISION_FILENAME).read_text(
        encoding="utf-8"
    ),
    _REVISION_FILENAME,
)

_PROOFS = "arming_proofs"
_RESULTS = "arming_proof_results"

# name -> (unique, "table USING method (columns)"), as pg_indexes prints it.
_INDEXES = {
    "uq_arming_proofs_tenant_client_proof": (
        True,
        "coord.arming_proofs USING btree (tenant_id, client_proof_id)",
    ),
    "idx_arming_proofs_recorded_at": (
        False,
        "coord.arming_proofs USING btree (recorded_at)",
    ),
    "idx_arming_proofs_tenant_repo_head": (
        False,
        "coord.arming_proofs USING btree (tenant_id, repo, head_sha)",
    ),
    "idx_arming_proofs_tenant_measured_at": (
        False,
        "coord.arming_proofs USING btree (tenant_id, measured_at DESC)",
    ),
    "uq_arming_proof_results_tenant_proof_position": (
        True,
        "coord.arming_proof_results USING btree "
        '(tenant_id, client_proof_id, "position")',
    ),
}

# The column contract shared with coord's Rust code: name -> (data_type, nullable).
_EXPECTED_COLUMNS: dict[str, dict[str, tuple[str, str]]] = {
    _PROOFS: {
        "id": ("uuid", "NO"),
        "tenant_id": ("uuid", "NO"),
        "client_proof_id": ("uuid", "NO"),
        "repo": ("text", "NO"),
        "head_sha": ("text", "NO"),
        "base_sha": ("text", "YES"),
        "session_id": ("uuid", "YES"),
        "device_id": ("uuid", "YES"),
        "agent_id": ("uuid", "YES"),
        "measured_at": ("timestamp with time zone", "NO"),
        "proof_verdict": ("text", "NO"),
        "symbols": ("integer", "NO"),
        "discharged": ("integer", "NO"),
        "results": ("integer", "NO"),
        "recorded_at": ("timestamp with time zone", "NO"),
    },
    _RESULTS: {
        "id": ("uuid", "NO"),
        "tenant_id": ("uuid", "NO"),
        "client_proof_id": ("uuid", "NO"),
        "position": ("integer", "NO"),
        "seam_class": ("text", "NO"),
        "arming_test": ("text", "YES"),
        "enters_via": ("text", "YES"),
        "verdict": ("text", "NO"),
        "settled_by": ("text", "NO"),
        "head_outcome": ("text", "YES"),
        "head_runs": ("integer", "NO"),
        "revert_outcome": ("text", "YES"),
        "revert_runs": ("integer", "NO"),
        "revert_tier": ("text", "YES"),
        "outcome_copied": ("boolean", "NO"),
    },
}

_VERDICTS = ("ARMED", "INERT_OR_VACUOUS", "UNKNOWN")
_OUTCOMES = ("GREEN", "RED", "RED_BY_COMPILE", "NOT_ONE", "UNAVAILABLE")
_RESULT_VOCABULARIES: dict[str, tuple[str, ...]] = {
    "seam_class": (
        "gate",
        "sentinel",
        "sweep_narrowing",
        "convention",
        "detect_deliver",
        "counter",
        "library",
    ),
    "verdict": _VERDICTS,
    "settled_by": (
        "counter",
        "probe",
        "library",
        "setup",
        "reach",
        "static",
        "head",
        "control",
        "no_production_hunk",
        "revert",
        "rerun",
        "error",
    ),
    "head_outcome": _OUTCOMES,
    "revert_outcome": _OUTCOMES,
    "revert_tier": ("plain", "d", "e"),
}

_TENANT_ROLES = ("coord_tenant", "coord_tenant_preflight")
_TENANT = uuid.UUID("5b1e7c42-9d3a-4f86-a0c1-7e2d9b4f3a61")
_OTHER_TENANT = uuid.UUID("c8f2a915-4e7b-4d03-9b6e-1a5c3d8e2f74")
_NO_REVERT = {"revert_runs": 0, "revert_outcome": None, "revert_tier": None}


def _proof(**overrides: object) -> dict[str, object]:
    """A valid proof row, with ``overrides`` applied."""
    return {
        "tenant_id": _TENANT,
        "client_proof_id": uuid.uuid4(),
        "repo": "qontinui/qontinui-coord",
        "head_sha": "a" * 40,
        "base_sha": "0123456789" * 4,
        "measured_at": "2026-12-27T12:00:00Z",
        "proof_verdict": "ARMED",
        "symbols": 3,
        "discharged": 1,
        "results": 2,
    } | overrides


def _result(proof_id: object, **overrides: object) -> dict[str, object]:
    """A valid executed ARMED result row of ``proof_id``."""
    return {
        "tenant_id": _TENANT,
        "client_proof_id": proof_id,
        "position": 0,
        "seam_class": "gate",
        "arming_test": "tests/test_a.py::test_b",
        "enters_via": "scripts/ci-job-started-hook.sh",
        "verdict": "ARMED",
        "settled_by": "revert",
        "head_outcome": "GREEN",
        "head_runs": 2,
        "revert_outcome": "RED",
        "revert_runs": 1,
        "revert_tier": "plain",
        "outcome_copied": False,
    } | overrides


def _insert(conn: Connection, table: str, row: dict[str, object]) -> None:
    columns = ", ".join(row)
    values = ", ".join(f":{name}" for name in row)
    conn.execute(text(f"INSERT INTO coord.{table} ({columns}) VALUES ({values})"), row)


def _accepted(engine: Engine, table: str, row: dict[str, object]) -> None:
    with engine.begin() as conn:
        _insert(conn, table, row)


def _refused(
    engine: Engine, table: str, row: dict[str, object], constraint: str
) -> None:
    """Assert the NAMED constraint is what refuses ``row``."""
    with pytest.raises(IntegrityError) as excinfo:
        _accepted(engine, table, row)
    diag = getattr(excinfo.value.orig, "diag", None)
    assert diag is not None and diag.constraint_name == constraint, (
        f"expected {constraint} to refuse {row!r}, got "
        f"{getattr(diag, 'constraint_name', None)!r}: {excinfo.value.orig!r}"
    )


def _refused_only_by(
    engine: Engine, table: str, row: dict[str, object], constraint: str
) -> None:
    """``constraint`` refuses ``row``, and without it nothing else does."""
    _refused(engine, table, row, constraint)
    with engine.connect() as conn:
        with conn.begin() as trans:
            conn.execute(
                text(f"ALTER TABLE coord.{table} DROP CONSTRAINT {constraint}")
            )
            _insert(conn, table, row)
            trans.rollback()


def _columns(engine: Engine, table: str) -> dict[str, tuple[str, str]]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                """
                SELECT column_name, data_type, is_nullable
                  FROM information_schema.columns
                 WHERE table_schema = 'coord' AND table_name = :table
                """
            ),
            {"table": table},
        ).all()
    return {name: (dtype, nullable) for name, dtype, nullable in rows}


@pytest.fixture(scope="module")
def upgraded() -> Iterator[Engine]:
    """One database at this revision, shared by the tests that only add rows."""
    with ephemeral_database(admin_url_or_skip(fail_in_ci=True), "armproof") as (
        engine,
        url,
    ):
        run_alembic(backend_root(), url, "upgrade", _REVISION_ID)
        yield engine


@pytest.fixture
def proof_id(upgraded: Engine) -> uuid.UUID:
    """A stored proof to hang results on."""
    row = _proof()
    _accepted(upgraded, _PROOFS, row)
    stored = row["client_proof_id"]
    assert isinstance(stored, uuid.UUID)
    return stored


def test_columns_and_indexes(upgraded: Engine) -> None:
    for table, expected in _EXPECTED_COLUMNS.items():
        assert _columns(upgraded, table) == expected
    for name, (unique, target) in _INDEXES.items():
        create = "CREATE UNIQUE INDEX" if unique else "CREATE INDEX"
        with upgraded.connect() as conn:
            stored = conn.execute(
                text(
                    "SELECT indexdef FROM pg_indexes "
                    "WHERE schemaname = 'coord' AND indexname = :name"
                ),
                {"name": name},
            ).scalar()
        assert stored == f"{create} {name} ON {target}"


def test_a_proof_with_no_merge_base_is_accepted(upgraded: Engine) -> None:
    _accepted(upgraded, _PROOFS, _proof(proof_verdict="UNKNOWN", base_sha=None))


def test_the_longest_repo_name_is_accepted(upgraded: Engine) -> None:
    _accepted(upgraded, _PROOFS, _proof(repo="x" * 200))


@pytest.mark.parametrize("verdict", _VERDICTS)
def test_proof_verdict_word_is_accepted(upgraded: Engine, verdict: str) -> None:
    _accepted(upgraded, _PROOFS, _proof(proof_verdict=verdict))


def test_a_proof_with_nothing_to_prove_is_accepted(upgraded: Engine) -> None:
    row = _proof(proof_verdict="UNKNOWN", symbols=1, discharged=1, results=0)
    _accepted(upgraded, _PROOFS, row)
    _accepted(
        upgraded,
        _PROOFS,
        _proof(proof_verdict="UNKNOWN", symbols=0, discharged=0, results=0),
    )


@pytest.mark.parametrize(
    ("overrides", "constraint"),
    [
        ({"proof_verdict": "INERT"}, "proof_verdict_check"),
        ({"head_sha": "a" * 39}, "head_sha_shape_check"),
        ({"head_sha": "a" * 41}, "head_sha_shape_check"),
        ({"head_sha": "A" * 40}, "head_sha_shape_check"),
        ({"head_sha": "g" * 40}, "head_sha_shape_check"),
        ({"base_sha": "a" * 39}, "base_sha_shape_check"),
        ({"base_sha": "a" * 41}, "base_sha_shape_check"),
        ({"base_sha": "A" * 40}, "base_sha_shape_check"),
        ({"base_sha": "g" * 40}, "base_sha_shape_check"),
        ({"symbols": 4}, "symbols_sum_check"),
        ({"symbols": 1, "discharged": -1}, "nonnegative_check"),
        ({"symbols": 0, "results": -1}, "nonnegative_check"),
        ({"repo": ""}, "repo_length_check"),
        ({"repo": "x" * 201}, "repo_length_check"),
    ],
)
def test_proof_row_is_refused(
    upgraded: Engine, overrides: dict[str, object], constraint: str
) -> None:
    _refused_only_by(
        upgraded, _PROOFS, _proof(**overrides), f"arming_proofs_{constraint}"
    )


@pytest.mark.parametrize(
    ("column", "word"),
    [(col, word) for col, words in _RESULT_VOCABULARIES.items() for word in words],
)
def test_result_word_is_accepted(
    upgraded: Engine, proof_id: uuid.UUID, column: str, word: str
) -> None:
    _accepted(upgraded, _RESULTS, _result(proof_id, **{column: word}))


@pytest.mark.parametrize("column", sorted(_RESULT_VOCABULARIES))
@pytest.mark.parametrize("word", ["none", "", "Gate", "unknown"])
def test_result_word_outside_the_vocabulary_is_refused(
    upgraded: Engine, proof_id: uuid.UUID, column: str, word: str
) -> None:
    _refused_only_by(
        upgraded,
        _RESULTS,
        _result(proof_id, **{column: word}),
        f"arming_proof_results_{column}_check",
    )


@pytest.mark.parametrize(
    ("overrides", "constraint"),
    [
        ({"position": -1}, "position_check"),
        ({"head_runs": 3}, "head_runs_check"),
        ({"head_runs": -1}, "head_runs_check"),
        ({"revert_runs": 7}, "revert_runs_check"),
        ({"revert_runs": -1}, "revert_runs_check"),
        # An outcome or a tier is NULL exactly when nothing ran on that side.
        ({"head_runs": 0}, "head_outcome_iff_runs_check"),
        ({"head_outcome": None}, "head_outcome_iff_runs_check"),
        ({**_NO_REVERT, "revert_outcome": "RED"}, "revert_outcome_iff_runs_check"),
        ({"revert_outcome": None}, "revert_outcome_iff_runs_check"),
        ({**_NO_REVERT, "revert_tier": "plain"}, "revert_tier_iff_runs_check"),
        ({"revert_tier": None}, "revert_tier_iff_runs_check"),
    ],
)
def test_result_row_is_refused(
    upgraded: Engine,
    proof_id: uuid.UUID,
    overrides: dict[str, object],
    constraint: str,
) -> None:
    _refused_only_by(
        upgraded,
        _RESULTS,
        _result(proof_id, **overrides),
        f"arming_proof_results_{constraint}",
    )


@pytest.mark.parametrize("column", ["arming_test", "enters_via"])
@pytest.mark.parametrize(
    ("value", "kind"),
    [
        ("", "bytes"),
        ("x" * 301, "bytes"),
        ("é" * 151, "bytes"),  # 151 characters, 302 bytes
        ("/home/u/t.sh", "shape"),
        ("~/t.sh", "shape"),
        ("C:/t.sh", "shape"),
        ("C:\\t.sh", "shape"),
        ("scripts/a.sh@/usr/local/lib/a.sh", "shape"),
        ("a\nb", "shape"),
        ("a\rb", "shape"),
        ("c:/t.sh", "shape"),
        ("C:", "shape"),
        ("a\x0bb", "shape"),
        ("a\x0cb", "shape"),
        ("a\x85b", "shape"),
        ("a\u2028b", "shape"),
        ("a\u2029b", "shape"),
    ],
)
def test_entry_text_is_refused(
    upgraded: Engine, proof_id: uuid.UUID, column: str, value: str, kind: str
) -> None:
    _refused_only_by(
        upgraded,
        _RESULTS,
        _result(proof_id, **{column: value}),
        f"arming_proof_results_{column}_{kind}_check",
    )


@pytest.mark.parametrize("column", ["arming_test", "enters_via"])
@pytest.mark.parametrize(
    "value",
    [None, "x" * 300, "é" * 150, "a::tests::one", "scripts/a.sh", "pkg@1/a.test.ts"],
)
def test_entry_text_is_accepted(
    upgraded: Engine, proof_id: uuid.UUID, column: str, value: str | None
) -> None:
    _accepted(upgraded, _RESULTS, _result(proof_id, **{column: value}))


def test_rows_that_ran_nothing_or_copied_are_accepted(
    upgraded: Engine, proof_id: uuid.UUID
) -> None:
    nothing_ran = {"head_runs": 0, "head_outcome": None, **_NO_REVERT}
    _accepted(
        upgraded,
        _RESULTS,
        _result(proof_id, seam_class="convention", settled_by="probe", **nothing_ran),
    )
    # A copy keeps the first symbol's outcomes and counts, up to the maxima.
    _accepted(
        upgraded,
        _RESULTS,
        _result(
            proof_id,
            position=1,
            outcome_copied=True,
            head_runs=2,
            revert_runs=6,
            revert_tier="e",
        ),
    )


def test_keys_and_cascade(upgraded: Engine) -> None:
    proof = _proof()
    pid = proof["client_proof_id"]
    _accepted(upgraded, _PROOFS, proof)
    _refused(upgraded, _PROOFS, proof, "uq_arming_proofs_tenant_client_proof")
    _accepted(upgraded, _PROOFS, proof | {"tenant_id": _OTHER_TENANT})

    _accepted(upgraded, _RESULTS, _result(pid))
    _accepted(upgraded, _RESULTS, _result(pid, position=1))
    _accepted(upgraded, _RESULTS, _result(pid, tenant_id=_OTHER_TENANT))
    _refused(
        upgraded,
        _RESULTS,
        _result(pid),
        "uq_arming_proof_results_tenant_proof_position",
    )
    _refused(
        upgraded, _RESULTS, _result(uuid.uuid4()), "arming_proof_results_proof_fkey"
    )

    with upgraded.begin() as conn:
        conn.execute(
            text(
                "DELETE FROM coord.arming_proofs "
                "WHERE tenant_id = :tid AND client_proof_id = :pid"
            ),
            {"tid": _TENANT, "pid": pid},
        )
    with upgraded.connect() as conn:
        left = conn.execute(
            text(
                "SELECT tenant_id FROM coord.arming_proof_results "
                "WHERE client_proof_id = :pid"
            ),
            {"pid": pid},
        ).all()
    # The other tenant's proof under the same client id keeps its result.
    assert [row[0] for row in left] == [_OTHER_TENANT]


@pytest.mark.parametrize("role", _TENANT_ROLES)
@pytest.mark.parametrize("table", [_PROOFS, _RESULTS])
@pytest.mark.parametrize("privilege", ["SELECT", "INSERT", "UPDATE", "DELETE"])
def test_tenant_roles_hold_dml(
    upgraded: Engine, role: str, table: str, privilege: str
) -> None:
    assert (
        scalar(
            upgraded,
            "SELECT has_table_privilege(:role, :rel, :privilege)",
            role=role,
            rel=f"coord.{table}",
            privilege=privilege,
        )
        is True
    )


def test_downgrade_removes_both_and_a_second_upgrade_is_a_no_op() -> None:
    root = backend_root()
    with ephemeral_database(admin_url_or_skip(fail_in_ci=True), "armproof_walk") as (
        engine,
        url,
    ):
        run_alembic(root, url, "upgrade", _PARENT_REVISION_ID)
        for table in _EXPECTED_COLUMNS:
            assert not table_exists(engine, "coord", table)

        run_alembic(root, url, "upgrade", _REVISION_ID)
        kept = _proof()
        _accepted(engine, _PROOFS, kept)
        _accepted(engine, _RESULTS, _result(kept["client_proof_id"]))

        # Stamp back WITHOUT a downgrade, so the DDL re-runs over live tables.
        run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert scalar(engine, "SELECT version_num FROM alembic_version") == _REVISION_ID
        for table, expected in _EXPECTED_COLUMNS.items():
            assert _columns(engine, table) == expected
            assert scalar(engine, f"SELECT count(*) FROM coord.{table}") == 1
        for name in _INDEXES:
            assert index_exists(engine, name), f"index {name} lost on re-run"

        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        for table in _EXPECTED_COLUMNS:
            assert not table_exists(engine, "coord", table)
        for name in _INDEXES:
            assert not index_exists(engine, name), f"index {name} survived downgrade"
