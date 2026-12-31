/**
 * End-of-crawl re-sample of crawl navigation timeouts (plan
 * 2026-12-05-spec-ci-crawl-nav-timeouts-resampled-at-end-of-crawl).
 *
 * The crawl in run-spec-ci.ts visits every unspec'd static route once, and a
 * navigation failure gates as a `health` finding. One visit is one sample in
 * time. When the whole CI host stalls (ci-runners.slice MemoryHigh throttling,
 * measured on Spec CI run 47429806772 attempt 2: six consecutive routes timed
 * out in a ~2.5 min window, and loaded in ~2.3 s each on attempt 1), every
 * route the crawl reaches during the stall fails, whatever its code.
 *
 * So a route whose FIRST visit timed out is visited again after the crawl,
 * and its final verdict is the second visit's. The rules:
 *
 * - Only a Playwright `errors.TimeoutError` is eligible (D2). A session-lost
 *   /login bounce is the run-level auth signal, an `allowNavFail` route is
 *   waived, and any other navigation error (`net::ERR_*`) is not "the host was
 *   slow". Those gate on the first visit. A renderer crash is repeated at once,
 *   within the visit (live-page.ts), and gates if it recurs. The visit records the error CLASS as `navErrorKind`, so nothing here parses message
 *   text, and a reworded Playwright message cannot widen or narrow the set.
 * - The re-visit starts at least RESAMPLE_MIN_SEPARATION_MS after the route's
 *   first attempt ended (D1). The pass sleeps once, measured from the LAST
 *   selected route's first-attempt end; every earlier route is then past its
 *   own separation too. A retry inside the same stall is not a re-sample.
 * - Only the NAVIGATION is re-sampled (D3): `healthFail` (and the navigation
 *   fields) come from the second visit. Console and server findings are
 *   evidence, not samples of the host, so the final entry carries the UNION
 *   of both attempts' findings, each already sliced, gateway-reprobed and
 *   waiver-folded in its own visit. A timed-out first visit can still have run
 *   page scripts and requests for up to the goto timeout, and a same-origin
 *   5xx or a TypeError it caught still gates even when the second visit is
 *   clean. The exception is a first-attempt GATEWAY-class finding (a GET
 *   502/503/504, see isGatewayClass): its persistence re-probe ran inside the
 *   same stall, so it is not independent evidence, and only the second
 *   visit's gateway findings gate. It stays visible in `attempts[0]` and in the
 *   raw `serverErrors`. A re-visit that loads the page and logs a console error gates on
 *   that error too. Both attempts are kept.
 * - At most MAX_RESAMPLED_ROUTES are re-visited (D4). Further timeouts gate on
 *   their first visit with reason "cap". The pass (sleep included) is bounded by
 *   RESAMPLE_MAX_TOTAL_MS: a selected route the pass cannot START before that
 *   budget is spent gates on its first visit with reason "budget". A build where
 *   many routes time out is not a stall to excuse.
 * - The first pass stays visible (D5): `stallRun` reports how many routes timed
 *   out and the longest consecutive run of timeouts, in crawl order. Those
 *   fields are diagnostic only; nothing gates on them.
 *
 * This module is pure (no Playwright import): run-spec-ci.ts injects the visit,
 * the sleep and the clock.
 */

import { findingGates } from "./capture-attribution";

/** Minimum gap between a route's first-attempt end and its re-visit (D1). */
export const RESAMPLE_MIN_SEPARATION_MS = 180_000;
/** At most this many first-pass timeouts are re-visited (D4). */
export const MAX_RESAMPLED_ROUTES = 10;
/** Wall budget for the whole re-sample pass, separation sleep included (D4). */
export const RESAMPLE_MAX_TOTAL_MS = 600_000;

/**
 * Why a crawl navigation threw, by error class. `null` = it did not throw.
 * "timeout" is exactly `e instanceof errors.TimeoutError`.
 */
export type NavErrorKind = "timeout" | "session_lost" | "other" | null;

