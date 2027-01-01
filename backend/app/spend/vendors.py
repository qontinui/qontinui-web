"""Reading a vendor that the same transaction is about to reference."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.overview import Vendor


async def vendor_for_reference(
    db: AsyncSession, *, tenant_id: UUID, vendor_id: UUID
) -> Vendor | None:
    """The tenant's vendor, held ``FOR KEY SHARE`` until the transaction ends;
    ``None`` when there is no such vendor.

    For a caller that then inserts a row with a foreign key to it. Without the
    lock a delete can commit between the check and the insert, and the insert
    fails on its foreign key. With it, a delete already under way is waited for
    and the vendor reads as gone, and a later one waits for this transaction
    and sees what it wrote.

    Call it before anything else that locks a row referencing the vendor: the
    delete cascades from the vendor to those rows, so the other order can
    deadlock. Take it once the request body has been read, or a slow upload
    holds up every edit of the vendor.
    """
    vendor: Vendor | None = await db.scalar(
        select(Vendor)
        .where(Vendor.id == vendor_id, Vendor.tenant_id == tenant_id)
        .with_for_update(read=True, key_share=True)
    )
    return vendor
