"""The RAG dashboard links only to files uploaded to its own project.

The requests go to the real app with a real database. Two things are replaced:
the signed-in user, and the embedding service that the search route asks for its
query vector.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_async_db, get_current_active_user_async
from app.models.project import Project
from app.models.project_embedding import ProjectEmbedding
from app.models.user import User
from app.services.object_storage import object_storage
from tests._alembic_harness import ci_promises_a_database

TEXT_VECTOR = [1.0] + [0.0] * 383
IMAGE_VECTOR = [1.0] + [0.0] * 511
DATA_URL = "data:image/png;base64,AAAA"
OWN_KEY_SHAPES = {
    "image": "images/{user}/{project}/a.png",
    "original": "images/{user}/{project}/originals/a.png",
    "screenshot": "screenshots/{user}/{project}/a.png",
    "thumbnail": "thumbnails/{user}/{project}/a.webp",
}
FOREIGN_KEY_SHAPES = {
    "project": "images/{user}/{other}/a.png",
    "run": "execution/{other}/screenshots/a.png",
    "kind": "execution/{user}/{project}/a.png",
    "dots": "images/{user}/{project}/../{other}/a.png",
}


def _fill(shape: str, user_id: UUID, project_id: UUID) -> str:
    return shape.format(user=user_id, project=project_id, other=uuid4())


@pytest_asyncio.fixture
async def client(
    async_db_session: AsyncSession,
    test_user: User,
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncGenerator[httpx.AsyncClient, None]:
    """The app, signed in as ``test_user``."""
    from app.main import app

    has_vector = await async_db_session.scalar(
        text("SELECT 1 FROM pg_extension WHERE extname = 'vector'")
    )
    if has_vector is None:
        if ci_promises_a_database():
            pytest.fail("CI's Postgres must have pgvector: no vector tables were built")
        pytest.skip("pgvector unavailable: tests/conftest.py built no vector tables")

    # The test's own client also posts through httpx, so every other URL goes
    # to the real method.
    real_post = httpx.AsyncClient.post

    async def _post(self: httpx.AsyncClient, url: Any, **kwargs: Any) -> httpx.Response:
        if str(url).endswith("/api/embeddings/compute-text"):
            return httpx.Response(
                200,
                json={"success": True, "embedding": IMAGE_VECTOR},
                request=httpx.Request("POST", str(url)),
            )
        return await real_post(self, url, **kwargs)

    async def _db() -> AsyncGenerator[AsyncSession, None]:
        yield async_db_session

    monkeypatch.setattr(httpx.AsyncClient, "post", _post)
    monkeypatch.setitem(app.dependency_overrides, get_async_db, _db)
    monkeypatch.setitem(
        app.dependency_overrides, get_current_active_user_async, lambda: test_user
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as http:
        yield http


async def _add_project(
    db: AsyncSession,
    owner: User,
    images: list[dict[str, Any]] | None = None,
    project_id: UUID | None = None,
) -> Project:
    """A project with one state image per entry of ``images``."""
    images = images or []
    project = Project(
        id=project_id or uuid4(),
        name="project",
        owner_id=owner.id,
        configuration={
            "images": images,
            "states": [
                {
                    "id": "state",
                    "name": "State",
                    "stateImages": [
                        {
                            "id": f"si-{image['id']}",
                            "name": "Pattern",
                            "patterns": [{"id": "pattern", "imageId": image["id"]}],
                        }
                        for image in images
                    ],
                }
            ],
        },
    )
    db.add(project)
    await db.commit()
    return project


async def _add_row(db: AsyncSession, project: Project, path: str) -> None:
    """An embedding as it was stored before keys were checked."""
    db.add(
        ProjectEmbedding(
            project_id=project.id,
            pattern_id="pattern",
            state_id="state",
            state_name="State",
            image_id="image",
            image_storage_path=path,
            embedding=IMAGE_VECTOR,
            text_embedding=TEXT_VECTOR,
            embedding_model="clip",
            embedding_version="1",
            image_width=1,
            image_height=1,
        )
    )
    await db.commit()


async def _links(client: httpx.AsyncClient, project: Project) -> list[str | None]:
    """The one embedding's ``image_url`` on the list and on the search route."""
    listed = await client.get(f"/api/v1/projects/{project.id}/rag/embeddings")
    found = await client.post(
        f"/api/v1/projects/{project.id}/rag/search",
        json={"query": "anything", "min_similarity": 0.0},
    )
    assert listed.status_code == 200, listed.text
    assert found.status_code == 200, found.text
    [item] = listed.json()["items"]
    [hit] = found.json()["results"]
    return [item["image_url"], hit["embedding"]["image_url"]]


