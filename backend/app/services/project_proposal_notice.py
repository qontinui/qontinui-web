"""Emails the team about a project proposal, after the visitor was answered.

``POST /api/v1/project-proposals`` commits the row, answers, and only then runs
:func:`notify_team_of_proposal`. Nothing that happens here can reach the
visitor. ``notified_at`` stays NULL on a proposal whose email did not go out:
the send failed, the hourly bound was reached, or the process ended first.
:func:`notify_team_of_waiting_proposals`, which the scheduler runs every hour,
sends those together in one email, so none is stored without the team hearing
of it.

A superuser can delete a proposal at any moment. One that is gone before its
email starts is not mailed. One that is deleted during the send may still
reach the team, once, and there is no row left to mark.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import structlog
from limits import parse

from app.crud import project_proposal as crud
from app.db.session import AsyncSessionLocal
from app.middleware.rate_limit import user_limiter
from app.models.project_proposal import ProjectProposal
from app.services.email import (
    EmailTemplateService,
    EmailTransportService,
    ProjectProposalNoticeComposer,
)

logger = structlog.get_logger(__name__)

#: How many of these emails go out in an hour, over all visitors together. The
#: route's own limit is per address, so a flood from many addresses passes it:
#: this bound makes such a flood fill the table and not the team's mailbox. It
#: holds whatever ``RATE_LIMIT_ENABLED`` says, since it refuses no request.
PROJECT_PROPOSAL_EMAIL_LIMIT = "20 per hour"

#: One bucket for everyone (``global:``, as the limiter's other constant key).
_EMAIL_LIMIT_KEY = "global:project-proposal-email"

#: How many proposals the hourly email holds. It also says how many wait in all.
WAITING_PER_EMAIL = 20

#: A younger proposal may still be on its way in an email of its own.
WAITING_AFTER = timedelta(minutes=10)


def _composer() -> ProjectProposalNoticeComposer:
    """The composer, built per email.

    Not cached: at most :data:`PROJECT_PROPOSAL_EMAIL_LIMIT` are built, and a
    cached transport whose SES client failed to build would stay broken until
    the next restart.
    """
    return ProjectProposalNoticeComposer(
        template_service=EmailTemplateService(),
        transport_service=EmailTransportService(),
    )


async def notify_team_of_proposal(reference: str) -> None:
    """Email one stored proposal to the team and note when that worked.

    Raises nothing: the visitor has their answer already. The log lines carry
    the reference and the kind of error, never an error's text, because that
    can quote what the visitor typed.
    """
    try:
        # Spent before the send, so emails that fail count too.
        if not user_limiter.limiter.hit(
            parse(PROJECT_PROPOSAL_EMAIL_LIMIT), _EMAIL_LIMIT_KEY
        ):
            logger.warning("project_proposal_email_over_bound", reference=reference)
            return
        async with AsyncSessionLocal() as db:
            proposal = await db.get(ProjectProposal, reference)
            # Ends the read, so that no pooled connection waits for the mail
            # server.
            await db.commit()
            if proposal is None:
                logger.info("project_proposal_gone_before_email", reference=reference)
                return
            if not await _composer().send(proposal):
                logger.error("project_proposal_email_not_sent", reference=reference)
                return
            await crud.mark_mailed(db, [reference], datetime.now(UTC))
            await db.commit()
    except Exception as exc:
        logger.error(
            "project_proposal_notice_failed",
            reference=reference,
            error_type=type(exc).__name__,
        )
        return
    logger.info("project_proposal_email_sent", reference=reference)


async def notify_team_of_waiting_proposals() -> dict[str, int]:
    """Email the team, in one message, the proposals it was not mailed yet.

    The scheduler's hourly job: at most one email per run, whatever a flood
    left behind. A failed send marks nothing, so the next run tries again.
    """
    async with AsyncSessionLocal() as db:
        proposals, waiting = await crud.unmailed_proposals(
            db,
            received_before=datetime.now(UTC) - WAITING_AFTER,
            limit=WAITING_PER_EMAIL,
        )
        # As above: no pooled connection waits for the mail server.
        await db.commit()
        if not proposals:
            return {"waiting": 0, "mailed": 0}
        if not await _composer().send_waiting(proposals, waiting):
            logger.error("project_proposal_waiting_email_not_sent", waiting=waiting)
            # Raised so that the scheduler records this run as failed.
            raise RuntimeError(f"{waiting} project proposals are still not mailed")
        await crud.mark_mailed(
            db, [proposal.reference for proposal in proposals], datetime.now(UTC)
        )
        await db.commit()
    logger.info(
        "project_proposal_waiting_email_sent", waiting=waiting, mailed=len(proposals)
    )
    return {"waiting": waiting, "mailed": len(proposals)}
