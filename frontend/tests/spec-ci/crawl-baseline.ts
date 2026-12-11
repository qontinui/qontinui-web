/**
 * Crawl baseline / waiver registry for Spec CI's spec-less route crawl (C8).
 *
 * The crawl (`run-spec-ci.ts`, the Phase-4 lane) visits every navigable app
 * route that has NO IR spec and applies the SAME run-level invariants the
 * spec'd pages get: critical browser console errors (`console-policy.ts`),
 * same-origin HTTP-5xx (`server-error-policy.ts`), and basic page-health
 * (`navigatedOk`). When the crawl is GATING, a NEW finding on any crawled
 * route reds the on-PR gate, attributed to that route.
 *
 * Spec'd pages waive a pre-existing finding via the spec's own
 * `metadata.expectedConsoleErrors` / `metadata.expectedServerErrors`. Crawled
 * routes have no spec file, so this module is their equivalent: a
 * SOURCE-CONTROLLED, narrowly-scoped waiver registry that lets the established
 * baseline land green while still enforcing zero NEW findings.
 *
 * Two kinds of waiver, deliberately separated:
 *
 *   1. PER-ROUTE waivers (`PER_ROUTE_WAIVERS`) — keyed by the exact crawl route
 *      path (e.g. "/admin/coord/devices"). Each waiver lists the SPECIFIC
 *      console-text patterns and/or same-origin-5xx URL patterns that are
 *      expected on THAT route, plus `allowNavFail` for the rare route whose
 *      navigation legitimately fails in CI. A mandatory `note` documents WHY
 *      (matching the honesty of the spec `expectedServerErrorsNote` waivers:
 *      CI-ENV-UNAVOIDABLE vs REAL-BUG-tracked vs the precise cause).
 *
 *   2. GLOBAL URL-pattern waivers (`GLOBAL_SERVER_WAIVERS`) — same-origin-5xx
 *      URL patterns that are CI-environment-unavoidable on ANY route because
 *      the backing service is structurally unreachable from a GitHub Actions
 *      runner (no coord process; private-subnet RDS). They began as the two
 *      classes the spec waivers documented (`/coord-api/*`, `/api/vga/*`) and
 *      now also cover the coord-backed backend proxies — see the list itself
 *      for the current set rather than a count here. An entry may be scoped
 *      to specific `statuses`. A page-route waiver is preferred when the
 *      finding is route-specific; a global waiver is only for a backend class
 *      that no single route "owns".
 *
 * Design rules (enforced by review, not code):
 *   - NEVER a blanket "ignore all crawl findings". Every waiver is a specific
 *     route + specific pattern (or a specific backend URL class).
 *   - Patterns are matched as substrings-or-regex via the SAME compile shape as
 *     `compileExpectedConsoleErrors` (invalid regex falls back to a literal
 *     match), so a plain substring always works.
 *   - The console denylists (`console-policy.ts`) handle BENIGN NOISE classes
 *     (favicon/hydration/3p/abort). A genuinely benign NEW class is fixed there,
 *     NOT here — a per-route waiver is for a real-but-expected finding on a
 *     known route, never to hide a broad noise class.
 */

import type { ConsoleErrorEntry } from "./console-policy";
import type { ServerErrorEntry } from "./server-error-policy";

/** Compile a list of substring-or-regex strings into matchers. Mirrors
 *  `compileExpectedConsoleErrors` exactly (invalid regex → literal-escaped). */
function compilePatterns(raw: readonly string[]): RegExp[] {
  return raw.map((s) => {
    try {
      return new RegExp(s);
    } catch {
      return new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    }
  });
}

/**
 * Classification tag for a waiver, surfaced in the report so the follow-up
 * triage has a machine-readable worklist. Mirrors the directive's taxonomy.
 *   - "ci-env"   : structurally unavoidable in CI (no coord / private RDS).
 *   - "real-bug" : a genuine same-origin 500 / console error to FIX (tech-debt;
 *                  NOT fixed in the gating PR — waived with a flagged note).
 *   - "benign"   : an expected-but-harmless finding specific to this route that
 *                  doesn't fit a global denylist class.
 */
export type WaiverClass = "ci-env" | "real-bug" | "benign";

