"""
WebSocket endpoint for project sync events.

Provides real-time sync coordination between frontend clients and backend operations.
Broadcasts lock acquisition/release events and version updates.
"""

import asyncio
from datetime import UTC, datetime
from typing import Any, cast
from uuid import UUID

import structlog
from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    WebSocket,
    status,
)
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    accept_ws,
    get_async_db,
    get_current_active_user_async,
    get_current_user_from_ws,
    resolve_ws_bearer,
)
from app.crud.project import get_project
from app.db.session import AsyncSessionLocal
from app.models.organization import PermissionLevel
from app.models.project import Project
from app.models.sync_lock import SyncLock
from app.models.user import User
from app.schemas.sync_lock import (
    ActiveLockInfo,
    SyncLockReleaseRequest,
    SyncLockRequest,
    SyncLockResponse,
)
from app.services import sync_lock_service
from app.services.permission_service import permission_service
from app.services.sync_broadcast import (
    SEND_TIMEOUT_SECONDS,
    SyncConnection,
    sync_broadcast,
)
from app.services.sync_lock_service import SyncLockHeldError
from app.websockets.auth_failure import classify_ws_auth_failure
from app.websockets.safe_send import (
    BENIGN_SEND_EXCEPTIONS,
    safe_close,
    safe_send_json,
)

router = APIRouter()
logger = structlog.get_logger(__name__)


async def _refuse(websocket: WebSocket, code: int, error_code: str, text: str) -> None:
    """Send the ``ERROR`` frame, then close with the reason ``error_code: text``."""
    await safe_send_json(websocket, {"type": "ERROR", "message": text})
    await safe_close(websocket, code, reason=f"{error_code}: {text}")


async def _connected_frame(db: AsyncSession, project_id: UUID) -> dict[str, Any] | None:
    """The first frame: the project's version and lock now. None if it is gone."""
    version = await db.scalar(select(Project.version).where(Project.id == project_id))
    if version is None:
        return None
    lock = await sync_lock_service.get_active_sync_lock(db, project_id)
    return {
        "type": "CONNECTED",
        "projectId": str(project_id),
        "version": version,
        "activeLock": {
            "lockId": str(lock.id),
            "operation": lock.operation,
            "expiresAt": lock.expires_at.astimezone(UTC).isoformat(),
        }
        if lock
        else None,
        "timestamp": datetime.now(UTC).isoformat(),
    }


async def _until_disconnect(websocket: WebSocket) -> None:
    """Read until the client leaves. Its messages (``PONG``) need no answer."""
    while (await websocket.receive())["type"] != "websocket.disconnect":
        pass


async def _serve(
    websocket: WebSocket, connection: SyncConnection, connected: dict[str, Any]
) -> None:
    """Send events until the client leaves or stops taking them.

    Raises:
        TimeoutError: If the client stopped taking them.
    """
    tasks = [
        asyncio.create_task(connection.deliver(connected)),
        asyncio.create_task(_until_disconnect(websocket)),
    ]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.wait(tasks)
    for task in tasks:
        if task.cancelled():
            continue
        try:
            task.result()
        except BENIGN_SEND_EXCEPTIONS:
            logger.debug("ws_sync_client_gone")


async def _drop_slow_client(websocket: WebSocket) -> None:
    try:
        # Its buffer is full, so the close frame may not go out either.
        async with asyncio.timeout(SEND_TIMEOUT_SECONDS):
            await safe_close(
                websocket,
                status.WS_1013_TRY_AGAIN_LATER,
                reason="client_too_slow: The client did not take an event in time",
            )
    except TimeoutError:
        logger.debug("ws_sync_close_not_taken")


@router.websocket("/ws/projects/{project_id}/sync")
async def websocket_sync_endpoint(
    websocket: WebSocket,
    project_id: str,
) -> None:
    """
    Tell an open editor when its project is locked, released or saved elsewhere.

    Auth: :func:`app.api.deps.resolve_ws_bearer` (header, ``qontinui.bearer``
    subprotocol, the legacy ``?token=``, then the ``access_token`` cookie).

    Frames sent:
        - CONNECTED, first: ``version``, and ``activeLock`` (``lockId``,
          ``operation``, ``expiresAt``) or null
        - LOCK_ACQUIRED: a backend operation started, pause saving
        - LOCK_RELEASED: it ended; ``newVersion`` says whether to reload
        - VERSION_UPDATED: the project was saved, by this client or another
        - PING, every 25 s
        - ERROR: a text, before a refusal closes the socket

    Every refusal closes with the reason ``<code>: <text>``. Close 1008 is final:
    ``authentication_required``, ``authentication_failed``, ``invalid_project_id``
    and ``project_unavailable``, which does not say whether the project exists.
    Close 1013 asks the client to try again: ``authentication_unavailable``,
    ``service_unavailable`` and ``client_too_slow``.
    """
    auth_token, _carrier = resolve_ws_bearer(websocket, allow_cookie=True)
    await accept_ws(websocket)

    logger.info(
        "ws_sync_connection_attempt",
        project_id=project_id,
        client_ip=websocket.client.host if websocket.client else "unknown",
    )

    if not auth_token:
        await _refuse(
            websocket,
            status.WS_1008_POLICY_VIOLATION,
            "authentication_required",
            "Authentication required",
        )
        return

    try:
        user = await get_current_user_from_ws(auth_token)
    except Exception as e:
        if failure := classify_ws_auth_failure(e):
            logger.error(
                "ws_sync_auth_failed", project_id=project_id, **failure.log_fields
            )
            await _refuse(websocket, failure.code, failure.error_code, failure.message)
            return
        logger.error("ws_sync_auth_failed", project_id=project_id, error=str(e))
        await _refuse(
            websocket,
            status.WS_1008_POLICY_VIOLATION,
            "authentication_failed",
            "Authentication failed",
        )
        return

    try:
        project_uuid = UUID(project_id)
    except ValueError:
        await _refuse(
            websocket,
            status.WS_1008_POLICY_VIOLATION,
            "invalid_project_id",
            "Invalid project ID format",
        )
        return

    connection: SyncConnection | None = None
    connected: dict[str, Any] | None = None
    try:
        try:
            # The session ends before the socket waits: an open editor must not
            # hold one of the few database connections.
            async with AsyncSessionLocal() as db:
                if await permission_service.can_user_access_project(
                    db, user.id, project_uuid, PermissionLevel.VIEW
                ):
                    # Join first. An event between here and the read is queued,
                    # and follows the CONNECTED frame.
                    connection = sync_broadcast.join(project_uuid, websocket)
                    connected = await _connected_frame(db, project_uuid)
        except Exception as e:
            logger.error("ws_sync_setup_failed", project_id=project_id, error=str(e))
            await _refuse(
                websocket,
                status.WS_1013_TRY_AGAIN_LATER,
                "service_unavailable",
                "Temporary server failure, please try again",
            )
            return

        if connection is None or connected is None:
            await _refuse(
                websocket,
                status.WS_1008_POLICY_VIOLATION,
                "project_unavailable",
                "Project not found or not accessible",
            )
            return

        logger.info("ws_sync_connected", user_id=str(user.id), project_id=project_id)
        try:
            await _serve(websocket, connection, connected)
        except TimeoutError:
            logger.warning("ws_sync_client_too_slow", project_id=project_id)
            await _drop_slow_client(websocket)
        logger.info("ws_sync_disconnected", user_id=str(user.id), project_id=project_id)
    finally:
        if connection is not None:
            sync_broadcast.leave(project_uuid, connection)


