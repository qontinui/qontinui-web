/**
 * Style-gate capture spec (Phase 1 of the CI style-gating plan).
 *
 * For EACH route in `routes.json`, in its own `test()`, this:
 *   1. navigates to the route and waits until it is ready
 *      (`capture-readiness.ts`),
 *   2. captures a UI-Bridge element snapshot via a same-origin request to
 *      the relay proxy (`GET /api/ui-bridge/control/snapshot`), normalizes
 *      each element's bbox to the analyzer's `ElementRect` shape, and writes the
 *      result to `.artifacts/snapshots/<id>.json`,
 *   3. captures a deterministic PNG screenshot to `.artifacts/frames/<id>.png`.
 *
 * Both files are written together, after a last check that the page is still the
 * route's own. A route that fails writes neither; it records why in
 * `.artifacts/diagnostics/<id>.failure.txt`, which the job summary prints
 * (`captured-routes.mjs`).
 *
 * The snapshot + frame pair is the Phase-1 deliverable. A later phase feeds
 * both to the `vision-audit` analyzer bin. `/control/snapshot` returns the
 * runner-native envelope `{ elements: [...] }` — one of the shapes the bin's
 * `parse_snapshot` accepts (`{elements:[...]}` / `{data:{elements:[...]}}` /
 * `{data:[...]}`) — but the SDK emits each bbox as `{x,y,width,height}` floats
 * whereas the Rust `ElementRect` requires `{x,y,w,h}`. So the snapshot is NOT
 * byte-identical runner-native: a single bbox-normalization adapter
 * (`normalizeSnapshotForAnalyzer`) maps that one field before writing; every
 * other field passes through (the Rust `Element` has no `deny_unknown_fields`
 * and only `id` is required). See that function for the full rationale.
 *
 * TWO CAPTURE LANES, selected per route by the manifest's `public` field (the
 * one interpreter is `capturePathFor` in `./manifest`):
 *
 *   `public: false` -> RELAY lane (unchanged, the original path). The route is
 *     rendered on the project's authed `page` fixture (setup-minted
 *     storageState) and the snapshot is read through the same-origin relay
 *     proxy. The relay snapshot route requires the in-page
 *     `CommandRelayListener`, which never mounts without a resolved
 *     `{userId, sessionId}` (provider.tsx's `commandRelayRegistrationMetadata`
 *     returns null otherwise) — hence the auth gates below.
 *
 *   `public: true` -> INJECTED lane (relay-independent). The route is rendered
 *     in a FRESH, UNAUTHENTICATED browser context (an EMPTY storageState, no
 *     auth/consent seeding, no login guard) and the snapshot is read IN-PAGE from UI
 *     Bridge's shipped injected runtime — the same mechanism `ui-bridge-inject`
 *     and `@qontinui/ui-bridge-wrapper`'s `InjectedTransport` drive: the
 *     `@qontinui/ui-bridge/injected/bundle.global.js` IIFE added as a
 *     pre-first-paint init script, then
 *     `window.__uiBridgeInjected.execute('getControlSnapshot', {})`. No relay
 *     proxy, no listener, no session — so an unauthenticated surface (and, more
 *     generally, ANY page, including one shipping zero UI Bridge code) is
 *     capturable. See `captureInjectedSnapshot` below.
 *
 * Both lanes run under the single `style-gate` Playwright project and emit the
 * SAME artifact shapes through the same `normalizeSnapshotForAnalyzer`, so the
 * downstream analyzer cannot tell them apart.
 *
 * RELAY PREREQUISITE (RELAY LANE ONLY — the injected lane needs none of it) —
 * three gates the `CommandRelayListener` (which makes
 * `/control/snapshot` return elements instead of `503 NO_BROWSER_CONNECTED`)
 * requires, all of which must be true:
 *   (1) env gate — a dev server (NODE_ENV=development) OR a build made with
 *       NEXT_PUBLIC_UI_BRIDGE_REMOTE_COMMANDS=1.  --> CI's responsibility
 *       (style-gate.yml sets it for the whole job, its build included).
 *   (2) per-user co-pilot preference `ui_bridge_co_pilot_enabled === true`.
 *       --> THIS SPEC enables it in `test.beforeAll` via the authed
 *       `request` context (the same storageState the page uses), hitting the
 *       real PUT /api/v1/users/me/preferences endpoint.
 *   (3) per-session consent === "granted".  --> THIS SPEC seeds it in an init
 *       script (`test.beforeEach`) so a fresh CI tab is pre-consented.
 * If the page is not ready within the budget, the test FAILS LOUDLY with a clear
 * message rather than writing an empty/misleading snapshot.
 */

import {
  test,
  expect,
  type BrowserContext,
  type Locator,
  type Page,
  type APIRequestContext,
} from "@playwright/test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import {
  applyHierarchy,
  enrichElements,
  normalizeBboxes,
  type ElementHierarchy,
} from "./normalize";
import { installClipMeasurer, measureElementHierarchy } from "./element-clip";
import {
  assertOnRoute,
  countWithIds,
  Deadline,
  describePageRegistryTimeout,
  isOnRoute,
  isSnapshotOfRoute,
  pageRegistryCount,
  READINESS_BUDGET_MS,
  registeredIdsInside,
  relayPageCount,
  waitForQuietCount,
  within,
  type RegistryReading,
  type RelayPageState,
} from "./capture-readiness";
import {
  parseRoutesManifest,
  partitionRoutesByCapturePath,
  type StyleGateRoute,
} from "./manifest";
import { STORAGE_STATE_PATH } from "../auth.constants";
// Type-only: pulls in `@qontinui/ui-bridge/injected`'s `declare global` so
// `window.__uiBridgeInjected` is typed inside `page.evaluate` callbacks from
// the SHIPPED contract rather than a hand-rolled local shape.
import type {} from "@qontinui/ui-bridge/injected";

const STYLE_GATE_DIR = __dirname;
const ARTIFACTS_DIR = join(STYLE_GATE_DIR, ".artifacts");
const SNAPSHOTS_DIR = join(ARTIFACTS_DIR, "snapshots");
const FRAMES_DIR = join(ARTIFACTS_DIR, "frames");
const DIAG_DIR = join(ARTIFACTS_DIR, "diagnostics");

/**
 * Deterministic viewport. Frames must be byte-reproducible run-to-run for the
 * downstream analyzers, so we fix the viewport explicitly in BOTH the project
 * config and here (defence in depth — a project that forgets to set it still
 * captures at a known size).
 */
