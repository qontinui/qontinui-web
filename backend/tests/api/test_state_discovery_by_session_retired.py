"""The two state-discovery-by-session routes are retired, and stay retired.

Plan ``2027-01-01-state-discovery-by-session-routes-are-removed``, Phase 1.
``POST /state-discovery/sessions/{session_id}/discover-states`` and
``GET /state-discovery/sessions/{session_id}/discovered-states`` had no caller,
and were deleted with the service behind them. A session's screenshots and
logs, and the inputs linked to its screenshots, are read through
``endpoints/automation.py``, which checks access to the session's project.

What must hold, with the mutation that turns it red: re-adding either route
fails ``test_no_state_discovery_by_session_route_is_served``; serving a session
to someone outside its project fails the stranger tests; refusing a project
member fails ``test_a_project_member_still_reads_the_session``.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import current_active_user, get_async_db
from app.api.v1.endpoints import automation, state_discovery
from app.models.automation_log import AutomationLog
from app.models.automation_screenshot import AutomationScreenshot
from app.models.automation_session import AutomationSession
from app.models.organization import ProjectAccessControl
from app.models.project import Project
from app.models.screenshot_input_association import ScreenshotInputAssociation
from app.models.user import User

API = "/api/v1"

#: Both retired routes sat under this prefix. Matching the prefix, not the two
#: paths, also catches one that comes back under another parameter name.
RETIRED_PREFIX = f"{API}/state-discovery/sessions/"

#: The route that stays, on the same ``/state-discovery`` router. If the walk
#: stops seeing it, the walk is vacuous.
CONTROL_PATH = f"{API}/state-discovery/ui-bridge/discover-states"


# =============================================================================
# The routes are gone
# =============================================================================


def _route_paths(routes: list[Any]) -> list[str]:
    paths: list[str] = []
    for route in routes:
        path = getattr(route, "path", None)
        if isinstance(path, str):
            paths.append(path)
        # A mounted sub-application or included router exposes its own routes.
        sub_routes = getattr(route, "routes", None)
        if sub_routes:
            prefix = path or ""
            paths.extend(prefix + p for p in _route_paths(list(sub_routes)))
    return paths


def test_no_state_discovery_by_session_route_is_served() -> None:
    from app.main import app

    served = set(_route_paths(list(app.routes)))
    documented = set(app.openapi().get("paths", {}))

    for name, paths in (("route table", served), ("OpenAPI document", documented)):
        assert CONTROL_PATH in paths, (
            f"control: {CONTROL_PATH} is not in the {name}, so finding no "
            "retired route there proves nothing"
        )
        retired = sorted(p for p in paths if p.startswith(RETIRED_PREFIX))
        assert not retired, (
            f"a retired state-discovery route is back in the {name}: {retired}. "
            "Read a session through endpoints/automation.py, which checks "
            "project access"
        )


# =============================================================================
# Who can read a session
# =============================================================================


@dataclass(frozen=True)
class SeededSession:
    session: AutomationSession
    screenshot: AutomationScreenshot
    input_id: str
    member: User
    stranger: User


async def _make_user(db: AsyncSession, stem: str) -> User:
    user = User(
        email=f"{stem}_{uuid4().hex}@example.com",
        username=f"{stem}_{uuid4().hex[:8]}",
        full_name=stem,
        is_active=True,
        is_verified=True,
    )
    db.add(user)
    await db.flush()
    return user


@pytest_asyncio.fixture()
async def seeded(async_db_session: AsyncSession) -> SeededSession:
    """An owner's session, in their project, with one screenshot and one input."""
    db = async_db_session
    owner = await _make_user(db, "sds_owner")
    member = await _make_user(db, "sds_member")
    stranger = await _make_user(db, "sds_stranger")

    project = Project(id=uuid4(), name="Checkout", owner_id=owner.id, configuration={})
    db.add(project)
    await db.flush()
    db.add(
        ProjectAccessControl(
            project_id=project.id, user_id=member.id, permission_level="view"
        )
    )

    session = AutomationSession(
        id=uuid4(),
        user_id=owner.id,
        project_id=project.id,
        runner_version="1.0.0",
        runner_os="test-os",
        runner_hostname="test-host",
        status="completed",
    )
    db.add(session)
    await db.flush()

    taken_at = datetime.now(UTC)
    screenshot = AutomationScreenshot(
        session_id=session.id,
        name="screenshot.png",
        storage_path="test/screenshot.png",
        width=1920,
        height=1080,
        timestamp=taken_at,
    )
    click_log = AutomationLog(
        session_id=session.id,
        sequence_number=1,
        level="info",
        message="clicked",
        timestamp=taken_at,
    )
    db.add_all([screenshot, click_log])
    await db.flush()
    click = ScreenshotInputAssociation(
        screenshot_id=screenshot.id,
        log_id=click_log.id,
        input_type="click",
        input_data={"x": 1, "y": 2},
        timestamp_diff_ms=0,
    )
    db.add(click)
    await db.commit()
    return SeededSession(session, screenshot, str(click.id), member, stranger)


async def _request(
    db: AsyncSession, caller: User, method: str, path: str
) -> httpx.Response:
    app = FastAPI()

    async def _db_override() -> AsyncGenerator[AsyncSession, None]:
        yield db

    app.dependency_overrides[get_async_db] = _db_override
    app.dependency_overrides[current_active_user] = lambda: caller
    app.include_router(state_discovery.router, prefix=f"{API}/state-discovery")
    app.include_router(automation.router, prefix=f"{API}/automation")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        return await client.request(method, path)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("method", "leaf"), [("POST", "discover-states"), ("GET", "discovered-states")]
)
async def test_a_stranger_gets_no_states_from_a_session(
    async_db_session: AsyncSession, seeded: SeededSession, method: str, leaf: str
) -> None:
    response = await _request(
        async_db_session,
        seeded.stranger,
        method,
        f"{API}/state-discovery/sessions/{seeded.session.id}/{leaf}",
    )

    assert response.status_code == 404, response.text
    assert "states" not in response.json()
    assert str(seeded.screenshot.id) not in response.text


def _supported_reads(seeded: SeededSession) -> dict[str, str]:
    return {
        "timeline": f"{API}/automation/sessions/{seeded.session.id}/timeline",
        "inputs": f"{API}/automation/screenshots/{seeded.screenshot.id}/inputs",
    }


@pytest.mark.asyncio
async def test_a_project_member_still_reads_the_session(
    async_db_session: AsyncSession, seeded: SeededSession
) -> None:
    reads = _supported_reads(seeded)

    timeline = await _request(async_db_session, seeded.member, "GET", reads["timeline"])
    assert timeline.status_code == 200, timeline.text
    assert str(seeded.screenshot.id) in {
        str(event["id"]) for event in timeline.json()["timeline"]
    }

    inputs = await _request(async_db_session, seeded.member, "GET", reads["inputs"])
    assert inputs.status_code == 200, inputs.text
    assert [event["association_id"] for event in inputs.json()["inputs"]] == [
        seeded.input_id
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("read", ["timeline", "inputs"])
async def test_a_stranger_is_refused_by_the_reads_that_stay(
    async_db_session: AsyncSession, seeded: SeededSession, read: str
) -> None:
    response = await _request(
        async_db_session, seeded.stranger, "GET", _supported_reads(seeded)[read]
    )

    assert response.status_code == 404, response.text
