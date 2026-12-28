"""Behaviour tests for ``bizclient_02``, the web half of the client portal.

The revision runs for real, in a throwaway database inside the test Postgres
(``_alembic_harness``). One module-scoped database is taken to the parent, then to
the revision. Each ordinary test writes in a transaction it rolls back. The tests
that downgrade commit their rows, clean them up, and leave the database at the
revision again.

Every refusal is asserted by its SQLSTATE and the constraint that raised it, so a
row refused for some other reason does not pass.
"""

from __future__ import annotations

import itertools
import re
import uuid
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import NamedTuple

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import text
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.exc import DBAPIError

from tests._alembic_harness import (
    admin_url_or_skip,
    backend_root,
    collapsed,
    column_info,
    constraint_state,
    declared_parent_revision_id,
    ephemeral_database,
    index_definition,
    index_oid,
    index_state,
    invalidate_index,
    is_superuser,
    run_alembic,
    table_exists,
    upgrade_execute_calls,
)

_REVISION_ID = "bizclient_02"
_PATH = (
    Path(__file__).resolve().parents[1]
    / "alembic"
    / "versions"
    / "bizclient_02_workspace_schema.py"
)
# Read from the revision, so re-pointing it after another migration lands first
# needs no edit here.
_PARENT_REVISION_ID = declared_parent_revision_id(
    _PATH.read_text(encoding="utf-8"), _PATH.name
)

_CHECK = "23514"
_UNIQUE = "23505"
_FOREIGN_KEY = "23503"
_NOT_NULL = "23502"
_PASSES = (None, None)

_SECTIONS = [
    "summary",
    "objectives",
    "timeline",
    "costs",
    "team",
    "documents",
    "wiki",
    "risks",
    "diagrams",
    "slides",
]
_SHA = "a" * 64
_CHANGE_LOG_INDEX = "ix_overview_change_log_client"
_LOCK_TIMEOUT = "SET LOCAL lock_timeout = '3s'"
_JSON_COLUMNS = ("detail", "tickets", "checks", "provenance")


# --- fixtures and writers ---------------------------------------------------


class Database(NamedTuple):
    engine: Engine
    url: str
    #: Columns, constraints and indexes the revision may touch, at the parent.
    parent_catalog: frozenset[str]


@pytest.fixture(scope="module")
def database() -> Iterator[Database]:
    with ephemeral_database(admin_url_or_skip(fail_in_ci=True), "bizclient02") as (
        engine,
        url,
    ):
        run_alembic(backend_root(), url, "upgrade", _PARENT_REVISION_ID)
        parent_catalog = _catalog(engine)
        run_alembic(backend_root(), url, "upgrade", _REVISION_ID)
        yield Database(engine, url, parent_catalog)


@pytest.fixture
def conn(database: Database) -> Iterator[Connection]:
    with database.engine.connect() as connection:
        transaction = connection.begin()
        yield connection
        transaction.rollback()


def _catalog(engine: Engine) -> frozenset[str]:
    """Columns, constraints and indexes of ``overview`` and ``auth``, as text."""
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                """
                SELECT 'column ' || table_schema || '.' || table_name || '.'
                       || column_name || ' ' || data_type || ' ' || is_nullable
                       || ' ' || coalesce(column_default, '-')
                  FROM information_schema.columns
                 WHERE table_schema IN ('overview', 'auth')
                UNION ALL
                SELECT 'constraint ' || c.conrelid::regclass || ' ' || c.conname
                       || ' ' || c.convalidated || ' ' || pg_get_constraintdef(c.oid)
                  FROM pg_constraint c
                  JOIN pg_namespace n ON n.oid = c.connamespace
                 WHERE n.nspname IN ('overview', 'auth')
                UNION ALL
                SELECT 'index ' || indexdef FROM pg_indexes
                 WHERE schemaname IN ('overview', 'auth')
                """
            )
        ).scalars()
        return frozenset(rows)


def _failure(
    conn: Connection, write: Callable[[], object]
) -> tuple[str | None, str | None]:
    """``(sqlstate, constraint or column)`` raised by ``write``, else (None, None).

    Runs in a savepoint it rolls back, so the surrounding transaction stays usable
    and a write that passes leaves nothing behind.
    """
    savepoint = conn.begin_nested()
    try:
        write()
    except DBAPIError as error:
        savepoint.rollback()
        diag = error.orig.diag  # type: ignore[union-attr]
        return error.orig.pgcode, diag.constraint_name or diag.column_name  # type: ignore[union-attr]
    savepoint.rollback()
    return _PASSES


def _insert(
    conn: Connection, table: str, row: dict[str, object], key: str = "id"
) -> uuid.UUID:
    values = ", ".join(
        f"CAST(:{name} AS jsonb)" if name in _JSON_COLUMNS else f":{name}"
        for name in row
    )
    return conn.execute(
        text(
            f"INSERT INTO {table} ({', '.join(row)}) VALUES ({values}) RETURNING {key}"
        ),
        row,
    ).scalar_one()


def _user(conn: Connection, **more: object) -> uuid.UUID:
    user_id = uuid.uuid4()
    return _insert(
        conn,
        "auth.users",
        {
            "id": user_id,
            "email": f"{user_id.hex}@example.test",
            "username": user_id.hex,
            "is_active": True,
            "is_superuser": False,
            "is_verified": True,
            "is_beta": False,
            "subscription_tier": "free",
            "login_count": 0,
            "remember_me_usage_count": 0,
            "automation_streaming_enabled": False,
            "automation_sessions_used": 0,
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T00:00:00Z",
            **more,
        },
    )


