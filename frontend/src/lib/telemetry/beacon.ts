/**
 * Ξ_ClientTelemetry — the client beacon (plan §3.1 / §3.2 / §3.3 / §3.6).
 *
 * Plan: D:/qontinui-root/plans/2026-05-31-twin-client-telemetry-layer.md
 *
 * ============================================================================
 * ⚠️  COUNSEL-REVIEW GATE — THIS BEACON SHIPS DISABLED BY DEFAULT.  ⚠️
 * ============================================================================
 * Per the plan's bottom gate + §3.6, the LIVE beacon rollout to production
 * users is held behind a counsel review (LIA / DPIA-lite + DPA) where EU/UK
 * users exist. Therefore this code is gated behind an EXPLICIT, opt-in env
 * flag — ``NEXT_PUBLIC_TELEMETRY_BEACON_ENABLED === "1"`` — that is
 * ABSENT/UNSET by default. When the flag is off (the default), ``installBeacon``
 * installs NO listeners and sends NOTHING — it is a pure no-op. Do NOT enable
 * it by default. Do NOT wire it to fire in production until the counsel review
 * clears it. This is non-negotiable.
 * ============================================================================
 *
 * What it does (when enabled AND not opted-out):
 *  - installs ``window.onerror``, ``window.onunhandledrejection``, a ``fetch``
 *    wrapper (fetch/CORS/network failures), and a ``securitypolicyviolation``
 *    (CSP) listener;
 *  - on each incident: scrub (§3.2) → build a ClientTelemetryEvent → enqueue;
 *  - transmits via an OBSERVED ``fetch(keepalive:true)`` (``navigator.sendBeacon``
 *    only while the page is hiding, where a fetch may not complete) to a
 *    DEDICATED, hardcoded ingest origin from ``NEXT_PUBLIC_TELEMETRY_INGEST_URL``
 *    — CRITICAL: a SEPARATE env var, NEVER derived from ``NEXT_PUBLIC_API_URL``
 *    (the worked-example bug WAS a wrong API URL; the sensor must not share the
 *    failure mode it observes — §3.3 / real-user-observation §4 sensor
 *    integrity);
 *  - applies client-side sampling + rate-limit + circuit-breaker, a
 *    per-signature burst throttle, and the ingest's own 429 rate-limit window;
 *  - honors GPC (``navigator.globalPrivacyControl === true``) + DNT
 *    (``navigator.doNotTrack === "1"``) → sets ``opt_out`` and drops at source;
 *  - filters to OWN-bundle frames only (carve-out: drops third-party /
 *    extension-injected errors, §4.1).
 */

import { resolveRelease } from "./release";
import {
  browserFamily,
  normalizeErrorMessage,
  scrubFrame,
  scrubHost,
  scrubPathTemplate,
  scrubStack,
} from "./scrub";
import {
  envelopeEndpoint,
  parseDsn,
  toSentryEnvelope,
} from "./sentry-envelope";
import { getSessionHash } from "./session-hash";
import {
  createSignatureThrottle,
  type SignatureThrottle,
} from "./signature-throttle";
import type { ClientTelemetryEvent, ClientTelemetryFrame } from "./types";

// --- configuration knobs (conservative defaults) ----------------------------

/** Fraction of incidents to keep (client-side sampling). 1.0 = keep all. */
const DEFAULT_SAMPLE_RATE = 1.0;
/** Max events transmitted per rolling window before rate-limiting drops. */
const RATE_LIMIT_MAX = 30;
/** Rolling rate-limit window (ms). */
const RATE_LIMIT_WINDOW_MS = 60_000;
/** Consecutive ingest failures before the circuit breaker trips (stops sending). */
const CIRCUIT_BREAKER_THRESHOLD = 5;
/** Top N stack frames to keep. */
const MAX_FRAMES = 10;
/**
 * Window within which a second incident with the same signature is dropped.
 * A burst of identical failures (11 ``/operations/*`` 504s on one load, coord
 * finding 687e0dbd) is one incident, not eleven envelopes.
 */
