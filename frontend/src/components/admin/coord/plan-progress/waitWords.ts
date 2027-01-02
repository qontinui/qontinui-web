/** The words around a wait on a plan's page: what follows it, and when. */
import { phaseWords } from "./phaseLabels";
import type { Start } from "./starts";
import type { Wait } from "./waits";
import { counted, dayAndTimeWords, dayWords, onDayWords } from "./words";

/** How many others a session also waits for; 0 when it needs none of them. */
function othersOf(wait: Wait, starts: readonly Start[]): number {
  const counts = starts
    .filter((s) => s.waits.includes(wait))
    .map((s) => s.waits.length - 1);
  return counts.length > 0 ? Math.min(...counts) : 0;
}

/** The end of a wait's line. */
export function followsWords(wait: Wait, starts: readonly Start[]): string {
  const others = othersOf(wait, starts);
  const follows = {
    session: "then a session starts",
    session_with_others:
      others > 0
        ? `starts a session together with ${counted(others, "other")}`
        : "starts a session together with others",
    nothing: "no session starts after it",
    not_known: "what starts after it is not known",
  }[wait.follows];
  return [follows, phaseWords(wait.phases)].filter(Boolean).join(" · ");
}

/** The same as a sentence, for the opened line. */
export function followsSentence(wait: Wait, starts: readonly Start[]): string {
  const phases = phaseWords(wait.phases);
  const session = phases ? `a session for ${phases}` : "a session";
  const others = othersOf(wait, starts);
  switch (wait.follows) {
    case "session":
      return `After it, ${session} is set to start.`;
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
