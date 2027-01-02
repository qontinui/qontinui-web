"use client";

/**
 * /admin/coord/dossiers — the problems that keep coming back: which have no
 * fix, and where each fix stands.
 *
 * Reads coord's dossier door (`GET /coord/dossiers`) through the
 * `/operations/coord/dossiers` proxy. It opens on the problems with no fix
 * planned that were seen in the last two weeks, the most counted first. The
 * address holds the view (`_lib/dossierDeepLink.ts`).
 *
 * Three things it must not get wrong:
 *
 * 1. **The state is the live one**, coord's join against work units, never the
 *    record's older text. The opened row shows both.
 * 2. **UNKNOWN is never none.** A count coord did not serve is a dash, a fix it
 *    could not resolve has its own tab, a read that failed says so.
 * 3. **One page is not the list.** The list walks coord's cursor; "N of M"
 *    counts what is shown. A cursor belongs to the query that minted it, so
 *    any change of the question, and a refresh, starts from the first page.
 */

import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  BackendErrorMessage,
  HealthStrip,
  NAVIGATION_ONLY_PROPS,
  RecordList,
  RefreshButton,
} from "@/components/console";
import { SpawnModal } from "@/components/admin/coord/SpawnModal";
import { operationsErrorReading } from "@/lib/api/operations/base";
import {
  fetchCoordDossiers,
  type DossiersQuery,
} from "@/lib/api/operations/coordDossiers";
import type { BackendErrorReading } from "@/lib/errors/backend-error-message";
import type { LiveState } from "../plans/planList";
import { useLiveWork } from "../plans/usePlanList";
import {
  DossierFilters,
  NO_EXTRA,
  appliedExtra,
  intOrNull,
  sortOf,
  type ExtraFilters,
} from "./_components/DossierFilters";
import { DossierRow, fixCommand } from "./_components/DossierRow";
import {
  DEFAULT_VIEW,
  READY,
  daysOf,
  dossierViewHref,
  parseDossierView,
  type DossierView,
} from "./_lib/dossierDeepLink";
import {
  daysBack,
  deriveDossiersHeadline,
  dossierTab,
  tabCount,
  type CoordDossierRow,
  type DossiersResponse,
} from "./_lib/dossierStatus";

/** Page size asked of coord. Coord owns the clamp (1..=100); this is a request. */
const PAGE_SIZE = 50;
/** Rows on the first screen, and how many each press adds. */
const STEP = 15;
const DEBOUNCE_MS = 300;

/** `value`, once it has held still for `ms`. The first value is immediate. */
function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

function readBody(body: unknown): DossiersResponse {
  return body && typeof body === "object" ? (body as DossiersResponse) : {};
}

/** Both keys required: a cursor on a page coord calls complete is not one. */
function cursorOf(body: DossiersResponse): string | null {
  return body.truncated === true && body.next_cursor ? body.next_cursor : null;
}

function rowsOf(body: DossiersResponse): CoordDossierRow[] {
  return Array.isArray(body.dossiers)
    ? body.dossiers.filter((r) => Boolean(r && r.finding_id))
    : [];
}

/** One problem, whatever record holds it now. */
function nameKey(r: CoordDossierRow): string {
  return r.slug?.trim() || r.finding_id;
}

/** A page that did not say it is the last, and gave no way to go on. */
function endUnknown(body: DossiersResponse): boolean {
  return body.bound_kind !== "complete" && cursorOf(body) === null;
}

/** What coord is asked, without the page size and the cursor. */
function questionOf(
  view: DossierView,
  extra: ExtraFilters
): Omit<DossiersQuery, "limit" | "cursor"> {
  const days = daysOf(view.seen);
  return {
    readiness: view.readiness,
    remediationState: dossierTab(view.tab).states,
    slug: view.slug ?? undefined,
    q: view.q || undefined,
    recurrenceMin: intOrNull(extra.recurrenceMin),
    recurrenceMax: intOrNull(extra.recurrenceMax),
    lastSeenSince:
      extra.lastSeenSince || (days === null ? undefined : daysBack(days)),
    lastSeenUntil: extra.lastSeenUntil || undefined,
    firstSeenSince: extra.firstSeenSince || undefined,
    firstSeenUntil: extra.firstSeenUntil || undefined,
    updatedSince: extra.updatedSince || undefined,
    updatedUntil: extra.updatedUntil || undefined,
    ...sortOf(view),
  };
}

/** Reads the working sessions, only while a tab that shows them is open. */
function LiveWorkReader({ onLive }: { onLive: (live: LiveState) => void }) {
  const { live } = useLiveWork();
  useEffect(() => onLive(live), [live, onLive]);
  return null;
}