const SIGNATURE_THROTTLE_MS = 60_000;
/** Bound on remembered signatures, so the throttle map cannot grow unbounded. */
const SIGNATURE_THROTTLE_MAX = 200;
/**
 * Backoff applied to a 429 whose rate-limit headers are absent or unreadable —
 * including the case where CORS hides them from this page, which has not been
 * measured against the live ingest either way — and to a send whose outcome is
 * unknown (a rejected keepalive fetch).
 */
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 60_000;
/** Upper bound on any ingest-requested backoff, however long it asks for. */
const MAX_RATE_LIMIT_BACKOFF_MS = 60 * 60_000;

// --- module state ------------------------------------------------------------

interface BeaconState {
  installed: boolean;
  /** The raw configured ingest URL (a Sentry DSN in DSN-mode, else a generic URL). */
  ingestUrl: string;
  /** The endpoint we actually POST to (the Sentry envelope endpoint in DSN-mode). */
  transmitUrl: string;
  /** The DSN string when in Sentry-envelope mode; null for the generic raw-JSON contract. */
  dsn: string | null;
  /** The host used for self-observation exclusion (DSN host in DSN-mode). */
  ingestHost: string | null;
  release: string;
  sampleRate: number;
  // rate-limit ring
  sentTimestamps: number[];
  // circuit breaker
  consecutiveFailures: number;
  tripped: boolean;
  /** Epoch ms before which nothing is sent: the ingest's own 429 window. */
  rateLimitedUntil: number;
  /** Per-incident-signature burst throttle. */
  throttle: SignatureThrottle;
  /** True between ``pagehide`` and ``pageshow``: only sendBeacon can still deliver. */
  pageHiding: boolean;
  // teardown handles
  prevOnError: OnErrorEventHandler | null;
  prevOnRejection: ((ev: PromiseRejectionEvent) => void) | null;
  originalFetch: typeof fetch | null;
  cspListener: ((ev: SecurityPolicyViolationEvent) => void) | null;
  pageHideListener: (() => void) | null;
  pageShowListener: (() => void) | null;
}

let state: BeaconState | null = null;

// --- gating ------------------------------------------------------------------

/**
 * The enable gate. The beacon is OFF unless ``NEXT_PUBLIC_TELEMETRY_BEACON_ENABLED``
 * is exactly ``"1"``. Counsel-review gate (see file header) — do not change the
 * default.
 */
export function isBeaconEnabled(): boolean {
  return process.env.NEXT_PUBLIC_TELEMETRY_BEACON_ENABLED === "1";
}

/**
 * GPC/DNT opt-out check (plan §3.6). When the user signals Global Privacy
 * Control or Do-Not-Track, we drop everything at source.
 */
export function isOptedOut(): boolean {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as Navigator & {
    globalPrivacyControl?: boolean;
    msDoNotTrack?: string;
  };
  if (nav.globalPrivacyControl === true) return true;
  // DNT can live on navigator or window; "1" / "yes" both mean opt-out.
  const dnt =
    nav.doNotTrack ??
    nav.msDoNotTrack ??
    (typeof window !== "undefined"
      ? (window as Window & { doNotTrack?: string }).doNotTrack
      : undefined);
  if (dnt === "1" || dnt === "yes") return true;
  return false;
}

// --- own-bundle frame carve-out (§4.1) ---------------------------------------

/**
 * Is this stack attributable to OUR OWN bundle (vs a third-party script or a
 * browser extension injecting errors)? The carve-out admits only frames whose
 * file is same-origin or a recognized bundle asset; extension schemes
 * (chrome-extension://, moz-extension://, safari-web-extension://) and clearly
 * cross-origin script files are dropped. With no parseable frames we keep the
 * event (errors with no usable stack are still our own runtime's signal) unless
 * the message clearly came from an extension.
 */
function isOwnBundleStack(
  frames: ClientTelemetryFrame[],
  pageOrigin: string
): boolean {
  if (frames.length === 0) return true;
  let sawOwn = false;
  let sawForeign = false;
  for (const f of frames) {
    if (!f.file) continue;
    if (/^[a-z-]+-extension:\/\//i.test(f.file)) {
      sawForeign = true;
      continue;
    }
    // Relative/bundle-path file (already host-stripped by scrubFrame) → ours.
    if (f.file.startsWith("/")) {
      sawOwn = true;
      continue;
    }
    try {
      const u = new URL(f.file);
      if (u.origin === pageOrigin) sawOwn = true;
      else sawForeign = true;
    } catch {
      // Unparseable file → treat as ours (bundle-relative).
      sawOwn = true;
    }
  }
  // Admit if any frame is ours; reject only when it's purely foreign.
  if (sawOwn) return true;
  return !sawForeign;
}

