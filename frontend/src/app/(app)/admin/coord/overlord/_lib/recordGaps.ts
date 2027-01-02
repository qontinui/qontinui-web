/** What the record of a decision does not say, in one place instead of at each part. */

import type { Look } from "./decisionRecord";
import type { Line } from "./lists";

/** One line for the end of an opened record; null when nothing is missing. */
export function recordGaps(line: Line, look: Look): string | null {
  const noReason = look.reason === null && look.note === null;
  const missing = [
    look.decidedBy === null && "which rules decided",
    look.items.length + look.deeds.length === 0 && "what it found",
    look.finish === "not_marked" &&
      look.notFinished === null &&
      "why it was not marked finished",
    line.moves === "note" &&
      look.notes.length === 0 &&
      "in which note the work stands",
    look.repositories.length === 0 && "where the session worked",
    line.computer === null && "which computer judged it",
  ].filter(Boolean);
  const words = [
    noReason && "The run did not write down why.",
    missing.length > 0 && `Not recorded: ${missing.join(", ")}.`,
  ];
  return words.filter(Boolean).join(" ") || null;
}
