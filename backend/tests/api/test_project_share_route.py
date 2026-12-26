"""Sharing a project over HTTP grants the access AND emails the recipient.

``tests/services/test_email_templates_exist.py`` drives the share email's
sender directly. This drives ``POST /api/v1/projects/{project_id}/share``, the
only way a person reaches that sender, over the real database and the real
templates. Between the request and the email the route builds a
``CollaboratorResponse`` from the stored row, so a schema that cannot hold the
row answers 500 AFTER the grant is committed and before any email is sent.
"""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_async_db, get_current_active_user_async
from app.api.v1.endpoints import collaboration, notifications
from app.core.config import settings
from app.models.notification import NotificationPreferences
from app.models.organization import ProjectAccessControl
from app.models.project import Project
from app.models.user import User
from app.schemas.collaboration import ProjectShareRequest
from app.services.notifications import preferences as preferences_module
from app.services.notifications.email import notification_email_service
from app.services.notifications.preferences import user_preferences_service


async def _make_user(db: AsyncSession, name: str) -> User:
    user = User(
        email=f"{name}_{uuid4().hex}@example.com",
        username=f"{name}_{uuid4().hex[:8]}",
        full_name=name,
        is_active=True,
        is_verified=True,
    )
    db.add(user)
    await db.flush()
    return user


async def _share(
    db: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    *,
    project_name: str = "Checkout Flow",
    email_shares: bool | None = None,
    expired_access: bool = False,
) -> SimpleNamespace:
    """Share a project over HTTP, then read the recipient's notifications."""
    owner = await _make_user(db, "owner")
    recipient = await _make_user(db, "recipient")
    project = Project(
        id=uuid4(), name=project_name, owner_id=owner.id, configuration={}
    )
    db.add(project)
    if email_shares is not None:
        db.add(NotificationPreferences(user_id=recipient.id, email_shares=email_shares))
    await db.flush()
    if expired_access:
        db.add(
            ProjectAccessControl(
                project_id=project.id,
                user_id=recipient.id,
                permission_level="view",
                expires_at=datetime.now(UTC) - timedelta(days=1),
            )
        )
        await db.flush()

    send_email = AsyncMock(return_value=True)
    monkeypatch.setattr(
        collaboration.sharing_service,
        "email_transport",
        MagicMock(send_email=send_email),
    )
    notification_email = AsyncMock()
    monkeypatch.setattr(
        notification_email_service, "send_notification_email", notification_email
    )

    caller = owner
    app = FastAPI()
    app.dependency_overrides[get_async_db] = lambda: db
    app.dependency_overrides[get_current_active_user_async] = lambda: caller
    app.include_router(collaboration.router, prefix="/api/v1/projects")
    app.include_router(notifications.router, prefix="/api/v1/notifications")

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        shared = await client.post(
            f"/api/v1/projects/{project.id}/share",
            json={"user_id": str(recipient.id), "permission_level": "edit"},
        )
        assert shared.status_code == 201, shared.text
        collaborators = await client.get(f"/api/v1/projects/{project.id}/collaborators")
        caller = recipient
        listed = await client.get("/api/v1/notifications")
        assert listed.status_code == 200, listed.text

    return SimpleNamespace(
        owner=owner,
        recipient=recipient,
        project=project,
        shared=shared.json(),
        collaborators=collaborators,
        notifications=listed.json(),
        send_email=send_email,
        notification_email=notification_email,
    )


