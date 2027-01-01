"use client";

/**
 * SessionsConsole — the `/sessions` list, for the operator.
 *
 * It answers, in this order: does a session need me, what is working, where is
 * the one I am after, and which stopped without finishing. Plans
 * `2026-08-26-sessions-console-consolidation` (one list over coord's two
 * tables) and `2027-01-01-ux-operator-pages-batch-1` Phase 9 (this shape).
 *
 * - **One state per row**, derived in `sessionConsoleStatus.ts`. The tabs are
 *   groups of those states, counted from rows already read. `Ended` also asks
 *   coord for closed sessions, which reaches further back than the full list.
 * - **The strip and the tab counts answer the search, never the filters.**
 *   Those narrow only the list, and the line under them says so.
 * - **Unknown is never zero.** Before the first answer every count is a dash;
 *   a count from a list that reached its 500-row limit is a floor (`≥n`).
 * - **The limit is said once**, in one sentence. How the list was put together
 *   is in the closed section at the foot.
 * - Tenant scoping is coord's, on the forwarded bearer.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";

import {
  FilterChips,
  FilterTabs,
  HealthStrip,
  RecordList,
  RecordRow,
  RefreshButton,
  RowTime,
  StatCluster,
  StatusBadge,
  createReadSequence,
  readIsUnknown,
  relativeTime,
  type FilterChipOption,
  type FilterTab,
  type Stat,
} from "@/components/console";
import { NAVIGATION_ONLY_PROPS } from "@/components/console/navigationOnly";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { listConsolidatedSessions } from "@/lib/api/operations/sessions";
import {
  SESSION_GROUPS,
  SESSION_STATUS_PALETTE,
  agentOnlyStat,
  agentSessionId,
  ceilingDisclosure,
  compareSessionRows,
  countBasis,
  deriveSessionStatus,
  deriveSessionsHealth,
  fleetCount,
  hasAgentHalf,
  hasLifecycleHalf,
  lifecycleOnlyCount,
  linkedCount,
  rowTimestamp,
  sessionGroup,
  sessionsCeiling,
  type ConsolidatedSessionRow,
  type ConsolidatedSessionsResponse,
  type HalfExtent,
  type SessionGroup,
  type SessionsHealth,
} from "./sessionConsoleStatus";
import {
  SessionRowExpansion,
  useSessionCoordination,
  type CoordinationReaders,
} from "./SessionRowExpansion";
import {
  AccountValue,
  MachineValue,
  accountState,
  machineTitle,
  type MachineLabel,
} from "./SessionRowIdentity";
import type { SessionRevalidationOptions } from "./liveRevalidation";
import {
  SubprojectChipText,
  useSubprojectsBySessions,
  type SubprojectLookup,
} from "@/components/admin/coord/subprojects/SubprojectChip";
import type { SubprojectChip } from "@/components/admin/coord/subprojects/subprojectStatus";
import {
  ACCOUNT_FACET_UNKNOWN,
  accountFacetValue,
  deriveAccountCell,
  type AccountCell,
} from "./sessionAccount";
import { normalizeSessionQuery } from "./sessionQuery";
import { useTranscriptStores } from "./TranscriptStoresPanel";
import type { ArtifactLister, OutputReader } from "./transcriptStores";

/**
 * The one list poll. A runner reports a session every 60 s, so asking faster
 * than this shows nothing sooner. An open row does not poll: it follows its
 * session's own event stream (`liveRevalidation.ts`).
 */
const POLL_INTERVAL_MS = 10_000;

/** Keystroke settle before `?q=` goes on the wire. */
const QUERY_DEBOUNCE_MS = 300;

/** Rows drawn at first, and by each "Show more". */
const PAGE_SIZE = 100;

export type StatusTab = "all" | SessionGroup;

const TAB_LABEL: Record<StatusTab, string> = {
  all: "All",
  "needs-you": "Needs you",
  stuck: "Stuck",
  working: "Working",
  "not-started": "Not started",
  stopped: "Stopped unfinished",
  unknown: "Unknown",
  finished: "Finished",
  ended: "Ended",
  terminals: "Terminals",
};

const TAB_TITLE: Partial<Record<StatusTab, string>> = {
  "needs-you": "Asked you a question, or stopped on a conflict you must settle",
  stuck: "Reported that they are blocked or stuck",
  "not-started": "Waiting for a computer to start them",
  stopped:
    "Went quiet, or ended without saying the work was finished. For some quiet ones it is not known whether they had finished.",
  finished: "Said their work is done, and are still open",
  ended:
    "Closed. Those known to have stopped without finishing are under Stopped unfinished.",
  terminals: "Plain terminals, with no agent in them",
};

/** Tabs that appear only while a session is in them. */
const TAB_ONLY_WHEN_FILLED: ReadonlySet<StatusTab> = new Set<StatusTab>([
  "not-started",
  "unknown",
  "terminals",
]);

