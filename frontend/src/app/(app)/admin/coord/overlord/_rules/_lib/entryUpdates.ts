/** The fields to send so that an entry reads or stands as it is wanted. Pure. */

import type { ClauseUpdate } from "../../../prompt-documents/types";
import type { Change, Draft, Entry, Request, Words } from "./ruleModel";
import { boundsOf, oneLine, storedDraft, withLink } from "./storedText";

/** What is written down about a change, and who made it. */
export interface Note {
  /** `YYYY-MM-DD`. */
  date: string;
  by: string;
  reason: string;
}

/** What a change without a reason says instead of one. */
export const NO_REASON = "no reason given";
/** The reason of a change that only brings a deleted entry back. */
export const RESTORED = "restored";
/** The reason for deleting a comment whose words are not the operator's. */
export const NOT_SAID = "the operator did not say this";

function changeOf({ date, by, reason }: Note): Change {
  return { date, by, text: reason || NO_REASON };
}

/** `kept` with the words of `added` before them; what was said twice stands once. */
export function withWords(
  kept: readonly Words[],
  added: readonly Words[]
): Words[] {
  const said = new Set(added.map(({ text }) => oneLine(text)));
  return [...added, ...kept.filter(({ text }) => !said.has(oneLine(text)))];
}

/**
 * So that `entry` reads as `draft`. Only fields that change are in it; an empty
 * object means that there is nothing to send.
 */
export function updateFor(
  entry: Entry,
  draft: Draft,
  note: Note,
  /** All the operator's words that stand with it from then on. */
  words: Words[] = entry.words
): ClauseUpdate {
  const next = storedDraft(draft);
  const was = entry.clause;
  const update: ClauseUpdate = {};
  const trigger = next.when ? `${next.title}\n${next.when}` : next.title;
  if (trigger !== was.trigger) update.trigger = trigger;
  // A rule of one sentence says in its title what is done: coord wants an action.
  const action = next.then || next.title;
  if (action !== was.action) update.action = action;
  if (JSON.stringify(next.except) !== JSON.stringify(was.anti_triggers)) {
    update.anti_triggers = next.except;
  }
  let links = was.links;
  if (next.question !== entry.question) {
    links = withLink(links, "question:", next.question);
  }
  if (next.kind && next.kind !== entry.kind) {
    links = withLink(links, "kind:", next.kind);
  }
  if (links !== was.links) update.links = links;
  if (
    next.rules &&
    JSON.stringify(next.rules) !== JSON.stringify(was.depends_on)
  ) {
    update.depends_on = next.rules;
  }
  const bounds = { ...entry, why: next.why, words };
  if (
    Object.keys(update).length === 0 &&
    boundsOf(bounds) === boundsOf(entry)
  ) {
    return {};
  }
  update.bounds = boundsOf({ ...bounds, changed: changeOf(note) });
  return update;
}

/** So that `entry` is in force, suggested or deleted. */
export function stateUpdate(
  entry: Entry,
  status: "active" | "proposed" | "retired",
  note: Note,
  words: Words[] = entry.words
): ClauseUpdate {
  return {
    status,
    bounds: boundsOf({ ...entry, words, changed: changeOf(note) }),
  };
}

/** So that `entry` carries this request, or none any more. */
export function requestUpdate(
  entry: Entry,
  request: Request | null
): ClauseUpdate {
  return { bounds: boundsOf({ ...entry, request }) };
}
