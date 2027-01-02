/** Which lines the Activity page shows, in which list and in which order. */

import type { Attention } from "@/components/console";
import type { Entry } from "../_rules/_lib/ruleModel";
import {
  LISTS,
  forYou,
  isUnasked,
  leftAQuestion,
  standingVerdict,
  type Line,
  type ListName,
} from "./lists";
import { lineSentence, sessionName } from "./lineWords";
import { timeOf } from "./words";

export interface LineFilter {
  query: string;
  /** Only looks after this time; null: every look of the window. */
  since: string | null;
}

/** Every word of the search stands in what the line shows, or in one of its ids. */
function matches(line: Line, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const { id, session, questions } = line;
  const text = [
    sessionName(session),
    lineSentence(line),
    ...questions.flatMap((q) => [q.text, q.recommendation, q.id]),
    id,
    session.id,
    session.coord_id,
  ]
    .join(" ")
    .toLowerCase();
  return words.every((word) => text.includes(word));
}

/**
 * What needs you, or may, is still open, however old it is: the time of your last
 * visit does not thin it out.
 */
function isShown(line: Line, { query, since }: LineFilter): boolean {
  const from = timeOf(since);
  const isNew = from === null || (timeOf(line.at) ?? 0) > from;
  return (isNew || forYou(line)) && matches(line, query);
}

/** Nobody moves this work: it is written down at most. */
export function isUnmoved({ moves }: Line): boolean {
  return moves === "nobody" || moves === "note";
}

/** Who has to act: you, somebody else or nobody known, or nobody at all. */
export function whoActs(line: Line, comment: Entry | null): Attention {
  const { group, result, moves, check } = line;
  const verdict = standingVerdict(line);
  if (forYou(line)) {
    // Your verdict settles a line without a question; a question waits for its answer.
    if (isUnasked(line) && verdict !== null) return "none";
    return group === "needs_you" ? "author" : "waiting";
  }
  if (leftAQuestion(line)) return "author";
  if (verdict !== null || comment !== null) return "none";
  const open =
    group === "unreadable" ||
    (group === "work_left" && (moves === null || isUnmoved(line))) ||
    result === "open" ||
    result === "unreadable";
  return open || check?.wrong ? "waiting" : "none";
}

/**
 * Work that nobody moves comes first, what waits for you no longer comes last. Of the
 * follow-ups, those with a question for you come first.
 */
const MOVED_BY = ["nobody", "note", null, "gate", "answer"] as const;

function inOrder(a: Line, b: Line): number {
  const byWhatMovesIt =
    a.group === "work_left"
      ? MOVED_BY.indexOf(a.moves) - MOVED_BY.indexOf(b.moves)
      : 0;
  const byQuestion = Number(leftAQuestion(b)) - Number(leftAQuestion(a));
  return (
    byWhatMovesIt || byQuestion || (timeOf(b.at) ?? 0) - (timeOf(a.at) ?? 0)
  );
}

export interface LineGroup {
  list: ListName;
  lines: Line[];
  /** How many of them; what you have settled does not wait for you any more. */
  count: number;
}

/** The lists that have lines, in the order of the page. */
export function groupsOf(
  lines: readonly Line[],
  filter: LineFilter
): LineGroup[] {
  const shown = lines.filter((line) => isShown(line, filter));
  return LISTS.map((list) => {
    const own = shown.filter(({ group }) => group === list).sort(inOrder);
    const settled = own.filter(
      (line) => forYou(line) && whoActs(line, null) === "none"
    );
    return { list, lines: own, count: own.length - settled.length };
  }).filter((group) => group.lines.length > 0);
}

/** `lines`, and instead of some of them those you hold, as they were then. */
export function withHeld(
  lines: readonly Line[],
  held: readonly Line[]
): Line[] {
  const ids = held.map(({ id }) => id);
  return [...lines.filter(({ id }) => !ids.includes(id)), ...held];
}

const sessionOf = ({ session: { id, coord_id } }: Line) => id ?? coord_id;

/**
 * `line` after another read: a newer look at the session takes its place. A session
 * can have several follow-ups, so of these only the same one counts.
 */
export function stillListed(
  lines: readonly Line[],
  line: Line
): Line | undefined {
  const same = lines.find(({ id }) => id === line.id);
  if (same || line.work === "follow_up" || sessionOf(line) === null)
    return same;
  return lines.find(
    (other) =>
      other.work !== "follow_up" && sessionOf(other) === sessionOf(line)
  );
}
