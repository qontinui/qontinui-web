/** How often runs used a rule or a comment, in words. Pure. */

import type {
  ActivityUse,
  OverlordActivity,
} from "@/lib/api/operations/overlordActivity";
import { atLeast, WINDOW_WORDS } from "../../_lib/stateLine";
import { counted } from "../../_lib/words";
import { lastVersionRead } from "./readByRuns";
import type { EntryKind } from "./readByRuns";

/** The uses that are recorded; null when no run has recorded any yet. */
function recorded(
  kind: EntryKind,
  { rules_used, comments_used, runs }: OverlordActivity
): Record<string, ActivityUse> | null {
  const used = kind === "rule" ? rules_used : comments_used;
  const known =
    Object.keys(used).length > 0 || lastVersionRead(runs, kind) !== null;
  return known ? used : null;
}

/** "Used 12 times in the last 30 days: 5 finished, 4 kept open, 1 found wrong." */
export function usedSentence(
  kind: EntryKind,
  id: string,
  /** Null until the records are read. */
  activity: OverlordActivity | null,
  failed: boolean
): string {
  if (activity === null) {
    return failed
      ? "How often runs used it is not known: the records could not be read."
      : "Reading how often runs used it…";
  }
  const used = recorded(kind, activity);
  if (used === null) {
    return "How often runs used it is not known: no run has recorded it yet.";
  }
  const time = `the last ${WINDOW_WORDS[activity.hours]}`;
  const use = used[id];
  if (use === undefined) {
    return activity.complete
      ? `No decision has named it in ${time}.`
      : `No decision has named it in what could be read of ${time}.`;
  }
  const parts = [
    use.finished > 0 && `${use.finished} finished`,
    use.kept_open > 0 && `${use.kept_open} kept open`,
    use.follow_ups > 0 && counted(use.follow_ups, "follow-up", "follow-ups"),
    use.wrong > 0 && `${use.wrong} found wrong`,
  ].filter(Boolean);
  const came = parts.length > 0 ? `: ${parts.join(", ")}` : "";
  return `Used ${atLeast(activity)}${counted(use.decided, "time", "times")} in ${time}${came}.`;
}

/** The same as the mark of a row: null where it is not known, and for no use. */
export function usedMark(
  kind: EntryKind,
  id: string,
  activity: OverlordActivity | null
): string | null {
  const use = activity && recorded(kind, activity)?.[id];
  if (!use) return null;
  return use.wrong > 0
    ? `${use.wrong} found wrong since`
    : `used ${atLeast(activity)}${counted(use.decided, "time", "times")}`;
}