const VIEWPORT = { width: 1280, height: 800 } as const;

/**
 * Per-session consent key + value the relay listener gates on (gate 3). Seeded
 * via an init script so the `CommandRelayListener` mounts on a fresh CI tab
 * without a human clicking the consent modal. Mirrors
 * `useCoPilotSessionConsent` (STORAGE_KEY = "qontinui_copilot_session_consent",
 * granted value = "granted").
 */
const CO_PILOT_CONSENT_KEY = "qontinui_copilot_session_consent";
const CO_PILOT_CONSENT_GRANTED = "granted";

/**
 * Per-user durable co-pilot preference (gate 2). The app reads/writes this at
 * `${API_BASE_URL}/api/v1/users/me/preferences` (a JSONB store); the setter in
 * `src/hooks/useCoPilotPreference.ts` (`persistPreference`) issues:
 *     PUT /api/v1/users/me/preferences
 *     Content-Type: application/json
 *     { "ui_bridge_co_pilot_enabled": true }
 * We replay that EXACT shape below via the authed request context.
 *
 * The endpoint base mirrors `ApiConfig.API_BASE_URL` (= `NEXT_PUBLIC_API_URL`
 * or `""`). We resolve it the same way the app does so the request lands on the
 * same backend the page talks to.
 */
const CO_PILOT_PREFERENCE_KEY = "ui_bridge_co_pilot_enabled";
const PREFERENCES_PATH = "/api/v1/users/me/preferences";

/**
 * Resolve the API base the app uses, EXACTLY mirroring `ApiConfig.API_BASE_URL`
 * (`process.env.NEXT_PUBLIC_API_URL || ""`):
 *   - Set (e.g. https://api.qontinui.io) -> absolute cross-origin backend host.
 *   - Unset (the dev default) -> "" = SAME-ORIGIN. The app then hits the
 *     relative path through the Next dev-server proxy; for the Playwright
 *     `request` context a relative URL resolves against `use.baseURL`
 *     (http://localhost:3001), i.e. the same server the page uses.
 * Trailing slashes are trimmed so the joined path has exactly one separator.
 */
function resolveApiBase(): string {
  const raw = process.env.NEXT_PUBLIC_API_URL?.trim();
  const base = raw && raw.length > 0 ? raw : "";
  return base.replace(/\/+$/, "");
}

/** Load + parse the committed routes manifest. */
function loadRoutes(): StyleGateRoute[] {
  const raw = readFileSync(join(STYLE_GATE_DIR, "routes.json"), "utf8");
  return parseRoutesManifest(raw);
}

const ALL_ROUTES = loadRoutes();

// The manifest's `public` field selects the lane (see `capturePathFor`):
//   relay    <- public: false — authed storageState + /control/snapshot proxy.
//   injected <- public: true  — fresh unauthenticated context + the in-page
//                              injected runtime. Relay-independent.
const { relay: AUTHED_ROUTES, injected: PUBLIC_ROUTES } =
  partitionRoutesByCapturePath(ALL_ROUTES);

/** Shape of the relay snapshot response we care about for validation. */
interface SnapshotResponse {
  // Runner-native shape: elements at the top level. Other accepted shapes
  // (`data.elements`, `data` array) are tolerated by the downstream bin; we
  // only need to confirm SOMETHING element-bearing came back, then write it
  // verbatim.
  success?: boolean;
  code?: string;
  elements?: unknown[];
  data?: { elements?: unknown[]; page?: { url?: string } } | unknown[];
  page?: { url?: string };
}

/** Count elements across the three accepted snapshot shapes. */
function countElements(body: SnapshotResponse): number {
  if (Array.isArray(body.elements)) return body.elements.length;
  if (Array.isArray(body.data)) return body.data.length;
  if (body.data && Array.isArray(body.data.elements)) {
    return body.data.elements.length;
  }
  return 0;
}

/**
 * Locate the elements array inside whichever of the three accepted snapshot
 * envelopes the relay returned. Returns the live array reference (mutating its
 * elements in place is intentional — see `normalizeBboxes`), or null when no
 * recognized element-bearing shape is present.
 *
 * Accepted shapes (must mirror the downstream bin's `parse_snapshot`):
 *   - `{ elements: [...] }`        (runner-native, what /control/snapshot emits)
 *   - `{ data: { elements: [...] } }`
 *   - `{ data: [...] }`
 */
function locateElements(body: SnapshotResponse): unknown[] | null {
  if (Array.isArray(body.elements)) return body.elements;
  if (Array.isArray(body.data)) return body.data;
  if (
    body.data &&
    Array.isArray((body.data as { elements?: unknown[] }).elements)
  ) {
    return (body.data as { elements: unknown[] }).elements;
  }
  return null;
}

/**
 * Normalize a parsed snapshot body for the analyzer and return the
 * re-serialized JSON ready to write. Three transforms, in order (all in
 * tests/e2e/style-gate/normalize.ts):
 *   1. `normalizeBboxes` — map the SDK's `{x,y,width,height}` to the Rust
 *      `ElementRect` `{x,y,w,h}`, unrounded: signed origin (true negatives
 *      preserved), extent floored at 0.
 *   2. `applyHierarchy` — stamp the `parent_id` and `clip` measured in the page,
 *      and replace the box with the one measured with them, so vision-core's
 *      no_clipping compares each child with the edges it is really painted
 *      through. Throws when nothing was measured.
 *   3. `enrichElements` — derive the
 *      analyzer's visual/interactivity fields (`interactable`, `fg_color`,
 *      `bg_color`, `font_size_px`, `font_family`, `line_height_px`, `text`,
 *      `role`) from the SDK's `state.computedStyles` / actions / category, so
 *      the color, typography, and element-coverage analyzers have the inputs
 *      they need. Absent fields are OMITTED (the Rust `Element` defaults apply).
 *
 * Throws when no element array is found (shouldn't happen — the caller's
 * element-count guard fires first): a snapshot nothing was stamped on would
 * read as a page with nothing to check.
 */
function normalizeSnapshotForAnalyzer(
  route: StyleGateRoute,
  body: SnapshotResponse,
  hierarchy: ElementHierarchy
): string {
  const elements = locateElements(body);
  if (!elements) {
    throw new Error(
      `[style-gate] Route "${route.id}": the snapshot holds no element array.`
    );
  }
  normalizeBboxes(elements);
  const unmeasured = applyHierarchy(elements, hierarchy);
  if (unmeasured.length > 0) {
    console.warn(
      `[style-gate] ${route.id}: ${unmeasured.length} element(s) with a box ` +
        `have no measured clip and are not compared: ${unmeasured.join(", ")}`
    );
  }
  enrichElements(elements);
  return JSON.stringify(body);
}

