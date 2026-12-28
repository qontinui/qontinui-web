/**
 * Post-deploy public-route behavioral smoke for the production frontend.
 *
 * Run by `frontend/scripts/post-deploy-smoke.sh`, which
 * `.github/workflows/deploy-frontend.yml` calls once the public origin serves
 * the commit it deployed. It REUSES the Spec CI gate contract — the same
 * console classifier (`classifyConsole`) and same-origin 5xx scope
 * (`isSameOriginServerError`) — over the app's PUBLIC routes on the public
 * production surface (`SMOKE_BASE_URL`, e.g. https://qontinui.io). Lives in
 * tests/spec-ci/ so the relative imports resolve identically to run-spec-ci.ts.
 *
 * Why public-routes only (not run-spec-ci.ts --base-url against prod): the
 * structural spec lane needs the build-time `window.__qontinuiSpecCi__` surface
 * (absent from the prod bundle) and a same-origin /api auth proxy + ci-bot
 * login, so a full crawl against prod is a guaranteed false-red. The
 * unauthenticated public surface renders without either, so this is the
 * prod-safe behavioral layer; deep authed verification stays at PR-time Spec CI.
 *
 * Verdict (smoke-verdict.ts: exit code plus a marker line on stdout):
 *   clean   (0) = every route was checked and nothing was found
 *   finding (1) = a critical console error, a same-origin 5xx, or a 404 on a
 *                 listed route
 *   harness (2) = a route could not be loaded in two tries, or the smoke could
 *                 not run — must NOT trigger a rollback of a possibly-fine
 *                 deploy.
 */
import { chromium, type Page } from "@playwright/test";
import {
  classifyConsole,
  type ConsoleErrorEntry,
  type ConsoleLevel,
} from "./console-policy";
import {
  isSameOriginServerError,
  type ServerErrorEntry,
} from "./server-error-policy";
import { loadRoute, runSmoke, verdictOf, type Verdict } from "./smoke-verdict";

// Public routes per frontend/src/middleware.ts (PUBLIC_PATHS +
// representative PUBLIC_PREFIXES). These render without auth or the
// build-time __qontinuiSpecCi__ surface, so the smoke is meaningful
// against the real production bundle.
const PUBLIC_ROUTES = [
  "/",
  "/work",
  "/signup",
  "/login",
  "/privacy-extension",
  "/runner",
  "/how-it-works",
  "/terms",
];

async function main(): Promise<Verdict> {
  const base = (process.env.SMOKE_BASE_URL || "").replace(/\/$/, "");
  if (!base) {
    process.stderr.write("[verify-deploy] no SMOKE_BASE_URL\n");
    return "harness";
  }
  let baseOrigin: string;
  try {
    baseOrigin = new URL(base).origin;
  } catch {
    process.stderr.write(
      `[verify-deploy] SMOKE_BASE_URL is not a URL: ${base}\n`
    );
    return "harness";
  }

  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    ignoreHTTPSErrors: true,
  });
  const page: Page = await context.newPage();

  const consoleErrors: ConsoleErrorEntry[] = [];
  const serverErrors: ServerErrorEntry[] = [];
  let currentRoute = "(startup)";

  // Reuse the EXACT console classifier from console-policy.ts.
  page.on("console", (msg) => {
    const level = msg.type();
    const text = msg.text();
    if (classifyConsole(level, text) !== "critical") return;
    consoleErrors.push({
      specId: `verify:${currentRoute}`,
      transitionId: null,
      level: level as ConsoleLevel,
      text,
      stack: null,
      ts: Date.now(),
    });
  });
  page.on("pageerror", (err) => {
    if (classifyConsole("pageerror", err.message) !== "critical") return;
    consoleErrors.push({
      specId: `verify:${currentRoute}`,
      transitionId: null,
      level: "pageerror",
      text: err.message,
      stack: err.stack ?? null,
      ts: Date.now(),
    });
  });
  // Reuse the EXACT same-origin 5xx scope from server-error-policy.ts.
  page.on("response", (response) => {
    const status = response.status();
    const url = response.url();
    if (!isSameOriginServerError(url, status, baseOrigin)) return;
    serverErrors.push({
      specId: `verify:${currentRoute}`,
      transitionId: null,
      url,
      status,
      method: response.request().method(),
      ts: Date.now(),
    });
  });

  const missing: string[] = [];
  const unchecked: string[] = [];
  for (const route of PUBLIC_ROUTES) {
    currentRoute = route;
    const recorded = [consoleErrors.length, serverErrors.length] as const;
    const load = await loadRoute(page, `${base}${route}`, () => {
      consoleErrors.length = recorded[0];
      serverErrors.length = recorded[1];
    });
    if (load.kind === "not-loaded") {
      unchecked.push(route);
      process.stderr.write(
        `[verify-deploy] ${route} NOT CHECKED: ${load.reason}\n`
      );
      continue;
    }
    if (load.kind === "not-found") missing.push(route);
    await page.waitForTimeout(2_000);
    process.stderr.write(
      `[verify-deploy] ${route} ${load.kind === "not-found" ? "404" : "loaded"}\n`
    );
  }

  await browser.close();

  for (const e of consoleErrors) {
    process.stderr.write(
      `[verify-deploy] CONSOLE ${e.specId}: [${e.level}] ${e.text}\n`
    );
  }
  for (const e of serverErrors) {
    process.stderr.write(
      `[verify-deploy] SERVER ${e.specId}: [${e.method} ${e.status}] ${e.url}\n`
    );
  }

  const verdict = verdictOf(
    consoleErrors.length + serverErrors.length + missing.length,
    unchecked.length
  );
  process.stderr.write(
    `[verify-deploy] result: ${verdict} ` +
      `(${consoleErrors.length} console, ${serverErrors.length} same-origin 5xx, ` +
      `${missing.length} missing, ${unchecked.length} unchecked across ` +
      `${PUBLIC_ROUTES.length} public routes)\n`
  );
  return verdict;
}

runSmoke("verify-deploy", main);
