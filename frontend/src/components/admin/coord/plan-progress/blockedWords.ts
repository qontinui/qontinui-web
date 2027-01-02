/**
 * Why a plan is marked as blocked, as one sentence. The page "Work Units"
 * shows the same notes, so the shapes it knows are read by the same module.
 */

import {
  blockWords,
  copiedFromPlan,
} from "@/app/(app)/admin/coord/work-units/blockReason";
import { reasonWords, shortened } from "./words";

const NONE = "No reason was recorded.";

export function blockedWords(note: unknown): string {
  if (typeof note !== "string" || note.trim() === "" || copiedFromPlan(note))
    return NONE;
  const known = blockWords(note);
  if (known) return known.says;
  const text = reasonWords(note);
  return text.length < 8 || /^derived\b/.test(text)
    ? NONE
    : `Coord's note: “${shortened(text, 200)}”`;
}