export interface PerRouteWaiver {
  /** Console-text patterns expected on this route (substring or regex). */
  consolePatterns?: readonly string[];
  /** Same-origin-5xx URL patterns expected on this route (substring or regex). */
  serverPatterns?: readonly string[];
  /**
   * The ONLY statuses `serverPatterns` tolerates, as `statuses` does on a
   * GlobalServerWaiver. Absent means every 5xx on a matching URL is waived.
   * An entry that exists because coord is absent in CI should list the
   * statuses that absence produces, so a handler crash on the same URL gates.
   */
  serverStatuses?: readonly number[];
  /** Allow this route's navigation to fail (goto throw) without gating. Rare —
   *  only for a route that legitimately cannot load in the CI environment. */
  allowNavFail?: boolean;
  /** Classification for the report worklist. */
  class: WaiverClass;
  /** REQUIRED honest rationale (CI-env reason / tracked-bug pointer / cause). */
  note: string;
}

export interface GlobalServerWaiver {
  /** Same-origin-5xx URL pattern unavoidable on ANY route (substring/regex). */
  pattern: string;
  /**
   * The ONLY statuses this waiver tolerates on a matching URL. Absent means
   * every 5xx is waived — the behaviour every entry had before this field
   * existed, so no existing entry changes.
   *
   * Present, it is what stops a waiver for an environment gap from also
   * swallowing a real bug on the same URLs. A URL-substring waiver cannot
   * tell "coord is unreachable in CI" from "this handler crashed": both are
   * a same-origin 5xx on the same path. The status can. So an entry that
   * exists because an upstream is absent should list exactly the statuses
   * that absence produces, and nothing else — anything outside the list
   * still gates, which keeps the gate guarding the code it covers.
   */
  statuses?: readonly number[];
  class: WaiverClass;
  note: string;
}

// ---------------------------------------------------------------------------
// Global same-origin-5xx waivers — backend classes structurally unreachable
// from a GitHub Actions runner, so they can 5xx on whatever route happens to
// fetch them. They began as the two classes the spec waivers documented
// (operations' /coord-api/*, vga's /api/vga/*); the list below is the current
// set. Kept global because multiple un-spec'd routes can mount a widget that
// hits the same backend.
// ---------------------------------------------------------------------------

