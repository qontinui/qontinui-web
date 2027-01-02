"""coord samples and hourly rows -- the fixed-work timings and the lost samples

Revision ID: work_probe_01
Revises: coord_hooks_04_drop_attempt_audits
Create Date: 2026-12-30

Phase 3 of plan
``2026-12-26-nothing-records-how-much-slower-a-loaded-server-runs-its-sessions``.

coord authors zero ``coord.*`` DDL (``[policy: alembic-sole-authorship]``), so
the columns land here. The clause that moves this schema into the coord repo is
not in force: ``crates/coord-migrations`` still declares itself NOT
AUTHORITATIVE. This revision must be APPLIED in production before the coord PRs
that read or write the columns deploy (plan Phases 4 and 6, held on
``schema_object_exists`` gates for ``work_probe_version`` and ``work_probe``).
Hand-authored; ``alembic revision --autogenerate`` is never run against
``coord.*``.

Why
===

Work on a loaded server runs slower, and no stored number says by how much. The
runner will time two fixed pieces of work about every 30 seconds and number its
attempts to send (``coord.device_resource_samples``, kept 7 days). Coord will
fold them, with the load, the pressure and the CPU limit on CI, into
``coord.fleet_machine_hourly``, kept 400 days.

Semantics
=========

Every new column is nullable with no default and no backfill: NULL means NOT
KNOWN and never 0. The comments below are the contract, with the unit of each
column and the keys of the three JSON columns.

Two comments that stand today are corrected. ``cgroup_slices`` named one
top-level key that is not a slice; there are four with this plan
(``cpu_attribution``, ``memory_attribution``, ``swap_attribution`` and, from
plan Phase 2, ``cpu_caps``). The one of ``coord.fleet_machine_hourly`` said that
the module which folds the rows also deletes them; with plan Phase 6 the sweep
in ``table_retention`` does. ``downgrade()`` restores both byte for byte, and
the companion test checks them against ``slice_tel_02`` and ``fpl_02b``.

No index: the two that the hourly table has serve its read and its deletion, and
nothing filters or sorts on a new sample column.

Safety
======

Nullable with no default, so each ADD is catalogue-only and rewrites no row. The
lock wait is bounded with ``SET LOCAL lock_timeout = '3s'`` and restored
afterwards. The hourly table, which has no writer yet, comes first, so the
ACCESS EXCLUSIVE lock on the samples table, into which coord inserts all the
time, is held only for that table's own statements when this revision is applied
alone. ``env.py`` runs a batch in one transaction, so in a batch the lock lasts
until the batch commits.

``down_revision`` is the single head of ``origin/main`` at authoring time. If
another revision lands first, re-point ``down_revision`` and the ``Revises:``
line together; the companion test reads the parent from this file.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "work_probe_01"
down_revision: str | Sequence[str] | None = "coord_hooks_04_drop_attempt_audits"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the nullable columns to both tables, with their comments."""
    op.execute("SET LOCAL lock_timeout = '3s'")

    op.execute(
        """
        ALTER TABLE coord.fleet_machine_hourly
            ADD COLUMN IF NOT EXISTS samples_attempted INTEGER,
            ADD COLUMN IF NOT EXISTS samples_missing INTEGER,
            ADD COLUMN IF NOT EXISTS runner_starts SMALLINT,
            ADD COLUMN IF NOT EXISTS cpu_busy_permille_mean REAL,
            ADD COLUMN IF NOT EXISTS cpu_busy_permille_p50 REAL,
            ADD COLUMN IF NOT EXISTS cpu_busy_permille_p95 REAL,
            ADD COLUMN IF NOT EXISTS cpu_pressure_mean_pct REAL,
            ADD COLUMN IF NOT EXISTS sessions_cpu_pressure_mean_pct REAL,
            ADD COLUMN IF NOT EXISTS ci_cores_mean REAL,
            ADD COLUMN IF NOT EXISTS ci_limit JSONB,
            ADD COLUMN IF NOT EXISTS cpu_reading_support JSONB,
            ADD COLUMN IF NOT EXISTS work_probe JSONB
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.fleet_machine_hourly.samples_attempted IS
            'Number of samples the runner tried to send in the hour, whether '
            'they arrived or not: the numbers sample_seq passed through, summed '
            'over the runner starts of the hour (plan '
            '2026-12-26-nothing-records-how-much-slower-a-loaded-server-runs-its-sessions). '
            'A lower bound whenever the runner started anew since the sample '
            'before, also when that was before the hour: what was lost between '
            'two processes is not counted. NULL = NOT KNOWN (no sample of the '
            'hour carried the figure) and must NEVER be read as 0.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.fleet_machine_hourly.samples_missing IS
            'Number of samples tried and not arrived in the hour: what '
            'sample_seq skipped (plan '
            '2026-12-26-nothing-records-how-much-slower-a-loaded-server-runs-its-sessions). '
            '0 = sample_seq shows no hole. A lower bound whenever the runner '
            'started anew since the sample before, also when that was before the '
            'hour: what was lost between two processes is not counted. Attempts '
            'that were never made show in coverage_pct instead. NULL = NOT KNOWN '
            '(no sample of the hour carried the figure) and must NEVER be read '
            'as 0.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.fleet_machine_hourly.runner_starts IS
            'Number of different runner starts (runner_started_at) that the '
            'samples of the hour carry (plan '
            '2026-12-26-nothing-records-how-much-slower-a-loaded-server-runs-its-sessions). '
            '1 = the samples name one start; it does not say that the runner ran '
            'all hour (see coverage_pct). NULL = NOT KNOWN (no sample of the '
            'hour carried the figure) and must NEVER be read as 0.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.fleet_machine_hourly.cpu_busy_permille_mean IS
            'Mean of cpu_busy_permille over the samples of the hour, in '
            'thousandths of the CPU time of the whole machine, 0 to 1000 (plan '
            '2026-12-26-nothing-records-how-much-slower-a-loaded-server-runs-its-sessions). '
            'NULL = NOT KNOWN (no sample of the hour carried the figure) and '
            'must NEVER be read as 0.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.fleet_machine_hourly.cpu_busy_permille_p50 IS
            'Median of cpu_busy_permille over the samples of the hour, in '
            'thousandths of the CPU time of the whole machine, 0 to 1000 (plan '
            '2026-12-26-nothing-records-how-much-slower-a-loaded-server-runs-its-sessions). '
            'NULL = NOT KNOWN (no sample of the hour carried the figure) and '
            'must NEVER be read as 0.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.fleet_machine_hourly.cpu_busy_permille_p95 IS
            '95th percentile of cpu_busy_permille over the samples of the hour, '
            'in thousandths of the CPU time of the whole machine, 0 to 1000 '
            '(plan '
            '2026-12-26-nothing-records-how-much-slower-a-loaded-server-runs-its-sessions). '
            'NULL = NOT KNOWN (no sample of the hour carried the figure) and '
            'must NEVER be read as 0.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.fleet_machine_hourly.cpu_pressure_mean_pct IS
            'Mean CPU pressure (some) of the whole machine over the hour, in '
            'percent, 0 to 100: the increase of the running total of the kernel '
            'between the first and the last sample, divided by the time between '
            'them, so a lost sample leaves no hole (plan '
            '2026-12-26-nothing-records-how-much-slower-a-loaded-server-runs-its-sessions). '
            'It includes work that a CPU limit of a group held back. NULL = NOT '
            'KNOWN (fewer than two samples with the total, or no total that can '
            'be differenced) and must NEVER be read as 0.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.fleet_machine_hourly.sessions_cpu_pressure_mean_pct IS
            'Mean CPU pressure (some) of the group in which the runner and the '
            'agent sessions run (app.slice) over the hour, in percent, 0 to 100, '
            'from the running total as in cpu_pressure_mean_pct (plan '
            '2026-12-26-nothing-records-how-much-slower-a-loaded-server-runs-its-sessions). '
            'NULL = NOT KNOWN (no such group, fewer than two samples with the '
            'total, or no total that can be differenced) and must NEVER be read '
            'as 0.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.fleet_machine_hourly.ci_cores_mean IS
            'Mean CPU use of CI over the hour, in hardware threads (CPU-seconds '
            'per second), from cgroup_slices.cpu_attribution: ci_usec over '
            'interval_usec, over the samples that carry both (plan '
            '2026-12-26-nothing-records-how-much-slower-a-loaded-server-runs-its-sessions). '
            '0 = CI ran nothing. NULL = NOT KNOWN (no sample of the hour carried '
            'the figure) and must NEVER be read as 0.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.fleet_machine_hourly.ci_limit IS
            'The CPU limit on CI in the hour (plan '
            '2026-12-26-nothing-records-how-much-slower-a-loaded-server-runs-its-sessions). '
            'min_cores and max_cores: the lowest and the highest limit, in '
            'hardware threads, both keys absent when readings_limited is 0; '
            'readings_limited and readings_unlimited: how many readings had a '
            'limit and how many had none; held_back_secs: the CPU seconds the '
            'limit held back, absent when covered_secs is 0; covered_secs: the '
            'seconds which that sum covers. NULL = NOT KNOWN (no sample of the '
            'hour carried cgroup_slices.cpu_caps for ci.slice) and must NEVER be '
            'read as 0 or as no limit.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.fleet_machine_hourly.cpu_reading_support IS
            'Counts of samples of the hour by what the CPU pressure of the whole '
            'machine can support when coord tests it against its threshold (plan '
            '2026-12-26-nothing-records-how-much-slower-a-loaded-server-runs-its-sessions). '
            'below_threshold: the test did not fire; forced_by_limit: the time '
            'CI was held back is enough by itself to pass the threshold; '
            'marked_by_limit: the limit on CI is the likely cause; open: '
            'neither; unread: something needed to decide was not read, also the '
            'pressure itself. The values are those of plan '
            '2026-12-26-coord-reads-a-server-as-full-while-ci-waits-at-its-own-cpu-limit. '
            'NULL = NOT KNOWN (the hour was folded without them) and must NEVER '
            'be read as 0.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.fleet_machine_hourly.work_probe IS
            'The timings of the two fixed pieces of work in the hour, keyed by '
            'work_probe_version and then by loop and walk (plan '
            '2026-12-26-nothing-records-how-much-slower-a-loaded-server-runs-its-sessions). '
            'n: the readings; wall_sum_us: the sum of their wall times in '
            'microseconds; wait_n and wait_sum_us: the readings with a waiting '
            'time and the sum of those times in microseconds; core_hist: how '
            'many readings had each time on the core (wall less wait), where '
            'class k holds the times from 1.02^k up to 1.02^(k+1) microseconds '
            'and only classes that are not empty are written. Where wait_n is 0 '
            'the histogram holds the whole wall times. NULL = NOT KNOWN (no '
            'sample of the hour carried a reading) and must NEVER be read as 0.'
        """
    )
    op.execute(
        """
        COMMENT ON TABLE coord.fleet_machine_hourly IS
            'One row per tenant and machine per UTC hour, kept 400 days. Folded '
            'by the coord module fleet_machine_hourly from '
            'coord.device_resource_samples (7 days), coord.ci_job_observations '
            '(30 days) and coord.verification_runs; UPSERT on (tenant_id, '
            'machine_key, hour), so a re-fold rewrites the same row. The '
            'retention sweep in the coord module table_retention deletes the '
            'rows past 400 days. A column the fold could not measure is NULL, '
            'which is UNKNOWN and never 0. Plan '
            '2026-10-17-fleet-work-placement-minimizes-time-to-merged-pr, Phase '
            '3 (D3, T3). Load, pressure and probe columns: plan '
            '2026-12-26-nothing-records-how-much-slower-a-loaded-server-runs-its-sessions, '
            'Phase 3.'
        """
    )

    op.execute(
        """
        ALTER TABLE coord.device_resource_samples
            ADD COLUMN IF NOT EXISTS sample_seq BIGINT,
            ADD COLUMN IF NOT EXISTS work_probe_version SMALLINT,
            ADD COLUMN IF NOT EXISTS work_probe_loop_wall_us INTEGER,
            ADD COLUMN IF NOT EXISTS work_probe_loop_wait_us INTEGER,
            ADD COLUMN IF NOT EXISTS work_probe_walk_wall_us INTEGER,
            ADD COLUMN IF NOT EXISTS work_probe_walk_wait_us INTEGER
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.device_resource_samples.sample_seq IS
            'Running number of this attempt to send, counted since the '
            'runner_started_at of the same row and raised before anything can '
            'fail, on the sample of the machine itself (plan '
            '2026-12-26-nothing-records-how-much-slower-a-loaded-server-runs-its-sessions). '
            'Between two samples of one runner start, the difference less one is '
            'the number of samples lost between them. NULL = NOT KNOWN (a '
            'publisher build that predates this field, a value coord rejected, '
            'or a row that is not the machine''s own sample) and must NEVER be '
            'read as 0.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.device_resource_samples.work_probe_version IS
            'Version of the two fixed pieces of work that the runner timed for '
            'this sample (plan '
            '2026-12-26-nothing-records-how-much-slower-a-loaded-server-runs-its-sessions). '
            'A change of the steps, the size, the order or the code raises it; '
            'readings of two versions are never compared. A plain number without '
            'a unit. NULL = NOT KNOWN: the sample carries no new reading, the '
            'publisher build predates this field, or coord rejected the value; '
            'it must NEVER be read as 0.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.device_resource_samples.work_probe_loop_wall_us IS
            'Wall time in microseconds of the one timed pass of the integer '
            'loop, the fixed piece of work that needs no memory, on the runner '
            'thread os-health (plan '
            '2026-12-26-nothing-records-how-much-slower-a-loaded-server-runs-its-sessions). '
            'Compare only readings of the same work_probe_version. NULL = NOT '
            'KNOWN (the sample carries no new reading, or a publisher build that '
            'predates this field, or a value coord rejected) and must NEVER be '
            'read as 0.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.device_resource_samples.work_probe_loop_wait_us IS
            'The part of work_probe_loop_wall_us, in microseconds, in which the '
            'timed thread was ready to run and did not run, also when a CPU '
            'limit held it back (plan '
            '2026-12-26-nothing-records-how-much-slower-a-loaded-server-runs-its-sessions). '
            'The rest is the time on the core. 0 is a real reading. NULL = NOT '
            'KNOWN (no reading in this sample, a machine that serves no waiting '
            'time such as Windows, a publisher build that predates this field, '
            'or a value coord rejected) and must NEVER be read as 0.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.device_resource_samples.work_probe_walk_wall_us IS
            'Wall time in microseconds of the one timed pass of the walk through '
            '32 MiB of memory in a fixed scattered order, on the runner thread '
            'os-health (plan '
            '2026-12-26-nothing-records-how-much-slower-a-loaded-server-runs-its-sessions). '
            'Compare only readings of the same work_probe_version. NULL = NOT '
            'KNOWN (the sample carries no new reading, or a publisher build that '
            'predates this field, or a value coord rejected) and must NEVER be '
            'read as 0.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.device_resource_samples.work_probe_walk_wait_us IS
            'The part of work_probe_walk_wall_us, in microseconds, in which the '
            'timed thread was ready to run and did not run, also when a CPU '
            'limit held it back (plan '
            '2026-12-26-nothing-records-how-much-slower-a-loaded-server-runs-its-sessions). '
            'The rest is the time on the core. 0 is a real reading. NULL = NOT '
            'KNOWN (no reading in this sample, a machine that serves no waiting '
            'time such as Windows, a publisher build that predates this field, '
            'or a value coord rejected) and must NEVER be read as 0.'
        """
    )
    op.execute(
        """
        COMMENT ON COLUMN coord.device_resource_samples.cgroup_slices IS
            'Per-slice cgroup v2 reading at sample time, a JSON object. Each '
            'top-level key ending in .slice is a watched slice '
            '(ci-runners.slice, agent-builds.slice, qontinui-runner.slice), and '
            'its value carries {memory_current, memory_high, memory_max, '
            'events:{high,max,oom_kill}, memory_swap_current, swapcached, '
            'cpu:{usage_delta_usec, interval_usec}}. Bytes are numbers; the '
            'string "max" is the cgroup v2 spelling of NO LIMIT and is kept '
            'verbatim. events are monotonic counters since cgroup creation, so '
            'rising is a comparison across samples. cpu.usage_delta_usec is the '
            'CPU time the slice used since the previous read, in microseconds '
            'summed over CPUs, over cpu.interval_usec; cpu is absent on the '
            'first read after a publisher start, after a gap the publisher '
            'treats as stale, and when the slice has no delta that read (it '
            'appeared, was recreated or its counter went backwards). A slice is '
            'absent from the map when it does not exist on the machine or none '
            'of its memory files was readable, and a key the publisher could not '
            'measure is absent, never 0. FOUR top-level keys are NOT slices. '
            'cpu_attribution, when present, is the split of the host''s CPU over '
            'the same interval into session work, CI and the rest (session_usec, '
            'ci_usec, unattributed_usec, host_usec, interval_usec and more; the '
            'full key set is in qontinui-runner '
            'src-tauri/src/fleet/slice_telemetry/cpu.rs). memory_attribution, '
            'when present, is the memory of the session work and of the groups '
            'it is made of, in bytes. swap_attribution, when present, says which '
            'cgroups hold the swap, in bytes; inside it an unmeasured value is '
            'null, not absent (key set: '
            'src-tauri/src/fleet/slice_telemetry/swap.rs). cpu_caps, when '
            'present, is what a CPU limit did (plan '
            '2026-12-26-nothing-records-how-much-slower-a-loaded-server-runs-its-sessions, '
            'Phase 2). Per group, ci.slice and app.slice: limit_cores, the limit '
            'in force in hardware threads (the string "max" = NO LIMIT); '
            'held_back_usec, the time the limit held its tasks back since the '
            'previous read, in microseconds summed over CPUs, so it can exceed '
            'interval_usec; some_avg10 and some_avg60, the CPU pressure in '
            'percent; the running totals of the kernel (nr_periods, '
            'nr_throttled, throttled_usec, some_total_usec), which still give '
            'the sum over a lost sample; and for app.slice memory_some_avg10 and '
            'io_some_avg10, its memory and disk pressure in percent. For the '
            'whole machine: machine_some_usec, the increase of its CPU pressure '
            'over the same interval_usec, in microseconds, and its running total '
            'machine_some_total_usec. A consumer that enumerates slices takes '
            'only the keys ending in .slice. A map that names no slice (empty, '
            'or holding only keys that are not slices) beside slice_source '
            'linux_cgroup_v2 is a MEASUREMENT: the tree was read and no watched '
            'slice yielded a memory reading. NULL = NOT MEASURED: a non-Linux '
            'host or one with no unified cgroup hierarchy (slice_source '
            'not_supported), a non-host lane row, a value coord rejected (not an '
            'object, or over its size, key-count, depth or NUL caps), or a row '
            'from a publisher that does not send the field (any publisher but '
            'the runner, such as the supervisor, or a runner build that predates '
            'it). NEVER 0 and never an empty map standing in for unmeasured. '
            'Feeds the s11 axis of device_resource_headroom_breach, graded by '
            'coord''s resource_headroom_slice (plan '
            '2026-10-19-ci-nodes-run-the-tauri-runner-always-on-as-ci-node-role '
            'Phase 0b).'
        """
    )

    op.execute("SET LOCAL lock_timeout = DEFAULT")


