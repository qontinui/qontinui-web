"""Organization invitations over HTTP: the email, and answering its link.

Drives the served routes over the real database and the real email templates;
only the mail transport is replaced.
"""

import asyncio
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from slowapi.errors import RateLimitExceeded
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.api.deps import get_async_db, get_current_active_user_async
from app.api.v1.endpoints import organizations
from app.core.config import settings
from app.middleware.error_handler import http_exception_handler
from app.middleware.rate_limit import rate_limit_exceeded_handler, user_limiter
from app.models.organization import Organization, OrganizationInvitation, TeamMember
from app.models.user import User
from app.repositories.organization import invitation_repo, organization_repo
from app.services.collaboration_service import collaboration_service

PREFIX = "/api/v1/organizations"
INVITEE = "invitee@example.com"


@pytest_asyncio.fixture
async def world(
    async_db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[SimpleNamespace]:
    """An organization with an owner, and a client signed in as ``caller``."""
    db = async_db_session
    send_email = AsyncMock(return_value=True)
    monkeypatch.setattr(
        collaboration_service._sharing,
        "email_transport",
        MagicMock(send_email=send_email),
    )
    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", False)

    async def make_user(email: str) -> User:
        user = User(
            email=email,
            username=f"user_{uuid4().hex[:8]}",
            is_active=True,
            is_verified=True,
        )
        db.add(user)
        await db.flush()
        return user

    async def make_org(owner: User) -> Organization:
        org = Organization(
            name="Acme Ops",
            slug=f"acme-{uuid4().hex[:8]}",
            description="Runs the ops",
            owner_id=owner.id,
        )
        db.add(org)
        await db.flush()
        db.add(TeamMember(organization_id=org.id, user_id=owner.id, role="owner"))
        await db.flush()
        return org

    async def make_invitation(
        email: str = INVITEE,
        *,
        role: str = "member",
        age: timedelta = timedelta(0),
        expired: bool = False,
        accepted: bool = False,
    ) -> OrganizationInvitation:
        now = datetime.now(UTC)
        invitation = OrganizationInvitation(
            organization_id=org.id,
            email=email,
            role=role,
            invited_by=owner.id,
            token=OrganizationInvitation.generate_token(),
            expires_at=now + timedelta(days=-1 if expired else 7),
            accepted_at=now if accepted else None,
            created_at=now - age,
        )
        db.add(invitation)
        await db.flush()
        return invitation

    async def rows() -> list[OrganizationInvitation]:
        result = await db.execute(
            select(OrganizationInvitation).where(
                OrganizationInvitation.organization_id == org.id
            )
        )
        return list(result.scalars().all())

    owner = await make_user(f"owner_{uuid4().hex}@example.com")
    org = await make_org(owner)
    state = SimpleNamespace(
        db=db,
        owner=owner,
        org=org,
        caller=owner,
        send_email=send_email,
        make_user=make_user,
        make_org=make_org,
        make_invitation=make_invitation,
        rows=rows,
    )

    app = FastAPI()
    app.add_exception_handler(StarletteHTTPException, http_exception_handler)  # type: ignore[arg-type]
    app.add_exception_handler(RateLimitExceeded, rate_limit_exceeded_handler)  # type: ignore[arg-type]
    app.dependency_overrides[get_async_db] = lambda: db
    app.dependency_overrides[get_current_active_user_async] = lambda: state.caller
    app.include_router(organizations.router, prefix=PREFIX)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        state.client = client

        async def invite(email: str = INVITEE, role: str = "member") -> httpx.Response:
            return await client.post(
                f"{PREFIX}/{org.id}/invitations", json={"email": email, "role": role}
            )

        async def answer(action: str, token: str) -> httpx.Response:
            return await client.post(
                f"{PREFIX}/invitations/{action}", json={"token": token}
            )

        state.invite = invite
        state.answer = answer
        yield state


# --- creating -------------------------------------------------------------


@pytest.mark.asyncio
async def test_inviting_an_address_emails_it_the_link(world: SimpleNamespace):
    response = await world.invite()

    assert response.status_code == 201, response.text
    assert response.json()["email_sent"] is True
    (row,) = await world.rows()
    world.send_email.assert_awaited_once()
    kwargs = world.send_email.await_args.kwargs
    assert kwargs["to_email"] == INVITEE
    url = f"{settings.FRONTEND_URL}/invitations/accept?token={row.token}"
    assert url in kwargs["text_body"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "send", [AsyncMock(return_value=False), AsyncMock(side_effect=OSError("down"))]
)
async def test_a_failed_send_keeps_the_invitation_and_says_so(
    world: SimpleNamespace, send: AsyncMock, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(
        collaboration_service._sharing, "email_transport", MagicMock(send_email=send)
    )

    response = await world.invite()

    assert response.status_code == 201, response.text
    assert response.json()["email_sent"] is False
    assert len(await world.rows()) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("renewed", [False, True])
async def test_no_transaction_is_open_while_the_email_is_sent(
    world: SimpleNamespace, renewed: bool
):
    """A slow mail server must not keep a pooled database connection busy."""
    if renewed:
        await world.make_invitation()
    open_while_sending: list[bool] = []

    async def send(**_: object) -> bool:
        open_while_sending.append(world.db.in_transaction())
        return True

    world.send_email.side_effect = send

    response = await world.invite()

    assert response.status_code == 201, response.text
    assert open_while_sending == [False]
    invitation = response.json()
    assert invitation["id"]
    assert invitation["created_at"]
    assert invitation["accepted_at"] is None
    assert invitation["is_accepted"] is False


@pytest.mark.asyncio
async def test_inviting_again_renews_the_invitation_and_sends_again(
    world: SimpleNamespace,
):
    old = await world.make_invitation(role="viewer", expired=True)
    token = old.token
    old.invited_by = None
    await world.db.flush()

    response = await world.invite(role="admin")

    assert response.status_code == 201, response.text
    (row,) = await world.rows()
    assert (row.id, row.token, row.role) == (old.id, token, "admin")
    assert row.invited_by == world.owner.id
    assert row.expires_at > datetime.now(UTC) + timedelta(days=6)
    world.send_email.assert_awaited_once()


@pytest.mark.asyncio
async def test_rows_differing_only_in_case_become_the_newest_one(
    world: SimpleNamespace,
):
    await world.make_invitation("Invitee@example.com", age=timedelta(days=2))
    newest = await world.make_invitation("INVITEE@example.com", age=timedelta(days=1))
    accepted = await world.make_invitation(accepted=True)
    other = await world.make_invitation("someone-else@example.com")

    response = await world.invite("  InviTee@Example.com ")

    assert response.status_code == 201, response.text
    assert response.json()["email"] == INVITEE
    assert {row.id for row in await world.rows()} == {
        newest.id,
        accepted.id,
        other.id,
    }


@pytest.mark.asyncio
async def test_a_new_invitation_stores_the_normalized_address(world: SimpleNamespace):
    await world.invite(" Invitee@Example.COM ")

    (row,) = await world.rows()
    assert row.email == INVITEE


@pytest.mark.asyncio
async def test_an_existing_member_is_not_invited(world: SimpleNamespace):
    member = await world.make_user("Invitee@example.com")
    world.db.add(
        TeamMember(organization_id=world.org.id, user_id=member.id, role="member")
    )
    await world.db.flush()

    response = await world.invite()

    assert response.status_code == 409
    assert response.json()["error"] == "ALREADY_MEMBER"
    assert response.json()["message"] == "User is already a member"
    world.send_email.assert_not_awaited()
    assert await world.rows() == []


@pytest.mark.asyncio
async def test_only_an_admin_invites(world: SimpleNamespace):
    world.caller = await world.make_user(f"stranger_{uuid4().hex}@example.com")

    assert (await world.invite()).status_code == 403
    world.send_email.assert_not_awaited()


@pytest.mark.asyncio
async def test_the_limit_is_shared_by_a_callers_organizations(
    world: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
):
    """Each request presents another token, as a caller signing in again does."""
    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", True)
    allowed = int(organizations.INVITATION_RATE_LIMIT.split()[0])
    other = await world.make_org(world.owner)
    user_limiter.reset()
    try:
        for n in range(allowed):
            world.client.headers["Authorization"] = f"Bearer token-{n}"
            assert (await world.invite()).status_code == 201
        world.send_email.reset_mock()

        world.client.headers["Authorization"] = "Bearer another-token"
        refused = await world.client.post(
            f"{PREFIX}/{other.id}/invitations", json={"email": INVITEE}
        )
    finally:
        user_limiter.reset()

    assert refused.status_code == 429
    world.send_email.assert_not_awaited()


# --- answering the link ---------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("made", "expected"),
    [
        ({}, "pending"),
        ({"expired": True}, "expired"),
        ({"accepted": True}, "accepted"),
        ({"accepted": True, "expired": True}, "accepted"),
    ],
)
async def test_the_preview_shows_every_state(
    world: SimpleNamespace, made: dict[str, bool], expected: str
):
    invitation = await world.make_invitation(**made)
    world.caller = await world.make_user("Invitee@example.com")
    world.org.settings = {"internal": "members only"}
    await world.db.flush()

    response = await world.answer("preview", invitation.token)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == expected
    assert (body["email"], body["role"]) == (INVITEE, "member")
    assert body["inviter_email"] == world.owner.email
    assert body["organization"]["name"] == "Acme Ops"
    assert body["organization"]["description"] == "Runs the ops"
    assert body["organization"]["member_count"] == 1
    assert body["organization"]["settings"] == {}


@pytest.mark.asyncio
async def test_accepting_joins_and_names_the_organization(world: SimpleNamespace):
    invitation = await world.make_invitation("INVITEE@example.com", role="viewer")
    world.caller = await world.make_user(INVITEE)

    response = await world.answer("accept", invitation.token)

    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["user_id"], body["role"]) == (str(world.caller.id), "viewer")
    assert body["email"] == INVITEE
    assert body["organization"]["name"] == "Acme Ops"
    assert body["organization"]["member_count"] == 2
    assert invitation.is_accepted


