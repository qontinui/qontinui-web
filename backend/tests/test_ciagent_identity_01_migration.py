"""Structural and round-trip test for alembic ``ciagent_identity_01``.

Plan ``2026-12-08-a-ci-agent-can-claim-another-hosts-identity-and-runners-and-no-door-retires-a-computer``
Phase 1: the identity pin on ``coord.ci_host_agents`` (plan D1) and the refused
runner claim on ``coord.computer_services`` (plan D2), the four columns coord's
Phases 2-4 read and write.

Like ``cihost_01_ci_host_agent_fleet``'s and ``coord_computers_01``'s tests
this does NOT pin the parent revision: ``down_revision`` is re-pointed at the
merged head when another revision lands first, so the parent is parsed at
runtime and the chain is asserted WELL-FORMED instead (one real parent, this
file its only child).

Without a database (always runs):

* the lock bound is the first statement of both directions and is never reset;
* every ``ADD COLUMN`` is ``IF NOT EXISTS``, every ``ADD CONSTRAINT`` would end
  ``NOT VALID`` (there are none: each CHECK rides its ``ADD COLUMN``), and an
  upgrade ``ALTER`` carries no other subcommand -- the two forms coord's
  migration classifier admits;
* the four columns, their types, the five named CHECK bodies, the hash pattern
  (read against ``ck_computers_identity_hash`` in ``coord_computers_01``) and the
  four refusal reasons;
* the index is built ``CONCURRENTLY IF NOT EXISTS``, last, inside
  ``autocommit_block()``; the offline render commits the column DDL before it;
* ``coord.ci_host_agents`` is locked before ``coord.computer_services`` both ways;
* the downgrade removes exactly what the upgrade adds; nothing outside it
  carries a destructive token (coord's E6), a bind parameter, or a column drop.

With a database (the test Postgres ``conftest.py`` derives: ``localhost:5432``
by default, overridden by ``QONTINUI_TEST_PG=host:port`` or
``QONTINUI_TEST_PG_DSN``; skipped when it is unreachable): upgrade from the
parent over pre-existing rows; the catalog
gains exactly the four nullable, default-less columns, five validated CHECKs and
one valid non-unique partial index, and nothing else changes; every CHECK
refuses its bad rows by name and admits the good ones; the upgrade re-runs
cleanly after a stamp back to the parent and after a build that died with the
column DDL committed; downgrade restores the parent's catalog exactly with the
rows intact, and a second upgrade restores this revision's.

With a superuser role as well (skipped otherwise): an index a killed build left
INVALID survives the re-run, which stamps this revision anyway, and
``REINDEX INDEX CONCURRENTLY``, the remedy the revision names, rebuilds it
valid with no stamp and no schema change.
"""

from __future__ import annotations

import ast
import re
import sys
import uuid
from datetime import UTC, datetime
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    ENTER_AUTOCOMMIT,
    LEAVE_AUTOCOMMIT,
    admin_database_url,
    assert_in_order,
    backend_root,
    can_connect,
    column_comment,
    comment_body_from_source,
    declared_parent_revision_id,
    declared_parent_revision_ids,
    destructive_words_outside_downgrade,
    ephemeral_database,
    index_state,
    invalidate_index,
    is_superuser,
    load_revision_module,
    offline_framing,
    run_alembic,
    scalar,
    statement_shape,
    upgrade_execute_calls,
)

_REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(_REPO_ROOT / "scripts" / "ci"))

import check_coord_column_drops as guard  # noqa: E402

_REVISION_ID = "ciagent_identity_01"
_REVISION_FILENAME = "ciagent_identity_01_pin_and_runner_claim_refusal.py"
_OFFLINE_URL = "postgresql://nobody:nothing@127.0.0.1:1/ciagent_identity_01"

_AGENTS = "ci_host_agents"
_SERVICES = "computer_services"
_TABLES = (_AGENTS, _SERVICES)
_LOCK_BOUND = "SET LOCAL lock_timeout = '3s'"

_INDEX = "ix_ci_host_agents_tenant_identity"
_CREATE_INDEX = (
    "CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_ci_host_agents_tenant_identity "
    "ON coord.ci_host_agents (tenant_id, identity_hash) "
    "WHERE identity_hash IS NOT NULL AND revoked_at IS NULL"
)

#: The pattern of ``ck_computers_identity_hash``: a pinned value is always one a
#: ``coord.computers`` row can hold.
_HASH_PATTERN = "^[0-9a-f]{64}$"

#: Plan D2's refusal reasons, in the plan's order.
_REFUSAL_REASONS = (
    "no_registration_known",
    "declares_no_host",
    "declares_another_host",
    "leased_to_another_host",
)

