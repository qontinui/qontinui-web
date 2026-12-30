/**
 * Ξ_ClientTelemetry — the client beacon (plan §3.1 / §3.2 / §3.3 / §3.6).
 *
 * Plans: 2026-05-31-twin-client-telemetry-layer (the § references), and
 * 2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry
 * (the in-house target and the opt-out setting).
 *
 * WHEN IT RUNS. ``NEXT_PUBLIC_TELEMETRY_BEACON_ENABLED`` is the operator's kill
 * switch: unless it is exactly ``"1"``, ``installBeacon`` installs no listeners
 * and sends nothing. It is inlined at build, so changing it takes a redeploy.
 * Whether real users' reports may keep going to Sentry is the operator's to
 * decide, in coord question a81b6b7d-a504-4a3c-99d4-9b83e0ab6f95.
 *
 * WHERE IT SENDS. Up to two targets, each installed only when the build gives
 * it an address, and each with its own limits, so one refusing never silences
 * the other:
 *  - Sentry, at ``NEXT_PUBLIC_TELEMETRY_INGEST_URL``: incidents;
 *  - the in-house ingest, at ``NEXT_PUBLIC_TELEMETRY_INHOUSE_PATH``: incidents
 *    and page signals. That is a path on this site's own origin, which the
 *    server proxies to an upstream with a variable of its own
 *    (``inhouse-target.ts``).
 * CRITICAL: neither address is EVER derived from ``NEXT_PUBLIC_API_URL``. The
 * worked-example bug WAS a wrong API URL, and the sensor must not share the
 * failure mode it observes (§3.3 / real-user-observation §4 sensor integrity).
 *
 * What it does (when enabled AND not opted out):
 *  - installs ``window.onerror``, ``window.onunhandledrejection``, a ``fetch``
 *    wrapper (fetch/CORS/network failures), and a ``securitypolicyviolation``
 *    (CSP) listener;
 *  - on each incident: scrub (§3.2) → build a ClientTelemetryEvent → send;
 *  - transmits via an OBSERVED ``fetch(keepalive:true)`` (to Sentry,
 *    ``navigator.sendBeacon`` while the page is hiding, where a fetch may not
 *    complete);
 *  - applies, per target, a rate-limit + circuit-breaker, a per-signature burst
 *    throttle, and the ingest's own 429 rate-limit window. Sentry samples each
 *    incident; the in-house target samples the page load;
 *  - honors GPC (``navigator.globalPrivacyControl === true``), DNT
 *    (``navigator.doNotTrack === "1"``) and the opt-out setting this browser
 *    may hold → drops at source;
 *  - drops an error the window reports that comes only from someone else's
 *    script: a browser extension's, or another site's (§4.1).
 */

