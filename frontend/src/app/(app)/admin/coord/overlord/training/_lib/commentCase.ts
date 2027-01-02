/** What the overlord had answered in the case that a comment is about. */

import type { ProjectPin } from "@/services/http-client";
import { readLooks, type Look } from "../../_lib/decisionRecord";
import { dateOf } from "../../_rules/_lib/dates";
import type { Entry } from "../../_rules/_lib/ruleModel";

/**
 * The decisions that the comment names. Where it names only sessions: every look at
 * them up to the day on which it was written down.
 */
export async function looksFor(
  { sessions, decisions, date }: Entry,
  pin: ProjectPin
): Promise<Look[]> {
  const looks = await Promise.all(
    sessions.map((id) => readLooks({ id, coord_id: null, title: null }, pin))
  );
  return looks
    .flat()
    .filter(({ id, at }) =>
      decisions.length > 0
        ? decisions.includes(id)
        : at !== null && dateOf(new Date(at)) <= date
    );
}
