"""twin targets — admit the pypi surface, seed the two ui-bridge PyPI projects

Revision ID: twin_13_pypi_release_surface
Revises: twin_12_mobile_release_surfaces
Create Date: 2026-12-16

Phase 12 of plan
``2026-12-07-qontinui-multistate-and-ui-bridge-mcp-publish-to-pypi-from-ci``.
``coord.twin_targets`` admits ``vercel``, ``ecs``, ``npm``, ``play`` and
``eas_update``, so it cannot hold a PyPI project. Phase 13 of the plan
(qontinui-coord) teaches coord's release observer to read a ``pypi`` row. This
revision widens the ``CHECK`` so those rows can exist, and seeds the two PyPI
projects the plan names.

DDL and DML stay in one revision. Both halves are reject-class for coord's
migration classifier (``DROP CONSTRAINT`` and ``INSERT``), and the escalate
evidence door clears one migration file per head.

What it does
============

* **Widens the ``CHECK``** to ``vercel``, ``ecs``, ``npm``, ``play``,
  ``eas_update``, ``pypi``: the list ``twin_12_mobile_release_surfaces`` left,
  plus ``pypi``. Every existing row satisfies the five-value ``CHECK`` this
  replaces, and the new list contains it, so the re-added constraint validates.
* **Seeds two ``pypi`` rows**, one per project, with ``target`` the PyPI
  project name:

  - ``ui-bridge-mcp``: repo ``qontinui/ui-bridge-mcp``, branch ``master``, no
    root directory;
  - ``ui-bridge-python``: repo ``qontinui/ui-bridge``, branch ``main``, root
    directory ``packages/ui-bridge-python``.

* **Each row's tenant is the one coord's repo→tenant resolver answers.** Each
  row describes one repo's package, so it belongs to the tenant that owns that
  repo, chosen the way ``owner_tenant_for_repo`` chooses it through its
  ``owner_tenant_sql!`` statement (qontinui-coord
  ``crates/coord/src/data/tenant_repos.rs``). That means the ``owner`` rows of
  ``coord.tenant_repos`` (``pr_merge_02_tenant_settings.py:76-86``) that the
  governing-tenant rule does not contradict, oldest first, then by
  ``tenant_id``. The rule (``governing_tenant_of_repo_sql!`` in the same file)
  is: the repo's ``coord.repo_tenant_bindings`` tenant, else the tenant whose
  ``coord.tenant_github_accounts`` login is the repo's org, compared
  case-insensitively. When neither exists, the rule
  contradicts no ``owner`` row. So a legacy foreign ``owner`` row is neither
  counted nor seeded, and a repo whose only ``owner`` row is foreign is not
  seeded. An ``observer`` row is not an owner. Each repo is resolved on its
  own, so the two rows may name different tenants.
* **The repo is matched case-insensitively** (``lower(tr.repo)``), as
  ``twin_12_mobile_release_surfaces`` matches it. That revision's docstring
  records that coord's owner statement compares the repo exactly, so for an
  ``owner`` row spelled in another case the seed can name a tenant that coord
  does not find.
* **A zero match is silent.** A repo with no ``owner`` row the rule admits gets
  no row. The chain writes no ``coord.tenant_repos`` row for either repo, so a
  database built through it gets no ``pypi`` row from this revision. Nothing
  here reports a zero match; the plan's shared post-land read does, by
  requiring ``coord_query_release_state`` to return both projects.
* **Idempotent.** ``ON CONFLICT (tenant_id, surface, target) DO NOTHING``
  names the table's primary key (``twin_08_coord_twin_targets.py:102``), so an
  existing row, hand edits included, is left as it is. Re-adding the ``CHECK``
  changes nothing.
* **``lock_timeout`` is set first and reset last**, as house convention; the
  ``= DEFAULT`` spelling is ``agent_registry_02_admin_ceiling.py:240``. It is
  not the only guard: since ``2d8ce1cc3``, ``env.py``'s ``on_version_apply``
  hook (``_reset_revision_settings``, ``alembic/env.py:208-216``) runs
  ``RESET lock_timeout`` after every applied revision, so an unreset
  ``SET LOCAL`` would not reach a later revision either.

Downgrade
=========

Deletes every ``pypi`` row of every tenant, then restores the five-value
``CHECK`` exactly as ``twin_12_mobile_release_surfaces`` left it, bracketed by
the same ``lock_timeout`` set and reset (the shape of
``agent_registry_02_admin_ceiling.py:245-257``). The delete loses any hand edit
made to a ``pypi`` row since the upgrade; a re-upgrade seeds the two rows
afresh, but not the edits.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "twin_13_pypi_release_surface"
# One line, unannotated — see plan_library_06_scan_root_slug_census for why a
# wrapped down_revision blocked coord deploys.
down_revision = "twin_12_mobile_release_surfaces"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Admit pypi, and seed ui-bridge-mcp's and ui-bridge-python's rows."""
    op.execute(
        """
        SET LOCAL lock_timeout = '5s';
        ALTER TABLE coord.twin_targets
            DROP CONSTRAINT twin_targets_surface_check,
            ADD CONSTRAINT twin_targets_surface_check
                CHECK (surface IN ('vercel', 'ecs', 'npm', 'play', 'eas_update', 'pypi'));
        INSERT INTO coord.twin_targets
               (tenant_id, surface, target, github_repo, branch, root_directory)
        SELECT owner.tenant_id, 'pypi', v.target, v.repo, v.branch, v.root
          FROM (VALUES ('ui-bridge-mcp', 'qontinui/ui-bridge-mcp', 'master', NULL::text),
                       ('ui-bridge-python', 'qontinui/ui-bridge', 'main', 'packages/ui-bridge-python'))
               AS v(target, repo, branch, root)
          CROSS JOIN LATERAL (
            SELECT tr.tenant_id
              FROM coord.tenant_repos AS tr
             WHERE lower(tr.repo) = v.repo AND tr.role = 'owner'
               AND tr.tenant_id = COALESCE(
                     (SELECT b.tenant_id FROM coord.repo_tenant_bindings AS b WHERE b.repo = v.repo),
                     (SELECT a.tenant_id FROM coord.tenant_github_accounts AS a
                       WHERE lower(a.account_login) = lower(split_part(v.repo, '/', 1))
                       ORDER BY a.created_at, a.tenant_id LIMIT 1),
                     tr.tenant_id)
             ORDER BY tr.created_at, tr.tenant_id
             LIMIT 1) AS owner
        ON CONFLICT (tenant_id, surface, target) DO NOTHING;
        SET LOCAL lock_timeout = DEFAULT;
        """
    )


def downgrade() -> None:
    """Delete every pypi row, then restore the prior CHECK."""
    op.execute(
        """
        SET LOCAL lock_timeout = '5s';
        DELETE FROM coord.twin_targets WHERE surface = 'pypi';
        ALTER TABLE coord.twin_targets
            DROP CONSTRAINT twin_targets_surface_check,
            ADD CONSTRAINT twin_targets_surface_check
                CHECK (surface IN ('vercel', 'ecs', 'npm', 'play', 'eas_update'));
        SET LOCAL lock_timeout = DEFAULT;
        """
    )