/** The words older links use (`?status=live`), as this page's tabs. */
const LEGACY_STATUS: Readonly<Record<string, StatusTab>> = {
  live: "working",
  stale: "stopped",
  closed: "ended",
};

/**
 * `?status=` off the URL, or `null` for a word this page does not know. Not
 * widened to "all": a mistyped link must not look like a working one.
 */
export function parseStatusTab(
  raw: string | null | undefined
): StatusTab | null {
  if (!raw) return null;
  if (Object.hasOwn(LEGACY_STATUS, raw)) return LEGACY_STATUS[raw] ?? null;
  return Object.hasOwn(TAB_LABEL, raw) ? (raw as StatusTab) : null;
}

/** One answer of coord's, with the question and the time it belongs to. */
interface Answer {
  payload: ConsolidatedSessionsResponse;
  query: string;
  device: string | undefined;
  at: string;
}

function sameQuestion(a: Answer | null, b: Answer | null): boolean {
  return a?.query === b?.query && a?.device === b?.device;
}

/**
 * The newest answer to one repeated read, and why the last read failed, if it
 * did. Reads are numbered, so a slow older answer never replaces a newer one.
 */
function useNewestAnswer() {
  const [sequence] = useState(createReadSequence);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** `wanted` is asked when the answer is in: the page may have moved on. */
  const load = useCallback(
    async (read: () => Promise<Answer>, wanted: () => boolean) => {
      const ticket = sequence.issue();
      let next: Answer | null = null;
      let failure = "the sessions did not load";
      try {
        next = await read();
      } catch (err) {
        if (err instanceof Error) failure = err.message;
      }
      if (!wanted()) return;
      if (sequence.settle(ticket, next !== null) && next) setAnswer(next);
      if (sequence.hasDelivered() && !sequence.isStale()) setError(null);
      else if (next === null) setError(failure);
    },
    [sequence]
  );
  const drop = useCallback(() => {
    setAnswer(null);
    setError(null);
  }, []);

  return { answer, error, load, drop };
}

export interface SessionsConsoleProps {
  /** device_id → hostname, from the live device-status stream. */
  hostnameFor?: (deviceId: string) => string | undefined;
  /** Initial `?device=` deep link — `/environments/sessions?device=` maps here. */
  initialDevice?: string;
  /** Initial tab, from `?status=` ({@link parseStatusTab}). */
  initialStatus?: StatusTab;
  pollEnabled?: boolean;
  /** Injected for tests. Defaults to the real API client. */
  fetcher?: typeof listConsolidatedSessions;
  /** Injected for tests so `relativeTime` and the heartbeat bands are stable. */
  now?: number;
  /**
   * The three coordination reads an OPEN row makes. Injected for tests; the
   * defaults are the real proxy clients. Nothing fetches while a row is shut.
   */
  coordinationReaders?: CoordinationReaders;
  /** Injected for tests — coord's transcript-stream read. */
  readOutput?: OutputReader;
  /** Injected for tests — the permanent archive's list read. */
  listArtifacts?: ArtifactLister;
  /**
   * Injected for tests — the per-session SSE an OPEN row revalidates on. The
   * default is the shipped `subscribeSessionEvents`; there is no second
   * transport to configure here.
   */
  revalidation?: SessionRevalidationOptions;
  /**
   * Injected for tests — the subproject lookup the rows' chips are read with
   * (`GET /operations/subprojects/by-sessions`, plan
   * `2026-11-08-subprojects-group-sessions-gates-and-plans-and-say-why-one-stalled`
   * Phase 6): batches of at most 200 session ids, asked when a session appears
   * and again when its answer comes due, on this console's own list poll. The
   * default is the shipped client.
   */
  lookupSubprojects?: SubprojectLookup;
}

