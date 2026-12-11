/**
 * Same-origin HTTP-500 policy for Spec CI — the run-level invariant that gives
 * the gate HTTP-RESPONSE visibility, a class of failure the console-error
 * invariant (`console-policy.ts`) structurally cannot see.
 *
 * Why a separate module from `console-policy.ts`:
 *   - The console invariant classifies BROWSER CONSOLE / pageerror events (JS
 *     runtime signal). This invariant classifies HTTP RESPONSE STATUS (backend
 *     signal). They are orthogonal axes — a backend `fetch()` to a route that
 *     returns 500 RESOLVES with `response.ok === false` and throws NOTHING, so
 *     no console.error and no pageerror is emitted; the 500 is invisible to the
 *     console listener. Keeping the policies in separate files lets each be
 *     reviewed/diffed in isolation and keeps this change entirely out of
 *     `console-policy.ts`'s console-error classification.
 *
 * v1 semantics:
 *   - A response GATES iff (a) its URL origin === the page's base origin (the
 *     localhost:3001 Next proxy — i.e. a same-origin app/API call, NOT a
 *     third-party request) AND (b) `status() >= 500`.
 *   - Same-origin scoping is deliberate: the harness proxies to a REMOTE
 *     staging API, and in-flight background fetches aborted on navigation
 *     surface as NETWORK-LAYER rejects (handled by `console-policy.ts`'s
 *     `NETWORK_NOISE_DENYLIST`). Those are not HTTP 500 RESPONSES — different
 *     signal entirely. A same-origin 5xx is, by contrast, the Next proxy
 *     reporting that the app route or the backend it fronts actually errored:
 *     the exact systemic blind spot this invariant closes.
 *   - A per-spec `metadata.expectedServerErrors` waiver (mirror of
 *     `expectedConsoleErrors`) lets a spec that legitimately exercises an error
 *     path waive a specific same-origin 5xx by URL substring/regex. Author NONE
 *     unless a real one surfaces.
 */

/**
 * Captured same-origin HTTP-5xx response, attributed to the spec or crawl route
 * (and, when known, the transition) whose context was current when the harness
 * saw the REQUEST go out (see {@link createRequestAttributor}), not when the
 * response landed. Per-transition attribution is `null`/"initial-load" for the
 * same reason as `ConsoleErrorEntry`: the in-page transition walk runs inside
 * `page.evaluate`, opaque to the outer `page.on("response")` listener.
 */
export interface ServerErrorEntry {
  specId: string;
  transitionId: string | null;
  /** Full response URL (same-origin only — see `isSameOriginServerError`). */
  url: string;
  status: number;
  /** HTTP method of the originating request, for triage ("GET"/"POST"/…). */
  method: string;
  ts: number;
}

/**
 * Classify an HTTP response into gate-relevance for the same-origin 500
 * invariant. Returns `true` iff the response is BOTH same-origin (its URL
 * origin equals `baseOrigin`) AND a server error (`status >= 500`).
 *
 * @param responseUrl the response's full URL (`response.url()`).
 * @param status      the HTTP status (`response.status()`).
 * @param baseOrigin  the page's base origin (e.g. `http://localhost:3001`).
 */
export function isSameOriginServerError(
  responseUrl: string,
  status: number,
  baseOrigin: string
): boolean {
  if (status < 500) return false;
  let origin: string;
  try {
    origin = new URL(responseUrl).origin;
  } catch {
    // A malformed/relative URL can't be confirmed same-origin; don't gate on it
    // (it's not the localhost-proxy app/API signal this invariant targets).
    return false;
  }
  return origin === baseOrigin;
}

/**
 * Request header the harness's own gateway re-probe (`confirmGatewayPersistence`
 * in run-spec-ci.ts) sets on its `fetch`, so the `page.on("response")` capture
 * can tell the harness's probe apart from a request the APP made.
 *
 * Without it the probe's own 502 is recorded as a fresh finding, attributed to
 * whatever route was current when the probe's request went out.
 *
 * Spec CI run 48795118014 is the motivating incident, and it does not say which
 * request caused it. A registry 502 (GET /api/v1/agent-registry/admin/registry,
 * which /admin/coord/agent-registry waives) gated /admin/coord/agent-skills,
 * which never calls that endpoint. Two registry GETs were in flight at the
 * time: the page's own and this re-probe. Nothing in the run tells them apart.
 * This header closes the re-probe half. {@link assignToIssuer} closes the
 * page's own half when the page's `request` event reached the harness before
 * the crawl moved on, as it did there: the page's GET reached the backend about
 * 100 ms before the switch. A request the old document issues AFTER the switch
 * is still stamped with the next route ({@link createRequestAttributor}, coord
 * finding c342fe39).
 */
