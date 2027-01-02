/**
 * Your words in a comment, and when you said them. `Rule.said` and `in_order` of
 * `scripts/lib/overlord_rules.py` in qontinui-claude-config put the comments into
 * the same order for the runs: change both or neither. Pure.
 */

import type { Entry } from "./ruleModel";

/** The day of your newest words; without words the day it was written down. */
export function lastSaid({ date, words }: Entry): string {
  const newest = words.reduce(
    (last, said) => (said.date > last ? said.date : last),
    ""
  );
  return newest || date;
}

/** The time as well, or "". It is known of the first words, typed in a chat. */
export function timeSaid({ typedAt, words }: Entry): string {
  return words.length === 1 ? typedAt : "";
}

const newestFirst = (a: string, b: string) => b.localeCompare(a);

/**
 * The newest first. Of one day, those with a time go first, by it; the others
 * by their place in the document, where new ones are added at the end.
 */
export function byLastSaid(a: Entry, b: Entry): number {
  return (
    newestFirst(lastSaid(a), lastSaid(b)) ||
    newestFirst(timeSaid(a), timeSaid(b)) ||
    b.position - a.position
  );
}

/** What you said last; "" when nothing of it is kept. */
export function lastWords({ words }: Entry): string {
  const inOrder = [...words].sort((a, b) => newestFirst(a.date, b.date));
  return inOrder.find(({ text }) => text !== "")?.text ?? "";
}
