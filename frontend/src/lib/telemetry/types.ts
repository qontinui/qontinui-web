/**
 * Ξ_ClientTelemetry — client event types (plan §3.1).
 *
 * Plan: D:/qontinui-root/plans/2026-05-31-twin-client-telemetry-layer.md
 *
 * One structured, PRE-SCRUBBED event per client incident. These are real
 * users' browsers, so every field here is allowlisted (§3.2): we ship only
 * what is diagnostic-bearing AND non-identifying. NEVER cookies, localStorage,
 * form values, request/response bodies, secret values, or raw URLs.
 *
 * NOTE: ``ingest_ts`` (the server receive clock, §3.1) is SERVER-ONLY and is
 * therefore intentionally absent from the client event type — the client only
 * controls ``client_ts``.
 */

/**
 * What an event reports. The first ten are incidents (plan §3.1 ``kind`` enum):
 * something went wrong. The last two are page signals, which only the in-house
 * target carries: ``page_view``, one per sampled page load and the denominator
 * of every rate, and ``web_vital``, how the page felt to use. They are the kinds
 * the ingest stores, in its order (``STORED_KINDS`` in
 * ``backend/app/services/client_telemetry_store.py``); a backend test pins the
 * two equal.
 */
export type ClientTelemetryKind =
  | "console_error"
  | "unhandled_rejection"
  | "window_error"
  | "fetch_failure"
  | "cors_failure"
  | "csp_violation"
  | "auth_callback_failure"
  | "resource_error"
  | "hydration_error"
  | "react_error"
  | "page_view"
  | "web_vital";

/** The web vitals the in-house target carries. */
export type WebVitalName = "LCP" | "INP" | "CLS";

/** A web vital as a rating. The measured value is never sent. */
export type WebVitalRating = "good" | "needs-improvement" | "poor";

/** The network failure classification (plan §3.1 ``failure_class`` enum). */
export type ClientTelemetryFailureClass =
  | "cors"
  | "network"
  | "dns"
  | "timeout"
  | "http_4xx"
  | "http_5xx"
  | "opaque"
  /** A report-only policy's violation: nothing failed. */
  | "report_only";

/**
 * A single stack frame — SYMBOL name + ``file:line`` only (plan §3.2). NEVER
 * raw eval/inline source content. Symbolication to source-map names happens
 * server-side; the client ships whatever the runtime exposed (already just
 * symbol + location).
 */
export interface ClientTelemetryFrame {
  /** Resolved symbol name, e.g. ``getCurrentUser`` / ``fetch``. */
  symbol: string;
  /** Bundle file the frame lives in (host stripped to a bundle-relative hint). */
  file?: string;
  /** 1-based line number, when available. */
  line?: number;
  /** 1-based column number, when available. */
  column?: number;
}

/**
 * The pre-scrubbed client telemetry event (plan §3.1). Built on the client,
 * scrubbed on the client (§3.2 first pass), and re-scrubbed authoritatively at
 * ingest (§3.2 — never trust the client).
 */
export interface ClientTelemetryEvent {
  /** Client-generated UUID, for idempotent dedup. */
  event_id: string;
  /** Browser clock (untrusted) — ISO 8601. */
  client_ts: string;
  /** The incident kind. */
  kind: ClientTelemetryKind;
  /**
   * ★ Bundle build-id / git SHA / deploy SHA — ties the event to a deploy.
   * The spine that makes the continuous post-deploy gate (§4.3) possible.
   */
  release: string;
  /** The surface — ``web`` in v1; forward-compat enum (plan §7 Q7). */
  surface: "web" | "mobile_webview";
  /** ★ The page origin the bundle is running ON, e.g. ``https://qontinui.io``. */
  origin: string;
  /** Route pattern, NOT a raw path (``/users/:id`` not ``/users/jspinak@…``). */
  route_template: string;

  // --- fetch / cors / csp specifics ---
  /**
   * ★★ The host the bundle tried to call — THE worked-example field
   * (``web.staging.qontinui.io``). Host only; never the full URL.
   */
  request_host?: string;
  /** Path TEMPLATE only — query + fragment + path-params stripped. */
  request_path_tmpl?: string;
  /** The network failure classification. */
  failure_class?: ClientTelemetryFailureClass;
  /** HTTP status, when available. */
  http_status?: number;

  // --- error specifics (all scrubbed) ---
  /** The error class/name, e.g. ``TypeError``. */
  error_name: string;
  /**
   * Normalized error template — the raw free-text message body is DROPPED
   * (§3.2 allowlist-not-denylist); this is a class/shape token only, never the
   * raw message.
   */
  error_message_norm: string;
  /** Top N frames — symbol names + ``file:line`` only (§3.2). */
  stack_top: ClientTelemetryFrame[];

  // --- blast-radius / dedup (never identity) ---
  /** Coarse browser family (Chrome/Safari/…) — blast-radius, not fingerprinting. */
  browser_family: string;
  /**
   * EPHEMERAL in-memory per-page-load, salted, non-reversible — distinct-session
   * count only. NEVER persisted to device storage (keeps it out of ePrivacy
   * "storage/access" consent scope — plan §3.6). See ``session-hash.ts``.
   */
  session_hash: string;
  /** Client-side dedup / sampling weight. */
  count: number;
  /**
   * The rate this page load was sampled at, on in-house events only: a count
   * over sampled page loads divided by it stands for all of them.
   */
  sample_rate?: number;

  // --- web_vital only ---
  /** Which vital. */
  vital_name?: WebVitalName;
  /** Its rating. */
  vital_rating?: WebVitalRating;

  /**
   * Opt-out honored: when ``true`` the event is dropped at source and never
   * transmitted (plan §3.6 legitimate-interest + opt-out). Present on the type
   * for completeness; in practice an opted-out event is never sent.
   */
  opt_out: boolean;
}

/**
 * One place the beacon sends events. The beacon keeps each target's limits
 * (breaker, backoff, rate window, throttle) apart, so one refusing never
 * silences the other.
 */
export interface TelemetryTarget {
  /** The URL it posts to; a relative one is on the page's own origin. */
  readonly url: string;
  /** The fraction of events to keep, for a target that samples per event. */
  readonly eventSampleRate?: number;
  /**
   * Send one event. ``null`` means it was handed to the browser unobserved, so
   * no answer will come.
   */
  send(
    event: ClientTelemetryEvent,
    page: TelemetrySendContext
  ): Promise<Response> | null;
}

/** What a target needs from the page to send. */
export interface TelemetrySendContext {
  /** The page's own ``fetch``, so a send never re-enters the beacon's wrapper. */
  fetch: typeof fetch;
  /** True once the page is going away. */
  pageHiding: boolean;
}
