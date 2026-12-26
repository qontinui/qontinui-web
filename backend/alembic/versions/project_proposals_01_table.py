"""web.project_proposals — proposals sent in from the public sign-up page

Creates one new, empty, web-owned table and one index::

    web.project_proposals (reference, name, email, company, proposal,
                           received_at, notified_at, submission_id)
        ix_project_proposals_received_at_reference  (received_at, reference)

A row is one submission of ``POST /api/v1/project-proposals``. The visitor has
no account, so the table references nothing, and creating it locks no other
table.

* ``reference`` is the key: the short code the visitor is shown
  (``QP-`` and six characters).
* ``notified_at`` is when the email to the team was handed to the mail
  transport; NULL means it did not go out.
* ``submission_id`` is the sender's own random id for one submission. It is
  unique, so a repeat after a lost answer is not stored twice; NULL when the
  sender gave none.
* No IP address and no user agent is stored.
* No CHECK constraint is put on what the visitor typed. The route's schema
  bounds it, and PostgreSQL's CHECK violation quotes the whole failing row in
  the error's text, which the application's error handlers log.

The index serves the superuser list, which reads newest first and pages by
``(received_at, reference)``.

Hand-authored (never ``--autogenerate``). Every statement is ``IF NOT EXISTS``
/ ``IF EXISTS``, so a partly applied run can be repeated. Downgrade drops the
table and with it every stored proposal.

Revision ID: project_proposals_01
Revises: push_devices_client_build_01
Create Date: 2026-12-25

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "project_proposals_01"
down_revision: str | None = "push_devices_client_build_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create ``web.project_proposals`` and its index."""
    op.create_table(
        "project_proposals",
        sa.Column("reference", sa.String(length=9), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("email", sa.String(length=254), nullable=False),
        sa.Column("company", sa.String(length=160), nullable=True),
        sa.Column("proposal", sa.Text(), nullable=False),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("notified_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("submission_id", sa.Uuid(), nullable=True),
        # The constraints' names are Postgres's defaults, as the model's
        # create_all produces them, so a test database and a migrated one agree.
        sa.PrimaryKeyConstraint("reference"),
        sa.UniqueConstraint("submission_id"),
        schema="web",
        if_not_exists=True,
    )
    op.create_index(
        "ix_project_proposals_received_at_reference",
        "project_proposals",
        ["received_at", "reference"],
        schema="web",
        if_not_exists=True,
    )


def downgrade() -> None:
    """Drop ``web.project_proposals`` and its index. The ``web`` schema stays."""
    op.drop_index(
        "ix_project_proposals_received_at_reference",
        table_name="project_proposals",
        schema="web",
        if_exists=True,
    )
    op.drop_table("project_proposals", schema="web", if_exists=True)