export const GLOBAL_SERVER_WAIVERS: readonly GlobalServerWaiver[] = [
  {
    pattern: "/coord-api/",
    class: "ci-env",
    note:
      "CI-ENV-UNAVOIDABLE. /coord-api/* is the Next proxy to the coordination " +
      "server (qontinui-coord). No coord process runs in CI (it lives on " +
      "staging ECS), so every coord-backed widget — fleet status, agent lists, " +
      "merge-train, CI-status — 5xxs through the proxy. Same class the " +
      "operations spec waived (expectedServerErrors:['/coord-api/status']). " +
      "Provisioning a CI-reachable coord is out of scope for the gate; any " +
      "NON-coord same-origin 5xx on a crawled route still reds the gate.",
  },
  {
    pattern: "/api/vga/",
    class: "ci-env",
    note:
      "CI-ENV-UNAVOIDABLE. /api/vga/* are Next SERVER routes that connect " +
      "DIRECTLY to PostgreSQL (src/lib/db/vga.ts) rather than proxying to " +
      "api.qontinui.io. The staging RDS is in a private subnet unreachable " +
      "from GitHub Actions runners, so these routes 5xx (no DB). Same class + " +
      "rationale as the vga spec's expectedServerErrors:['/api/vga/state'] " +
      "waiver. Tracked follow-up: give the VGA surface an api.qontinui.io " +
      "proxy (like task-runs/variables) or a CI-reachable read path.",
  },
  {
    pattern: "/api/v1/operations/",
    class: "ci-env",
    note:
      "CI-ENV-UNAVOIDABLE (hermetic lane, 2026-06-04). /api/v1/operations/* " +
      "are BACKEND proxies to qontinui-coord; the hermetic Spec CI stack " +
      "runs no coord, so the backend correctly 502s them. Spec'd pages get " +
      "prod-parity STUBS instead (hermetic-stubs.ts — strictly stronger: no " +
      "5xx AND the authored render); this waiver covers the long tail of " +
      "coord-backed admin dashboards with no IR spec (/admin/coord/*, " +
      "reachable since the ci-bot superuser-parity step). Same class as " +
      "/coord-api/.",
  },
  {
    pattern: "/api/v1/admin/agent-sessions",
    class: "ci-env",
    note:
      "CI-ENV-UNAVOIDABLE (hermetic lane). Backend proxy to coord agent " +
      "sessions — no coord in CI. The /admin/agent-sessions ROUTE was " +
      "deleted by 2026-08-26-sessions-console-consolidation Phase 3, but " +
      "the API it proxied is still read by /sessions and /sessions/[key] " +
      "(the resolver). Same class as /api/v1/operations/.",
  },
  {
    // Anchored on the PATH, not a bare substring: a bare "/api/v1/overview/"
    // would also match a same-origin URL carrying it in a query value, e.g.
    // `…/api/v1/x?next=/api/v1/overview/…`, since fetch does not encode `/`.
    pattern: "^https?://[^/]+/api/v1/overview/",
    // Status-scoped, deliberately: see `statuses` on GlobalServerWaiver.
    statuses: [502, 504],
    class: "ci-env",
    note:
      "CI-ENV-UNAVOIDABLE (hermetic lane), STATUS-SCOPED. /api/v1/overview/* " +
      "(the Project Overview's estimate, settings and rollup reads) resolve " +
      "the ACTIVE tenant through coord (get_coord_identity -> GET " +
      "/admin/coord/me) in a DEPENDENCY, before any handler body runs. No " +
      "coord runs in the hermetic Spec CI stack, so that dependency fails — " +
      "and coord_identity._fetch_identity maps exactly that failure to 502 (a " +
      "connect error) or 504 (a timeout). Those two statuses, and only those, " +
      "are waived. " +
      "What the scoping does and does NOT protect, stated precisely: in this " +
      "lane the handler BODIES are never reached — the coord dependency 502s " +
      "first — so a bug inside a handler cannot surface here at all, waived " +
      "or not. What still gates is a 500 from anything that runs BEFORE or " +
      "INSTEAD OF the coord call: authentication, the DB-session dependency, " +
      "an httpx transport error _fetch_identity does not catch (it becomes a " +
      "500), or a proxy fault. A blanket substring entry would have waived " +
      "those too. It also means the day coord or a hermetic stub exists for " +
      "these routes, their handler 500s gate with no change here.",
  },
  {
    // Anchored on the PATH and on the end of it (a query string may follow),
    // so only the inbox READ is covered — not the taste write routes, and not
    // a URL that merely carries this path in a query value.
    pattern: "^https?://[^/]+/api/v1/taste/inbox(?:\\?|$)",
    statuses: [502, 504],
    class: "ci-env",
    note:
      "CI-ENV-UNAVOIDABLE (hermetic lane), STATUS-SCOPED. GET " +
      "/api/v1/taste/inbox is /admin/coord/taste's on-mount read (plan " +
      "2026-10-13-image-generation-and-visual-judgment, Phase 23). For an " +
      "operator's session its tenant dependency, get_memory_tenant, resolves " +
      "the tenant through coord (get_coord_identity -> GET /admin/coord/me), " +
      "and get_can_label reads the same identity, all before the handler " +
      "runs. No coord runs in the hermetic Spec CI stack, so " +
      "coord_identity._fetch_identity answers 502 (connect error) or 504 " +
      "(timeout). Those two statuses, and only those, are waived: a 500 from " +
      "authentication, the DB session or the handler still gates, the day a " +
      "coord stub exists the handler's own failures gate with no change here, " +
      "and every other /api/v1/taste/* route is unwaived. Same reasoning as " +
      "the /api/v1/overview/ entry above.",
  },
  {
    // Anchored on the PATH and on the end of it (a query string may follow),
    // so only this route is covered, not a sibling path and not a URL that
    // merely carries it in a query value.
    pattern: "^https?://[^/]+/api/v1/presentation/scope(?:\\?|$)",
    statuses: [502, 504],
    class: "ci-env",
    note:
      "CI-ENV-UNAVOIDABLE (hermetic lane), STATUS-SCOPED. GET " +
      "/api/v1/presentation/scope is the presentation lens's one read (plan " +
      "2026-10-23-console-presentation-spaces, Phase 1); /admin/coord/" +
      "tenant-policy reads it on mount for its scope editor. Its caller " +
      "dependency, get_presentation_caller, resolves the effective tenant " +
      "through coord (get_coord_identity -> GET /admin/coord/me) before the " +
      "handler runs. No coord runs in the hermetic Spec CI stack, so " +
      "coord_identity._fetch_identity answers 502 (connect error) or 504 " +
      "(timeout). Those two statuses, and only those, are waived: a 500 from " +
      "authentication, the DB session or the handler still gates, the day a " +
      "coord stub exists the handler's own failures gate with no change " +
      "here, and no other /api/v1/presentation/* path is waived. Same " +
      "reasoning as the /api/v1/overview/ and /api/v1/taste/inbox entries " +
      "above.",
  },
];

