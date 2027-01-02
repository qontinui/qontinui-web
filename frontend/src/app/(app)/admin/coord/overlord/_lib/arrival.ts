/**
 * The decision that the address names: `?decision=<id>`, with `&session=<id>` of its
 * session. A session has one line, the one of its newest look, so an older decision
 * leads to the line of its session.
 */

import type { OverlordActivity } from "@/lib/api/operations/overlordActivity";
import { linesIn, type Line } from "./lists";
import { timeOf } from "./words";

export interface Wanted {
  decision: string | null;
  session: string | null;
}

export type Arrival =
  /** The address asks for nothing, or there is no answer to look in yet. */
  | { state: "nothing" }
  /** It may be older than the window, or one of the follow-ups. */
  | { state: "look_further" }
  /** The decision, or else the newest look at its session. */
  | { state: "found"; line: Line }
  | { state: "missing" };

export function arrivalIn(
  activity: OverlordActivity | null,
  /** `activity` lists the follow-ups too. */
  followUps: boolean,
  { decision, session }: Wanted
): Arrival {
  if (activity === null || (!decision && !session)) return { state: "nothing" };
  const lines = linesIn(activity);
  const asked = lines.find(({ id }) => id === decision);
  if (asked) return { state: "found", line: asked };
  if (activity.hours < activity.longest || !followUps) {
    return { state: "look_further" };
  }
  const [newest] = lines
    .filter(
      ({ session: { id, coord_id } }) =>
        session !== null && (id === session || coord_id === session)
    )
    .sort((a, b) => (timeOf(b.at) ?? 0) - (timeOf(a.at) ?? 0));
  return newest ? { state: "found", line: newest } : { state: "missing" };
}

/** The query of the address, so that a reload opens `line` again; null: no line. */
export function withDecision(search: string, line: Line | null): string {
  const query = new URLSearchParams(search);
  query.delete("decision");
  query.delete("session");
  if (line !== null) {
    const session = line.session.id ?? line.session.coord_id;
    query.set("decision", line.id);
    if (session) query.set("session", session);
  }
  const text = query.toString();
  return text && `?${text}`;
}
