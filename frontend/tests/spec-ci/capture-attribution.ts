/**
 * Whose finding is it? Attribution for the entries Spec CI's page listeners
 * capture (capture-listeners.ts): same-origin 5xx responses and critical
 * console errors.
 *
 * The harness drives one page through every spec and crawl route, so an entry
 * can be ISSUED by one page and DELIVERED while a later one is current. Two
 * mechanisms send it back to the page that caused it:
 *
 * - {@link createIssuingContextTracker} decides which spec or route an entry is
 *   STAMPED with: the one whose document issued it, even when the harness has
 *   already switched its context to the next route.
 * - {@link createSinkAttribution} decides who JUDGES it: one cursor per sink for
 *   the whole run, so every entry falls in exactly one window, and one registry
 *   of owners (specs and crawl routes alike) that late entries are handed back
 *   to. Each entry's outcome is tallied, and an entry with no outcome, or two,
 *   fails the run (`invariant`).
 *
 * Pure: no Playwright import, so all of it is unit-tested.
 */

/** The context a capture listener stamps on an entry. */
export interface AttributionCtx {
  specId: string | null;
  transitionId: string | null;
}

/** `specId` of an entry captured before the first spec took the context. */
export const UNATTRIBUTED = "(unattributed)";

export interface IssuingContextTracker {
  /** The main frame requested a new document, under `ctx`. */
  navigationRequested(ctx: AttributionCtx): void;
  /** The main frame committed a document: it belongs to its navigation. */
  documentCommitted(): void;
  /** The context that something the page issues now belongs to. */
  issuedIn(isNavigationRequest: boolean): AttributionCtx;
}

/**
 * Track which context the page's CURRENT document belongs to.
 *
 * The harness switches its context to the next spec or route and only then
 * calls `goto`. Until that navigation commits, the page still holds the
 * previous document, whose timers and retry chains keep issuing requests. In
 * that window the live context names a document that does not exist yet, so
 * those requests get the committed document's context instead.
 *
 * A document belongs to the context its navigation was REQUESTED under, not the
 * one live when it commits: a `goto` that timed out can still commit after the
 * harness has moved on. A commit without a request of its own, such as
 * `history.pushState`, keeps the last navigation's context.
 *
 * The substitution fires only while the live `specId` differs from the
 * committed document's. Within one spec the live context is used as it is, so a
 * transition that does not navigate still stamps its own `transitionId`.
 */
export function createIssuingContextTracker(
  getCtx: () => AttributionCtx
): IssuingContextTracker {
  let navigationCtx: AttributionCtx | null = null;
  let documentCtx: AttributionCtx | null = null;
  return {
    navigationRequested(ctx) {
      navigationCtx = { ...ctx };
    },
    documentCommitted() {
      documentCtx = { ...(navigationCtx ?? getCtx()) };
    },
    issuedIn(isNavigationRequest) {
      const live = getCtx();
      return !isNavigationRequest &&
        documentCtx !== null &&
        documentCtx.specId !== live.specId
        ? { ...documentCtx }
        : { ...live };
    },
  };
}

/** What attribution reads of a request, beyond its identity. */
export interface RequestFacts<Req extends object> {
  /** It asks for the MAIN frame's next document. An iframe's does not count. */
  isMainNavigation: boolean;
  /** The request this one is the redirect of. */
  redirectedFrom?: Req | null;
}

export interface RequestAttributor<Req extends object> {
  documentCommitted(): void;
  noteRequest(request: Req, facts: RequestFacts<Req>): void;
  ctxFor(request: Req): AttributionCtx;
  /** The context of an event that has no request (console, pageerror). */
  stampNow(): AttributionCtx;
}

