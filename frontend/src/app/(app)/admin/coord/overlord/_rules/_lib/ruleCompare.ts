/**
 * Comparing entries: what changed between two versions of a document, whether a row
 * changed since it was read, and which rules have similar words. Pure.
 */

import type { Clause } from "../../../prompt-documents/types";
import type { Entry } from "./ruleModel";
import { boundsOf, oneLine, withoutLastChange } from "./storedText";

/** What an entry tells a run to do, without the reason and who said it. */
function says(entry: Entry): string {
  return JSON.stringify([
    oneLine(entry.title),
    oneLine(entry.when),
    oneLine(entry.then),
    entry.except.map(oneLine),
  ]);
}

/** Do both tell a run the same? So does a suggestion that was taken over. */
export function saysTheSame(a: Entry, b: Entry): boolean {
  return says(a) === says(b);
}

/**
 * Does a run read the same in both, the reason and your words too? Who changed it
 * last, and what you asked for, are nothing that a run follows.
 */
export function readsTheSame(a: Entry, b: Entry): boolean {
  const beside = ({ rules, ...entry }: Entry) =>
    JSON.stringify([
      rules,
      boundsOf({ ...entry, changed: null, request: null }),
    ]);
  return saysTheSame(a, b) && beside(a) === beside(b);
}

export type ChangeKind =
  | "added"
  | "changed"
  | "deleted"
  | "restored"
  | "suggested"
  | "suggested_again"
  | "put_in_force";

/**
 * What happened to an entry between two readings; null when nothing of its text
 * changed, nor where it stands, its kind or who carries it out.
 */
export function changeKind(
  was: Entry | null,
  is: Entry | null
): ChangeKind | null {
  const before = was === null || was.state === "deleted" ? null : was;
  if (is === null || is.state === "deleted") return before && "deleted";
  if (before?.state === is.state) {
    const beside = ({ question, kind, reach, heldBy }: Entry) =>
      JSON.stringify([question, kind, reach, heldBy]);
    const same = readsTheSame(before, is) && beside(before) === beside(is);
    return same ? null : "changed";
  }
  if (is.state === "suggested") {
    return was === null ? "suggested" : "suggested_again";
  }
  if (before !== null) return "put_in_force";
  return was === null ? "added" : "restored";
}

export interface EntryChange {
  id: string;
  what: ChangeKind;
  /** How it read before; null for a new one. */
  before: Entry | null;
  /** How it reads now; null when it is gone from the document altogether. */
  now: Entry | null;
}

/** What differs between an earlier version of a document and the present one. */
export function changesBetween(
  before: readonly Entry[],
  now: readonly Entry[]
): EntryChange[] {
  const old = new Map(before.map((e) => [e.id, e]));
  const present = new Set(now.map((e) => e.id));
  const pairs = [
    ...now.map((is) => ({ id: is.id, was: old.get(is.id) ?? null, is })),
    ...before
      .filter((was) => !present.has(was.id))
      .map((was) => ({ id: was.id, was, is: null })),
  ];
  return pairs.flatMap(({ id, was, is }) => {
    const what = changeKind(was, is);
    return what === null ? [] : [{ id, what, before: was, now: is }];
  });
}

/**
 * True when `a` and `b` are the same row in every field that a write would touch.
 * Who changed it last is none of them: every write notes that anew.
 */
export function sameRow(a: Clause, b: Clause): boolean {
  const key = (c: Clause) =>
    JSON.stringify([
      c.status,
      c.trigger,
      c.action,
      withoutLastChange(c.bounds),
      c.anti_triggers,
      c.depends_on,
      c.links,
      c.body ?? null,
    ]);
  return key(a) === key(b);
}

const FILLER = new Set(
  (
    "a an and are as at be been but by for from has have if in into is it its may no not of on or " +
    "only so than that the then there this to was what when which while who will with without"
  ).split(" ")
);

function contentWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2 && !FILLER.has(w))
      .map((w) => w.replace(/(ings?|ed|es|s|e)$/, ""))
  );
}

/**
 * Rules in force that share much of their wording with `text`, closest first: a
 * hint while the operator writes, so that one rule is corrected and not doubled.
 */
export function nearlySame(
  text: string,
  rules: readonly Entry[],
  /** The rule being edited. */
  exceptId: string | null = null,
  most = 3
): Entry[] {
  const wanted = contentWords(text);
  if (wanted.size < 3) return [];
  return rules
    .filter((r) => r.state === "in_force" && r.id !== exceptId)
    .map((rule) => {
      const title = contentWords(rule.title);
      const whole = contentWords(`${rule.title} ${rule.when} ${rule.then}`);
      const shared = [...wanted].filter((w) => whole.has(w)).length;
      const inTitle = [...wanted].filter((w) => title.has(w)).length;
      return { rule, score: (shared + inTitle) / (wanted.size + title.size) };
    })
    .filter((m) => m.score >= 0.45)
    .sort((a, b) => b.score - a.score)
    .slice(0, most)
    .map((m) => m.rule);
}
