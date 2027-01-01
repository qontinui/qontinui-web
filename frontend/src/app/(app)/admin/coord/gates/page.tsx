"use client";

/**
 * /admin/coord/gates — superuser "gates & rollout" dashboard.
 *
 * Lives inside the coord operator console (`CoordLayout`), which already
 * enforces the superuser gate and renders the console header + CoordNav.
 * This page therefore does NOT re-implement auth or a top header — it
 * renders a sub-header + the gates within the layout's `<main>`.
 *
 * ## The operator's approvals come first (2027-01-01)
 *
 * Plan `2027-01-01-ux-operator-pages-batch-1` phase 4. 7,424 gates were open
 * and 429 of them waited for the operator; the page opened on the 7,424. Now
 * no `?view=` is "Waiting for you" (`needs-operator`), and `?view=all` is
 * every gate with its summary, audit and roll-out panels.
 *
 * Data: `adminDevService.getOverview()` → web backend
 * `GET /api/v1/admin-dev/overview` → coord `GET /coord/dev-overview`. The
 * frontend never talks to coord directly.
 *
 * ## Reach: every gate, not the newest 200 (2026-12-07)
 *
 * Plan `2026-12-02-coord-gates-page-cannot-reach-gates-older-than-its-newest-200`
 * Phase 2. This page used to load the newest 200 gates and run its search and
 * filters over those rows only: of 5,001 open gates (coord finding 280105bb,
 * 2026-12-07) all but those 200 — where an operator decision left waiting
 * sits — could not be seen, searched or acted on, and a `?gate=<id>` link to
 * one landed on "No gates match". Now:
 *
 * - the search text, the verdict and the Needs-operator chip are SERVER
 *   filters, and the list pages newest first by coord's keyset cursor ("Load
 *   more");
 * - `?gate=<id>` (full id or 8+ hex prefix) is a server read by id, rendered as
 *   the Linked gate at the top whatever the filters;
 * - `?view=needs-operator` is coord's `needs_me` set, loaded whole, oldest
 *   first;
 * - nothing is claimed that the server did not echo: a filter or a cursor an
 *   older coord or backend dropped is named, and its rows are never presented
 *   as a filtered answer. The rules live in `gatesList.ts`.
 *
 * Auto-refresh: opt-in, default ON, ~45s interval, with a "updated Xs ago"
 * stamp that ticks every second and a pause/resume toggle. A poll replaces
 * page 1 while one page is loaded and is PAUSED while more are (re-walking the
 * loaded depth every 45s would cost one request per page); the chip counts and
 * the Linked gate are re-read on every tick either way. A poll never
 * overlaps an in-flight read; a filter change or "Load more" pre-empts one, and
 * a response renders only if it answers the newest request. Auto-poll reads
 * through the backend's ~30s cache; manual Refresh passes `refresh:true`
 * (`?refresh=1`) to bypass it and restarts from the newest page. A gate acted
 * on is re-read by id; until that re-read answers fresh its decisions are
 * withheld and it is re-read every ~5s (the list poll may be paused), so a
 * reconnecting answer never leaves a decided gate offering a second decision.
 * Once it answers fresh, that row is CONFIRMED: a later list or by-id answer
 * read before the confirmation (the backend's 30 s cache, or a poll already in
 * flight at the click) does not put the pre-action row back. The Linked gate
 * is re-read on every poll tick, paused list or not.
 *
 * ## The one gates surface (Phase 4, 2026-08-25)
 *
 * `components/operations/GatesPanel` — the second gate UI, mounted in the
 * pipeline page's `System details` drawer — is DELETED, and this page did not
 * have to grow anything to absorb it. The two never had different action sets:
 * both already mutated through the same helpers (then the `gate*Url`
 * builders of `components/operations/utils.ts`, now the typed client
 * `lib/api/operations/coordGates.ts`) onto the same
 * `/api/v1/operations/gates/{id}/*` routes, and this page held a strict
 * SUPERSET — it alone has reject, force-clear, continuation-cancel and
 * change-clearance-audience (`git grep -c force GatesPanel.tsx` was 0). What
 * genuinely diverged was the LIST read, and the surviving one is this page's.
 *
 * ## What WAS lost, said out loud: the `exclude_orphans` filter
 *
 * `GatesPanel` had one control this page does not: a "Show orphaned gates"
 * toggle that flipped `?exclude_orphans=1` on `GET /operations/gates/list`.
 * It is **unportable**, not merely unported. Verified against `qontinui-coord`
 * `origin/main` @ `e40b28a7`: `DevOverviewQuery`
 * (`crates/coord/src/api/dev_overview.rs:316-333`) accepted exactly `limit`,
 * `verdict`, `include_archived` and `would_reap` then. Plan
 * `2026-12-02-coord-gates-page-cannot-reach-gates-older-than-its-newest-200`
 * adds `cursor`, `gate_id`, `q`, `audience`, `predicate_kind` and `muted`, and
 * still not `exclude_orphans`, which exists only on `ListGatesQuery`
 * (`gate_routes.rs:338`), the door behind the retired read.
 * Nor can it be reconstructed client-side: the filter hides a `pr_merged` gate
 * on a known-closed PR and a `commit_live` gate on a dead SHA, and
 * `GateOverviewRow` carries neither piece of repo state.
 *
 * So orphaned gate residue is VISIBLE in the All view, and the page says so
 * where the toggle used to be (`gates-orphans-note`). Keeping a whole duplicate
 * panel alive to preserve one filter was the alternative, and dropping the
 * filter silently was the other; both are worse than a sentence. Adding the
 * param to `/coord/dev-overview` is a coord change.
 *
 * Deploy resilience (stale-while-revalidate): a coord rolling deploy causes a
 * seconds-long leader failover during which a coord read can time out. The
 * backend then serves the last-known-good envelope flagged `coord_reconnecting`
 * (the reads aren't leader-gated, so the data is still valid). This page renders
 * a subtle "reconnecting — showing data from Ns ago" hint OVER the live data
 * (never the hard "unavailable" banner, which is reserved for a true cold-start
 * outage) and polls faster (~5s) until a fresh success returns, so a deploy
 * never blanks the page or requires a manual Refresh.
 */

import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Archive,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Skull,
  Wrench,
  X,
} from "lucide-react";
import {
  adminDevService,
  type DevOverview,
  type DevOverviewQuery,
  type GateOverviewRow,
} from "@/services/admin-dev-service";
import { SummaryCards } from "./_components/SummaryCards";
import { GatesTable } from "./_components/GatesTable";
import { BackendErrorMessage, GlossaryTerm } from "@/components/console";
import { operationsErrorReading } from "@/lib/api/operations/base";
import type { BackendErrorReading } from "@/lib/errors/backend-error-message";
import {
  LABEL_TICK_MS,
  ROWS_TICK_MS,
  UpdatedAgo,
  agoPhrase,
  useClock,
} from "../_shared/agoClock";
import { useClearanceRuleSet } from "../_shared/useClearanceRuleSet";
import { RolloutPanel } from "./_components/RolloutPanel";
import { ShadowReapGroups } from "./_components/ShadowReap";
import { RunSweepDialog } from "./_components/RunSweepDialog";
import { RegisterDecisionGateDialog } from "./_components/RegisterDecisionGateDialog";
import {
  MUTED_APPROVALS_FILTERS,
  NEEDS_OPERATOR_FILTERS,
  PAGE_SIZE,
  SEARCH_DEBOUNCE_MS,
  VERDICT_ALL,
  WALK_CAP,
  WALK_PAGE_SIZE,
  appendRows,
  clientNarrow,
  continuedFromCursor,
  filtersForView,
  filtersKey,
  hasPagingKeys,
  idStartsWith,
  isCoordDown,
  isCursorMalformed,
  isDecisionView,
  isIdShaped,
  isUnprocessable,
  linkedNeedsReread,
  matchingTotalOf,
  mergeQuietLinked,
  overlayConfirmed,
  parseView,
  patchRow,
  qApplied,
  readAt,
  readChipCount,
  readLinked,
  readLinkedError,
  unappliedFilters,
  walkStaleness,
  type ChipCount,
  type ConfirmedRow,
  type GatesView,
  type LinkedReading,
  type ListFilters,
  type VerdictChoice,
} from "./gatesList";

// Auto-refresh cadence. Slightly above the backend's ~30s cache TTL so a
// poll usually lands a fresh server-side eval rather than a cache hit.
const AUTO_REFRESH_MS = 45_000;
// Faster cadence while the backend is serving stale-while-revalidate data
// (`coord_reconnecting`): poll every ~5s so the page recovers promptly the
// moment coord is back, then drops back to AUTO_REFRESH_MS on a fresh success.
const RECONNECT_REFRESH_MS = 5_000;
// A gate acted on whose by-id re-read did not come back fresh is re-read at
// this cadence, at most ACTED_REREAD_CAP times (about two minutes) before the
// page stops and asks for a Refresh. Its decisions stay withheld meanwhile.
const ACTED_REREAD_MS = RECONNECT_REFRESH_MS;
const ACTED_REREAD_CAP = 24;
const AWAITING_REASON = "Waiting for a fresh read";
const AWAITING_GAVE_UP_REASON = "No fresh read yet; Refresh to retry";
// The Archived and Would-reap toggles do not apply in the chip views, which
// are coord's `needs_me` set exactly (`gatesList.ts` `filtersForView`).
const NOT_IN_DECISION_VIEW =
  "Not applied in this view: it is coord's needs_me set (open, unarchived operator approvals), the same set as Home's “Needs you”";

