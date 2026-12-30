/**
 * policyVoidRecord — pure parsing of a question's POLICY VOID.
 *
 * Plan
 * `2026-12-02-operator-questions-carry-a-policy-void-and-the-question-page-answers-it`.
 * A question reaches the operator only when served fleet policy could not
 * answer it, and the asker records why in `policy_void` (JSONB): the reason,
 * the clauses it consulted, and 0..N suggested clauses that would fill the
 * void. The operator answers the void separately from the question — by
 * default "do nothing with policy"; a suggestion opens a PENDING policy
 * proposal, it never edits policy.
 *
 * Kept pure (no JSX) for the same reason `questionStatus.ts` is: what a row
 * MEANS is decided once, here, and the page only renders the verdict.
 *
 * Absence and unreadability are kept apart. `absent` is a row with no record
 * (an older asker, the runner door, a coord build that omits the column) —
 * unknown whether policy was applied, never "it was". `unreadable` is a record
 * that is present but not the shape coord's contract names, which must not be
 * rendered as a void with no reason.
 */

import type { AgentQuestionRow } from "./questionStatus";

export interface PolicyVoidClause {
  doc: string;
  clause: string;
  version: number | null;
  /** A version is present but is not a positive integer, coord's contract. The
   *  clause itself still reads, so it is kept and not counted as skipped. */
  versionUnreadable: boolean;
}

export interface PolicyVoidSuggestion {
  /** The suggestion's position in coord's array — the `choice` posted. */
  index: number;
  label: string;
  doc: string;
  clauseName: string;
  clauseText: string;
  rationale: string | null;
}

export type PolicyVoid =
  | { kind: "absent" }
  | { kind: "unreadable" }
  | {
      kind: "present";
      why: string;
      clauses: PolicyVoidClause[];
      /** Entries of `clauses_consulted` this console could not read, counted
       *  for the same reason as `skippedSuggestions`. */
      skippedClauses: number;
      /** `clauses_consulted` is present but not an array. */
      clausesUnreadable: boolean;
      suggestions: PolicyVoidSuggestion[];
      /** Suggestions present in the record that this console could not read
       *  (an entry missing a required field, or not an object). Counted, never
       *  dropped silently: "asked nothing" and "asked something unreadable"
       *  are different answers. */
      skippedSuggestions: number;
      /** The original indexes of those skipped suggestions, so a recorded
       *  `suggestion:<i>` can be told apart from an out-of-range one. */
      skippedSuggestionIndexes: number[];
      /** `suggestions` is present but not an array, so how many it holds is
       *  unknown — never read as "none suggested". */
      suggestionsUnreadable: boolean;
    };

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null;
}

/** A list field that is present but not an array. Absent (or null) reads as
 *  "the asker listed nothing"; any other non-array is unreadable, never
 *  "none". */
function unreadableList(v: unknown): boolean {
  return v !== undefined && v !== null && !Array.isArray(v);
}

/** A clause's optional version: absent (or null) is no version, a positive
 *  integer is the version, and anything else is present but unreadable. */
function clauseVersion(
  v: unknown
): Pick<PolicyVoidClause, "version" | "versionUnreadable"> {
  if (v === undefined || v === null) {
    return { version: null, versionUnreadable: false };
  }
  return typeof v === "number" && Number.isInteger(v) && v > 0
    ? { version: v, versionUnreadable: false }
    : { version: null, versionUnreadable: true };
}

/** Narrow `row.policy_void` to a {@link PolicyVoid}. */
export function derivePolicyVoid(
  row: Pick<AgentQuestionRow, "policy_void">
): PolicyVoid {
  const raw = row.policy_void;
  if (raw === undefined || raw === null) return { kind: "absent" };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { kind: "unreadable" };
  }
  const rec = raw as Record<string, unknown>;
  const why = str(rec.why_policy_cannot_answer);
  if (!why) return { kind: "unreadable" };

  const clauses: PolicyVoidClause[] = [];
  let skippedClauses = 0;
  const clausesUnreadable = unreadableList(rec.clauses_consulted);
  if (Array.isArray(rec.clauses_consulted)) {
    for (const entry of rec.clauses_consulted) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        skippedClauses += 1;
        continue;
      }
      const e = entry as Record<string, unknown>;
      const doc = str(e.doc);
      const clause = str(e.clause);
      if (!doc || !clause) {
        skippedClauses += 1;
        continue;
      }
      clauses.push({ doc, clause, ...clauseVersion(e.version) });
    }
  }

  const suggestions: PolicyVoidSuggestion[] = [];
  const skippedSuggestionIndexes: number[] = [];
  const suggestionsUnreadable = unreadableList(rec.suggestions);
  if (Array.isArray(rec.suggestions)) {
    rec.suggestions.forEach((entry, index) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        skippedSuggestionIndexes.push(index);
        return;
      }
      const e = entry as Record<string, unknown>;
      const label = str(e.label);
      const doc = str(e.doc);
      const clauseName = str(e.clause_name);
      const clauseText = str(e.clause_text);
      // A suggestion missing any of these cannot become a proposal; it is
      // skipped (and counted), and the survivors keep their ORIGINAL index,
      // because that index is what coord resolves the choice against.
      if (!label || !doc || !clauseName || !clauseText) {
        skippedSuggestionIndexes.push(index);
        return;
      }
      suggestions.push({
        index,
        label,
        doc,
        clauseName,
        clauseText,
        rationale: str(e.rationale),
      });
    });
  }

  return {
    kind: "present",
    why,
    clauses,
    skippedClauses,
    clausesUnreadable,
    suggestions,
    skippedSuggestions: skippedSuggestionIndexes.length,
    skippedSuggestionIndexes,
    suggestionsUnreadable,
  };
}

export type PolicyVoidAnswer =
  | { kind: "none" }
  | { kind: "suggestion"; index: number }
  | { kind: "other"; raw: string };

/** Narrow `row.policy_void_response`; `null` when the void is unanswered. */
export function derivePolicyVoidAnswer(
  row: Pick<AgentQuestionRow, "policy_void_response">
): PolicyVoidAnswer | null {
  const raw = row.policy_void_response;
  if (typeof raw !== "string" || !raw.trim()) return null;
  if (raw === "none") return { kind: "none" };
  const m = /^suggestion:(\d+)$/.exec(raw);
  if (m) return { kind: "suggestion", index: Number(m[1]) };
  return { kind: "other", raw };
}

/** The proposals review page, focused on one proposal when the id is known —
 *  the same deep link `questionEffect.ts` builds for a proposal row. */
export function policyVoidProposalHref(proposalId: string): string {
  return `/admin/coord/prompt-document-proposals?proposal=${encodeURIComponent(proposalId)}`;
}