export const REPROBE_HEADER = "x-spec-ci-reprobe";

/**
 * True iff the request carries {@link REPROBE_HEADER}, i.e. it is the harness's
 * own re-probe, not an app request. `headers` is Playwright's
 * `request.headers()` (lower-cased names).
 */
export function isHarnessReprobe(headers: Record<string, string>): boolean {
  return headers[REPROBE_HEADER] !== undefined;
}

/** The context a capture listener stamps on an entry. */
export interface AttributionCtx {
  specId: string | null;
  transitionId: string | null;
}

/**
 * Remember the context each request went out under, so its response can be
 * attributed to that context even when Playwright delivers the `response`
 * event after the harness has moved on to the next spec or route.
 *
 * `noteRequest` takes its snapshot when the harness RECEIVES the `request`
 * event. That is the context current then, which is not always the one current
 * when the page issued the request: a request the previous document starts
 * after the context switch (a poller firing during the next `goto`) is still
 * stamped with the next route (coord finding c342fe39). A response whose
 * request was never noted falls back to the current context.
 */
export function createRequestAttributor<Req extends object>(
  getCtx: () => AttributionCtx
): {
  noteRequest(request: Req): void;
  ctxFor(request: Req): AttributionCtx;
} {
  const issuedUnder = new WeakMap<Req, AttributionCtx>();
  return {
    noteRequest(request) {
      issuedUnder.set(request, { ...getCtx() });
    },
    ctxFor(request) {
      return issuedUnder.get(request) ?? { ...getCtx() };
    },
  };
}

/**
 * Split server-error entries by the crawl route that issued them.
 *
 * - `current` holds the entries issued under `currentSpecId`, plus every entry
 *   whose issuer is not in `earlierIssuers`: a spec-lane request answered
 *   during the crawl, or "(unattributed)". These stay with the current route,
 *   so they still gate.
 * - `late` holds the entries issued under an earlier crawl route that has
 *   already taken its slice, grouped by that route's specId. The caller hands
 *   each group back to its route. A late 5xx then gates the route that caused
 *   it, rather than the route that happened to be current, and is never
 *   dropped.
 *
 * Pass `currentSpecId: null` for the drain after the last route, where every
 * crawl issuer is earlier.
 */
export function assignToIssuer(
  entries: readonly ServerErrorEntry[],
  currentSpecId: string | null,
  earlierIssuers: ReadonlySet<string>
): { current: ServerErrorEntry[]; late: Map<string, ServerErrorEntry[]> } {
  const current: ServerErrorEntry[] = [];
  const late = new Map<string, ServerErrorEntry[]>();
  for (const e of entries) {
    if (e.specId !== currentSpecId && earlierIssuers.has(e.specId)) {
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
 * Group what arrived after the last crawl route took its slice: each entry
 * goes back to the crawl route that issued it, and an entry with no crawl
 * issuer goes to `lastRouteSpecId`, as it would have in that route's own
 * slice. Nothing is dropped. Returns the groups for the caller to hand back.
 */
export function groupTailByIssuer(
  entries: readonly ServerErrorEntry[],
  lastRouteSpecId: string,
  crawlIssuers: ReadonlySet<string>
): Map<string, ServerErrorEntry[]> {
  const { current: noIssuer, late } = assignToIssuer(
    entries,
    null,
    crawlIssuers
  );
  if (noIssuer.length > 0) {
    late.set(lastRouteSpecId, [
      ...(late.get(lastRouteSpecId) ?? []),
      ...noIssuer,
    ]);
  }
  return late;
}

/**
 * Compile a spec's `metadata.expectedServerErrors` waiver list (substring or
 * regex strings, matched against the response URL) into matchers. Invalid regex
 * falls back to a literal-escaped match so an author's plain-substring waiver
 * always works. Returns `[]` when the field is absent or malformed (the common
 * case — default is "must be free of same-origin 5xx"). Mirrors
 * `compileExpectedConsoleErrors` exactly.
 */
export function compileExpectedServerErrors(raw: unknown): RegExp[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((s): s is string => typeof s === "string")
    .map((s) => {
      try {
        return new RegExp(s);
      } catch {
        return new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      }
    });
}
