"""Structural and round-trip test for alembic ``twin_13_pypi_release_surface``.

Plan ``2026-12-07-qontinui-multistate-and-ui-bridge-mcp-publish-to-pypi-from-ci``
Phase 12: widen ``coord.twin_targets``' surface ``CHECK`` to admit ``pypi``, and
seed ui-bridge-mcp's and ui-bridge-python's rows, each for the tenant that owns
its repo under coord's governing-tenant rule.

Without a database (always runs):

1. Chain wiring: ``down_revision`` names ``twin_12_mobile_release_surfaces`` on
   one unannotated line, exactly one revision file declares that id, and the
   ``Revises:`` header agrees. That the chain has a single head, so that
   twin_12 was the head this revision chained onto, is CI's check
   (``scripts/ci/count_alembic_heads.py``), not this test's: a head assertion
   here would fail once a later revision chains onto this one.
2. ``upgrade()`` and ``downgrade()`` are each one static ``op.execute`` that
   sets ``lock_timeout`` first and resets it last, as the plan specifies, and
   carries the plan's SQL: the six-value ``CHECK`` up, twin_12's five-value
   ``CHECK`` down. (``env.py``'s ``on_version_apply`` hook also resets
   ``lock_timeout`` after every revision.)

With a database (skipped when none is reachable; a skip proves nothing). Point
the tests at a disposable database with ``QONTINUI_TEST_PG_DSN`` (for example
from ``ephemeral-db.sh start pgvector``). Never run them with no override: the
harness then falls back to ``localhost:5432``.

3. Plan assertion 1: after upgrade a ``pypi`` row inserts, and so does every
   surface the prior ``CHECK`` admitted; a ``bogus`` surface raises
   ``CheckViolation``.
4. Plan assertion 2: with one ``owner`` row for each repo, the upgrade seeds
   two rows for those tenants, with the target, repo, branch and root the plan
   names. With a second, OLDER ``owner`` row for ``qontinui/ui-bridge`` under
   another tenant, plus a ``coord.repo_tenant_bindings`` row (or an org row in
   ``coord.tenant_github_accounts``) naming the first tenant, that repo is
   still seeded under the first tenant. A repo binding beats an org binding:
   with the repo bound to one tenant and its org bound to another that holds
   the older ``owner`` row, the repo binding's tenant is seeded. A repo whose
   only ``owner`` row contradicts its binding is not seeded, and the other repo
   still is. Two further cases pin the revision's docstring: with nobody
   governing a repo, the oldest ``owner`` row's tenant is seeded, ties going to
   the lower ``tenant_id``; and a database built through the chain gets no
   ``pypi`` row.
5. Plan assertion 3: re-running the upgrade statement is a no-op, and leaves a
   hand edit to a seeded row in place.
6. Plan assertion 4: downgrade removes every ``pypi`` row and restores the
   ``CHECK`` exactly as twin_12 left it; a ``pypi`` insert then raises
   ``CheckViolation``, and every surface the prior ``CHECK`` admitted still
   inserts. The chain then climbs again cleanly.
"""

from __future__ import annotations

import ast
import re
import uuid
from datetime import UTC, datetime
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    ephemeral_database,
    load_revision_module,
    run_alembic,
    scalar,
)

_REVISION_ID = "twin_13_pypi_release_surface"
_REVISION_FILENAME = "twin_13_pypi_release_surface.py"
_PARENT_REVISION_ID = "twin_12_mobile_release_surfaces"

# The surfaces twin_12's CHECK admits, which the new CHECK keeps.
_PRIOR_SURFACES = ("vercel", "ecs", "npm", "play", "eas_update")

_MCP_REPO = "qontinui/ui-bridge-mcp"
_PYTHON_REPO = "qontinui/ui-bridge"
# (target, github_repo, branch, root_directory) of each seeded row.
_MCP_ROW = ("ui-bridge-mcp", _MCP_REPO, "master", None)
_PYTHON_ROW = (
    "ui-bridge-python",
    _PYTHON_REPO,
    "main",
    "packages/ui-bridge-python",
)

