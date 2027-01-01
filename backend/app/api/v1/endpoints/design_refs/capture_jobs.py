"""The capture queue's routes. Every rule and every write is in
``services.design_refs.capture_jobs``; a route here commits and answers.
"""

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query, status
from sqlalchemy import select

from app.api.strict_query import StrictQueryRoute
from app.api.v1.endpoints.design_refs._deps import Db, Principal, _owned
from app.models.design_refs import CaptureJob
from app.schemas.design_refs import (
    CaptureJobBatchCreate,
    CaptureJobBatchOut,
    CaptureJobClaim,
    CaptureJobClaimOut,
    CaptureJobComplete,
    CaptureJobCreate,
    CaptureJobOut,
    CaptureJobRetry,
    CaptureJobUpdate,
)
from app.services.design_refs.access import _not_found
from app.services.design_refs.capture_jobs import (
    claim_job,
    complete_job,
    create_job,
    create_jobs,
    patch_job,
    retry_job,
)

router = APIRouter(route_class=StrictQueryRoute)


@router.post(
    "/capture-jobs", response_model=CaptureJobOut, status_code=status.HTTP_201_CREATED
)
async def create_capture_job(
    body: CaptureJobCreate, principal: Principal, db: Db
) -> CaptureJobOut:
    """Queue a capture. A discovery proposal waits as ``proposed`` for the
    operator; anything else is ``queued``. The tier is NOT a field: the
    worker's pre-check derives it and writes it back."""
    job = await create_job(db, principal, body)
    await db.commit()
    await db.refresh(job)
    return CaptureJobOut.model_validate(job)


@router.post(
    "/capture-jobs/batch",
    response_model=CaptureJobBatchOut,
    status_code=status.HTTP_201_CREATED,
    summary="One capture job per URL of a pasted list",
)
async def create_capture_jobs_batch(
    body: CaptureJobBatchCreate, principal: Principal, db: Db
) -> CaptureJobBatchOut:
    """A do-not-capture URL is reported in ``refused`` and does not stop the
    rest; every other URL gets its own job. Entries are stripped, as the
    single-URL door strips its ``url``. An EMPTY entry (``""``) fails the
    schema, so the whole list is a 422; only whitespace-only entries are
    skipped, as are repeats, and a list with nothing left is a 422
    ``no_urls``."""
    created, refused = await create_jobs(db, principal, body)
    await db.commit()
    for job in created:
        await db.refresh(job)
    return CaptureJobBatchOut(
        created=[CaptureJobOut.model_validate(job) for job in created],
        refused=refused,
    )


@router.get("/capture-jobs", response_model=list[CaptureJobOut])
async def list_capture_jobs(
    principal: Principal,
    db: Db,
    state: Literal[
        "proposed", "rejected", "queued", "running", "done", "failed", "cancelled"
    ]
    | None = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[CaptureJobOut]:
    stmt = select(CaptureJob).where(CaptureJob.tenant_id == principal.tenant_id)
    if state is not None:
        stmt = stmt.where(CaptureJob.state == state)
    stmt = stmt.order_by(CaptureJob.created_at.desc()).limit(limit).offset(offset)
    return [
        CaptureJobOut.model_validate(row) for row in (await db.execute(stmt)).scalars()
    ]


@router.get("/capture-jobs/{job_id}", response_model=CaptureJobOut)
async def get_capture_job(job_id: UUID, principal: Principal, db: Db) -> CaptureJobOut:
    job = await _owned(db, CaptureJob, principal.tenant_id, job_id)
    if job is None:
        raise _not_found("capture_job")
    return CaptureJobOut.model_validate(job)


@router.post("/capture-jobs/claim", response_model=CaptureJobClaimOut | None)
async def claim_capture_job(
    body: CaptureJobClaim, principal: Principal, db: Db
) -> CaptureJobClaimOut | None:
    """Lease the oldest queued job — or a running one whose lease lapsed (a
    dead worker's job is re-queued this way). ``null`` when none waits. A job
    whose URL is invalid, or has joined the do-not-capture list since it was
    queued, is cancelled here instead of being handed out."""
    job = await claim_job(db, principal, body)
    await db.commit()
    if job is None:
        return None
    await db.refresh(job)
    return CaptureJobClaimOut.model_validate(job)


@router.patch("/capture-jobs/{job_id}", response_model=CaptureJobOut)
async def update_capture_job(
    job_id: UUID, body: CaptureJobUpdate, principal: Principal, db: Db
) -> CaptureJobOut:
    job = await patch_job(db, principal, job_id, body)
    await db.commit()
    await db.refresh(job)
    return CaptureJobOut.model_validate(job)


@router.post("/capture-jobs/{job_id}/retry", response_model=CaptureJobOut)
async def retry_capture_job(
    job_id: UUID, body: CaptureJobRetry, principal: Principal, db: Db
) -> CaptureJobOut:
    """Re-queue a failed job (operator only), optionally as ``attached``. The
    derived tier is cleared so the worker's pre-check derives it afresh."""
    job = await retry_job(db, principal, job_id, body)
    await db.commit()
    await db.refresh(job)
    return CaptureJobOut.model_validate(job)


@router.post("/capture-jobs/{job_id}/complete", response_model=CaptureJobOut)
async def complete_capture_job(
    job_id: UUID, body: CaptureJobComplete, principal: Principal, db: Db
) -> CaptureJobOut:
    """The one door that FINISHES a running job: ``done``, or ``failed`` with
    the reason the Jobs view shows. A non-operator completes only a job its own
    claim holds (its ``_claimant_key`` equals the job's ``claimed_by_actor``
    and it sends the job's ``claim_token``; otherwise 403
    ``not_the_claimant``); an operator may
    complete any running job, and that completion is written to the correction
    log. The deliberate exception is an operator's PATCH ``running ->
    cancelled``, which stops a running job without finishing it.

    A job already ``running`` when ``design_refs_jobs_01`` or
    ``design_refs_jobs_02`` deployed has no ``claimed_by_actor`` or no
    ``claim_token``, so no worker can complete it here: it finishes when its
    lease lapses and a worker re-claims it (which records both), or an
    operator completes it."""
    job = await complete_job(db, principal, job_id, body)
    await db.commit()
    await db.refresh(job)
    return CaptureJobOut.model_validate(job)
