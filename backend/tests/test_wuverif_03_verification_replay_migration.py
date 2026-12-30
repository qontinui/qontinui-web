"""Structural and round-trip test for alembic ``wuverif_03``.

The revision adds one column, ``coord.work_unit_verifications.replay``. The
contract around it, which a passing ``upgrade`` does not show:

* it is ``jsonb``, nullable, with NO default: NULL means "never replayed", and
  ``IF NOT EXISTS`` is blind to a wrong type;
* a verdict stored before the revision survives it and keeps NULL;
* up -> down -> up leaves no residue and never touches the verdict rows;
* re-executing ``upgrade()`` over an applied schema keeps the stored value;
* the chain still has exactly one head.

The parent revision is READ from the revision, never pinned (the ``wuverif_01``
/ ``wuverif_02`` convention): ``down_revision`` is re-pointed at the merged head
at land time, and a pinned copy here would go stale on the first re-chain.

Substrate is ``_alembic_harness``: an ephemeral database inside the test
Postgres, skipped when none is reachable. A skip proves nothing — point it at a
live instance with ``QONTINUI_TEST_PG=host:port`` (NOT ``DATABASE_URL``, which
``conftest.py`` overwrites at import time).
"""

from __future__ import annotations

import uuid
from pathlib import Path

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import text
from sqlalchemy.engine import Engine

from tests._alembic_harness import (
    admin_database_url,
    assert_nullable_add_only,
    backend_root,
    can_connect,
    column_comment,
    column_info,
    ephemeral_database,
    load_revision_module,
    recorded_sql,
    run_alembic,
    scalar,
)

_REVISION_ID = "wuverif_03"
_REVISION_FILENAME = "wuverif_03_verification_replay.py"

_SCHEMA = "coord"
_TABLE = "work_unit_verifications"
_COLUMN = "replay"
_LOCK_BOUND = "SET LOCAL lock_timeout = '3s'"

_TENANT = uuid.UUID("00000000-0000-4000-8000-000000000003")

_needs_pg = pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason=(
        "test Postgres unreachable via DATABASE_URL (under pytest, conftest.py "
        "derives DATABASE_URL from QONTINUI_TEST_PG=host:port, so set that)"
    ),
)


# ---------------------------------------------------------------------------
# source checks — no database, never skip
# ---------------------------------------------------------------------------


def _revision_path() -> Path:
    return backend_root() / "alembic" / "versions" / _REVISION_FILENAME


def _declared_parent() -> str:
    """The parent this revision currently names — READ, never pinned."""
    module = load_revision_module(_revision_path(), f"_test_{_REVISION_ID}")
    assert module.revision == _REVISION_ID
    parent = module.down_revision
    assert isinstance(parent, str) and parent, (
        f"down_revision is {parent!r}; this revision takes exactly one parent, "
        "named as a plain string (a tuple would make it a merge revision)"
    )
    return parent


def test_the_revision_takes_exactly_one_parent() -> None:
    _declared_parent()


def test_the_chain_has_one_head_and_this_revision_is_on_it() -> None:
    """One head, and walking down from it reaches this revision.

    Asserting the head IS this revision would break the day a later revision
    lands on top; asserting it is an ANCESTOR of the one head stays true and
    still catches a fork (two heads) or an orphaned revision (not reachable).
    """
    config = Config(str(backend_root() / "alembic.ini"))
    config.set_main_option("script_location", str(backend_root() / "alembic"))
    script = ScriptDirectory.from_config(config)
    heads = script.get_heads()
    assert len(heads) == 1, f"alembic has {len(heads)} heads: {sorted(heads)}"
    walked = [rev.revision for rev in script.walk_revisions("base", heads[0])]
    assert _REVISION_ID in walked, (
        f"{_REVISION_ID} is not an ancestor of the single head {heads[0]}"
    )


