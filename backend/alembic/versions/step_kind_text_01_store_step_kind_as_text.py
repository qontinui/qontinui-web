"""project.action_executions.action_type — the kind of a step as text

The column was the enum ``public.action_execution_type`` with 15 names. The
execution API knows 26, so a step of any other kind was stored as ``custom`` and
read back as that. The column is now ``varchar(50)`` and holds the name that was
reported. The API checks the names.

* ``hover``, ``assert_state`` and ``assert_element`` have no name in the API, so
  steps stored as these become ``custom``, as they could not be read.
* The type ``public.action_execution_type`` stays. Code from before this revision
  names it while a deploy rolls out, and the downgrade needs it. It goes when plan
  ``2026-12-05-gui-automation-moves-out-of-the-software-factory-into-its-own-tenant-and-repos``
  drops the tables.
* PostgreSQL rewrites the table and its indexes under an ACCESS EXCLUSIVE lock.

The downgrade stores every name that the old type does not know as ``custom``.

Hand-authored (never ``--autogenerate``).

Revision ID: step_kind_text_01
Revises: project_proposals_01
Create Date: 2026-12-31

"""

from collections.abc import Sequence

from alembic import op

revision: str = "step_kind_text_01"
down_revision: str | None = "project_proposals_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """
        ALTER TABLE project.action_executions
          ALTER COLUMN action_type TYPE varchar(50)
          USING CASE WHEN action_type::text
                          IN ('hover', 'assert_state', 'assert_element')
                     THEN 'custom' ELSE action_type::text END
        """
    )


def downgrade() -> None:
    op.execute(
        """
        ALTER TABLE project.action_executions
          ALTER COLUMN action_type TYPE public.action_execution_type
          USING (CASE WHEN action_type
                           = ANY (enum_range(NULL::public.action_execution_type)::text[])
                      THEN action_type ELSE 'custom' END)::public.action_execution_type
        """
    )
