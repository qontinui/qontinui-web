"""
Repository for organization, team member, and invitation database operations.

Provides async CRUD operations for organization-related models.
"""

from datetime import UTC, datetime, timedelta
from typing import cast
from uuid import UUID

from sqlalchemy import and_, delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload

from app.models.organization import (
    Organization,
    OrganizationInvitation,
    TeamMember,
    TeamRole,
)
from app.models.project import Project
from app.models.unified_workflow import UnifiedWorkflow
from app.models.user import User


class OrganizationRepository:
    """Repository for Organization CRUD operations."""

    async def get_by_id(
        self, db: AsyncSession, org_id: UUID, with_members: bool = False
    ) -> Organization | None:
        """Get organization by ID."""
        query = select(Organization).filter(Organization.id == org_id)
        if with_members:
            query = query.options(joinedload(Organization.members))
        result = await db.execute(query)
        return result.unique().scalar_one_or_none()

    async def lock(self, db: AsyncSession, org_id: UUID) -> Organization | None:
        """Get the organization and hold it until the commit.

        Requests that invite, accept or add a member run in turn, so an address
        never has two links and a member has none. Take this lock before one on
        an invitation: the other order can deadlock.
        """
        result = await db.execute(
            select(Organization)
            .filter(Organization.id == org_id)
            .with_for_update(key_share=True)
        )
        return result.scalar_one_or_none()

    async def get_by_slug(self, db: AsyncSession, slug: str) -> Organization | None:
        """Get organization by slug."""
        result = await db.execute(
            select(Organization).filter(Organization.slug == slug)
        )
        return result.scalar_one_or_none()

    async def slug_exists(
        self, db: AsyncSession, slug: str, exclude_id: UUID | None = None
    ) -> bool:
        """Check if slug already exists."""
        query = select(Organization).filter(Organization.slug == slug)
        if exclude_id:
            query = query.filter(Organization.id != exclude_id)
        result = await db.execute(query)
        return result.scalar_one_or_none() is not None

    async def list_by_user(
        self,
        db: AsyncSession,
        user_id: UUID,
        offset: int = 0,
        limit: int = 100,
    ) -> list[Organization]:
        """List organizations where user is a member."""
        result = await db.execute(
            select(Organization)
            .join(TeamMember)
            .filter(TeamMember.user_id == user_id)
            .options(joinedload(Organization.members))
            .offset(offset)
            .limit(limit)
            .order_by(Organization.created_at.desc())
        )
        return list(result.unique().scalars().all())

    async def create(
        self,
        db: AsyncSession,
        name: str,
        slug: str,
        owner_id: UUID,
        description: str | None = None,
    ) -> Organization:
        """Create a new organization with owner as first member."""
        organization = Organization(
            name=name,
            slug=slug,
            description=description,
            owner_id=owner_id,
        )
        db.add(organization)
        await db.flush()

        # Add owner as team member
        member = TeamMember(
            organization_id=organization.id,
            user_id=owner_id,
            role=TeamRole.OWNER.value,
        )
        db.add(member)
        await db.commit()
        await db.refresh(organization)

        return organization

    async def update(
        self,
        db: AsyncSession,
        organization: Organization,
        update_data: dict,
    ) -> Organization:
        """Update organization fields."""
        for field, value in update_data.items():
            setattr(organization, field, value)
        await db.commit()
        await db.refresh(organization)
        return organization

    async def delete(self, db: AsyncSession, organization: Organization) -> None:
        """Delete organization."""
        await db.delete(organization)
        await db.commit()


