/**
 * What the closed lines of a plan's page say: each states its main number.
 * `reading` is true while a part it is made from is still on its way.
 */
import type { Change } from "./changes";
import type { PlanPullRequest } from "./pullRequests";
import type { SessionReading } from "./sessions";
import { agoWords, counted } from "./words";

const unread = (reading: boolean) => (reading ? "Reading…" : "Not known");

export function sessionsLine(
  sessions: SessionReading | null,
  reading: boolean
): string {
  if (sessions === null) return unread(reading);
  const { all, total, exact, lines } = sessions;
  if (!all)
    return `Its gates started ${total === 0 ? "none" : counted(total, "session")}. Others are ${reading ? "still being read" : "not known"}.`;
  if (total === 0) return "None is known to have worked on it.";
  const working = lines.filter((l) => !l.over).length;
  const of = total > lines.length ? ` of the newest ${lines.length}` : "";
  return `${exact ? "" : "Up to "}${counted(total, "session")}. ${
    working === 0
      ? `All${of} have ended.`
      : working === 1
        ? `One${of} has not ended yet.`
        : `${working}${of} have not ended yet.`
  }`;
}

export function pullRequestsLine(
  pullRequests: readonly PlanPullRequest[] | null,
  reading: boolean
): string {
  if (pullRequests === null) return unread(reading);
  if (pullRequests.length === 0)
    return "None names this plan. One may exist that does not.";
  const count = (state: PlanPullRequest["state"]) =>
    pullRequests.filter((p) => p.state === state).length;
  const parts = [
    [count("landed"), "landed"],
    [count("open"), "open"],
    [count("closed"), "closed without landing"],
    [count(null), "not known"],
  ] as const;
  return `${counted(pullRequests.length, "pull request")}: ${parts
    .filter(([n]) => n > 0)
    .map(([n, words]) => `${n} ${words}`)
    .join(", ")}`;
}

export function changesLine(
  changes: readonly Change[] | null,
  now: number,
  reading: boolean
): string {
  if (changes === null) return unread(reading);
  const [last] = changes;
  return last === undefined
    ? "No change is recorded."
    : `Last ${agoWords(last.at, now)}: ${last.what}`;
}
