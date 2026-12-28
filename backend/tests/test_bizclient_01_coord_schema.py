"""Behaviour tests for ``bizclient_01``, the coord half of the client portal.

The revision runs for real, in a throwaway database inside the test Postgres
(``_alembic_harness``). One module-scoped database is taken to the PARENT, where
the "before" facts are read, then to the revision. Each ordinary test writes in
a transaction it rolls back. The tests that downgrade commit their rows, clean
them up, and leave the database at the revision again.

Every refusal is asserted by its SQLSTATE and the name of the constraint that
raised it, so a row refused for some other reason does not pass.
"""

from __future__ import annotations

import ast
import re
import uuid
from collections.abc import Iterator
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
    index_exists,
    index_oid,
    index_state,
    invalidate_index,
    is_superuser,
    run_alembic,
    table_exists,
    upgrade_execute_calls,
)

_REVISION_ID = "bizclient_01"
_PATH = (
    Path(__file__).resolve().parents[1]
    / "alembic"
    / "versions"
    / "bizclient_01_coord_client_schema.py"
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

_NEW_TABLES = (
    "client_invitations",
    "client_request_submissions",
    "client_requests",
    "client_request_replies",
)
_QUESTION_COLUMNS = {
    "default_until_answered": "text",
    "answered_by_class": "text",
    "client_settled_at": "timestamp with time zone",
    "client_settlement": "text",
    "superseded_response": "text",
    "superseded_responded_by": "text",
    "outcome_note": "text",
    "outcome_at": "timestamp with time zone",
}
_QUESTION_CHECKS = (
    "coord_agent_questions_audience_check",
    "coord_agent_questions_answered_by_class_check",
    "coord_agent_questions_client_settlement_check",
    "coord_agent_questions_client_only_check",
)
_CLIENT_PORTAL_KINDS = {
    "client_question_asked",
    "client_answer_needs_confirmation",
    "client_question_answered",
    "client_intent_edited",
    "client_request_received",
    "client_request_updated",
}


# --- fixtures and writers ---------------------------------------------------


class Database(NamedTuple):
    engine: Engine
    url: str
    #: SQLSTATE of a 'client' question at the parent revision.
    client_question_at_parent: str | None
    #: Every relation, column, constraint and index of ``coord`` at the parent.
    parent_catalog: frozenset[str]


@pytest.fixture(scope="module")
def database() -> Iterator[Database]:
    with ephemeral_database(admin_url_or_skip(fail_in_ci=True), "bizclient01") as (
        engine,
        url,
    ):
        run_alembic(backend_root(), url, "upgrade", _PARENT_REVISION_ID)
        parent_catalog = _coord_catalog(engine)
        with engine.connect() as conn:
            tenant = _tenant(conn)
            at_parent = _sqlstate(conn, lambda: _question(conn, tenant, "client"))
        run_alembic(backend_root(), url, "upgrade", _REVISION_ID)
        yield Database(engine, url, at_parent, parent_catalog)


@pytest.fixture
def conn(database: Database) -> Iterator[Connection]:
    with database.engine.connect() as connection:
        transaction = connection.begin()
        yield connection
        transaction.rollback()


def _coord_catalog(engine: Engine) -> frozenset[str]:
    """Columns, constraints, indexes and sequences of ``coord``, as rendered text."""
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                """
                SELECT 'column ' || table_name || '.' || column_name || ' '
                       || data_type || ' ' || is_nullable || ' '
                       || coalesce(column_default, '-')
                  FROM information_schema.columns WHERE table_schema = 'coord'
                UNION ALL
                SELECT 'constraint ' || c.conrelid::regclass || ' ' || c.conname
                       || ' ' || c.convalidated || ' ' || pg_get_constraintdef(c.oid)
                  FROM pg_constraint c
                  JOIN pg_namespace n ON n.oid = c.connamespace
                 WHERE n.nspname = 'coord'
                UNION ALL
                SELECT 'index ' || indexdef FROM pg_indexes WHERE schemaname = 'coord'
                UNION ALL
                SELECT 'sequence ' || sequence_name
                  FROM information_schema.sequences WHERE sequence_schema = 'coord'
                """
            )
        ).scalars()
        return frozenset(rows)


def _failure(conn: Connection, write) -> tuple[str | None, str | None]:
    """``(sqlstate, constraint or column)`` raised by ``write``, else (None, None).

    Runs in a savepoint, so the surrounding transaction stays usable.
    """
    savepoint = conn.begin_nested()
    try:
        write()
    except DBAPIError as error:
        savepoint.rollback()
        diag = error.orig.diag  # type: ignore[union-attr]
        return error.orig.pgcode, diag.constraint_name or diag.column_name  # type: ignore[union-attr]
    savepoint.rollback()
    return None, None


def _sqlstate(conn: Connection, write) -> str | None:
    return _failure(conn, write)[0]


