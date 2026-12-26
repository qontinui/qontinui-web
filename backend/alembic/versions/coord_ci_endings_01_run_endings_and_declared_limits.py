"""coord.ci_run_endings + coord.ci_declared_limits -- how a CI run ended, and the limits it ran under.

Phase 1 of plan
``2026-12-24-a-run-is-stored-without-the-limit-it-ran-under-or-the-load-it-ran-in``
(qontinui-dev-notes). One index on an existing table, then two new, empty tables::

    coord.pr_check_runs
        idx_pr_check_runs_repo_name_completed       (repo, name, completed_at DESC)
                                                    WHERE status = 'completed'
    coord.ci_run_endings (id, tenant_id, repo, check_run_id, ...)
        uq_ci_run_endings_repo_check_run            UNIQUE (repo, check_run_id)
        idx_ci_run_endings_repo_job_ended           (repo, job_name, ended_at)
        idx_ci_run_endings_tenant_observed          (tenant_id, observed_at)
        idx_ci_run_endings_pending                  (read_state) WHERE read_state = 'pending'
    coord.ci_declared_limits (id, tenant_id, repo, workflow_path, job_key, ...)
        idx_ci_declared_limits_current_job          (repo, workflow_path, job_key)
                                                    WHERE replaced_at IS NULL

Why these tables exist
======================

A CI run that is stopped at its time limit is stored today as ``failure`` or
``cancelled`` and nothing else: not which limit it hit, not how far it had got, not
how many cores it had. ``coord.pr_check_runs`` cannot carry it, because coord deletes
the rows of earlier attempts when a head is checked again, and a run that hit its
limit and was tried again is the very row that disappears. So a run's ending gets a
narrow table of its own, written when the run ends, and the limits that workflow files
declare get a history of theirs.

Why the index on coord.pr_check_runs comes first
================================================

It serves the count of a job's last five completed runs. The table is in use, so it is
built ``CONCURRENTLY``. A killed concurrent build leaves an INVALID index that ``IF NOT
EXISTS`` then skips and reports as success, so the build is followed by an
``indisvalid`` read that raises with the recovery (the
``census_idx_01_device_repo_path_observed`` precedent); the four indexes on the new
tables get the same read. It stands BEFORE the two
tables, so their presence in a database shows that the index was built: the
``schema_object_exists`` gates of this phase read the tables only. Do not reorder.

That read runs through ``op.get_bind()``, which coord's migration classifier cannot
inspect, so it classifies this revision ``Reject`` and the escalate hit is cleared by
evidence.

Schema notes
============

* A missing value is NULL and means *not known*, never 0. Every nullable column's
  comment says what its NULL means.
* ``ck_ci_run_endings_ended_by_iff_read``: ``ended_by`` is NULL exactly when
  ``read_state`` is not ``read``, so an unread run can never pass for a run that hit no
  limit.
* The values a job reports about itself (its limit and the time used against it,
  progress, pace, cores, slots) are NOT coupled to each other or to ``ended_by`` by
  CHECKs. Coord's reader turns one wrong value into NULL and keeps the rest; a coupling
  would refuse the whole row instead. So a run that failed for another reason may carry
  the limit it ran under: only ``ended_by`` says whether a limit ended the run.
* ``ck_ci_declared_limits_one_value_iff_limit``: a limit carries minutes or an
  expression, never both and never neither; a ``none`` row carries neither.
* ``effective_at`` and ``replaced_at`` are committer times, which git does not keep in
  order, so no CHECK compares them.
* ``computer_id`` has no foreign key: a record of 400 days outlives the registry row.

Idempotency / authorship posture
================================
* ``IF NOT EXISTS`` throughout, with a symmetric ``downgrade()``.
* alembic is the SOLE author of the ``coord.*`` schema (served policy
  ``production-and-cost`` ``alembic-sole-authorship``). Coord writes and reads these
  tables from Phase 2 (endings) and Phase 4 (limits) of the plan.

Chaining
========
``down_revision`` -- ``plan_library_tenant_axis_01``, main's single alembic head when
this was written (``scripts/ci/count_alembic_heads.py``: HEAD_COUNT=1). A re-point is
three coupled edits: ``down_revision``, the ``Revises:`` line below, and
``_PARENT_REVISION_ID`` in
``tests/test_coord_ci_endings_01_run_endings_and_declared_limits_migration.py``.

Revision ID: coord_ci_endings_01
Revises: plan_library_tenant_axis_01
Create Date: 2026-12-26
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "coord_ci_endings_01"
down_revision: str | None = "plan_library_tenant_axis_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _require_valid(index_name: str) -> None:
    """Refuse unless ``coord.<index_name>`` exists and is ``indisvalid``."""
    valid = (
        op.get_bind()
        .execute(
            sa.text(
                "SELECT i.indisvalid FROM pg_index i "
                "JOIN pg_class c ON c.oid = i.indexrelid "
                "JOIN pg_namespace n ON n.oid = c.relnamespace "
                "WHERE n.nspname = 'coord' AND c.relname = :n"
            ),
            {"n": index_name},
        )
        .scalar()
    )
    if valid is not True:
        state = "INVALID" if valid is False else "absent"
        raise RuntimeError(
            f"coord.{index_name} is {state} after CREATE INDEX CONCURRENTLY IF NOT "
            "EXISTS -- a killed concurrent build left it (IF NOT EXISTS skipped it). "
            f"Run `DROP INDEX coord.{index_name}` plainly and re-run this revision."
        )


def upgrade() -> None:
    """Index ``coord.pr_check_runs``, then create both tables. Idempotent."""
    # First on purpose: the tables' presence is read as proof of this index.
    with op.get_context().autocommit_block():
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_pr_check_runs_repo_name_completed
                ON coord.pr_check_runs (repo, name, completed_at DESC)
                WHERE status = 'completed'
            """
        )
        _require_valid("idx_pr_check_runs_repo_name_completed")

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.ci_run_endings (
            id               bigint           GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            tenant_id        uuid             NOT NULL,
            repo             text             NOT NULL,
            check_run_id     bigint           NOT NULL,
            workflow_run_id  bigint           NOT NULL,
            run_attempt      integer,
            workflow_name    text,
            job_name         text             NOT NULL,
            head_sha         text             NOT NULL,
            head_branch      text,
            conclusion       text             NOT NULL,
            started_at       timestamptz      NOT NULL,
            ended_at         timestamptz      NOT NULL,
            read_state       text             NOT NULL,
            read_at          timestamptz,
            observed_at      timestamptz      NOT NULL DEFAULT now(),
            ended_by         text,
            limit_step       text,
            limit_secs       integer,
            limit_basis      text,
            used_secs        integer,
            progress_share   double precision,
            progress_basis   text,
            pace             double precision,
            stopped_item     text,
            price_secs       double precision,
            usual_secs       double precision,
            runner_name      text,
            computer_id      uuid,
            ci_cores_min     double precision,
            ci_cores_basis   text,
            slots_busy       integer,
            slots_total      integer,
            CONSTRAINT uq_ci_run_endings_repo_check_run UNIQUE (repo, check_run_id),
            CONSTRAINT ck_ci_run_endings_conclusion
                CHECK (conclusion IN ('failure', 'cancelled', 'timed_out')),
            CONSTRAINT ck_ci_run_endings_read_state
                CHECK (read_state IN ('pending', 'read', 'unreadable')),
            CONSTRAINT ck_ci_run_endings_ended_by
                CHECK (ended_by IN ('step_limit', 'job_limit', 'self_stop',
                                    'runner_lost', 'not_a_limit')),
            CONSTRAINT ck_ci_run_endings_ended_by_iff_read
                CHECK ((ended_by IS NOT NULL) = (read_state = 'read')),
            CONSTRAINT ck_ci_run_endings_read_at_iff_read
                CHECK ((read_at IS NOT NULL) = (read_state = 'read')),
            CONSTRAINT ck_ci_run_endings_limit_basis
                CHECK (limit_basis IN ('github_annotation', 'program_report')),
            CONSTRAINT ck_ci_run_endings_progress_basis
                CHECK (progress_basis IN ('usual_time', 'count')),
            CONSTRAINT ck_ci_run_endings_ci_cores_basis
                CHECK (ci_cores_basis IN ('job_read', 'device_samples')),
            CONSTRAINT ck_ci_run_endings_head_sha
                CHECK (head_sha ~ '^[0-9a-f]{40}$'),
            CONSTRAINT ck_ci_run_endings_times_ordered
                CHECK (ended_at >= started_at),
            CONSTRAINT ck_ci_run_endings_limit_secs
                CHECK (limit_secs > 0),
            CONSTRAINT ck_ci_run_endings_used_secs
                CHECK (used_secs >= 0),
            CONSTRAINT ck_ci_run_endings_progress_share
                CHECK (progress_share >= 0 AND progress_share <= 1),
            CONSTRAINT ck_ci_run_endings_pace
                CHECK (pace > 0 AND pace < 'Infinity'),
            CONSTRAINT ck_ci_run_endings_item_secs
                CHECK (price_secs >= 0 AND price_secs < 'Infinity'
                       AND usual_secs >= 0 AND usual_secs < 'Infinity'),
            CONSTRAINT ck_ci_run_endings_ci_cores_min
                CHECK (ci_cores_min > 0 AND ci_cores_min < 'Infinity'),
            CONSTRAINT ck_ci_run_endings_slots
                CHECK (slots_busy >= 0 AND slots_total >= 0)
        )
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.id IS
            'Surrogate key; coord retention prunes over this one column.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.tenant_id IS
            'The repo''s proven owner tenant; a run whose repo has no provable owner gets no row.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.repo IS
            'Canonical owner/name of the repository the check run belongs to.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.check_run_id IS
            'GitHub check-run id (for Actions, the job id). Unique with repo. A new attempt of a job is a new id, so each attempt keeps its own row.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.workflow_run_id IS
            'GitHub Actions workflow run id, from the check run''s details_url; a check whose URL names no Actions run gets no row.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.run_attempt IS
            'GitHub Actions run attempt. NULL means not known.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.workflow_name IS
            'Name of the workflow. NULL means not known: the check-run webhook does not carry it.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.job_name IS
            'The check-run name exactly as GitHub reports it. Not unique across workflows: a job is repo, workflow and name together.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.head_sha IS
            '40-hex head sha of the check run.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.head_branch IS
            'Branch the run was started for. NULL means not known.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.conclusion IS
            'GitHub''s conclusion: failure, cancelled or timed_out. Other conclusions get no row.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.started_at IS
            'When the check run started, as GitHub reports it.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.ended_at IS
            'When the check run ended, as GitHub reports it. The writer stores runs of at least 60 seconds, the shortest limit that can be declared.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.read_state IS
            'Whether the annotations were read: pending (not yet, retried), read (all of them), unreadable (given up after 24 hours).'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.read_at IS
            'When the annotations had been read, or when coord saw that the check has none; set exactly on a read row. NULL means not read.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.observed_at IS
            'When coord first wrote the row; retention (400 days) counts from here.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.ended_by IS
            'How the run ended: step_limit, job_limit, self_stop (the program stopped itself before its limit), runner_lost (the annotations cannot say) or not_a_limit (all annotations read, none names a limit). NULL means not known, exactly when read_state is not read.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.limit_step IS
            'Name of the step that limit_secs belongs to. NULL means not known, or that the limit is the job''s.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.limit_secs IS
            'Length in seconds of the limit the run was held to. It ended the run only if ended_by is step_limit, job_limit or self_stop. NULL means not known.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.limit_basis IS
            'What the limit was read from: github_annotation (GitHub''s own sentence) or program_report (the program''s own title or report). NULL means not known.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.used_secs IS
            'Seconds used against that limit, not the length of the run. NULL means not known.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.progress_share IS
            'Share of the work finished when the run ended, 0 to 1. NULL means not known, never 0. Shares with different progress_basis are not comparable.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.progress_basis IS
            'What progress_share counts: usual_time (usual time of the finished pieces over that of all) or count (pieces finished over pieces dealt). NULL means not known.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.pace IS
            'Time the finished pieces took over their usual time; above 1 is slower than usual. NULL means not known.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.stopped_item IS
            'The piece of work that was refused or running when the run ended. NULL means not known.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.price_secs IS
            'Seconds the program had priced stopped_item at. NULL means not known.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.usual_secs IS
            'Seconds stopped_item usually takes. NULL means not known.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.runner_name IS
            'GitHub runner the job ran on. NULL means not known.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.computer_id IS
            'The coord.computers row the runner belongs to; no foreign key, so the record outlives that row. NULL means not known: the runner belongs to no known computer, or to more than one.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.ci_cores_min IS
            'Lowest number of cores CI could use during the run. An uncapped host is stored as its own core count, never as 0. NULL means not known.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.ci_cores_basis IS
            'What ci_cores_min was read from: job_read (the job''s own report) or device_samples (coord''s samples of the computer). NULL means not known.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.slots_busy IS
            'Runner processes busy on the host when the run ended. NULL means not known, never 0 for unread.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_run_endings.slots_total IS
            'Runner processes on the host when the run ended. NULL means not known.'
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.ci_run_endings IS
            'One row per completed GitHub Actions check run of at least 60 seconds that ended in failure, cancelled or timed_out: which limit it hit, how far it had got and what it ran on. A missing value is NULL and means not known. Written by coord; kept 400 days by observed_at.'
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.ci_declared_limits (
            id               bigint           GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            tenant_id        uuid             NOT NULL,
            repo             text             NOT NULL,
            workflow_path    text             NOT NULL,
            workflow_name    text,
            job_key          text             NOT NULL,
            job_display      text             NOT NULL,
            step_name        text,
            step_place       integer,
            limit_on         text             NOT NULL,
            limit_minutes    integer,
            limit_expr       text,
            source_sha       text             NOT NULL,
            effective_at     timestamptz      NOT NULL,
            replaced_at      timestamptz,
            first_seen_at    timestamptz      NOT NULL DEFAULT now(),
            CONSTRAINT ck_ci_declared_limits_limit_on
                CHECK (limit_on IN ('job', 'step', 'none')),
            CONSTRAINT ck_ci_declared_limits_one_value_iff_limit
                CHECK (num_nonnulls(limit_minutes, limit_expr)
                       = CASE WHEN limit_on = 'none' THEN 0 ELSE 1 END),
            CONSTRAINT ck_ci_declared_limits_step_place_iff_step
                CHECK ((step_place IS NOT NULL) = (limit_on = 'step')),
            CONSTRAINT ck_ci_declared_limits_step_name_only_on_step
                CHECK (step_name IS NULL OR limit_on = 'step'),
            CONSTRAINT ck_ci_declared_limits_limit_minutes
                CHECK (limit_minutes > 0),
            CONSTRAINT ck_ci_declared_limits_step_place
                CHECK (step_place >= 1),
            CONSTRAINT ck_ci_declared_limits_source_sha
                CHECK (source_sha ~ '^[0-9a-f]{40}$')
        )
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_declared_limits.id IS
            'Surrogate key.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_declared_limits.tenant_id IS
            'The repo''s proven owner tenant; a repo with no provable owner gets no row.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_declared_limits.repo IS
            'Canonical owner/name of the repository that declares the limit.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_declared_limits.workflow_path IS
            'Repo-relative path of the workflow file.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_declared_limits.workflow_name IS
            'The workflow''s name: text. NULL means the file declares none.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_declared_limits.job_key IS
            'The job''s key under jobs: in the workflow file.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_declared_limits.job_display IS
            'The job''s name: text with its expressions unexpanded, or its key when it has none.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_declared_limits.step_name IS
            'The step''s name: text. NULL on a job limit or a none row, and on a step that has no name.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_declared_limits.step_place IS
            'Place, counted from 1, among the steps of that name in the job that have a limit, because steps can share a name or have none. NULL when the row is not a step limit.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_declared_limits.limit_on IS
            'What the limit is on: job, step, or none for a job that declares no limit on itself or on any step.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_declared_limits.limit_minutes IS
            'The declared timeout-minutes. NULL means not known as a number: see limit_expr; also NULL on a none row.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_declared_limits.limit_expr IS
            'The declared limit when it is written as an expression, verbatim. NULL when it is a number, and on a none row.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_declared_limits.source_sha IS
            '40-hex default-branch commit that brought this value in.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_declared_limits.effective_at IS
            'Committer time of source_sha: since when the limit holds, also on a row filled from history.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_declared_limits.replaced_at IS
            'Committer time of the default-branch commit that took this value away. NULL means the value is current.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_declared_limits.first_seen_at IS
            'When coord read the value; decides which runs were created before coord knew of it. Later than effective_at on a row filled from history.'
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.ci_declared_limits IS
            'Every time limit a workflow file on a default branch declares, one row per limit and value, with the time it held; a job that declares none has one none row. Written by coord from the workflow files and their history. Never expires.'
        """
    )

    # CONCURRENTLY although both tables are new and empty: coord's migration
    # classifier reads it as safe with no emptiness reasoning.
    with op.get_context().autocommit_block():
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ci_run_endings_repo_job_ended
                ON coord.ci_run_endings (repo, job_name, ended_at)
            """
        )
        _require_valid("idx_ci_run_endings_repo_job_ended")
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ci_run_endings_tenant_observed
                ON coord.ci_run_endings (tenant_id, observed_at)
            """
        )
        _require_valid("idx_ci_run_endings_tenant_observed")
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ci_run_endings_pending
                ON coord.ci_run_endings (read_state)
                WHERE read_state = 'pending'
            """
        )
        _require_valid("idx_ci_run_endings_pending")
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ci_declared_limits_current_job
                ON coord.ci_declared_limits (repo, workflow_path, job_key)
                WHERE replaced_at IS NULL
            """
        )
        _require_valid("idx_ci_declared_limits_current_job")


def downgrade() -> None:
    """Drop both tables (their indexes go with them), then the index."""
    op.execute("DROP TABLE IF EXISTS coord.ci_declared_limits")
    op.execute("DROP TABLE IF EXISTS coord.ci_run_endings")
    with op.get_context().autocommit_block():
        op.execute(
            "DROP INDEX CONCURRENTLY IF EXISTS "
            "coord.idx_pr_check_runs_repo_name_completed"
        )