# An owner row older than any row a test inserts with the column default.
_LONG_AGO = datetime(2020, 1, 1, tzinfo=UTC)

_needs_pg = pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason=(
        "test Postgres unreachable via DATABASE_URL (under pytest, conftest.py "
        "derives DATABASE_URL from QONTINUI_TEST_PG_DSN or QONTINUI_TEST_PG, so "
        "set one)"
    ),
)


# ---------------------------------------------------------------------------
# source helpers
# ---------------------------------------------------------------------------


def _revision_path() -> Path:
    return backend_root() / "alembic" / "versions" / _REVISION_FILENAME


def _tree() -> ast.Module:
    path = _revision_path()
    return ast.parse(path.read_text(encoding="utf-8"), filename=str(path))


def _function(name: str) -> ast.FunctionDef:
    for node in _tree().body:
        if isinstance(node, ast.FunctionDef) and node.name == name:
            return node
    raise AssertionError(f"{_REVISION_FILENAME} has no top-level {name}()")


def _static_sql(name: str) -> str:
    """The one SQL literal ``name()`` hands to ``op.execute``, verbatim."""
    calls = [node for node in ast.walk(_function(name)) if isinstance(node, ast.Call)]
    assert len(calls) == 1, f"{name}() must make exactly one call: op.execute"
    call = calls[0]
    assert isinstance(call.func, ast.Attribute)
    assert isinstance(call.func.value, ast.Name) and call.func.value.id == "op"
    assert call.func.attr == "execute"
    assert len(call.args) == 1 and isinstance(call.args[0], ast.Constant), (
        "op.execute must take one static SQL literal (an f-string escapes the "
        "schema-arg gate)"
    )
    sql = call.args[0].value
    assert isinstance(sql, str)
    # op.execute wraps the string in text(), which reads ':word' as a bind
    # parameter; the SQL must carry none. ('NULL::text' is a cast: each of its
    # colons follows a word character or a colon.)
    assert not re.findall(r"(?<![:\w]):[A-Za-z_]\w*", sql)
    return sql


def _flat(sql: str) -> str:
    return " ".join(sql.split())


# ---------------------------------------------------------------------------
# 1. chain wiring
# ---------------------------------------------------------------------------


def test_revision_chains_onto_its_declared_parent() -> None:
    module = load_revision_module(_revision_path(), f"_test_{_REVISION_ID}")
    assert module.revision == _REVISION_ID
    assert module.down_revision == _PARENT_REVISION_ID
    assert module.branch_labels is None
    assert module.depends_on is None
    # Find the parent by its DECLARED revision, not by filename: revision files
    # carry a descriptive suffix, and the parent moves on every re-point.
    declares_parent = re.compile(
        rf'^revision[^=]*=\s*["\']{re.escape(_PARENT_REVISION_ID)}["\']', re.M
    )
    parents = [
        path.name
        for path in (backend_root() / "alembic" / "versions").glob("*.py")
        if declares_parent.search(path.read_text(encoding="utf-8"))
    ]
    assert len(parents) == 1, parents

    source = _revision_path().read_text(encoding="utf-8")
    assert re.search(rf"^Revision ID: {re.escape(_REVISION_ID)}$", source, re.M)
    assert re.search(rf"^Revises: {re.escape(_PARENT_REVISION_ID)}$", source, re.M)
    # One unannotated line: a wrapped down_revision blocked coord deploys
    # (plan_library_06_scan_root_slug_census).
    assert re.search(
        rf'^down_revision = "{re.escape(_PARENT_REVISION_ID)}"$', source, re.M
    )


# ---------------------------------------------------------------------------
# 2. one static statement each way, bracketed by lock_timeout
# ---------------------------------------------------------------------------