/** A gate acted on whose re-read has not yet answered fresh. */
interface AwaitingRead {
  /** `reqSeq` when the action was taken: a manual Refresh started after it
   *  speaks for the gate's new state too. */
  sinceSeq: number;
  /** Re-reads that did not come back fresh. */
  tries: number;
}

function generatedAtLabel(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString();
}

// "Xs ago" for an ISO-8601 timestamp (the last-known-good `generated_at`),
// used by the reconnecting hint so it reflects true data staleness rather
// than the last (stale) poll's wall-clock.
function isoAgoLabel(iso: string | null | undefined, now: number): string {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  return agoPhrase(Math.max(0, Math.round((now - t) / 1000)));
}

/** The ticking age of a kept copy, or the words for a stamp that cannot be read. */
function KeptAge({ iso }: { iso: string | null | undefined }) {
  const age = isoAgoLabel(iso, useClock(LABEL_TICK_MS));
  return <>{age ? `from ${age}` : "of unknown age"}</>;
}

/** The request options for one list read of `filters`. */
function queryFor(
  f: ListFilters,
  extra: Partial<DevOverviewQuery>
): DevOverviewQuery {
  const q: DevOverviewQuery = { ...extra };
  if (f.verdict) q.verdict = f.verdict;
  if (f.audience) q.audience = f.audience;
  if (f.predicateKind) q.predicateKind = f.predicateKind;
  if (f.muted !== undefined) q.muted = f.muted;
  if (f.q) q.q = f.q;
  if (f.includeArchived) q.includeArchived = true;
  if (f.wouldReap) q.wouldReap = true;
  return q;
}

/** Set (or clear) one query-string key without a navigation. Next's app
 *  router syncs `useSearchParams` with `history.replaceState`. */
function setUrlParam(name: string, value: string | null) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (value === null) url.searchParams.delete(name);
  else url.searchParams.set(name, value);
  window.history.replaceState(window.history.state, "", url.toString());
}

function shortId(id: string): string {
  return id.slice(0, 8);
}

/**
 * The "shown of matching" line of a paged answer. `shown` is what the table
 * renders after its own Kind / Continuation (and, in the chip views, search)
 * narrowing, so the line never claims rows are on screen that are not. A
 * `null` total is coord's failed count: UNKNOWN, said as such.
 */
function shownOfMatching(
  shown: number,
  loaded: number,
  matching: number | null
): string {
  if (matching === null)
    return shown === loaded
      ? `${loaded} shown; the server could not count how many match`
      : `${shown} shown of ${loaded} loaded; the server could not count how many match`;
  return shown === loaded
    ? `${loaded} shown of ${matching} matching`
    : `${shown} shown of ${loaded} loaded (${matching} matching)`;
}

/**
 * What to do about matches a read that does not page left unloaded. Coord's
 * `enumerate_via` names the pageable read (`verdict=<v>` for the All-verdicts
 * read); an absent hint is said as such rather than guessed.
 */
function unpageableHint(enumerateVia: string | null | undefined): string {
  if (!enumerateVia) return "this read does not page, so they are not loaded.";
  if (enumerateVia.startsWith("verdict="))
    return "this read does not page: pick a Verdict to page through them.";
  return `this read does not page: the server pages them by ${enumerateVia}.`;
}

function isAbort(e: unknown): boolean {
  return e instanceof DOMException
    ? e.name === "AbortError"
    : e instanceof Error && e.name === "AbortError";
}

/** The page's list state for one filter set. */
interface ListState {
  overview: DevOverview | null;
  rows: GateOverviewRow[];
  pagesLoaded: number;
  nextCursor: string | null;
  /** The filters these rows were read under. */
  filters: ListFilters;
  /** A "Load more" answer did not continue from the last row. */
  pagingStopped: boolean;
  /** The Needs-operator walk hit its cap before the set ended. */
  walkCapped: boolean;
  /** Coord was unavailable for a later page of the Needs-operator walk (its
   *  `coord_error`): the set is incomplete for that reason, not for paging. */
  walkInterrupted: string | null;
  /** The first-page read for `filters` failed, so nothing is loaded for them
   *  (the previous filters' rows are NOT kept under the new controls). */
  readFailed: boolean;
}

const EMPTY_LIST: ListState = {
  overview: null,
  rows: [],
  pagesLoaded: 0,
  nextCursor: null,
  filters: {},
  pagingStopped: false,
  walkCapped: false,
  walkInterrupted: null,
  readFailed: false,
};

export default function CoordGatesPage() {
  // `useSearchParams` needs a Suspense boundary in Next 15.
  return (
    <Suspense fallback={null}>
      <CoordGatesPageInner />
    </Suspense>
  );
}

/**
 * A persistent `role="status"` region. Notices render inside it, so the region
 * exists before its text changes. `aria-atomic="false"`: only what changed is
 * announced, not every notice the region holds. `className` spaces the
 * notices; pass `empty:mb-0` so an empty region drops the `space-y`
 * margin-block-end Tailwind v4 gives every non-last child, leaving one gap
 * between its neighbours (a negative margin would remove that gap too).
 */
function LiveRegion({
  testId,
  className,
  children,
}: {
  testId: string;
  className: string;
  children: ReactNode;
}) {
  return (
    <div
      role="status"
      aria-atomic="false"
      data-testid={testId}
      className={className}
    >
      {children}
    </div>
  );
}

/**
 * The Linked gate's one-line status for the page's live region: its head, and
 * when a poll confirmed nothing, that it may be out of date (the panel says
 * that in its own paragraph, so the visible head leaves it out).
 */
function linkedStatusText(reading: LinkedReading, id: string): string {
  const head = linkedHeadText(reading, id);
  return reading.kind === "found" && reading.stale
    ? `${head} (may be out of date)`
    : head;
}

/** What the Linked gate's head says, as plain text. */
function linkedHeadText(reading: LinkedReading, id: string): string {
  switch (reading.kind) {
    case "loading":
      return `Looking up gate ${id}…`;
    case "not-found":
      return `No gate ${id} in this tenant`;
    case "coord-unavailable":
      return `Coord is unavailable; gate ${id} could not be looked up`;
    case "unsupported":
      return "This server cannot look up a gate by id yet";
    case "timeout":
      return "Gate lookup timed out";
    case "failed":
      return "Gate lookup failed";
    case "malformed":
      return `${id} is not a gate id, so this link cannot name a gate`;
    case "found": {
      const rows = reading.rows.filter((g) => idStartsWith(g.gate_id, id));
      return rows.length === 1
        ? `Linked gate ${shortId(rows[0]?.gate_id ?? id)}`
        : `${rows.length} gates start with ${id}`;
    }
  }
}

