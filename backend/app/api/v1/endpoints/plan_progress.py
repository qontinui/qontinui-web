"""How far plans got: two reads of coord, one with a word of the plan library.

``GET /plans/progress`` lists the plans that need a look, or the plans that
were asked for by name. ``GET /plans/{slug}/progress`` answers for one plan,
part by part. Coord works both out, and this module passes the answers on. To
each plan of the list it adds the status line of the plan's own document, which
only the plan library knows (:mod:`app.services.plan_document_status`). For one
plan ``GET /plans/{slug}`` has that line already.

**The order of the routes matters.** ``api.py`` mounts this router before
``operations.router``. That one has ``/plans/{slug}``, which takes "progress"
for the name of a plan. It would even ask coord for the same path, and drop
every parameter on the way.

**Coord decides which values are valid.** It refuses a bad one with a 400 whose
body names the parameter and what it accepts, and that body reaches the caller
with its fields. A parameter that is not declared here never gets that far, so
``StrictQueryRoute`` refuses it with a 422. Dropped in silence, it would give a
list that looks like the one that was asked for.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.coord_proxy import _proxy_coord_get, get_tenant_id
from app.api.deps import get_async_db, get_audit_actor_user_optional
from app.api.strict_query import StrictQueryRoute
from app.api.v1.endpoints.operations import PlanSlug
from app.core.refusal import (
    GlossaryTerm,
    NextActionKind,
    RefusalCode,
    refusal_error,
)
from app.models.user import User
from app.services.plan_document_status import resolve_document_statuses

router = APIRouter(route_class=StrictQueryRoute)

# Coord works out how far each plan is when it is asked. Its answer waits up to
# twelve seconds for that and then goes out with what is known (plan
# ``2027-01-02-coord-lists-every-stopped-plan-with-its-progress``). Finding out
# which plans belong on the list comes on top. At the usual five seconds such an
# answer would be a 504 here. 25 seconds is the budget of the other reads that
# coord computes on demand (``_COORD_SUBPROJECTS_TIMEOUT``). It is not measured:
# coord gets these two reads at the same time as this module. Connecting keeps
# the short limit, so an unreachable coord still fails fast.
#
# The wait holds no database connection, see ``_ask_coord``.
_COORD_PLAN_PROGRESS_TIMEOUT = httpx.Timeout(25.0, connect=5.0)


def _unreadable(what: str) -> HTTPException:
    """The 502 for an answer that broke off or cannot be read."""
    return refusal_error(
        502,
        RefusalCode.upstream_unavailable,
        NextActionKind.retry_later,
        f"{what}; how far the plans got is unknown",
        discriminator="plan_progress_unreadable_read",
        glossary_terms=[GlossaryTerm.coord],
    )


async def _ask_coord(
    path: str,
    *,
    db: AsyncSession,
    tenant_id: UUID,
    params: dict[str, Any] | None = None,
) -> Any:
    """Ask coord as the caller, and hold no database connection meanwhile."""
    # Looking up the caller began a transaction. End it here, or a slow coord
    # keeps its connection out of the pool for the whole wait.
    await db.commit()
    try:
        return await _proxy_coord_get(
            path,
            params=params,
            tenant_id=tenant_id,
            timeout=_COORD_PLAN_PROGRESS_TIMEOUT,
            structured_errors=True,
        )
    except httpx.RequestError as exc:
        # Coord cannot be reached and coord is too slow are answered in there.
        # This is a connection that broke off, as when coord restarts.
        raise _unreadable("the connection to coord broke off") from exc
    except ValueError as exc:
        raise _unreadable("coord answered with a body that is not JSON") from exc


@router.get("/plans/progress")
async def get_plans_progress(
    view: str | None = Query(
        default=None,
        description="Which plans: `stopped` (the default), "
        "`ends_without_restart` or `needs_operator`.",
    ),
    group: str | None = Query(
        default=None,
        description="Only the stopped plans of this group, for example "
        "`one_phase_left`.",
    ),
    slugs: str | None = Query(
        default=None,
        description="Exactly these plans: their names, separated by commas. "
        "It cannot be combined with another parameter.",
    ),
    limit: int | None = Query(
        default=None, description="The most plans to return at once."
    ),
    offset: int | None = Query(
        default=None, description="How many plans of the view to skip."
    ),
    tenant_id: UUID = Depends(get_tenant_id),
    db: AsyncSession = Depends(get_async_db),
    actor: User | None = Depends(get_audit_actor_user_optional),
) -> Any:
    """List plans with how far each one got.

    The plans are those of one view, or those named in `slugs`. Each entry of
    `plans` says how far the plan is, whether it waits for something and
    whether anything starts it again.

    Two fields come from the plan library:

    - `document_status`, in every entry: the status line of the plan's own
      document, for example `SHIPPED 2026-12-30`. It is null when the library
      has no document for the plan, and when the library could not be read.
      **Null never means that the plan is not finished.**
    - `document_status_read`, once, beside `plans`: whether the library could
      be read. When it is false, every `document_status` is null.

    A value that is not accepted is refused with a 400. Its body names the
    parameter and the accepted values.
    """
    given = {
        "view": view,
        "group": group,
        "slugs": slugs,
        "limit": limit,
        "offset": offset,
    }
    answer = await _ask_coord(
        "/coord/work-units/progress",
        db=db,
        tenant_id=tenant_id,
        params={name: value for name, value in given.items() if value is not None}
        or None,
    )
    if not isinstance(answer, dict) or not isinstance(answer.get("plans"), list):
        return answer
    plans = [plan for plan in answer["plans"] if isinstance(plan, dict)]
    statuses = await resolve_document_statuses(
        db, actor, slugs=[plan.get("slug") for plan in plans]
    )
    for plan in plans:
        plan["document_status"] = statuses.status_of(plan.get("slug"))
    answer["document_status_read"] = statuses.read
    return answer


@router.get("/plans/{slug}/progress")
async def get_plan_progress(
    slug: PlanSlug,
    tenant_id: UUID = Depends(get_tenant_id),
    db: AsyncSession = Depends(get_async_db),
) -> Any:
    """Say how far one plan got, and whether anything starts it again.

    The answer has one part per question: what happened last, what the operator
    has to decide, what starts the plan again, which plans it waits for, its
    pull requests, the sessions that worked on it, and who works on it now. Each
    part says for itself whether it could be read.

    A plan that does not exist is a 404.
    """
    return await _ask_coord(
        f"/coord/work-units/{slug}/progress", db=db, tenant_id=tenant_id
    )
