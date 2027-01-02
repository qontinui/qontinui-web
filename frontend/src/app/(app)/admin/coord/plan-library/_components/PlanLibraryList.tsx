"use client";

import { useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { RecordRow, RowTime } from "@/components/console";
import { cn } from "@/lib/utils";
import { usePlanLibrary } from "../_hooks/usePlanLibrary";
import { ArtifactDetailPanel } from "./ArtifactDetailPanel";
import { StatusCurrencyBadge } from "./StatusCurrencyBadge";
import { KINDS_BY_USE, rewrittenAt, statusWords } from "./artifactRow";
import { DEFAULT_FILTERS } from "../_hooks/usePlanLibrary";
import {
  KIND_LABELS,
  kindLabel,
  type WorkArtifactKind,
  type WorkArtifactSummary,
} from "../types";

/** The `kind` Select uses a sentinel because Radix reserves the empty value. */
const ANY_KIND = "__any__";

/** Rows shown of a page before "Show N more". */
const ROWS_SHOWN = 10;

function ArtifactRow({
  item,
  showKind,
  expanded,
  onToggle,
  children,
}: {
  item: WorkArtifactSummary;
  /** Off while the list holds one kind: every row would say the same. */
  showKind: boolean;
  expanded: boolean;
  onToggle: () => void;
  children?: ReactNode;
}) {
  const rewritten = rewrittenAt(item);
  return (
    <RecordRow
      data-testid={`artifact-row-${item.id}`}
      rowKey={item.id}
      expanded={expanded}
      onToggle={onToggle}
      label={
        <span
          title={`${item.slug}${item.title ? ` — ${item.title}` : ""}`}
          className="font-medium"
        >
          {item.title || item.slug}
        </span>
      }
      status={
        <span className="flex min-w-0 shrink-0 items-center gap-2 text-xs text-muted-foreground">
          {showKind && (
            <Badge variant="outline" className="text-[11px]">
              {kindLabel(item.kind)}
            </Badge>
          )}
          {item.status && <span>{statusWords(item.status)}</span>}
          {/* A plan's status is copied from a file, so it can be out of date.
              Every other kind's is what its writer said once. */}
          {item.kind === "plan" && (
            <StatusCurrencyBadge currency={item.status_currency} />
          )}
        </span>
      }
      time={
        rewritten ? (
          <RowTime at={rewritten} verb="Updated" prefix="updated " />
        ) : (
          // The date the list is ordered by.
          <RowTime
            at={item.created_at}
            verb="Added"
            prefix="added "
            absent={{
              label: "no date",
              title: "When it was added was not served.",
            }}
          />
        )
      }
    >
      {children}
    </RecordRow>
  );
}

/**
 * The ALL-KINDS corpus list (`/admin/coord/plan-library/artifacts`), with the
 * kind / status / repo facets and full-text search.
 *
 * `/admin/coord/plans` reads `kind = 'plan'` only (plan
 * `2026-09-19-plan-library-cannot-answer-what-to-work-on-next` Phase 1), so
 * this list is where every OTHER captured kind — prompts, findings reports,
 * handoffs and the rest — stays browsable.
 *
 * `kind` is a dropdown because a Postgres CHECK backs the vocabulary. `status`
 * and `repo` are free-text: status mirrors whatever an operator typed into a
 * plan's front-matter and is deliberately opaque end-to-end (an unknown value
 * returns an empty page, never a 422). The values present on the loaded page
 * are offered as chips, clearly labelled as coming from this page — a
 * dropdown built from them would cap the operator at what page 1 happens to
 * hold, without saying so. Both, and the chips, sit behind "More filters".
 *
 * ## Two anchors for one detail panel
 *
 * The rows are `<RecordRow>`s and the document opens in place as
 * `ArtifactDetailPanel` (R5). **The trap: `openArtifact(id)` is NOT limited to
 * rows on this page.** Every `edge-peer-*` click inside the panel follows a
 * provenance edge to an artifact that may be anywhere in the corpus. The naive
 * expand-in-place — hand `detailId` to `<RecordList expandedKey>` and let it
 * find the row — makes that click silently do NOTHING whenever the peer is
 * not in `items`.
 *
 * So the panel has TWO anchors and one implementation. When the open artifact
 * is a row on this page it expands beneath that row. When it is not, the same
 * panel renders PINNED above the list, saying which artifact it is and why it
 * is not in the list below — one presentation, never a modal, with two
 * positions.
 */
export function PlanLibraryList({
  between,
}: {
  /** Shown under the search while nothing is searched or filtered. */
  between?: ReactNode;
}) {
  const {
    filters,
    updateFilter,
    resetFilters,
    seen,
    items,
    window,
    answered,
    pager,
    loading,
    error,
    reload,
    fetchDetail,
    correctKind,
  } = usePlanLibrary();

  const [moreFilters, setMoreFilters] = useState(false);
  /** The page that was unfolded. Another page or filter starts folded. */
  const [unfolded, setUnfolded] = useState<string | null>(null);

  /** The open artifact, or `null`. One at a time (R5). */
  const params = useSearchParams();
  /** `?open=<id>` opens one document, whatever its kind or page. */
  const linked = params?.get("open") ?? null;
  const [detailId, setDetailId] = useState<string | null>(linked);
  const [followed, setFollowed] = useState(linked);
  /** Opened by the address: it stays on top, also when the list has its row. */
  const [byLink, setByLink] = useState(linked !== null);
  if (followed !== linked) {
    setFollowed(linked);
    setDetailId(linked);
    setByLink(linked !== null);
  }

  const show = (id: string | null) => {
    setDetailId(id);
    setByLink(false);
  };
  const openArtifact = (id: string) => show(id);
  const closeArtifact = () => show(null);

  /**
   * Is the open artifact one of the rows we are showing? When it is not — a
   * provenance peer from elsewhere in the corpus — there is no
   * row to expand beneath, so the panel is pinned above the list instead. See
   * the module doc.
   */
  const openIsOnPage =
    !byLink && detailId !== null && items.some((i) => i.id === detailId);
  const detailPanel = (extra?: string) => (
    <ArtifactDetailPanel
      // A link that arrives while another document is open starts anew.
      key={linked ?? ""}
      artifactId={detailId}
      fetchDetail={fetchDetail}
      correctKind={correctKind}
      onOpenArtifact={openArtifact}
      onClose={closeArtifact}
      className={extra}
      textFirst
      recordFirst={byLink && params?.get("view") === "record"}
      inRow={extra === undefined}
    />
  );

  const narrowed = filters.status !== "" || filters.repo !== "";
  // An open row is never folded away from under its reader.
  const openAt = items.findIndex((i) => i.id === detailId);
  const pageKey = JSON.stringify([answered, window?.start]);
  /** The rows answer what the controls say now, not the question before. */
  const current =
    answered !== null &&
    (Object.keys(filters) as (keyof typeof filters)[]).every(
      (key) => answered[key] === filters[key]
    );
  const rows =
    unfolded === pageKey
      ? items
      : items.slice(0, Math.max(ROWS_SHOWN, openAt + 1));
  const folded = items.length - rows.length;

  const hasFilters =
    filters.kind !== DEFAULT_FILTERS.kind ||
    filters.status !== "" ||
    filters.repo !== "" ||
    filters.q !== "";

  return (
    <section className="space-y-3" data-testid="plan-library-list">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            className="pl-8"
            placeholder="Search title and text"
            aria-label="Search documents"
            value={filters.q}
            onChange={(e) => updateFilter("q", e.target.value)}
            data-testid="plan-library-q"
          />
        </div>

        <Select
          value={filters.kind === "" ? ANY_KIND : filters.kind}
          onValueChange={(v) =>
            updateFilter("kind", v === ANY_KIND ? "" : (v as WorkArtifactKind))
          }
        >
          <SelectTrigger
            className="w-[200px]"
            aria-label="Kind of document"
            data-testid="plan-library-kind"
          >
            <SelectValue placeholder="All kinds" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY_KIND}>All kinds</SelectItem>
            {KINDS_BY_USE.map((k) => (
              <SelectItem key={k} value={k}>
                {KIND_LABELS[k]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={moreFilters}
          onClick={() => setMoreFilters((open) => !open)}
          data-testid="plan-library-more-filters"
        >
          <SlidersHorizontal className="size-3.5" aria-hidden />
          More filters{narrowed && !moreFilters ? " (on)" : ""}
        </Button>

        {hasFilters && (
          <Button
            variant="ghost"
            size="sm"
            onClick={resetFilters}
            data-testid="plan-library-clear"
          >
            <X className="size-3.5" />
            Clear
          </Button>
        )}

        <Button
          variant="outline"
          size="sm"
          onClick={reload}
          disabled={loading}
          aria-label="Refresh the list"
          data-testid="plan-library-refresh"
        >
          <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
        </Button>

        {moreFilters && (
          <div
            className="basis-full space-y-2 rounded-md border border-border p-3"
            data-testid="plan-library-more-filters-panel"
          >
            <div className="flex flex-wrap gap-2">
              <Input
                className="w-full sm:w-[220px]"
                placeholder="Status, exactly as written"
                aria-label="Status"
                value={filters.status}
                onChange={(e) => updateFilter("status", e.target.value)}
                data-testid="plan-library-status"
              />
              <Input
                className="w-full sm:w-[320px]"
                placeholder="Repository or folder"
                aria-label="Repository or folder"
                value={filters.repo}
                onChange={(e) => updateFilter("repo", e.target.value)}
                data-testid="plan-library-repo"
              />
            </div>
            {/* Suggestions from the LOADED page — not the whole corpus. */}
            {(seen.statuses.length > 0 || seen.repos.length > 0) && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                <span>On this page:</span>
                {seen.statuses.map((s) => (
                  <button
                    key={`status-${s}`}
                    type="button"
                    className="rounded bg-muted px-1.5 py-0.5 hover:bg-muted/70"
                    onClick={() => updateFilter("status", s)}
                    data-testid={`facet-status-${s}`}
                  >
                    {s}
                  </button>
                ))}
                {seen.repos.map((r) => (
                  <button
                    key={`repo-${r}`}
                    type="button"
                    className="rounded bg-muted px-1.5 py-0.5 hover:bg-muted/70"
                    onClick={() => updateFilter("repo", r)}
                    data-testid={`facet-repo-${r}`}
                  >
                    {r}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* The pinned anchor: an artifact opened from somewhere other than this
          page's rows (a provenance peer). Same panel, same testid, no modal —
          it just has no row to sit under. Without this branch, following a
          provenance edge off this page would silently do nothing. */}
      {detailId !== null && !openIsOnPage && (
        <div data-testid="plan-library-pinned-detail" className="space-y-1">
          <p className="text-[11px] text-muted-foreground">
            {byLink
              ? "Opened from a link."
              : "Opened from elsewhere — this artifact is not on the page below."}
          </p>
          {detailPanel("rounded-md border-t")}
        </div>
      )}

      {!hasFilters && between}

      <h3 className="text-sm font-semibold">
        All documents{" "}
        <span className="font-normal text-muted-foreground">
          newest added first
          {current &&
            window?.populationTotal != null &&
            ` · ${window.populationTotal.toLocaleString()} ${
              filters.kind === "" ? "of every kind" : "of this kind"
            }${filters.q.trim() !== "" || narrowed ? " match" : ""}`}
        </span>
      </h3>

      {filters.q.trim() !== "" && filters.kind !== "" && (
        <p
          className="flex flex-wrap items-center gap-x-1 text-sm text-muted-foreground"
          data-testid="plan-library-one-kind"
        >
          Searching one kind only: {kindLabel(filters.kind).toLowerCase()}.
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto p-0"
            onClick={() => updateFilter("kind", "")}
          >
            Search every kind
          </Button>
        </p>
      )}

      {error && (
        <div
          className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2"
          data-testid="plan-library-error"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <p className="text-xs text-amber-800 dark:text-amber-200">
            Couldn&apos;t load the library: {error}.{" "}
            {items.length > 0
              ? "Showing the last rows loaded — they may be out of date."
              : "Nothing could be loaded; this is unknown, not empty."}
          </p>
        </div>
      )}

      {loading && items.length === 0 ? (
        <Skeleton className="h-40 w-full" />
      ) : /*
           No rows AND no error is a real empty. No rows WITH an error is
           UNKNOWN — the banner above already says so, and printing "the
           library is empty" underneath it would contradict that sentence in
           the same viewport.
         */
      items.length === 0 && !error ? (
        <p
          className="rounded-lg border border-dashed border-border py-10 text-center text-sm text-muted-foreground"
          data-testid="plan-library-empty"
        >
          {hasFilters
            ? "No documents match these filters."
            : "No reports here yet. Other kinds may hold documents: choose “All kinds”."}
        </p>
      ) : (
        <div className="space-y-1.5">
          {rows.map((item) => (
            <ArtifactRow
              showKind={item.kind !== filters.kind}
              key={item.id}
              item={item}
              expanded={openIsOnPage && detailId === item.id}
              onToggle={() =>
                show(openIsOnPage && detailId === item.id ? null : item.id)
              }
            >
              {openIsOnPage && detailId === item.id && detailPanel()}
            </ArtifactRow>
          ))}
          {folded > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setUnfolded(pageKey)}
              data-testid="plan-library-show-more"
            >
              Show {folded} more
            </Button>
          )}
        </div>
      )}

      {window && folded === 0 && (window.hasMore || pager.canPrev) && (
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span data-testid="plan-library-range">
            {window.shown === 0
              ? "no rows on this page"
              : `${window.start + 1}–${window.start + window.shown}`}{" "}
            of{" "}
            {window.populationTotal !== null
              ? window.populationTotal
              : "an unstated total"}
          </span>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={!pager.canPrev || loading}
              onClick={pager.prev}
              data-testid="plan-library-prev"
            >
              <ChevronLeft className="size-3.5" aria-hidden />
              Newer
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!window.hasMore || loading}
              onClick={() => {
                if (window.nextCursor !== null) {
                  pager.next(window.nextCursor, window.shown);
                }
              }}
              data-testid="plan-library-next"
            >
              Older
              <ChevronRight className="size-3.5" aria-hidden />
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