/**
 * Remember the context each request was issued in, so its response can be
 * attributed to that context even when Playwright delivers the `response`
 * event after the harness has moved on. One attributor per page: the committed
 * document is a property of the page.
 *
 * A redirect keeps the context of the request it came from.
 *
 * Three bounds remain. In each, the entry is judged by the spec or route the
 * latest navigation was requested under; it is never dropped.
 *
 * A request does not say whether the page or the harness started it:
 * - A main-frame navigation the old document starts itself after the switch
 *   (`location = ...`) looks like the harness's own `goto`, so it takes the live
 *   context.
 *
 * A commit does not say which request it belongs to, so it counts as the latest
 * one's:
 * - A same-document navigation (`history.pushState`) also fires
 *   `framenavigated`. If the old document makes one after a later navigation was
 *   requested and before that one commits (or if it never does, as on a 204), it
 *   counts as that navigation's commit.
 * - A timed-out navigation's commit that arrives after the next `goto` was
 *   requested counts as the next one's, until the next one commits.
 *
 * A response whose request was never noted is stamped like an event issued now.
 */
export function createRequestAttributor<Req extends object>(
  getCtx: () => AttributionCtx
): RequestAttributor<Req> {
  const tracker = createIssuingContextTracker(getCtx);
  const issuedUnder = new WeakMap<Req, AttributionCtx>();
  return {
    documentCommitted: () => tracker.documentCommitted(),
    noteRequest(request, { isMainNavigation, redirectedFrom }) {
      const ctx =
        (redirectedFrom && issuedUnder.get(redirectedFrom)) ||
        tracker.issuedIn(isMainNavigation);
      issuedUnder.set(request, ctx);
      if (isMainNavigation) tracker.navigationRequested(ctx);
    },
    ctxFor: (request) => issuedUnder.get(request) ?? tracker.issuedIn(false),
    stampNow: () => tracker.issuedIn(false),
  };
}

/** What attribution reads of an entry. */
export interface Attributed {
  specId: string;
}

/**
 * Split a window's entries by issuer.
 *
 * - `late` holds the entries issued by an owner in `registeredOwners` (a spec
 *   or crawl route that has already taken a window) other than the current one,
 *   grouped by that owner. The caller hands each group back.
 * - `current` holds everything else: the current page's own entries, plus any
 *   whose issuer took no window ({@link UNATTRIBUTED}). They stay with the
 *   current page, so they still gate.
 *
 * Pass `currentSpecId: null` when no page is current (the drains).
 */
export function assignToIssuer<E extends Attributed>(
  entries: readonly E[],
  currentSpecId: string | null,
  registeredOwners: ReadonlySet<string>
): { current: E[]; late: Map<string, E[]> } {
  const current: E[] = [];
  const late = new Map<string, E[]>();
  for (const e of entries) {
    if (e.specId !== currentSpecId && registeredOwners.has(e.specId)) {
      const group = late.get(e.specId);
      if (group) group.push(e);
      else late.set(e.specId, [e]);
    } else {
      current.push(e);
    }
  }
  return { current, late };
}

/**
 * Group the entries of a drain, when no page is current: each goes back to the
 * owner that issued it, and one whose issuer took no window goes to
 * `lastOwnerId`, as it would have in that owner's own window.
 */
export function groupTailByIssuer<E extends Attributed>(
  entries: readonly E[],
  lastOwnerId: string,
  registeredOwners: ReadonlySet<string>
): Map<string, E[]> {
  const { current: noIssuer, late } = assignToIssuer(
    entries,
    null,
    registeredOwners
  );
  if (noIssuer.length > 0) {
    late.set(lastOwnerId, [...(late.get(lastOwnerId) ?? []), ...noIssuer]);
  }
  return late;
}

export interface EntryCursor<E> {
  /** The entries pushed since the last call. */
  next(): E[];
  /** How many entries have been returned so far. */
  consumed(): number;
}

/** Read an append-only sink in consecutive, non-overlapping windows. */
export function createEntryCursor<E>(sink: readonly E[]): EntryCursor<E> {
  let position = 0;
  return {
    next() {
      const window = sink.slice(position);
      position += window.length;
      return window;
    },
    consumed: () => position,
  };
}

/** Where a captured entry ended up. */
export type EntryOutcome =
  | "current"
  | "handed_back"
  | "reprobe_dropped"
  | "retry_discarded";

export interface AttributionTally {
  captured: number;
  current: number;
  handedBack: number;
  reprobeDropped: number;
  retryDiscarded: number;
  /** Captured entries that reached no outcome. */
  unaccounted: number;
  /** Outcomes recorded for an entry that already had one. */
  countedTwice: number;
  ok: boolean;
}

