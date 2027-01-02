/**
 * What the Rules page says about one rule: its mark in the list, whose idea it was,
 * and who carries it out. Pure.
 */

import type { OverlordActivity } from "@/lib/api/operations/overlordActivity";
import { shortened, upperFirst } from "../../_lib/words";
import { dateInWords } from "../../_rules/_lib/dates";
import { holders } from "../../_rules/_lib/entryParts";
import { usedMark } from "../../_rules/_lib/entryUse";
import { BY_OPERATOR } from "../../_rules/_lib/ruleModel";
import type { Entry } from "../../_rules/_lib/ruleModel";
import {
  replacedBy,
  takenOver,
  wasRejected,
  wentIntoRule,
} from "../../_rules/_lib/suggestions";

const BY_AGENTS = "added by an agent";

/** Whose idea a rule was. An agent's suggestion stays one when you accept it. */
export function authorOf({ words, origin }: Entry): string {
  if (words.length > 0 || origin?.by === BY_OPERATOR) return "from your words";
  return origin ? BY_AGENTS : "from the commands";
}

/** The same as a sentence; an agent's rule tells its day, your words have theirs. */
export function sourceWords(rule: Entry, now: number): string {
  const by = authorOf(rule);
  const on =
    by === BY_AGENTS && rule.origin?.on
      ? ` on ${dateInWords(rule.origin.on, new Date(now))}`
      : "";
  return `${upperFirst(by)}${on}.`;
}

/** "checks" for one program that holds a rule, "check" for several. */
export function checks({ heldBy }: Entry): string {
  return heldBy.length > 1 ? "check" : "checks";
}

/** Who carries the rule out, and so what a new text does. */
export function carriedOut(rule: Entry): string {
  const { reach, heldBy } = rule;
  if (reach === "text") return "Every run is told to follow it.";
  const program = holders(rule);
  const changes =
    heldBy.length > 1
      ? "they change"
      : `${program.replace(/^a /, "the ")} changes`;
  const does =
    reach === "program"
      ? `Built into ${program}. A new text changes nothing until ${changes}.`
      : `Every run is told to follow it, and ${program} also ${checks(rule)} it: a new text can only make it stricter.`;
  return heldBy.includes("runner")
    ? `${does} A change of the runner reaches a computer with its next runner update.`
    : does;
}

/** What is known about an entry beside its own text. */
export interface Known {
  entries: readonly Entry[];
  /** Null until the records are read. */
  activity: OverlordActivity | null;
  /** Your comment decided against it, and both still read as they did then. */
  overruled: boolean;
  /** No run has read it as it stands now. */
  notRead: boolean;
  now: number;
}

/** What became of an entry that is not in force any more. */
function endOf(entry: Entry, { entries, now }: Known): string {
  const day = entry.changed?.date;
  const on = day ? ` on ${dateInWords(day, new Date(now))}` : "";
  if (wentIntoRule(entry)) {
    const rule = entries.find(({ id }) => id === entry.replaces);
    return `used${on} in ${rule ? `“${shortened(rule.title, 60)}”` : "a rule"}`;
  }
  return `${wasRejected(entry) ? "rejected" : "deleted"}${on}`;
}

function suggestedMark(entry: Entry, { entries }: Known): string {
  if (takenOver(entry, entries)) return "taken over already";
  if (entry.waitsFor) return "waits for a pull request";
  return replacedBy(entry, entries)
    ? "would replace a rule"
    : "would be a new rule";
}

/** The one thing that the row of an entry says beside its title: first what is urgent. */
export function markOf(entry: Entry, known: Known): string {
  if (entry.state === "deleted") return endOf(entry, known);
  if (entry.state === "suggested") return suggestedMark(entry, known);
  const { activity, overruled, notRead } = known;
  const used = usedMark("rule", entry.id, activity);
  if (entry.request) return "change asked for";
  if (overruled) return "your comment overrules it";
  if (used && activity?.rules_used[entry.id]?.wrong) return used;
  if (notRead) return `${activity?.complete ? "" : "perhaps "}not in use yet`;
  if (entry.reach === "program") return `built into ${holders(entry)}`;
  if (entry.reach === "tighter_only") {
    return `${holders(entry)} ${checks(entry)} it too`;
  }
  return used ?? authorOf(entry);
}

const LIST = new Intl.ListFormat("en-GB");

/** What is asked before text is lost. A null title stands for a new rule. */
export function leaveQuestion(titles: readonly (string | null)[]): string {
  const named = titles.map((title) =>
    title ? `“${shortened(title, 80)}”` : "a new rule"
  );
  return `What you wrote for ${LIST.format(named)} is not saved yet. Leave the page and lose it?`;
}