async def _post_results(
    client: httpx.AsyncClient, db: AsyncSession, project: Project, image_ids: list[str]
) -> dict[str, str]:
    """Post one embedding per image; return the stored path by image id."""
    response = await client.post(
        f"/api/v1/rag/{project.id}/embedding-results",
        json={
            "project_id": str(project.id),
            "results": [
                {
                    "state_image_id": f"si-{image_id}",
                    "success": True,
                    "image_embedding": IMAGE_VECTOR,
                    "text_embedding": TEXT_VECTOR,
                }
                for image_id in image_ids
            ],
            "total_processed": len(image_ids),
            "successful": len(image_ids),
            "failed": 0,
        },
    )
    assert response.status_code == 200, response.text
    rows = await db.execute(
        select(ProjectEmbedding.image_id, ProjectEmbedding.image_storage_path).where(
            ProjectEmbedding.project_id == project.id
        )
    )
    return {row.image_id: row.image_storage_path for row in rows}


@pytest.mark.asyncio
async def test_a_foreign_key_gets_no_signed_link(
    client: httpx.AsyncClient,
    async_db_session: AsyncSession,
    test_user: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.api.v1.endpoints import rag_dashboard

    lines: list[tuple[str, dict[str, Any]]] = []
    monkeypatch.setattr(
        rag_dashboard.logger, "warning", lambda event, **kw: lines.append((event, kw))
    )
    for kind, shape in FOREIGN_KEY_SHAPES.items():
        lines.clear()
        project = await _add_project(async_db_session, test_user)
        key = _fill(shape, test_user.id, project.id)
        await _add_row(async_db_session, project, key)

        assert await _links(client, project) == [None, None], kind
        assert [event for event, _ in lines] == ["embedding_image_not_in_project"] * 2
        assert key not in repr(lines)


@pytest.mark.asyncio
@pytest.mark.parametrize("as_url", [False, True])
@pytest.mark.parametrize("kind", OWN_KEY_SHAPES)
async def test_an_own_key_still_gets_a_link(
    client: httpx.AsyncClient,
    async_db_session: AsyncSession,
    test_user: User,
    kind: str,
    as_url: bool,
) -> None:
    project = await _add_project(async_db_session, test_user)
    key = _fill(OWN_KEY_SHAPES[kind], test_user.id, project.id)
    # Older rows hold whatever address the configuration had, a signed link included.
    path = object_storage.generate_presigned_url(key, expiration=1) if as_url else key
    await _add_row(async_db_session, project, path)

    for link in await _links(client, project):
        assert link is not None
        assert object_storage.backend.key_from_object_url(link) == key


@pytest.mark.asyncio
async def test_only_own_keys_are_stored_and_no_embedding_is_lost(
    client: httpx.AsyncClient, async_db_session: AsyncSession, test_user: User
) -> None:
    project_id = uuid4()
    own = _fill(OWN_KEY_SHAPES["image"], test_user.id, project_id)
    foreign = _fill(FOREIGN_KEY_SHAPES["project"], test_user.id, project_id)
    own_url = object_storage.generate_presigned_url(own)
    images: list[dict[str, Any]] = [
        {"id": "own", "s3_key": own},
        {"id": "own-camel", "s3Key": own},
        {"id": "own-url", "url": own_url},
        {"id": "inline", "url": DATA_URL},
        {"id": "foreign", "s3_key": foreign},
        {"id": "foreign-camel", "s3Key": foreign},
        {"id": "foreign-with-own-url", "s3_key": foreign, "url": own_url},
        {"id": "foreign-with-data", "s3_key": foreign, "url": DATA_URL},
        {"id": "foreign-url", "url": object_storage.generate_presigned_url(foreign)},
        {"id": "foreign-bare-url", "url": foreign},
        {"id": "elsewhere", "url": "https://example.com/a.png"},
        {"id": "unreadable-url", "url": "http://[broken"},
    ]
    project = await _add_project(async_db_session, test_user, images, project_id)

    stored = await _post_results(
        client, async_db_session, project, [image["id"] for image in images]
    )

    expected = {image["id"]: f"inline:{image['id']}" for image in images}
    expected |= dict.fromkeys(
        ["own", "own-camel", "own-url", "foreign-with-own-url"], own
    )
    assert stored == expected


@pytest.mark.asyncio
@pytest.mark.parametrize("url", [None, 5, ["x"]])
@pytest.mark.parametrize("s3_key", [7, FOREIGN_KEY_SHAPES["run"]])
async def test_an_address_that_is_not_text_breaks_no_route(
    client: httpx.AsyncClient,
    async_db_session: AsyncSession,
    test_user: User,
    s3_key: object,
    url: object,
) -> None:
    images = [{"id": "odd", "s3_key": s3_key, "url": url}]
    project = await _add_project(async_db_session, test_user, images)

    stored = await _post_results(client, async_db_session, project, ["odd"])

    assert stored == {"odd": "inline:odd"}
    assert await _links(client, project) == [None, None]


@pytest.mark.asyncio
async def test_an_image_without_any_address_is_still_skipped(
    client: httpx.AsyncClient, async_db_session: AsyncSession, test_user: User
) -> None:
    project = await _add_project(async_db_session, test_user, [{"id": "empty"}])

    assert await _post_results(client, async_db_session, project, ["empty"]) == {}


PROJECT = UUID("11111111-1111-4111-8111-111111111111")
OTHER = UUID("22222222-2222-4222-8222-222222222222")


@pytest.mark.parametrize(
    ("key", "allowed"),
    [
        (f"images/u/{PROJECT}/a.png", True),
        (f"images/u/{PROJECT}/originals/a.png", True),
        (f"screenshots/u/{PROJECT}/a.png", True),
        (f"thumbnails/u/{PROJECT}/a.webp", True),
        (f"images/u/{OTHER}/a.png", False),
        (f"execution/u/{PROJECT}/a.png", False),
        (f"images/{PROJECT}/a.png", False),
        (f"images/u/{PROJECT}", False),
        (f"images/u/{PROJECT}/", False),
        (f"images//{PROJECT}/a.png", False),
        (f"/images/u/{PROJECT}/a.png", False),
        (f"images/u/{PROJECT}/../../../execution/a.png", False),
        (f"images/u/{PROJECT}/./a.png", False),
        (f"images/u/{PROJECT}/..\\a.png", False),
        (f"images/u/{PROJECT}/a\0.png", False),
        ("", False),
        (None, False),
        (7, False),
    ],
)
def test_the_rule_for_project_keys(key: object, allowed: bool) -> None:
    from app.services.storage.project_keys import is_project_key

    assert is_project_key(key, PROJECT) is allowed


def test_an_s3_url_counts_only_when_it_names_an_own_key() -> None:
    from app.services.storage.project_keys import own_project_key
    from app.services.storage.s3_backend import S3Backend

    s3 = S3Backend.__new__(S3Backend)
    s3.bucket_name, s3.region, s3.endpoint_url = "bkt", "eu-west-1", None
    host = "https://bkt.s3.eu-west-1.amazonaws.com"
    own = f"images/u/{PROJECT}/a b.png"

    named = {
        f"{host}/images/u/{PROJECT}/a%20b.png?X-Amz-Signature=x": own,
        f"{host}/images/u/{OTHER}/a.png?key={own}": None,
        f"{host}/images/u/{PROJECT}/%2e%2e/{OTHER}/a.png": None,
        f"https://elsewhere.example/{own}": None,
    }
    assert {url: own_project_key(url, PROJECT, s3) for url in named} == named
