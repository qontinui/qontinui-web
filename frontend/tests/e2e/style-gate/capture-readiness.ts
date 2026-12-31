/**
 * When a style-gate page is ready to capture, and whether it is the right page.
 *
 * Both capture lanes use these. No Playwright import, so vitest runs the logic
 * directly (`capture-readiness.test.ts`), as with `manifest.ts`.
 *
 * "Ready" means the registry that answers the snapshot holds at least one
 * element and its count has stopped changing. Neither lane's own signal says
 * that:
 *   - relay: the listener attaches before the page has registered its elements.
 *     A snapshot read on attach held 0 to 63 elements on the same route. The
 *     sidebar's elements follow the page's by up to 1.9 s, longer than the
 *     count has to stay the same, so they are waited for by name.
 *   - injected: `settled` describes the runtime's own registry. When React
 *     hydrates, the app's UIBridgeProvider replaces the global registry with an
 *     empty one, and the snapshot reads the global one.
 */

/**
 * Bound on everything between the end of navigation and the snapshot, shared by
 * the waits of one route. The production server gives a test 45 s and a
 * navigation 15 s (playwright.config.ts). 15 + 25 leaves 5 s for the snapshot
 * and the frame, so a wait that expires reports its own error instead of
 * "Test timeout exceeded".
 */
export const READINESS_BUDGET_MS = 25_000;

/** How long an element count must stay the same before it is captured. */
export const QUIET_MS = 1_000;

const POLL_MS = 250;

/** Time source; tests pass a fake one. */
export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

const REAL_CLOCK: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** A deadline several waits share. */
export class Deadline {
  private readonly at: number;

  constructor(
    budgetMs: number,
    private readonly clock: Clock = REAL_CLOCK
  ) {
    this.at = clock.now() + budgetMs;
  }

  /** Milliseconds left, never below 1: Playwright reads a 0 timeout as "none". */
  remaining(): number {
    return Math.max(1, this.at - this.clock.now());
  }

  expired(): boolean {
    return this.clock.now() >= this.at;
  }
}

/**
 * `work`'s result, or `null` when it takes longer than `ms`. A page whose main
 * thread is blocked never answers a `page.evaluate`, which has no timeout.
 */
