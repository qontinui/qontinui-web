/**
 * A synthetic schedule for the blocks that show the Timeline elsewhere
 * (`overview-kpi`, `overview-timeline`, `overview-plan-vs-actual`): the
 * Timeline's own envelope shape (`GET /api/v1/overview/schedule`), built from
 * the Timeline's fixtures. Every name and date is invented.
 *
 * Three phases: F1 done on a recorded run, F2 under way and forecast three
 * weeks late, F3 not confirmed. Two gates, one decided.
 */

import {
  envelope,
  known,
  milestone,
  phase,
  unknown,
} from "@/app/(app)/overview/_lib/schedule-fixtures";
import type {
  ForecastValue,
  GateView,
  PhaseView,
  ScheduleEnvelope,
} from "@/app/(app)/overview/_lib/schedule-api";

export const FORECAST_VALUE: ForecastValue = {
  planned_finish: "2027-01-22",
  forecast_finish: "2027-02-12",
  slip_days: 21,
  position: "in_progress",
  current_phase: { code: "F2", name: "First release" },
  next_phase: { code: "F3", name: "Rollout" },
};

export const PHASES: PhaseView[] = [
  phase(1, "F1", "Foundation", {
    state: "done",
    actual_start: known("2026-10-19", "coord_work_unit"),
    actual_end: known("2026-11-13", "coord_work_unit"),
    planned_end: known("2026-11-13", "coord_document"),
  }),
  phase(2, "F2", "First release", {
    state: "in_progress",
    actual_start: known("2026-11-16", "coord_work_unit"),
    actual_end: unknown("not_recorded"),
    planned_end: known("2026-12-18", "coord_document"),
  }),
  phase(3, "F3", "Rollout", {
    planned_end: known("2027-01-22", "coord_document"),
  }),
];

export const GATES: GateView[] = [
  {
    id: "g1",
    title: "Foundation review",
    verdict: "passed",
    decided_at: "2026-11-13T09:00:00Z",
    unit_slug: null,
  },
  {
    id: "g2",
    title: "Release readiness",
    verdict: "pending",
    decided_at: null,
    unit_slug: null,
  },
];

/** The schedule with every figure known. */
export function knownSchedule(
  over: Partial<ScheduleEnvelope> = {}
): ScheduleEnvelope {
  const base = envelope();
  return {
    ...base,
    phases: known<PhaseView[]>(PHASES, "coord_delivery"),
    milestones: {
      items: known([milestone("Launch review", "2026-12-01")]),
      unreadable_rows: [],
    },
    gates: { ...base.gates, items: known(GATES, "coord_gates") },
    forecast: known(FORECAST_VALUE, "derived"),
    ...over,
  };
}
