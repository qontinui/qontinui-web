"""Project proposals from the public sign-up page.

Mounted at ``/api/v1/project-proposals``.

* ``POST``: a visitor, without an account, sends in the software they want. The
  proposal is stored and the visitor gets a reference to quote. The team is
  emailed afterwards (``app/services/project_proposal_notice.py``), and once an
  hour about every proposal whose own email did not go out.
* ``GET``: the stored proposals, newest first, for superusers.
* ``DELETE /{reference}``: a superuser deletes one proposal, because the person
  who sent it asked for that.

This creates no account. Self-service registration is switched off, and a
platform admin creates accounts (see "Why creating an account is
superuser-only" in ``operations/__init__.py``).

**Nothing is ever sent to the address the visitor typed.** Nobody has shown it
to be theirs, so a "thank you" email would let anyone use the product to mail
strangers.

Every answer on these paths carries ``Cache-Control: no-store``, refusals
included: ``SecurityHeadersMiddleware`` sets it, because a 413 or a 422 is
answered before any handler here runs. Only an unhandled 500 goes without (see
``NO_STORE_PATHS`` there). ``app.main`` caps the request body.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated

import structlog
from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    Path,
    Query,
    Request,
    status,
)
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_async_db, get_current_superuser_async
from app.api.strict_query import StrictQueryRoute
from app.core.audit import audit_logger
from app.core.config import settings
from app.core.refusal import NextActionKind, RefusalCode, refusal_error
from app.crud import project_proposal as crud
from app.middleware.rate_limit import get_peer_ip_identifier, user_limiter
from app.models.project_proposal import ProjectProposal
from app.models.user import User
from app.schemas.project_proposal import (
    ProjectProposalCreate,
    ProjectProposalPage,
    ProjectProposalReceipt,
    ProjectProposalRow,
)
from app.services.project_proposal_notice import notify_team_of_proposal

logger = structlog.get_logger(__name__)

router = APIRouter(route_class=StrictQueryRoute)

#: How many proposals one address may send. A person sends one, and perhaps a
#: corrected one; the rest is room for an office behind a single address.
PROJECT_PROPOSAL_RATE_LIMIT = "5 per hour"


def _rate_limit_disabled() -> bool:
    return not settings.RATE_LIMIT_ENABLED


@router.post(
    "",
    response_model=ProjectProposalReceipt,
    status_code=status.HTTP_201_CREATED,
    responses={
        413: {"description": "The body is over 128 KiB (project_proposal_too_large)."},
        429: {"description": "Too many proposals from this address; see Retry-After."},
    },
)
@user_limiter.shared_limit(
    PROJECT_PROPOSAL_RATE_LIMIT,
    scope="project-proposal-submit",
    key_func=get_peer_ip_identifier,
    exempt_when=_rate_limit_disabled,
)
async def submit_project_proposal(
    request: Request,
    submitted: ProjectProposalCreate,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_async_db),
) -> ProjectProposalReceipt:
    """
    Take one project proposal from a visitor, without authentication.

    The row is committed before anything else happens, and the answer does not
    wait for the email to the team or depend on it.

    ``website`` is a honeypot. A submission that fills it gets the same answer,
    with a reference that names nothing, so that the program behind it learns
    nothing; it is neither stored nor mailed.

    A repeat with a ``submission_id`` that is stored already, sent because the
    first answer got lost, gets that first answer again.
    """
    # RequestIDMiddleware puts the caller's address on every log line. The
    # lines written from here on, the background task's included, go without,
    # so none of them holds personal data. That does not hide who sent what:
    # the app's request log names the caller of every request, and the
    # request_id joins its lines to these.
    structlog.contextvars.unbind_contextvars("client_host")

    if submitted.website.strip():
        logger.info("project_proposal_honeypot_filled")
        return ProjectProposalReceipt(
            reference=crud.new_reference(), received_at=datetime.now(UTC)
        )

    proposal, is_new = await crud.create_proposal(db, submitted)
    receipt = ProjectProposalReceipt.model_validate(proposal)
    await db.commit()
    if not is_new:
        logger.info("project_proposal_repeated", reference=receipt.reference)
        return receipt
    logger.info("project_proposal_received", reference=receipt.reference)
    background_tasks.add_task(notify_team_of_proposal, receipt.reference)
    return receipt


@router.get("", response_model=ProjectProposalPage)
async def list_project_proposals(
    db: AsyncSession = Depends(get_async_db),
    _superuser: User = Depends(get_current_superuser_async),
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    before: Annotated[
        str | None,
        Query(
            pattern=crud.REFERENCE_PATTERN,
            description=(
                "Return proposals older than the one with this reference. Use "
                "the previous response's `next_before` to paginate."
            ),
        ),
    ] = None,
) -> ProjectProposalPage:
    """
    The stored proposals, newest first (superusers only).

    A row whose ``notified_at`` is null was not mailed to the team yet: the
    send failed, or the hourly bound on these emails was reached. The next
    hourly email about waiting proposals takes it up.
    """
    older_than: ProjectProposal | None = None
    if before is not None:
        older_than = await db.get(ProjectProposal, before)
        if older_than is None:
            raise refusal_error(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                RefusalCode.invalid_request,
                NextActionKind.fix_request,
                "before names no stored proposal. Leave it out to start again "
                "from the newest.",
                discriminator="unknown_before",
            )
    # One more than asked for, so "is there an older page" is read, not guessed.
    rows = await crud.list_proposals(db, limit=limit + 1, before=older_than)
    page = rows[:limit]
    return ProjectProposalPage(
        items=[ProjectProposalRow.model_validate(row) for row in page],
        next_before=page[-1].reference if len(rows) > limit else None,
    )


@router.delete(
    "/{reference}",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={
        404: {"description": "No stored proposal has this reference."},
    },
)
async def delete_project_proposal(
    request: Request,
    reference: Annotated[str, Path(pattern=crud.REFERENCE_PATTERN)],
    db: AsyncSession = Depends(get_async_db),
    superuser: User = Depends(get_current_superuser_async),
) -> None:
    """
    Delete one proposal for good (superusers only).

    The privacy page promises to delete a proposal when its sender asks.

    **Without the reference**, find it in the list: each row has the name, the
    address and when it came in. The notice email holds the reference as well.

    **To correct a proposal**, send the corrected one through the sign-up page
    and delete the old one. There is no editing in place: the record is what
    the sender wrote, in their own words.

    **The notice email is not deleted.** The team's mailbox still holds a copy,
    to be deleted there. Search for the reference: an email about one proposal
    has it in the subject, an hourly one only in the body.
    """
    if not await crud.delete_proposal(db, reference):
        raise refusal_error(
            status.HTTP_404_NOT_FOUND,
            RefusalCode.not_found,
            NextActionKind.fix_request,
            "No stored proposal has this reference, so nothing was deleted.",
            discriminator="unknown_reference",
        )
    # In the deletion's own transaction, so that neither is stored without the
    # other. Nothing that the visitor typed is copied.
    await audit_logger.log_audit_event(
        db=db,
        user_id=superuser.id,
        action="delete_project_proposal",
        resource_type="project_proposal",
        resource_id=reference,
        request=request,
    )
    await db.commit()
    # As in the POST: this line names no caller. The audit row says who it was.
    structlog.contextvars.unbind_contextvars("client_host")
    logger.info("project_proposal_deleted", reference=reference)
