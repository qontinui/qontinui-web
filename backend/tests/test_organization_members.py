# ruff: noqa: F401, F811 -- ``world`` is an imported fixture, used by name
"""Organization membership changes, generated slugs and the workflow count.

Drives the served routes over the real database, with the world of
``test_organization_invitations``.
"""

import re
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from sqlalchemy import event, func, select

from app.models.audit_log import AuditLog
from app.models.organization import Organization, TeamMember
from app.models.project import Project
from app.models.unified_workflow import UnifiedWorkflow
from app.models.user import User
from app.services.organization_service import organization_service, organization_slug
from tests.test_organization_invitations import (
    INVITEE,
    PREFIX,
    world,
)

SLUG = re.compile(r"^[a-z0-9][a-z0-9-]*[a-z0-9]$")


def _members(world: SimpleNamespace, user: User | None = None) -> str:
    url = f"{PREFIX}/{world.org.id}/members"
    return f"{url}/{user.id}" if user else url


async def _join(world: SimpleNamespace, role: str = "member") -> User:
    user: User = await world.make_user(f"member_{uuid4().hex}@example.com")
    world.db.add(TeamMember(organization_id=world.org.id, user_id=user.id, role=role))
    await world.db.flush()
    return user


async def _role(world: SimpleNamespace, user: User) -> str | None:
    result = await world.db.execute(
        select(TeamMember.role).where(
            TeamMember.organization_id == world.org.id, TeamMember.user_id == user.id
        )
    )
    return result.scalar_one_or_none()


async def _audit(world: SimpleNamespace) -> list[AuditLog]:
    result = await world.db.execute(
        select(AuditLog)
        .where(AuditLog.resource_id == str(world.org.id))
        .order_by(AuditLog.created_at)
    )
    return list(result.scalars().all())


def _rows_at_commit(world: SimpleNamespace) -> list[int]:
    """How many audit rows each later commit carries, filled as they happen."""
    counts: list[int] = []

    def count(session) -> None:
        counts.append(
            session.execute(
                select(func.count(AuditLog.id)).where(
                    AuditLog.resource_id == str(world.org.id)
                )
            ).scalar_one()
        )

    event.listen(world.db.sync_session, "before_commit", count)
    return counts


# --- audit ----------------------------------------------------------------


@pytest.mark.asyncio
async def test_adding_a_member_is_audited_in_the_same_commit(
    world: SimpleNamespace,
):
    user = await world.make_user(INVITEE)
    at_commit = _rows_at_commit(world)

    response = await world.client.post(
        _members(world), json={"user_id": str(user.id), "role": "viewer"}
    )

    assert response.status_code == 201, response.text
    (row,) = await _audit(world)
    assert (row.action, row.user_id, row.target_user_id) == (
        "add_member",
        world.owner.id,
        user.id,
    )
    assert row.event_category == "membership_change"
    assert row.log_metadata["role"] == "viewer"
    assert at_commit == [1]


@pytest.mark.asyncio
async def test_changing_a_role_is_audited_with_both_roles(
    world: SimpleNamespace,
):
    user = await _join(world)
    at_commit = _rows_at_commit(world)

    response = await world.client.put(_members(world, user), json={"role": "admin"})

    assert response.status_code == 200, response.text
    (row,) = await _audit(world)
    assert (row.action, row.user_id, row.target_user_id) == (
        "change_role",
        world.owner.id,
        user.id,
    )
    assert row.changes == {"before": {"role": "member"}, "after": {"role": "admin"}}
    assert at_commit == [1]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "body",
    [{"role": "member"}, {"permissions": {"x": True}}, {"role": None}],
    ids=["same-role", "permissions", "null-role"],
)
async def test_an_update_that_keeps_the_role_is_not_audited(
    world: SimpleNamespace,
    body: dict,
):
    user = await _join(world)

    response = await world.client.put(_members(world, user), json=body)

    assert response.status_code == 200, response.text
    assert response.json()["role"] == "member"
    assert await _audit(world) == []


@pytest.mark.asyncio
async def test_removing_a_member_is_audited_with_the_role_they_had(
    world: SimpleNamespace,
):
    user = await _join(world, "viewer")
    at_commit = _rows_at_commit(world)

    response = await world.client.delete(_members(world, user))

    assert response.status_code == 204, response.text
    assert await _role(world, user) is None
    (row,) = await _audit(world)
    assert (row.action, row.user_id, row.target_user_id) == (
        "remove_member",
        world.owner.id,
        user.id,
    )
    assert row.log_metadata["role"] == "viewer"
    assert at_commit == [1]


@pytest.mark.asyncio
async def test_accepting_an_invitation_is_audited_as_the_accepting_user(
    world: SimpleNamespace,
):
    invitation = await world.make_invitation(role="viewer")
    world.caller = await world.make_user(INVITEE)
    at_commit = _rows_at_commit(world)

    response = await world.answer("accept", invitation.token)

    assert response.status_code == 200, response.text
    (row,) = await _audit(world)
    assert (row.action, row.user_id, row.target_user_id) == (
        "add_member",
        world.caller.id,
        world.caller.id,
    )
    assert row.log_metadata["role"] == "viewer"
    assert at_commit == [1]