import { createInhouseTarget, inhousePath } from "./inhouse-target";
import { startPageSignals, stopPageSignals } from "./page-signals";
import { resolveRelease } from "./release";
import {
  browserFamily,
  namesInRoute,
  normalizeErrorMessage,
  parseStack,
  type RawFrame,
  type RouteParams,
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
import type { ClientTelemetryEvent, TelemetryTarget } from "./types";

// --- configuration knobs (conservative defaults) ----------------------------

/** Fraction of incidents to send to Sentry (client-side sampling). 1.0 = all. */
const DEFAULT_SAMPLE_RATE = 1.0;
/** Max events one target is sent per rolling window before the rest drop. */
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

/** One target and its own limits: nothing here is shared between two (D7). */
interface TargetState {
  readonly target: TelemetryTarget;
  /** Origin plus path of the target's URL: how our own requests are told. */
  readonly endpoint: string | null;
  // rate-limit ring
  sentTimestamps: number[];
  // circuit breaker
  consecutiveFailures: number;
  tripped: boolean;
  /**
   * Epoch ms before which nothing is sent: the window of a 429, or the back-off
   * after a send whose outcome is unknown.
   */
  rateLimitedUntil: number;
  /** Per-incident-signature burst throttle. */
  throttle: SignatureThrottle;
}

interface BeaconState {
  installed: boolean;
  targets: TargetState[];
  /** The one of them that is ours, or null: Sentry is for incidents alone. */
  inhouse: TargetState | null;
  release: string;
  /** True between ``pagehide`` and ``pageshow``: the page is going away. */
  pageHiding: boolean;
  /** The fetch found at install, bound: what the wrapper and every send call. */
  originalFetch: typeof fetch;
  // teardown handles
  prevFetch: typeof fetch;
  wrappedFetch: typeof fetch | null;
  prevOnError: OnErrorEventHandler | null;
  onError: OnErrorEventHandler | null;
  prevOnRejection: ((ev: PromiseRejectionEvent) => void) | null;
  cspListener: ((ev: SecurityPolicyViolationEvent) => void) | null;
  pageHideListener: (() => void) | null;
  pageShowListener: (() => void) | null;
}

let state: BeaconState | null = null;

// --- gating ------------------------------------------------------------------

/**
 * The operator's kill switch: the beacon is OFF unless
 * ``NEXT_PUBLIC_TELEMETRY_BEACON_ENABLED`` is exactly ``"1"`` (see the file
 * header). Unset is off.
 */
export function isBeaconEnabled(): boolean {
  return process.env.NEXT_PUBLIC_TELEMETRY_BEACON_ENABLED === "1";
}

/** Can this build report at all: switched on, with an address to send to? */
export function isReportingActive(): boolean {
  return (
    isBeaconEnabled() && (sentryIngestUrl() !== "" || inhousePath() !== "")
  );
}

/**
 * Where this browser keeps an opt-out made with the in-product control. Only
 * ``"1"`` opts out. It is the one thing the beacon ever has stored on a device,
 * and only when a person uses that control.
 */
const TELEMETRY_OPT_OUT_KEY = "qontinui.telemetry.optOut";

function optOutSaved(): boolean {
  try {
    return window.localStorage.getItem(TELEMETRY_OPT_OUT_KEY) === "1";
  } catch {
    // No window, or a browser that refuses storage. An opt-out saved before it
    // began to refuse cannot be read, and does not hold until it can.
    return false;
  }
}

/**
 * Switched off with the control, in a browser that did not save it. Page memory,
 * like the uninstalled beacon: both last until the page is loaded again.
 */
let offUntilReload = false;

/**
 * Why nothing may be sent from this browser, or ``null`` when it may:
 * ``browser_signal`` for Global Privacy Control or Do-Not-Track (plan §3.6),
 * else ``local_setting`` for the opt-out control, or ``not_saved`` when the
 * browser did not keep what the control was told.
 */
export function optOutReason():
  | "browser_signal"
  | "local_setting"
  | "not_saved"
  | null {
  if (typeof navigator === "undefined") return null;
  const nav = navigator as Navigator & {
    globalPrivacyControl?: boolean;
    msDoNotTrack?: string;
  };
  if (nav.globalPrivacyControl === true) return "browser_signal";
  // DNT can live on navigator or window; "1" / "yes" both mean opt-out.
  const dnt =
    nav.doNotTrack ??
    nav.msDoNotTrack ??
    (typeof window !== "undefined"
      ? (window as Window & { doNotTrack?: string }).doNotTrack
      : undefined);
  if (dnt === "1" || dnt === "yes") return "browser_signal";
  if (optOutSaved()) return "local_setting";
  return offUntilReload ? "not_saved" : null;
}

/** When this browser is opted out, everything is dropped at source. */
export function isOptedOut(): boolean {
  return optOutReason() !== null;
}

// --- whose script an error comes from (§4.1) ---------------------------------
//
// Another site's script is one from another origin, even one this site chose to
// load.

/**
 * What a browser says in place of an error in another site's script that it
 * keeps from the page (the HTML standard's "muted errors"). It comes with no
 * stack, so nothing tells whether ours had called that script.
 */
const MUTED_ERROR = "Script error.";

/**
 * Is this the address of a script that an extension or an app put into the page,
 * or of another site's? ``null`` when it is no address: eval'd code has none,
 * and says nothing.
 */
function isSomeoneElses(file: string): boolean | null {
  // WebKit masks an extension's address as the second (bug 246010), and gives
  // the third to a script that an app puts into its web view.
  if (/^([a-z-]+-extension|webkit-masked-url|user-script):/i.test(file)) {
    return true;
  }
  try {
    const { protocol, origin } = new URL(file);
    return /^https?:$/.test(protocol) && origin !== window.location.origin;
  } catch {
    return null;
  }
}

/**
 * Is every script that an error's stack names someone else's? One that names a
 * script of ours, or none at all, is ours to report. A browser gives only the
 * innermost frames, Chrome ten and Firefox 128: when all of them are someone
 * else's, nothing shows that ours made the first call. An inline script that an
 * extension writes into the page cannot be told from the page's own: a browser
 * gives it the page's address, or none.
 *
 * This needs the frames as the browser gave them. Scrubbing takes the scheme and
 * the host off a file.
 *
 * Not for a failed request. An extension may wrap ``fetch`` too, and a request
 * of ours can then fail with a stack that names only the extension.
 */
function isForeign(frames: RawFrame[]): boolean {
  const answers = frames.map((frame) => isSomeoneElses(frame.file ?? ""));
  return answers.includes(true) && !answers.includes(false);
}

// --- event construction ------------------------------------------------------

/** The route of the page the router shows, as a template. */
let shownRoute = "/";

/**
 * Every name the router has given as a route parameter since the page load. A
 * request can fail, or be tried again, after the visitor has left the page it
 * was for. A name in an address's query is not among them.
 */
const namesSeen = new Set<string>();

/**
 * Tell the beacon which page the router shows, on every navigation. People
 * choose parts of many addresses (a wiki page's name, a session's), and only
 * the router can tell those from the words of the route. The path comes from it
 * as well, not from the address bar, which Back changes before the router does.
 */
export function setPage(pathname: string, params: RouteParams | null): void {
  const names = namesInRoute(params);
  for (const name of names) namesSeen.add(name);
  shownRoute = scrubPathTemplate(pathname, undefined, names) ?? "/";
}

/**
 * The path of a request, as a report may name it. The router asks for a page by
 * that page's address (Next marks the request with ``_rsc``) before it says
 * which parts of it are names, so there the path is left out.
 */
function reportedPath(url: string): string | undefined {
  if (/[?&]_rsc=/.test(url)) return "/:page";
  return scrubPathTemplate(url, undefined, namesSeen);
}

function buildEvent(
  partial: Pick<ClientTelemetryEvent, "kind" | "error_name"> &
    Partial<ClientTelemetryEvent>
): ClientTelemetryEvent {
  const origin =
    typeof window !== "undefined" ? (window.location?.origin ?? "") : "";

  return {
    event_id: makeUuid(),
    client_ts: new Date().toISOString(),
    kind: partial.kind,
    release: state?.release ?? resolveRelease(),
    surface: "web",
    origin,
    route_template: partial.route_template ?? shownRoute,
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
    vital_name: partial.vital_name,
    vital_rating: partial.vital_rating,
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

function withinRateLimit(to: TargetState, now: number): boolean {
  to.sentTimestamps = to.sentTimestamps.filter(
    (t) => now - t < RATE_LIMIT_WINDOW_MS
  );
  return to.sentTimestamps.length < RATE_LIMIT_MAX;
}

/**
 * Identity of an event for the burst throttle: what makes two "the same".
 * The top scrubbed frame and the route keep distinct errors of one class
 * apart; an HTTP-status failure has no frames, so a burst of one status on one
 * path from one route still collapses.
 */
function signatureOf(event: ClientTelemetryEvent): string {
  const top = event.stack_top[0];
  return [
    event.kind,
    event.failure_class ?? "",
    event.http_status ?? "",
    event.request_host ?? "",
    event.request_path_tmpl ?? "",
    event.error_message_norm ?? "",
    event.vital_name ?? "",
    event.vital_rating ?? "",
    event.route_template,
    top ? `${top.symbol ?? ""}@${top.file ?? ""}:${top.line ?? ""}` : "",
  ].join("|");
}

/** Give an incident to every target. Each decides for itself whether to send. */
function transmit(event: ClientTelemetryEvent): void {
  if (!state) return;
  for (const to of state.targets) transmitTo(to, event);
}

/** Give an event to the in-house target alone, if this page load has one. */
function transmitInhouse(event: ClientTelemetryEvent): void {
  if (state?.inhouse) transmitTo(state.inhouse, event);
}

function transmitTo(to: TargetState, event: ClientTelemetryEvent): void {
  if (!state) return;
  if (to.tripped) return; // circuit breaker open
  const now = Date.now();
  if (now < to.rateLimitedUntil) return; // ingest told us to back off
  if (!withinRateLimit(to, now)) return;
  const { eventSampleRate } = to.target;
  if (eventSampleRate !== undefined && Math.random() >= eventSampleRate) return;
  if (!to.throttle.admit(signatureOf(event), now)) return; // identical burst

  to.sentTimestamps.push(now);
  // A rejection is an UNKNOWN outcome: the network or the keepalive body quota
  // may have stopped the request before it left, but a CORS-blocked read of an
  // answer the ingest already accepted rejects with the same TypeError, and
  // the two cannot be told apart. So it is never re-sent (that could duplicate
  // an event), it opens the conservative backoff window, and it counts toward
  // the breaker so a sustained outage stops the target. The trailing catch
  // keeps a throw in our own handlers from becoming an unhandled rejection
  // that this beacon would then capture about itself.
  try {
    to.target
      .send(event, { fetch: state.originalFetch, pageHiding: state.pageHiding })
      ?.then(
        (res) => onIngestResponse(to, res),
        () => onUnknownOutcome(to)
      )
      .catch(() => {
        /* never let the beacon's own bookkeeping surface as an incident */
      });
  } catch {
    onUnknownOutcome(to);
  }
}

/** A send whose outcome could not be observed: back off, and count it. */
function onUnknownOutcome(to: TargetState): void {
  to.rateLimitedUntil = Math.max(
    to.rateLimitedUntil,
    Date.now() + DEFAULT_RATE_LIMIT_BACKOFF_MS
  );
  onTransmitFailure(to);
}

/** The configured Sentry address, or ``""``. */
function sentryIngestUrl(): string {
  return process.env.NEXT_PUBLIC_TELEMETRY_INGEST_URL?.trim() ?? "";
}

/** The Sentry target, or ``null`` when the build has no address for it. */
function createSentryTarget(): TelemetryTarget | null {
  const ingestUrl = sentryIngestUrl();
  if (!ingestUrl) return null;

  // Vendor detection: if the ingest URL parses as a Sentry DSN, serialize a
  // Sentry envelope sent as text/plain (CORS-safelisted → no preflight; auth
  // rides in the envelope header's dsn field). Otherwise the raw scrubbed-event
  // JSON to the configured URL (the §3.3 contract).
  const dsn = parseDsn(ingestUrl) ? ingestUrl : null;
  const url = (dsn && envelopeEndpoint(dsn)) || ingestUrl;
  const contentType = dsn ? "text/plain;charset=UTF-8" : "application/json";

  // A rate of 0 counts: it sends Sentry nothing.
  const sampleRate = Number(
    process.env.NEXT_PUBLIC_TELEMETRY_SAMPLE_RATE?.trim() || DEFAULT_SAMPLE_RATE
  );
  return {
    url,
    eventSampleRate: Number.isFinite(sampleRate)
      ? Math.max(0, Math.min(1, sampleRate))
      : DEFAULT_SAMPLE_RATE,
    send(event, page) {
      const body = dsn ? toSentryEnvelope(event, dsn) : JSON.stringify(event);
      // While the page is hiding a fetch may never complete, so hand the
      // envelope to sendBeacon. Its ``true`` means only "queued": the ingest's
      // answer is unobservable, so it is neither success nor failure for the
      // breaker.
      if (page.pageHiding && queueViaSendBeacon(url, body, contentType)) {
        return null;
      }
      // The live-page transport: a keepalive fetch whose answer we read, so
      // Sentry's 429 reaches the rate limiter and a non-2xx the breaker.
      return page.fetch(url, {
        method: "POST",
        body,
        keepalive: true,
        // text/plain (DSN mode) is a CORS-safelisted content type, so this POST
        // is a "simple" request — no preflight against the ingest. Whether the
        // ingest's CORS answer exposes its rate-limit headers to this page is
        // unmeasured; when it does not, a 429 falls back to the 60 s default.
        headers: { "Content-Type": contentType },
        // No credentials — the ingest origin is decoupled from the app (§3.3)
        // and we never want to attach app cookies to telemetry.
        credentials: "omit",
        mode: "cors",
      });
    },
  };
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

/**
 * Classify the ingest's answer. A rate-limit signal opens the backoff window
 * whatever the status. A 2xx is success; a 429 is neither (the ingest is up
 * and told us to wait, which the window already honours); any other status
 * is a failure for the breaker.
 */
function onIngestResponse(to: TargetState, res: Response): void {
  const backoffMs = rateLimitBackoffMs(res);
  if (backoffMs !== null) {
    to.rateLimitedUntil = Math.max(
      to.rateLimitedUntil,
      Date.now() + Math.min(backoffMs, MAX_RATE_LIMIT_BACKOFF_MS)
    );
  }
  if (res.status === 429) return;
  if (res.status >= 200 && res.status < 300) to.consecutiveFailures = 0;
  else onTransmitFailure(to);
}

/**
 * How long the ingest asked us to stop, in ms, or ``null`` for no limit.
 *
 * ``X-Sentry-Rate-Limits`` (format
 * ``<retry_after>:<categories>:<scope>[:<reason>[:<namespaces>]]``, groups
 * comma-separated, categories semicolon-separated, empty categories = all)
 * wins when present; else on a 429 ``Retry-After`` (delta-seconds or an
 * HTTP-date); else on a 429 a conservative 60 s default, which also covers a
 * 429 whose headers CORS hides from this page. Sentry is sent only error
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

function onTransmitFailure(to: TargetState): void {
  to.consecutiveFailures += 1;
  if (to.consecutiveFailures >= CIRCUIT_BREAKER_THRESHOLD) to.tripped = true;
}

// --- the central capture path ------------------------------------------------

function capture(
  partial: Pick<ClientTelemetryEvent, "kind" | "error_name"> &
    Partial<ClientTelemetryEvent> & { _rawStack?: string },
  send: (event: ClientTelemetryEvent) => void = transmit
): void {
  if (!state) return;
  // Opt-out is checked at install AND here (in case it flips mid-session).
  if (isOptedOut()) return;

  // The callers are the app's own code: its requests, its sign-in page.
  try {
    const stack =
      partial.stack_top ?? scrubStack(partial._rawStack, MAX_FRAMES);
    const { _rawStack: _omit, ...rest } = partial;
    void _omit;
    const event = buildEvent({ ...rest, stack_top: stack });
    send(event);
  } catch {
    /* never let the beacon break the app */
  }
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
  const named = parseStack(error?.stack);
  // A script that does not parse gives an error whose stack has no frame.
  const frames =
    named.length > 0 || !source
      ? named
      : [{ symbol: "<global>", file: source, line: lineno, column: colno }];
  if (rawMessage === MUTED_ERROR || isForeign(frames)) return;

  const isHydration = /hydrat/i.test(rawMessage);
  capture({
    kind: isHydration ? "hydration_error" : "window_error",
    error_name: errorName,
    error_message_norm: normalizeErrorMessage(errorName, rawMessage),
    stack_top: frames.slice(0, MAX_FRAMES).map(scrubFrame),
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
  const frames = parseStack(rawStack);
  if (isForeign(frames)) return;
  capture({
    kind: "unhandled_rejection",
    error_name: errorName,
    error_message_norm: normalizeErrorMessage(errorName, rawMessage),
    stack_top: frames.slice(0, MAX_FRAMES).map(scrubFrame),
  });
}

function handleCspViolation(ev: SecurityPolicyViolationEvent): void {
  // A report-only policy blocked nothing (`next.config.mjs` sends one for
  // images). It is a measurement: Sentry, which is for incidents, is not told,
  // and the ingest does not count a ``report_only`` event as one.
  const reportOnly = ev.disposition === "report";
  capture(
    {
      kind: "csp_violation",
      error_name: "SecurityPolicyViolation",
      error_message_norm: `SecurityPolicyViolation:${ev.violatedDirective || "unknown"}`,
      request_host: scrubHost(ev.blockedURI || ""),
      failure_class: reportOnly ? "report_only" : "opaque",
    },
    reportOnly ? transmitInhouse : transmit
  );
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

/**
 * Report a sign-in, or the linking of a second account, that came back to
 * ``/auth/callback`` and failed: ``idp_error`` when the identity provider
 * returned an error, ``exchange_failed`` when it returned a code and this page
 * could not finish from there. The page does not call this for
 * ``access_denied``, which is what a person declining looks like.
 * Only Sentry is told which of the two it was.
 *
 * A visitor who leaves while the code is being exchanged is not counted. The
 * browser then rejects the page's request, which looks like a failure to it.
 *
 * No-op when the beacon is not installed, so the page can call it
 * unconditionally.
 */
export function captureAuthCallbackFailure(
  reason: "idp_error" | "exchange_failed"
): void {
  if (state?.pageHiding) return;
  capture({
    kind: "auth_callback_failure",
    error_name: "AuthCallbackFailure",
    error_message_norm: `AuthCallbackFailure:${reason}`,
  });
}

/**
 * Origin plus path of a request, or ``null`` when it is no URL. The host alone
 * would not do to tell our own requests by: the in-house target is on this
 * site's own host, where the app's same-origin requests go too.
 */
function endpointOf(rawUrl: string): string | null {
  try {
    const { origin, pathname } = new URL(rawUrl, window.location.origin);
    return origin + pathname;
  } catch {
    return null;
  }
}

function installFetchWrapper(installed: BeaconState): void {
  const original = installed.originalFetch;

  const wrapped: typeof fetch = async (input, init) => {
    const url = requestUrlOf(input);
    const endpoint = endpointOf(url);
    if (
      // Uninstalled, yet still called: a wrapper put on after ours holds it.
      state !== installed ||
      // NEVER observe our OWN beacon traffic (feedback loops + self-noise).
      (endpoint !== null &&
        installed.targets.some((to) => to.endpoint === endpoint))
    ) {
      return original(input as RequestInfo, init);
    }
    const host = scrubHost(url);
    // The page that asks. The visitor may have left it when the answer comes.
    const route_template = shownRoute;
    const requestFields = () => ({
      route_template,
      request_host: host,
      request_path_tmpl: reportedPath(url),
    });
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
          ...requestFields(),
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
          ...requestFields(),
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
        ...requestFields(),
        failure_class: crossOrigin ? "cors" : "network",
        _rawStack: e?.stack,
      });
      throw err; // re-throw — we observe, never swallow the app's error
    }
  };
  installed.wrappedFetch = wrapped;
  setGlobal("fetch", wrapped);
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
 * Set a global the beacon wraps. A script on the page may have made it
 * read-only, or given it by a getter alone. Then it stays as it is, and the
 * beacon does without what it would have seen there.
 */
function setGlobal<K extends "fetch" | "onerror">(
  name: K,
  value: (typeof window)[K]
): void {
  try {
    window[name] = value;
  } catch {
    // Locked: see above.
  }
}

function withOwnLimits(target: TelemetryTarget): TargetState {
  return {
    target,
    endpoint: endpointOf(target.url),
    sentTimestamps: [],
    consecutiveFailures: 0,
    tripped: false,
    rateLimitedUntil: 0,
    throttle: createSignatureThrottle({
      windowMs: SIGNATURE_THROTTLE_MS,
      max: SIGNATURE_THROTTLE_MAX,
    }),
  };
}

/**
 * Install the beacon. NO-OP unless the kill switch is on, this browser is not
 * opted out, and a target has an address (the in-house one counts only when
 * this page load is sampled). Idempotent — a second call while installed is a
 * no-op. Returns ``true`` if listeners were installed, ``false`` otherwise.
 */
export function installBeacon(): boolean {
  if (!isBeaconEnabled()) return false; // the operator's kill switch
  if (typeof window === "undefined") return false; // SSR no-op
  if (isOptedOut()) return false; // drop at source, install nothing
  if (state?.installed) return true; // idempotent

  const sentry = createSentryTarget();
  const inhouse = createInhouseTarget();
  // With no dedicated address configured we install NOTHING — we will not fall
  // back to the app API (§3.3 sensor integrity).
  if (!sentry && !inhouse) return false;
  const inhouseState = inhouse && withOwnLimits(inhouse);

  const installed: BeaconState = {
    installed: true,
    targets: [sentry && withOwnLimits(sentry), inhouseState].filter(
      (to) => to !== null
    ),
    inhouse: inhouseState || null,
    release: resolveRelease(),
    pageHiding: false,
    originalFetch: window.fetch.bind(window),
    prevFetch: window.fetch,
    wrappedFetch: null,
    prevOnError: window.onerror ?? null,
    onError: null,
    prevOnRejection: null,
    cspListener: null,
    pageHideListener: null,
    pageShowListener: null,
  };
  state = installed;

  // window.onerror — chain to any previous handler.
  const { prevOnError } = installed;
  installed.onError = function (message, source, lineno, colno, error) {
    try {
      // Unless uninstalled and still called by a handler put on after ours.
      if (state === installed) {
        handleWindowError(message, source, lineno, colno, error);
      }
    } catch {
      /* never let the beacon break the app */
    }
    if (typeof prevOnError === "function") {
      return prevOnError.call(this, message, source, lineno, colno, error);
    }
    return false;
  };
  setGlobal("onerror", installed.onError);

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

  // Page lifecycle: a bfcache restore (pageshow) undoes a pagehide.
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
  installFetchWrapper(installed);

  // Page signals go to the in-house target alone: Sentry is for incidents.
  if (inhouseState) {
    startPageSignals(shownRoute, (signal) => {
      if (isOptedOut()) return; // it may have flipped since install
      // The page_view goes out at once, from whatever installs the beacon. That can
      // be an effect of the opt-out control, inside the app's own error boundary,
      // where a throw would put the error card in the app's place.
      try {
        transmitTo(
          inhouseState,
          buildEvent({ ...signal, error_name: "", error_message_norm: "" })
        );
      } catch {
        /* never let the beacon break the app */
      }
    });
  }

  return true;
}

/**
 * Tear down the beacon: remove its listeners, and put back the globals it
 * wrapped. Switching reporting off does this on a live page, where other code
 * may have wrapped the same globals since, as the UI Bridge SDK and the dev
 * logger wrap ``fetch``. Then ours is inside theirs, and restoring would
 * discard theirs, so it stays where it is and passes everything through. So does
 * ours in a global that a script has locked since.
 */
export function uninstallBeacon(): void {
  if (!state) return;
  stopPageSignals();
  if (typeof window !== "undefined") {
    if (window.fetch === state.wrappedFetch)
      setGlobal("fetch", state.prevFetch);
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
    if (window.onerror === state.onError)
      setGlobal("onerror", state.prevOnError);
  }
  state = null;
}

/**
 * What the opt-out control does: switch reporting on or off, on this page at
 * once and on later ones if the browser keeps the setting.
 */
export function setReporting(on: boolean): void {
  // Before storage is touched, so off means off whatever the browser answers.
  if (!on) uninstallBeacon();
  try {
    if (on) window.localStorage.removeItem(TELEMETRY_OPT_OUT_KEY);
    else window.localStorage.setItem(TELEMETRY_OPT_OUT_KEY, "1");
  } catch {
    // Storage is refused: read back below, like any other write.
  }
  offUntilReload = !on && !optOutSaved();
  if (on) installBeacon();
}

/** Test-only: is the beacon currently installed? */
export function __isInstalledForTests(): boolean {
  return !!state?.installed;
}
