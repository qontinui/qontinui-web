/**
 * The overlord's rules and the operator's comments, as the pages work with them.
 *
 * Both are served policy documents with one clause per entry:
 *
 *   policy/overlord-rules      what the overlord does; the Rules page edits it
 *   policy/overlord-examples   the operator's comments on its decisions, in their
 *                              own words; the Training page edits it
 *
 * A clause has no field for a title, a question or the operator's words, so this
 * module maps them onto the fields it has. It is the only place in this app that
 * knows the map. `scripts/lib/overlord_rules.py` in qontinui-claude-config holds
 * the same one for the runs that follow the rules: change both or neither.
 *
 *   title              first line of `trigger`
 *   when / what happened   the following lines of `trigger`
 *   then / what is right   `action`
 *   except             `anti_triggers`
 *   why                `bounds`, line "Why: …"
 *   the operator's words   `bounds`, line 'The operator, 2026-10-17: "…"'
 *   what text cannot change  `bounds`, line "Built in: …"
 *   the last change    `bounds`, line "Changed 2027-01-04 by the operator: …"
 *   an open request    `bounds`, line "Asked 2027-01-05: …"
 *   its question       `links`, `question:<slug>` (a comment: `kind:<slug>`)
 *   who carries it out `links`, `enforced-by:runner|coord|script`
 *   what a text reaches  `links`, `change-by:tighter-only` or `change-by:program`
 *   who wrote it first   `links`, `operator 2026-10-17` or `agent 2026-12-26`
 *   when words were typed  `links`, `said 2026-12-01T17:00:00.000Z line 12`
 *   what it is about     `links`, `session …`, `decision …`, `finding …`, `plan …`
 *   a suggestion         `links`, `replaces <id>`, and `pr owner/repo#12` when it
 *                        waits for a pull request
 *
 * This file reads an entry and makes a new one. `storedText.ts` holds the lines of
 * `bounds`, `entryUpdates.ts` the changes. Pure: no React, no network, no clock.
 */

import { isRawClause } from "../../../prompt-documents/types";
import type {
  Clause,
  ClauseCreate,
  ClauseStatus,
} from "../../../prompt-documents/types";
import { dateOf } from "./dates";
import { parseServedText } from "./servedText";
import {
  boundsOf,
  oneLine,
  readBounds,
  storedDraft,
  withLink,
} from "./storedText";

export const RULES_DOCUMENT = "overlord-rules";
export const COMMENTS_DOCUMENT = "overlord-examples";
export type OverlordDocument = typeof RULES_DOCUMENT | typeof COMMENTS_DOCUMENT;

/** `suggested`: written down, followed by no run. `deleted`: kept, with a way back. */
export type EntryState = "in_force" | "suggested" | "deleted";

/** Programs that carry a rule out or also check it. */
export const HOLDERS = {
  runner: "the runner",
  coord: "coord",
  script: "a script",
} as const;
export type Holder = keyof typeof HOLDERS;

/**
 * What a new text does to a rule. `text`: the next run follows it. `tighter_only`:
 * a program also checks it, so a text can only make it stricter. `program`: only
 * the program decides, a text changes nothing.
 */
export type Reach = "text" | "tighter_only" | "program";

/** What the operator said about a decision: the slug is stored, the words are shown. */
export const COMMENT_KINDS = {
  "work-left": "It still had work to do",
  finished: "It was finished",
  "needs-operator": "It needed a decision from you",
  readable: "It could have been read",
  behaviour: "The answer was right, what it did next was wrong",
  general: "Not about one decision",
} as const;
export type CommentKind = keyof typeof COMMENT_KINDS;

/** Who wrote or changed something, as the documents say it. */
export const BY_OPERATOR = "the operator";
export const BY_AGENT = "an agent";

/** `date` is `YYYY-MM-DD`, or "" when the line names none. */
export interface Words {
  date: string;
  text: string;
}
export interface Change extends Words {
  /** "the operator", "an agent", or a name. */
  by: string;
}
export interface Request extends Words {
  /** The session that took the request, once one did. */
  session: string | null;
}

/** What the lines of `bounds` say. */
export interface Bounds {
  why: string;
  /** What the operator said, word for word, each on one line. */
  words: Words[];
  builtIn: string;
  changed: Change | null;
  request: Request | null;
}

