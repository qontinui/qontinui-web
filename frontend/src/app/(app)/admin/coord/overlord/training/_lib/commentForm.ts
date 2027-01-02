/** What the form of a comment holds, and what is stored of it. Pure. */

import type { ClauseCreate } from "../../../prompt-documents/types";
import { ANSWERS, LONGEST_COMMENT } from "../../_lib/correction";
import { shortened } from "../../_lib/words";
import { LABELS } from "../../_rules/_lib/entryParts";
import { dateOf } from "../../_rules/_lib/dates";
import { withWords } from "../../_rules/_lib/entryUpdates";
import {
  clauseOf,
  COMMENT_KINDS,
  COMMENTS_DOCUMENT,
  draftOf,
  newId,
  typedLink,
  type CommentKind,
  type Draft,
  type Entry,
  type Words,
} from "../../_rules/_lib/ruleModel";
import { oneLine, withLink } from "../../_rules/_lib/storedText";

/** The id of a comment while it is written: no stored one has it. */
export const NEW = "";

export interface FormText {
  /** The comment as it stood when the form was opened; null: a new one. */
  from: Entry | null;
  draft: Draft;
  /** New words. Those that are kept already are not in the form. */
  words: string;
}

/** The kinds to choose from, in the words of the same choice on Activity. */
export const KIND_CHOICES: Record<CommentKind, string> = {
  ...COMMENT_KINDS,
  "needs-operator": ANSWERS.needs_you.label,
};

/** On this page a comment starts from a thought, not from a decision. */
const EMPTY: Draft = {
  title: "",
  when: "",
  then: "",
  except: [],
  why: "",
  question: null,
  kind: "general",
  rules: [],
};

/** The form as it opens; null: for a new comment. */
export function formOf(comment: Entry | null): FormText {
  return {
    from: comment,
    draft: comment ? draftOf(comment) : EMPTY,
    words: "",
  };
}

/** Does the form hold something that is not stored? */
export function isWritten(form: FormText): boolean {
  return JSON.stringify(form) !== JSON.stringify(formOf(form.from));
}

/** More stands in no title: a run may read nothing else of a comment. */
const LONGEST_TITLE = 200;

/** What the list shows: your sentence, or else the first one of your words. */
export function titleOf({ draft, words }: FormText): string {
  const written = oneLine(draft.title);
  if (written) return written;
  const said = oneLine(words);
  // "No." alone says nothing: then the next sentence belongs to it.
  const [first] = /^.{20,}?[.!?…](?=\s|$)/.exec(said) ?? [said];
  return shortened(first, LONGEST_TITLE - 1);
}

/**
 * What you said on `date`; undefined when you said nothing. A comment without words
 * of yours only shows an example. So a change of yours is stored as your word also
 * when you write nothing beside it.
 */
export function newWords(form: FormText, date: string): Words | undefined {
  const text = oneLine(form.words);
  const makesItYours = form.from?.words.length === 0 && isWritten(form);
  return text || makesItYours ? { date, text } : undefined;
}

/** A new comment, or one that somebody removed for good, with all it held. */
export function clauseFrom(form: FormText, at: Date): ClauseCreate {
  const { from, draft } = form;
  const date = dateOf(at);
  const title = titleOf(form);
  const said = newWords(form, date);
  return clauseOf({
    document: COMMENTS_DOCUMENT,
    // The write takes another one where this is taken.
    id: from?.id ?? newId(title, new Set()),
    draft: { ...draft, title },
    status: "active",
    words: withWords(from?.words ?? [], said ? [said] : []),
    links: withLink(
      from?.clause.links ?? [`operator ${date}`, typedLink(at)],
      "kind:",
      draft.kind ?? null
    ),
    rules: draft.rules ?? [],
  });
}

const MOST = {
  words: LONGEST_COMMENT,
  title: LONGEST_TITLE,
  when: LONGEST_COMMENT,
  then: LONGEST_COMMENT,
};
export type FormField = keyof typeof MOST;

/** What a field of the form is called. */
export function labelOf(field: FormField, { from }: FormText): string {
  if (field === "title") return "What it should do, in one sentence";
  if (field !== "words") return LABELS[COMMENTS_DOCUMENT][field];
  if (from === null) return "Your comment";
  return from.words.length > 0 ? "Add to your words" : "Your words";
}

export interface Problem {
  field: FormField;
  text: string;
}

/** Why the form cannot be saved yet; null when it can. */
export function problemOf(form: FormText): Problem | null {
  const { from, draft, words } = form;
  if (from === null && !oneLine(words)) {
    return { field: "words", text: "Write your comment." };
  }
  if (from !== null && !oneLine(draft.title)) {
    return { field: "title", text: "Write one sentence that says what to do." };
  }
  const texts = { ...draft, words };
  const fields = Object.keys(MOST) as FormField[];
  const field = fields.find((name) => texts[name].trim().length > MOST[name]);
  if (field === undefined) return null;
  const [has, most] = [texts[field].trim().length, MOST[field]].map((n) =>
    n.toLocaleString("en-GB")
  );
  return {
    field,
    text: `Shorten “${labelOf(field, form)}”: it has ${has} characters, ${most} are possible.`,
  };
}
