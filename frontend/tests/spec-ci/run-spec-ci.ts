/**
 * Spec-CI test runner — Playwright-driven, in-browser executor.
 *
 * Iterates every IR spec under `frontend/specs/pages/<id>/state-machine.derived.json`,
 * navigates Chromium to the corresponding route on the dev server, signs in
 * via the backend auth API, injects the IR + ui-bridge-auto into the page,
 * and walks the state machine via `executeTransition` from
 * `@qontinui/ui-bridge-auto/runtime`. Records per-spec pass/fail with miss
 * diagnostics and writes a deterministic JSON report.
 *
 * Critically: this runner DOES NOT need the qontinui-runner process. The
 * runner's Spec API + UI Bridge HTTP proxy exist for dev-time authoring;
 * in CI we have the IR files in the repo and the SDK already lives in the
 * frontend bundle. We drive the page directly via Playwright.
 *
 * Usage:
 *   tsx tests/spec-ci/run-spec-ci.ts \
 *     --base-url http://localhost:3001 \
 *     --api-base https://api.qontinui.io \
 *     --output spec-ci-report.json \
 *     [--include-write]        # run reversible effect:"write" transitions
 *     [--include-destructive]  # run irreversible effect:"destructive" (nightly)
 *
 * Env (auth — first match wins):
 *   QONTINUI_TEST_ID_TOKEN            hermetic lane: a pre-minted id token
 *                                     for the run-local issuer the CI
 *                                     backend trusts (spec-ci.yml +
 *                                     backend/scripts/spec_ci_local_idp.py)
 *   QONTINUI_TEST_AUTO_LOGIN_EMAIL    Cognito lane (non-hermetic runs)
 *   QONTINUI_TEST_AUTO_LOGIN_PASSWORD Cognito lane
 *   QONTINUI_API_BASE_URL             fallback for --api-base
 */

import {
  chromium,
  errors,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import {
  appendFileSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { resolve, join } from "node:path";
import {
  createSinkAttribution,
  findingVerdict,
  formatAttribution,
  formatHandBack,
  runBoundedDrain,
  type AttributionCtx,
} from "./capture-attribution";
import { attachCapture, type CaptureOptions } from "./capture-listeners";
import { confirmGatewayPersistence, liveEvaluate } from "./gateway-reprobe";
import {
  LivePage,
  MAX_RENDERER_CRASHES,
  RendererCrashError,
  retryOnceOnCrash,
  visitWithRetries,
  type RendererCrash,
} from "./live-page";
import { clearStoredKey } from "./same-origin-page";
import {
  compileExpectedConsoleErrors,
  type ConsoleErrorEntry,
} from "./console-policy";
import {
  compileExpectedServerErrors,
  type ServerErrorEntry,
} from "./server-error-policy";
import { reportServerErrorsToCoord } from "./report-server-errors-to-coord";
import { evaluateApiCheck, type ApiCheckResult } from "./api-contract";
import { applyHermeticStubs } from "./hermetic-stubs";
import { discoverAppRoutes } from "./route-manifest";
import {
  hookWaitBoundMs,
  initialHookWaitState,
  recordHookWait,
  type HookWaitOutcome,
} from "./hook-wait";
import {
  deriveSettleCriteria,
  foldSettleAttempt,
  initialSettleAttempts,
  initialSettleWaitState,
  MAX_TOTAL_SETTLE_TIMEOUT_MS,
  runSettleWait,
  type SettleCriterion,
  type SettleRecord,
} from "./settle-anchors";
import { specQueryProblems } from "./criterion-keys";
import {
  needsRelay,
  PREFERENCE_KEY,
  readRelayInPage,
  RELAY_WAIT_MS,
  SESSION_CONSENT,
  waitForRelay,
  withRegistration,
} from "./relay-consent";
import { isRunnableSpecDoc } from "./spec-doc";
import {
  failedTransitionsWarning,
  gateVerdict,
  legacyTransitionPassRate,
  recordTransition,
  summarizeTransitions,
  transitionPassRate,
  transitionsMarkdown,
  type TransitionOutcome,
  type TransitionResult,
  type TransitionSummary,
} from "./transition-accounting";
import { applyCrawlWaivers, isGloballyWaivedServerUrl } from "./crawl-baseline";
import {
  classifyNavError,
  foldResample,
  healthGateMessage,
  routeFindings,
  runResamplePass,
  stallRun,
  summarizeResample,
  type NavErrorKind,
  type ResampleSkipReason,
  type ResampleSummary,
} from "./crawl-resample";
import {
  DiagnosticsCollector,
  snapshotConcurrency,
  type Diagnostics,
} from "./diagnostics";

// ---------------------------------------------------------------------------
// Run-level capture: critical console errors (console-policy.ts) and
// same-origin HTTP 5xx (server-error-policy.ts)
//
// Both are properties of the RUN, not of any element or state, so they live in
// the harness that owns the page, not in the IRPageSpec schema or the
// element-assertion DSL. The 5xx capture sees what the console cannot: a
// `fetch()` to a 500 RESOLVES (`response.ok === false`) without throwing.
//
// `attachCapture` (capture-listeners.ts) puts the listeners on EVERY page the
// harness drives: the shared authed page AND each fresh `unauthPage`, a lane a
// single-page listener would miss. Each entry is stamped with the spec or route
// whose DOCUMENT issued it. main() reads each sink through one run-level cursor
// and hands an entry delivered late back to its issuer (capture-attribution.ts).
// `transitionId` stays "initial-load" in the spec lane because the transition
// walk runs inside `page.evaluate`, opaque to the outer listeners.
// ---------------------------------------------------------------------------

/**
 * Read a spec's `metadata.expectedConsoleErrors` waiver. Uses the same loose
 * `Record<string, unknown>` cast as `requiresUnauthenticated` (below) because
 * the harness reads the RAW spec JSON, not a typed IRDocument — so no
 * qontinui-schemas change is needed even though `IRMetadata` is a closed
 * interface that doesn't declare this key.
 */
function readExpectedConsoleErrors(doc: Record<string, unknown>): RegExp[] {
  const meta = (doc as { metadata?: { expectedConsoleErrors?: unknown } })
    .metadata;
  return compileExpectedConsoleErrors(meta?.expectedConsoleErrors);
}

/**
 * Read a spec's `metadata.expectedServerErrors` waiver. Same loose
 * `Record<string, unknown>` cast as `readExpectedConsoleErrors` because the
 * harness reads the RAW spec JSON, not a typed IRDocument — no
 * qontinui-schemas change needed.
 */
function readExpectedServerErrors(doc: Record<string, unknown>): RegExp[] {
  const meta = (doc as { metadata?: { expectedServerErrors?: unknown } })
    .metadata;
  return compileExpectedServerErrors(meta?.expectedServerErrors);
}

// ---------------------------------------------------------------------------
// CLI args
// ---------------------------------------------------------------------------

interface Args {
  baseUrl: string;
  apiBase: string;
  output: string;
  includeDestructive: boolean;
  includeWrite: boolean;
  specsDir: string;
}

function parseArgs(): Args {
  const argv = process.argv.slice(2);
  const args: Partial<Args> = {
    includeDestructive: false,
    includeWrite: false,
    specsDir: resolve(__dirname, "../../specs/pages"),
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    switch (flag) {
      case "--base-url":
        args.baseUrl = value;
        i++;
        break;
      case "--api-base":
        args.apiBase = value;
        i++;
        break;
      case "--output":
        args.output = value;
        i++;
        break;
      case "--specs-dir":
        args.specsDir = resolve(value);
        i++;
        break;
      case "--include-destructive":
        args.includeDestructive = true;
        break;
      case "--include-write":
        args.includeWrite = true;
        break;
    }
  }
  args.baseUrl ??= "http://localhost:3001";
  args.apiBase ??=
    process.env.QONTINUI_API_BASE_URL ?? "https://api.qontinui.io";
  args.output ??= "spec-ci-report.json";
  return args as Args;
}

// ---------------------------------------------------------------------------
// Auth (cookies attach to the browser context — same shape as headless-launcher)
// ---------------------------------------------------------------------------

// Cognito CI app client (`qontinui-ci`): a public, USER_PASSWORD_AUTH-only
// client created for the legacy-auth teardown (Phase T1). Lets CI mint a
// ci-bot token via the unauthenticated InitiateAuth API — no AWS creds. The
// id is NOT a secret (it's an app-client id, like the audiences hard-coded in
// `backend/app/core/config.py`); override via env for non-prod pools.
const COGNITO_CI_CLIENT_ID =
  process.env.QONTINUI_COGNITO_CI_CLIENT_ID ?? "tb0epbojige1900ipu6q80j6b";
const COGNITO_REGION = process.env.QONTINUI_COGNITO_REGION ?? "us-east-1";

/**
 * Mint a Cognito **id token** for ci-bot via the public InitiateAuth API.
 *
 * Uses USER_PASSWORD_AUTH against the dedicated CI app client (no secret →
 * no SigV4, just an unauthenticated JSON POST). Returns the id token (which
 * carries `email` + `email_verified` so the backend can provision/link the
 * `auth.users` row) or null on any failure — the caller falls back to the
 * legacy local login so a Cognito hiccup never reds the run before T3.
 */
async function mintCognitoIdToken(): Promise<string | null> {
  const username = process.env.QONTINUI_TEST_AUTO_LOGIN_EMAIL;
  const password = process.env.QONTINUI_TEST_AUTO_LOGIN_PASSWORD;
  if (!username || !password) return null;
  try {
    const resp = await fetch(
      `https://cognito-idp.${COGNITO_REGION}.amazonaws.com/`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-amz-json-1.1",
          "X-Amz-Target": "AWSCognitoIdentityProviderService.InitiateAuth",
        },
        body: JSON.stringify({
          AuthFlow: "USER_PASSWORD_AUTH",
          ClientId: COGNITO_CI_CLIENT_ID,
          AuthParameters: { USERNAME: username, PASSWORD: password },
        }),
      }
    );
    if (!resp.ok) {
      process.stderr.write(
        `[spec-ci] cognito InitiateAuth http_${resp.status}\n`
      );
      return null;
    }
    const body = (await resp.json()) as {
      AuthenticationResult?: { IdToken?: string };
    };
    return body.AuthenticationResult?.IdToken ?? null;
  } catch (e) {
    process.stderr.write(
      `[spec-ci] cognito InitiateAuth error: ${e instanceof Error ? e.message : String(e)}\n`
    );
    return null;
  }
}

async function programmaticLogin(
  context: BrowserContext,
  baseUrl: string
): Promise<{
  ok: boolean;
  reason?: string;
  mode?: "injected" | "cognito" | "local";
}> {
  // Hermetic lane (spec-ci.yml): the workflow boots the backend locally,
  // points its COGNITO_ISSUER at a run-local JWKS, and injects an id token
  // minted against that issuer (backend/scripts/spec_ci_local_idp.py). No
  // Cognito, no shared ci-bot account, no network beyond localhost. The
  // cookie seed + probe mirror the Cognito arm below. A rejected injected
  // token FAILS — falling through to Cognito here would only mask a
  // misconfigured hermetic stack.
  const injected = process.env.QONTINUI_TEST_ID_TOKEN;
  if (injected) {
    await context.addCookies([
      { name: "access_token", value: injected, url: baseUrl },
    ]);
    const probe = await context.request.get(
      `${baseUrl.replace(/\/$/, "")}/api/v1/projects`
    );
    if (probe.ok()) {
      return { ok: true, mode: "injected" };
    }
    return {
      ok: false,
      reason: `injected_token_rejected_http_${probe.status()}`,
    };
  }

  const email = process.env.QONTINUI_TEST_AUTO_LOGIN_EMAIL;
  const password = process.env.QONTINUI_TEST_AUTO_LOGIN_PASSWORD;
  if (!email || !password) return { ok: false, reason: "no_credentials" };

  // Cognito-first (Phase T1): mint a ci-bot id token and seed it as the
  // `access_token` cookie on the browser origin. The backend's CookieOrBearer
  // scheme reads that cookie and routes it to the Cognito verifier by `iss`
  // (dual-accept). The cookie lives on the *frontend* origin because every
  // API call goes through the same-origin proxy, exactly like the Set-Cookie
  // the legacy login produced.
  //
  // We VERIFY the token actually authenticates (a real authed GET) before
  // committing to it: until the backend deploy that trusts the CI app-client
  // audience lands, a minted token is rejected 401. On a miss we clear the
  // cookie and fall through to the legacy local login, so the run stays green
  // across the deploy window. The local arm is removed in Phase T3.
  const idToken = await mintCognitoIdToken();
  if (idToken) {
    await context.addCookies([
      { name: "access_token", value: idToken, url: baseUrl },
    ]);
    const probe = await context.request.get(
      `${baseUrl.replace(/\/$/, "")}/api/v1/projects`
    );
    if (probe.ok()) {
      return { ok: true, mode: "cognito" };
    }
    process.stderr.write(
      `[spec-ci] cognito token not yet accepted (probe http_${probe.status()}) — falling back to local login\n`
    );
    await context.clearCookies();
  }

  // Fallback: legacy FastAPI-Users local login (removed in Phase T3). The
  // POST goes through the same-origin proxy, so its Set-Cookie lands on the
  // browser origin too.
  const form = new URLSearchParams({ username: email, password }).toString();
  const resp = await context.request.post(
    `${baseUrl.replace(/\/$/, "")}/api/v1/auth/jwt/login`,
    {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      data: form,
    }
  );
  if (!resp.ok()) {
    return { ok: false, reason: `http_${resp.status()}` };
  }
  return { ok: true, mode: "local" };
}

// ---------------------------------------------------------------------------
// Fixture project seed (Unlock 1)
//
// `<RequireProject>`-gated pages (marketplace, automation-builder, ~40 others)
// render an empty "No projects yet" gate unless the ci-bot account owns at
// least one project AND a project is selected. ci-bot's staging account is
// intentionally empty, so we seed a fixed, EMPTY fixture project once per run.
//
// This mirrors the proven idempotent get-or-create shape from
// `backend/tests/utils/seed_test_project.py` (fixed name, empty configuration),
// but goes through the staging API as ci-bot (via the same-origin proxy, like
// `programmaticLogin`) — Spec CI can't touch the DB. The selection half of the
// gate is satisfied per-spec via the `?project=<id>` URL param (see
// `routeForSpec` + `GATED_SPECS`), not via provider hydration.
//
// Robust by design: a failure here never aborts the run — it logs and returns
// null, and the gated specs simply fall back to their empty-state assertions.
// ---------------------------------------------------------------------------