@pytest.mark.asyncio
async def test_sharing_a_project_emails_the_recipient_its_name_and_link(
    async_db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
):
    result = await _share(async_db_session, monkeypatch)

    assert result.shared["project_id"] == str(result.project.id)

    result.send_email.assert_awaited_once()
    kwargs = result.send_email.await_args.kwargs
    assert kwargs["to_email"] == result.recipient.email
    path = f"/tools/visual-automation?project={result.project.id}"
    url = f"{settings.FRONTEND_URL}{path}"
    for part in (kwargs["html_body"], kwargs["text_body"]):
        for expected in (
            "Checkout Flow",
            result.owner.username,
            result.recipient.username,
            url,
        ):
            assert expected in part

    assert f"{settings.FRONTEND_URL}/settings/notifications" in kwargs["text_body"]

    # The recipient also gets one in-app notification, and no second email.
    (notification,) = result.notifications
    assert notification["project_id"] == str(result.project.id)
    assert notification["metadata"]["project_id"] == str(result.project.id)
    assert notification["metadata"]["deep_link"] == path
    result.notification_email.assert_not_awaited()


@pytest.mark.asyncio
async def test_the_new_collaborator_is_listed_on_the_project(
    async_db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
):
    result = await _share(async_db_session, monkeypatch)

    assert result.collaborators.status_code == 200, result.collaborators.text
    listed = [row["user_id"] for row in result.collaborators.json()]
    assert str(result.recipient.id) in listed


@pytest.mark.asyncio
async def test_a_project_named_like_a_web_address_is_not_a_link_in_the_email(
    async_db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
):
    result = await _share(
        async_db_session, monkeypatch, project_name="Sign in at evil.com"
    )

    kwargs = result.send_email.await_args.kwargs
    for part in (kwargs["html_body"], kwargs["text_body"]):
        assert "Sign in at evil. com" in part
        assert "evil.com" not in part


@pytest.mark.asyncio
async def test_a_recipient_who_turned_share_emails_off_gets_only_the_notification(
    async_db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
):
    # A name this long gives a title over 255 characters, which must still list.
    result = await _share(
        async_db_session, monkeypatch, project_name="x" * 255, email_shares=False
    )

    result.send_email.assert_not_awaited()
    result.notification_email.assert_not_awaited()
    assert len(result.notifications) == 1


@pytest.mark.asyncio
async def test_unreadable_preferences_do_not_cost_the_recipient_the_email(
    async_db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(
        preferences_module, "select", MagicMock(side_effect=RuntimeError("no database"))
    )

    result = await _share(async_db_session, monkeypatch)

    result.send_email.assert_awaited_once()
    assert len(result.notifications) == 1


def test_a_share_cannot_expire_in_the_past():
    with pytest.raises(ValidationError, match="must be in the future"):
        ProjectShareRequest(
            user_id=uuid4(),
            permission_level="view",
            expires_at=datetime.now(UTC) - timedelta(days=1),
        )


@pytest.mark.asyncio
async def test_expired_access_can_be_granted_again(
    async_db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
):
    result = await _share(async_db_session, monkeypatch, expired_access=True)

    assert result.shared["permission_level"] == "edit"
    assert result.shared["is_expired"] is False
    rows = await async_db_session.execute(
        select(ProjectAccessControl).where(
            ProjectAccessControl.project_id == result.project.id
        )
    )
    assert len(rows.scalars().all()) == 1


@pytest.mark.asyncio
async def test_losing_the_race_to_create_preferences_uses_the_winners(
    async_db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
):
    user = await _make_user(async_db_session, "recipient")
    winner = NotificationPreferences(user_id=user.id, email_mentions=False)
    async_db_session.add(winner)
    await async_db_session.flush()

    # The first read misses the row, as it does when another request is
    # inserting it at the same moment.
    execute = async_db_session.execute
    missed = MagicMock(scalar_one_or_none=MagicMock(return_value=None))
    reads = iter([missed])

    async def racing_execute(*args, **kwargs):
        return next(reads, None) or await execute(*args, **kwargs)

    monkeypatch.setattr(async_db_session, "execute", racing_execute)

    preferences = await user_preferences_service.get_user_preferences(
        async_db_session, user.id
    )

    assert preferences.id == winner.id
    assert preferences.email_shares is True
    assert preferences.email_mentions is False