def test_upgrade_is_one_lock_bounded_nullable_add(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    module = load_revision_module(_revision_path(), f"_test_{_REVISION_ID}_sql")
    statements = recorded_sql(module, "upgrade", monkeypatch)
    # The bound must come first, or the ALTER waits on its lock without it.
    assert statements[0] == _LOCK_BOUND
    assert_nullable_add_only(statements[1:], _SCHEMA, _TABLE)


# ---------------------------------------------------------------------------
# live database
# ---------------------------------------------------------------------------


def _seed_verification(engine: Engine, slug: str) -> uuid.UUID:
    """A shipped work unit and one ``survived`` verdict on it; returns the verdict.

    Names no ``replay``, so it is the INSERT a coord predating the column sends.
    """
    with engine.begin() as conn:
        unit = conn.execute(
            text(
                "INSERT INTO coord.work_units (slug, tenant_id, status, title) "
                "VALUES (:slug, :tenant, 'shipped', :title) RETURNING id"
            ),
            {"slug": slug, "tenant": _TENANT, "title": slug},
        ).scalar_one()
        verdict = conn.execute(
            text(
                "INSERT INTO coord.work_unit_verifications ("
                "tenant_id, work_unit_id, verdict, criteria, verified_against, "
                "independence, verifier_session_id, author_sessions, "
                "author_resolution, selection, effective_rate_bp"
                ") VALUES ("
                ":tenant, :unit, 'survived', CAST('[]' AS JSONB), "
                "CAST('{}' AS JSONB), CAST('{}' AS JSONB), :session, "
                "CAST(:authors AS UUID[]), 'disjoint', 'sampled', 500"
                ") RETURNING id"
            ),
            {
                "tenant": _TENANT,
                "unit": unit,
                "session": uuid.uuid4(),
                "authors": [uuid.uuid4()],
            },
        ).scalar_one()
    assert isinstance(verdict, uuid.UUID)
    return verdict


def _replay_is_null(engine: Engine, verdict: uuid.UUID) -> object:
    return scalar(
        engine,
        "SELECT replay IS NULL FROM coord.work_unit_verifications WHERE id = :id",
        id=verdict,
    )


def _store_replay(engine: Engine, verdict: uuid.UUID) -> None:
    replay = '{"p1": {"resolution": "unchanged", "at": "2026-12-30T00:00:00Z"}}'
    with engine.begin() as conn:
        conn.execute(
            text(
                "UPDATE coord.work_unit_verifications "
                "SET replay = CAST(:replay AS JSONB) WHERE id = :id"
            ),
            {"id": verdict, "replay": replay},
        )


def _stored_resolution(engine: Engine, verdict: uuid.UUID) -> object:
    return scalar(
        engine,
        "SELECT replay #>> '{p1,resolution}' "
        "FROM coord.work_unit_verifications WHERE id = :id",
        id=verdict,
    )


@_needs_pg
def test_up_down_up_leaves_no_residue_and_keeps_the_verdicts() -> None:
    parent = _declared_parent()
    with ephemeral_database(admin_database_url(), "wuverif03_rt") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", parent)
        assert column_info(engine, _TABLE, _COLUMN) is None
        before = _seed_verification(engine, "wuverif03-before")

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        assert column_info(engine, _TABLE, _COLUMN) == ("jsonb", "YES", None)
        comment = column_comment(engine, _TABLE, _COLUMN)
        assert comment is not None and "NULL = never replayed" in comment
        # Neither the row that predates the column nor one that does not name
        # it reads as replayed.
        after = _seed_verification(engine, "wuverif03-after")
        assert _replay_is_null(engine, before) is True
        assert _replay_is_null(engine, after) is True
        _store_replay(engine, after)
        assert _stored_resolution(engine, after) == "unchanged"

        run_alembic(backend_root(), db_url, "downgrade", "-1")
        assert scalar(engine, "SELECT version_num FROM alembic_version") == parent
        assert column_info(engine, _TABLE, _COLUMN) is None
        assert (
            scalar(
                engine,
                "SELECT count(*) FROM coord.work_unit_verifications "
                "WHERE tenant_id = :tenant",
                tenant=_TENANT,
            )
            == 2
        ), "downgrade() must drop its own column, never a verdict"

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        assert column_info(engine, _TABLE, _COLUMN) == ("jsonb", "YES", None)
        assert _replay_is_null(engine, after) is True


@_needs_pg
def test_re_executing_upgrade_over_an_applied_schema_is_a_no_op() -> None:
    parent = _declared_parent()
    with ephemeral_database(admin_database_url(), "wuverif03_rerun") as (
        engine,
        db_url,
    ):
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        verdict = _seed_verification(engine, "wuverif03-rerun")
        _store_replay(engine, verdict)

        # Stamp back WITHOUT running downgrade(), so the next upgrade genuinely
        # re-executes this revision's upgrade() body over the live column.
        run_alembic(backend_root(), db_url, "stamp", parent)
        assert scalar(engine, "SELECT version_num FROM alembic_version") == parent
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        assert scalar(engine, "SELECT version_num FROM alembic_version") == _REVISION_ID

        assert _stored_resolution(engine, verdict) == "unchanged"
        assert column_info(engine, _TABLE, _COLUMN) == ("jsonb", "YES", None)
