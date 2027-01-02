/**
 * What happened in a session group: one line a day for each kind of thing, so
 * that hundreds of starts do not hide the one split or merge.
 */

import { planTitle } from "@/app/(app)/admin/coord/plans/planList";
import {
  counted,
  msOf,
  withoutMarks,
} from "@/components/admin/coord/plan-progress/words";
import type {
  SubprojectDetailResponse,
  SubprojectHistoryEntry,
} from "@/lib/api/operations/coordSubprojects";

export interface GroupChange {
  key: string;
  at: number;
  what: string;
}

type Details = Readonly<Record<string, unknown>>;

/** What one entry tells: the kind of line it belongs to, and the plan it
 *  names. Null for an entry that says nothing to a person. */
interface Told {
  kind: keyof typeof LINES;
  plan?: string;
}

const sessions = (n: number) => counted(n, "session");

function plansJoined(n: number, titles: readonly string[]): string {
  if (titles.length < n) return `${counted(n, "plan")} joined.`;
  const named = titles.map((t) => `“${t}”`);
  if (n === 1) return `The plan ${named[0]} joined.`;
  return n === 2
    ? `The plans ${named.join(" and ")} joined.`
    : `The plans ${named.slice(0, 2).join(", ")} and ${n - 2} more joined.`;
}

const once = (words: string) => () => words;

const LINES = {
  made: once("It was made."),
  done: once("It was marked as done."),
  archived: once("It was archived."),
  merged: once("It was merged into another group."),
  closed: once("It was closed."),
  note: (n: number) =>
    n === 1 ? "Its note was written." : `Its note was written, ${n} times.`,
  note_emptied: once("Its note was emptied."),
  joined: (n: number) => `${sessions(n)} joined.`,
  by_merge: (n: number) => `${sessions(n)} came with a merged group.`,
  by_split: (n: number) => `${sessions(n)} came from another group.`,
  left: (n: number) => `${sessions(n)} left.`,
  plan_joined: plansJoined,
  plan_left: (n: number) => `${counted(n, "plan")} left.`,
} satisfies Record<string, (n: number, titles: readonly string[]) => string>;

const CLOSED_AS: Readonly<Record<string, keyof typeof LINES | undefined>> = {
  done: "done",
  archived: "archived",
  merged: "merged",
};

/** The places that starts still hold. One that reported holds its own. */
function waitingPlaces(detail: SubprojectDetailResponse): Set<unknown> {
  return new Set(
    (detail.sessions ?? [])
      .filter((s) => s.agent_session_id === null)
      .map((s) => s.coord_session_id)
  );
}

function told(
  entry: SubprojectHistoryEntry,
  places: ReadonlySet<unknown>,
  titleOf: (unitId: unknown) => string | undefined
): Told | null {
  const d: Details =
    typeof entry.detail === "object" && entry.detail !== null
      ? (entry.detail as Details)
      : {};
  switch (entry.event) {
    case "created":
      return { kind: "made" };
    case "closed":
      return { kind: CLOSED_AS[String(d.status)] ?? "closed" };
    case "note_written":
      return { kind: d.cleared === true ? "note_emptied" : "note" };
    case "member_added":
      if (d.member_kind === "work_unit")
        return { kind: "plan_joined", plan: titleOf(d.work_unit_id) };
      if (!d.agent_session_id && !places.has(d.coord_session_id)) return null;
      return {
        kind:
          d.joined_via === "merge"
            ? "by_merge"
            : d.joined_via === "split"
              ? "by_split"
              : "joined",
      };
    case "member_removed":
      if (d.work_unit_id) return { kind: "plan_left" };
      // A start that reported gives its place to the session. Nothing left.
      return d.agent_session_id ? { kind: "left" } : null;
    default:
      return null;
  }
}

/** The newest first; null when coord did not send it. */
export function groupChanges(
  detail: SubprojectDetailResponse
): GroupChange[] | null {
  if (!Array.isArray(detail.history)) return null;
  const places = waitingPlaces(detail);
  const titleOf = (id: unknown) => {
    const unit = detail.work_units?.find((u) => u.work_unit_id === id);
    return unit && withoutMarks(planTitle(unit.title, unit.slug));
  };
  const lines = new Map<
    string,
    { kind: keyof typeof LINES; at: number; n: number; titles: string[] }
  >();
  for (const entry of detail.history) {
    const at = msOf(entry.at);
    const what = at === null ? null : told(entry, places, titleOf);
    if (at === null || what === null) continue;
    const key = `${what.kind} ${new Date(at).toDateString()}`;
    const line = lines.get(key) ?? { kind: what.kind, at, n: 0, titles: [] };
    line.n += 1;
    line.at = Math.max(line.at, at);
    if (what.plan !== undefined) line.titles.push(what.plan);
    lines.set(key, line);
  }
  return [...lines]
    .map(([key, { kind, at, n, titles }]) => ({
      key,
      at,
      what: LINES[kind](n, titles),
    }))
    .reverse()
    .sort((a, b) => b.at - a.at);
}
