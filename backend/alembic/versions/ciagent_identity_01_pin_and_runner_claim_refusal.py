"""coord.ci_host_agents identity pin; coord.computer_services refused runner claims

Revision ID: ciagent_identity_01
Revises: overview_09_spend_connectors
Create Date: 2026-12-08

Phase 1 of plan
``2026-12-08-a-ci-agent-can-claim-another-hosts-identity-and-runners-and-no-door-retires-a-computer``.

coord authors **zero** DDL (served policy ``production-and-cost``
``alembic-sole-authorship``), so the columns coord's Phases 2-4 read and write
land here, in qontinui-web, and must be applied to the serving database before
any of those phases starts. The plan's Done-when is
``coord_query_schema_object`` reading ``coord.ci_host_agents.identity_hash`` on
the serving database, not the merge; its Arming line reads all four columns
the same way. Hand-authored; ``alembic revision --autogenerate`` was not run
and is never run against ``coord.*``. Pure DDL, no app imports.

Nothing in coord writes or reads these columns yet. Every behaviour described
below and in the column comments is the PLAN's, as it stood at authoring, and
is attributed to the plan rather than stated as coord fact.

What it adds
============

``coord.ci_host_agents`` (plan D1, the identity pin):

* ``identity_hash TEXT NULL`` -- the computer identity the agent is pinned to:
  the lowercase hex HMAC-SHA256 that ``coord.computers.identity_hash`` stores
  for a machine. Per plan D1 coord writes it at enrolment, from the identity
  the enrolling host agent presents, and refuses any computer report that
  carries another identity, or that comes from an agent with none.
  ``ck_ci_host_agents_identity_hash`` is the pattern of
  ``ck_computers_identity_hash`` (``coord_computers_01``), so a pinned value
  is always a value a computer row can hold.
* ``identity_pinned_at TIMESTAMPTZ NULL`` -- when it was pinned.
  ``ck_ci_host_agents_identity_paired`` keeps the two NULL together.
* ``ix_ci_host_agents_tenant_identity`` on ``(tenant_id, identity_hash)``,
  partial over pinned, unrevoked agents: the lookup plan Phase 2's enrolment
  makes for a live agent already holding an identity. NOT unique, because two
  agents of the same host may share an identity (plan Phase 2).

``coord.computer_services`` (plan D2, refused runner claims):

* ``refused_runner_name TEXT NULL`` -- a runner name a CI-agent report claimed
  for the unit and coord refused, kept aside so ``runner_name`` stays NULL and
  no reader keyed on ``runner_name`` attributes the runner to this computer.
* ``runner_claim_refusal TEXT NULL`` -- why: ``no_registration_known``,
  ``declares_no_host``, ``declares_another_host`` or
  ``leased_to_another_host`` (``ck_computer_services_runner_claim_refusal``).
* ``ck_computer_services_refusal_paired`` keeps the name and the reason NULL
  together, and ``ck_computer_services_runner_name_excludes_refused`` refuses
  a row that names its runner as both admitted and refused.

A duty on every writer of ``runner_name``
=========================================

The exclusion CHECK binds every writer: a statement that writes a non-NULL
``runner_name`` must write NULL to ``refused_runner_name`` and
``runner_claim_refusal`` in the same statement, as plan Phase 3 step 2's two
upsert literals are to (the runner door's writes NULL to both; the CiAgent
door's writes a refusal only beside a NULL ``runner_name``). coord's services
upsert as it stands before plan Phase 3 writes ``runner_name`` from the report
and leaves both columns alone. So once any refusal is stored, a coord build
that predates the duty fails, whole, every report that sends a non-NULL
``runner_name`` for a unit holding a refusal, until the refusals are cleared.

A precondition written here could not run before coord's automatic rollbacks,
so plan Phase 3 step 0 deploys the duty before anything stores a refusal: its
first PR makes every services upsert keep the duty and stores no refusal, and
its second, which judges claims and stores refusals, opens only once coord is
serving the first. An automatic rollback of the second PR's deploy, or of any
later one, then lands on the first PR's build or a later one, all of which
keep the duty (a rollback of the first PR's own deploy comes before anything
stores a refusal):

* the ECS deployment circuit breaker, enabled with rollback in qontinui-stack
  ``aws/modules/coord/main.tf``, rolls back to the most recent deployment that
  is in a COMPLETED state (the ECS developer guide's rule);
* ``deploy-coord.yml``'s behavioural auto-rollback returns to the task
  definition that was live immediately before the failed deploy (qontinui-coord
  ``048a35dc5``);
* coord's ``deploy_rollback.rs``, armed only by
  ``QONTINUI_DEPLOY_AUTO_ROLLBACK_ARMED=1``, targets the prior artifact.

Overlapping tasks are safe for the same reason: nothing stores a refusal while
the first PR deploys, and every task from the second on keeps the duty. A
rollback by hand past that first PR must clear the stored refusals first,
which leaves rows every CHECK admits::

    UPDATE coord.computer_services
       SET refused_runner_name = NULL, runner_claim_refusal = NULL
     WHERE runner_claim_refusal IS NOT NULL

No backfill -- NULL is a statement
==================================

This revision writes no rows. Every existing agent reads unpinned (both
identity columns NULL): it keeps its heartbeat and JIT authority, and per plan
D1 must re-enrol with an identity before it may report a computer. Every
existing service row reads as recording no refused claim, which is true: no
door has refused one yet. All five CHECKs hold on such rows by construction.

Why every CHECK rides its ADD COLUMN
====================================

Each CHECK is written inline on an ``ADD COLUMN IF NOT EXISTS``, and none as a
table-level ``ADD CONSTRAINT``. Three reasons, the third the deciding one:

1. coord's merge-train migration classifier admits a CHECK inline on an
   ``ADD COLUMN IF NOT EXISTS``, and a table-level ``ADD CONSTRAINT`` only with
   ``NOT VALID``; it rejects a ``DO`` block (a dollar quote) and any DROP on
   the upgrade path, fail-closed. This shape classifies as additive-safe. The
   inline-CHECK admission is one the classifier's own source
   (``crates/coord/src/pr_merge/migration_classifier.rs``, read at
   qontinui-coord ``048a35dc5``) marks as open to tightening, a follow-up of
   plan ``2026-09-14-coord-migration-classifier-rejects-reversible-additive-migrations``,
   so that verdict can change without this file changing.
2. PostgreSQL does not hold a column CHECK to its own column (the SQL standard
   does; PostgreSQL treats column and table CHECKs alike), so each two-column
   CHECK rides the ADD of the last new column it names; its other column is
   added earlier in the same statement or already exists (``runner_name``).
3. ``IF NOT EXISTS`` skips a present column's inline constraints along with the
   column (measured on PostgreSQL 16.16), so every statement of this upgrade
   re-runs as a no-op. That matters here because the index build below COMMITs
   the column DDL before the version is stamped: if the build dies, the next
   run must replay the DDL cleanly. A bare ``ADD CONSTRAINT`` has no ``IF NOT
   EXISTS`` and would fail that retry on the existing name, and its only guard,
   a ``DO`` block, is what the classifier rejects. The same holds after an
   ``alembic stamp`` back to the parent.

The cost is a validation scan of each table's existing rows under the ADD's
ACCESS EXCLUSIVE lock (no rewrite). Both tables are small -- one row per
enrolled CI host agent, one per watched service unit per computer -- and every
new column is NULL there, so each CHECK proves true trivially and is stored
VALIDATED rather than ``NOT VALID``.

Lock posture
============

``SET LOCAL lock_timeout = '3s'`` is the FIRST statement of both ``upgrade()``
and ``downgrade()`` and is never reset inside them, so every lock either one
requests inside its transaction waits at most 3s and then fails, instead of
queueing in front of readers without limit (``env.py`` RESETs
``lock_timeout`` after every applied revision).
The ALTERs take ACCESS EXCLUSIVE on ``coord.ci_host_agents``, which every
CI-agent request authenticates against, and on ``coord.computer_services``,
which every computer report carrying services writes; a nullable ADD with no
default is a catalogue update plus the scan above.

Lock order: both directions take ``coord.ci_host_agents`` before
``coord.computer_services``. Today no coord statement or transaction reads
both tables. The plan's CI-agent report transaction will read the agent row
(plan Phase 2, rule 0) and its leases (plan Phase 3) before it writes the
service rows, and the same order on this side cannot form a cycle with that.
The worst case for a reader queued on ``coord.ci_host_agents`` is about
2 x 3s: up to 3s while the migration waits for it, then up to 3s holding it
while the migration waits for ``coord.computer_services``. A timed-out
attempt rolls back whole and fails its migrate run: the migrator runs
``alembic upgrade head`` once, with no retry. The next ``migrate.yml`` run
retries it: the nightly schedule, a later push to main touching
``backend/alembic/**``, ``backend/pyproject.toml`` or ``backend/poetry.lock``,
or a workflow dispatch (by hand or by coord's gate executor).

The index is built ``CONCURRENTLY IF NOT EXISTS`` inside
``autocommit_block()``, LAST, the posture of ``cihost_01_ci_host_agent_fleet``:
entering the block COMMITs the column DDL, so the build waits on no lock this
revision holds, and the ``SET LOCAL`` above does not reach it. Its waits (for
transactions that can still see the table) are therefore unbounded, but it
takes no lock that blocks a reader or writer of ``coord.ci_host_agents``. A
killed build leaves an INVALID index that ``IF NOT EXISTS`` then keeps, as in
``cihost_01_ci_host_agent_fleet``, and the next run stamps this revision over
it with no signal beyond a server NOTICE (measured on PostgreSQL 16.16). The
classifier admits no statement that could repair or detect it on the upgrade
path (a DROP, a REINDEX, a SELECT on ``pg_index``), so this revision does
neither. The remedy is ``REINDEX INDEX CONCURRENTLY
coord.ix_ci_host_agents_tenant_identity``, run outside a transaction: it builds
a valid replacement and swaps it in under the same name and definition, with
no stamp and no schema change. Do not stamp back to the parent to re-run this
revision once a later revision is applied, because ``upgrade head`` would then
replay every later revision against the serving database. Until the rebuild, plan Phase 2's lookup scans a
table of one row per enrolled agent, which costs time, not correctness.

``down_revision``
=================

The single head on qontinui-web ``origin/main`` when this branch was cut
(``overview_09_spend_connectors``). The parent plan's Phase 7 revision
(``scope`` on ``ci_host_agents`` and ``ci_enrol_codes``) touches the same
table and may land first; whichever lands second re-points the token below
AND the ``Revises:`` line above at the merged head. Do not author an
``alembic merge`` revision.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "ciagent_identity_01"
down_revision: str | Sequence[str] | None = "overview_09_spend_connectors"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Pin columns on ci_host_agents, refusal columns on computer_services, then the index."""
    # First statement: every lock this transaction requests is bounded.
    op.execute("SET LOCAL lock_timeout = '3s'")

    # 1. The identity pin. The paired CHECK rides the later column of its pair.
    op.execute(
        """
        ALTER TABLE coord.ci_host_agents
            ADD COLUMN IF NOT EXISTS identity_hash TEXT NULL
                CONSTRAINT ck_ci_host_agents_identity_hash
                CHECK (identity_hash IS NULL OR identity_hash ~ '^[0-9a-f]{64}$'),
            ADD COLUMN IF NOT EXISTS identity_pinned_at TIMESTAMPTZ NULL
                CONSTRAINT ck_ci_host_agents_identity_paired
                CHECK ((identity_hash IS NULL) = (identity_pinned_at IS NULL))
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_host_agents.identity_hash IS
            'The computer identity this CI host agent is pinned to: the lowercase hex HMAC-SHA256 that coord.computers.identity_hash stores for a machine, under the same pattern as ck_computers_identity_hash. Per plan 2026-12-08-a-ci-agent-can-claim-another-hosts-identity-and-runners-and-no-door-retires-a-computer D1 it is written at enrolment, from the identity the enrolling host agent presents, and every computer report from this agent must carry it. NULL = the agent is not pinned (enrolled without an identity); per D1, once plan Phase 2 is deployed, such an agent may report no computer. NULL is never a wildcard for any identity.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.ci_host_agents.identity_pinned_at IS
            'When identity_hash was pinned. NULL exactly when identity_hash is NULL (ck_ci_host_agents_identity_paired).'
        """
    )

    # 2. Refused runner claims, under the lock_timeout set at the top. The
    # exclusion CHECK names the existing runner_name and rides the first new
    # column; the paired CHECK rides the later column of its pair.
    op.execute(
        """
        ALTER TABLE coord.computer_services
            ADD COLUMN IF NOT EXISTS refused_runner_name TEXT NULL
                CONSTRAINT ck_computer_services_runner_name_excludes_refused
                CHECK (runner_name IS NULL OR refused_runner_name IS NULL),
            ADD COLUMN IF NOT EXISTS runner_claim_refusal TEXT NULL
                CONSTRAINT ck_computer_services_runner_claim_refusal
                CHECK (runner_claim_refusal IN ('no_registration_known',
                                                'declares_no_host',
                                                'declares_another_host',
                                                'leased_to_another_host'))
                CONSTRAINT ck_computer_services_refusal_paired
                CHECK ((refused_runner_name IS NULL) = (runner_claim_refusal IS NULL))
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.computer_services.refused_runner_name IS
            'A runner name a CI-agent computer report claimed for this unit and coord refused, per plan 2026-12-08-a-ci-agent-can-claim-another-hosts-identity-and-runners-and-no-door-retires-a-computer D2: the effective name of the claim (its runner_name, else the name parsed out of its unit). Kept aside so runner_name stays NULL and no reader keyed on runner_name attributes the runner to this computer. NULL = no refused claim on this row. Never set together with a non-NULL runner_name (ck_computer_services_runner_name_excludes_refused): every statement that writes a non-NULL runner_name must write NULL here and in runner_claim_refusal, as both upsert literals of plan Phase 3 step 2 are to. Plan Phase 3 step 0 deploys that duty before anything stores a refusal, so an automatic coord rollback lands on a build that keeps it; a rollback by hand past that first deploy must clear the stored refusals first.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.computer_services.runner_claim_refusal IS
            'Why refused_runner_name was refused: no_registration_known, declares_no_host, declares_another_host or leased_to_another_host (ck_computer_services_runner_claim_refusal). NULL exactly when refused_runner_name is NULL (ck_computer_services_refusal_paired).'
        """
    )

    # 3. The pinned-identity lookup, CONCURRENTLY and last: entering the block
    # COMMITs the DDL above, so the build waits on no lock this revision holds.
    with op.get_context().autocommit_block():
        op.execute(
            "CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_ci_host_agents_tenant_identity "
            "ON coord.ci_host_agents (tenant_id, identity_hash) "
            "WHERE identity_hash IS NOT NULL AND revoked_at IS NULL"
        )


