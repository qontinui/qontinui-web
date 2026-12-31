"use client";

/**
 * Where report blocks get their data, and which stop they show (plan
 * `2026-11-07-interactive-stakeholder-reports-in-the-project-overview` D2,
 * D10).
 *
 * ## Report blocks never fetch
 *
 * A report block reads its report from this context and nothing else, so the
 * same component serves every surface that can supply a report's view:
 *
 * - **in the app**, {@link ReportSourceBoundary} (mounted by `MarkdownView`)
 *   loads a report a block names — `report: <slug>` — from the overview's own
 *   reads: the `reports` list filtered by slug, then
 *   `GET /reports/{id}/view`. One boundary per rendered document, so every
 *   block naming the same report shares one read;
 * - **a page that already holds the view** — the Reports section's report
 *   page, or the public share's frozen document — mounts
 *   {@link ReportProvider} with it, which binds that report: a report block
 *   inside it needs no `report:` line (D3 "Binding").
 *
 * A report the project does not have is `missing`, and is said as "No report
 * named `<slug>` in this project". A list the store answered without being
 * able to see its data (`degraded`) is NOT missing — it is a failure to read,
 * since an empty list there means "cannot see", not "none".
 *
 * ## The selected stop lives in the URL
 *
 * Choosing a stop on a `report-timeline` drives every other block of that
 * report on the page. The selection is the URL's `?at.<slug>=<seq>` — one key
 * PER REPORT, so two reports embedded in one document never fight over one
 * key — read through one store every block subscribes to, so all of a
 * report's blocks on the page agree whichever source each was rendered under.
 * No key, or one naming a stop this view does not show, selects the newest
 * stop. The stop it is compared with is the one before it in time order,
 * as the server computed its changes (D10: v1 compares each stop with the
 * previous one).
 *
 * The URL is written with `history.replaceState`, forwarding the history
 * state Next.js put there, so Next takes it for the native call it is and
 * does not navigate (see `admin/coord/onboarding-status/page.tsx`).
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  ResourceError,
  fetchReportView,
  listResource,
  type RequestOptions,
} from "@/components/overview/editing/api";
import {
  requirePin,
  useOptionalOverviewView,
} from "@/components/overview/view-context";
import type { components } from "@/lib/api-client/generated-types";
import type { ProjectPin } from "@/services/http-client";

type Schemas = components["schemas"];

export type ReportView = Schemas["ReportView"];
/**
 * A report as the view serves it. Named through the view, not as
 * `Schemas["ReportRead"]`: another backend model is also called `ReportRead`,
 * and once both are in one OpenAPI document FastAPI qualifies both names by
 * module, so that key stops existing.
 */
export type ReportRead = ReportView["report"];
export type ViewSnapshot = Schemas["ViewSnapshot"];
export type SnapshotDoc = Schemas["ReportSnapshotDoc"];
export type SnapshotChanges = Schemas["SnapshotChanges"];
export type WithheldEntry = Schemas["WithheldEntry"];

const NO_PROJECT =
  "This page doesn't say which project it shows, so its reports can't be read.";

/** The project on screen. A page that names none reads no report — asking
 *  anyway would answer for whatever project the browser last selected — but
 *  can still show the ones it was given ({@link ReportProvider}). */
function useProject(): ProjectOnScreen {
  const view = useOptionalOverviewView();
  const tenant = view ? requirePin(view)?.tenant : undefined;
  const pin = useMemo(
    () => (tenant === undefined ? undefined : { tenant }),
    [tenant]
  );
  if (!view) return { id: null, loading: false, error: NO_PROJECT, pin };
  return {
    id: tenant ?? view.projectId,
    // Held for any other reason reads as still loading: nothing is asked yet.
    loading: view.loading || (view.hold && view.loadError === null),
    error: view.loadError,
    pin,
  };
}

/**
 * Reads hold while the project list loads and while it has failed, as
 * `useOverviewProject` holds every other overview read: before it resolves
 * the active project can be a stale one, and after it fails the server would
 * answer for a project the page cannot name.
 */
interface ProjectOnScreen {
  id: string | null;
  loading: boolean;
  /** Why the project list could not be read. */
  error: string | null;
  /** The project a read must name, in a view that pins one. */
  pin: ProjectPin | undefined;
}

