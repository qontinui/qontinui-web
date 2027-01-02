"use client";

/**
 * The follow-ups list: how much plans left undone and whether it moves, then
 * the follow-ups themselves, each found, read, started or closed from here.
 */

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  FilterTabs,
  HealthStrip,
  RefreshButton,
  relativeTime,
  type RecordListRenderContext,
} from "@/components/console";
import {
  describeBoundedWindow,
  useCursorPager,
} from "@/components/admin/coord/cursorPager";
import { SpawnModal } from "@/components/admin/coord/SpawnModal";
import { FollowupGroups } from "./FollowupGroups";
import { FollowupRow } from "./FollowupRow";
import {
  BIG_SHOWN,
  FIXING_LIMIT,
  FOLLOWUP_SIZES,
  FOLLOWUP_SIZE_LABELS,
  FOLLOWUP_VIEWS,
  FOLLOWUP_VIEW_LABELS,
  PAGE_SIZE,
  byTimeInFix,
  deriveFollowupHealth,
  formatCount,
  isOldestFirst,
  parseSize,
  parseView,
  totalOf,
  type FollowupSize,
  type FollowupView,
  type OpenFollowup,
} from "./followupStatus";
import { followupInstructions, followupTitle } from "./followupText";
import {
  reopenFollowup,
  useFollowupOverview,
  useFollowupPage,
  useRepoNames,
  useSizeCounts,
} from "./useFollowups";

/** Radix keeps the empty string for "nothing chosen". */
const ANY = "any";

export interface FollowupFilters {
  view: FollowupView;
  size: FollowupSize | null;
  repo: string | null;
}

/** The address holds the tab and the filters, so a reload, a link and the
 *  menu's own entry all mean what they say. */
function writeUrl({ view, size, repo }: FollowupFilters) {
  const url = new URL(window.location.href);
  const set = (key: string, value: string | null) =>
    value === null
      ? url.searchParams.delete(key)
      : url.searchParams.set(key, value);
  set("tab", view === "open" ? null : view);
  set("size", size);
  set("repo", repo);
  // `null`, not the current state: Next then reads the new address itself.
  window.history.replaceState(null, "", url);
}

const EMPTY_TEXT: Record<FollowupView, string> = {
  open: "No follow-up is waiting. Every one was picked up or closed.",
  fixing: "No follow-up is in a pull request.",
  resolved: "No follow-up has been closed.",
};

/** What the last press on a row changed, with its way back. */
interface LastChange {
  followup: OpenFollowup;
  title: string;
  to: "dismissed" | "open";
  reason: string;
}