def _insert(conn: Connection, table: str, key: str, row: dict[str, object]):
    columns = ", ".join(row)
    values = ", ".join(
        f"CAST(:{name} AS jsonb)" if name in ("target", "options") else f":{name}"
        for name in row
    )
    return conn.execute(
        text(
            f"INSERT INTO coord.{table} ({columns}) VALUES ({values}) RETURNING {key}"
        ),
        row,
    ).scalar_one()


def _tenant(conn: Connection) -> uuid.UUID:
    slug = f"bizclient-{uuid.uuid4().hex[:12]}"
    return _insert(
        conn, "tenants", "tenant_id", {"slug": slug, "display_name": "Test tenant"}
    )


def _operator(conn: Connection, tenant: uuid.UUID) -> uuid.UUID:
    name = uuid.uuid4().hex
    return _insert(
        conn,
        "operators",
        "operator_id",
        {
            "tenant_id": tenant,
            "email": f"{name}@example.test",
            "sso_subject": name,
            "sso_provider": "test",
        },
    )


def _question(conn: Connection, tenant: uuid.UUID, audience: str, **more: object):
    row = {
        "agent_id": uuid.uuid4(),
        "tenant_id": tenant,
        "question": "q",
        "options": "[]",
        "audience": audience,
        **more,
    }
    return _insert(conn, "agent_questions", "question_id", row)


def _invitation(conn: Connection, tenant: uuid.UUID, **more: object):
    row = {
        "tenant_id": tenant,
        "email_normalized": "guest@example.test",
        "expires_at": "2099-01-01T00:00:00Z",
        **more,
    }
    return _insert(conn, "client_invitations", "invitation_id", row)


def _submission(conn: Connection, tenant: uuid.UUID, **more: object):
    row = {
        "tenant_id": tenant,
        "author_class": "client",
        "idempotency_key": uuid.uuid4().hex,
        "payload_sha256": "a" * 64,
        "screen_key": "home",
        "screen_title": "Home",
        "screen_path": "/",
        "capture_id": uuid.uuid4(),
        "viewport": "desktop",
        "width": 1280,
        "height": 800,
        "frame_path": "/api/v1/overview/screen-captures/x/frame",
        "item_count": 1,
        **more,
    }
    return _insert(conn, "client_request_submissions", "submission_id", row)


def _request(conn: Connection, tenant: uuid.UUID, **more: object):
    row = {
        "tenant_id": tenant,
        "kind": "change",
        "body": "Please change this.",
        "author_class": "client",
        **more,
    }
    return _insert(conn, "client_requests", "request_id", row)


def _screen_note(conn: Connection, tenant: uuid.UUID, **more: object):
    row = {
        "screen_key": "home",
        "capture_id": uuid.uuid4(),
        "target": '{"type": "point", "x": 1, "y": 2}',
        **more,
    }
    return _request(conn, tenant, **row)


def _intent_edit(conn: Connection, tenant: uuid.UUID, **more: object):
    row = {
        "kind": "intent_edit",
        "body": "Goal changed: product",
        "intent_kind": "product_intent",
        "intent_name": "product",
        "intent_from_version": 1,
        "intent_to_version": 2,
        **more,
    }
    return _request(conn, tenant, **row)


def _reply(conn: Connection, tenant: uuid.UUID, request: uuid.UUID, **more: object):
    row = {
        "tenant_id": tenant,
        "request_id": request,
        "body": "Thanks.",
        "author_class": "team",
        **more,
    }
    return _insert(conn, "client_request_replies", "reply_id", row)


def _count(conn: Connection, table: str, tenant: uuid.UUID) -> int:
    return conn.execute(
        text(f"SELECT count(*) FROM coord.{table} WHERE tenant_id = :t"),
        {"t": tenant},
    ).scalar_one()


# --- the chain ---------------------------------------------------------------


def test_parent_is_the_single_head() -> None:
    """One head, and this revision sits under it on the parent it names.

    Asserting that the head IS this revision would break the day the next one
    lands on top.
    """
    config = Config()
    config.set_main_option("script_location", str(backend_root() / "alembic"))
    script = ScriptDirectory.from_config(config)
    heads = script.get_heads()
    assert len(heads) == 1, f"alembic has {len(heads)} heads: {sorted(heads)}"
    walked = [rev.revision for rev in script.walk_revisions("base", heads[0])]
    assert _REVISION_ID in walked
    assert script.get_revision(_REVISION_ID).down_revision == _PARENT_REVISION_ID


# --- client questions ---------------------------------------------------------


def test_audience_client_admitted_unknown_refused(
    database: Database, conn: Connection
) -> None:
    assert database.client_question_at_parent == _CHECK
    tenant = _tenant(conn)
    for audience in ("operator", "agent", "client"):
        _question(conn, tenant, audience)
    assert _failure(conn, lambda: _question(conn, tenant, "customer")) == (
        _CHECK,
        "coord_agent_questions_audience_check",
    )