// --- event construction ------------------------------------------------------

function buildEvent(
  partial: Pick<ClientTelemetryEvent, "kind" | "error_name"> &
    Partial<ClientTelemetryEvent>
): ClientTelemetryEvent {
  const origin =
    typeof window !== "undefined" ? (window.location?.origin ?? "") : "";
  const routeTemplate =
    partial.route_template ??
    scrubPathTemplate(
      typeof window !== "undefined" ? (window.location?.pathname ?? "/") : "/",
      origin
    ) ??
    "/";

  return {
    event_id: makeUuid(),
    client_ts: new Date().toISOString(),
    kind: partial.kind,
    release: state?.release ?? resolveRelease(),
    surface: "web",
    origin,
    route_template: routeTemplate,
    request_host: partial.request_host,
    request_path_tmpl: partial.request_path_tmpl,
    failure_class: partial.failure_class,
    http_status: partial.http_status,
    error_name: partial.error_name,
    error_message_norm:
      partial.error_message_norm ??
      normalizeErrorMessage(partial.error_name, partial.error_message_norm),
    stack_top: partial.stack_top ?? [],
    browser_family: browserFamily(),
    session_hash: getSessionHash(),
    count: partial.count ?? 1,
    opt_out: false,
  };
}

function makeUuid(): string {
  const c =
    typeof globalThis !== "undefined"
      ? (globalThis.crypto as Crypto | undefined)
      : undefined;
  if (c?.randomUUID) return c.randomUUID();
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
}

// --- transmit ----------------------------------------------------------------

function withinRateLimit(): boolean {
  if (!state) return false;
  const now = Date.now();
  state.sentTimestamps = state.sentTimestamps.filter(
    (t) => now - t < RATE_LIMIT_WINDOW_MS
  );
  return state.sentTimestamps.length < RATE_LIMIT_MAX;
}

/**
 * Identity of an incident for the burst throttle: what makes two "the same".
 * The top scrubbed frame and the route keep distinct errors of one class
 * apart; an HTTP-status failure has no frames, so a burst of one status on one
 * path from one route still collapses.
 */
function signatureOf(event: ClientTelemetryEvent): string {
  const top = event.stack_top[0];
  return [
    event.kind,
    event.http_status ?? "",
    event.request_host ?? "",
    event.request_path_tmpl ?? "",
    event.error_message_norm ?? "",
    event.route_template,
    top ? `${top.symbol ?? ""}@${top.file ?? ""}:${top.line ?? ""}` : "",
  ].join("|");
}

function transmit(event: ClientTelemetryEvent): void {
  if (!state) return;
  if (state.tripped) return; // circuit breaker open
  const now = Date.now();
  if (now < state.rateLimitedUntil) return; // ingest told us to back off
  if (!withinRateLimit()) return;
  if (Math.random() > state.sampleRate) return; // sampling
  if (!state.throttle.admit(signatureOf(event), now)) return; // identical burst

  state.sentTimestamps.push(now);
  // DSN-mode: serialize a Sentry envelope sent as text/plain (CORS-safelisted →
  // no preflight; auth rides in the envelope header's dsn field). Generic mode:
  // the raw scrubbed-event JSON to the configured ingest URL (the §3.3 contract).
  const dsnMode = state.dsn !== null;
  const body = dsnMode
    ? toSentryEnvelope(event, state.dsn as string)
    : JSON.stringify(event);
  const contentType = dsnMode ? "text/plain;charset=UTF-8" : "application/json";
  const url = state.transmitUrl;

  // While the page is hiding a fetch may never complete, so hand the envelope
  // to sendBeacon. Its ``true`` means only "queued": the ingest's answer is
  // unobservable, so it is neither success nor failure for the breaker.
  if (state.pageHiding && queueViaSendBeacon(url, body, contentType)) return;

  // The live-page transport: a keepalive fetch whose answer we read, so
  // Sentry's 429 reaches the rate limiter and a non-2xx reaches the breaker.
  // A rejection is an UNKNOWN outcome: the network or the keepalive body quota
  // may have stopped the request before it left, but a CORS-blocked read of an
  // answer the ingest already accepted rejects with the same TypeError, and
  // the two cannot be told apart. So it is never re-sent (that could duplicate
  // an event), it opens the conservative backoff window, and it counts toward
  // the breaker so a sustained outage stops the beacon. The trailing catch
  // keeps a throw in our own handlers from becoming an unhandled rejection
  // that this beacon would then capture about itself.
  try {
    fetchKeepalive(url, body, contentType)
      .then(onIngestResponse, onUnknownOutcome)
      .catch(() => {
        /* never let the beacon's own bookkeeping surface as an incident */
      });
  } catch {
    onUnknownOutcome();
  }
}

