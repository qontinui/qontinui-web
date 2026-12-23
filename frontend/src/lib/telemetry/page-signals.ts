/**
 * Ξ_ClientTelemetry — page signals: what a page load reports about itself,
 * whether or not anything went wrong.
 *
 * Plan 2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry,
 * Phase 7 (D4, D5).
 *
 *  - one ``page_view`` per page load, the denominator of every rate. A page load
 *    is a document that ran this code. One the browser prerendered counts even
 *    if nobody opens it, because its failures are reported too;
 *  - the LCP, INP and CLS web vitals, each as a rating, never its value. A vital
 *    reported at two ratings in one page load counts under both.
 *
 * The beacon starts these with its in-house target and sends them nowhere else.
 */

import type {
  ClientTelemetryEvent,
  WebVitalName,
  WebVitalRating,
} from "./types";

/** The fields of an event that a page signal sets. */
export type PageSignal = Pick<
  ClientTelemetryEvent,
  "kind" | "route_template" | "vital_name" | "vital_rating"
>;

// FID, FCP and TTFB arrive through the same hook and are not carried.
const VITAL_NAMES: ReadonlySet<string> = new Set<WebVitalName>([
  "LCP",
  "INP",
  "CLS",
]);
const VITAL_RATINGS: ReadonlySet<string> = new Set<WebVitalRating>([
  "good",
  "needs-improvement",
  "poor",
]);

/** Where signals go while the in-house target is installed, else ``null``. */
let send: ((signal: PageSignal) => void) | null = null;

// The page load's own memory. An uninstall does not clear it, so switching the
// opt-out control off and on again cannot count one page load twice.
/** The route of this page load's ``page_view``; ``null`` until it is sent. */
let pageViewRoute: string | null = null;
/** What the target has been given, as ``name:rating``. */
const sentRatings = new Set<string>();

/**
 * Send this page load's ``page_view``, and its web vitals as they come.
 * ``route`` is the route the page is on now. When reporting is switched on after
 * a client-side navigation, that is not the one the document was loaded for.
 */
export function startPageSignals(
  route: string,
  to: (signal: PageSignal) => void
): void {
  send = to;
  if (pageViewRoute !== null) return;
  pageViewRoute = route;
  send({ kind: "page_view", route_template: pageViewRoute });
}

export function stopPageSignals(): void {
  send = null;
}

/**
 * The callback for ``useReportWebVitals``, which registers it once per function
 * identity: pass this one, never an inline function.
 *
 * A vital is about the document the browser loaded, so it carries the route of
 * that page load's ``page_view``, not the one a client-side navigation has
 * reached since. The browser library can report a vital again: CLS and INP each
 * time the page is hidden with a new value, and all three for a page that comes
 * back from the back-forward cache. Here each rating goes out at most once: one
 * that the target's limits drop is not sent later.
 */
export function reportWebVital(metric: {
  name: string;
  rating?: string;
}): void {
  const { name, rating } = metric;
  if (send === null || pageViewRoute === null) return;
  if (!VITAL_NAMES.has(name)) return;
  if (rating === undefined || !VITAL_RATINGS.has(rating)) return;
  const reached = `${name}:${rating}`;
  if (sentRatings.has(reached)) return;
  sentRatings.add(reached);
  send({
    kind: "web_vital",
    route_template: pageViewRoute,
    vital_name: name as WebVitalName,
    vital_rating: rating as WebVitalRating,
  });
}
