/**
 * A suggestion, and what becomes of it: it is put in force, its text goes into the
 * rule it would replace, or it is rejected. Pure.
 */

import { differing } from "./conflict";
import { withWords } from "./entryUpdates";
import { BY_AGENT, draftOf } from "./ruleModel";
import type { Draft, Entry, Words } from "./ruleModel";
import { oneLine } from "./storedText";

/** The rule in force that a suggestion would replace; null: it would be a new one. */
export function replacedBy(
  suggestion: Entry,
  entries: readonly Entry[]
): Entry | null {
  return (
    entries.find(
      (e) => e.id === suggestion.replaces && e.state === "in_force"
    ) ?? null
  );
}

/** How `rule` reads once `suggestion` is accepted, with your words in both. */
export function acceptedText(
  rule: Entry,
  suggestion: Entry
): Draft & { words: Words[] } {
  return {
    ...draftOf(rule),
    title: suggestion.title,
    when: suggestion.when,
    then: suggestion.then,
    except: suggestion.except,
    why: suggestion.why || rule.why,
    question: suggestion.question ?? rule.question,
    words: withWords(rule.words, suggestion.words),
  };
}

/** Would accepting it write nothing? Then only the suggestion is still listed. */
export function takenOver(
  suggestion: Entry,
  entries: readonly Entry[]
): boolean {
  const rule = replacedBy(suggestion, entries);
  if (rule === null || suggestion.state !== "suggested") return false;
  const text = acceptedText(rule, suggestion);
  return (
    differing(draftOf(rule), text).length === 0 &&
    text.words.length === rule.words.length
  );
}

/** What a suggestion says about its last change when its text went into a rule. */
export function takeOver(rule: string): string {
  return `taken over into ${rule}`;
}

export function wentIntoRule({ state, replaces, changed }: Entry): boolean {
  return (
    state === "deleted" &&
    replaces !== null &&
    changed?.text === takeOver(replaces)
  );
}

const REJECTED = /^rejected(?:: |$)/;

/** What a rejected suggestion says about its last change. */
export function rejection(reason: string): string {
  return reason.trim() ? `rejected: ${oneLine(reason)}` : "rejected";
}

/** Is it deleted because you rejected it? Only what an agent wrote can be. */
export function wasRejected({ state, origin, changed }: Entry): boolean {
  return (
    state === "deleted" &&
    origin?.by === BY_AGENT &&
    REJECTED.test(changed?.text ?? "")
  );
}

/** The reason in what {@link rejection} wrote; "" when none was given. */
export function rejectedBecause(text: string): string {
  return text.replace(REJECTED, "");
}
