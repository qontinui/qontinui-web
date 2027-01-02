/** Where a comment of the operator says something else than a rule. Pure. */

import type { OverruledRule } from "@/lib/api/operations/overlordActivity";
import { dateOf } from "./dates";
import type { Entry } from "./ruleModel";

/**
 * For each comment and rule the newest decision in which the comment counted more,
 * as long as both read as they did then. A change of that day or later may have
 * settled it.
 */
export function stillDisagreeing(
  /** Newest first. */
  overruled: readonly OverruledRule[],
  comments: readonly Entry[],
  /** Null: not known, and then no change is known either. */
  rules: readonly Entry[] | null
): OverruledRule[] {
  const unchanged = (entries: readonly Entry[], id: string, at: string) => {
    const entry = entries.find((e) => e.id === id);
    return (
      entry?.state === "in_force" &&
      (entry.changed === null || entry.changed.date < dateOf(new Date(at)))
    );
  };
  return overruled.filter(
    ({ comment, rule, at }, i) =>
      i ===
        overruled.findIndex((o) => o.comment === comment && o.rule === rule) &&
      unchanged(comments, comment, at) &&
      (rules === null || unchanged(rules, rule, at))
  );
}