@pytest.mark.asyncio
async def test_a_member_who_accepts_again_is_not_audited(
    world: SimpleNamespace,
):
    invitation = await world.make_invitation()
    world.caller = await world.make_user(INVITEE)
    world.db.add(
        TeamMember(organization_id=world.org.id, user_id=world.caller.id, role="viewer")
    )
    await world.db.flush()

    response = await world.answer("accept", invitation.token)

    assert response.status_code == 200, response.text
    assert await _audit(world) == []


@pytest.mark.asyncio
async def test_adding_an_unknown_user_is_404(
    world: SimpleNamespace,
):
    response = await world.client.post(
        _members(world), json={"user_id": str(uuid4()), "role": "member"}
    )

    assert response.status_code == 404, response.text
    assert await _audit(world) == []


# --- the owner's membership -----------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("stored_role", ["owner", "admin"])
@pytest.mark.parametrize("by_owner", [True, False])
async def test_the_owners_role_is_fixed(
    world: SimpleNamespace,
    stored_role: str,
    by_owner: bool,
):
    """``admin`` is a row an owner demoted before this was refused."""
    admin = await _join(world, "admin")
    membership = (
        await world.db.execute(
            select(TeamMember).where(
                TeamMember.organization_id == world.org.id,
                TeamMember.user_id == world.owner.id,
            )
        )
    ).scalar_one()
    membership.role = stored_role
    await world.db.flush()
    world.caller = world.owner if by_owner else admin

    changed = await world.client.put(
        _members(world, world.owner), json={"role": "viewer"}
    )
    removed = await world.client.delete(_members(world, world.owner))

    assert (changed.status_code, removed.status_code) == (403, 403)
    assert await _role(world, world.owner) == stored_role
    assert await _audit(world) == []


@pytest.mark.asyncio
async def test_an_owner_updates_their_own_permissions(
    world: SimpleNamespace,
):
    own = await world.client.put(
        _members(world, world.owner), json={"permissions": {"x": True}}
    )
    world.caller = await _join(world, "admin")
    others = await world.client.put(
        _members(world, world.owner), json={"permissions": {"x": False}}
    )

    assert own.status_code == 200, own.text
    assert own.json()["role"] == "owner"
    assert others.status_code == 403, others.text


# --- slugs ----------------------------------------------------------------


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("A/B & Co.", "a-b-co"),
        ("Café Ops", "cafe-ops"),
        ("--Acme--", "acme"),
        ("x" * 255, "x" * 63),
        ("a" * 62 + " b", "a" * 62),
    ],
)
def test_a_name_gives_a_slug_the_schema_accepts(name: str, expected: str):
    assert organization_slug(name) == expected


@pytest.mark.parametrize("name", ["A", "日本", "!!!", "a "])
def test_a_name_that_leaves_too_little_gets_a_random_slug(name: str):
    assert re.fullmatch(r"org-[0-9a-f]{8}", organization_slug(name))


@pytest.mark.asyncio
@pytest.mark.parametrize("name", ["A/B & Co.", "A", "日本", "n" * 255])
async def test_creating_from_a_name_stores_a_valid_slug(
    world: SimpleNamespace,
    name: str,
):
    """Twice, so the second one collides where the slug is not random."""
    for _ in range(2):
        response = await world.client.post(PREFIX, json={"name": name})
        assert response.status_code == 201, response.text
        slug = response.json()["slug"]
        assert SLUG.match(slug) and 3 <= len(slug) <= 63, slug


@pytest.mark.asyncio
async def test_a_collision_at_full_length_keeps_within_the_limit(
    world: SimpleNamespace,
):
    base = "c" * 60 + "-dd"
    for slug in (base, "c" * 60 + "-1"):
        world.db.add(Organization(name="Taken", slug=slug, owner_id=world.owner.id))
    await world.db.flush()

    slug = await organization_service._generate_unique_slug(world.db, base)

    assert slug == "c" * 60 + "-2"


# --- statistics -----------------------------------------------------------


@pytest.mark.asyncio
async def test_statistics_count_the_workflows_of_the_organizations_projects(
    world: SimpleNamespace,
):
    async def project(org: Organization | None) -> UUID:
        row = Project(
            name="P",
            configuration={"workflows": [{"id": "embedded"}]},
            owner_id=world.owner.id,
            organization_id=org.id if org else None,
        )
        world.db.add(row)
        await world.db.flush()
        return row.id  # type: ignore[return-value]

    other = await world.make_org(world.owner)
    mine = [await project(world.org), await project(world.org)]
    elsewhere = [await project(other), await project(None), uuid4(), None]
    for project_id in [mine[0], mine[0], mine[1], *elsewhere]:
        world.db.add(UnifiedWorkflow(name="W", project_id=project_id))
    await world.db.flush()

    response = await world.client.get(f"{PREFIX}/{world.org.id}/statistics")

    assert response.status_code == 200, response.text
    assert response.json()["total_workflows"] == 3