def _image(conn: Connection, tenant: uuid.UUID, sha256: str = _SHA) -> str:
    _insert(
        conn,
        "web.image_assets",
        {
            "tenant_id": tenant,
            "sha256": sha256,
            "storage_key": f"image-assets/{tenant}/{sha256}",
            "mime_type": "image/png",
            "width": 1280,
            "height": 800,
            "byte_size": 10,
            "kind": "capture",
        },
    )
    return sha256


def _screen(conn: Connection, tenant: uuid.UUID, **more: object) -> uuid.UUID:
    row = {"tenant_id": tenant, "key": "home", "title": "Home", "path": "/", **more}
    return _insert(conn, "overview.screens", row)


def _capture(
    conn: Connection, tenant: uuid.UUID, screen: uuid.UUID, **more: object
) -> uuid.UUID:
    row = {
        "tenant_id": tenant,
        "screen_id": screen,
        "viewport": "desktop",
        "width": 1280,
        "height": 800,
        "frame_sha256": _SHA,
        "commit_sha": "abcdef1",
        "origin": "https://app.example.test",
        "run_id": "run-1",
        "captured_at": "2026-01-01T00:00:00Z",
        **more,
    }
    return _insert(conn, "overview.screen_captures", row)


def _intake(conn: Connection, routing: str, **more: object) -> uuid.UUID:
    row = {
        "notification_id": uuid.uuid4(),
        "tenant_id": uuid.uuid4(),
        "kind": "client_question_asked",
        "occurred_at": "2026-01-01T00:00:00Z",
        "routing": routing,
        **more,
    }
    return _insert(conn, "overview.client_event_intake", row, "notification_id")


def _delivery(
    conn: Connection, tenant: uuid.UUID, user: uuid.UUID, **more: object
) -> uuid.UUID:
    row = {
        "tenant_id": tenant,
        "source": "coord_event",
        "source_ref": "event-1",
        "kind": "client_question",
        "recipient_user_id": user,
        "channel": "push",
        "url": "qontinui://workspace/x/questions/y",
        **more,
    }
    return _insert(conn, "overview.client_deliveries", row)


def _outbox(conn: Connection, tenant: uuid.UUID, **more: object) -> uuid.UUID:
    row = {
        "tenant_id": tenant,
        "event": "file_provided",
        "ref_key": "file-1",
        "coord_state": "pending",
        "push_state": "not_applicable",
        **more,
    }
    return _insert(conn, "overview.client_event_outbox", row)


def _member(conn: Connection, tenant: uuid.UUID, **more: object) -> uuid.UUID:
    row = {
        "tenant_id": tenant,
        "email": "guest@example.test",
        "full_name": "A Guest",
        "status": "awaiting_account",
        **more,
    }
    return _insert(conn, "overview.client_invitations", row)


def _file(conn: Connection, tenant: uuid.UUID, **more: object) -> uuid.UUID:
    row = {
        "tenant_id": tenant,
        "filename": "a.txt",
        "content_type": "text/plain",
        "size_bytes": 1,
        "sha256": _SHA,
        "storage_key": "k",
        **more,
    }
    return _insert(conn, "overview.files", row)


def _page(conn: Connection, tenant: uuid.UUID, **more: object) -> uuid.UUID:
    row = {"tenant_id": tenant, "kind": "wiki", "slug": "p", "title": "P", **more}
    return _insert(conn, "overview.pages", row)


def _page_version(
    conn: Connection, tenant: uuid.UUID, page: uuid.UUID, **more: object
) -> uuid.UUID:
    row = {
        "tenant_id": tenant,
        "page_id": page,
        "version": 1,
        "title": "P",
        "body_md": "",
        **more,
    }
    return _insert(conn, "overview.page_versions", row)


def _change(conn: Connection, tenant: uuid.UUID, **more: object) -> uuid.UUID:
    row = {
        "tenant_id": tenant,
        "resource": "pages",
        "record_id": "1",
        "action": "create",
        "source": "ui",
        **more,
    }
    return _insert(conn, "overview.change_log", row)


# --- the chain and the existing tables --------------------------------------


def test_parent_is_bizclient_01() -> None:
    """One head, and ``bizclient_01`` is applied before this revision.

    It is the direct parent until another migration lands between the two.
    """
    config = Config()
    config.set_main_option("script_location", str(backend_root() / "alembic"))
    script = ScriptDirectory.from_config(config)
    heads = script.get_heads()
    assert len(heads) == 1, f"alembic has {len(heads)} heads: {sorted(heads)}"
    walked = [rev.revision for rev in script.walk_revisions("base", heads[0])]
    assert walked.index(_REVISION_ID) < walked.index("bizclient_01")
    assert script.get_revision(_REVISION_ID).down_revision == _PARENT_REVISION_ID


