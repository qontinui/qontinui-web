/** What you must know about the lines you see, where they are not what you asked for. */

import type {
  ActivityHours,
  OverlordActivity,
} from "@/lib/api/operations/overlordActivity";
import type { Look } from "./decisionRecord";
import type { Line } from "./lists";
import { WINDOW_WORDS } from "./stateLine";
import { HOUR, timeOf } from "./words";

/** About the window: another one is still being read, or none reaches far enough. */
export function windowNote(
  activity: OverlordActivity,
  asked: ActivityHours,
  failed: boolean,
  /** The last visit, while only what is new since then is shown. */
  since: string | null,
  now: number
): string | null {
  const shown = WINDOW_WORDS[activity.hours];
  if (activity.hours !== asked) {
    const wanted = WINDOW_WORDS[asked];
    return failed
      ? `The last ${wanted} could not be read. You see the last ${shown}.`
      : `Reading the last ${wanted}. Until then you see the last ${shown}.`;
  }
  const visit = timeOf(since);
  return visit !== null && now - visit > asked * HOUR
    ? `Your last visit was longer ago than that. You see the last ${shown}.`
    : null;
}

/** About the decision that the address names, when neither it nor its session is listed. */
export function missingNote({ complete, longest }: OverlordActivity): string {
  const why = complete
    ? `It is older than the last ${WINDOW_WORDS[longest]}, or the overlord has looked at that session again since.`
    : "It may be in the part of the records that could not be read.";
  return `The decision you came for is not listed here. ${why}`;
}

/** Inside an opened line: why it is not the decision that the address names. */
export function otherLookNote(
  line: Line,
  /** The looks at this session before that of the line. */
  earlier: readonly Look[],
  wanted: string | null
): string | null {
  if (wanted === null || wanted === line.id) return null;
  return earlier.some(({ id }) => id === wanted)
    ? "The overlord has looked at this session again since the decision you came for. That one is under “Earlier looks”."
    : "The decision you came for is not listed here. This is another look at the same session.";
}
