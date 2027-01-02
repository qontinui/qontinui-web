/** A change in one sentence: what happened, when, who did it, and why. Pure. */

import { dateInWords, momentInWords } from "./dates";
import type { Credit } from "./entryHistory";
import { NO_REASON, NOT_SAID, RESTORED } from "./entryUpdates";
import type { ChangeKind } from "./ruleCompare";
import { BY_OPERATOR } from "./ruleModel";
import type { Change, Entry } from "./ruleModel";
import { rejectedBecause, wasRejected, wentIntoRule } from "./suggestions";

/** How a sentence on a change begins. */
export const KIND_WORDS: Record<ChangeKind, string> = {
  added: "Added",
  changed: "Changed",
  deleted: "Deleted",
  restored: "Restored",
  suggested: "Suggested",
  suggested_again: "Put back on the list of suggestions",
  put_in_force: "Put in force",
};

/** `text` with a full stop, unless it ends with one of its own. */
function sentence(text: string): string {
  return /[.!?…]["”’)]?$/.test(text) ? text : `${text}.`;
}

/** What the pages themselves note as a reason, as it reads on a page. */
const OWN_NOTES = new Map([
  [NO_REASON, ""],
  [RESTORED, ""],
  [NOT_SAID, "you did not say this"],
]);

/** "Changed on 4 January at 14:02 by an agent: the old text was too long." */
export function changeWords(
  what: string,
  { on, by, note }: Credit,
  now: number
): string {
  const when = on ? ` on ${momentInWords(on, new Date(now))}` : "";
  const who = by ? ` by ${by === BY_OPERATOR ? "you" : by}` : "";
  const why = note && (OWN_NOTES.get(note) ?? note);
  return sentence(`${what}${when}${who}${why ? `: ${why}` : ""}`);
}

/** The same for what an entry itself says about its last change. */
function lineWords(what: string, change: Change, now: number): string {
  const { date: on, by, text: note } = change;
  const began = note === RESTORED ? KIND_WORDS.restored : what;
  return changeWords(began, { on, by, note }, now);
}

/** Who suggested it stays true when you restore it: that replaces only the line. */
function suggestedWords({ origin, changed }: Entry, now: number): string {
  if (origin === null) {
    if (changed === null) return "Who suggested it, and when, is not noted.";
    const what = changed.by === BY_OPERATOR ? "Last changed" : "Suggested";
    return lineWords(what, changed, now);
  }
  const what = origin.by === BY_OPERATOR ? "Written down" : "Suggested";
  if (changed?.by === origin.by && changed.date === origin.on) {
    return lineWords(what, changed, now);
  }
  const first = changeWords(what, { ...origin, note: null }, now);
  if (changed === null) return first;
  return changed.text === RESTORED
    ? `${first.slice(0, -1)}, restored on ${dateInWords(changed.date, new Date(now))}.`
    : `${first} ${lineWords("Last changed", changed, now)}`;
}

/** What an entry itself says about its last change, and who suggested it. */
export function lastChangeWords(entry: Entry, now: number): string {
  const { state, changed } = entry;
  if (state === "suggested") return suggestedWords(entry, now);
  if (changed === null) {
    return state === "deleted"
      ? "Who deleted it, and when, is not noted."
      : "Not changed since it was written down.";
  }
  if (state === "in_force") return lineWords("Last changed", changed, now);
  const { date: on, by, text } = changed;
  if (wentIntoRule(entry)) {
    return changeWords("Taken over into a rule", { on, by, note: null }, now);
  }
  return wasRejected(entry)
    ? changeWords("Rejected", { on, by, note: rejectedBecause(text) }, now)
    : changeWords("Deleted", { on, by, note: text }, now);
}

/** What an earlier text is called: by the time until which it stood. */
export function earlierText(until: string | null, now: number): string {
  return until
    ? `the text that stood until ${momentInWords(until, new Date(now))}`
    : "the text before";
}
