"""coord.git_ref_events: record whether a push was to the default branch.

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
default-branch advances, and it needs the oplog to say which pushes went to
the default branch. ``coord.git_ref_events`` records every ref mutation but not
whether the ref was the repo's default branch at push time; the push payload
names it (``repository.default_branch``), so coord records it on ingest.

The column
------------------------------------------------------------------------------
``default_branch_push`` records whether the pushed ref is the default branch
the push payload names. coord's ``ingest_push`` writes it (Phase 3):

* ``true``  — the ref is ``refs/heads/<repository.default_branch>``, whatever
  the change: a create, an update and a delete of the default branch all read
  ``true``. A default-branch ADVANCE is therefore
  ``default_branch_push IS TRUE AND change_type <> 'delete'``, never the flag
  alone;
* ``false`` — the payload names a default branch and the ref is another branch
  or a tag;
* ``NULL``  — not recorded: the payload named no default branch; the row came
  from a branch or tag ``create``/``delete`` webhook event, which coord's
  ``ingest_branch`` records without the flag; a coord build that does not set
  the column wrote it (after this revision and before coord's Phase 3 deploys,
  or after a rollback of Phase 3); or the row predates this revision.

No default and no backfill: every existing row is NULL. coord's read counts
only ``IS TRUE`` rows, so it skips a NULL row exactly as it skips a ``false``
one: an unflagged window only lowers the advance count, which fails toward the
PR-backlog verdict. NULL still never means ``false``: it says nothing about
which ref the push moved. ``ADD COLUMN`` of a nullable column with no default
is a catalogue-only change; ``lock_timeout`` bounds its brief
``ACCESS EXCLUSIVE`` wait behind coord's webhook writer.

The index
------------------------------------------------------------------------------
Phase 3's read is coord's ``DEFAULT_BRANCH_ADVANCES_SQL``
(``launch_budget_store``, run by ``advance_counts``)::

    SELECT repo,
           count(DISTINCT new_sha) FILTER (WHERE actor_is_bot IS NOT TRUE) AS human,
           count(DISTINCT new_sha) FILTER (WHERE actor_is_bot IS TRUE) AS bot
      FROM coord.git_ref_events
     WHERE repo = ANY($1) AND default_branch_push IS TRUE
       AND change_type <> 'delete' AND received_at >= $2
     GROUP BY repo

Phase 4's claim ``repo-intake-holds-no-direct-landing-repo``
(``repo_intake_gates_open_on_direct_landing_repos_sql``) repeats the same WHERE
per gate, as a ``LATERAL`` subquery with ``repo =`` in place of ``ANY``.

The read runs on its own pooled connection, concurrently with the intake's
other reads, under ``INTAKE_STATEMENT_TIMEOUT_MS``, so it must be an index
range scan, not a scan of the whole oplog. The key is the read's two range
columns; the predicate restricts the index to default-branch advances.
**The read's WHERE must keep implying the index predicate.** Postgres uses a
partial index only when it can prove that implication, and the proof is
syntactic. A rewording can lose the index with no error. Measured on
PostgreSQL 16: ``default_branch_push = true`` (or the bare boolean) in place
of ``IS TRUE`` proves nothing, and the read falls back to
``idx_git_ref_events_received_at``, filtering every row in the window. Not
every rewording loses it: ``change_type IN ('create', 'update')`` still proves
``change_type <> 'delete'``.

``received_at`` is only a key column, never in the predicate (cf.
``twin_git_01_coord_git_ref_events``: no ``NOW()``-relative partial predicate).

Mechanics
------------------------------------------------------------------------------
``CREATE INDEX CONCURRENTLY IF NOT EXISTS`` inside ``autocommit_block()``, so
the build takes no lock that blocks coord's oplog INSERTs. Precedents:
``repo_branches_repo_pr_idx_01``, ``coord_pr_events_merged_repo_created_idx``.
Rows written before Phase 3 deploys are all NULL, so the index starts empty;
the concurrent build still scans the whole table twice (once to build the
index, once to validate it).

No in-migration INVALID-index repair, deliberately, on the
``coord_pr_events_merged_repo_created_idx`` reasoning: coord's migration
classifier (``pr_merge/migration_classifier.rs``) is fail-closed and rejects a
read through ``op.get_bind().execute`` and a ``DROP`` on the upgrade path. A
killed concurrent build leaves an INVALID index that ``IF NOT EXISTS`` then
skips, so ``indisvalid`` is checked AFTER the deploy instead: on production,
``\\d coord.git_ref_events`` must list the index without the word
``INVALID``, which ``\\d`` prints beside an invalid index. Or read the flag
directly::

    SELECT c.relname, i.indisvalid
      FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
     WHERE c.relname = 'idx_git_ref_events_default_branch_advances';

``false`` means a build may still be live (a live build also reads
``false``). Wait until the query below, on ``pg_stat_progress_create_index``,
returns no row. That view lists every CREATE INDEX and REINDEX on the cluster,
and a NULL ``relid`` is a build whose target this role cannot see, so it
counts::

    SELECT pid, phase
      FROM pg_stat_progress_create_index
     WHERE datname = current_database()
       AND (relid = 'coord.git_ref_events'::regclass OR relid IS NULL);

Then read the flag again. ``true``: the build finished; nothing to do. Still
``false``: ``DROP INDEX CONCURRENTLY
coord.idx_git_ref_events_default_branch_advances`` and re-run the CREATE below
by hand. A build leaves that view just before its last commit, so the wait can
end while that commit is still in flight. A DROP that waits and then fails with
``tuple concurrently updated`` met a build committing: read the flag again (it
reads ``true``) rather than retrying the DROP.

Additive / expand-only, and deploy order is not load-bearing for correctness.
A coord build predating Phase 3 neither reads nor writes the column. Phase 3
(qontinui-coord#4831) tolerates the column's absence: its insert retries
without the column on SQLSTATE 42703, and its advance read then answers
nothing, so the intake keeps its PR-backlog verdict.

Revision ID: git_ref_events_default_branch_push_01
Revises: launch_budget_02_session_window
Create Date: 2026-11-30

"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "git_ref_events_default_branch_push_01"
down_revision: str | Sequence[str] | None = "launch_budget_02_session_window"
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
            'Whether the pushed ref is the repo default branch named by the '
            'push payload (repository.default_branch). true: the ref is '
            'refs/heads/<default branch>, on a create, an update or a delete '
            'alike, so a default-branch advance is default_branch_push IS TRUE '
            'AND change_type <> ''delete''. false: the payload names a default '
            'branch and the ref is another branch or a tag. NULL = not '
            'recorded: the payload named no default branch, the row came from a '
            'branch or tag create/delete webhook event, a coord build that does '
            'not set the column wrote it, or the row predates the column. NULL '
            'never means false; the advance read counts only IS TRUE rows, so '
            'it does not count an unrecorded row. Written by coord '
            'ingest_push; read by '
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
        # statically. The read's WHERE must keep implying this predicate.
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