/** Judges entries handed back to one spec or crawl route. */
export type EntryOwner<E> = (entries: E[], deliveredDuring: string) => void;

/** Splits entries into those that persist and those a re-probe cleared. */
export type Reprobe<E> = (
  entries: E[],
  during: string
) => Promise<{ kept: E[]; dropped: E[] }>;

export interface SinkAttribution<E> {
  /**
   * Make `specId` an owner late entries go back to. Call it once the spec or
   * route has taken its window. Registering again replaces the owner (a
   * re-sampled route's second visit).
   */
  registerOwner(specId: string, owner: EntryOwner<E>): void;
  /** Take the current page's window: hand late entries back, return the rest. */
  takeWindow(specId: string, during: string): Promise<E[]>;
  /**
   * Take the window of an attempt that is about to be retried. Its own entries
   * are discarded and late ones are handed back. Entries whose issuer took no
   * window are no attempt's noise, so they are returned for the final attempt.
   * So are its own entries that `keep` accepts: a re-sampled route's window can
   * hold findings of its FIRST visit, which this attempt did not cause.
   */
  discardAttempt(
    specId: string,
    during: string,
    keep?: (entry: E) => boolean
  ): Promise<E[]>;
  /**
   * Hand back everything captured since the last window, with no page current.
   * Returns how many entries it took. `reprobe: false` keeps them all.
   */
  drain(during: string, opts: { reprobe: boolean }): Promise<number>;
  /** Hand groups to their owners. A group with no owner stays unaccounted. */
  handBack(groups: ReadonlyMap<string, E[]>, during: string): void;
  tally(): AttributionTally;
}

/**
 * Attribution of one sink over the whole run, spec lane and crawl lane alike.
 *
 * @param sink the array the page listeners push to. Never truncated.
 * @param reprobe re-checks entries before they are judged. Omit it for a sink
 *   whose entries cannot be re-checked (console).
 */
export function createSinkAttribution<E extends Attributed & object>(
  sink: readonly E[],
  reprobe?: Reprobe<E>
): SinkAttribution<E> {
  const cursor = createEntryCursor(sink);
  const owners = new Map<string, EntryOwner<E>>();
  const outcomes = new Map<E, EntryOutcome>();
  let countedTwice = 0;
  let lastOwnerId: string | null = null;

  const record = (entries: readonly E[], outcome: EntryOutcome): void => {
    for (const e of entries) {
      if (outcomes.has(e)) countedTwice++;
      else outcomes.set(e, outcome);
    }
  };
  const confirm = async (entries: E[], during: string): Promise<E[]> => {
    if (!reprobe || entries.length === 0) return entries;
    const { kept, dropped } = await reprobe(entries, during);
    record(dropped, "reprobe_dropped");
    return kept;
  };
  const ownerIds = (): Set<string> => new Set(owners.keys());
  const handBack = (groups: ReadonlyMap<string, E[]>, during: string): void => {
    for (const [specId, entries] of groups) {
      const owner = owners.get(specId);
      // Not recorded, so the invariant reports it: losing a finding silently
      // is the failure this module exists to prevent.
      if (!owner) continue;
      owner(entries, during);
      record(entries, "handed_back");
    }
  };

  return {
    registerOwner(specId, owner) {
      owners.set(specId, owner);
      lastOwnerId = specId;
    },
    async takeWindow(specId, during) {
      const kept = await confirm(cursor.next(), during);
      const { current, late } = assignToIssuer(kept, specId, ownerIds());
      handBack(late, during);
      record(current, "current");
      return current;
    },
    async discardAttempt(specId, during, keep = () => false) {
      const window = cursor.next();
      const isNoise = (e: E): boolean => e.specId === specId && !keep(e);
      record(window.filter(isNoise), "retry_discarded");
      const kept = await confirm(
        window.filter((e) => !isNoise(e)),
        during
      );
      const { current, late } = assignToIssuer(kept, specId, ownerIds());
      handBack(late, during);
      record(current, "current");
      return current;
    },
    async drain(during, opts) {
      const window = cursor.next();
      const kept = opts.reprobe ? await confirm(window, during) : window;
      if (kept.length > 0) {
        // With no owner at all, the entries stay unaccounted (see handBack).
        const orphanOwner = lastOwnerId ?? UNATTRIBUTED;
        handBack(groupTailByIssuer(kept, orphanOwner, ownerIds()), during);
      }
      return window.length;
    },
    handBack,
    tally() {
      const count = (o: EntryOutcome): number =>
        [...outcomes.values()].filter((v) => v === o).length;
      const captured = sink.length;
      const unaccounted = sink.filter((e) => !outcomes.has(e)).length;
      return {
        captured,
        current: count("current"),
        handedBack: count("handed_back"),
        reprobeDropped: count("reprobe_dropped"),
        retryDiscarded: count("retry_discarded"),
        unaccounted,
        countedTwice,
        ok: unaccounted === 0 && countedTwice === 0,
      };
    },
  };
}