def test_upgrade_widens_the_check_and_seeds_each_repos_governing_owner() -> None:
    sql = _flat(_static_sql("upgrade"))
    assert sql.startswith("SET LOCAL lock_timeout = '5s';")
    assert sql.endswith("SET LOCAL lock_timeout = DEFAULT;")
    # twin_12's list plus 'pypi'.
    assert (
        "ALTER TABLE coord.twin_targets DROP CONSTRAINT twin_targets_surface_check, "
        "ADD CONSTRAINT twin_targets_surface_check CHECK (surface IN ('vercel', "
        "'ecs', 'npm', 'play', 'eas_update', 'pypi'));"
    ) in sql
    assert (
        "INSERT INTO coord.twin_targets (tenant_id, surface, target, github_repo, "
        "branch, root_directory) SELECT owner.tenant_id, 'pypi', v.target, v.repo, "
        "v.branch, v.root"
    ) in sql
    assert "('ui-bridge-mcp', 'qontinui/ui-bridge-mcp', 'master', NULL::text)" in sql
    assert (
        "('ui-bridge-python', 'qontinui/ui-bridge', 'main', "
        "'packages/ui-bridge-python')"
    ) in sql
    assert "AS v(target, repo, branch, root) CROSS JOIN LATERAL (" in sql
    # Each repo's owner rows, case-insensitively, owners only.
    assert (
        "SELECT tr.tenant_id FROM coord.tenant_repos AS tr "
        "WHERE lower(tr.repo) = v.repo AND tr.role = 'owner'"
    ) in sql
    # coord's governing-tenant rule: the per-repo binding, else the org's
    # tenant, else nothing contradicts the owner row. The ORDER of the arms is
    # the rule.
    assert (
        "AND tr.tenant_id = COALESCE( (SELECT b.tenant_id FROM "
        "coord.repo_tenant_bindings AS b WHERE b.repo = v.repo), (SELECT "
        "a.tenant_id FROM coord.tenant_github_accounts AS a WHERE "
        "lower(a.account_login) = lower(split_part(v.repo, '/', 1)) ORDER BY "
        "a.created_at, a.tenant_id LIMIT 1), tr.tenant_id)"
    ) in sql
    # Oldest admitted owner row first, then by tenant_id: one tenant per repo.
    assert "ORDER BY tr.created_at, tr.tenant_id LIMIT 1) AS owner" in sql
    assert "ON CONFLICT (tenant_id, surface, target) DO NOTHING;" in sql


def test_downgrade_deletes_the_pypi_rows_and_restores_the_prior_check() -> None:
    sql = _flat(_static_sql("downgrade"))
    assert sql.startswith("SET LOCAL lock_timeout = '5s';")
    assert sql.endswith("SET LOCAL lock_timeout = DEFAULT;")
    assert "DELETE FROM coord.twin_targets WHERE surface = 'pypi';" in sql
    assert (
        "ALTER TABLE coord.twin_targets DROP CONSTRAINT twin_targets_surface_check, "
        "ADD CONSTRAINT twin_targets_surface_check CHECK (surface IN ('vercel', "
        "'ecs', 'npm', 'play', 'eas_update'));"
    ) in sql
    # The rows go before the CHECK that would refuse them comes back.
    assert sql.index("DELETE FROM") < sql.index("ALTER TABLE")


# ---------------------------------------------------------------------------
# live database
# ---------------------------------------------------------------------------


def _add_tenant(engine: Engine, slug: str) -> uuid.UUID:
    tenant = uuid.uuid4()
    with engine.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO coord.tenants (tenant_id, slug, display_name) "
                "VALUES (:id, :slug, :slug)"
            ),
            {"id": tenant, "slug": slug},
        )
    return tenant


def _add_repo(
    engine: Engine,
    tenant: uuid.UUID,
    repo: str,
    role: str,
    created_at: datetime | None = None,
) -> None:
    """Add a ``coord.tenant_repos`` row, stamped ``now()`` unless told when."""
    with engine.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO coord.tenant_repos (tenant_id, repo, role, created_at) "
                "VALUES (:t, :r, :role, COALESCE(:at, now()))"
            ),
            {"t": tenant, "r": repo, "role": role, "at": created_at},
        )


def _bind_org(engine: Engine, tenant: uuid.UUID, login: str) -> None:
    """Bind a GitHub account to ``tenant``, as an App installation does."""
    with engine.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO coord.tenant_github_accounts "
                "(tenant_id, account_login, account_type, installation_id) "
                "VALUES (:t, :login, 'Organization', :inst)"
            ),
            {"t": tenant, "login": login, "inst": uuid.uuid4().int % (2**62)},
        )