def downgrade() -> None:
    """Exact reverse of upgrade: the index, the five CHECKs, the four columns.

    Data lost: every identity pin (each pinned agent reads unpinned again and,
    once plan Phase 2 is live, must re-enrol before it may report a computer)
    and every stored refusal (re-judged at each report once plan Phase 3 is
    live). Nothing else on either table is touched.
    """
    op.execute("SET LOCAL lock_timeout = '3s'")
    # Plain, in-transaction, and first, so coord.ci_host_agents is locked
    # before coord.computer_services, as in upgrade. A concurrent drop would
    # commit on its own and wait unbounded.
    op.execute("DROP INDEX IF EXISTS coord.ix_ci_host_agents_tenant_identity")
    op.execute(
        """
        ALTER TABLE coord.ci_host_agents
            DROP CONSTRAINT IF EXISTS ck_ci_host_agents_identity_paired,
            DROP CONSTRAINT IF EXISTS ck_ci_host_agents_identity_hash,
            DROP COLUMN IF EXISTS identity_pinned_at,
            DROP COLUMN IF EXISTS identity_hash
        """
    )
    op.execute(
        """
        ALTER TABLE coord.computer_services
            DROP CONSTRAINT IF EXISTS ck_computer_services_refusal_paired,
            DROP CONSTRAINT IF EXISTS ck_computer_services_runner_claim_refusal,
            DROP CONSTRAINT IF EXISTS ck_computer_services_runner_name_excludes_refused,
            DROP COLUMN IF EXISTS runner_claim_refusal,
            DROP COLUMN IF EXISTS refused_runner_name
        """
    )