export type ResampleSkipReason = "cap" | "budget";

/** The slice of a same-origin 5xx finding this module reads. */
export interface ServerFindingLike {
  status: number;
  method: string;
}

/** The statuses confirmGatewayPersistence (gateway-reprobe.ts) re-probes. */
export const GATEWAY_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);

/**
 * A gateway-class finding: a GET 502/503/504, exactly the set
 * confirmGatewayPersistence re-probes for persistence before it gates.
 */
export function isGatewayClass(e: ServerFindingLike): boolean {
  return GATEWAY_STATUSES.has(e.status) && e.method === "GET";
}

/** The slice of one crawl visit this module reads. */
export interface ResampleVisit {
  route: string;
  navErrorKind: NavErrorKind;
  sessionLost: boolean;
  /** The route is `allowNavFail`-waived (crawl-baseline.ts). */
  navFailWaived: boolean;
  healthFail: boolean;
  /** ALL critical console errors this visit captured (pre-waiver). */
  consoleErrors: readonly unknown[];
  /** ALL same-origin 5xx this visit captured (pre-waiver). */
  serverErrors: readonly unknown[];
  unwaivedConsoleErrors: readonly unknown[];
  unwaivedServerErrors: readonly ServerFindingLike[];
  error: string | null;
  durationMs: number;
  /** ISO timestamps of the visit. */
  startedAt: string;
  endedAt: string;
}

/** A crawl entry after the re-sample pass. */
export type Resampled<T extends ResampleVisit> = T & {
  /** True iff the route was visited a second time and `attempts` holds both. */
  resampled: boolean;
  /** `[first, second]` for a re-sampled route; absent otherwise. */
  attempts?: T[];
  /** Set on an eligible first-pass timeout that was NOT re-visited. */
  resampleSkippedReason?: ResampleSkipReason;
};

/** What visitCrawlRoute observed about one `goto`. */
export interface NavOutcome {
  /** `goto` (or the settle after it) threw. */
  threw: boolean;
  /** The thrown error is `errors.TimeoutError`. */
  isTimeoutError: boolean;
  /** The navigation was interrupted by a client-side redirect to /login. */
  landedOnLogin: boolean;
}

/**
 * Classify one crawl navigation. A /login bounce is session-lost even when it
 * surfaced as a timeout: it is the run-level auth signal, never a stall.
 */
export function classifyNavError(o: NavOutcome): NavErrorKind {
  if (!o.threw) return null;
  if (o.landedOnLogin) return "session_lost";
  if (o.isTimeoutError) return "timeout";
  return "other";
}

/** The slice of a crawl entry the crawl rollup reads. */
export interface RouteFindingsInput {
  sessionLost: boolean;
  healthFail: boolean;
  unwaivedConsoleErrors: readonly unknown[];
  unwaivedServerErrors: readonly unknown[];
}

export interface RouteFindings {
  console: number;
  server: number;
  health: number;
  total: number;
}

/**
 * The gating findings one final crawl entry contributes to the run's crawl
 * rollup. A session-lost route contributes none: its findings are auth
 * artifacts, folded into the run-level session-lost guard instead.
 */
export function routeFindings(r: RouteFindingsInput): RouteFindings {
  // Waived findings were subtracted before they reached `unwaived*`.
  if (!findingGates({ waived: false, sessionLost: r.sessionLost })) {
    return { console: 0, server: 0, health: 0, total: 0 };
  }
  const console = r.unwaivedConsoleErrors.length;
  const server = r.unwaivedServerErrors.length;
  const health = r.healthFail ? 1 : 0;
  return { console, server, health, total: console + server + health };
}

/** D2: only a timeout that is neither session-lost nor waived is re-sampled. */
export function isResampleEligible(first: ResampleVisit): boolean {
  return (
    first.navErrorKind === "timeout" &&
    !first.sessionLost &&
    !first.navFailWaived
  );
}

