/** An entry as the labelled parts a person reads, and two of them compared. Pure. */

import { changedWords } from "./changedWords";
import type { Piece } from "./changedWords";
import type { DraftField } from "./conflict";
import { dateInWords } from "./dates";
import { NOT_SORTED } from "./ruleLayout";
import {
  COMMENT_KINDS,
  COMMENTS_DOCUMENT,
  HOLDERS,
  RULES_DOCUMENT,
} from "./ruleModel";
import type {
  CommentKind,
  Draft,
  Entry,
  OverlordDocument,
  Words,
} from "./ruleModel";
import { oneLine } from "./storedText";

export interface Part {
  label: string;
  /** Each item is a thing of its own, not the next paragraph of one text. */
  list?: boolean;
  items: Piece[][];
}

/** What an entry and a half-written form have in common: they are compared by it. */
export type Texts = Omit<Draft, "kind"> & {
  kind?: CommentKind | null;
} & Partial<Pick<Entry, "words" | "builtIn" | "reach" | "heldBy">>;

const SHARED = {
  title: "In one sentence",
  except: "Except",
  why: "Why",
  words: "Your words",
  builtIn: "Built in",
  carriedOut: "Carried out by",
  question: "Heading",
  kind: "Kind",
  rules: "Rules",
};

/** What the parts are called on the page. */
export const LABELS: Record<
  OverlordDocument,
  typeof SHARED & { when: string; then: string }
> = {
  [RULES_DOCUMENT]: { ...SHARED, when: "When", then: "Then" },
  [COMMENTS_DOCUMENT]: {
    ...SHARED,
    when: "What happened",
    then: "What is right",
  },
};

const unmarked = (texts: readonly string[]): Piece[][] =>
  texts.filter(Boolean).map((text) => [{ text, mark: null }]);

/** Quoted, each with its day. An answer that was only chosen has no words. */
function quoted(words: readonly Words[], now: Date): string[] {
  return words
    .filter(({ text }) => text !== "")
    .map(({ text, date }) =>
      date ? `“${text}” (${dateInWords(date, now)})` : `“${text}”`
    );
}

/** What `entry` says below its title; only the parts it has. */
export function entryParts(
  document: OverlordDocument,
  entry: Entry,
  now: Date
): Part[] {
  const label = LABELS[document];
  return [
    { label: label.when, items: unmarked(entry.when.split("\n")) },
    { label: label.then, items: unmarked(entry.then.split("\n")) },
    { label: label.except, list: true, items: unmarked(entry.except) },
    { label: label.why, items: unmarked([entry.why]) },
    { label: label.words, items: unmarked(quoted(entry.words, now)) },
    { label: label.builtIn, items: unmarked([entry.builtIn]) },
  ].filter((part) => part.items.length > 0);
}

const LIST = new Intl.ListFormat("en-GB");

/** The programs that hold a rule: "the runner", "coord and a script". */
export function holders({ heldBy = [] }: Pick<Texts, "heldBy">): string {
  return LIST.format(heldBy.map((h) => HOLDERS[h])) || "a program";
}

/** Who carries a rule out, and which programs check it. */
function carriedOutBy(rule: Texts): string {
  if (rule.reach === "program") return holders(rule);
  if (rule.reach === "tighter_only") {
    return `every run, and checked by ${holders(rule)}`;
  }
  return rule.heldBy?.length ? `every run and ${holders(rule)}` : "every run";
}

/** One part of two texts. */
export interface ComparedPart {
  field: DraftField | "words" | "builtIn" | "carriedOut";
  label: string;
  list: boolean;
  changed: boolean;
  before: Piece[][];
  now: Piece[][];
}

/** The items of a text that `changedWords` cut in pieces: one for each line. */
function byLine(pieces: readonly Piece[]): Piece[][] {
  const items: Piece[][] = [[]];
  for (const { text, mark } of pieces) {
    text.split("\n").forEach((line, i) => {
      if (i > 0) items.push([]);
      if (line) items[items.length - 1]?.push({ text: line, mark });
    });
  }
  return items.filter((item) => item.length > 0);
}

/**
 * Two texts of one entry, part by part, with their differences marked; a part that
 * neither has is left out. What a form cannot change, where it stands, its kind, its
 * rules and your words are only there when they differ.
 */
export function comparedParts(
  document: OverlordDocument,
  before: Texts,
  now: Texts,
  /** What a heading or a rule is called, by the id that an entry names. */
  names: (id: string) => string,
  today: Date
): ComparedPart[] {
  const label = LABELS[document];
  // What a form leaves out stays as it is.
  const after: Texts = {
    ...before,
    ...now,
    kind: now.kind === undefined ? before.kind : now.kind,
    rules: now.rules ?? before.rules,
  };
  const text = (
    field: "title" | "when" | "then" | "except" | "why" | "builtIn",
    read: (texts: Texts) => string
  ): ComparedPart => {
    const pieces = changedWords(read(before), read(after));
    return {
      field,
      label: label[field],
      list: field === "except",
      changed: oneLine(read(before)) !== oneLine(read(after)),
      before: byLine(pieces.before),
      now: byLine(pieces.now),
    };
  };
  const named = (
    field: "carriedOut" | "question" | "kind" | "rules" | "words",
    read: (texts: Texts) => string[]
  ): ComparedPart => ({
    field,
    label: label[field],
    list: false,
    changed: read(before).join("\n") !== read(after).join("\n"),
    before: unmarked(read(before)),
    now: unmarked(read(after)),
  });
  const ifChanged = [
    text("builtIn", (t) => t.builtIn ?? ""),
    named("carriedOut", (t) => [carriedOutBy(t)]),
    named("question", (t) => [
      t.question === null ? NOT_SORTED : names(t.question),
    ]),
    named("kind", (t) => (t.kind ? [COMMENT_KINDS[t.kind]] : [])),
    named("rules", (t) => (t.rules ?? []).map(names)),
    named("words", (t) => quoted(t.words ?? [], today)),
  ];
  return [
    text("title", (t) => t.title),
    text("when", (t) => t.when),
    text("then", (t) => t.then),
    text("except", (t) => t.except.join("\n")),
    text("why", (t) => t.why),
    ...ifChanged.filter((part) => part.changed),
  ].filter((part) => part.before.length + part.now.length > 0);
}