/** A send whose outcome could not be observed: back off, and count it. */
function onUnknownOutcome(): void {
  if (!state) return;
  state.rateLimitedUntil = Math.max(
    state.rateLimitedUntil,
    Date.now() + DEFAULT_RATE_LIMIT_BACKOFF_MS
  );
  onTransmitFailure();
}

/** Hand an envelope to sendBeacon; true when the browser queued it. Unobserved. */
function queueViaSendBeacon(
  url: string,
  body: string,
  contentType: string
): boolean {
  if (
    typeof navigator === "undefined" ||
    typeof navigator.sendBeacon !== "function"
  ) {
    return false;
  }
  try {
    return navigator.sendBeacon(url, new Blob([body], { type: contentType }));
  } catch {
    return false;
  }
}

function fetchKeepalive(
  url: string,
  body: string,
  contentType: string
): Promise<Response> {
  // Use the ORIGINAL fetch (captured before we wrapped it) so our own beacon
  // POST never re-enters the fetch wrapper / observes itself.
  const f = state?.originalFetch ?? fetch;
  return f(url, {
    method: "POST",
    body,
    keepalive: true,
    // text/plain (DSN mode) is a CORS-safelisted content type, so this POST
    // is a "simple" request — no preflight against the ingest. Whether the
    // ingest's CORS answer exposes its rate-limit headers to this page is
    // unmeasured; when it does not, a 429 falls back to the 60 s default.
    headers: { "Content-Type": contentType },
    // No credentials — the ingest origin is decoupled from the app (§3.3) and
    // we never want to attach app cookies to telemetry.
    credentials: "omit",
    mode: "cors",
  });
}

/**
 * Classify the ingest's answer. A rate-limit signal opens the backoff window
 * whatever the status. A 2xx is success; a 429 is neither (the ingest is up
 * and told us to wait, which the window already honours); any other status
 * is a failure for the breaker.
 */
function onIngestResponse(res: Response): void {
  if (!state) return;
  const backoffMs = rateLimitBackoffMs(res);
  if (backoffMs !== null) {
    state.rateLimitedUntil = Math.max(
      state.rateLimitedUntil,
      Date.now() + Math.min(backoffMs, MAX_RATE_LIMIT_BACKOFF_MS)
    );
  }
  if (res.status === 429) return;
  if (res.status >= 200 && res.status < 300) onTransmitSuccess();
  else onTransmitFailure();
}

/**
 * How long the ingest asked us to stop, in ms, or ``null`` for no limit.
 *
 * ``X-Sentry-Rate-Limits`` (format
 * ``<retry_after>:<categories>:<scope>[:<reason>[:<namespaces>]]``, groups
 * comma-separated, categories semicolon-separated, empty categories = all)
 * wins when present; else on a 429 ``Retry-After`` (delta-seconds or an
 * HTTP-date); else on a 429 a conservative 60 s default, which also covers a
 * 429 whose headers CORS hides from this page. The beacon sends only error
 * events, so only groups that cover the ``error`` category (or every
 * category) apply. The precedence follows Sentry's documented header format;
 * it has not been measured against the live ingest. The caller caps the
 * result at an hour.
 */
function rateLimitBackoffMs(res: Response): number | null {
  const limits = res.headers.get("X-Sentry-Rate-Limits");
  if (limits) {
    let maxMs: number | null = null;
    for (const group of limits.split(",")) {
      const [retryAfter = "", categories = ""] = group.trim().split(":");
      const seconds = Number.parseInt(retryAfter, 10);
      const delayMs = (Number.isNaN(seconds) ? 60 : seconds) * 1000;
      const cats = categories.split(";").filter(Boolean);
      if (cats.length === 0 || cats.includes("error")) {
        maxMs = Math.max(maxMs ?? 0, delayMs);
      }
    }
    return maxMs;
  }
  if (res.status !== 429) return null;
  return parseRetryAfterMs(res.headers.get("Retry-After"));
}

