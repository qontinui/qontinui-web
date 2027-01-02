"""project.vga_state_machines — machines that name v5 follow the grounding alias

Revision ID: vga_grounding_alias_01
Revises: coord_hooks_04_drop_attempt_audits
Create Date: 2027-01-02

Phase 2 of plan
``2027-01-01-grounding-clients-ask-for-the-model-that-shipped`` (design
decision 3).

``qontinui-grounding`` is the llama-swap alias for the grounding model that
shipped last. A saved state machine is asked by the name it stores, so a
machine that stores ``qontinui-grounding-v5`` would never see a later ship.
The builder form offered only v5, so v5 in a row was not a choice against an
alternative.

Upgrade
=======

1. The column default becomes ``qontinui-grounding``. This runs first: its
   ACCESS EXCLUSIVE lock holds until commit, so no row can arrive with the old
   name between the two statements.
2. Rows that store ``qontinui-grounding-v5`` store the alias. Every other name
   stays as it is.
3. ``content_hash`` becomes NULL on those rows only. It is the SHA-256 of the
   canonical export, which contains the model name, so the stored digest no
   longer matches. NULL is its "not computed" value: the column is nullable,
   and the state PATCH route computes a new digest on every save.

``updated_at`` is left alone, because no user edited the machine.

This runs once. A machine that an older frontend creates afterwards still stores
v5 and stays pinned to it.

Downgrade
=========

Restores the column default only. After the upgrade, a migrated row and a row
whose user chose the alias look the same, so turning rows back to v5 would
also change the second kind.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "vga_grounding_alias_01"
down_revision: str | Sequence[str] | None = "coord_hooks_04_drop_attempt_audits"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        ALTER TABLE project.vga_state_machines
            ALTER COLUMN grounding_model SET DEFAULT 'qontinui-grounding'
        """
    )
    op.execute(
        """
        UPDATE project.vga_state_machines
           SET grounding_model = 'qontinui-grounding',
               content_hash = NULL
         WHERE grounding_model = 'qontinui-grounding-v5'
        """
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        ALTER TABLE project.vga_state_machines
            ALTER COLUMN grounding_model SET DEFAULT 'qontinui-grounding-v5'
        """
    )
