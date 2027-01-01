"""twin targets — point the npm @qontinui/ui-bridge row at the repo that tags it

Phase 8 (PR 8b) of plan
``2026-12-09-propagation-lag-and-fleet-convergence-are-served-reads-with-coverage``.

``twin_08`` seeded the ``npm`` / ``@qontinui/ui-bridge`` row with
``github_repo = 'qontinui/qontinui'``. Coord reads the declared version from
that repo's ``ui-bridge-v*`` tags, and on 2027-01-01 ``git ls-remote --tags``
listed none there while ``qontinui/ui-bridge`` carried them (latest
``ui-bridge-v0.94.0``). So the declared side of the npm surface could never be
read: ``coord_query_release_state {surface: "npm"}`` served ``no
`ui-bridge-v*` git tag found in qontinui/qontinui``. That answer came from the
observation oplog, because the release observer was disabled at the time, so
this revision does not rely on it for the current value: the ``WHERE`` clause
matches only a row that still names ``qontinui/qontinui``.

* **Any tenant's row.** The package has one source repo whoever watches it, so
  the match is on the wrong value, not on a tenant.
* **Guarded and idempotent.** A row already corrected, or set to any other
  repo, is left alone. A re-run matches nothing.
* **Data only.** No DDL. It is an ``UPDATE``, so coord's migration classifier
  holds the PR for review.

``downgrade()`` restores ``qontinui/qontinui`` on a row that names
``qontinui/ui-bridge``. It cannot tell a row this revision changed from one
that already held that value.

Revision ID: twin_14_npm_ui_bridge_source_repo
Revises: servlag_01_coord_serving_lag_samples
Create Date: 2027-01-01

"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "twin_14_npm_ui_bridge_source_repo"
down_revision: str | None = "servlag_01_coord_serving_lag_samples"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Name the repo that carries the ui-bridge-v* tags."""
    op.execute(
        """
        UPDATE coord.twin_targets
           SET github_repo = 'qontinui/ui-bridge',
               updated_at = now()
         WHERE surface = 'npm'
           AND target = '@qontinui/ui-bridge'
           AND github_repo = 'qontinui/qontinui'
        """
    )


def downgrade() -> None:
    """Restore the repo twin_08 seeded."""
    op.execute(
        """
        UPDATE coord.twin_targets
           SET github_repo = 'qontinui/qontinui',
               updated_at = now()
         WHERE surface = 'npm'
           AND target = '@qontinui/ui-bridge'
           AND github_repo = 'qontinui/ui-bridge'
        """
    )
