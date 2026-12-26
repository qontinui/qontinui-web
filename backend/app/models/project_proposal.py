"""A project proposal sent in from the public sign-up page.

One row per submission of ``POST /api/v1/project-proposals``. The visitor has
no account, so a row belongs to no user and no tenant. Mirrors alembic revision
``project_proposals_01``.

A row holds what the visitor typed, plus:

* ``reference``: what the visitor is shown and what the team's email quotes;
* ``received_at``: this backend's clock when the row was written, never
  changed afterwards (the superuser list pages by it);
* ``notified_at``: when the email to the team was handed to the mail
  transport. NULL means that email did not go out;
* ``submission_id``: the page's random id for one submission, so that a repeat
  after a lost answer is not stored twice. NULL when the sender gave none.

Nothing else about the visitor is kept: no IP address and no user agent.
"""

from datetime import datetime
from uuid import UUID

from sqlalchemy import DateTime, Index, String, Text, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class ProjectProposal(Base):
    """One visitor's project proposal (see the module docstring)."""

    __tablename__ = "project_proposals"
    __table_args__ = (
        # The superuser list: newest first, one page after another.
        Index("ix_project_proposals_received_at_reference", "received_at", "reference"),
        {"schema": "web"},
    )

    reference: Mapped[str] = mapped_column(String(9), primary_key=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    email: Mapped[str] = mapped_column(String(254), nullable=False)
    company: Mapped[str | None] = mapped_column(String(160), nullable=True)
    proposal: Mapped[str] = mapped_column(Text, nullable=False)
    received_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    notified_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    submission_id: Mapped[UUID | None] = mapped_column(Uuid, unique=True, nullable=True)

    def __repr__(self) -> str:
        """Return repr; what the visitor typed is left out."""
        return f"<ProjectProposal(reference={self.reference})>"