#: ``(table, column) -> declared type`` as the upgrade source spells it.
_SOURCE_COLUMNS = {
    (_AGENTS, "identity_hash"): "TEXT",
    (_AGENTS, "identity_pinned_at"): "TIMESTAMPTZ",
    (_SERVICES, "refused_runner_name"): "TEXT",
    (_SERVICES, "runner_claim_refusal"): "TEXT",
}

#: ``constraint -> (table, CHECK as the source spells it, whitespace-collapsed)``.
_SOURCE_CHECKS = {
    "ck_ci_host_agents_identity_hash": (
        _AGENTS,
        f"CHECK (identity_hash IS NULL OR identity_hash ~ '{_HASH_PATTERN}')",
    ),
    "ck_ci_host_agents_identity_paired": (
        _AGENTS,
        "CHECK ((identity_hash IS NULL) = (identity_pinned_at IS NULL))",
    ),
    "ck_computer_services_runner_name_excludes_refused": (
        _SERVICES,
        "CHECK (runner_name IS NULL OR refused_runner_name IS NULL)",
    ),
    "ck_computer_services_runner_claim_refusal": (
        _SERVICES,
        "CHECK (runner_claim_refusal IN ("
        + ", ".join(f"'{r}'" for r in _REFUSAL_REASONS)
        + "))",
    ),
    "ck_computer_services_refusal_paired": (
        _SERVICES,
        "CHECK ((refused_runner_name IS NULL) = (runner_claim_refusal IS NULL))",
    ),
}

# What the catalog gains, as PostgreSQL renders it.
_ADDED_COLUMNS = {
    (_AGENTS, "identity_hash"): ("text", "YES", None),
    (_AGENTS, "identity_pinned_at"): ("timestamp with time zone", "YES", None),
    (_SERVICES, "refused_runner_name"): ("text", "YES", None),
    (_SERVICES, "runner_claim_refusal"): ("text", "YES", None),
}
_ADDED_CONSTRAINTS = {
    (_AGENTS, "ck_ci_host_agents_identity_hash"): (
        "c",
        True,
        "CHECK (((identity_hash IS NULL) OR (identity_hash ~ '^[0-9a-f]{64}$'::text)))",
    ),
    (_AGENTS, "ck_ci_host_agents_identity_paired"): (
        "c",
        True,
        "CHECK (((identity_hash IS NULL) = (identity_pinned_at IS NULL)))",
    ),
    (_SERVICES, "ck_computer_services_runner_name_excludes_refused"): (
        "c",
        True,
        "CHECK (((runner_name IS NULL) OR (refused_runner_name IS NULL)))",
    ),
    (_SERVICES, "ck_computer_services_runner_claim_refusal"): (
        "c",
        True,
        "CHECK ((runner_claim_refusal = ANY (ARRAY['no_registration_known'::text, "
        "'declares_no_host'::text, 'declares_another_host'::text, "
        "'leased_to_another_host'::text])))",
    ),
    (_SERVICES, "ck_computer_services_refusal_paired"): (
        "c",
        True,
        "CHECK (((refused_runner_name IS NULL) = (runner_claim_refusal IS NULL)))",
    ),
}
_ADDED_INDEXES = {
    (_AGENTS, _INDEX): (
        "CREATE INDEX ix_ci_host_agents_tenant_identity ON coord.ci_host_agents "
        "USING btree (tenant_id, identity_hash) "
        "WHERE ((identity_hash IS NOT NULL) AND (revoked_at IS NULL))"
    ),
}

_needs_pg = pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason=(
        "test Postgres unreachable via DATABASE_URL (under pytest, conftest.py "
        "derives DATABASE_URL: localhost:5432 by default, overridden by "
        "QONTINUI_TEST_PG=host:port or QONTINUI_TEST_PG_DSN)"
    ),
)


def _revision_path() -> Path:
    return backend_root() / "alembic" / "versions" / _REVISION_FILENAME


def _revision_source() -> str:
    return _revision_path().read_text(encoding="utf-8")


def _parent() -> str:
    """This revision's own ``down_revision``, parsed at runtime -- never pinned."""
    return declared_parent_revision_id(_revision_source(), _REVISION_FILENAME)


def _function(name: str) -> ast.FunctionDef:
    tree = ast.parse(_revision_source(), filename=str(_revision_path()))
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name == name:
            return node
    raise AssertionError(f"{_REVISION_FILENAME} has no top-level {name}()")


def _shape(name: str) -> tuple[str, ...]:
    return statement_shape(_function(name))


