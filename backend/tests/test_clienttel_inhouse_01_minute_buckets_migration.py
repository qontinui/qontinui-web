"""Behaviour test for the ``clienttel_inhouse_01_minute_buckets`` revision.

Pins the reversible shape of the client-telemetry bucket table (plan
``2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry``,
Phase 5):

1. **Upgrade** creates ``web.client_telemetry_minute_buckets`` with its named
   primary key over the bucket and every dimension, the kind CHECK and the
   ``(surface, origin, bucket_start)`` index; the store's own upsert lands
   twice on one row.
2. **Downgrade** drops the table and its index.
3. **Upgrade again** succeeds on the downgraded database.

Substrate comes from ``_alembic_harness``: an ephemeral database inside the
test Postgres, skipped when none is reachable.
"""

from __future__ import annotations

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.exc import IntegrityError

from app.services import client_telemetry_store as store
from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    declared_parent_revision_id,
    ephemeral_database,
    run_alembic,
    table_exists,
)

_REVISION_ID = "clienttel_inhouse_01_minute_buckets"
_REVISION_FILENAME = "clienttel_inhouse_01_minute_buckets.py"
_SCHEMA = "web"
_TABLE = "client_telemetry_minute_buckets"
_PRIMARY_KEY = [
    "bucket_start",
    "surface",
    "origin",
    "release",
    "kind",
    "route_template",
    "request_host",
    "failure_class",
    "vital_name",
    "vital_rating",
    "session_hash",
]


def _parent_revision_id() -> str:
    source = (backend_root() / "alembic" / "versions" / _REVISION_FILENAME).read_text(
        encoding="utf-8"
    )
    return declared_parent_revision_id(source, _REVISION_FILENAME)


def _columns(engine: Engine) -> dict[str, tuple[str, str, str | None]]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT column_name, data_type, is_nullable, column_default "
                "FROM information_schema.columns "
                "WHERE table_schema = :s AND table_name = :t"
            ),
            {"s": _SCHEMA, "t": _TABLE},
        )
        return {row[0]: (row[1], row[2], row[3]) for row in rows}


def _primary_key(engine: Engine) -> tuple[str | None, list[str]]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT tc.constraint_name, kcu.column_name "
                "FROM information_schema.table_constraints tc "
                "JOIN information_schema.key_column_usage kcu "
                "  ON kcu.constraint_name = tc.constraint_name "
                " AND kcu.table_schema = tc.table_schema "
                "WHERE tc.table_schema = :s AND tc.table_name = :t "
                "  AND tc.constraint_type = 'PRIMARY KEY' "
                "ORDER BY kcu.ordinal_position"
            ),
            {"s": _SCHEMA, "t": _TABLE},
        ).all()
    names = {row[0] for row in rows}
    return (names.pop() if len(names) == 1 else None), [row[1] for row in rows]


def _index_definition(engine: Engine) -> str | None:
    with engine.connect() as conn:
        return conn.execute(
            text(
                "SELECT indexdef FROM pg_indexes "
                "WHERE schemaname = :s AND indexname = :i"
            ),
            {
                "s": _SCHEMA,
                "i": "ix_client_telemetry_minute_buckets_surface_origin_bucket",
            },
        ).scalar_one_or_none()


def _upsert_page_view(conn: Connection) -> None:
    """The store's own statement, so the migration and the SQL that writes to
    it cannot drift apart unnoticed."""
    event = store.BucketEvent(
        kind="page_view",
        surface="web",
        origin="https://qontinui.io",
        release="rel-1",
        route_template="/",
        request_host="",
        failure_class="",
        vital_name="",
        vital_rating="",
        session_hash="0000000a",
        count=1,
        sample_rate=0.5,
    )
    conn.execute(store.UPSERT_SQL, store.upsert_parameters(event))


@pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason=(
        "Postgres not reachable at the conftest URL. CI provisions a "
        "postgres service; locally, point QONTINUI_TEST_PG_DSN at a throwaway Postgres "
        "before running this test."
    ),
)
def test_clienttel_inhouse_01_upgrades_downgrades_and_upgrades_again() -> None:
    root = backend_root()
    with ephemeral_database(admin_database_url(), "clienttel01_test") as (engine, url):
        run_alembic(root, url, "upgrade", _parent_revision_id())
        assert not table_exists(engine, _SCHEMA, _TABLE)

        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert table_exists(engine, _SCHEMA, _TABLE)
        columns = _columns(engine)
        assert set(columns) == {*_PRIMARY_KEY, "event_count", "weight"}
        assert columns["bucket_start"][:2] == ("timestamp with time zone", "NO")
        assert columns["event_count"][:2] == ("integer", "NO")
        assert columns["weight"][:2] == ("double precision", "NO")
        for blank_default in (
            "surface",
            "origin",
            "release",
            "route_template",
            "request_host",
            "failure_class",
            "vital_name",
            "vital_rating",
        ):
            data_type, nullable, default = columns[blank_default]
            assert (data_type, nullable) == ("text", "NO"), blank_default
            assert default is not None and default.startswith("''"), blank_default
        assert _primary_key(engine) == (
            "pk_client_telemetry_minute_buckets",
            _PRIMARY_KEY,
        )
        index = _index_definition(engine)
        assert index is not None and "(surface, origin, bucket_start)" in index

        with pytest.raises(IntegrityError):
            with engine.begin() as conn:
                conn.execute(
                    text(
                        f"INSERT INTO {store.TABLE} "
                        "(bucket_start, kind, session_hash, event_count, weight) "
                        "VALUES (now(), 'page_load', '0000000a', 1, 1)"
                    )
                )

        # One transaction, so one now(): the bucket is the receive minute, and
        # two commits straddling a minute boundary would make two rows.
        with engine.begin() as conn:
            _upsert_page_view(conn)
            _upsert_page_view(conn)
        with engine.connect() as conn:
            rows = conn.execute(
                text(f"SELECT event_count, weight FROM {store.TABLE}")
            ).all()
        assert [tuple(row) for row in rows] == [(2, 4.0)]

        run_alembic(root, url, "downgrade", _parent_revision_id())
        assert not table_exists(engine, _SCHEMA, _TABLE)
        assert _index_definition(engine) is None

        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert table_exists(engine, _SCHEMA, _TABLE)
        assert _primary_key(engine)[0] == "pk_client_telemetry_minute_buckets"
