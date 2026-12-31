"""Discovery routes of ``code_packages`` that the marketplace frontend calls.

Phase 1 of plan ``2026-11-07-the-marketplace-shows-the-security-scan-the-api-serves``:

- ``GET /packages/by-slug/{slug}`` serves the package detail the
  ``/marketplace/[slug]`` page loads (200 for a seeded slug, 404 otherwise).
- ``GET /packages/popular`` and ``GET /packages/trending`` are declared before
  ``GET /packages/{package_id}``; while they were declared after it, the ``int``
  path parameter captured ``popular`` / ``trending`` and answered 422.

Layering mirrors ``tests/api/test_ui_bridge_states_routes.py``: the router is
mounted on a bare ``FastAPI`` at the prefix the real app uses and driven through
``httpx.AsyncClient`` over ``ASGITransport`` against the rolled-back
``async_db_session``. One DB-free test also reads the REAL app's route table, so
a later re-ordering in ``app/api/v1/api.py`` or the endpoint module is caught
even where no database is available.

Plan ``2026-11-07-the-marketplace-install-and-publish-requests-match-the-api-contract``
adds the write routes the marketplace calls: install and uninstall name the
project by its UUID under ``project_id``, create and update serve the package
with its category, and a taken name answers 409.

Plan ``2026-12-29-marketplace-package-refusals-carry-a-typed-next-action``: a
refused create, update or publish answers the typed envelope, so the app here
registers the production handler that composes it.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator, AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.exc import StaleDataError
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.api.deps import current_active_user, get_async_db
from app.api.v1.endpoints import code_packages as code_packages_module
from app.middleware.error_handler import http_exception_handler
from app.models.code_package import (
    CodePackage,
    PackageCategory,
    PackageVersion,
    SecurityScanStatus,
)
from app.models.project import Project
from app.models.user import User

PREFIX = "/api/v1/code-packages"
# Two tests below spell this prefix out in their URL: the arming check
# (`arming-record.sh prove`) matches a request to its route by a literal path.


def _build_app(db: AsyncSession, user: User | None = None) -> FastAPI:
    app = FastAPI()
    app.add_exception_handler(StarletteHTTPException, http_exception_handler)  # type: ignore[arg-type]

    async def _db_override() -> AsyncGenerator[AsyncSession, None]:
        yield db

    app.dependency_overrides[get_async_db] = _db_override
    if user is not None:
        app.dependency_overrides[current_active_user] = lambda: user
    app.include_router(code_packages_module.router, prefix=PREFIX)
    return app


@asynccontextmanager
async def _committing_client(
    session: AsyncSession, user: User
) -> AsyncIterator[tuple[httpx.AsyncClient, AsyncSession]]:
    """
    A client whose commits survive a later rollback, as they do in the app. A
    rollback on ``async_db_session`` itself undoes the whole test transaction.
    """
    async with (
        AsyncSession(
            bind=await session.connection(),
            join_transaction_mode="create_savepoint",
            expire_on_commit=False,
        ) as db,
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=_build_app(db, user)),
            base_url="http://test",
        ) as client,
    ):
        yield client, db


@pytest_asyncio.fixture()
async def client(async_db_session: AsyncSession) -> AsyncIterator[httpx.AsyncClient]:
    app = _build_app(async_db_session)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as c:
        yield c


@pytest_asyncio.fixture()
async def seeded_package(async_db_session: AsyncSession) -> CodePackage:
    """One package with one published version, under a unique slug."""
    suffix = uuid4().hex[:8]
    author = User(
        email=f"pkg_author_{suffix}@example.com",
        username=f"pkg_author_{suffix}",
        full_name="Package Author",
        is_active=True,
        is_verified=True,
    )
    async_db_session.add(author)
    await async_db_session.flush()

    package = CodePackage(
        # PackageBase validates `name` as lowercase letters, digits and hyphens.
        name=f"data-extractor-{suffix}",
        slug=f"data-extractor-{suffix}",
        description="Extracts data",
        author_id=author.id,
        tags=["extract"],
        total_downloads=3,
    )
    async_db_session.add(package)
    await async_db_session.flush()

    async_db_session.add(
        PackageVersion(
            package_id=package.id,
            version="1.0.0",
            code_content="def extract():\n    return 1\n",
            function_name="extract",
            security_scan_status=SecurityScanStatus.PASSED,
        )
    )
    await async_db_session.commit()
    await async_db_session.refresh(package)
    return package


# =============================================================================
# DB-backed behaviour
# =============================================================================


@pytest.mark.asyncio
async def test_by_slug_serves_the_seeded_package(
    client: httpx.AsyncClient, seeded_package: CodePackage
) -> None:
    resp = await client.get(f"{PREFIX}/packages/by-slug/{seeded_package.slug}")

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["id"] == seeded_package.id
    assert body["slug"] == seeded_package.slug
    assert body["name"] == seeded_package.name
    assert body["total_versions"] == 1
    assert body["latest_version"]["version"] == "1.0.0"
    assert body["latest_version"]["security_scan_status"] == "passed"


@pytest.mark.asyncio
async def test_by_slug_answers_404_for_an_absent_slug(
    client: httpx.AsyncClient,
) -> None:
    resp = await client.get(f"{PREFIX}/packages/by-slug/no-such-{uuid4().hex}")

    assert resp.status_code == 404, resp.text
    assert resp.json()["message"] == "Package not found"


@pytest.mark.asyncio
async def test_by_id_detail_still_serves_the_package(
    client: httpx.AsyncClient, seeded_package: CodePackage
) -> None:
    resp = await client.get(f"{PREFIX}/packages/{seeded_package.id}")

    assert resp.status_code == 200, resp.text
    assert resp.json()["slug"] == seeded_package.slug


@pytest.mark.asyncio
async def test_popular_answers_200_not_422(
    client: httpx.AsyncClient, seeded_package: CodePackage
) -> None:
    # ``limit=100`` (the route's maximum) so other rows cannot crowd the
    # seeded package off the page.
    resp = await client.get(f"{PREFIX}/packages/popular", params={"limit": 100})

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["period"] == "all"
    assert seeded_package.slug in {p["slug"] for p in body["packages"]}


@pytest.mark.asyncio
async def test_trending_answers_200_not_422(
    client: httpx.AsyncClient, seeded_package: CodePackage
) -> None:
    # ``limit=100`` (the route's maximum) so other rows cannot crowd the
    # seeded package off the page.
    resp = await client.get(f"{PREFIX}/packages/trending", params={"limit": 100})

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["period"] == "week"
    assert seeded_package.slug in {p["slug"] for p in body["packages"]}


@pytest.mark.asyncio
async def test_trending_omits_a_package_created_before_the_window(
    client: httpx.AsyncClient,
    seeded_package: CodePackage,
    async_db_session: AsyncSession,
) -> None:
    seeded_package.created_at = datetime.now(UTC) - timedelta(days=30)
    await async_db_session.commit()

    week = await client.get(f"{PREFIX}/packages/trending", params={"limit": 100})
    quarter = await client.get(
        f"{PREFIX}/packages/trending", params={"days": 60, "limit": 100}
    )

    assert week.status_code == 200, week.text
    assert seeded_package.slug not in {p["slug"] for p in week.json()["packages"]}
    assert quarter.status_code == 200, quarter.text
    assert quarter.json()["period"] == "all"
    assert seeded_package.slug in {p["slug"] for p in quarter.json()["packages"]}


# =============================================================================
# Write routes, as an authenticated user
# =============================================================================


@pytest_asyncio.fixture()
async def user_client(
    async_db_session: AsyncSession, test_user: User
) -> AsyncIterator[httpx.AsyncClient]:
    app = _build_app(async_db_session, test_user)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as c:
        yield c


async def _seed_project(db: AsyncSession, owner_id: UUID) -> Project:
    project = Project(id=uuid4(), name="target", owner_id=owner_id, configuration={})
    db.add(project)
    await db.commit()
    return project


async def _seed_category(db: AsyncSession) -> tuple[int, str]:
    """A category's id and slug, not the row.

    A live reference would keep it in the session's identity map, where a lazy
    load finds it without IO, and hide a response that needs one.
    """
    suffix = uuid4().hex[:8]
    category = PackageCategory(name=f"Cat {suffix}", slug=f"cat-{suffix}")
    db.add(category)
    await db.commit()
    return category.id, category.slug


def _create_body(**overrides: object) -> dict[str, object]:
    return {
        "name": f"new-pkg-{uuid4().hex[:8]}",
        "description": "A package under test",
        "long_description": "# Readme",
        "license": "MIT",
        "tags": ["io"],
        **overrides,
    }


def _assert_refused(
    resp: httpx.Response,
    status_code: int,
    message: str,
    *,
    code: str,
    discriminator: str,
    target: str,
) -> None:
    """The response is the typed envelope, asking for a corrected request."""
    assert resp.status_code == status_code, resp.text
    body = resp.json()
    assert body["message"] == message
    refusal = body["refusal"]
    assert refusal["code"] == code
    assert refusal["discriminator"] == discriminator
    assert refusal["next_action"]["kind"] == "fix_request"
    assert refusal["next_action"]["target"] == target


def _version_body(**overrides: object) -> dict[str, object]:
    return {
        "version": "1.0.0",
        "code_content": "def run():\n    return 1\n",
        "function_name": "run",
        **overrides,
    }


async def _create_owned_package(client: httpx.AsyncClient) -> int:
    resp = await client.post(f"{PREFIX}/packages", json=_create_body())
    assert resp.status_code == 201, resp.text
    package_id: int = resp.json()["id"]
    return package_id


@pytest.mark.asyncio
async def test_install_then_uninstall_an_owned_project(
    user_client: httpx.AsyncClient,
    seeded_package: CodePackage,
    async_db_session: AsyncSession,
    test_user: User,
) -> None:
    project = await _seed_project(async_db_session, test_user.id)
    base = f"{PREFIX}/packages/{seeded_package.id}"

    resp = await user_client.post(
        f"{base}/install", json={"project_id": str(project.id)}
    )

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["project_id"] == str(project.id)
    assert body["package_id"] == seeded_package.id
    assert body["status"] == "active"
    listed = await user_client.get(f"{PREFIX}/projects/{project.id}/packages")
    assert [p["package_id"] for p in listed.json()["packages"]] == [seeded_package.id]

    resp = await user_client.post(
        f"{base}/uninstall", json={"project_id": str(project.id)}
    )

    assert resp.status_code == 204, resp.text
    listed = await user_client.get(f"{PREFIX}/projects/{project.id}/packages")
    assert listed.json()["packages"] == []


@pytest.mark.asyncio
@pytest.mark.parametrize("action", ["install", "uninstall"])
async def test_install_and_uninstall_refuse_a_project_that_is_not_the_users(
    user_client: httpx.AsyncClient,
    seeded_package: CodePackage,
    async_db_session: AsyncSession,
    action: str,
) -> None:
    foreign = await _seed_project(async_db_session, seeded_package.author_id)
    url = f"{PREFIX}/packages/{seeded_package.id}/{action}"

    resp = await user_client.post(url, json={"project_id": str(foreign.id)})
    assert resp.status_code == 403, resp.text

    resp = await user_client.post(url, json={"project_id": str(uuid4())})
    assert resp.status_code == 404, resp.text
    assert resp.json()["message"] == "Project not found"


@pytest.mark.asyncio
@pytest.mark.parametrize("action", ["install", "uninstall"])
async def test_the_retired_package_id_field_is_refused(
    user_client: httpx.AsyncClient, seeded_package: CodePackage, action: str
) -> None:
    resp = await user_client.post(
        f"{PREFIX}/packages/{seeded_package.id}/{action}",
        json={"package_id": str(uuid4())},
    )

    assert resp.status_code == 422, resp.text


@pytest.mark.asyncio
async def test_create_serves_the_category_it_was_given(
    user_client: httpx.AsyncClient, async_db_session: AsyncSession
) -> None:
    category_id, slug = await _seed_category(async_db_session)

    resp = await user_client.post(
        f"{PREFIX}/packages", json=_create_body(category_id=category_id)
    )

    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["category"]["slug"] == slug
    assert body["long_description"] == "# Readme"


@pytest.mark.asyncio
async def test_create_without_a_category(user_client: httpx.AsyncClient) -> None:
    resp = await user_client.post(f"{PREFIX}/packages", json=_create_body())

    assert resp.status_code == 201, resp.text
    assert resp.json()["category"] is None


@pytest.mark.asyncio
async def test_update_serves_the_new_category(
    user_client: httpx.AsyncClient, async_db_session: AsyncSession
) -> None:
    first_id, _ = await _seed_category(async_db_session)
    second_id, second_slug = await _seed_category(async_db_session)
    created = await user_client.post(
        f"{PREFIX}/packages", json=_create_body(category_id=first_id)
    )
    url = f"{PREFIX}/packages/{created.json()['id']}"

    resp = await user_client.put(url, json={"category_id": second_id})

    assert resp.status_code == 200, resp.text
    assert resp.json()["category"]["slug"] == second_slug

    resp = await user_client.put(url, json={"category_id": None})

    assert resp.status_code == 200, resp.text
    assert resp.json()["category"] is None


@pytest.mark.asyncio
async def test_a_category_that_does_not_exist_answers_400(
    user_client: httpx.AsyncClient,
) -> None:
    resp = await user_client.post(
        "/api/v1/code-packages/packages",
        json=_create_body(category_id=2_000_000_000),
    )

    _assert_refused(
        resp,
        400,
        "Package category 2000000000 does not exist",
        code="invalid_request",
        discriminator="unknown_package_category",
        target="category_id",
    )


@pytest.mark.asyncio
async def test_a_taken_name_answers_409(
    user_client: httpx.AsyncClient, seeded_package: CodePackage
) -> None:
    resp = await user_client.post(
        f"{PREFIX}/packages", json=_create_body(name=seeded_package.name)
    )

    _assert_refused(
        resp,
        409,
        f"A package named '{seeded_package.name}' already exists",
        code="conflict",
        discriminator="package_name_taken",
        target="name",
    )


@pytest.mark.asyncio
async def test_a_name_taken_after_the_check_answers_409(
    user_client: httpx.AsyncClient,
    seeded_package: CodePackage,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The unique index, not the pre-check, is the guarantee."""
    from app.crud import code_package as crud

    async def _not_seen(*_args: object) -> None:
        return None

    monkeypatch.setattr(crud, "get_package_by_slug", _not_seen)
    name = seeded_package.name

    resp = await user_client.post(f"{PREFIX}/packages", json=_create_body(name=name))

    _assert_refused(
        resp,
        409,
        f"A package named '{name}' already exists",
        code="conflict",
        discriminator="package_name_taken",
        target="name",
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("write", ["create", "update"])
async def test_a_category_deleted_after_the_check_answers_400(
    user_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    write: str,
) -> None:
    """The foreign key, not the pre-check, is the guarantee."""
    from app.crud import code_package as crud

    created = await user_client.post(f"{PREFIX}/packages", json=_create_body())
    assert created.status_code == 201, created.text

    async def _still_there(*_args: object) -> object:
        return object()

    monkeypatch.setattr(crud, "get_category_by_id", _still_there)

    if write == "create":
        resp = await user_client.post(
            f"{PREFIX}/packages", json=_create_body(category_id=2_000_000_000)
        )
    else:
        resp = await user_client.put(
            f"{PREFIX}/packages/{created.json()['id']}",
            json={"category_id": 2_000_000_000},
        )

    _assert_refused(
        resp,
        400,
        "Package category 2000000000 does not exist",
        code="invalid_request",
        discriminator="unknown_package_category",
        target="category_id",
    )


@pytest.mark.asyncio
async def test_a_repeated_version_answers_409_and_stores_no_second_row(
    async_db_session: AsyncSession, test_user: User
) -> None:
    async with _committing_client(async_db_session, test_user) as (client, db):
        package_id = await _create_owned_package(client)
        url = f"/api/v1/code-packages/packages/{package_id}/versions"
        first = await client.post(url, json=_version_body())
        assert first.status_code == 201, first.text

        resp = await client.post(url, json=_version_body(changelog="Again"))

        stored = await db.scalar(
            select(func.count())
            .select_from(PackageVersion)
            .where(PackageVersion.package_id == package_id)
        )

    _assert_refused(
        resp,
        409,
        "Version 1.0.0 already exists",
        code="conflict",
        discriminator="package_version_exists",
        target="version",
    )
    assert stored == 1


@pytest.mark.asyncio
async def test_a_refused_scan_answers_400_with_the_scanners_issues(
    user_client: httpx.AsyncClient,
) -> None:
    package_id = await _create_owned_package(user_client)

    resp = await user_client.post(
        f"{PREFIX}/packages/{package_id}/versions",
        json=_version_body(code_content="def run(x):\n    return eval(x)\n"),
    )

    _assert_refused(
        resp,
        400,
        "Security scan failed. Version 1.0.0 is now used: "
        "publish the corrected code under a new version number",
        code="invalid_request",
        discriminator="package_security_scan_failed",
        target="code_content",
    )
    # The publish form reads the scan at the top level, beside `message`.
    issues = resp.json()["scan_result"]["issues"]
    assert any(issue["severity"] == "critical" for issue in issues), issues


@pytest.mark.asyncio
async def test_a_package_deleted_after_the_check_answers_404(
    user_client: httpx.AsyncClient,
    test_user: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The foreign key, not the ownership read, is the guarantee."""
    from app.crud import code_package as crud

    async def _still_there(*_args: object) -> CodePackage:
        return CodePackage(author_id=test_user.id)

    monkeypatch.setattr(crud, "get_package_by_id", _still_there)

    resp = await user_client.post(
        f"{PREFIX}/packages/2000000000/versions", json=_version_body()
    )

    assert resp.status_code == 404, resp.text
    assert resp.json()["message"] == "Package not found"


async def _delete_unseen(db: AsyncSession, model: Any, row_id: int) -> None:
    """Delete a row as another request would: ``db``'s own objects stay live."""
    await db.execute(
        delete(model).where(model.id == row_id),
        execution_options={"synchronize_session": False},
    )
    await db.commit()


@pytest.mark.asyncio
@pytest.mark.parametrize("write", ["update_version_security_scan", "update_package"])
async def test_a_package_deleted_just_before_a_later_write_answers_404(
    async_db_session: AsyncSession,
    test_user: User,
    monkeypatch: pytest.MonkeyPatch,
    write: str,
) -> None:
    from app.crud import code_package as crud

    real_write = getattr(crud, write)

    async def _deleted_first(db: AsyncSession, *args: Any) -> object:
        await _delete_unseen(db, CodePackage, package_id)
        return await real_write(db, *args)

    async with _committing_client(async_db_session, test_user) as (client, _db):
        package_id = await _create_owned_package(client)
        monkeypatch.setattr(crud, write, _deleted_first)
        url = f"{PREFIX}/packages/{package_id}"
        if write == "update_package":
            resp = await client.put(url, json={"description": "Changed later on"})
        else:
            resp = await client.post(f"{url}/versions", json=_version_body())

    assert resp.status_code == 404, resp.text
    assert resp.json()["message"] == "Package not found"


@pytest.mark.asyncio
async def test_a_package_deleted_while_its_new_version_is_reloaded_answers_404(
    async_db_session: AsyncSession,
    test_user: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The reload after the insert fails with another error than an update."""
    async with _committing_client(async_db_session, test_user) as (client, db):
        package_id = await _create_owned_package(client)
        real_refresh = db.refresh

        async def _deleted_first(instance: object) -> None:
            await _delete_unseen(db, CodePackage, package_id)
            await real_refresh(instance)

        monkeypatch.setattr(db, "refresh", _deleted_first)
        resp = await client.post(
            f"{PREFIX}/packages/{package_id}/versions", json=_version_body()
        )

    assert resp.status_code == 404, resp.text
    assert resp.json()["message"] == "Package not found"


@pytest.mark.asyncio
async def test_a_lost_version_of_a_package_that_exists_is_not_a_404(
    async_db_session: AsyncSession,
    test_user: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The 404 is about the package; another failed write must stay an error."""
    from app.crud import code_package as crud

    real_write = crud.update_version_security_scan

    async def _version_lost_first(
        db: AsyncSession, version: PackageVersion, *args: Any
    ) -> PackageVersion:
        await _delete_unseen(db, PackageVersion, version.id)
        return await real_write(db, version, *args)

    async with _committing_client(async_db_session, test_user) as (client, _db):
        package_id = await _create_owned_package(client)
        monkeypatch.setattr(crud, "update_version_security_scan", _version_lost_first)

        with pytest.raises(StaleDataError):
            await client.post(
                f"{PREFIX}/packages/{package_id}/versions", json=_version_body()
            )


@pytest.mark.asyncio
async def test_an_unrelated_value_error_while_publishing_is_not_a_refusal(
    user_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Only a repeated version is one; a bug must not answer as a bad request."""
    from app.crud import code_package as crud

    package_id = await _create_owned_package(user_client)

    async def _broken(*_args: object) -> None:
        raise ValueError("unrelated")

    monkeypatch.setattr(crud, "update_version_security_scan", _broken)

    with pytest.raises(ValueError, match="unrelated"):
        await user_client.post(
            f"{PREFIX}/packages/{package_id}/versions", json=_version_body()
        )


@pytest.mark.asyncio
async def test_an_install_that_lost_the_race_updates_the_winners_row(
    user_client: httpx.AsyncClient,
    seeded_package: CodePackage,
    async_db_session: AsyncSession,
    test_user: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Two first installs: the second meets `uq_project_package`."""
    from app.services.package_installation_service import PackageInstallationService

    project = await _seed_project(async_db_session, test_user.id)
    url = f"{PREFIX}/packages/{seeded_package.id}/install"
    body = {"project_id": str(project.id)}
    winner = await user_client.post(url, json=body)
    assert winner.status_code == 200, winner.text

    real = PackageInstallationService._get_existing_installation
    reads = 0

    async def _first_read_misses(self, *args):  # type: ignore[no-untyped-def]
        nonlocal reads
        reads += 1
        return None if reads == 1 else await real(self, *args)

    monkeypatch.setattr(
        PackageInstallationService, "_get_existing_installation", _first_read_misses
    )

    loser = await user_client.post(url, json=body)

    assert loser.status_code == 200, loser.text
    assert loser.json()["id"] == winner.json()["id"]
    assert reads == 2


@pytest.mark.asyncio
async def test_a_rating_that_lost_the_race_updates_the_winners_row(
    user_client: httpx.AsyncClient,
    seeded_package: CodePackage,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Two first ratings: the second meets `uq_package_user_rating`."""
    from app.services.package_rating_service import PackageRatingService

    url = f"{PREFIX}/packages/{seeded_package.id}/ratings"
    winner = await user_client.post(url, json={"rating": 2})
    assert winner.status_code == 200, winner.text

    real = PackageRatingService._get_user_rating
    reads = 0

    async def _first_read_misses(self, *args):  # type: ignore[no-untyped-def]
        nonlocal reads
        reads += 1
        return None if reads == 1 else await real(self, *args)

    monkeypatch.setattr(PackageRatingService, "_get_user_rating", _first_read_misses)

    loser = await user_client.post(url, json={"rating": 5})

    assert loser.status_code == 200, loser.text
    assert loser.json()["id"] == winner.json()["id"]
    assert loser.json()["rating"] == 5
    assert reads == 2


# =============================================================================
# DB-free: the REAL app's route table
# =============================================================================


def _first_get_match(app: FastAPI, path: str) -> str:
    """Name of the endpoint Starlette's router would dispatch ``GET path`` to."""
    from starlette.routing import Match

    scope = {"type": "http", "method": "GET", "path": path, "root_path": ""}
    for route in app.router.routes:
        match, _ = route.matches(scope)
        if match == Match.FULL:
            return route.name  # type: ignore[attr-defined]
    raise AssertionError(f"no GET route matches {path}")


@pytest.mark.parametrize(
    ("path", "endpoint"),
    [
        (f"{PREFIX}/packages/popular", "get_popular_packages"),
        (f"{PREFIX}/packages/trending", "get_trending_packages"),
        (f"{PREFIX}/packages/by-slug/data-extractor", "get_package_details_by_slug"),
        (f"{PREFIX}/packages/42", "get_package_details"),
    ],
)
def test_real_app_dispatches_literal_paths_before_the_id_route(
    path: str, endpoint: str
) -> None:
    from app.main import app

    assert _first_get_match(app, path) == endpoint