def _subcommands(statement: str) -> tuple[str, list[str]]:
    """``(table, subcommands)`` of one collapsed ``ALTER TABLE coord.<t> ...``.

    Splits on the commas at parenthesis depth 0 outside a string literal, so
    the commas of a CHECK's ``IN`` list stay inside their subcommand.
    """
    match = re.fullmatch(r"ALTER TABLE coord\.(\w+) (.*)", statement)
    assert match, statement
    parts: list[str] = []
    current: list[str] = []
    depth, quoted = 0, False
    for ch in match.group(2):
        if ch == "'":
            quoted = not quoted
        elif not quoted and ch == "(":
            depth += 1
        elif not quoted and ch == ")":
            depth -= 1
        elif not quoted and depth == 0 and ch == ",":
            parts.append("".join(current).strip())
            current = []
            continue
        current.append(ch)
    parts.append("".join(current).strip())
    return match.group(1), parts


def _alters(name: str) -> list[tuple[str, list[str]]]:
    return [_subcommands(s) for s in _shape(name) if s.startswith("ALTER TABLE")]


def _upgrade_columns() -> dict[tuple[str, str], tuple[str, dict[str, str]]]:
    """``(table, column) -> (type, {constraint: CHECK})`` from the upgrade's ALTERs."""
    columns: dict[tuple[str, str], tuple[str, dict[str, str]]] = {}
    for table, subs in _alters("upgrade"):
        for sub in subs:
            head, *named = sub.split(" CONSTRAINT ")
            declared = re.fullmatch(r"ADD COLUMN IF NOT EXISTS (\w+) (\w+) NULL", head)
            assert declared, f"not a bare nullable ADD COLUMN: {head!r}"
            checks: dict[str, str] = {}
            for constraint in named:
                cname, _, check = constraint.partition(" ")
                assert check.startswith("CHECK ("), constraint
                checks[cname] = check
            columns[(table, declared.group(1))] = (declared.group(2), checks)
    return columns


def _table_of(statement: str) -> str | None:
    """Which of the two tables a statement locks, or None.

    Reads the statement up to its first string literal, so a comment body that
    names the other table cannot move it.
    """
    head = statement.split("'", 1)[0]
    if "coord.ci_host_agents" in head or f"coord.{_INDEX}" in head:
        return _AGENTS
    if "coord.computer_services" in head:
        return _SERVICES
    return None


# ---------------------------------------------------------------------------
# without a database
# ---------------------------------------------------------------------------


def test_revision_id_is_wired() -> None:
    module = load_revision_module(_revision_path(), f"_test_{_REVISION_ID}_wired")
    assert module.revision == _REVISION_ID
    assert _REVISION_FILENAME.startswith(_REVISION_ID + "_")
    assert module.down_revision == _parent()
    assert module.branch_labels is None
    assert module.depends_on is None


def test_the_declared_parent_is_exactly_one_real_sibling() -> None:
    pattern = re.compile(
        rf'^revision(?:: str)?\s*=\s*["\']{re.escape(_parent())}["\']', re.M
    )
    siblings = [
        f.name
        for f in (backend_root() / "alembic" / "versions").glob("*.py")
        if f.name != _REVISION_FILENAME
        and pattern.search(f.read_text(encoding="utf-8"))
    ]
    assert len(siblings) == 1, siblings


def test_exactly_one_revision_declares_this_parent() -> None:
    """No sibling fork: this revision is the ONLY child of its parent."""
    parent = _parent()
    children = [
        f.name
        for f in sorted((backend_root() / "alembic" / "versions").glob("*.py"))
        if parent in (declared_parent_revision_ids(f.read_text(encoding="utf-8")) or [])
    ]
    assert children == [_REVISION_FILENAME], children


def test_docstring_header_agrees_with_the_declared_parent() -> None:
    source = _revision_source()
    assert re.search(rf"^Revision ID: {re.escape(_REVISION_ID)}$", source, re.M)
    assert re.search(rf"^Revises: {re.escape(_parent())}$", source, re.M)


def test_the_lock_bound_is_first_in_both_directions_and_never_reset() -> None:
    for name in ("upgrade", "downgrade"):
        shape = _shape(name)
        assert shape[0] == _LOCK_BOUND, (name, shape[0])
        settings = [s for s in shape if s.upper().startswith(("SET ", "RESET "))]
        assert settings == [_LOCK_BOUND], (name, settings)


