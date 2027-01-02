/**
 * The sessions that worked on a plan, the newest first.
 *
 * Coord's read for one plan names all of them. Without it only those are
 * known that the plan's gates started, and the page says so.
 */

import { startedAt } from "./gateRoles";
import { phasesNamedBy } from "./phaseLabels";
import {
  servedPart,
  valueOf,
  type GateRow,
  type PlanProgressInput,
  type ServedSession,
} from "./types";
import { agoWords, counted, listWords, msOf, shortened } from "./words";

export interface SessionLine {
  key: string;
  /** Null when only its start is known. */
  id: string | null;
  name: string | null;
  computer: string | null;
  /** What it did for the plan: "started for phase 3". */
  what: string;
  /** "phase 3"; null when it was not started for certain phases. */
  phase: string | null;
  startedAt: number | null;
  /** Its last report, or its start when it never reported. */
  lastAt: number | null;
  /** How it ended, or that it has not. */
  end: string;
  /** False only for one that has not ended. */
  over: boolean;
  /** What it said when it closed, or why it gave up. */
  closingLine: string | null;
  /** It ended, and it did not say that its work is complete. */
  incomplete: boolean;
}

export interface SessionReading {
  /** False when only those are known that the plan's gates started. */
  all: boolean;
  total: number;
  /** Sessions that coord cannot place in this project. Not in `total`. */
  unresolved: number;
  lines: SessionLine[];
}

const NEVER = "never reported";
const GAVE_UP = "gave up";

/** "phase 3", "phases 3 and 4". */
function phaseWords(phaseName: string | null | undefined): string | null {
  const phases = phasesNamedBy(phaseName);
  return phases.length === 0
    ? null
    : `${phases.length === 1 ? "phase" : "phases"} ${listWords(phases)}`;
}

function startedFor(phase: string | null): string {
  return phase ? `started for ${phase}` : "started by one of its gates";
}

const SERVED_WHAT: Record<Exclude<ServedSession["via"], "gate">, string> = {
  worktree: "worked on its code",
  pull_request: "opened one of its pull requests",
  declared: "said that it works on this plan",
};

const SERVED_END: Record<NonNullable<ServedSession["end"]>, string> = {
  finished: "finished",
  gave_up: GAVE_UP,
  closed: "closed",
  never_reported: NEVER,
  open: "not finished yet",
};

const INCOMPLETE: ReadonlySet<ServedSession["end"]> = new Set([
  "gave_up",
  "closed",
  "never_reported",
]);

function ofServed(s: ServedSession, index: number): SessionLine {
  const started = msOf(s.started_at);
  const phase = s.via === "gate" ? phaseWords(s.phase_name) : null;
  return {
    key: s.session_id ?? `${s.gate_id ?? "session"}-${index}`,
    id: s.session_id,
    name: s.name,
    computer: s.computer,
    what: s.via === "gate" ? startedFor(phase) : SERVED_WHAT[s.via],
    phase,
    startedAt: started,
    lastAt: msOf(s.last_report_at) ?? msOf(s.ended_at) ?? started,
    end: s.end === null ? "how it ended is not known" : SERVED_END[s.end],
    over: s.end !== "open",
    closingLine: s.closing_line?.trim() || null,
    incomplete: INCOMPLETE.has(s.end),
  };
}

const GATE_END: Readonly<Record<string, string>> = {
  work_completed: "reported its work complete",
  work_abandoned: GAVE_UP,
  work_unreported: NEVER,
};

function ofGate(g: GateRow): SessionLine {
  const at = startedAt(g);
  const end = GATE_END[g.continuation_state ?? ""];
  const phase = phaseWords(g.phase_name);
  return {
    key: g.gate_id,
    id: null,
    name: null,
    computer: null,
    what: startedFor(phase),
    phase,
    startedAt: at,
    lastAt: at,
    end: end ?? "no report yet",
    over: end !== undefined,
    closingLine: null,
    incomplete: end !== undefined && g.continuation_state !== "work_completed",
  };
}

/** Null when neither coord's read nor the gates were read. */
export function readSessions(input: PlanProgressInput): SessionReading | null {
  const newestFirst = (a: SessionLine, b: SessionLine) =>
    (b.lastAt ?? 0) - (a.lastAt ?? 0);
  const served = servedPart(input.answer, "sessions");
  if (served)
    return {
      all: true,
      total: served.total,
      unresolved: served.unresolved,
      lines: served.items.map(ofServed).sort(newestFirst),
    };
  const gates = valueOf(input.gates);
  if (!gates) return null;
  const lines = gates.rows
    .filter((g) => startedAt(g) !== null)
    .map(ofGate)
    .sort(newestFirst);
  return { all: false, total: lines.length, unresolved: 0, lines };
}

/** How many of the last ones ended without saying that they are done. */
export function incompleteInARow(lines: readonly SessionLine[]): number {
  const first = lines.findIndex((l) => !l.incomplete);
  return first === -1 ? lines.length : first;
}

/** In quotes, and with one full stop, whether or not the text brought its own. */
function quoted(text: string): string {
  const words = shortened(text, 200).replace(/\.$/, "");
  return /[?!…]$/.test(words) ? `“${words}”` : `“${words}”.`;
}

/** "The last session worked on phase 3, 16 days ago." */
function lastWords(last: SessionLine, now: number): string {
  const when = last.lastAt === null ? "" : `, ${agoWords(last.lastAt, now)}`;
  if (last.end === NEVER)
    return `The last session was ${last.what}${when}, and never reported.`;
  const did = last.name
    ? `${last.name} worked on it last`
    : `The last session worked on ${last.phase ?? "it"}`;
  return [
    did,
    when,
    last.end === GAVE_UP && ", and gave up",
    last.closingLine ? `: ${quoted(last.closingLine)}` : ".",
    last.id === null && " Its name is no longer known.",
  ]
    .filter(Boolean)
    .join("");
}

/** One line on who worked on the plan last; null when nobody is known to. */
export function lastSessionWords(
  { all, total, lines }: SessionReading,
  now: number
): string | null {
  const [last] = lines;
  if (!all) {
    if (!last) return null;
    const when = last.lastAt === null ? "" : agoWords(last.lastAt, now);
    const which = when && total > 1 ? `the last one ${when}` : when;
    return `Its gates started ${counted(total, "session")}${which && `, ${which}`}. Others are not known.`;
  }
  if (!last) return "No session is known to have worked on it.";
  const before = total > 1 ? ` ${counted(total - 1, "other")} before.` : "";
  return `${lastWords(last, now)}${before}`;
}
