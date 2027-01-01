"""coord.serving_lag_samples + coord.propagation_self_tests

Phase 8 (PR 8a) of plan
``2026-12-09-propagation-lag-and-fleet-convergence-are-served-reads-with-coverage``
(qontinui-dev-notes). This is the qontinui-web half, which lands and applies
FIRST: nothing reads either table yet, and coord's Phase 9 sampler and
self-test start only once both are on the serving database (served policy
``production-and-cost`` ``alembic-sole-authorship``).

What this migration creates
===========================

1. ``coord.serving_lag_samples`` — one row per tick of coord's serving-lag
   watcher (every 300 s, leader only). It is observer 1 of the plan's Little
   self-test (D6)::

       id                  bigserial    PRIMARY KEY
       observed_at         timestamptz  NOT NULL DEFAULT now()
       service             text         NOT NULL
       outcome             text         NOT NULL CHECK in (measured, unavailable)
       unavailable_reason  text         NULL
       serving_sha         text         NULL
       main_sha            text         NULL
       lag_commits         integer      NULL
       lag_age_secs        bigint       NULL
       serving_age_secs    bigint       NULL
       build_id            text         NULL

   plus an index ``(service, observed_at DESC)`` for the per-service window
   read.

2. ``coord.propagation_self_tests`` — one row per run of a propagation
   identity check, with the two sides it compared and the preconditions it
   evaluated::

       id             bigserial         PRIMARY KEY
       check_name     text              NOT NULL
       window_start   timestamptz       NOT NULL
       window_end     timestamptz       NOT NULL
       verdict        text              NOT NULL CHECK in (holds, violated, partial)
       lhs            double precision  NULL
       rhs            double precision  NULL
       ratio          double precision  NULL
       preconditions  jsonb             NOT NULL
       computed_at    timestamptz       NOT NULL DEFAULT now()

   plus an index ``(check_name, window_end DESC)`` for the latest-verdicts
   read.

Column authority
================

* ``lag_commits`` counts ALL commits in ``serving..main`` (``git rev-list
  --count``), not only the ones that touch the service's deploy paths. Both
  sides of the self-test must count that one population, or a violation says
  nothing about either observer.
* An ``unavailable`` tick is stored, not skipped: it is a coverage gap, and a
  reader that saw no row could not tell it from a watcher that never ran. Its
  measured columns are NULL, which means UNKNOWN and never zero lag.
* ``lhs`` / ``rhs`` / ``ratio`` are nullable because a ``partial`` run may have
  no value for a side. ``preconditions`` is NOT NULL: a verdict without the
  preconditions it rests on cannot be interpreted.
* ``outcome`` and ``verdict`` carry CHECKs because the plan fixes both sets.
  ``service``, ``check_name`` and ``unavailable_reason`` do not, so a new
  service, check or reason needs no migration.
* Neither table has a ``tenant_id``. Both describe coord's own serving build,
  and coord serves them to the system tenant only (plan Phase 9).

Retention (180 d samples, 400 d self-tests) is coord's sweep, not the
database's.

Posture
=======

* Two new tables and no ``ALTER`` of an existing one, so nothing another
  session reads is locked.
* ``CREATE ... IF NOT EXISTS`` / ``COMMENT ON`` in one transaction, so a failed
  apply rolls back whole. ``IF NOT EXISTS`` matches on NAME only; the companion
  test asserts every type.
* ``downgrade()`` drops both tables, their indexes with them. The rows do not
  come back.
* Hand-authored; ``alembic revision --autogenerate`` was not run.
* Grants: none here. ``coordrls_01``'s ``ALTER DEFAULT PRIVILEGES`` covers the
  tables and the bigserial sequences; the companion test asserts it. So both
  tenant roles can read and write these tables, and with no ``tenant_id`` no
  row policy narrows that: the system-tenant restriction is coord's code alone.
  The grants stay because the Phase 9 read may run in the caller's scope, where
  a revoke would turn it into a ``42501``.
* Every SQL string is a static literal and there is no ``op.get_bind()`` read.

A re-point is three coupled edits: ``down_revision``, the ``Revises:`` line
below, and ``_PARENT_REVISION_ID`` in
``tests/test_servlag_01_serving_lag_samples_migration.py``.

Revision ID: servlag_01_coord_serving_lag_samples
Revises: coord_ci_runs_head_sha_idx_02
Create Date: 2027-01-01

"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "servlag_01_coord_serving_lag_samples"
down_revision: str | None = "coord_ci_runs_head_sha_idx_02"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create the serving-lag samples and the self-test record."""
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.serving_lag_samples (
            id                  bigserial    PRIMARY KEY,
            observed_at         timestamptz  NOT NULL DEFAULT now(),
            service             text         NOT NULL,
            outcome             text         NOT NULL,
            unavailable_reason  text,
            serving_sha         text,
            main_sha            text,
            lag_commits         integer,
            lag_age_secs        bigint,
            serving_age_secs    bigint,
            build_id            text,
            CONSTRAINT serving_lag_samples_outcome_check CHECK (
                outcome IN ('measured', 'unavailable')
            )
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_serving_lag_samples_service_observed
            ON coord.serving_lag_samples (service, observed_at DESC)
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.serving_lag_samples IS
        'One row per tick of the coord serving-lag watcher. Population of lag_commits: all commits in serving..main (git rev-list --count), with no path filter. An unavailable tick is stored as a coverage gap.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.serving_lag_samples.lag_commits IS
        'All commits in serving_sha..main_sha (git rev-list --count), with no path filter. NULL means UNKNOWN, never zero lag.'
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.propagation_self_tests (
            id             bigserial         PRIMARY KEY,
            check_name     text              NOT NULL,
            window_start   timestamptz       NOT NULL,
            window_end     timestamptz       NOT NULL,
            verdict        text              NOT NULL,
            lhs            double precision,
            rhs            double precision,
            ratio          double precision,
            preconditions  jsonb             NOT NULL,
            computed_at    timestamptz       NOT NULL DEFAULT now(),
            CONSTRAINT propagation_self_tests_verdict_check CHECK (
                verdict IN ('holds', 'violated', 'partial')
            )
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_propagation_self_tests_check_window
            ON coord.propagation_self_tests (check_name, window_end DESC)
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.propagation_self_tests IS
        'One row per run of a propagation identity check. Both sides count one population: all commits in serving..main (git rev-list --count). A failed precondition makes the verdict partial, never violated.'
        """
    )


def downgrade() -> None:
    """Drop both tables; their indexes and constraints go with them."""
    op.execute("DROP TABLE IF EXISTS coord.propagation_self_tests")
    op.execute("DROP TABLE IF EXISTS coord.serving_lag_samples")