function parseRetryAfterMs(header: string | null): number {
  if (!header) return DEFAULT_RATE_LIMIT_BACKOFF_MS;
  const seconds = Number.parseInt(header, 10);
  if (!Number.isNaN(seconds)) return seconds * 1000;
  const date = Date.parse(header);
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  return DEFAULT_RATE_LIMIT_BACKOFF_MS;
}

function onTransmitSuccess(): void {
  if (!state) return;
  state.consecutiveFailures = 0;
}

function onTransmitFailure(): void {
  if (!state) return;
  state.consecutiveFailures += 1;
  if (state.consecutiveFailures >= CIRCUIT_BREAKER_THRESHOLD) {
    state.tripped = true;
  }
}

// --- the central capture path ------------------------------------------------

function capture(
  partial: Pick<ClientTelemetryEvent, "kind" | "error_name"> &
    Partial<ClientTelemetryEvent> & { _rawStack?: string }
): void {
  if (!state) return;
  // Opt-out is checked at install AND here (in case it flips mid-session).
  if (isOptedOut()) return;

  const stack = partial.stack_top ?? scrubStack(partial._rawStack, MAX_FRAMES);
  const origin =
    typeof window !== "undefined" ? (window.location?.origin ?? "") : "";

  // Carve-out: drop third-party / extension-injected errors (§4.1).
  if (!isOwnBundleStack(stack, origin)) return;

  const { _rawStack: _omit, ...rest } = partial;
  void _omit;
  const event = buildEvent({ ...rest, stack_top: stack });
  transmit(event);
}

// --- listeners ---------------------------------------------------------------

function handleWindowError(
  message: string | Event,
  source?: string,
  lineno?: number,
  colno?: number,
  error?: Error
): void {
  const errorName = error?.name ?? "Error";
  const rawMessage =
    typeof message === "string" ? message : (error?.message ?? "");
  const stack = error?.stack
    ? scrubStack(error.stack, MAX_FRAMES)
    : source
      ? [
          scrubFrame({
            symbol: "<global>",
            file: source,
            line: lineno,
            column: colno,
          }),
        ]
      : [];

  const isHydration = /hydrat/i.test(rawMessage);
  capture({
    kind: isHydration ? "hydration_error" : "window_error",
    error_name: errorName,
    error_message_norm: normalizeErrorMessage(errorName, rawMessage),
    stack_top: stack,
  });
}

function handleRejection(ev: PromiseRejectionEvent): void {
  const reason = ev.reason;
  let errorName = "UnhandledRejection";
  let rawMessage = "";
  let rawStack: string | undefined;
  if (reason instanceof Error) {
    errorName = reason.name;
    rawMessage = reason.message;
    rawStack = reason.stack;
  } else if (typeof reason === "string") {
    rawMessage = reason;
  }
  capture({
    kind: "unhandled_rejection",
    error_name: errorName,
    error_message_norm: normalizeErrorMessage(errorName, rawMessage),
    _rawStack: rawStack,
  });
}

function handleCspViolation(ev: SecurityPolicyViolationEvent): void {
  capture({
    kind: "csp_violation",
    error_name: "SecurityPolicyViolation",
    error_message_norm: `SecurityPolicyViolation:${ev.violatedDirective || "unknown"}`,
    request_host: scrubHost(ev.blockedURI || ""),
    failure_class: "opaque",
  });
}

/**
 * Wrap ``window.fetch`` to observe fetch / CORS / network failures. A rejected
 * fetch (``TypeError: Failed to fetch``) is the worked-example signal — it
 * fires for CORS-blocked + DNS + network-down requests. We classify by the
 * error + (when reachable) the response status.
 */

