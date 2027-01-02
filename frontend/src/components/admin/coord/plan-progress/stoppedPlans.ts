/**
 * The stopped plans, sorted by what each of them is missing.
 *
 * Coord puts every stopped plan into one group. What a plan's own text says
 * only the plan library knows, so the section of the plans that say they are
 * finished is made here. The sections hold every plan once, so their numbers
 * add up to the number of stopped plans.
 */

import { documentSays } from "./statusWords";
import type { PlanRow, PlansProgressAnswer, StoppedGroup } from "./types";
import { counted } from "./words";

/** In the order of the page: what is nearest to done comes first. */
export const STOPPED_SECTIONS = [
  "one_left",
  "several_left",
  "none_confirmed",
  "no_phases",
  "could_not_read",
  "still_reading",
  "needs_closing",
  "say_finished",
] as const;
export type StoppedSectionId = (typeof STOPPED_SECTIONS)[number];

const SECTION_OF_GROUP: Record<StoppedGroup, StoppedSectionId> = {
  one_phase_left: "one_left",
  several_phases_left: "several_left",
  nothing_confirmed: "none_confirmed",
  no_phases: "no_phases",
  could_not_read: "could_not_read",
  not_read_yet: "still_reading",
  only_needs_closing: "needs_closing",
};

/** Where a plan stays, whatever its own text says. */
const KEEPS_ITS_PLACE: ReadonlySet<StoppedSectionId> = new Set([
  "could_not_read",
  "still_reading",
  "needs_closing",
]);

function sectionOf(row: PlanRow): StoppedSectionId {
  const section = SECTION_OF_GROUP[row.group ?? "could_not_read"];
  // A group of a newer coord that this page does not know.
  if (section === undefined) return "could_not_read";
  return documentSays(row.document_status) !== null &&
    !KEEPS_ITS_PLACE.has(section)
    ? "say_finished"
    : section;
}

export interface StoppedSection {
  id: StoppedSectionId;
  rows: readonly PlanRow[];
}

export interface StoppedPlans {
  /** How many plans have stopped, with those that the answer leaves out. */
  total: number;
  /** The newest change first. */
  rows: readonly PlanRow[];
  /** Only those that hold a plan. */
  sections: readonly StoppedSection[];
  /** False while the numbers of the sections can still change or grow. */
  final: boolean;
  /** How many plans coord is still reading. */
  stillReading: number;
  /** How many stopped plans the answer leaves out. */
  missing: number;
  /** How many more may have stopped; coord does not know it of them. */
  leftOut: number;
  /** Whether the plans that say they are finished could be told apart. */
  libraryRead: boolean;
}

export function readStoppedPlans(answer: PlansProgressAnswer): StoppedPlans {
  const rows = answer.plans;
  const held = new Map<StoppedSectionId, PlanRow[]>(
    STOPPED_SECTIONS.map((id) => [id, []])
  );
  for (const row of rows) held.get(sectionOf(row))?.push(row);
  held
    .get("several_left")
    ?.sort((a, b) => (a.phases?.left_count ?? 0) - (b.phases?.left_count ?? 0));
  const total = answer.counts.stopped ?? answer.total ?? rows.length;
  const missing = Math.max(0, total - rows.length);
  const leftOut = answer.left_out ?? 0;
  const { plans, known, reading } = answer.progress_known;
  return {
    total,
    rows,
    sections: [...held].flatMap(([id, inside]) =>
      inside.length > 0 ? [{ id, rows: inside }] : []
    ),
    final: !reading && !answer.truncated && missing === 0 && leftOut === 0,
    stillReading: reading ? plans - known : 0,
    missing,
    leftOut,
    libraryRead: answer.document_status_read === true,
  };
}

/** "3 more plans may have stopped …": coord leaves them out of its count. */
export function leftOutWords(n: number, noun: string, may: string): string {
  return `${counted(n, noun)} may ${may}: whether a pull request of ${n === 1 ? "it" : "them"} is open is not known.`;
}