def test_client_question_columns_only_on_client_rows(
    database: Database, conn: Connection
) -> None:
    tenant = _tenant(conn)
    values: dict[str, object] = {
        "default_until_answered": "We keep the blue button.",
        "answered_by_class": "team",
        "client_settled_at": "2026-12-28T00:00:00Z",
        "client_settlement": "confirmed",
        "superseded_response": "red",
        "superseded_responded_by": "operator",
        "outcome_note": "The button is blue.",
        "outcome_at": "2026-12-28T00:00:00Z",
    }
    assert values.keys() == _QUESTION_COLUMNS.keys()
    _question(conn, tenant, "client", **values)
    for column, value in values.items():
        info = column_info(database.engine, "agent_questions", column)
        assert info == (_QUESTION_COLUMNS[column], "YES", None), column
        for audience in ("operator", "agent"):
            assert _failure(
                conn,
                lambda a=audience, c=column, v=value: _question(
                    conn, tenant, a, **{c: v}
                ),
            ) == (_CHECK, "coord_agent_questions_client_only_check"), column


def test_answered_by_class_and_settlement_closed(
    database: Database, conn: Connection
) -> None:
    tenant = _tenant(conn)
    for value in ("team", "client"):
        _question(conn, tenant, "client", answered_by_class=value)
    for value in ("confirmed", "changed"):
        _question(conn, tenant, "client", client_settlement=value)
    assert _failure(
        conn, lambda: _question(conn, tenant, "client", answered_by_class="operator")
    ) == (_CHECK, "coord_agent_questions_answered_by_class_check")
    assert _failure(
        conn, lambda: _question(conn, tenant, "client", client_settlement="maybe")
    ) == (_CHECK, "coord_agent_questions_client_settlement_check")
    for name in _QUESTION_CHECKS:
        state = constraint_state(database.engine, "agent_questions", name)
        assert state is not None and state.validated, name


def test_client_open_index_predicate(database: Database) -> None:
    valid, unique, predicate = index_state(
        database.engine, "idx_agent_questions_client_open"
    )
    assert valid and not unique
    assert "audience = 'client'" in predicate
    assert "responded_at IS NULL" in predicate
    assert "withdrawn_at IS NULL" in predicate
    definition = index_definition(database.engine, "idx_agent_questions_client_open")
    assert "(tenant_id, created_at)" in definition


# --- the client feed index -----------------------------------------------------


def test_client_portal_index_six_kinds_and_keys(database: Database) -> None:
    valid, unique, predicate = index_state(
        database.engine, "ix_notifications_client_portal"
    )
    assert valid and not unique
    assert set(re.findall(r"'([a-z_]+)'", predicate)) == _CLIENT_PORTAL_KINDS
    definition = index_definition(database.engine, "ix_notifications_client_portal")
    assert "(occurred_at, notification_id)" in definition


def test_no_ingest_seq_column_or_sequence(database: Database) -> None:
    assert column_info(database.engine, "notifications", "ingest_seq") is None
    new = _coord_catalog(database.engine) - database.parent_catalog
    assert new, "the revision adds to the catalog"
    assert not [entry for entry in new if entry.startswith("sequence ")]
    assert not [entry for entry in new if "ingest_seq" in entry]


# --- invitations ----------------------------------------------------------------


def test_client_invitations_one_pending_per_tenant_and_email(conn: Connection) -> None:
    tenant = _tenant(conn)
    operator = _operator(conn, tenant)
    first = _invitation(conn, tenant)
    pending = (_UNIQUE, "uq_client_invitations_pending")
    assert _failure(conn, lambda: _invitation(conn, tenant)) == pending
    _invitation(conn, tenant, email_normalized="other@example.test")
    _invitation(conn, _tenant(conn))

    conn.execute(
        text(
            "UPDATE coord.client_invitations SET revoked_at = now() "
            "WHERE invitation_id = :i"
        ),
        {"i": first},
    )
    second = _invitation(conn, tenant)
    assert _failure(conn, lambda: _invitation(conn, tenant)) == pending
    conn.execute(
        text(
            "UPDATE coord.client_invitations SET accepted_at = now(), "
            "accepted_operator_id = :o WHERE invitation_id = :i"
        ),
        {"i": second, "o": operator},
    )
    _invitation(conn, tenant)


def test_client_invitations_checks(conn: Connection) -> None:
    tenant = _tenant(conn)
    operator = _operator(conn, tenant)
    now = "2026-12-28T00:00:00Z"
    for email in ("Guest@example.test", " guest@example.test", ""):
        assert _failure(
            conn, lambda e=email: _invitation(conn, tenant, email_normalized=e)
        ) == (_CHECK, "client_invitations_email_normalized_check"), email
    assert _failure(conn, lambda: _invitation(conn, tenant, accepted_at=now)) == (
        _CHECK,
        "client_invitations_accepted_operator_check",
    )
    assert _failure(
        conn,
        lambda: _invitation(
            conn,
            tenant,
            accepted_at=now,
            revoked_at=now,
            accepted_operator_id=operator,
        ),
    ) == (_CHECK, "client_invitations_one_ending_check")


