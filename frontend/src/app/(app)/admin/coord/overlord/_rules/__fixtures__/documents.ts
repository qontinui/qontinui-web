/** The overlord's two documents with a few made-up entries. For tests only. */

import type {
  Clause,
  PromptDocumentVersion,
} from "../../../prompt-documents/types";
import { entryOf } from "../_lib/ruleModel";
import type { Entry } from "../_lib/ruleModel";

/** A row in force that says its id and nothing else, unless `fields` say more. */
export function clause(id: string, fields: Partial<Clause> = {}): Clause {
  return {
    clause_id: id,
    category: "overlord-rules",
    status: "active",
    tier: null,
    trigger: id,
    action: id,
    bounds: "",
    escalate_if: "",
    anti_triggers: [],
    depends_on: [],
    links: [],
    position: 0,
    source: null,
    ...fields,
  };
}

export function entry(id: string, fields: Partial<Clause> = {}): Entry {
  return entryOf(clause(id, fields));
}

/** Every way in which a pasted text can end a line. */
export const LINE_ENDS = [
  "\n",
  "\r\n",
  "\r",
  "\v",
  "\f",
  "\u001c",
  "\u001d",
  "\u001e",
  "\u0085",
  "\u2028",
  "\u2029",
].map((end) => ({
  end,
  name: [...end]
    .map((c) => c.charCodeAt(0).toString(16).padStart(4, "0"))
    .join(" "),
}));

/** The text of a policy the way coord writes it from the rows. */
export function compile(preamble: string, clauses: readonly Clause[]): string {
  const lines = [
    "<!-- generated from policy clauses — edit clauses, not this body -->",
    preamble,
  ];
  for (const row of clauses) {
    lines.push("", `## clause: ${row.clause_id}`, "");
    lines.push(`- **category:** ${row.category}`);
    lines.push(`- **status:** ${row.status}`);
    if (row.tier !== null) lines.push(`- **tier:** ${row.tier}`);
    lines.push(`- **trigger:** ${row.trigger}`);
    lines.push(`- **action:** ${row.action}`);
    lines.push(`- **bounds:** ${row.bounds}`);
    lines.push(`- **escalate if:** ${row.escalate_if}`);
    if (row.anti_triggers.length > 0) {
      lines.push("- **anti-triggers:**");
      row.anti_triggers.forEach((item, i) => lines.push(`  ${i + 1}. ${item}`));
    }
    if (row.depends_on.length > 0) {
      lines.push(`- **depends on:** ${row.depends_on.join(", ")}`);
    }
    if (row.links.length > 0) {
      lines.push(`- **links:** ${row.links.join(", ")}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

export interface Written {
  /** ISO 8601. */
  at: string;
  by?: string;
  note?: string;
}

/** What coord keeps of a policy when it writes its text from the rows. */
export function versionOf(
  number: number,
  preamble: string,
  rows: readonly Clause[],
  { at, by, note }: Written
): PromptDocumentVersion {
  return {
    id: `version-${number}`,
    document_id: "document",
    version_number: number,
    description: note ?? `recompiled from ${rows.length} clause(s)`,
    edited_by: by ?? null,
    created_at: at,
    body: compile(preamble, rows),
  };
}

export const PREAMBLE = `Only for the overlord; other sessions need not read this.

- A comment on a case counts more than a rule.

## What counts
- A suggestion is followed by nobody until it is accepted.
- Where two rules disagree, the newer one counts.

## What no rule and no comment can change
- A session with work left is never closed.
  Held by: the runner, and coord. Questions: finished close
- Nothing is written to a session that works.
  Held by: coord.

## Headings
### How is a stopped session judged?
- finished: When is a session finished?
- owes: What does a session still owe?
### How does a finished session end?
- close: When does its tab close?

## Words
- run: one look at one session.
- second look: a run that was booked before: it reads what the first one wrote.`;

export const PROOF = clause("finished-only-with-proof", {
  trigger:
    "A session is finished only when every item has proof\nThe overlord judges a session that stopped.",
  action:
    "It checks each item against its proof.\nAn item without proof is work left.",
  bounds: [
    "Why: A wrong finish loses work.",
    'The operator, 2026-10-17: "never call it done without proof"',
    "Built in: The runner checks the proof too.",
  ].join("\n"),
  anti_triggers: ["A session that only answered a question needs no proof."],
  links: [
    "question:finished",
    "operator 2026-10-17",
    "enforced-by:runner",
    "change-by:tighter-only",
  ],
});

/** Carried out by a program alone. */
export const TAB_CLOSES = clause("tab-closes-after-ten-minutes", {
  trigger: "The tab of a finished session closes after ten minutes",
  action: "The tab of a finished session closes after ten minutes",
  links: ["question:close", "enforced-by:runner", "change-by:program"],
});

/** The preamble does not name its question. */
export const TWICE = clause("write-at-most-twice", {
  trigger:
    "It writes at most twice about the same thing\nA session stopped again after a message.",
  action: "It writes no third message and tells the operator.",
  bounds: "Why: A third message never helped.",
  links: ["question:messages"],
});

/** A suggestion for the rule before it. */
export const ONCE = clause("write-only-once", {
  status: "proposed",
  trigger:
    "It writes only once about the same thing\nA session stopped again after a message.",
  action: "It writes no second message and tells the operator.",
  bounds:
    'Why: Most second messages did not help.\nThe operator, 2026-12-28: "once is enough"',
  links: [
    "question:messages",
    "agent 2026-12-27",
    "replaces write-at-most-twice",
  ],
});

export const RULES = [PROOF, TAB_CLOSES, TWICE, ONCE];

export const RESTART_LEFT = clause("only-a-restart-was-left", {
  category: "overlord-examples",
  trigger: "Only a restart was left\nIt answered “work left”.",
  action: "The right answer was “needs the operator”. Ask once.",
  bounds: 'The operator, 2026-12-03: "this one waits for me"',
  depends_on: ["finished-only-with-proof"],
  links: [
    "kind:needs-operator",
    "operator 2026-12-03",
    "session one",
    "decision two",
  ],
});