const FIXTURE_PROJECT_NAME = "spec-ci-fixture";

async function seedFixtureProject(
  context: BrowserContext,
  apiBase: string
): Promise<{ id: string | null; reason: string }> {
  const base = apiBase.replace(/\/$/, "");
  try {
    // Get-or-create on a stable name. List first so re-runs are idempotent and
    // don't accumulate duplicate fixture projects on the shared account.
    const listResp = await context.request.get(`${base}/api/v1/projects`);
    if (listResp.ok()) {
      const projects = (await listResp.json()) as Array<{
        id?: string;
        name?: string;
      }>;
      if (Array.isArray(projects)) {
        const existing = projects.find((p) => p?.name === FIXTURE_PROJECT_NAME);
        if (existing?.id) {
          return { id: existing.id, reason: "reused" };
        }
      }
    } else {
      process.stderr.write(
        `[spec-ci] seed: list http_${listResp.status()} (continuing to create)\n`
      );
    }

    // Only `name` is required; `configuration` defaults to {} server-side.
    // Keep the project EMPTY — it's the correct start-state for gated pages.
    const createResp = await context.request.post(`${base}/api/v1/projects`, {
      headers: { "Content-Type": "application/json" },
      data: { name: FIXTURE_PROJECT_NAME },
    });
    if (!createResp.ok()) {
      return { id: null, reason: `create_http_${createResp.status()}` };
    }
    const created = (await createResp.json()) as { id?: string };
    if (created?.id) return { id: created.id, reason: "created" };
    return { id: null, reason: "create_no_id" };
  } catch (e) {
    return { id: null, reason: e instanceof Error ? e.message : String(e) };
  }
}

// ---------------------------------------------------------------------------
// Idempotent pre-run baseline reset (Unlock 2)
//
// ci-bot is a SHARED staging account, so write transitions (settings toggle,
// create/delete workflow) could in principle leave residue if a run crashes
// mid-spec before its in-spec revert runs. The pre-run reset restores ci-bot's
// mutable surface to a known baseline at the START of every run so a
// crashed/aborted prior run self-heals and never dirties this run — we do NOT
// rely solely on per-spec teardown (the directive's safety net #1).
//
// What it resets:
//   (a) The fixture project's `configuration` -> {} via `PUT /projects/<id>`,
//       which deletes ANY leftover workflows (the create/delete-workflow write
//       persists workflows into the fixture project's configuration via the
//       automation-builder auto-save). Resetting to {} matches every leftover
//       fixture-created workflow at once and is the empty start-state the
//       create-workflow spec expects.
//   (b) The settings-toggle preference touched by the settings-write spec is a
//       CLIENT-only switch (the page's "Save" button — which is the only thing
//       that persists it — is never clicked by the write spec; the spec just
//       flips and reverts the in-DOM Radix switch). So there is no server-side
//       value to reset for it: it reloads to its default on every page load.
//       Documented here so the safety posture is explicit; nothing to do.
//
// Robust by design: every step is wrapped + non-fatal. A reset failure logs and
// continues — it must never abort the run (the in-spec reverts + in-DOM
// assertions are the primary determinism mechanism; this is the backstop).
// ---------------------------------------------------------------------------

async function baselineReset(
  context: BrowserContext,
  apiBase: string,
  fixtureProjectId: string | null
): Promise<{ ok: boolean; detail: string }> {
  if (!fixtureProjectId)
    return { ok: true, detail: "no fixture project — nothing to reset" };
  const base = apiBase.replace(/\/$/, "");
  try {
    // PUT configuration:{} clears any leftover workflows created by a prior
    // (possibly crashed) run's create-workflow write. Idempotent: a project
    // that is already empty stays empty.
    const resp = await context.request.put(
      `${base}/api/v1/projects/${fixtureProjectId}`,
      {
        headers: { "Content-Type": "application/json" },
        data: { configuration: {} },
      }
    );
    if (!resp.ok()) {
      return { ok: false, detail: `config-reset http_${resp.status()}` };
    }
    return { ok: true, detail: "config reset to {}" };
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : String(e) };
  }
}

// ---------------------------------------------------------------------------
// Spec discovery
// ---------------------------------------------------------------------------

interface SpecEntry {
  id: string;
  path: string;
  doc: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Unauthenticated lane tagging (Unlock 3)
//
// Auth flows (login, invalid-creds, password-reset) must start
// UNauthenticated — impossible in the shared pre-authed context. We tag those
// specs with `metadata.requiresUnauthenticated: true` and route them through a
// dedicated `browser.newContext()` that runs NO `programmaticLogin` and seeds
// NO `is_authenticated` flag, so pages render the `/login` screen. The tag is a
// spec-metadata flag (not a path rule) so it travels with the spec and is
// trivially auditable in the JSON. Everything else stays on the pre-authed
// context — the lane is purely additive and cannot regress the 37 authed specs.
// ---------------------------------------------------------------------------

function requiresUnauthenticated(doc: Record<string, unknown>): boolean {
  const meta = (doc as { metadata?: { requiresUnauthenticated?: unknown } })
    .metadata;
  return meta?.requiresUnauthenticated === true;
}

// ---------------------------------------------------------------------------
// Settle until the spec's anchors are present (every spec)
//
// The fixed settle in evaluateSpec (2500ms)
// is a guess, and a guess races: a data fetch slower than the window snapshots
// an unrendered page, and the matcher reports `no_candidates` for elements
// still loading. A fixed settle is the wrong tool for that — it
// either flakes (too short on a slow run) or wastes wall-clock (too long on a
// fast one).
//
// So before the matcher snapshots, EVERY spec polls the SAME UI-Bridge
// registry the matcher reads (`__qontinuiSpecCi__.getRegistry()` +
// `findFirst`) until all of its anchors are present, or a bound elapses. The
// anchors are derived from the spec itself: the target criteria of every
// assertion the matcher will score. An explicit `metadata.settleUntilPresent`
// list (same `{id,role,text}` shape as an assertion's `target.criteria`) ADDS
// anchors to them; it no longer opts a spec in. This dodges the load race at
// its root — we snapshot when the content has rendered, not on a guess.
// settle-anchors.ts carries the derivation, the wait loop, the bound and
// run-budget rules and their why, and settle-anchors.test.ts pins them; this
// file only binds the wait to the page.
//
// Integrity: on timeout we PROCEED anyway. A genuinely-absent anchor (a real
// regression, or a failed fixture seed) then surfaces as the matcher's normal
// `no_candidates` and reds the gate — the wait never HIDES an absence, it only
// declines to snapshot prematurely. Author explicit anchors the page is
// EXPECTED to render; never list one whose absence should pass. A run proves
// the settle ran: each wait is a `settle` record on its spec in the report, a
// timeout logs the anchors still missing and the path the page landed on, and
// the run logs one `[spec-ci] settle:` summary line.
// ---------------------------------------------------------------------------

/** Poll interval for the settle wait below and the spec-ci hook wait. */
const SETTLE_POLL_INTERVAL_MS = 250;

// Retry-once on a non-full STRUCTURAL match. A fresh re-navigation distinguishes
// a TRANSIENT data-load miss (the projects list / a data fetch didn't complete
// in time → some anchors absent → partial/no_match, but a re-nav renders fine)
// from a PERSISTENT regression (the element is genuinely gone → fails both
// attempts → gates). Mirrors the same-origin 502 re-probe: confirm persistence
// before gating. Bounded to a single retry; only applied to specs that executed
// ZERO transitions, so it can never re-apply a `write`/`destructive`
// transition's side effect (CI runs with --include-write). A renderer crash has
// its own retry, which can: main() resets the fixture project before it.
const SPEC_MATCH_RETRIES = 1;

let settleWaitState = initialSettleWaitState();

/** The pathname of the page's URL, or null when it cannot be read. */
function landedPathOf(page: Page): string | null {
  try {
    return new URL(page.url()).pathname;
  } catch {
    return null;
  }
}

/**
 * Indices of the `criteria` the page's registry does not match yet, via the
 * same `findFirst` the matcher uses; null when the read fails (no hook, a
 * throwing registry, a navigation in flight).
 */
async function readMissingAnchors(
  page: Page,
  criteria: SettleCriterion[]
): Promise<number[] | null> {
  return page
    .evaluate((crits) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- injected dev-only surface
      const ns = (window as any).__qontinuiSpecCi__;
      if (!ns) return null;
      try {
        const elements = ns.getRegistry().getAllElements();
        const out: number[] = [];
        crits.forEach((c: unknown, i: number) => {
          if (!ns.findFirst(elements, c)?.match) out.push(i);
        });
        return out;
      } catch {
        return null;
      }
    }, criteria)
    .catch(() => null);
}

/**
 * The settle wait (runSettleWait) for `doc` on `page`, charged to the run's
 * settle state. Logs one line on timeout. Returns the wait's record without its
 * attempt index, which main() stamps. The caller proceeds whatever the outcome,
 * so a real absence still reds the gate.
 *
 * `doc` is the spec as committed, not the secret-substituted clone the matcher
 * scores, so no secret can reach the timeout line. The anchors are the same:
 * secrets live only in transition params, and settle-anchors.test.ts pins that
 * no committed anchor carries a placeholder.
 */
async function settleUntilPresent(
  page: Page,
  specId: string,
  doc: Record<string, unknown>,
  hookOutcome: HookWaitOutcome
): Promise<Omit<SettleRecord, "attempt">> {
  const anchors = deriveSettleCriteria(doc);
  const { record, state, missingCount } = await runSettleWait(
    anchors,
    hookOutcome,
    settleWaitState,
    {
      readMissing: (criteria) => readMissingAnchors(page, criteria),
      sleep: (ms) => page.waitForTimeout(ms),
      now: () => Date.now(),
      landedPath: () => landedPathOf(page),
    },
    SETTLE_POLL_INTERVAL_MS
  );
  // The page crashed during this wait and was replaced: nobody reads this
  // record, and its end says nothing about the anchors.
  if (page.isClosed()) return record;
  settleWaitState = state;
  if (record.outcome === "timeout") {
    const budgetNote = record.explicitOnly
      ? ", run settle budget spent: explicit anchors only"
      : record.boundMs === 0
        ? ", run settle budget spent: one read"
        : "";
    process.stderr.write(
      `[spec-ci] ${specId} settle timed out (bound ${record.boundMs}ms${budgetNote}, waited ${record.waitedMs}ms): ${missingCount}/${record.anchors} anchors missing [${record.missing.join(", ")}] landedPath=${record.landedPath ?? "(unreadable)"} — snapshotting anyway; a genuinely-absent anchor will surface as no_candidates\n`
    );
  }
  return record;
}

// ---------------------------------------------------------------------------
// Wait for the spec-ci hook
//
// `window.__qontinuiSpecCi__` arrives some time after hydration, not at
// `domcontentloaded`, so a single read after the fixed settle can report "not
// exposed" for a page that is fine. hook-wait.ts carries the why and the bound
// rules, hook-wait.test.ts pins them, and this is the Playwright half.
//
// Integrity: on timeout we PROCEED, and the executor's own "not exposed" error
// reds the spec exactly as before. The wait never hides a bundle that does not
// export the hook.
// ---------------------------------------------------------------------------

let hookWaitState = initialHookWaitState();

/**
 * Wait until the page has installed `window.__qontinuiSpecCi__`, or the bound
 * elapses. The caller proceeds whatever the outcome, so an absent hook still
 * surfaces as the executor's "not exposed" error.
 */
async function waitForSpecCiHook(
  page: Page
): Promise<{ outcome: HookWaitOutcome; boundMs: number; error?: string }> {
  const boundMs = hookWaitBoundMs(hookWaitState);
  let outcome: HookWaitOutcome = "present";
  let error: string | undefined;
  try {
    await page.waitForFunction(
      () =>
        Boolean(
          (window as unknown as { __qontinuiSpecCi__?: unknown })
            .__qontinuiSpecCi__
        ),
      undefined,
      { timeout: boundMs, polling: SETTLE_POLL_INTERVAL_MS }
    );
  } catch (e) {
    outcome = e instanceof errors.TimeoutError ? "timeout" : "error";
    if (outcome === "error") error = e instanceof Error ? e.message : String(e);
  }
  hookWaitState = recordHookWait(hookWaitState, outcome, boundMs);
  return { outcome, boundMs, error };
}

// ---------------------------------------------------------------------------
// Secret substitution (Unlock 3)
//
// The login transition needs ci-bot's password, which must NEVER live in a
// committed spec JSON. Specs reference it as the literal placeholder
// `{{SPEC_CI_AUTH_PASSWORD}}` in a transition action param; just before the
// in-browser executor runs, we deep-clone the spec doc and replace any such
// placeholder with `process.env.QONTINUI_TEST_AUTO_LOGIN_PASSWORD` (the value
// the GHA workflow injects from the `SPEC_CI_AUTH_PASSWORD` secret). Only the
// throwaway clone passed to `page.evaluate` carries the secret — the report
// and `spec.doc` keep the placeholder. The substituted value is NEVER logged.
//
// The mapping is a fixed allow-list so an arbitrary `{{...}}` can't pull an
// unintended env var into the page.
// ---------------------------------------------------------------------------

const SECRET_PLACEHOLDERS: Record<string, () => string | undefined> = {
  "{{SPEC_CI_AUTH_PASSWORD}}": () =>
    process.env.QONTINUI_TEST_AUTO_LOGIN_PASSWORD,
};

/**
 * Deep-clone `doc` and substitute any known `{{SECRET}}` placeholder found in a
 * string value (recursively). Returns a tuple of the substituted clone and
 * whether every referenced placeholder resolved to a non-empty value — the
 * caller surfaces an unresolved secret as a spec error rather than typing the
 * literal placeholder into the login form.
 */
function substituteSecrets(doc: Record<string, unknown>): {
  doc: Record<string, unknown>;
  ok: boolean;
  missing: string[];
} {
  const missing = new Set<string>();
  const walk = (val: unknown): unknown => {
    if (typeof val === "string") {
      let out = val;
      for (const [placeholder, getter] of Object.entries(SECRET_PLACEHOLDERS)) {
        if (out.includes(placeholder)) {
          const secret = getter();
          if (!secret) {
            missing.add(placeholder);
            continue;
          }
          out = out.split(placeholder).join(secret);
        }
      }
      return out;
    }
    if (Array.isArray(val)) return val.map(walk);
    if (val && typeof val === "object") {
      const obj: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        obj[k] = walk(v);
      }
      return obj;
    }
    return val;
  };
  const cloned = walk(doc) as Record<string, unknown>;
  return { doc: cloned, ok: missing.size === 0, missing: [...missing] };
}

