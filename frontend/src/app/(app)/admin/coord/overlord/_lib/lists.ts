/** The lists of the Activity page, and the lines that stand in them. */

import type {
  ActivityGroup,
  ActivityLine,
  OverlordActivity,
} from "@/lib/api/operations/overlordActivity";

/** In the order of the page. */
export const LISTS = [
  "needs_you",
  "may_need_you",
  "messages",
  "went_on",
  "work_left",
  "unreadable",
  "finished",
  "follow_ups",
] as const satisfies readonly (ActivityGroup | "may_need_you")[];
export type ListName = (typeof LISTS)[number];

/** The newest look at one session. `group` is the list in which it stands. */
export type Line = Omit<ActivityLine, "group"> & { group: ListName };

/** It said that something needs you, and that may still be so. */
export function forYou({ group }: Line): boolean {
  return group === "needs_you" || group === "may_need_you";
}

/** A follow-up can leave a question for you, too; null is the time of one not read. */
export function leftAQuestion({
  group,
  questions,
}: Pick<Line, "group" | "questions">): boolean {
  return (
    group === "follow_ups" && questions.some(({ since }) => since !== null)
  );
}

/** And it names no question: no answer of yours can settle it. */
export function isUnasked(line: Line): boolean {
  return forYou(line) && line.questions.length === 0;
}

/** Your verdict on the decision; null also when you took it back: nobody has judged. */
export function standingVerdict({ verdict }: Line): Line["verdict"] {
  return verdict?.meaning === "taken_back" ? null : verdict;
}

export const LIST_HEADINGS: Record<ListName, string> = {
  needs_you: "Needs you",
  may_need_you: "May need you",
  messages: "Told to go on",
  went_on: "Went on by itself",
  work_left: "Work left",
  unreadable: "Could not be read",
  finished: "Finished",
  follow_ups: "Follow-ups",
};

/** Lines a list shows at first, so that the lists below it stay in sight. */
const FIRST_LINES: Record<ListName, number> = {
  needs_you: 5,
  may_need_you: 8,
  messages: 4,
  went_on: 4,
  work_left: 6,
  unreadable: 3,
  finished: 8,
  follow_ups: 8,
};
const FIRST_LINES_ON_A_PHONE = 3;

export function firstLines(list: ListName, phone: boolean): number {
  return phone ? FIRST_LINES_ON_A_PHONE : FIRST_LINES[list];
}

/** The lists that stand closed under one line. */
const CLOSED_LISTS = ["may_need_you", "follow_ups"] as const;
export type ClosedList = (typeof CLOSED_LISTS)[number];

export function isClosedList(list: ListName): list is ClosedList {
  return CLOSED_LISTS.some((closed) => closed === list);
}

/** The ids of the elements that show a list and a decision. */
export const listElement = (list: ListName) => `overlord-${list}`;
export const lineElement = (decision: string) => `overlord-line-${decision}`;

/** Every line of an answer, newest first in each list. */
export function linesIn(activity: OverlordActivity): Line[] {
  const may = activity.may_need_you.map(
    (line): Line => ({ ...line, group: "may_need_you" })
  );
  return [...activity.lines, ...may];
}