export function SessionsConsole({
  hostnameFor,
  initialDevice,
  initialStatus,
  pollEnabled = true,
  fetcher,
  now,
  coordinationReaders,
  readOutput,
  listArtifacts,
  revalidation,
  lookupSubprojects,
}: SessionsConsoleProps) {
  const doFetch = fetcher ?? listConsolidatedSessions;

  // Two answers, kept apart: the whole list, and the closed sessions the Ended
  // tab asks for as well.
  const {
    answer: wholeList,
    error: wholeError,
    load: loadWhole,
  } = useNewestAnswer();
  const {
    answer: closedList,
    error: closedError,
    load: loadClosed,
    drop: dropClosed,
  } = useNewestAnswer();

  const [tab, setTab] = useState<StatusTab>(initialStatus ?? "all");
  // `query` is what is being typed; `appliedQuery` is what has been sent.
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  // Filters over rows already read. None is remembered between visits: a
  // filter nobody remembers setting silently hides rows.
  const [kinds, setKinds] = useState<string[]>([]);
  const [providers, setProviders] = useState<string[]>([]);
  const [machines, setMachines] = useState<string[]>([]);
  const [accounts, setAccounts] = useState<string[]>([]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [shownCount, setShownCount] = useState(PAGE_SIZE);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  // A pasted `Session-Id:` / `Session-Name:` line is reduced to its value.
  const normalizedQuery = useMemo(() => normalizeSessionQuery(query), [query]);

  useEffect(() => {
    const id = window.setTimeout(
      () => setAppliedQuery(normalizedQuery.query),
      QUERY_DEBOUNCE_MS
    );
    return () => window.clearTimeout(id);
  }, [normalizedQuery.query]);

  const onEnded = tab === "ended";
  // What is being asked now: an answer to an older question is dropped.
  const asking = JSON.stringify([initialDevice, appliedQuery]);
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;
  const askingRef = useRef(asking);
  askingRef.current = asking;

  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      const read = (status?: "closed") => async (): Promise<Answer> => ({
        payload: await doFetch({
          device: initialDevice,
          q: appliedQuery || undefined,
          status,
          signal,
        }),
        query: appliedQuery,
        device: initialDevice,
        at: new Date().toISOString(),
      });
      const wanted = () => !signal?.aborted && askingRef.current === asking;
      await Promise.all([
        loadWhole(read(), wanted),
        onEnded
          ? loadClosed(read("closed"), () => wanted() && onEndedRef.current)
          : null,
      ]);
    },
    [
      doFetch,
      initialDevice,
      appliedQuery,
      asking,
      onEnded,
      loadWhole,
      loadClosed,
    ]
  );

  // The one poll. Every read it issues carries the same abort signal, so
  // leaving the page or changing the question cancels the one in flight.
  useEffect(() => {
    const ctrl = new AbortController();
    void refresh(ctrl.signal);
    if (!pollEnabled) return () => ctrl.abort();

    let timer: number | null = null;
    const start = () => {
      if (timer !== null) return;
      timer = window.setInterval(
        () => void refresh(ctrl.signal),
        POLL_INTERVAL_MS
      );
    };
    const stop = () => {
      if (timer === null) return;
      window.clearInterval(timer);
      timer = null;
    };
    // A hidden tab stops the timer; coming back reads once at once.
    const onVisibilityChange = () => {
      if (document.hidden) {
        stop();
        return;
      }
      void refresh(ctrl.signal);
      start();
    };

    if (!document.hidden) start();
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      ctrl.abort();
      stop();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [refresh, pollEnabled]);

  // What the list is drawn from. Until the closed list for this search is
  // here, Ended shows what the whole list already holds.
  const current =
    onEnded &&
    closedList &&
    (wholeList === null || sameQuestion(closedList, wholeList))
      ? closedList
      : wholeList;
  const rows = useMemo(() => current?.payload.sessions ?? [], [current]);
  const wholeRows = useMemo(
    () => wholeList?.payload.sessions ?? [],
    [wholeList]
  );
  // The computer the rows on screen belong to — after a change of link that is
  // the old one until the new answer is in.
  const shownDevice = current ? current.device : initialDevice;
  const loaded = current !== null;
  const ceiling = useMemo(() => sessionsCeiling(current?.payload), [current]);
  const wholeCeiling = useMemo(
    () => sessionsCeiling(wholeList?.payload),
    [wholeList]
  );
  const withheld = current?.payload.withheld_by_filter ?? 0;
  const readFailed = wholeError !== null;
  const unknown = readIsUnknown(loaded, readFailed);

  const machineLabel = useCallback(
    (deviceId: string | null | undefined) =>
      deviceId
        ? (hostnameFor?.(deviceId) ?? `${String(deviceId).slice(0, 8)}…`)
        : null,
    [hostnameFor]
  );

  // ---- the Account cell (one derivation per row, shared with its filter) ----
  const accountCells = useMemo(() => {
    const ctx = { machineLabel, agentHalf: current?.payload.agent_half };
    const cells = new Map<ConsolidatedSessionRow, AccountCell>();
    for (const row of rows) cells.set(row, deriveAccountCell(row, ctx));
    return {
      of: (row: ConsolidatedSessionRow): AccountCell =>
        cells.get(row) ?? deriveAccountCell(row, ctx),
    };
  }, [rows, machineLabel, current]);

  // ---- the tabs --------------------------------------------------------------
  const wholeCounts = useMemo(
    () => (wholeList ? countGroups(wholeRows, now) : null),
    [wholeList, wholeRows, now]
  );
  const closedCounts = useMemo(
    () => (closedList ? countGroups(closedList.payload.sessions, now) : null),
    [closedList, now]
  );
  const wholeBasis = countBasis(wholeCeiling);
  const closedBasis = countBasis(sessionsCeiling(closedList?.payload));
  const tabIds: StatusTab[] = ["all", ...SESSION_GROUPS];
  const tabs: FilterTab<StatusTab>[] = tabIds
    .filter(
      (id) =>
        !TAB_ONLY_WHEN_FILLED.has(id) ||
        id === tab ||
        (wholeCounts?.[id] ?? 0) > 0
    )
    .map((id) => {
      // Ended counts the closed list once it is read: it reaches further back.
      const fromClosed =
        id === "ended" &&
        onEnded &&
        closedCounts !== null &&
        sameQuestion(closedList, wholeList);
      const count = (fromClosed ? closedCounts : wholeCounts)?.[id] ?? null;
      const basis = fromClosed ? closedBasis : wholeBasis;
      const cell =
        count === null
          ? { value: null, title: TAB_TITLE[id] }
          : fleetCount(count, basis, { title: TAB_TITLE[id], compact: true });
      return {
        id,
        label: TAB_LABEL[id],
        count: cell.value,
        title: cell.title,
        attention: id === "needs-you" && (count ?? 0) > 0,
      };
    });

  // ---- the filters -----------------------------------------------------------
  const tabRows = useMemo(
    () =>
      tab === "all"
        ? rows
        : rows.filter((r) => sessionGroup(r, { now }) === tab),
    [rows, tab, now]
  );
  const facets: Facet[] = useMemo(
    () => [
      {
        key: "machine",
        label: "computer",
        values: machines,
        set: setMachines,
        pick: (r) => (r.device_id ? String(r.device_id) : null),
        name: (v) => machineLabel(v) ?? v,
        maxVisible: 6,
        always: true,
      },
      {
        key: "account",
        label: "account",
        values: accounts,
        set: setAccounts,
        pick: (r) => accountFacetValue(accountCells.of(r)),
        name: (v) => (v === ACCOUNT_FACET_UNKNOWN ? "not known" : v),
        maxVisible: 6,
        always: true,
      },
      {
        key: "kind",
        label: "kind",
        values: kinds,
        set: setKinds,
        pick: (r) => r.session_kind ?? null,
        name: (v) => v.replace(/_/g, " "),
        maxVisible: 8,
        always: false,
      },
      {
        key: "provider",
        label: "provider",
        values: providers,
        set: setProviders,
        pick: (r) => r.provider ?? null,
        name: (v) => v,
        maxVisible: 8,
        always: false,
      },
    ],
    [machines, accounts, kinds, providers, machineLabel, accountCells]
  );
  const activeFacets = facets.filter((f) => f.values.length > 0);

  const visible = useMemo(() => {
    const active = facets.filter((f) => f.values.length > 0);
    return tabRows
      .filter((row) =>
        active.every((f) => {
          const value = f.pick(row);
          return value !== null && f.values.includes(value);
        })
      )
      .sort((a, b) => compareSessionRows(a, b, { now }));
  }, [tabRows, facets, now]);

  // A new question starts at the top of its list; a poll does not.
  const question = JSON.stringify([
    tab,
    appliedQuery,
    facets.map((f) => f.values),
  ]);
  useEffect(() => setShownCount(PAGE_SIZE), [question]);
  const shown = useMemo(
    () => visible.slice(0, shownCount),
    [visible, shownCount]
  );

  // The subproject of each row on screen, looked up in batches on the list's
  // own poll.
  const sessionKeys = useMemo(() => shown.map(subprojectKeyOf), [shown]);
  const { chipOf: subprojectOf } = useSubprojectsBySessions(
    sessionKeys,
    lookupSubprojects
  );
  const chipOf = useCallback(
    (row: ConsolidatedSessionRow): SubprojectChip => {
      const key = subprojectKeyOf(row);
      if (key !== null) return subprojectOf(key);
      // No id at all, and the agent half did not answer: whether this row HAS
      // a Claude Code session id is itself unknown — not "no subproject".
      return row.row_class === null
        ? { kind: "agent_unknown" }
        : { kind: "not_applicable" };
    },
    [subprojectOf]
  );

  const health = useMemo(
    () =>
      deriveSessionsHealth(wholeRows, {
        readUnknown: readIsUnknown(wholeList !== null, readFailed),
        loaded: wholeList !== null,
        referent: {
          query: wholeList?.query,
          machine: machineLabel(wholeList?.device),
        },
        ceiling: wholeCeiling,
        options: { now },
      }),
    [wholeRows, wholeList, readFailed, machineLabel, wholeCeiling, now]
  );

  const disclosure = loaded ? ceilingDisclosure(ceiling) : null;

  return (
    // `@container` makes the console take its column's width instead of its
    // longest row's, and is what the `@min-[…]` widths below ask about.
    <div className="@container space-y-3" data-ui-bridge-id="sessions.console">
      <div className="flex items-center gap-2">
        <SessionsStrip
          health={health}
          stale={readFailed && wholeList !== null}
          updated={relativeTime(wholeList?.at ?? null, {
            absent: "never",
            now,
          })}
        />
        <RefreshButton
          onRefresh={() => refresh()}
          label="Refresh sessions"
          title="Reads the list again"
          data-testid="sessions-console-refresh"
        />
      </div>

      <div className="flex items-center gap-2">
        <Input
          {...NAVIGATION_ONLY_PROPS}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Find a session"
          placeholder="Find a session by name or id"
          className="min-w-0 flex-1 @min-[48rem]:max-w-md"
          data-testid="sessions-console-query"
        />
        <Button
          {...NAVIGATION_ONLY_PROPS}
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => setFiltersOpen((open) => !open)}
          aria-expanded={filtersOpen}
          data-testid="sessions-console-filters-toggle"
        >
          {/* A wide console already shows computer and account. */}
          <span className="@min-[48rem]:hidden">Filters</span>
          <span className="hidden @min-[48rem]:inline">More filters</span>
          {activeFacets.length > 0 && (
            <span className="font-mono text-[11px]">{activeFacets.length}</span>
          )}
          <ChevronDown
            className={`h-3.5 w-3.5 transition-transform ${filtersOpen ? "rotate-180" : ""}`}
            aria-hidden
          />
        </Button>
      </div>
      {normalizedQuery.trailer && (
        <p
          className="text-xs text-muted-foreground"
          data-testid="sessions-console-query-trailer"
        >
          {normalizedQuery.query ? (
            <>
              Searching for{" "}
              <span className="font-mono break-all text-foreground/90">
                {normalizedQuery.query}
              </span>{" "}
              from the {normalizedQuery.trailer} line.
            </>
          ) : (
            <>
              Paste the whole {normalizedQuery.trailer} line to search for it.
            </>
          )}
        </p>
      )}

      {/* One scrolling line where it is narrow, so the rows stay in view. */}
      <FilterTabs
        tabs={tabs}
        active={tab}
        onChange={(next) => {
          setTab(next);
          // Not kept: it is not refreshed while another tab is open.
          if (next !== "ended") dropClosed();
        }}
        testIdPrefix="sessions-console-status"
        className="flex items-center gap-1 overflow-x-auto @min-[48rem]:flex-wrap"
      />

      <div
        className={`flex-col gap-1 ${
          filtersOpen || activeFacets.length > 0
            ? "flex"
            : "hidden @min-[48rem]:flex"
        }`}
      >
        {facets.map((f) => (
          <div
            key={f.key}
            className={
              filtersOpen
                ? undefined
                : f.always
                  ? "hidden @min-[48rem]:block"
                  : "hidden"
            }
          >
            <FilterChips
              label={f.label}
              options={facetOptions(rows, tabRows, f)}
              selected={f.values}
              onToggle={(v) => f.set(toggle(f.values, v))}
              onClear={() => f.set([])}
              maxVisible={f.maxVisible}
              hideWhenEmpty
              testIdPrefix={`sessions-console-${f.key}`}
            />
          </div>
        ))}
        {/* Says what is set even while the filters are closed. */}
        {loaded && activeFacets.length > 0 && (
          <p
            className="text-xs text-muted-foreground"
            data-testid="sessions-console-scope"
          >
            {visible.length} of {tabRows.length} shown —{" "}
            {activeFacets
              .map((f) => `${f.label}: ${f.values.map(f.name).join(", ")}`)
              .join("; ")}{" "}
            <button
              {...NAVIGATION_ONLY_PROPS}
              type="button"
              className="underline underline-offset-2"
              onClick={() => activeFacets.forEach((f) => f.set([]))}
              data-testid="sessions-console-clear-filters"
            >
              Clear
            </button>
          </p>
        )}
      </div>

      {shownDevice !== undefined && (
        <p
          className="text-xs text-muted-foreground"
          data-testid="sessions-console-device"
        >
          Only sessions on {machineLabel(shownDevice)}.{" "}
          <Link href="/sessions" className="underline underline-offset-2">
            Show every computer
          </Link>
        </p>
      )}
      {tab === "stopped" && (
        <p className="text-xs text-muted-foreground">
          Whether something is already continuing them is on{" "}
          <Link
            href="/admin/coord/unfinished"
            className="underline underline-offset-2"
            data-testid="sessions-console-unfinished-link"
          >
            Unfinished sessions
          </Link>
          .
        </p>
      )}
      {withheld > 0 && (
        <WithheldNote
          count={withheld}
          // All has the same computer filter, so it would hide them too.
          underAll={shownDevice === undefined}
          testId="sessions-console-withheld"
        />
      )}
      {onEnded && closedError && (
        <p
          className="text-xs text-amber-300/90"
          data-testid="sessions-console-closed-failed"
        >
          Older ended sessions could not be read just now.
        </p>
      )}

      <RecordList
        items={shown}
        itemKey={(r, i) => r.id || `row-${i}`}
        // A failed first read is not "still loading": the empty slot says so.
        loaded={loaded || readFailed}
        expandedKey={expandedKey}
        onExpandedKeyChange={setExpandedKey}
        empty={
          <EmptyState
            unknown={unknown}
            error={wholeError}
            narrowed={
              tab !== "all" ||
              (current?.query ?? "") !== "" ||
              current?.device !== undefined ||
              activeFacets.length > 0
            }
          />
        }
        renderRow={(row, ctx) => (
          <SessionConsoleRow
            row={row}
            account={accountCells.of(row)}
            subproject={chipOf(row)}
            expanded={ctx.expanded}
            onToggle={ctx.onToggle}
            rowKey={ctx.rowKey}
            machineLabel={machineLabel}
            lifecycleHalf={ceiling.lifecycle}
            now={now}
            coordinationReaders={coordinationReaders}
            readOutput={readOutput}
            listArtifacts={listArtifacts}
            revalidation={revalidation}
          />
        )}
      />

      {visible.length > shown.length && (
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span data-testid="sessions-console-page">
            {shown.length} of {visible.length} shown
          </span>
          <Button
            {...NAVIGATION_ONLY_PROPS}
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setShownCount((n) => n + PAGE_SIZE)}
            data-testid="sessions-console-more"
          >
            Show {Math.min(PAGE_SIZE, visible.length - shown.length)} more
          </Button>
        </div>
      )}
      {disclosure && (
        <p
          className="text-xs text-muted-foreground"
          data-testid="sessions-console-truncated"
        >
          {disclosure}
        </p>
      )}
      <ListComposition payload={current?.payload ?? null} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// The strip, and how the list was put together