def test_upgrade_alters_comments_then_builds_the_index_last() -> None:
    """The exact statement sequence: no backfill, no extra DDL, index last."""
    shape = _shape("upgrade")
    assert shape[-3:] == (ENTER_AUTOCOMMIT, _CREATE_INDEX, LEAVE_AUTOCOMMIT)
    leads = (
        _LOCK_BOUND,
        "ALTER TABLE coord.ci_host_agents ADD COLUMN IF NOT EXISTS identity_hash ",
        "COMMENT ON COLUMN coord.ci_host_agents.identity_hash IS '",
        "COMMENT ON COLUMN coord.ci_host_agents.identity_pinned_at IS '",
        "ALTER TABLE coord.computer_services ADD COLUMN IF NOT EXISTS "
        "refused_runner_name ",
        "COMMENT ON COLUMN coord.computer_services.refused_runner_name IS '",
        "COMMENT ON COLUMN coord.computer_services.runner_claim_refusal IS '",
    )
    body = shape[:-3]
    assert len(body) == len(leads), body
    for statement, lead in zip(body, leads, strict=True):
        assert statement.startswith(lead), (lead, statement)


def test_every_upgrade_subcommand_is_a_form_the_classifier_admits() -> None:
    """``ADD COLUMN`` only with ``IF NOT EXISTS``; ``ADD CONSTRAINT`` only ending
    ``NOT VALID``; nothing else (no ALTER COLUMN, no DROP) in an upgrade ALTER.
    """
    alters = _alters("upgrade")
    assert [table for table, _ in alters] == [_AGENTS, _SERVICES]
    add_columns = 0
    for _, subs in alters:
        for sub in subs:
            if sub.startswith("ADD COLUMN"):
                add_columns += 1
                assert sub.startswith("ADD COLUMN IF NOT EXISTS "), sub
            elif sub.startswith("ADD CONSTRAINT"):
                assert sub.endswith(" NOT VALID"), sub
            else:
                raise AssertionError(f"upgrade ALTER carries {sub!r}")
    assert add_columns == len(_SOURCE_COLUMNS)
    upgrade_sql = "\n".join(_shape("upgrade"))
    assert upgrade_sql.count("ADD COLUMN ") == upgrade_sql.count(
        "ADD COLUMN IF NOT EXISTS "
    )


def test_the_four_columns_are_nullable_and_carry_the_five_named_checks() -> None:
    columns = _upgrade_columns()
    assert {key: kind for key, (kind, _) in columns.items()} == _SOURCE_COLUMNS
    checks = {
        cname: (table, check)
        for (table, _), (_, named) in columns.items()
        for cname, check in named.items()
    }
    assert checks == _SOURCE_CHECKS
    # Each two-column CHECK rides the later of its pair (or the new column when
    # the other is runner_name, which already exists).
    assert set(columns[(_AGENTS, "identity_pinned_at")][1]) == {
        "ck_ci_host_agents_identity_paired"
    }
    assert set(columns[(_SERVICES, "runner_claim_refusal")][1]) == {
        "ck_computer_services_runner_claim_refusal",
        "ck_computer_services_refusal_paired",
    }


def test_the_hash_pattern_is_ck_computers_identity_hash_pattern() -> None:
    computers = (
        backend_root() / "alembic" / "versions" / "coord_computers_01_create.py"
    ).read_text(encoding="utf-8")
    theirs = re.search(
        r"CONSTRAINT ck_computers_identity_hash\s+CHECK \(identity_hash ~ '([^']*)'\)",
        computers,
    )
    ours = re.search(
        r"CONSTRAINT ck_ci_host_agents_identity_hash\s+"
        r"CHECK \(identity_hash IS NULL OR identity_hash ~ '([^']*)'\)",
        _revision_source(),
    )
    assert theirs and ours
    assert ours.group(1) == theirs.group(1) == _HASH_PATTERN


def test_the_refusal_vocabulary_is_exactly_the_plans_four() -> None:
    found = re.search(
        r"CONSTRAINT ck_computer_services_runner_claim_refusal\s+"
        r"CHECK \(runner_claim_refusal IN \(([^)]*)\)\)",
        _revision_source(),
    )
    assert found
    assert tuple(re.findall(r"'([^']*)'", found.group(1))) == _REFUSAL_REASONS


def test_the_index_is_built_concurrently_last_inside_an_autocommit_block() -> None:
    calls = upgrade_execute_calls(_revision_path())
    assert all(c.sql is not None for c in calls), "a non-literal op.execute"
    index_calls = [
        c for c in calls if (c.sql or "").lstrip().upper().startswith("CREATE INDEX")
    ]
    assert len(index_calls) == 1
    assert " ".join((index_calls[0].sql or "").split()) == _CREATE_INDEX
    assert index_calls[0].in_autocommit_block
    assert calls[-1] is index_calls[0]
    assert not any(c.in_autocommit_block for c in calls[:-1])


