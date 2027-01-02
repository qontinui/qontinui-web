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

/** Nothing came, and nothing came before: then no plan could be read. */
const noneRead = (names: readonly string[]): NamedPlans => ({
  plans: new Map(names.map((name) => [name, { state: "not_read" }])),
  reading: false,
  served: true,
});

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
  // same names are the same question, in whatever order they come.
  const question = names === null ? null : [...names].sort().join("\n") || null;
  const earlier = useRef<NamedPlans | null>(null);
  const turn = useRef(0);
  const readOne = useMemo(
    () =>
      question === null
        ? null
        : async () => {
            const mine = ++turn.current;
            const next = withEarlier(
              await readPlansByName(
                question.split("\n"),
                COORD_DASHBOARD_POLL_OPTIONS
              ),
              earlier.current
            );
            // A slow read that was overtaken knows less than the newer one.
            if (mine === turn.current) earlier.current = next;
            return next;
          },
    [question]
  );
  const { value, failed, refresh } = useSlot(
    readOne,
    GROUP_PLANS_EVERY_MS,
    stillReading
  );
  return {
    plans:
      value ??
      (failed && question !== null
        ? noneRead(question.split("\n"))
        : "reading"),
    late: value?.late ?? false,
    refresh,
  };
}