def test_account_scope_defaults_full_and_refuses_unknown(
    database: Database, conn: Connection
) -> None:
    user = _user(conn)
    scope = text("SELECT account_scope FROM auth.users WHERE id = :u")
    assert conn.execute(scope, {"u": user}).scalar_one() == "full"
    assert _failure(conn, lambda: _user(conn, account_scope="workspace")) == _PASSES
    assert _failure(conn, lambda: _user(conn, account_scope="client")) == (
        _CHECK,
        "ck_users_account_scope",
    )
    assert _failure(conn, lambda: _user(conn, account_scope=None)) == (
        _NOT_NULL,
        "account_scope",
    )
    state = constraint_state(
        database.engine, "users", "ck_users_account_scope", schema="auth"
    )
    assert state is not None and state.validated


def test_authorship_columns_closed(conn: Connection) -> None:
    tenant = uuid.uuid4()
    for author in ("team", "client", "agent", None):
        assert (
            _failure(conn, lambda a=author: _file(conn, tenant, uploaded_by_class=a))
            == _PASSES
        )
        assert (
            _failure(conn, lambda a=author: _change(conn, tenant, actor_class=a))
            == _PASSES
        )
    assert (
        _failure(conn, lambda: _change(conn, tenant, actor_class="system")) == _PASSES
    )
    assert _failure(conn, lambda: _change(conn, tenant, actor_class="person")) == (
        _CHECK,
        "ck_overview_change_log_actor_class",
    )
    assert _failure(conn, lambda: _file(conn, tenant, uploaded_by_class="system")) == (
        _CHECK,
        "ck_overview_files_uploaded_by_class",
    )
    page = _page(conn, tenant, created_by_class="client")
    for column in ("created_by_class", "updated_by_class"):
        row = {"slug": "q", column: "system"}
        assert _failure(conn, lambda r=row: _page(conn, tenant, **r)) == (
            _CHECK,
            f"ck_overview_pages_{column}",
        )
    for author, outcome in (
        ("client", _PASSES),
        ("system", (_CHECK, "ck_overview_page_versions_created_by_class")),
    ):
        assert (
            _failure(
                conn,
                lambda a=author: _page_version(conn, tenant, page, created_by_class=a),
            )
            == outcome
        )


def test_files_carry_no_status_columns_and_coord_request_id_is_free(
    database: Database, conn: Connection
) -> None:
    for column in ("status", "status_note", "work_ref", "resolved_capture_id"):
        assert column_info(database.engine, "files", column, "overview") is None
    tenant = uuid.uuid4()
    # No coord row has this id: nothing ties the column to coord's rows.
    file_id = _file(conn, tenant, coord_request_id=uuid.uuid4(), note="n" * 4000)
    version = text("SELECT version FROM overview.files WHERE id = :f")
    assert conn.execute(version, {"f": file_id}).scalar_one() == 1
    assert _failure(conn, lambda: _file(conn, tenant, note="n" * 4001)) == (
        _CHECK,
        "ck_overview_files_note",
    )


def test_no_overview_request_tables(database: Database) -> None:
    for table in ("client_requests", "client_request_replies"):
        assert not table_exists(database.engine, "overview", table), table


# --- screens and captures ---------------------------------------------------


def test_screen_rules(conn: Connection) -> None:
    tenant = uuid.uuid4()
    _screen(conn, tenant)
    assert _failure(conn, lambda: _screen(conn, tenant)) == (
        _UNIQUE,
        "uq_overview_screens_key",
    )
    assert _failure(conn, lambda: _screen(conn, uuid.uuid4())) == _PASSES
    for changed, constraint in (
        ({"key": "Home"}, "key"),
        ({"key": "a--b"}, "key"),
        ({"key": "a" * 81}, "key"),
        ({"key": "b", "title": ""}, "title"),
        ({"key": "b", "title": "t" * 81}, "title"),
        ({"key": "b", "path": "home"}, "path"),
        ({"key": "b", "path": "/" + "p" * 300}, "path"),
        ({"key": "b", "description": "d" * 281}, "description"),
        ({"key": "b", "sort_order": -1}, "sort_order"),
        ({"key": "b", "sort_order": 10000}, "sort_order"),
    ):
        assert _failure(conn, lambda c=changed: _screen(conn, tenant, **c)) == (
            _CHECK,
            f"ck_overview_screens_{constraint}",
        ), changed


@pytest.mark.parametrize("parent", ["capture-screen", "capture-frame"])
def test_composite_fks_refuse_another_tenants_parent(
    conn: Connection, parent: str
) -> None:
    mine, theirs = uuid.uuid4(), uuid.uuid4()
    my_screen, their_screen = _screen(conn, mine), _screen(conn, theirs)
    _image(conn, theirs)
    if parent == "capture-screen":
        _image(conn, mine)
        refused, constraint = their_screen, "fk_overview_screen_captures_screen"
        assert _failure(conn, lambda: _capture(conn, mine, my_screen)) == _PASSES
    else:
        refused, constraint = my_screen, "fk_overview_screen_captures_frame"
        assert _failure(conn, lambda: _capture(conn, theirs, their_screen)) == _PASSES
    assert _failure(conn, lambda: _capture(conn, mine, refused)) == (
        _FOREIGN_KEY,
        constraint,
    )


