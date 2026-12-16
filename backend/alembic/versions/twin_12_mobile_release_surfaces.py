"""twin targets — admit the play and eas_update surfaces, seed qontinui-mobile's rows

Revision ID: twin_12_mobile_release_surfaces
Revises: design_policies_02_drop
Create Date: 2026-12-16

Phase 2 of plan ``2026-12-07-coord-release-state-reads-play-and-eas-update``.
coord observes no mobile surface: ``coord.twin_targets`` admits only
``vercel``, ``ecs`` and ``npm``. Phase 3 (qontinui-coord) teaches the release
observer to read a ``play`` row (the Android app on Google Play) and an
``eas_update`` row (the Expo over-the-air update channel). This revision widens
the ``CHECK`` so those rows can exist, and seeds the two rows for
qontinui-mobile.

DDL and DML stay in one revision. Both halves are reject-class for coord's
migration classifier (``DROP CONSTRAINT`` and ``INSERT``), and the escalate
evidence door clears one migration file per head.

What it does
============

* **Widens the ``CHECK``** to ``vercel``, ``ecs``, ``npm``, ``play``,
  ``eas_update``. Every existing row is ``vercel``, ``ecs`` or ``npm``, so the
  re-added constraint validates.
* **Seeds two rows** for ``qontinui/qontinui-mobile`` on branch ``master``:

  - ``play`` / ``io.qontinui.mobile``, with ``production_environment`` =
    ``internal``. On a ``play`` row that column names the Play track whose
    state counts as deployed. The operator uploads to internal testing
    (``/build-mobile-aab``). coord defaults a NULL value to ``production``
    (plan Phase 3).
  - ``eas_update`` / ``5574e7d7-b8b3-402d-b4a3-98502d47d9c2``, the EAS
    project id, with no track.

* **The tenant comes from ``coord.tenant_repos``.** The rows describe one
  repo's release surfaces, so they belong to the tenant that owns the repo:
  its single ``owner`` row, matched case-insensitively. Plan Problem §7
  records the one bound tenant coord named. After the land, the plan's R1
  step 1 confirms that the seed matched a single ``owner`` row; it does not
  check which tenant that row names.
* **Exactly one owner, or nothing.** Two ``owner`` rows for the repo are
  ambiguous, so the seed writes nothing. An ``observer`` row is not an owner.
* **A zero match is silent.** A fresh database has no ``tenant_repos`` row
  for qontinui-mobile, so it gets no seed, and the chain never writes
  qontinui-shaped data into another deployment. Nothing here reports a zero
  match; the plan's post-land R1 read does.
* **Idempotent.** ``ON CONFLICT DO NOTHING`` leaves an existing row, hand
  edits included, as it is, and re-adding the ``CHECK`` changes nothing.
* **``lock_timeout`` is set first and reset last**, as the plan specifies.
  ``env.py``'s ``on_version_apply`` hook also runs ``RESET lock_timeout``
  after every applied revision, so the setting cannot reach a later
  revision either way.

Downgrade
=========

Deletes every ``play`` and ``eas_update`` row of every tenant, then restores
the three-value ``CHECK`` this revision replaced. The delete loses any hand
edit made to those rows since the upgrade; a re-upgrade seeds the two
qontinui-mobile rows afresh, but not the edits.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "twin_12_mobile_release_surfaces"
# One line, unannotated — see plan_library_06_scan_root_slug_census for why a
# wrapped down_revision blocked coord deploys.
down_revision = "design_policies_02_drop"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Admit play and eas_update, and seed qontinui-mobile's two rows."""
    op.execute(
        """
        SET LOCAL lock_timeout = '5s';
        ALTER TABLE coord.twin_targets
            DROP CONSTRAINT twin_targets_surface_check,
            ADD CONSTRAINT twin_targets_surface_check
                CHECK (surface IN ('vercel', 'ecs', 'npm', 'play', 'eas_update'));
        INSERT INTO coord.twin_targets
               (tenant_id, surface, target, github_repo, branch, production_environment)
        SELECT o.tenant_id, v.surface, v.target, 'qontinui/qontinui-mobile', 'master', v.track
          FROM (SELECT tenant_id FROM coord.tenant_repos
                 WHERE lower(repo) = 'qontinui/qontinui-mobile' AND role = 'owner') AS o
         CROSS JOIN (VALUES ('play', 'io.qontinui.mobile', 'internal'),
                            ('eas_update', '5574e7d7-b8b3-402d-b4a3-98502d47d9c2', NULL))
               AS v(surface, target, track)
         WHERE (SELECT count(*) FROM coord.tenant_repos
                 WHERE lower(repo) = 'qontinui/qontinui-mobile' AND role = 'owner') = 1
        ON CONFLICT (tenant_id, surface, target) DO NOTHING;
        SET LOCAL lock_timeout = DEFAULT;
        """
    )


def downgrade() -> None:
    """Delete every play and eas_update row, then restore the prior CHECK."""
    op.execute(
        """
        SET LOCAL lock_timeout = '5s';
        DELETE FROM coord.twin_targets WHERE surface IN ('play', 'eas_update');
        ALTER TABLE coord.twin_targets
            DROP CONSTRAINT twin_targets_surface_check,
            ADD CONSTRAINT twin_targets_surface_check
                CHECK (surface IN ('vercel', 'ecs', 'npm'));
        SET LOCAL lock_timeout = DEFAULT;
        """
    )
