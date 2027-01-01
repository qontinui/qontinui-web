/**
 * Rows and answers for the gates tests that do not go through the whole fake
 * coord of `page.reach.test.tsx`: the page's hooks, the decision walk, the read
 * claims and the two small page tests.
 */
import type {
  DevOverview,
  DevOverviewQuery,
  GateOverviewRow,
} from "@/services/admin-dev-service";

export const NOW = Date.parse("2026-12-07T12:00:00Z");

/** Gate `n`, `n` minutes old: a higher `n` is older. */
export function gate(
  n: number,
  overrides: Partial<GateOverviewRow> = {}
): GateOverviewRow {
  const hex = n.toString(16).padStart(8, "0");
  return {
    gate_id: `${hex}-0000-4000-8000-000000000000`,
    claim_kind: null,
    resource_key: null,
    plan_id: null,
    plan_slug: `plan-${n}`,
    work_unit_id: null,
    work_unit_slug: null,
    phase_name: `phase ${n}`,
    predicate: { kind: "pr_merged" },
    verdict: "open",
    verdict_reason: null,
    shadow_reap_signal: null,
    shadow_reap_at: null,
    registered_by: null,
    tenant_id: "t-1",
    created_at: new Date(NOW - n * 60_000).toISOString(),
    evaluated_at: null,
    cleared_at: null,
    muted: false,
    snoozed_until: null,
    clearance_audience: "agent",
    continuation_spawn: null,
    continuation_dispatched_at: null,
    continuation_consumed_at: null,
    continuation_consumed_by: null,
    continuation_consumed_outcome: null,
    continuation_cancelled_at: null,
    continuation_cancelled_by: null,
    continuation_cancel_reason: null,
    continuation_deferred_at: null,
    continuation_deferred_reason: null,
    continuation_deferred_count: 0,
    continuation_expired_at: null,
    continuation_expired_reason: null,
    continuation_action: null,
    continuation_will_dispatch: null,
    title: `Gate number ${n}`,
    measures: "m",
    progress: {
      basis: "binary",
      current: null,
      target: null,
      unit: null,
      fraction: null,
      eta: null,
      eta_confidence: "none",
    },
    age_secs: n * 60,
    stale: false,
    ...overrides,
  };
}

const COUNTS: DevOverview["counts"] = {
  total: 0,
  open: 0,
  cleared: 0,
  cleared_today: 0,
  failed: 0,
  stale: 0,
  muted: 0,
  snoozed: 0,
  archived: 0,
  would_reap: 0,
};

/** One page of a coord that pages and echoes what `q` asked for. */
export function answer(
  gates: GateOverviewRow[],
  q: DevOverviewQuery = {},
  extra: Partial<DevOverview> = {}
): DevOverview {
  return {
    generated_at: new Date(NOW).toISOString(),
    gates,
    counts: { ...COUNTS, open: gates.length, total: gates.length },
    rollouts: {
      auto_merge: { enabled: [], disabled: [] },
      auto_merge_enabled: true,
      features: [],
    },
    count: gates.length,
    shown: gates.length,
    limit: q.limit ?? 200,
    total: null,
    truncated: false,
    bound_kind: "complete",
    next_cursor: null,
    available: true,
    enumerate_via: null,
    matching_total: gates.length,
    cursor_applied: q.cursor !== undefined,
    filters_applied: {
      verdict: q.verdict ?? null,
      audience: q.audience ?? null,
      predicate_kind: q.predicateKind ?? null,
      muted: q.muted ?? null,
      q: q.q ?? null,
      gate_id: q.gateId ?? null,
      archived_excluded: !q.includeArchived,
      would_reap: q.wouldReap === true,
    },
    ...extra,
  };
}

/** What the backend adds to a last-known-good copy it serves while coord is away. */
export const RECONNECTING: Partial<DevOverview> = {
  coord_reconnecting: true,
  coord_error: "x",
  last_good_generated_at: new Date(NOW).toISOString(),
};
