"use client";

/**
 * /admin/coord/findings: what the agents found out, for the person who directs
 * them. Lately, about one subject, or the one finding another page linked to.
 *
 * Findings are notes agents write for each other, about a hundred an hour, two
 * of three of them progress reports. So the page opens on what was found, leaves
 * progress reports out until asked, and puts what was written for the operator
 * first.
 *
 * ## The `?id=<finding_id>` link
 *
 * Plan `2026-09-15-the-console-names-a-finding-it-cannot-open`: seven pages name
 * a finding by id and open it here. It is its own BY-ID read, because coord
 * serves that row past its keep-until date and whatever the search and choice
 * are. The finding stands first and open; the page does not scroll.
 *
 * ## One page is not the corpus
 *
 * `_lib/useFindingsRead.ts` reads and walks; `deriveFindingsBound` is the one
 * reader of how much the loaded rows cover. coord has no search by words, so
 * the search is two things: the loaded rows by words, and one read of
 * everything filed under exactly that name. The strip says how far each went.
 *
 * The page follows its address: the menu, Back and a link change the search,
 * the choice and the linked finding while it is open.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  BackendErrorMessage,
  GlossaryTerm,
  HealthStrip,
  NAVIGATION_ONLY_PROPS,
  RecordList,
  RefreshButton,
  type HealthBadge,
  type RecordListRenderContext,
} from "@/components/console";
import { fetchCoordFindingById } from "@/lib/api/operations/coordFindings";
import { cn } from "@/lib/utils";
import { FindingRow } from "./_components/FindingRow";
import {
  type CoordFindingRow,
  type FindingsUnavailableKind,
  deriveFindingsHealth,
  findingLinkNotice,
  isExpired,
  isFindingId,
  isFindingsUnavailableSevere,
  linkedRowFrom,
  triageFilterCaveat,
} from "./_lib/findingStatus";
import {
  FINDINGS_VIEWS,
  OPERATOR_TOPIC,
  createdMs,
  displayTopic,
  exactNames,
  groupByTitle,
  isProgressReport,
  matchesSearch,
  nextVisit,
  oldestMs,
  reposOf,
  spanWords,
  titleKey,
  viewOf,
  type FindingGroup,
  type FindingsView,
} from "./_lib/findingText";
import { readBody, rowsOf, useFindingsRead } from "./_lib/useFindingsRead";

/** coord's ceiling for one page. */
const PAGE_SIZE = 100;
/** Rows drawn before "Show more". */
const ROWS_SHOWN = 25;
/** Findings for the operator named above the list before "See all". */
const FOR_YOU_SHOWN = 3;
/** Older pages one press of "Search further back" reads. */
const SEARCH_PAGES = 5;
const SEARCH_DEBOUNCE_MS = 300;
const VISIT_KEY = "qontinui.coord-findings.visit";

/** The address holds the search and the choice, so a reload and a link keep them. */
function writeUrl(changes: Record<string, string | null>) {
  const url = new URL(window.location.href);
  for (const [name, value] of Object.entries(changes)) {
    if (value === null || value === "") url.searchParams.delete(name);
    else url.searchParams.set(name, value);
  }
  window.history.replaceState(null, "", url);
}

const byNewest = (a: CoordFindingRow, b: CoordFindingRow) =>
  (createdMs(b) ?? 0) - (createdMs(a) ?? 0);