/** A report that could not be read. */
export interface ReportFailure {
  state: "error";
  message: string;
  /** The answer's HTTP status, when there was an answer. */
  httpStatus?: number;
  /** Reading this report again cannot help: the reader may not open it, or
   *  something else failed first. */
  final?: boolean;
}

/** One report, as a source holds it. */
export type ReportLoad =
  | { state: "loading" }
  | ReportFailure
  | { state: "missing" }
  | { state: "ready"; view: ReportView };

interface ReportSource {
  get(slug: string): ReportLoad;
  /** Ask for a report; idempotent. */
  request(slug: string): void;
  /** Ask again for a report whose load failed. */
  retry(slug: string): Promise<void>;
}

const LOADING: ReportLoad = { state: "loading" };
const MISSING: ReportLoad = { state: "missing" };

const SourceContext = createContext<ReportSource | null>(null);

/**
 * The ordinals of one document's report blocks, per UI Bridge id: each live
 * block holds the lowest number no other live block with that id holds, and
 * gives it back when it unmounts. One registry serves every document under one
 * source: the `ReportProvider` above them, or the single `MarkdownView` when
 * there is none. Two documents with no provider above them are separate
 * registries and do not know of each other.
 */
interface InstanceRegistry {
  claim: (base: string) => number;
  release: (base: string, ordinal: number) => void;
}
const InstanceContext = createContext<InstanceRegistry | null>(null);

function createRegistry(): InstanceRegistry {
  const held = new Map<string, Set<number>>();
  return {
    claim: (base) => {
      const mine = held.get(base) ?? new Set<number>();
      held.set(base, mine);
      let n = 1;
      while (mine.has(n)) n += 1;
      mine.add(n);
      return n;
    },
    release: (base, ordinal) => {
      held.get(base)?.delete(ordinal);
    },
  };
}

/** Supplies the block registry, unless one above already does. */
function WithInstances({ children }: { children: ReactNode }) {
  const enclosing = useContext(InstanceContext);
  const [registry] = useState(createRegistry);
  if (enclosing) return <>{children}</>;
  return (
    <InstanceContext.Provider value={registry}>
      {children}
    </InstanceContext.Provider>
  );
}

/**
 * The UI Bridge id of one report block, and whether it is settled.
 *
 * `base` for the block that holds ordinal 1, `base#2`, `base#3`, ... for the
 * others, so identical blocks sharing a registry never share an id however a
 * live edit inserts or removes one. Ordinals are claimed in mount order, which
 * is not necessarily document order. The ordinal is claimed when the block
 * mounts (a layout
 * effect, so before paint and not in a render that may be discarded or run
 * twice) and released when it unmounts. Until it is claimed the id is `base`
 * and `settled` is false: a caller that registers the id with the UI Bridge
 * waits for `settled`.
 */
export function useBlockIdState(base: string): {
  id: string;
  settled: boolean;
} {
  const registry = useContext(InstanceContext);
  const [claim, setClaim] = useState<{
    base: string;
    ordinal: number;
  } | null>(null);
  useLayoutEffect(() => {
    if (!registry) return;
    const ordinal = registry.claim(base);
    setClaim({ base, ordinal });
    return () => registry.release(base, ordinal);
  }, [registry, base]);
  const mine = registry === null ? 1 : claim?.base === base ? claim.ordinal : 0;
  return {
    id: mine > 1 ? `${base}#${mine}` : base,
    settled: mine > 0,
  };
}

const BindingContext = createContext<string | null>(null);

/** A failed read of a report, as every source says it. */
export function failureOf(err: unknown): ReportFailure {
  const message = err instanceof Error ? err.message : String(err);
  return err instanceof ResourceError
    ? {
        state: "error",
        message,
        httpStatus: err.status,
        final: err.status === 403,
      }
    : { state: "error", message };
}

/** A report by its slug, from the overview's own reads. */
export async function loadReportBySlug(
  slug: string,
  { pin }: RequestOptions = {}
): Promise<ReportLoad> {
  const list = await listResource<ReportRead>("reports", { slug }, { pin });
  const report = list.items.find((r) => r.slug === slug);
  if (report) {
    return {
      state: "ready",
      view: await fetchReportView<ReportView>(report.id, { pin }),
    };
  }
  // The store answered but cannot see its data: "none" would be a guess.
  if (list.degraded) return { state: "error", message: list.degraded };
  return MISSING;
}

