"""What the plan library says about a plan: the status line of its document.

Coord keeps its own status of a plan and does not know the plan's text. The
plan library holds the text, and with it the status its author wrote, such as
``SHIPPED 2026-12-30``. This module looks that word up for the plans of one
answer, so a page can show it beside coord's.

Two answers look alike and must stay apart:

* the library was read and has no document for the plan;
* the library could not be read.

Both give ``document_status: null``. ``document_status_read`` tells which one
it is. Null therefore never means that a plan is not finished.

An organization without a single plan document counts as "not read". Its runner
may write under another account, and then a missing document says nothing about
a plan.

The library belongs to an organization, and a request that names no user has
none. Such a request counts as "not read". Reading the shared documents for it
would pass somebody else's for the caller's own. :mod:`app.services.plan_body_signal`
explains the same rule at length and answers the neighbouring question, whether
a plan has a document at all.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import structlog
from sqlalchemy.ext.asyncio import AsyncSession

from app.crud import work_artifact as crud
from app.models.user import User
from app.services.permissions import resolve_personal_organization
from app.services.plan_body_signal import PLAN_ARTIFACT_KIND

logger = structlog.get_logger(__name__)


@dataclass(frozen=True)
class DocumentStatuses:
    """The library's word for the plans of one answer, and whether it was read."""

    #: Plan name to the status of its document. A plan without a document is
    #: absent. Empty when the library was not read, which says nothing about
    #: any plan.
    by_slug: Mapping[str, str]
    #: False when the library could not be read.
    read: bool

    def status_of(self, slug: object) -> str | None:
        """The word for one plan. ``None`` for no document and for not read."""
        return self.by_slug.get(slug) if isinstance(slug, str) else None

    def fields_for(self, slug: object) -> dict[str, Any]:
        """The two fields that an answer about one plan carries."""
        return {
            "document_status": self.status_of(slug),
            "document_status_read": self.read,
        }


_NOT_READ = DocumentStatuses(by_slug={}, read=False)


async def resolve_document_statuses(
    db: AsyncSession,
    user: User | None,
    *,
    slugs: Sequence[object],
) -> DocumentStatuses:
    """Look up the documents of ``slugs`` in the caller's plan library.

    Never raises. Whatever keeps the library from being read, a missing user,
    a failed organization lookup or a failed query, comes back as "not read",
    because the answer it is added to is worth having without it.

    ``slugs`` may hold anything that coord sent. Only names are looked up.
    """
    names = sorted({slug for slug in slugs if isinstance(slug, str) and slug})
    if not names:
        return DocumentStatuses(by_slug={}, read=True)
    if user is None:
        logger.info("plan_document_status.no_user", slug_count=len(names))
        return _NOT_READ
    user_id: UUID | None = None
    try:
        # Read once and in here: a user object that expired with its session
        # raises when it is read.
        user_id = user.id
        org = await resolve_personal_organization(db, user_id)
        # No organization is a scope of its own, the shared documents. A failed
        # lookup must not look like it, so this resolver raises instead.
        org_id: UUID | None = org.id if org is not None else None  # type: ignore[assignment]
        by_slug = await crud.latest_status_by_work_unit_slug(
            db, org_id=org_id, slugs=names, kind=PLAN_ARTIFACT_KIND
        )
        empty = not by_slug and not await crud.count_artifacts(
            db, org_id=org_id, kind=PLAN_ARTIFACT_KIND
        )
    except Exception as exc:  # noqa: BLE001 - "not read" is the answer, not a 500
        logger.warning(
            "plan_document_status.library_unavailable",
            user_id=str(user_id),
            slug_count=len(names),
            error=str(exc),
        )
        return _NOT_READ
    if empty:
        logger.info("plan_document_status.no_documents", slug_count=len(names))
        return _NOT_READ
    return DocumentStatuses(by_slug=by_slug, read=True)
