/** What the page says about its lists: their numbers, and why one is empty. */

import type {
  FollowUpResult,
  OverlordActivity,
} from "@/lib/api/operations/overlordActivity";
import { isUnmoved, type LineFilter, type LineGroup } from "./activityLines";
import { isUnasked, type ListName } from "./lists";
import { WINDOW_WORDS, atLeast } from "./stateLine";
import { counted, shortened, sinceWords, upperFirst } from "./words";

/** The follow-ups are read when somebody wants to see or to search them. */
export type FollowUpsRead = "reading" | "failed" | "listed";

/** What the heading of a list adds to its number; null: nothing. */
export function unmovedWords({ list, lines }: LineGroup): string | null {
  const unmoved = lines.filter(isUnmoved).length;
  return list === "work_left" && unmoved > 0
    ? `nobody moves ${unmoved.toLocaleString("en-GB")} of them`
    : null;
}

const isSearch = ({ query }: LineFilter) => query.trim() !== "";

/** The numbers beside the first line: those of the headings below it. */
export function listCounts(
  activity: OverlordActivity,
  groups: readonly LineGroup[],
  filter: LineFilter,
  followUps: FollowUpsRead
): Pick<LineGroup, "list" | "count">[] {
  const unread =
    followUps !== "listed" && !isSearch(filter) && filter.since === null;
  const count = unread ? activity.counts.follow_ups : 0;
  const all = [...groups, { list: "follow_ups" as const, count }];
  return all.filter((list) => list.count > 0);
}

/** "4 of 264 fit", "1 of 264 is new". */
function shownOf(count: number, total: number, filter: LineFilter): string {
  const [one, many] = isSearch(filter)
    ? ["fits", "fit"]
    : ["is new", "are new"];
  return `${count} of ${total.toLocaleString("en-GB")} ${count === 1 ? one : many}`;
}

/** The closed line on what may need you, and why that is not known. */
export function mayNeedYouSentence(
  { lines, count }: LineGroup,
  activity: OverlordActivity,
  filter: LineFilter
): string {
  if (isSearch(filter)) {
    const total = activity.may_need_you.length;
    return `May need you: ${shownOf(count, total, filter)}`;
  }
  if (count === 0) return "May need you: you have settled all of them";
  const many = counted(count, "session", "sessions");
  const why = [
    lines.some(isUnasked) &&
      "no question is on record, and the last look is older than a day",
    !lines.every(isUnasked) && "the question could not be read",
  ].filter(Boolean);
  return `${upperFirst(atLeast(activity))}${many} may need you: ${why.join("; or ")}`;
}

/** The closed line on the follow-ups; null when there were none. */
export function followUpsSentence(
  activity: OverlordActivity,
  read: FollowUpsRead,
  /** How many of them the filter leaves. */
  count: number,
  filter: LineFilter
): string | null {
  const total = activity.counts.follow_ups;
  if (total === 0) return null;
  const work = "Work that was to start by itself and did not";
  const all = atLeast(activity) + counted(total, "follow-up", "follow-ups");
  if (!isSearch(filter) && filter.since === null) {
    const asking = activity.follow_ups_asking;
    return `${work}: ${all}${asking > 0 ? `, ${asking} with a question for you` : ""}`;
  }
  if (read === "listed") return `${work}: ${shownOf(count, total, filter)}`;
  return `${work}: ${all}, ${read === "failed" ? "which could not be searched" : "still to be searched"}`;
}

/** In the order of what is left to do. */
const RESULTS: [FollowUpResult, string][] = [
  ["open", "still open"],
  ["unreadable", "could not be read"],
  ["not_recorded", "not recorded"],
  ["handed_on", "handed on"],
  ["done", "done"],
  ["already_done", "already done before"],
];

/** "What became of them: 2 still open, 184 done." */
export function followUpResults(activity: OverlordActivity): string {
  const counts = RESULTS.flatMap(([result, words]) => {
    const n = activity.follow_ups[result];
    return n > 0 ? [`${n.toLocaleString("en-GB")} ${words}`] : [];
  });
  return `What became of them: ${atLeast(activity)}${counts.join(", ")}.`;
}

/** What needs you, or may, is not thinned by time; the follow-ups have their own line. */
const APART: readonly ListName[] = ["needs_you", "may_need_you", "follow_ups"];

/**
 * Why no session is listed, in one sentence. Null: one is, or what you look for
 * stands in another list.
 */
export function nothingShown(
  activity: OverlordActivity,
  groups: readonly LineGroup[],
  filter: LineFilter,
  followUps: FollowUpsRead,
  now: number
): string | null {
  const lists = groups.map(({ list }) => list);
  if (!lists.every((list) => APART.includes(list))) return null;
  const forYou = lists.some((list) => list !== "follow_ups");
  const some = activity.counts.follow_ups > 0;
  const time = `in the last ${WINDOW_WORDS[activity.hours]}`;
  const known = activity.complete
    ? "."
    : ", as far as the records could be read.";
  if (!isSearch(filter) && filter.since === null) {
    const who = some
      ? "Apart from the follow-ups, the overlord"
      : "The overlord";
    return `${who} looked at no ${forYou ? "other " : ""}session ${time}${known}`;
  }

  if (lists.includes("follow_ups")) return null;
  const searched =
    !some || followUps === "listed"
      ? known
      : followUps === "reading"
        ? " so far. The follow-ups are still being read."
        : ", but the follow-ups could not be searched.";
  if (!isSearch(filter)) {
    return `Nothing ${forYou ? "else is " : ""}new since ${sinceWords(filter.since, now)}${searched}`;
  }
  return forYou
    ? null
    : `Nothing fits “${shortened(filter.query.trim(), 60)}” ${time}${searched}`;
}