@pytest.mark.asyncio
async def test_a_member_who_accepts_keeps_their_role(world: SimpleNamespace):
    invitation = await world.make_invitation(role="viewer")
    world.caller = await world.make_user(INVITEE)
    world.db.add(
        TeamMember(organization_id=world.org.id, user_id=world.caller.id, role="admin")
    )
    await world.db.flush()

    response = await world.answer("accept", invitation.token)

    assert response.status_code == 200, response.text
    assert response.json()["role"] == "admin"
    assert response.json()["organization"]["id"] == str(world.org.id)
    assert invitation.is_accepted


@pytest.mark.asyncio
@pytest.mark.parametrize("member", [False, True])
async def test_accepting_ends_the_other_links_to_the_address(
    world: SimpleNamespace, member: bool
):
    """Otherwise a member removed later could come back through one of them."""
    older = await world.make_invitation(INVITEE.upper(), age=timedelta(days=1))
    elsewhere = await world.make_invitation("someone.else@example.com")
    invitation = await world.make_invitation()
    world.caller = await world.make_user(INVITEE)
    if member:
        world.db.add(
            TeamMember(
                organization_id=world.org.id, user_id=world.caller.id, role="member"
            )
        )
        await world.db.flush()

    response = await world.answer("accept", invitation.token)

    assert response.status_code == 200, response.text
    assert {row.id for row in await world.rows()} == {invitation.id, elsewhere.id}
    assert (await world.answer("accept", older.token)).status_code == 404