export interface ResampleSelection {
  /** Indices into the crawl results, in crawl order. */
  selected: number[];
  /** Eligible routes beyond the cap; they gate on their first visit. */
  skipped: Array<{ index: number; reason: "cap" }>;
}

/** D4: the first MAX_RESAMPLED_ROUTES eligible routes, in crawl order. */
export function selectForResample(
  results: readonly ResampleVisit[]
): ResampleSelection {
  const selected: number[] = [];
  const skipped: ResampleSelection["skipped"] = [];
  results.forEach((r, index) => {
    if (!isResampleEligible(r)) return;
    if (selected.length < MAX_RESAMPLED_ROUTES) selected.push(index);
    else skipped.push({ index, reason: "cap" });
  });
  return { selected, skipped };
}

/** D1: how long to wait before a re-visit; 0 once the separation has passed. */
export function separationWaitMs(
  firstAttemptEndedAt: number,
  now: number
): number {
  return Math.max(0, firstAttemptEndedAt + RESAMPLE_MIN_SEPARATION_MS - now);
}

/**
 * D4: the pass budget left. A selected route is not started when this is <= 0.
 * A re-visit already running is not cut short, so the pass can overrun the
 * budget by at most one navigation.
 */
export function budgetRemainingMs(passStartedAt: number, now: number): number {
  return RESAMPLE_MAX_TOTAL_MS - (now - passStartedAt);
}

/**
 * D3: the navigation verdict (health, session, timing) is the second visit's;
 * the console and server findings are the union of both visits', except that
 * a first-attempt gateway-class finding does not gate (its re-probe ran in the
 * stall). Both attempts are kept unchanged.
 */
export function foldResample<T extends ResampleVisit>(
  first: T,
  second: T
): Resampled<T> {
  return {
    ...second,
    consoleErrors: [
      ...first.consoleErrors,
      ...second.consoleErrors,
    ] as T["consoleErrors"],
    serverErrors: [
      ...first.serverErrors,
      ...second.serverErrors,
    ] as T["serverErrors"],
    unwaivedConsoleErrors: [
      ...first.unwaivedConsoleErrors,
      ...second.unwaivedConsoleErrors,
    ] as T["unwaivedConsoleErrors"],
    unwaivedServerErrors: [
      ...first.unwaivedServerErrors.filter((e) => !isGatewayClass(e)),
      ...second.unwaivedServerErrors,
    ] as T["unwaivedServerErrors"],
    resampled: true,
    attempts: [first, second],
  };
}

export interface StallRun {
  /** First-pass navigations that threw a TimeoutError (waived or not). */
  firstPassTimeouts: number;
  /** Longest run of consecutive first-pass timeouts, in crawl order. */
  maxConsecutiveTimeouts: number;
  /** Start of the first route in that run; null when there was no timeout. */
  runStartedAt: string | null;
  /** End of the last route in that run; null when there was no timeout. */
  runEndedAt: string | null;
}

/** D5: the first pass's timeouts, so a stall the re-sample cleared stays visible. */
export function stallRun(firstPass: readonly ResampleVisit[]): StallRun {
  let firstPassTimeouts = 0;
  let best = { length: 0, start: -1, end: -1 };
  let runLength = 0;
  let runStart = -1;
  firstPass.forEach((r, i) => {
    if (r.navErrorKind !== "timeout") {
      runLength = 0;
      return;
    }
    firstPassTimeouts++;
    if (runLength === 0) runStart = i;
    runLength++;
    if (runLength > best.length)
      best = { length: runLength, start: runStart, end: i };
  });
  return {
    firstPassTimeouts,
    maxConsecutiveTimeouts: best.length,
    runStartedAt: best.length > 0 ? firstPass[best.start]!.startedAt : null,
    runEndedAt: best.length > 0 ? firstPass[best.end]!.endedAt : null,
  };
}

export interface ResamplePassDeps<T extends ResampleVisit> {
  /** Visit the route again; returns the second attempt. */
  revisit: (first: T) => Promise<T>;
  sleep: (ms: number) => Promise<void>;
  /** Epoch ms. */
  now: () => number;
}

