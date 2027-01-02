"use client";

import { useCallback } from "react";
import { useSearchParams } from "next/navigation";
import { placeOf, withPlace, type Place } from "../_lib/place";

/** Where the address says you are, and how to go somewhere else on this page. */
export function usePlace(): {
  place: Place;
  go: (to: Partial<Place>) => void;
} {
  const address = useSearchParams();
  const go = useCallback((to: Partial<Place>) => {
    const { pathname, search } = window.location;
    // The router follows this without asking the server for the page again.
    window.history.replaceState(null, "", pathname + withPlace(search, to));
  }, []);
  return { place: placeOf(address), go };
}