def _bind_repo(engine: Engine, tenant: uuid.UUID, repo: str) -> None:
    """Bind one repo to ``tenant``, overriding its org's tenant."""
    with engine.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO coord.repo_tenant_bindings "
                "(repo, tenant_id, bound_by, reason) "
                "VALUES (:r, :t, 'twin13-test', 'twin13 governing-rule test')"
            ),
            {"r": repo, "t": tenant},
        )


def _govern(engine: Engine, governed_by: str, tenant: uuid.UUID) -> None:
    """Make ``tenant`` govern ``qontinui/ui-bridge``, by repo or by org binding."""
    if governed_by == "repo_binding":
        _bind_repo(engine, tenant, _PYTHON_REPO)
    else:
        # Stored in another case than the repo's org (qontinui): the org match
        # is case-insensitive.
        _bind_org(engine, tenant, "Qontinui")


def _pypi_rows(engine: Engine) -> list[tuple[object, ...]]:
    """Every pypi row, tenant id as text, ordered by target then tenant."""
    with engine.connect() as conn:
        return [
            (str(row[0]), *row[1:])
            for row in conn.execute(
                text(
                    "SELECT tenant_id, target, github_repo, branch, root_directory, "
                    "created_at, updated_at "
                    "FROM coord.twin_targets WHERE surface = 'pypi' "
                    "ORDER BY target, tenant_id"
                )
            )
        ]


def _seeded(engine: Engine) -> list[tuple[object, ...]]:
    """``(tenant, target, github_repo, branch, root_directory)`` per pypi row."""
    return [row[:5] for row in _pypi_rows(engine)]


def _surface_check(engine: Engine) -> object:
    """The surface CHECK as the catalog renders it."""
    return scalar(
        engine,
        "SELECT pg_get_constraintdef(oid) FROM pg_constraint "
        "WHERE conname = 'twin_targets_surface_check' "
        "AND conrelid = 'coord.twin_targets'::regclass",
    )


def _insert_target(engine: Engine, tenant: uuid.UUID, surface: str) -> None:
    with engine.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO coord.twin_targets (tenant_id, surface, target) "
                "VALUES (:t, :s, 'twin13-probe')"
            ),
            {"t": tenant, "s": surface},
        )


def _assert_check_violation(engine: Engine, tenant: uuid.UUID, surface: str) -> None:
    with pytest.raises(IntegrityError) as excinfo:
        _insert_target(engine, tenant, surface)
    orig = excinfo.value.orig
    # psycopg2 names the SQLSTATE pgcode, psycopg 3 names it sqlstate.
    sqlstate = getattr(orig, "pgcode", None) or getattr(orig, "sqlstate", None)
    assert sqlstate == "23514", f"expected CheckViolation (23514), got {orig!r}"
    assert "twin_targets_surface_check" in str(orig)


def _probe_count(engine: Engine, tenant: uuid.UUID) -> object:
    return scalar(
        engine,
        "SELECT count(*) FROM coord.twin_targets "
        "WHERE tenant_id = :t AND target = 'twin13-probe'",
        t=tenant,
    )


# ---------------------------------------------------------------------------
# 3. plan assertion 1 — the widened CHECK
# ---------------------------------------------------------------------------


@_needs_pg
def test_upgrade_admits_pypi_and_refuses_an_unknown_surface() -> None:
    with ephemeral_database(admin_database_url(), "twin13_check") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        tenant = _add_tenant(engine, "twin13-check")

        _insert_target(engine, tenant, "pypi")
        # Every surface twin_12 admitted is still admitted.
        for surface in _PRIOR_SURFACES:
            _insert_target(engine, tenant, surface)
        assert _probe_count(engine, tenant) == len(_PRIOR_SURFACES) + 1
        _assert_check_violation(engine, tenant, "bogus")


# ---------------------------------------------------------------------------
# 4. plan assertion 2 — the seed, under coord's governing-tenant rule
# ---------------------------------------------------------------------------