def test_client_invitations_cascade_with_tenant(conn: Connection) -> None:
    """Also with an accepted one, whose operator goes in the same delete."""
    tenant = _tenant(conn)
    _invitation(conn, tenant)
    _invitation(
        conn,
        tenant,
        accepted_at="2026-12-28T00:00:00Z",
        accepted_operator_id=_operator(conn, tenant),
    )
    assert _count(conn, "client_invitations", tenant) == 2
    conn.execute(text("DELETE FROM coord.tenants WHERE tenant_id = :t"), {"t": tenant})
    assert _count(conn, "client_invitations", tenant) == 0


def test_operator_who_accepted_an_invitation_cannot_be_deleted(
    conn: Connection,
) -> None:
    """Offboarding (phase B20) reports such an operator instead of losing the row."""
    operator = _operator(conn, _tenant(conn))
    _invitation(
        conn,
        _tenant(conn),
        accepted_at="2026-12-28T00:00:00Z",
        accepted_operator_id=operator,
    )
    assert _failure(
        conn,
        lambda: conn.execute(
            text("DELETE FROM coord.operators WHERE operator_id = :o"),
            {"o": operator},
        ),
    ) == (_FOREIGN_KEY, "client_invitations_accepted_operator_id_fkey")


def test_pending_email_lookup_uses_partial_index(conn: Connection) -> None:
    def plan(where: str) -> str:
        rows = conn.execute(
            text(f"EXPLAIN SELECT 1 FROM coord.client_invitations WHERE {where}")
        ).scalars()
        return "\n".join(rows)

    # On an empty table every index costs the same, so give the planner a choice.
    conn.execute(
        text(
            """
            INSERT INTO coord.client_invitations
                (tenant_id, email_normalized, expires_at)
            SELECT :t, 'guest' || g || '@example.test', now()
              FROM generate_series(1, 2000) AS g
            """
        ),
        {"t": _tenant(conn)},
    )
    conn.execute(text("ANALYZE coord.client_invitations"))
    conn.execute(text("SET LOCAL enable_seqscan = off"))
    by_email = "email_normalized = 'guest7@example.test'"
    pending = f"{by_email} AND revoked_at IS NULL AND accepted_at IS NULL"
    assert "ix_client_invitations_pending_email" in plan(pending)
    # Without the predicate the partial index cannot answer the read.
    assert "ix_client_invitations_pending_email" not in plan(by_email)


# --- requests --------------------------------------------------------------------


def test_request_kinds_and_status_closed(conn: Connection) -> None:
    tenant = _tenant(conn)
    for kind in ("change", "addition", "information"):
        _request(conn, tenant, kind=kind)
    for status in ("open", "acknowledged", "planned", "in_progress", "done"):
        _request(conn, tenant, status=status)
    _request(conn, tenant, status="declined", status_note="Out of scope.")
    assert _failure(conn, lambda: _request(conn, tenant, kind="bogus")) == (
        _CHECK,
        "client_requests_kind_check",
    )
    assert _failure(conn, lambda: _request(conn, tenant, status="sent")) == (
        _CHECK,
        "client_requests_status_check",
    )
    for note in (None, "", "  "):
        assert _failure(
            conn,
            lambda n=note: _request(conn, tenant, status="declined", status_note=n),
        ) == (_CHECK, "client_requests_declined_note_check"), note


def test_screen_note_needs_capture_target_and_screen(conn: Connection) -> None:
    tenant = _tenant(conn)
    submission = _submission(conn, tenant)
    for shape in ("element", "point", "area"):
        _screen_note(
            conn, tenant, submission_id=submission, target=f'{{"type": "{shape}"}}'
        )

    def refused(**more: object) -> str | None:
        code, name = _failure(
            conn, lambda: _screen_note(conn, tenant, submission_id=submission, **more)
        )
        assert code == _CHECK, more
        return name

    assert refused(target=None) == "client_requests_submission_check"
    # Without a capture two rules are broken at once; either may be reported.
    assert refused(capture_id=None) in {
        "client_requests_submission_check",
        "client_requests_target_capture_check",
    }
    assert refused(screen_key=None) == "client_requests_capture_screen_check"
    for target in (
        '{"type": "circle"}',
        '["point"]',
        "{}",
        '{"type": null}',
        '"point"',
    ):
        assert refused(target=target) == "client_requests_target_shape_check", target
    # Outside a submission a target still needs its capture.
    assert _failure(conn, lambda: _screen_note(conn, tenant, capture_id=None)) == (
        _CHECK,
        "client_requests_target_capture_check",
    )
    assert _failure(
        conn,
        lambda: _screen_note(
            conn,
            tenant,
            submission_id=submission,
            kind="file_provided",
            file_id=uuid.uuid4(),
        ),
    ) == (_CHECK, "client_requests_submission_check")