// ---------------------------------------------------------------------------

/**
 * The verdict. `HealthStrip` where there is something to act on or a read
 * failed; the same line without its light otherwise, because "nothing in this
 * list needs you" is neither an alarm nor an all-clear for the whole fleet.
 */
function SessionsStrip({
  health,
  stale,
  updated,
}: {
  health: SessionsHealth;
  stale: boolean;
  updated: string;
}) {
  const detail = (
    <>
      {health.detail && <>{health.detail} · </>}
      <Link
        href="/admin/coord/questions"
        className="underline underline-offset-2"
        data-testid="sessions-console-questions-link"
      >
        Questions for you
      </Link>
      {stale && (
        <span
          className="text-amber-300/90"
          data-testid="sessions-console-stale"
        >
          {" "}
          · the last refresh failed, so this is from {updated}
        </span>
      )}
    </>
  );
  if (health.level !== "neutral") {
    return (
      <HealthStrip
        level={health.level}
        headline={health.headline}
        detail={detail}
        className="min-w-0 flex-1"
        data-testid="sessions-console-health"
      />
    );
  }
  return (
    <div
      role="status"
      className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border bg-card/30 px-4 py-2.5"
      data-testid="sessions-console-health"
      data-health-level="neutral"
    >
      <span className="text-[13px] font-semibold text-foreground">
        {health.headline}
      </span>
      <span className="text-xs text-muted-foreground">{detail}</span>
    </div>
  );
}

