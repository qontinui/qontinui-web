"""Behaviour test for ``user_outcomes_01``: the store of real-user outcomes.

The contracts pinned here are the ones coord's outcome route and coverage read
rely on (plan
``2026-12-27-observer-verdicts-are-not-kept-beside-the-real-user-outcomes-that-could-test-them``
Phase 3):

1. **Shape** - the exact columns and indexes, and which columns have a default:
   no fact the server must establish has one.
2. **Every vocabulary is enumerated with literal words**, and a word outside it
   is refused.
3. **Each constraint refuses its own violation and nothing else does**: the
   refusal names the constraint, and with that one constraint dropped the same
   row is accepted.
4. **Append-only** - identical reports, two reporters and an undo are all kept,
   and the latest row per reporter can be told.
5. **Lock bound and comments** - both directions bound their lock wait before
   any other statement, and each column comment is on its own column.
6. **Walk** - downgrade removes the table, and re-running the upgrade is a no-op
   that keeps existing rows.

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
    column_comment,
    declared_parent_revision_id,
    ephemeral_database,
    index_exists,
    load_revision_module,
    recorded_sql,
    run_alembic,
    scalar,
    table_exists,
)

_REVISION_ID = "user_outcomes_01"
_REVISION_FILENAME = "user_outcomes_01_create.py"
_PARENT_REVISION_ID = declared_parent_revision_id(
    (backend_root() / "alembic" / "versions" / _REVISION_FILENAME).read_text(
        encoding="utf-8"
    ),
    _REVISION_FILENAME,
)

# name -> (data_type, nullable, default), shared with coord's Rust code.
_EXPECTED_COLUMNS: dict[str, tuple[str, str, str | None]] = {
    "outcome_id": ("uuid", "NO", "gen_random_uuid()"),
    "tenant_id": ("uuid", "NO", None),
    "repo": ("text", "NO", None),
    "pr_number": ("integer", "NO", None),
    "head_sha": ("text", "NO", None),
    "landed_sha": ("text", "NO", None),
    "outcome": ("text", "NO", None),
    "origin": ("text", "NO", None),
    "prompted": ("boolean", "NO", None),
    "channel": ("text", "NO", None),
    "reporter_class": ("text", "YES", None),
    "reporter_ref": ("text", "NO", None),
    "recorded_at": ("timestamp with time zone", "NO", "clock_timestamp()"),
}

_INDEXES = {
    "ix_user_outcomes_latest_per_reporter": (
        "(tenant_id, repo, pr_number, reporter_ref, recorded_at DESC, outcome_id DESC)"
    ),
    "ix_user_outcomes_tenant_origin_recorded": "(tenant_id, origin, recorded_at)",
}

_VOCABULARIES: dict[str, tuple[str, ...]] = {
    "outcome": ("held", "failed", "worked_around", "withdrawn"),
    "origin": ("user_principal", "agent_reported"),
    "reporter_class": ("operator", "end_user"),
}

# column -> how its comment starts. Every other column has none.
_COMMENTS = {
    "origin": "user_principal: the request carried the web application's own client",
    "prompted": "True when the surface asked for the report.",
    "reporter_class": "operator (an operator or a developer) or end_user. NULL:",
    "reporter_ref": "Opaque id of the authenticated principal.",
}

_TENANT = uuid.UUID("2f6d1b8e-73c4-4a59-9e10-c5b7a8d2f346")

_LATEST_PER_REPORTER = """
    SELECT DISTINCT ON (reporter_ref) reporter_ref, outcome
      FROM coord.user_outcomes
     WHERE tenant_id = :tid AND repo = :repo AND pr_number = :pr
     ORDER BY reporter_ref, recorded_at DESC, outcome_id DESC
