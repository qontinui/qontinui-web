"""Behaviour test for the ``coord_subprojects_06_rehome_undo_indexes`` revision.

The revision adds two btree indexes on ``coord.subproject_members`` for
qontinui-coord ``subprojects::store::REHOME_UNDO_SELECT_SQL`` (plan
``2026-12-16-devops-subprojects-reconciler-rehome-undo-read-times-out-every-tick``)::

    idx_subproject_members_rehome_live_session  (tenant_id, id)
        WHERE added_by = 'reconciler:rehome' AND removed_at IS NULL
          AND member_kind = 'session'
    idx_subproject_members_session_added        (tenant_id, agent_session_id, added_at)

An index the planner declines to use is not a fix, so the contract pinned here
is the plan of the ``rm`` access paths the read uses, not only the DDL. The
EXPLAINs below pin those access paths only, as a PROXY: they are not the full
``undo_page_sql`` / ``undo_count_sql`` plans, whose join order on the current
coord SQL drives from ``coord.subprojects`` (the outer-scan benefit depends on
the coord restructure that drives the read from the ``rm`` candidates).

What is asserted
================

Source-level (never skip):

1. ``down_revision`` is the pinned parent.

Live (skip without a reachable Postgres; a skip proves nothing — set
``QONTINUI_TEST_PG_DSN`` to an admin URL of a test Postgres):

2. At the parent revision neither index exists.
3. After upgrade both exist, are VALID, non-unique btrees, with the intended
   keys and predicate (none on the session index: it must cover REMOVED rows).
4. Over a fixture shaped like production (many live session members, few
   ``reconciler:rehome`` candidates, many removed rows), the planner picks each
   index on its own costs (no ``enable_*`` override): the outer keyset candidate
   scan rides the partial index, and the ``u_later`` probe — which reads removed
   rows too — rides the session index.
5. Downgrade removes both indexes and keeps every row; re-upgrade restores them.
"""

from __future__ import annotations

import uuid
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine

from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    declared_parent_revision_id,
    ephemeral_database,
    index_definition,
    index_exists,
    index_state,
    run_alembic,
)

_REVISION_ID = "coord_subprojects_06_rehome_undo_indexes"
_PARENT_REVISION_ID = "spawnprec_01_agent_logs_precedence_index"
_REVISION_FILE = (
    Path(__file__).resolve().parent.parent
    / "alembic"
    / "versions"
    / "coord_subprojects_06_rehome_undo_indexes.py"
)

_REHOME_INDEX = "idx_subproject_members_rehome_live_session"
_SESSION_INDEX = "idx_subproject_members_session_added"

# REHOME_UNDO_SELECT_SQL's outer driving filter and keyset page.
_CANDIDATE_PAGE_SQL = """
    SELECT rm.id FROM coord.subproject_members rm
     WHERE rm.removed_at IS NULL AND rm.member_kind = 'session'
       AND rm.added_by = 'reconciler:rehome'
       AND (rm.tenant_id, rm.id) > (CAST(:tenant AS uuid), CAST(:after AS uuid))
     ORDER BY rm.tenant_id, rm.id
     LIMIT 50
"""

# REHOME_UNDO_SELECT_SQL's u_later anti-join probe, for one candidate row.
_U_LATER_SQL = """
    SELECT 1 FROM coord.subproject_members u_later
     WHERE u_later.tenant_id = :tenant
       AND u_later.agent_session_id = :sid
       AND u_later.id <> :id
       AND u_later.added_at > :added_at
"""

_LIVE_SESSIONS = 3000
_REHOME_CANDIDATES = 30
_REMOVED_PER_SESSION = 2
_TOTAL_ROWS = _LIVE_SESSIONS * (1 + _REMOVED_PER_SESSION)


def test_down_revision_is_the_pinned_parent() -> None:
    """Re-pointing the parent without updating this pin is a fork risk."""
    source = _REVISION_FILE.read_text(encoding="utf-8")
    assert declared_parent_revision_id(source, _REVISION_ID) == _PARENT_REVISION_ID


def _plan_for(engine: Engine, sql: str, params: dict[str, object]) -> str:
    """EXPLAIN ``sql`` with the planner's own costs — no ``enable_*`` overrides."""
    with engine.connect() as conn:
        rows = conn.execute(text(f"EXPLAIN {sql}"), params).all()
    return "\n".join(str(r[0]) for r in rows)


