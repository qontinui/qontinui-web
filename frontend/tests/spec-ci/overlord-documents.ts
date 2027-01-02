/**
 * A made-up answer of coord for the overlord's two policies, its rules and the
 * comments on its decisions, so that the crawl runs the renderers of
 * `/admin/coord/overlord/rules` and `/admin/coord/overlord/training`, which have no
 * IR spec. The real ones quote the operator: none of their words belong here.
 */

import {
  clause,
  versionOf,
} from "@/app/(app)/admin/coord/overlord/_rules/__fixtures__/documents";
import type {
  Clause,
  ListVersionsResponse,
  PromptDocument,
} from "@/app/(app)/admin/coord/prompt-documents/types";

const ABOUT_THE_RULES = `Made up for the crawl.

## What counts
- A comment about one case counts more than a rule.

## What no rule and no comment can change
- A session with open work stays open.
  Held by: the runner. Questions: finished

## Headings
### How is a stopped session judged?
- finished: When is a session finished?
### What happens to its tab?
- close: When does it close?

## Words
- run: one look at one session.`;

const RULES = [
  clause("made-up-rule", {
    trigger:
      "An empty list means finished\nA session stopped, and its list has no open item.",
    action: "It calls the session finished.",
    bounds:
      'Why: An empty list was right each time.\nThe operator, 2026-11-02: "made-up words about an empty list"',
    anti_triggers: ["Nobody ever wrote the list."],
    links: ["question:finished", "operator 2026-11-02"],
  }),
  clause("made-up-check", {
    trigger:
      "A list is read twice\nThe first look found nothing open, and the list is long.",
    action: "It reads the list once more before it answers.",
    bounds: "Built in: The runner counts the items too.",
    links: [
      "question:finished",
      "enforced-by:runner",
      "change-by:tighter-only",
    ],
  }),
  // A program carries this one out.
  clause("made-up-program-rule", {
    trigger: "The tab closes after an hour",
    action: "The tab closes after an hour",
    links: ["question:close", "enforced-by:runner", "change-by:program"],
  }),
  clause("made-up-suggestion", {
    status: "proposed",
    trigger:
      "An empty list means finished after two looks\nA session stopped, and its list has no open item.",
    action: "It looks twice, and calls the session finished.",
    links: [
      "question:finished",
      "replaces made-up-rule",
      "agent 2026-11-20",
      "pr made-up/program#1",
    ],
  }),
  clause("made-up-deleted-rule", {
    status: "retired",
    trigger: "A tab never closes\nA session is finished.",
    action: "It leaves the tab open.",
    bounds: "Changed 2026-11-10 by the operator: There were too many tabs.",
    links: ["question:close"],
  }),
];

const COMMENTS = [
  clause("made-up-comment", {
    trigger:
      "The list was old\nIt called a session finished that still worked.",
    action: "The right answer was “work left”.",
    bounds: 'The operator, 2026-11-05: "made-up words about an old list"',
    depends_on: ["made-up-rule"],
    links: [
      "kind:work-left",
      "operator 2026-11-05",
      "session 5e000000-0000-4000-8000-000000000003",
      "decision 0e000000-0000-4000-8000-000000000003",
    ],
  }),
  clause("made-up-general-comment", {
    trigger: "Short messages are enough",
    action: "It writes one sentence.",
    bounds: 'The operator, 2026-11-06: "made-up words about short messages"',
    links: [
      "kind:general",
      "operator 2026-11-06",
      "said 2026-11-06T08:15:00.000Z line 3",
    ],
  }),
  clause("made-up-suggested-comment", {
    status: "proposed",
    trigger: "It wrote at night\nA session stopped, and nobody was there.",
    action: "It writes in the morning.",
    links: [
      "kind:behaviour",
      "agent 2026-11-21",
      "finding f1000000-0000-4000-8000-000000000001",
    ],
  }),
].map((comment) => ({ ...comment, category: "overlord-examples" }));

/** What coord answers about one document: its text, its rows and its one version. */
function answersFor(
  name: string,
  current_version: number,
  preamble: string,
  rows: readonly Clause[]
) {
  const clauses = rows.map((row, position) => ({ ...row, position }));
  const version = versionOf(current_version, preamble, clauses, {
    at: "2026-11-21T09:00:00Z",
    by: "operator",
    note: "Made up for the crawl.",
  });
  const { body, document_id, ...change } = version;
  const one = { kind: "policy" as const, name, current_version };
  const document: PromptDocument = {
    ...one,
    id: document_id,
    tenant_id: "a0000000-0000-4000-8000-0000005bec01",
    description: null,
    format: "markdown",
    default_source: null,
    updated_at: change.created_at,
    updated_by: change.edited_by,
    body,
    attrs: { preamble },
  };
  const versions: ListVersionsResponse = {
    ...one,
    document_id,
    versions: [change],
    total: 1,
  };
  return { document, clauses: { clauses }, versions, version };
}

// The last run in `overlord-activity.ts` read these two versions.
const ANSWERS = {
  rules: answersFor("overlord-rules", 12, ABOUT_THE_RULES, RULES),
  comments: answersFor("overlord-examples", 5, "Made up.", COMMENTS),
};

/** What coord answers about the document that `url` names. */
const at = (url: string) =>
  url.includes("/overlord-rules") ? ANSWERS.rules : ANSWERS.comments;

export const overlordDocument = (url: string) => at(url).document;
export const overlordClauses = (url: string) => at(url).clauses;
export const overlordVersions = (url: string) => at(url).versions;
export const overlordVersion = (url: string) => at(url).version;
