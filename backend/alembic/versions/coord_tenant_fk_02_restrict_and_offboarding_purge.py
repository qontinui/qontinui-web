"""coord: deleting a tenant RESTRICTs on four tables, with an explicit offboarding purge.

Revises: launch_budget_02_session_window

Plan ``2026-12-02-tenant-delete-restricts-on-four-coord-tables-with-an-offboarding-purge``,
implementing the decision recorded in coord finding
``5f6d8998-df2c-4308-880a-454132b7ebd8`` (agent question ``d7221452``, option 1).

Why
===

Four ``tenant_id`` keys to ``coord.tenants`` are ``ON DELETE SET NULL`` on a
column ``coord_tenant_id_not_null`` made ``NOT NULL``:

=====================  ==================================
Table                  Key
=====================  ==================================
``agent_logs``         ``agent_logs_tenant_id_fkey``
``agent_questions``    ``agent_questions_tenant_id_fkey``
``agent_worktrees``    ``agent_worktrees_tenant_id_fkey``
``memories``           ``memories_tenant_id_fkey``
=====================  ==================================

That action can never run: deleting a tenant that owns a row in any of them
fails with a ``not_null_violation`` raised from inside the RI trigger. They are
the only SET NULL tenant keys on a NOT NULL column (measured on a fresh
database at ``launch_budget_02_session_window`` by reading ``pg_constraint``
``confdeltype = 'n'`` keys to ``coord.tenants`` joined to
``pg_attribute.attnotnull``: seven others are SET NULL, all on nullable
columns). The decision re-points all
four to ``ON DELETE RESTRICT`` — it loses nothing and keeps every later choice
open, where CASCADE would silently destroy history — and adds an explicit
offboarding step that removes a tenant's rows from these tables before the
tenant row is deleted. ``coord.devices``, ``coord.sessions``,
``coord.memory_records`` and ``coord.memory_links`` already RESTRICT.

Re-pointing the keys
====================

``coord.agent_logs`` holds millions of rows, so this is the
``coord_tenant_fk_01`` idiom: everything runs in an ``autocommit_block`` (alembic
runs every revision of one upgrade in ONE transaction, and inside it every
lock would be held to the end of the batch), under a session-level
``lock_timeout`` of 3s reset in a ``finally``. Per table, and only for the
expected shape:

1. ``ALTER TABLE ... DROP CONSTRAINT k, ADD CONSTRAINT k ... ON DELETE RESTRICT
   NOT VALID`` — ONE statement, so there is no instant without a key and no
   instant with two. ``NOT VALID`` means no scan; the new key already enforces
   new rows and already refuses a tenant delete (an action applies whether or
   not the key is validated).
2. ``VALIDATE CONSTRAINT k`` in its own transaction, scanning under SHARE
   UPDATE EXCLUSIVE, which blocks neither reads nor writes. When the replaced
   key was itself validated (the measured state everywhere), every row already
   satisfied it, so this cannot fail. Where the replaced key was ``NOT VALID``,
   or there was no key, an orphan row fails it: the key is then left RESTRICT
   ``NOT VALID`` (still enforcing new rows), and the retry validates it once
   the orphan is dealt with.

The swap in step 1 also locks ``coord.tenants`` ACCESS EXCLUSIVE: dropping a
foreign key removes its trigger on the referenced table, where the
``coord_tenant_fk_01`` idiom only ADDED keys (SHARE ROW EXCLUSIVE). The hold is
one catalog-only statement per table, and the wait for it is bounded by the
same 3s ``lock_timeout``; during that window every coord write that FK-checks a
tenant queues behind it. A writer holding the child table while it FK-checks
the tenant can also deadlock against the swap, and PostgreSQL then aborts one
side. Either abort leaves an accepted state below, so the revision is re-run.

The guard reads each key's STRUCTURE from ``pg_constraint`` (the
``lifecycle_02`` guard: referenced table, one column on each side, delete and
update actions, match type, deferrability, validated), never a printed
definition. All four tables are read BEFORE anything is written. Accepted
states, per table:

* the SET NULL key under its expected name, validated or not: re-pointed;
* the RESTRICT key under its expected name left ``NOT VALID`` by an
  interrupted run: validated;
* the RESTRICT key, validated: left alone;
* no tenant key at all (a table that lost it): added ``NOT VALID``, validated.

Anything else — another name, another action, a second key, a multi-column or
deferrable key — refuses the upgrade before it writes. This revision never
measured such a key and does not guess at replacing it.

A ``lock_timeout`` abort is the correct outcome, not something to retry
blindly: something holds a conflicting lock, and every state the revision can
be interrupted in is one of the accepted states above.

The offboarding step
====================

Nothing deletes a tenant in production today: in qontinui-coord every
``DELETE FROM coord.tenants`` is test cleanup (the only tenant route is the
``PATCH`` rename), and qontinui-web does not reach into coord's schema at
runtime (``app/services/coord_identity.py``). So the step is two schema
objects, authored here because alembic is the sole author of ``coord.*`` (the
precedent is ``coord.policy_outcome_counts_apply``). An operator runs them by
hand; a future delete-tenant route calls the same procedure first.

* ``coord.tenant_offboarding_counts(tenant_id)`` — read-only: one row per table
  whose RESTRICT key this revision owns, with the tenant's row count there.
  Run it first; export what it names if the tenant's history is to be kept.
* ``CALL coord.tenant_offboarding_purge(tenant_id, confirm_slug, batch_size)`` —
  deletes the tenant's rows from the four tables in batches of ``batch_size``
  (default 5000), COMMITting between batches so the ``agent_logs`` purge never
  becomes one long transaction. Because it commits, it must be CALLed outside
  an explicit transaction block. It refuses unless ``confirm_slug`` equals the
  tenant's slug, which also refuses an unknown tenant. It does NOT delete the
  tenant row: that stays a separate, explicit ``DELETE``, still guarded by every
  other RESTRICT / NO ACTION key. Rows a live writer adds after the purge make
  that delete refuse again; re-run the purge.

Whether a tenant's history is exported before it is purged is a product
decision this revision does not take. ``EXECUTE`` on both is revoked from
``PUBLIC``.

Downgrade
=========

Re-points the four keys back to ``ON DELETE SET NULL`` with the same idiom
and the same lock bound, then drops the two objects.
"""

