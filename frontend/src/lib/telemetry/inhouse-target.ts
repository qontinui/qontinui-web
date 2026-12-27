/**
 * Ξ_ClientTelemetry — the in-house target.
 *
 * Plan 2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry,
 * Phase 7 (D4, D6).
 *
 * It posts to a path on this site's own origin, which ``next.config.mjs``
 * proxies to ``TELEMETRY_INGEST_UPSTREAM``. That variable is the ingest's
 * alone, never derived from the API's address, because a wrong API address is
 * one of the faults the beacon exists to report. The build sets
 * ``NEXT_PUBLIC_TELEMETRY_INHOUSE_PATH`` to the path when that upstream
 * resolved, and to ``""`` otherwise.
 *
 * Never spell the path in client code: finding it in a chunk that a page loads
 * is how a deployment is seen to have the target on
 * (``inhouse-path.census.test.ts``).
 */

import type { ClientTelemetryEvent, TelemetryTarget } from "./types";

/** Every page load, unless ``NEXT_PUBLIC_TELEMETRY_PAGEVIEW_SAMPLE_RATE`` says less. */
const DEFAULT_SAMPLE_RATE = 1;
/** One page load in a hundred. The ingest refuses an event claiming less. */
const SAMPLE_RATE_FLOOR = 0.01;
/** The longest route the ingest accepts. */
const ROUTE_TEMPLATE_MAX = 200;

/** The path the build resolved, or ``""``. */
export function inhousePath(): string {
  return process.env.NEXT_PUBLIC_TELEMETRY_INHOUSE_PATH?.trim() ?? "";
}

function configuredSampleRate(): number {
  const raw = process.env.NEXT_PUBLIC_TELEMETRY_PAGEVIEW_SAMPLE_RATE?.trim();
  const rate = raw ? Number(raw) : DEFAULT_SAMPLE_RATE;
  if (!Number.isFinite(rate)) return DEFAULT_SAMPLE_RATE;
  return Math.min(1, Math.max(SAMPLE_RATE_FLOOR, rate));
}

/**
 * This page load's rate, or ``null`` when it was not sampled. In module memory,
 * so it is decided once per page load and an uninstall does not redraw it:
 * sampling keeps all of a page load's events or none, and a rate over sampled
 * page loads is then unbiased.
 */
let pageLoadRate: number | null | undefined;

function sampledPageLoadRate(): number | null {
  if (pageLoadRate === undefined) {
    const rate = configuredSampleRate();
    pageLoadRate = Math.random() < rate ? rate : null;
  }
  return pageLoadRate;
}

/** All that is sent: never a message, a stack or the path of a request. */
type InhousePayload = Pick<
  ClientTelemetryEvent,
  | "kind"
  | "surface"
  | "origin"
  | "release"
  | "route_template"
  | "request_host"
  | "failure_class"
  | "vital_name"
  | "vital_rating"
  | "session_hash"
  | "count"
  | "sample_rate"
>;

/** A host the ingest takes: its own ``request_host`` pattern, as a test holds it. */
const ACCEPTED_HOST =
  /^(\[[0-9a-f:.]{2,45}\]|[a-z0-9._-]{1,253})(:[0-9]{1,5})?$/;

/**
 * The host of a failed request, as the ingest takes it.
 *
 * A wrong address can leave almost anything in a host: ``https://${API_HOST}``,
 * never filled in, has the host ``${api_host}``. The ingest refuses characters
 * like those, and with them the event, which is the report of that very fault.
 * So each is sent as ``_``. A host it would still refuse is left out: a name too
 * long to exist.
 */
function acceptedHost(host: string | undefined): string | undefined {
  if (host === undefined || ACCEPTED_HOST.test(host)) return host;
  const plain = host.toLowerCase().replace(/[^a-z0-9._:-]/g, "_");
  return ACCEPTED_HOST.test(plain) ? plain : undefined;
}

function toPayload(
  event: ClientTelemetryEvent,
  sampleRate: number
): InhousePayload {
  return {
    kind: event.kind,
    surface: event.surface,
    origin: event.origin,
    release: event.release,
    route_template: event.route_template.slice(0, ROUTE_TEMPLATE_MAX),
    request_host: acceptedHost(event.request_host),
    failure_class: event.failure_class,
    vital_name: event.vital_name,
    vital_rating: event.vital_rating,
    session_hash: event.session_hash,
    count: event.count,
    sample_rate: sampleRate,
  };
}

/**
 * The in-house target, or ``null`` when the build has no upstream for it or
 * this page load is not sampled.
 */
export function createInhouseTarget(): TelemetryTarget | null {
  const url = inhousePath();
  if (!url) return null;
  const sampleRate = sampledPageLoadRate();
  if (sampleRate === null) return null;
  return {
    url,
    // Never ``sendBeacon``, even while the page is hiding: it attaches this
    // origin's cookies, and there is no way to ask it not to.
    send: (event, page) =>
      page.fetch(url, {
        method: "POST",
        body: JSON.stringify(toPayload(event, sampleRate)),
        headers: { "Content-Type": "application/json" },
        keepalive: true,
        credentials: "omit",
      }),
  };
}