def test_capture_constraints(conn: Connection) -> None:
    tenant = uuid.uuid4()
    screen = _screen(conn, tenant)
    _image(conn, tenant)
    snapshot = {"snapshot_sha256": "b" * 64, "snapshot_storage_key": "s"}
    digest = {"reading_digest": "c" * 64, "reading_digest_basis": "rd-v1"}
    unknown_commit = {"commit_sha": None, "commit_sha_unknown_reason": "no build info"}

    for passes in (
        {},
        {**snapshot, **digest, "snapshot_element_count": 0},
        {"snapshot_unavailable_reason": "unsupported"},
        unknown_commit,
    ):
        assert (
            _failure(conn, lambda p=passes: _capture(conn, tenant, screen, **p))
            == _PASSES
        ), passes

    for refused, constraint in (
        ({"snapshot_sha256": "b" * 64}, "snapshot_pair"),
        ({"snapshot_storage_key": "s"}, "snapshot_pair"),
        ({**snapshot, "snapshot_sha256": "B" * 64}, "snapshot_sha256"),
        ({"snapshot_element_count": 3}, "element_count"),
        ({**snapshot, "snapshot_element_count": -1}, "element_count"),
        ({**snapshot, "snapshot_unavailable_reason": "x"}, "unavailable_reason"),
        ({"snapshot_unavailable_reason": "x" * 201}, "unavailable_reason"),
        ({"reading_digest": "c" * 64}, "reading_pair"),
        ({"reading_digest_basis": "rd-v1"}, "reading_pair"),
        ({**digest, "reading_digest": "c" * 63}, "reading_digest"),
        ({**digest, "reading_digest_basis": "r" * 41}, "reading_digest"),
        ({"commit_sha": None}, "commit_known_or_reason"),
        ({"commit_sha_unknown_reason": "x"}, "commit_known_or_reason"),
        ({"commit_sha": "xyz"}, "commit_sha"),
        ({**unknown_commit, "commit_sha_unknown_reason": "x" * 201}, "commit_reason"),
        ({"viewport": "tablet"}, "viewport"),
        ({"width": 0}, "size"),
        ({"height": 10001}, "size"),
        ({"run_id": "a b"}, "run_id"),
        ({"origin": "h" * 501}, "origin"),
    ):
        assert _failure(
            conn, lambda r=refused: _capture(conn, tenant, screen, **r)
        ) == (_CHECK, f"ck_overview_screen_captures_{constraint}"), refused

    _capture(conn, tenant, screen)
    assert _failure(conn, lambda: _capture(conn, tenant, screen)) == (
        _UNIQUE,
        "uq_overview_screen_captures_current",
    )
    for passes in ({"is_current": False}, {"viewport": "phone"}):
        assert (
            _failure(conn, lambda p=passes: _capture(conn, tenant, screen, **p))
            == _PASSES
        ), passes


def test_an_image_a_capture_shows_cannot_be_deleted(conn: Connection) -> None:
    tenant = uuid.uuid4()
    _image(conn, tenant)
    _capture(conn, tenant, _screen(conn, tenant))

    def delete(table: str) -> None:
        conn.execute(text(f"DELETE FROM {table} WHERE tenant_id = :t"), {"t": tenant})

    # RESTRICT raises foreign_key_violation before Postgres 18.
    assert _failure(conn, lambda: delete("web.image_assets"))[1] == (
        "fk_overview_screen_captures_frame"
    )
    delete("overview.screens")
    assert _failure(conn, lambda: delete("web.image_assets")) == _PASSES


# --- events and messages ----------------------------------------------------


def test_event_cursor_single_stream(conn: Connection) -> None:
    def add(**row: object) -> None:
        _insert(conn, "overview.client_event_cursors", row, "stream")

    assert _failure(conn, lambda: add(stream="another")) == (
        _CHECK,
        "ck_overview_client_event_cursors_stream",
    )
    # The first good read can be an empty page, which carries no cursor.
    add(cursor=None)
    assert _failure(conn, lambda: add(cursor="x")) == (
        _UNIQUE,
        "client_event_cursors_pkey",
    )


def test_intake_routing_closed(conn: Connection) -> None:
    for routing in (
        "routed",
        "queued_team_digest",
        "no_recipients",
        "unknown_recipients",
        "malformed_detail",
        "unknown_kind",
        "before_intake_start",
    ):
        assert _failure(conn, lambda r=routing: _intake(conn, r)) == _PASSES, routing
    assert _failure(conn, lambda: _intake(conn, "sent")) == (
        _CHECK,
        "ck_overview_client_event_intake_routing",
    )
    event = _intake(conn, "routed")
    assert _failure(conn, lambda: _intake(conn, "routed", notification_id=event)) == (
        _UNIQUE,
        "client_event_intake_pkey",
    )


def test_deliveries_status_and_unique(conn: Connection) -> None:
    tenant, user = uuid.uuid4(), _user(conn)
    for status in (
        "pending",
        "accepted",
        "failed",
        "delivered",
        "sent",
        "not_sent",
        "cancelled",
        "cancelled_not_member",
        "suppressed_acceptance_tenant",
    ):
        assert (
            _failure(conn, lambda s=status: _delivery(conn, tenant, user, status=s))
            == _PASSES
        ), status
    for refused, constraint in (
        ({"status": "bogus"}, "status"),
        ({"source": "bogus"}, "source"),
        ({"channel": "sms"}, "channel"),
        ({"collapse_id": "é" * 33}, "collapse_id"),
        ({"attempts": -1}, "attempts"),
        ({"tickets": "{}"}, "tickets"),
    ):
        assert _failure(conn, lambda r=refused: _delivery(conn, tenant, user, **r)) == (
            _CHECK,
            f"ck_overview_client_deliveries_{constraint}",
        ), refused
    _delivery(conn, tenant, user)
    assert _failure(conn, lambda: _delivery(conn, tenant, user)) == (
        _UNIQUE,
        "uq_overview_client_deliveries_recipient",
    )
    for other in (
        {"source": "team_digest"},
        {"source_ref": "event-2"},
        {"recipient_user_id": _user(conn)},
        {"channel": "email"},
    ):
        assert (
            _failure(conn, lambda o=other: _delivery(conn, tenant, user, **o))
            == _PASSES
        ), other


