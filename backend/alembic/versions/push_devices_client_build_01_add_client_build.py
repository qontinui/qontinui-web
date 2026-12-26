"""auth.push_devices: record the app build that registered each token.

Phase 1 of plan
``2026-12-23-the-expo-push-token-rides-the-unregister-url``. Additive.

``client_build INTEGER NULL`` is the Android ``versionCode`` a registration
sends. NULL means the build sent none, which is every build that still
unregisters with the token in the URL. That route is deleted once no active row
is NULL, so nothing is backfilled: a guessed build would read as a phone that
has already moved.

Revision ID: push_devices_client_build_01
Revises: plan_library_tenant_axis_01
Create Date: 2026-12-26
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "push_devices_client_build_01"
down_revision: str | Sequence[str] | None = "plan_library_tenant_axis_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # A nullable column with no default rewrites nothing, but it still needs an
    # exclusive lock: give up rather than queue every registration behind it.
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column(
        "push_devices",
        sa.Column("client_build", sa.Integer(), nullable=True),
        schema="auth",
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_column("push_devices", "client_build", schema="auth")
