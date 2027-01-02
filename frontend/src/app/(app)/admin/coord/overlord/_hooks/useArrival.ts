"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { arrivalIn, type Arrival, type Wanted } from "../_lib/arrival";
import type { Line } from "../_lib/lists";
import type { ActivityView } from "../_shared/useActivity";

/**
 * Opens the decision that the address named when you came, and looks further back
 * when the window does not hold it. That happens once: afterwards the page is yours,
 * and the address follows what you open.
 */
export function useArrival(
  { activity, followUps }: ActivityView,
  onLookFurther: () => void,
  onFound: (line: Line) => void
): { wanted: Wanted; arrival: Arrival } {
  const address = useSearchParams();
  const [wanted] = useState<Wanted>({
    decision: address?.get("decision") ?? null,
    session: address?.get("session") ?? null,
  });
  const [settled, setSettled] = useState<Arrival | null>(null);
  const arrival = settled ?? arrivalIn(activity, followUps, wanted);

  const act = useRef<() => void>(undefined);
  act.current = () => {
    if (arrival.state === "look_further") return onLookFurther();
    if (arrival.state !== "nothing") setSettled(arrival);
    if (arrival.state === "found") onFound(arrival.line);
  };
  useEffect(() => act.current?.(), [arrival.state]);

  return { wanted, arrival };
}
