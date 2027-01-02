"use client";

/** How far the plans of a session group got, asked for together and kept
 *  fresh. */

import { useMemo, useRef } from "react";
import {
  readPlansByName,
  withEarlier,
  type NamedPlans,
} from "@/components/admin/coord/plan-progress/planRows";
import { useSlot } from "@/components/admin/coord/plan-progress/useSlot";
import type { PlansReading } from "@/components/admin/coord/subprojects/groupPlans";
import { COORD_DASHBOARD_POLL_OPTIONS } from "@/components/operations/coordPollError";

export const GROUP_PLANS_EVERY_MS = 60_000;

const stillReading = (answer: NamedPlans) => answer.reading;

export interface GroupPlansState {
  plans: PlansReading;
  /** The last read failed for some of them, which keep what an earlier one
   *  said. */
  late: boolean;
  refresh(): Promise<unknown>;
}

/** Null names are not known yet, so nothing is asked. */
export function useGroupPlans(
  names: readonly string[] | null
): GroupPlansState {
  // No name holds a line break. The group is read again every minute, and the
  // same names are the same question.
  const question = names?.join("\n") || null;
  const earlier = useRef<NamedPlans | null>(null);
  const readOne = useMemo(
    () =>
      question === null
        ? null
        : async () => {
            const next = withEarlier(
              await readPlansByName(
                question.split("\n"),
                COORD_DASHBOARD_POLL_OPTIONS
              ),
              earlier.current
            );
            earlier.current = next;
            return next;
          },
    [question]
  );
  const { value, refresh } = useSlot(
    readOne,
    GROUP_PLANS_EVERY_MS,
    stillReading
  );
  return {
    plans: value ?? "reading",
    late: value?.late ?? false,
    refresh,
  };
}
