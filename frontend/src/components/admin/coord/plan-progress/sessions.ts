/**
 * The sessions that worked on a plan, the newest first.
 *
 * Coord's read for one plan names the first 100 and counts the rest. Without it only those are
 * known that the plan's gates started, and the page says so.
 */

import { startedAt } from "./gateRoles";
import { phasesNamedBy, phaseWords } from "./phaseLabels";
import {
  eitherPart,
  mapPart,
  partOfAnswer,
  type Part,
  type GateRow,
  type PlanProgressInput,
  type ServedSession,
} from "./types";
import {
  agoWords,
  closingWords,
  counted,
  msOf,
  sessionName,
  shortened,
} from "./words";

/** What a session's last known time stands for. */
export type SessionMoment = "ended" | "reported" | "started";

export interface SessionLine {
  key: string;
  /** Null when only its start is known. */
  id: string | null;
  name: string | null;
  computer: string | null;
  /** What it did for the plan: "started for phase 3". */
  what: string;
  /** The phases it was started for; none when it was for the whole plan. */
  phases: string[];
  startedAt: number | null;
  /** The latest time that is known of it. */
  lastAt: number | null;
  lastWas: SessionMoment;
  /** How it ended, or that it has not. */
  end: string;
  /** Whether it has ended; null when that is not known. */
  over: boolean | null;
  /** A whole sentence about how it stands, when `end` makes none. */
  stands?: string | null;
  /** What it said when it closed, or why it gave up. */
  closingLine: string | null;
  /** It ended, and it did not say that its work is complete. */
  incomplete: boolean;
}

export interface SessionReading {
  /** The sessions that the plan's gates did not start: "read" when they are
   *  among these lines. */
  others: Part<unknown>["state"];
  total: number;
  /**
   * False when `total` can be too high: the start by a gate and the pull
   * request of one session are two lines once coord has forgotten the session,
   * and nothing tells that they belong together. Nor can it be told of those
   * that coord counts but does not send, which are the ones after the first 100.
   */
  exact: boolean;
  /** True when `total` can be too low, because not every gate was read. */
  atLeast?: boolean;
  /** Sessions that coord cannot place in this project. Not in `total`. */
  unresolved: number;
  /** One line for each session. */
  lines: SessionLine[];
  /** What each of them did for the plan, which can be more than one thing. */
  entries: SessionLine[];
}

export const NEVER = "never reported";
const GAVE_UP = "gave up";

function startedFor(phases: readonly string[]): string {
  const words = phaseWords(phases);
  return words ? `started for ${words}` : "started by one of its gates";
}

/** Coord may add a word that is not here yet. */
const SERVED_WHAT: Readonly<Record<string, string>> = {
  worktree: "worked on its code",
  pull_request: "opened one of its pull requests",
  declared: "said that it works on this plan",
};

export const END_NOT_KNOWN = "end not known";

