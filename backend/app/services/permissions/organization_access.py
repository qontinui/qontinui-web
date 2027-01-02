"""
Organization access control functions.

Handles organization membership checks, personal organization
retrieval, and management role verification.

No function here catches a query error, for the reason in ``project_access.py``.
"""

from uuid import UUID

import structlog
from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.organization import Organization, TeamMember, TeamRole
from app.services.permissions.helpers import check_role_level

logger = structlog.get_logger(__name__)


async def resolve_personal_organization(
    db: AsyncSession, user_id: UUID
) -> Organization | None:
    """Get the user's personal organization, which registration creates.

    Its settings carry ``"is_personal": true``. ``None`` means one thing only: the
    user has no such organization. A lookup that fails raises, because reading a
    statement timeout as "no organization" would scope a write into the NULL bucket
    that all users without one share.
    """
    result = await db.execute(
        select(Organization).where(Organization.owner_id == user_id)
    )
    user_orgs = result.scalars().all()

    # Filter for personal organization in Python
    personal_org = None
    for org in user_orgs:
        if org.settings and org.settings.get("is_personal") is True:
            personal_org = org
            break

    if personal_org:
        logger.debug(
            "personal_org_found",
            user_id=user_id,
            org_id=personal_org.id,
            org_name=personal_org.name,
        )
    else:
        logger.warning(
            "personal_org_not_found",
            user_id=user_id,
        )

    return personal_org


async def check_organization_membership(
    db: AsyncSession,
    user_id: UUID,
    organization_id: UUID,
    required_role: str = "member",
) -> TeamMember | None:
    """
    Check if user is a member of an organization with required role.

    Args:
        db: Database session
        user_id: User ID
        organization_id: Organization ID
        required_role: Required role as string (viewer, member, admin, owner)

    Returns:
        TeamMember if user has required role, None otherwise

    Example:
        >>> membership = await check_organization_membership(
        ...     db, user_id, org_id, "admin"
        ... )
        >>> if membership:
        ...     print(f"User has {membership.role} access")
    """
    # Map string to TeamRole enum
    role_map = {
        "helper": TeamRole.HELPER,
        "viewer": TeamRole.VIEWER,
        "member": TeamRole.MEMBER,
        "admin": TeamRole.ADMIN,
        "owner": TeamRole.OWNER,
    }
    required_role_enum = role_map.get(required_role.lower())
    if not required_role_enum:
        logger.warning(
            "invalid_role_string",
            required_role=required_role,
        )
        return None

    # Check if user is organization owner
    result = await db.execute(
        select(Organization).where(
            and_(
                Organization.id == organization_id,
                Organization.owner_id == user_id,
            )
        )
    )
    if result.scalar_one_or_none():
        # Owner always has access - get their membership
        result = await db.execute(
            select(TeamMember).where(
                and_(
                    TeamMember.organization_id == organization_id,
                    TeamMember.user_id == user_id,
                )
            )
        )
        return result.scalar_one_or_none()

    # Check team member role
    result = await db.execute(
        select(TeamMember).where(
            and_(
                TeamMember.organization_id == organization_id,
                TeamMember.user_id == user_id,
            )
        )
    )
    member = result.scalar_one_or_none()

    if not member:
        return None

    # Check role hierarchy
    try:
        current_role = TeamRole(member.role)
    except ValueError:
        logger.warning(
            "invalid_team_role",
            user_id=user_id,
            org_id=organization_id,
            role=member.role,
        )
        return None

    has_access = check_role_level(current_role, required_role_enum)
    return member if has_access else None


async def can_user_manage_organization(
    db: AsyncSession,
    user_id: UUID,
    org_id: UUID,
    required_role: TeamRole,
) -> bool:
    """
    Check if user has required role to manage an organization.

    This method checks if the user has the required role level to perform
    management actions on an organization.

    Role hierarchy: viewer < member < admin < owner

    Args:
        db: Database session
        user_id: User ID to check
        org_id: Organization ID
        required_role: Required role level

    Returns:
        True if user has required role, False otherwise

    Example:
        >>> # Check if user can manage members (requires admin role)
        >>> can_manage = await can_user_manage_organization(
        ...     db, user_id, org_id, TeamRole.ADMIN
        ... )
        >>> if can_manage:
        ...     # Allow user to add/remove members
    """
    # Check if user is organization owner
    result = await db.execute(
        select(Organization).where(
            and_(Organization.id == org_id, Organization.owner_id == user_id)
        )
    )
    if result.scalar_one_or_none():
        logger.info(
            "org_access_granted_owner",
            user_id=user_id,
            org_id=org_id,
            required_role=required_role.value,
        )
        return True

    # Check team member role
    result = await db.execute(
        select(TeamMember).where(
            and_(
                TeamMember.organization_id == org_id,
                TeamMember.user_id == user_id,
            )
        )
    )
    member = result.scalar_one_or_none()

    if not member:
        logger.info(
            "org_access_denied_not_member",
            user_id=user_id,
            org_id=org_id,
            required_role=required_role.value,
        )
        return False

    # Check role hierarchy
    try:
        current_role = TeamRole(member.role)
    except ValueError:
        logger.warning(
            "invalid_team_role",
            user_id=user_id,
            org_id=org_id,
            role=member.role,
        )
        return False

    has_access = check_role_level(current_role, required_role)

    if has_access:
        logger.info(
            "org_access_granted",
            user_id=user_id,
            org_id=org_id,
            current_role=current_role.value,
            required_role=required_role.value,
        )
    else:
        logger.warning(
            "org_access_denied_insufficient_role",
            user_id=user_id,
            org_id=org_id,
            current_role=current_role.value,
            required_role=required_role.value,
        )

    return has_access
