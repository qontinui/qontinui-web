"use client";

/**
 * /admin/coord/prs — which pull requests will not land by themselves, and
 * why; find one; hold it or release it. The other tab: what landed, and is it
 * live. Which rows are shown, and the sentence on top, are `prsView.ts`.
 *
 * Lives inside the coord operator console (`CoordLayout`), which already enforces the superuser
 * gate and renders the console header + CoordNav. This page therefore does NOT
 * re-implement auth or a top header — it renders a sub-header + summary line +
 * PRs table within the layout's `<main>`.
 *
 * Data: `adminDevService.getPrs()` → web backend `GET /api/v1/admin-dev/prs`
 * → coord `GET /pr-merge/prs`. The frontend never talks to coord directly.
 * coord owns `merge_status` + `blocking_summary` (pure passthrough).
 *
 * Auto-refresh: opt-in, default ON, ~45s interval, with a "updated Xs ago"
 * stamp that ticks every second and a pause/resume toggle. Polling cleans up
 * its interval on unmount and never overlaps an in-flight request (an in-flight
 * ref gates re-entry). Manual Refresh passes `refresh:true` (`?refresh=1`).
 *
 * Tabs: "Open" (default — open + draft PRs, unchanged) vs "Recently merged
 * (24h)" (calls `getPrs({ includeMerged: 24 })`, whose response also holds the
 * open rows). Switching tabs re-fetches; the auto-refresh / "updated Xs ago" machinery is shared across both.
 *
 * Coord-down resilience: the web proxy converts a coord outage into a 200
 * `{prs: [], coord_error}` envelope. Instead of blanking to "No PRs", the page
 * RETAINS the last-good rows for the SAME tab and shows a subtle "showing last
 * data" reconnecting hint over them (the hard banner is reserved for cold-start
 * outages with nothing to retain), polling faster (~5s) until coord recovers.
 * Both coord banners are gated on `!loading`: the skeleton owns the body during
 * any load/tab-switch window, so neither may describe data that isn't on screen.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Pause, Play, RefreshCw } from "lucide-react";
import {
  adminDevService,
  type PrListResponse,
} from "@/services/admin-dev-service";
import { PrsTable } from "./_components/PrsTable";
import { DeployStatusStrip } from "./_components/DeployStatusStrip";
import { HealthStrip, type HealthStripLevel } from "@/components/console";
import { ROWS_TICK_MS, UpdatedAgo, useClock } from "../_shared/agoClock";
import {
  countPrGroups,
  isMergeStateRecalibrating,
  MERGED_LOOKBACK_HOURS,
  mergedHeadline,
  mergedPrs,
  prsHeadline,
  prsLevel,
  type PrListRow,
} from "./prsView";

// Auto-refresh cadence — matches the gates dashboard.
const AUTO_REFRESH_MS = 45_000;
// Faster cadence while coord is unavailable (degraded `coord_error` envelope):
// poll every ~5s so the page recovers promptly the moment coord is back, then
// drop back to AUTO_REFRESH_MS on a healthy response. Matches the gates page.
const RECONNECT_REFRESH_MS = 5_000;

// When any row is "Recalibrating" (GitHub's UNKNOWN merge state), poll on this
// much tighter cadence with a FORCED refresh (`?refresh=1`) so coord re-reads
// GitHub and the state settles ASAP — but bounded, so a genuinely stuck
// mergeability calc can't turn into an infinite hammer on the GitHub API.
const RECALIBRATE_POLL_MS = 8_000;
const RECALIBRATE_MAX_TRIES = 6;

type PrTab = "open" | "merged";

export default function CoordPrsPage() {
  const [tab, setTab] = useState<PrTab>("open");
  // The last applied response WITH the tab it was read for: one tab's rows must
  // never stand for the other's, also when that other read throws.
  const [loaded, setLoaded] = useState<{
    tab: PrTab;
    resp: PrListResponse;
  } | null>(null);
  const data = loaded?.tab === tab ? loaded.resp : null;
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Coord-side degradation from the latest envelope (`coord_error`). Non-null
  // while coord is unavailable; drives the banner split + fast reconnect poll.
  // Tracked separately from `data` because a RETAINED `data` is a healthy
  // envelope with no coord_error on it.
  const [coordError, setCoordError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);

  // Wall-clock of the last successful load; `UpdatedAgo` ticks its label.
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  // The rows read their own relative times as they render, so the page redraws
  // them on this slow tick. A 1 s clock here would redraw them every second.
  useClock(ROWS_TICK_MS);

  // Guards against overlapping fetches (a slow request + a fired interval).
  // It holds the read that counts: a tab switch starts its own at once, and the
  // answer of the read it replaced is dropped.
  const inFlight = useRef<{ tab: PrTab } | null>(null);

  // Synchronous mirror of the last APPLIED response (+ the tab it was fetched
  // for). `load` is memoized on `[tab]`, so reading the `data` state there
  // would hit a stale closure; the `inFlight` guard means fetches never
  // overlap, so this ref always reads fresh. The tab is recorded so a degraded
  // fetch for a DIFFERENT tab never retains the other tab's rows.
  const dataRef = useRef<{ tab: PrTab; resp: PrListResponse } | null>(null);

  // Bounded-retry counter for the fast "recalibration" poll. Reset to 0 the
  // moment no row is recalibrating (a fresh UNKNOWN episode gets its own budget).
  const recalibrateTries = useRef(0);

  const load = useCallback(
    async (isRefresh: boolean) => {
      if (inFlight.current?.tab === tab) return;
      const read = { tab };
      inFlight.current = read;
      if (isRefresh) setRefreshing(true);
      try {
        const resp = await adminDevService.getPrs({
          ...(isRefresh ? { refresh: true } : {}),
          ...(tab === "merged" ? { includeMerged: MERGED_LOOKBACK_HOURS } : {}),
        });
        if (inFlight.current !== read) return;
        setCoordError(resp.coord_error ?? null);
        // Retain the last-good rows when coord degrades to an empty
        // `coord_error` envelope, so a transient outage never blanks the page
        // to "No PRs". Only retain for the SAME tab and only when we actually
        // have rows to keep; otherwise apply the response as-is.
        const prev = dataRef.current;
        const retain =
          !!resp.coord_error &&
          prev !== null &&
          prev.tab === tab &&
          prev.resp.prs.length > 0;
        if (!retain) {
          dataRef.current = { tab, resp };
          setLoaded({ tab, resp });
          // Only a healthy response counts as "updated" — a degraded envelope
          // carries no fresh data, so the staleness stamp keeps aging.
          if (!resp.coord_error) setUpdatedAt(Date.now());
        }
        setError(null);
      } catch (e) {
        if (inFlight.current !== read) return;
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (inFlight.current === read) {
          setLoading(false);
          setRefreshing(false);
          inFlight.current = null;
        }
      }
    },
    [tab]
  );

  // Initial load + reload whenever the active tab changes. `loading` drives
  // the body skeleton so the other tab's content doesn't flash before the
  // refetch lands. `data`/`dataRef` are deliberately NOT cleared here —
  // retention across a same-tab coord outage depends on them surviving.
  useEffect(() => {
    setLoading(true);
    load(false);
  }, [load]);

  // Auto-refresh interval (cleaned up on unmount / toggle off). While coord is
  // unavailable (`coordError`), poll faster so the page recovers promptly the
  // moment coord is back; a healthy response clears the flag and the effect
  // re-runs at the normal cadence.
  useEffect(() => {
    if (!autoRefresh) return;
    const intervalMs =
      coordError !== null ? RECONNECT_REFRESH_MS : AUTO_REFRESH_MS;
    const id = setInterval(() => {
      load(false);
    }, intervalMs);
    return () => clearInterval(id);
  }, [autoRefresh, coordError, load]);

  // ---- The coord-outage banner split ----
  // Both banners share one gate: coord is degraded AND we are not mid-load.
  // The `!loading` half matters because this page's body skeleton is driven by
  // `loading` ALONE (retention needs `data` to survive a tab switch, so it
  // can't be `loading && !data` like the gates page). That makes a banner and
  // the skeleton renderable at the same time, and a banner describing data the
  // skeleton isn't showing is a lie. A same-tab auto-refresh never sets
  // `loading`, so steady-state outage retention is unaffected.
  // Which banner shows is then decided solely by whether rows are retained, so
  // exactly one can ever render — never both, never one over the skeleton.
  const coordOutageVisible = coordError !== null && !loading;

  // The merged tab's response also holds every open row; `mergedPrs` keeps the
  // landed ones.
  const rows = useMemo<PrListRow[]>(
    () => (data ? (tab === "merged" ? mergedPrs(data.prs) : data.prs) : []),
    [data, tab]
  );
  const hasRetainedRows = rows.length > 0;

  // How many open rows are in the transient "Recalibrating" (UNKNOWN) state.
  const recalibratingCount =
    tab === "open" ? rows.filter(isMergeStateRecalibrating).length : 0;

  // ---- R1: the health strip ----
  // Derived from the rows ALREADY on the page, never from a second fetch, and
  // through the same reading the row badges use, so the two cannot disagree.
  const health = useMemo((): {
    level: HealthStripLevel;
    headline: string;
  } | null => {
    if (!data) return null;
    return tab === "merged"
      ? mergedHeadline(rows)
      : { level: prsLevel(countPrGroups(rows)), headline: prsHeadline(rows) };
  }, [data, rows, tab]);

  // Fast forced-refresh poll while anything is recalibrating. The normal 45s
  // auto-refresh reads coord's cache (`load(false)`), which stays UNKNOWN when
  // coord itself is stale — only a forced `load(true)` (`?refresh=1`) makes
  // coord re-read GitHub and settle the state. Runs regardless of the
  // auto-refresh pause (it targets a transient, self-terminating condition) and
  // is capped at RECALIBRATE_MAX_TRIES so a genuinely stuck calc can't hammer
  // GitHub. `updatedAt` in the deps re-arms the timer after each load lands.
  useEffect(() => {
    if (recalibratingCount === 0) {
      recalibrateTries.current = 0;
      return;
    }
    if (recalibrateTries.current >= RECALIBRATE_MAX_TRIES) return;
    const id = setTimeout(() => {
      recalibrateTries.current += 1;
      load(true);
    }, RECALIBRATE_POLL_MS);
    return () => clearTimeout(id);
  }, [recalibratingCount, updatedAt, load]);

  return (
    <div className="p-3 sm:p-6 space-y-4" data-testid="coord-prs-page">
      {/* ---- R1: health strip first. Gated on `!loading` for the same reason
           the coord banners are: the skeleton owns the body during a load, and
           a verdict describing rows that aren't on screen is a lie. ---- */}
      {!loading && health && rows.length > 0 && (
        <HealthStrip
          level={health.level}
          headline={health.headline}
          data-testid="prs-health"
        />
      )}

      {/* ---- Error ---- */}
      {error && (
        <div
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          data-testid="prs-error"
        >
          Failed to load PRs: {error}
        </div>
      )}

      {/* ---- Reconnecting hint (coord down, last-good rows retained) ----
          A transient coord outage while we hold last-good rows for this tab:
          show a subtle hint OVER the still-rendered table and auto-recover —
          never the hard banner below. See the banner-split derivation above
          for why both are gated on not-loading. */}
      {coordOutageVisible && hasRetainedRows && (
        <div
          className="flex items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-1.5 text-xs text-amber-700 dark:text-amber-400"
          data-testid="prs-coord-reconnecting"
          role="status"
        >
          <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin" />
          <span>
            coord is currently unavailable ({coordError}) — showing last data
            {updatedAt !== null && (
              <>
                {" ("}
                <UpdatedAgo at={updatedAt} />)
              </>
            )}
            . Retries automatically.
          </span>
        </div>
      )}

      {/* ---- coord-unavailable banner (cold-start outage: no rows to retain) ----
          The other side of the split. Without the shared not-loading gate this
          would paint "showing no PRs. Retry with Refresh." over the skeleton —
          asserting an outage the in-flight fetch may already have disproved,
          and pointing at a Refresh button that is `disabled` while loading. */}
      {coordOutageVisible && !hasRetainedRows && (
        <div
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-400"
          data-testid="prs-coord-unavailable"
          role="status"
        >
          coord is currently unavailable ({coordError}) — no PRs were read.
          Retry with Refresh.
        </div>
      )}

      {/* ---- Open vs Recently-merged tabs ---- */}
      <Tabs value={tab} onValueChange={(v) => setTab(v as PrTab)}>
        {/* R9's "or absent" arm: the page carries NO dedicated chrome row at
            all. The staleness stamp, the auto-refresh toggle and Refresh ride the tab row they used to sit above — a row
            that has to exist anyway, and had 1400px of empty space to its
            right at 1080p. */}
        <div className="flex flex-wrap items-center gap-3">
          <TabsList data-testid="coord-prs-tabs">
            <TabsTrigger value="open" data-testid="coord-prs-tab-open">
              Open
            </TabsTrigger>
            <TabsTrigger value="merged" data-testid="coord-prs-tab-merged">
              Recently merged (24h)
            </TabsTrigger>
          </TabsList>
          {/* `flex-wrap`: the label and the buttons wrap inside a narrow column rather than overflow it. The label
              is the page's only statement of how old the list is, so it
              wraps rather than hides. */}
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2 sm:gap-3">
            {updatedAt !== null && data && (
              <span
                className="text-xs text-muted-foreground tabular-nums"
                data-testid="prs-updated-ago"
              >
                <UpdatedAgo at={updatedAt} />
              </span>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setAutoRefresh((v) => !v)}
              data-testid="prs-autorefresh-toggle"
              aria-pressed={autoRefresh}
              title={
                autoRefresh
                  ? "Auto-refresh on (~45s) — click to pause"
                  : "Auto-refresh paused — click to resume"
              }
            >
              {autoRefresh ? (
                <Pause className="h-3.5 w-3.5" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              {autoRefresh ? "Auto" : "Paused"}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => load(true)}
              disabled={loading || refreshing}
              data-testid="prs-refresh"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 mr-1 ${refreshing ? "animate-spin" : ""}`}
              />
              Refresh
            </Button>
          </div>
        </div>

        {/* Both tabs share one data source (the active-tab fetch). Render the
            same body under whichever tab is active; the empty-state copy and
            the table's Deploy column adapt to `merged`. */}
        {/* `loading` (not `loading && !data`) drives the skeleton: a tab
            switch keeps the previous tab's `data` for outage retention, so the
            skeleton is what prevents its rows flashing under the new tab's
            header. Auto-refresh never sets `loading`, so it can't blank the
            table. */}
        <TabsContent value={tab} className="mt-3 space-y-3">
          {/* "Is it live?" is asked of landed changes, not of open ones. */}
          {tab === "merged" && <DeployStatusStrip />}
          {loading ? (
            <div className="space-y-4" data-testid="prs-loading">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-64 w-full" />
            </div>
          ) : data ? (
            rows.length === 0 ? (
              // An outage with nothing kept has its banner above; "none" would
              // claim a read that did not happen.
              coordError !== null ? null : (
                <div
                  className="rounded-md border border-border px-3 py-8 text-center text-sm text-muted-foreground italic"
                  data-testid="prs-empty"
                >
                  {tab === "merged"
                    ? "No PRs merged in the last 24h."
                    : "No open PRs."}
                </div>
              )
            ) : (
              <PrsTable
                prs={rows}
                merged={tab === "merged"}
                readAt={updatedAt}
                // FORCED reload (`?refresh=1`): the cached `load(false)` path
                // can keep serving the row as it was before a hold or release.
                onActed={() => load(true)}
              />
            )
          ) : (
            !error && (
              <div
                className="text-center text-sm text-muted-foreground italic py-8"
                data-testid="prs-empty-overview"
              >
                No PR data available.
              </div>
            )
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
