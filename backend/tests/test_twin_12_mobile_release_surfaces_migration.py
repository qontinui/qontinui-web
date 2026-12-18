"""Structural and round-trip test for alembic ``twin_12_mobile_release_surfaces``.

Plan ``2026-12-07-coord-release-state-reads-play-and-eas-update`` Phase 2: widen
``coord.twin_targets``' surface ``CHECK`` to admit ``play`` and ``eas_update``,
and seed qontinui-mobile's two rows for the tenant that owns that repo.

Without a database (always runs):

1. Chain wiring: ``down_revision`` names ``fpl_03``, exactly one revision file
   declares that id, and the ``Revises:`` header agrees. That the chain has a
   single head, so that ``fpl_03`` was the head this revision chained onto, is
   CI's check (``scripts/ci/count_alembic_heads.py``), not this test's: a head
   assertion here would fail once a later revision chains onto this one.
2. ``upgrade()`` and ``downgrade()`` are each one static ``op.execute`` that
   sets ``lock_timeout`` first and resets it last, as the plan specifies.
   (``env.py``'s ``on_version_apply`` hook also resets it after every
   revision.)

With a database (skipped when none is reachable; a skip proves nothing). Point
the tests at a disposable database with ``QONTINUI_TEST_PG_DSN`` (for example
from ``ephemeral-db.sh start pgvector``). Never run them with no override: the
harness then falls back to ``localhost:5432``.

3. After upgrade a ``play`` row inserts, and a ``bogus`` surface raises
   ``CheckViolation``.
4. With exactly one owner of ``qontinui/qontinui-mobile`` the upgrade seeds
   two rows for that tenant: ``play`` / ``io.qontinui.mobile`` / ``internal``
   and ``eas_update`` / the EAS project id / ``NULL``. With zero owners, or two
   owner tenants that nothing governs, it seeds none. An ``observer`` row is
   not an owner.
5. The owner is read under coord's governing-tenant rule: with the org bound
   to tenant A, a lone ``owner`` row of tenant B seeds nothing, and ``owner``
   rows of A and B seed A alone; a ``coord.repo_tenant_bindings`` row naming B
   overrides the org's A, and with only A's ``owner`` row it seeds nothing;
   two case-variant ``owner`` rows of one tenant are one owner.
6. Re-running the upgrade statement is a no-op.
7. Downgrade removes both rows, and a ``play`` insert then raises
   ``CheckViolation``.
"""

from __future__ import annotations

import ast
import re
import uuid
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

_REVISION_ID = "twin_12_mobile_release_surfaces"
_REVISION_FILENAME = "twin_12_mobile_release_surfaces.py"
_PARENT_REVISION_ID = "fpl_03"

_REPO = "qontinui/qontinui-mobile"
_PLAY_PACKAGE = "io.qontinui.mobile"
_EAS_PROJECT_ID = "5574e7d7-b8b3-402d-b4a3-98502d47d9c2"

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
    # parameter; the SQL must carry none.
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


def test_upgrade_widens_the_check_and_seeds_for_a_single_owner() -> None:
    sql = _flat(_static_sql("upgrade"))
    assert sql.startswith("SET LOCAL lock_timeout = '5s';")
    assert sql.endswith("SET LOCAL lock_timeout = DEFAULT;")
    assert (
        "ALTER TABLE coord.twin_targets DROP CONSTRAINT twin_targets_surface_check, "
        "ADD CONSTRAINT twin_targets_surface_check CHECK (surface IN ('vercel', "
        "'ecs', 'npm', 'play', 'eas_update'));"
    ) in sql
    assert "INSERT INTO coord.twin_targets" in sql
    # coord's governing-tenant rule (crates/coord/src/data/tenant_repos.rs,
    # governing_tenant_of_repo_sql): the per-repo binding, else the org's
    # bound tenant. The ORDER of the two arms is the rule.
    binding = (
        "(SELECT rtb.tenant_id FROM coord.repo_tenant_bindings rtb "
        f"WHERE rtb.repo = '{_REPO}')"
    )
    org = (
        "(SELECT tga.tenant_id FROM coord.tenant_github_accounts tga "
        "WHERE lower(tga.account_login) = 'qontinui' "
        "ORDER BY tga.created_at, tga.tenant_id LIMIT 1)"
    )
    assert f"SELECT COALESCE( {binding}, {org}) AS tenant_id" in sql
    # An owner row counts only when its tenant governs the repo, or nobody
    # does (owner_tenant_sql), and the seed counts owner TENANTS, not rows.
    assert (
        "SELECT DISTINCT tr.tenant_id FROM coord.tenant_repos tr CROSS JOIN "
        f"governing g WHERE lower(tr.repo) = '{_REPO}' AND tr.role = 'owner' "
        "AND (g.tenant_id IS NULL OR tr.tenant_id = g.tenant_id)"
    ) in sql
    assert "FROM owners AS o" in sql
    assert "WHERE (SELECT count(*) FROM owners) = 1" in sql, (
        "the seed must require exactly one owner tenant"
    )
    assert f"('play', '{_PLAY_PACKAGE}', 'internal')" in sql
    assert f"('eas_update', '{_EAS_PROJECT_ID}', NULL)" in sql
    assert "ON CONFLICT (tenant_id, surface, target) DO NOTHING;" in sql


