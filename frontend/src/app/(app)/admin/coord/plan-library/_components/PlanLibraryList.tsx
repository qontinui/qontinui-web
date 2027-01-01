"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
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
  FileText,
  Lock,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { RecordRow, RowTime } from "@/components/console";
import { cn } from "@/lib/utils";
import {
  useArtifactSlugLink,
  type ArtifactSlugLink,
} from "../_hooks/useArtifactSlugLink";
import { usePlanLibrary } from "../_hooks/usePlanLibrary";
import { ArtifactDetailPanel } from "./ArtifactDetailPanel";
import { StatusCurrencyBadge } from "./StatusCurrencyBadge";
import {
  KIND_LABELS,
  WORK_ARTIFACT_KINDS,
  kindLabel,
  type WorkArtifactKind,
  type WorkArtifactSummary,
} from "../types";

/** The `kind` Select uses a sentinel because Radix reserves the empty value. */
const ANY_KIND = "__any__";

function ArtifactRow({
  item,
  expanded,
  onToggle,
  children,
}: {
  item: WorkArtifactSummary;
  expanded: boolean;
  onToggle: () => void;
  children?: ReactNode;
}) {
  return (
    <RecordRow
      data-testid={`artifact-row-${item.id}`}
      rowKey={item.id}
      expanded={expanded}
      onToggle={onToggle}
      identity={kindLabel(item.kind)}
      label={
        <span
          title={`${item.slug}${item.title ? ` — ${item.title}` : ""}`}
          className="inline-flex items-center gap-1.5"
        >
          <FileText
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <span className="font-medium">{item.title || item.slug}</span>
          {item.kind_locked && (
            <Lock
              className="size-3 shrink-0 text-muted-foreground"
              aria-label="kind locked"
            />
          )}
          {item.status && (
            <Badge variant="outline" className="shrink-0 text-[11px]">
              {item.status}
            </Badge>
          )}
          <StatusCurrencyBadge currency={item.status_currency} />
        </span>
      }
      // The card's second muted line — `slug · repo · vN · captured_by · date`
      // — does not survive R2's one-line contract intact. The two fields that
      // identify the row for a human ride here; `slug`, `captured_by` and the
      // exact version are in the expanded panel's header, one click away.
      reason={`${item.source_repo ?? "no source repo"} · v${item.current_version}`}
      reasonTestId="artifact-row-reason"
      time={<RowTime at={item.updated_at} verb="Updated" />}
    >
      {children}
    </RecordRow>
  );
}

/**
 * What the `?slug=` link came to, whenever it is not simply "opened". The
 * absent slug and the failed read are two sentences: the first is an answer,
 * the second is the lack of one.
 */
