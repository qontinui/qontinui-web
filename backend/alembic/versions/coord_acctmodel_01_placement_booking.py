"""coord.account_model_observations, and the booking columns of coord.launch_ledger

Revision ID: coord_acctmodel_01
Revises: coord_ci_runs_head_sha_idx_02
Create Date: 2026-12-28

Phase 2 of plan
``2026-12-09-coord-dispatch-placement-is-model-blind-so-spawns-land-on-capped-accounts``,
**schema only**. The reader and writer is coord's ``dispatch_placement`` module
(that plan's Phase 3). Until it lands nothing reads or writes these objects.

What the ledger columns are for
===============================

Coord places its own dispatches without knowing which model they will run, and
books no ledger row for them, so a spawn can land on an account whose budget for
that model is already spent. Phase 3 books a **reservation** in
``coord.launch_ledger`` when it places a dispatch, before the session exists:

* ``launcher`` is ``coord:<spawn_kind>``. ``reserved_until`` is set at booking
  and cleared when the spawned session binds to the row. Where no session can
  bind, it is moved to the run's expected end instead. A row past that time holds
  no slot. A CHECK keeps ``reserved_until`` off every other
  launcher's row, because coord's reaper closes expired reservations and must
  never close a run it did not book.
* ``model_family`` / ``model_basis``: the model the run was placed for, and how
  it was decided. ``unresolved`` says coord looked and found none; NULL says the
  row was written by something that records no model.
* ``basis``: ``pinned`` when the frame carried the account, ``steered`` when only
  the device was chosen. A steered row holds the account coord expected until the
  session binds, and the account the session reported after that.
* ``placement_verdict`` / ``launch_alternatives``: the budget answer at booking,
  and how many other placements would also have launched.
* ``spawn_intent_id`` / ``crew_id``: links to tables that plan
  ``2026-12-08-crews-let-sessions-on-different-runners-and-accounts-work-as-one-team``
  creates in its Phase 5. That phase adds the foreign keys; until then no writer
  fills them.

All eight are nullable with no default and nothing is backfilled: NULL on an
existing row means the launcher recorded nothing.

The two indexes serve the count coord takes under a lock before it books: open
coord rows on one account, by ``account_hash``, or by device and label where no
hash is known. Neither leads with ``tenant_id``, on purpose. A Claude account is
one physical budget and the count is taken across tenants. The query must spell
out ``launcher LIKE 'coord:%'``: a generic plan cannot match a bound pattern to
the index predicate, and ``starts_with`` never matches it.

What an observation row is
==========================

``coord.account_model_observations``: one report that an account refused work,
either for every model (``scope = 'account'``) or for one family
(``scope = 'model'``). Placement reads it as a HOLD while
``now() < hold_until``. It is never read as permission to launch.

* ``account_key`` is the physical key: the account hash, else
  ``device:<device id>:<label>``. ``reporting_tenant_id`` and
  ``reporting_device_id`` say who reported it, and do not scope who it binds.
* A CHECK ties ``model_family`` to the scope, so a row can neither name a model
  and hold the whole account nor claim a model scope and name none.
* ``hold_until`` is at most 7 days after ``observed_at``, the longest usage
  window there is. A misread reset time cannot hold an account for longer. The
  writer must cap against the ``observed_at`` it stores: the default is the
  transaction's start, so a cap computed from a later clock is refused.
* ``source = 'drill'`` rows belong to a crew's drill. The crews plan's Phase 5
  adds ``crew_id`` here and the CHECK that a drill row carries one; no writer
  emits a drill row before that.

Posture
=======

Additive. The two ledger indexes come first, built ``CONCURRENTLY`` in an
``autocommit_block()``, because they cover only columns that already exist: the
ledger stays readable and writable during both builds. The block commits what ran
before it, so if a later step fails, the indexes stay and a re-run skips them. A
concurrent build that is interrupted leaves an INVALID index that ``IF NOT
EXISTS`` then keeps; it costs speed, not correctness, and ``REINDEX INDEX
CONCURRENTLY`` repairs it. Each build also waits, with no limit set here, for
open transactions that have written to the ledger.

The new table has its constraints inline. The ALTER takes ACCESS EXCLUSIVE, which
blocks the ledger's readers and writers until the alembic batch commits, and
scans the existing rows once to validate the CHECKs, which NULL passes. There is
no rewrite. The wait for the lock is bounded by ``SET LOCAL lock_timeout = '3s'``
(``alembic/env.py`` resets it after each revision). A wait that runs out aborts
the migration, and the ledger's columns are left as they were.

Each CHECK is declared inside its ``ADD COLUMN IF NOT EXISTS``, so the guard
skips a column and its constraint together (the ``launch_budget_02_session_window``
shape), and a re-run of ``upgrade()`` is harmless.

alembic in qontinui-web is the sole author of ``coord.*`` (served policy
``production-and-cost`` ``alembic-sole-authorship``): this revision is applied
before any coord code that touches these objects deploys.

If a sibling lands first, re-point ``down_revision`` and the ``Revises:`` line
above together; the test reads the parent from this file. Open qontinui-web#2842
(``coord_acctwin_01``) also adds a column to ``coord.launch_ledger``; the two
sets of columns are disjoint, so either order works.

Hand-written: ``alembic revision --autogenerate`` is banned in this repo.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "coord_acctmodel_01"
down_revision: str | Sequence[str] | None = "coord_ci_runs_head_sha_idx_02"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create the observation table and add the ledger's booking columns."""
    # Outside the migration's transaction (docstring, "Posture").
    with op.get_context().autocommit_block():
        # Open coord rows on one account, across tenants (the under-lock count).
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_launch_ledger_open_coord_hash
                ON coord.launch_ledger (account_hash)
                WHERE finished_at IS NULL AND launcher LIKE 'coord:%'
            """
        )
        # The same count where the account has no readable hash.
        op.execute(
            """
            CREATE INDEX CONCURRENTLY IF NOT EXISTS
                ix_launch_ledger_open_coord_device_label
                ON coord.launch_ledger (device_id, account_label)
                WHERE finished_at IS NULL AND launcher LIKE 'coord:%'
            """
        )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS coord.account_model_observations (
            id                   BIGSERIAL PRIMARY KEY,
            account_key          TEXT NOT NULL,
            reporting_tenant_id  UUID NOT NULL,
            reporting_device_id  UUID NOT NULL,
            scope                TEXT NOT NULL,
            model_family         TEXT NULL,
            rate_limit_type      TEXT NULL,
            hold_until           TIMESTAMPTZ NOT NULL,
            source               TEXT NOT NULL,
            evidence             JSONB NOT NULL,
            observed_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
            CONSTRAINT ck_account_model_observations_scope
                CHECK (scope IN ('account', 'model')),
            CONSTRAINT ck_account_model_observations_model_family
                CHECK (model_family IN ('fable', 'opus', 'sonnet', 'haiku')),
            CONSTRAINT ck_account_model_observations_family_matches_scope
                CHECK ((scope = 'account' AND model_family IS NULL)
                       OR (scope = 'model' AND model_family IS NOT NULL)),
            CONSTRAINT ck_account_model_observations_hold_within_7_days
                CHECK (hold_until <= observed_at + interval '7 days'),
            CONSTRAINT ck_account_model_observations_source
                CHECK (source IN ('runner_limit', 'result_limit_hit',
                                  'usage_probe', 'drill'))
        )
        """
    )
    # The live holds on one account (the placement read).
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_account_model_observations_key_hold
            ON coord.account_model_observations (account_key, hold_until DESC)
        """
    )

    # Bounds the wait for the ledger's lock (docstring, "Posture").
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        ALTER TABLE coord.launch_ledger
            ADD COLUMN IF NOT EXISTS spawn_intent_id UUID,
            ADD COLUMN IF NOT EXISTS crew_id UUID,
            ADD COLUMN IF NOT EXISTS model_family TEXT
                CONSTRAINT ck_launch_ledger_model_family
                CHECK (model_family IN ('fable', 'opus', 'sonnet', 'haiku')),
            ADD COLUMN IF NOT EXISTS model_basis TEXT
                CONSTRAINT ck_launch_ledger_model_basis
                CHECK (model_basis IN ('resolved', 'inherited', 'unresolved')),
            ADD COLUMN IF NOT EXISTS basis TEXT
                CONSTRAINT ck_launch_ledger_basis
                CHECK (basis IN ('pinned', 'steered')),
            ADD COLUMN IF NOT EXISTS reserved_until TIMESTAMPTZ
                CONSTRAINT ck_launch_ledger_reservation_is_coords
                CHECK (reserved_until IS NULL OR launcher LIKE 'coord:%'),
            ADD COLUMN IF NOT EXISTS placement_verdict TEXT
                CONSTRAINT ck_launch_ledger_placement_verdict
                CHECK (placement_verdict IN ('LAUNCH', 'UNKNOWN', 'FULL', 'HOLD')),
            ADD COLUMN IF NOT EXISTS launch_alternatives SMALLINT
        """
    )

    # Document the objects. Each statement is a complete static literal.
    op.execute(
        """
        COMMENT ON TABLE coord.account_model_observations IS
            'One row per report that a Claude account refused work, for every model (scope account) or one family (scope model). Placement reads it as a HOLD while now() is before hold_until, and never as permission to launch. Plan 2026-12-09-coord-dispatch-placement-is-model-blind-so-spawns-land-on-capped-accounts.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.account_model_observations.account_key IS
            'The physical account: its account_hash, else device, device id and account label joined by colons. It carries no tenant, because the account is one budget whoever spends it.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.account_model_observations.rate_limit_type IS
            'The limit name as the reporter saw it. NULL = none was reported. The scope was derived from it; evidence.scope_inferred is true where that was a guess.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.launch_ledger.model_family IS
            'The model family a coord dispatch was placed for. NULL = no model resolved, or the launcher records none; never read as any model.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.launch_ledger.model_basis IS
            'How model_family was decided: resolved (a setting or the continuation named it), inherited (from the originating session), unresolved (coord looked and found none). NULL = not recorded.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.launch_ledger.basis IS
            'pinned = the dispatch frame named this account; steered = only the device was chosen, so the account is the one coord expected until the session binds and the one it reported after that. NULL = not a coord dispatch.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.launch_ledger.reserved_until IS
            'Set while a coord reservation waits for its session to bind, and cleared at bind; where no session can bind, the expected end of the run. A row past this time holds no slot and coord closes it. Only a coord launcher may set it.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.launch_ledger.placement_verdict IS
            'The launch-budget answer for the chosen account when the dispatch was booked. NULL = none was recorded, never LAUNCH.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.launch_ledger.launch_alternatives IS
            'How many other placements also answered LAUNCH at booking. NULL = not recorded, never zero.'
        """
    )


def downgrade() -> None:
    """Drop the table and the eight columns, with their indexes and CHECKs."""
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute("DROP INDEX IF EXISTS coord.ix_launch_ledger_open_coord_device_label")
    op.execute("DROP INDEX IF EXISTS coord.ix_launch_ledger_open_coord_hash")
    op.execute(
        """
        ALTER TABLE coord.launch_ledger
            DROP COLUMN IF EXISTS launch_alternatives,
            DROP COLUMN IF EXISTS placement_verdict,
            DROP COLUMN IF EXISTS reserved_until,
            DROP COLUMN IF EXISTS basis,
            DROP COLUMN IF EXISTS model_basis,
            DROP COLUMN IF EXISTS model_family,
            DROP COLUMN IF EXISTS crew_id,
            DROP COLUMN IF EXISTS spawn_intent_id
        """
    )
    op.execute("DROP TABLE IF EXISTS coord.account_model_observations")