/** How many rows came from where — for when the list looks wrong. */
function ListComposition({
  payload,
}: {
  payload: ConsolidatedSessionsResponse | null;
}) {
  if (!payload) return null;
  const rows = payload.sessions;
  const ceiling = sessionsCeiling(payload);
  const of = (cls: ConsolidatedSessionRow["row_class"]) =>
    rows.filter((r) => (r.row_class ?? null) === cls).length;
  const stats: Stat[] = [
    {
      key: "rows",
      label: "sessions ",
      ...fleetCount(rows.length, countBasis(ceiling)),
    },
    {
      key: "linked",
      label: "in both records ",
      ...linkedCount(
        of("linked"),
        ceiling,
        "the session's own record and its agent record were both found",
        of(null)
      ),
    },
    {
      key: "lifecycle",
      label: "no agent ",
      ...lifecycleOnlyCount(
        of("lifecycle_only"),
        ceiling,
        "no agent id, so there is no transcript or history to find"
      ),
    },
    {
      key: "agent",
      label: "agent record only ",
      ...agentOnlyStat(of("agent_only"), ceiling),
    },
    {
      key: "unresolved",
      label: "agent record not found ",
      value: of(null),
      title:
        "the session's own record was read, but not its agent record, so its account is not known",
    },
  ];
  return (
    <details className="text-xs text-muted-foreground">
      <summary
        className="w-fit cursor-pointer"
        data-testid="sessions-console-composition"
      >
        How complete is this list?
      </summary>
      <StatCluster
        stats={stats}
        className="mt-2 flex flex-wrap items-center gap-2"
        data-testid="sessions-console-stats"
      />
    </details>
  );
}