@_needs_pg
def test_one_owner_row_per_repo_seeds_both_rows_for_those_tenants() -> None:
    with ephemeral_database(admin_database_url(), "twin13_one") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        mcp_owner = _add_tenant(engine, "twin13-mcp-owner")
        # Spelled in another case: the repo match is case-insensitive.
        _add_repo(engine, mcp_owner, "Qontinui/UI-Bridge-MCP", "owner")
        python_owner = _add_tenant(engine, "twin13-python-owner")
        _add_repo(engine, python_owner, _PYTHON_REPO, "owner")
        # An observer of a repo, and an owner of another repo, are not owners.
        observer = _add_tenant(engine, "twin13-observer")
        _add_repo(engine, observer, _MCP_REPO, "observer", created_at=_LONG_AGO)
        _add_repo(engine, observer, "qontinui/qontinui-web", "owner")

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)

        assert _seeded(engine) == [
            (str(mcp_owner), *_MCP_ROW),
            (str(python_owner), *_PYTHON_ROW),
        ]


@_needs_pg
@pytest.mark.parametrize("governed_by", ["repo_binding", "org_binding"])
def test_an_older_foreign_owner_row_does_not_displace_the_governing_owner(
    governed_by: str,
) -> None:
    with ephemeral_database(admin_database_url(), "twin13_govern") as (
        engine,
        db_url,
    ):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        first = _add_tenant(engine, "twin13-first")
        _add_repo(engine, first, _MCP_REPO, "owner")
        _add_repo(engine, first, _PYTHON_REPO, "owner")
        # A second owner row for qontinui/ui-bridge under another tenant, OLDER
        # than the first tenant's: oldest-first alone would seed it.
        foreign = _add_tenant(engine, "twin13-foreign")
        _add_repo(engine, foreign, _PYTHON_REPO, "owner", created_at=_LONG_AGO)
        _govern(engine, governed_by, first)

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)

        assert _seeded(engine) == [
            (str(first), *_MCP_ROW),
            (str(first), *_PYTHON_ROW),
        ]


@_needs_pg
def test_a_repo_binding_overrides_the_org_binding() -> None:
    with ephemeral_database(admin_database_url(), "twin13_bound") as (
        engine,
        db_url,
    ):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        # The org's tenant owns qontinui/ui-bridge with the OLDER row: the org
        # arm read first would seed it, and so would oldest-first alone.
        org_tenant = _add_tenant(engine, "twin13-org")
        _bind_org(engine, org_tenant, "qontinui")
        _add_repo(engine, org_tenant, _PYTHON_REPO, "owner", created_at=_LONG_AGO)
        bound = _add_tenant(engine, "twin13-bound")
        _bind_repo(engine, bound, _PYTHON_REPO)
        _add_repo(engine, bound, _PYTHON_REPO, "owner")

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)

        # The repo binding governs qontinui/ui-bridge. qontinui/ui-bridge-mcp
        # has no owner row, so it gets no row.
        assert _seeded(engine) == [(str(bound), *_PYTHON_ROW)]


@_needs_pg
@pytest.mark.parametrize("governed_by", ["repo_binding", "org_binding"])
def test_a_repo_whose_only_owner_row_contradicts_its_binding_is_not_seeded(
    governed_by: str,
) -> None:
    with ephemeral_database(admin_database_url(), "twin13_foreign") as (
        engine,
        db_url,
    ):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        first = _add_tenant(engine, "twin13-first")
        _add_repo(engine, first, _MCP_REPO, "owner")
        foreign = _add_tenant(engine, "twin13-foreign")
        _add_repo(engine, foreign, _PYTHON_REPO, "owner")
        _govern(engine, governed_by, first)

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)

        # qontinui/ui-bridge's only owner row is foreign: no row. The other
        # repo is still seeded.
        assert _seeded(engine) == [(str(first), *_MCP_ROW)]


