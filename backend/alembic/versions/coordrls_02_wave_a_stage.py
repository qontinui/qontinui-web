"""coordrls 02 — stage wave A row-level security policies, and the canary ledger

Revision ID: coordrls_02_wave_a_stage
Revises: livehead_01
Create Date: 2026-12-10

Phase 5 (stage half) of plan
``2026-10-15-coord-tenant-isolation-has-no-database-enforcement``: review
recommendation R10, claim ``r10-database-tenant-isolation`` of
``domain_spec/coord-review-2026-10``. ``coordrls_01`` created the
``coord_tenant`` and ``coord_tenant_preflight`` roles and granted them coord's
tenant-path privileges; this revision puts wave A's real policies in place for
the PREVIEW role only, and changes nothing any tenant sees.

What it does, per table
=======================

For each wave-A table — ``coord.sessions``, ``memory_records``, ``memories``,
``memory_jobs``, ``memory_links``, ``memory_observations``,
``memory_anchor_observations``, ``work_units`` and ``findings`` — in ONE
transaction of its own (plan D7):

1. ``SET LOCAL lock_timeout = '3s'``. Every step takes an
   ``AccessExclusiveLock`` on the table (plan fact 14); the bound keeps a busy
   table from queueing every reader behind this revision.
2. Four per-command policies ``TO coord_tenant_preflight`` (plan D5: never one
   ``FOR ALL`` policy, because a widened ``USING`` would then govern ``DELETE``,
   which has no ``WITH CHECK`` — plan fact 16):
   ``coord_tenant_select`` (``FOR SELECT USING``), ``coord_tenant_insert``
   (``FOR INSERT WITH CHECK``), ``coord_tenant_update`` (``FOR UPDATE USING`` /
   ``WITH CHECK``) and ``coord_tenant_delete`` (``FOR DELETE USING``).
3. The pass-through ``coord_tenant_stage``:
   ``FOR ALL TO coord_tenant USING (true) WITH CHECK (true)``. A constant
   ``true`` qual is folded away, so tenant traffic reads and writes exactly as
   it does today.
4. ``ALTER TABLE … ENABLE ROW LEVEL SECURITY``, last, in the same transaction
   as the policies: a role with row-level security on and no applicable policy
   reads nothing (default deny), so enabling before the ``coord_tenant`` policy
   exists would open that window (plan D5).

Each step is idempotent (``DROP POLICY IF EXISTS`` before every
``CREATE POLICY``, in the same transaction), so a migrator retry after a lock
timeout resumes rather than failing on the tables already done. A table whose
transaction fails is rolled back whole: it is left with neither a policy nor
row-level security, never with one and not the other.

The tenant predicate is written inline in every policy — coord has no SQL
functions, and an inline STABLE expression is index-usable (plan D5)::

    tenant_id = NULLIF(current_setting('coord.tenant_id', true), '')::uuid

An unset or empty GUC compares ``tenant_id`` with NULL, which is never true, so
an unscoped preview checkout sees no rows rather than every row.

The shapes (plan D5)
====================

``strict``
    Every command is ``tenant_id = <tenant>``. Every table but ``findings``.
``tenant_or_column`` — ``findings``
    ``FOR SELECT USING ((tenant_id = <tenant>) OR scope = 'fleet-infra')``: a
    ``fleet-infra`` finding is an operational broadcast every tenant reads
    (``FINDING_SCOPES`` and the read rule in qontinui-coord
    ``crates/coord/src/findings.rs``). ``FOR UPDATE USING`` is widened the same
    way and its ``WITH CHECK`` is strict, so an update of another tenant's
    ``fleet-infra`` row errors loudly rather than silently doing nothing.
    ``INSERT`` and ``DELETE`` are strict.

What changes for whom
=====================

Nothing for any connection that exists today. Every coord, web and alembic
connection is the OWNER of these tables, and no table is FORCEd
(plan D1), so the owner is not subject to any policy. ``coord_tenant`` —
which coord's pool assumes for tenant checkouts at the ``assume`` rung — meets
only the pass-through. Only ``coord_tenant_preflight``, which nothing but the
pre-flight and the canary assume, is filtered.

Arming is a separate revision (``coordrls_03``, its own trigger): it widens each
real policy to ``TO coord_tenant, coord_tenant_preflight`` and drops
``coord_tenant_stage``.

``coord.rls_canary_runs``
=========================

The ledger coord's hourly canary (plan D6) writes: one row per run, with the
effective fleet rung and per-run counts. ``detail`` holds table names and
counts only, never row values. It is ``system_only``: global, written by a
``System`` leader worker. ``coordrls_01``'s ``ALTER DEFAULT PRIVILEGES`` grants
every table and sequence the migrating role creates in ``coord`` to both tenant
roles, so this revision explicitly revokes everything on the table AND its
``id`` sequence from both, and a tenant-scoped checkout that touches it fails
loudly (``42501``).

Downgrade
=========

Per table, in its own transaction: ``DISABLE ROW LEVEL SECURITY`` first, then
drop the five policies — disabling first means no instant exists in which the
table has row-level security on and no ``coord_tenant`` policy. Then the ledger
is dropped. The roles and their grants are ``coordrls_01``'s.

Landing
=======

coord's migration classifier rejects ``CREATE POLICY``, ``ENABLE ROW LEVEL
SECURITY`` and ``REVOKE``, so the PR is escalate-path-matched and is cleared
through ``coord_submit_escalate_evidence`` once ``Migration Reversal Gate`` is
green (plan D7).

Chains off ``livehead_01``
==========================

That was the single local alembic head on ``origin/main`` at ``aac3e4dc7``
(``poetry run alembic heads`` printed exactly one). If another revision lands
first, re-point ``down_revision``, the ``Revises:`` header above and
``_PARENT_REVISION_ID`` in the companion test together. No ``alembic merge``.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "coordrls_02_wave_a_stage"
down_revision: str | Sequence[str] | None = "livehead_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


#: The role the real policies apply to while staged, and the role the
#: pass-through admits.
PREFLIGHT_ROLE = "coord_tenant_preflight"
TENANT_ROLE = "coord_tenant"

#: The tenant a checkout is scoped to, inline (plan D5's ``coord_tenant()``).
TENANT_EXPR = "NULLIF(current_setting('coord.tenant_id', true), '')::uuid"
STRICT = f"tenant_id = {TENANT_EXPR}"
#: ``findings``' widened read arm (``tenant_or_column``).
FINDINGS_WIDENED = f"(tenant_id = {TENANT_EXPR}) OR scope = 'fleet-infra'"

#: Wave A, and each table's shape.
WAVE_A: tuple[tuple[str, str], ...] = (
    ("coord.sessions", "strict"),
    ("coord.memory_records", "strict"),
    ("coord.memories", "strict"),
    ("coord.memory_jobs", "strict"),
    ("coord.memory_links", "strict"),
    ("coord.memory_observations", "strict"),
    ("coord.memory_anchor_observations", "strict"),
    ("coord.work_units", "strict"),
    ("coord.findings", "tenant_or_column"),
)

#: The four per-command policies, then the pass-through.
SHAPE_POLICIES: tuple[str, ...] = (
    "coord_tenant_select",
    "coord_tenant_insert",
    "coord_tenant_update",
    "coord_tenant_delete",
)
STAGE_POLICY = "coord_tenant_stage"
ALL_POLICIES: tuple[str, ...] = (*SHAPE_POLICIES, STAGE_POLICY)

CANARY_TABLE = "coord.rls_canary_runs"
CANARY_SEQUENCE = "coord.rls_canary_runs_id_seq"


def _read_arm(shape: str) -> str:
    """The ``USING`` of SELECT and UPDATE for ``shape``."""
    if shape == "strict":
        return STRICT
    if shape == "tenant_or_column":
        return FINDINGS_WIDENED
    raise ValueError(f"unknown shape {shape!r}")


def policy_statements(table: str, shape: str) -> tuple[str, ...]:
    """``table``'s five ``CREATE POLICY`` statements for ``shape``, staged."""
    read = _read_arm(shape)
    to = PREFLIGHT_ROLE
    return (
        f"CREATE POLICY coord_tenant_select ON {table} AS PERMISSIVE "
        f"FOR SELECT TO {to} USING ({read})",
        f"CREATE POLICY coord_tenant_insert ON {table} AS PERMISSIVE "
        f"FOR INSERT TO {to} WITH CHECK ({STRICT})",
        f"CREATE POLICY coord_tenant_update ON {table} AS PERMISSIVE "
        f"FOR UPDATE TO {to} USING ({read}) WITH CHECK ({STRICT})",
        f"CREATE POLICY coord_tenant_delete ON {table} AS PERMISSIVE "
        f"FOR DELETE TO {to} USING ({STRICT})",
        f"CREATE POLICY {STAGE_POLICY} ON {table} AS PERMISSIVE "
        f"FOR ALL TO {TENANT_ROLE} USING (true) WITH CHECK (true)",
    )