class TeamMemberRepository:
    """Repository for TeamMember CRUD operations."""

    async def get_membership(
        self,
        db: AsyncSession,
        org_id: UUID,
        user_id: UUID,
    ) -> TeamMember | None:
        """Get user's membership in organization."""
        result = await db.execute(
            select(TeamMember)
            .filter(
                and_(
                    TeamMember.organization_id == org_id,
                    TeamMember.user_id == user_id,
                )
            )
            .options(joinedload(TeamMember.user))
        )
        return result.scalar_one_or_none()

    async def list_by_organization(
        self,
        db: AsyncSession,
        org_id: UUID,
        offset: int = 0,
        limit: int = 100,
    ) -> list[TeamMember]:
        """List all members of an organization with user data."""
        result = await db.execute(
            select(TeamMember)
            .filter(TeamMember.organization_id == org_id)
            .options(joinedload(TeamMember.user))
            .offset(offset)
            .limit(limit)
            .order_by(TeamMember.joined_at.desc())
        )
        return list(result.unique().scalars().all())

    async def count_members(self, db: AsyncSession, org_id: UUID) -> int:
        """Count members in an organization."""
        result = await db.execute(
            select(func.count(TeamMember.id)).filter(
                TeamMember.organization_id == org_id
            )
        )
        return result.scalar() or 0

    async def count_active_today(self, db: AsyncSession, org_id: UUID) -> int:
        """Count members active in the last 24 hours."""
        yesterday = datetime.now(UTC) - timedelta(hours=24)
        result = await db.execute(
            select(func.count(TeamMember.id)).filter(
                and_(
                    TeamMember.organization_id == org_id,
                    TeamMember.last_active_at >= yesterday,
                )
            )
        )
        return result.scalar() or 0

    async def get_membership_by_email(
        self, db: AsyncSession, org_id: UUID, email: str
    ) -> TeamMember | None:
        """The membership of the user with this address, compared in any case."""
        result = await db.execute(
            select(TeamMember)
            .join(User, User.id == TeamMember.user_id)  # type: ignore[arg-type]
            .where(
                TeamMember.organization_id == org_id,
                func.lower(User.email) == email.lower(),
            )
            .limit(1)
        )
        return result.scalar_one_or_none()

    async def add_member(
        self,
        db: AsyncSession,
        org_id: UUID,
        user_id: UUID,
        role: str,
        invited_by: UUID | None = None,
    ) -> TeamMember:
        """Add a new member to organization."""
        member = TeamMember(
            organization_id=org_id,
            user_id=user_id,
            role=role,
            invited_by=invited_by,
        )
        db.add(member)
        await db.commit()
        await _refresh_with_user(db, member)
        return member

    async def update_member(
        self,
        db: AsyncSession,
        member: TeamMember,
        update_data: dict,
    ) -> TeamMember:
        """Update member fields."""
        for field, value in update_data.items():
            setattr(member, field, value)
        await db.commit()
        await _refresh_with_user(db, member)
        return member

    async def remove_member(self, db: AsyncSession, member: TeamMember) -> None:
        """Remove member from organization."""
        await db.delete(member)
        await db.commit()


async def _refresh_with_user(db: AsyncSession, member: TeamMember) -> None:
    """Reload the row and its ``user``, which responses read.

    A lazy load outside the session's greenlet raises, and here it is never
    answered from the identity map: the two id columns have different types.
    """
    await db.refresh(member)
    await db.refresh(member, ["user"])