@_needs_pg
def test_with_nobody_governing_the_oldest_owner_row_is_seeded() -> None:
    with ephemeral_database(admin_database_url(), "twin13_oldest") as (
        engine,
        db_url,
    ):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        newer = _add_tenant(engine, "twin13-newer")
        _add_repo(engine, newer, _PYTHON_REPO, "owner")
        older = _add_tenant(engine, "twin13-older")
        _add_repo(engine, older, _PYTHON_REPO, "owner", created_at=_LONG_AGO)
        # Two owner rows of the same age: the lower tenant_id wins.
        tied = [_add_tenant(engine, f"twin13-tied-{n}") for n in (1, 2)]
        for tenant in tied:
            _add_repo(engine, tenant, _MCP_REPO, "owner", created_at=_LONG_AGO)

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)

        assert _seeded(engine) == [
            (str(min(tied)), *_MCP_ROW),
            (str(older), *_PYTHON_ROW),
        ]


@_needs_pg
def test_a_database_built_through_the_chain_gets_no_pypi_row() -> None:
    """No revision writes either repo's owner row, so the seed matches none."""
    with ephemeral_database(admin_database_url(), "twin13_fresh") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)

        owner_rows = scalar(
            engine,
            "SELECT count(*) FROM coord.tenant_repos "
            "WHERE lower(repo) IN ('qontinui/ui-bridge-mcp', 'qontinui/ui-bridge')",
        )
        assert owner_rows == 0
        assert _seeded(engine) == []


# ---------------------------------------------------------------------------
# 5. plan assertion 3 — a re-run is a no-op
# ---------------------------------------------------------------------------


@_needs_pg
def test_rerunning_the_upgrade_statement_is_a_no_op() -> None:
    with ephemeral_database(admin_database_url(), "twin13_rerun") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        owner = _add_tenant(engine, "twin13-owner")
        _add_repo(engine, owner, _MCP_REPO, "owner")
        _add_repo(engine, owner, _PYTHON_REPO, "owner")
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        assert len(_pypi_rows(engine)) == 2
        # A hand edit to a seeded row survives the re-run.
        with engine.begin() as conn:
            conn.execute(
                text(
                    "UPDATE coord.twin_targets SET branch = 'release' "
                    "WHERE tenant_id = :t AND surface = 'pypi' "
                    "AND target = 'ui-bridge-mcp'"
                ),
                {"t": owner},
            )
        before = _pypi_rows(engine)

        with engine.begin() as conn:
            conn.exec_driver_sql(_static_sql("upgrade"))

        assert _pypi_rows(engine) == before, "the re-run changed the pypi rows"
        assert _seeded(engine)[0] == (
            str(owner),
            "ui-bridge-mcp",
            _MCP_REPO,
            "release",
            None,
        )


# ---------------------------------------------------------------------------
# 6. plan assertion 4 — the downgrade
# ---------------------------------------------------------------------------


@_needs_pg
def test_downgrade_removes_the_pypi_rows_and_restores_the_prior_check() -> None:
    with ephemeral_database(admin_database_url(), "twin13_down") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        prior_check = _surface_check(engine)
        owner = _add_tenant(engine, "twin13-owner")
        _add_repo(engine, owner, _MCP_REPO, "owner")
        _add_repo(engine, owner, _PYTHON_REPO, "owner")
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        assert len(_pypi_rows(engine)) == 2
        # Another tenant's pypi row goes too: the downgrade deletes every one.
        other = _add_tenant(engine, "twin13-other")
        _insert_target(engine, other, "pypi")
        assert len(_pypi_rows(engine)) == 3

        run_alembic(backend_root(), db_url, "downgrade", _PARENT_REVISION_ID)

        assert _pypi_rows(engine) == []
        assert _surface_check(engine) == prior_check
        _assert_check_violation(engine, owner, "pypi")
        # Every surface the prior CHECK admitted still inserts.
        for surface in _PRIOR_SURFACES:
            _insert_target(engine, owner, surface)
        assert _probe_count(engine, owner) == len(_PRIOR_SURFACES)

        # And the chain climbs again cleanly, seeding the two rows afresh.
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        assert _seeded(engine) == [
            (str(owner), *_MCP_ROW),
            (str(owner), *_PYTHON_ROW),
        ]
