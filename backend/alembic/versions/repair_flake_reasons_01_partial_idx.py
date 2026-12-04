"""Partial index for the 14-day false-flake acceptance count on coord.pr_events.

Plan ``2026-12-04-false-flake-acceptance-count-times-out``, Phase 1.

Plan ``2026-11-25-repair-classifier-reads-flakiness-per-failing-test`` Phase 6
registered the ``sql_count`` query ``false_flake_on_all_attempts_failed_test_14d``
in qontinui-coord, as ``FALSE_FLAKE_ON_ALL_ATTEMPTS_FAILED_TEST_14D_SQL``
(``crates/coord/src/pr_merge/repair_test_verdicts.rs`` at ``655990865``). Two
things read it ``lte 0``: that plan's Phase 7 acceptance read on gate
``3bbce4b6-1310-4d33-993d-fd1429fb889f`` (about 2026-12-18), and the
``domain_spec/coord-merge-train`` claim
``repair-cause-no-false-flake-on-a-test-failing-every-attempt``. The statement
is parameter-free, so every literal stays a constant under custom and generic
plans alike::

    SELECT count(*) FROM coord.pr_events e
    WHERE e.event_kind = 'repair_decision'
      AND e.repo = 'qontinui/qontinui-coord'
      AND e.created_at > now() - interval '14 days'
      AND e.payload->>'reason' IN
          ('main_flake_possible', 'main_flake_beside_uncompared', 'flake_rerun_spent')
      AND jsonb_typeof(e.payload->'evidence') = 'array'
      AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(e.payload->'evidence') AS ev(item)
                  WHERE ev.item LIKE 'deterministic_tests=%')

coord runs it under a 7 s bound (``NAMED_QUERY_STATEMENT_TIMEOUT_MS``, the 8 s
``EVAL_TIMEOUT`` less 1 s), and on production it never answered:
``coord_check_gate_predicate`` returned ``statement_timeout`` twice on
2026-12-04 (coord finding ``0039a86c``). A timed-out count is UNKNOWN, so the
acceptance read would have read UNKNOWN on day 14.

Measured on production on 2026-12-04 (the plan's Phase 0, coord finding
``d1cc236a-2854-4dd8-92cb-1feddd22328e``, a read-only ECS probe of the ``web``
task): the statement ran **63,349 ms** cold, through a ``Bitmap Index Scan on
idx_pr_events_repo_pr_kind_created`` over all 95,527 qontinui-coord
``repair_decision`` rows in the window, touching 120,904 shared buffers (99,698
read). A second cold run took 129,201 ms. Only **2,140** of those rows carried a
flake reason. Across all repos 9,253 rows matched this index's predicate in the
14 days, against 297,668 ``repair_decision`` rows. The plan's pre-registered
rule asked for this index if the qontinui-coord matches numbered 20,000 or
fewer, and they did.

Index shape
------------------------------------------------------------------------------
::

    (repo, created_at)
    WHERE event_kind = 'repair_decision'
      AND payload->>'reason' IN
          ('main_flake_possible', 'main_flake_beside_uncompared', 'flake_rerun_spent')

``repo`` leads the key. Flake reasons are written for every repo
(``main_flake_possible`` is the default for a non-enrolled repo; on 2026-12-04
qontinui-claude-config held more of them than qontinui-coord), so with ``repo``
first ``e.repo = '...'`` is an ordinary index condition and the scan touches
only qontinui-coord's flake rows. ``created_at`` second serves the 14-day
window as a range inside that repo. The key adds no literal to the contract,
because the key is not the predicate. The evidence test stays a heap filter.

**The literals are a contract with coord.** Postgres uses a partial index only
when it can prove that the statement's ``WHERE`` implies the index's predicate.
``IN`` becomes ``= ANY (ARRAY[...])``, and for a constant array Postgres proves
implication arm by arm, so the order of the list does not matter, and a
statement whose reason set is a SUBSET of the index's still proves. What breaks
the proof silently is coord's set stopping being a subset: coord adding or
renaming a reason, or this index losing one. coord would stay correct but walk
the decision ledger again, and nothing would report an error.
``tests/test_repair_flake_reasons_01_partial_idx_migration.py`` asserts the
subset relation against a byte copy of coord's statement at ``655990865``, and
coord's own ``tests::the_false_flake_query_spells_its_reasons_token_repo_and_window``
pins the statement's spelling. That coord test does not name this index, and
this test reddens only when THIS side moves, so a coord change to the reason
set is caught by no test here: whoever makes it must update this index, and the
byte copy in that test, in the same window.

Mechanics
------------------------------------------------------------------------------
``CREATE INDEX CONCURRENTLY`` runs inside ``autocommit_block()``.
``coord.pr_events`` is a hot, append-heavy table, and an in-transaction build
would take a write-blocking ``SHARE`` lock. The revision is additive and
forward-only: ``upgrade`` creates the index ``IF NOT EXISTS``, and
``downgrade`` drops it ``IF EXISTS``. The count is correct without the index,
only slower, and coord reports a timed-out count as UNKNOWN, never as a
number. So deploy order is not load-bearing for correctness.

The index is small, but the build is not:

- ``CONCURRENTLY`` reads the whole ``coord.pr_events`` heap twice. The heap was
  6,545 MB on 2026-12-04, on an RDS instance near CPU saturation (dossier
  ``coord-rds-cpu-saturation``). Reads are slower for the whole build.
- While it runs, the build holds back vacuum across the database (the xmin
  horizon) and blocks ``VACUUM coord.pr_events`` (``SHARE UPDATE EXCLUSIVE``).
- A partial index gets no "safe" concurrent treatment, so other concurrent
  index builds wait for this one too.
- A second migrator does not kill a live build: ``alembic/env.py`` takes
  ``app.db.migration_lock``'s polled session advisory lock, so a second
  migrator waits until this one has stamped.

A killed build (the migrator task stopped mid-build, or a database failover)
leaves an INVALID index of the same name. ``IF NOT EXISTS`` then skips it and
reports success, so re-running alembic does NOT repair it, and the acceptance
count would still time out. ``IF NOT EXISTS`` also keeps ANY index that already
holds this name, whatever its definition. So after the deploy, read the
index's identity as well as its validity::

    SELECT i.indisvalid, pg_get_indexdef(i.indexrelid)
      FROM pg_index i
     WHERE i.indexrelid = to_regclass('coord.idx_pr_events_repair_flake_reasons');

Expect one row: ``true``, and exactly the definition
``tests/test_repair_flake_reasons_01_partial_idx_migration.py`` pins as
``_EXPECTED_DEFINITION``::

    CREATE INDEX idx_pr_events_repair_flake_reasons ON coord.pr_events USING btree (repo, created_at) WHERE ((event_kind = 'repair_decision'::text) AND ((payload ->> 'reason'::text) = ANY (ARRAY['main_flake_possible'::text, 'main_flake_beside_uncompared'::text, 'flake_rerun_spent'::text])))

No row, ``false``, or any other definition means the index needs repair. Do
the whole repair in ONE session, in autocommit mode, under ONE hold of the
migration lock. Take it in step 1. Release it in step 3 if you STOP there,
and otherwise in step 6. While you hold it, no migrator can build or drop
this index under you.

1. Clear both timeouts, then take the lock. First run::

       SET statement_timeout = 0;
       SET lock_timeout = 0;

   Then poll until this returns ``t``, sleeping between attempts outside any
   transaction::

       SELECT pg_try_advisory_lock(8173873295031625586);

   The SETs come first because steps 4 and 5 wait for every older transaction
   to end, and those waits are lock waits, and step 5 then reads the whole heap
   twice. A session that inherits either timeout, from the role, the database,
   ``PGOPTIONS`` or a client default, can cancel step 4 or 5 part-way, and a
   cancelled step leaves an INVALID index, or none, behind. Use plain ``SET``.
   In autocommit mode every statement is its own transaction, so a ``SET
   LOCAL`` lapses with the statement that set it, and a ``RESET`` restores an
   inherited value instead of clearing it. A new session, including the one
   psql opens after a lost connection (step 6), starts without these settings
   as well as without the lock. That is why every restart below goes back to
   this step.

   The key is ``MIGRATION_LOCK_KEY`` in ``app/db/migration_lock.py``, the lock
   every migrator takes. Stop at the first ``t``: each further ``t`` stacks
   another hold, and each hold needs its own unlock. Never wait in the
   blocking ``pg_advisory_lock``: a session blocked inside it holds a
   snapshot that a live CONCURRENTLY build waits for, and the deadlock
   detector then usually kills the build. The lock is session-level, so it
   survives the internal commits of the CONCURRENTLY statements below and
   holds through every step.
2. Wait until this returns no row::

       SELECT 1 FROM pg_stat_progress_create_index
        WHERE (relid IS NULL OR relid = 'coord.pr_events'::regclass)
          AND datid = (SELECT oid FROM pg_database WHERE datname = current_database());

   You hold the migration lock while you wait, so every migrator that starts
   meanwhile spends this time against its ``DEFAULT_WAIT_SECS`` bound (step 6
   says what happens when that runs out). ``relid IS NULL`` is there on
   purpose. A role that has neither the builder's privileges nor
   ``pg_read_all_stats`` sees another session's build with ``relid`` NULL,
   so filtering on ``relid`` alone would hide exactly that build. ``datid``
   stays visible to such a role, so the ``datid`` filter keeps builds in
   other databases out. The cost that remains is that a build on another
   table of this database also holds the wait, which only makes it longer.
3. Re-run the identity-and-validity read above. A live build also reads
   ``false``, so if it now reads ``true`` with the expected definition, that
   build finished VALID and nothing needs repair. Release the lock as step 6
   does, running ``SELECT pg_advisory_unlock(8173873295031625586);`` until it
   returns ``f``, and STOP. The first call must return ``t``. A first ``f``
   means this session had already lost its hold (step 6 says how), which
   changes nothing here, because steps 4 and 5 have not run. Only otherwise
   go on.
4. Run ``DROP INDEX CONCURRENTLY IF EXISTS
   coord.idx_pr_events_repair_flake_reasons``. Never use a plain
   ``DROP INDEX``: its ACCESS EXCLUSIVE lock queues behind any long reader
   and stalls every coord read and write on the table behind it.
5. Run the ``CREATE INDEX CONCURRENTLY`` statement in ``upgrade()``.
6. Release the lock, whatever step 5 did. Run this until it returns ``f``::

       SELECT pg_advisory_unlock(8173873295031625586);

   Each ``t`` releases one stacked hold. The closing ``f``, with the WARNING
   "you don't own a lock of type ExclusiveLock", says none is left.
   ``SELECT pg_advisory_unlock_all();`` drops every hold the session has in
   one call, and so does ending the session. A failed or cancelled build
   keeps the lock, because a session-level advisory lock outlives a failed
   statement, so release it here after a failure too. A failed build also
   leaves an INVALID index behind, so then start again from step 1.

   The FIRST call must return ``t``. A first ``f`` means this session lost
   its hold somewhere before step 6. When the connection drops, interactive
   psql prints "The connection to the server was lost. Attempting reset:
   Succeeded." and carries on in a NEW session, which never took the lock.
   So treat steps 4 and 5 as having run unserialized. Re-run the
   identity-and-validity read (step 7), and start again from step 1 unless it
   reads ``true`` with the expected definition.

   Never leave a hold behind. While any hold remains, every migrator waits
   out ``DEFAULT_WAIT_SECS`` (3600 s in ``app/db/migration_lock.py``, unless
   ``QONTINUI_MIGRATION_LOCK_WAIT_SECS`` overrides it) and then raises
   ``MigrationLockTimeout`` having applied nothing.
7. Re-run the identity-and-validity read above, and expect ``true`` with the
   definition above. If step 5 printed a ``skipping`` NOTICE, an index of
   that name was already there and step 5 built nothing, so the index you
   are checking is not one you built: start again from step 1.

The revision has no in-migration repair, on purpose. coord's migration
classifier (``pr_merge/migration_classifier.rs``) is fail-closed: it rejects a
read through ``op.get_bind()``, a ``DROP`` on the upgrade path and a
session-level ``SET``, and a Reject parks the PR on its author. So the
deploy-time build runs under whatever ``statement_timeout`` and
``lock_timeout`` the migrator's session inherits. A build one of them cancels
leaves an INVALID index, or none, and the identity-and-validity read above
reports either. The plan's Phase 2 runs that read on production after the
deploy, then re-runs the Phase 0 ``EXPLAIN (ANALYZE, BUFFERS)``, expecting a
scan on this index within about twice the 2,140 matched rows in buffers and
under 3,500 ms (half the bound), and two ``coord_check_gate_predicate`` reads
at least an hour apart that each return a verdict.

Revision ID: repair_flake_reasons_01_partial_idx
Revises: coord_pr_holds_03_idle_parked
Create Date: 2026-12-04

"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "repair_flake_reasons_01_partial_idx"
down_revision: str | None = "coord_pr_holds_03_idle_parked"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Additive: one CONCURRENTLY partial index. Idempotent."""
    with op.get_context().autocommit_block():
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                idx_pr_events_repair_flake_reasons
            ON coord.pr_events (repo, created_at)
            WHERE event_kind = 'repair_decision'
              AND payload->>'reason' IN
                  ('main_flake_possible', 'main_flake_beside_uncompared', 'flake_rerun_spent')
            """
        )


def downgrade() -> None:
    """Reverse the additive index. Table + all other indexes survive."""
    with op.get_context().autocommit_block():
        op.execute(
            "DROP INDEX CONCURRENTLY IF EXISTS coord.idx_pr_events_repair_flake_reasons"
        )
