/** What each list of the page "Subprojects" holds, from what was read. */

import type { BlockState } from "@/app/(app)/admin/coord/work-units/useWorkUnits";
import {
  blockedPlanLine,
  oldPlanLine,
  planLine,
  type PlanLine,
} from "./planLine";
import { PLAN_LIST_WORDS, type PlanListId } from "./planLists";
import {
  leftOutWords,
  readStoppedPlans,
  type StoppedPlans,
} from "./stoppedPlans";
import type { PlanRow } from "./types";
import type { PlanLists } from "./usePlanLists";
import type { Slot } from "./useSlot";
import { counted } from "./words";

export interface ListContents {
  /** "not_served": coord answers this list with a 404. */
  state: "reading" | "not_read" | "not_served" | "read";
  /** The last refresh failed: this is the good answer before it. */
  late: boolean;
  lines: readonly PlanLine[];
  /** How many plans belong here; null when that is not known. */
  total: number | null;
  /** More plans may belong here than `total` says. */
  atLeast: boolean;
  /** One or two sentences about all of its plans. */
  says: string;
  /** A sentence about plans that are missing here. */
  note: string | null;
}

/** Without `says`, the list's own words hold. */
type Held = Omit<ListContents, "says"> & { says?: string };

const without = (slot: Slot<unknown>): Held => ({
  state: slot.failed ? "not_read" : "reading",
  late: false,
  lines: [],
  total: null,
  atLeast: false,
  note: null,
});

const NOT_SERVED: Held = {
  ...without({ value: null, at: null, failed: false }),
  state: "not_served",
};

export interface PlanListContents {
  of(list: PlanListId): ListContents;
  /** The plans that ask the operator for something. */
  needsYou: readonly PlanRow[];
  /** Null until coord's own list was read. */
  stopped: StoppedPlans | null;
  /** Every plan of these lists once, with its state. */
  all(): readonly PlanLine[];
}

const mayBelongHere = (leftOut: number) =>
  leftOutWords(leftOut, "more plan", "belong here");

export function planListContents(
  lists: PlanLists,
  reasons: ReadonlyMap<string, BlockState>,
  now: number
): PlanListContents {
  const reading = lists.stopped.value;
  const stopped =
    reading?.kind === "read" ? readStoppedPlans(reading.answer) : null;
  const asking = lists.needsYou.value;
  const needsYou =
    asking === null || asking === "not_served" ? [] : asking.plans;
  const waiting = lists.endsAfterWait.value;
  const blocked = lists.blocked.value;

  function ofStopped(list: PlanListId): Held {
    if (reading === null) return without(lists.stopped);
    const { failed: late } = lists.stopped;
    if (reading.kind === "oldest") {
      if (list !== "stopped") return NOT_SERVED;
      const { plans, total, ofEach } = reading.oldest;
      const lines = plans.map(oldPlanLine);
      return {
        state: "read",
        late,
        lines,
        total,
        atLeast: false,
        says: "Nothing is set to start these plans. The oldest change comes first.",
        note:
          lines.length < total
            ? `Only ${lines.length} of ${total} are known here: the ${ofEach} oldest of each repository. They are the oldest, not the most important.`
            : null,
      };
    }
    if (stopped === null) return without(lists.stopped);
    const rows =
      list === "stopped"
        ? stopped.rows
        : (stopped.sections.find((s) => s.id === list)?.rows ?? []);
    const whole = list === "stopped";
    const { missing, leftOut } = stopped;
    return {
      state: "read",
      late,
      lines: rows.map((row) => planLine(list, row, now)),
      total: whole ? stopped.total : rows.length,
      atLeast: whole ? leftOut > 0 : list !== "still_reading" && !stopped.final,
      note:
        [
          whole && missing > 0 && `${missing} more are not in this list.`,
          whole && leftOut > 0 && mayBelongHere(leftOut),
        ]
          .filter(Boolean)
          .join(" ") || null,
    };
  }

  function ofView(
    list: "needs_you" | "ends_after_wait",
    slot: PlanLists["needsYou"]
  ): Held {
    if (slot.value === null) return without(slot);
    if (slot.value === "not_served") return NOT_SERVED;
    const { plans, total, truncated, left_out } = slot.value;
    return {
      state: "read",
      late: slot.failed,
      lines: plans.map((row) => planLine(list, row, now)),
      total: total ?? plans.length,
      atLeast: truncated || (left_out ?? 0) > 0,
      note: left_out ? mayBelongHere(left_out) : null,
    };
  }

  function ofBlocked(): Held {
    if (blocked === null) return without(lists.blocked);
    const { unknown, startsKnown, plans, more } = blocked;
    return {
      state: "read",
      late: lists.blocked.failed || blocked.late,
      lines: plans.map((plan) =>
        blockedPlanLine(plan, reasons.get(plan.unit.slug), now)
      ),
      total: plans.length,
      atLeast: unknown > 0 || more,
      ...(!startsKnown && {
        says: "Marked as blocked. They are not counted as stopped. Whether something is set to start them is not known here.",
      }),
      note:
        unknown > 0
          ? `For ${counted(unknown, "more blocked plan")} it is not known whether something is set to start ${unknown === 1 ? "it" : "them"}.`
          : null,
    };
  }

  const held = new Map<PlanListId, ListContents>();
  function of(list: PlanListId): ListContents {
    const before = held.get(list);
    if (before) return before;
    const found = {
      says: PLAN_LIST_WORDS[list].says,
      ...(list === "needs_you"
        ? ofView(list, lists.needsYou)
        : list === "ends_after_wait"
          ? ofView(list, lists.endsAfterWait)
          : list === "blocked"
            ? ofBlocked()
            : ofStopped(list)),
    };
    held.set(list, found);
    return found;
  }

  function all(): PlanLine[] {
    const lines = new Map<string, PlanLine>();
    const whyBlocked = new Map(
      blocked === null
        ? []
        : of("blocked").lines.map((line) => [line.slug, line] as const)
    );
    const rows = [
      ...needsYou,
      ...(stopped?.rows ?? []),
      ...(waiting === null || waiting === "not_served" ? [] : waiting.plans),
      ...(blocked?.plans ?? []).flatMap(({ row }) => row ?? []),
    ];
    for (const row of rows)
      if (!lines.has(row.slug)) {
        const line = planLine("found", row, now);
        const reason = whyBlocked.get(row.slug);
        lines.set(
          row.slug,
          reason === undefined ? line : { ...reason, badge: line.badge }
        );
      }
    // Of these only the name and the age are known.
    for (const line of [
      ...(reading?.kind === "oldest" ? of("stopped").lines : []),
      ...(blocked?.startsKnown === false ? of("blocked").lines : []),
    ])
      if (!lines.has(line.slug)) lines.set(line.slug, line);
    return [...lines.values()];
  }

  return { of, needsYou, stopped, all };
}
