/** One plan in a list: its words, for every list of the page "Subprojects". */

import { planTitle } from "@/app/(app)/admin/coord/plans/planList";
import type { BlockState } from "@/app/(app)/admin/coord/work-units/useWorkUnits";
import { askWords } from "./asks";
import { blockedWords } from "./blockedWords";
import type { OldPlan } from "./oldestStopped";
import type { PlanListId } from "./planLists";
import type { PlanState } from "./planState";
import {
  landedWords,
  missingWords,
  phasesMark,
  phaseWords,
  readPlanRow,
  waitsFor,
} from "./readPlanRow";
import { documentSays, DOCUMENT_WORDS } from "./statusWords";
import type { Ask, PlanRow } from "./types";
import type { BlockedPlan } from "./usePlanLists";
import { msOf, withoutMarks } from "./words";

export interface PlanLine {
  slug: string;
  title: string;
  /** What it asks the operator, for the search. */
  asks: readonly string[];
  /** What is confirmed of it: "3 of 4 phases". */
  mark: string | null;
  /** Why it stands in this list, or what it is missing. */
  reason: string;
  repos: readonly string[];
  /** When it last changed, or when it was blocked; null when not known. */
  time: { at: string | null; was: "changed" | "blocked" } | null;
  /** A session reports work on it. */
  atWork: boolean;
  /** How it stands, where plans of several states stand together. */
  badge: PlanState | null;
  /** For the opened line: how it stands, in sentences. */
  says: readonly string[];
  /** For the opened line: the phases that are not confirmed, by name. */
  missing: readonly string[];
  /** How many more phases are not confirmed than `missing` names. */
  missingMore: number;
}

/** "found" is a search over plans of several lists. */
type ListOfLine = PlanListId | "found";

function ownWords(row: PlanRow): string | null {
  const says = documentSays(row.document_status);
  return says === null ? null : DOCUMENT_WORDS[says];
}

function reasonIn(list: ListOfLine, row: PlanRow): string {
  switch (list) {
    case "no_phases":
      return landedWords(row);
    case "needs_closing":
    case "say_finished":
      return ownWords(row) ?? landedWords(row);
    case "ends_after_wait": {
      const waits = waitsFor(row);
      return waits === null ? missingWords(row) : `Waits for ${waits}`;
    }
    default:
      return missingWords(row);
  }
}

export function planLine(
  list: ListOfLine,
  row: PlanRow,
  now: number
): PlanLine {
  const { title, state } = readPlanRow(row, now);
  const left = row.phases?.partial ? [] : (row.phases?.left ?? []);
  return {
    slug: row.slug,
    title,
    asks: (row.asks ?? []).map((ask) => askWords(ask).text),
    mark: phasesMark(row),
    reason: reasonIn(list, row),
    repos: row.repos,
    time: { at: row.last_change.at, was: "changed" },
    atWork: row.working_now === true,
    badge: list === "found" ? state : null,
    says: [state.sentence, ...state.detail],
    missing: left.map(phaseWords),
    missingMore:
      left.length > 0 ? (row.phases?.left_count ?? 0) - left.length : 0,
  };
}

/** A plan of which only the name is known. */
export const namedLine = (slug: string, title: string): PlanLine => ({
  slug,
  title,
  asks: [],
  mark: null,
  reason: "",
  repos: [],
  time: null,
  atWork: false,
  badge: null,
  says: [],
  missing: [],
  missingMore: 0,
});

/** A plan of which only its name, its repositories and its age are known. */
export const oldPlanLine = (plan: OldPlan): PlanLine => ({
  ...namedLine(plan.slug, plan.title),
  repos: plan.repos,
  time: { at: plan.changedAt, was: "changed" },
});

function blockedReason(block: BlockState | undefined): string {
  if (block === undefined) return "Reading its reason…";
  if (block === "failed") return "Its reason could not be read.";
  // A note that "Work Units" shows as it is stands there after these words.
  const note = block.raw ?? block.why.replace(/^Coord's note: /, "");
  return blockedWords(block.recorded ? note : null);
}

/** `block` is missing while the reason is still being read. */
export function blockedPlanLine(
  { unit, row }: BlockedPlan,
  block: BlockState | undefined,
  now: number
): PlanLine {
  const line =
    row === null
      ? namedLine(unit.slug, withoutMarks(planTitle(unit.title, unit.slug)))
      : planLine("blocked", row, now);
  const since = typeof block === "object" ? block.since : null;
  const reason = blockedReason(block);
  // "Marked as blocked …" says less than the reason. Any other first sentence,
  // such as a question to the operator, matters more than the reason does.
  const onlyBlocked =
    row !== null && readPlanRow(row, now).state.kind === "blocked";
  return {
    ...line,
    reason,
    says: [reason, ...line.says.slice(onlyBlocked ? 1 : 0)],
    time: since === null ? line.time : { at: since, was: "blocked" },
  };
}

/** The lines that hold every word that was typed. */
export function findLines(
  lines: readonly PlanLine[],
  words: string
): PlanLine[] {
  const wanted = words.toLowerCase().split(/\s+/).filter(Boolean);
  return lines.filter((line) => {
    const text = [
      line.title,
      line.slug,
      line.reason,
      ...line.asks,
      ...line.repos,
      ...line.missing,
    ]
      .join(" ")
      .toLowerCase();
    return wanted.every((word) => text.includes(word));
  });
}

/** What the plan asks the operator: the longest wait, and how many more. */
export function asksOf(row: PlanRow): { first: Ask; more: number } | null {
  const age = (a: Ask) => msOf(a.since) ?? Infinity;
  const [first, ...others] = [...(row.asks ?? [])].sort((a, b) =>
    age(a) === age(b) ? 0 : age(a) - age(b)
  );
  return first === undefined ? null : { first, more: others.length };
}