def test_digest_items_unique(conn: Connection) -> None:
    tenant = uuid.uuid4()

    def add(**more: object) -> None:
        row = {"tenant_id": tenant, "kind": "client_intent_edited", "ref": "1", **more}
        _insert(conn, "overview.team_digest_items", row)

    add()
    assert _failure(conn, add) == (_UNIQUE, "uq_overview_team_digest_items")
    for other in ({"tenant_id": uuid.uuid4()}, {"kind": "k"}, {"ref": "2"}):
        assert _failure(conn, lambda o=other: add(**o)) == _PASSES, other
    assert _failure(conn, lambda: add(ref="2", digest_ref=uuid.uuid4())) == (
        _CHECK,
        "ck_overview_team_digest_items_digested",
    )


def test_outbox_events_closed_and_coalescing(conn: Connection) -> None:
    tenant = uuid.uuid4()
    for event in ("file_uploaded", "request_created"):
        assert _failure(conn, lambda e=event: _outbox(conn, tenant, event=e)) == (
            _CHECK,
            "ck_overview_client_event_outbox_event",
        )
    published = {
        "event": "screens_published",
        "coord_state": "not_applicable",
        "push_state": "pending",
    }
    assert _failure(conn, lambda: _outbox(conn, tenant, **published)) == _PASSES
    for state in (
        "pending",
        "sent",
        "unsupported",
        "disabled",
        "failed",
        "expired",
        "refused",
        "file_gone",
        "not_applicable",
    ):
        assert (
            _failure(conn, lambda s=state: _outbox(conn, tenant, coord_state=s))
            == _PASSES
        ), state
    for refused, constraint in (
        ({"coord_state": "queued"}, "coord_state"),
        ({"push_state": "sent"}, "push_state"),
        ({"coord_ref": "c" * 101}, "coord_ref"),
    ):
        assert _failure(conn, lambda r=refused: _outbox(conn, tenant, **r)) == (
            _CHECK,
            f"ck_overview_client_event_outbox_{constraint}",
        ), refused

    pending = _outbox(conn, tenant)
    duplicate = (_UNIQUE, "uq_overview_client_event_outbox_pending")
    assert _failure(conn, lambda: _outbox(conn, tenant)) == duplicate
    conn.execute(
        text(
            "UPDATE overview.client_event_outbox SET coord_state = 'sent' "
            "WHERE id = :id"
        ),
        {"id": pending},
    )
    assert _failure(conn, lambda: _outbox(conn, tenant)) == _PASSES
    # A push still pending also coalesces.
    _outbox(conn, tenant, **published)
    assert _failure(conn, lambda: _outbox(conn, tenant, **published)) == duplicate


# --- settings, ledger, readiness --------------------------------------------


def test_client_settings_defaults_and_closed_vocabularies(conn: Connection) -> None:
    def add(**more: object) -> uuid.UUID:
        row = {"tenant_id": uuid.uuid4(), **more}
        return _insert(conn, "overview.client_settings", row, "tenant_id")

    defaults = conn.execute(
        text(
            "SELECT hidden_sections, request_autonomy, version, contact_name "
            "FROM overview.client_settings WHERE tenant_id = :t"
        ),
        {"t": add()},
    ).one()
    assert tuple(defaults) == ([], "implement", 1, None)
    assert _failure(conn, lambda: add(hidden_sections=_SECTIONS)) == _PASSES
    for autonomy in ("acknowledge", "plan", "implement"):
        assert _failure(conn, lambda a=autonomy: add(request_autonomy=a)) == _PASSES
    for refused, constraint in (
        ({"hidden_sections": ["billing"]}, "hidden_sections"),
        ({"hidden_sections": ["wiki", None]}, "hidden_sections"),
        ({"request_autonomy": "auto"}, "request_autonomy"),
        ({"contact_name": "n" * 201}, "contact_name"),
        ({"contact_email": "e" * 321}, "contact_email"),
    ):
        assert _failure(conn, lambda r=refused: add(**r)) == (
            _CHECK,
            f"ck_overview_client_settings_{constraint}",
        ), refused