// ---------------------------------------------------------------------------
// Per-route waivers — populated from the FIRST gating crawl run's findings,
// each classified + documented. Keyed by the exact crawl route path emitted by
// route-manifest.ts (leading slash). Start EMPTY; the baseline-capture step
// fills this in (see the PR's baseline table). Keep each entry narrow.
// ---------------------------------------------------------------------------

export const PER_ROUTE_WAIVERS: Readonly<Record<string, PerRouteWaiver>> = {
  "/admin/coord/agent-registry": {
    serverPatterns: ["/api/v1/agent-registry/admin/"],
    // Status-scoped: a missing coord gives 502 (connect error) or 504
    // (timeout); a 500 from the handler itself still gates.
    serverStatuses: [502, 504],
    class: "ci-env",
    note:
      "CI-ENV-UNAVOIDABLE (hermetic lane). /api/v1/agent-registry/admin/* are " +
      "the two ADMIN proxies behind the tenant-default editor: both depend on " +
      "require_coord_tenant_admin, which resolves the operator's tenant and " +
      "role via coord (GET /admin/coord/me) before either handler runs. No " +
      "coord runs in the hermetic Spec CI stack, so that dependency 502s and " +
      "the page's on-mount read never reaches its own handler. Same class as " +
      "the /api/v1/operations/ global waiver — a coord-backed /admin/coord/* " +
      "dashboard with no IR spec. Route-scoped to the two crawl routes that " +
      "read these endpoints (this one and /admin/coord/spawns). " +
      "The pattern is deliberately anchored on the /admin/ segment: the " +
      "PER-USER routes on the same router (/api/v1/agent-registry and " +
      "/api/v1/agent-registry/prefs/*, which /settings/agents drives) are NOT " +
      "waived, so a real regression on them still reds the gate. " +
      "Strictly stronger follow-up: give this page an IR spec + prod-parity " +
      "hermetic stub, which would assert the authored render instead of only " +
      "tolerating the 5xx.",
  },
  "/admin/coord/spawns": {
    serverPatterns: [
      "/api/v1/agent-registry/admin/",
      // The Model & effort by spawn type panel (plan 2026-11-15-operator-
      // sets-spawn-model-and-effort-per-spawn-type): a pure coord proxy
      // whose GET resolves the tenant via coord, so it 502s with no coord.
      "/api/v1/spawn-launch-settings",
    ],
    // Status-scoped: a missing coord gives 502 (connect error) or 504
    // (timeout); a 500 from the handler itself still gates.
    serverStatuses: [502, 504],
    class: "ci-env",
    note:
      "CI-ENV-UNAVOIDABLE (hermetic lane), the same endpoints and cause as " +
      "the /admin/coord/agent-registry waiver above: the spawn path matrix " +
      "reads the registry's admin rows (GET /api/v1/agent-registry/admin/" +
      "registry) to show each spawn path's registry switch, and that proxy " +
      "depends on require_coord_tenant_admin, which resolves the operator's " +
      "tenant via coord before the handler runs. No coord runs in the hermetic " +
      "Spec CI stack, so it 502s. The page never renders the failure as off: it " +
      "shows UNKNOWN, or a served value (the last good read, or the default " +
      "from the caller's own effective fold) marked as such. Anchored on the " +
      "/admin/ segment, so the per-user registry routes stay gated. Strictly " +
      "stronger follow-up: a hermetic coord stub serving /admin/coord/me and " +
      "/coord/agent-registry, which would retire this entry and the " +
      "agent-registry one. The same holds for GET /api/v1/spawn-launch-" +
      "settings (the Model & effort by spawn type panel): it resolves the " +
      "tenant through coord and proxies coord's /coord/spawn-launch-settings, " +
      "so it 502s here, and the panel renders UNKNOWN, never Inherit.",
  },
  "/admin/coord/gates": {
    serverPatterns: ["/api/v1/admin-dev/overview"],
    class: "ci-env",
    note:
      "CI-ENV-UNAVOIDABLE (hermetic lane). /api/v1/admin-dev/overview is the " +
      "backend proxy for the gates & rollout dashboard: it resolves the home " +
      "tenant via coord (GET /admin/coord/me) and forwards to coord " +
      "GET /coord/dev-overview. No coord runs in the hermetic Spec CI stack, so " +
      "the tenant-resolution dependency 502s before the handler runs (the " +
      "handler itself degrades coord-down to an empty 200 + coord_error banner " +
      "in prod). Same class as the /api/v1/operations/ global waiver — a " +
      "coord-backed /admin/coord/* dashboard with no IR spec. Route-scoped " +
      "because exactly one crawl route owns this endpoint.",
  },
  "/admin/coord/prompt-injections": {
    serverPatterns: ["/api/v1/admin/prompt-injections"],
    class: "ci-env",
    note:
      "CI-ENV-UNAVOIDABLE (hermetic lane). /api/v1/admin/prompt-injections is " +
      "the backend proxy for the prompt-injection audit log dashboard: it " +
      "forwards the caller bearer to coord GET /coord/prompt-injections. No " +
      "coord runs in the hermetic Spec CI stack, so the proxy correctly 502s " +
      "(_proxy_coord_get maps httpx.ConnectError -> 502 'coord is not " +
      "reachable'). Same class as the /api/v1/operations/ global waiver — a " +
      "coord-backed /admin/coord/* dashboard with no IR spec. Route-scoped " +
      "because exactly one crawl route owns this endpoint; the pattern is a " +
      "prefix so the /{event_id} detail read is covered by the same entry.",
  },
};