function SlugLinkNotice({
  link,
  detailId,
  onOpen,
  onRetry,
}: {
  link: ArtifactSlugLink;
  detailId: string | null;
  onOpen: (id: string) => void;
  onRetry: () => void;
}) {
  switch (link.state) {
    case "none":
    case "opened":
      return null;
    case "loading":
      return (
        <p
          className="text-xs text-muted-foreground"
          role="status"
          data-testid="slug-link-loading"
        >
          Opening <code className="break-all">{link.slug}</code>…
        </p>
      );
    case "not_found":
      return (
        <p
          className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs"
          role="status"
          data-testid="slug-link-not-found"
        >
          No artifact with this slug:{" "}
          <code className="break-all">{link.slug}</code>. The library answered,
          and none you can read carries it.
        </p>
      );
    case "failed":
      return (
        <div
          className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2"
          role="alert"
          data-testid="slug-link-failed"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <p className="min-w-0 flex-1 break-words text-xs text-amber-800 dark:text-amber-200">
            Couldn&apos;t look up <code className="break-all">{link.slug}</code>
            : {link.message}. It is unknown whether this artifact exists.
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={onRetry}
            data-testid="slug-link-retry"
          >
            Try again
          </Button>
        </div>
      );
    case "ambiguous":
      return (
        <div
          className="space-y-2 rounded-md border border-border bg-muted/40 px-3 py-2"
          data-testid="slug-link-ambiguous"
        >
          <p className="text-xs" role="status">
            {link.truncated
              ? `More than ${link.matches.length}`
              : link.matches.length}{" "}
            artifacts have the slug{" "}
            <code className="break-all">{link.slug}</code>. Choose one to open
            {link.truncated ? "; the newest are listed" : ""}:
          </p>
          <ul className="space-y-1">
            {link.matches.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  className={cn(
                    "flex w-full flex-wrap items-center gap-x-2 rounded px-2 py-1 text-left text-xs hover:bg-muted",
                    detailId === m.id && "bg-muted font-medium"
                  )}
                  aria-pressed={detailId === m.id}
                  onClick={() => onOpen(m.id)}
                  data-testid={`slug-link-choice-${m.id}`}
                >
                  <span>{kindLabel(m.kind)}</span>
                  <span className="break-all text-muted-foreground">
                    {m.source_repo ?? "no source repo"}
                  </span>
                  <span className="break-words">{m.title || m.slug}</span>
                  <RowTime at={m.updated_at} verb="Updated" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      );
  }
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
 * hold, without saying so.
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
 *
 * ## `?slug=` opens one artifact
 *
 * A link may name an artifact by slug (the weekly operator return digest
 * does). It opens at the pinned anchor, wherever in the corpus the artifact
 * is; `useArtifactSlugLink` owns the lookup. The list and
 * its filters are untouched by the link. Reads `useSearchParams`, so the page
 * must render this inside a `<Suspense>` boundary.
 */
export function PlanLibraryList() {
  const {
    filters,
    updateFilter,
    resetFilters,
    seen,
    items,
    window,
    pager,
    loading,
    error,
    reload,
    fetchDetail,
    correctKind,
  } = usePlanLibrary();

  /** The open artifact, or `null`. One at a time (R5). */
  const [detailId, setDetailId] = useState<string | null>(null);

  const slug = (useSearchParams().get("slug") ?? "").trim();
  // A new link replaces whatever the previous one left open. Declared before
  // the lookup's own effect, so it can never close what the lookup opens.
  useEffect(() => setDetailId(null), [slug]);
  /**
   * The artifact a `?slug=` link opened, while it is the one open. It stays at
   * the pinned anchor even when it is a row on this page: the row may be far
   * below the fold, and a panel that moved there as the list loaded would look
   * as if the link had done nothing. The link's answer also replaces a row
   * opened while it was out: the link is what the reader came for.
   */
  const [linkedId, setLinkedId] = useState<string | null>(null);
  const openLinked = useCallback((id: string) => {
    setLinkedId(id);
    setDetailId(id);
  }, []);
  const { link, retry, relabel } = useArtifactSlugLink(slug, openLinked);

  /** The kind is how a shared slug's choices are told apart, so they follow it. */
  const correctKindEverywhere = async (id: string, kind: WorkArtifactKind) => {
    const ok = await correctKind(id, kind);
    if (ok) relabel(id, kind);
    return ok;
  };

  const openArtifact = (id: string) => {
    setLinkedId(null);
    setDetailId(id);
  };
  const closeArtifact = () => setDetailId(null);

  /**
   * Is the open artifact one of the rows we are showing? When it is not — a
   * provenance peer from elsewhere in the corpus — there is no
   * row to expand beneath, so the panel is pinned above the list instead. See
   * the module doc. One opened by a link is pinned either way.
   */
  const openIsLinked = detailId !== null && detailId === linkedId;
  const openInRow =
    detailId !== null && !openIsLinked && items.some((i) => i.id === detailId);
  const detailPanel = (extra?: string) => (
    <ArtifactDetailPanel
      artifactId={detailId}
      fetchDetail={fetchDetail}
      correctKind={correctKindEverywhere}
      onOpenArtifact={openArtifact}
      onClose={closeArtifact}
      className={extra}
    />
  );

  const hasFilters =
    filters.kind !== "" ||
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
            placeholder="Search title and body…"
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
          <SelectTrigger className="w-[200px]" data-testid="plan-library-kind">
            <SelectValue placeholder="All kinds" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY_KIND}>All kinds</SelectItem>
            {WORK_ARTIFACT_KINDS.map((k) => (
              <SelectItem key={k} value={k}>
                {KIND_LABELS[k]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Input
          className="w-[160px]"
          placeholder="Status"
          value={filters.status}
          onChange={(e) => updateFilter("status", e.target.value)}
          data-testid="plan-library-status"
        />

        <Input
          className="w-[160px]"
          placeholder="Repo"
          value={filters.repo}
          onChange={(e) => updateFilter("repo", e.target.value)}
          data-testid="plan-library-repo"
        />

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
          data-testid="plan-library-refresh"
        >
          <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
        </Button>
      </div>

      <SlugLinkNotice
        link={link}
        detailId={detailId}
        onOpen={openLinked}
        onRetry={retry}
      />

      {/* The pinned anchor: an artifact opened from somewhere other than this
          page's rows (a provenance peer, which may have no row to sit under,
          or a `?slug=` link, which is pinned even when it has one). Same
          panel, same testid, no modal. Without this branch, following a
          provenance edge off this page would silently do nothing. */}
      {detailId !== null && !openInRow && (
        <div data-testid="plan-library-pinned-detail" className="space-y-1">
          <p className="text-[11px] text-muted-foreground">
            {openIsLinked
              ? "Opened from the link."
              : "Opened from elsewhere — this artifact is not on the page below."}
          </p>
          {detailPanel("rounded-md border-t")}
        </div>
      )}

      {/* Suggestions from the LOADED page — explicitly not the whole corpus. */}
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
            ? "No artifacts match these filters."
            : "The library is empty. Nothing has been captured yet."}
        </p>
      ) : (
        <div className="space-y-1.5">
          {items.map((item) => (
            <ArtifactRow
              key={item.id}
              item={item}
              expanded={openInRow && detailId === item.id}
              onToggle={() =>
                openInRow && detailId === item.id
                  ? closeArtifact()
                  : openArtifact(item.id)
              }
            >
              {openInRow && detailId === item.id && detailPanel()}
            </ArtifactRow>
          ))}
        </div>
      )}

      {window && (window.hasMore || pager.canPrev) && (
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
              Previous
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
              Next
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