def test_downgrade_deletes_the_rows_and_restores_the_prior_check() -> None:
    sql = _flat(_static_sql("downgrade"))
    assert sql.startswith("SET LOCAL lock_timeout = '5s';")
    assert sql.endswith("SET LOCAL lock_timeout = DEFAULT;")
    assert (
        "DELETE FROM coord.twin_targets WHERE surface IN ('play', 'eas_update');"
    ) in sql
    assert (
        "ALTER TABLE coord.twin_targets DROP CONSTRAINT twin_targets_surface_check, "
        "ADD CONSTRAINT twin_targets_surface_check CHECK (surface IN ('vercel', "
        "'ecs', 'npm'));"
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


def _add_repo(engine: Engine, tenant: uuid.UUID, repo: str, role: str) -> None:
    with engine.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO coord.tenant_repos (tenant_id, repo, role) "
                "VALUES (:t, :r, :role)"
            ),
            {"t": tenant, "r": repo, "role": role},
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
                "VALUES (:r, :t, 'twin12-test', 'twin12 governing-rule test')"
            ),
            {"r": repo, "t": tenant},
        )


def _seeded_tenants(engine: Engine) -> list[str]:
    """The tenant of each seeded row, in ``_mobile_rows`` order."""
    return [str(row[0]) for row in _mobile_rows(engine)]


def _mobile_rows(engine: Engine) -> list[tuple[object, ...]]:
    """Every play / eas_update row, in a stable order, tenant id as text."""
    with engine.connect() as conn:
        return [
            (str(row[0]), *row[1:])
            for row in conn.execute(
                text(
                    "SELECT tenant_id, surface, target, github_repo, branch, "
                    "production_environment, created_at, updated_at "
                    "FROM coord.twin_targets "
                    "WHERE surface IN ('play', 'eas_update') "
                    "ORDER BY tenant_id, surface, target"
                )
            )
        ]


def _insert_target(engine: Engine, tenant: uuid.UUID, surface: str) -> None:
    with engine.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO coord.twin_targets (tenant_id, surface, target) "
                "VALUES (:t, :s, 'twin12-probe')"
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


@_needs_pg
def test_upgrade_admits_play_and_refuses_an_unknown_surface() -> None:
    with ephemeral_database(admin_database_url(), "twin12_check") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        tenant = _add_tenant(engine, "twin12-check")

        _insert_target(engine, tenant, "play")
        _insert_target(engine, tenant, "eas_update")
        assert (
            scalar(
                engine,
                "SELECT count(*) FROM coord.twin_targets WHERE tenant_id = :t",
                t=tenant,
            )
            == 2
        )
        _assert_check_violation(engine, tenant, "bogus")


@_needs_pg
def test_one_owner_is_seeded_with_both_rows() -> None:
    with ephemeral_database(admin_database_url(), "twin12_one") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        owner = _add_tenant(engine, "twin12-owner")
        _add_repo(engine, owner, "Qontinui/Qontinui-Mobile", "owner")
        # An observer of the repo, and an owner of another repo, are not owners.
        observer = _add_tenant(engine, "twin12-observer")
        _add_repo(engine, observer, _REPO, "observer")
        _add_repo(engine, observer, "qontinui/qontinui-web", "owner")

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)

        assert [row[:6] for row in _mobile_rows(engine)] == [
            (str(owner), "eas_update", _EAS_PROJECT_ID, _REPO, "master", None),
            (str(owner), "play", _PLAY_PACKAGE, _REPO, "master", "internal"),
        ]


@_needs_pg
def test_zero_owners_seeds_nothing() -> None:
    with ephemeral_database(admin_database_url(), "twin12_zero") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        observer = _add_tenant(engine, "twin12-observer")
        _add_repo(engine, observer, _REPO, "observer")

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)

        assert _mobile_rows(engine) == []


