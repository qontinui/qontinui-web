/**
 * useGatesFilters — what the operator asked for: the view, the linked gate, the
 * search text, the verdict and the two toggles, and the server filters they
 * amount to (`filtersForView`).
 *
 * The view and the Linked gate follow the URL (a soft navigation to another
 * `?gate=` or `?view=` updates the page), and a click here writes the URL.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  SEARCH_DEBOUNCE_MS,
  VERDICT_ALL,
  filtersForView,
  filtersKey,
  isDecisionView,
  parseView,
  type GatesView,
  type VerdictChoice,
} from "../gatesList";

/** Set (or clear) one query-string key without a navigation. Next's app
 *  router syncs `useSearchParams` with `history.replaceState`. */
function setUrlParam(name: string, value: string | null) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (value === null) url.searchParams.delete(name);
  else url.searchParams.set(name, value);
  window.history.replaceState(window.history.state, "", url.toString());
}

export function useGatesFilters() {
  const searchParams = useSearchParams();
  const urlView = parseView(searchParams?.get("view") ?? null);
  // Trimmed once here, so the guard, the read, the poll, Refresh and the
  // Linked panel all see one value; a whitespace-only link is no link.
  const urlGate = searchParams?.get("gate")?.trim() || null;

  // When on, the gate list includes reaper-archived gates (live-only by
  // default). The `counts.archived` tile is always shown regardless.
  const [includeArchived, setIncludeArchived] = useState(false);
  // When on, the gate list is restricted to the Tier-4 SHADOW would-reap set
  // (shadow_reap_signal IS NOT NULL) so the operator can audit per-class
  // false-positive rates. The `counts.would_reap` tile is always shown.
  const [wouldReap, setWouldReap] = useState(false);

  const [view, setViewState] = useState<GatesView>(urlView);
  const [linkedId, setLinkedIdState] = useState<string | null>(urlGate);
  useEffect(() => setViewState(urlView), [urlView]);
  useEffect(() => setLinkedIdState(urlGate), [urlGate]);
  const setView = useCallback((v: GatesView) => {
    setViewState(v);
    setUrlParam("view", v === "all" ? null : v);
  }, []);
  const setLinkedId = useCallback((id: string | null) => {
    setLinkedIdState(id);
    setUrlParam("gate", id);
  }, []);

  // Search: the box is immediate, the server read is debounced.
  const [searchText, setSearchText] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  useEffect(() => {
    const id = setTimeout(
      () => setDebouncedQ(searchText.trim()),
      SEARCH_DEBOUNCE_MS
    );
    return () => clearTimeout(id);
  }, [searchText]);
  const [verdict, setVerdict] = useState<VerdictChoice>("open");

  const filters = useMemo(
    () =>
      filtersForView(view, {
        verdict,
        q: debouncedQ,
        includeArchived,
        wouldReap,
      }),
    [view, verdict, debouncedQ, includeArchived, wouldReap]
  );

  /** Drop every filter but the search: each gate there is, archived too. */
  const showEverything = useCallback(() => {
    setView("all");
    setVerdict(VERDICT_ALL);
    setWouldReap(false);
    setIncludeArchived(true);
  }, [setView]);

  return {
    view,
    setView,
    /** The view loads its whole set (`isDecisionView`). */
    decisionView: isDecisionView(view),
    linkedId,
    setLinkedId,
    searchText,
    setSearchText,
    /** The search the server reads answer, a moment behind `searchText`. */
    debouncedQ,
    verdict,
    setVerdict,
    includeArchived,
    setIncludeArchived,
    wouldReap,
    setWouldReap,
    filters,
    fKey: filtersKey(filters),
    showEverything,
  };
}