/**
 * Analytics/tag hosts whose failures are NOT incidents.
 *
 * WHY THIS GATE EXISTS. Measured on production 2026-08-26, a single ANONYMOUS
 * page load emitted ~4 error events — Google Analytics CORS/opaque failures
 * plus the expected 401s below — and the Sentry project was returning HTTP 429
 * (quota exhausted) on every envelope. The consequence is not just noise: a
 * full quota means REAL errors are dropped at ingest, so the signal this
 * beacon exists to carry was crowded out by non-signal. On the same day an
 * outage that white-screened every authenticated page produced no Sentry event
 * at all.
 *
 * WHY A NARROW DENYLIST AND NOT "first-party only". Observing CROSS-ORIGIN
 * failures is this beacon's stated purpose — a CORS block is the worked
 * example in its own header, and `beacon.test.ts` pins that behaviour. So the
 * rule cannot be "only our own hosts". What is actually noise is the analytics
 * the app itself embeds (`components/marketing-analytics.tsx`, mounted only in
 * documents entered on a marketing page): those requests are blocked by
 * ad-blockers and tracking protection on a large fraction of loads, which says
 * nothing about this app's health.
 *
 * Suffix-matched so regional shards (`region1.google-analytics.com`) are
 * covered without enumerating them. Extend per-deployment with
 * `NEXT_PUBLIC_TELEMETRY_IGNORE_HOSTS` (comma-separated suffixes) rather than
 * editing this list for a one-off embed.
 */
const DEFAULT_IGNORED_HOST_SUFFIXES = [
  "google-analytics.com",
  "googletagmanager.com",
  "analytics.google.com",
] as const;

