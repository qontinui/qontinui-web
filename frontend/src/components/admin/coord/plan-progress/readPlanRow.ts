/**
 * From one row of coord's list to the state of that plan, for its line on the
 * page of a group. A row says less than the plan's own page reads, so its
 * sentences name fewer things. The rules are the same ones.
 */

import { planTitle } from "@/app/(app)/admin/coord/plans/planList";
import { askWords } from "./asks";
import type { Outlook } from "./outlook";
import { numberInName, phaseName } from "./phaseLabels";
import type { ConfirmedPhases, PhaseRef } from "./phaseState";
import { lastChangeWords, type PlanFacts } from "./planFacts";
import { planStateOf, type PlanState } from "./planState";
import { documentSays, statusKindOf } from "./statusWords";
import type { PhaseLeft, PlanRow } from "./types";
import { msOf, withoutMarks } from "./words";

/** "3" and "the name" of "Phase 3 — the name". */
export function phaseLeftOf(p: PhaseLeft): PhaseRef {
  const written = p.name ?? "";
  return {
    number: p.label ?? numberInName(written) ?? String(p.number ?? ""),
    name: phaseName(written),
  };
}

function confirmedOf(phases: PlanRow["phases"]): ConfirmedPhases | null {
  if (phases === null) return null;
  return {
    declared: phases.declared,
    confirmed: phases.confirmed,
    left: phases.left.map(phaseLeftOf),
    wholePlan: false,
  };
}

function outlookOfRow(row: PlanRow): Outlook {
  const n = row.waits_count;
  const waits = `It waits for ${n === 1 ? "one thing" : `${n} things`}.`;
  if (row.starts_next)
    return {
      kind: "will_start",
      sentence: `A session is set to start.${n > 0 ? ` ${waits}` : ""}`,
    };
  if (n > 0)
    return {
      kind: "waits_only",
      sentence: `${waits} After ${n === 1 ? "that" : "them"}, nothing is set to start.`,
    };
  return row.class === "blocked_on_dependency"
    ? {
        kind: "waits_only",
        sentence:
          "It waits for another plan. After that, nothing is set to start.",
      }
    : { kind: "none" };
}

function workingOf(working: PlanRow["working_now"]): PlanFacts["working"] {
  if (working === null) return null;
  return working ? [{ name: null, at: null }] : [];
}

export function factsOfRow(row: PlanRow, now: number): PlanFacts {
  const confirmed = confirmedOf(row.phases);
  const open = row.pull_request_open;
  return {
    now,
    reading:
      row.progress === "not_read_yet"
        ? "Coord is still reading how far this plan got."
        : null,
    status: {
      kind: statusKindOf(row.status),
      word: row.status,
      since: null,
      wasStarted: row.started_at !== null,
    },
    documentSays: documentSays(row.document_status),
    confirmed,
    asks: row.asks?.map((ask) => ({ ...askWords(ask), then: null })) ?? null,
    working: workingOf(row.working_now),
    outlook: outlookOfRow(row),
    failedStart: null,
    unfinished: open === false ? [] : [{ name: null, open: open === true }],
    landedWithoutPhase: 0,
    quiet: row.class === "stalled",
    lastChangeAt: msOf(row.last_change.at),
    lastChangeWas: lastChangeWords(row.last_change),
    sessions: null,
    unreadPlans: 0,
    blockedBecause: null,
    incompleteSessions: 0,
    untouched:
      row.started_at === null &&
      (confirmed?.confirmed ?? 0) === 0 &&
      row.pull_requests_landed === 0 &&
      open === false,
  };
}

export interface PlanRowReading {
  title: string;
  state: PlanState;
}

export function readPlanRow(row: PlanRow, now: number): PlanRowReading {
  return {
    title: withoutMarks(planTitle(row.title, row.slug)),
    state: planStateOf(factsOfRow(row, now)),
  };
}