/** Re-probing passes the final drain makes before it stops re-probing. */
export const MAX_REPROBED_DRAIN_PASSES = 3;

/**
 * Drain until a pass yields nothing, but at most
 * {@link MAX_REPROBED_DRAIN_PASSES} times, then once more without a re-probe.
 *
 * A re-probe awaits, and the last route's document is still live, so entries
 * can arrive during it. A poller on an upstream that keeps answering 502 would
 * add one every pass: hence the bound, and hence the last pass, which keeps
 * what it takes instead of awaiting again. Returns the number of passes run.
 */
export async function runBoundedDrain(
  pass: (opts: { reprobe: boolean }) => Promise<number>
): Promise<number> {
  for (let n = 1; n <= MAX_REPROBED_DRAIN_PASSES; n++) {
    if ((await pass({ reprobe: true })) === 0) return n;
  }
  await pass({ reprobe: false });
  return MAX_REPROBED_DRAIN_PASSES + 1;
}

/**
 * Whether one finding reds the run. The crawl rollup (`routeFindings`,
 * crawl-resample.ts) and the hand-back log both ask this function, so the log
 * cannot say GATING about a finding the rollup excludes.
 */
export function findingGates(f: {
  waived: boolean;
  sessionLost: boolean;
}): boolean {
  return !f.waived && !f.sessionLost;
}

/** The verdict word the hand-back log prints. */
export function findingVerdict(f: {
  waived: boolean;
  sessionLost: boolean;
}): "GATING" | "not gating (session lost)" | "waived" {
  if (findingGates(f)) return "GATING";
  return f.waived ? "waived" : "not gating (session lost)";
}

/** One hand-back log line. `owner` is `spec <id>` or `crawl <route>`. */
export function formatHandBack(l: {
  owner: string;
  what: "5xx" | "console";
  during: string;
  detail: string;
  verdict: ReturnType<typeof findingVerdict>;
}): string {
  return `[spec-ci] ${l.owner} late ${l.what}, delivered during ${l.during}: ${l.detail} ${l.verdict}\n`;
}

/** The run-level attribution line. */
export function formatAttribution(
  server: AttributionTally,
  console: AttributionTally,
  drainPasses: number
): string {
  const verdict = (t: AttributionTally): string =>
    `${t.unaccounted} unaccounted, ${t.countedTwice} counted twice`;
  const ok = server.ok && console.ok;
  return (
    `[spec-ci] attribution: server captured=${server.captured} handed_back=${server.handedBack} ` +
    `reprobe_dropped=${server.reprobeDropped} retry_discarded=${server.retryDiscarded} drain_passes=${drainPasses} ` +
    `console captured=${console.captured} handed_back=${console.handedBack} retry_discarded=${console.retryDiscarded} ` +
    `invariant=${ok ? "ok" : "VIOLATED"}\n` +
    (ok
      ? ""
      : `[spec-ci] ATTRIBUTION-INVARIANT server: ${verdict(server)}; console: ${verdict(console)}. ` +
        `A captured finding reached no spec or route (or two), so this run's verdict is not trustworthy.\n`)
  );
}
