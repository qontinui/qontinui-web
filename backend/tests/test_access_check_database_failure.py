"""An access check that cannot read the database says so; it does not say "no access".

The app answers 503 when the database is unavailable (``app/main.py``), which a client
may retry. The access checks used to catch every error and return "no access", so a
short database failure reached the user as 403 or 404.

Only the queries of the access check itself fail here. Many routes look the project up
first, and with every query failing they answered 503 before the repair too.
"""

import sys
from collections.abc import Callable, Iterator
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import DBAPIError, InterfaceError, OperationalError
from sqlalchemy.exc import TimeoutError as SQLAlchemyTimeoutError
from starlette.websockets import WebSocketDisconnect

from app.models.organization import PermissionLevel, TeamRole
from app.services.collaboration.sharing_service import sharing_service
from app.services.permission_service import permission_service
from app.services.unified_workflow_service import _project_if_editable

PROJECT_ID = UUID("6f1d2c64-0c0e-4b57-9c6c-2b8a4f1e9a01")
ORGANIZATION_ID = UUID("6f1d2c64-0c0e-4b57-9c6c-2b8a4f1e9a02")
USER_ID = UUID("6f1d2c64-0c0e-4b57-9c6c-2b8a4f1e9a03")

#: The error types that ``app/main.py`` answers with 503.
UNAVAILABLE: dict[str, Callable[[], Exception]] = {
    "pool_timeout": lambda: SQLAlchemyTimeoutError("QueuePool limit reached"),
    "operational_error": lambda: OperationalError("SELECT 1", {}, Exception("gone")),
    "interface_error": lambda: InterfaceError("SELECT 1", {}, Exception("closed")),
    "connection_refused": lambda: ConnectionRefusedError(111, "Connection refused"),
}
#: Errors without a handler of their own. ``DBAPIError`` is what a connection that
#: the server closes in the middle of a query arrives as.
OTHER: dict[str, Callable[[], Exception]] = {
    "lost_mid_query": lambda: DBAPIError("SELECT 1", {}, Exception("shutdown")),
    "a_bug": lambda: RuntimeError("bug"),
}

#: method, path, body. One route of each way in which a handler reaches the check.
ROUTES: dict[str, tuple[str, str, dict[str, Any] | None]] = {
    "direct": ("GET", f"/api/v1/snapshots/?project_id={PROJECT_ID}", None),
    "check_project_permission": (
        "GET",
        f"/api/v1/projects/{PROJECT_ID}/screenshots",
        None,
    ),
    "sharing": (
        "POST",
        f"/api/v1/projects/{PROJECT_ID}/share",
        {"user_id": str(uuid4()), "permission_level": "view"},
    ),
    "update": ("PUT", f"/api/v1/projects/{PROJECT_ID}", {"name": "renamed"}),
    "list": ("GET", "/api/v1/projects", None),
    "list_of_organization": (
        "GET",
        f"/api/v1/projects?organization_id={ORGANIZATION_ID}",
        None,
    ),
    "create_in_organization": (
        "POST",
        "/api/v1/projects",
        {"name": "new", "organization_id": str(ORGANIZATION_ID)},
    ),
    "create_in_personal_organization": ("POST", "/api/v1/projects", {"name": "new"}),
}
#: What a user without access gets. The routes that are not here need no grant.
REFUSED = {
    "direct": 403,
    "check_project_permission": 403,
    "sharing": 403,
    "update": 404,
    "list_of_organization": 403,
    "create_in_organization": 403,
}


def _in_an_access_check() -> bool:
    """Whether the statement that runs now was sent by ``app/services/permissions``."""
    frame = sys._getframe(1)
    while frame is not None:
        if frame.f_globals.get("__name__", "").startswith("app.services.permissions."):
            return True
        frame = frame.f_back  # type: ignore[assignment]
    return False


class _Result:
    def __init__(self, row: Any = None) -> None:
        self._row = row

    def scalar_one_or_none(self) -> Any:
        return self._row

    def scalars(self) -> "_Result":
        return self

    def all(self) -> list[Any]:
        return []


class _Session:
    """Finds the project, and answers the access check with an error or with nothing."""

    def __init__(self) -> None:
        self.error: Callable[[], Exception] | None = None
        self.fails_on = ""
        self.after_the_check: list[str] = []
        self.checks = 0

    async def execute(self, statement: Any, *args: Any, **kwargs: Any) -> _Result:
        if _in_an_access_check():
            self.checks += 1
            if self.error is not None and self.fails_on in str(statement):
                raise self.error()
            return _Result()
        if self.checks:
            self.after_the_check.append(str(statement))
        return _Result(SimpleNamespace(id=PROJECT_ID, name="project"))

    def __getattr__(self, name: str) -> Any:
        """Any other use of the session is work that the check should have stopped."""
        if name.startswith("__"):
            raise AttributeError(name)

        async def record(*args: Any, **kwargs: Any) -> None:
            self.after_the_check.append(name)

        return record


