"""The runner's round trip for projection provenance, over the app's own router.

The three requests the body sync makes, in its order: the scan-root report that
learns the server accepts projections, the artifact push that carries one, and
a reader's walk. Nothing here names the code behind them, so this file runs
unchanged against a server without the feature (and fails there).

``test_plan_library_projections.py`` holds the detailed behaviour.
"""

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncSession

# ``owner`` and ``stub_device_jwt`` are fixtures, used by name.
from tests.test_plan_library_scan_roots import (  # noqa: F401
    DEVICE_A,
    TOKEN_A,
    _reading,
    owner,
    stub_device_jwt,
)


@pytest.mark.asyncio
async def test_a_pushed_projection_is_served_back(
    async_db_session: AsyncSession,
    stub_device_jwt,  # noqa: F811
) -> None:
    from app.api.deps import current_active_user_optional, get_async_db
    from app.api.v1.api import api_router

    async def _db():
        yield async_db_session

    app = FastAPI()
    app.dependency_overrides[current_active_user_optional] = lambda: None
    app.dependency_overrides[get_async_db] = _db
    app.include_router(api_router, prefix="/api/v1")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
        headers={"Authorization": f"Bearer {TOKEN_A}"},
    ) as client:
        report = _reading()
        ack = await client.post("/api/v1/plan-library/scan-roots", json=report)
        assert ack.status_code == 201, ack.text
        assert ack.json().get("accepts_projections") is True

        pushed = await client.post(
            "/api/v1/plan-library",
            json={
                "kind": "plan",
                "slug": "round-trip",
                "body": "# a plan",
                "source_repo": report["source_repo"],
                "projections": [
                    {
                        "producer": "parser",
                        "producer_src_hash": "src",
                        "git_sha": "abc1234",
                        "git_dirty": "false",
                        "rust_src_hash": "rust",
                        "projection": {"status": "draft"},
                    }
                ],
            },
        )
        assert pushed.status_code == 201, pushed.text

        page = await client.get(
            "/api/v1/plan-library/projections", params={"clean_only": "true"}
        )
        assert page.status_code == 200, page.text
        [row] = page.json()["items"]
        assert row["artifact_id"] == pushed.json()["artifact"]["id"]
        assert row["projection"] == {"status": "draft"}
        assert row["writer_device_id"] == str(DEVICE_A)
