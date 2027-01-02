/** The words around a wait on a plan's page: what follows it, and when. */
import { promisesSession } from "./gateRoles";
import { phasesNamedBy, phaseWords } from "./phaseLabels";
import type { Start, WaitReading } from "./starts";
import { valueOf, type Part } from "./types";
import type { Wait } from "./waits";
import { counted, dayAndTimeWords, dayWords, onDayWords } from "./words";

/** What is not known about the plans that come first; null when all is. */
export function unreadPlansWords(plans: number | null): string | null {
  if (plans === 0) return null;
  if (plans === null)
    return "Whether other plans must ship first could not be read.";
  return `It names ${counted(plans, "plan that comes", "plans that come")} first. Whether ${plans === 1 ? "it has" : "they have"} shipped is not known.`;
}

/** A count stands there only when it is the whole count. */
export function waitsHeading(part: Part<WaitReading>): string {
  const waits = valueOf(part);
  const count = waits?.waits.length ?? 0;
  const more = !waits?.complete || waits.unreadDependencies !== 0;
  if (count === 0) return more ? "What it waits for" : "Waits for nothing";
  return more ? `Waits for at least ${count}` : `Waits for ${count}`;
}

/** How many others a session also waits for; 0 when it needs none of them. */
function othersOf(wait: Wait, starts: readonly Start[]): number {
  const counts = starts
    .filter((s) => s.possible && s.waits.includes(wait))
    .map((s) => s.waits.length - 1);
  return counts.length > 0 ? Math.min(...counts) : 0;
}

/** How many sessions start after this wait alone. */
const startsAfter = (wait: Wait, starts: readonly Start[]): number =>
  starts.filter(
    (s) => s.possible && s.waits.length === 1 && s.waits[0] === wait
  ).length;

/** The phases of the sessions that follow. Where no gate of this wait starts
 *  one, those it is for. */
function phasesOf({ gates, phases }: Wait): string | null {
  const starting = gates.filter(promisesSession);
  return phaseWords(
    starting.length === 0
      ? phases
      : [...new Set(starting.flatMap((g) => phasesNamedBy(g.phase_name)))]
  );
}

/** The end of a wait's line. */
export function followsWords(wait: Wait, starts: readonly Start[]): string {
  const others = othersOf(wait, starts);
  const sessions = startsAfter(wait, starts);
  const follows = {
    session:
      sessions > 1
        ? `then ${sessions} sessions start`
        : "then a session starts",
    session_with_others:
      others > 0
        ? `starts a session together with ${counted(others, "other")}`
        : "starts a session together with others",
    nothing: "no session starts after it",
    not_known: "what starts after it is not known",
  }[wait.follows];
  return [follows, phasesOf(wait)].filter(Boolean).join(" · ");
}

/** The same as a sentence, for the opened line. */
export function followsSentence(wait: Wait, starts: readonly Start[]): string {
  const phases = phasesOf(wait);
  const session = phases ? `a session for ${phases}` : "a session";
  const sessions = startsAfter(wait, starts);
  const others = othersOf(wait, starts);
  switch (wait.follows) {
    case "session":
      return sessions > 1
        ? `After it, ${sessions} sessions are set to start${phases ? `, for ${phases}` : ""}.`
        : `After it, ${session} is set to start.`;
    case "session_with_others":
      return `After it and ${others > 0 ? counted(others, "other wait") : "others"}, ${session} is set to start.`;
    case "nothing":
      return "No session is set to start after it.";
    case "not_known":
      return "Whether a session starts after it is not known.";
  }
}

const asks = (wait: Wait) =>
  wait.kind === "question" || wait.kind === "approval";

/** What the time at the end of a wait's line says: "asked 12d ago". */
export const sinceVerb = (wait: Wait): string => (asks(wait) ? "asked" : "set");

/** Since when it stands there, and when it was looked at last. */
export function timesOfWait(wait: Wait, now: number): string[] {
  const verb = asks(wait) ? "Asked" : "Set";
  return [
    ...(wait.since === null
      ? []
      : [`${verb} on ${dayWords(wait.since, now)}.`]),
    ...(wait.wakesAt !== null && wait.wakesAt > now
      ? [`It is paused until ${dayAndTimeWords(wait.wakesAt)}.`]
      : []),
    ...(wait.checkedAt === null
      ? []
      : [`Last checked ${onDayWords(wait.checkedAt, now)}.`]),
  ];
}