function ignoredHostSuffixes(): string[] {
  const extra = (process.env.NEXT_PUBLIC_TELEMETRY_IGNORE_HOSTS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return [...DEFAULT_IGNORED_HOST_SUFFIXES, ...extra];
}

/** True when a failure against `host` should NOT become an incident. */
function isIgnoredHost(host: string | undefined): boolean {
  if (!host) return false; // relative/bundle request — ours by construction
  const h = host.toLowerCase();
  return ignoredHostSuffixes().some(
    (suffix) => h === suffix || h.endsWith(`.${suffix}`)
  );
}

/**
 * HTTP statuses that are ANSWERS, not failures.
 *
 * 401 is the correct, expected reply to an unauthenticated probe: every
 * anonymous page load asks `/auth/users/me` and `/users/me/preferences` and is
 * told "not signed in". Recording that as an error makes the error rate a
 * function of logged-out traffic.
 *
 * 403 is deliberately NOT here: "authenticated but not allowed" can be a real
 * authorization defect, and it is not emitted on every anonymous load.
 */
function isExpectedStatus(status: number): boolean {
  return status === 401;
}

/**
 * Report a React render error caught by an ErrorBoundary.
 *
 * Public because `components/error-boundary.tsx` is the only caller and lives
 * outside this module. It routes through `capture()` like every other incident
 * so React errors inherit the same scrubbing, sampling, rate limit and circuit
 * breaker rather than growing a second reporting path.
 *
 * No-op when the beacon is not installed (OSS/dev, or opted out), so the
 * boundary can call it unconditionally.
 */
export function captureReactError(error: Error, componentStack?: string): void {
  if (!state) return;
  capture({
    kind: "react_error",
    error_name: error?.name ?? "Error",
    error_message_norm: normalizeErrorMessage(
      error?.name ?? "Error",
      error?.message
    ),
    // Prefer the component stack: for a render error it names the failing
    // component, which the JS stack (minified, framework-heavy) does not.
    _rawStack: componentStack ?? error?.stack,
  });
}

function installFetchWrapper(): void {
  if (!state || typeof window === "undefined") return;
  const original = window.fetch.bind(window);
  state.originalFetch = original;

  const wrapped: typeof fetch = async (input, init) => {
    const url = requestUrlOf(input);
    const host = scrubHost(url);
    // NEVER observe our OWN beacon traffic (avoid feedback loops + self-noise).
    if (state && host && state.ingestHost && host === state.ingestHost) {
      return original(input as RequestInfo, init);
    }
    try {
      const res = await original(input as RequestInfo, init);
      // A successful network round-trip. Surface only error statuses, and only
      // excluding embedded analytics — see isIgnoredHost / isExpectedStatus.
      if (
        !res.ok &&
        res.status >= 400 &&
        !isExpectedStatus(res.status) &&
        !isIgnoredHost(host)
      ) {
        capture({
          kind: "fetch_failure",
          error_name: "HttpError",
          error_message_norm: `HttpError:${res.status}`,
          request_host: host,
          request_path_tmpl: scrubPathTemplate(url),
          failure_class: res.status >= 500 ? "http_5xx" : "http_4xx",
          http_status: res.status,
        });
      } else if (
        res.type === "opaque" &&
        res.status === 0 &&
        !isIgnoredHost(host)
      ) {
        // Opaque response — often a no-cors / blocked cross-origin read.
        capture({
          kind: "cors_failure",
          error_name: "OpaqueResponse",
          error_message_norm: "OpaqueResponse:opaque",
          request_host: host,
          request_path_tmpl: scrubPathTemplate(url),
          failure_class: "opaque",
        });
      }
      return res;
    } catch (err) {
      // A thrown fetch = network/CORS/DNS failure (the worked-example path:
      // `TypeError: Failed to fetch`). Classify as cors_failure when the
      // request crossed an origin (the most likely cause + the §5 incident),
      // network otherwise.
      const e = err as Error;
      const crossOrigin =
        !!host &&
        typeof window !== "undefined" &&
        host !== window.location?.host;
      // A thrown fetch to embedded analytics is almost always an ad-blocker or
      // tracking-protection block, not our defect. Re-throw either way — we
      // observe, we never swallow the app's error.
      if (isIgnoredHost(host)) throw err;
      // An aborted request (AbortController, or the navigation that tore it
      // down) is the caller's decision, not a failure. Capturing it emitted a
      // Sentry envelope on every navigation clicked right after load (coord
      // finding 687e0dbd).
      if (isAborted(err, input, init)) throw err;
      capture({
        kind: crossOrigin ? "cors_failure" : "fetch_failure",
        error_name: e?.name ?? "TypeError",
        error_message_norm: normalizeErrorMessage(
          e?.name ?? "TypeError",
          e?.message
        ),
        request_host: host,
        request_path_tmpl: scrubPathTemplate(url),
        failure_class: crossOrigin ? "cors" : "network",
        _rawStack: e?.stack,
      });
      throw err; // re-throw — we observe, never swallow the app's error
    }
  };
  window.fetch = wrapped;
}

/**
 * Was this request aborted by its caller rather than failed? A timeout is a
 * failure even though it aborts through the same signal: the app's own client
 * timeouts abort with a ``TimeoutError`` reason (``lib/abort-reasons.ts``'s
 * ``timeoutAbortReason``, or ``AbortSignal.timeout``), and those stay incidents.
 * Otherwise an ``AbortError`` rejection, or a signal aborted with an
 * ``AbortError`` reason (the default for ``controller.abort()`` and for a
 * navigation), is the caller's decision. A rejection once the page is hiding
 * is the document being torn down, not a defect.
 */
function isAborted(
  err: unknown,
  input: RequestInfo | URL,
  init: RequestInit | undefined
): boolean {
  const nameOf = (x: unknown) => (x as { name?: unknown } | null)?.name;
  const signal =
    init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const reason = signal?.aborted ? signal.reason : undefined;
  if (nameOf(err) === "TimeoutError" || nameOf(reason) === "TimeoutError") {
    return false;
  }
  if (nameOf(err) === "AbortError" || nameOf(reason) === "AbortError") {
    return true;
  }
  return state?.pageHiding === true;
}

function requestUrlOf(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  if (input instanceof Request) return input.url;
  return String(input);
}

// --- install / teardown ------------------------------------------------------

/**
 * Install the beacon. NO-OP unless the counsel-gated flag is on AND the user is
 * not opted out (GPC/DNT). Idempotent — a second call while installed is a
 * no-op. Returns ``true`` if listeners were installed, ``false`` otherwise.
 */
export function installBeacon(): boolean {
  // --- the hard gate (see file header — counsel-review gate) ---
  if (!isBeaconEnabled()) return false;
  if (typeof window === "undefined") return false; // SSR no-op
  if (isOptedOut()) return false; // GPC/DNT → drop at source, install nothing
  if (state?.installed) return true; // idempotent

  const ingestUrl = process.env.NEXT_PUBLIC_TELEMETRY_INGEST_URL;
  // CRITICAL: a dedicated ingest origin, NEVER derived from NEXT_PUBLIC_API_URL
  // (§3.3 sensor integrity). With no dedicated ingest URL configured we install
  // NOTHING — we will not fall back to the app API.
  if (!ingestUrl || !ingestUrl.trim()) return false;

  // Vendor detection: if the ingest URL parses as a Sentry DSN, switch to the
  // Sentry-envelope transport; otherwise keep the generic raw-JSON contract.
  const trimmedIngestUrl = ingestUrl.trim();
  const parsedDsn = parseDsn(trimmedIngestUrl);
  const dsn = parsedDsn ? trimmedIngestUrl : null;
  const transmitUrl =
    (dsn && envelopeEndpoint(trimmedIngestUrl)) || trimmedIngestUrl;

  // Self-observation exclusion host: the DSN's ingest host in DSN-mode (so the
  // fetch wrapper never observes our own envelope POST), else the ingest URL host.
  let ingestHost: string | null = null;
  if (parsedDsn) {
    ingestHost = parsedDsn.host;
  } else {
    try {
      ingestHost = new URL(trimmedIngestUrl).host;
    } catch {
      ingestHost = null;
    }
  }

  const sampleRateRaw = process.env.NEXT_PUBLIC_TELEMETRY_SAMPLE_RATE;
  const sampleRate = sampleRateRaw
    ? Math.max(0, Math.min(1, Number(sampleRateRaw) || DEFAULT_SAMPLE_RATE))
    : DEFAULT_SAMPLE_RATE;

  state = {
    installed: true,
    ingestUrl: trimmedIngestUrl,
    transmitUrl,
    dsn,
    ingestHost,
    release: resolveRelease(),
    sampleRate,
    sentTimestamps: [],
    consecutiveFailures: 0,
    tripped: false,
    rateLimitedUntil: 0,
    throttle: createSignatureThrottle({
      windowMs: SIGNATURE_THROTTLE_MS,
      max: SIGNATURE_THROTTLE_MAX,
    }),
    pageHiding: false,
    prevOnError: window.onerror ?? null,
    prevOnRejection: null,
    originalFetch: null,
    cspListener: null,
    pageHideListener: null,
    pageShowListener: null,
  };

  // window.onerror — chain to any previous handler.
  const prevOnError = window.onerror;
  window.onerror = function (message, source, lineno, colno, error) {
    try {
      handleWindowError(message, source, lineno, colno, error);
    } catch {
      /* never let the beacon break the app */
    }
    if (typeof prevOnError === "function") {
      return prevOnError.call(this, message, source, lineno, colno, error);
    }
    return false;
  };

  // unhandledrejection
  const rejectionListener = (ev: PromiseRejectionEvent) => {
    try {
      handleRejection(ev);
    } catch {
      /* swallow — never break the app */
    }
  };
  state.prevOnRejection = rejectionListener;
  window.addEventListener("unhandledrejection", rejectionListener);

  // CSP violations
  const cspListener = (ev: SecurityPolicyViolationEvent) => {
    try {
      handleCspViolation(ev);
    } catch {
      /* swallow */
    }
  };
  state.cspListener = cspListener;
  document.addEventListener("securitypolicyviolation", cspListener);

  // Page lifecycle: while hiding, only sendBeacon can still deliver; a
  // bfcache restore (pageshow) returns to the observed fetch transport.
  const pageHideListener = () => {
    if (state) state.pageHiding = true;
  };
  const pageShowListener = () => {
    if (state) state.pageHiding = false;
  };
  state.pageHideListener = pageHideListener;
  state.pageShowListener = pageShowListener;
  window.addEventListener("pagehide", pageHideListener);
  window.addEventListener("pageshow", pageShowListener);

  // fetch wrapper (fetch / CORS / network failures)
  installFetchWrapper();

  return true;
}

/**
 * Tear down the beacon (restore wrapped globals + remove listeners). Primarily
 * for tests / hot-reload; production installs once and leaves it.
 */
export function uninstallBeacon(): void {
  if (!state) return;
  if (typeof window !== "undefined") {
    if (state.originalFetch) window.fetch = state.originalFetch;
    if (state.prevOnRejection)
      window.removeEventListener("unhandledrejection", state.prevOnRejection);
    if (state.cspListener)
      document.removeEventListener(
        "securitypolicyviolation",
        state.cspListener
      );
    if (state.pageHideListener)
      window.removeEventListener("pagehide", state.pageHideListener);
    if (state.pageShowListener)
      window.removeEventListener("pageshow", state.pageShowListener);
    window.onerror = state.prevOnError;
  }
  state = null;
}

/** Test-only: is the beacon currently installed? */
export function __isInstalledForTests(): boolean {
  return !!state?.installed;
}
