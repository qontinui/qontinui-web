/**
 * Ξ_ClientTelemetry — client-side scrubbing (plan §3.2).
 *
 * Plan: D:/qontinui-root/plans/2026-05-31-twin-client-telemetry-layer.md
 *
 * ALLOWLIST, not denylist. These are real users' browsers, so PII/secret
 * scrubbing is a correctness requirement, not a nicety. This is the FIRST of
 * two scrubbing passes (the ingest does the authoritative second pass — never
 * trust the client, §3.2).
 *
 * Rules enforced here:
 *  - URLs → ship ``request_host`` + a path TEMPLATE only. NEVER raw URLs:
 *    query strings + fragments + path-params carry tokens / emails / ids.
 *  - Error messages → DROP the raw free-text body entirely; ship only the
 *    error class/name + a normalized template token (the body is the single
 *    likeliest PII-leak vector AND a signal-quality win to drop).
 *  - Stacks → symbol names + ``file:line`` only; never raw eval/inline content.
 *  - NEVER cookies, localStorage, form values, request/response bodies, secret
 *    values, or client IP.
 *
 * All functions here are PURE and unit-testable.
 */

import type { ClientTelemetryFrame } from "./types";

/**
 * Extract just the host from a URL string. Returns ``undefined`` when the
 * input cannot be parsed as a URL (so we never leak a raw, unparsed string).
 *
 * NEVER returns path / query / fragment — host is the diagnostic, the rest is
 * redacted (§3.2). For relative URLs the host is resolved against the current
 * origin so a same-origin fetch is attributed correctly.
 */
export function scrubHost(
  rawUrl: string,
  baseOrigin?: string
): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const base =
      baseOrigin ??
      (typeof window !== "undefined" ? window.location?.origin : undefined);
    const u = base ? new URL(rawUrl, base) : new URL(rawUrl);
    return u.host || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reduce a URL's path to a template: drop query + fragment, and replace
 * path SEGMENTS that look like identifiers (numeric ids, uuids, emails,
 * long opaque tokens) with ``:id`` placeholders. Conservative — when in
 * doubt, redact the segment (a stray un-templated id would leak PII).
 *
 * A name gives itself away by nothing in its shape, so pass the ones an address
 * has held (``namesInRoute``) as ``names``: they become ``:id`` too. They go by
 * value, not by place: ``/overview/wiki/overview`` becomes ``/:id/wiki/:id``.
 *
 * NEVER returns query or fragment. Returns ``undefined`` on unparseable input.
 */
export function scrubPathTemplate(
  rawUrl: string,
  baseOrigin?: string,
  names?: ReadonlySet<string>
): string | undefined {
  if (!rawUrl) return undefined;
  let pathname: string;
  try {
    const base =
      baseOrigin ??
      (typeof window !== "undefined" ? window.location?.origin : undefined);
    const u = base ? new URL(rawUrl, base) : new URL(rawUrl);
    pathname = u.pathname;
  } catch {
    // Not a full URL — treat the input as a bare path, but only keep the
    // part before any ? or # so we never ship a query/fragment.
    pathname = rawUrl.split(/[?#]/, 1)[0] ?? "";
    if (!pathname.startsWith("/")) return undefined;
  }

  const segments = pathname.split("/").map((seg) => {
    if (seg === "") return seg;
    const text = fullyDecoded(seg);
    return looksLikeIdentifier(text) || names?.has(text) ? ":id" : seg;
  });
  return segments.join("/") || "/";
}

/** A page's route parameters, as the router's ``useParams`` gives them. */
export type RouteParams = Readonly<
  Record<string, string | string[] | undefined>
>;

/**
 * What fills the parameters of the page's route: a wiki page's name in
 * ``/overview/wiki/[slug]``, a session's in ``/sessions/[key]``.
 */
export function namesInRoute(params: RouteParams | null): ReadonlySet<string> {
  const names = Object.values(params ?? {}).flatMap((value) => value ?? []);
  return new Set(names.map(fullyDecoded));
}

/**
 * Heuristic: does a decoded path segment look like a per-request identifier (vs
 * a static route name)? Conservative toward redaction.
 */
function looksLikeIdentifier(decoded: string): boolean {
  // numeric id
  if (/^\d+$/.test(decoded)) return true;
  // uuid
  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      decoded
    )
  )
    return true;
  // email-ish: an @, or a %40 whose % was itself encoded any number of times,
  // since a broken % sequence keeps a segment from being decoded. The ingest
  // refuses by the same pattern.
  if (/@|%(?:25)*40/.test(decoded)) return true;
  // long opaque token (>= 24 chars of base64/hex-ish) — likely a token/id
  if (/^[A-Za-z0-9._\-+/=]{24,}$/.test(decoded)) return true;
  return false;
}

/**
 * Decoded until nothing changes. The router gives a page its parameters still
 * encoded, so a page that encodes one for a request has encoded it twice.
 */
function fullyDecoded(s: string): string {
  try {
    const decoded = decodeURIComponent(s);
    return decoded === s ? s : fullyDecoded(decoded);
  } catch {
    return s;
  }
}

/**
 * Normalize an error message into a class/shape TEMPLATE — the raw free-text
 * body is DROPPED entirely (§3.2 allowlist-not-denylist). We return ONLY a
 * coarse, non-identifying token derived from the error NAME and a small set of
 * recognized structural shapes. The raw ``message`` is never returned.
 *
 * @param errorName  the error constructor name (e.g. ``TypeError``)
 * @param rawMessage the raw message — used ONLY to detect a known structural
 *                   shape; its content is NEVER emitted.
 */
