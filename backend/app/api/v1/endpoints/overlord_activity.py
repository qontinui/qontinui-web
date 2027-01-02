"""What the overlord did: ``GET /api/v1/admin/coord/overlord/activity``.

Plan ``2027-01-01-overlord-activity-rules-and-training-in-web``, decision D9. Gate
and service credential are those of the read in ``overlord_labels``: any member of
the project. The Activity, Rules and Training pages all read this, so an answer is
kept for a minute, and all who ask while it is built share that one build.
"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

import httpx
from fastapi import APIRouter, Depends, Query

from app.api.coord_proxy import ACTIVE_TENANT_HEADER, _proxy_coord_get
from app.api.deps import get_current_active_user_async
from app.api.v1.endpoints.operations import require_coord_tenant_member_target
from app.api.v1.endpoints.overlord_labels import ledger_credential, read_ledger
from app.core.single_flight_cache import SingleFlightCache
from app.models.user import User
from app.schemas.overlord_activity import ActivityHours, OverlordActivity
from app.services.overlord_activity import build_activity, shown
from app.services.overlord_activity_reads import read_records
from app.services.overlord_ledger import AT_ONCE, COORD_TIMEOUT

router = APIRouter()

_answers: SingleFlightCache[tuple[UUID, ActivityHours], OverlordActivity] = (
    SingleFlightCache(ttl_seconds=60.0, max_entries=12)
)
#: ``fresh`` reads coord again, but not more often than this.
_FRESH_SECONDS = 10.0


class _Doors:
    """The ``CoordDoors`` of one request."""

    def __init__(
        self, client: httpx.AsyncClient, tenant_id: UUID, credential: dict[str, str]
    ) -> None:
        self.tenant_id = tenant_id
        self._client = client
        self._credential = credential
        self._free = asyncio.Semaphore(AT_ONCE)

    async def overlord(self, path: str, params: dict[str, Any]) -> Any:
        async with self._free:
            return await read_ledger(self._client, self._credential, path, params)

    async def operator(self, path: str, params: dict[str, Any] | None = None) -> Any:
        async with self._free:
            return await _proxy_coord_get(
                path,
                params=params,
                tenant_id=self.tenant_id,
                headers={ACTIVE_TENANT_HEADER: str(self.tenant_id)},
                client=self._client,
            )


async def _build(
    user: User, tenant_id: UUID, hours: ActivityHours
) -> tuple[OverlordActivity, bool]:
    """The answer, and whether it may be kept: only when nothing is missing in it."""
    credential = await ledger_credential(
        user, tenant_id, unavailable="what the overlord did is unavailable"
    )
    async with httpx.AsyncClient(timeout=COORD_TIMEOUT) as client:
        doors = _Doors(client, tenant_id, credential)
        records = await read_records(doors, hours, datetime.now(UTC))
    # Up to a second of work for thirty days: not on the event loop.
    activity = await asyncio.to_thread(build_activity, records)
    return activity, activity.complete


@router.get("/activity")
async def get_overlord_activity(
    hours: ActivityHours = Query(
        default=ActivityHours.DAY, description="How far the answer reaches back."
    ),
    lines: bool = Query(
        default=True, description="False: the answer without its lines."
    ),
    follow_ups: bool = Query(
        default=False, description="True: the lines of the follow-ups too."
    ),
    fresh: bool = Query(
        default=False,
        description="True: read coord again, unless the kept answer is younger than "
        "ten seconds.",
    ),
    tenant_id: UUID = Depends(require_coord_tenant_member_target),
    current_user: User = Depends(get_current_active_user_async),
) -> OverlordActivity:
    """What the overlord did in a window: a line for each session and each follow-up."""
    activity, _ = await _answers.get_or_load(
        (tenant_id, hours),
        lambda: _build(current_user, tenant_id, hours),
        max_age=_FRESH_SECONDS if fresh else None,
    )
    return shown(activity, lines=lines, follow_ups=follow_ups)
