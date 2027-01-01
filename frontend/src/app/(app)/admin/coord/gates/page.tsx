"use client";

/**
 * /admin/coord/gates — superuser "gates & rollout" dashboard.
 *
 * Lives inside the coord operator console (`CoordLayout`), which already
 * enforces the superuser gate and renders the console header + CoordNav.
 * This page therefore does NOT re-implement auth or a top header.
 *
 * Data: `adminDevService.getOverview()` → web backend
 * `GET /api/v1/admin-dev/overview` → coord `GET /coord/dev-overview`. The
 * frontend never talks to coord directly.
 *
 * ## Where things live
 *
 * This file calls the reads, runs the poll and lays the parts out. Each part
 * says its own rules:
 *
 * - `_hooks/useGatesFilters` — the controls and the URL;
 * - `_hooks/useGatesList` (and `decisionWalk.ts`) — the list, page by page;
 * - `_hooks/useLinkedGate`, `_hooks/useGateChipCounts` — the by-id reads and
 *   the chip counts;
 * - `_hooks/useActedGates`, `_hooks/useConfirmedRows` — what happens to a gate
 *   after the operator acts on it;
 * - `_components/GatesReadClaims` — what the page may claim about a read;
 * - `_components/CoordBanners` — coord reconnecting, and coord down;
 * - `gatesList.ts` — the filters, the echo rules and the cursor.
 *
 * ## Reach: every gate, not the newest 200
 *
 * The search text, the verdict and the Needs-operator chip are SERVER filters,
 * and the list pages newest first by coord's keyset cursor. This page used to
 * search and filter the newest 200 gates only, which hid an operator decision
 * left waiting: of 5,001 open gates (coord finding 280105bb, 2026-12-07) all
 * but those 200 could not be seen, searched or acted on (plan
 * `2026-12-02-coord-gates-page-cannot-reach-gates-older-than-its-newest-200`).
 *
 * ## Auto-refresh
 *
 * Default ON, ~45s interval, with a pause/resume toggle. A poll replaces page 1
 * while one page is loaded and is PAUSED while more are (re-walking the loaded
 * depth every 45s would cost one request per page); the chip counts and the
 * Linked gate are re-read on every tick either way. While coord is reconnecting
 * and the list poll is not paused, it runs every ~5s until a fresh answer
 * returns.
 *
 * ## The one gates surface
 *
 * `components/operations/GatesPanel`, the second gate UI, is DELETED. Both
 * mutated through the same `/api/v1/operations/gates/{id}/…` routes, and this
 * page held a strict SUPERSET of its actions. The one control it alone had is
 * named in `_components/GatesToolbar`.
 */

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { SummaryCards } from "./_components/SummaryCards";
import { GatesTable } from "./_components/GatesTable";
import { BackendErrorMessage } from "@/components/console";
import { ROWS_TICK_MS, useClock } from "../_shared/agoClock";
import { useClearanceRuleSet } from "../_shared/useClearanceRuleSet";
import { useActedGates } from "./_hooks/useActedGates";
import { useConfirmedRows } from "./_hooks/useConfirmedRows";
import { useGateChipCounts } from "./_hooks/useGateChipCounts";
import { useGatesFilters } from "./_hooks/useGatesFilters";
import { useGatesList } from "./_hooks/useGatesList";
import { useLinkedGate } from "./_hooks/useLinkedGate";
import {
  GatesEmptyState,
  GatesNotices,
  countNote,
  emptyAnswer,
  emptyAnswerText,
  emptyRowMessage,
  readClaims,
} from "./_components/GatesReadClaims";
import { LiveRegion } from "./_components/LiveRegion";
import { CoordBanners } from "./_components/CoordBanners";
import { GatesToolbar } from "./_components/GatesToolbar";
import { LinkedGate, linkedStatusText } from "./_components/LinkedGate";
import { NeedsOperatorChips } from "./_components/NeedsOperatorChips";
import { RolloutPanel } from "./_components/RolloutPanel";
import { ShadowReapGroups } from "./_components/ShadowReap";
import { RECONNECT_REFRESH_MS, type VerdictChoice } from "./gatesList";

