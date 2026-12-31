"""Who may open a unified workflow by id."""

from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.unified_workflow import UnifiedWorkflow


async def get_accessible_workflow(
    db: AsyncSession, workflow_id: UUID, user_id: UUID, *, lock: bool = False
) -> UnifiedWorkflow | None:
    """The workflow, if ``user_id`` owns it or nobody does.

    A runner that shares web's database inserts rows without an owner. ``None`` means
    not found or not allowed: a caller must not tell the two apart, or it would say
    which ids exist.

    Pass ``lock`` to write the row. Of two users who claim an unowned one at the same
    time, the second then gets ``None``.
    """
    query = select(UnifiedWorkflow).where(
        UnifiedWorkflow.id == workflow_id,
        or_(
            UnifiedWorkflow.created_by_user_id == user_id,
            UnifiedWorkflow.created_by_user_id.is_(None),
        ),
    )
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    result = await db.execute(query)
    return result.scalar_one_or_none()