def test_workspace_seen_surfaces_and_user_cascade(conn: Connection) -> None:
    tenant, user = uuid.uuid4(), _user(conn)

    def see(surface: str) -> None:
        row = {
            "tenant_id": tenant,
            "user_id": user,
            "surface": surface,
            "seen_through": "2026-01-01T00:00:00Z",
        }
        _insert(conn, "overview.workspace_seen", row, "surface")

    for surface in ("home", "questions", "screens", "goals", "files", "requests"):
        see(surface)
    assert _failure(conn, lambda: see("home")) == (
        _UNIQUE,
        "pk_overview_workspace_seen",
    )
    assert _failure(conn, lambda: see("billing")) == (
        _CHECK,
        "ck_overview_workspace_seen_surface",
    )
    conn.execute(text("DELETE FROM auth.users WHERE id = :u"), {"u": user})
    left = text("SELECT count(*) FROM overview.workspace_seen WHERE tenant_id = :t")
    assert conn.execute(left, {"t": tenant}).scalar_one() == 0


def test_ledger_row_rules(conn: Connection) -> None:
    tenant = uuid.uuid4()
    invited = {
        "status": "invited",
        "token_hash": "d" * 64,
        "expires_at": "2099-01-01T00:00:00Z",
    }
    active = {
        "status": "active",
        "accepted_at": "2026-01-01T00:00:00Z",
        "operator_id": uuid.uuid4(),
    }
    for passes in ({}, invited, active, {"status": "revoked"}):
        assert _failure(conn, lambda p=passes: _member(conn, tenant, **p)) == _PASSES, (
            passes
        )
    for refused, constraint in (
        ({"email": "Guest@example.test"}, "email"),
        ({"email": " guest@example.test"}, "email"),
        ({"email": ""}, "email"),
        ({"full_name": ""}, "full_name"),
        ({"full_name": "n" * 201}, "full_name"),
        ({"status": "expired"}, "status"),
        ({**invited, "token_hash": None}, "invited"),
        ({**invited, "expires_at": None}, "invited"),
        ({**invited, "token_hash": "D" * 64}, "token_hash"),
        ({**active, "accepted_at": None}, "active"),
        ({**active, "operator_id": None}, "active"),
    ):
        assert _failure(conn, lambda r=refused: _member(conn, tenant, **r)) == (
            _CHECK,
            f"ck_overview_client_invitations_{constraint}",
        ), refused
    _member(conn, tenant, **invited)
    assert _failure(conn, lambda: _member(conn, uuid.uuid4(), **invited)) == (
        _UNIQUE,
        "uq_overview_client_invitations_token_hash",
    )


def test_one_live_ledger_row_per_tenant_and_email(conn: Connection) -> None:
    tenant = uuid.uuid4()
    first = _member(conn, tenant)
    assert _failure(conn, lambda: _member(conn, tenant)) == (
        _UNIQUE,
        "uq_overview_client_invitations_live",
    )
    assert _failure(conn, lambda: _member(conn, uuid.uuid4())) == _PASSES
    conn.execute(
        text("UPDATE overview.client_invitations SET status = 'revoked' WHERE id = :i"),
        {"i": first},
    )
    assert _failure(conn, lambda: _member(conn, tenant)) == _PASSES


def test_ledger_user_keys_set_null(conn: Connection) -> None:
    tenant, user = uuid.uuid4(), _user(conn)
    member = _member(
        conn,
        tenant,
        invited_by_user_id=user,
        accepted_user_id=user,
        revoked_by_user_id=user,
    )
    file_id = _file(conn, tenant, uploaded_by_user_id=user)
    event = _outbox(conn, tenant, actor_user_id=user)
    settings = {"tenant_id": tenant, "updated_by_user_id": user}
    _insert(conn, "overview.client_settings", settings, "tenant_id")
    readiness = {"tenant_id": tenant, "checks": "[]", "recorded_by_user_id": user}
    _insert(conn, "overview.business_readiness", readiness, "tenant_id")

    conn.execute(text("DELETE FROM auth.users WHERE id = :u"), {"u": user})
    for table, columns, key, value in (
        (
            "client_invitations",
            "invited_by_user_id, accepted_user_id, revoked_by_user_id",
            "id",
            member,
        ),
        ("files", "uploaded_by_user_id", "id", file_id),
        ("client_event_outbox", "actor_user_id", "id", event),
        ("client_settings", "updated_by_user_id", "tenant_id", tenant),
        ("business_readiness", "recorded_by_user_id", "tenant_id", tenant),
    ):
        row = conn.execute(
            text(f"SELECT {columns} FROM overview.{table} WHERE {key} = :v"),
            {"v": value},
        ).one()
        assert set(row) == {None}, table


def test_readiness_checks_must_be_array_and_has_no_version(
    database: Database, conn: Connection
) -> None:
    def add(**more: object) -> None:
        row = {"tenant_id": uuid.uuid4(), "checks": '[{"id": "x", "ok": true}]', **more}
        _insert(conn, "overview.business_readiness", row, "tenant_id")

    assert _failure(conn, add) == _PASSES
    assert _failure(conn, lambda: add(checks='{"id": "x"}')) == (
        _CHECK,
        "ck_overview_business_readiness_checks",
    )
    assert _failure(conn, lambda: add(checks=None)) == (_NOT_NULL, "checks")
    assert _failure(conn, lambda: add(acceptance_verification_id="a" * 101)) == (
        _CHECK,
        "ck_overview_business_readiness_acceptance",
    )
    for column in ("version", "ready"):
        assert (
            column_info(database.engine, "business_readiness", column, "overview")
            is None
        )