// ---------------------------------------------------------------------------
// Application
// ---------------------------------------------------------------------------

/** The capture-context `specId` the crawl lane runs a route under. */
const CRAWL_SPEC_PREFIX = "crawl:";

export function crawlSpecId(routePath: string): string {
  return `${CRAWL_SPEC_PREFIX}${routePath}`;
}

/**
 * Which capture context a request was ISSUED in, judged by the document that
 * sent it rather than by the harness's context at the moment the request is
 * seen. The harness moves its context to the next route BEFORE `page.goto`,
 * and until that navigation commits the previous route's document is still
 * live: its timers keep firing, and the http-client 5xx retry chain (1 s,
 * 2 s, 4 s backoff) keeps issuing requests. Those belong to the previous
 * route. So the context a document's requests are stamped with moves only
 * when the main frame commits a navigation (`documentCommitted`), and the
 * harness's live context stamps only the navigation request itself, which is
 * the new route's own.
 *
 * Bounds, each of which falls back to the landing-route judgement rather than
 * failing open: a same-document navigation (`history.pushState`) the old
 * document makes after the context switch counts as a commit, so its later
 * requests are stamped with the next route; and a navigation request the old
 * document or an iframe starts after the switch is stamped with the live
 * context, which is the next route.
 */
export interface IssuingContextTracker {
  /** The main frame committed a navigation while `ctx` was the harness context. */
  documentCommitted(ctx: string | null): void;
  /** The context a request seen now was issued in. */
  issuedIn(isNavigationRequest: boolean, ctx: string | null): string | null;
}

export function createIssuingContextTracker(): IssuingContextTracker {
  let documentCtx: string | null = null;
  return {
    documentCommitted(ctx) {
      documentCtx = ctx;
    },
    issuedIn(isNavigationRequest, ctx) {
      return isNavigationRequest ? ctx : documentCtx;
    },
  };
}

/**
 * The crawl route whose window ISSUED a server entry. An entry carries
 * `issuedIn` when the capture saw its request; one issued under a crawl
 * route's context belongs to that route even when its response landed in the
 * next route's window. Anything else (no `issuedIn`, or a spec-lane context)
 * belongs to the route being judged, as before.
 */
function issuingCrawlRoute(e: ServerErrorEntry, routePath: string): string {
  return e.issuedIn !== undefined && e.issuedIn.startsWith(CRAWL_SPEC_PREFIX)
    ? e.issuedIn.slice(CRAWL_SPEC_PREFIX.length)
    : routePath;
}

interface CompiledRouteServerWaiver {
  patterns: RegExp[];
  statuses: Set<number> | undefined;
}