export interface ResamplePassOutcome<T extends ResampleVisit> {
  /** The crawl results in crawl order, re-sampled entries folded. */
  results: Array<Resampled<T>>;
  /** The separation sleep the pass took (0 when none). */
  sleptMs: number;
}

/**
 * Run the re-sample pass over the first-pass crawl results: select (cap),
 * sleep the separation once, then re-visit each selected route while the
 * budget lasts, folding each re-visit into its entry.
 */
export async function runResamplePass<T extends ResampleVisit>(
  firstPass: readonly T[],
  deps: ResamplePassDeps<T>
): Promise<ResamplePassOutcome<T>> {
  const results: Array<Resampled<T>> = firstPass.map((r) => ({
    ...r,
    resampled: false,
  }));
  const { selected, skipped } = selectForResample(firstPass);
  for (const s of skipped) results[s.index]!.resampleSkippedReason = s.reason;
  if (selected.length === 0) return { results, sleptMs: 0 };

  const passStartedAt = deps.now();
  const lastSelected = firstPass[selected[selected.length - 1]!]!;
  const sleptMs = separationWaitMs(
    Date.parse(lastSelected.endedAt),
    passStartedAt
  );
  if (sleptMs > 0) await deps.sleep(sleptMs);

  for (const index of selected) {
    const first = firstPass[index]!;
    if (budgetRemainingMs(passStartedAt, deps.now()) <= 0) {
      results[index]!.resampleSkippedReason = "budget";
      continue;
    }
    const second = await deps.revisit(first);
    results[index] = foldResample(first, second);
  }
  return { results, sleptMs };
}

/** The report's `crawl.resample` block. */
export interface ResampleSummary {
  minSeparationMs: number;
  maxRoutes: number;
  maxTotalMs: number;
  /** Routes visited a second time. */
  resampledRoutes: number;
  /** Re-visited routes whose second navigation did not throw. */
  clearedOnResample: number;
  /** Re-visited routes that still fail health on the second visit. */
  failedBothAttempts: number;
  /** First-pass timeouts not re-visited because of the cap. */
  cappedRoutes: number;
  /** Selected routes not re-visited because the pass budget was spent. */
  budgetSkippedRoutes: number;
  firstPassTimeouts: number;
  maxConsecutiveTimeouts: number;
  stallStartedAt: string | null;
  stallEndedAt: string | null;
}

export function summarizeResample<T extends ResampleVisit>(
  results: ReadonlyArray<Resampled<T>>,
  stall: StallRun
): ResampleSummary {
  const resampled = results.filter((r) => r.resampled);
  return {
    minSeparationMs: RESAMPLE_MIN_SEPARATION_MS,
    maxRoutes: MAX_RESAMPLED_ROUTES,
    maxTotalMs: RESAMPLE_MAX_TOTAL_MS,
    resampledRoutes: resampled.length,
    clearedOnResample: resampled.filter((r) => r.navErrorKind === null).length,
    failedBothAttempts: resampled.filter((r) => r.healthFail).length,
    cappedRoutes: results.filter((r) => r.resampleSkippedReason === "cap")
      .length,
    budgetSkippedRoutes: results.filter(
      (r) => r.resampleSkippedReason === "budget"
    ).length,
    firstPassTimeouts: stall.firstPassTimeouts,
    maxConsecutiveTimeouts: stall.maxConsecutiveTimeouts,
    stallStartedAt: stall.runStartedAt,
    stallEndedAt: stall.runEndedAt,
  };
}

/** The CRAWL-GATE health message; a re-sampled route names both attempts. */
export function healthGateMessage<T extends ResampleVisit>(
  r: Resampled<T>
): string {
  const [first, second] = r.attempts ?? [];
  if (r.resampled && first && second) {
    return (
      `navigation failed on both attempts ` +
      `(${first.error} @${first.startedAt}; ${second.error} @${second.startedAt})`
    );
  }
  return `navigation failed (${r.error})`;
}