const SERVED_END: Readonly<Record<string, string>> = {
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

function lastOf(s: ServedSession): Pick<SessionLine, "lastAt" | "lastWas"> {
  const moments: Pick<SessionLine, "lastAt" | "lastWas">[] = [
    { lastWas: "ended", lastAt: msOf(s.ended_at) },
    { lastWas: "reported", lastAt: msOf(s.last_report_at) },
    { lastWas: "started", lastAt: msOf(s.started_at) },
  ];
  return moments.reduce((last, next) =>
    (next.lastAt ?? 0) > (last.lastAt ?? 0) ? next : last
  );
}

function ofServed(s: ServedSession, index: number): SessionLine {
  const phases = s.via === "gate" ? phasesNamedBy(s.phase_name) : [];
  const end = SERVED_END[s.end ?? ""];
  return {
    key: `${s.session_id ?? "session"}-${s.gate_id ?? index}`,
    id: s.session_id,
    name: sessionName(s.name),
    computer: s.computer,
    what:
      s.via === "gate"
        ? startedFor(phases)
        : (SERVED_WHAT[s.via] ?? "worked for this plan"),
    phases,
    startedAt: msOf(s.started_at),
    ...lastOf(s),
    end: end ?? END_NOT_KNOWN,
    // Silence is no proof: a session can have run and never have reported.
    over:
      end === undefined || s.end === "never_reported" ? null : s.end !== "open",
    closingLine: closingWords(s.closing_line),
    incomplete: INCOMPLETE.has(s.end),
  };
}

const GATE_END: Readonly<Record<string, string>> = {
  work_completed: "reported its work complete",
  work_abandoned: GAVE_UP,
  // It ended, and it did not say how its work went.
  work_unreported: "closed",
};

function ofGate(g: GateRow): SessionLine {
  const at = startedAt(g);
  const end = GATE_END[g.continuation_state ?? ""];
  const phases = phasesNamedBy(g.phase_name);
  return {
    key: g.gate_id,
    id: null,
    name: null,
    computer: null,
    what: startedFor(phases),
    phases,
    startedAt: at,
    lastAt: at,
    lastWas: "started",
    end: end ?? "no report yet",
    // Nobody told coord yet, and the session can be gone all the same.
    over: end === undefined ? null : true,
    closingLine: null,
    incomplete: end !== undefined && g.continuation_state !== "work_completed",
  };
}

/** The newest first. Coord gives all lines of one session the same last
 *  report, so the later start decides between them. */
const newestFirst = (a: SessionLine, b: SessionLine) =>
  (b.lastAt ?? 0) - (a.lastAt ?? 0) || (b.startedAt ?? 0) - (a.startedAt ?? 0);

/** The first line of each key; those without one all stay. */
function firstOfEach(
  lines: readonly SessionLine[],
  keyOf: (line: SessionLine) => string | null
): SessionLine[] {
  const seen = new Set<string>();
  return lines.filter((line) => {
    const key = keyOf(line);
    if (key === null) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** A session that answered two gates is sent twice. It ended as the one that
 *  began last says, and it worked on the phases of both. */
function onceEach(entries: readonly SessionLine[]): SessionLine[] {
  return firstOfEach(entries, ({ id }) => id).map((line) => {
    if (line.id === null) return line;
    const phases = [
      ...new Set(
        entries.filter((e) => e.id === line.id).flatMap((e) => e.phases)
      ),
    ].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    const started = line.what.startsWith("started");
    return {
      ...line,
      key: line.id,
      phases,
      what: started ? startedFor(phases) : line.what,
    };
  });
}

/** From coord's read for one plan; until that is there, from the gates. */
export function readSessions(input: PlanProgressInput): Part<SessionReading> {
  const served = partOfAnswer(input.answer, "sessions");
  return eitherPart(
    mapPart(served, ({ total, unresolved, items }): SessionReading => {
      const entries = firstOfEach(
        items.map(ofServed).sort(newestFirst),
        ({ id, phases, what }) => id && [id, what, ...phases].join(" ")
      );
      const lines = onceEach(entries);
      return {
        others: "read",
        // Coord counts entries, and these are fewer sessions.
        total: total - (items.length - lines.length),
        exact:
          total === items.length &&
          // One alone cannot be counted twice.
          (total < 2 || items.every((s) => s.session_id !== null)),
        unresolved,
        lines,
        entries,
      };
    }),
    mapPart(input.gates, ({ rows, complete }): SessionReading => {
      const started = rows
        .filter((g) => startedAt(g) !== null)
        .map(ofGate)
        .sort(newestFirst);
      return {
        others: served.state,
        total: started.length,
        exact: true,
        atLeast: !complete,
        unresolved: 0,
        lines: started,
        entries: started,
      };
    })
  );
}

/** How many of the last ones ended without saying that they are done. */
export function incompleteInARow(lines: readonly SessionLine[]): number {
  const first = lines.findIndex((l) => !l.incomplete);
  return first === -1 ? lines.length : first;
}

/** In quotes, and with one full stop, whether or not the text brought its own. */
function quoted(text: string): string {
  const words = shortened(text, 200).replace(/\.+$/, "");
  return /[?!…]$/.test(words) ? `“${words}”` : `“${words}”.`;
}

/** "The last session worked on phase 3, 16 days ago." */
function lastWords(last: SessionLine, now: number): string {
  const when = last.lastAt === null ? "" : `, ${agoWords(last.lastAt, now)}`;
  // "started for phase 3" needs the verb, "opened one of its pull requests"
  // has one.
  const began = `The last session ${last.what.startsWith("started") ? "was " : ""}${last.what}${when}`;
  if (last.end === NEVER) return `${began}, and never reported.`;
  if (last.over === null && last.id === null)
    return `${began}. What became of it is not known.`;
  const did = last.name
    ? `${last.name} worked on it last`
    : `The last session worked on ${phaseWords(last.phases) ?? "it"}`;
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
  { others, total, exact, atLeast, lines }: SessionReading,
  now: number
): string | null {
  const [last] = lines;
  if (others === "reading") return null;
  if (others === "not_read") {
    if (!last) return null;
    const when = last.lastAt === null ? "" : agoWords(last.lastAt, now);
    const which = when && total > 1 ? `the last one ${when}` : when;
    return `Its gates started ${atLeast ? "at least " : ""}${counted(total, "session")}${which && `, ${which}`}. Others are not known.`;
  }
  if (!last) return "No session is known to have worked on it.";
  const before = `${exact ? "" : "Up to "}${counted(total - 1, "other")} before.`;
  return `${lastWords(last, now)}${total > 1 ? ` ${before}` : ""}`;
}