@pytest.fixture
def session() -> _Session:
    return _Session()


@pytest.fixture
def client(session: _Session) -> Iterator[TestClient]:
    """The real app with its handlers; no ``with``, so its lifespan does not run."""
    from app.api.deps import (
        get_async_db,
        get_current_active_user_async,
        get_current_user_async,
    )
    from app.main import app

    def user() -> SimpleNamespace:
        return SimpleNamespace(
            id=USER_ID,
            email="user@example.com",
            username="user",
            is_active=True,
            is_superuser=False,
        )

    before = dict(app.dependency_overrides)
    app.dependency_overrides[get_async_db] = lambda: session
    app.dependency_overrides[get_current_user_async] = user
    app.dependency_overrides[get_current_active_user_async] = user
    try:
        yield TestClient(app, raise_server_exceptions=False)
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(before)


def _call(client: TestClient, route: str) -> Any:
    method, path, body = ROUTES[route]
    return client.request(method, path, json=body)


@pytest.mark.parametrize("error", UNAVAILABLE)
@pytest.mark.parametrize("route", ROUTES)
def test_an_unreadable_access_check_answers_503(
    client: TestClient, session: _Session, route: str, error: str
) -> None:
    session.error = UNAVAILABLE[error]

    response = _call(client, route)

    assert session.checks, "the route did not reach an access check"
    assert response.status_code == 503, response.text
    assert response.headers["retry-after"] == "5"
    assert response.json()["error"] == "SERVICE_UNAVAILABLE"
    assert session.after_the_check == []


@pytest.mark.parametrize("error", OTHER)
@pytest.mark.parametrize("route", ROUTES)
def test_another_error_in_an_access_check_grants_nothing(
    client: TestClient, session: _Session, route: str, error: str
) -> None:
    session.error = OTHER[error]

    response = _call(client, route)

    assert session.checks, "the route did not reach an access check"
    assert response.status_code == 500, response.text
    assert session.after_the_check == []


@pytest.mark.parametrize("route", REFUSED)
def test_a_user_without_access_is_still_refused(
    client: TestClient, session: _Session, route: str
) -> None:
    response = _call(client, route)

    assert session.checks, "the route did not reach an access check"
    assert response.status_code == REFUSED[route], response.text
    assert session.after_the_check == []


def test_the_project_list_is_never_partial(
    client: TestClient, session: _Session
) -> None:
    """The shared projects cannot be read: no list, rather than the owned ones only."""
    session.error = UNAVAILABLE["operational_error"]
    session.fails_on = "project_access_control"

    response = _call(client, "list")

    assert session.checks == 2, "the owned projects are read first, then the shared"
    assert response.status_code == 503, response.text


def test_the_sync_websocket_closes_with_an_error(
    client: TestClient, session: _Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.api.v1.endpoints import project_sync

    async def user(token: str) -> SimpleNamespace:
        return SimpleNamespace(id=USER_ID)

    monkeypatch.setattr(project_sync, "get_current_user_from_ws", user)
    monkeypatch.setattr(project_sync, "AsyncSessionLocal", lambda: session)
    session.error = UNAVAILABLE["operational_error"]

    with client.websocket_connect(
        f"/api/v1/ws/projects/{PROJECT_ID}/sync",
        headers={"Authorization": "Bearer token"},
    ) as websocket:
        with pytest.raises(WebSocketDisconnect) as closed:
            websocket.receive_json()

    assert session.checks, "the route did not reach an access check"
    assert closed.value.code == 1011


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "check",
    [
        lambda db: permission_service.can_user_access_project(
            db, USER_ID, PROJECT_ID, PermissionLevel.VIEW
        ),
        lambda db: permission_service.get_user_permission_level(
            db, USER_ID, PROJECT_ID
        ),
        lambda db: permission_service.get_user_accessible_projects(db, USER_ID),
        lambda db: permission_service.resolve_personal_organization(db, USER_ID),
        lambda db: permission_service.check_organization_membership(
            db, USER_ID, ORGANIZATION_ID
        ),
        lambda db: permission_service.can_user_manage_organization(
            db, USER_ID, ORGANIZATION_ID, TeamRole.ADMIN
        ),
        lambda db: sharing_service.check_user_has_access(db, USER_ID, PROJECT_ID),
        # It reads a refusal as "copy without the project", so it has to tell them apart.
        lambda db: _project_if_editable(db, PROJECT_ID, USER_ID),
    ],
    ids=[
        "can_user_access_project",
        "get_user_permission_level",
        "get_user_accessible_projects",
        "resolve_personal_organization",
        "check_organization_membership",
        "can_user_manage_organization",
        "sharing_service",
        "project_of_a_workflow_copy",
    ],
)
async def test_every_check_lets_the_error_through(
    session: _Session, check: Callable[[Any], Any]
) -> None:
    session.error = UNAVAILABLE["operational_error"]

    with pytest.raises(OperationalError):
        await check(session)