// ---------------------------------------------------------------------------
// One row
// ---------------------------------------------------------------------------

function SessionConsoleRow({
  row,
  account,
  subproject,
  expanded,
  onToggle,
  rowKey,
  machineLabel,
  lifecycleHalf,
  now,
  coordinationReaders,
  readOutput,
  listArtifacts,
  revalidation,
}: {
  row: ConsolidatedSessionRow;
  /** The row's Account cell — derived once in the console, shared with the facet. */
  account: AccountCell;
  /** The row's subproject, from the page's batched lookup. */
  subproject: SubprojectChip;
  expanded: boolean;
  onToggle: () => void;
  rowKey: string;
  machineLabel: MachineLabel;
  /** The lifecycle half's extent — what an `agent_only` row was compared against. */
  lifecycleHalf: HalfExtent;
  now?: number;
  coordinationReaders?: CoordinationReaders;
  readOutput?: OutputReader;
  listArtifacts?: ArtifactLister;
  revalidation?: SessionRevalidationOptions;
}) {
  const status = deriveSessionStatus(row, { now });
  const name = sessionName(row);

  // Both transcript stores, probed only while the row is open.
  const stores = useTranscriptStores({
    liveSessionId: row.id,
    sessionClosed: status.kind === "ended",
    claudeSessionId: agentSessionId(row),
    coordSessionId: hasLifecycleHalf(row) === true ? row.id : null,
    liveApplicable: hasAgentHalf(row),
    enabled: expanded,
    read: readOutput,
    list: listArtifacts,
  });

  // Open ⇒ read once, then follow THIS session's SSE stream. No timer: the
  // console's single 10s poll refreshes the list, and a second one here would
  // race it for the same rows (Phase 4).
  const coordination = useSessionCoordination(
    row.id,
    expanded,
    coordinationReaders ?? {},
    revalidation ?? {}
  );

  return (
    <RecordRow
      // The computer, not the id: it tells an operator something, and the id
      // is in the name's tooltip and in the open row.
      identity={
        <span
          className="block max-w-[9rem] truncate @min-[36rem]/record-row:min-w-[4.25rem]"
          title={machineTitle(row)}
          data-testid="sessions-console-row-machine"
        >
          <MachineValue row={row} machineLabel={machineLabel} />
        </span>
      }
      // Narrow: the name takes a line of its own above the rest. Beside the
      // computer, the state and the time a phone leaves it some 30 px.
      className="@max-[36rem]/record-row:[&>button]:flex-wrap @max-[36rem]/record-row:[&>button]:gap-y-1 @max-[36rem]/record-row:[&>button>.grow]:order-first @max-[36rem]/record-row:[&>button>.grow]:basis-[calc(100%-2rem)] @max-[36rem]/record-row:[&>button>svg]:-order-1"
      rowKey={rowKey}
      attention={status.attention}
      expanded={expanded}
      onToggle={onToggle}
      data-testid="sessions-console-row"
      label={
        <span className="flex items-baseline gap-3 min-w-0">
          <span
            className="truncate min-w-0 flex-1"
            title={`${name}\n${row.id}`}
            data-testid="sessions-console-row-purpose"
          >
            {name}
          </span>
          <span
            className="hidden @min-[92rem]:inline shrink-0 w-40 truncate text-xs text-muted-foreground"
            data-testid="sessions-console-row-subproject"
          >
            <SubprojectChipText chip={subproject} />
          </span>
        </span>
      }
      status={
        <>
          <span
            className="min-w-0 max-w-[6rem] @min-[60rem]/record-row:w-28 @min-[60rem]/record-row:max-w-none shrink-0 truncate text-xs"
            title={account.title}
            data-testid="sessions-console-row-account"
            data-account-state={accountState(account)}
          >
            <RowAccount account={account} />
          </span>
          <StatusBadge status={status} palette={SESSION_STATUS_PALETTE} />
        </>
      }
      // Only where it adds to the badge: what is wanted, or that the work was
      // left. The open row gives every reason.
      reason={
        status.kind === "needs-you" ||
        status.kind === "unknown" ||
        (status.kind === "ended" && sessionGroup(row, { now }) === "stopped")
          ? status.reason
          : undefined
      }
      time={
        <RowTime
          at={rowTimestamp(row)}
          verb="Last heard from"
          absent={{ label: "–", title: "no time was recorded" }}
        />
      }
    >
      {/* R5 / D3: the detail expands IN PLACE, sharing this row's border.
          It names every identity column a narrow console hides, so it gets
          the same account cell and machine label the columns render. */}
      <SessionRowExpansion
        row={row}
        account={account}
        machineLabel={machineLabel}
        lifecycleHalf={lifecycleHalf}
        coordination={coordination}
        stores={stores}
        now={now}
        subproject={subproject}
      />
    </RecordRow>
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * The Claude Code session id a row's subproject is looked up by: the agent
 * half's id, else the lifecycle half's bridge column — so a row whose agent
 * half did not answer is still looked up when its lifecycle half names the
 * session. `null` when neither does.
 */
function subprojectKeyOf(row: ConsolidatedSessionRow): string | null {
  return agentSessionId(row) ?? row.claude_code_session_id ?? null;
}

/** The account in a line: a label, or a dash whose tooltip says why not. */
function RowAccount({ account }: { account: AccountCell }) {
  if (account.kind === "fact" && account.state === "unknown") {
    return (
      <span className="text-muted-foreground/70">
        –<span className="sr-only"> account not known</span>
      </span>
    );
  }
  return <AccountValue account={account} />;
}

/** Nothing to list: not read, nothing matches, or nothing there. */
function EmptyState({
  unknown,
  error,
  narrowed,
}: {
  unknown: boolean;
  error: string | null;
  narrowed: boolean;
}) {
  if (unknown) {
    return (
      <div
        className="py-10 text-center text-sm text-muted-foreground"
        data-testid="sessions-console-unknown-state"
      >
        <p className="font-medium">Sessions could not be read</p>
        <p className="text-xs mt-1 max-w-md mx-auto break-words">
          {error ?? "There was no answer."} There may still be sessions.
        </p>
      </div>
    );
  }
  return (
    <p
      className="py-10 text-center text-sm text-muted-foreground"
      data-testid="sessions-console-empty"
    >
      {narrowed
        ? "No session here. Try another tab, or clear the search or a filter."
        : "No sessions yet. Start one from any runner and it appears here."}
    </p>
  );
}

/**
 * Sessions a server filter hid because their two records disagree. Without
 * this they would vanish from a narrowed tab with nothing said.
 */
function WithheldNote({
  count,
  underAll,
  testId,
}: {
  count: number;
  underAll: boolean;
  testId: string;
}) {
  return (
    <p className="text-xs text-amber-300/90" data-testid={testId}>
      {count} more {count === 1 ? "session is" : "sessions are"} not shown here:
      two records of {count === 1 ? "it" : "them"} disagree on the state or the
      computer.{underAll && " Look under All."}
    </p>
  );
}

/** What a runner calls a session it knows no purpose for. */
const PLACEHOLDER_PURPOSE = "Claude Code session (transcript bind)";

/** The row's name: its declared purpose, else what identifies it. */
function sessionName(row: ConsolidatedSessionRow): string {
  const intent = row.intent;
  if (intent && typeof intent === "object" && "purpose" in intent) {
    const purpose = (intent as { purpose?: unknown }).purpose;
    if (
      typeof purpose === "string" &&
      purpose.trim() &&
      purpose.trim() !== PLACEHOLDER_PURPOSE
    ) {
      return purpose.trim();
    }
  }
  const agentName = row.agent_session?.name ?? row.agent_session?.derived_name;
  if (agentName) return agentName;
  if (row.repo) return row.branch ? `${row.repo} @ ${row.branch}` : row.repo;
  return `Unnamed session ${row.id.slice(0, 8)}`;
}

/** One filter over rows already read. */
interface Facet {
  key: string;
  label: string;
  values: string[];
  set: (values: string[]) => void;
  pick: (row: ConsolidatedSessionRow) => string | null;
  name: (value: string) => string;
  maxVisible: number;
  /** Shown on a wide console without opening "More filters". */
  always: boolean;
}

/**
 * A filter's choices: every value in the list, so none disappears when the tab
 * changes, counted over the rows of the open tab. Most used first; "not known"
 * last, since it is not a value.
 */
function facetOptions(
  rows: ConsolidatedSessionRow[],
  tabRows: ConsolidatedSessionRow[],
  facet: Facet
): FilterChipOption<string>[] {
  const counts = new Map<string, number>();
  for (const value of facet.values) counts.set(value, 0);
  for (const row of rows) {
    const value = facet.pick(row);
    if (value) counts.set(value, 0);
  }
  for (const row of tabRows) {
    const value = facet.pick(row);
    if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  const last = (value: string) => (value === ACCOUNT_FACET_UNKNOWN ? 1 : 0);
  return [...counts.entries()]
    .sort(
      ([a, na], [b, nb]) => last(a) - last(b) || nb - na || a.localeCompare(b)
    )
    .map(([value, count]) => ({
      value,
      label: facet.name(value),
      count,
      testId:
        value === ACCOUNT_FACET_UNKNOWN
          ? "sessions-console-account-unknown"
          : undefined,
    }));
}

function countGroups(
  rows: ConsolidatedSessionRow[],
  now: number | undefined
): Record<StatusTab, number> {
  const counts = Object.fromEntries(
    ["all", ...SESSION_GROUPS].map((id) => [id, 0])
  ) as Record<StatusTab, number>;
  counts.all = rows.length;
  for (const row of rows) counts[sessionGroup(row, { now })] += 1;
  return counts;
}

function toggle(selected: string[], value: string): string[] {
  return selected.includes(value)
    ? selected.filter((v) => v !== value)
    : [...selected, value];
}