def test_offline_render_commits_the_column_ddl_before_the_concurrent_build() -> None:
    """Rendered offline, the ``autocommit_block`` is a bare ``COMMIT;`` before the
    build and a ``BEGIN;`` after it, and the version stamp lands after that."""
    sql = run_alembic(
        backend_root(), _OFFLINE_URL, "upgrade", f"{_parent()}:{_REVISION_ID}", "--sql"
    ).stdout
    assert offline_framing(sql) == ["BEGIN;", "COMMIT;", "BEGIN;", "COMMIT;"]
    assert_in_order(
        sql,
        (
            "BEGIN;",
            _LOCK_BOUND + ";",
            "ALTER TABLE coord.ci_host_agents",
            "ALTER TABLE coord.computer_services",
            "COMMIT;",
            "CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_ci_host_agents_tenant_identity",
            "BEGIN;",
            f"UPDATE alembic_version SET version_num='{_REVISION_ID}'",
            "COMMIT;",
        ),
    )


def test_both_directions_lock_ci_host_agents_before_computer_services() -> None:
    for name in ("upgrade", "downgrade"):
        shape = _shape(name)
        in_txn = (
            shape[: shape.index(ENTER_AUTOCOMMIT)]
            if ENTER_AUTOCOMMIT in shape
            else shape
        )
        order = [t for t in (_table_of(s) for s in in_txn) if t is not None]
        assert order == sorted(order, key=_TABLES.index), (name, order)
        assert set(order) == set(_TABLES), (name, order)


def test_downgrade_removes_exactly_what_upgrade_adds() -> None:
    shape = _shape("downgrade")
    assert shape[:2] == (_LOCK_BOUND, f"DROP INDEX IF EXISTS coord.{_INDEX}")
    assert ENTER_AUTOCOMMIT not in shape
    added = _upgrade_columns()
    expected: dict[str, tuple[set[str], set[str]]] = {
        table: (
            {c for (t, _), (_, n) in added.items() if t == table for c in n},
            {col for (t, col) in added if t == table},
        )
        for table in _TABLES
    }
    alters = _alters("downgrade")
    assert len(shape) == 2 + len(alters)
    assert [table for table, _ in alters] == [_AGENTS, _SERVICES]
    for table, subs in alters:
        constraints = [s for s in subs if s.startswith("DROP CONSTRAINT IF EXISTS ")]
        columns = [s for s in subs if s.startswith("DROP COLUMN IF EXISTS ")]
        assert subs == constraints + columns, subs
        assert {s.rsplit(" ", 1)[1] for s in constraints} == expected[table][0]
        assert {s.rsplit(" ", 1)[1] for s in columns} == expected[table][1]


def test_the_drop_guard_reads_the_upgrade_path_as_dropping_nothing() -> None:
    scan = guard.scan_source(_revision_source(), _revision_path())
    assert not scan.drops, [(d.table, d.column) for d in scan.drops]
    assert not scan.unresolved, scan.unresolved
    assert not scan.violations, scan.violations


def test_nothing_outside_downgrade_carries_a_destructive_token() -> None:
    """coord's alembic re-point refuses (E6) a destructive token in code outside
    ``downgrade()``, comment bodies included. An f-string with a string inside a
    replacement field makes E6 scan the raw text, prose included, which the
    harness scan skips; the revision carries no f-string at all, so none can."""
    tree = ast.parse(_revision_source(), filename=str(_revision_path()))
    assert not any(isinstance(node, ast.JoinedStr) for node in ast.walk(tree))
    assert destructive_words_outside_downgrade(_revision_source()) == []


def test_no_literal_carries_a_bind_parameter() -> None:
    """``op.execute(str)`` runs through ``text()``: a ``:word`` in a comment body
    would compile to a bind parameter with no value and fail the upgrade."""
    for name in ("upgrade", "downgrade"):
        for call in upgrade_execute_calls(_revision_path(), function=name):
            assert call.sql is not None
            assert text(call.sql).compile().params == {}, (name, call.sql)


# ---------------------------------------------------------------------------
# with a database
# ---------------------------------------------------------------------------

_NOW = datetime(2026, 12, 8, 12, 0, tzinfo=UTC)
_IDENTITY = "0123456789abcdef" * 4

Catalog = dict[str, dict[tuple[str, str], object]]


