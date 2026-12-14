"""coord.device_resource_samples — the runner's spawn-gate state and live dispatch census

Revision ID: spawngate_01
Revises: coord_pr_holds_03_idle_parked
Create Date: 2026-12-04

Phase 3 of plan
``2026-12-03-coord-admission-reads-runner-load-and-the-tenant-in-flight-cap-stops-starving-repair-lanes``.

coord authors **zero** DDL (``[policy: production-and-cost
alembic-sole-authorship]``), and the R16 cut-over that moves coord's schema
into the coord repo (``coord-schema-moves-to-the-coord-repo``) has not landed
— ``qontinui-coord``'s ``crates/coord-migrations`` still declares itself NOT
AUTHORITATIVE — so the columns coord will ingest (plan Phase 3b) and grade on
(plan Phase 4) land here, in qontinui-web, and deploy before either reads them.
Hand-authored; ``alembic revision --autogenerate`` was not run and is never
run against ``coord.*``.

Nothing in the runner or coord writes or reads these columns yet. Every
behaviour described below and in the column comments is the PLAN's, as it
stood at authoring, and is attributed to the plan rather than stated as runner
or coord fact.

Why these columns exist
=======================

Coord's spawn admission today grades a device on launch headroom, the host-lane
headroom grade and the capacity model. It cannot see that the device's own
runner has PAUSED autonomous spawns locally (the runner's ``CoordDrainState``:
``unknown`` while it cannot read coord's drain verdict, ``drained`` when it is
drained). So coord keeps placing work on a runner that will only defer it.
Plan D1 makes the runner's own gate an admission input; plan Phase 2 publishes
it on the HOST-lane sample, and these are the columns it lands in:

```text
spawn_gate_state           TEXT NULL  CHECK IN ('clear','drained','unknown','role_closed','not_enrolled') NOT VALID
spawn_gate_since           TIMESTAMPTZ NULL
spawn_gate_cause           TEXT NULL
deferred_autonomous_count  INTEGER NULL
live_dispatched_sessions   JSONB NULL
```

``live_dispatched_sessions`` is plan Phase 2.3: the count of live
coord-dispatched sessions on the device, by ``dispatch_source`` where the
runner knows it. It is the measured census plan D3's backstop counts instead
of coord's own in-flight ledger.

NULL is not a state, and it is not ``clear``
============================================

All five columns are nullable with no default, inheriting ``fleet_res_tel_01``'s
publisher rule: a publisher reports what it can probe and omits what it cannot.
Per plan D1 a fresh sample with NULL ``spawn_gate_state`` is a runner build from
before Phase 2, graded on the other inputs alone and reported
``spawn_gate_unknown_reason: not_published`` — a KNOWN ABSENCE, never a pass. A
default of ``'clear'`` would turn every pre-Phase-2 runner into a positive
"not paused" claim, which is the defect plan D1 exists to close. The WSL lane
omits the fields (plan Phase 2.1), so they are NULL there too.

``'unknown'`` and NULL are different facts and must not be collapsed: NULL is
"this runner does not publish the field"; ``'unknown'`` is "this runner
publishes it and its own gate is shut because it cannot read coord's verdict"
(plan D1: a published ``unknown`` defers ``device_paused_locally``).

The CHECK, and the obligation it puts on the ingest
===================================================

``spawn_gate_state`` is a FIXED vocabulary — the runner's ``CoordDrainState``
mapped 1:1 plus ``role_closed`` (plan Phase 2.1) — so it gets a CHECK, the
stance ``wthr_01`` took for ``cpu_busy_permille`` and ``lacap_01`` for
``launch_verdict`` on this same table. ``lasac_01`` declined a CHECK on its counters
because a CHECK violation fails the WHOLE best-effort INSERT and discards the
memory and disk metrics sharing the row. That cost is real here too, so the
coord ingest (plan Phase 3b) must validate the value at the door and store NULL
for a word outside the five rather than let the INSERT fail. The CHECK is the
backstop that keeps an unvetted word out of the column a grader branches on;
it is not the validator.

No CHECK on the other four: ``spawn_gate_cause`` is free text (bounded to 200
chars by the publisher, plan Phase 2.1, not by the schema), and the counters
and the census follow ``lasac_01``'s no-CHECK reasoning.

``INTEGER``, not ``BIGINT``
===========================

``deferred_autonomous_count`` joins the ``thread_count`` /
``active_terminal_sessions`` / ``build_slots_busy`` counter group that coord
reads as ``Option<i32>``. tokio-postgres treats a width mismatch as a runtime
type error, so the width is an interface with the coord read (``lasac_01``).

Not partitioned; no index; no backfill
======================================

``coord.device_resource_samples`` is a plain (not partitioned) table. No
index: these are read on rows the anchor index already selects, the same
reasoning as ``lasac_01``. No backfill: no observation exists to backfill from.

Every ``op.execute`` is a static string literal: coord's merge-train migration
classifier cannot inspect a dynamic argument. The ADD is nullable with no
default, so it is a catalogue update with no table rewrite. The CHECK is a
separate, named ``ADD CONSTRAINT ... NOT VALID`` rather than inline on the ADD
(as ``wthr_01`` did on this table): an inline or validated CHECK scans the
whole table under the ACCESS EXCLUSIVE lock, while ``NOT VALID`` is
catalogue-only. It costs nothing in meaning — the column is brand new, so every
existing row holds NULL and satisfies it trivially — and it is enforced for
every row written from now on. The ``coord_alerts_onset_01`` posture, and the
one coord's classifier requires of a bare ``ADD CONSTRAINT``. Re-runs:
Postgres has no ``ADD CONSTRAINT IF NOT EXISTS``, and the ``lacap_01`` guard
(a ``DO $$`` block that looks the name up in ``pg_constraint``) is deliberately
NOT used: coord's migration classifier rejects any dollar-quoted string
fail-closed, so the guard would turn this revision from auto-admitted into a
``migrations`` escalation, a cost ``lacap_01`` accepted for its hot tables and
this low-traffic column does not justify. The add commits in the same
transaction as the version stamp, so a run that dies partway leaves neither.
The one case it does not cover: after an ``alembic stamp`` back to the parent,
re-running this revision fails on the duplicate constraint name. Drop
``ck_device_resource_samples_spawn_gate_state`` first in that case (the
migration test pins this behaviour).

The lock wait is bounded first (house style; ``alembic/env.py`` resets
``lock_timeout`` after each revision). ``IF NOT EXISTS`` is type-blind: a
column of the right name and the wrong type is not repaired by re-running this
revision.

Degrade obligation on the coord side
====================================

Plan Phase 3b names these columns in coord's INSERT only when readiness
observes them (the ``LAUNCH_INSERT_COLS`` pattern), and Phase 4 reads them
behind the same gate, so a coord deploy ahead of this migration reads the
columns as absent rather than erroring. A missing-column error is swallowed
there, so a typo'd name idles silently — the five names below are an
interface and the coord side must match them exactly.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "spawngate_01"
down_revision: str | Sequence[str] | None = "coord_pr_holds_03_idle_parked"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# down_revision is the single alembic head on origin/main at authoring time
# (`poetry run alembic heads` read `coord_pr_holds_03_idle_parked`). Sibling
# plan `2026-11-30-an-escalate-review-dispatch-that-never-starts…` also adds a
# revision; if `alembic-heads-pr` reports HEAD_COUNT=2 after it lands, re-point
# this line and `_PARENT_REVISION_ID` in
# tests/test_spawngate_01_spawn_gate_state_on_resource_sample_migration.py
# together.

_SAMPLE_TABLE = "coord.device_resource_samples"

# The interface the migration test pins (name + DDL type); the SQL below
# spells the same columns as STATIC literals because coord's migration
# classifier can only inspect static op.execute literals, and the test asserts
# the two agree.
_SPAWN_GATE_COLUMNS: tuple[tuple[str, str], ...] = (
    ("spawn_gate_state", "TEXT"),
    ("spawn_gate_since", "TIMESTAMPTZ"),
    ("spawn_gate_cause", "TEXT"),
    ("deferred_autonomous_count", "INTEGER"),
    ("live_dispatched_sessions", "JSONB"),
)

# The CHECK vocabulary — plan D1 / Phase 2.1.
_SPAWN_GATE_STATES: tuple[str, ...] = (
    "clear",
    "drained",
    "unknown",
    "role_closed",
    "not_enrolled",
)


def upgrade() -> None:
    """Add the spawn-gate columns and the live dispatch census.

    `alembic/env.py` runs this inside `context.begin_transaction()` and
    PostgreSQL DDL is transactional, so the ALTER and every COMMENT commit or
    none does.
    """
    # Bound the ACCESS EXCLUSIVE lock wait first: a QUEUED lock request blocks
    # every reader of the table behind it. `alembic/env.py` restores
    # lock_timeout after each revision.
    op.execute("SET LOCAL lock_timeout = '3s'")

    op.execute(
        """
        ALTER TABLE coord.device_resource_samples
            ADD COLUMN IF NOT EXISTS spawn_gate_state TEXT NULL,
            ADD COLUMN IF NOT EXISTS spawn_gate_since TIMESTAMPTZ NULL,
            ADD COLUMN IF NOT EXISTS spawn_gate_cause TEXT NULL,
            ADD COLUMN IF NOT EXISTS deferred_autonomous_count INTEGER NULL,
            ADD COLUMN IF NOT EXISTS live_dispatched_sessions JSONB NULL
        """
    )
    op.execute(
        """
        ALTER TABLE coord.device_resource_samples
            ADD CONSTRAINT ck_device_resource_samples_spawn_gate_state
            CHECK (
                spawn_gate_state IS NULL
                OR spawn_gate_state IN (
                    'clear',
                    'drained',
                    'unknown',
                    'role_closed',
                    'not_enrolled'
                )
            ) NOT VALID
        """
    )

    op.execute(
        """
        COMMENT ON COLUMN coord.device_resource_samples.spawn_gate_state IS
            'The publishing runner''s own autonomous-spawn gate at sample time '
            '(plan 2026-12-03-coord-admission-reads-runner-load-and-the-tenant-'
            'in-flight-cap-stops-starving-repair-lanes, D1 / Phase 2): its '
            'CoordDrainState mapped 1:1 (clear, drained, unknown, '
            'not_enrolled), plus role_closed when the agent lane is closed by '
            'role; per the plan a pending boot read publishes unknown, never '
            'clear. HOST lane only. Per plan D1 a published unknown, drained or '
            'role_closed defers placement as device_paused_locally. NULL = NOT '
            'PUBLISHED (a runner build before Phase 2, or the WSL lane): a '
            'known absence, never clear and never unknown. The CHECK is a '
            'backstop; the ingest is to store NULL for any other word rather '
            'than fail the whole best-effort INSERT.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.device_resource_samples.spawn_gate_since IS
            'When spawn_gate_state last changed, as the runner''s '
            'CoordDrainSnapshot reports it (plan Phase 2.1). NULL = not '
            'published, or the runner did not report a transition time.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.device_resource_samples.spawn_gate_cause IS
            'Why the runner''s spawn gate is in spawn_gate_state, as the '
            'runner''s CoordDrainSnapshot cause (e.g. boot_read_pending), '
            'bounded to 200 chars by the publisher per plan Phase 2.1, not by '
            'the schema. Per plan D1 it is the detail on a '
            'device_paused_locally deferral. NULL = not published or no cause.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.device_resource_samples.deferred_autonomous_count IS
            'Autonomous spawns the runner has deferred behind its own gate '
            '(CoordDrainSnapshot deferred_count, plan Phase 2.1). NULL = not '
            'published, never 0: a fabricated 0 claims nothing is queued '
            'behind a gate that may be shut. INTEGER because coord reads this '
            'counter group as Option<i32>.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.device_resource_samples.live_dispatched_sessions IS
            'The runner''s census of live coord-dispatched sessions on this '
            'device at sample time, by dispatch_source where the runner knows '
            'it (plan Phase 2.3) — the measured count plan D3''s backstop reads '
            'instead of coord''s own in-flight ledger. Shape is the plan''s '
            'and the publisher''s, not pinned here. NULL = not published, '
            'never an empty object or 0 standing in for unknown.'
        """
    )


def downgrade() -> None:
    """Drop the CHECK, then the five columns. Exact reverse of upgrade().

    The COMMENTs go with their columns. The DROPs are
    static literals inside this body, where the coord column-drop guard
    expects them.
    """
    op.execute("SET LOCAL lock_timeout = '3s'")
    op.execute(
        """
        ALTER TABLE coord.device_resource_samples
            DROP CONSTRAINT IF EXISTS ck_device_resource_samples_spawn_gate_state
        """
    )
    op.execute(
        """
        ALTER TABLE coord.device_resource_samples
            DROP COLUMN IF EXISTS spawn_gate_state,
            DROP COLUMN IF EXISTS spawn_gate_since,
            DROP COLUMN IF EXISTS spawn_gate_cause,
            DROP COLUMN IF EXISTS deferred_autonomous_count,
            DROP COLUMN IF EXISTS live_dispatched_sessions
        """
    )