import logging
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "coord_tenant_fk_02_restrict_and_offboarding_purge"
down_revision: str | None = "launch_budget_02_session_window"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

logger = logging.getLogger("alembic.runtime.migration")

# The four tables whose tenant key this revision owns. Order is the purge order.
TABLES: tuple[str, ...] = (
    "memories",
    "agent_questions",
    "agent_worktrees",
    "agent_logs",
)

# pg_constraint.confdeltype codes.
_RESTRICT = "r"
_SET_NULL = "n"
_ACTION_SQL = {_RESTRICT: "RESTRICT", _SET_NULL: "SET NULL"}


def key_name(table: str) -> str:
    return f"{table}_tenant_id_fkey"


def _key_clause(table: str, action: str) -> str:
    return (
        f"ADD CONSTRAINT {key_name(table)} FOREIGN KEY (tenant_id) "
        f"REFERENCES coord.tenants(tenant_id) ON DELETE {_ACTION_SQL[action]} "
        f"NOT VALID"
    )


def repoint_sql(table: str, action: str) -> str:
    """Swap the key in ONE statement: no instant with no key or with two."""
    return (
        f"ALTER TABLE coord.{table} "
        f"DROP CONSTRAINT {key_name(table)}, {_key_clause(table, action)}"
    )


def add_sql(table: str, action: str) -> str:
    return f"ALTER TABLE coord.{table} {_key_clause(table, action)}"


def validate_sql(table: str) -> str:
    return f"ALTER TABLE coord.{table} VALIDATE CONSTRAINT {key_name(table)}"


# Every key from the table to coord.tenants, by structure: name, delete action,
# whether its shape is exactly (tenant_id) -> (tenant_id), NO ACTION on update,
# MATCH SIMPLE, not deferrable, and whether it is validated. search_path-free.
_TENANT_KEYS = sa.text(
    """
    SELECT c.conname,
           c.confdeltype::text,
           c.confupdtype = 'a'
             AND NOT c.condeferrable
             AND c.confmatchtype = 's'
             AND array_length(c.conkey, 1) = 1
             AND array_length(c.confkey, 1) = 1
             AND (SELECT a.attname FROM pg_catalog.pg_attribute a
                   WHERE a.attrelid = c.conrelid AND a.attnum = c.conkey[1])
                 = 'tenant_id'
             AND (SELECT a.attname FROM pg_catalog.pg_attribute a
                   WHERE a.attrelid = c.confrelid AND a.attnum = c.confkey[1])
                 = 'tenant_id' AS shape_ok,
           c.convalidated
      FROM pg_catalog.pg_constraint c
     WHERE c.conrelid = to_regclass(:rel)
       AND c.contype = 'f'
       AND c.confrelid = 'coord.tenants'::regclass
    """
)


