/**
 * What the closed lines of a plan's page say: each states its main number.
 *
 * "None" is said only of a part that was read. One that is still on its way,
 * or that could not be read, has a sentence of its own.
 */
import type { ChangeReading } from "./changes";
import type { PlanPullRequest } from "./pullRequests";
import type { SessionReading } from "./sessions";
import type { Part } from "./types";
import { agoWords, counted, listWords } from "./words";

const MISSING = { reading: "Reading…", not_read: "Not known" } as const;

export function sessionsLine(sessions: Part<SessionReading>): string {
  if (sessions.state !== "read") return MISSING[sessions.state];
  const { others, total, exact, atLeast, lines } = sessions.value;
  const started =
    total > 0
      ? `Its gates started ${atLeast ? "at least " : ""}${counted(total, "session")}`
      : atLeast
        ? "How many its gates started is not known"
        : "Its gates started none";
  if (others !== "read")
    return `${started}. Others are ${others === "reading" ? "still being read" : "not known"}.`;
  if (total === 0) return "None is known to have worked on it.";
  const of = total > lines.length ? ` of the newest ${lines.length}` : "";
  return `${exact ? "" : "Up to "}${counted(total, "session")}. ${endsWords(lines, of)}`;
}

/** `of`: among which they are counted, when that is not all of them. */
function endsWords(lines: SessionReading["lines"], of: string): string {
  const open = lines.filter((l) => l.over === false).length;
  const unknown = lines.filter((l) => l.over === null).length;
  if (lines.length === 1 && of === "")
    return open > 0
      ? "It has not ended yet."
      : unknown > 0
        ? "Whether it has ended is not known."
        : "It has ended.";
  const number = (n: number) => (n === 1 ? "one" : `${n}`);
  if (open > 0)
    return `${open === 1 ? `One${of} has` : `${open}${of} have`} not ended yet${
      unknown > 0 ? `, and for ${number(unknown)} more it is not known` : ""
    }.`;
  return unknown > 0
    ? `For ${number(unknown)}${of} it is not known whether ${unknown === 1 ? "it has" : "they have"} ended.`
    : `All${of} have ended.`;
}

const COMMITS = {
  reading: "Whether work landed without one is still being read.",
  not_read: "Whether work landed without one could not be read.",
} as const;

export function pullRequestsLine(
  part: Part<readonly PlanPullRequest[]>,
  /** Whether the commits are known that landed without one. */
  commitsRead: Part<unknown>["state"] = "read"
): string {
  if (part.state !== "read") return MISSING[part.state];
  const pullRequests = part.value.filter((p) => p.number !== null);
  const commits = part.value.filter(
    (p) => p.number === null && p.state === "landed"
  ).length;
  const landed =
    commits > 0 &&
    `${counted(commits, "commit")} landed without a pull request`;
  if (pullRequests.length === 0 && landed) return landed;
  if (pullRequests.length === 0)
    return commitsRead === "read"
      ? "None names this plan. One may exist that does not."
      : `None names this plan. ${COMMITS[commitsRead]}`;
  const count = (state: PlanPullRequest["state"]) =>
    pullRequests.filter((p) => p.state === state).length;
  const parts = [
    [count("landed"), "landed"],
    [count("open"), "open"],
    [count("closed"), "closed without landing"],
    [count(null), "not known"],
  ] as const;
  const counts = parts
    .filter(([n]) => n > 0)
    .map(([n, words]) => `${n} ${words}`)
    .join(", ");
  return `${counted(pullRequests.length, "pull request")}: ${counts}${
    commitsRead !== "read"
      ? `. ${COMMITS[commitsRead]}`
      : landed
        ? `. ${landed}`
        : ""
  }`;
}

/** What the list of changes leaves out; null when it is complete. */
export function changesMissing({
  onTheWay,
  unread,
}: ChangeReading): string | null {
  if (unread.length > 0) return `Not known here: ${listWords(unread)}.`;
  return onTheWay.length > 0
    ? `Still being read: ${listWords(onTheWay)}.`
    : null;
}

export function changesLine(changes: ChangeReading, now: number): string {
  const [last] = changes.items;
  const missing = changesMissing(changes);
  if (last === undefined)
    return missing === null
      ? "No change is recorded."
      : changes.unread.length > 0
        ? "Not known"
        : "Reading…";
  const ago = agoWords(last.at, now);
  const words = `${ago === "just now" ? "Just now" : `Last ${ago}`}: ${last.what}`;
  return missing === null
    ? words
    : `${/[.!?…]$/.test(words) ? words : `${words}.`} ${changes.unread.length > 0 ? "Not every change is known." : "More is being read."}`;
}
