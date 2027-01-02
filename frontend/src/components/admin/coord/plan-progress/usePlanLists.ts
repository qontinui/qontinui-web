"use client";

/** What the page "Subprojects" reads about plans, each part on its own. */

import { useMemo, useState } from "react";
import { httpStatusOf } from "@/components/admin/coord/httpStatus";
import type { CoordPlanRow } from "@/components/admin/coord/planStatus";
import { COORD_DASHBOARD_POLL_OPTIONS as ONCE } from "@/components/operations/coordPollError";
import { fetchPlansProgress } from "@/lib/api/operations/coordPlanProgress";
import { fetchPlans, planRowsOf } from "@/lib/api/operations/coordPlans";
import { fetchProjectState } from "@/lib/api/operations/projectState";
import { oldestStopped } from "./oldestStopped";
import type { PlanListId } from "./planLists";
import { readPlansByName, withEarlier, type NamedPlans } from "./planRows";
import type { StoppedReading } from "./stoppedStrip";
import type { PlanRow, PlansProgressAnswer, PlansView } from "./types";
import { useSlot, type SlotReading } from "./useSlot";
import { msOf } from "./words";

export const LISTS_EVERY_MS = 120_000;
/** More than three times the 597 that had stopped on 2 January 2027. Without
 *  all of them the sections cannot be counted. */
const MOST_ROWS = 2_000;
const MOST_BLOCKED = 500;

type Served<T> = T | "not_served";

async function readView(view: PlansView): Promise<Served<PlansProgressAnswer>> {
  try {
    return await fetchPlansProgress({ view, limit: MOST_ROWS }, ONCE);
  } catch (err) {
    if (httpStatusOf(err) === 404) return "not_served";
    throw err;
  }
}

async function readStopped(): Promise<StoppedReading> {
  const answer = await readView("stopped");
  if (answer !== "not_served") return { kind: "read", answer };
  const oldest = oldestStopped(await fetchProjectState(ONCE));
  if (oldest === null) throw new Error("Coord could not count the plans.");
  return { kind: "oldest", oldest };
}

const readNeedsYou = () => readView("needs_operator");
const readEndsAfterWait = () => readView("ends_without_restart");

export interface BlockedPlan {
  unit: CoordPlanRow;
  /** Null when coord's own list does not hold it. */
  row: PlanRow | null;
}

export interface BlockedPlans {
  plans: BlockedPlan[];
  /** How many more are blocked of which nobody knows whether something starts
   *  them. */
  unknown: number;
  /** False when that is so for all of them. */
  startsKnown: boolean;
  /** More plans are blocked than one answer names. */
  more: boolean;
  /** Coord is still reading how far some of them are. */
  reading: boolean;
  /** Some of them could not be read again: an earlier answer stands for them. */
  late: boolean;
}

/** Reads the plans marked as blocked that nothing is set to start, the newest
 *  change first. It remembers its last answer about each of them. */
function blockedReader(): () => Promise<BlockedPlans> {
  let earlier: NamedPlans | null = null;
  return async () => {
    const query = new URLSearchParams({
      status: "blocked",
      limit: String(MOST_BLOCKED),
    });
    const units = planRowsOf(await fetchPlans(query, ONCE));
    const answer = await readPlansByName(
      units.map((u) => u.slug),
      ONCE
    );
    const named = withEarlier(answer, earlier);
    const states = [...answer.plans.values()].map((plan) => plan.state);
    if (answer.served) {
      if (states.length > 0 && states.every((state) => state === "not_read"))
        throw new Error("None of the blocked plans could be read.");
      earlier = named;
    }
    return blockedOf(units, named, units.length >= MOST_BLOCKED);
  };
}

function blockedOf(
  units: readonly CoordPlanRow[],
  { plans, served, reading, late }: NamedPlans & { late: boolean },
  more: boolean
): BlockedPlans {
  if (!served)
    return {
      plans: units.map((unit) => ({ unit, row: null })),
      unknown: 0,
      startsKnown: false,
      more,
      reading: false,
      late: false,
    };
  const found: BlockedPlan[] = [];
  let unknown = 0;
  for (const unit of units) {
    const plan = plans.get(unit.slug);
    if (plan?.state !== "read") unknown += 1;
    else if (!plan.row.starts_next) found.push({ unit, row: plan.row });
  }
  const changed = ({ row }: BlockedPlan) => msOf(row?.last_change.at) ?? 0;
  found.sort((a, b) => changed(b) - changed(a));
  return { plans: found, unknown, startsKnown: true, more, reading, late };
}

const stillReading = (reading: StoppedReading) =>
  reading.kind === "read" && reading.answer.progress_known.reading;
const viewStillReading = (view: Served<PlansProgressAnswer>) =>
  view !== "not_served" && view.progress_known.reading;
const blockedStillReading = (blocked: BlockedPlans) => blocked.reading;

export interface PlanLists {
  stopped: SlotReading<StoppedReading>;
  needsYou: SlotReading<Served<PlansProgressAnswer>>;
  endsAfterWait: SlotReading<Served<PlansProgressAnswer>>;
  blocked: SlotReading<BlockedPlans>;
  refresh(): Promise<unknown>;
}

/** `wants` says whether a list is on the screen; the stopped plans are always
 *  read, because the tabs count them. */
export function usePlanLists(wants: (list: PlanListId) => boolean): PlanLists {
  const stopped = useSlot(readStopped, LISTS_EVERY_MS, stillReading);
  const needsYou = useSlot(
    wants("needs_you") ? readNeedsYou : null,
    LISTS_EVERY_MS,
    viewStillReading
  );
  const endsAfterWait = useSlot(
    wants("ends_after_wait") ? readEndsAfterWait : null,
    LISTS_EVERY_MS,
    viewStillReading
  );
  const [readBlocked] = useState(blockedReader);
  const blocked = useSlot(
    wants("blocked") ? readBlocked : null,
    LISTS_EVERY_MS,
    blockedStillReading
  );
  return useMemo(
    () => ({
      stopped,
      needsYou,
      endsAfterWait,
      blocked,
      refresh: () =>
        Promise.all(
          [stopped, needsYou, endsAfterWait, blocked].map((s) => s.refresh())
        ),
    }),
    [stopped, needsYou, endsAfterWait, blocked]
  );
}
