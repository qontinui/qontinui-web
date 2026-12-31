"""Behaviour test for ``verification_runs_wrapper_admits_test_verify``.

The revision widens ``coord.verification_runs``' closed ``wrapper`` vocabulary
so a ``scripts/test-verify.sh`` run can be stored. Pinned here:

1. **Before** (at the parent): ``test-verify`` is refused by
   ``verification_runs_wrapper_check``.
2. **After**: all three wrappers are accepted, any other word (``cargo``,
   ``pytest``) is still refused by the same NAMED constraint, and the column
   and the table carry comments naming test-verify (restored on downgrade).
3. **Only the wrapper CHECK moved**: every other constraint on the table keeps
   the exact definition the parent gave it.
4. **Downgrade refuses while a test-verify row exists**, leaving the widened
   CHECK and the row in place, and succeeds once none remain, restoring the
   two-wrapper CHECK.
5. **Re-running the upgrade is a no-op** over an applied schema (second test).

Substrate comes from ``_alembic_harness``: an ephemeral database inside the
test Postgres, skipped when none is reachable.
"""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    column_comment,
    declared_parent_revision_id,
    ephemeral_database,
    run_alembic,
    scalar,
)

_REVISION_ID = "verification_runs_wrapper_admits_test_verify"
_REVISION_FILENAME = "verification_runs_wrapper_admits_test_verify.py"


def _parent_revision_id() -> str:
    """Parse this revision's own ``down_revision`` at runtime (never pinned)."""
    source = (backend_root() / "alembic" / "versions" / _REVISION_FILENAME).read_text(
        encoding="utf-8"
    )
    return declared_parent_revision_id(source, _REVISION_FILENAME)


_PARENT_REVISION_ID = _parent_revision_id()

_CHECK_WRAPPER = "verification_runs_wrapper_check"
_WRAPPERS_AFTER = ("cargo-guard", "cargo-verify", "test-verify")
_TENANT = uuid.UUID("0d6b3f2e-7a41-4c58-9e1d-5f3a8c2b7e90")

_INSERT = text(
    """
    INSERT INTO coord.verification_runs
        (tenant_id, client_run_id, repo, wrapper, subcommand, outcome,
         exit_code, tests_run, observed_at)
    VALUES (:tid, :crid, 'qontinui/qontinui-web', :wrapper, :sub, 'local',
            0, 3, now())
    """
)


def _row(wrapper: str, sub: str = "pytest") -> dict[str, object]:
    return {"tid": _TENANT, "crid": uuid.uuid4(), "wrapper": wrapper, "sub": sub}


def _accepted(engine: Engine, params: dict[str, object]) -> None:
    with engine.begin() as conn:
        conn.execute(_INSERT, params)


def _refused(engine: Engine, params: dict[str, object]) -> None:
    """Insert ``params`` and assert the wrapper CHECK is what refuses it."""
    with pytest.raises(IntegrityError) as excinfo:
        with engine.begin() as conn:
            conn.execute(_INSERT, params)
    diag = getattr(excinfo.value.orig, "diag", None)
    assert diag is not None and diag.constraint_name == _CHECK_WRAPPER, (
        f"expected {_CHECK_WRAPPER} to refuse {params!r}, got "
        f"{getattr(diag, 'constraint_name', None)!r}: {excinfo.value.orig!r}"
    )


def _constraints(engine: Engine) -> dict[str, str]:
    """Every constraint on the table, name -> definition as Postgres renders it."""
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                """
                SELECT conname, pg_get_constraintdef(oid)
                  FROM pg_constraint
                 WHERE conrelid = 'coord.verification_runs'::regclass
                """
            )
        ).all()
    return {str(name): str(definition) for name, definition in rows}


def _table_comment(engine: Engine) -> object:
    return scalar(
        engine,
        "SELECT obj_description('coord.verification_runs'::regclass, 'pg_class')",
    )


def _test_verify_count(engine: Engine) -> int:
    count = scalar(
        engine,
        "SELECT count(*) FROM coord.verification_runs WHERE wrapper = 'test-verify'",
    )
    assert isinstance(count, int)
    return count


