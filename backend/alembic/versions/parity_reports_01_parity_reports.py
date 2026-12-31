"""coord.parity_reports - one published-parity report per run and platform

Revision ID: parity_reports_01
Revises: dev_action_02_restart_lkg_kind
Create Date: 2026-12-30

Phase 1 of plan
``2026-12-27-coord-cannot-say-how-many-parity-defects-a-release-has``, **schema
only**. The writer (``POST /coord/parity-reports/ingest``) and the readers are
that plan's Phase 2, in qontinui-coord. Until they land nothing reads or writes
this table.

What a row is
=============
One platform's report from one run of qontinui-runner's
``published-parity.yml``, which compares the installed release with a
development build. GitHub deletes the report artifact after 30 days; this row
is what remains.

A re-run of the same workflow run keeps its run id, so its attempts share one
row per platform: the door decides which attempt's report stays, and only one is
kept.

The columns are the interface
=============================
``id``
    Surrogate key.
``tenant_id``
    The tenant that owns ``repo``. coord derives it from the repository, never
    from the request body.
``repo``
    The repository whose workflow ran, in coord's canonical spelling.
``run_id``
    The GitHub Actions run id.
``run_event``
    The event that started the run (``schedule``, ``workflow_dispatch``, ...).
``ref``
    The git ref the workflow ran at.
``platform``
    The platform both builds ran on. Which platforms are accepted is the
    door's rule, so covering one more needs no migration.
``dev_sha``
    The commit of the development build. NULL when the report could not say.
``published_sha``
    The commit of the installed release. NULL when the report could not say.
``published_tag``
    The tag of the installed release. NULL when the report could not say.
``skew_commits``
    How many commits the development build is ahead of the release. 0 is a
    same-commit reading. NULL is unknown and never means 0.
``report_version``
    The report's own ``report_version``.
``generated_at``
    When the run wrote the report, by the runner's clock. A descending read puts
    NULL first, so a reader looking for the newest report filters
    ``generated_at IS NOT NULL``.
``received_at``
    When coord first stored the row, unless the door restamps it.
``report``
    The report's content, a JSON object. ``jsonb`` keeps the values, not the
    bytes, so a digest of the artifact cannot be checked against it.
``routes``
    The route-probe results of both builds, a JSON object. NULL when none came.

Unknown is NULL here
====================
The report spells a value it could not compute ``unknown(<reason>)``. In
``dev_sha``, ``published_sha`` and ``published_tag`` that string is refused, and
``skew_commits`` is an integer, so an unknown can only be stored as NULL. The
reason survives in ``report``. ``platform`` and ``run_event`` can carry the same
spelling and are not checked for it here; the door settles those two.

Posture
=======
A new table only, with no foreign key, so no existing table is locked.
``IF NOT EXISTS`` / ``IF EXISTS`` throughout, constraints inline so they ride
the table's guard. The downgrade is destructive: a report whose
artifact has expired lives nowhere else. Served policy ``production-and-cost``
``alembic-sole-authorship``: this revision is applied before any coord code
that touches the table deploys.

A re-point is three coupled edits: ``down_revision``, the ``Revises:`` line
above, and ``_PARENT_REVISION_ID`` in
``tests/test_parity_reports_01_migration.py``.

Hand-written: ``alembic revision --autogenerate`` is banned in this repo.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "parity_reports_01"
down_revision: str | None = "dev_action_02_restart_lkg_kind"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create the table, its comments and its index."""
    # Raw, for the backslashes.
    op.execute(
        r"""
        CREATE TABLE IF NOT EXISTS coord.parity_reports (
            id              uuid         NOT NULL DEFAULT gen_random_uuid(),
            tenant_id       uuid         NOT NULL,
            repo            text         NOT NULL,
            run_id          bigint       NOT NULL,
            run_event       text,
            ref             text,
            platform        text         NOT NULL,
            dev_sha         text,
            published_sha   text,
            published_tag   text,
            skew_commits    integer,
            report_version  integer,
            generated_at    timestamptz,
            received_at     timestamptz  NOT NULL DEFAULT now(),
            report          jsonb        NOT NULL,
            routes          jsonb,

            CONSTRAINT parity_reports_pkey PRIMARY KEY (id),
            CONSTRAINT uq_parity_reports_repo_run_platform
                UNIQUE (repo, run_id, platform),

            CONSTRAINT ck_parity_reports_repo
                CHECK (repo ~ '\S'),
            CONSTRAINT ck_parity_reports_run_id
                CHECK (run_id > 0),
            CONSTRAINT ck_parity_reports_platform
                CHECK (platform ~ '\S'),
            CONSTRAINT ck_parity_reports_dev_sha
                CHECK (dev_sha ~ '^[0-9a-f]{40}$'),
            CONSTRAINT ck_parity_reports_published_sha
                CHECK (published_sha ~ '^[0-9a-f]{40}$'),
            CONSTRAINT ck_parity_reports_published_tag
                CHECK (published_tag ~ '\S' AND published_tag !~ '^unknown\('),
            CONSTRAINT ck_parity_reports_skew_commits
                CHECK (skew_commits >= 0),
            CONSTRAINT ck_parity_reports_report
                CHECK (jsonb_typeof(report) = 'object'),
            CONSTRAINT ck_parity_reports_routes
                CHECK (jsonb_typeof(routes) = 'object')
        )
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.parity_reports IS
            'One published-parity report per repository, workflow run and '
            'platform (plan '
            '2026-12-27-coord-cannot-say-how-many-parity-defects-a-release-has). '
            'Written by coord; alembic authors the DDL.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.parity_reports.skew_commits IS
            'Commits the development build is ahead of the release. 0 is a '
            'same-commit reading. NULL is unknown and never means 0; the reason '
            'is in report.'
        """
    )
    # The newest reading of one release on one platform.
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_parity_reports_release_reading
            ON coord.parity_reports
               (tenant_id, repo, published_tag, platform, generated_at)
        """
    )


def downgrade() -> None:
    """Drop the table and, with it, its index. Destructive (see the docstring)."""
    op.execute("DROP TABLE IF EXISTS coord.parity_reports")