function CoordGatesPageInner() {
  const searchParams = useSearchParams();
  const urlView = parseView(searchParams?.get("view") ?? null);
  // Trimmed once here, so the guard, the read, the poll, Refresh and the
  // Linked panel all see one value; a whitespace-only link is no link.
  const urlGate = searchParams?.get("gate")?.trim() || null;

  const [list, setList] = useState<ListState>(EMPTY_LIST);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<BackendErrorReading | null>(null);
  const [verdictUnsupported, setVerdictUnsupported] = useState<string | null>(
    null
  );
  const [restarted, setRestarted] = useState(false);
  // A "Load more" answered by the coord-down envelope: the next page was not
  // read, and the cursor is kept so the button retries it.
  const [moreUnavailable, setMoreUnavailable] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  // When on, the gate list includes reaper-archived gates (live-only by
  // default). The `counts.archived` tile stands in the All view regardless.
  const [includeArchived, setIncludeArchived] = useState(false);
  // When on, the gate list is restricted to the Tier-4 SHADOW would-reap set
  // (shadow_reap_signal IS NOT NULL) so the operator can audit per-class
  // false-positive rates. The `counts.would_reap` tile stands in the All view.
  const [wouldReap, setWouldReap] = useState(false);
  const [maintenanceOpen, setMaintenanceOpen] = useState(false);
  // Controls the "Run land-backfill sweep" dialog (dry-run-first, operator-only).
  const [sweepOpen, setSweepOpen] = useState(false);
  // Controls the "Register decision gate" dialog (project Overview, Phase 8).
  const [registerOpen, setRegisterOpen] = useState(false);

  // The view and the Linked gate follow the URL (a soft navigation to another
  // `?gate=` or `?view=` updates the page), and a click here writes the URL.
  const [view, setViewState] = useState<GatesView>(urlView);
  const [linkedId, setLinkedIdState] = useState<string | null>(urlGate);
  useEffect(() => setViewState(urlView), [urlView]);
  useEffect(() => setLinkedIdState(urlGate), [urlGate]);
  const setView = useCallback((v: GatesView) => {
    setViewState(v);
    setUrlParam("view", v);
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
  const fKey = filtersKey(filters);
  // The CURRENT filters' key, for callbacks that must not act on a list read
  // under other filters (a "Load more" of the previous search's rows).
  const fKeyRef = useRef(fKey);
  fKeyRef.current = fKey;
  const decisionView = isDecisionView(view);

  // Wall-clock of the last successful load; `UpdatedAgo` ticks its label.
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  // Keeps the rows' relative times moving while no list read lands: Auto off,
  // or the list poll paused with more than one page loaded.
  useClock(ROWS_TICK_MS);

  // The workspace's gate_clearance rules, read once so a cleared gate's
  // provenance line can name the BAND of the rule that admitted it (coord
  // returns only the rule id). `null` = the read did not land, and the line
  // then makes no band claim at all rather than guessing one.
  const clearanceRules = useClearanceRuleSet();

  // ---- The list read ------------------------------------------------------
  //
  // Every list request takes a new sequence number and aborts the previous
  // one; a response renders only when it answers the NEWEST request. So a
  // filter change pre-empts a poll, "Load more" pre-empts a poll, and a slow
  // unfiltered answer can never replace a filtered one. "Load more" never
  // pre-empts a read for OTHER filters: it continues only the rows on screen,
  // and only while those rows were read under the current filters.
  const reqSeq = useRef(0);
  const inFlight = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef(list);
  listRef.current = list;

  const startRequest = () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++reqSeq.current;
    inFlight.current = seq;
    return { seq, signal: controller.signal };
  };
  const finishRequest = (seq: number) => {
    if (inFlight.current === seq) inFlight.current = null;
  };
  // Leaving the page aborts the list read in flight, so a Needs-operator walk
  // does not go on reading pages for a page nobody is viewing.
  useEffect(() => () => abortRef.current?.abort(), []);
  // The seq of the newest manual Refresh. "Load more" must not abort it: the
  // operator asked for that read, and an aborted refresh would also leave the
  // Refresh button disabled with nothing left to clear it.
  const refreshSeq = useRef<number | null>(null);
  const refreshInFlight = () =>
    refreshSeq.current !== null && inFlight.current === refreshSeq.current;

  // Gates acted on whose re-read has not answered fresh (a reconnecting
  // last-known-good copy predates the action, coord was down, the read
  // failed): their rows' decisions are withheld and they are re-read until
  // fresh, whether or not the list poll is running.
  const [awaiting, setAwaiting] = useState<ReadonlyMap<string, AwaitingRead>>(
    () => new Map()
  );
  const awaitingRef = useRef(awaiting);
  awaitingRef.current = awaiting;
  const rereading = useRef(new Set<string>());
  // Rows a fresh by-id re-read confirmed after an action, with when it read
  // them. A list or by-id answer read BEFORE that (the backend's ~30 s cache
  // replays the pre-action page; a poll may have been in flight at the click)
  // keeps the confirmed row; an answer read after it speaks for itself. One
  // caught-up answer never ends the overlay for the other read paths (another
  // tab may have written the cached list page): it ends by time only, once no
  // backend cache can still hold the pre-action row.
  const confirmedRef = useRef(new Map<string, ConfirmedRow>());
  const withConfirmed = (
    rows: readonly GateOverviewRow[],
    o: DevOverview
  ): GateOverviewRow[] => {
    const { rows: out, expired } = overlayConfirmed(
      rows,
      readAt(o),
      confirmedRef.current
    );
    for (const id of expired) confirmedRef.current.delete(id);
    return out;
  };

  const loadFirst = useCallback(
    async (opts: { refresh: boolean; f: ListFilters; decision: boolean }) => {
      const { seq, signal } = startRequest();
      // This read aborts any "Load more" in flight, whose own `finally` then
      // no longer speaks for the page: release its button here.
      setLoadingMore(false);
      refreshSeq.current = opts.refresh ? seq : null;
      setRefreshing(opts.refresh);
      try {
        let data = await adminDevService.getOverview(
          queryFor(opts.f, {
            refresh: opts.refresh || undefined,
            limit: opts.decision ? WALK_PAGE_SIZE : PAGE_SIZE,
            signal,
          })
        );
        if (seq !== reqSeq.current) return;
        let rows = withConfirmed(data.gates, data);
        // Every page the walk read, raw: see the overlay after the walk.
        const pagesRead: DevOverview[] = [data];
        let pages = 1;
        let capped = false;
        let stopped = false;
        let interrupted: string | null = null;
        // The decision view loads its whole (bounded) set, so its oldest-first
        // order is complete. It follows the cursor only while coord honours it.
        if (opts.decision) {
          while (
            data.next_cursor &&
            unappliedFilters(opts.f, data).length === 0
          ) {
            // Aborted (the page was left, or a newer read pre-empted this
            // one): read no further page, whatever the transport did with the
            // signal.
            if (signal.aborted) return;
            if (rows.length >= WALK_CAP) {
              capped = true;
              break;
            }
            let next: DevOverview;
            try {
              next = await adminDevService.getOverview(
                queryFor(opts.f, {
                  limit: WALK_PAGE_SIZE,
                  cursor: data.next_cursor,
                  // A manual Refresh bypasses the backend cache for every page
                  // of the walk, not page 1 only: a later page's cursor is
                  // unchanged while page 1 is, so its cached envelope would
                  // otherwise stand.
                  refresh: opts.refresh || undefined,
                  signal,
                })
              );
            } catch (e) {
              // Coord refusing the cursor it just issued (a sort-key change
              // during a deploy) leaves the set incomplete, not unreadable:
              // keep the pages loaded and say so, as for a dropped cursor.
              if (!isCursorMalformed(e)) throw e;
              if (seq !== reqSeq.current) return;
              stopped = true;
              break;
            }
            if (seq !== reqSeq.current) return;
            // The coord-down envelope (no paging keys, `coord_error`) is an
            // outage, not a dropped cursor: say which.
            if (isCoordDown(next)) {
              interrupted = next.coord_error ?? "coord unavailable";
              break;
            }
            if (!continuedFromCursor(rows, next)) {
              // The set is incomplete: say so (the notice), never present the
              // partial set's oldest row as the oldest waiting.
              stopped = true;
              break;
            }
            rows = appendRows(rows, withConfirmed(next.gates, next));
            pagesRead.push(next);
            pages += 1;
            data = {
              ...next,
              matching_total: next.matching_total ?? data.matching_total,
              // The walk is as stale as its stalest page: a kept last-good
              // page anywhere in it keeps the reconnecting notice up, dated
              // by the oldest kept read.
              ...walkStaleness(data, next),
            };
          }
          // A last page coord marks truncated, with no cursor to continue,
          // left matching rows unread: the set is incomplete (the notice and
          // the empty row say so), as for a read the server did not continue.
          if (
            !capped &&
            !stopped &&
            interrupted === null &&
            data.truncated === true &&
            !data.next_cursor
          )
            stopped = true;
          // An action's re-read can confirm a row of an early page while a
          // later page is still loading: lay the confirmed rows over every
          // page again, each by its own read time, so the walk's answer never
          // puts that row's pre-action state back.
          if (pagesRead.length > 1)
            rows = pagesRead.reduce<GateOverviewRow[]>(
              (acc, p) => appendRows(acc, withConfirmed(p.gates, p)),
              []
            );
        }
        // A manual Refresh (it bypasses the backend cache) that started after
        // an action and answered fresh holds that gate's new state.
        if (
          opts.refresh &&
          data.coord_error == null &&
          !data.coord_reconnecting
        )
          setAwaiting((cur) => {
            const keep = new Map([...cur].filter(([, a]) => a.sinceSeq >= seq));
            return keep.size === cur.size ? cur : keep;
          });
        setList({
          overview: data,
          rows,
          pagesLoaded: pages,
          nextCursor: opts.decision ? null : (data.next_cursor ?? null),
          filters: opts.f,
          pagingStopped: stopped,
          walkCapped: capped,
          walkInterrupted: interrupted,
          readFailed: false,
        });
        setError(null);
        setMoreUnavailable(null);
        setVerdictUnsupported(null);
        setUpdatedAt(Date.now());
      } catch (e) {
        if (seq !== reqSeq.current || isAbort(e)) return;
        if (
          isUnprocessable(e) &&
          (opts.f.verdict === "misconfigured" || opts.f.verdict === "withdrawn")
        ) {
          setVerdictUnsupported(opts.f.verdict);
          setList({ ...EMPTY_LIST, filters: opts.f });
        } else {
          setError(operationsErrorReading(e));
          // A failed read for NEW filters must not leave the previous
          // filters' rows (and their "shown of matching") under the new
          // controls. A failed poll of the same filters keeps its rows.
          if (filtersKey(opts.f) !== filtersKey(listRef.current.filters))
            setList({ ...EMPTY_LIST, filters: opts.f, readFailed: true });
        }
      } finally {
        finishRequest(seq);
        if (seq === reqSeq.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    // startRequest / finishRequest / withConfirmed only touch refs.
    []
  );

  const loadMore = useCallback(async () => {
    const current = listRef.current;
    if (!current.nextCursor) return;
    // The rows on screen belong to other filters (a filter read is in flight,
    // or failed): their page 2 is not this page's answer.
    if (filtersKey(current.filters) !== fKeyRef.current) return;
    // A manual Refresh is reading page 1 again: let it finish (it replaces
    // the cursor this page would follow) rather than abort it.
    if (refreshInFlight()) return;
    const { seq, signal } = startRequest();
    setLoadingMore(true);
    try {
      const data = await adminDevService.getOverview(
        queryFor(current.filters, {
          limit: PAGE_SIZE,
          cursor: current.nextCursor,
          signal,
        })
      );
      if (seq !== reqSeq.current) return;
      if (filtersKey(current.filters) !== fKeyRef.current) return;
      // Coord down (a cold blip, the proxy's timeout): the page was not read.
      // Keep the rows AND the cursor, so "Load more" retries it; this is not
      // the server dropping the cursor.
      if (isCoordDown(data)) {
        setMoreUnavailable(data.coord_error ?? "coord unavailable");
        return;
      }
      // Both updates apply to the list as it is NOW, not to the snapshot taken
      // before the await: a row an action's re-read patched meanwhile
      // (`rereadActed`) keeps its new verdict, and its decisions stay
      // withdrawn.
      if (!continuedFromCursor(current.rows, data)) {
        // An older backend dropped the cursor and answered page 1 again: keep
        // what is loaded, stop paging, and say so.
        setList((cur) => ({ ...cur, nextCursor: null, pagingStopped: true }));
        return;
      }
      const page = withConfirmed(data.gates, data);
      setList((cur) => ({
        ...cur,
        // A page whose count failed keeps the count page 1 made, as the
        // walk does.
        overview: {
          ...data,
          matching_total: data.matching_total ?? cur.overview?.matching_total,
          // The loaded set is as stale as its stalest page: a kept page 1
          // keeps the reconnecting notice up after a fresh page 2, as in the
          // walk.
          ...walkStaleness(cur.overview ?? data, data),
        },
        rows: appendRows(cur.rows, page),
        pagesLoaded: cur.pagesLoaded + 1,
        nextCursor: data.next_cursor ?? null,
      }));
      setError(null);
      setMoreUnavailable(null);
      setRestarted(false);
    } catch (e) {
      if (seq !== reqSeq.current || isAbort(e)) return;
      if (isCursorMalformed(e)) {
        // A cursor from before a tenant switch or a coord sort-key change:
        // restart from the newest page rather than showing an error.
        setRestarted(true);
        finishRequest(seq);
        void loadFirst({
          refresh: false,
          f: current.filters,
          decision: false,
        });
        return;
      }
      setError(operationsErrorReading(e));
    } finally {
      finishRequest(seq);
      if (seq === reqSeq.current) setLoadingMore(false);
    }
    // withConfirmed only touches a ref.
  }, [loadFirst]);

  // ---- The Needs-operator chip counts (independent of the search) ---------
  const [chip, setChip] = useState<ChipCount>({ count: null, stale: false });
  const [mutedChip, setMutedChip] = useState<ChipCount>({
    count: null,
    stale: false,
  });
  const chipSeq = useRef(0);
  const loadChips = useCallback(async (refresh: boolean) => {
    const seq = ++chipSeq.current;
    const read = async (f: ListFilters): Promise<ChipCount> => {
      try {
        const o = await adminDevService.getOverview(
          queryFor(f, { limit: 1, refresh: refresh || undefined })
        );
        return readChipCount(f, o);
      } catch {
        return { count: null, stale: false };
      }
    };
    const [a, b] = await Promise.all([
      read(NEEDS_OPERATOR_FILTERS),
      read(MUTED_APPROVALS_FILTERS),
    ]);
    if (seq !== chipSeq.current) return;
    setChip(a);
    setMutedChip(b);
  }, []);

  // ---- The Linked gate (`?gate=`) and the id-shaped search ---------------
  const [linked, setLinked] = useState<LinkedReading | null>(null);
  const linkedRef = useRef(linked);
  linkedRef.current = linked;
  const linkedSeq = useRef(0);
  const readById = useCallback(
    async (id: string, refresh = false): Promise<LinkedReading> => {
      try {
        const o = await adminDevService.getOverview({
          gateId: id,
          includeArchived: true,
          refresh: refresh || undefined,
        });
        const reading = readLinked(id, o);
        return reading.kind === "found"
          ? { ...reading, rows: withConfirmed(reading.rows, o) }
          : reading;
      } catch (e) {
        return readLinkedError(e);
      }
    },
    // withConfirmed only touches a ref.
    []
  );
  const loadLinked = useCallback(
    async (raw: string | null, refresh = false, quiet = false) => {
      const seq = ++linkedSeq.current;
      if (!raw) {
        setLinked(null);
        return;
      }
      // `urlGate` arrives trimmed (a link's `+`/`%20` padding is not part of
      // the id) and row clicks pass ids. The guard judges the value the read
      // sends: padding it would refuse is malformed here too.
      const id = raw;
      // A link whose value is not id-shaped can never be found: say so and
      // send no read (the poll and Refresh come back here, and stop here too).
      if (id !== id.trim() || !isIdShaped(id)) {
        setLinked((cur) =>
          cur?.kind === "malformed" ? cur : { kind: "malformed" }
        );
        return;
      }
      // A quiet re-read (the poll's) keeps what is shown until it answers.
      if (!quiet) setLinked({ kind: "loading" });
      const reading = await readById(id, refresh);
      if (seq !== linkedSeq.current) return;
      // A quiet re-read that confirms nothing keeps the gate on screen, stale.
      if (quiet) setLinked((cur) => mergeQuietLinked(cur, reading));
      else setLinked(reading);
    },
    [readById]
  );
  useEffect(() => {
    void loadLinked(linkedId);
  }, [linkedId, loadLinked]);

  // The by-id reading, tagged with the search it answers: a reading for an
  // earlier search is never shown under a new one while its lookup runs.
  const [idHitsFor, setIdHitsFor] = useState<{
    q: string;
    reading: LinkedReading;
  } | null>(null);
  const idHits: LinkedReading | null =
    idHitsFor !== null && idHitsFor.q === debouncedQ ? idHitsFor.reading : null;
  const idHitSeq = useRef(0);
  // Set by Refresh, which re-runs the current id lookup, whatever its last
  // answer (one that timed out or failed included), bypassing the backend
  // cache: the run count and the search it was made for. Only that search
  // bypasses the cache: another id is read through it, and typing back to
  // the id the Refresh ran for bypasses it again (until the next Refresh
  // names another search).
  const [idLookupRun, setIdLookupRun] = useState({ n: 0, q: "" });
  useEffect(() => {
    const seq = ++idHitSeq.current;
    if (!isIdShaped(debouncedQ)) {
      setIdHitsFor(null);
      return;
    }
    const refresh = idLookupRun.n > 0 && idLookupRun.q === debouncedQ;
    void readById(debouncedQ, refresh).then((r) => {
      if (seq === idHitSeq.current) setIdHitsFor({ q: debouncedQ, reading: r });
    });
  }, [debouncedQ, readById, idLookupRun]);

  // ---- Loads ---------------------------------------------------------------
  // A filter change (and the first render) starts over from page 1.
  useEffect(() => {
    // The restart notice explains the list it reset; other filters are
    // another list.
    setRestarted(false);
    void loadFirst({ refresh: false, f: filters, decision: decisionView });
    // `fKey` captures `filters`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fKey, decisionView, loadFirst]);
  useEffect(() => {
    void loadChips(false);
  }, [loadChips]);

  const refreshAll = useCallback(() => {
    setRestarted(false);
    // A Refresh restarts the re-reads of acted gates the page had given up on.
    setAwaiting((cur) =>
      [...cur.values()].some((a) => a.tries > 0)
        ? new Map([...cur].map(([id, a]) => [id, { ...a, tries: 0 }]))
        : cur
    );
    void loadFirst({ refresh: true, f: filters, decision: decisionView });
    void loadChips(true);
    // A Linked gate already on screen is re-read quietly, as the poll does:
    // a loading state would remount the pinned table, whose arrival focus
    // would then pull the operator back to it on every Refresh. One that is
    // not on screen (loading, failed, timed out) shows its re-read.
    if (linkedId)
      void loadLinked(linkedId, true, linkedRef.current?.kind === "found");
    setIdLookupRun((r) => ({ n: r.n + 1, q: debouncedQ }));
  }, [
    loadFirst,
    loadChips,
    loadLinked,
    filters,
    decisionView,
    linkedId,
    debouncedQ,
  ]);

  // After Approve / Reject / …: re-read the acted gate by id and patch it in
  // place, keeping the loaded depth and the scroll position. Until a re-read
  // answers fresh the gate is AWAITING: its decisions are withheld (a second
  // click would send a duplicate decision against a row that still reads
  // open) and it is re-read every ACTED_REREAD_MS.
  const rereadActed = useCallback(
    async (gateId: string) => {
      if (rereading.current.has(gateId)) return;
      rereading.current.add(gateId);
      let reading: LinkedReading;
      let o: DevOverview | null = null;
      try {
        o = await adminDevService.getOverview({
          gateId,
          includeArchived: true,
          refresh: true,
        });
        reading = readLinked(gateId, o);
      } catch (e) {
        reading = readLinkedError(e);
      } finally {
        rereading.current.delete(gateId);
      }
      const settle = () =>
        setAwaiting((cur) => {
          if (!cur.has(gateId)) return cur;
          const next = new Map(cur);
          next.delete(gateId);
          return next;
        });
      const fresh =
        reading.kind === "found"
          ? reading.rows.find((g) => g.gate_id === gateId)
          : undefined;
      // A last-good (`coord_reconnecting`) answer predates the action, and a
      // down coord, a timeout or a failure says nothing: keep waiting.
      const stale = reading.kind === "found" && reading.stale;
      if (linkedNeedsReread(reading) || (fresh && stale)) {
        setAwaiting((cur) => {
          const a = cur.get(gateId);
          if (!a) return cur;
          return new Map(cur).set(gateId, { ...a, tries: a.tries + 1 });
        });
      } else if (!fresh || !o || o.filters_applied?.gate_id == null) {
        // An older coord cannot read one gate (or the gate is gone): fall
        // back to a full reload, which speaks for it.
        settle();
        refreshAll();
        return;
      } else {
        settle();
        const at = readAt(o);
        if (at) confirmedRef.current.set(gateId, { row: fresh, at });
        setList((cur) => ({
          ...cur,
          rows: patchRow(cur.rows, fresh),
          overview:
            cur.overview && !o.coord_error
              ? { ...cur.overview, counts: o.counts }
              : cur.overview,
        }));
      }
      if (!fresh) return;
      // The re-read speaks only for the gate acted on: a Linked gate that is
      // a different gate keeps its own staleness (and its withheld or offered
      // decisions) until its own re-read answers.
      setLinked((cur) =>
        cur &&
        cur.kind === "found" &&
        cur.rows.some((g) => g.gate_id === fresh.gate_id)
          ? {
              ...cur,
              rows: patchRow(cur.rows, fresh),
              stale,
            }
          : cur
      );
    },
    [refreshAll]
  );
  const onActed = useCallback(
    async (gateId: string) => {
      void loadChips(true);
      setAwaiting((cur) =>
        new Map(cur).set(gateId, { sinceSeq: reqSeq.current, tries: 0 })
      );
      await rereadActed(gateId);
    },
    [loadChips, rereadActed]
  );
  const anyAwaiting = awaiting.size > 0;
  useEffect(() => {
    if (!anyAwaiting) return;
    const id = setInterval(() => {
      for (const [gateId, a] of awaitingRef.current)
        if (a.tries < ACTED_REREAD_CAP) void rereadActed(gateId);
    }, ACTED_REREAD_MS);
    return () => clearInterval(id);
  }, [anyAwaiting, rereadActed]);
  const rowActionsDisabledReason = useCallback(
    (gateId: string): string | undefined => {
      const a = awaiting.get(gateId);
      if (!a) return undefined;
      return a.tries >= ACTED_REREAD_CAP
        ? AWAITING_GAVE_UP_REASON
        : AWAITING_REASON;
    },
    [awaiting]
  );

  // ---- Auto-refresh --------------------------------------------------------
  const overview = list.overview;
  const reconnecting = overview?.coord_reconnecting === true;
  const pollPaused = !decisionView && list.pagesLoaded > 1;
  // Whether the list poll will re-read a kept page by itself.
  const pollRereadsKept = autoRefresh && !pollPaused;
  const pollRef = useRef<() => void>(() => {});
  pollRef.current = () => {
    // The Linked gate is re-read on every tick, whether or not the list poll
    // is paused: it is one by-id read, and the operator acts on what it shows
    // (a gate decided elsewhere must not keep offering Approve). A re-read
    // that confirms nothing keeps it on screen with its decisions withheld.
    if (linkedId && linked?.kind !== "loading")
      void loadLinked(linkedId, false, true);
    // The chip counts too: two one-row reads that answer "is anything waiting
    // on me", which must not freeze while the list poll is paused (more than
    // one page loaded) or a list read is in flight.
    void loadChips(false);
    if (pollPaused) return;
    if (inFlight.current !== null) return;
    void loadFirst({ refresh: false, f: filters, decision: decisionView });
  };
  useEffect(() => {
    if (!autoRefresh) return;
    // The fast reconnect cadence only while the list poll can re-read the
    // kept page: paused (more than one page loaded), nothing re-reads it.
    const intervalMs =
      reconnecting && !pollPaused ? RECONNECT_REFRESH_MS : AUTO_REFRESH_MS;
    const id = setInterval(() => pollRef.current(), intervalMs);
    return () => clearInterval(id);
  }, [autoRefresh, reconnecting, pollPaused]);

  // ---- What the page may claim about the read ------------------------------
  const coordDown = isCoordDown(overview);
  // The rows on screen were read under filters other than the controls show
  // (a filter read is in flight): "Load more" would continue the old query.
  const listIsForOtherFilters = filtersKey(list.filters) !== fKey;
  // In an approval view those rows are not drawn at all: agents' gates, or the
  // muted ones, would stand there as questions with an Approve button.
  const rowsAreOtherView = decisionView && listIsForOtherFilters;
  const unapplied = overview ? unappliedFilters(list.filters, overview) : [];
  const skew =
    !!overview &&
    !coordDown &&
    (unapplied.length > 0 || !hasPagingKeys(overview));
  // Whether coord confirmed it applied the search text. Skew can come from
  // another filter alone; coord's `q` answer then still stands, so neither the
  // table nor the scope notice treats it as unsearched (plan Phase 2 item 4:
  // no client narrowing on top of a server-applied `q`). Under skew that holds
  // only for rows read with the search now typed: while that search waits out
  // its debounce or its read is in flight, the rows on screen were not
  // searched by coord for it, so the table searches them itself and the
  // notice claims nothing. (Outside skew the table waits for coord's answer.)
  const qOnServer =
    !skew ||
    (searchText.trim() === debouncedQ &&
      list.filters.q === filters.q &&
      qApplied(list.filters, overview));
  // In the skew fallback the page narrows the rows it holds itself, and says so.
  const tableRows = skew ? clientNarrow(list.rows, list.filters) : list.rows;
  // `null`: coord served the page but could not count it (UNKNOWN).
  const matching = !skew && overview ? matchingTotalOf(overview) : undefined;
  // The decision view's oldest-first order is the oldest WAITING only when the
  // whole set is loaded: not in the skew fallback (the newest page only), and
  // not when the walk stopped or hit its cap.
  const oldestFirstComplete =
    decisionView &&
    // Nothing is known of the set while no read of THIS view has answered.
    overview !== null &&
    !coordDown &&
    !rowsAreOtherView &&
    !skew &&
    // A last page coord marks truncated with no cursor to continue left
    // matching rows unread.
    overview?.truncated !== true &&
    !list.pagingStopped &&
    !list.walkCapped &&
    list.walkInterrupted === null;
  const moreOnServer =
    !skew &&
    (list.nextCursor !== null ||
      (overview?.truncated === true && list.pagesLoaded === 1));
  const isDefaultFilters =
    view === "all" &&
    verdict === "open" &&
    !debouncedQ &&
    !includeArchived &&
    !wouldReap;
  const loadedNote = `in the ${list.rows.length} loaded`;

  // The skew arm is a function of the table's own row count: there the table
  // still narrows by the search text and the verdict itself, so only it knows
  // how many rows survive.
  const countNote = coordDown ? (
    <span data-testid="gates-shown-of-matching">
      Nothing loaded for these filters: coord is unavailable
    </span>
  ) : list.readFailed ? (
    <span data-testid="gates-shown-of-matching">
      Nothing loaded for these filters: the read failed
    </span>
  ) : rowsAreOtherView ? (
    <span data-testid="gates-shown-of-matching">Loading…</span>
  ) : decisionView && !skew ? (
    (shown: number) => (
      <span data-testid="gates-shown-of-matching">
        {shown} shown,{" "}
        {oldestFirstComplete ? "oldest first" : "oldest loaded first"}
      </span>
    )
  ) : matching !== undefined ? (
    (shown: number) => (
      <span data-testid="gates-shown-of-matching">
        {shownOfMatching(shown, list.rows.length, matching)}
      </span>
    )
  ) : (
    (shown: number) => (
      <span data-testid="gates-shown-of-matching">
        {shown} of {list.rows.length} gates loaded
      </span>
    )
  );

  let emptyState: ReactNode = null;
  let emptyText: string | null = null;
  if (
    overview &&
    !coordDown &&
    (list.rows.length === 0 || rowsAreOtherView) &&
    !verdictUnsupported
  ) {
    // A chip view read to its end, under the view now selected, is empty
    // because nothing waits on an operator: no filter of the operator's did
    // it (a chip view sends no search to the server, so a typed search
    // cannot empty it).
    const chipEmpty = oldestFirstComplete && !listIsForOtherFilters;
    const text = listIsForOtherFilters
      ? // The rows on hand answer other filters: claim nothing about these.
        "Loading gates for these filters…"
      : decisionView && !skew && !oldestFirstComplete
        ? // A chip view (no operator filters) whose walk did not finish.
          "No approvals loaded: the set did not finish loading"
        : chipEmpty
          ? view === "muted-approvals"
            ? "No muted approvals are waiting on an operator"
            : "No approvals are waiting on an operator"
          : skew
            ? "No gates returned"
            : isDefaultFilters &&
                // A failed count (`null`) with nothing more on the server is still
                // an empty answer: the page holds every row there is.
                (matching === 0 || (matching === null && !moreOnServer))
              ? "No open gates in this tenant"
              : "No gates match these filters";
    // The by-id lookup ignores the filters, so a hit sits outside them only
    // when the rows on hand are this view's whole answer: not while they
    // answer other filters, and not while a chip view's walk is unfinished.
    const answerKnown =
      !listIsForOtherFilters &&
      !(decisionView && !skew && !oldestFirstComplete);
    const hitCount =
      answerKnown && idHits?.kind === "found" ? idHits.rows.length : 0;
    const outsideNote =
      hitCount === 1
        ? "1 gate with this id exists outside these filters."
        : `${hitCount} gates with this id exist outside these filters.`;
    // What the status region says: the answer, and the hint beside it.
    emptyText = hitCount > 0 ? `${text}. ${outsideNote}` : text;
    emptyState = (
      <div
        className="rounded-md border border-border px-3 py-8 text-center text-sm text-muted-foreground italic"
        data-testid="gates-empty"
        data-content-id="gates-empty-state"
      >
        {listIsForOtherFilters ||
        (decisionView && text !== "No gates returned") ? (
          text
        ) : text === "No gates returned" ? (
          <>
            No <GlossaryTerm id="gate">gates</GlossaryTerm> returned
          </>
        ) : text === "No open gates in this tenant" ? (
          <>
            No open <GlossaryTerm id="gate">gates</GlossaryTerm> in this tenant
          </>
        ) : (
          <>
            No <GlossaryTerm id="gate">gates</GlossaryTerm> match these filters
          </>
        )}
        {hitCount > 0 && (
          <div
            className="mt-2 not-italic"
            data-testid="gates-id-outside-filters"
          >
            {outsideNote}{" "}
            <Button
              variant="link"
              size="sm"
              className="h-auto p-0"
              onClick={() => {
                setView("all");
                setVerdict(VERDICT_ALL);
                setWouldReap(false);
                setIncludeArchived(true);
              }}
              data-testid="gates-clear-filters"
            >
              Clear filters
            </Button>
          </div>
        )}
      </div>
    );
  }

  const idText = debouncedQ;
  const idHitsNote: string | null =
    idHits === null
      ? null
      : idHits.kind === "not-found"
        ? `No gate id starts with ${idText} in this tenant.`
        : idHits.kind === "unsupported"
          ? `This server cannot look up a gate by id yet, so ${idText} was searched as text only.`
          : idHits.kind === "coord-unavailable"
            ? `Coord is unavailable, so gate id ${idText} could not be looked up.`
            : idHits.kind === "timeout"
              ? `The lookup of gate id ${idText} timed out; Refresh to retry.`
              : idHits.kind === "failed"
                ? `The lookup of gate id ${idText} failed; Refresh to retry.`
                : null;

  // One live region, mounted whether or not a notice shows, so a screen
  // reader announces a notice when it appears (a region mounted together with
  // its text is often not announced).
  const notices = (
    <LiveRegion
      testId="gates-notices"
      className="flex flex-col gap-3 empty:mb-0"
    >
      {skew && (
        <div
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400"
          data-testid="gates-skew-notice"
        >
          {/* "Not confirmed", never "not applied": an older coord applies
              `verdict` without echoing it, so the page cannot tell the two
              apart and claims only what it observed. */}
          {unapplied.length > 0
            ? `The server did not confirm it applied: ${unapplied.join(", ")}. `
            : "The server did not say which filters it applied. "}
          These are the newest {list.rows.length} gates it returned and may
          include gates outside these filters; the filters below narrow this
          page only.
          {decisionView &&
            " The oldest gates may not be loaded, so the first row is the oldest loaded, not the oldest waiting."}
        </div>
      )}
      {verdictUnsupported && (
        <div
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400"
          data-testid="gates-verdict-unsupported"
        >
          This server cannot filter by {verdictUnsupported} yet.
        </div>
      )}
      {list.pagingStopped && (
        <div
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400"
          data-testid="gates-cursor-stopped"
        >
          The server did not return every matching gate; showing what is loaded.
          {decisionView &&
            " The oldest gates may not be loaded, so the first row is the oldest loaded, not the oldest waiting."}
        </div>
      )}
      {restarted && (
        <div
          className="rounded-md border border-border px-3 py-2 text-xs text-muted-foreground"
          data-testid="gates-cursor-restarted"
        >
          The list restarted from the newest gates: the server no longer accepts
          the old position.
        </div>
      )}
      {list.walkInterrupted !== null && (
        <div
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400"
          data-testid="gates-walk-interrupted"
        >
          Coord became unavailable while this set was loading (
          {list.walkInterrupted}); showing the {list.rows.length} loaded. The
          oldest gates may not be loaded, so the first row is the oldest loaded,
          not the oldest waiting. Refresh to retry.
        </div>
      )}
      {moreUnavailable !== null && (
        <div
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400"
          data-testid="gates-load-more-unavailable"
        >
          Coord is unavailable ({moreUnavailable}); the next page was not
          loaded. Load more again to retry.
        </div>
      )}
      {list.walkCapped && (
        <div
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400"
          data-testid="gates-walk-capped"
        >
          Showing the newest {list.rows.length} of {matching ?? "?"}; the oldest
          are not loaded.
        </div>
      )}
      {autoRefresh && pollPaused && (
        <div
          className="flex items-center gap-2 text-xs text-muted-foreground"
          data-testid="gates-poll-paused"
        >
          Auto-refresh paused while {list.pagesLoaded} pages are loaded ·
          <Button
            variant="link"
            size="sm"
            className="h-auto p-0 text-xs"
            onClick={refreshAll}
            data-testid="gates-refresh-from-newest"
          >
            Refresh from the newest
          </Button>
        </div>
      )}
      {/* Also with an empty table: the "exist outside these filters" line
          below then has a link to open each hit as the Linked gate. */}
      {idHits?.kind === "found" && (
        <div
          className="flex flex-wrap gap-2 text-xs"
          data-testid="gates-id-hits"
        >
          {idHits.rows.map((g) => (
            <Button
              key={g.gate_id}
              variant="outline"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() => setLinkedId(g.gate_id)}
              data-testid="gates-id-hit"
            >
              Gate {shortId(g.gate_id)}: {g.verdict}
            </Button>
          ))}
        </div>
      )}
      {/* The id lookup that could not be made is said, so a table with no
          row for the id never reads as "no such gate". */}
      {idHitsNote && (
        <div
          className="text-xs text-muted-foreground"
          data-testid="gates-id-lookup"
          data-kind={idHits?.kind}
        >
          {idHitsNote}
        </div>
      )}
      {/* The All view's search is coord's `q`: the id, the title's parts
          (plan, phase, claim kind, resource key), the work unit, an
          approval's question (`predicate.prompt`) and the continuation text.
          It does not match the `measures` line of any other predicate kind,
          which the table's own search used to: say so. */}
      {/* Not when coord did not confirm it applied `q`: the table then
          searches the loaded rows itself, measures included. */}
      {view === "all" && debouncedQ && !coordDown && qOnServer && (
        <div
          className="text-xs text-muted-foreground"
          data-testid="gates-search-scope"
        >
          This view searches gate id, plan, phase, resource key, claim kind,
          work unit, an approval&apos;s question and continuation text on the
          server, not the measures line of other gate kinds.
        </div>
      )}
    </LiveRegion>
  );

  const footer =
    !skew && list.nextCursor && !list.pagingStopped ? (
      <div className="flex justify-center">
        <Button
          variant="outline"
          size="sm"
          onClick={() => void loadMore()}
          disabled={loadingMore || refreshing || listIsForOtherFilters}
          data-testid="gates-load-more"
        >
          {loadingMore || refreshing || listIsForOtherFilters
            ? "Loading…"
            : "Load more"}
        </Button>
      </div>
    ) : null;

  // Point at "Load more" only when that control is on screen. Without it the
  // read either does not page (verdict All: no cursor, `enumerate_via` names
  // the pageable read) or the server stopped continuing it.
  // A chip view searches only the approvals it loaded. When its walk did not
  // load the whole set (capped, stopped, interrupted), an empty search is not
  // an answer about the server: say how much was searched, and that an id is
  // looked up on the server whatever its age.
  const decisionIncomplete =
    decisionView && !skew && !oldestFirstComplete && list.rows.length > 0;
  const emptyRowMessage =
    skew && list.rows.length > 0 ? (
      <>
        None of the {list.rows.length} gates the server returned match these
        filters. It did not confirm it applied them, so matching gates may exist
        beyond these rows.
      </>
    ) : decisionIncomplete ? (
      <span data-testid="gates-empty-incomplete-walk">
        None of the {list.rows.length} loaded approvals match.{" "}
        {list.walkCapped
          ? `Only the newest ${list.rows.length} of ${matching ?? "an unknown number of"} approvals are loaded`
          : list.walkInterrupted !== null
            ? "Coord became unavailable before every approval was loaded"
            : "The server did not continue the read, so not every approval is loaded"}
        , so an older approval may match on the server. A gate id typed in the
        search is looked up on the server whatever its age.
      </span>
    ) : moreOnServer && list.rows.length > 0 ? (
      <>
        None of the {list.rows.length} loaded gates match the Kind or
        Continuation filters; more gates match on the server —{" "}
        {footer
          ? "load more to look further."
          : list.pagingStopped
            ? "the server did not continue the read, so they are not loaded."
            : unpageableHint(overview?.enumerate_via)}
      </>
    ) : undefined;

  return (
    <div className="p-3 sm:p-6 space-y-4" data-testid="coord-gates-page">
      {/* ---- R9: page chrome is ONE line. The console shell
           (`coord/layout.tsx`) already supplies the title bar and nav crumb. ---- */}
      <div className="flex flex-wrap items-center gap-2 sm:gap-3">
        {/* R9 deletes the DUPLICATED VISIBLE title but NOT the content-registry
            anchor the deleted `GatesPanel` owned (`heading-gates`), kept at
            zero vertical cost with `sr-only`. */}
        <h2
          className="sr-only"
          data-content-role="heading"
          data-content-id="heading-gates"
        >
          Gates &amp; rollout
        </h2>
        <ChipRow
          view={view}
          chip={chip}
          mutedChip={mutedChip}
          openCount={overview && !coordDown ? overview.counts.open : null}
          onView={setView}
        />
        <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
          {/* What this view holds, and that no filter takes orphaned gates
              out (coord's read has none; `page.consolidation.test.tsx` pins
              the sentence beside the Archived toggle). */}
          {view === "all" && (
            <span
              className="basis-full text-xs text-muted-foreground sm:text-right"
              data-ui-bridge-id="coord.gates-orphans-note"
              data-testid="gates-orphans-note"
            >
              Mostly agents&apos; own waits, including gates on closed pull
              requests. What needs your answer is under Waiting for you.
            </span>
          )}
          {updatedAt !== null && !reconnecting && (
            <span
              className="text-xs text-muted-foreground tabular-nums"
              data-testid="gates-updated-ago"
              title={
                overview
                  ? `coord generated_at ${generatedAtLabel(overview.generated_at)}`
                  : undefined
              }
            >
              <UpdatedAgo at={updatedAt} />
            </span>
          )}
          {(view === "all" || includeArchived) && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setIncludeArchived((v) => !v)}
              data-testid="gates-archived-toggle"
              aria-pressed={includeArchived}
              disabled={decisionView}
              title={
                decisionView
                  ? NOT_IN_DECISION_VIEW
                  : includeArchived
                    ? "Showing archived gates — click to hide"
                    : "Show reaper-archived gates"
              }
            >
              <Archive className="h-3.5 w-3.5 mr-1" />
              {includeArchived
                ? decisionView
                  ? "Archived: on (not in this view)"
                  : "Archived: on"
                : "Archived"}
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setAutoRefresh((v) => !v)}
            data-testid="gates-autorefresh-toggle"
            aria-pressed={autoRefresh}
            title={
              autoRefresh
                ? "Auto-refresh on (~45s) — click to pause"
                : "Auto-refresh paused — click to resume"
            }
          >
            {autoRefresh ? (
              <Pause className="h-3.5 w-3.5 mr-1" />
            ) : (
              <Play className="h-3.5 w-3.5 mr-1" />
            )}
            <span className="sr-only sm:not-sr-only">
              {autoRefresh ? "Auto" : "Paused"}
            </span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setMaintenanceOpen((v) => !v)}
            data-testid="gates-maintenance"
            aria-expanded={maintenanceOpen}
            title="Register a decision gate, run the land-backfill sweep, show the would-reap audit"
          >
            <Wrench className="h-3.5 w-3.5 mr-1" />
            <span className="sr-only sm:not-sr-only">More</span>
          </Button>
          {(maintenanceOpen || wouldReap) && (
            <span
              className="flex flex-wrap items-center gap-2"
              data-testid="gates-maintenance-menu"
            >
              {maintenanceOpen && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setRegisterOpen(true)}
                  data-testid="gates-register-decision"
                  data-ui-bridge-id="coord.gates-register-decision"
                  title="Register a gate that waits for a person's decision on a work unit's phase"
                >
                  <Plus className="h-3.5 w-3.5 mr-1" />
                  Register decision gate
                </Button>
              )}
              {/* Kept visible while ON, so an active filter can always be
                  turned off from where it shows. */}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setWouldReap((v) => !v)}
                data-testid="gates-would-reap-toggle"
                aria-pressed={wouldReap}
                disabled={decisionView}
                title={
                  decisionView
                    ? NOT_IN_DECISION_VIEW
                    : wouldReap
                      ? "Showing the SHADOW would-reap set — click to show all"
                      : "Show only the Tier-4 SHADOW would-be-reaped gates"
                }
              >
                <Skull className="h-3.5 w-3.5 mr-1" />
                {wouldReap
                  ? decisionView
                    ? "Would-reap: on (not in this view)"
                    : "Would-reap: on"
                  : "Would-reap"}
              </Button>
              {maintenanceOpen && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setSweepOpen(true)}
                  data-testid="gates-run-sweep"
                  title="Run the land-backfill gate-doctor sweep (dry-run first)"
                >
                  Run land-backfill sweep
                </Button>
              )}
            </span>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={refreshAll}
            disabled={loading || refreshing}
            data-testid="gates-refresh"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 mr-1 ${refreshing ? "animate-spin" : ""}`}
            />
            <span className="sr-only sm:not-sr-only">Refresh</span>
          </Button>
        </div>
      </div>

      {/* ---- The Linked gate: a `?gate=<id>` link, read from the server by
           id whatever the filters, under the view buttons. ---- */}
      {/* The Linked gate's status, said from a region that exists before the
           panel mounts (a region mounted with its text is often not read). */}
      {/* The empty-state answer (e.g. that nothing waits on an operator),
          said from a region that exists before the first read ends. */}
      <LiveRegion testId="gates-empty-status" className="sr-only">
        {emptyText}
      </LiveRegion>
      <LiveRegion testId="gates-linked-status" className="sr-only">
        {linkedId && linked ? linkedStatusText(linked, linkedId) : null}
      </LiveRegion>
      {linkedId && linked && (
        <LinkedGate
          id={linkedId}
          reading={linked}
          onClose={() => setLinkedId(null)}
          onActed={onActed}
          rowActionsDisabledReason={rowActionsDisabledReason}
          clearanceRules={clearanceRules}
        />
      )}

      {/* ---- Error ---- */}
      {error && (
        <div
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          data-testid="gates-error"
        >
          Failed to load dev overview: <BackendErrorMessage error={error} />
        </div>
      )}

      {/* One live region for both coord banners, mounted whether or not
           either shows, so their appearance is announced. */}
      <LiveRegion
        testId="gates-coord-banners"
        className="flex flex-col gap-4 empty:mb-0"
      >
        {/* ---- Reconnecting hint (stale-while-revalidate over live data) ---- */}
        {overview?.coord_reconnecting && (
          <div
            className={
              // Amber promises the state clears itself (console guide R3):
              // only while the poll will re-read the kept page. Otherwise
              // calm, and the ask is in the words.
              pollRereadsKept
                ? "flex items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-1.5 text-xs text-amber-700 dark:text-amber-400"
                : "flex items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground"
            }
            data-testid="gates-coord-reconnecting"
            data-recovers={pollRereadsKept ? "auto" : "manual"}
          >
            {/* Only the list poll re-reads a kept page: the spinner, the
                "reconnecting" lead and the promise appear only while it
                runs; otherwise the notice names the control that re-reads
                it (Refresh from the newest renders only while Auto is on). */}
            <RefreshCw
              className={`h-3.5 w-3.5 shrink-0${pollRereadsKept ? " animate-spin" : ""}`}
            />
            <span>
              {pollRereadsKept
                ? "Reconnecting to coord"
                : "Coord was unreachable"}{" "}
              — showing data{" "}
              {/* Only a kept read's own stamp dates the notice; an absent or
                  unreadable one is an unknown age, never the newest read's
                  time. */}
              <KeptAge iso={overview?.last_good_generated_at} />.{" "}
              {pollRereadsKept
                ? "This recovers automatically."
                : !autoRefresh
                  ? "Refresh to re-read it."
                  : "Refresh from the newest to re-read it."}
            </span>
          </div>
        )}

        {/* ---- coord-unavailable banner (cold-start outage: empty envelope).
           It owns the state: no skew notice, no "No gates match". ---- */}
        {coordDown && overview && (
          <div
            className={
              // Amber only while the poll will retry by itself (console
              // guide R3); otherwise calm, with the ask in the words.
              pollRereadsKept
                ? "rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-400"
                : "rounded-md border border-border bg-muted/30 px-3 py-2 text-sm text-muted-foreground"
            }
            data-testid="gates-coord-unavailable"
            data-recovers={pollRereadsKept ? "auto" : "manual"}
          >
            coord is currently unavailable ({overview.coord_error}) — showing no
            gates or rollout state.{" "}
            {pollRereadsKept
              ? "Retrying automatically."
              : "Retry with Refresh."}
          </div>
        )}
      </LiveRegion>

      {loading && !overview ? (
        <div className="space-y-4" data-testid="gates-loading">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : overview || verdictUnsupported || list.readFailed ? (
        <>
          {/* Drawn while coord is down too: the search box and the verdict
              select are how the operator gets back to filters the backend
              holds a last-known-good copy of (it keeps one per filter set). */}
          <GatesTable
            gates={coordDown || rowsAreOtherView ? [] : tableRows}
            onActed={(id) => void onActed(id)}
            rowActionsDisabledReason={rowActionsDisabledReason}
            clearanceRules={clearanceRules}
            search={searchText}
            onSearchChange={setSearchText}
            verdict={decisionView ? "open" : verdict}
            onVerdictChange={(v) => setVerdict(v as VerdictChoice)}
            serverFiltered={!skew}
            serverSearched={qOnServer}
            clientSearch={decisionView}
            oldestFirstComplete={oldestFirstComplete}
            view={view}
            countNote={countNote}
            notices={notices}
            emptyMessage={emptyRowMessage}
            hideTableWhenEmpty={
              coordDown || rowsAreOtherView || list.rows.length === 0
            }
            footer={coordDown ? null : footer}
            loadedLabel={loadedNote}
          />
          {emptyState}

          {/* Fleet counts, the reaper audit and the roll-out state answer
              questions about all gates, not about the operator's approvals. */}
          {view === "all" && (
            <>
              {overview && <SummaryCards overview={overview} />}
              <ShadowReapGroups gates={list.rows} loadedNote={loadedNote} />
              {overview && <RolloutPanel rollouts={overview.rollouts} />}
            </>
          )}
        </>
      ) : (
        !error && (
          <div
            className="text-center text-sm text-muted-foreground italic py-8"
            data-testid="gates-empty-overview"
          >
            No overview data available.
          </div>
        )
      )}

      <RegisterDecisionGateDialog
        open={registerOpen}
        onOpenChange={setRegisterOpen}
        onRegistered={refreshAll}
      />
      <RunSweepDialog
        open={sweepOpen}
        onOpenChange={setSweepOpen}
        onCleared={refreshAll}
      />
    </div>
  );
}

/** The two views, each with its server count, and the muted approvals. */
function ChipRow({
  view,
  chip,
  mutedChip,
  openCount,
  onView,
}: {
  view: GatesView;
  chip: ChipCount;
  mutedChip: ChipCount;
  /** Every open gate; `null` while no read has said. */
  openCount: number | null;
  onView: (v: GatesView) => void;
}) {
  const now = useClock(LABEL_TICK_MS);
  const active = view === "needs-operator";
  return (
    <div
      // On a phone its parts wrap with the toolbar's, which saves a line.
      className="contents sm:flex sm:flex-wrap sm:items-center sm:gap-2"
      data-testid="gates-chip-row"
    >
      <Button
        variant={active ? "default" : "outline"}
        size="sm"
        aria-pressed={active}
        onClick={() => onView("needs-operator")}
        data-testid="gates-chip-needs-operator"
        title="Open operator-approval gates waiting on a person — the same set as Home's “Needs you”"
      >
        Waiting for you
        <span className="tabular-nums font-mono" data-testid="gates-chip-count">
          {chip.count === null ? <span aria-hidden="true">–</span> : chip.count}
          {chip.count !== null && chip.stale && (
            <span
              data-testid="gates-chip-count-stale"
              title={`kept from ${isoAgoLabel(chip.keptFrom, now) || "an unknown time"}, coord reconnecting`}
            >
              *
            </span>
          )}
        </span>
        {/* The dash is a glyph; its meaning is said in words. */}
        {chip.count === null && (
          <span className="sr-only" data-testid="gates-chip-count-unknown">
            , count unknown
          </span>
        )}
      </Button>
      <Button
        variant={view === "all" ? "default" : "outline"}
        size="sm"
        aria-pressed={view === "all"}
        onClick={() => onView("all")}
        data-testid="gates-chip-all"
      >
        All gates
        {openCount !== null && (
          <span className="tabular-nums font-mono">
            {openCount.toLocaleString("en-US")}
            <span className="sr-only sm:not-sr-only"> open</span>
          </span>
        )}
      </Button>
      {/* Hidden only for a COUNTED zero: a count the read could not make is
          UNKNOWN, and the view stays one click away with the count said so. */}
      {mutedChip.count !== 0 && (
        <Button
          variant="link"
          size="sm"
          className="h-auto p-0 text-xs"
          aria-pressed={view === "muted-approvals"}
          onClick={() =>
            onView(
              view === "muted-approvals" ? "needs-operator" : "muted-approvals"
            )
          }
          data-testid="gates-muted-approvals-link"
          title={
            mutedChip.count === null
              ? "The muted count could not be read"
              : mutedChip.stale
                ? `kept from ${isoAgoLabel(mutedChip.keptFrom, now) || "an unknown time"}, coord reconnecting`
                : undefined
          }
        >
          {mutedChip.count === null
            ? "Muted approvals (count unknown)"
            : `${mutedChip.count}${mutedChip.stale ? "*" : ""} muted ${
                mutedChip.count === 1 ? "approval" : "approvals"
              }`}
        </Button>
      )}
    </div>
  );
}

/** The gate a `?gate=<id>` link names, pinned above the list. */
function LinkedGate({
  id,
  reading,
  onClose,
  onActed,
  rowActionsDisabledReason,
  clearanceRules,
}: {
  id: string;
  reading: LinkedReading;
  onClose: () => void;
  onActed: (gateId: string) => void;
  rowActionsDisabledReason: (gateId: string) => string | undefined;
  clearanceRules: ReturnType<typeof useClearanceRuleSet>;
}) {
  const head = (text: ReactNode, testid: string) => (
    <div className="flex items-center gap-2 text-sm" data-testid={testid}>
      {/* Exposed, so the section says why it is there to a screen reader
          browsing it; the page's gates-linked-status region announces the
          change (browse mode reads the sentence twice, the lesser cost). */}
      <span>{text}</span>
      <Button
        variant="ghost"
        size="sm"
        className="ml-auto h-6 px-2"
        onClick={onClose}
        data-testid="gates-linked-close"
        title="Close the linked gate"
      >
        <X className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
  let body: ReactNode;
  const text = linkedHeadText(reading, id);
  switch (reading.kind) {
    case "loading":
      body = head(text, "gates-linked-loading");
      break;
    case "not-found":
      body = head(text, "gates-linked-not-found");
      break;
    case "coord-unavailable":
    case "unsupported":
    case "timeout":
    case "failed":
      body = head(text, "gates-linked-unknown");
      break;
    case "malformed":
      body = head(text, "gates-linked-malformed");
      break;
    case "found": {
      const rows = reading.rows.filter((g) => idStartsWith(g.gate_id, id));
      body = (
        <div className="space-y-2">
          {head(text, "gates-linked-head")}
          {reading.stale && (
            <div
              className="text-xs text-amber-700 dark:text-amber-400"
              data-testid="gates-linked-stale"
            >
              This may be out of date: the last read of this gate was not fresh.
              Decisions wait for a fresh read.
            </div>
          )}
          <GatesTable
            gates={rows}
            mode="pinned"
            onActed={onActed}
            clearanceRules={clearanceRules}
            actionsDisabledReason={reading.stale ? AWAITING_REASON : undefined}
            rowActionsDisabledReason={rowActionsDisabledReason}
          />
        </div>
      );
      break;
    }
  }
  return (
    <section
      className="rounded-md border border-primary/40 bg-primary/5 px-3 py-2"
      data-testid="gates-linked"
      aria-label="Linked gate"
    >
      {body}
    </section>
  );
}