@_needs_pg
def test_two_owners_seed_nothing() -> None:
    with ephemeral_database(admin_database_url(), "twin12_two") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        for slug in ("twin12-owner-a", "twin12-owner-b"):
            _add_repo(engine, _add_tenant(engine, slug), _REPO, "owner")

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)

        assert _mobile_rows(engine) == []


@_needs_pg
def test_a_lone_owner_row_the_org_binding_contradicts_seeds_nothing() -> None:
    with ephemeral_database(admin_database_url(), "twin12_foreign") as (
        engine,
        db_url,
    ):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        governing = _add_tenant(engine, "twin12-org")
        # GitHub's canonical spelling: the org match is case-insensitive.
        _bind_org(engine, governing, "Qontinui")
        foreign = _add_tenant(engine, "twin12-foreign")
        _add_repo(engine, foreign, _REPO, "owner")

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)

        assert _mobile_rows(engine) == []


@_needs_pg
def test_the_governing_owner_beside_a_foreign_owner_is_seeded() -> None:
    with ephemeral_database(admin_database_url(), "twin12_govern") as (
        engine,
        db_url,
    ):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        governing = _add_tenant(engine, "twin12-org")
        _bind_org(engine, governing, "Qontinui")
        _add_repo(engine, governing, _REPO, "owner")
        foreign = _add_tenant(engine, "twin12-foreign")
        _add_repo(engine, foreign, _REPO, "owner")

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)

        assert _seeded_tenants(engine) == [str(governing)] * 2


@_needs_pg
def test_a_repo_binding_overrides_the_org_binding() -> None:
    with ephemeral_database(admin_database_url(), "twin12_bound") as (
        engine,
        db_url,
    ):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        org_tenant = _add_tenant(engine, "twin12-org")
        _bind_org(engine, org_tenant, "qontinui")
        _add_repo(engine, org_tenant, _REPO, "owner")
        bound = _add_tenant(engine, "twin12-bound")
        _bind_repo(engine, bound, _REPO)
        _add_repo(engine, bound, _REPO, "owner")

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)

        assert _seeded_tenants(engine) == [str(bound)] * 2


@_needs_pg
def test_a_repo_binding_excludes_the_org_tenants_lone_owner_row() -> None:
    with ephemeral_database(admin_database_url(), "twin12_exclude") as (
        engine,
        db_url,
    ):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        org_tenant = _add_tenant(engine, "twin12-org")
        _bind_org(engine, org_tenant, "qontinui")
        _add_repo(engine, org_tenant, _REPO, "owner")
        bound = _add_tenant(engine, "twin12-bound")
        _bind_repo(engine, bound, _REPO)

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)

        assert _mobile_rows(engine) == []


@_needs_pg
def test_case_variant_owner_rows_of_one_tenant_are_one_owner() -> None:
    with ephemeral_database(admin_database_url(), "twin12_variant") as (
        engine,
        db_url,
    ):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        owner = _add_tenant(engine, "twin12-owner")
        _add_repo(engine, owner, _REPO, "owner")
        _add_repo(engine, owner, "Qontinui/Qontinui-Mobile", "owner")

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)

        assert [row[:6] for row in _mobile_rows(engine)] == [
            (str(owner), "eas_update", _EAS_PROJECT_ID, _REPO, "master", None),
            (str(owner), "play", _PLAY_PACKAGE, _REPO, "master", "internal"),
        ]


@_needs_pg
def test_rerunning_the_upgrade_statement_is_a_no_op() -> None:
    with ephemeral_database(admin_database_url(), "twin12_rerun") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        owner = _add_tenant(engine, "twin12-owner")
        _add_repo(engine, owner, _REPO, "owner")
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        seeded = _mobile_rows(engine)
        assert len(seeded) == 2

        with engine.begin() as conn:
            conn.exec_driver_sql(_static_sql("upgrade"))

        assert _mobile_rows(engine) == seeded, "the re-run changed the seeded rows"


@_needs_pg
def test_downgrade_removes_the_rows_and_restores_the_check() -> None:
    with ephemeral_database(admin_database_url(), "twin12_down") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        owner = _add_tenant(engine, "twin12-owner")
        _add_repo(engine, owner, _REPO, "owner")
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        assert len(_mobile_rows(engine)) == 2

        run_alembic(backend_root(), db_url, "downgrade", _PARENT_REVISION_ID)

        assert _mobile_rows(engine) == []
        _assert_check_violation(engine, owner, "play")
        # The prior surfaces still insert under the restored CHECK.
        _insert_target(engine, owner, "npm")

        # And the chain climbs again cleanly.
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        assert len(_mobile_rows(engine)) == 2