/**
 * Reports loaded on demand, each once per visit to a project.
 *
 * Everything held belongs to the VISIT it was asked under. The document is not
 * remounted when the project changes, so a report loaded for project A must
 * never be served as project B's, a load still in flight for A must not land
 * under B, and coming back to A (A, B, A) is a new visit that reads afresh:
 * a late answer from the first visit is dropped. A visit is a counter adjusted
 * while rendering, the way `useSchedule` drops a project's data: nothing is
 * mutated in a render, so a render React discards leaves no trace. A load that
 * FAILS is forgotten (`retry`, or the next block that asks, reads it again); a
 * success stays.
 */
interface HeldLoads {
  visit: number;
  loads: Record<string, ReportLoad>;
}

/**
 * The held loads after `load` for `slug` lands from visit `mine`. An answer
 * from an older visit than the one already held is dropped, judged on the
 * state itself rather than on anything an effect updates later, so a late
 * answer can never overwrite a newer visit's loads.
 */
export function landLoad(
  prev: HeldLoads,
  mine: number,
  slug: string,
  load: ReportLoad
): HeldLoads {
  if (prev.visit > mine) return prev;
  return {
    visit: mine,
    loads: { ...(prev.visit === mine ? prev.loads : {}), [slug]: load },
  };
}

function useLoadedReports({
  id: projectId,
  loading,
  error,
  pin,
}: ProjectOnScreen) {
  const hold = loading || error !== null;
  const [visit, setVisit] = useState({ project: projectId, n: 0 });
  if (visit.project !== projectId) {
    setVisit({ project: projectId, n: visit.n + 1 });
  }
  const [held, setHeld] = useState<HeldLoads>({ visit: visit.n, loads: {} });
  const asked = useRef(new Map<number, Set<string>>());
  const live = useRef(true);
  useEffect(() => {
    for (const old of [...asked.current.keys()]) {
      if (old < visit.n) asked.current.delete(old);
    }
  }, [visit.n]);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const mine = visit.n;
  const start = useCallback(
    (slug: string): Promise<void> => {
      if (hold) return Promise.resolve();
      const set = asked.current.get(mine) ?? new Set<string>();
      asked.current.set(mine, set);
      if (set.has(slug)) return Promise.resolve();
      set.add(slug);
      const land = (load: ReportLoad) => {
        if (!live.current) return;
        if (load.state === "error") set.delete(slug);
        setHeld((prev) => landLoad(prev, mine, slug, load));
      };
      return loadReportBySlug(slug, { pin }).then(land, (err: unknown) =>
        land(failureOf(err))
      );
    },
    [mine, hold, pin]
  );
  const request = useCallback(
    (slug: string) => {
      void start(slug);
    },
    [start]
  );
  const retry = useCallback(
    (slug: string): Promise<void> => {
      asked.current.get(mine)?.delete(slug);
      return start(slug);
    },
    [mine, start]
  );
  const loads = held.visit === mine ? held.loads : NO_LOADS;
  const get = useCallback(
    (slug: string): ReportLoad => {
      if (error !== null)
        return { state: "error", message: error, final: true };
      return loads[slug] ?? LOADING;
    },
    [loads, error]
  );
  return { get, request, retry };
}

const NO_LOADS: Record<string, ReportLoad> = {};

function InAppReportSource({ children }: { children: ReactNode }) {
  const { get, request, retry } = useLoadedReports(useProject());
  const source = useMemo<ReportSource>(
    () => ({ get, request, retry }),
    [get, request, retry]
  );
  return (
    <SourceContext.Provider value={source}>{children}</SourceContext.Provider>
  );
}

/**
 * Gives the blocks below it a way to load the reports they name, unless a
 * source above already does. `MarkdownView` mounts one per document.
 */
export function ReportSourceBoundary({ children }: { children: ReactNode }) {
  const enclosing = useContext(SourceContext);
  if (enclosing) return <>{children}</>;
  return (
    <WithInstances>
      <InAppReportSource>{children}</InAppReportSource>
    </WithInstances>
  );
}