interface Counted {
  /** The question these counts answer; another question has none yet. */
  key: string;
  counts: Record<string, number> | null;
}

function DossiersPage() {
  const params = useSearchParams();
  const search = params.toString();
  const view = useMemo(() => parseDossierView(search), [search]);
  const [extra, setExtra] = useState<ExtraFilters>(NO_EXTRA);
  const debouncedExtra = useDebounced(extra, DEBOUNCE_MS);
  // Cleared filters stop at once; typed ones once they have settled.
  const settledExtra = extra === NO_EXTRA ? NO_EXTRA : debouncedExtra;

  // The address changed without this page (a link, the menu, the back button),
  // or one problem was opened or left: that is another list, and filters typed
  // for the last one would narrow it unseen.
  const own = useRef(search);
  const [lastSlug, setLastSlug] = useState(view.slug);
  if (lastSlug !== view.slug) {
    setLastSlug(view.slug);
    setExtra(NO_EXTRA);
  }
  useEffect(() => {
    if (own.current !== search) {
      own.current = search;
      setExtra(NO_EXTRA);
    }
  }, [search]);

  const viewRef = useRef(view);
  viewRef.current = view;
  const onView = useCallback((change: Partial<DossierView>) => {
    const next = { ...viewRef.current, ...change };
    viewRef.current = next;
    // `null`, not the current state: Next then reads the new address itself,
    // and `useSearchParams` follows it.
    const href = dossierViewHref(next);
    own.current = new URLSearchParams(href.split("?")[1] ?? "").toString();
    window.history.replaceState(null, "", href);
  }, []);

  // A string, so a re-render that changes nothing asks nothing.
  const question = JSON.stringify(questionOf(view, settledExtra));
  const { stateKey, readinessKey } = useMemo(() => {
    // coord counts the states without the state filter, and the readiness
    // words without the readiness filter. Neither count depends on the order.
    const q = { ...JSON.parse(question), sort: null, order: null };
    return {
      stateKey: JSON.stringify({ ...q, remediationState: null }),
      readinessKey: JSON.stringify({ ...q, readiness: null }),
    };
  }, [question]);

  const [rows, setRows] = useState<CoordDossierRow[]>([]);
  const [states, setStates] = useState<Counted | null>(null);
  const [readiness, setReadiness] = useState<Counted | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [unbounded, setUnbounded] = useState(false);
  const [limit, setLimit] = useState(STEP);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [error, setError] = useState<BackendErrorReading | null>(null);
  const [readAt, setReadAt] = useState<number | null>(null);
  const [moreError, setMoreError] = useState<BackendErrorReading | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [live, setLive] = useState<LiveState | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const [started, setStarted] = useState<ReadonlySet<string>>(new Set());

  /** The newest read of the first page. An older one's answer is dropped. */
  const readRef = useRef(0);
  const slug = view.slug;

  const readFirst = useCallback(async () => {
    const mine = ++readRef.current;
    const current = () => readRef.current === mine;
    setLoading(true);
    setLoadingMore(false);
    try {
      const body = readBody(
        await fetchCoordDossiers({ ...JSON.parse(question), limit: PAGE_SIZE })
      );
      if (!current()) return;
      setError(null);
      setMoreError(null);
      setUnavailable(body.unavailable ?? null);
      const head = body.unavailable ? [] : rowsOf(body);
      setRows(head);
      setCursor(body.unavailable ? null : cursorOf(body));
      setUnbounded(!body.unavailable && endUnknown(body));
      setStates({
        key: stateKey,
        counts: body.facets?.remediation_state ?? null,
      });
      setReadiness({
        key: readinessKey,
        counts: body.facets?.readiness ?? null,
      });
      setLoaded(!body.unavailable);
      if (!body.unavailable) setReadAt(Date.now());
      // A link to one dossier opens it, rather than landing on a closed row.
      const named =
        slug === null ? undefined : head.find((r) => r.slug?.trim() === slug);
      if (named) setExpanded(named.finding_id);
    } catch (e) {
      if (current()) setError(operationsErrorReading(e));
    } finally {
      if (current()) setLoading(false);
    }
  }, [question, stateKey, readinessKey, slug]);

  useEffect(() => {
    // Another question: the old rows are not an answer to it.
    setRows([]);
    setCursor(null);
    setUnbounded(false);
    setLimit(STEP);
    setLoaded(false);
    setUnavailable(null);
    setError(null);
    setMoreError(null);
    setExpanded(null);
    void readFirst();
    return () => {
      readRef.current += 1;
    };
  }, [readFirst]);

  const readMore = useCallback(async () => {
    if (cursor === null) return;
    const mine = readRef.current;
    const current = () => readRef.current === mine;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const body = readBody(
        await fetchCoordDossiers({
          ...JSON.parse(question),
          limit: PAGE_SIZE,
          cursor,
        })
      );
      if (!current()) return;
      if (body.unavailable) {
        setMoreError({ kind: "unstructured", sentence: body.unavailable });
        return;
      }
      // A record rewritten meanwhile can move, and be served twice.
      // A rewrite also gives it a new id, so the name tells, and the later row
      // takes the older one's place.
      const byName = new Map(rows.map((r) => [nameKey(r), r]));
      const before = byName.size;
      for (const r of rowsOf(body)) byName.set(nameKey(r), r);
      const added = byName.size - before;
      setRows([...byName.values()]);
      setLimit((n) => n + STEP);
      // A page that adds nothing ends the walk; the end is then not known.
      const stalled = added === 0 && cursorOf(body) !== null;
      setCursor(stalled ? null : cursorOf(body));
      setUnbounded(stalled || endUnknown(body));
    } catch (e) {
      if (current()) setMoreError(operationsErrorReading(e));
    } finally {
      if (current()) setLoadingMore(false);
    }
  }, [cursor, question, rows]);

  const onCopy = useCallback(async (name: string) => {
    try {
      await navigator.clipboard.writeText(fixCommand(name));
      toast.success("Instruction copied");
    } catch {
      toast.error("Could not copy. Select the text and copy it.");
    }
  }, []);

  const counts = states?.key === stateKey ? states.counts : null;
  const readinessCounts =
    readiness?.key === readinessKey ? readiness.counts : null;
  const days = daysOf(view.seen);
  const typed = appliedExtra(settledExtra) > 0;
  const narrowed =
    slug !== null || view.q !== "" || view.readiness.length > 0 || typed;
  const total = tabCount(counts, dossierTab(view.tab));
  const failed = error !== null;
  const headline = deriveDossiersHeadline({
    failed,
    held: loaded,
    unavailable: unavailable !== null,
    loaded,
    counts,
    days,
    narrowed: narrowed ? { count: total } : null,
  });
  const shipped = tabCount(counts, dossierTab("shipped"));
  const ready = readinessCounts?.[READY] ?? 0;
  const counted = loaded && !failed && counts !== null && !narrowed;

  const visible = rows.slice(0, limit);
  const waiting = rows.length - visible.length;
  const more = waiting > 0 || cursor !== null;
  const showAllDates = () => {
    setExtra((was) => ({ ...was, lastSeenSince: "", lastSeenUntil: "" }));
    onView({ seen: "all" });
  };
  const dated =
    days !== null ||
    settledExtra.lastSeenSince !== "" ||
    settledExtra.lastSeenUntil !== "";
  const windowText =
    days === null
      ? "Only problems last seen on the dates you chose."
      : `Only problems seen in the last ${days} days.`;

  return (
    <div className="space-y-4 p-3 sm:p-6" data-testid="coord-dossiers-page">
      {view.tab === "fixing" && <LiveWorkReader onLive={setLive} />}
      <HealthStrip
        level={headline.level}
        headline={headline.headline}
        detail={
          loaded && readAt !== null ? (
            <span className="flex flex-wrap gap-x-4 gap-y-1">
              {counted && view.tab === "none" && ready > 0 && (
                <Button
                  {...NAVIGATION_ONLY_PROPS}
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-auto p-0 text-xs"
                  onClick={() => onView({ readiness: [READY] })}
                  data-testid="coord-dossiers-see-ready"
                >
                  {ready} ready to fix
                </Button>
              )}
              {counted &&
                days !== null &&
                view.tab !== "shipped" &&
                !!shipped && (
                  <Button
                    {...NAVIGATION_ONLY_PROPS}
                    type="button"
                    variant="link"
                    size="sm"
                    className="h-auto whitespace-normal p-0 text-left text-xs"
                    onClick={() =>
                      onView({ tab: "shipped", sort: null, order: null })
                    }
                    title="Each was last seen in this time. The fix may have shipped after that."
                    data-testid="coord-dossiers-see-shipped"
                  >
                    {shipped} also seen that have a shipped fix
                  </Button>
                )}
              {/* The list is read on demand, so an age would stand still. */}
              <span>
                read at{" "}
                {new Date(readAt).toLocaleTimeString("en-GB", {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </span>
            </span>
          ) : undefined
        }
        data-testid="coord-dossiers-health"
      />

      {slug !== null ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            {...NAVIGATION_ONLY_PROPS}
            variant="outline"
            size="sm"
            onClick={() => onView(DEFAULT_VIEW)}
            data-testid="coord-dossiers-slug-filter"
          >
            Show the whole list
          </Button>
          <RefreshButton
            onRefresh={readFirst}
            label="Refresh this problem"
            title="Reads the problem again"
            data-testid="coord-dossiers-refresh"
          />
        </div>
      ) : (
        <DossierFilters
          view={view}
          onView={onView}
          extra={extra}
          onExtra={setExtra}
          counts={counts}
          readiness={readinessCounts}
          refresh={
            <RefreshButton
              onRefresh={readFirst}
              label="Refresh the list"
              title="Reads the list and the counts again"
              data-testid="coord-dossiers-refresh"
            />
          }
        />
      )}

      {error && (
        <p
          className="text-sm text-destructive"
          data-testid="coord-dossiers-error"
        >
          The list could not be read: <BackendErrorMessage error={error} />
        </p>
      )}
      {unavailable && (
        <p
          className="text-sm text-amber-800 dark:text-amber-200"
          data-testid="coord-dossiers-unavailable"
        >
          {unavailable}
        </p>
      )}

      <RecordList
        items={visible}
        itemKey={(d) => d.finding_id}
        loaded={!(loading && rows.length === 0)}
        skeletonRows={6}
        expandedKey={expanded}
        onExpandedKeyChange={setExpanded}
        empty={
          unavailable !== null || !loaded ? (
            <p
              className="text-sm text-muted-foreground"
              data-testid="coord-dossiers-unknown"
            >
              Whether there are any is not known. Press refresh to try again.
            </p>
          ) : (
            <p
              className="text-sm text-muted-foreground"
              data-testid="coord-dossiers-empty"
            >
              {slug !== null
                ? "No recurring problem has this name. It may have been renamed or removed."
                : narrowed
                  ? "No problem here matches."
                  : "None here."}
            </p>
          )
        }
        renderRow={(d, ctx) => (
          <DossierRow
            dossier={d}
            tab={view.tab}
            live={view.tab === "fixing" ? live : null}
            started={started.has((d.slug ?? "").trim())}
            expanded={ctx.expanded}
            onToggle={ctx.onToggle}
            onStart={setStarting}
            onCopy={onCopy}
            onShowAlone={(name) => onView({ ...DEFAULT_VIEW, slug: name })}
          />
        )}
      />

      {loaded && (more || unbounded || (dated && slug === null)) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
          {more && (
            <Button
              {...NAVIGATION_ONLY_PROPS}
              type="button"
              variant="outline"
              size="sm"
              // Not `disabled`: that would drop the keyboard's place.
              aria-disabled={loadingMore || loading}
              onClick={() => {
                if (loadingMore || loading) return;
                if (waiting > 0) setLimit((n) => n + STEP);
                else void readMore();
              }}
              data-testid="coord-dossiers-load-more"
            >
              {loadingMore
                ? "Loading…"
                : waiting > 0
                  ? `Show ${Math.min(STEP, waiting)} more`
                  : "Show more"}
            </Button>
          )}
          {(more || unbounded) && (
            <span data-testid="coord-dossiers-count">
              {visible.length} of {total ?? "an unknown number"}
              {unbounded && ". Whether there are more is not known."}
            </span>
          )}
          {dated && slug === null && (
            <span>
              {windowText}{" "}
              <Button
                {...NAVIGATION_ONLY_PROPS}
                type="button"
                variant="link"
                size="sm"
                className="h-auto p-0 text-xs"
                onClick={showAllDates}
                data-testid="coord-dossiers-all-dates"
              >
                Show all dates
              </Button>
            </span>
          )}
        </div>
      )}

      {moreError !== null && (
        <p
          className="text-sm text-destructive"
          data-testid="coord-dossiers-paging-error"
        >
          More could not be loaded: <BackendErrorMessage error={moreError} />{" "}
          Press refresh to start again from the top.
        </p>
      )}

      {starting !== null && (
        <SpawnModal
          open
          instructions={fixCommand(starting)}
          onClose={() => setStarting(null)}
          onSuccess={() => setStarted((was) => new Set(was).add(starting))}
        />
      )}
    </div>
  );
}

export default function CoordDossiersPage() {
  return (
    <Suspense fallback={null}>
      <DossiersPage />
    </Suspense>
  );
}