/** One rule, or one comment: both are entries of the same form. */
export interface Entry extends Bounds {
  id: string;
  title: string;
  /** A rule: when it applies. A comment: what happened. */
  when: string;
  /** A rule: what the overlord does. A comment: what is right. "": the title says it. */
  then: string;
  except: string[];
  state: EntryState;
  /** Slug of the question a rule answers; null when the entry names none. */
  question: string | null;
  kind: CommentKind | null;
  /** Always in the order of `HOLDERS`. */
  heldBy: Holder[];
  reach: Reach;
  /** The rule a suggestion would take the place of. */
  replaces: string | null;
  /** The pull request a suggestion waits for, as `owner/repo#12`. */
  waitsFor: string | null;
  /** A comment: the rules its case belongs to. */
  rules: string[];
  /** Every session and every decision it is about, or was written for. */
  sessions: string[];
  decisions: string[];
  /** The first of each. */
  session: string | null;
  decision: string | null;
  /** The notes of agents that it was taken from. */
  notes: string[];
  /** Who wrote it first, and on which day; null when nothing says so. */
  origin: { by: string; on: string } | null;
  /** When it first came up, `YYYY-MM-DD`, or "". */
  date: string;
  /** When the operator typed its first words, for those typed in a chat; or "". */
  typedAt: string;
  /** The operator said or ordered it, or was the last one to change it. */
  fromOperator: boolean;
  position: number;
  /**
   * False when coord stores the entry as one block of text. Its fields are then
   * read from that block, and coord accepts no change to a single field.
   */
  editable: boolean;
  clause: Clause;
}

/** What a form edits. Everything else on an entry stays as it is. */
export interface Draft {
  title: string;
  when: string;
  then: string;
  except: string[];
  why: string;
  question: string | null;
  /** A comment: what it says about the decision. Left out: it stays as it is. */
  kind?: CommentKind;
  /** A comment: the rules its case belongs to. Left out: they stay as they are. */
  rules?: string[];
}

// ------------------------------------------------------------- clause -> entry

function isCommentKind(value: string): value is CommentKind {
  return Object.hasOwn(COMMENT_KINDS, value);
}

/** The texts after `prefix` in the links that start with it. */
function linkValues(links: readonly string[], prefix: string): string[] {
  return links
    .filter((l) => l.startsWith(prefix))
    .map((l) => l.slice(prefix.length).trim());
}

function linkValue(links: readonly string[], prefix: string): string | null {
  return linkValues(links, prefix)[0] ?? null;
}

export function stateOf(status: ClauseStatus): EntryState {
  if (status === "active" || status === "confirmed") return "in_force";
  return status === "retired" ? "deleted" : "suggested";
}

/** The labelled fields of a clause; for one stored as a block, read from the block. */
function labelled(clause: Clause): Clause {
  if (!isRawClause(clause)) return clause;
  const block = parseServedText(clause.body ?? "").clauses[0];
  return block === undefined
    ? clause
    : { ...block, clause_id: clause.clause_id, position: clause.position };
}

export function entryOf(clause: Clause): Entry {
  const fields = labelled(clause);
  const [title = "", ...rest] = fields.trigger.split("\n");
  const bounds = readBounds(fields.bounds);
  const links = fields.links;
  const kind = linkValue(links, "kind:");
  const reach = linkValue(links, "change-by:");
  const held = linkValues(links, "enforced-by:");
  const byOperator = linkValue(links, "operator ");
  const byAgent = linkValue(links, "agent ");
  const sessions = linkValues(links, "session ");
  const decisions = linkValues(links, "decision ");
  const then = fields.action.trim();
  return {
    ...bounds,
    id: clause.clause_id,
    title: title.trim(),
    when: rest.join("\n").trim(),
    then: then === title.trim() ? "" : then,
    except: [...fields.anti_triggers],
    state: stateOf(fields.status),
    question: linkValue(links, "question:"),
    kind: kind !== null && isCommentKind(kind) ? kind : null,
    heldBy: (Object.keys(HOLDERS) as Holder[]).filter((h) => held.includes(h)),
    reach:
      reach === "program"
        ? "program"
        : reach === "tighter-only"
          ? "tighter_only"
          : "text",
    replaces: linkValue(links, "replaces "),
    waitsFor: linkValue(links, "pr "),
    rules: [...fields.depends_on],
    sessions,
    decisions,
    session: sessions[0] ?? null,
    decision: decisions[0] ?? null,
    notes: linkValues(links, "finding "),
    // A suggestion keeps the operator's link of the rule that it would replace.
    origin: byAgent
      ? { by: BY_AGENT, on: byAgent }
      : byOperator
        ? { by: BY_OPERATOR, on: byOperator }
        : null,
    date: byOperator ?? byAgent ?? bounds.words[0]?.date ?? "",
    typedAt: linkValue(links, "said ")?.split(" ")[0] ?? "",
    fromOperator:
      byOperator !== null ||
      bounds.words.length > 0 ||
      bounds.changed?.by === BY_OPERATOR,
    position: clause.position,
    editable: !isRawClause(clause),
    clause,
  };
}