def test_body_required_for_screen_and_plain_notes_only(conn: Connection) -> None:
    tenant = _tenant(conn)
    for kind in ("change", "addition", "information"):
        for body in (None, ""):
            assert _failure(
                conn, lambda k=kind, b=body: _request(conn, tenant, kind=k, body=b)
            ) == (_CHECK, "client_requests_body_required_check"), (kind, body)
    _request(conn, tenant, kind="file_provided", file_id=uuid.uuid4(), body=None)
    _intent_edit(conn, tenant, body=None)
    _request(conn, tenant, body="x" * 4000)
    assert _failure(conn, lambda: _request(conn, tenant, body="x" * 4001)) == (
        _CHECK,
        "client_requests_body_length_check",
    )


def test_file_row_iff_file_id_and_one_per_file(conn: Connection) -> None:
    tenant = _tenant(conn)
    file_id = uuid.uuid4()
    _request(conn, tenant, kind="file_provided", file_id=file_id)
    iff = (_CHECK, "client_requests_file_check")
    assert _failure(conn, lambda: _request(conn, tenant, kind="file_provided")) == iff
    assert _failure(conn, lambda: _request(conn, tenant, file_id=uuid.uuid4())) == iff
    assert _failure(
        conn, lambda: _request(conn, tenant, kind="file_provided", file_id=file_id)
    ) == (_UNIQUE, "uq_client_requests_file")
    _request(conn, _tenant(conn), kind="file_provided", file_id=file_id)


def test_intent_fields_only_on_intent_edit(conn: Connection) -> None:
    tenant = _tenant(conn)
    refused = (_CHECK, "client_requests_intent_check")
    for field, value in {
        "intent_kind": "product_intent",
        "intent_name": "product",
        "intent_from_version": 1,
        "intent_to_version": 2,
    }.items():
        assert (
            _failure(conn, lambda f=field, v=value: _request(conn, tenant, **{f: v}))
            == refused
        ), field
    for field in ("intent_kind", "intent_name", "intent_to_version"):
        assert (
            _failure(conn, lambda f=field: _intent_edit(conn, tenant, **{f: None}))
            == refused
        ), field


def test_intent_edit_with_null_from_version_passes(conn: Connection) -> None:
    """A goal the client created has no version it came from."""
    assert _intent_edit(
        conn, _tenant(conn), intent_from_version=None, intent_to_version=1
    )


def test_second_intent_edit_for_one_version_23505(conn: Connection) -> None:
    tenant = _tenant(conn)
    _intent_edit(conn, tenant)
    assert _failure(conn, lambda: _intent_edit(conn, tenant)) == (
        _UNIQUE,
        "uq_client_requests_intent_version",
    )
    _intent_edit(conn, tenant, intent_from_version=2, intent_to_version=3)


def test_request_and_reply_authors_limits_and_defaults(conn: Connection) -> None:
    tenant = _tenant(conn)
    for author in ("client", "team", "agent"):
        request = _request(conn, tenant, author_class=author)
        _reply(conn, tenant, request, author_class=author)
    status, version = conn.execute(
        text("SELECT status, version FROM coord.client_requests WHERE request_id = :r"),
        {"r": request},
    ).one()
    assert (status, version) == ("open", 1)

    limits: list[tuple[dict[str, object], dict[str, object], str]] = [
        ({"status_note": "x" * 2000}, {"status_note": "x" * 2001}, "status_note"),
        ({"work_ref": "x" * 200}, {"work_ref": "x" * 201}, "work_ref"),
        ({"screen_key": "x" * 80}, {"screen_key": "x" * 81}, "screen_key"),
        ({}, {"author_class": "operator"}, "author_class"),
    ]
    for accepted, refused, name in limits:
        _request(conn, tenant, **accepted)
        assert _failure(conn, lambda v=refused: _request(conn, tenant, **v)) == (
            _CHECK,
            f"client_requests_{name}_check",
        ), name

    _reply(conn, tenant, request, body="x" * 4000)
    for values, name in (
        ({"body": ""}, "body"),
        ({"body": "x" * 4001}, "body"),
        ({"author_class": "operator"}, "author_class"),
    ):
        assert _failure(conn, lambda v=values: _reply(conn, tenant, request, **v)) == (
            _CHECK,
            f"client_request_replies_{name}_check",
        ), values


