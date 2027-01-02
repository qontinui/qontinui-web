"use client";

/**
 * The `/admin/coord/plans` search box — SERVER-side, unlike every other
 * filter on the page.
 *
 * Plan `2026-09-19-plan-library-cannot-answer-what-to-work-on-next` Phase 2.
 * It sends `q` to `GET /plan-library/reconciliation`, which filters the stem
 * population BEFORE paging (so `total` is the match count) with the same
 * semantics as the library list route: full text over title and body, OR a
 * literal substring of the slug — so a pasted filename such as
 * `devops-unfiltered-push-trigger` finds its plan.
 *
 * The shared `SearchBox` waits until typing settles: each keystroke would
 * otherwise re-run a three-way join over the whole corpus.
 */

import { SearchBox } from "@/components/console";

export function PlanSearchBox({
  applied,
  onSearch,
}: {
  /** The search currently in force (what the page last sent). */
  applied: string;
  /** Called with the trimmed text once typing settles. */
  onSearch: (q: string) => void;
}) {
  return (
    <SearchBox
      applied={applied}
      onSearch={onSearch}
      className="min-w-[220px]"
      placeholder="Search title, text or name"
      label="Search plans"
      data-testid="coord-plans-search"
    />
  );
}

/**
 * What the route says it searched for — the echo, or the absence of one.
 *
 * A backend that predates server-side search ignores `q` and echoes nothing,
 * so its rows are the UNFILTERED window. Rendering them under the search box
 * as though they matched would be a silent mislabel; this says so instead.
 */
export function SearchEcho({
  sent,
  echoed,
}: {
  /** What the page sent ("" for no search). */
  sent: string;
  /** The response's `q` — `undefined` when the key is absent. */
  echoed: string | null | undefined;
}) {
  if (sent === "") return null;
  if (echoed === undefined) {
    return (
      <p
        className="text-xs text-amber-200"
        data-testid="coord-plans-search-not-applied"
      >
        This backend did not echo the search, so it most likely ignored it — the
        rows below are NOT filtered by &ldquo;{sent}&rdquo;.
      </p>
    );
  }
  if (echoed === null || echoed !== sent) {
    return (
      <p
        className="text-xs text-amber-200"
        data-testid="coord-plans-search-mismatch"
      >
        The route applied{" "}
        {echoed === null ? "no search" : <>&ldquo;{echoed}&rdquo;</>}, not
        &ldquo;{sent}&rdquo; — the rows below answer that, not what you typed.
      </p>
    );
  }
  return (
    <p
      className="text-xs text-muted-foreground"
      data-testid="coord-plans-search-echo"
    >
      Showing matches for &ldquo;<span className="font-mono">{echoed}</span>
      &rdquo; across the whole corpus (title, body, or slug) — the total below
      counts matches.
    </p>
  );
}