_needs_pg = pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason=(
        "Postgres not reachable at the conftest URL. CI provisions a "
        "postgres service; locally, set QONTINUI_TEST_PG=host:port (or "
        "QONTINUI_TEST_PG_DSN), because conftest.py derives DATABASE_URL "
        "from them and overwrites a hand-set one."
    ),
)


@_needs_pg
def test_wrapper_check_admits_test_verify_and_nothing_else_moves() -> None:
    """Before/after vocabulary, untouched siblings, guarded downgrade."""
    root = backend_root()

    with ephemeral_database(admin_database_url(), "vrwatv_test") as (engine, url):
        # 1. Parent: the two-wrapper CHECK refuses test-verify.
        run_alembic(root, url, "upgrade", _PARENT_REVISION_ID)
        before = _constraints(engine)
        table_comment_before = _table_comment(engine)
        assert table_comment_before == (
            "One row per Rust verification-wrapper invocation (cargo-guard.sh / "
            "cargo-verify.sh) and how it ended. Owned by coord; append-only."
        )
        _accepted(engine, _row("cargo-verify", sub="test"))
        _refused(engine, _row("test-verify"))

        # 2. Apply: all three accepted, any other word still refused.
        run_alembic(root, url, "upgrade", _REVISION_ID)
        for wrapper in _WRAPPERS_AFTER:
            _accepted(engine, _row(wrapper))
        _refused(engine, _row("cargo"))
        _refused(engine, _row("pytest"))
        comment = column_comment(engine, "verification_runs", "wrapper")
        assert comment is not None and "test-verify" in comment
        table_comment = _table_comment(engine)
        assert isinstance(table_comment, str) and "test-verify.sh" in table_comment
        assert "Rust" not in table_comment

        # 3. Only the wrapper CHECK changed.
        after = _constraints(engine)
        assert set(after) == set(before)
        for name, definition in before.items():
            if name != _CHECK_WRAPPER:
                assert after[name] == definition, f"{name} moved"
        assert "test-verify" not in before[_CHECK_WRAPPER]
        assert "test-verify" in after[_CHECK_WRAPPER]

        # 4a. Downgrade refuses while a test-verify row exists - and leaves
        #     both the row and the widened CHECK in place.
        assert _test_verify_count(engine) == 1
        refusal = run_alembic(
            root, url, "downgrade", _PARENT_REVISION_ID, expect_success=False
        )
        # The rendered count appears only if the RAISE fired: SQLAlchemy echoes
        # the failing SQL, which holds the message with a bare "%".
        assert "1 coord.verification_runs row(s)" in refusal.stderr, refusal.stderr
        assert scalar(engine, "SELECT version_num FROM alembic_version") == _REVISION_ID
        assert _test_verify_count(engine) == 1
        assert _constraints(engine)[_CHECK_WRAPPER] == after[_CHECK_WRAPPER]

        # 4b. With none left, the downgrade restores the parent's CHECK.
        with engine.begin() as conn:
            conn.execute(
                text(
                    "DELETE FROM coord.verification_runs WHERE wrapper = 'test-verify'"
                )
            )
        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        assert _constraints(engine) == before
        assert column_comment(engine, "verification_runs", "wrapper") is None
        assert _table_comment(engine) == table_comment_before
        _refused(engine, _row("test-verify"))


@_needs_pg
def test_re_executing_upgrade_over_an_applied_schema_is_a_no_op() -> None:
    """Stamp back to the parent WITHOUT downgrade, upgrade again: the CHECK
    is dropped and re-added identically and existing rows are kept."""
    root = backend_root()
    with ephemeral_database(admin_database_url(), "vrwatv_rerun") as (engine, url):
        run_alembic(root, url, "upgrade", _REVISION_ID)
        kept = _row("test-verify")
        _accepted(engine, kept)
        constraints_before = _constraints(engine)

        run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert scalar(engine, "SELECT version_num FROM alembic_version") == _REVISION_ID

        assert _constraints(engine) == constraints_before
        assert (
            scalar(
                engine,
                "SELECT count(*) FROM coord.verification_runs WHERE client_run_id = :crid",
                crid=kept["crid"],
            )
            == 1
        )