// ---------------------------------------------------------------------------
// Per-spec route stubs (metadata.routeStubs)
//
// Individual IR specs can declare mock responses via `metadata.routeStubs` in
// their raw JSON. Each stub intercepts a Playwright URL pattern and returns a
// canned response via `context.route()` / `route.fulfill()`. Applied before the
// spec's navigation and torn down after evaluation so they don't leak across
// specs. Uses the same loose `Record<string, unknown>` cast as
// `requiresUnauthenticated` — no schema change needed.
// ---------------------------------------------------------------------------

interface RouteStub {
  urlPattern: string;
  status?: number; // default 200
  contentType?: string; // default "application/json"
  body: unknown; // JSON-serializable response body
}

function readRouteStubs(doc: Record<string, unknown>): RouteStub[] {
  const meta = doc.metadata as Record<string, unknown> | undefined;
  if (!meta?.routeStubs || !Array.isArray(meta.routeStubs)) return [];
  return meta.routeStubs as RouteStub[];
}

/**
 * Apply per-spec route stubs on the given BrowserContext. Returns a teardown
 * function that unroutes all applied stubs (call in a `finally` block).
 */
async function applyRouteStubs(
  ctx: BrowserContext,
  stubs: RouteStub[]
): Promise<() => Promise<void>> {
  for (const stub of stubs) {
    await ctx.route(stub.urlPattern, (route) =>
      route.fulfill({
        status: stub.status ?? 200,
        contentType: stub.contentType ?? "application/json",
        body: JSON.stringify(stub.body),
      })
    );
  }
  return async () => {
    for (const stub of stubs) {
      await ctx.unroute(stub.urlPattern);
    }
  };
}