function compileRouteServerWaiver(
  routePath: string
): CompiledRouteServerWaiver {
  const waiver = PER_ROUTE_WAIVERS[routePath];
  return {
    patterns: compilePatterns(waiver?.serverPatterns ?? []),
    statuses: waiver?.serverStatuses
      ? new Set(waiver.serverStatuses)
      : undefined,
  };
}

export interface CrawlWaiverResult {
  /** Console errors that survived all waivers (these GATE). */
  unwaivedConsole: ConsoleErrorEntry[];
  /** Same-origin 5xx that survived all waivers (these GATE). */
  unwaivedServer: ServerErrorEntry[];
  /** true if a navigation failure on this route is waived. */
  navFailWaived: boolean;
}

interface CompiledGlobalWaiver {
  matcher: RegExp;
  /** `undefined` = every status (the pre-`statuses` behaviour). */
  statuses: ReadonlySet<number> | undefined;
}

const globalServerWaivers: readonly CompiledGlobalWaiver[] =
  GLOBAL_SERVER_WAIVERS.map((w) => ({
    matcher: compilePatterns([w.pattern])[0] as RegExp,
    statuses: w.statuses ? new Set(w.statuses) : undefined,
  }));

/**
 * Whether a same-origin 5xx falls in a GLOBAL waiver class — matched on its
 * URL, and, for a waiver that lists `statuses`, on its status as well.
 *
 * `status` is REQUIRED rather than optional, so a caller has to state what it
 * saw. Be precise about how much that buys: `tests/` is excluded from the
 * project tsconfig, so neither `npm run type-check` nor `tsx` enforces the
 * signature in CI, and nothing type-checks the call in `run-spec-ci.ts`. It
 * documents the contract; it does not guarantee it. The failure mode if a
 * caller dropped the argument is at least the safe one: `status` would be
 * `undefined`, pattern-only entries would still waive as before, and a
 * status-scoped entry would stop waiving — the gate fails CLOSED, never open.
 *
 * Exported for the SPEC lane: hermetic CI makes the `ci-env` upstream classes
 * reachable from spec'd pages too (the prod lane only ever hit them in the
 * crawl), so run-spec-ci.ts applies the same global classes where it applies
 * the per-spec `expectedServerErrors` waivers. Per-route waivers stay
 * crawl-only.
 */
export function isGloballyWaivedServerUrl(
  url: string,
  status: number
): boolean {
  return globalServerWaivers.some(
    (w) =>
      w.matcher.test(url) &&
      (w.statuses === undefined || w.statuses.has(status))
  );
}

/**
 * Filter a crawled route's raw findings through the global + per-route waivers.
 * Anything left in `unwaivedConsole`/`unwaivedServer` (or an unwaived nav
 * failure) is a NEW finding that gates, attributed to `routePath`.
 *
 * A server entry is judged by the per-route waiver of the crawl route that
 * ISSUED it (`issuingCrawlRoute`), never by the landing route's: a late answer
 * from the previous page keeps that page's waiver, and a waiver on the landing
 * route does not cover a call its own page never made.
 */
export function applyCrawlWaivers(
  routePath: string,
  consoleErrors: ConsoleErrorEntry[],
  serverErrors: ServerErrorEntry[]
): CrawlWaiverResult {
  const waiver = PER_ROUTE_WAIVERS[routePath];
  const routeConsole = compilePatterns(waiver?.consolePatterns ?? []);
  const serverWaivers = new Map<string, CompiledRouteServerWaiver>();
  const serverWaiverFor = (path: string): CompiledRouteServerWaiver => {
    let compiled = serverWaivers.get(path);
    if (compiled === undefined) {
      compiled = compileRouteServerWaiver(path);
      serverWaivers.set(path, compiled);
    }
    return compiled;
  };

  const unwaivedConsole = consoleErrors.filter(
    (e) => !routeConsole.some((rx) => rx.test(e.text))
  );
  const unwaivedServer = serverErrors.filter((e) => {
    if (isGloballyWaivedServerUrl(e.url, e.status)) return false;
    const { patterns, statuses } = serverWaiverFor(
      issuingCrawlRoute(e, routePath)
    );
    return !(
      patterns.some((rx) => rx.test(e.url)) &&
      (statuses === undefined || statuses.has(e.status))
    );
  });

  return {
    unwaivedConsole,
    unwaivedServer,
    navFailWaived: waiver?.allowNavFail === true,
  };
}
