/**
 * The first line of the Training page: does a comment wait for you, do runs read
 * your comments, and does the overlord judge as you would. Pure.
 *
 * Amber means that a comment waits for you, or that something is not known: its first
 * sentences say which. Nothing here is ever a failure of the overlord.
 */

import type { HealthStripLevel } from "@/components/console";
import type { OverlordActivity } from "@/lib/api/operations/overlordActivity";
import { atLeast } from "../../_lib/stateLine";
import { clock, counted } from "../../_lib/words";
import { atTime } from "../../_shared/atTime";

export interface TrainingState {
  level: HealthStripLevel;
  headline: string;
  /** Whole sentences. */
  detail: string[];
}

/** With fewer verdicts a share says nothing. */
const ENOUGH_VERDICTS = 30;

const NOT_RECORDED =
  "Not known yet whether runs read your comments: no run has recorded it.";

const times = (n: number) => n.toLocaleString("en-GB");

/** Do runs read the comments? Null: no run has recorded it. */
function reading({ runs }: OverlordActivity, now: number): string | null {
  const last = runs.find((run) => run.comments !== null);
  if (last === undefined) return null;
  const first = runs.findLastIndex((run) => run.comments !== null);
  const since = runs.slice(0, first + 1);
  const silent = since.filter((run) => run.comments === null).length;
  const at = `read your comments, last ${atTime(last.at, now)}`;
  return silent === 0
    ? `All runs ${at}.`
    : `Runs ${at}, but ${silent} of the last ${counted(since.length, "run", "runs")} did not record it.`;
}

function judgement(activity: OverlordActivity): string {
  const { given, agreed } = activity.verdicts;
  const how = "How often it judges as you would";
  if (given >= ENOUGH_VERDICTS) {
    const share = Math.round((100 * agreed) / given);
    return `${how}: ${share}%, ${times(agreed)} of ${times(given)} verdicts.`;
  }
  const none = activity.complete ? "there are none yet" : "none could be read";
  const some = `there ${given === 1 ? "is" : "are"} ${atLeast(activity)}${given}`;
  return `${how} is not known yet: that takes ${ENOUGH_VERDICTS} verdicts from you on Activity, and ${given === 0 ? none : some}.`;
}

function finishes({ checks }: OverlordActivity): string {
  const what = "Finishes checked by the daily check or by you";
  if (checks === null) return `${what}: not known.`;
  const { checked, wrong } = checks;
  return checked === 0
    ? `${what}: none yet.`
    : `${what}: ${times(checked)}, ${times(wrong)} of them wrong.`;
}

/** What could not be read of the records. */
function gaps(
  activity: OverlordActivity | null,
  failed: boolean,
  now: number
): string[] {
  const unread = "What the runs did could not be read";
  if (activity === null) return failed ? [`${unread}.`] : [];
  const { complete, gap, read_at } = activity;
  return [
    ...(failed
      ? [`${unread} again: you see it as of ${clock(read_at, now)}.`]
      : []),
    ...(complete ? [] : [gap ?? "Some of the records could not be read."]),
  ];
}

export function trainingState(
  /** How many comments wait for your yes or no. */
  waiting: number,
  /** When the comments were read, if they could not be read again; else null. */
  commentsOf: string | null,
  activity: OverlordActivity | null,
  /** The newest read of the activity failed; `activity` is the one before it. */
  failed: boolean,
  now: number
): TrainingState {
  const nothing = commentsOf
    ? `Nothing waited for you ${atTime(commentsOf, now)}.`
    : "Nothing waits for you.";
  const question = `${counted(waiting, "comment waits", "comments wait")} for your yes or no.`;
  const read = activity && reading(activity, now);
  const unread = [
    ...gaps(activity, failed, now),
    ...(activity && !read ? [NOT_RECORDED] : []),
  ];
  const calm = waiting === 0 && commentsOf === null && unread.length === 0;
  return {
    level: calm ? "green" : "amber",
    headline: [waiting > 0 ? question : nothing, ...unread].join(" "),
    detail: activity
      ? [...(read ? [read] : []), judgement(activity), finishes(activity)]
      : [
          failed
            ? "Not known whether runs read your comments."
            : "Reading what the runs did…",
        ],
  };
}
