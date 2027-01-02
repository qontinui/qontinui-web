/** Your comments on the cases of a rule: they count more than the rule. Pure. */

import { nearlySame } from "../../_rules/_lib/ruleCompare";
import type { Entry } from "../../_rules/_lib/ruleModel";

/** A comment without your words only illustrates a rule. */
const counts = ({ state, words }: Entry) =>
  state === "in_force" && words.length > 0;

/** The comments that name a rule. */
export function commentsOn(rule: Entry, comments: readonly Entry[]): Entry[] {
  return comments.filter((c) => counts(c) && c.rules.includes(rule.id));
}

/** The comments that speak of what `text` is about; nobody linked them to it yet. */
export function commentsLike(
  text: string,
  comments: readonly Entry[]
): Entry[] {
  return nearlySame(text, comments.filter(counts));
}
