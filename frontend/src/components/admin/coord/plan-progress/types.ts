/**
 * What the pages about a plan read, and the words they share.
 *
 * Every part is read on its own, so one can be missing while the others are
 * there. A part that was not read is never an empty one.
 */

import type {
  CitationRow,
  CoordWorkUnit,
  DeliveryView,
  PlanHistoryEntry,
} from "@/lib/api/operations/coordPlans";
import type { GateListEntry } from "@/lib/api/operations/coordGates";
import type {
  PlanProgressAnswer,
  WorkingNow,
} from "@/lib/api/operations/coordPlanProgress";

export type Part<T> =
  | { state: "reading" }
  | { state: "not_read" }
  | { state: "read"; value: T };

export const READING: Part<never> = { state: "reading" };
export const NOT_READ: Part<never> = { state: "not_read" };

export function read<T>(value: T): Part<T> {
  return { state: "read", value };
}

export function valueOf<T>(part: Part<T>): T | null {
  return part.state === "read" ? part.value : null;
}

/** The same part with something else in it. */
export function mapPart<T, U>(part: Part<T>, of: (value: T) => U): Part<U> {
  return part.state === "read" ? read(of(part.value)) : part;
}

/** The first of two reads for the same thing that is there. */
export function eitherPart<T>(first: Part<T>, second: Part<T>): Part<T> {
  if (first.state === "read") return first;
  if (second.state === "read") return second;
  return first.state === "reading" ? first : second;
}

export type {
  Ask,
  LastChange,
  PhaseLeft,
  PlanProgressAnswer,
  PlanRow,
  PlansProgressAnswer,
  PlansView,
  PullRequestRef,
  PullRequestState,
  ServedPlanWait,
  ServedPullRequest,
  ServedSession,
  ServedStart,
  StoppedGroup,
  WorkingNow,
} from "@/lib/api/operations/coordPlanProgress";

type ServedKey = Exclude<keyof PlanProgressAnswer, "generated_at" | "slug">;
type ReadPart<K extends ServedKey> = Extract<
  PlanProgressAnswer[K],
  { state: "read" }
>;

/** A part of coord's answer. */
export function partOfAnswer<K extends ServedKey>(
  answer: Part<PlanProgressAnswer>,
  key: K
): Part<ReadPart<K>> {
  if (answer.state !== "read") return answer;
  const part = answer.value[key];
  return part?.state === "read" ? read(part as ReadPart<K>) : NOT_READ;
}

/** The same, or null when it was not read. */
export function servedPart<K extends ServedKey>(
  answer: Part<PlanProgressAnswer>,
  key: K
): ReadPart<K> | null {
  return valueOf(partOfAnswer(answer, key));
}

// ---------------------------------------------------------------------------
// The parts a page hands over
// ---------------------------------------------------------------------------

export type GateRow = GateListEntry;

export interface PlanRecord {
  unit: CoordWorkUnit;
  /** The newest changes of its status; coord sends at most ten. Null when its
   *  answer leaves them out. */
  history: PlanHistoryEntry[] | null;
  /** The status the plan's own text states, or null when it states none. */
  documentStatus: string | null;
  /** False when the library did not say what the text states. */
  documentRead: boolean;
}

export interface PlanGates {
  rows: GateRow[];
  /** False when coord holds more gates of this plan than it returned. */
  complete: boolean;
}

/** A question that one of the plan's gates waits for, read by its id. */
export interface AskedQuestion {
  text: string;
  forOperator: boolean;
  open: boolean;
  /** It was called off, and nobody answered it. */
  withdrawn?: boolean;
}

export interface PlanProgressInput {
  /** The name in the address. */
  slug: string;
  now: number;
  record: Part<PlanRecord>;
  proof: Part<DeliveryView>;
  citations: Part<CitationRow[]>;
  gates: Part<PlanGates>;
  /** Coord's read for one plan; not read while coord does not serve it. */
  answer: Part<PlanProgressAnswer>;
  /** Sessions that report work now, from the plan's row in the list. Used
   *  while `answer` does not say. */
  workingNow: Part<WorkingNow[]>;
  questions: ReadonlyMap<string, Part<AskedQuestion>>;
}