def _drop_policies(table: str) -> list[str]:
    return [f"DROP POLICY IF EXISTS {name} ON {table}" for name in ALL_POLICIES]


def stage_table_sql(table: str, shape: str) -> str:
    """One table's staging as one transaction of its own (plan D7)."""
    steps = [
        "BEGIN",
        "SET LOCAL lock_timeout = '3s'",
        *_drop_policies(table),
        *policy_statements(table, shape),
        f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY",
        "COMMIT",
    ]
    return "; ".join(steps)


def unstage_table_sql(table: str) -> str:
    """One table's reversal as one transaction: DISABLE first, then the policies."""
    steps = [
        "BEGIN",
        "SET LOCAL lock_timeout = '3s'",
        f"ALTER TABLE {table} DISABLE ROW LEVEL SECURITY",
        *_drop_policies(table),
        "COMMIT",
    ]
    return "; ".join(steps)


def upgrade() -> None:
    """Add the canary ledger, then stage wave A table by table."""
    # Bound every lock wait in the batch transaction. The CREATE TABLE locks
    # only the new table, which no other session can see before the commit.
    op.execute("SET LOCAL lock_timeout = '3s'")

    op.execute(
        f"""
        CREATE TABLE IF NOT EXISTS {CANARY_TABLE} (
            id                        bigserial   PRIMARY KEY,
            ran_at                    timestamptz NOT NULL DEFAULT now(),
            fleet_min_level           text        NOT NULL,
            tables_expected           integer     NOT NULL,
            tables_nonempty           integer     NOT NULL,
            tables_conclusive         integer     NOT NULL,
            leaks                     integer     NOT NULL,
            positive_control_failures integer     NOT NULL,
            inconclusive              integer     NOT NULL,
            detail                    jsonb       NOT NULL DEFAULT '{{}}'::jsonb
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS rls_canary_runs_ran_at_idx "
        f"ON {CANARY_TABLE} (ran_at DESC)"
    )
    op.execute(
        f"""
        COMMENT ON TABLE {CANARY_TABLE} IS
            'One row per run of coord''s row-level-security canary (plan '
            '2026-10-15-coord-tenant-isolation-has-no-database-enforcement, D6): '
            'the effective fleet rung and the run''s counts. detail holds table '
            'names and counts only, never row values. system_only: the tenant '
            'roles hold no privilege on it.'
        """
    )
    # system_only: coordrls_01's ALTER DEFAULT PRIVILEGES granted the new
    # table and its sequence to both tenant roles at CREATE; take that back.
    roles = f"{TENANT_ROLE}, {PREFLIGHT_ROLE}"
    op.execute(f"REVOKE ALL ON TABLE {CANARY_TABLE} FROM {roles}")
    op.execute(f"REVOKE ALL ON SEQUENCE {CANARY_SEQUENCE} FROM {roles}")

    # Each table's AccessExclusiveLock lasts only its own transaction, not the
    # rest of the deploy batch; entering the block commits the batch so far.
    with op.get_context().autocommit_block():
        for table, shape in WAVE_A:
            op.execute(stage_table_sql(table, shape))


def downgrade() -> None:
    """Un-stage wave A table by table, then drop the canary ledger."""
    # Every step is its own transaction, so the 3s lock bound never leaks into
    # the batch transaction alembic reopens for the revisions downgraded next.
    with op.get_context().autocommit_block():
        for table, _shape in reversed(WAVE_A):
            op.execute(unstage_table_sql(table))
        op.execute(
            f"BEGIN; SET LOCAL lock_timeout = '3s'; "
            f"DROP TABLE IF EXISTS {CANARY_TABLE}; COMMIT"
        )
