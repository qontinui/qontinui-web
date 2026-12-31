"""Push device registration endpoints for mobile push notifications."""

from datetime import UTC, datetime
from typing import Any, Literal

import structlog
from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_async_db, get_current_active_user_async
from app.middleware.rate_limit import get_peer_ip_identifier, user_limiter
from app.models.push_device import PushDevice
from app.models.user import User
from app.schemas.push_device import (
    PushDeviceRegister,
    PushDeviceResponse,
    PushDeviceUnregister,
    PushToken,
)

logger = structlog.get_logger(__name__)

router = APIRouter()


@router.post(
    "/register-push",
    response_model=PushDeviceResponse,
    status_code=status.HTTP_201_CREATED,
    responses={
        201: {"description": "Push device registered successfully"},
        401: {
            "description": "Not authenticated",
            "content": {
                "application/json": {"example": {"detail": "Not authenticated"}}
            },
        },
    },
)
@user_limiter.limit("20 per minute")
async def register_push_device(
    *,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_async_db),
    device_in: PushDeviceRegister,
    current_user: User = Depends(get_current_active_user_async),
) -> Any:
    """
    Register a push notification token for the authenticated user.

    Mobile clients call this after login to enable push notifications.
    If the token already exists, updates the existing record.
    """
    logger.info(
        "register_push_device",
        user_id=current_user.id,
        platform=device_in.platform,
        has_device_name=bool(device_in.device_name),
    )

    # One statement, so two registrations of one token cannot race: a check
    # followed by an insert let the loser fail on the unique index, and
    # PostgreSQL's text for that names the token. An existing row keeps its id
    # and created_at. updated_at is set here because ON CONFLICT DO UPDATE does
    # not apply the column's onupdate.
    now = datetime.now(UTC)
    registration = {
        "user_id": current_user.id,
        "platform": device_in.platform,
        "device_name": device_in.device_name,
        # NULL included: a build that sends none must not keep an earlier one's.
        "client_build": device_in.client_build,
        "is_active": True,
        "updated_at": now,
    }
    result = await db.execute(
        insert(PushDevice)
        .values(push_token=device_in.push_token, created_at=now, **registration)
        .on_conflict_do_update(
            index_elements=[PushDevice.push_token], set_=registration
        )
        .returning(PushDevice)
        .execution_options(populate_existing=True)
    )
    device = result.scalar_one()
    registered = PushDeviceResponse.model_validate(device)
    await db.commit()

    logger.info(
        "push_device_registered",
        user_id=current_user.id,
        device_id=registered.id,
        # False when the token was registered already, perhaps to another user.
        created=registered.created_at == now,
    )

    return registered


@router.get(
    "/push-devices",
    response_model=list[PushDeviceResponse],
    responses={
        200: {"description": "List of registered push devices"},
        401: {
            "description": "Not authenticated",
            "content": {
                "application/json": {"example": {"detail": "Not authenticated"}}
            },
        },
    },
)
@user_limiter.limit("60 per minute")
async def list_push_devices(
    *,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> Any:
    """List push devices registered to the authenticated user."""
    result = await db.execute(
        select(PushDevice)
        .where(
            PushDevice.user_id == current_user.id,
            PushDevice.is_active == True,  # noqa: E712
        )
        .order_by(PushDevice.updated_at.desc())
    )
    devices = result.scalars().all()
    return [PushDeviceResponse.model_validate(d) for d in devices]


async def _deactivate_push_device(
    db: AsyncSession,
    push_token: str,
    via: Literal["path", "body"],
    *,
    owner: User | None,
) -> dict[str, str]:
    """Deactivate the registration of ``push_token``, if there is one.

    With ``owner``, only that user's registration; ``None`` means anybody's.
    The answer is the same whether or not a row matched, so it does not tell a
    caller whether a token is registered. The log line names the row's user,
    or ``owner`` when none matched, and no part of the token.
    """
    query = select(PushDevice).where(PushDevice.push_token == push_token)
    if owner is not None:
        query = query.where(PushDevice.user_id == owner.id)
    # Locked, so a registration that arrives after this read is applied after it.
    device = (await db.execute(query.with_for_update())).scalar_one_or_none()
    user_id = device.user_id if device else owner.id if owner else None

    # A repeat keeps the time of the first one.
    if device and device.is_active:
        device.is_active = False  # type: ignore[assignment]
        device.updated_at = datetime.now(UTC)  # type: ignore[assignment]
        await db.commit()

    logger.info(
        "push_device_deactivated",
        user_id=user_id,
        matched=device is not None,
        via=via,
    )

    return {"message": "Push device deactivated"}


@router.post(
    "/unregister-push",
    status_code=status.HTTP_200_OK,
    responses={200: {"description": "Push device deactivated"}},
)
@user_limiter.limit("20 per minute", key_func=get_peer_ip_identifier)
async def unregister_push_device(
    *,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_async_db),
    device_in: PushDeviceUnregister,
) -> Any:
    """
    Deactivate a push notification token, whoever registered it.

    Holding the token is the authority, so no user credential is needed and one
    that is sent is ignored: a phone must be able to finish a sign-out after its
    session is gone. A holder can already send notifications to the phone, and
    the app registers again at its next signed-in start.

    Mobile clients call this on logout. The token travels in the body, so no
    proxy or access log records it. An unknown token answers 200 too.
    """
    return await _deactivate_push_device(
        db, device_in.push_token, via="body", owner=None
    )


@router.delete(
    "/push-devices/{push_token}",
    status_code=status.HTTP_200_OK,
    deprecated=True,
    responses={
        200: {"description": "Push device deactivated"},
        401: {
            "description": "Not authenticated",
            "content": {
                "application/json": {"example": {"detail": "Not authenticated"}}
            },
        },
    },
)
@user_limiter.limit("20 per minute")
async def unregister_push_device_by_path(
    *,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_async_db),
    push_token: PushToken,
    current_user: User = Depends(get_current_active_user_async),
) -> Any:
    """
    Deactivate a push device by a token in the path.

    Deprecated: the token reaches every log that records a URL. Use
    ``POST /unregister-push``. Kept for app builds that predate it.
    """
    return await _deactivate_push_device(db, push_token, via="path", owner=current_user)