def _seed(engine: Engine, tenant: uuid.UUID) -> None:
    """One subproject; per session one live member and older removed members.

    ``_REHOME_CANDIDATES`` of the live rows are ``reconciler:rehome`` — the
    production shape, where the candidates are a small slice of live members
    and removed rows are numerous.
    """
    with engine.begin() as conn:
        subproject = conn.execute(
            text(
                """
                INSERT INTO coord.subprojects (tenant_id, slug, title, origin)
                VALUES (:t, 'rehome-undo-idx', 'rehome undo idx', 'autonomous')
                RETURNING id
                """
            ),
            {"t": tenant},
        ).scalar_one()
        conn.execute(
            text(
                """
                INSERT INTO coord.subproject_members
                    (tenant_id, subproject_id, member_kind, agent_session_id,
                     joined_via, added_at, added_by, removed_at)
                WITH s AS MATERIALIZED (
                    SELECT gen_random_uuid() AS sid FROM generate_series(1, :n)
                )
                SELECT :t, :sp, 'session', s.sid, 'auto_attach',
                       now() - make_interval(hours => r.k + 1),
                       'reconciler:attach',
                       now() - make_interval(hours => r.k)
                  FROM s
                 CROSS JOIN generate_series(1, :removed) AS r(k)
                """
            ),
            {
                "t": tenant,
                "sp": subproject,
                "n": _LIVE_SESSIONS,
                "removed": _REMOVED_PER_SESSION,
            },
        )
        # One live row per session seen above, a few of them rehome candidates.
        conn.execute(
            text(
                """
                INSERT INTO coord.subproject_members
                    (tenant_id, subproject_id, member_kind, agent_session_id,
                     joined_via, added_by)
                SELECT :t, :sp, 'session', d.sid, 'auto_attach',
                       CASE WHEN row_number() OVER (ORDER BY d.sid) <= :cand
                            THEN 'reconciler:rehome' ELSE 'reconciler:attach' END
                  FROM (SELECT DISTINCT agent_session_id AS sid
                          FROM coord.subproject_members) AS d
                """
            ),
            {"t": tenant, "sp": subproject, "cand": _REHOME_CANDIDATES},
        )
        conn.execute(text("ANALYZE coord.subproject_members"))


def _assert_indexes_as_intended(engine: Engine) -> None:
    """Both indexes exist, are VALID, non-unique btrees with the intended shape."""
    for name, expected_keys, expected_predicate in (
        (
            _REHOME_INDEX,
            "(tenant_id, id)",
            "((added_by = 'reconciler:rehome'::text) AND (removed_at IS NULL) "
            "AND (member_kind = 'session'::text))",
        ),
        (_SESSION_INDEX, "(tenant_id, agent_session_id, added_at)", ""),
    ):
        assert index_exists(engine, name), name
        valid, unique, predicate = index_state(engine, name)
        assert valid, f"{name} must be VALID, not a skipped invalid leftover"
        assert not unique, name
        assert predicate == expected_predicate, (name, predicate)
        definition = index_definition(engine, name)
        assert "USING btree" in definition, definition
        assert expected_keys in definition, definition


@pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason=(
        "Postgres not reachable at the conftest URL. CI provisions a "
        "postgres service; locally, bring up a backend Postgres before "
        "running this test."
    ),
)
def test_coord_subprojects_06_indexes_serve_the_rehome_undo_read() -> None:
    """Build both indexes; prove each access path of the undo read rides one."""
    root = backend_root()

    with ephemeral_database(admin_database_url(), "coord_subprojects_06_test") as (
        engine,
        url,
    ):
        # 2. Parent revision: neither index exists.
        run_alembic(root, url, "upgrade", _PARENT_REVISION_ID)
        assert not index_exists(engine, _REHOME_INDEX)
        assert not index_exists(engine, _SESSION_INDEX)

        tenant = uuid.uuid4()
        _seed(engine, tenant)

        # 3. Upgrade: both exist, valid, btree, with the intended shape.
        run_alembic(root, url, "upgrade", _REVISION_ID)
        _assert_indexes_as_intended(engine)
        with engine.begin() as conn:
            conn.execute(text("ANALYZE coord.subproject_members"))
            candidate = conn.execute(
                text(
                    """
                    SELECT id, agent_session_id, added_at
                      FROM coord.subproject_members
                     WHERE added_by = 'reconciler:rehome' AND removed_at IS NULL
                     ORDER BY id LIMIT 1
                    """
                )
            ).one()
            page = (
                conn.execute(
                    text(_CANDIDATE_PAGE_SQL),
                    {"tenant": str(tenant), "after": str(uuid.UUID(int=0))},
                )
                .scalars()
                .all()
            )
        assert len(page) == _REHOME_CANDIDATES

        # 4. Each access path is served by its index.
        page_plan = _plan_for(
            engine,
            _CANDIDATE_PAGE_SQL,
            {"tenant": str(tenant), "after": str(uuid.UUID(int=0))},
        )
        assert _REHOME_INDEX in page_plan, (
            f"the candidate page must ride {_REHOME_INDEX}:\n{page_plan}"
        )
        u_later_plan = _plan_for(
            engine,
            _U_LATER_SQL,
            {
                "tenant": tenant,
                "sid": candidate.agent_session_id,
                "id": candidate.id,
                "added_at": candidate.added_at,
            },
        )
        assert _SESSION_INDEX in u_later_plan, (
            f"the u_later probe must ride {_SESSION_INDEX}:\n{u_later_plan}"
        )

        # 5. Downgrade removes both; every row survives.
        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        assert not index_exists(engine, _REHOME_INDEX)
        assert not index_exists(engine, _SESSION_INDEX)
        with engine.connect() as conn:
            assert (
                conn.execute(
                    text("SELECT count(*) FROM coord.subproject_members")
                ).scalar()
                == _TOTAL_ROWS
            )

        # Re-apply: the round trip the migration-reversal workflow walks.
        run_alembic(root, url, "upgrade", _REVISION_ID)
        _assert_indexes_as_intended(engine)
