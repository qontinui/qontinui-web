/**
 * From one row of coord's list to the state of that plan, for its line in a
 * list. A row says less than the plan's own page reads, so its sentences name
 * fewer things. The rules are the same ones.
 */

import { planTitle } from "@/app/(app)/admin/coord/plans/planList";
import { askWords } from "./asks";
import type { Outlook } from "./outlook";
import { numberInName, phaseName } from "./phaseLabels";
import type { ConfirmedPhases, PhaseRef } from "./phaseProof";
import { lastChangeWords, type PlanFacts } from "./planFacts";
import { planStateOf, type PlanState } from "./planState";
import { documentSays, statusKindOf } from "./statusWords";
import type { PhaseLeft, PlanRow } from "./types";
import { counted, msOf, withoutMarks } from "./words";

/** "3" and "the name" of "Phase 3 — the name". */
export function phaseLeftOf(p: PhaseLeft): PhaseRef {
  const written = p.name ?? "";
  const number = p.label ?? numberInName(written) ?? String(p.number ?? "");
  return { number, name: phaseName(written) };
}

/** The phases of a plan, or null when coord did not read all of them. */
function phasesOf({ phases }: PlanRow): NonNullable<PlanRow["phases"]> | null {
  return phases === null || phases.partial ? null : phases;
}

function confirmedOf(row: PlanRow): ConfirmedPhases | null {
  const phases = phasesOf(row);
  if (phases === null) return null;
  return {
    declared: phases.declared,
    confirmed: phases.confirmed,
    left: phases.left.map(phaseLeftOf),
    wholePlan: false,
  };
}

/** "2 things"; null for a plan that waits for nothing. */
export function waitsFor(row: PlanRow): string | null {
  const n = row.waits_count;
  if (n > 0) return n === 1 ? "one thing" : `${n} things`;
  // Coord puts a plan that is marked as blocked, and has no open gate, into
  // this class too.
  return row.class === "blocked_on_dependency" &&
    statusKindOf(row.status) !== "blocked"
    ? "another plan"
    : null;
}

function outlookOfRow(row: PlanRow): Outlook {
  const n = row.waits_count;
  const waits = waitsFor(row);
  if (row.starts_next)
    return {
      kind: "will_start",
      sentence: `A session is set to start.${n > 0 ? ` It waits for ${waits}.` : ""}`,
    };
  return waits === null
    ? { kind: "none" }
    : {
        kind: "waits_only",
        sentence: `It waits for ${waits}. After ${n > 1 ? "them" : "that"}, nothing is set to start.`,
        lost: null,
      };
}

function workingOf(working: PlanRow["working_now"]): PlanFacts["working"] {
  if (working === null) return null;
  return working ? [{ name: null, at: null }] : [];
}

function isUntouched(
  row: PlanRow,
  confirmed: PlanFacts["confirmed"]
): boolean | null {
  const { started_at, pull_requests_landed: landed, pull_request_open } = row;
  if (
    started_at !== null ||
    (confirmed?.confirmed ?? 0) > 0 ||
    (landed ?? 0) > 0 ||
    pull_request_open === true
  )
    return false;
  return confirmed === null || landed === null || pull_request_open === null
    ? null
    : true;
}

export function factsOfRow(row: PlanRow, now: number): PlanFacts {
  const confirmed = confirmedOf(row);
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
    // Whether the library was read is known for the whole list.
    documentRead: true,
    confirmed,
    asks: row.asks?.map((ask) => ({ ...askWords(ask), then: null })) ?? null,
    asksUnread: row.asks === null,
    working: workingOf(row.working_now),
    outlook: outlookOfRow(row),
    failedStart: null,
    unfinished: open === false ? [] : [{ name: null, open: open === true }],
    landedWithoutPhase: 0,
    quiet: row.class === "stalled",
    lastChangeAt: msOf(row.last_change.at),
    landedOnUnknownDay: false,
    lastChangeWas: lastChangeWords(row.last_change),
    sessions: null,
    unreadPlans: 0,
    blockedBecause: null,
    incompleteSessions: 0,
    unplaced: 0,
    untouched: isUntouched(row, confirmed),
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

/** "3 of 4 phases"; null for a plan that names none or was not read. */
export function phasesMark(row: PlanRow): string | null {
  const phases = phasesOf(row);
  return phases === null || phases.declared === 0
    ? null
    : `${phases.confirmed} of ${counted(phases.declared, "phase")}`;
}

/** "Phase 4: The last part". */
export function phaseWords(left: PhaseLeft): string {
  const { number, name } = phaseLeftOf(left);
  if (!number) return name || "a phase without a name";
  return name ? `Phase ${number}: ${name}` : `Phase ${number}`;
}

export const landedWords = (row: PlanRow): string =>
  row.pull_requests_landed
    ? `${counted(row.pull_requests_landed, "pull request")} landed`
    : "No pull request landed";

/** What is not confirmed, the first of it by name. */
export function missingWords(row: PlanRow): string {
  if (row.progress === "not_read_yet")
    return "Coord is still reading how far it got";
  const phases = phasesOf(row);
  if (phases === null) return "How far it got could not be read";
  const { declared, left, left_count } = phases;
  if (declared === 0) return `Names no phases. ${landedWords(row)}`;
  if (left_count === 0) return "Every phase is confirmed";
  const [first] = left;
  if (first === undefined) return counted(left_count, "phase");
  const named = phaseWords(first);
  return left_count === 1 ? named : `${named}, and ${left_count - 1} more`;
}