export function entriesOf(clauses: readonly Clause[]): Entry[] {
  return clauses.map(entryOf).sort((a, b) => a.position - b.position);
}

export function draftOf(entry: Entry): Draft {
  return {
    title: entry.title,
    when: entry.when,
    then: entry.then,
    except: [...entry.except],
    why: entry.why,
    question: entry.question,
    kind: entry.kind ?? undefined,
    rules: [...entry.rules],
  };
}

// ------------------------------------------------------------- a new entry

/** A slug for a new entry: words of its title, never one that is taken. */
export function newId(title: string, taken: ReadonlySet<string>): string {
  const words = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9 -]/g, "")
    .split(/[\s-]+/)
    .filter(Boolean)
    .slice(0, 9);
  const base = words.join("-") || "entry";
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
  return id;
}

interface NewEntry {
  document: OverlordDocument;
  id: string;
  draft: Draft;
  status: "active" | "proposed";
  words: Words[];
  /** Links beside the question: `kind:…`, `session …`, `decision …`, `operator …`. */
  links: string[];
  rules: string[];
}

export function clauseOf(entry: NewEntry): ClauseCreate {
  const draft = storedDraft(entry.draft);
  return {
    clause_id: entry.id,
    // Coord stores the document's name here whatever is sent.
    category: entry.document,
    status: entry.status,
    tier: null,
    trigger: draft.when ? `${draft.title}\n${draft.when}` : draft.title,
    action: draft.then || draft.title,
    bounds: boundsOf({
      why: draft.why,
      words: entry.words,
      builtIn: "",
      changed: null,
      request: null,
    }),
    escalate_if: "",
    anti_triggers: draft.except,
    depends_on: entry.rules,
    links: withLink(
      entry.links.map((l) => oneLine(l).replace(/,/g, "")),
      "question:",
      draft.question
    ),
  };
}

/** A rule the operator adds on the page. */
export function newRule(
  draft: Draft,
  taken: ReadonlySet<string>,
  date: string,
  /** The decision that no rule fitted, when the rule is written for it. */
  decision: string | null
): ClauseCreate {
  const links = [`operator ${date}`];
  if (decision) links.push(`decision ${decision}`);
  return clauseOf({
    document: RULES_DOCUMENT,
    id: newId(draft.title, taken),
    draft,
    status: "active",
    words: [],
    links,
    rules: [],
  });
}

export interface NewComment {
  kind: CommentKind;
  /** What the operator wrote: kept word for word, on one line. */
  words: string;
  /** What is right, in one sentence. */
  title: string;
  /** What happened; empty when the comment is not about one decision. */
  happened: string;
  /** What the overlord is to do in such a case. */
  right: string;
  rules: string[];
  session: string | null;
  decision: string | null;
}

/** When words were typed: of one day, a run reads the newest first. */
export const typedLink = (at: Date) => `said ${at.toISOString()}`;

export function newComment(
  comment: NewComment,
  taken: ReadonlySet<string>,
  /** When you said it. */
  at: Date
): ClauseCreate {
  const date = dateOf(at);
  const links = [`kind:${comment.kind}`, `operator ${date}`, typedLink(at)];
  if (comment.session) links.push(`session ${comment.session}`);
  if (comment.decision) links.push(`decision ${comment.decision}`);
  return clauseOf({
    document: COMMENTS_DOCUMENT,
    id: newId(comment.title, taken),
    draft: {
      title: comment.title,
      when: comment.happened,
      then: comment.right,
      except: [],
      why: "",
      question: null,
    },
    status: "active",
    words: [{ date, text: comment.words }],
    links,
    rules: comment.rules,
  });
}
