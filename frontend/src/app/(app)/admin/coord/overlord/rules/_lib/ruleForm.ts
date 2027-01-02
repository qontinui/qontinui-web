/** The form for a rule: how it starts, what it says, and what it asks for. Pure. */

import { differing } from "../../_rules/_lib/conflict";
import { nearlySame } from "../../_rules/_lib/ruleCompare";
import { draftOf } from "../../_rules/_lib/ruleModel";
import type { Draft, Entry } from "../../_rules/_lib/ruleModel";
import { oneLine, storedDraft } from "../../_rules/_lib/storedText";

export interface RuleForm {
  /** The rule as it stood when the form was opened; null: a new one. */
  from: Entry | null;
  draft: Draft;
  /** Why the rule is changed. */
  reason: string;
  /** Your comment that this rule is made of. */
  comment: string | null;
  /** The decision for which no rule was there, and that this one is written for. */
  decision: string | null;
  /** What the page itself wrote into it: only the rest is yours. */
  start: { draft: Draft; reason: string };
  /**
   * It was opened with an earlier text, and only you changed the rule since, on a
   * page: so a program that checks the rule still fits that text.
   */
  fitsProgram: boolean;
}

const EMPTY: Draft = {
  title: "",
  when: "",
  then: "",
  except: [],
  why: "",
  question: null,
};

function opened(
  from: Entry | null,
  draft: Draft,
  more: Partial<Omit<RuleForm, "from" | "draft" | "start">> = {}
): RuleForm {
  const { reason = "" } = more;
  return {
    from,
    draft,
    reason,
    comment: null,
    decision: null,
    start: { draft, reason },
    fitsProgram: false,
    ...more,
  };
}

export function newRuleForm(draft: Partial<Draft> = {}): RuleForm {
  return opened(null, { ...EMPTY, ...draft });
}

export function editForm(rule: Entry): RuleForm {
  return opened(rule, draftOf(rule));
}

/** `rule` with an earlier text of it written in, to be saved again. */
export function formWithText(
  rule: Entry,
  earlier: Entry,
  reason: string,
  fitsProgram: boolean
): RuleForm {
  return opened(rule, draftOf(earlier), { reason, fitsProgram });
}

/** Your text on top of the rule as it reads now: what differs is not saved yet. */
export function formOnTop(now: Entry, draft: Draft, reason: string): RuleForm {
  return { ...editForm(now), draft, reason };
}

/** The question of the rule whose words are closest to `text`. */
function nearestQuestion(text: string, rules: readonly Entry[]): string | null {
  return nearlySame(text, rules)[0]?.question ?? null;
}

/**
 * A new rule that says for every such case what your comment says about one. When
 * it applies is for you to say: the comment tells only what happened once.
 */
export function formFromComment(
  comment: Entry,
  rules: readonly Entry[]
): RuleForm {
  const { title, when, then, except, why } = comment;
  const question = nearestQuestion(`${title} ${when} ${then}`, rules);
  const draft = { ...EMPTY, title, then, except: [...except], why, question };
  return opened(null, draft, { comment: comment.id });
}

/** A new rule for a case that no rule fitted. */
export function formForCase(
  { id, missing }: { id: string; missing: string },
  rules: readonly Entry[]
): RuleForm {
  const question = nearestQuestion(missing, rules);
  return opened(null, { ...EMPTY, when: missing, question }, { decision: id });
}

/** Did you write something into it that is not saved yet? */
export function isWritten({ draft, reason, start }: RuleForm): boolean {
  return (
    reason.trim() !== start.reason.trim() ||
    differing(start.draft, draft).length > 0
  );
}

const changes = (was: Draft, is: Draft, fields: readonly (keyof Draft)[]) =>
  differing(was, is).some((field) => fields.includes(field));

/** Would a run do something else? A new reason or another heading changes nothing. */
function changesWhatItDoes(was: Draft, is: Draft): boolean {
  return changes(was, is, ["title", "when", "then", "except"]);
}

/**
 * Has somebody to say whether the text allows more than today? Only where a program
 * also checks the rule, and not for an earlier text that it still fits.
 */
export function asksIfLooser({
  from,
  draft,
  start,
  fitsProgram,
}: RuleForm): boolean {
  return (
    from?.reach === "tighter_only" &&
    changesWhatItDoes(draftOf(from), draft) &&
    !(fitsProgram && !changesWhatItDoes(start.draft, draft))
  );
}

/** The sentence says something else now, and "When" and "Then" what they said before. */
export function onlySentenceChanged({ from, draft }: RuleForm): boolean {
  if (from === null || !(from.when || from.then)) return false;
  const was = draftOf(from);
  return (
    changes(was, draft, ["title"]) && !changes(was, draft, ["when", "then"])
  );
}

/** A field that will not be stored as it was typed. */
export interface Reshaped {
  label: string;
  text: string;
}

/** What coord will keep instead of what was typed. New line breaks do not count. */
export function reshaped(draft: Draft): Reshaped[] {
  const stored = storedDraft(draft);
  const fields = [
    { label: "The sentence", typed: draft.title, text: stored.title },
    { label: "When", typed: draft.when, text: stored.when },
    { label: "Then", typed: draft.then, text: stored.then },
    {
      label: "Except",
      typed: draft.except.join("\n"),
      text: stored.except.join("\n"),
    },
  ];
  return fields
    .filter(({ typed, text }) => oneLine(typed) !== oneLine(text))
    .map(({ label, text }) => ({ label, text }));
}

/**
 * What is asked for when only a program can change the rule: the whole new text.
 * `wanted_text` of `scripts/overlord-rules.py` in qontinui-claude-config compares
 * it with the text that the session stores: change both or neither.
 */
export function wantedText(draft: Draft, today: Entry): string {
  const { title, when, then, except, why } = storedDraft(draft);
  return [
    title,
    when && `When: ${when}`,
    then && `Then: ${then}`,
    ...except.map((e) => `Except: ${e}`),
    why !== oneLine(today.why) && why && `Why: ${why}`,
  ]
    .filter(Boolean)
    .join("\n");
}