@pytest.mark.asyncio
@pytest.mark.parametrize("expired", [False, True])
async def test_declining_deletes_the_invitation(world: SimpleNamespace, expired: bool):
    invitation = await world.make_invitation(expired=expired)
    world.caller = await world.make_user(INVITEE)

    response = await world.answer("decline", invitation.token)

    assert response.status_code == 204, response.text
    assert await world.rows() == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("action", "made", "status", "error"),
    [
        ("accept", {"accepted": True}, 409, "INVITATION_USED"),
        ("accept", {"accepted": True, "expired": True}, 409, "INVITATION_USED"),
        ("accept", {"expired": True}, 410, "INVITATION_EXPIRED"),
        ("decline", {"accepted": True}, 409, "INVITATION_USED"),
    ],
)
async def test_a_spent_invitation_is_refused(
    world: SimpleNamespace, action: str, made: dict[str, bool], status: int, error: str
):
    invitation = await world.make_invitation(**made)
    world.caller = await world.make_user(INVITEE)

    response = await world.answer(action, invitation.token)

    assert response.status_code == status
    assert response.json()["error"] == error
    assert len(await world.rows()) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("action", ["preview", "accept", "decline"])
@pytest.mark.parametrize("made", [{}, {"expired": True}, {"accepted": True}])
async def test_someone_elses_invitation_is_403_whatever_its_state(
    world: SimpleNamespace, action: str, made: dict[str, bool]
):
    invitation = await world.make_invitation(**made)
    world.caller = await world.make_user(f"stranger_{uuid4().hex}@example.com")

    response = await world.answer(action, invitation.token)

    assert response.status_code == 403
    assert (
        response.json()["message"]
        == "This invitation was sent to a different email address"
    )
    assert len(await world.rows()) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("action", ["preview", "accept", "decline"])