@router.post(
    "/projects/{project_id}/sync-lock",
    response_model=SyncLockResponse,
    status_code=status.HTTP_201_CREATED,
)
async def acquire_sync_lock(
    project_id: UUID,
    lock_request: SyncLockRequest,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
):
    """
    Acquire a sync lock for a backend operation.

    This should be called before any backend operation that modifies
    project data (e.g., import states). All connected clients will
    be notified to pause their local saves.

    The lock automatically expires after TTL seconds if not explicitly released.
    """
    # Check project exists and user has access
    project = await get_project(db, project_id)
    if not project:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Project not found",
        )

    has_access = await permission_service.can_user_access_project(
        db, current_user.id, project_id, PermissionLevel.EDIT
    )
    if not has_access:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied",
        )

    try:
        lock = await sync_lock_service.acquire_sync_lock(
            db,
            project_id=project_id,
            user_id=current_user.id,  # type: ignore[arg-type]
            operation=lock_request.operation,
            ttl_seconds=lock_request.ttl_seconds,
        )
    except SyncLockHeldError as e:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=e.detail
        ) from e

    return SyncLockResponse(
        lock_id=str(lock.id),
        operation=cast(str, lock.operation),
        user_id=str(lock.user_id),
        project_id=str(lock.project_id),
        acquired_at=cast(datetime, lock.acquired_at),
        expires_at=cast(datetime, lock.expires_at),
        new_version=None,
    )


@router.post(
    "/projects/{project_id}/sync-lock/{lock_id}/release",
    response_model=SyncLockResponse,
)
async def release_sync_lock(
    project_id: UUID,
    lock_id: UUID,
    release_request: SyncLockReleaseRequest,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
):
    """
    Release a sync lock after operation completes.

    All connected clients will be notified that the lock is released
    and should reload to get the new project state.
    """
    # Get the lock
    lock_query = select(SyncLock).where(SyncLock.id == lock_id)
    lock_result = await db.execute(lock_query)
    lock = lock_result.scalar_one_or_none()

    if not lock:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Lock not found",
        )

    if lock.project_id != project_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Lock does not belong to this project",
        )

    # Only the lock owner or a superuser can release
    if lock.user_id != current_user.id and not current_user.is_superuser:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the lock owner can release the lock",
        )

    new_version = await sync_lock_service.release_sync_lock(
        db,
        project_id=project_id,
        lock_id=lock_id,
        error_message=(
            None
            if release_request.success
            else release_request.error_message or "The operation failed"
        ),
    )

    return SyncLockResponse(
        lock_id=str(lock.id),
        operation=cast(str, lock.operation),
        user_id=str(lock.user_id),
        project_id=str(lock.project_id),
        acquired_at=cast(datetime, lock.acquired_at),
        expires_at=cast(datetime, lock.expires_at),
        new_version=new_version,
    )


@router.get(
    "/projects/{project_id}/sync-lock",
    response_model=ActiveLockInfo | None,
)
async def get_active_lock(
    project_id: UUID,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
):
    """Get the active sync lock for a project, if any."""
    # Check project access
    project = await get_project(db, project_id)
    if not project:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Project not found",
        )

    has_access = await permission_service.can_user_access_project(
        db, current_user.id, project_id, PermissionLevel.VIEW
    )
    if not has_access:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied",
        )

    lock = await sync_lock_service.get_active_sync_lock(db, project_id)

    if not lock:
        return None

    # Get user email for display
    from app.crud.user import get_user

    lock_user = await get_user(db, cast(UUID, lock.user_id))

    return ActiveLockInfo(
        lock_id=str(lock.id),
        operation=cast(str, lock.operation),
        user_id=str(lock.user_id),
        user_email=lock_user.email if lock_user else None,
        acquired_at=cast(datetime, lock.acquired_at),
        expires_at=cast(datetime, lock.expires_at),
    )
