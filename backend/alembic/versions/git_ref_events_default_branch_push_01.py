"""coord.git_ref_events: record whether a push advanced the default branch.

Adds one column and one partial index, ``CONCURRENTLY``::

    coord.git_ref_events.default_branch_push  BOOLEAN NULL

    coord.git_ref_events (repo, received_at)
        WHERE default_branch_push IS TRUE AND change_type <> 'delete'
                                   idx_git_ref_events_default_branch_advances

Phase 2 (qontinui-web half) of plan
``2026-11-30-repo-intake-holds-a-direct-push-repo-on-a-pr-backlog-its-work-cannot-deepen``
(qontinui-dev-notes). Source finding ``9d850e2c-6d9d-47f3-b9c4-b4134ef121e9``.

Why
------------------------------------------------------------------------------
coord's ``repo_intake`` verdict holds a repo whose open-PR backlog is deep
relative to its PR land rate. A repo whose work lands by direct push to its
default branch (``qontinui-dev-notes``: hundreds of pushes a day reach ``main``,
nearly none through a PR) reads as an unbounded backlog there, because its
lands are not PR merges. Phase 3 of the plan teaches the intake to count
default-branch advances, and it needs the oplog to say which pushes advanced
the default branch. ``coord.git_ref_events`` records every ref mutation but not
whether the ref was the repo's default branch at push time; the push payload
names it (``repository.default_branch``), so coord records it on ingest.

The column
------------------------------------------------------------------------------
``default_branch_push`` is written by coord's ``ingest_push`` (Phase 3):

* ``true``  — the pushed ref is ``refs/heads/<repository.default_branch>``;
* ``false`` — the payload names a different default branch;
* ``NULL``  — not recorded: the payload carried no default branch, the row came
  from a branch create/delete event, or it predates this revision.

No default and no backfill: every existing row is NULL, which the reader treats
as "not recorded", never as ``false``. ``ADD COLUMN`` of a nullable column with
no default is a catalogue-only change; ``lock_timeout`` bounds its brief
``ACCESS EXCLUSIVE`` wait behind coord's webhook writer.

The index
------------------------------------------------------------------------------
Phase 3's ``advance_counts`` read is::

    SELECT repo, count(DISTINCT new_sha) FROM coord.git_ref_events
     WHERE repo = ANY($1) AND default_branch_push IS TRUE
       AND change_type <> 'delete' AND received_at >= $2
     GROUP BY repo

It runs on its own pooled connection, concurrently with the intake's other reads,
under ``INTAKE_STATEMENT_TIMEOUT_MS``, so it must be an index range scan, not a
scan of the whole oplog. The key is the read's two range columns; the predicate restricts the index to default-branch
advances. **The predicate must stay textually equivalent to the read's WHERE**:
Postgres uses a partial index only when it can prove the query's predicate
implies the index's, so rewording either side silently falls back to a
sequential scan.

``received_at`` is only a key column, never in the predicate (cf.
``twin_git_01_coord_git_ref_events``: no ``NOW()``-relative partial predicate).

Mechanics
------------------------------------------------------------------------------
``CREATE INDEX CONCURRENTLY IF NOT EXISTS`` inside ``autocommit_block()``, so
the build takes no lock that blocks coord's oplog INSERTs. Precedents:
``repo_branches_repo_pr_idx_01``, ``coord_pr_events_merged_repo_created_idx``.
Rows written before Phase 3 deploys are all NULL, so the index starts empty
and the build is a single scan of the table.

No in-migration INVALID-index repair, deliberately, on the
``coord_pr_events_merged_repo_created_idx`` reasoning: coord's migration
classifier (``pr_merge/migration_classifier.rs``) is fail-closed and rejects a
read through ``op.get_bind().execute`` and a ``DROP`` on the upgrade path. A
killed concurrent build leaves an INVALID index that ``IF NOT EXISTS`` then
skips, so ``indisvalid`` is checked AFTER the deploy instead::

    SELECT c.relname, i.indisvalid
      FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
     WHERE c.relname = 'idx_git_ref_events_default_branch_advances';

``false`` means: wait until ``pg_stat_progress_create_index`` is empty (a live
build also reads ``false``), then ``DROP INDEX CONCURRENTLY
coord.idx_git_ref_events_default_branch_advances`` and re-run the CREATE below
by hand.

Additive / expand-only: a coord build predating Phase 3 neither reads nor
writes the column, so deploy order is not load-bearing for correctness. coord's
Phase 3 lands only after this revision is applied on production
(alembic-sole-authorship: the web migration lands first).

Revision ID: git_ref_events_default_branch_push_01
Revises: lifecycle_02_session_message_leases_tenant_fk
Create Date: 2026-11-30

"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "git_ref_events_default_branch_push_01"
down_revision: str | Sequence[str] | None = "lifecycle_02_session_message_leases_tenant_fk"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the nullable column, then the CONCURRENT partial index. Idempotent."""
    # Bound the ALTER's ACCESS EXCLUSIVE wait behind coord's webhook writer.
    op.execute("SET LOCAL lock_timeout = '3s'")

    # IF NOT EXISTS matches on NAME only; acceptable because no revision in
    # this chain spells this column on this table.
    op.execute(
        """
        ALTER TABLE coord.git_ref_events
            ADD COLUMN IF NOT EXISTS default_branch_push BOOLEAN
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.git_ref_events.default_branch_push IS
            'Whether this push advanced the repo default branch: true when the '
            'ref is refs/heads/<repository.default_branch> of the push payload, '
            'false when the payload names a different default branch. NULL = '
            'not recorded (no default branch in the payload, a branch '
            'create/delete event, or a row predating the column); read as '
            'UNKNOWN, never as false. Written by coord ingest_push; read by '
            'coord launch_budget_store advance_counts for the repo_intake '
            'landing-mode arm (plan '
            '2026-11-30-repo-intake-holds-a-direct-push-repo-on-a-pr-backlog-its-work-cannot-deepen).'
        """
    )

    # Belt-and-braces: env.py's _reset_revision_settings already RESETs
    # lock_timeout after each applied step.
    op.execute("SET LOCAL lock_timeout = DEFAULT")

    with op.get_context().autocommit_block():
        # Plain literal, never an f-string: the `alembic-schema-arg-gate`
        # pre-commit hook and coord's migration classifier both read it
        # statically. The predicate must match Phase 3's advance_counts WHERE.
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                idx_git_ref_events_default_branch_advances
            ON coord.git_ref_events (repo, received_at)
            WHERE default_branch_push IS TRUE AND change_type <> 'delete'
            """
        )


def downgrade() -> None:
    """Drop the index, then the column (a catalogue inverse; data does not return)."""
    with op.get_context().autocommit_block():
        op.execute(
            "DROP INDEX CONCURRENTLY IF EXISTS "
            "coord.idx_git_ref_events_default_branch_advances"
        )

    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        ALTER TABLE coord.git_ref_events
            DROP COLUMN IF EXISTS default_branch_push
        """
    )
    op.execute("SET LOCAL lock_timeout = DEFAULT")