export async function within<T>(
  work: Promise<T>,
  ms: number
): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    return await Promise.race([work, expiry]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Read until `countOf` has returned the same non-zero count for `quietMs`, then
 * return the last reading. `read` returns `null` when the page could not be
 * read, and `countOf` when it is not in a state worth counting. On expiry,
 * throws `describe` of the last reading there was, `null` if there was none.
 */
export async function waitForQuietCount<T>(options: {
  read: () => Promise<T | null>;
  countOf: (reading: T) => number | null;
  describe: (reading: T | null) => string;
  deadline: Deadline;
  quietMs?: number;
  clock?: Clock;
}): Promise<T> {
  const { read, countOf, describe, deadline } = options;
  const quietMs = options.quietMs ?? QUIET_MS;
  const clock = options.clock ?? REAL_CLOCK;

  let last: T | null = null;
  let stableCount = 0;
  let stableSince = 0;
  for (;;) {
    const reading = await within(read(), deadline.remaining());
    if (reading !== null) last = reading;
    const count = (reading !== null ? countOf(reading) : null) ?? 0;
    if (count === 0 || count !== stableCount) {
      stableCount = count;
      stableSince = clock.now();
    } else if (reading !== null && clock.now() - stableSince >= quietMs) {
      return reading;
    }
    if (deadline.expired()) throw new Error(describe(last));
    await clock.sleep(POLL_MS);
  }
}

/** What one relay snapshot says about the page. Every field is of the snapshot. */
export interface RelayPageState {
  /** A tab answered the snapshot request. */
  attached: boolean;
  /** The snapshot was taken on the route's own page. */
  onRoute: boolean;
  /** Elements in the snapshot that lie inside the app sidebar. */
  sidebarElements: number;
  /** Elements in the snapshot. */
  snapshotElements: number;
}

/**
 * Count for the relay lane. A snapshot without its sidebar's elements never
 * counts, however long its count stays the same: with the sidebar only in the
 * DOM, runs 52912712931, 52912715997 and 52912718856 captured 1 to 20 elements
 * of pages that hold 52 to 69, and reported every route as captured.
 */
export function relayPageCount(state: RelayPageState): number | null {
  return state.attached && state.onRoute && state.sidebarElements > 0
    ? state.snapshotElements
    : null;
}

/** Whether a snapshot taken at `url` is of the route. No URL is not. */
export function isSnapshotOfRoute(
  url: string | undefined,
  routePath: string
): boolean {
  return url !== undefined && URL.canParse(url) && isOnRoute(url, routePath);
}

/** How many of `elements` carry one of `ids`. */
export function countWithIds(
  elements: readonly unknown[],
  ids: readonly string[]
): number {
  const wanted = new Set(ids);
  return elements.filter((element) =>
    wanted.has((element as { id?: string } | null)?.id ?? "")
  ).length;
}

/**
 * Ids of the elements of the page's registry that lie inside the first match of
 * `selector`. Runs IN THE PAGE: `page.evaluate` serializes the body, so it uses
 * DOM globals only.
 */
export function registeredIdsInside(selector: string): string[] {
  const container = document.querySelector(selector);
  const registry = (
    globalThis as unknown as Record<
      symbol,
      | { getAllElements(): { id: string; element: unknown }[] }
      | null
      | undefined
    >
  )[Symbol.for("@qontinui/ui-bridge/globalRegistry")];
  if (!container || !registry) return [];
  return registry
    .getAllElements()
    .filter(
      ({ element }) => element instanceof Node && container.contains(element)
    )
    .map(({ id }) => id);
}

/** The registries of a page that runs the injected runtime. */
export interface RegistryReading {
  /** Whether the global registry is the one the app's provider made. */
  pageRegistryIsGlobal: boolean;
  /** Elements in the global registry, the one a snapshot reads. */
  globalCount: number;
  /** Interactive elements the injected runtime reported at settle. */
  injectedCount: number;
}

/**
 * Count for the injected lane. The runtime's own registry never counts: it
 * holds a copy of the page made before the app took over.
 */
export function pageRegistryCount(reading: RegistryReading): number | null {
  return reading.pageRegistryIsGlobal ? reading.globalCount : null;
}

export function describePageRegistryTimeout(
  routeId: string,
  reading: RegistryReading | null
): string {
  if (reading === null) {
    return (
      `[style-gate] CAPTURE-UNAVAILABLE — route "${routeId}": the page could ` +
      `not be read in time.`
    );
  }
  const owner = reading.pageRegistryIsGlobal
    ? "the page's own registry was global"
    : "the page's own registry never became global";
  return (
    `[style-gate] CAPTURE-UNAVAILABLE — route "${routeId}": ${owner}, and it ` +
    `did not hold a stable, non-zero number of elements in time (global ` +
    `registry ${reading.globalCount}, injected registry ` +
    `${reading.injectedCount}).`
  );
}

function withoutTrailingSlash(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
}

/** Whether `url` shows the route at `routePath`. Query and hash do not count. */
export function isOnRoute(url: string, routePath: string): boolean {
  return (
    withoutTrailingSlash(new URL(url).pathname) ===
    withoutTrailingSlash(routePath)
  );
}

/**
 * Refuse a capture of any page but the route's own. A redirect target rendered
 * under the route's id would be audited, and baselined, as that route.
 */
export function assertOnRoute(
  route: { id: string; path: string },
  url: string,
  when: string
): void {
  if (isOnRoute(url, route.path)) return;
  throw new Error(
    `[style-gate] CAPTURE-UNAVAILABLE — route "${route.id}" (${route.path}) ` +
      `was on ${new URL(url).pathname} ${when}. Nothing is written for it: ` +
      `the capture would be of another page.`
  );
}