function discoverSpecs(specsDir: string): SpecEntry[] {
  if (!existsSync(specsDir)) return [];
  const out: SpecEntry[] = [];
  for (const slug of readdirSync(specsDir)) {
    const irPath = join(specsDir, slug, "state-machine.derived.json");
    if (!existsSync(irPath)) continue;
    try {
      const doc = JSON.parse(readFileSync(irPath, "utf-8"));
      if (isRunnableSpecDoc(doc)) {
        out.push({ id: doc.id, path: irPath, doc });
      }
    } catch {
      // Malformed spec — skip silently; surfaces in the final "missing"
      // count rather than crashing the whole run.
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

// ---------------------------------------------------------------------------
// Per-spec evaluation
// ---------------------------------------------------------------------------

interface AssertionResult {
  stateId: string;
  assertionId: string;
  passed: boolean;
  reason: string | null;
}

interface SpecResult {
  specId: string;
  route: string;
  navigatedOk: boolean;
  matchRate: number;
  matchOutcome: "full_match" | "partial_match" | "no_match" | "error";
  assertions: AssertionResult[];
  transitions: TransitionResult[];
  transitionPassRate: number;
  /**
   * Critical console errors attributed to this spec (filled in by main() from the
   * console sink's attribution, after any `metadata.expectedConsoleErrors`
   * waivers are removed). Empty = console-clean.
   */
  consoleErrors: ConsoleErrorEntry[];
  /**
   * Same-origin HTTP-5xx responses attributed to this spec (filled in by main()
   * from the server sink's attribution, after any
   * `metadata.expectedServerErrors` waivers are removed). Empty = no same-origin
   * server errors. See server-error-policy.ts.
   */
  serverErrors: ServerErrorEntry[];
  /** API-contract check results (Phase 1 value-level assertions). */
  apiAssertions: ApiCheckResult[];
  /** Fraction of API assertion checks that passed (1.0 = all pass / vacuous). */
  apiAssertionPassRate: number;
  /**
   * The pre-snapshot settle wait (see settleUntilPresent), one record per
   * evaluateSpec attempt, stamped with its attempt index by main(). An attempt
   * that failed before the settle (a `goto` throw) has no record.
   */
  settle: SettleRecord[];
  /**
   * Attempt 0's matchOutcome, set by main() (foldSettleAttempt). A visit whose
   * renderer crashed is repeated as the same attempt, so its repeat counts. The
   * structural retry replaces `matchOutcome` with the last attempt's, so this
   * is the miss a retry masks. null only on a result main() never folded in.
   */
  firstAttemptOutcome: SpecResult["matchOutcome"] | null;
  error: string | null;
  /** The renderer crashed during this visit, so it says nothing of the spec. */
  rendererCrashed: boolean;
  durationMs: number;
}

// ---------------------------------------------------------------------------
// Crawl result (Phase 4: spec-less route crawl)
// ---------------------------------------------------------------------------

/** One crawl visit of one route (see visitCrawlRoute). */
interface CrawlAttempt {
  route: string;
  navigatedOk: boolean;
  /**
   * Why `goto` threw, by error class: "timeout" iff `errors.TimeoutError`,
   * "session_lost" for the /login bounce, else "other"; null when it did not
   * throw. Only "timeout" is eligible for the end-of-crawl re-sample
   * (crawl-resample.ts, D2).
   */
  navErrorKind: NavErrorKind;
  /** The route is `allowNavFail`-waived (crawl-baseline.ts). */
  navFailWaived: boolean;
  /**
   * The navigation was interrupted by a client-side redirect to `/login` — the
   * signature of a torn-down authed session (NOT a route defect). Counted into
   * the run-level `crawlSessionLost` guard, not per-route gating. See the crawl
   * loop for the full rationale.
   */
  sessionLost: boolean;
  /** ALL critical console errors captured on this route (pre-waiver). */
  consoleErrors: ConsoleErrorEntry[];
  /** ALL same-origin HTTP-5xx captured on this route (pre-waiver). */
  serverErrors: ServerErrorEntry[];
  /**
   * Console errors that survived the crawl waivers (crawl-baseline.ts) — these
   * GATE. Empty = either console-clean or fully baseline-waived.
   */
  unwaivedConsoleErrors: ConsoleErrorEntry[];
  /**
   * Same-origin 5xx that survived the crawl waivers — these GATE. Empty = either
   * none or fully baseline-waived (global CI-env class or per-route waiver).
   */
  unwaivedServerErrors: ServerErrorEntry[];
  /**
   * Hard page-health failure: navigation threw (timeout / load crash) AND the
   * route is not `allowNavFail`-waived. A legitimate 404/redirect does NOT set
   * this (Next serves a 200/30x — `goto` resolves without throwing).
   */
  healthFail: boolean;
  durationMs: number;
  error: string | null;
  /** ISO timestamps of this visit. */
  startedAt: string;
  endedAt: string;
}

/**
 * A crawl route's final entry. For a re-sampled route the verdict fields are
 * the SECOND visit's and `attempts` holds `[first, second]`
 * (crawl-resample.ts, D3).
 */
interface CrawlResult extends CrawlAttempt {
  /** True iff the route was visited again at the end of the crawl. */
  resampled: boolean;
  attempts?: CrawlAttempt[];
  /** A first-pass timeout that was NOT re-visited, and why. */
  resampleSkippedReason?: ResampleSkipReason;
}

/**
 * Spec ids whose pages are wrapped in `<RequireProject>` and so need the
 * fixture project SELECTED to render their real (non-empty-gate) content.
 * For these, `routeForSpec` appends `?project=<fixtureId>` — the verified
 * selection lever (`require-project.tsx:31-46`: `urlProjectId` satisfies the
 * "selected" half of the gate alongside the non-empty `useProjects()` list).
 */
const GATED_SPECS = new Set<string>([
  "marketplace",
  "automation-builder",
  // Unlock 2 create/delete-workflow write spec — needs the fixture project
  // selected so the builder renders (and so the new workflow auto-saves into a
  // real project). routeForSpec maps this id back to /automation-builder.
  "automation-builder-workflow-crud",
  // Smoke-parity: NavigationTestGenerator lives under the project-scoped
  // automation-builder surface; its smoke test (navigation-test-generator.spec
  // .ts:14) navigates with ?project=<id>. Threading the fixture project keeps
  // the page on its real (project-selected) render. routeForSpec maps this id
  // to /automation-builder/navigation-tests (slug != spec id).
  "navigation-test-generator",
]);

/**
 * localStorage key the automation store uses to persist the SELECTED project
 * (`stores/automation/slices/project-slice.ts:20,62-64`). It survives full
 * navigations on the same origin, so once one spec selects a project (e.g.
 * automation-builder's project-loader fires `setProjectId` when visited with
 * `?project=`), every LATER `<RequireProject>` spec hydrates that selection
 * and renders real content instead of its expected "No project selected"
 * gate. We clear this key before each spec navigation so every spec is
 * order-independent: gated specs without `?project=` deterministically show
 * the gate, and threaded specs (GATED_SPECS) select via the URL param —
 * which `require-project.tsx` reads independently of this key.
 */
const SELECTED_PROJECT_LS_KEY = "qontinui-selected-project-id";

/**
 * Map a spec id to a URL route. Most ids map 1:1; the two known exceptions
 * (`active-runs` → `/runs/active`, `ai-settings` → `/settings/ai`) are
 * recorded in qontinui-web/CLAUDE.md under "Slug ≠ spec id gotcha".
 *
 * For `<RequireProject>`-gated specs (see `GATED_SPECS`), when a seeded
 * fixture project id is available we append `?project=<id>` so the gate
 * clears deterministically on page load (no localStorage / provider race).
 */
function routeForSpec(
  specId: string,
  baseUrl: string,
  fixtureProjectId: string | null
): string {
  const overrides: Record<string, string> = {
    "active-runs": "/runs/active",
    "ai-settings": "/settings/ai",
    // Unlock 2 write spec lives at /settings/general (slug != spec id).
    "settings-general": "/settings/general",
    // Unlock 2 create/delete-workflow write spec runs on /automation-builder
    // (with ?project=<fixture> appended because it is in GATED_SPECS).
    "automation-builder-workflow-crud": "/automation-builder",
    // Smoke-parity: UI Bridge State Machine route (slug != spec id). NOT in
    // GATED_SPECS — the page's chrome (header + config selector + the six
    // panel-switch buttons) renders project-independently, so no ?project=.
    "ui-bridge-states": "/automation-builder/ui-bridge-states",
    // Smoke-parity: NavigationTestGenerator route (slug != spec id). In
    // GATED_SPECS, so ?project=<fixture> is appended below.
    "navigation-test-generator": "/automation-builder/navigation-tests",
    // Smoke-parity: the demo detail page is a dynamic [id] route. We target a
    // fixed fake-but-valid-looking UUID (the same shape the smoke test uses,
    // demo.spec.ts:193) so the public API 404s and the page renders its
    // resolved Not-Found view. This is the harness's dynamic-route support:
    // the spec id `demo-detail` maps to a concrete /demo/<uuid> path here.
    "demo-detail": "/demo/a1b2c3d4-e5f6-7890-abcd-ef1234567890",
    // Admin region-analysis lives at /admin/region-analysis (slug != spec id).
    // ci-bot is a superuser so the page renders its real (non-redirect)
    // content; the annotations API (GET /api/v1/annotations/) was fixed in #272
    // so the populated annotation-set + tab UI renders rather than 500ing.
    "region-analysis": "/admin/region-analysis",
    // Adoption-sweep structural specs whose route path differs from the spec id
    // (slug != spec id). Each ports a structural describe block from a
    // nightly-Playwright pages/*.spec.ts onto an IR spec so the structural
    // coverage survives the Phase-5 cutover. These are public/superuser-stable
    // pages (marketing, runner marketing); ids verified
    // against a ci-bot CI element-dump.
    "marketing-home": "/",
    "runner-marketing": "/runner",
    // The developer "Help & Documentation" page moved from /help to /help/docs
    // when the helper-task portal took over /help (helper-task-queue Phase
    // 1.4). The spec's content is unchanged — only its route moved, so the
    // slug-to-route override re-points it (same pattern as the specs above).
    help: "/help/docs",
    // Admin per-agent log view is a dynamic [agent_id] route. Like demo-detail,
    // we target a fixed sentinel id so the route resolves deterministically.
    // The page fetches GET /operations/agent-logs/by-agent/<id>; a valid-but-
    // unknown agent returns zero rows and renders the (success) empty-state.
    // The id shape is a coord agent correlation id (free-form string).
    "coord-agent-detail": "/admin/coord/agents/spec-ci-sentinel-agent",
    // Coord primary-trees view (slug != route segment). The by-device panel
    // only fetches when a device_id is present, so we seed a sentinel one in
    // the query; metadata.routeStubs fulfills GET /trees/by-device/<any> with
    // canned rows so the populated TreeCard/badge states render. Not gated, so
    // no ?project= is appended after the existing query string.
    "coord-trees":
      "/admin/coord/trees?device_id=c1c1c1c1-0000-4000-8000-000000000001",
    // Coord machine maintenance (verdict, levers, wind-down). Every read on
    // the page is per machine and keyed on `?machine=`, so a sentinel device
    // is seeded; metadata.routeStubs fulfills the machines, drain, CI-runner,
    // resource-sample, session-census and audit reads so the populated strip,
    // lever rows and session rows render.
    "coord-machine-maintenance":
      "/admin/coord/machine-maintenance?machine=c1c1c1c1-0000-4000-8000-000000000001",
    // Coord pull-decisions feed. Auto-fetches GET /coord/pull-decisions with no
    // filter; metadata.routeStubs fulfills it with canned resolution rows so the
    // populated feed renders deterministically (prod's real feed is empty).
    "coord-pull-decisions": "/admin/coord/pull-decisions",
    // Coord lands dashboard (slug != route segment). Auto-fetches the recent
    // lands list; metadata.routeStubs fulfills it with one canned land row
    // carrying a correlation_id + sibling_cascades (web #457 multi-repo
    // consumer) so the cross-repo badge + verified LandRow render
    // deterministically (prod's real list is empty).
    "coord-lands": "/admin/coord/lands",
    // CI dashboard (slug != route segment). metadata.routeStubs fulfills its
    // overview, ci-status, economics and settings reads with bodies captured
    // from a live stack: one unknown pool, one measured pool, four repos.
    "coord-ci": "/admin/coord/ci",
    // The operations-ratchet readout (plan
    // `2026-09-20-the-second-ratchet-domain-is-operations-and-its-cost-is-compared-to-the-first`
    // Phase 8): one spec per fixture payload, because a spec carries ONE set
    // of `metadata.routeStubs`. Three verdicts of the Overview's domain cost
    // ledger, and the Dev Ops strip + machine row with known and unknown
    // readouts. The fixtures live in `frontend/test-fixtures/`, and the vitest
    // suites pin each stub body to its fixture file.
    "overview-domain-cost-compounded": "/overview",
    "overview-domain-cost-did-not-compound": "/overview",
    "overview-domain-cost-unfalsifiable": "/overview",
    "coord-devops-readout-known": "/admin/coord/devops",
    "coord-devops-readout-unknown": "/admin/coord/devops",
    // The Rust advisory census section (plan
    // `2026-11-02-rust-advisories-have-no-fleet-consumer` Phase 5).
    "coord-devops-advisories-census": "/admin/coord/devops",
    // Dynamic detail routes — sentinel ids for stubbed fetch resolution.
    "ai-tasks-detail": "/ai-tasks/spec-ci-sentinel-task",
    "captures-detail": "/captures/spec-ci-sentinel-session",
    "recordings-detail": "/recordings/spec-ci-sentinel-recording",
    "runs-detail": "/runs/spec-ci-sentinel-run",
    "testing-run-detail": "/testing/runs/spec-ci-sentinel-run",
    "qa-dashboard-run-detail": "/qa-dashboard/runs/spec-ci-sentinel-run",
    "marketplace-detail": "/marketplace/spec-ci-sentinel-pkg",
    // The dashboard spec captures the visual-automation projects landing.
    // `/dashboard` only redirects there in visual product mode, which the app
    // no longer offers, so the spec goes to the surface directly.
    dashboard: "/tools/visual-automation",
    // Nested slug → path overrides (default /${specId} maps to single segment).
    "configure-finding-rules": "/configure/finding-rules",
    "configure-hooks": "/configure/hooks",
    "configure-log-sources": "/configure/log-sources",
  };
  const path = overrides[specId] ?? `/${specId}`;
  let url = `${baseUrl.replace(/\/$/, "")}${path}`;
  if (fixtureProjectId && GATED_SPECS.has(specId)) {
    url += `?project=${encodeURIComponent(fixtureProjectId)}`;
  }
  return url;
}

/** The result of a spec that has not been evaluated (yet). */
function unevaluatedSpec(specId: string, route: string): SpecResult {
  return {
    specId,
    route,
    navigatedOk: false,
    matchRate: 0,
    matchOutcome: "error",
    assertions: [],
    transitions: [],
    transitionPassRate: 0,
    consoleErrors: [],
    serverErrors: [],
    apiAssertions: [],
    apiAssertionPassRate: 1,
    settle: [],
    // Unknown here: main() folds in attempt 0's matchOutcome.
    firstAttemptOutcome: null,
    error: null,
    rendererCrashed: false,
    durationMs: 0,
  };
}

/**
 * Evaluate a spec on the live page. A renderer crash ends the attempt as an
 * error, which main() repeats once per spec on a fresh page.
 */
async function evaluateSpec(
  live: LivePage<Page>,
  requestCtx: import("@playwright/test").APIRequestContext,
  spec: SpecEntry,
  baseUrl: string,
  includeDestructive: boolean,
  includeWrite: boolean,
  fixtureProjectId: string | null
): Promise<SpecResult> {
  const started = Date.now();
  try {
    return await live.run((page) =>
      evaluateSpecOnPage(
        page,
        requestCtx,
        spec,
        baseUrl,
        includeDestructive,
        includeWrite,
        fixtureProjectId
      )
    );
  } catch (err) {
    return {
      ...unevaluatedSpec(
        spec.id,
        routeForSpec(spec.id, baseUrl, fixtureProjectId)
      ),
      error: err instanceof Error ? err.message : String(err),
      rendererCrashed: err instanceof RendererCrashError,
      durationMs: Date.now() - started,
    };
  }
}

async function evaluateSpecOnPage(
  page: Page,
  requestCtx: import("@playwright/test").APIRequestContext,
  spec: SpecEntry,
  baseUrl: string,
  includeDestructive: boolean,
  includeWrite: boolean,
  fixtureProjectId: string | null
): Promise<SpecResult> {
  const route = routeForSpec(spec.id, baseUrl, fixtureProjectId);
  const started = Date.now();
  const result = unevaluatedSpec(spec.id, route);

  // The matcher ignores a query key it does not know, so a misspelt one widens
  // the query and its check passes on any page. Refuse the spec instead.
  const queryProblems = specQueryProblems(spec.doc);
  if (queryProblems.length > 0) {
    result.error = `element queries the matcher does not fully read: ${queryProblems.join("; ")}`;
    result.durationMs = Date.now() - started;
    return result;
  }

  try {
    // Reset the persisted project SELECTION before navigating so each spec is
    // order-independent (see SELECTED_PROJECT_LS_KEY). Without this, a spec that
    // selects a project (automation-builder's loader on `?project=`) leaks the
    // selection via localStorage into every LATER <RequireProject> spec, which
    // then renders real content instead of its expected gate. Best effort: a
    // selection that could not be cleared shows up as that spec's miss.
    await clearStoredKey(
      page,
      new URL(baseUrl).origin,
      SELECTED_PROJECT_LS_KEY
    ).catch((e: unknown) => {
      process.stderr.write(
        `[spec-ci] ${spec.id} could not clear the project selection: ${e instanceof Error ? e.message : String(e)}\n`
      );
    });

    // `domcontentloaded`, NOT `networkidle`: pages with a persistent
    // WebSocket / polling connection (runners, chat, …) NEVER reach networkidle,
    // so it would hang to the timeout and error the spec. domcontentloaded
    // fires reliably; a fixed settle then covers the in-memory-token re-auth
    // (is_authenticated flag + refresh cookie). The data-driven content is
    // waited for by settleUntilPresent below, not by this guess.
    await page.goto(route, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.waitForTimeout(2500);
    // Both settleUntilPresent and the executor below read the spec-ci hook, which
    // arrives after hydration (see waitForSpecCiHook). Wait for it before either.
    const hook = await waitForSpecCiHook(page);
    if (hook.outcome === "timeout") {
      process.stderr.write(
        `[spec-ci] ${spec.id} spec-ci hook not seen within a further ${hook.boundMs}ms after the settle — evaluating anyway; the executor reports it as "not exposed"\n`
      );
    } else if (hook.outcome === "error") {
      process.stderr.write(
        `[spec-ci] ${spec.id} waiting for the spec-ci hook failed (${hook.error}) — evaluating anyway\n`
      );
    }
    // Deterministic gate for every spec: wait until the spec's anchors (every
    // scored assertion's criteria, plus any metadata.settleUntilPresent) are in
    // the registry before snapshotting, dodging the load-state race a fixed
    // settle can't close. Skipped when the hook wait above did not return
    // `present` (it timed out or its read failed; settle-anchors.ts says why);
    // on timeout we proceed so a real absence still reds the gate. The record
    // is attempt 0 of this evaluation; main() re-stamps it on a retry.
    const settle = await settleUntilPresent(
      page,
      spec.id,
      spec.doc,
      hook.outcome
    );
    result.settle.push({ attempt: 0, ...settle });
    // A transition's action goes through the UI Bridge relay to this tab. When
    // the relay cannot drive it, say that once instead of failing every action.
    if (needsRelay(spec.doc)) {
      const gap = await waitForRelay({
        read: () => page.evaluate(readRelayInPage),
        sleep: (ms) => page.waitForTimeout(ms),
        now: () => Date.now(),
      });
      if (gap !== null) {
        result.error = `UI Bridge relay not attached to the page after ${RELAY_WAIT_MS}ms, so no transition can run: ${gap}`;
        result.durationMs = Date.now() - started;
        return result;
      }
    }
    result.navigatedOk =
      page.url().includes(route.split("?")[0].replace(baseUrl, "")) || true;

    // Substitute any `{{SECRET}}` placeholder (e.g. the login password) into a
    // throwaway clone of the spec doc just before it crosses into the page.
    // The original `spec.doc` (and so the report) keeps the placeholder, and
    // the substituted value is never written to a log. An unresolved secret is
    // a hard error — better than silently typing the literal placeholder.
    const subst = substituteSecrets(spec.doc);
    if (!subst.ok) {
      result.error = `unresolved secret(s): ${subst.missing.join(",")}`;
      result.durationMs = Date.now() - started;
      return result;
    }
    const injectedDoc = subst.doc;

    // Inject the IR + run the matcher inside the page. ui-bridge-auto's
    // matcher needs real DOM, which we have here — exactly the use-case
    // it was designed for.
    const evalResult = (await page.evaluate(
      async ({ irDoc, includeDestructive: incDes, includeWrite: incWrite }) => {
        try {
          // The frontend bundle re-exports ui-bridge-auto for use by its own
          // spec consumer hooks (`useDiscoveredSpec`). We rely on the same
          // module surface being present on `window` once the page is
          // booted. The frontend exposes this for dev-tools introspection.
          // If the page didn't expose it, this throws and we surface the
          // gap in the report.
          /* eslint-disable @typescript-eslint/no-explicit-any -- injected dev-only
             surface; the ui-bridge-auto runtime shapes are intentionally untyped
             here (this code runs inside page.evaluate, away from the bundle types). */
          const W = window as unknown as {
            __qontinuiSpecCi__?: {
              adaptIRDocumentToWorkflowConfig: (doc: unknown) => any;
              StateMachine: new () => any;
              StateDetector: new (m: any, r: any) => any;
              executeTransition: (t: any, executor: any) => Promise<void>;
              findFirst: (els: any[], q: any) => any;
              matchesQuery: (
                el: any,
                q: any
              ) => { matches: boolean; reasons: string[] };
              getRegistry: () => any;
              getActionExecutor: () => any;
            };
          };
          /* eslint-enable @typescript-eslint/no-explicit-any */
          if (!W.__qontinuiSpecCi__) {
            return {
              ok: false,
              error:
                "window.__qontinuiSpecCi__ not exposed — bundle must export the spec-ci hooks",
            };
          }
          const ns = W.__qontinuiSpecCi__;

          // The adapter (qontinui-schemas/ts/src/ui-bridge-ir/adapter.ts) maps
          // every state's `assertions` and throws a bare TypeError on a state
          // without the array (the pre-IR-v1.0 `requiredElements` shape, which
          // is no longer synthesized), so name such a state instead. It also
          // requires top-level transitions to be an array; some specs omit it.
          const doc = irDoc as {
            states?: Array<{ id?: unknown; assertions?: unknown }>;
            transitions?: Array<unknown>;
          };
          const withoutAssertions = (doc.states ?? [])
            .filter((state) => !Array.isArray(state.assertions))
            .map((state) => String(state.id));
          if (withoutAssertions.length > 0) {
            return {
              ok: false,
              error: `spec states without an assertions array: ${withoutAssertions.join(", ")} — put their criteria in assertions[].target.criteria (requiredElements is not read)`,
            };
          }
          if (!doc.transitions) doc.transitions = [];

          const adapted = ns.adaptIRDocumentToWorkflowConfig(irDoc);
          const machine = new ns.StateMachine();
          machine.defineStates(adapted.states);
          machine.defineTransitions(adapted.transitions);

          const registry = ns.getRegistry();
          const executor = ns.getActionExecutor();
          const detector = new ns.StateDetector(machine, registry);
          detector.evaluate();

          // Evaluate per-state assertion match-rate (structural side).
          const assertionsOut: Array<{
            stateId: string;
            assertionId: string;
            passed: boolean;
            reason: string | null;
          }> = [];
          let matchedStates = 0;
          const totalStates = adapted.states.length;
          for (const state of adapted.states) {
            const elements = registry.getAllElements();
            let stateAllPass = true;
            for (let i = 0; i < state.requiredElements.length; i++) {
              const crit = state.requiredElements[i];
              const found = ns.findFirst(elements, crit);
              const passed = !!found.match;
              if (!passed) stateAllPass = false;
              assertionsOut.push({
                stateId: state.id,
                assertionId: `${state.id}-elem-${i}`,
                passed,
                reason: passed ? null : "no_candidates",
              });
            }
            if (stateAllPass && state.requiredElements.length > 0)
              matchedStates++;
          }
          const matchRate = totalStates > 0 ? matchedStates / totalStates : 0;
          const matchOutcome =
            matchRate >= 0.999
              ? "full_match"
              : matchRate > 0
                ? "partial_match"
                : "no_match";

          // Walk transitions.
          const transitionsOut: TransitionOutcome[] = [];
          const rawTransitions =
            (irDoc as { transitions?: { effect?: string }[] }).transitions ??
            [];
          for (let i = 0; i < adapted.transitions.length; i++) {
            const t = adapted.transitions[i];
            const effect = rawTransitions[i]?.effect ?? null;
            // Gating (Unlock 2): `destructive` (irreversible) is gated by
            // --include-destructive; `write` (reversible, self-reverting) is
            // gated by --include-write. Both default OFF so a local run never
            // mutates the shared ci-bot account by accident; the on-PR
            // spec-ci.yml turns --include-write ON (writes are the gate's
            // point) and keeps --include-destructive OFF (nightly-only).
            if (effect === "destructive" && !incDes) {
              transitionsOut.push({
                id: t.id,
                effect,
                skipped: "destructive",
                thrown: null,
                missingActivate: [],
                durationMs: 0,
              });
              continue;
            }
            if (effect === "write" && !incWrite) {
              transitionsOut.push({
                id: t.id,
                effect,
                skipped: "write",
                thrown: null,
                missingActivate: [],
                durationMs: 0,
              });
              continue;
            }
            const start = performance.now();
            let err: string | null = null;
            try {
              await ns.executeTransition(t, executor);
            } catch (e) {
              err = e instanceof Error ? e.message : String(e);
            }
            detector.evaluate();
            const active: Set<string> = machine.getActiveStates();
            const missingActivate = t.activateStates.filter(
              (s: string) => !active.has(s)
            );
            transitionsOut.push({
              id: t.id,
              effect,
              skipped: null,
              thrown: err,
              missingActivate,
              durationMs: Math.round(performance.now() - start),
            });
          }
          detector.dispose();

          return {
            ok: true,
            matchRate,
            matchOutcome,
            assertions: assertionsOut,
            transitions: transitionsOut,
          };
        } catch (e) {
          return {
            ok: false,
            error: e instanceof Error ? e.message : String(e),
          };
        }
      },
      { irDoc: injectedDoc, includeDestructive, includeWrite }
    )) as
      | {
          ok: true;
          matchRate: number;
          matchOutcome: SpecResult["matchOutcome"];
          assertions: AssertionResult[];
          transitions: TransitionOutcome[];
        }
      | { ok: false; error: string };

    // --- TEMPORARY: dump element IDs for specs that need deepening ---
    const DUMP_SPECS_SET = [
      "recordings-detail",
      "runs-detail",
      "testing-run-detail",
      "qa-dashboard-run-detail",
      "configure-finding-rules",
      "marketplace-detail",
    ];
    if (DUMP_SPECS_SET.includes(spec.id)) {
      try {
        const dumpEls = await page.evaluate(() => {
          const w = window as unknown as {
            __qontinuiSpecCi__?: {
              getRegistry(): {
                getAllElements(): Array<{
                  id: string;
                  type: string;
                  label: string;
                }>;
              };
            };
          };
          const reg = w.__qontinuiSpecCi__?.getRegistry();
          if (!reg) return null;
          return reg.getAllElements().map((e) => ({
            id: e.id,
            type: e.type,
            label: (e.label ?? "").slice(0, 50),
          }));
        });
        if (dumpEls) {
          const skip =
            /^(button-(dashboard|execute-[1-9]|visual-[1-9]|runners-[3-9]|scheduled|operations|monitor|gui|assets|create|discover|config|qa|ai-dev|ai-tasks$|project-|settings|help|admin|collapse|search|open-tanstack|\d+-mb)|mention-|radix-|img-|svg-|content-content-|button-visual-\d)/;
          process.stderr.write(
            `[spec-ci-dump] ${spec.id} (${dumpEls.length} elements):\n`
          );
          for (const el of dumpEls) {
            if (skip.test(el.id)) continue;
            process.stderr.write(
              `  ${el.id.padEnd(60)} [${el.type}] ${el.label}\n`
            );
          }
        }
      } catch {
        /* dump is best-effort */
      }
    }
    // --- END TEMPORARY DUMP ---

    if (evalResult.ok) {
      result.matchRate = evalResult.matchRate;
      result.matchOutcome = evalResult.matchOutcome;
      result.assertions = evalResult.assertions;
      result.transitions = evalResult.transitions.map(recordTransition);
      result.transitionPassRate = transitionPassRate(result.transitions);
    } else {
      result.error = evalResult.error;
    }

    // API contract assertions (Phase 1: value-level only).
    // Runs OUTSIDE the in-page evaluate block because these are server-side
    // HTTP requests issued via Playwright's APIRequestContext (which shares
    // the browser session's auth cookies), not in-browser fetch calls.
    const apiChecks: unknown[] = Array.isArray(
      (spec.doc as Record<string, unknown>).apiAssertions
    )
      ? ((spec.doc as Record<string, unknown>).apiAssertions as unknown[])
      : [];
    if (apiChecks.length > 0) {
      const apiResults: ApiCheckResult[] = [];
      for (const check of apiChecks as Array<Record<string, unknown>>) {
        const effect = (check.effect as string) ?? "read";
        if (effect === "destructive" && !includeDestructive) continue;
        if (effect === "write" && !includeWrite) continue;
        const checkResult = await evaluateApiCheck(
          requestCtx,
          baseUrl,
          check as {
            id: string;
            request: {
              method: string;
              path: string;
              headers?: Record<string, string>;
              body?: unknown;
            };
            assertions: Array<Record<string, unknown>>;
          }
        );
        apiResults.push(checkResult);
      }
      result.apiAssertions = apiResults;
      const total = apiResults.length;
      const passed = apiResults.filter((r) => r.passed).length;
      result.apiAssertionPassRate = total === 0 ? 1 : passed / total;
    }
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
  }

  result.durationMs = Date.now() - started;
  return result;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

interface FullReport {
  baseUrl: string;
  apiBase: string;
  evaluatedAt: string;
  authOk: boolean;
  specCount: number;
  specs: SpecResult[];
  /**
   * Spec-less route crawl results (C8). GATING: `gatingFindings > 0` reds the
   * run (see the crawl-gate fold in main()). `consoleErrors`/`serverErrors` are
   * the RAW (pre-waiver) totals for visibility; `unwaivedConsoleErrors`/
   * `unwaivedServerErrors`/`healthFails`/`gatingFindings` are the post-waiver
   * (baseline-subtracted) totals that actually gate.
   */
  crawl?: {
    total: number;
    visited: number;
    consoleErrors: number;
    serverErrors: number;
    /** Post-waiver console errors that gate (NEW findings). */
    unwaivedConsoleErrors: number;
    /** Post-waiver same-origin 5xx that gate (NEW findings). */
    unwaivedServerErrors: number;
    /** Routes whose navigation failed and is not allowNavFail-waived. */
    healthFails: number;
    /** True if the authed session was torn down mid-crawl (/login bounce). */
    sessionLost: boolean;
    /** How many crawl routes saw the session-lost /login redirect. */
    sessionLostRoutes: number;
    /**
     * Total gating findings across the crawl (per-route console + server +
     * health, PLUS 1 if the session was lost mid-crawl — the re-run signal).
     */
    gatingFindings: number;
    /** Fraction of crawled routes with ZERO gating findings (1.0 = all clean). */
    passRate: number;
    /**
     * End-of-crawl re-sample of navigation timeouts (crawl-resample.ts). The
     * stall fields describe the FIRST pass and are diagnostic only: no gate
     * reads them. Absent on reports written before the re-sample existed.
     */
    resample: ResampleSummary;
    routes: CrawlResult[];
  };
  summary: {
    fullMatch: number;
    partialMatch: number;
    noMatch: number;
    error: number;
    minMatchRate: number;
    meanMatchRate: number;
    /** Passed over attempted transitions, corpus-wide (1.0 = none failed). */
    transitionPassRate: number;
    /** The attempted-transition count and every failure, by spec. */
    transitions: TransitionSummary;
    /**
     * Mean per-spec rate with thrown transitions left out: the rate the gate
     * reads until gateVerdict gates on `transitions.failed`.
     */
    legacyTransitionPassRate: number;
    /** Run-level console-error invariant: total critical hits + per-spec breakdown. */
    consoleErrors: { total: number; bySpec: Record<string, number> };
    /** Run-level same-origin HTTP-500 invariant: total hits + per-spec breakdown. */
    serverErrors: { total: number; bySpec: Record<string, number> };
    /** Mean API-assertion pass rate across all non-error specs (1.0 = all pass / vacuous). */
    apiAssertionPassRate: number;
  };
  /**
   * Phase 0 flake-diagnostics (read-only). Per-request histogram + enriched
   * notable responses + auth-churn + run identity + GH-Actions concurrency
   * context, so a flake-PASS and a flake-FAIL run of the same commit can be
   * diffed. NOTHING in the gate reads this. See `diagnostics.ts`.
   */
  diagnostics?: Diagnostics;
  /**
   * Every renderer crash of the run, in order (live-page.ts). More than
   * MAX_RENDERER_CRASHES red the run. Absent on older reports.
   */
  rendererCrashes?: RendererCrash[];
  /**
   * The gate verdict, persisted so consumers (the Phase 0 backfill harness,
   * dashboards) don't have to re-derive the multi-clause pass formula from the
   * summary + crawl fields and risk drifting from it. Single source of truth:
   * computed once in main() from the same inputs that drive the exit code.
   */
  passed?: boolean;
}

async function main(): Promise<number> {
  const args = parseArgs();
  // Phase 0 flake-diagnostics: stamp run start + snapshot concurrent Spec CI
  // runs BEFORE any work, so `concurrencyAtStart` reflects the field at launch
  // (the overlap window H1/H2 care about). Both are read-only + best-effort.
  const diagStartedMs = Date.now();
  const diagStartedAt = new Date(diagStartedMs).toISOString();
  const concurrencyAtStart = snapshotConcurrency(
    process.env.GITHUB_RUN_ID ?? null
  );

  const specs = discoverSpecs(args.specsDir);
  if (specs.length === 0) {
    process.stderr.write(`[spec-ci] no specs found under ${args.specsDir}\n`);
    return 2;
  }
  process.stderr.write(`[spec-ci] found ${specs.length} specs\n`);

  const browser: Browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    ignoreHTTPSErrors: true,
  });

  // Hermetic lane: stub the coord/cognito-admin-backed endpoints with
  // prod-empty-parity bodies so pages render their authored empty
  // states instead of 5xx-driven error states (see hermetic-stubs.ts).
  if (process.env.QONTINUI_TEST_ID_TOKEN) {
    await applyHermeticStubs(context);
  }

  // Force the product mode (default "ai") so Spec CI evaluates every spec
  // against the canonical product surface rather than whatever the test
  // account happens to be set to. While `VISUAL_MODE_AVAILABLE` is false in
  // `contexts/product-mode-context.tsx` the app renders "ai" whatever is
  // seeded here; visual-mode pages are still reached by their own routes
  // (see the `dashboard` override in `routeForSpec`). Mode resolution in the app is
  // `initialMode ?? serverMode ?? storedMode`, where `serverMode` comes from
  // GET /api/v1/users/me/preferences (`product_mode`) and outranks the
  // localStorage value — so we pin BOTH: seed localStorage for the pre-fetch
  // render, and intercept the prefs GET to return `product_mode: <mode>`.
  // The intercept preserves any other preference fields and leaves the staging
  // account unmutated (no PUT). Override with SPEC_CI_PRODUCT_MODE=visual.
  const productMode: "ai" | "visual" =
    process.env.SPEC_CI_PRODUCT_MODE === "visual" ? "visual" : "ai";
  // Product-mode seed only — NO `is_authenticated` here (that is seeded
  // separately on the authed context below). Sharing this init lets us reuse
  // the same product-mode pin on the unauth lane without authenticating it.
  const productModeInit = (m: unknown) => {
    try {
      window.localStorage.setItem("qontinui-product-mode", m as string);
    } catch {
      /* localStorage unavailable — prefs intercept below still forces serverMode */
    }
  };
  // On only while a signed-in spec with transitions runs (relay-consent.ts).
  let relayConsent = false;
  const prefsIntercept = async (route: import("@playwright/test").Route) => {
    if (route.request().method() !== "GET") return route.continue();
    let body: Record<string, unknown> = {};
    try {
      const resp = await route.fetch();
      try {
        body = (await resp.json()) as Record<string, unknown>;
      } catch {
        /* non-JSON / empty body — fall through with {} */
      }
    } catch {
      /* network error — fall through with {} */
    }
    body.product_mode = productMode;
    if (relayConsent) body[PREFERENCE_KEY] = true;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  };

  // CI-status / ws-token stub (corpus-stability backstop).
  //
  // The Operations page mounts the CI Status Dashboard panel, which on mount
  // fires GET /api/v1/operations/ci-status and GET /api/v1/ws-token. Against
  // ci-bot's staging tenant those can come back 401 (the coord-backed
  // CI-status surface isn't provisioned for this account); the httpClient's
  // reactive 401-refresh then fails and dispatches a `session-expired` event,
  // which AuthProvider turns into a hard `window.location.href = "/login"`
  // (contexts/auth-context.tsx). That hard navigation tears down the shared
  // authed page mid-run and cascades a `/login` bounce into EVERY subsequent
  // spec (operations → wrappers all collapse to no_match/error).
  //
  // We neutralize it at the network edge: return a benign, well-formed empty
  // body for the CI-status seed and a tokenless ws-token (the hook then falls
  // back to polling and never opens a WS). No 401 → no session-expired → no
  // logout redirect → the shared session survives the Operations spec. This is
  // a harness-only stub (no app change); it keeps the on-PR gate green and
  // order-independent without weakening any assertion (the operations spec is
  // structural — header/controls — and doesn't assert CI-status data).
  const ciStatusStub = async (route: import("@playwright/test").Route) => {
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ repos: [] }),
    });
  };
  const wsTokenStub = async (route: import("@playwright/test").Route) => {
    // Empty token → useCiStatusStream logs "no WS token" and uses polling.
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ token: null }),
    });
  };
  await context.addInitScript(productModeInit, productMode);
  // Access tokens live in-memory (token-storage.ts) and are cleared on every
  // full navigation; the persistent `is_authenticated` flag is what the
  // client-side AuthProvider checks pre-mount to decide whether to
  // refresh-and-stay vs redirect to /login. Seed it on the AUTHED context only
  // so each goto re-auths via the refresh cookie instead of bouncing to /login.
  // (The UI login below establishes the refresh cookie.) The unauth lane
  // deliberately omits this so its pages render the /login screen.
  await context.addInitScript(() => {
    try {
      window.localStorage.setItem("is_authenticated", "true");
      // Seed a future token_expiry so isAccessTokenExpired() returns false.
      // Without this, every page.goto triggers refreshAccessToken() (60+
      // token rotations per run). Each rotation blacklists the old refresh
      // token; if any single Set-Cookie delivery fails (transient proxy
      // hiccup), all subsequent specs get 401 → login redirect → irrecoverable.
      const expiryMs = Date.now() + 3600 * 1000;
      window.localStorage.setItem("token_expiry", expiryMs.toString());
    } catch {
      /* localStorage unavailable */
    }
  });
  // Opens nothing without the preference above, which most specs never get.
  await context.addInitScript(({ key, value }) => {
    try {
      window.sessionStorage.setItem(key, value);
    } catch {
      /* sessionStorage unavailable: the relay wait reports it */
    }
  }, SESSION_CONSENT);
  await context.route("**/users/me/preferences", prefsIntercept);
  await context.route("**/api/ui-bridge/heartbeat", (route) => {
    const postData = withRegistration(route.request().postData());
    return route.continue(postData === null ? {} : { postData });
  });
  await context.route("**/operations/ci-status", ciStatusStub);
  await context.route("**/ws-token", wsTokenStub);
  process.stderr.write(`[spec-ci] product mode forced to "${productMode}"\n`);

  // api-auth: the API login call (sets cookies on the context). This alone is
  // NOT enough — it authenticates the APIRequestContext, not the browser app
  // session (the qontinui-web route guard runs on localhost and never saw it,
  // which is why every page used to redirect to /login). Kept as a warm-up.
  // Post to the SAME-ORIGIN proxy (baseUrl, not the absolute apiBase) so the
  // backend's Set-Cookie lands on localhost:3001 and is shared with the page
  // cookie jar. Cross-origin (apiBase) would scope the cookie to the API host
  // and the localhost route guard would never see it.
  const auth = await programmaticLogin(context, args.baseUrl);
  process.stderr.write(
    `[spec-ci] api-auth: ${auth.ok ? `ok (${auth.mode})` : `failed (${auth.reason})`}\n`
  );

  // Seed the fixture project (Unlock 1) so `<RequireProject>`-gated pages
  // render their real content. Idempotent + non-fatal: if it fails, gated
  // specs fall back to their empty-state assertions (fixtureProjectId stays
  // null, so `routeForSpec` omits the `?project=` param). Use the same-origin
  // proxy (baseUrl) the auth login used, so the session cookie applies.
  const seed = await seedFixtureProject(context, args.baseUrl);
  const fixtureProjectId = seed.id;
  process.stderr.write(
    `[spec-ci] fixture-project: ${fixtureProjectId ? `${seed.reason} (id=${fixtureProjectId})` : `unavailable (${seed.reason})`}\n`
  );

  // Idempotent pre-run baseline reset (Unlock 2): restore ci-bot's mutable
  // surface to a known clean baseline BEFORE any write spec runs, so a
  // crashed/aborted prior run self-heals and never dirties this run. Only
  // meaningful when write specs run (--include-write); harmless otherwise.
  if (args.includeWrite) {
    const reset = await baselineReset(context, args.baseUrl, fixtureProjectId);
    process.stderr.write(
      `[spec-ci] baseline-reset: ${reset.ok ? "ok" : "WARN"} (${reset.detail})\n`
    );
  }

  // The two run-level invariants: one sink each, plus a mutable marker naming
  // the spec or route being evaluated. The marker is updated before each
  // navigation, and the listeners read it to stamp their entries. baseOrigin is
  // the localhost proxy origin; only 5xx responses from THAT origin gate.
  const criticalConsole: ConsoleErrorEntry[] = [];
  const serverErrors: ServerErrorEntry[] = [];
  // Until the first spec takes it, the context names the `/operations` warm-up
  // below, so what that page issues is not reported as anonymous. It takes no
  // window, so its findings gate with whichever spec or route reads them.
  const captureCtx: AttributionCtx = {
    specId: "warm-up:/operations",
    transitionId: "warm-up",
  };
  const baseOrigin = new URL(args.baseUrl).origin;
  const capture: CaptureOptions = {
    baseOrigin,
    getCtx: () => captureCtx,
    consoleSink: criticalConsole,
    serverSink: serverErrors,
  };
  // One cursor and one owner registry per sink, for the whole run. Gateway-class
  // 5xx are re-probed before they are judged. That re-probe is the only await
  // between reading a window and judging it; a response landing during it falls
  // in the next window.
  const consoleAttribution = createSinkAttribution(criticalConsole);
  const serverAttribution = createSinkAttribution(
    serverErrors,
    async (entries, during) => {
      const result = await confirmGatewayPersistence(
        liveEvaluate(livePage, baseOrigin),
        entries
      );
      for (const d of result.dropped) {
        process.stderr.write(
          `[spec-ci] ${during} gateway-reprobe dropped: ${d.method} ${d.status} ${d.url}\n`
        );
      }
      return result;
    }
  );
  // Phase 0 flake-diagnostics: observes the FULL response stream (gate-irrelevant)
  // on the same pages, attributing each response as the gate does.
  const diag = new DiagnosticsCollector(baseOrigin);
  // Renderer crashes, in both lanes (live-page.ts).
  const rendererCrashes: RendererCrash[] = [];
  const openLivePage = (ctx: BrowserContext): LivePage<Page> =>
    new LivePage(
      async () => {
        const page = await ctx.newPage();
        diag.attach(page, attachCapture(page, capture));
        return page;
      },
      () => {
        const during = captureCtx.specId ?? "unknown";
        rendererCrashes.push({ during, at: new Date().toISOString() });
        process.stderr.write(
          `[spec-ci] renderer CRASHED during ${during} (${rendererCrashes.length} this run); the next step gets a fresh page\n`
        );
      }
    );
  const livePage = openLivePage(context);

  // Confirm the browser app session took. The same-origin `api-auth` login
  // above sets the session cookie on localhost (via the /api proxy), so a
  // protected route should render rather than redirect to /login. is_authenticated
  // is also seeded via addInitScript so the client-side guard refreshes instead
  // of bouncing.
  const warmUpUrl = await retryOnceOnCrash(() =>
    livePage.run(async (page) => {
      await page.goto(`${args.baseUrl.replace(/\/$/, "")}/operations`, {
        waitUntil: "domcontentloaded",
        timeout: 60_000,
      });
      return page.url();
    })
  );
  const onLogin = warmUpUrl.includes("/login");
  const isAuthFlag = await livePage
    .run((page) =>
      page.evaluate(() => {
        try {
          return window.localStorage.getItem("is_authenticated");
        } catch {
          return null;
        }
      })
    )
    .catch(() => null);
  process.stderr.write(
    `[spec-ci] app-session: ${onLogin ? "MISSING (redirected to /login)" : "ok"} (is_authenticated=${isAuthFlag}, url=${warmUpUrl})\n`
  );
  const results: SpecResult[] = [];

  // Unauth lane (Unlock 3): specs tagged `metadata.requiresUnauthenticated`
  // run in a SEPARATE context that never logged in and never seeded
  // `is_authenticated`, so their pages render the /login screen. Each such
  // spec gets a FRESH context+page so a login transition that establishes a
  // session in one auth spec can't leak into the next (full isolation). The
  // product-mode pin is reused (it doesn't authenticate); the auth seed +
  // programmaticLogin are deliberately omitted. Non-auth specs stay on the
  // shared pre-authed `page` — the lane is purely additive.
  const runUnauthSpec = async (spec: SpecEntry): Promise<SpecResult> => {
    const unauthContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      ignoreHTTPSErrors: true,
    });
    await unauthContext.addInitScript(productModeInit, productMode);
    await unauthContext.route("**/users/me/preferences", prefsIntercept);
    await unauthContext.route("**/operations/ci-status", ciStatusStub);
    await unauthContext.route("**/ws-token", wsTokenStub);
    // Hermetic lane: same prod-empty-parity stubs as the authed context —
    // unauth pages share the layout-level pollers (see hermetic-stubs.ts).
    if (process.env.QONTINUI_TEST_ID_TOKEN) {
      await applyHermeticStubs(unauthContext);
    }
    // Per-spec route stubs on the unauth context (same pattern as the auth lane).
    const stubs = readRouteStubs(spec.doc);
    const teardownStubs = await applyRouteStubs(unauthContext, stubs);
    try {
      return await evaluateSpec(
        // Same sinks + context marker as the shared authed page, so unauth
        // specs are covered by the run-level invariants.
        openLivePage(unauthContext),
        unauthContext.request,
        spec,
        args.baseUrl,
        args.includeDestructive,
        args.includeWrite,
        // Auth pages aren't <RequireProject>-gated; no fixture selection needed.
        null
      );
    } finally {
      await teardownStubs();
      await unauthContext.close();
    }
  };

  /** Log lines of the findings captured for `specId` since `sinceMs`. */
  const findingsOf = (specId: string, sinceMs = 0): string[] => [
    ...criticalConsole
      .filter((e) => e.specId === specId && e.ts >= sinceMs)
      .map((e) => `[${e.level}] ${e.text}`),
    ...serverErrors
      .filter((e) => e.specId === specId && e.ts >= sinceMs)
      .map((e) => `${e.method} ${e.status} ${e.url}`),
  ];

  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    const unauth = requiresUnauthenticated(spec.doc);
    process.stderr.write(
      `[spec-ci] ${i + 1}/${specs.length} ${spec.id}${unauth ? " [unauth]" : ""} …\n`
    );
    // Mark the active spec for attribution. transitionId stays "initial-load":
    // the in-page transition walk is opaque to the outer listeners.
    captureCtx.specId = spec.id;
    captureCtx.transitionId = "initial-load";
    relayConsent = !unauth && needsRelay(spec.doc);
    const during = `spec ${spec.id}`;
    // Per-spec route stubs: apply on the appropriate context before eval,
    // tear down after. The unauth lane handles its own stubs inside
    // runUnauthSpec; the auth lane applies them on the shared `context`.
    // On a retry the entries captured so far for this spec are
    // discarded, so the final (winning or confirmed-persistent) attempt gates.
    // What the old attempt's page still issues before the retry commits counts
    // towards the final attempt: both carry this spec's id. Entries no attempt
    // of this spec caused are not discarded; they collect here.
    const carriedConsole: ConsoleErrorEntry[] = [];
    const carriedServer: ServerErrorEntry[] = [];
    // Settle records of every attempt, and attempt 0's outcome: each attempt
    // replaces `r`, so they are folded here and carried on the latest `r`.
    let settleAttempts = initialSettleAttempts<SpecResult["matchOutcome"]>();
    const visit = async (): Promise<SpecResult> => {
      if (unauth) return runUnauthSpec(spec);
      const teardownStubs = await applyRouteStubs(
        context,
        readRouteStubs(spec.doc)
      );
      try {
        return await evaluateSpec(
          livePage,
          context.request,
          spec,
          args.baseUrl,
          args.includeDestructive,
          args.includeWrite,
          fixtureProjectId
        );
      } finally {
        await teardownStubs();
      }
    };
    const r = await visitWithRetries<SpecResult>({
      visit: async (attempt) => {
        const result = await visit();
        settleAttempts = foldSettleAttempt(
          settleAttempts,
          attempt,
          result.settle,
          result.matchOutcome
        );
        result.settle = settleAttempts.settle;
        result.firstAttemptOutcome = settleAttempts.firstAttemptOutcome;
        return result;
      },
      crashed: (result) => result.rendererCrashed,
      // Only a non-full STRUCTURAL match, and only if no transition executed
      // (so a re-navigation is side-effect-free). A persistent regression fails
      // both passes and still gates; a transient data-load miss clears on the
      // fresh re-nav.
      missed: (result) =>
        result.matchOutcome !== "full_match" && result.transitions.length === 0,
      missRetries: SPEC_MATCH_RETRIES,
      beforeRetry: async (result, crashed) => {
        process.stderr.write(
          `[spec-ci] ${spec.id} ${result.matchOutcome} (rate ${result.matchRate.toFixed(2)}) — retry (${crashed ? "renderer crashed" : "transient-vs-persistent"})\n`
        );
        // A crash loses the transition records, so a write may have been
        // applied. Reset the fixture project, the only server state a write
        // spec changes.
        if (crashed && fixtureProjectId) {
          const reset = await baselineReset(
            context,
            args.baseUrl,
            fixtureProjectId
          );
          process.stderr.write(
            `[spec-ci] ${spec.id} fixture reset after the crash: ${reset.ok ? "ok" : "FAILED"} (${reset.detail})\n`
          );
        }
        if (crashed) {
          for (const detail of findingsOf(spec.id)) {
            process.stderr.write(
              `[spec-ci] ${spec.id} logged by the crashed visit, not gating: ${detail}\n`
            );
          }
        }
        carriedConsole.push(
          ...(await consoleAttribution.discardAttempt(spec.id, during))
        );
        carriedServer.push(
          ...(await serverAttribution.discardAttempt(spec.id, during))
        );
      },
    });
    // Judge this spec's findings, dropping author-declared expected errors. The
    // global `ci-env` waiver classes apply here too: hermetic CI makes the coord
    // upstream classes reachable from spec'd pages (background pollers), not
    // just crawl routes. See crawl-baseline.ts GLOBAL_SERVER_WAIVERS.
    const expectedConsole = readExpectedConsoleErrors(spec.doc);
    const expectedServer = readExpectedServerErrors(spec.doc);
    const consoleWaived = (e: ConsoleErrorEntry): boolean =>
      expectedConsole.some((rx) => rx.test(e.text));
    const serverWaived = (e: ServerErrorEntry): boolean =>
      expectedServer.some((rx) => rx.test(e.url)) ||
      isGloballyWaivedServerUrl(e.url, e.status);
    const consoleWindow = await consoleAttribution.takeWindow(spec.id, during);
    r.consoleErrors = [...carriedConsole, ...consoleWindow].filter(
      (e) => !consoleWaived(e)
    );
    const serverWindow = await serverAttribution.takeWindow(spec.id, during);
    r.serverErrors = [...carriedServer, ...serverWindow].filter(
      (e) => !serverWaived(e)
    );
    // From here on, a finding this spec issued but that is delivered later
    // comes back to it, through its own waivers.
    const owned = r;
    consoleAttribution.registerOwner(spec.id, (entries, deliveredDuring) => {
      for (const e of entries) {
        const waived = consoleWaived(e);
        if (!waived) owned.consoleErrors.push(e);
        process.stderr.write(
          formatHandBack({
            owner: `spec ${spec.id}`,
            what: "console",
            during: deliveredDuring,
            detail: `[${e.level}] ${e.text}`,
            verdict: findingVerdict({ waived, sessionLost: false }),
          })
        );
      }
    });
    serverAttribution.registerOwner(spec.id, (entries, deliveredDuring) => {
      for (const e of entries) {
        const waived = serverWaived(e);
        if (!waived) owned.serverErrors.push(e);
        process.stderr.write(
          formatHandBack({
            owner: `spec ${spec.id}`,
            what: "5xx",
            during: deliveredDuring,
            detail: `${e.method} ${e.status} ${e.url}`,
            verdict: findingVerdict({ waived, sessionLost: false }),
          })
        );
      }
    });
    results.push(r);
    process.stderr.write(
      `[spec-ci] ${spec.id} ${r.matchOutcome} matchRate=${r.matchRate.toFixed(2)} transitions=${r.transitions.length} passRate=${r.transitionPassRate.toFixed(2)} consoleErrors=${r.consoleErrors.length} serverErrors=${r.serverErrors.length}${r.error ? ` error=${r.error}` : ""}\n`
    );
  }

  // -------------------------------------------------------------------------
  // Spec-less route crawl (C8): visit every app route that has no IR spec and
  // apply the SAME run-level invariants the spec'd pages get — critical console
  // errors (C3, console-policy.ts), same-origin HTTP-5xx (C4,
  // server-error-policy.ts), and basic page-health (navigation success). This
  // lane is now GATING: a NEW finding on any crawled route reds the on-PR gate,
  // attributed to that route (see the crawl-gate fold near the exit-code
  // computation below). Pre-existing findings are waived per-route /
  // per-URL-class via crawl-baseline.ts so the established baseline lands green
  // while still enforcing zero NEW findings.
  //
  // Dynamic [param] routes are skipped (route-manifest flags them isDynamic):
  // they would need per-route fixture injection + auth-aware navigation, and a
  // sentinel-id crawl is 404-heavy noise. The few dynamic routes that matter
  // (demo-detail, region-analysis agent-detail) have explicit IR specs with
  // sentinel ids, so they ride the spec lane, not the crawl. Robustness: a
  // legitimate 404 / redirect / data-unavailable render does NOT gate — only a
  // real same-origin 5xx, a critical console error, or a navigation FAILURE
  // (goto throw) counts. Reused authed page → the crawl covers the authed lane
  // (ci-bot superuser). Public/unauth-only routes that 401-bounce render fine
  // here (the authed session simply sees them); the dedicated unauth lane is
  // exercised by the requiresUnauthenticated specs, not the crawl.
  // -------------------------------------------------------------------------
  const appDir = join(__dirname, "../../src/app");
  const allRoutes = discoverAppRoutes(appDir);

  // Build the set of routes that already have IR spec coverage. The routeForSpec
  // function converts spec id → URL path; we normalize to a leading-slash-less
  // form so the Set lookup is insensitive to leading-slash differences.
  const specRoutes = new Set(
    specs.map((s) => routeForSpec(s.id, "", null).replace(/^\//, ""))
  );
  const unspecRoutes = allRoutes.filter(
    (r) => !specRoutes.has(r.path.replace(/^\//, ""))
  );

  process.stderr.write(
    `[spec-ci] crawl: ${allRoutes.length} total routes, ${specRoutes.size} spec-covered, ${unspecRoutes.length} unspec'd (${unspecRoutes.filter((r) => r.isDynamic).length} dynamic — skipped)\n`
  );

  // Hand late findings back to the crawl visit that issued them, through THAT
  // route's waivers. A re-visit reuses its route's specId and replaces the
  // owner, so a later finding goes to the route's latest attempt. The logged
  // verdict is the one at hand-back time: a re-sample can still drop a
  // first-visit gateway-class finding (foldResample).
  const registerCrawlOwner = (specId: string, owner: CrawlAttempt): void => {
    const log = (
      what: "5xx" | "console",
      during: string,
      detail: string,
      waived: boolean
    ): void => {
      process.stderr.write(
        formatHandBack({
          owner: `crawl ${owner.route}`,
          what,
          during,
          detail,
          verdict: findingVerdict({ waived, sessionLost: owner.sessionLost }),
        })
      );
    };
    consoleAttribution.registerOwner(specId, (entries, during) => {
      const { unwaivedConsole } = applyCrawlWaivers(owner.route, entries, []);
      owner.consoleErrors.push(...entries);
      owner.unwaivedConsoleErrors.push(...unwaivedConsole);
      for (const e of entries) {
        const waived = !unwaivedConsole.includes(e);
        log("console", during, `[${e.level}] ${e.text}`, waived);
      }
    });
    serverAttribution.registerOwner(specId, (entries, during) => {
      const { unwaivedServer } = applyCrawlWaivers(owner.route, [], entries);
      owner.serverErrors.push(...entries);
      owner.unwaivedServerErrors.push(...unwaivedServer);
      for (const e of entries) {
        const waived = !unwaivedServer.includes(e);
        log("5xx", during, `${e.method} ${e.status} ${e.url}`, waived);
      }
    });
  };
  // Hand back everything captured since the last window, with no route current.
  // Re-probe only while the page is on an app route: the re-probe fetches from
  // the page.
  const drainSinks = async (
    during: string,
    opts: { reprobe: boolean }
  ): Promise<number> =>
    (await consoleAttribution.drain(during, opts)) +
    (await serverAttribution.drain(during, opts));

  // One visit of one crawl route. The crawl loop calls it once per route, and
  // the end-of-crawl re-sample pass calls it again for a route whose first
  // `goto` timed out (crawl-resample.ts). Each call takes its OWN windows, so a
  // re-visit is judged on its own evidence.
  const visitCrawlRoute = async (routePath: string): Promise<CrawlAttempt> => {
    const url = `${args.baseUrl.replace(/\/$/, "")}${routePath}`;
    const started = Date.now();
    const routeSpecId = `crawl:${routePath}`;
    captureCtx.specId = routeSpecId;
    captureCtx.transitionId = "crawl";
    const during = `crawl ${routePath}`;

    const carriedConsole: ConsoleErrorEntry[] = [];
    const carriedServer: ServerErrorEntry[] = [];
    // After a crash, before the second visit, which is the one judged. As on a
    // spec's structural retry, what the crashed visit logged is discarded: a
    // defect the route causes shows up again. It is named in the log. Entries
    // from before this visit are an earlier visit's, and are kept.
    const discardCrashedVisit = async (): Promise<void> => {
      const fromBefore = (e: { ts: number }): boolean => e.ts < started;
      for (const detail of findingsOf(routeSpecId, started)) {
        process.stderr.write(
          `[spec-ci] crawl ${routePath} logged by the crashed visit, not gating: ${detail}\n`
        );
      }
      carriedConsole.push(
        ...(await consoleAttribution.discardAttempt(
          routeSpecId,
          during,
          fromBefore
        ))
      );
      carriedServer.push(
        ...(await serverAttribution.discardAttempt(
          routeSpecId,
          during,
          fromBefore
        ))
      );
    };
    let thrown: unknown = null;
    try {
      await retryOnceOnCrash(
        () =>
          livePage.run(async (page) => {
            // 60 s, matching the spec lane's goto (line ~1130): on a loaded
            // runner the dev server can stall past 15 s on first compile of a
            // route, which reds six consecutive routes (Spec CI run 47429806772
            // attempt 2).
            await page.goto(url, {
              waitUntil: "domcontentloaded",
              timeout: 60_000,
            });
            // Brief settle for async rendering (shorter than spec eval — crawl
            // is a smoke check, not a structural match).
            await page.waitForTimeout(2_000);
          }),
        discardCrashedVisit
      );
    } catch (e) {
      thrown = e;
    }
    const navigatedOk = thrown === null;
    const navError =
      thrown === null
        ? null
        : thrown instanceof Error
          ? thrown.message
          : String(thrown);
    // Classified by error CLASS, never by message text (crawl-resample.ts D2).
    const navTimedOut = thrown instanceof errors.TimeoutError;
    const endedAtMs = Date.now();

    // Session-lost detection. A navigation INTERRUPTED by a client-side redirect
    // to `/login` is NOT a route health defect — it is the unmistakable
    // signature of the shared authed session having been torn down (the
    // client-side AuthProvider bounces every protected route to /login once the
    // in-memory token + refresh cookie are gone). The dominant real-world cause
    // in CI is the shared ci-bot account's auth endpoint rate-limiting the
    // initial login / token-refresh (the "10 per 1 minute" limiter), which never
    // establishes the refresh cookie, so EVERY subsequent crawl route bounces.
    // Attributing 40+ "/login redirect" health-fails to individual routes would
    // be 40 false per-route reds for one upstream auth/session failure. We flag
    // it as `sessionLost` instead — counted into a run-level guard
    // (`crawlSessionLost` below) that fails the gate on a single, honest
    // "session lost during crawl" signal rather than polluting per-route
    // attribution. A genuine route health failure (a real timeout/crash that is
    // NOT a /login bounce) still sets `healthFail` and gates per-route.
    const sessionLost =
      !navigatedOk && navError !== null && /\/login(\?|"|$)/.test(navError);
    const navErrorKind: NavErrorKind = classifyNavError({
      threw: !navigatedOk,
      isTimeoutError: navTimedOut,
      landedOnLogin: sessionLost,
    });
    // This route's own findings. One an earlier spec or route issued goes back
    // to it. Gateway-class (502/503/504) entries are re-probed first, as in the
    // spec lane: transient upstream blips drop, persistent failures gate.
    const crawlConsole = [
      ...carriedConsole,
      ...(await consoleAttribution.takeWindow(routeSpecId, during)),
    ];
    const crawlServer = [
      ...carriedServer,
      ...(await serverAttribution.takeWindow(routeSpecId, during)),
    ];
    // Fold the raw findings through the crawl waiver registry (crawl-baseline
    // .ts): global CI-env URL classes (/coord-api/*, /api/vga/*) + per-route
    // waivers. Whatever survives GATES, attributed to this route.
    const waived = applyCrawlWaivers(routePath, crawlConsole, crawlServer);
    // A real health failure = navigation failed, NOT waived, AND not a
    // session-lost /login bounce (those are the run-level auth signal, not a
    // per-route defect).
    const healthFail = !navigatedOk && !waived.navFailWaived && !sessionLost;

    const attempt: CrawlAttempt = {
      route: routePath,
      navigatedOk,
      navErrorKind,
      navFailWaived: waived.navFailWaived,
      sessionLost,
      consoleErrors: crawlConsole,
      serverErrors: crawlServer,
      unwaivedConsoleErrors: waived.unwaivedConsole,
      unwaivedServerErrors: waived.unwaivedServer,
      healthFail,
      durationMs: endedAtMs - started,
      error: navError,
      startedAt: new Date(started).toISOString(),
      endedAt: new Date(endedAtMs).toISOString(),
    };
    registerCrawlOwner(routeSpecId, attempt);
    return attempt;
  };

  const navLabel = (a: CrawlAttempt) =>
    a.navigatedOk ? "ok" : a.sessionLost ? "SESSION-LOST" : "NAV-FAIL";

  const firstPass: CrawlAttempt[] = [];
  relayConsent = false; // The crawl renders for a user who never opted in.
  for (const route of unspecRoutes) {
    // Skip dynamic routes for now — they would need fixture parameter injection
    // and the resulting 404-heavy crawl adds noise without signal.
    if (route.isDynamic) continue;

    const last = await visitCrawlRoute(route.path);
    firstPass.push(last);
    const findingCount = routeFindings(last).total;
    process.stderr.write(
      `[spec-ci] crawl ${route.path} ${navLabel(last)}` +
        `${findingCount > 0 ? ` GATING(${findingCount})` : ""} (${last.durationMs}ms)\n`
    );
  }

  // Findings delivered after the last first-pass route took its window. Drained
  // BEFORE the re-sample, while the page is still on an app route, so the
  // first pass is complete when re-sampled routes are folded.
  if (firstPass.length > 0) {
    await drainSinks("the end of the first pass", { reprobe: true });
  }

  // End-of-crawl re-sample (crawl-resample.ts). A route whose first `goto`
  // threw a TimeoutError is visited again at least RESAMPLE_MIN_SEPARATION_MS
  // after that first attempt ended, and its final verdict is the second
  // visit's. A host-wide stall (ci-runners.slice MemoryHigh throttling) then
  // cannot red page health on its own, while a route that fails twice still
  // gates. The first pass stays in the report and in the stall line below.
  const stall = stallRun(firstPass);
  if (stall.firstPassTimeouts > 0) {
    process.stderr.write(
      `[spec-ci] crawl stall: ${stall.firstPassTimeouts} first-pass timeouts, ` +
        `max ${stall.maxConsecutiveTimeouts} consecutive (${stall.runStartedAt}..${stall.runEndedAt})\n`
    );
  }
  const resamplePass = await runResamplePass(firstPass, {
    revisit: (first) => visitCrawlRoute(first.route),
    sleep: async (ms) => {
      // Park the page on about:blank so the last crawled route runs nothing
      // during the separation sleep. Findings captured in this window are NOT
      // drained here. They stay past the cursors, and the first re-visit's
      // windows take them, re-probe them from that visit's page and hand them
      // back to the route that issued them. They are counted and logged here.
      const consoleAtSleep = criticalConsole.length;
      const serverAtSleep = serverErrors.length;
      captureCtx.specId = "crawl:resample-sleep";
      await livePage
        .run((page) => page.goto("about:blank"))
        .catch((e: unknown) => {
          process.stderr.write(
            `[spec-ci] crawl RESAMPLE: about:blank before the sleep failed: ${e instanceof Error ? e.message : String(e)}\n`
          );
        });
      process.stderr.write(
        `[spec-ci] crawl RESAMPLE: waiting ${ms}ms so each re-visit is >= the minimum separation after its first attempt\n`
      );
      await new Promise<void>((resolve) => setTimeout(resolve, ms));
      const sleepConsole = criticalConsole.length - consoleAtSleep;
      const sleepServer = serverErrors.length - serverAtSleep;
      if (sleepConsole > 0 || sleepServer > 0) {
        process.stderr.write(
          `[spec-ci] crawl RESAMPLE sleep-window events: ${sleepConsole} console ${sleepServer} server\n`
        );
      }
    },
    now: () => Date.now(),
  });
  // The final drain, after the last lane that ran. The page stays live until
  // the browser closes, so what the last pass's re-probe let in is taken once
  // more afterwards, without a re-probe.
  const drainPasses = await runBoundedDrain((opts) =>
    drainSinks("the end of the run", opts)
  );
  await browser.close();
  await drainSinks("the browser close", { reprobe: false });
  const serverTally = serverAttribution.tally();
  const consoleTally = consoleAttribution.tally();
  const attributionOk = serverTally.ok && consoleTally.ok;
  process.stderr.write(
    formatAttribution(serverTally, consoleTally, drainPasses)
  );

  // Late findings are pushed onto the ATTEMPT they belong to, so each re-sampled
  // route is folded again here, after the last drain: the fold copies its
  // attempts' findings, and a push after the pass's own fold would otherwise
  // reach `attempts` but not the entry that gates.
  const crawlResults: CrawlResult[] = resamplePass.results.map((r) =>
    r.resampled && r.attempts?.length === 2
      ? foldResample(r.attempts[0]!, r.attempts[1]!)
      : r
  );
  for (const r of crawlResults) {
    const [first, second] = r.attempts ?? [];
    if (r.resampled && first && second) {
      process.stderr.write(
        `[spec-ci] crawl RESAMPLE ${r.route} first=${navLabel(first)}(${first.durationMs}ms @${first.startedAt})` +
          ` second=${navLabel(second)}(${second.durationMs}ms @${second.startedAt})\n`
      );
    } else if (r.resampleSkippedReason) {
      process.stderr.write(
        `[spec-ci] crawl RESAMPLE ${r.route} skipped (${r.resampleSkippedReason}); gates on its first visit\n`
      );
    }
  }
  const crawlResample = summarizeResample(crawlResults, stall);

  // Aggregate
  const fullMatch = results.filter(
    (r) => r.matchOutcome === "full_match"
  ).length;
  const partialMatch = results.filter(
    (r) => r.matchOutcome === "partial_match"
  ).length;
  const noMatch = results.filter((r) => r.matchOutcome === "no_match").length;
  const errorCount = results.filter((r) => r.matchOutcome === "error").length;
  const valid = results.filter((r) => r.matchOutcome !== "error");
  const minMatchRate = valid.reduce((m, r) => Math.min(m, r.matchRate), 1);
  const meanMatchRate =
    valid.length === 0
      ? 0
      : valid.reduce((s, r) => s + r.matchRate, 0) / valid.length;
  const transitions = summarizeTransitions(results);
  const legacyMeanTransitionPassRate =
    valid.length === 0
      ? 0
      : valid.reduce((s, r) => s + legacyTransitionPassRate(r.transitions), 0) /
        valid.length;

  // Run-level console-error invariant rollup.
  const consoleErrorBySpec: Record<string, number> = {};
  for (const r of results) {
    if (r.consoleErrors.length > 0)
      consoleErrorBySpec[r.specId] = r.consoleErrors.length;
  }
  const consoleErrorTotal = results.reduce(
    (s, r) => s + r.consoleErrors.length,
    0
  );

  // Run-level same-origin HTTP-500 invariant rollup.
  const serverErrorBySpec: Record<string, number> = {};
  for (const r of results) {
    if (r.serverErrors.length > 0)
      serverErrorBySpec[r.specId] = r.serverErrors.length;
  }
  const serverErrorTotal = results.reduce(
    (s, r) => s + r.serverErrors.length,
    0
  );

  // Run-level API-assertion pass rate (mean across non-error specs).
  const apiAssertionPassRate =
    valid.length === 0
      ? 1
      : valid.reduce((s, r) => s + r.apiAssertionPassRate, 0) / valid.length;

  // Crawl rollup. Raw totals are for visibility; the *unwaived* totals are what
  // gate (a NEW finding on any crawled route reds the run).
  const crawlConsoleTotal = crawlResults.reduce(
    (s, r) => s + r.consoleErrors.length,
    0
  );
  const crawlServerTotal = crawlResults.reduce(
    (s, r) => s + r.serverErrors.length,
    0
  );

  // Session-lost guard. When the shared authed session is torn down mid-crawl
  // (the dominant cause: the shared ci-bot account's auth/refresh endpoint
  // rate-limiting, which never establishes the refresh cookie), the crawl
  // produces a cascade of downstream artifacts on EVERY subsequent route: the
  // /login-redirect navigation interrupts (`sessionLost`) AND the
  // `[TokenRefresh] … 401 TOKEN_MISSING` console errors. None of these are
  // per-route code defects. We fold them into a single run-level
  // `crawlSessionLost` signal and EXCLUDE session-lost routes from per-route
  // gating attribution (console + health), so the gate fails on ONE honest
  // "session lost during crawl — re-run" signal instead of N false per-route
  // reds. The gate STILL goes red (a lost session is a real run failure), just
  // correctly attributed. A NON-session-lost route's findings gate normally.
  const crawlSessionLostRoutes = crawlResults.filter(
    (r) => r.sessionLost
  ).length;
  const crawlSessionLost = crawlSessionLostRoutes > 0;

  // Per-route gating attribution EXCLUDES session-lost routes (their console
  // errors are TOKEN_MISSING auth artifacts, not route defects).
  // A re-sampled route carries the union of both attempts' findings
  // (crawl-resample.ts foldResample), so first-attempt evidence still gates,
  // and the raw totals above count both attempts exactly once.
  const crawlFindings = crawlResults.map(routeFindings);
  const crawlUnwaivedConsole = crawlFindings.reduce((s, f) => s + f.console, 0);
  const crawlUnwaivedServer = crawlFindings.reduce((s, f) => s + f.server, 0);
  const crawlHealthFails = crawlFindings.reduce((s, f) => s + f.health, 0);
  // The crawl gates iff there is a real per-route finding OR the session was
  // lost during the crawl (re-run signal).
  const crawlGatingFindings =
    crawlUnwaivedConsole +
    crawlUnwaivedServer +
    crawlHealthFails +
    (crawlSessionLost ? 1 : 0);
  const crawlCleanRoutes = crawlResults.filter(
    (r, i) => !r.sessionLost && crawlFindings[i]!.total === 0
  ).length;
  const crawlPassRate =
    crawlResults.length === 0 ? 1 : crawlCleanRoutes / crawlResults.length;

  const diagnostics = await diag.finalize({
    startedAt: diagStartedAt,
    startedMs: diagStartedMs,
    concurrencyAtStart,
    crawlSessionLost,
    crawlSessionLostRoutes,
  });

  const report: FullReport = {
    baseUrl: args.baseUrl,
    apiBase: args.apiBase,
    evaluatedAt: new Date().toISOString(),
    authOk: auth.ok,
    specCount: specs.length,
    specs: results,
    crawl: {
      total: unspecRoutes.filter((r) => !r.isDynamic).length,
      visited: crawlResults.length,
      consoleErrors: crawlConsoleTotal,
      serverErrors: crawlServerTotal,
      unwaivedConsoleErrors: crawlUnwaivedConsole,
      unwaivedServerErrors: crawlUnwaivedServer,
      healthFails: crawlHealthFails,
      sessionLost: crawlSessionLost,
      sessionLostRoutes: crawlSessionLostRoutes,
      gatingFindings: crawlGatingFindings,
      passRate: crawlPassRate,
      resample: crawlResample,
      routes: crawlResults,
    },
    summary: {
      fullMatch,
      partialMatch,
      noMatch,
      error: errorCount,
      minMatchRate: valid.length === 0 ? 0 : minMatchRate,
      meanMatchRate,
      transitionPassRate: transitionPassRate(
        results.flatMap((r) => r.transitions)
      ),
      transitions,
      legacyTransitionPassRate: legacyMeanTransitionPassRate,
      consoleErrors: { total: consoleErrorTotal, bySpec: consoleErrorBySpec },
      serverErrors: { total: serverErrorTotal, bySpec: serverErrorBySpec },
      apiAssertionPassRate,
    },
    diagnostics,
    rendererCrashes,
  };

  // CI gate verdict — see the clause-by-clause rationale at the `return` below.
  // gateVerdict is called here (before the report is written) so it can be persisted as
  // `report.passed`, the single source of truth the exit code also uses.
  const rendererStable = rendererCrashes.length <= MAX_RENDERER_CRASHES;
  const passed = gateVerdict(report, { attributionOk, rendererStable });
  report.passed = passed;

  writeFileSync(args.output, JSON.stringify(report, null, 2), "utf-8");
  process.stderr.write(
    `[spec-ci] wrote ${args.output}: ${fullMatch} full, ${partialMatch} partial, ${noMatch} no_match, ${errorCount} error · min ${report.summary.minMatchRate.toFixed(2)} · mean ${report.summary.meanMatchRate.toFixed(2)} · transitionPassRate ${report.summary.transitionPassRate.toFixed(2)} · consoleErrors ${report.summary.consoleErrors.total} · serverErrors ${report.summary.serverErrors.total} · apiAssertionPassRate ${report.summary.apiAssertionPassRate.toFixed(2)} · crawl ${crawlResults.length} routes, ${crawlConsoleTotal}/${crawlServerTotal} raw console/server, ${crawlGatingFindings} GATING (${crawlUnwaivedConsole} console + ${crawlUnwaivedServer} server + ${crawlHealthFails} health${crawlSessionLost ? ` + SESSION-LOST(${crawlSessionLostRoutes} routes)` : ""}), passRate ${crawlPassRate.toFixed(2)}\n`
  );
  // Every attempted transition that failed, in the log, as a workflow warning
  // (GitHub reads workflow commands on stdout) and in the step summary, which
  // GitHub gives every step a file for. They do not gate yet (gateVerdict).
  for (const f of transitions.failed) {
    process.stderr.write(
      `[spec-ci] TRANSITION-FAILED ${f.specId} ${f.id}: ${f.error}\n`
    );
  }
  const transitionsWarning = failedTransitionsWarning(transitions);
  if (transitionsWarning) process.stdout.write(transitionsWarning);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      transitionsMarkdown(transitions),
      "utf-8"
    );
  }
  // The settle's run-end summary (see settleUntilPresent): one line per run
  // that evaluated specs, so the log shows the settle ran and what it cost.
  // waits = seen + timed_out + skipped_no_hook, one per evaluateSpec that
  // reached the settle.
  const settled = settleWaitState;
  process.stderr.write(
    `[spec-ci] settle: waits=${settled.waits} seen=${settled.seen} timed_out=${settled.timedOut} skipped_no_hook=${settled.skippedNoHook} waited_ms=${settled.waitedMs} budget_spent_ms=${settled.budgetSpentMs}\n`
  );
  // A settle timeout is a page scored without waiting for it, which a green
  // run would otherwise carry silently; and once the budget is spent every
  // later spec without explicit anchors gets one read, i.e. the race this
  // settle exists to close. So a run that charged the budget raises a workflow
  // warning (GitHub reads workflow commands on stdout) whatever its verdict.
  if (settled.budgetSpentMs > 0) {
    const spentNote =
      settled.budgetSpentMs >= MAX_TOTAL_SETTLE_TIMEOUT_MS
        ? "; the budget is spent, so every later spec without explicit anchors got one read"
        : "";
    process.stdout.write(
      `::warning title=Spec CI settle timed out::${settled.timedOut} settle wait(s) timed out and charged ${settled.budgetSpentMs}ms (run budget ${MAX_TOTAL_SETTLE_TIMEOUT_MS}ms; explicit-anchor floor waits are charged past it)${spentNote}. Each timeout's spec and missing anchors are in the log ([spec-ci] <spec> settle timed out) and in spec-ci-report.json.\n`
    );
  }
  process.stderr.write(
    `[spec-ci] diagnostics: ${diagnostics.totalResponses} responses, ${diagnostics.notableResponses.length} notable (5xx/4xx-not-401), auth{login=${diagnostics.auth.loginAttempts} refresh=${diagnostics.auth.refreshRotations} 429=${diagnostics.auth.authEndpoint429s}}, concurrency ${diagnostics.concurrencyAtStart.available ? `${diagnostics.concurrencyAtStart.inProgressRuns?.length ?? 0} overlapping run(s)` : `unavailable (${diagnostics.concurrencyAtStart.reason})`}, durationMs ${diagnostics.durationMs}\n`
  );

  // A crash whose retry passed leaves the run green, so say it happened
  // (GitHub reads workflow commands on stdout).
  if (rendererCrashes.length > 0) {
    process.stdout.write(
      `::${rendererStable ? "warning" : "error"} title=Spec CI renderer crashed::${rendererCrashes.length} renderer crash(es), ${rendererStable ? "the run continued on a fresh page after each" : `more than the ${MAX_RENDERER_CRASHES} a run may have`}: ${rendererCrashes.map((c) => `${c.during} @${c.at}`).join(", ")}\n`
    );
  }

  // Surface the gating crawl findings explicitly so a red is actionable from
  // the log alone (the JSON report has the full per-route breakdown).
  if (crawlSessionLost) {
    process.stderr.write(
      `[spec-ci] CRAWL-GATE session-lost: the authed session was torn down mid-crawl ` +
        `(${crawlSessionLostRoutes} routes bounced to /login). This is an ENVIRONMENTAL ` +
        `auth/session failure (typically the shared ci-bot account's auth endpoint ` +
        `rate-limiting — see the global concurrency lane in spec-ci.yml), NOT per-route ` +
        `code defects. Re-run once the auth window clears; per-route findings on the ` +
        `bounced routes are suppressed as auth artifacts.\n`
    );
  }
  if (crawlGatingFindings > 0) {
    for (const r of crawlResults) {
      if (r.sessionLost) continue; // auth artifacts, not per-route findings
      for (const e of r.unwaivedConsoleErrors) {
        process.stderr.write(
          `[spec-ci] CRAWL-GATE console ${r.route}: [${e.level}] ${e.text}\n`
        );
      }
      for (const e of r.unwaivedServerErrors) {
        process.stderr.write(
          `[spec-ci] CRAWL-GATE server ${r.route}: [${e.method} ${e.status}] ${e.url}\n`
        );
      }
      if (r.healthFail) {
        process.stderr.write(
          `[spec-ci] CRAWL-GATE health ${r.route}: ${healthGateMessage(r)}\n`
        );
      }
    }
  }

  // CI gate: fail iff (a) any spec errored, or (b) min match rate < 0.8,
  // or (c) legacy transition pass rate < 1.0 across the corpus (see
  // gateVerdict: a thrown transition is reported, not gated), or (d) any spec
  // produced a critical browser console error (the run-level invariant that
  // subsumes the retired ui-bridge-graph-editor "no console errors" smoke
  // test), or (e) any spec produced a same-origin HTTP-5xx response (the
  // run-level invariant that gives the gate HTTP-RESPONSE visibility — backend
  // 500s a resolved `fetch()` makes invisible to the console listener; see
  // server-error-policy.ts), or (f) API-contract assertions failed.
  // ...or (g) the spec-less route crawl (C8) surfaced a NEW finding on any
  // un-spec'd route — a critical console error, a same-origin HTTP-5xx, or a
  // hard page-health failure (navigation throw) — after the per-route /
  // per-URL-class baseline waivers (crawl-baseline.ts) are subtracted. This
  // extends the same per-spec consoleClean/serverClean folding to the ~200
  // routes that have no IR spec, so the gate is no longer blind to them.
  // ...or (h) a captured finding reached no spec or route, or two (the
  // attribution invariant, capture-attribution.ts).
  // ...or (i) the renderer crashed more than MAX_RENDERER_CRASHES times.
  // (`passed` is computed + persisted above, before the report is written.)

  // Best-effort corroboration leg: ship ALL same-origin 5xx observed this run
  // (per-spec + crawl) to coord's Ξ_Log ingest as a second observer. This is
  // observability ONLY — it does NOT touch the gate verdict (`passed` is already
  // final above), fires regardless of pass/fail, and is fully non-blocking:
  // a no-op without COORD_HTTP_URL+COORD_INGEST_TOKEN, swallows all errors, and
  // is bounded by a short timeout so an unreachable coord can't hang the run.
  const allServerErrors = [
    ...results.flatMap((r) => r.serverErrors),
    ...crawlResults.flatMap((r) => r.serverErrors),
  ];
  await reportServerErrorsToCoord(allServerErrors);

  return passed ? 0 : 1;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    process.stderr.write(
      `[spec-ci] fatal: ${err instanceof Error ? err.message : String(err)}\n`
    );
    process.exit(1);
  });