def _catalog(engine: Engine) -> Catalog:
    """Columns, constraints and indexes of the two tables, as the catalog says."""
    with engine.connect() as conn:
        columns = conn.execute(
            text(
                """
                SELECT table_name, column_name, data_type, is_nullable, column_default
                  FROM information_schema.columns
                 WHERE table_schema = 'coord' AND table_name = ANY(:tables)
                """
            ),
            {"tables": list(_TABLES)},
        ).all()
        constraints = conn.execute(
            text(
                """
                SELECT c.relname, k.conname, k.contype, k.convalidated,
                       pg_get_constraintdef(k.oid)
                  FROM pg_constraint k
                  JOIN pg_class c ON c.oid = k.conrelid
                  JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'coord' AND c.relname = ANY(:tables)
                """
            ),
            {"tables": list(_TABLES)},
        ).all()
        indexes = conn.execute(
            text(
                """
                SELECT tablename, indexname, indexdef
                  FROM pg_indexes
                 WHERE schemaname = 'coord' AND tablename = ANY(:tables)
                """
            ),
            {"tables": list(_TABLES)},
        ).all()
    return {
        "columns": {(r[0], r[1]): (r[2], r[3], r[4]) for r in columns},
        "constraints": {(r[0], r[1]): (r[2], bool(r[3]), r[4]) for r in constraints},
        "indexes": {(r[0], r[1]): r[2] for r in indexes},
    }


def _with_revision(parent: Catalog) -> Catalog:
    """The parent's catalog plus exactly what this revision adds."""
    return {
        "columns": {**parent["columns"], **_ADDED_COLUMNS},
        "constraints": {**parent["constraints"], **_ADDED_CONSTRAINTS},
        "indexes": {**parent["indexes"], **_ADDED_INDEXES},
    }


def _exec(engine: Engine, sql: str, **params: object) -> None:
    with engine.begin() as conn:
        conn.execute(text(sql), params)


def _refused(engine: Engine, constraint: str, sql: str, **params: object) -> None:
    """Assert the statement is refused by exactly the named constraint.

    Asserting only ``IntegrityError`` would let an unrelated violation stand in
    for the rule under test.
    """
    with pytest.raises(IntegrityError) as refused:
        with engine.begin() as conn:
            conn.execute(text(sql), params)
    diag = getattr(refused.value.orig, "diag", None)
    assert diag is not None, f"no diagnostics on {refused.value!r}"
    assert diag.constraint_name == constraint, (
        f"refused by {diag.constraint_name!r}, expected {constraint!r}"
    )


def _insert_tenant(engine: Engine, label: str) -> uuid.UUID:
    tenant = uuid.uuid4()
    _exec(
        engine,
        """
        INSERT INTO coord.tenants (tenant_id, slug, display_name)
        VALUES (:t, :slug, :label)
        """,
        t=tenant,
        slug=f"cai01-{label}-{tenant.hex[:8]}",
        label=label,
    )
    return tenant


def _insert_computer(
    engine: Engine, tenant: uuid.UUID, identity_hash: str
) -> uuid.UUID:
    with engine.begin() as conn:
        minted = conn.execute(
            text(
                """
                INSERT INTO coord.computers (tenant_id, identity_hash, kind)
                VALUES (:t, :h, 'host') RETURNING computer_id
                """
            ),
            {"t": tenant, "h": identity_hash},
        ).scalar_one()
    return uuid.UUID(str(minted))


_AGENT_INSERT = """
    INSERT INTO coord.ci_host_agents
        (agent_id, tenant_id, credential_hash, host, os,
         identity_hash, identity_pinned_at, revoked_at)
    VALUES (:a, :t, :cred, 'merytshost', 'linux', :h, :pinned, :revoked)
"""

_SERVICE_INSERT = """
    INSERT INTO coord.computer_services
        (computer_id, unit, kind, observed_at,
         runner_name, refused_runner_name, runner_claim_refusal)
    VALUES (:c, :unit, 'gh_actions_runner', :now, :name, :refused, :reason)
"""


def _agent_params(
    tenant: uuid.UUID,
    identity_hash: str | None,
    pinned: datetime | None,
    revoked: datetime | None = None,
) -> dict[str, object]:
    agent = uuid.uuid4()
    return {
        "a": agent,
        "t": tenant,
        "cred": agent.hex * 2,
        "h": identity_hash,
        "pinned": pinned,
        "revoked": revoked,
    }


def _service_params(
    computer: uuid.UUID, name: str | None, refused: str | None, reason: str | None
) -> dict[str, object]:
    return {
        "c": computer,
        "unit": f"actions.runner.{uuid.uuid4().hex[:12]}.service",
        "now": _NOW,
        "name": name,
        "refused": refused,
        "reason": reason,
    }