async def test_an_unknown_token_is_404(world: SimpleNamespace, action: str):
    assert (await world.answer(action, "no-such-token")).status_code == 404


# --- the member routes answer with the member's own details ----------------


@pytest.mark.asyncio
async def test_adding_and_updating_a_member_answers_with_their_details(
    world: SimpleNamespace,
):
    """Both used to commit and then answer 500 on a lazy load of the user."""
    user = await world.make_user(INVITEE)
    members = f"{PREFIX}/{world.org.id}/members"

    added = await world.client.post(
        members, json={"user_id": str(user.id), "role": "member"}
    )
    updated = await world.client.put(f"{members}/{user.id}", json={"role": "viewer"})

    assert added.status_code == 201, added.text
    assert (added.json()["email"], added.json()["role"]) == (INVITEE, "member")
    assert updated.status_code == 200, updated.text
    assert (updated.json()["email"], updated.json()["role"]) == (INVITEE, "viewer")


# --- cancelling -----------------------------------------------------------


def _url(world: SimpleNamespace, invitation_id: UUID, org_id: UUID | None = None):
    return f"{PREFIX}/{org_id or world.org.id}/invitations/{invitation_id}"


@pytest.mark.asyncio
async def test_an_admin_cancels_an_invitation(world: SimpleNamespace):
    invitation = await world.make_invitation()

    response = await world.client.delete(_url(world, invitation.id))

    assert response.status_code == 204, response.text
    assert await world.rows() == []


@pytest.mark.asyncio
async def test_an_invitation_is_not_cancelled_through_another_organization(
    world: SimpleNamespace,
):
    invitation = await world.make_invitation()
    other = await world.make_org(world.owner)

    response = await world.client.delete(_url(world, invitation.id, other.id))

    assert response.status_code == 404
    assert len(await world.rows()) == 1


@pytest.mark.asyncio
async def test_an_accepted_invitation_is_not_cancelled(world: SimpleNamespace):
    invitation = await world.make_invitation(accepted=True)

    assert (await world.client.delete(_url(world, invitation.id))).status_code == 409
    assert len(await world.rows()) == 1


@pytest.mark.asyncio
async def test_only_an_admin_cancels(world: SimpleNamespace):
    invitation = await world.make_invitation()
    world.caller = await world.make_user(INVITEE)

    assert (await world.client.delete(_url(world, invitation.id))).status_code == 403
    assert len(await world.rows()) == 1


@pytest.mark.asyncio
async def test_adding_a_member_ends_the_links_to_their_address(world: SimpleNamespace):
    """Otherwise the member could use one to come back after a removal."""
    await world.make_invitation(INVITEE.upper())
    elsewhere = await world.make_invitation("someone.else@example.com")
    invitee = await world.make_user(INVITEE)

    response = await world.client.post(
        f"/api/v1/organizations/{world.org.id}/members",
        json={"user_id": str(invitee.id), "role": "member"},
    )

    assert response.status_code == 201, response.text
    assert [row.id for row in await world.rows()] == [elsewhere.id]


