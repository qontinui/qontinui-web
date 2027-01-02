/**
 * Why a plan is marked as blocked, as one sentence. The page "Work Units"
 * shows the same notes, so the shapes it knows are read by the same module.
 */

import {
  blockWords,
  copiedFromPlan,
} from "@/app/(app)/admin/coord/work-units/blockReason";
import { reasonWords, shortened } from "./words";

/** Written by a program about its own doing, so it gives no reason. */
const BY_A_PROGRAM =
  /^\s*(?:derived: (?:phase|predicate|the `|`)|plan file status edge:)/i;

/** Where the page "Work Units" has words for such a note, it does give one. */
export const isMachineNote = (note: string): boolean =>
  blockWords(note) === null &&
  (BY_A_PROGRAM.test(note) || copiedFromPlan(note));

export const NO_REASON = "No reason was recorded.";

/** From the first of the notes that gives a reason. */
export function blockedWords(...notes: readonly unknown[]): string {
  const note = notes.find(
    (n): n is string =>
      typeof n === "string" && n.trim() !== "" && !isMachineNote(n)
  );
  if (note === undefined) return NO_REASON;
  return (
    blockWords(note)?.says ??
    `Coord's note: “${shortened(reasonWords(note) || note, 200)}”`
  );
}