def _assert_agent_checks(engine: Engine, tenant: uuid.UUID) -> None:
    hash_check = "ck_ci_host_agents_identity_hash"
    for bad in (
        _IDENTITY.upper(),  # uppercase would mint a second identity per machine
        _IDENTITY[:63],
        _IDENTITY + "0",
        "g" * 64,
        "4c4c4544-0042-3510-8050-b4c04f4e4b32",  # a raw machine id
    ):
        _refused(engine, hash_check, _AGENT_INSERT, **_agent_params(tenant, bad, _NOW))

    paired = "ck_ci_host_agents_identity_paired"
    _refused(engine, paired, _AGENT_INSERT, **_agent_params(tenant, _IDENTITY, None))
    _refused(engine, paired, _AGENT_INSERT, **_agent_params(tenant, None, _NOW))

    # Admitted: unpinned; pinned; a second live agent of the same host holding
    # the same identity (the index is not unique); a revoked one too.
    for identity_hash, pinned, revoked in (
        (None, None, None),
        (_IDENTITY, _NOW, None),
        (_IDENTITY, _NOW, None),
        (_IDENTITY, _NOW, _NOW),
    ):
        params = _agent_params(tenant, identity_hash, pinned, revoked)
        _exec(engine, _AGENT_INSERT, **params)
        assert (
            scalar(
                engine,
                """
                SELECT identity_hash IS NOT DISTINCT FROM :h
                   AND identity_pinned_at IS NOT DISTINCT FROM :pinned
                  FROM coord.ci_host_agents WHERE agent_id = :a
                """,
                a=params["a"],
                h=identity_hash,
                pinned=pinned,
            )
            is True
        )


def _assert_service_checks(
    engine: Engine, computer: uuid.UUID, claimed_unit: str
) -> None:
    reason_check = "ck_computer_services_runner_claim_refusal"
    for bad in ("unknown_reason", "DECLARES_NO_HOST", ""):
        _refused(
            engine,
            reason_check,
            _SERVICE_INSERT,
            **_service_params(computer, None, "box-b-1", bad),
        )

    paired = "ck_computer_services_refusal_paired"
    _refused(
        engine,
        paired,
        _SERVICE_INSERT,
        **_service_params(computer, None, "box-b-1", None),
    )
    _refused(
        engine,
        paired,
        _SERVICE_INSERT,
        **_service_params(computer, None, None, "declares_no_host"),
    )

    excludes = "ck_computer_services_runner_name_excludes_refused"
    _refused(
        engine,
        excludes,
        _SERVICE_INSERT,
        **_service_params(computer, "box-b-1", "box-b-1", "declares_another_host"),
    )
    # The pre-existing admitted claim cannot also be recorded as refused.
    _refused(
        engine,
        excludes,
        """
        UPDATE coord.computer_services
           SET refused_runner_name = runner_name,
               runner_claim_refusal = 'declares_another_host'
         WHERE computer_id = :c AND unit = :unit
        """,
        c=computer,
        unit=claimed_unit,
    )

    # Admitted: a refusal for each of the four reasons with runner_name NULL,
    # and a row with no runner at all.
    for reason in _REFUSAL_REASONS:
        params = _service_params(computer, None, f"box-b-{reason}", reason)
        _exec(engine, _SERVICE_INSERT, **params)
        assert (
            scalar(
                engine,
                """
                SELECT runner_claim_refusal FROM coord.computer_services
                 WHERE computer_id = :c AND unit = :unit
                """,
                c=computer,
                unit=params["unit"],
            )
            == reason
        )
    _exec(engine, _SERVICE_INSERT, **_service_params(computer, None, None, None))


def _assert_rows_survive(
    engine: Engine, agent: uuid.UUID, computer: uuid.UUID, unit: str
) -> None:
    """The pre-existing rows are intact, with the runner claim still admitted."""
    assert (
        scalar(
            engine, "SELECT host FROM coord.ci_host_agents WHERE agent_id = :a", a=agent
        )
        == "merytshost"
    )
    assert (
        scalar(
            engine,
            """
            SELECT runner_name FROM coord.computer_services
             WHERE computer_id = :c AND unit = :unit
            """,
            c=computer,
            unit=unit,
        )
        == "pre-1"
    )


