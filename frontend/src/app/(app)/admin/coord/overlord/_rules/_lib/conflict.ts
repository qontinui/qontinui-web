/** Two texts of one entry: the fields that differ, and one text made of both. Pure. */

import type { Draft } from "./ruleModel";
import { storedDraft } from "./storedText";

export type DraftField = keyof Draft;

const FIELDS: readonly DraftField[] = [
  "title",
  "when",
  "then",
  "except",
  "why",
  "question",
  "kind",
  "rules",
];

/** Where `b` will be stored otherwise than `a`. What `b` leaves out stays as it is. */
export function differing(a: Draft, b: Draft): DraftField[] {
  const before = storedDraft(a);
  const after = storedDraft(b);
  return FIELDS.filter(
    (field) =>
      after[field] !== undefined &&
      JSON.stringify(after[field]) !== JSON.stringify(before[field])
  );
}

/**
 * Your text on top of somebody else's: what you changed since you opened the
 * entry reads as you wrote it, everything else as it reads now.
 */
export function onTopOf(opened: Draft, yours: Draft, theirs: Draft): Draft {
  const changed = differing(opened, yours).map((field) => [
    field,
    yours[field],
  ]);
  return { ...theirs, ...Object.fromEntries(changed) };
}