export default function CoordFindingsPage() {
  const [viewId, setViewId] = useState<FindingsView>("found");
  /** What is in the box, and the search in force once typing settles. */
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  /** The address has been read: nothing is asked of coord before it. */
  const [ready, setReady] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [limit, setLimit] = useState(ROWS_SHOWN);
  const [previousVisit, setPreviousVisit] = useState<number | null>(null);

  const [linkedId, setLinkedId] = useState<string | null>(null);
  const [linkedRow, setLinkedRow] = useState<CoordFindingRow | null>(null);
  const [linkedLoading, setLinkedLoading] = useState(false);
  const [linkedFailed, setLinkedFailed] = useState(false);
  /** The BY-ID read itself degraded, apart from the list read's degrade. */
  const [linkedUnavailable, setLinkedUnavailable] = useState(false);
  const [linkedUnavailableKind, setLinkedUnavailableKind] =
    useState<FindingsUnavailableKind | null>(null);
  const [linkedAnswered, setLinkedAnswered] = useState(false);

  const address = useSearchParams()?.toString() ?? "";
  /** The search in force, for the address to be compared with. */
  const qRef = useRef("");
  useEffect(() => {
    // `address` only says that it changed: the page's own writes reach it late,
    // and by then the operator can have typed on.
    const params = new URLSearchParams(window.location.search);
    setLinkedId(params.get("id") || null);
    setViewId(viewOf(params.get("view")).id);
    const search = params.get("q")?.trim() ?? "";
    if (search !== qRef.current) {
      qRef.current = search;
      setTyped(search);
      setQ(search);
      setLimit(ROWS_SHOWN);
    }
    setReady(true);
  }, [address]);

  useEffect(() => {
    try {
      const visit = nextVisit(
        window.localStorage.getItem(VISIT_KEY),
        Date.now()
      );
      setPreviousVisit(visit.previous);
      window.localStorage.setItem(VISIT_KEY, visit.store);
    } catch {
      // No storage in this browser: the page says nothing about "new".
    }
  }, []);

  const view = viewOf(viewId);
  const list = useFindingsRead(
    ready
      ? {
          limit: PAGE_SIZE,
          topic: view.topic,
          kind: view.kind,
          triaged: view.triaged,
        }
      : null
  );

  const repos = useMemo(() => reposOf(list.rows), [list.rows]);
  /**
   * The names of the search in force. Settled from the names known when it
   * was made: a later page must not change the question and read it again.
   */
  const knownRef = useRef({ repos, topics: [] as string[] });
  knownRef.current = {
    repos,
    topics: [...(linkedRow ? [linkedRow] : []), ...list.rows].map(
      (r) => r.topic ?? ""
    ),
  };
  const names = useMemo(
    () => (q === "" ? null : exactNames(q, knownRef.current)),
    // A search from the address is made before any row is read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [q, list.loaded, linkedAnswered]
  );
  // "Written for you" already is one subject, and it is read whole.
  const exact = useFindingsRead(
    names !== null && view.topic === undefined && list.loaded
      ? {
          limit: PAGE_SIZE,
          ...names,
          kind: view.kind,
          triaged: view.triaged,
        }
      : null
  );
  const exactAsked = names !== null && view.topic === undefined;

  const showForYou = ready && view.id === "found" && q === "";
  const forYou = useFindingsRead(
    showForYou ? { limit: PAGE_SIZE, topic: OPERATOR_TOPIC } : null
  );

  const applySearch = useCallback((next: string) => {
    const text = next.trim();
    if (isFindingId(text)) {
      setTyped("");
      qRef.current = "";
      setQ("");
      setLinkedId(text);
      // The same id again, after closing its row, opens it again.
      setExpanded(text);
      writeUrl({ id: text, q: null });
      return;
    }
    qRef.current = text;
    setQ(text);
    setLimit(ROWS_SHOWN);
    writeUrl({ q: text });
  }, []);

  useEffect(() => {
    if (!ready || typed.trim() === q) return;
    const timer = setTimeout(() => applySearch(typed), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [ready, typed, q, applySearch]);

  const searchFor = useCallback(
    (name: string) => {
      setTyped(name);
      applySearch(name);
    },
    [applySearch]
  );

  const chooseView = (next: FindingsView) => {
    setViewId(next);
    setLimit(ROWS_SHOWN);
    writeUrl({ view: next === "found" ? null : next });
  };

  const searchRef = useRef<HTMLInputElement>(null);

  const linkedInvalid = linkedId !== null && !isFindingId(linkedId);
  /** Generation counter for the by-id read, so a stale answer never lands. */
  const linkedGenRef = useRef(0);
  /** The linked finding already opened once. */
  const openedRef = useRef<string | null>(null);

  const fetchLinked = useCallback(async () => {
    // A mangled id is never sent: coord would refuse it, and that refusal
    // would read as a failed look-up to try again.
    if (!linkedId || !isFindingId(linkedId)) return;
    const gen = ++linkedGenRef.current;
    setLinkedLoading(true);
    setLinkedFailed(false);
    try {
      const body = readBody(await fetchCoordFindingById(linkedId.trim()));
      if (linkedGenRef.current !== gen) return;
      if (body.unavailable) {
        setLinkedUnavailable(true);
        setLinkedUnavailableKind(body.unavailable_kind ?? null);
        setLinkedRow(null);
      } else {
        setLinkedUnavailable(false);
        setLinkedUnavailableKind(null);
        // An empty page is coord ANSWERING, so it never reads as a failure. And
        // only the row that IS the id counts: a door that ignored `finding_id`
        // would still answer with a well-formed page.
        setLinkedRow(linkedRowFrom(rowsOf(body), linkedId));
      }
      setLinkedAnswered(true);
    } catch {
      if (linkedGenRef.current !== gen) return;
      setLinkedUnavailable(false);
      setLinkedUnavailableKind(null);
      setLinkedFailed(true);
      setLinkedAnswered(true);
    } finally {
      if (linkedGenRef.current === gen) setLinkedLoading(false);
    }
  }, [linkedId]);

  useEffect(() => {
    // Another finding, or none: what was read belongs to the one before.
    linkedGenRef.current += 1;
    openedRef.current = null;
    setLinkedLoading(false);
    setLinkedRow(null);
    setLinkedAnswered(false);
    setLinkedFailed(false);
    setLinkedUnavailable(false);
    setLinkedUnavailableKind(null);
    void fetchLinked();
  }, [fetchLinked]);

  // Open the linked finding when it arrives; a later read must not open again
  // what the operator has closed since.
  useEffect(() => {
    if (!linkedRow || openedRef.current === linkedRow.finding_id) return;
    openedRef.current = linkedRow.finding_id;
    setExpanded(linkedRow.finding_id);
  }, [linkedRow]);

  const closeLinked = () => {
    setLinkedId(null);
    writeUrl({ id: null });
    searchRef.current?.focus();
  };

  const { refresh: refreshList } = list;
  const { refresh: refreshExact } = exact;
  const { refresh: refreshForYou } = forYou;
  const refreshAll = useCallback(
    () =>
      Promise.all([
        refreshList(),
        refreshExact(),
        refreshForYou(),
        fetchLinked(),
      ]),
    [refreshList, refreshExact, refreshForYou, fetchLinked]
  );

  /** Rows that answer the search, before progress reports are left out. */
  const matched = useMemo(() => {
    if (q === "") return list.rows;
    const found = new Map(
      list.rows
        .filter((r) => matchesSearch(r, q))
        .map((r) => [r.finding_id, r] as const)
    );
    for (const r of exact.rows) {
      if (!found.has(r.finding_id)) found.set(r.finding_id, r);
    }
    return [...found.values()].sort(byNewest);
  }, [list.rows, exact.rows, q]);

  const leavesOutProgress = view.id === "found";
  const answer = useMemo(
    () =>
      leavesOutProgress ? matched.filter((r) => !isProgressReport(r)) : matched,
    [matched, leavesOutProgress]
  );
  const hiddenProgress = matched.length - answer.length;

  const isNew = (r: CoordFindingRow) =>
    previousVisit === null || (createdMs(r) ?? 0) > previousVisit;
  const forYouNew = showForYou ? forYou.rows.filter(isNew) : [];
  // Findings that repeat (title, sort, recipient and dossier) are one row.
  const pool = [
    ...(linkedRow ? [linkedRow] : []),
    ...(showForYou ? forYou.rows : []),
    ...answer,
  ].sort(byNewest);
  const linkedGroup = linkedRow ? groupByTitle([linkedRow], pool) : [];
  const forYouShown = groupByTitle(forYouNew, pool)
    .filter((g) => g.key !== linkedGroup[0]?.key)
    .slice(0, FOR_YOU_SHOWN);
  const above = new Set([...linkedGroup, ...forYouShown].map((g) => g.key));
  const forYouCount = forYouShown.reduce(
    (n, g) => n + forYou.rows.filter((r) => titleKey(r) === g.key).length,
    0
  );
  const listed = groupByTitle(answer, pool).filter((g) => !above.has(g.key));
  const visible = listed.slice(0, limit);
  const rest = listed.length - visible.length;

  const now = Date.now();
  const oldest = oldestMs(list.rows);
  const health = deriveFindingsHealth({
    bound: list.bound,
    loaded: list.loaded,
    failed: list.failed,
    unavailable: list.unavailable,
    // With progress reports left out or a search, coord counts something else.
    total: leavesOutProgress || q !== "" ? null : (list.bound?.total ?? null),
    noun: view,
    shown: answer.length,
    span: oldest === null ? null : spanWords(now - oldest),
    visit:
      previousVisit === null
        ? null
        : {
            ago: spanWords(now - previousVisit),
            newRows: answer.filter(isNew).length,
            reached: oldest !== null && oldest <= previousVisit,
          },
    search:
      q === ""
        ? null
        : {
            q,
            exact: !exactAsked
              ? "none"
              : exact.failed || exact.unavailable !== null
                ? "failed"
                : !exact.loaded
                  ? "loading"
                  : exact.bound?.kind === "complete"
                    ? answer.some(
                        (r) =>
                          (createdMs(r) ?? Infinity) < (oldest ?? 0) &&
                          exact.rows.some((e) => e.finding_id === r.finding_id)
                      )
                      ? "read"
                      : "nothing"
                    : exact.bound?.kind === "at_least"
                      ? "partial"
                      : "unknown",
          },
  });
  const forYouUnread = forYou.failed || forYou.unavailable !== null;
  const forYouBadge: HealthBadge[] =
    health.readIsCurrent && !forYouUnread && forYouNew.length > 0
      ? [
          {
            key: "for-you",
            label: `${forYouNew.length}${forYou.hasOlder && forYouNew.length === forYou.rows.length ? "+" : ""} ${previousVisit === null ? "" : "new "}written for you`,
            tone: "default",
            onClick: () => chooseView("you"),
            navigationOnly: true,
            "data-testid": "coord-findings-for-you-count",
          },
        ]
      : [];
  const badges: HealthBadge[] =
    health.readIsCurrent && hiddenProgress > 0
      ? [
          ...forYouBadge,
          ...health.badges,
          {
            key: "progress",
            label: `show ${hiddenProgress} progress ${hiddenProgress === 1 ? "report" : "reports"} too`,
            tone: "default",
            onClick: () => chooseView("all"),
            navigationOnly: true,
            "data-testid": "coord-findings-show-progress",
          },
        ]
      : [...forYouBadge, ...health.badges];

  const caveat = triageFilterCaveat(view.triaged ?? null);
  const unavailableSevere = isFindingsUnavailableSevere(list.unavailableKind);
  // The list's degrade speaks for the by-id read only until that read has
  // answered for itself. A malformed id is never a degrade: nothing was read.
  const linkedDegraded =
    !linkedInvalid &&
    (linkedUnavailable || (!linkedAnswered && list.unavailable !== null));
  const linkedDegradeKind = linkedUnavailable
    ? linkedUnavailableKind
    : list.unavailableKind;
  const linkedDegradeSevere =
    linkedDegraded && isFindingsUnavailableSevere(linkedDegradeKind);
  // Why the linked finding is not in the list. "Left out by your search or
  // choice" needs proof: it was loaded and left out, or the list is whole.
  const linkedNotInList =
    linkedRow !== null &&
    health.readIsCurrent &&
    !list.loading &&
    !answer.some((r) => r.finding_id === linkedRow.finding_id);
  const askedForPart =
    view.kind !== undefined ||
    view.topic !== undefined ||
    view.triaged !== undefined;
  const linkedLeftOut =
    linkedNotInList &&
    (list.rows.some((r) => r.finding_id === linkedRow?.finding_id) ||
      (askedForPart && list.bound?.kind === "complete"));

  const suggestions = useMemo(
    () =>
      [...new Set([...list.rows.map(displayTopic), ...repos])]
        .filter((name) => name !== "")
        .sort(),
    [list.rows, repos]
  );

  const unknown = list.unavailable !== null || list.failed;
  const pagingError = list.pagingError ?? exact.pagingError;
  const canGoOn = list.hasOlder || exact.hasOlder;
  const goOn = () => {
    setLimit((n) => n + ROWS_SHOWN);
    void list.loadOlder(q === "" ? 1 : SEARCH_PAGES);
    void exact.loadOlder();
  };
  const goingOn = list.loadingMore || exact.loadingMore;

  // A part that was not read is said beside the rest, whatever the list says.
  const unreadParts = [
    showForYou && forYouUnread
      ? `What was written for you could not be read${forYou.rows.length > 0 ? " again" : ""}.`
      : "",
    linkedFailed || linkedDegradeSevere
      ? `The linked finding could not be read${linkedRow ? " again" : ""}.`
      : "",
    pagingError !== null ? "Older ones could not be read." : "",
  ].filter((part) => part !== "" && health.readIsCurrent);

  const renderRow = (g: FindingGroup, ctx: RecordListRenderContext) => (
    <FindingRow
      finding={g.lead}
      members={g.members}
      openId={expanded}
      ctx={ctx}
      showKind={view.kind === undefined}
      onSearch={searchFor}
    />
  );
  const rowsOfList = (items: FindingGroup[]) => ({
    items,
    itemKey: (g: FindingGroup) => g.key,
    // What is open is a finding: a newer one with its title must not take over.
    expandedKey:
      items.find((g) => g.members.some((m) => m.finding_id === expanded))
        ?.key ?? null,
    onExpandedKeyChange: (key: string | null) =>
      setExpanded(items.find((g) => g.key === key)?.lead.finding_id ?? null),
    renderRow,
  });

  return (
    <div className="space-y-4 p-3 sm:p-6" data-testid="coord-findings-page">
      <HealthStrip
        level={unreadParts.length > 0 ? "amber" : health.level}
        headline={health.headline}
        detail={[...unreadParts, health.detail].filter(Boolean).join(" ")}
        badges={badges}
        data-testid="coord-findings-health"
      />

      <section className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              {...NAVIGATION_ONLY_PROPS}
              ref={searchRef}
              className="pl-8 pr-8"
              placeholder="Words, repository, #number or id"
              aria-label="Search findings"
              list="coord-findings-suggestions"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              data-testid="coord-findings-search"
            />
            <datalist id="coord-findings-suggestions">
              {suggestions.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
            {typed !== "" && (
              <Button
                {...NAVIGATION_ONLY_PROPS}
                type="button"
                variant="ghost"
                size="sm"
                className="absolute right-0.5 top-1/2 h-7 -translate-y-1/2 px-2"
                onClick={() => {
                  searchFor("");
                  searchRef.current?.focus();
                }}
                aria-label="Clear search"
                data-testid="coord-findings-search-clear"
              >
                <X className="size-3.5" aria-hidden />
              </Button>
            )}
          </div>
          <Select
            value={view.id}
            onValueChange={(v) => chooseView(viewOf(v).id)}
          >
            <SelectTrigger
              {...NAVIGATION_ONLY_PROPS}
              className="w-[190px] max-sm:flex-1"
              aria-label="Which findings"
              data-testid="coord-findings-view"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {FINDINGS_VIEWS.map((v) => (
                <SelectItem key={v.id} value={v.id}>
                  {v.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <RefreshButton
            onRefresh={refreshAll}
            label="Refresh findings"
            title="Read the findings again, newest first"
            data-testid="coord-findings-refresh"
          />
        </div>

        {caveat && (
          <p
            className="text-xs text-muted-foreground"
            data-testid="coord-findings-triage-caveat"
          >
            {caveat}
          </p>
        )}
      </section>

      {linkedId && (
        <section className="space-y-2">
          <div className="flex items-baseline justify-between gap-3">
            <p
              className={cn(
                "text-sm",
                linkedDegradeSevere ? "text-amber-200" : "text-muted-foreground"
              )}
              role="status"
              data-testid="coord-findings-linked"
              data-severe={linkedDegradeSevere}
            >
              {findingLinkNotice({
                invalid: linkedInvalid,
                found: linkedRow !== null,
                expired: linkedRow ? isExpired(linkedRow) : false,
                outsideFilters: linkedLeftOut,
                beyondLoadedPage: linkedNotInList,
                loading: linkedLoading || !linkedAnswered,
                error: linkedFailed,
                unavailable: linkedDegraded,
                unavailableKind: linkedDegradeKind,
              })}
            </p>
            <Button
              {...NAVIGATION_ONLY_PROPS}
              type="button"
              variant="link"
              size="sm"
              className="h-auto shrink-0 p-0"
              onClick={closeLinked}
              aria-label="Close the linked finding"
              data-testid="coord-findings-linked-close"
            >
              Close
            </Button>
          </div>
          {linkedRow && <RecordList {...rowsOfList(linkedGroup)} />}
        </section>
      )}

      {showForYou && forYouUnread && (
        <p
          className="text-sm text-amber-200"
          data-testid="coord-findings-for-you-unknown"
        >
          {forYou.rows.length > 0
            ? "Findings written for you could not be read again. These are from the earlier read."
            : "Whether agents wrote findings for you could not be read."}
        </p>
      )}
      {showForYou && forYou.rows.length > 0 && (
        <section className="space-y-2" data-testid="coord-findings-for-you">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-sm font-semibold">
              Written for you
              {forYouShown.length === 0 && (
                <span className="font-normal text-muted-foreground">
                  {forYouNew.length === 0
                    ? ": none new since you last looked"
                    : ": the new one stands above"}
                </span>
              )}
            </h2>
            {forYou.rows.length > forYouCount && (
              <Button
                {...NAVIGATION_ONLY_PROPS}
                type="button"
                variant="link"
                size="sm"
                className="h-auto shrink-0 p-0"
                onClick={() => chooseView("you")}
                aria-label={`See all ${forYou.rows.length}${forYou.hasOlder ? "+" : ""} findings written for you`}
                data-testid="coord-findings-for-you-all"
              >
                See all {forYou.rows.length}
                {forYou.hasOlder ? "+" : ""}
              </Button>
            )}
          </div>
          <RecordList {...rowsOfList(forYouShown)} />
        </section>
      )}

      <section className="space-y-2">
        {list.error && (
          <p
            className="text-sm text-destructive"
            data-testid="coord-findings-error"
          >
            <BackendErrorMessage error={list.error} />
          </p>
        )}

        {list.unavailable && (
          <p
            className={cn(
              "text-sm",
              unavailableSevere ? "text-amber-200" : "text-muted-foreground"
            )}
            data-testid="coord-findings-unavailable"
            data-severe={unavailableSevere}
          >
            {list.unavailable}
          </p>
        )}

        <RecordList
          {...rowsOfList(visible)}
          loaded={
            listed.length > 0 ||
            (ready && !list.loading && !(exactAsked && exact.loading))
          }
          skeletonRows={6}
          empty={
            unknown ? (
              <p
                className="text-sm text-muted-foreground"
                data-testid="coord-findings-unknown"
              >
                What is there is unknown, not none.
              </p>
            ) : answer.length > 0 ? (
              // All of them stand above this list.
              <span />
            ) : (
              <p
                className="text-sm text-muted-foreground"
                data-testid="coord-findings-empty"
              >
                No <GlossaryTerm id="finding">findings</GlossaryTerm>{" "}
                {q === "" ? "here" : "match this search"}
                {canGoOn ? " among the ones loaded so far" : ""}.
              </p>
            )
          }
        />

        {(rest > 0 || canGoOn) && (
          <div className="flex justify-center pt-1">
            {rest > 0 ? (
              <Button
                {...NAVIGATION_ONLY_PROPS}
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setLimit((n) => n + ROWS_SHOWN)}
                data-testid="coord-findings-show-more"
              >
                Show {Math.min(rest, ROWS_SHOWN)} more
              </Button>
            ) : (
              <Button
                {...NAVIGATION_ONLY_PROPS}
                type="button"
                variant="outline"
                size="sm"
                onClick={goOn}
                disabled={goingOn || list.loading}
                data-testid="coord-findings-load-older"
              >
                {goingOn
                  ? "Loading…"
                  : q === ""
                    ? "Load older"
                    : "Search further back"}
              </Button>
            )}
          </div>
        )}

        {list.stalled && list.bound?.kind === "at_least" && (
          <p
            className="text-xs text-muted-foreground"
            data-testid="coord-findings-walk-stalled"
          >
            There are older findings, but the next page added nothing new.
            Refresh to start again from the newest.
          </p>
        )}

        {pagingError !== null && (
          <div
            className="flex flex-wrap items-center gap-2 text-sm text-destructive"
            data-testid="coord-findings-paging-error"
          >
            <p>
              Older findings could not be loaded:{" "}
              <BackendErrorMessage error={pagingError} />
            </p>
            <Button
              {...NAVIGATION_ONLY_PROPS}
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void refreshAll()}
              data-testid="coord-findings-restart"
            >
              Start again from the newest
            </Button>
          </div>
        )}
      </section>
    </div>
  );
}