def _plan_table(
    table: str,
    keys: list[tuple[str, str, bool, bool]],
    target: str,
    source: str,
) -> list[str]:
    """The statements that move ``table``'s key to ``target``, or a refusal.

    ``source`` is the action the key is expected to be moved FROM. A key
    already at ``target`` is finished (validated if needed); a key at
    ``source`` is swapped and validated; no key is added and validated.
    """
    if not keys:
        return [add_sql(table, target), validate_sql(table)]
    if len(keys) == 1:
        name, action, shape_ok, validated = keys[0]
        if name == key_name(table) and shape_ok:
            if action == target:
                return [] if validated else [validate_sql(table)]
            if action == source:
                return [repoint_sql(table, target), validate_sql(table)]
    raise RuntimeError(
        f"coord_tenant_fk_02: coord.{table} carries a tenant key this revision "
        f"never measured: {keys}"
    )


def _move_keys(target: str, source: str) -> None:
    with op.get_context().autocommit_block():
        # Session-level, NOT `SET LOCAL`: there is no transaction in here.
        op.execute("SET lock_timeout = '3s'")
        bind = op.get_bind()
        try:
            # Pre-flight every table before writing anything.
            plans: dict[str, list[str]] = {}
            for table in TABLES:
                rows = bind.execute(_TENANT_KEYS, {"rel": f"coord.{table}"})
                keys = [(r[0], r[1], bool(r[2]), bool(r[3])) for r in rows]
                plans[table] = _plan_table(table, keys, target, source)
            for table, statements in plans.items():
                for statement in statements:
                    # Each autocommits: the swap holds its lock for no scan,
                    # and VALIDATE scans under SHARE UPDATE EXCLUSIVE.
                    op.execute(statement)
                if statements:
                    logger.info(
                        "coord_tenant_fk_02: coord.%s tenant key now ON DELETE %s",
                        table,
                        _ACTION_SQL[target],
                    )
        finally:
            # REQUIRED: the batch transaction outside this block would
            # otherwise inherit the 3s timeout for every later revision.
            op.execute("RESET lock_timeout")


COUNTS_SIGNATURE = "coord.tenant_offboarding_counts(uuid)"
PURGE_SIGNATURE = "coord.tenant_offboarding_purge(uuid, text, integer)"

CREATE_COUNTS_SQL = """
CREATE OR REPLACE FUNCTION coord.tenant_offboarding_counts(p_tenant_id uuid)
RETURNS TABLE (table_name text, row_count bigint)
LANGUAGE sql
STABLE
SET search_path = pg_catalog, coord
AS $fn$
    SELECT 'memories'::text, count(*) FROM coord.memories
     WHERE tenant_id = p_tenant_id
    UNION ALL
    SELECT 'agent_questions'::text, count(*) FROM coord.agent_questions
     WHERE tenant_id = p_tenant_id
    UNION ALL
    SELECT 'agent_worktrees'::text, count(*) FROM coord.agent_worktrees
     WHERE tenant_id = p_tenant_id
    UNION ALL
    SELECT 'agent_logs'::text, count(*) FROM coord.agent_logs
     WHERE tenant_id = p_tenant_id
$fn$
"""

