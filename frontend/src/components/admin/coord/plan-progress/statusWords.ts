/**
 * What a plan's status word means: coord's own, and the one that the plan's
 * text states about itself.
 */

import {
  describePlanStatus,
  isTerminalPlanStatus,
} from "@/components/admin/coord/planStatus";

export type StatusKind =
  | "shipped"
  | "replaced"
  | "given_up"
  | "in_progress"
  | "blocked"
  | "draft"
  | "vetted"
  | "ready"
  | "none"
  | "unknown";

const REPLACED = "superseded";

/** What a plan's page calls the status "vetted", wherever it names it. */
export const CHECKED = "“checked and ready to build”";

const DONE_WORDS: ReadonlySet<string> = new Set([
  "SHIPPED",
  "COMPLETE",
  "COMPLETED",
  "DONE",
  "LANDED",
  "MERGED",
]);

/** What coord's status word means. It is free text, so some words are new. */
export function statusKindOf(raw: string | null | undefined): StatusKind {
  const word = (raw ?? "").trim().toLowerCase();
  if (word === "") return "none";
  if (word === REPLACED) return "replaced";
  switch (describePlanStatus(word).tone) {
    case "shipped":
      return "shipped";
    case "active":
      return "in_progress";
    case "blocked":
      return "blocked";
    case "ready":
      return "ready";
    case "closed":
      return "given_up";
    case "pending":
      return word === "draft" ? "draft" : "vetted";
    case "unknown":
      if (!isTerminalPlanStatus(word)) return "unknown";
      return DONE_WORDS.has(word.toUpperCase()) ? "shipped" : "given_up";
  }
}

/** What a plan's own text says about itself, when it says that it is over. */
export type DocumentSays = "finished" | "replaced" | "closed" | "given_up";

/**
 * The library stores the whole stamp ("SHIPPED 2026-09-02"). Its first word is
 * the state, as `terminal_token` in the backend reads it.
 */
export function documentSays(
  status: string | null | undefined
): DocumentSays | null {
  const first = (status ?? "").toUpperCase().match(/[A-Z0-9]+/)?.[0] ?? "";
  if (DONE_WORDS.has(first)) return "finished";
  if (first === REPLACED.toUpperCase()) return "replaced";
  // Such a text can also say that all of it shipped.
  if (first === "CLOSED") return "closed";
  return isTerminalPlanStatus(first) ? "given_up" : null;
}

/** The same, in a badge. */
export const DOCUMENT_BADGE: Record<DocumentSays, string> = {
  finished: "Says it is finished",
  replaced: "Says it was replaced",
  closed: "Says it is closed",
  given_up: "Says it is not needed",
};

export const DOCUMENT_WORDS: Record<DocumentSays, string> = {
  finished: "Its own text says it is finished",
  replaced: "Its own text says another plan replaced it",
  closed: "Its own text says it is closed",
  given_up: "Its own text says it is no longer needed",
};