export function FollowupListView({ view, size, repo }: FollowupFilters) {
  const pager = useCursorPager();
  const { reset } = pager;
  /** The follow-up whose form is open, and those a session was requested for.
   *  Held here, not in the row: a refresh may drop the row meanwhile. */
  const [starting, setStarting] = useState<OpenFollowup | null>(null);
  const [started, setStarted] = useState<ReadonlySet<string>>(new Set());
  const [change, setChange] = useState<LastChange | null>(null);
  const [undoing, setUndoing] = useState(false);

  // A new tab or filter starts at its first page.
  const question = `${view}:${size}:${repo}`;
  const [asked, setAsked] = useState(question);
  if (asked !== question) {
    setAsked(question);
    reset();
  }

  const {
    overview,
    loaded,
    failed,
    readAt,
    refresh: refreshOverview,
  } = useFollowupOverview();
  const page = useFollowupPage({
    view,
    size,
    repo,
    cursor: pager.cursor,
    limit: view === "fixing" ? FIXING_LIMIT : PAGE_SIZE,
  });
  const firstScreen = view === "open" && size === null && repo === null;
  const big = useFollowupPage({
    enabled: firstScreen,
    view: "open",
    size: "plan_sized",
    limit: BIG_SHOWN,
  });
  const { counts, refresh: refreshCounts } = useSizeCounts(view, repo);
  const repoNames = useRepoNames();

  const refresh = () =>
    Promise.all([
      refreshOverview(),
      page.refresh(),
      big.refresh(),
      refreshCounts(),
    ]);

  /** A save may answer after the tab or page changed; it must then read what
   *  is on screen now, not what was there when it was pressed. */
  const latestRefresh = useRef(refresh);
  useEffect(() => {
    latestRefresh.current = refresh;
  });

  const go = (next: Partial<FollowupFilters>) =>
    writeUrl({ view, size, repo, ...next });

  const onChanged = (
    followup: OpenFollowup,
    to: "dismissed" | "open",
    reason: string
  ) => {
    setChange({ followup, title: followupTitle(followup.note), to, reason });
    void latestRefresh.current();
  };
  const undo = async (undone: LastChange) => {
    setUndoing(true);
    try {
      await reopenFollowup(
        undone.followup,
        { state: "dismissed", resolution_note: undone.reason },
        "Closed by mistake: undone on the follow-ups page."
      );
      // Another one may have been closed meanwhile: keep its way back.
      setChange((now) => (now === undone ? null : now));
      toast.success("Undone. It is under “Not picked up” again.");
      void latestRefresh.current();
    } catch (e) {
      toast.error(
        `It was not undone: ${e instanceof Error ? e.message : String(e)}`
      );
    } finally {
      setUndoing(false);
    }
  };

  const health = deriveFollowupHealth(overview, { loaded, failed });
  const tabs = FOLLOWUP_VIEWS.map((id) => {
    const total = totalOf(overview[id]);
    return {
      id,
      label: FOLLOWUP_VIEW_LABELS[id],
      count: total === null ? null : formatCount(total),
    };
  });

  const { data } = page;
  const window = data ? describeBoundedWindow(data, pager.start) : null;
  const served = data?.items ?? [];
  // Sorted only when the page is the whole list: otherwise the longest may be
  // on another page.
  const whole = pager.start === 0 && window?.truncated === false;
  const items =
    view === "fixing" && whole ? [...served].sort(byTimeInFix) : served;
  const order =
    view === "fixing" && whole
      ? "Longest in a pull request first"
      : data === null || isOldestFirst(data)
        ? view === "resolved"
          ? // The rows show the day each was closed, which is another order.
            "In the order they were recorded"
          : "Oldest first"
        : null;
  const filtered = size !== null || repo !== null;

  const repos = [
    ...new Set([
      ...repoNames,
      ...served.flatMap((f) => (f.anchors ?? []).map((a) => a.repo)),
      ...(repo === null ? [] : [repo]),
    ]),
  ].sort();

  const bigTotal = totalOf(big.data);
  const unsized = counts.unclassified ?? null;

  const renderRow = (
    f: OpenFollowup,
    ctx: RecordListRenderContext,
    showSize: boolean
  ) => (
    <FollowupRow
      showSize={showSize}
      followup={f}
      expanded={ctx.expanded}
      onToggle={ctx.onToggle}
      started={started.has(f.edge_id)}
      onStart={setStarting}
      onChanged={onChanged}
    />
  );

  return (
    <div
      className="space-y-4 p-3 sm:p-6"
      data-testid="coord-plan-followups-page"
    >
      <HealthStrip
        level={health.level}
        headline={health.headline}
        detail={
          readAt === null
            ? health.detail
            : `${health.detail ?? ""} Read ${relativeTime(new Date(readAt).toISOString())}.`
        }
        data-testid="coord-plan-followups-health"
      />

      <div className="flex items-center gap-2">
        <FilterTabs
          tabs={tabs}
          active={view}
          onChange={(next) => go({ view: next })}
          testIdPrefix="coord-followups-view"
          className="hidden flex-wrap items-center gap-1.5 sm:flex"
        />
        <div className="min-w-0 grow sm:hidden">
          <Select
            value={view}
            onValueChange={(v) => go({ view: parseView(v) })}
          >
            <SelectTrigger
              className="w-full"
              aria-label="Which follow-ups"
              data-testid="coord-followups-view-select"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {tabs.map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  {t.label} ({t.count ?? "–"})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <RefreshButton
          onRefresh={refresh}
          label="Refresh follow-ups"
          title="Reads the follow-ups and the counts again. The list also refreshes every minute."
          data-testid="coord-followups-refresh"
        />
      </div>

      <div className="grid grid-cols-2 gap-2 sm:flex">
        <Select
          value={size ?? ANY}
          onValueChange={(v) => go({ size: parseSize(v) })}
        >
          <SelectTrigger
            className="w-full sm:w-60"
            aria-label="Size of the work"
            data-testid="coord-followups-size"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>Any size</SelectItem>
            {FOLLOWUP_SIZES.map((id) => {
              const n = counts[id];
              return (
                <SelectItem key={id} value={id}>
                  {FOLLOWUP_SIZE_LABELS[id]}
                  {typeof n === "number" && ` (${formatCount(n)})`}
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
        <Select
          value={repo ?? ANY}
          onValueChange={(v) => go({ repo: v === ANY ? null : v })}
        >
          <SelectTrigger
            className="w-full sm:w-60"
            aria-label="Repository"
            data-testid="coord-followups-repo"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>Any repository</SelectItem>
            {repos.map((name) => (
              <SelectItem key={name} value={name}>
                {name.split("/").pop()}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {change && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 text-sm"
          data-testid="coord-followups-change"
        >
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {change.to === "dismissed"
              ? "Closed without a fix: "
              : "Back under “Not picked up”: "}
            {change.title}
          </span>
          {change.to === "dismissed" && (
            <Button
              size="sm"
              variant="outline"
              disabled={undoing}
              onClick={() => void undo(change)}
              data-testid="coord-followups-undo"
            >
              Undo
            </Button>
          )}
        </div>
      )}

      {firstScreen && bigTotal !== null && bigTotal > 0 && (
        <section className="space-y-2" data-testid="coord-followups-big">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-sm font-semibold">
              Needs its own plan{" "}
              {unsized !== null && unsized > 0 && (
                <span className="text-xs font-normal text-muted-foreground">
                  {formatCount(unsized)} others have no size yet
                </span>
              )}
            </h2>
            {bigTotal > BIG_SHOWN && (
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-auto p-0"
                onClick={() => go({ size: "plan_sized" })}
                aria-label={`See all ${formatCount(bigTotal)} that need their own plan`}
                data-testid="coord-followups-big-all"
              >
                See all {formatCount(bigTotal)}
              </Button>
            )}
          </div>
          <FollowupGroups
            items={big.data?.items ?? []}
            waiting
            renderRow={(f, ctx) => renderRow(f, ctx, false)}
          />
        </section>
      )}

      {firstScreen && big.failed && (
        <p
          role="status"
          className="text-sm text-destructive"
          data-testid="coord-followups-big-failed"
        >
          {big.data === null
            ? "Those that need their own plan could not be read."
            : "Those that need their own plan may be out of date."}
        </p>
      )}

      <section className="space-y-2" data-testid="coord-followups-list">
        {order !== null && (
          <h2 className="text-sm font-semibold">
            {view === "fixing"
              ? order
              : `${firstScreen ? "All follow-ups by" : "By"} the plan that left them, ${order.toLowerCase()}`}
          </h2>
        )}
        {page.failed && (
          <p
            role="status"
            className="text-sm text-destructive"
            data-testid="coord-followups-failed"
          >
            {data === null
              ? "The follow-ups could not be read. Press refresh."
              : "The last refresh failed. This list may be out of date."}
          </p>
        )}
        <FollowupGroups
          // A new tab, filter or page is a new list: nothing stays open.
          key={`${question}:${pager.pageIndex}`}
          items={items}
          waiting={view === "open"}
          keepOrder={view === "fixing"}
          loaded={data !== null || page.failed}
          skeletonRows={8}
          empty={
            data === null ? null : (
              <p
                className="text-sm text-muted-foreground"
                data-testid="coord-followups-empty"
              >
                {page.failed
                  ? "None at the last good read."
                  : pager.canPrev
                    ? "Nothing is left on this page. Go back a page."
                    : filtered
                      ? "No follow-up here matches these filters."
                      : EMPTY_TEXT[view]}
              </p>
            )
          }
          renderRow={(f, ctx) => renderRow(f, ctx, size === null)}
        />
        {/* Kept while a page loads or fails, so there is always a way back. */}
        {(pager.canPrev || window?.hasMore) && (
          <div className="flex items-center justify-between gap-2">
            <p
              className="text-xs text-muted-foreground"
              data-testid="coord-followups-window"
            >
              {window !== null && window.shown > 0 && (
                <>
                  {formatCount(window.start + 1)}–
                  {formatCount(window.start + window.shown)}
                  {window.populationTotal !== null &&
                    ` of ${formatCount(window.populationTotal)}`}
                </>
              )}
            </p>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!pager.canPrev}
                onClick={pager.prev}
                data-testid="coord-followups-page-prev"
              >
                <ChevronLeft className="size-3.5" aria-hidden />
                {view === "resolved" ? "Previous" : "Older"}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!window?.hasMore}
                onClick={() => {
                  if (window && window.nextCursor !== null) {
                    pager.next(window.nextCursor, window.shown);
                  }
                }}
                data-testid="coord-followups-page-next"
              >
                {view === "resolved" ? "Next" : "Newer"}
                <ChevronRight className="size-3.5" aria-hidden />
              </Button>
            </div>
          </div>
        )}
      </section>

      {starting !== null && (
        // No plan: the session is for the follow-up, not for the plan that
        // left it behind.
        <SpawnModal
          open
          instructions={followupInstructions(starting)}
          onClose={() => setStarting(null)}
          onSuccess={() =>
            setStarted((was) => new Set(was).add(starting.edge_id))
          }
        />
      )}
    </div>
  );
}