def test_client_change_log_index(database: Database) -> None:
    valid, unique, predicate = index_state(
        database.engine, _CHANGE_LOG_INDEX, "overview"
    )
    assert valid and not unique
    assert predicate == "(actor_class = 'client'::text)"
    assert "(tenant_id, actor_user_id)" in index_definition(
        database.engine, _CHANGE_LOG_INDEX, "overview"
    )


@pytest.mark.parametrize(
    ("index", "key", "predicate_words"),
    [
        (
            "ix_overview_screen_captures_history",
            "(tenant_id, screen_id, viewport, captured_at)",
            [],
        ),
        ("ix_overview_screen_captures_frame", "(tenant_id, frame_sha256)", []),
        (
            "ix_overview_client_event_intake_reroute",
            "(occurred_at)",
            ["unknown_recipients"],
        ),
        (
            "ix_overview_client_event_intake_feed",
            "(tenant_id, occurred_at, notification_id)",
            [],
        ),
        (
            "ix_overview_client_deliveries_open",
            "(status, created_at)",
            ["accepted", "pending"],
        ),
        (
            "ix_overview_client_deliveries_recipient",
            "(recipient_user_id, tenant_id)",
            [],
        ),
        ("ix_overview_team_digest_items_waiting", "(tenant_id, created_at)", ["NULL"]),
        (
            "ix_overview_team_digest_items_digested",
            "(tenant_id, digested_at, digest_ref)",
            ["NOT", "NULL"],
        ),
        (
            "ix_overview_client_event_outbox_ref",
            "(tenant_id, event, ref_key, created_at)",
            [],
        ),
        (
            "ix_overview_client_event_outbox_due",
            "(not_before)",
            ["disabled", "failed", "pending", "pending", "queued", "unsupported"],
        ),
    ],
)
def test_plain_indexes(
    database: Database, index: str, key: str, predicate_words: list[str]
) -> None:
    valid, unique, predicate = index_state(database.engine, index, "overview")
    assert valid and not unique
    assert key in index_definition(database.engine, index, "overview")
    words = re.findall(r"'(\w+)'|\b(NOT|NULL)\b", predicate or "")
    assert sorted(quoted or keyword for quoted, keyword in words) == predicate_words


def test_deleting_a_user_deletes_their_messages_only(conn: Connection) -> None:
    tenant, gone, stays = uuid.uuid4(), _user(conn), _user(conn)
    _delivery(conn, tenant, gone)
    kept = _delivery(conn, tenant, stays)
    conn.execute(text("DELETE FROM auth.users WHERE id = :u"), {"u": gone})
    left = conn.execute(
        text("SELECT id FROM overview.client_deliveries WHERE tenant_id = :t"),
        {"t": tenant},
    ).scalars()
    assert list(left) == [kept]


def test_outbox_push_detail_says_why_nothing_was_pushed(conn: Connection) -> None:
    screens = {
        "event": "screens_published",
        "coord_state": "not_applicable",
        "push_state": "pending",
    }

    def add(detail: str) -> uuid.UUID:
        return _outbox(conn, uuid.uuid4(), **screens, push_detail=detail)

    assert _failure(conn, lambda: add("unknown_recipients")) == _PASSES
    assert _failure(conn, lambda: add("d" * 200)) == _PASSES
    assert _failure(conn, lambda: add("d" * 201)) == (
        _CHECK,
        "ck_overview_client_event_outbox_push_detail",
    )


# --- downgrade and retry ----------------------------------------------------


@pytest.mark.parametrize(
    "held",
    [
        "workspace_account",
        "screen",
        "ledger_row",
        "client_file",
        "client_page_created",
        "client_page_updated",
        "client_page_version",
        "client_change_log",
    ],
)
def test_downgrade_refuses_while_rows_exist(database: Database, held: str) -> None:
    engine, url, root = database.engine, database.url, backend_root()
    tenant = uuid.uuid4()
    with engine.begin() as conn:
        if held == "workspace_account":
            table, row = "auth.users", _user(conn, account_scope="workspace")
        elif held == "screen":
            table, row = "overview.screens", _screen(conn, tenant)
        elif held == "ledger_row":
            table, row = "overview.client_invitations", _member(conn, tenant)
        elif held == "client_file":
            table = "overview.files"
            row = _file(conn, tenant, uploaded_by_class="client")
        elif held == "client_page_created":
            table = "overview.pages"
            row = _page(conn, tenant, created_by_class="client")
        elif held == "client_page_updated":
            table = "overview.pages"
            row = _page(conn, tenant, updated_by_class="client")
        elif held == "client_page_version":
            table = "overview.page_versions"
            page = _page(conn, tenant)
            row = _page_version(conn, tenant, page, created_by_class="client")
        else:
            table = "overview.change_log"
            row = _change(conn, tenant, actor_class="client")
    before = _catalog(engine)
    try:
        refused = run_alembic(
            root, url, "downgrade", _PARENT_REVISION_ID, expect_success=False
        )
        assert "bizclient_02: refusing to downgrade" in refused.stderr
        assert f"{table} holds" in refused.stderr
        assert _catalog(engine) == before, "a refused downgrade changes nothing"
    finally:
        with engine.begin() as conn:
            deleted = conn.execute(
                text(f"DELETE FROM {table} WHERE id = :id"), {"id": row}
            ).rowcount
            conn.execute(
                text("DELETE FROM overview.pages WHERE tenant_id = :t"), {"t": tenant}
            )
    assert deleted == 1, "the refused downgrade kept the row"