@pytest.mark.parametrize(
    ("name", "table", "keys", "predicate"),
    [
        (
            "ix_client_request_submissions_tenant_created",
            "client_request_submissions",
            "tenant_id, created_at",
            "",
        ),
        (
            "ix_client_request_submissions_dispatched",
            "client_request_submissions",
            "tenant_id, dispatched_at",
            "(dispatched_at IS NOT NULL)",
        ),
        (
            "ix_client_request_submissions_undispatched",
            "client_request_submissions",
            "tenant_id, dispatch_state",
            "(dispatch_state <> 'dispatched'::text)",
        ),
        (
            "ix_client_requests_tenant_status_created",
            "client_requests",
            "tenant_id, status, created_at",
            "",
        ),
        (
            "ix_client_requests_submission",
            "client_requests",
            "tenant_id, submission_id",
            "(submission_id IS NOT NULL)",
        ),
        (
            "ix_client_requests_author_created",
            "client_requests",
            "author_operator_id, created_at",
            "",
        ),
        (
            "ix_client_request_replies_request_created",
            "client_request_replies",
            "tenant_id, request_id, created_at",
            "",
        ),
    ],
)
def test_ledger_index(
    database: Database, name: str, table: str, keys: str, predicate: str
) -> None:
    assert index_state(database.engine, name) == (True, False, predicate)
    assert f" ON coord.{table} USING btree ({keys})" in index_definition(
        database.engine, name
    )


# --- submissions -----------------------------------------------------------------


def test_submission_vocabularies_and_idempotency(conn: Connection) -> None:
    tenant = _tenant(conn)
    author = _operator(conn, tenant)
    prefix = "client_request_submissions"
    for state in (
        "queued",
        "dispatched",
        "held_autonomy",
        "held_rate",
        "held_cap",
        "held_no_device",
        "failed",
    ):
        _submission(conn, tenant, dispatch_state=state)
    for autonomy in ("acknowledge", "plan", "implement"):
        _submission(conn, tenant, autonomy=autonomy)
    _submission(
        conn,
        tenant,
        idempotency_key="x" * 100,
        dispatch_reason="x" * 500,
        work_unit_slug="x" * 200,
    )
    refusals: list[tuple[dict[str, object], str]] = [
        ({"dispatch_state": "running"}, "dispatch_state_check"),
        ({"viewport": "tablet"}, "viewport_check"),
        ({"item_count": 0}, "item_count_check"),
        ({"item_count": 11}, "item_count_check"),
        ({"autonomy": "always"}, "autonomy_check"),
        ({"author_class": "agent"}, "author_class_check"),
        ({"width": 0}, "size_check"),
        ({"height": 10001}, "size_check"),
        ({"commit_sha": "abc"}, "commit_sha_check"),
        ({"idempotency_key": ""}, "idempotency_key_check"),
        ({"idempotency_key": "x" * 101}, "idempotency_key_check"),
        ({"dispatch_reason": "x" * 501}, "dispatch_reason_check"),
        ({"work_unit_slug": "x" * 201}, "work_unit_slug_check"),
        ({"screen_key": "x" * 81}, "screen_key_check"),
        ({"screen_title": "x" * 81}, "screen_title_check"),
        ({"screen_path": "x" * 301}, "screen_path_check"),
    ]
    for values, name in refusals:
        assert _failure(conn, lambda v=values: _submission(conn, tenant, **v)) == (
            _CHECK,
            f"{prefix}_{name}",
        ), values

    first = _submission(
        conn, tenant, author_operator_id=author, idempotency_key="one-send"
    )
    state = conn.execute(
        text(
            "SELECT dispatch_state FROM coord.client_request_submissions "
            "WHERE submission_id = :s"
        ),
        {"s": first},
    ).scalar_one()
    assert state == "pending"
    assert _failure(
        conn,
        lambda: _submission(
            conn, tenant, author_operator_id=author, idempotency_key="one-send"
        ),
    ) == (_UNIQUE, "uq_client_request_submissions_idempotency")
    _submission(
        conn,
        tenant,
        author_operator_id=_operator(conn, tenant),
        idempotency_key="one-send",
    )


def test_idempotency_key_binds_only_a_named_author(conn: Connection) -> None:
    """Two NULL authors never collide, so deleting two operators cannot fail here.

    It is also why coord's writer must refuse a submission without an author.
    """
    tenant = _tenant(conn)
    for _ in range(2):
        _submission(conn, tenant, author_operator_id=None, idempotency_key="one-send")
    assert _count(conn, "client_request_submissions", tenant) == 2


def test_submission_payload_sha_and_frame_path_required(conn: Connection) -> None:
    tenant = _tenant(conn)
    for column in ("payload_sha256", "frame_path"):
        assert _failure(
            conn, lambda c=column: _submission(conn, tenant, **{c: None})
        ) == (_NOT_NULL, column)
    for digest in ("A" * 64, "a" * 63, "a" * 65):
        assert _failure(
            conn, lambda d=digest: _submission(conn, tenant, payload_sha256=d)
        ) == (_CHECK, "client_request_submissions_payload_sha256_check"), digest
    for column in ("frame_path", "snapshot_path"):
        _submission(conn, tenant, **{column: "x" * 300})
        assert _failure(
            conn, lambda c=column: _submission(conn, tenant, **{c: "x" * 301})
        ) == (_CHECK, f"client_request_submissions_{column}_check")
    # None of the writers names a primary key, so each returned id is a default.
    submission = _submission(conn, tenant, snapshot_path=None)
    request = _screen_note(conn, tenant, submission_id=submission)
    reply = _reply(conn, tenant, request)
    assert all(isinstance(i, uuid.UUID) for i in (submission, request, reply))


