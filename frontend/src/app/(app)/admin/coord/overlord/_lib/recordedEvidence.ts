/** What a run wrote into the evidence of a decision, where it takes more than one field. */

import { isObj, str } from "../flow/_lib/overlordFlowStatus";
import { itemsOf, standingOf } from "./recordedItems";
import {
  fieldsOf,
  firstText,
  listOf,
  textIn,
  textsOf,
  type Fields,
} from "./recordFields";

/** Somebody else has the work now. */
export function isHandedOn(evidence: Fields): boolean {
  const { capture, wait_gates, handed_off_to, handoff } = evidence;
  return (
    fieldsOf(capture).store === "gate" ||
    [wait_gates, handed_off_to, handoff].some((v) => textIn(v) !== null)
  );
}

const OWN_NOTE = [
  "class_rationale",
  "why",
  "summary",
  "class_note",
  "class_basis",
  "note",
  "rationale",
  "reason",
  "correction",
  "finding_of_fact",
];

/** The run's note on its decision. A few runs gave it a name such as `why_changed`. */
export function ownNoteOf(evidence: Fields): string | null {
  const why = Object.keys(evidence).filter((name) => name.startsWith("why_"));
  return firstText(evidence, [...OWN_NOTE, ...why]);
}

export interface DecidedBy {
  rules: string[];
  comments: string[];
  /** Your comments that decided against a rule. */
  overruled: { comment: string; rule: string }[];
  /** What was missing when no rule fitted. */
  noRule: string | null;
}

export function decidedByOf(value: unknown): DecidedBy | null {
  if (!isObj(value)) return null;
  const decided = {
    rules: textsOf(value.rules),
    comments: textsOf(value.examples),
    overruled: listOf(value.overruled).flatMap((v) => {
      const pair = fieldsOf(v);
      const comment = str(pair.example);
      const rule = str(pair.rule);
      return comment && rule ? [{ comment, rule }] : [];
    }),
    noRule: str(value.no_rule),
  };
  const { rules, comments, overruled, noRule } = decided;
  const named = rules.length + comments.length + overruled.length > 0;
  return named || noRule !== null ? decided : null;
}

/** `owner/name#12`, or only `name#12`, with or without words after it. */
const PULL_REQUEST = /^((?:[\w.-]+\/)?[\w.-]+)#\d+/;

export function repositoriesOf(evidence: Fields): string[] {
  const pullRequests = listOf(evidence.prs).flatMap(
    (pr) => PULL_REQUEST.exec(str(pr) ?? "")?.[1] ?? []
  );
  const folders = textsOf(evidence.worktrees).flatMap(
    (path) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? []
  );
  const names = new Set(pullRequests.map((name) => name.split("/").at(-1)));
  return [
    ...new Set([...pullRequests, ...folders.filter((f) => !names.has(f))]),
  ];
}

/** The id of a note, whole or its first eight characters. */
const NOTE = /(?:^|\bfinding )([0-9a-f]{8}(?:-[0-9a-f-]{27})?)\b/;

/** The notes in which open work is written down. */
export function notesOf(evidence: Fields): string[] {
  const capture = fieldsOf(evidence.capture);
  const named = [
    evidence.finding_id,
    evidence.capture,
    ...(capture.store === "gate"
      ? []
      : [capture.ref, capture.finding_id, capture.finding]),
    ...listOf(evidence.blocker_findings),
    ...listOf(evidence.findings),
    ...itemsOf(evidence.owed_items)
      .filter((item) => standingOf(item) === "noted")
      .map(({ proof }) => proof),
  ];
  return [...new Set(named.flatMap((v) => NOTE.exec(str(v) ?? "")?.[1] ?? []))];
}

const WHY_NOT_FINISHED = [
  "guard",
  "guard_refusal",
  "closeout",
  "closeout_refusal",
  "bound_detail",
  "bound",
  "finish_not_sent",
];

export function notFinishedOf(evidence: Fields): string | null {
  const reasons = WHY_NOT_FINISHED.map((name) => textIn(evidence[name]));
  return reasons.find((reason) => reason !== null) ?? null;
}