# --- two requests at once -------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("other", "action", "expected", "unaccepted"),
    [
        ("delete", "accept", 404, 0),
        ("delete", "decline", 404, 0),
        ("delete", "cancel", 404, 0),
        ("delete", "invite", 201, 1),
        ("accept", "invite", 409, 0),
        ("accept", "accept", 404, 0),
        ("invite again", "accept", 404, 1),
        ("invite", "add", 201, 0),
        ("invite again", "delete organization", 204, 0),
        ("invite", "invite", 201, 1),
    ],
)
async def test_a_request_waits_for_the_other_one_on_the_invitation(
    test_engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    other: str,
    action: str,
    expected: int,
    unaccepted: int,
):
    """Without the locks, a request reads the row and then writes to one that is
    gone, invites someone who has just joined, or creates a second link.

    Two real connections, so these rows are committed, and removed at the end.
    """
    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", False)
    monkeypatch.setattr(
        collaboration_service._sharing,
        "email_transport",
        MagicMock(send_email=AsyncMock(return_value=True)),
    )
    async with (
        AsyncSession(test_engine, expire_on_commit=False) as first,
        AsyncSession(test_engine, expire_on_commit=False) as second,
        AsyncSession(test_engine, expire_on_commit=False) as observer,
    ):
        owner, invitee = (
            User(
                email=f"{name}_{uuid4().hex}@example.com",
                username=f"{name}_{uuid4().hex[:8]}",
                is_active=True,
                is_verified=True,
            )
            for name in ("owner", "invitee")
        )
        first.add_all([owner, invitee])
        await first.flush()
        org = Organization(
            name="Acme", slug=f"acme-{uuid4().hex[:8]}", owner_id=owner.id
        )
        first.add(org)
        await first.flush()
        invitation = OrganizationInvitation(
            organization_id=org.id,
            email=invitee.email,
            role="member",
            invited_by=owner.id,
            token=OrganizationInvitation.generate_token(),
            expires_at=OrganizationInvitation.default_expiry(),
        )
        # The request answers an older link while the other one uses the newer.
        two_links = {("accept", "accept"), ("invite again", "accept")}
        older = OrganizationInvitation(
            organization_id=org.id,
            email=invitee.email,
            role="member",
            invited_by=owner.id,
            token=OrganizationInvitation.generate_token(),
            expires_at=OrganizationInvitation.default_expiry(),
            created_at=datetime.now(UTC) - timedelta(days=1),
        )
        token = older.token if (other, action) in two_links else invitation.token
        first.add_all(
            [
                TeamMember(organization_id=org.id, user_id=owner.id, role="owner"),
                *([invitation] if other != "invite" else []),
                *([older] if (other, action) in two_links else []),
            ]
        )
        await first.commit()

        app = FastAPI()
        app.add_exception_handler(StarletteHTTPException, http_exception_handler)  # type: ignore[arg-type]
        app.dependency_overrides[get_async_db] = lambda: second
        app.dependency_overrides[get_current_active_user_async] = lambda: (
            invitee if action in ("accept", "decline") else owner
        )
        app.include_router(organizations.router, prefix=PREFIX)
        invitations = f"{PREFIX}/{org.id}/invitations"
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://test"
            ) as client:
                pid = await second.scalar(text("SELECT pg_backend_pid()"))
                if other != "delete":
                    await organization_repo.lock(first, org.id)  # type: ignore[arg-type]
                if other in ("accept", "invite again"):
                    await invitation_repo.delete_unaccepted(
                        first,
                        org.id,  # type: ignore[arg-type]
                        invitee.email,
                        keep=invitation,
                    )
                if other == "delete":
                    await first.delete(invitation)
                elif other == "accept":
                    invitation.accepted_at = datetime.now(UTC)  # type: ignore[assignment]
                    first.add(
                        TeamMember(
                            organization_id=org.id, user_id=invitee.id, role="member"
                        )
                    )
                elif other == "invite":
                    first.add(invitation)
                await first.flush()
                if action == "cancel":
                    call = client.delete(f"{invitations}/{invitation.id}")
                elif action == "invite":
                    call = client.post(invitations, json={"email": invitee.email})
                elif action == "add":
                    call = client.post(
                        f"{PREFIX}/{org.id}/members",
                        json={"user_id": str(invitee.id), "role": "member"},
                    )
                elif action == "delete organization":
                    call = client.delete(f"{PREFIX}/{org.id}")
                else:
                    call = client.post(
                        f"{PREFIX}/invitations/{action}",
                        json={"token": token},
                    )
                request = asyncio.create_task(call)
                async with asyncio.timeout(30):
                    while not await observer.scalar(
                        text("SELECT cardinality(pg_blocking_pids(:pid)) > 0"),
                        {"pid": pid},
                    ):
                        assert not request.done(), "the request did not wait"
                        await asyncio.sleep(0.02)
                if action == "delete organization":
                    # Holding the invitation while it waits would deadlock with
                    # an invite, which takes the organization first.
                    await observer.execute(
                        select(OrganizationInvitation.id)
                        .where(OrganizationInvitation.id == invitation.id)
                        .with_for_update(nowait=True)
                    )
                    await observer.rollback()
                await first.commit()
                response = await request

            assert response.status_code == expected, response.text
            members = await observer.scalars(
                select(TeamMember.user_id).where(TeamMember.organization_id == org.id)
            )
            joined = {invitee.id} if other == "accept" or action == "add" else set()
            remaining = {owner.id} if action != "delete organization" else set()
            assert set(members) == remaining | joined
            links = await observer.scalars(
                select(OrganizationInvitation.id).where(
                    OrganizationInvitation.organization_id == org.id,
                    OrganizationInvitation.accepted_at.is_(None),
                )
            )
            assert len(links.all()) == unaccepted
        finally:
            await first.rollback()
            await second.rollback()
            await first.execute(delete(Organization).where(Organization.id == org.id))
            await first.execute(delete(User).where(User.id.in_([owner.id, invitee.id])))  # type: ignore[attr-defined]
            await first.commit()