class InvitationRepository:
    """Repository for OrganizationInvitation CRUD operations."""

    async def get_by_token(
        self, db: AsyncSession, token: str, *, for_update: bool = False
    ) -> OrganizationInvitation | None:
        """Get invitation by token, locking its row when ``for_update``."""
        statement = (
            select(OrganizationInvitation)
            .filter(OrganizationInvitation.token == token)
            .options(joinedload(OrganizationInvitation.inviter))
        )
        if for_update:
            statement = statement.with_for_update(
                of=OrganizationInvitation
            ).execution_options(populate_existing=True)
        result = await db.execute(statement)
        return result.scalar_one_or_none()

    async def get_pending_by_email(
        self,
        db: AsyncSession,
        org_id: UUID,
        email: str,
    ) -> OrganizationInvitation | None:
        """The newest unaccepted invitation for an address, expired or not.

        Every such row is locked, so that none is answered while one is renewed.

        Case-insensitive: rows written before addresses were normalized may
        hold any case, and nothing in the schema stops there being several.
        """
        result = await db.execute(
            select(OrganizationInvitation)
            .filter(
                and_(
                    OrganizationInvitation.organization_id == org_id,
                    func.lower(OrganizationInvitation.email) == email.lower(),
                    OrganizationInvitation.accepted_at.is_(None),
                )
            )
            .order_by(OrganizationInvitation.created_at.desc())
            .with_for_update()
        )
        return result.scalars().first()

    async def get_by_id(
        self, db: AsyncSession, org_id: UUID, invitation_id: UUID
    ) -> OrganizationInvitation | None:
        """Lock and get an invitation, only within the given organization."""
        result = await db.execute(
            select(OrganizationInvitation)
            .filter(
                OrganizationInvitation.id == invitation_id,
                OrganizationInvitation.organization_id == org_id,
            )
            .with_for_update()
        )
        return result.scalar_one_or_none()

    async def list_by_organization(
        self,
        db: AsyncSession,
        org_id: UUID,
        offset: int = 0,
        limit: int = 100,
    ) -> list[OrganizationInvitation]:
        """List invitations for an organization."""
        result = await db.execute(
            select(OrganizationInvitation)
            .filter(OrganizationInvitation.organization_id == org_id)
            .options(joinedload(OrganizationInvitation.inviter))
            .offset(offset)
            .limit(limit)
            .order_by(OrganizationInvitation.created_at.desc())
        )
        return list(result.unique().scalars().all())

    async def create(
        self,
        db: AsyncSession,
        org_id: UUID,
        email: str,
        role: str,
        invited_by: UUID,
    ) -> OrganizationInvitation:
        """Create a new invitation."""
        invitation = OrganizationInvitation(
            organization_id=org_id,
            email=email,
            role=role,
            invited_by=invited_by,
            token=OrganizationInvitation.generate_token(),
            expires_at=OrganizationInvitation.default_expiry(),
        )
        db.add(invitation)
        await db.commit()
        await db.refresh(invitation)
        return invitation

    async def renew(
        self,
        db: AsyncSession,
        invitation: OrganizationInvitation,
        role: str,
        invited_by: UUID,
    ) -> OrganizationInvitation:
        """Re-issue an unaccepted invitation, keeping its token.

        The link in the first email keeps working. Any other unaccepted row for
        the address is deleted, so an older link cannot still grant an older role.
        """
        email = cast(str, invitation.email).strip().lower()
        await self.delete_unaccepted(
            db, cast(UUID, invitation.organization_id), email, keep=invitation
        )
        invitation.email = email  # type: ignore[assignment]
        invitation.role = role  # type: ignore[assignment]
        invitation.invited_by = invited_by  # type: ignore[assignment]
        invitation.expires_at = OrganizationInvitation.default_expiry()  # type: ignore[assignment]
        await db.commit()
        return invitation

    async def delete_unaccepted(
        self,
        db: AsyncSession,
        org_id: UUID,
        email: str,
        *,
        keep: OrganizationInvitation | None = None,
    ) -> None:
        """Delete an address's unaccepted invitations. Does not commit."""
        statement = delete(OrganizationInvitation).where(
            OrganizationInvitation.organization_id == org_id,
            func.lower(OrganizationInvitation.email) == email.strip().lower(),
            OrganizationInvitation.accepted_at.is_(None),
        )
        if keep is not None:
            statement = statement.where(OrganizationInvitation.id != keep.id)
        await db.execute(statement)

    async def delete(
        self, db: AsyncSession, invitation: OrganizationInvitation
    ) -> None:
        """Delete an invitation; its link stops working."""
        await db.delete(invitation)
        await db.commit()

    async def accept(
        self, db: AsyncSession, invitation: OrganizationInvitation, user_id: UUID
    ) -> TeamMember:
        """Add the member and spend the address's invitations, in one commit."""
        member = TeamMember(
            organization_id=invitation.organization_id,
            user_id=user_id,
            role=invitation.role,
            invited_by=invitation.invited_by,
        )
        db.add(member)
        await self.mark_accepted(db, invitation)
        await _refresh_with_user(db, member)
        return member

    async def mark_accepted(
        self, db: AsyncSession, invitation: OrganizationInvitation
    ) -> None:
        """Mark it accepted and delete the address's other unaccepted ones.

        Another link left working would let the member back in after a removal.
        """
        await self.delete_unaccepted(
            db,
            cast(UUID, invitation.organization_id),
            cast(str, invitation.email),
            keep=invitation,
        )
        invitation.accepted_at = datetime.now(UTC)  # type: ignore[assignment]
        await db.commit()


class ProjectStatisticsRepository:
    """Repository for project-related statistics."""

    async def count_by_organization(self, db: AsyncSession, org_id: UUID) -> int:
        """Count projects in an organization."""
        result = await db.execute(
            select(func.count(Project.id)).filter(Project.organization_id == org_id)
        )
        return result.scalar() or 0

    async def count_workflows(self, db: AsyncSession, org_id: UUID) -> int:
        """Count the unified workflows of an organization's projects.

        ``UnifiedWorkflow.project_id`` has no foreign key; the join leaves out
        workflows whose project is gone.
        """
        result = await db.execute(
            select(func.count(UnifiedWorkflow.id))
            .join(Project, Project.id == UnifiedWorkflow.project_id)
            .where(Project.organization_id == org_id)
        )
        return result.scalar() or 0


class UserRepository:
    """Repository for user lookup operations."""

    async def get_by_email(self, db: AsyncSession, email: str) -> User | None:
        """Get user by email."""
        result = await db.execute(select(User).where(User.email == email))  # type: ignore[arg-type]
        return result.scalar_one_or_none()


# Singleton instances
organization_repo = OrganizationRepository()
team_member_repo = TeamMemberRepository()
invitation_repo = InvitationRepository()
project_stats_repo = ProjectStatisticsRepository()
user_repo = UserRepository()