"""


def _row(**overrides: object) -> dict[str, object]:
    """A valid row of a rebased land, with ``overrides`` applied."""
    return {
        "tenant_id": _TENANT,
        "repo": "qontinui/qontinui-coord",
        "pr_number": 7,
        "head_sha": "a" * 40,
        "landed_sha": "0123456789" * 4,
        "outcome": "failed",
        "origin": "user_principal",
        "prompted": False,
        "channel": "lands_page",
        "reporter_class": "operator",
        "reporter_ref": str(uuid.uuid4()),
    } | overrides


def _insert(conn: Connection, row: dict[str, object]) -> None:
    columns = ", ".join(row)
    values = ", ".join(f":{name}" for name in row)
    conn.execute(
        text(f"INSERT INTO coord.user_outcomes ({columns}) VALUES ({values})"), row
    )


def _accepted(engine: Engine, row: dict[str, object]) -> None:
    with engine.begin() as conn:
        _insert(conn, row)


def _seed_tenant(engine: Engine, tenant_id: uuid.UUID = _TENANT) -> None:
    with engine.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO coord.tenants (tenant_id, slug, display_name) "
                "VALUES (:tid, :slug, :slug)"
            ),
            {"tid": tenant_id, "slug": f"t-{tenant_id}"},
        )


def _refused_only_by(engine: Engine, row: dict[str, object], constraint: str) -> None:
    """``constraint`` refuses ``row``, and without it nothing else does."""
    with pytest.raises(IntegrityError) as excinfo:
        _accepted(engine, row)
    diag = getattr(excinfo.value.orig, "diag", None)
    assert diag is not None and diag.constraint_name == constraint, (
        f"expected {constraint} to refuse {row!r}, got {excinfo.value.orig!r}"
    )
    with engine.connect() as conn:
        with conn.begin() as trans:
            conn.execute(
                text(f"ALTER TABLE coord.user_outcomes DROP CONSTRAINT {constraint}")
            )
            _insert(conn, row)
            trans.rollback()


def _columns(engine: Engine) -> dict[str, tuple[str, str, str | None]]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                """
                SELECT column_name, data_type, is_nullable, column_default
                  FROM information_schema.columns
                 WHERE table_schema = 'coord' AND table_name = 'user_outcomes'
                """
            )
        ).all()
    return {name: (dtype, null, default) for name, dtype, null, default in rows}


@pytest.fixture(scope="module")
def upgraded() -> Iterator[Engine]:
    """One database at this revision, shared by the tests that only add rows."""
    with ephemeral_database(admin_url_or_skip(fail_in_ci=True), "useroutc") as (
        engine,
        url,
    ):
        run_alembic(backend_root(), url, "upgrade", _REVISION_ID)
        _seed_tenant(engine)
        yield engine


def test_columns_and_defaults(upgraded: Engine) -> None:
    assert _columns(upgraded) == _EXPECTED_COLUMNS


def test_indexes_and_the_only_unique_key_is_the_primary_key(upgraded: Engine) -> None:
    with upgraded.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT indexname, indexdef FROM pg_indexes "
                "WHERE schemaname = 'coord' AND tablename = 'user_outcomes'"
            )
        ).all()
    stored = {row.indexname: row.indexdef for row in rows}
    assert set(stored) == {"user_outcomes_pkey", *_INDEXES}
    for name, columns in _INDEXES.items():
        assert stored[name] == (
            f"CREATE INDEX {name} ON coord.user_outcomes USING btree {columns}"
        )


@pytest.mark.parametrize("step", ["upgrade", "downgrade"])
def test_the_first_statement_bounds_the_lock_wait(
    monkeypatch: pytest.MonkeyPatch, step: str
) -> None:
    module = load_revision_module(
        backend_root() / "alembic" / "versions" / _REVISION_FILENAME, _REVISION_ID
    )
    statements = recorded_sql(module, step, monkeypatch)
    assert statements[0] == "SET LOCAL lock_timeout = '3s'"
    assert not [sql for sql in statements[1:] if "lock_timeout" in sql]


@pytest.mark.parametrize("column", sorted(_EXPECTED_COLUMNS))
def test_each_comment_is_on_its_own_column(upgraded: Engine, column: str) -> None:
    comment = column_comment(upgraded, "user_outcomes", column)
    if column not in _COMMENTS:
        assert comment is None
    else:
        assert comment is not None and comment.startswith(_COMMENTS[column])


def test_the_origin_comment_covers_test_accounts(upgraded: Engine) -> None:
    comment = column_comment(upgraded, "user_outcomes", "origin") or ""
    assert (
        "agent_reported: every row coord did not establish as user_principal, "
        "including test accounts signed in through the web application."
    ) in comment


@pytest.mark.parametrize(
    ("column", "word"),
    [(column, word) for column, words in _VOCABULARIES.items() for word in words],
)
def test_word_is_accepted(upgraded: Engine, column: str, word: str) -> None:
    _accepted(upgraded, _row(**{column: word}))


@pytest.mark.parametrize(
    ("column", "value"),
    [
        ("repo", "x" * 200),
        ("channel", "a" + "z9_" * 21),
        ("reporter_ref", "Az09._:-" * 25),
    ],
)
def test_the_longest_and_widest_value_is_accepted(
    upgraded: Engine, column: str, value: str
) -> None:
    assert len(value) == {"repo": 200, "channel": 64, "reporter_ref": 200}[column]
    _accepted(upgraded, _row(**{column: value}))


@pytest.mark.parametrize("column", sorted(_VOCABULARIES))
@pytest.mark.parametrize("word", ["", "unknown", "Held", "developer"])
def test_word_outside_the_vocabulary_is_refused(
    upgraded: Engine, column: str, word: str
) -> None:
    _refused_only_by(upgraded, _row(**{column: word}), f"user_outcomes_{column}_check")


@pytest.mark.parametrize(
    "column",
    [name for name, (_, nullable, _) in _EXPECTED_COLUMNS.items() if nullable == "NO"],
)
def test_null_is_refused(upgraded: Engine, column: str) -> None:
    with pytest.raises(IntegrityError) as excinfo:
        _accepted(upgraded, _row(**{column: None}))
    diag = getattr(excinfo.value.orig, "diag", None)
    assert diag is not None
    assert (diag.sqlstate, diag.column_name) == ("23502", column)


@pytest.mark.parametrize(
    "column",
    [
        name
        for name, (_, nullable, default) in _EXPECTED_COLUMNS.items()
        if nullable == "NO" and default is None
    ],
)
def test_an_omitted_fact_is_refused_not_defaulted(
    upgraded: Engine, column: str
) -> None:
    row = _row()
    del row[column]
    with pytest.raises(IntegrityError) as excinfo:
        _accepted(upgraded, row)
    diag = getattr(excinfo.value.orig, "diag", None)
    assert diag is not None
    assert (diag.sqlstate, diag.column_name) == ("23502", column)


def test_an_unestablished_reporter_class_stays_null(upgraded: Engine) -> None:
    row = _row(origin="agent_reported")
    del row["reporter_class"]
    _accepted(upgraded, row)
    assert (
        scalar(
            upgraded,
            "SELECT reporter_class FROM coord.user_outcomes WHERE reporter_ref = :ref",
            ref=row["reporter_ref"],
        )
        is None
    )


@pytest.mark.parametrize(
    ("overrides", "constraint"),
    [
        ({"reporter_class": None}, "user_principal_has_class_check"),
        ({"head_sha": "a" * 39}, "head_sha_shape_check"),
        ({"head_sha": "A" * 40}, "head_sha_shape_check"),
        ({"landed_sha": "A" * 40}, "landed_sha_shape_check"),
        ({"landed_sha": ""}, "landed_sha_shape_check"),
        ({"landed_sha": "a" * 41}, "landed_sha_shape_check"),
        ({"pr_number": 0}, "pr_number_check"),
        ({"repo": ""}, "repo_shape_check"),
        ({"repo": "x" * 201}, "repo_shape_check"),
        ({"repo": "it broke"}, "repo_shape_check"),
        ({"repo": "it\nbroke"}, "repo_shape_check"),
        ({"channel": ""}, "channel_shape_check"),
        ({"channel": "it broke when I clicked"}, "channel_shape_check"),
        ({"channel": "Lands_page"}, "channel_shape_check"),
        ({"channel": "1lands_page"}, "channel_shape_check"),
        ({"channel": "x" * 65}, "channel_shape_check"),
        ({"reporter_ref": ""}, "reporter_ref_shape_check"),
        ({"reporter_ref": "someone@example.com"}, "reporter_ref_shape_check"),
        ({"reporter_ref": "Some One"}, "reporter_ref_shape_check"),
        ({"reporter_ref": "x" * 201}, "reporter_ref_shape_check"),
    ],
)
def test_row_is_refused(
    upgraded: Engine, overrides: dict[str, object], constraint: str
) -> None:
    _refused_only_by(upgraded, _row(**overrides), f"user_outcomes_{constraint}")


def test_an_unknown_tenant_is_refused(upgraded: Engine) -> None:
    _refused_only_by(
        upgraded, _row(tenant_id=uuid.uuid4()), "user_outcomes_tenant_id_fkey"
    )


def test_rows_go_with_their_tenant(upgraded: Engine) -> None:
    tenant = uuid.uuid4()
    _seed_tenant(upgraded, tenant)
    _accepted(upgraded, _row(tenant_id=tenant))
    with upgraded.begin() as conn:
        conn.execute(
            text("DELETE FROM coord.tenants WHERE tenant_id = :tid"), {"tid": tenant}
        )
    count = "SELECT count(*) FROM coord.user_outcomes WHERE tenant_id = :tid"
    assert scalar(upgraded, count, tid=tenant) == 0


def test_every_report_is_kept_and_the_latest_per_reporter_is_told(
    upgraded: Engine,
) -> None:
    """Two reporters, a repeat and an undo, all in ONE transaction."""
    change: dict[str, object] = {"repo": "qontinui/latest", "pr_number": 41}
    with upgraded.begin() as conn:
        for ref, outcome in [
            ("reporter-a", "failed"),
            ("reporter-b", "failed"),
            ("reporter-b", "failed"),
            ("reporter-a", "withdrawn"),
        ]:
            _insert(conn, _row(**change, reporter_ref=ref, outcome=outcome))
    params = {"tid": _TENANT, "repo": change["repo"], "pr": change["pr_number"]}
    with upgraded.connect() as conn:
        latest = conn.execute(text(_LATEST_PER_REPORTER), params).all()
    assert [tuple(row) for row in latest] == [
        ("reporter-a", "withdrawn"),
        ("reporter-b", "failed"),
    ]
    count = "SELECT count(*) FROM coord.user_outcomes WHERE repo = :repo"
    assert scalar(upgraded, count, repo=change["repo"]) == 4


@pytest.mark.parametrize("role", ["coord_tenant", "coord_tenant_preflight"])
@pytest.mark.parametrize("privilege", ["SELECT", "INSERT"])
def test_tenant_roles_can_read_and_write(
    upgraded: Engine, role: str, privilege: str
) -> None:
    assert (
        scalar(
            upgraded,
            "SELECT has_table_privilege(:role, 'coord.user_outcomes', :privilege)",
            role=role,
            privilege=privilege,
        )
        is True
    )


def test_downgrade_removes_it_and_a_second_upgrade_is_a_no_op() -> None:
    root = backend_root()
    with ephemeral_database(admin_url_or_skip(fail_in_ci=True), "useroutc_walk") as (
        engine,
        url,
    ):
        run_alembic(root, url, "upgrade", _PARENT_REVISION_ID)
        assert not table_exists(engine, "coord", "user_outcomes")

        run_alembic(root, url, "upgrade", _REVISION_ID)
        _seed_tenant(engine)
        _accepted(engine, _row())

        # Stamp back WITHOUT a downgrade, so the DDL re-runs over a live table.
        run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert scalar(engine, "SELECT version_num FROM alembic_version") == _REVISION_ID
        assert _columns(engine) == _EXPECTED_COLUMNS
        assert scalar(engine, "SELECT count(*) FROM coord.user_outcomes") == 1

        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        assert not table_exists(engine, "coord", "user_outcomes")
        for name in _INDEXES:
            assert not index_exists(engine, name), f"index {name} survived downgrade"

        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert _columns(engine) == _EXPECTED_COLUMNS
        assert scalar(engine, "SELECT count(*) FROM coord.user_outcomes") == 0
