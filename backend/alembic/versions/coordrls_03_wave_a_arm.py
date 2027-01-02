"""coordrls 03 — arm wave A row-level security, and refuse a tenant re-tenanting a finding

Revision ID: coordrls_03_wave_a_arm
Revises: overlord_06_label_written
Create Date: 2026-12-21

Phase 5 (arm half) of plan
``2026-10-15-coord-tenant-isolation-has-no-database-enforcement``: review
recommendation R10, claim ``r10-database-tenant-isolation`` of
``domain_spec/coord-review-2026-10``. ``coordrls_02_wave_a_stage`` put wave A's
real per-command policies in place ``TO coord_tenant_preflight`` only and let
``coord_tenant`` through a ``USING (true)`` pass-through. This revision ARMS
them: enforcement for coord's tenant checkouts begins at each table's commit.

What it does, per table
=======================

For each wave-A table — ``coord.sessions``, ``memory_records``, ``memories``,
``memory_jobs``, ``memory_links``, ``memory_observations``,
``memory_anchor_observations``, ``work_units`` and ``findings`` — in ONE
transaction of its own (plan D7), under ``SET LOCAL lock_timeout = '3s'``:

1. ``ALTER POLICY … TO coord_tenant, coord_tenant_preflight`` on each of the
   four shape policies (``coord_tenant_select`` / ``_insert`` / ``_update`` /
   ``_delete``). Their predicates are unchanged — ``coordrls_02`` wrote them,
   and coord's canary measured them on production data under the preview role.
2. ``DROP POLICY IF EXISTS coord_tenant_stage``. The pass-through goes in the
   SAME transaction as the widening, so no instant exists in which
   ``coord_tenant`` meets row-level security with no policy (default deny) or
   both the pass-through and the real policies (permissive policies are OR-ed:
   the pass-through would admit everything).

Both steps are idempotent, so a migrator retry after a lock timeout resumes.

The re-tenant guard on ``coord.findings`` (finding ``0c3afdb7``)
=================================================================

``findings`` is ``tenant_or_column``: its ``FOR UPDATE USING`` admits another
tenant's ``fleet-infra`` row, and its ``WITH CHECK`` is strict. ``WITH CHECK``
sees only the NEW row, so under ``Tenant(A)``::

    UPDATE coord.findings SET tenant_id = '<A>'
     WHERE scope = 'fleet-infra' AND tenant_id = '<B>'

passes both and takes B's broadcast over. Staged that was moot (the pass-through
admitted every write); armed it is a cross-tenant write. So, in ``findings``'
own arm transaction and before its policies widen, a ``BEFORE UPDATE OF
tenant_id`` trigger refuses any change of ``tenant_id`` made by a role the
policies bind with ``42501`` (``insufficient_privilege``) — the same SQLSTATE a policy
refusal raises, so a caller cannot tell the two apart and needs no new branch.

Why a trigger and not ``REVOKE UPDATE (tenant_id)``: a column REVOKE removes
nothing from a role that holds table-level ``UPDATE`` (column privileges only
add), so it would mean revoking table ``UPDATE`` and re-granting every other
column — which every later ``ADD COLUMN`` would silently miss. The guard keys
on ``row_security_active(TG_RELID)`` — true exactly when the policies bind the
current user, so it covers both tenant roles and any role a later wave puts
under them, and is false for the owner (no table is FORCEd), a superuser and
a ``BYPASSRLS`` role. The owner — coord's ``System`` scope, web, alembic — can
still correct a row's tenant. ``BEFORE UPDATE OF tenant_id`` fires for every
statement that names the column as a target: a plain ``UPDATE``,
``INSERT … ON CONFLICT DO UPDATE`` and a ``MERGE`` update action.

What changes for whom
=====================

coord's pool assumes ``coord_tenant`` for tenant checkouts at the ``assume``
rung, so those now see and write only their own tenant's rows (plus
``fleet-infra`` findings to read). The owner is still not subject to any policy
(no table is FORCEd, plan D1), so web's own access and coord's ``System``
checkouts are unchanged.

Trigger (plan Phase 5 "Arm trigger")
====================================

- the staged canary clean for 72 h: ``coord.rls_canary_runs`` read on Nilan
  2026-12-21T16:20Z — 72 rows in the last 72 h, largest gap 1h00m, leaks 0,
  positive-control failures 0, ``tables_conclusive`` 7 of 7 non-empty, rung
  ``assume`` (the query and its output are in the PR body);
- the pre-flight under ``--role coord_tenant_preflight`` with every
  ``plan_shift`` justified or indexed. This half is read before this PR lands.

Downgrade (= re-staging, the per-table reversal)
================================================

Per table, in ONE transaction of its own: re-create the pass-through, narrow
each shape policy back to ``coord_tenant_preflight`` and, on ``findings``, drop
the guard and its function. The single transaction is the guarantee: no other
session ever sees the table with neither the pass-through nor a policy.

Landing
=======

coord's fail-closed migration classifier allowlists none of ``ALTER POLICY``,
``DROP POLICY``, ``CREATE FUNCTION``, ``CREATE TRIGGER`` or a dollar-quoted
body, so the PR is escalate-path-matched
and is cleared through ``coord_submit_escalate_evidence`` once ``Migration
Reversal Gate`` is green (plan D7).

Chains off ``overlord_06_label_written``
========================================

That was the single alembic head on ``origin/main`` at ``51e1daa02``
(``ScriptDirectory.get_heads()`` returned exactly one). If another revision
lands first, re-point ``down_revision``, the ``Revises:`` header above and
``_PARENT_REVISION_ID`` in the companion test together. No ``alembic merge``.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "coordrls_03_wave_a_arm"
down_revision: str | Sequence[str] | None = "overlord_06_label_written"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


PREFLIGHT_ROLE = "coord_tenant_preflight"
TENANT_ROLE = "coord_tenant"
ARMED_ROLES = f"{TENANT_ROLE}, {PREFLIGHT_ROLE}"

#: Wave A — the same nine tables, in the same order, as ``coordrls_02``.
WAVE_A: tuple[str, ...] = (
    "coord.sessions",
    "coord.memory_records",
    "coord.memories",
    "coord.memory_jobs",
    "coord.memory_links",
    "coord.memory_observations",
    "coord.memory_anchor_observations",
    "coord.work_units",
    "coord.findings",
)

SHAPE_POLICIES: tuple[str, ...] = (
    "coord_tenant_select",
    "coord_tenant_insert",
    "coord_tenant_update",
    "coord_tenant_delete",
)
STAGE_POLICY = "coord_tenant_stage"

FINDINGS = "coord.findings"
RETENANT_FUNCTION = "coord.findings_refuse_retenant"
RETENANT_TRIGGER = "findings_refuse_retenant"


def retenant_guard_statements() -> tuple[str, ...]:
    """The guard's function and trigger (finding ``0c3afdb7``)."""
    return (
        f"""CREATE OR REPLACE FUNCTION {RETENANT_FUNCTION}() RETURNS trigger
LANGUAGE plpgsql AS $guard$
BEGIN
    IF row_security_active(TG_RELID) THEN
        RAISE EXCEPTION 'a tenant-scoped checkout may not change coord.findings.tenant_id'
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
END
$guard$""",
        f"DROP TRIGGER IF EXISTS {RETENANT_TRIGGER} ON {FINDINGS}",
        f"CREATE TRIGGER {RETENANT_TRIGGER} BEFORE UPDATE OF tenant_id ON {FINDINGS} "
        "FOR EACH ROW WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id) "
        f"EXECUTE FUNCTION {RETENANT_FUNCTION}()",
    )


