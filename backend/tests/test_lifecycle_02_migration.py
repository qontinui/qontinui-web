"""``lifecycle_02_session_message_leases_tenant_fk``: a lease cascades with its tenant.

Phase 26 step (2) of plan ``2026-10-28-one-session-lifecycle-authority``.
These tests pin the following:

1. The key is ``ON DELETE CASCADE`` and validated after the upgrade.
2. Behaviour as well as declaration. Before the upgrade, deleting a tenant
   leaves its session-scope lease behind as an orphan. The upgrade removes that
   orphan and keeps every lease whose tenant exists. After the upgrade,
   deleting a tenant takes its session-scope leases with it, and the leases of
   the other tenants survive.
3. A CASCADE key left ``NOT VALID`` by an interrupted run is validated on the
   retry.
4. A tenant key of any other shape refuses the upgrade before it writes.
5. A second run changes nothing. A downgrade drops the key and a re-upgrade
   restores it.

Substrate comes from ``_alembic_harness``: an ephemeral database inside the
test Postgres, skipped when none is reachable (set ``QONTINUI_TEST_PG_DSN``).
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine

from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    declared_parent_revision_id,
    ephemeral_database,
    load_revision_module,
    run_alembic,
)

_REVISION_ID = "lifecycle_02_session_message_leases_tenant_fk"
_REVISION_FILENAME = "lifecycle_02_session_message_leases_tenant_fk.py"
_KEY = "session_message_leases_tenant_id_fkey"
_CASCADE = (
    "FOREIGN KEY (tenant_id) REFERENCES coord.tenants(tenant_id) ON DELETE CASCADE"
)
_EXPIRES = datetime(2099, 1, 1, tzinfo=UTC)


def _revision_path() -> Path:
    return backend_root() / "alembic" / "versions" / _REVISION_FILENAME


# Parsed at runtime, never hardcoded: coord re-points ``down_revision`` at land.
_PARENT_REVISION_ID = declared_parent_revision_id(
    _revision_path().read_text(encoding="utf-8"), _REVISION_FILENAME
)


def test_the_executed_ddl_names_the_key_and_the_cascade() -> None:
    module = load_revision_module(_revision_path(), "_rev_lifecycle_02")
    assert module.revision == _REVISION_ID
    assert module.KEY_NAME == _KEY
    assert f"ADD CONSTRAINT {_KEY} {_CASCADE} NOT VALID" in module.ADD_KEY_SQL
    assert module.VALIDATE_KEY_SQL.endswith(f"VALIDATE CONSTRAINT {_KEY}")
    assert module.DROP_KEY_SQL.endswith(f"DROP CONSTRAINT IF EXISTS {_KEY}")


def _admin_url_or_skip() -> str:
    url = admin_database_url()
    if not can_connect(url):
        pytest.skip(f"no reachable Postgres at {url}; set QONTINUI_TEST_PG_DSN")
    return url


def _exec(engine: Engine, sql: str, params: dict[str, Any] | None = None) -> Any:
    with engine.begin() as conn:
        return conn.execute(text(sql), params or {})


def _tenant_keys(engine: Engine) -> list[tuple[str, str, bool]]:
    rows = _exec(
        engine,
        """
        SELECT c.conname, pg_get_constraintdef(c.oid), c.convalidated
          FROM pg_constraint c
         WHERE c.conrelid = 'coord.session_message_leases'::regclass
           AND c.contype = 'f'
           AND c.confrelid = 'coord.tenants'::regclass
        """,
    ).fetchall()
    return [(r[0], r[1], r[2]) for r in rows]


def _insert_tenant(engine: Engine) -> uuid.UUID:
    tenant = uuid.uuid4()
    _exec(
        engine,
        "INSERT INTO coord.tenants (tenant_id, slug, display_name) "
        "VALUES (:t, :s, 'lifecycle_02 test tenant')",
        {"t": tenant, "s": f"lifecycle02-{tenant.hex[:8]}"},
    )
    return tenant


def _session_lease(engine: Engine, tenant: uuid.UUID) -> uuid.UUID:
    lease_id: uuid.UUID = _exec(
        engine,
        """
        INSERT INTO coord.session_message_leases
            (tenant_id, session_id, holder, scope, expires_at)
        VALUES (:t, :s, 'device:test', 'session', :e)
        RETURNING lease_id
        """,
        {"t": tenant, "s": uuid.uuid4(), "e": _EXPIRES},
    ).scalar_one()
    return lease_id


def _lease_ids(engine: Engine) -> set[uuid.UUID]:
    rows = _exec(engine, "SELECT lease_id FROM coord.session_message_leases")
    return {r[0] for r in rows.fetchall()}


def _delete_tenant(engine: Engine, tenant: uuid.UUID) -> None:
    _exec(engine, "DELETE FROM coord.tenants WHERE tenant_id = :t", {"t": tenant})


def test_orphans_are_removed_and_a_tenant_delete_cascades_after() -> None:
    admin_url = _admin_url_or_skip()
    root = backend_root()
    with ephemeral_database(admin_url, "lifecycle02") as (engine, db_url):
        run_alembic(root, db_url, "upgrade", _PARENT_REVISION_ID)
        assert _tenant_keys(engine) == []

        # Before: a deleted tenant leaves its session-scope lease behind.
        gone = _insert_tenant(engine)
        orphan = _session_lease(engine, gone)
        _delete_tenant(engine, gone)
        assert orphan in _lease_ids(engine)

        kept_tenant = _insert_tenant(engine)
        other_tenant = _insert_tenant(engine)
        kept = _session_lease(engine, kept_tenant)
        other = _session_lease(engine, other_tenant)

        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        assert _tenant_keys(engine) == [(_KEY, _CASCADE, True)]
        assert _lease_ids(engine) == {kept, other}

        # After: the delete takes that tenant's leases and only those.
        _delete_tenant(engine, kept_tenant)
        assert _lease_ids(engine) == {other}

        # Second run: unchanged.
        run_alembic(root, db_url, "stamp", _PARENT_REVISION_ID)
        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        assert _tenant_keys(engine) == [(_KEY, _CASCADE, True)]
        assert _lease_ids(engine) == {other}

        # Down drops the key; re-up restores it.
        run_alembic(root, db_url, "downgrade", _PARENT_REVISION_ID)
        assert _tenant_keys(engine) == []
        assert _lease_ids(engine) == {other}
        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        assert _tenant_keys(engine) == [(_KEY, _CASCADE, True)]


def _orphan_lease(engine: Engine) -> uuid.UUID:
    """A session-scope lease whose tenant is gone (possible before the key)."""
    tenant = _insert_tenant(engine)
    lease = _session_lease(engine, tenant)
    _delete_tenant(engine, tenant)
    return lease


def test_a_cascade_key_left_not_valid_with_an_orphan_is_finished_on_the_retry() -> None:
    """The interrupted-run state: key added NOT VALID while an orphan exists."""
    admin_url = _admin_url_or_skip()
    root = backend_root()
    with ephemeral_database(admin_url, "lifecycle02nv") as (engine, db_url):
        run_alembic(root, db_url, "upgrade", _PARENT_REVISION_ID)
        orphan = _orphan_lease(engine)
        live = _session_lease(engine, _insert_tenant(engine))
        _exec(
            engine,
            f"ALTER TABLE coord.session_message_leases ADD CONSTRAINT {_KEY} "
            f"{_CASCADE} NOT VALID",
        )
        assert _tenant_keys(engine) == [(_KEY, _CASCADE + " NOT VALID", False)]
        assert orphan in _lease_ids(engine)
        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        assert _tenant_keys(engine) == [(_KEY, _CASCADE, True)]
        assert _lease_ids(engine) == {live}


@pytest.mark.parametrize(
    ("name", "definition"),
    [
        # another action
        (_KEY, "FOREIGN KEY (tenant_id) REFERENCES coord.tenants(tenant_id)"),
        # the right delete action, but it also cascades updates
        (
            _KEY,
            "FOREIGN KEY (tenant_id) REFERENCES coord.tenants(tenant_id) "
            "ON UPDATE CASCADE ON DELETE CASCADE",
        ),
        # the right action under another name
        ("leases_tenant_cascade_other_name", _CASCADE),
    ],
)
def test_a_tenant_key_this_revision_never_measured_refuses_before_it_writes(
    name: str, definition: str
) -> None:
    admin_url = _admin_url_or_skip()
    root = backend_root()
    with ephemeral_database(admin_url, "lifecycle02odd") as (engine, db_url):
        run_alembic(root, db_url, "upgrade", _PARENT_REVISION_ID)
        orphan = _orphan_lease(engine)
        _exec(
            engine,
            f"ALTER TABLE coord.session_message_leases ADD CONSTRAINT {name} "
            f"{definition} NOT VALID",
        )
        result = run_alembic(
            root, db_url, "upgrade", _REVISION_ID, expect_success=False
        )
        assert result.returncode != 0
        assert "never measured" in result.stderr + result.stdout
        assert _tenant_keys(engine) == [(name, definition + " NOT VALID", False)]
        # Refused before the delete: the orphan is still there.
        assert orphan in _lease_ids(engine)