@_needs_pg
def test_live_shape_checks_retry_and_up_down_up() -> None:
    parent = _parent()
    with ephemeral_database(admin_database_url(), "ciagentid01") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", parent)
        before = _catalog(engine)
        assert not set(_ADDED_COLUMNS) & set(before["columns"])

        # Rows that exist before the revision: an agent, a computer, a service
        # whose runner claim was admitted.
        tenant = _insert_tenant(engine, "pre")
        old_agent = uuid.uuid4()
        _exec(
            engine,
            """
            INSERT INTO coord.ci_host_agents
                (agent_id, tenant_id, credential_hash, host, os)
            VALUES (:a, :t, :cred, 'merytshost', 'linux')
            """,
            a=old_agent,
            t=tenant,
            cred=old_agent.hex * 2,
        )
        computer = _insert_computer(engine, tenant, _IDENTITY)
        claimed_unit = "actions.runner.pre-1.service"
        _exec(
            engine,
            """
            INSERT INTO coord.computer_services
                (computer_id, unit, kind, observed_at, runner_name)
            VALUES (:c, :unit, 'gh_actions_runner', :now, 'pre-1')
            """,
            c=computer,
            unit=claimed_unit,
            now=_NOW,
        )

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        after = _catalog(engine)
        assert after == _with_revision(before)
        assert index_state(engine, _INDEX) == (
            True,
            False,
            "((identity_hash IS NOT NULL) AND (revoked_at IS NULL))",
        )
        for table, column in _ADDED_COLUMNS:
            assert column_comment(engine, table, column) == comment_body_from_source(
                _revision_source(), f"coord.{table}.{column}"
            )

        # No backfill: the old agent is unpinned, the old service has no refusal.
        assert (
            scalar(
                engine,
                """
                SELECT identity_hash IS NULL AND identity_pinned_at IS NULL
                  FROM coord.ci_host_agents WHERE agent_id = :a
                """,
                a=old_agent,
            )
            is True
        )
        assert (
            scalar(
                engine,
                """
                SELECT refused_runner_name IS NULL AND runner_claim_refusal IS NULL
                  FROM coord.computer_services
                 WHERE computer_id = :c AND unit = :unit
                """,
                c=computer,
                unit=claimed_unit,
            )
            is True
        )

        _assert_agent_checks(engine, _insert_tenant(engine, "checks"))
        _assert_service_checks(engine, computer, claimed_unit)

        # Re-run after a stamp back to the parent: every statement is a no-op.
        run_alembic(backend_root(), db_url, "stamp", parent)
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        assert _catalog(engine) == after

        run_alembic(backend_root(), db_url, "downgrade", parent)
        assert _catalog(engine) == before
        _assert_rows_survive(engine, old_agent, computer, claimed_unit)

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        assert _catalog(engine) == after

        # A build that died after the block COMMITted the column DDL leaves the
        # columns and CHECKs in place and the version at the parent: the next
        # run replays the DDL cleanly and builds the index.
        run_alembic(backend_root(), db_url, "downgrade", parent)
        with engine.begin() as conn:
            for call in upgrade_execute_calls(_revision_path()):
                if not call.in_autocommit_block:
                    conn.execute(text(call.sql or ""))
        half = _catalog(engine)
        assert half["columns"] == after["columns"]
        assert half["constraints"] == after["constraints"]
        assert half["indexes"] == before["indexes"]
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        assert _catalog(engine) == after
        _assert_rows_survive(engine, old_agent, computer, claimed_unit)


@_needs_pg
def test_live_a_killed_build_leaves_an_invalid_index_that_reindex_repairs() -> None:
    """The killed-build posture the revision documents, and the remedy it names.

    ``IF NOT EXISTS`` keeps an INVALID index, and the re-run stamps this
    revision over it with no signal: coord's classifier admits no statement that
    could detect or repair it on the upgrade path. ``REINDEX INDEX CONCURRENTLY``
    builds a valid replacement under the same name and definition, with no stamp
    and no schema change.
    """
    with ephemeral_database(admin_database_url(), "ciagentid01k") as (engine, db_url):
        if not is_superuser(engine):
            pytest.skip("marking an index INVALID writes pg_index: needs superuser")
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        after = _catalog(engine)
        valid = (
            True,
            False,
            "((identity_hash IS NOT NULL) AND (revoked_at IS NULL))",
        )
        assert index_state(engine, _INDEX) == valid

        # The state a build killed mid-way leaves, then a re-run of the revision.
        invalidate_index(engine, _INDEX)
        run_alembic(backend_root(), db_url, "stamp", _parent())
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        assert scalar(engine, "SELECT version_num FROM alembic_version") == (
            _REVISION_ID
        )
        assert index_state(engine, _INDEX) == (False, *valid[1:])
        assert _catalog(engine) == after

        # The remedy: a valid rebuild under the same name; stamp and schema stay.
        with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
            conn.execute(text(f"REINDEX INDEX CONCURRENTLY coord.{_INDEX}"))
        assert index_state(engine, _INDEX) == valid
        assert _catalog(engine) == after
        assert scalar(engine, "SELECT version_num FROM alembic_version") == (
            _REVISION_ID
        )