def test_settled_at_nullable(conn: Connection) -> None:
    submission = _submission(conn, _tenant(conn))
    where = "WHERE submission_id = :s"
    read = text(f"SELECT settled_at FROM coord.client_request_submissions {where}")
    assert conn.execute(read, {"s": submission}).scalar_one() is None
    conn.execute(
        text(f"UPDATE coord.client_request_submissions SET settled_at = now() {where}"),
        {"s": submission},
    )
    assert conn.execute(read, {"s": submission}).scalar_one() is not None


@pytest.mark.parametrize("child", ["request-submission", "reply-request"])
def test_composite_keys_refuse_another_tenants_parent(
    conn: Connection, child: str
) -> None:
    ours, theirs = _tenant(conn), _tenant(conn)
    if child == "request-submission":
        parent = _submission(conn, theirs)
        _screen_note(conn, theirs, submission_id=parent)
        result = _failure(conn, lambda: _screen_note(conn, ours, submission_id=parent))
        assert result == (_FOREIGN_KEY, "client_requests_submission_fkey")
    else:
        parent = _request(conn, theirs)
        _reply(conn, theirs, parent)
        result = _failure(conn, lambda: _reply(conn, ours, parent))
        assert result == (_FOREIGN_KEY, "client_request_replies_request_fkey")


def test_ledger_cascades_with_tenant_and_submission(conn: Connection) -> None:
    tenant = _tenant(conn)
    submission = _submission(conn, tenant)
    _reply(conn, tenant, _screen_note(conn, tenant, submission_id=submission))
    _reply(conn, tenant, _request(conn, tenant))

    conn.execute(
        text("DELETE FROM coord.client_request_submissions WHERE submission_id = :s"),
        {"s": submission},
    )
    # The plain request and its reply hang under no submission, so they stay.
    assert _count(conn, "client_requests", tenant) == 1
    assert _count(conn, "client_request_replies", tenant) == 1

    _submission(conn, tenant)
    conn.execute(text("DELETE FROM coord.tenants WHERE tenant_id = :t"), {"t": tenant})
    for table in _NEW_TABLES:
        assert _count(conn, table, tenant) == 0, table


def test_author_deleted_sets_null_rows_stay(conn: Connection) -> None:
    tenant = _tenant(conn)
    author = _operator(conn, tenant)
    _submission(conn, tenant, author_operator_id=author)
    request = _request(conn, tenant, author_operator_id=author)
    _reply(conn, tenant, request, author_operator_id=author)
    conn.execute(
        text("DELETE FROM coord.operators WHERE operator_id = :o"), {"o": author}
    )
    for table in _NEW_TABLES[1:]:
        authors = conn.execute(
            text(f"SELECT author_operator_id FROM coord.{table} WHERE tenant_id = :t"),
            {"t": tenant},
        ).scalars()
        assert list(authors) == [None], table


# --- running it again, and back ------------------------------------------------------


@pytest.mark.parametrize(
    "held", ["client_question", "coord_invitation", "submission", "request", "reply"]
)
def test_downgrade_refuses_while_rows_exist(database: Database, held: str) -> None:
    engine, url = database.engine, database.url
    table = {
        "client_question": "agent_questions",
        "coord_invitation": "client_invitations",
        "submission": "client_request_submissions",
        "request": "client_requests",
        "reply": "client_request_replies",
    }[held]
    with engine.begin() as conn:
        tenant = _tenant(conn)
        if held == "client_question":
            _question(conn, tenant, "client")
        elif held == "coord_invitation":
            _invitation(conn, tenant)
        elif held == "submission":
            _submission(conn, tenant)
        elif held == "request":
            _request(conn, tenant)
        else:
            _reply(conn, tenant, _request(conn, tenant))
    before = _coord_catalog(engine)
    try:
        refused = run_alembic(
            backend_root(),
            url,
            "downgrade",
            _PARENT_REVISION_ID,
            expect_success=False,
        )
        assert "bizclient_01: refusing to downgrade" in refused.stderr
        assert f"coord.{table} holds" in refused.stderr
        assert _coord_catalog(engine) == before, "a refused downgrade changes nothing"
        with engine.connect() as conn:
            assert _count(conn, table, tenant) == 1
    finally:
        with engine.begin() as conn:
            conn.execute(
                text("DELETE FROM coord.agent_questions WHERE tenant_id = :t"),
                {"t": tenant},
            )
            conn.execute(
                text("DELETE FROM coord.tenants WHERE tenant_id = :t"), {"t": tenant}
            )


