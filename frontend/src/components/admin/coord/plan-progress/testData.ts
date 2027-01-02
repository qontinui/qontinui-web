/**
 * Small answers for the tests of this folder, written by hand after the shapes
 * coord sends. No recorded answer is kept here.
 */

import {
  NOT_READ,
  read,
  type Ask,
  type GateRow,
  type PlanGates,
  type PlanProgressAnswer,
  type PlanProgressInput,
  type PlanRecord,
  type PlanRow,
  type PlansProgressAnswer,
  type PlansView,
} from "./types";
import { DAY } from "./words";

/** Noon on 2 January 2027, local time. */
export const NOW = new Date(2027, 0, 2, 12, 0).getTime();

export function daysAgo(days: number): string {
  return new Date(NOW - days * DAY).toISOString();
}

export function inDays(days: number): string {
  return daysAgo(-days);
}

export const SLUG = "2026-12-01-a-plan";
export const UNIT_ID = "unit-of-this-plan";

let counter = 0;

/** An open gate that waits for a pull request, unless it says otherwise. */
export function gate(more: Partial<GateRow> = {}): GateRow {
  counter += 1;
  return {
    gate_id: `gate-${counter}`,
    claim_kind: null,
    resource_key: null,
    plan_id: null,
    phase_name: null,
    predicate: landing(4760),
    verdict: "open",
    verdict_reason: null,
    registered_by: "device-1",
    created_at: daysAgo(6),
    evaluated_at: daysAgo(0),
    cleared_at: null,
    clearance_audience: "agent",
    muted: false,
    snoozed_until: null,
    archived_at: null,
    work_unit_id: UNIT_ID,
    continuation_will_dispatch: null,
    continuation_action: null,
    continuation_state: null,
    ...more,
  };
}

export function landing(number: number, repo = "qontinui/qontinui-coord") {
  return { kind: "pr_merged", repo, pr_number: number };
}

/** A session is set to start when the gate ends. */
export const STARTS: Partial<GateRow> = {
  continuation_action: "run_skill",
  continuation_will_dispatch: true,
  continuation_state: "never_dispatched",
};

/** Its session started three days ago and reported its work complete. */
export const DID_START: Partial<GateRow> = {
  verdict: "cleared",
  cleared_at: daysAgo(3),
  continuation_action: "run_skill",
  continuation_will_dispatch: false,
  continuation_state: "work_completed",
  continuation_dispatched_at: daysAgo(3),
  continuation_consumed_at: daysAgo(3),
};

export function gatesOf(rows: GateRow[], complete = true): PlanGates {
  return { rows, complete };
}

export function record(
  more: Partial<PlanRecord["unit"]> = {},
  rest: Partial<PlanRecord> = {}
): PlanRecord {
  return {
    unit: {
      id: UNIT_ID,
      slug: SLUG,
      title: "Plan: A plan with four phases",
      status: "in_progress",
      created_at: daysAgo(60),
      first_in_progress_at: daysAgo(50),
      metadata: {
        phases: [
          { index: 1, name: "Phase 1 — The first part" },
          { index: 2, name: "Phase 2 — The second part" },
          { index: 3, name: "Phase 3 — The third part" },
          { index: 4, name: "Phase 4 — The last part" },
        ],
      },
      ...more,
    },
    history: [
      {
        from_status: "vetted",
        to_status: "in_progress",
        transitioned_at: daysAgo(50),
        reason: null,
      },
    ],
    documentStatus: null,
    documentRead: true,
    ...rest,
  };
}

/** Everything was read, one phase of four is confirmed, nothing follows, and
 *  nothing has happened for 50 days. */
export function input(
  more: Partial<PlanProgressInput> = {}
): PlanProgressInput {
  return {
    slug: SLUG,
    now: NOW,
    record: read(record()),
    proof: read({
      phases_declared_indices: [1, 2, 3, 4],
      phases_delivered: [1],
      phases_attested: [],
      phases_remaining: [2, 3, 4],
    }),
    citations: read([]),
    gates: read(gatesOf([])),
    answer: NOT_READ,
    workingNow: read([]),
    questions: new Map(),
    ...more,
  };
}

/** Coord's answer for a plan about which nothing is known but that it is there. */
export function answer(
  more: Partial<PlanProgressAnswer> = {}
): PlanProgressAnswer {
  return {
    generated_at: daysAgo(0),
    slug: SLUG,
    class: { state: "read", class: "stalled", rule: "No change for 14 days." },
    last_change: { state: "read", at: daysAgo(28), kind: "status" },
    decisions: { state: "read", items: [] },
    starts: { state: "read", items: [] },
    waits_for_plans: { state: "read", items: [] },
    pull_requests: { state: "read", items: [] },
    sessions: { state: "read", total: 0, unresolved: 0, items: [] },
    working_now: { state: "read", items: [] },
    ...more,
  };
}

export function ask(more: Partial<Ask> = {}): Ask {
  return {
    kind: "approval",
    text: "May the old table be deleted?",
    gate_id: null,
    question_id: null,
    phase_name: null,
    since: daysAgo(6),
    ...more,
  };
}

/** A stopped plan as coord's list sends it. */
export function row(more: Partial<PlanRow> = {}): PlanRow {
  return {
    slug: SLUG,
    title: "Plan: A plan with four phases",
    status: "in_progress",
    class: "stalled",
    repos: ["qontinui-coord"],
    started_at: daysAgo(50),
    last_change: { at: daysAgo(28), kind: "status" },
    group: "several_phases_left",
    progress: "read",
    phases: {
      read_at: daysAgo(0),
      declared: 4,
      confirmed: 1,
      left_count: 3,
      left: [
        { number: 2, label: null, name: "Phase 2 — The second part" },
        { number: 3, label: null, name: "Phase 3 — The third part" },
        { number: 4, label: null, name: "Phase 4 — The last part" },
      ],
      partial: false,
    },
    pull_requests_landed: 1,
    waits_count: 0,
    starts_next: false,
    working_now: false,
    pull_request_open: false,
    asks: [],
    document_status: null,
    ...more,
  };
}

/** One answer of coord's list. */
export function listOf(
  view: PlansView,
  plans: PlanRow[],
  more: Partial<PlansProgressAnswer> = {}
): PlansProgressAnswer {
  const n = plans.length;
  return {
    generated_at: daysAgo(0),
    view,
    counts: {
      stopped: 0,
      ends_without_restart: 0,
      needs_operator: 0,
      [view]: n,
    },
    groups: null,
    rule: "A plan has stopped when nothing changed on it for 14 days.",
    progress_known: { plans: n, known: n, reading: false },
    left_out: null,
    total: n,
    shown: n,
    truncated: false,
    not_found: null,
    plans,
    document_status_read: true,
    ...more,
  };
}
