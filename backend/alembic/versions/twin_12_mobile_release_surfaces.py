"""twin targets — admit the play and eas_update surfaces, seed qontinui-mobile's rows

Revision ID: twin_12_mobile_release_surfaces
Revises: fpl_03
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

* **The tenant is the repo's owner, read under coord's governing-tenant
  rule.** The rows describe one repo's release surfaces, so they belong to
  its owner. The seed reads ``coord.tenant_repos`` ``owner`` rows under the
  rule coord's owner resolver ``owner_tenant_sql`` applies
  (``governing_tenant_of_repo_sql`` in coord's ``data/tenant_repos.rs``): an
  ``owner`` row counts only when the repo's governing tenant is that row's
  tenant, or nobody governs the repo. The governing tenant is the repo's
  ``coord.repo_tenant_bindings`` tenant, else the tenant whose
  ``coord.tenant_github_accounts`` login is the repo's org, compared
  case-insensitively. So an owner row that the rule rejects as foreign is
  never seeded. Plan Problem §7 records the one bound tenant coord named.
  After the land, the plan's R1 step 1 confirms that the seed wrote its
  rows; it does not check which tenant they name.
* **Two departures from ``owner_tenant_sql``, both in the plan's SQL.** The
  repo is matched case-insensitively, as coord's tenants-for-repo and bind
  doors compare it; ``owner_tenant_sql`` compares it exactly, so for an
  ``owner`` row spelled in another case the seed names a tenant that
  statement, given ``qontinui/qontinui-mobile``, does not find. And where two
  tenants own the repo and nobody governs it, ``owner_tenant_sql`` picks the
  oldest owner row, while the seed writes nothing.
* **Exactly one owner tenant, or nothing.** Two owner tenants are ambiguous,
  so the seed writes nothing rather than guess. Two rows of one tenant (a
  case-variant duplicate) are one owner. An ``observer`` row is not an owner.
* **A zero match is silent.** A fresh database has no ``tenant_repos`` row
  for qontinui-mobile, so it gets no seed: this revision writes no
  qontinui-mobile row into another deployment. Nothing here reports a zero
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
down_revision = "fpl_03"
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
        WITH governing AS (
            SELECT COALESCE(
                       (SELECT rtb.tenant_id FROM coord.repo_tenant_bindings rtb
                         WHERE rtb.repo = 'qontinui/qontinui-mobile'),
                       (SELECT tga.tenant_id FROM coord.tenant_github_accounts tga
                         WHERE lower(tga.account_login) = 'qontinui'
                         ORDER BY tga.created_at, tga.tenant_id LIMIT 1)) AS tenant_id
        ), owners AS (
            SELECT DISTINCT tr.tenant_id
              FROM coord.tenant_repos tr CROSS JOIN governing g
             WHERE lower(tr.repo) = 'qontinui/qontinui-mobile' AND tr.role = 'owner'
               AND (g.tenant_id IS NULL OR tr.tenant_id = g.tenant_id)
        )
        INSERT INTO coord.twin_targets
               (tenant_id, surface, target, github_repo, branch, production_environment)
        SELECT o.tenant_id, v.surface, v.target, 'qontinui/qontinui-mobile', 'master', v.track
          FROM owners AS o
         CROSS JOIN (VALUES ('play', 'io.qontinui.mobile', 'internal'),
                            ('eas_update', '5574e7d7-b8b3-402d-b4a3-98502d47d9c2', NULL))
               AS v(surface, target, track)
         WHERE (SELECT count(*) FROM owners) = 1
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