// Auto-refresh cadence. Slightly above the backend's ~30s cache TTL so a
// poll usually lands a fresh server-side eval rather than a cache hit.
const AUTO_REFRESH_MS = 45_000;
export default function CoordGatesPage() {
  // `useSearchParams` needs a Suspense boundary in Next 15.
  return (
    <Suspense fallback={null}>
      <CoordGatesPageInner />
    </Suspense>
  );
}

function CoordGatesPageInner() {
  const {
    view,
    setView,
    decisionView,
    linkedId,
    setLinkedId,
    searchText,
    setSearchText,
    debouncedQ,
    verdict,
    setVerdict,
    includeArchived,
    setIncludeArchived,
    wouldReap,
    setWouldReap,
    filters,
    fKey,
    showEverything,
  } = useGatesFilters();
  const [autoRefresh, setAutoRefresh] = useState(true);

  // Keeps the rows' relative times moving while no list read lands: Auto off,
  // or the list poll paused with more than one page loaded.
  useClock(ROWS_TICK_MS);

  // The workspace's gate_clearance rules, read once so a cleared gate's
  // provenance line can name the BAND of the rule that admitted it (coord
  // returns only the rule id). `null` = the read did not land, and the line
  // then makes no band claim at all rather than guessing one.
  const clearanceRules = useClearanceRuleSet();

  // ---- The reads ------------------------------------------------------------
  // Each hook takes what it needs from the ones before it, and none calls a
  // later one. Their order is also the order of the first requests.
  const { overlay, confirm } = useConfirmedRows();
  const {
    linked,
    idHits,
    refresh: refreshLinked,
    poll: pollLinked,
    patch: patchLinked,
  } = useLinkedGate({ linkedId, debouncedQ, overlay });
  const {
    list,
    loading,
    refreshing,
    loadingMore,
    error,
    verdictUnsupported,
    restarted,
    moreUnavailable,
    updatedAt,
    loadMore,
    refresh: refreshList,
    poll: pollList,
    patch: patchList,
    newestSeq,
    freshRefreshSeq,
  } = useGatesList({ filters, fKey, decisionView, overlay });
  const { chip, mutedChip, load: loadChips } = useGateChipCounts();
  const refreshReads = useCallback(() => {
    refreshList();
    void loadChips(true);
    refreshLinked();
  }, [refreshList, loadChips, refreshLinked]);
  const {
    act,
    disabledReason: rowActionsDisabledReason,
    retryGivenUp,
  } = useActedGates({
    confirm,
    newestSeq,
    freshRefreshSeq,
    patchList,
    patchLinked,
    refreshReads,
  });
  const onActed = useCallback(
    async (gateId: string) => {
      void loadChips(true);
      await act(gateId);
    },
    [act, loadChips]
  );
  const refreshAll = useCallback(() => {
    retryGivenUp();
    refreshReads();
  }, [refreshReads, retryGivenUp]);

  // ---- Auto-refresh --------------------------------------------------------
  const overview = list.overview;
  const reconnecting = overview?.coord_reconnecting === true;
  const pollPaused = !decisionView && list.pagesLoaded > 1;
  const pollRef = useRef<() => void>(() => {});
  pollRef.current = () => {
    // The Linked gate is re-read on every tick, whether or not the list poll
    // is paused: it is one by-id read, and the operator acts on what it shows
    // (a gate decided elsewhere must not keep offering Approve). A re-read
    // that confirms nothing keeps it on screen with its decisions withheld.
    pollLinked();
    // The chip counts too: two one-row reads that answer "is anything waiting
    // on me", which must not freeze while the list poll is paused (more than
    // one page loaded) or a list read is in flight.
    void loadChips(false);
    if (pollPaused) return;
    pollList();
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
  const claims = readClaims({
    list,
    view,
    verdict,
    searchText,
    debouncedQ,
    includeArchived,
    wouldReap,
    filters,
  });
  const { coordDown } = claims;
  const empty = emptyAnswer(claims, list, view, verdictUnsupported, idHits);
  const loadedNote = `in the ${list.rows.length} loaded`;
  const loadMoreWaits =
    loadingMore || refreshing || claims.listIsForOtherFilters;

  return (
    <div className="p-3 sm:p-6 space-y-4" data-testid="coord-gates-page">
      <GatesToolbar
        overview={overview}
        updatedAt={updatedAt}
        decisionView={decisionView}
        includeArchived={includeArchived}
        onToggleArchived={() => setIncludeArchived((v) => !v)}
        autoRefresh={autoRefresh}
        onToggleAutoRefresh={() => setAutoRefresh((v) => !v)}
        wouldReap={wouldReap}
        onToggleWouldReap={() => setWouldReap((v) => !v)}
        refreshing={refreshing}
        refreshDisabled={loading || refreshing}
        onRefresh={refreshAll}
      />

      {/* ---- The Linked gate: a `?gate=<id>` link, read from the server by
           id whatever the filters, directly under the title. ---- */}
      {/* The Linked gate's status, said from a region that exists before the
           panel mounts (a region mounted with its text is often not read). */}
      {/* The empty-state answer (e.g. that nothing waits on an operator),
          said from a region that exists before the first read ends. */}
      <LiveRegion testId="gates-empty-status" className="sr-only">
        {empty && emptyAnswerText(empty)}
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

      <CoordBanners
        overview={overview}
        autoRefresh={autoRefresh}
        pollRereadsKept={autoRefresh && !pollPaused}
      />

      {/* ---- The Needs-operator chip: coord's `needs_me` set ---- */}
      <NeedsOperatorChips
        view={view}
        chip={chip}
        mutedChip={mutedChip}
        onView={setView}
      />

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
            gates={coordDown ? [] : claims.tableRows}
            onActed={(id) => void onActed(id)}
            rowActionsDisabledReason={rowActionsDisabledReason}
            clearanceRules={clearanceRules}
            search={searchText}
            onSearchChange={setSearchText}
            verdict={decisionView ? "open" : verdict}
            onVerdictChange={(v) => setVerdict(v as VerdictChoice)}
            serverFiltered={!claims.skew}
            serverSearched={claims.qOnServer}
            clientSearch={decisionView}
            oldestFirstComplete={claims.oldestFirstComplete}
            view={view}
            countNote={countNote(claims, list)}
            notices={
              <GatesNotices
                claims={claims}
                list={list}
                view={view}
                debouncedQ={debouncedQ}
                verdictUnsupported={verdictUnsupported}
                restarted={restarted}
                moreUnavailable={moreUnavailable}
                pollPaused={autoRefresh && pollPaused}
                idHits={idHits}
                onRefresh={refreshAll}
                onOpenGate={setLinkedId}
              />
            }
            emptyMessage={emptyRowMessage(claims, list)}
            hideTableWhenEmpty={coordDown || list.rows.length === 0}
            footer={
              claims.canLoadMore && !coordDown ? (
                <div className="flex justify-center">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void loadMore()}
                    disabled={loadMoreWaits}
                    data-testid="gates-load-more"
                  >
                    {loadMoreWaits ? "Loading…" : "Load more"}
                  </Button>
                </div>
              ) : null
            }
            loadedLabel={loadedNote}
          />
          {empty && (
            <GatesEmptyState answer={empty} onShowEverything={showEverything} />
          )}

          {overview && <SummaryCards overview={overview} />}

          <ShadowReapGroups gates={list.rows} loadedNote={loadedNote} />

          {overview && <RolloutPanel rollouts={overview.rollouts} />}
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
    </div>
  );
}