def test_upgrade_downgrade_upgrade_leaves_no_residue(database: Database) -> None:
    engine, url, root = database.engine, database.url, backend_root()
    at_revision = _coord_catalog(engine)
    run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
    try:
        assert _coord_catalog(engine) == database.parent_catalog
        for table in _NEW_TABLES:
            assert not table_exists(engine, "coord", table), table
        with engine.connect() as conn:
            tenant = _tenant(conn)
            assert _failure(conn, lambda: _question(conn, tenant, "client")) == (
                _CHECK,
                "coord_agent_questions_audience_check",
            )
    finally:
        run_alembic(root, url, "upgrade", _REVISION_ID)
    assert _coord_catalog(engine) == at_revision


def test_upgrade_can_run_again_and_keeps_valid_indexes(database: Database) -> None:
    """The retry after a failure in the part that runs outside a transaction."""
    engine, url, root = database.engine, database.url, backend_root()
    names = ("ix_notifications_client_portal", "idx_agent_questions_client_open")
    before = _coord_catalog(engine)
    oids = {name: index_oid(engine, name) for name in names}
    run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
    run_alembic(root, url, "upgrade", _REVISION_ID)
    assert _coord_catalog(engine) == before
    assert {name: index_oid(engine, name) for name in names} == oids


def test_upgrade_finishes_after_failing_outside_the_transaction(
    database: Database,
) -> None:
    """The first part is committed; one check is unvalidated and no index is built."""
    engine, url, root = database.engine, database.url, backend_root()
    names = ("ix_notifications_client_portal", "idx_agent_questions_client_open")
    check = "coord_agent_questions_client_settlement_check"
    before = _coord_catalog(engine)
    with engine.begin() as conn:
        for name in names:
            conn.execute(text(f"DROP INDEX coord.{name}"))
        conn.execute(
            text(
                f"ALTER TABLE coord.agent_questions DROP CONSTRAINT {check}, "
                f"ADD CONSTRAINT {check} CHECK (client_settlement IS NULL OR "
                "client_settlement IN ('confirmed', 'changed')) NOT VALID"
            )
        )
    broken = constraint_state(engine, "agent_questions", check)
    assert broken is not None and not broken.validated
    run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
    run_alembic(root, url, "upgrade", _REVISION_ID)
    assert _coord_catalog(engine) == before
    for name in _QUESTION_CHECKS:
        state = constraint_state(engine, "agent_questions", name)
        assert state is not None and state.validated, name
    assert all(index_state(engine, name)[0] for name in names)


def test_upgrade_rebuilds_an_invalid_leftover_index(database: Database) -> None:
    engine, url, root = database.engine, database.url, backend_root()
    if not is_superuser(engine):
        pytest.skip("marking an index invalid needs a superuser")
    names = ("ix_notifications_client_portal", "idx_agent_questions_client_open")
    for name in names:
        invalidate_index(engine, name)
        assert not index_state(engine, name)[0]
    run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
    run_alembic(root, url, "upgrade", _REVISION_ID)
    for name in names:
        assert index_exists(engine, name)
        assert index_state(engine, name)[0], f"{name} must be rebuilt"


# --- how it is written ------------------------------------------------------------------


def test_upgrade_is_house_style() -> None:
    calls = upgrade_execute_calls(_PATH)
    statements = []
    for call in calls:
        assert call.sql is not None, "every op.execute takes ONE static literal"
        statements.append((collapsed(call.sql), call.in_autocommit_block))
    assert statements[0] == ("SET LOCAL lock_timeout = '3s'", False)
    for sql, outside_transaction in statements:
        assert not re.search(r"\bRESET\b", sql, re.I), sql
        needs_autocommit = bool(re.search(r"\bCONCURRENTLY\b|\bVALIDATE\b", sql))
        assert needs_autocommit == outside_transaction, sql
    concurrent = [s for s, _ in statements if s.startswith("CREATE INDEX CONCURRENTLY")]
    validated = [s for s, _ in statements if "VALIDATE CONSTRAINT" in s]
    assert len(concurrent) == 2
    assert len(validated) == len(_QUESTION_CHECKS)
    # Without NOT VALID the table is scanned under ACCESS EXCLUSIVE, and the final
    # catalog looks the same.
    added = " ".join(s for s, _ in statements if "ADD CONSTRAINT" in s)
    assert added.count("ADD CONSTRAINT") == len(_QUESTION_CHECKS)
    assert added.count("NOT VALID") == len(_QUESTION_CHECKS)

    revisions = []
    for path in _PATH.parent.glob("bizclient_01*.py"):
        for node in ast.parse(path.read_text(encoding="utf-8")).body:
            if (
                isinstance(node, ast.AnnAssign)
                and ast.unparse(node.target) == "revision"
            ):
                revisions.append(ast.literal_eval(node.value))
    assert revisions == [_REVISION_ID], "one new file"