def arm_table_sql(table: str) -> str:
    """One table's arming as one transaction of its own (plan D7)."""
    steps = ["BEGIN", "SET LOCAL lock_timeout = '3s'"]
    if table == FINDINGS:
        # Take the strongest lock first: CREATE TRIGGER alone would take SHARE
        # ROW EXCLUSIVE and the ALTER POLICY below would then upgrade it, which
        # can deadlock with a concurrent read-then-write transaction. The guard
        # lands before the policies widen, in the same commit.
        steps.append(f"LOCK TABLE {FINDINGS} IN ACCESS EXCLUSIVE MODE")
        steps += retenant_guard_statements()
    steps += [
        f"ALTER POLICY {name} ON {table} TO {ARMED_ROLES}" for name in SHAPE_POLICIES
    ]
    steps += [f"DROP POLICY IF EXISTS {STAGE_POLICY} ON {table}", "COMMIT"]
    return "; ".join(steps)


def restage_table_sql(table: str) -> str:
    """One table's reversal as one transaction: the pass-through first."""
    steps = [
        "BEGIN",
        "SET LOCAL lock_timeout = '3s'",
        f"DROP POLICY IF EXISTS {STAGE_POLICY} ON {table}",
        f"CREATE POLICY {STAGE_POLICY} ON {table} AS PERMISSIVE "
        f"FOR ALL TO {TENANT_ROLE} USING (true) WITH CHECK (true)",
        *(
            f"ALTER POLICY {name} ON {table} TO {PREFLIGHT_ROLE}"
            for name in SHAPE_POLICIES
        ),
    ]
    if table == FINDINGS:
        steps += [
            f"DROP TRIGGER IF EXISTS {RETENANT_TRIGGER} ON {FINDINGS}",
            f"DROP FUNCTION IF EXISTS {RETENANT_FUNCTION}()",
        ]
    steps.append("COMMIT")
    return "; ".join(steps)


def upgrade() -> None:
    """Arm wave A table by table."""
    # Each table's AccessExclusiveLock lasts only its own transaction; entering
    # the block commits the batch so far.
    with op.get_context().autocommit_block():
        for table in WAVE_A:
            op.execute(arm_table_sql(table))


def downgrade() -> None:
    """Re-stage wave A table by table."""
    with op.get_context().autocommit_block():
        for table in reversed(WAVE_A):
            op.execute(restage_table_sql(table))
