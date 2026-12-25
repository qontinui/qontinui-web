/**
 * Which sessions of one computer stand open under its line, and what the rest
 * amounts to in one line.
 */

import type { CloseState } from "./closeOutcome";
import { needsPerson, sessionOrder } from "./computerView";
import { whatHolds } from "./heldReasons";
import type { LeftOpenSession } from "./leftOpenRead";

/** How many sessions that need the reader are shown without a click. */
export const SHOWN_AT_ONCE = 3;

export interface SessionFold {
  shown: LeftOpenSession[];
  /** Behind "Show". Never exactly one: that would take the same room. */
  folded: LeftOpenSession[];
}

export function foldSessions(
  sessions: readonly LeftOpenSession[],
  {
    asksReader,
    keepOpen,
    isOver,
  }: {
    /** Whether a tab there can ask something of the reader. */
    asksReader: boolean;
    /** Sessions that are in view whatever holds them. */
    keepOpen: (session: LeftOpenSession) => boolean;
    /** Sessions that ended since coord listed them. */
    isOver: (session: LeftOpenSession) => boolean;
  }
): SessionFold {
  const shown: LeftOpenSession[] = [];
  const folded: LeftOpenSession[] = [];
  let asking = 0;
  for (const session of sessions) {
    const asks = asksReader && asking < SHOWN_AT_ONCE && needsPerson(session);
    // One that has ended keeps its place and leaves room for the next.
    if (asks && !isOver(session)) asking += 1;
    (asks || keepOpen(session) ? shown : folded).push(session);
  }
  return folded.length === 1
    ? { shown: [...sessions], folded: [] }
    : { shown, folded };
}

/**
 * "9 more: 5 with work that exists only on that computer · 4 still running a
 * command, an agent or a monitor". Counted by the reason that decides, the
 * most common one first.
 */
export function foldedText(
  { shown, folded }: SessionFold,
  {
    runnerReports,
    isOver,
  }: {
    runnerReports: boolean;
    /** Sessions that ended since coord listed them. */
    isOver: (session: LeftOpenSession) => boolean;
  }
): string {
  const groups = new Map<string, number>();
  for (const session of folded) {
    const words = isOver(session)
      ? "no longer left open"
      : (whatHolds(session.held, runnerReports)[0]?.counted ?? "");
    groups.set(words, (groups.get(words) ?? 0) + 1);
  }
  const total = `${folded.length} ${shown.length > 0 ? "more" : "sessions"}`;
  const parts = [...groups].sort(([, a], [, b]) => b - a);
  const [only] = parts;
  return parts.length === 1 && only
    ? `${total} ${only[0]}`
    : // The space after a number does not break, so that no line ends with one.
      `${total}: ${parts.map(([words, n]) => `${n}\u00a0${words}`).join(" · ")}`;
}

/**
 * The sessions coord lists for one computer, together with those that it no
 * longer lists after an order from here. They stay in their place, so that the
 * line can say what became of the order. A tab that was not closed is not kept:
 * coord knows better then.
 */
export function withClosed(
  listed: readonly LeftOpenSession[],
  attempts: ReadonlyMap<
    string,
    { session: LeftOpenSession; state: CloseState }
  >,
  deviceId: string
): LeftOpenSession[] {
  const ids = new Set(listed.map(({ sessionId }) => sessionId));
  const gone = [...attempts.values()]
    .filter(
      ({ session, state }) =>
        session.deviceId === deviceId &&
        state.kind !== "not_closed" &&
        !ids.has(session.sessionId)
    )
    .map(({ session }) => session);
  return [...listed, ...gone].sort(sessionOrder);
}