/**
 * Supplies reports whose views a page already holds, and binds one of them:
 * a report block below names it by default.
 *
 * - `bound` defaults to the only view's slug, and to none when there are
 *   several (each block then names its report).
 * - A report not among `views` is loaded as the in-app source would — unless
 *   `fetchOthers` is false (a public page, which reads nothing live), where
 *   it is `missing`.
 */
export function ReportProvider({
  views,
  bound,
  fetchOthers = true,
  owned,
  children,
}: {
  views: readonly ReportView[];
  bound?: string | null;
  fetchOthers?: boolean;
  /**
   * A report the page itself reads, whose view is not (or is no longer) among
   * `views`: its state is the page's, so the provider never loads that slug on
   * its own and never falls back to an older load of it. `retry` reads it
   * again.
   */
  owned?: {
    slug: string;
    load: Exclude<ReportLoad, { state: "ready" }>;
    retry: () => Promise<void>;
  };
  children: ReactNode;
}) {
  const enclosing = useContext(SourceContext);
  const own = useLoadedReports(useProject());
  const known = useMemo(
    () => new Map(views.map((v) => [v.report.slug, v] as const)),
    [views]
  );
  const { get: getOwn, request: requestOwn, retry: retryOwn } = own;
  // A block asks again whenever `request` changes, so it changes only with
  // what decides who reads a slug, never because a load landed: a read that
  // fails lands too, and would be asked for again without end. A slug holds no
  // space, so the joined list names the reports the page answers for exactly,
  // whether it holds their view yet or not.
  const answeredHere = [
    ...new Set([...known.keys(), ...(owned ? [owned.slug] : [])]),
  ]
    .sort()
    .join(" ");
  const requestOther = enclosing ? enclosing.request : requestOwn;
  const request = useCallback(
    (slug: string) => {
      if (fetchOthers && !answeredHere.split(" ").includes(slug))
        requestOther(slug);
    },
    [answeredHere, fetchOthers, requestOther]
  );
  const source = useMemo<ReportSource>(
    () => ({
      get: (slug) => {
        const view = known.get(slug);
        if (view) return { state: "ready", view };
        if (owned?.slug === slug) return owned.load;
        if (!fetchOthers) return MISSING;
        if (enclosing) return enclosing.get(slug);
        return getOwn(slug);
      },
      request,
      retry: (slug) => {
        if (owned?.slug === slug) return owned.retry();
        if (known.has(slug) || !fetchOthers) return Promise.resolve();
        return enclosing ? enclosing.retry(slug) : retryOwn(slug);
      },
    }),
    [known, owned, fetchOthers, enclosing, getOwn, request, retryOwn]
  );
  const binding =
    bound !== undefined
      ? bound
      : views.length === 1
        ? views[0]!.report.slug
        : null;
  return (
    <WithInstances>
      <SourceContext.Provider value={source}>
        <BindingContext.Provider value={binding}>
          {children}
        </BindingContext.Provider>
      </SourceContext.Provider>
    </WithInstances>
  );
}

/** The report this part of the page is bound to, if any (D3 "Binding"). */
export function useBoundReport(): string | null {
  return useContext(BindingContext);
}

// ---------------------------------------------------------------------------
// The selected stop: `?at.<slug>=<seq>`
// ---------------------------------------------------------------------------

/** The URL key holding a report's selected stop. */
export function stopParamKey(slug: string): string {
  return `at.${slug}`;
}

const stopListeners = new Set<() => void>();

function subscribeStops(listener: () => void): () => void {
  stopListeners.add(listener);
  window.addEventListener("popstate", listener);
  return () => {
    stopListeners.delete(listener);
    window.removeEventListener("popstate", listener);
  };
}

function readStopParam(slug: string): number | null {
  if (typeof window === "undefined") return null;
  const raw = new URLSearchParams(window.location.search).get(
    stopParamKey(slug)
  );
  return raw !== null && /^[1-9][0-9]{0,9}$/.test(raw) ? Number(raw) : null;
}

function writeStopParam(slug: string, seq: number): void {
  const url = new URL(window.location.href);
  url.searchParams.set(stopParamKey(slug), String(seq));
  window.history.replaceState(window.history.state, "", url.toString());
  for (const listener of [...stopListeners]) listener();
}

function useStopParam(slug: string): [number | null, (seq: number) => void] {
  const getSnapshot = useCallback(() => readStopParam(slug), [slug]);
  const value = useSyncExternalStore(subscribeStops, getSnapshot, () => null);
  const set = useCallback((seq: number) => writeStopParam(slug, seq), [slug]);
  return [value, set];
}