export function normalizeErrorMessage(
  errorName: string,
  rawMessage?: string
): string {
  const name = (errorName || "Error").trim() || "Error";
  // Detect a few well-known, non-identifying structural shapes purely by
  // pattern — we emit the SHAPE token, never the raw text.
  const msg = rawMessage ?? "";
  if (/failed to fetch/i.test(msg)) return `${name}:failed_to_fetch`;
  if (/load failed/i.test(msg)) return `${name}:load_failed`;
  if (/networkerror/i.test(msg)) return `${name}:network_error`;
  if (/hydrat/i.test(msg)) return `${name}:hydration`;
  if (/chunk.*load/i.test(msg) || /loading chunk/i.test(msg))
    return `${name}:chunk_load`;
  if (/content security policy/i.test(msg) || /csp/i.test(msg))
    return `${name}:csp`;
  // Default: ship ONLY the class name. The body is dropped.
  return name;
}

/**
 * Where Next serves this site's scripts, and never a page. For a script inside a
 * page's HTML the browser gives the page's address as the file, which is no
 * bundle hint and may hold a name.
 */
const BUNDLE_PATH = "/_next/";

/** A stack frame as the browser gave it: its file is still a whole address. */
export interface RawFrame {
  symbol?: string;
  file?: string;
  line?: number;
  column?: number;
}

/**
 * Scrub a single stack frame down to a symbol name + ``file:line`` (§3.2).
 * Strips any URL host/query from the file (keeps a bundle-relative hint only)
 * and drops ``eval``/inline/anonymous synthetic locations.
 */
export function scrubFrame(frame: RawFrame): ClientTelemetryFrame {
  const symbol = (frame.symbol || "<anonymous>").trim() || "<anonymous>";
  let file: string | undefined;
  if (frame.file) {
    // Drop eval / inline synthetic sources entirely.
    if (/^eval/i.test(frame.file) || /<anonymous>/.test(frame.file)) {
      file = undefined;
    } else {
      try {
        // Reduce a full URL to just its pathname's basename-ish tail so we keep
        // a bundle file hint without the host or any query string.
        const u = new URL(frame.file);
        file = u.pathname;
      } catch {
        // Already a bare path or unparseable — strip any query/fragment.
        file = frame.file.split(/[?#]/, 1)[0];
      }
      if (!file?.startsWith(BUNDLE_PATH)) file = undefined;
    }
  }
  return {
    symbol,
    ...(file ? { file } : {}),
    ...(typeof frame.line === "number" ? { line: frame.line } : {}),
    ...(typeof frame.column === "number" ? { column: frame.column } : {}),
  };
}

/**
 * The frames of a raw ``Error.stack`` string, innermost first. Best-effort
 * across Chrome/Firefox/Safari stack formats: a line it cannot confidently parse
 * is dropped, never kept raw. The frames still hold whole addresses, so they
 * leave this browser only through ``scrubFrame``.
 */
export function parseStack(rawStack: string | undefined): RawFrame[] {
  const lines = rawStack?.split("\n") ?? [];
  return lines.map(parseStackLine).filter((frame) => frame !== null);
}

/** The top ``maxFrames`` of them, each scrubbed to symbol + file:line (§3.2). */
export function scrubStack(
  rawStack: string | undefined,
  maxFrames = 10
): ClientTelemetryFrame[] {
  return parseStack(rawStack).slice(0, maxFrames).map(scrubFrame);
}

/**
 * Where a frame can say it is: at an address or, in Chrome's words, in eval'd
 * code or in code without a file. Chrome puts the error's message above the
 * frames, and a line of it can look like a frame but for this. So a word and a
 * colon are not enough. An address has no digit right after its scheme, which
 * ``mailhost:25`` has, and no space, unless Firefox adds ``line 7 > eval`` to it.
 * WebKit's ``user-script:3`` is no address, and counts.
 */
const FRAME_PLACE =
  /^(?:[a-z][a-z-]+:(?!\d)\S+(?: line \d+ > .*)?$|user-script:|eval at |<anonymous>)/i;

/** Parse one stack line; null if it is not a frame. */
function parseStackLine(line: string): RawFrame | null {
  const trimmed = line.trim();
  const [, symbol, file = "", lineNumber, column] =
    // V8/Chrome: "at functionName (file:line:col)". A function without a name is
    // "at file:line:col", or "at async file:line:col" when it awaits the one
    // above. One space each: a pattern that takes any number of them can hold
    // the page for seconds over a long run of spaces.
    /^at (?:(.+?) \()?(?:async )?(.+?):(\d+):(\d+)\)?$/.exec(trimmed) ??
    // Firefox/Safari: "functionName@file:line:col". WebKit before February 2021
    // left the "@" out when the function had no name.
    /^(?:(.*?)@)?(.+?):(\d+):(\d+)$/.exec(trimmed) ??
    [];
  if (!FRAME_PLACE.test(file)) return null;
  return {
    symbol: symbol || undefined,
    file,
    line: Number(lineNumber),
    column: Number(column),
  };
}

/** Coarse browser family for blast-radius (NOT fingerprinting, §3.1). */
export function browserFamily(userAgent?: string): string {
  const ua =
    userAgent ??
    (typeof navigator !== "undefined" ? navigator.userAgent : "") ??
    "";
  if (/edg\//i.test(ua)) return "Edge";
  if (/chrome|crios|chromium/i.test(ua)) return "Chrome";
  if (/firefox|fxios/i.test(ua)) return "Firefox";
  if (/safari/i.test(ua)) return "Safari";
  return "Other";
}
