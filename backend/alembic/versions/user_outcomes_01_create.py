"""coord.user_outcomes - what a real user said happened with a landed change

Revision ID: user_outcomes_01
Revises: coord_regflow_01_register_flow_tables
Create Date: 2026-12-31

Phase 3 (qontinui-web half) of plan
``2026-12-27-observer-verdicts-are-not-kept-beside-the-real-user-outcomes-that-could-test-them``,
design decisions D3 and D4. DDL ONLY: the table is new and empty, and nothing
reads or writes it until coord's outcome route deploys.

What a row is
=============
One report, by one reporter, about one landed change. The table is
**append-only**: a changed mind is a new row, and an undo is a new row whose
``outcome`` is ``withdrawn``. For each change and reporter the latest row
counts, and a latest ``withdrawn`` leaves that reporter with no outcome. So
there is no unique key but the primary key. A change with no row is unknown,
never "held".

The columns are the interface
=============================
The caller names a change and gives an ``outcome``. coord sets everything else.

``outcome_id``
    Surrogate key.
``tenant_id``
    The tenant that owns the change's repository. Rows go with their tenant.
    ``coord.tenant_offboarding_counts`` does not list this table, so export it
    first if the outcomes are to be kept.
``repo``, ``pr_number``
    The change.
``head_sha``, ``landed_sha``
    The pull request's head and the change's own landed commit, both taken from
    the land coord matched. A rebased or batched land has two different values.
``outcome``
    ``held``, ``failed``, ``worked_around`` or ``withdrawn``.
``origin``
    ``user_principal`` only for a request carrying the web application's own
    client token. ``agent_reported`` is every row coord did not establish as
    ``user_principal``, including test accounts signed in through the web
    application. ``user_principal`` says which client signed in, not that a
    person did.
``prompted``
    Whether the surface asked for the report. Only unprompted
    ``user_principal`` rows are real-user evidence.
``channel``
    The writing surface, fixed by its route. The plan does not list the
    channels, so the CHECK is on shape only: a lower-case identifier of at most
    64 characters. That keeps sentences out; it does not judge the words.
``reporter_class``
    ``operator`` (an operator or a developer) or ``end_user``, from the
    principal. NULL means the principal established neither, as for an agent or
    device token. A ``user_principal`` row must have one.
``reporter_ref``
    The authenticated principal's id, opaque. The CHECK refuses whitespace and
    ``@``, which stops an email address or a spaced name. It cannot tell an id
    from any other single word: storing only an opaque id is coord's job.
``recorded_at``
    When coord stored the row. ``clock_timestamp()``, not ``now()``, so two rows
    written in one transaction still have an order.

``origin``, ``prompted`` and ``reporter_class`` have deliberately no default: a
writer that omits a fact must fail, or store NULL where NULL is allowed, and
never have it read as a real value.

There is no free-text column.

What the schema does not enforce
================================
No trigger blocks an UPDATE or DELETE; append-only is coord's to keep, as for
the sibling tables. That the two shas belong to a land in the tenant is
coord's to check.

Indexes
=======
* ``ix_user_outcomes_latest_per_reporter``: the latest row per change and
  reporter. Its prefix also serves every row of one change.
* ``ix_user_outcomes_tenant_origin_recorded``: whether a tenant has any outcome
  of an origin, and its first one (for that row's channel).

Posture
=======
Every statement is a static literal under ``IF NOT EXISTS`` / ``IF EXISTS``. The
foreign key takes SHARE ROW EXCLUSIVE on ``coord.tenants`` (blocks writes, not
reads) until the migration batch commits; the downgrade takes ACCESS EXCLUSIVE.
``lock_timeout`` bounds each wait for a lock. ``env.py`` resets it after this
revision; it does not reset ``statement_timeout``, so none is set here.
``coord_tenant`` / ``coord_tenant_preflight`` get their privileges from
``coordrls_01``'s ``ALTER DEFAULT PRIVILEGES``.

Deploy order: this revision is applied, then coord's migrator pin and schema
manifest move, then coord's route deploys.

The downgrade is destructive: a stored outcome lives nowhere else.

Hand-written: ``alembic revision --autogenerate`` is never run in this repo. If
main moves first, re-point ``down_revision`` and the ``Revises:`` line together;
do not author an ``alembic merge``.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "user_outcomes_01"
down_revision: str | Sequence[str] | None = "coord_regflow_01_register_flow_tables"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create the table, its indexes and its comments."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    # Raw, for the backslash.
    op.execute(
        r"""
        CREATE TABLE IF NOT EXISTS coord.user_outcomes (
            outcome_id      UUID NOT NULL DEFAULT gen_random_uuid(),
            tenant_id       UUID NOT NULL,
            repo            TEXT NOT NULL,
            pr_number       INTEGER NOT NULL,
            head_sha        TEXT NOT NULL,
            landed_sha      TEXT NOT NULL,
            outcome         TEXT NOT NULL,
            -- no defaults below: see the module docstring
            origin          TEXT NOT NULL,
            prompted        BOOLEAN NOT NULL,
            channel         TEXT NOT NULL,
            reporter_class  TEXT,
            reporter_ref    TEXT NOT NULL,
            recorded_at     TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),

            CONSTRAINT user_outcomes_pkey PRIMARY KEY (outcome_id),
            CONSTRAINT user_outcomes_tenant_id_fkey
                FOREIGN KEY (tenant_id)
                REFERENCES coord.tenants (tenant_id) ON DELETE CASCADE,
            CONSTRAINT user_outcomes_repo_shape_check
                CHECK (repo ~ '^\S{1,200}$'),
            CONSTRAINT user_outcomes_pr_number_check
                CHECK (pr_number > 0),
            CONSTRAINT user_outcomes_head_sha_shape_check
                CHECK (head_sha ~ '^[0-9a-f]{40}$'),
            CONSTRAINT user_outcomes_landed_sha_shape_check
                CHECK (landed_sha ~ '^[0-9a-f]{40}$'),
            CONSTRAINT user_outcomes_outcome_check
                CHECK (outcome IN ('held', 'failed', 'worked_around', 'withdrawn')),
            CONSTRAINT user_outcomes_origin_check
                CHECK (origin IN ('user_principal', 'agent_reported')),
            CONSTRAINT user_outcomes_channel_shape_check
                CHECK (channel ~ '^[a-z][a-z0-9_]{0,63}$'),
            CONSTRAINT user_outcomes_reporter_class_check
                CHECK (reporter_class IN ('operator', 'end_user')),
            CONSTRAINT user_outcomes_user_principal_has_class_check
                CHECK (origin <> 'user_principal' OR reporter_class IS NOT NULL),
            CONSTRAINT user_outcomes_reporter_ref_shape_check
                CHECK (reporter_ref ~ '^[A-Za-z0-9._:-]{1,200}$')
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS "
        "ix_user_outcomes_latest_per_reporter "
        "ON coord.user_outcomes "
        "(tenant_id, repo, pr_number, reporter_ref, recorded_at DESC, outcome_id DESC)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS "
        "ix_user_outcomes_tenant_origin_recorded "
        "ON coord.user_outcomes (tenant_id, origin, recorded_at)"
    )
    op.execute(
        """
        COMMENT ON TABLE coord.user_outcomes IS
        'One report by one reporter about one landed change. Append-only: the '
        'latest row per change and reporter counts, and a latest withdrawn row '
        'leaves that reporter with no outcome. A change with no row is unknown, '
        'never held. No column is for message text, a name or an address. '
        'Written by coord.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.user_outcomes.origin IS
        'user_principal: the request carried the web application''s own client '
        'token, which says which client signed in, not that a person did. '
        'agent_reported: every row coord did not establish as user_principal, '
        'including test accounts signed in through the web application. Set by '
        'coord, never by the caller.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.user_outcomes.prompted IS
        'True when the surface asked for the report. Only unprompted '
        'user_principal rows are real-user evidence.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.user_outcomes.reporter_class IS
        'operator (an operator or a developer) or end_user. NULL: the principal '
        'established neither, which is unknown and counts as neither class.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.user_outcomes.reporter_ref IS
        'Opaque id of the authenticated principal. The CHECK stops an email '
        'address or a spaced name; storing only an opaque id is coord''s job. '
        'Never returned by the outcome doors.'
        """
    )


def downgrade() -> None:
    """Drop the table and, with it, its indexes. Destructive (see the docstring)."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute("DROP TABLE IF EXISTS coord.user_outcomes")