def test_upgrade_downgrade_upgrade_leaves_no_residue(database: Database) -> None:
    """Also the "then succeeds" half of the refusals above: their rows are gone."""
    engine, url, root = database.engine, database.url, backend_root()
    at_revision = _catalog(engine)
    run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
    try:
        assert _catalog(engine) == database.parent_catalog
    finally:
        run_alembic(root, url, "upgrade", _REVISION_ID)
    assert _catalog(engine) == at_revision


def test_upgrade_can_run_again_and_rebuilds_only_an_invalid_index(
    database: Database,
) -> None:
    """The retry after a failure in the part that runs outside a transaction."""
    engine, url, root = database.engine, database.url, backend_root()
    before = _catalog(engine)
    oid = index_oid(engine, _CHANGE_LOG_INDEX, "overview")
    run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
    run_alembic(root, url, "upgrade", _REVISION_ID)
    assert _catalog(engine) == before
    assert index_oid(engine, _CHANGE_LOG_INDEX, "overview") == oid

    if not is_superuser(engine):
        pytest.skip("marking an index invalid needs a superuser")
    invalidate_index(engine, _CHANGE_LOG_INDEX, "overview")
    assert not index_state(engine, _CHANGE_LOG_INDEX, "overview")[0]
    run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
    run_alembic(root, url, "upgrade", _REVISION_ID)
    assert index_state(engine, _CHANGE_LOG_INDEX, "overview")[0], "must be rebuilt"


# --- how it is written ------------------------------------------------------


def test_upgrade_is_house_style() -> None:
    statements = []
    for call in upgrade_execute_calls(_PATH):
        assert call.sql is not None, "every op.execute takes ONE static literal"
        statements.append((collapsed(call.sql), call.in_autocommit_block))
    assert statements[0] == (_LOCK_TIMEOUT, False)
    for (_, was_outside), (sql, is_outside) in itertools.pairwise(statements):
        if was_outside and not is_outside:
            assert sql == _LOCK_TIMEOUT, "the setting ends with its transaction"
    for sql, outside_transaction in statements:
        assert not re.search(r"\bRESET\b", sql, re.I), sql
        needs_autocommit = bool(re.search(r"\bCONCURRENTLY\b|\bVALIDATE\b", sql))
        assert needs_autocommit == outside_transaction, sql
    outside = [sql for sql, outside_transaction in statements if outside_transaction]
    assert len(outside) == 8, "6 validate, drop an invalid leftover, build the index"
    # Without NOT VALID the table is scanned under ACCESS EXCLUSIVE, and the final
    # catalog looks the same.
    altered = " ".join(sql for sql, _ in statements if sql.startswith("ALTER TABLE"))
    added = set(re.findall(r"ADD CONSTRAINT (\w+)", altered))
    assert len(added) == altered.count("NOT VALID") == 8
    assert not re.search(r"ADD COLUMN[^,]*(CHECK|REFERENCES)", altered)
    assert set(re.findall(r"VALIDATE CONSTRAINT (\w+)", altered)) == added
    assert len(list(_PATH.parent.glob("bizclient_02*.py"))) == 1, "one new file"


def test_each_transaction_locks_one_live_table() -> None:
    """Holding one while waiting for another can deadlock with a request.

    The last one takes ``auth.users`` before ``overview.files``, as requests do.
    """
    live = (
        "auth.users",
        "web.image_assets",
        "overview.files",
        "overview.pages",
        "overview.page_versions",
        "overview.change_log",
    )
    transactions: list[list[str]] = []
    for call in upgrade_execute_calls(_PATH):
        sql = collapsed(call.sql or "")
        if sql == _LOCK_TIMEOUT:
            transactions.append([])
        elif not call.in_autocommit_block:
            for table in re.findall(r"\b(?:auth|web|overview)\.\w+", sql):
                if table in live and table not in transactions[-1]:
                    transactions[-1].append(table)
    assert transactions == [
        ["web.image_assets"],
        ["overview.files"],
        ["overview.pages"],
        ["overview.page_versions"],
        ["overview.change_log"],
        ["auth.users", "overview.files"],
    ]
    # In order, not only counted: a commit moved past the next lock would leave
    # both tables in one transaction.
    upgrade = _PATH.read_text(encoding="utf-8").split("\ndef upgrade(")[1]
    upgrade = upgrade.split("\ndef downgrade(")[0]
    begins = re.escape(f'op.execute("{_LOCK_TIMEOUT}")')
    commits = re.escape("with op.get_context().autocommit_block():")
    order = re.findall(rf"^    ({begins}|{commits})", upgrade, re.M)
    assert [found.startswith("with") for found in order] == [False, True] * 6


def test_downgrade_guards_every_table_the_upgrade_creates() -> None:
    source = _PATH.read_text(encoding="utf-8")
    created = set(re.findall(r"CREATE TABLE IF NOT EXISTS overview\.(\w+)", source))
    dropped = set(re.findall(r"DROP TABLE IF EXISTS overview\.(\w+)", source))
    listed = re.search(r"FOREACH dropped IN ARRAY ARRAY\[(.*?)\]", source, re.S)
    assert listed is not None
    assert len(created) == 11
    assert created == dropped == set(re.findall(r"'(\w+)'", listed.group(1)))
