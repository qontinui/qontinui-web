/**
 * What a refused write broke, in words a writer can act on. The server names
 * each broken rule by its slot and a code (`violations` in the refusal body,
 * `_rejected` in `backend/app/overview/reports.py`), never the value itself.
 */

/** One broken rule: where (the field) and what (the server's rule code). */
export interface Violation {
  slot: string;
  kind: string;
}

const FIELD_WORDS: Record<string, string> = {
  title: "The title",
  summary: "The summary",
  body_md: "The text",
  slug: "The report's address",
  withdrawn_reason: "The reason",
};

/** What a rule code says about the field that broke it. */
const RULE_WORDS: Record<string, string> = {
  confidential_term: "names something this project keeps confidential",
  email: "contains an email address",
  ip_address: "contains an IP address",
  account_id: "contains an account number",
  hidden_character: "contains an invisible character",
  withheld_marker:
    "contains the placeholder shown in place of withheld text, not the real words",
};

/** Why a served field is withheld, from the server's reason code. */
export function withheldBecause(code: string): string {
  return code === "confidential_term"
    ? "it names something this project keeps confidential"
    : "it can't be shown to you";
}

/** The `violations` of a refusal body; empty when it names none. */
export function readViolations(value: unknown): Violation[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (v): v is Violation =>
      typeof v === "object" &&
      v !== null &&
      typeof (v as Violation).slot === "string" &&
      typeof (v as Violation).kind === "string"
  );
}

/** One sentence per broken rule. A rule with no words of its own keeps the
 *  server's code, so whoever is asked for help can look it up. */
export function describeViolations(violations: readonly Violation[]): string {
  return violations
    .map(({ slot, kind }) => {
      const field = FIELD_WORDS[slot] ?? `The field "${slot}"`;
      return `${field} ${RULE_WORDS[kind] ?? `breaks a rule (${kind})`}.`;
    })
    .join(" ");
}