/**
 * Enable the per-user co-pilot preference (gate 2) for the test user via the
 * authed request context. `request` here is bound to the project's storageState
 * (cookies + the app's bearer storage are replayed), so this PUT authenticates
 * as the same ci-bot user the page renders as.
 *
 * Replays the exact method + body shape of `persistPreference` in
 * `src/hooks/useCoPilotPreference.ts`. Fails LOUDLY on a non-2xx response — a
 * silent miss here means the listener never mounts and every snapshot 503s, so
 * a clear preference-mutation failure is far cheaper to diagnose than a wall of
 * downstream relay timeouts.
 */
async function enableCoPilotPreference(
  request: APIRequestContext
): Promise<void> {
  const url = `${resolveApiBase()}${PREFERENCES_PATH}`;
  const res = await request.put(url, {
    headers: { "Content-Type": "application/json" },
    data: { [CO_PILOT_PREFERENCE_KEY]: true },
  });
  if (!res.ok()) {
    const bodyText = await res.text().catch(() => "<unreadable body>");
    throw new Error(
      `[style-gate] Failed to enable the co-pilot preference (gate 2) for the ` +
        `test user: PUT ${url} returned ${res.status()} ${res.statusText()}.\n` +
        `Body: ${bodyText}\n` +
        `Without ui_bridge_co_pilot_enabled=true the CommandRelayListener ` +
        `never mounts and every /control/snapshot returns 503 — failing here ` +
        `rather than letting the capture tests time out. Check that the authed ` +
        `storageState is valid and NEXT_PUBLIC_API_URL points at the backend ` +
        `the page uses (see tests/e2e/style-gate/README.md).`
    );
  }

  // Cheap read-back so a backend that 200s but doesn't persist the flag is
  // caught here, not via a downstream 503. Best-effort: a non-2xx GET or a
  // missing flag is surfaced, but a malformed body is tolerated (the PUT 2xx
  // is the primary signal).
  const verify = await request.get(url, {
    headers: { Accept: "application/json" },
  });
  if (verify.ok()) {
    const prefs = (await verify.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (prefs && prefs[CO_PILOT_PREFERENCE_KEY] !== true) {
      throw new Error(
        `[style-gate] The co-pilot preference PUT returned ${res.status()} but ` +
          `the read-back GET ${url} still shows ` +
          `${CO_PILOT_PREFERENCE_KEY}=${JSON.stringify(
            prefs[CO_PILOT_PREFERENCE_KEY]
          )} (expected true). The backend did not persist the flag, so the ` +
          `relay listener will not mount. Check the preferences JSONB write path.`
      );
    }
  }
}

/** Bound on the diagnostic's own request. */
const DIAGNOSTIC_REQUEST_TIMEOUT_MS = 5_000;

/**
 * Auth/routing diagnostic — records, per route, whether the rendered page is
 * the intended authed surface or a redirect to the login page, plus the page's
 * own (cookie-bearing) view of `/api/v1/users/me`. Written to an uploaded
 * artifact so the burn-in can tell "authed app rendered" from "bounced to
 * login" without eyeballing every frame. Never throws — diagnostics must not
 * fail the capture.
 */
async function recordAuthDiagnostics(
  page: Page,
  route: StyleGateRoute
): Promise<void> {
  try {
    const finalUrl = page.url();
    // Status only — never persist the response BODY (user PII) or cookies/token
    // (the access_token JWT) into a committed artifact.
    // -1: no answer. Bounded, because the readiness budget is already running.
    const status = page.evaluate(async (timeoutMs) => {
      try {
        const res = await fetch("/api/v1/users/me", {
          headers: { Accept: "application/json" },
          credentials: "include",
          signal: AbortSignal.timeout(timeoutMs),
        });
        return res.status;
      } catch {
        return -1;
      }
    }, DIAGNOSTIC_REQUEST_TIMEOUT_MS);
    const usersMeStatus =
      (await within(status, DIAGNOSTIC_REQUEST_TIMEOUT_MS + 500)) ?? -1;
    const looksLikeLogin =
      /\/(login|sign-?in)\b/i.test(finalUrl) ||
      usersMeStatus === 401 ||
      usersMeStatus === 403;
    const diag = {
      route: route.id,
      requestedPath: route.path,
      finalUrl,
      redirectedAwayFromRoute: !isOnRoute(finalUrl, route.path),
      looksLikeLogin,
      usersMeStatus,
    };
    mkdirSync(DIAG_DIR, { recursive: true });
    writeFileSync(
      join(DIAG_DIR, `${route.id}.json`),
      JSON.stringify(diag, null, 2),
      "utf8"
    );
    console.warn(
      `[style-gate diag] ${route.id}: finalUrl=${finalUrl} ` +
        `usersMe=${usersMeStatus} looksLikeLogin=${looksLikeLogin}`
    );
  } catch {
    // Diagnostics are best-effort; never break the capture.
  }
}

/**
 * Snapshot relay path (same-origin proxy at app/api/ui-bridge/[...path]).
 * `recency=current` asks the tab. Without it the relay may answer from a cache
 * up to 5 s old, so a wait would compare one cached snapshot with itself, and a
 * route opened soon after another could get the other's.
 */
const SNAPSHOT_PATH = "/api/ui-bridge/control/snapshot?recency=current";

/**
 * LOGIN-SURFACE GUARD (P0).
 *
 * The whole point of the style gate is to audit the REAL authed app. If auth
 * silently fails, every "authed" route renders the sign-in screen and the gate
 * audits the wrong page byte-for-byte (the original P0 incident). After
 * navigation we assert the rendered surface is NOT the login screen; on a hit we
 * throw a LOUD, capture-unavailable-flavored failure so the run artifact/log
 * makes "we audited the login page" impossible to miss. The thrown test failure
 * yields no snapshot/frame for the route, which the workflow scores as
 * CAPTURE-UNAVAILABLE (green in SHADOW, but visible) — matching the plan's
 * shadow-soft semantics while never silently passing a login capture.
 *
 * Detection signals (any present => login surface). Kept deliberately broad +
 * cheap so a markup tweak doesn't silently defeat the guard:
 *   - the email input the Cognito-less local login form renders (`input#email`),
 *   - the canonical sign-in heading copy ("Sign in to Qontinui"),
 *   - a redirect that parked us on `/login`.
 */
const LOGIN_EMAIL_SELECTOR = "input#email";
const LOGIN_HEADING_TEXT = "Sign in to Qontinui";

async function assertNotLoginSurface(
  page: Page,
  route: StyleGateRoute,
  deadline: Deadline
): Promise<void> {
  // 1. Parked on /login (route guard redirected an unauthenticated visit).
  const onLoginRoute = /\/login(\b|\/|\?|#|$)/.test(
    new URL(page.url()).pathname
  );

  // 2 and 3. The email field, or the sign-in heading (case-insensitive,
  // substring). A page that does not answer in time has neither; the readiness
  // wait that follows reports it.
  const isPresent = async (locator: Locator) =>
    ((await within(
      locator.count().catch(() => 0),
      deadline.remaining()
    )) ?? 0) > 0;
  const hasEmailInput = await isPresent(page.locator(LOGIN_EMAIL_SELECTOR));
  const hasSignInHeading = await isPresent(
    page.getByText(LOGIN_HEADING_TEXT, { exact: false })
  );

  if (onLoginRoute || hasEmailInput || hasSignInHeading) {
    const signals = [
      onLoginRoute ? `url=${page.url()} (on /login)` : null,
      hasEmailInput ? `${LOGIN_EMAIL_SELECTOR} present` : null,
      hasSignInHeading ? `"${LOGIN_HEADING_TEXT}" heading present` : null,
    ]
      .filter(Boolean)
      .join("; ");
    throw new Error(
      `[style-gate] CAPTURE-UNAVAILABLE — route "${route.id}" (${route.path}) ` +
        `rendered the LOGIN surface, not the authed app (${signals}).\n` +
        `Authentication did not take effect, so the gate would have audited the ` +
        `sign-in page instead of the real app (the P0 incident). NO snapshot/frame ` +
        `is written for this route -> the workflow scores it CAPTURE-UNAVAILABLE ` +
        `(green in SHADOW, but reported loudly here). Check the auth lane: the ` +
        `style-gate workflow mints a hermetic id token (QONTINUI_TEST_ID_TOKEN) ` +
        `that auth.setup.ts seeds; verify the run-local JWKS server is up, ` +
        `COGNITO_ISSUER/COGNITO_ALLOWED_AUDIENCES match the token, and the backend ` +
        `JIT-provisioned the ci-bot user. See tests/e2e/style-gate/README.md.`
    );
  }
}

/** One read of the relay snapshot, and whether the page it came from is whole. */
interface RelayReading {
  /** A tab answered: 2xx, and not a `NO_BROWSER_CONNECTED` body. */
  attached: boolean;
  /** Ids registered inside the shared app shell's sidebar. */
  sidebarIds: string[];
  body: SnapshotResponse;
  /** HTTP status, or why there was none. */
  status: number | string;
}

/**
 * DOM anchor for the shared `(app)` layout's `UnifiedSidebar`, which every
 * authed route renders. It loads through its own `next/dynamic` import, so a
 * page's own elements can all be registered, and their count stable, before the
 * sidebar exists (run 28922868789: 22 elements, none of them the sidebar's) or
 * before the SDK has registered what is in it (run 52912718856: 1 element).
 */
const APP_SHELL_SIDEBAR_SELECTOR = '[data-sidebar="true"]';

const firstLine = (text: string) => text.split("\n", 1).join("");

/** Bound on one snapshot request, so a relay that hangs is read as not ready. */
const SNAPSHOT_REQUEST_TIMEOUT_MS = 5_000;

async function readRelay(page: Page): Promise<RelayReading> {
  try {
    const { status, text } = await page.evaluate(
      async ({ path, timeoutMs }) => {
        const res = await fetch(path, {
          headers: { Accept: "application/json" },
          credentials: "include",
          signal: AbortSignal.timeout(timeoutMs),
        });
        return {
          status: res.status,
          text: await res.text(),
        };
      },
      {
        path: SNAPSHOT_PATH,
        timeoutMs: SNAPSHOT_REQUEST_TIMEOUT_MS,
      }
    );
    const body = JSON.parse(text) as SnapshotResponse;
    const sidebarIds = await page.evaluate(
      registeredIdsInside,
      APP_SHELL_SIDEBAR_SELECTOR
    );
    const attached =
      status >= 200 && status < 300 && body.code !== "NO_BROWSER_CONNECTED";
    return { attached, sidebarIds, body, status };
  } catch (cause) {
    // A navigation tore the page down, the request timed out, or the body was
    // not JSON. None of them is a snapshot; the last one is named on expiry.
    return {
      attached: false,
      sidebarIds: [],
      body: {},
      status: firstLine(String(cause)),
    };
  }
}

/**
 * Wait until the relay answers for a page that has finished registering its
 * elements, and return that snapshot. The listener attaches only after the
 * client-side auth context resolves, so this waits for auth too.
 *
 * There is no reload and no second attempt: a page that needs a reload to
 * appear is a defect the gate must report.
 */
async function captureSnapshot(
  page: Page,
  route: Pick<StyleGateRoute, "id" | "path">,
  deadline: Deadline
): Promise<SnapshotResponse> {
  const ready = await waitForQuietCount({
    read: () => readRelay(page),
    countOf: (reading) => relayPageCount(relayPageState(reading, route.path)),
    describe: (reading) =>
      `[style-gate] CAPTURE-UNAVAILABLE — route "${route.id}" ` +
      `(${route.path}) was not ready in time, on ` +
      `${new URL(page.url()).pathname}: ${relayFault(reading, route.path)}` +
      `.\nThe CommandRelayListener mounts only when the env gate (dev OR ` +
      `NEXT_PUBLIC_UI_BRIDGE_REMOTE_COMMANDS=1 at build time), the per-user ` +
      `co-pilot preference and the per-session consent are all on. See ` +
      `tests/e2e/style-gate/README.md.`,
    deadline,
  });
  return ready.body;
}

/** The page the snapshot itself was taken on. */
function snapshotUrl(body: SnapshotResponse): string | undefined {
  const inner = Array.isArray(body.data) ? undefined : body.data;
  return (inner?.page ?? body.page)?.url;
}

function relayPageState(
  { attached, sidebarIds, body }: RelayReading,
  routePath: string
): RelayPageState {
  return {
    attached,
    onRoute: isSnapshotOfRoute(snapshotUrl(body), routePath),
    sidebarElements: countWithIds(locateElements(body) ?? [], sidebarIds),
    snapshotElements: countElements(body),
  };
}

/** What the last relay reading lacked. */
function relayFault(reading: RelayReading | null, routePath: string): string {
  if (reading === null) return "the page did not answer";
  const { body, status } = reading;
  const { attached, onRoute, sidebarElements, snapshotElements } =
    relayPageState(reading, routePath);
  if (!attached) {
    return (
      `the UI Bridge relay never attached (status ${status}, ` +
      `code ${body.code ?? "none"})`
    );
  }
  if (!onRoute) {
    return `the relay's snapshot was of ${snapshotUrl(body) ?? "no known page"}`;
  }
  const answered = `the relay answered with ${snapshotElements} element(s)`;
  return sidebarElements > 0
    ? `${answered}, but the count never settled above 0`
    : `${answered}, but none of them in the app sidebar`;
}

/**
 * Write a route's snapshot and frame. The frame is taken, and the page checked
 * to be the route's own, before either file is written, so a page that moved on
 * leaves no artifact.
 */
async function writeCapture(
  page: Page,
  route: StyleGateRoute,
  body: SnapshotResponse
): Promise<void> {
  // The workflow analyzes this pair with `--scale-factor 1`
  // (.github/workflows/style-gate.yml): vision-audit maps every CSS-pixel bbox
  // onto the frame through that value. A frame at any other ratio fails this
  // capture loudly instead of being analyzed at the wrong pixels.
  const devicePixelRatio = await page.evaluate(() => window.devicePixelRatio);
  expect(
    devicePixelRatio,
    `[style-gate] Route "${route.id}" rendered at devicePixelRatio ` +
      `${devicePixelRatio}, but the style gate analyzes every frame with ` +
      `--scale-factor 1. Pin deviceScaleFactor: 1 for this capture, or pass ` +
      `the real ratio to vision-audit in style-gate.yml.`
  ).toBe(1);

  // Measure what holds and clips each element, then normalize for the
  // analyzer (see `normalizeSnapshotForAnalyzer`). All other fields pass
  // through unchanged (the Rust `Element` has no `deny_unknown_fields`).
  const hierarchy = await measureElementHierarchy(page);
  const snapshot = normalizeSnapshotForAnalyzer(route, body, hierarchy);
  // Fixed viewport, fullPage:false (viewport-clipped so height is stable
  // run-to-run regardless of scroll content).
  const frame = await page.screenshot({ fullPage: false });
  assertOnRoute(route, page.url(), "after the frame");

  mkdirSync(SNAPSHOTS_DIR, { recursive: true });
  mkdirSync(FRAMES_DIR, { recursive: true });
  writeFileSync(snapshotFile(route.id), snapshot, "utf8");
  writeFileSync(frameFile(route.id), frame);
}

const snapshotFile = (id: string) => join(SNAPSHOTS_DIR, `${id}.json`);
const frameFile = (id: string) => join(FRAMES_DIR, `${id}.png`);
const failureFile = (id: string) => join(DIAG_DIR, `${id}.failure.txt`);

/** Annotation that tells `afterEach` which route a test captured. */
const ROUTE_ANNOTATION = "style-gate-route";

/** Start a route's test with none of its files from an earlier run. */
function beginRoute(route: StyleGateRoute): void {
  test
    .info()
    .annotations.push({ type: ROUTE_ANNOTATION, description: route.id });
  for (const file of [snapshotFile, frameFile, failureFile]) {
    rmSync(file(route.id), { force: true });
  }
}

// A failed test leaves no snapshot and no frame, only the reason, which the job
// summary prints.
test.afterEach(({}, testInfo) => {
  const id = testInfo.annotations.find(
    (a) => a.type === ROUTE_ANNOTATION
  )?.description;
  if (!id || testInfo.status === testInfo.expectedStatus) return;
  for (const file of [snapshotFile, frameFile]) {
    rmSync(file(id), { force: true });
  }
  const message = testInfo.error?.message ?? `the test ${testInfo.status}`;
  mkdirSync(DIAG_DIR, { recursive: true });
  writeFileSync(
    failureFile(id),
    firstLine(message.replace(/\u001b\[[0-9;]*m/g, "")).slice(0, 400),
    "utf8"
  );
});

// Gate 2: enable the per-user co-pilot preference once for the whole file via
// the authed request context (carries this project's storageState).
//
// Then open one authed page until its relay attaches, so the first route's test
// does not also pay for the server's and the backend's first requests. A miss
// does not fail the suite: each route's own wait reports the precise failure.
// It is logged either way.
const WARMUP_ROUTE = { id: "warmup", path: "/prompt-home" } as const;

test.beforeAll(async ({ request, browser }) => {
  test.setTimeout(180_000);

  // Everything in this hook exists to serve the RELAY lane (gate 2 + the
  // cold-start warmup). With no relay-lane routes there is nothing to enable
  // and nothing to warm, and the injected lane must not be gated on a backend
  // PUT it never uses. Inert today (the manifest has relay routes), so the
  // relay lane's behaviour is unchanged; it keeps a public-only manifest from
  // failing the whole file in `enableCoPilotPreference`.
  if (AUTHED_ROUTES.length === 0) return;

  await enableCoPilotPreference(request);

  let context: BrowserContext | undefined;
  try {
    // Inside the try (not above it) so a warmup that cannot even BUILD its
    // context — e.g. `storageState` missing because the `setup` project didn't
    // mint it — is caught and logged like every other warmup miss, per this
    // hook's own contract ("a warmup miss must not fail the suite ... but we
    // log loudly"). Thrown here, it aborted the whole FILE, taking the
    // relay-independent public-lane tests (which touch no storageState) down
    // with it. Inert whenever the state exists, which is every CI run: the
    // project declares `dependencies: ["setup"]`.
    context = await browser.newContext({
      storageState: STORAGE_STATE_PATH,
      viewport: VIEWPORT,
    });
    const page = await context.newPage();
    await seedAuthAndConsentInitScript(page);
    await page.goto(WARMUP_ROUTE.path, { waitUntil: "domcontentloaded" });
    await captureSnapshot(page, WARMUP_ROUTE, new Deadline(60_000));
    console.warn(`[style-gate] warmup: ${WARMUP_ROUTE.path} is ready.`);
  } catch (err) {
    console.warn(`[style-gate] warmup failed: ${String(err)}`);
  } finally {
    await context?.close();
  }
});

// Gate 0 (client-side auth) + Gate 3 (relay consent), both seeded via a single
// init script that runs before any page script on every navigation.
//
// Gate 0 — why this is needed: the diagnostic proved the routes bounce to
// `/login` CLIENT-SIDE (the `(app)` route guard's `useAuth()` had no user), NOT
// at the middleware (the `access_token` cookie is present and well-scoped, and
// `/users/me` is 200 via it). The client-side AuthProvider
// (`contexts/auth-context.tsx`): when `is_authenticated` is set it checks
// `isAccessTokenExpired()` and, if expired, tries `refreshAccessToken()` — which
// fails here (no refresh cookie) → `logout()` → redirect. The fix is the SAME
// proven recipe Spec CI uses for same-origin authed crawling
// (`tests/spec-ci/run-spec-ci.ts:1506-1519`): seed `is_authenticated=true` AND a
// FUTURE `token_expiry`, so `isAccessTokenExpired()` returns false, the refresh
// branch is skipped, and `getCurrentUser()` (cookie-backed) populates the user.
// The `access_token` cookie (from `auth.setup`) covers both the middleware gate
// and `getCurrentUser`; no Bearer or marker cookie is needed.
const IS_AUTHENTICATED_KEY = "is_authenticated";
const TOKEN_EXPIRY_KEY = "token_expiry";
const TOKEN_EXPIRY_WINDOW_MS = 3600 * 1000;

/**
 * Seed gate-0 (client-side auth fast-path) + gate-3 (relay consent) via a single
 * init script that runs before any page script on every navigation. Extracted so
 * BOTH the per-test `beforeEach` AND the `beforeAll` warmup seed identically —
 * the warmup must hit the SAME authed/consented path the real captures do, or it
 * wouldn't warm the provider subtree the relay needs.
 */
async function seedAuthAndConsentInitScript(page: Page): Promise<void> {
  await page.addInitScript(
    ({ consentKey, consentValue, authedKey, expiryKey, expiryWindowMs }) => {
      try {
        window.localStorage.setItem(authedKey, "true");
        // Date.now() here runs in the BROWSER at navigation time (page JS), not
        // in the workflow — a future expiry so isAccessTokenExpired() is false.
        window.localStorage.setItem(
          expiryKey,
          (Date.now() + expiryWindowMs).toString()
        );
        window.sessionStorage.setItem(consentKey, consentValue);
      } catch {
        // best effort — privacy modes can throw on storage access.
      }
    },
    {
      consentKey: CO_PILOT_CONSENT_KEY,
      consentValue: CO_PILOT_CONSENT_GRANTED,
      authedKey: IS_AUTHENTICATED_KEY,
      expiryKey: TOKEN_EXPIRY_KEY,
      expiryWindowMs: TOKEN_EXPIRY_WINDOW_MS,
    }
  );
}

test.beforeEach(async ({ page }) => {
  await seedAuthAndConsentInitScript(page);
  await installClipMeasurer(page);
});

// One test per authed route. (Gate 1, the env gate, is the CI environment's
// responsibility: style-gate.yml builds with the relay flag set.)
for (const route of AUTHED_ROUTES) {
  test(`capture ${route.id} (${route.path})`, async ({ page }) => {
    beginRoute(route);
    await page.setViewportSize(VIEWPORT);
    await page.goto(route.path, { waitUntil: "domcontentloaded" });
    const deadline = new Deadline(READINESS_BUDGET_MS);

    // Auth/routing diagnostic BEFORE the snapshot — records whether the page
    // landed on the authed surface or bounced to login (to an uploaded
    // artifact), even if a later step fails. Best-effort, never throws.
    await recordAuthDiagnostics(page, route);

    // P0 GUARD: refuse to capture the login surface. If auth silently failed
    // this throws a loud CAPTURE-UNAVAILABLE failure (no snapshot/frame written)
    // instead of auditing the sign-in page byte-for-byte. Runs AFTER the
    // diagnostic so the diagnostic artifact still records the bounce.
    await assertNotLoginSurface(page, route, deadline);

    const body = await captureSnapshot(page, route, deadline);
    assertOnRoute(route, page.url(), "at the snapshot");
    await writeCapture(page, route, body);
  });
}

// ===========================================================================
// INJECTED LANE — relay-independent capture for `public: true` routes
// ===========================================================================
//
// Everything above this line is the RELAY lane and is untouched by the public
// route support. Nothing below runs for a `public: false` route.
//
// WHY A SECOND LANE AT ALL. `/control/snapshot` is served by the in-page
// `CommandRelayListener`, which returns null from
// `commandRelayRegistrationMetadata` without a resolved `{userId, sessionId}`.
// On an unauthenticated tab it therefore never mounts and every snapshot fetch
// 503s `NO_BROWSER_CONNECTED`. That is a property of the RELAY, not of UI
// Bridge: the SDK already ships a relay-independent transport — the "injected"
// one used by `ui-bridge-inject` / `@qontinui/ui-bridge-wrapper`'s
// `InjectedTransport` to drive pages that ship ZERO UI Bridge code.
//
// WHAT WE REUSE, AND WHAT WE DON'T. `InjectedTransport`'s own doc comment says
// it differs from the plain headless transport in exactly two ways: (1) it adds
// `@qontinui/ui-bridge`'s `dist/injected/bundle.global.js` as an init-script
// BEFORE first paint, and (2) it drives the in-page runtime through
// `page.evaluate`. This lane does exactly those two things against the browser
// PLAYWRIGHT ALREADY OWNS. We deliberately do NOT construct the transport
// itself: it subclasses `HeadlessTransport`, whose only other job is launching
// and closing a Chromium — which would mean a SECOND browser inside a
// Playwright test, outside the project's `use` config, and a frame captured
// from a page the project never configured. The shipped artifact (the exact
// bundle bytes) and the shipped in-page contract (`ready` / `settled` /
// `execute`, see `@qontinui/ui-bridge/injected`'s `InjectedRuntimeApi`) are
// reused verbatim; only the browser lifecycle is Playwright's instead of the
// transport's. Nothing is re-implemented and no CLI is shelled out to (the
// published `ui-bridge-inject` bin is a silent no-op through its bin symlink —
// an in-process import sidesteps that entirely).
//
// NOTHING SHIPS TO PRODUCTION. The bundle is injected into the automation
// browser only; the served page is byte-identical to what a user gets.

/** Subpath export of the shipped injected-runtime IIFE. */
const INJECTED_BUNDLE_SPECIFIER =
  "@qontinui/ui-bridge/injected/bundle.global.js";

/**
 * Resolve the shipped injected-runtime bundle on disk, mirroring
 * `loadInjectedBundle()` in `@qontinui/ui-bridge-wrapper`'s injected transport
 * (that function is not exported, so the two-step resolution is repeated —
 * NOT the runtime): the `./injected/bundle.global.js` subpath export first,
 * then the package.json + dist-path fallback for resolvers that don't honor
 * subpath exports. Throws a loud, actionable error rather than letting
 * Playwright fail on a missing init-script path.
 */
function resolveInjectedBundlePath(): string {
  const req = createRequire(__filename);
  let bundlePath: string;
  try {
    bundlePath = req.resolve(INJECTED_BUNDLE_SPECIFIER);
  } catch {
    const pkgJson = req.resolve("@qontinui/ui-bridge/package.json");
    bundlePath = pkgJson.replace(
      /package\.json$/,
      "dist/injected/bundle.global.js"
    );
  }
  if (!existsSync(bundlePath)) {
    throw new Error(
      `[style-gate] Could not locate the UI Bridge injected runtime bundle ` +
        `(${INJECTED_BUNDLE_SPECIFIER}); resolved to '${bundlePath}', which ` +
        `does not exist. The public/injected capture lane needs it. Ensure ` +
        `@qontinui/ui-bridge is installed and its dist/ is present (the IIFE ` +
        `is emitted by that package's tsup build).`
    );
  }
  return bundlePath;
}

/**
 * Settle tuning handed to the in-page runtime via
 * `window.__uiBridgeInjectedConfig` (the same shape `InjectedTransport`
 * builds). SDK defaults are quiet=500ms / cap=10s.
 *
 * 500ms of quiet is too tight: on a local probe page whose last control mounted
 * at 900ms, the runtime settled at ~500ms and the snapshot held 4 of 5
 * elements. The cap is a bound, not a wait, and must stay below
 * `READINESS_BUDGET_MS`, which also covers the wait for the page's registry.
 *
 * `expectSelector` is deliberately NOT set: we want whatever the page renders,
 * not one named control.
 */
const INJECTED_SETTLE_QUIET_MS = 1_000;
const INJECTED_SETTLE_TIMEOUT_MS = 15_000;

/**
 * A signed-out tab. The empty state is load-bearing: `browser.newContext()`
 * takes the project's `use` options as defaults, so without it the context
 * carries the setup project's session, and `/login` forwards a signed-in
 * visitor to `/admin/coord`.
 */
const SIGNED_OUT = { cookies: [], origins: [] };

/** In-page settle state read back from the runtime, for diagnostics + gating. */
interface InjectedSettleState {
  settled: boolean;
  settledByTimeout: boolean;
  expectSatisfied: boolean;
  elementCount: number;
}

/**
 * Install the injected runtime on a context so it is live BEFORE first paint on
 * every navigation (`addInitScript` re-runs per document). Config first, bundle
 * second — the bundle reads `window.__uiBridgeInjectedConfig` at evaluation
 * time, so the ordering is load-bearing (same ordering as
 * `InjectedTransport.buildInitScripts`).
 *
 * The config carries NO `uiBridgeBase`, which is what keeps this Variant A
 * (direct-drive): with no relay base the bundle never starts a relay client, so
 * this lane cannot accidentally depend on the relay it exists to avoid.
 */
async function installInjectedRuntime(
  context: BrowserContext,
  bundlePath: string
): Promise<void> {
  await context.addInitScript(
    ({ quietMs, timeoutMs }) => {
      window.__uiBridgeInjectedConfig = {
        settleQuietMs: quietMs,
        settleTimeoutMs: timeoutMs,
      };
    },
    {
      quietMs: INJECTED_SETTLE_QUIET_MS,
      timeoutMs: INJECTED_SETTLE_TIMEOUT_MS,
    }
  );
  await context.addInitScript({ path: bundlePath });
}

/**
 * Wait for the in-page runtime's `ready` then `settled` gates and return the
 * settle state. Mirrors `InjectedTransport.afterLaunch`, including its
 * BLOCKED classification: a runtime that settled only because its hard cap
 * fired while the gating condition was still unmet
 * (`settledByTimeout && !expectSatisfied`) means the page never rendered
 * interactive content — that is NOT a clean page, and capturing it would emit
 * a plausible-looking empty snapshot. We throw instead, which yields no
 * artifacts for the route and is scored CAPTURE-UNAVAILABLE.
 */
async function waitForInjectedRuntime(
  page: Page,
  route: StyleGateRoute,
  deadline: Deadline
): Promise<InjectedSettleState> {
  try {
    await page.waitForFunction(
      () => window.__uiBridgeInjected?.ready === true,
      undefined,
      { timeout: deadline.remaining() }
    );
  } catch (cause) {
    throw new Error(
      `[style-gate] CAPTURE-UNAVAILABLE — route "${route.id}" (${route.path}): ` +
        `the injected UI Bridge runtime never reported ready within ` +
        `${READINESS_BUDGET_MS}ms. The bundle failed to evaluate (check ` +
        `the page console / a Content-Security-Policy that blocks injected ` +
        `script) or the page never reached DOMContentLoaded. Cause: ${String(
          cause
        )}`
    );
  }

  try {
    await page.waitForFunction(
      () => window.__uiBridgeInjected?.settled === true,
      undefined,
      { timeout: deadline.remaining() }
    );
  } catch (cause) {
    throw new Error(
      `[style-gate] CAPTURE-UNAVAILABLE — route "${route.id}" (${route.path}): ` +
        `the injected runtime never reported settled within ` +
        `${READINESS_BUDGET_MS}ms (its own hard cap is ` +
        `${INJECTED_SETTLE_TIMEOUT_MS}ms, so this means the page realm wedged ` +
        `or was torn down). Cause: ${String(cause)}`
    );
  }

  const reading = page.evaluate<InjectedSettleState>(() => {
    const api = window.__uiBridgeInjected;
    return {
      settled: api?.settled === true,
      settledByTimeout: api?.settledByTimeout === true,
      expectSatisfied: api?.expectSatisfied === true,
      elementCount: api?.elementCount ?? 0,
    };
  });
  const state = await within(reading, deadline.remaining());
  if (state === null) {
    throw new Error(
      `[style-gate] CAPTURE-UNAVAILABLE — route "${route.id}" (${route.path}): ` +
        `the page did not answer after the injected runtime settled.`
    );
  }

  if (state.settledByTimeout && !state.expectSatisfied) {
    throw new Error(
      `[style-gate] CAPTURE-UNAVAILABLE — route "${route.id}" (${route.path}): ` +
        `the injected runtime settled at its ${INJECTED_SETTLE_TIMEOUT_MS}ms cap ` +
        `with an EMPTY registry (0 interactive elements registered). The page ` +
        `never rendered interactive content in time, or the inject failed. ` +
        `Treated as BLOCKED rather than captured — an empty snapshot is worse ` +
        `than a loud failure. Raise INJECTED_SETTLE_TIMEOUT_MS for a genuinely ` +
        `slow surface.`
    );
  }

  return state;
}

/**
 * Wait until the app's own registry is the global one, the one a snapshot
 * reads, and holds a stable, non-zero number of elements. `settled` cannot say
 * this: it describes the runtime's registry, which the app replaces with an
 * empty one when React hydrates.
 */
async function waitForPageRegistry(
  page: Page,
  route: StyleGateRoute,
  deadline: Deadline
): Promise<RegistryReading> {
  return waitForQuietCount({
    // A navigation tears the page down mid-read; the next read sees the new page.
    read: () =>
      page
        .evaluate<RegistryReading>(() => {
          type Registry = { getAllElements(): unknown[] };
          const global = (
            globalThis as unknown as Record<symbol, Registry | undefined>
          )[Symbol.for("@qontinui/ui-bridge/globalRegistry")];
          const provider = (
            window as unknown as { __UI_BRIDGE__?: { registry?: Registry } }
          ).__UI_BRIDGE__?.registry;
          return {
            pageRegistryIsGlobal: !!global && global === provider,
            globalCount: global?.getAllElements().length ?? 0,
            injectedCount: window.__uiBridgeInjected?.elementCount ?? 0,
          };
        })
        .catch(() => null),
    countOf: pageRegistryCount,
    describe: (reading) => describePageRegistryTimeout(route.id, reading),
    deadline,
  });
}

/**
 * Read the control snapshot IN-PAGE — the relay-independent equivalent of
 * `captureSnapshot`. `execute('getControlSnapshot', {})` dispatches through the
 * SAME `executeCommand` dispatcher the relay proxy calls on the far side, so
 * the returned envelope is the same runner-native `{ elements: [...] }` shape
 * `locateElements` / `countElements` / `normalizeSnapshotForAnalyzer` already
 * handle. Nothing here is snapshot-shape-specific to this lane.
 */
async function captureInjectedSnapshot(
  page: Page,
  route: StyleGateRoute
): Promise<SnapshotResponse> {
  const snapshot = await page.evaluate(
    () =>
      window.__uiBridgeInjected!.execute(
        "getControlSnapshot",
        {}
      ) as Promise<unknown>
  );
  if (!snapshot || typeof snapshot !== "object") {
    throw new Error(
      `[style-gate] CAPTURE-UNAVAILABLE — route "${route.id}" (${route.path}): ` +
        `the in-page getControlSnapshot returned ${JSON.stringify(snapshot)} ` +
        `instead of a snapshot object.`
    );
  }
  return snapshot as SnapshotResponse;
}

/**
 * Public-lane diagnostic, mirroring `recordAuthDiagnostics`'s role for the
 * relay lane: enough to tell, from the uploaded artifacts alone, WHICH lane ran
 * and whether the page actually rendered. Deliberately does NOT probe
 * `/api/v1/users/me` — this lane is unauthenticated by construction and a 401
 * here would be the expected result, not a signal. Never throws.
 */
function recordInjectedDiagnostics(
  route: StyleGateRoute,
  finalUrl: string,
  state: InjectedSettleState,
  registry: RegistryReading,
  elementCount: number
): void {
  try {
    mkdirSync(DIAG_DIR, { recursive: true });
    writeFileSync(
      join(DIAG_DIR, `${route.id}.json`),
      JSON.stringify(
        {
          route: route.id,
          requestedPath: route.path,
          capturePath: "injected",
          finalUrl,
          redirectedAwayFromRoute: !isOnRoute(finalUrl, route.path),
          settled: state.settled,
          settledByTimeout: state.settledByTimeout,
          expectSatisfied: state.expectSatisfied,
          registeredElementCount: state.elementCount,
          pageRegistryElementCount: registry.globalCount,
          snapshotElementCount: elementCount,
        },
        null,
        2
      ),
      "utf8"
    );
    console.warn(
      `[style-gate diag] ${route.id}: capturePath=injected finalUrl=${finalUrl} ` +
        `elements=${elementCount} settledByTimeout=${state.settledByTimeout}`
    );
  } catch {
    // Diagnostics are best-effort; never break the capture.
  }
}

// One test per public route. Each runs in its OWN browser context, signed out
// (`SIGNED_OUT`), NOT the project's `page` fixture. That is the point: the
// capture must prove an UNAUTHENTICATED visitor's view of the surface. The
// file-level `beforeEach` (which seeds `is_authenticated` + relay consent onto
// the fixture page) cannot reach this context, and `assertNotLoginSurface` is
// deliberately NOT called — on a public route the login surface is the subject,
// not a failure.
for (const route of PUBLIC_ROUTES) {
  test(`capture ${route.id} (${route.path}) [public/injected]`, async ({
    browser,
  }) => {
    beginRoute(route);
    const bundlePath = resolveInjectedBundlePath();
    const context = await browser.newContext({
      viewport: VIEWPORT,
      storageState: SIGNED_OUT,
    });
    try {
      await installInjectedRuntime(context, bundlePath);
      await installClipMeasurer(context);
      const page = await context.newPage();

      await page.goto(route.path, { waitUntil: "domcontentloaded" });
      const deadline = new Deadline(READINESS_BUDGET_MS);
      const state = await waitForInjectedRuntime(page, route, deadline);
      const registry = await waitForPageRegistry(page, route, deadline);
      assertOnRoute(route, page.url(), "at the snapshot");
      const body = await captureInjectedSnapshot(page, route);

      const elementCount = countElements(body);
      recordInjectedDiagnostics(
        route,
        page.url(),
        state,
        registry,
        elementCount
      );
      expect(
        elementCount,
        `[style-gate] Route "${route.id}" returned a snapshot with 0 elements ` +
          `via the injected runtime, although the page's registry held ` +
          `${registry.globalCount} just before the read.`
      ).toBeGreaterThan(0);

      await writeCapture(page, route, body);
    } finally {
      await context.close();
    }
  });
}