// ---------------------------------------------------------------------------
// What a report block reads
// ---------------------------------------------------------------------------

export interface ReadyReport {
  slug: string;
  view: ReportView;
  /** The stops shown, oldest first, in the server's `(as_of, seq)` order. */
  stops: readonly ViewSnapshot[];
  /** The stop on screen: the URL's, else the newest; null with no stops. */
  selected: ViewSnapshot | null;
  /** The stop `selected` is compared with; null for the first stop. */
  comparedSeq: number | null;
  /** That stop, when this view shows it (a truncated page may not). */
  compared: ViewSnapshot | null;
  /** The URL named this stop, but the view does not show it. */
  unmatchedSeq: number | null;
  select: (seq: number) => void;
}

export type ReportState =
  | { status: "loading"; slug: string }
  | {
      status: "error";
      slug: string;
      message: string;
      httpStatus?: number;
      /** Read again; settles once the read has landed. Null when reading
       *  again cannot help. */
      retry: (() => Promise<void>) | null;
    }
  | { status: "missing"; slug: string }
  | ({ status: "ready" } & ReadyReport);

/** A report and its selected stop, as every report block reads them. */
export function useReport(slug: string): ReportState {
  const source = useContext(SourceContext);
  if (source === null) {
    throw new Error(
      "useReport needs a report source: render report blocks through MarkdownView, or inside ReportProvider"
    );
  }
  const { request, retry: retryRead } = source;
  useEffect(() => request(slug), [request, slug]);
  const [param, setParam] = useStopParam(slug);
  const load = source.get(slug);
  return useMemo<ReportState>(() => {
    if (load.state === "loading") return { status: "loading", slug };
    if (load.state === "missing") return { status: "missing", slug };
    if (load.state === "error") {
      return {
        status: "error",
        slug,
        message: load.message,
        httpStatus: load.httpStatus,
        retry: load.final ? null : () => retryRead(slug),
      };
    }
    const stops = load.view.snapshots;
    const pinned =
      param === null ? null : (stops.find((s) => s.seq === param) ?? null);
    const selected = pinned ?? stops[stops.length - 1] ?? null;
    const comparedSeq = selected?.changes_since_previous?.previous_seq ?? null;
    return {
      status: "ready",
      slug,
      view: load.view,
      stops,
      selected,
      comparedSeq,
      compared:
        comparedSeq === null
          ? null
          : (stops.find((s) => s.seq === comparedSeq) ?? null),
      unmatchedSeq: param !== null && pinned === null ? param : null,
      select: setParam,
    };
  }, [load, slug, param, setParam, retryRead]);
}

// ---------------------------------------------------------------------------
// Reading a stop's document
// ---------------------------------------------------------------------------

/**
 * The entry of `table` named by `id`, or undefined. A column id is served
 * text, so a name an object inherits (`constructor`, `toString`) must not
 * resolve to a function: only an own entry counts.
 */
export function ownEntry<T>(
  table: Readonly<Record<string, T>>,
  id: string
): T | undefined {
  return Object.hasOwn(table, id) ? table[id] : undefined;
}

/**
 * A stop's `report-snapshot/v1` document. The server validated it against
 * the contract before serving it; this only confirms the shape the blocks
 * read, so a document that is not one renders as unreadable, never as empty.
 */
export function snapshotDoc(
  snapshot: ViewSnapshot | null | undefined
): SnapshotDoc | null {
  const d = snapshot?.data as Partial<SnapshotDoc> | undefined;
  if (!d || d.schema !== "report-snapshot/v1") return null;
  const lists = [d.tables, d.figures, d.items, d.groups, d.notes];
  if (!lists.every(Array.isArray)) return null;
  if (!d.method || typeof d.method !== "object") return null;
  return d as SnapshotDoc;
}

/** The stops the server withheld whole: listed in `withheld`, not shown. */
export function stopsWithheldWhole(view: ReportView): number[] {
  const shown = new Set(view.snapshots.map((s) => s.seq));
  return [
    ...new Set(
      view.withheld.filter((w) => !shown.has(w.seq)).map((w) => w.seq)
    ),
  ];
}