def downgrade() -> None:
    """Drop the columns and restore the two comments. Exact reverse; data is lost."""
    op.execute("SET LOCAL lock_timeout = '3s'")

    op.execute(
        """
        COMMENT ON TABLE coord.fleet_machine_hourly IS
            'One row per tenant and machine per UTC hour, kept 400 days. Folded '
            'and pruned by the coord module fleet_machine_hourly from '
            'coord.device_resource_samples (7 days), coord.ci_job_observations '
            '(30 days) and coord.verification_runs; UPSERT on (tenant_id, '
            'machine_key, hour), so a re-fold rewrites the same row. Plan '
            '2026-10-17-fleet-work-placement-minimizes-time-to-merged-pr, Phase '
            '3 (D3, T3).'
        """
    )
    op.execute(
        """
        ALTER TABLE coord.fleet_machine_hourly
            DROP COLUMN IF EXISTS work_probe,
            DROP COLUMN IF EXISTS cpu_reading_support,
            DROP COLUMN IF EXISTS ci_limit,
            DROP COLUMN IF EXISTS ci_cores_mean,
            DROP COLUMN IF EXISTS sessions_cpu_pressure_mean_pct,
            DROP COLUMN IF EXISTS cpu_pressure_mean_pct,
            DROP COLUMN IF EXISTS cpu_busy_permille_p95,
            DROP COLUMN IF EXISTS cpu_busy_permille_p50,
            DROP COLUMN IF EXISTS cpu_busy_permille_mean,
            DROP COLUMN IF EXISTS runner_starts,
            DROP COLUMN IF EXISTS samples_missing,
            DROP COLUMN IF EXISTS samples_attempted
        """
    )

    op.execute(
        """
        COMMENT ON COLUMN coord.device_resource_samples.cgroup_slices IS
            'Per-slice cgroup v2 reading at sample time, a JSON object. Each '
            'top-level key ending in .slice is a watched slice '
            '(ci-runners.slice, agent-builds.slice, qontinui-runner.slice), and '
            'its value carries {memory_current, memory_high, memory_max, '
            'events:{high,max,oom_kill}, cpu:{usage_delta_usec, interval_usec}}. '
            'Bytes are numbers; the string "max" is the cgroup v2 spelling of NO '
            'LIMIT and is kept verbatim. events are monotonic counters since '
            'cgroup creation, so rising is a comparison across samples. '
            'cpu.usage_delta_usec is the CPU time the slice used since the '
            'previous read, in microseconds summed over CPUs, over '
            'cpu.interval_usec; cpu is absent on the first read after a '
            'publisher start, after a gap the publisher treats as stale, and '
            'when the slice has no delta that read (it appeared, was recreated '
            'or its counter went backwards). A slice is absent from the map when '
            'it does not exist on the machine or none of its memory files was '
            'readable, and a key the publisher could not measure is absent, '
            'never 0. ONE top-level key is NOT a slice: cpu_attribution, when '
            'present the split of the host''s CPU over the same interval into '
            'session work, CI and the rest (session_usec, ci_usec, '
            'unattributed_usec, host_usec, interval_usec and more; the full key '
            'set is in qontinui-runner '
            'src-tauri/src/fleet/slice_telemetry/cpu.rs). A consumer that '
            'enumerates slices takes only the keys ending in .slice. A map that '
            'names no slice (empty, or holding only cpu_attribution) beside '
            'slice_source linux_cgroup_v2 is a MEASUREMENT: the tree was read '
            'and no watched slice yielded a memory reading. NULL = NOT MEASURED: '
            'a non-Linux host or one with no unified cgroup hierarchy '
            '(slice_source not_supported), a non-host lane row, a value coord '
            'rejected (not an object, or over its size, key-count, depth or NUL '
            'caps), or a row from a publisher that does not send the field (any '
            'publisher but the runner, such as the supervisor, or a runner build '
            'that predates it). NEVER 0 and never an empty map standing in for '
            'unmeasured. Feeds the s11 axis of device_resource_headroom_breach, '
            'graded by coord''s resource_headroom_slice (plan '
            '2026-10-19-ci-nodes-run-the-tauri-runner-always-on-as-ci-node-role '
            'Phase 0b).'
        """
    )
    op.execute(
        """
        ALTER TABLE coord.device_resource_samples
            DROP COLUMN IF EXISTS work_probe_walk_wait_us,
            DROP COLUMN IF EXISTS work_probe_walk_wall_us,
            DROP COLUMN IF EXISTS work_probe_loop_wait_us,
            DROP COLUMN IF EXISTS work_probe_loop_wall_us,
            DROP COLUMN IF EXISTS work_probe_version,
            DROP COLUMN IF EXISTS sample_seq
        """
    )

    op.execute("SET LOCAL lock_timeout = DEFAULT")