# No `SET search_path` clause here, unlike the function above: PostgreSQL
# refuses COMMIT inside a procedure that carries a SET clause ("invalid
# transaction termination"). Every relation is schema-qualified instead, and
# the procedure is SECURITY INVOKER, so the caller's search_path grants nothing.
CREATE_PURGE_SQL = """
CREATE OR REPLACE PROCEDURE coord.tenant_offboarding_purge(
    p_tenant_id uuid,
    p_confirm_slug text,
    p_batch_size integer DEFAULT 5000
)
LANGUAGE plpgsql
AS $fn$
DECLARE
    v_slug text;
    v_table text;
    v_ctids tid[];
    v_deleted bigint;
    v_total bigint;
BEGIN
    IF p_batch_size IS NULL OR p_batch_size < 1 THEN
        RAISE EXCEPTION 'tenant_offboarding_purge: batch size must be >= 1, got %',
            p_batch_size;
    END IF;
    SELECT slug INTO v_slug FROM coord.tenants WHERE tenant_id = p_tenant_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'tenant_offboarding_purge: no tenant %', p_tenant_id;
    END IF;
    IF p_confirm_slug IS DISTINCT FROM v_slug THEN
        RAISE EXCEPTION
            'tenant_offboarding_purge: confirm slug % does not match tenant % (slug %)',
            p_confirm_slug, p_tenant_id, v_slug;
    END IF;

    FOREACH v_table IN ARRAY
        ARRAY['memories', 'agent_questions', 'agent_worktrees', 'agent_logs']
    LOOP
        v_total := 0;
        LOOP
            -- Exit on what the SELECT found, not on what the DELETE removed:
            -- a batch whose rows were all concurrently updated deletes
            -- nothing while rows remain. The ctids are only a hint: each
            -- statement takes its own snapshot, so a slot freed and reused
            -- between them could name another tenant's row. The tenant_id
            -- recheck in the DELETE makes that harmless.
            EXECUTE format(
                'SELECT ARRAY(SELECT ctid FROM coord.%I '
                'WHERE tenant_id = $1 LIMIT $2)',
                v_table)
              INTO v_ctids
              USING p_tenant_id, p_batch_size;
            EXIT WHEN cardinality(v_ctids) = 0;
            EXECUTE format(
                'DELETE FROM coord.%I WHERE ctid = ANY ($1) AND tenant_id = $2',
                v_table)
              USING v_ctids, p_tenant_id;
            GET DIAGNOSTICS v_deleted = ROW_COUNT;
            v_total := v_total + v_deleted;
            COMMIT;
        END LOOP;
        COMMIT;
        RAISE NOTICE 'tenant_offboarding_purge: deleted % row(s) from coord.% for tenant %',
            v_total, v_table, p_tenant_id;
    END LOOP;
END
$fn$
"""

COMMENT_COUNTS_SQL = (
    f"COMMENT ON FUNCTION {COUNTS_SIGNATURE} IS "
    "'Offboarding step 1: the tenant''s rows in each table whose tenant key "
    "RESTRICTs a tenant delete (coord_tenant_fk_02). Read-only; export what it "
    "names before purging if the history is to be kept.'"
)
COMMENT_PURGE_SQL = (
    f"COMMENT ON PROCEDURE {PURGE_SIGNATURE} IS "
    "'Offboarding step 2: deletes the tenant''s rows from memories, "
    "agent_questions, agent_worktrees and agent_logs in committed batches. "
    "CALL outside a transaction block. Refuses unless the slug matches. Does "
    "not delete the tenant row. Until vacuum, each batch re-walks the dead "
    "tuples of earlier ones: for a tenant owning most of agent_logs, use a "
    "large batch and VACUUM between runs (coord_tenant_fk_02).'"
)


def upgrade() -> None:
    """RESTRICT the four keys, then create the offboarding objects."""
    _move_keys(target=_RESTRICT, source=_SET_NULL)
    op.execute(CREATE_COUNTS_SQL)
    op.execute(CREATE_PURGE_SQL)
    op.execute(COMMENT_COUNTS_SQL)
    op.execute(COMMENT_PURGE_SQL)
    op.execute(f"REVOKE EXECUTE ON FUNCTION {COUNTS_SIGNATURE} FROM PUBLIC")
    op.execute(f"REVOKE EXECUTE ON PROCEDURE {PURGE_SIGNATURE} FROM PUBLIC")


def downgrade() -> None:
    """Put the four keys back to SET NULL, then drop the offboarding objects.

    The drops come AFTER the key moves so they commit with the version update:
    the autocommit block commits whatever ran before it, and a lock_timeout in
    it would otherwise leave this revision stamped with its objects gone.
    """
    _move_keys(target=_SET_NULL, source=_RESTRICT)
    op.execute(f"DROP PROCEDURE IF EXISTS {PURGE_SIGNATURE}")
    op.execute(f"DROP FUNCTION IF EXISTS {COUNTS_SIGNATURE}")
