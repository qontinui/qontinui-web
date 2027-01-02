/**
 * Coord's clause list made safe to read, and the one clause that must not be
 * written: the first one of a policy whose text no clause holds. Pure.
 */

import type { Clause, ListClausesResponse, PromptDocument } from "../types";

/**
 * The clauses of a served list in document order, with "" for a field coord
 * holds no text for. Throws when coord could not look (`degraded`): the empty
 * list it then sends is not "no clauses".
 */
export function clauseRows(served: ListClausesResponse): Clause[] {
  if (!Array.isArray(served) && served.degraded) {
    throw new Error(served.degraded);
  }
  const rows = Array.isArray(served) ? served : (served.clauses ?? []);
  return rows
    .map((row) => ({
      ...row,
      trigger: row.trigger ?? "",
      action: row.action ?? "",
      bounds: row.bounds ?? "",
      escalate_if: row.escalate_if ?? "",
    }))
    .sort((a, b) => a.position - b.position);
}

/** The first line of a policy's text once coord writes it from its clauses. */
export const WRITTEN_FROM_CLAUSES =
  "<!-- generated from policy clauses — edit clauses, not this body -->";
/** How each clause starts in that text. */
export const CLAUSE_HEADER = "## clause: ";
/** Coord's line for the default tier. It names the tier of the last clause write. */
const DEFAULT_TIER = /^Default tier for this category: \*\*[^*]+\*\*$/;

/** Whether a clause starts at this line, as coord reads it: also when indented. */
export function isClauseHeader(line: string): boolean {
  return line.trimStart().startsWith(CLAUSE_HEADER);
}

/** `text` without the lines that coord writes itself. */
function ownText(text: string): string {
  return text
    .split(/\r?\n/)
    .filter(
      (line) =>
        line.trim() !== WRITTEN_FROM_CLAUSES && !DEFAULT_TIER.test(line.trim())
    )
    .join("\n")
    .trim();
}

/**
 * Would the first clause of this policy erase text? With it, coord writes the
 * text anew: the introduction that `attrs` holds, the default tier, the clause.
 * Anything else the text says now is gone.
 */
export function firstClauseErases({
  body,
  attrs,
}: Pick<PromptDocument, "body" | "attrs">): boolean {
  const text = ownText(body);
  return text !== "" && text !== ownText(attrs?.preamble ?? "");
}
