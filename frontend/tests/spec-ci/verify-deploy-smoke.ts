/**
 * Post-deploy public-route behavioral smoke for the production frontend.
 *
 * Invoked by `.github/workflows/verify-frontend-run.yml` after a successful
 * Vercel Production deploy. It REUSES the Spec CI gate contract — the same
 * console classifier (`classifyConsole`) and same-origin 5xx scope
 * (`isSameOriginServerError`) — over the app's PUBLIC routes on the public
 * production surface (`SMOKE_BASE_URL`, e.g. https://qontinui.io). Lives in
 * tests/spec-ci/ so the relative imports resolve identically to run-spec-ci.ts.
 *
 * NB: the smoke targets the PUBLIC PRODUCTION DOMAIN, not the resolved
 * deployment's own `*.vercel.app` URL. Those deployment URLs sit behind Vercel
 * Deployment Protection (HTTP 401 + a FedCM "Vercel authentication" wall), so
 * crawling them yields the protection page's console noise — never the real
 * app — failing every deploy. The workflow's `validate` job waits until the
 * deployment is READY and PROMOTED (resolve-prod-deployment.ts), i.e. Vercel
 * has re-pointed the prod alias to it, so the public domain serves the new code.
 *
 * Why public-routes only (not run-spec-ci.ts --base-url against prod): the
 * structural spec lane needs the build-time `window.__qontinuiSpecCi__` surface
 * (absent from the prod bundle) and a same-origin /api auth proxy + ci-bot
 * login, so a full crawl against prod is a guaranteed false-red. The
 * unauthenticated public surface renders without either, so this is the
 * prod-safe behavioral layer; deep authed verification stays at PR-time Spec CI.
 *
 * Exit codes (read by the workflow's gate + rollback steps):
 *   0 = clean
 *   1 = genuine smoke failure (a critical console error or a same-origin 5xx)
 *   2 = harness error (could not reach the target / launch failure) — must NOT
 *       trigger a rollback of a possibly-fine deploy.
 *
 * A `/play` that is missing although it is not switched off (play-live-check.ts)
 * changes none of these: the run writes `play_missing=true` and `play_why` to
 * GITHUB_OUTPUT, and the last step of the workflow's job fails for it, after the
 * authed smoke and the rollback decision.
 */
import { appendFileSync } from "node:fs";

import { chromium, type Page } from "@playwright/test";
import {
  classifyConsole,
  type ConsoleErrorEntry,
  type ConsoleLevel,
} from "./console-policy";
import {
  endOfSmoke,
  judgePlay,
  lookAtPlay,
  PLAY_HEADING,
  PLAY_ROUTE,
  type PlayLook,
  type PlaySeen,
} from "./play-live-check";
import {
  isSameOriginServerError,
  type ServerErrorEntry,
} from "./server-error-policy";

// Public routes per frontend/src/middleware.ts (PUBLIC_PATHS +
// representative PUBLIC_PREFIXES). These render without auth or the
// build-time __qontinuiSpecCi__ surface, so the smoke is meaningful
// against the real production bundle.
const PUBLIC_ROUTES = [
  "/",
  "/work",
  "/play",
  "/signup",
  "/login",
  "/privacy-extension",
  "/runner",
  "/how-it-works",
  "/terms",
];

async function main(): Promise<number> {
  const base = (process.env.SMOKE_BASE_URL || "").replace(/\/$/, "");
  if (!base) {
    process.stderr.write("[verify-deploy] no SMOKE_BASE_URL\n");
    return 2;
  }
  let baseOrigin: string;
  try {
    baseOrigin = new URL(base).origin;
  } catch {
    process.stderr.write(
      `[verify-deploy] SMOKE_BASE_URL is not a URL: ${base}\n`
    );
    return 2;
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

  // Reachability probe: if not even the root renders, that is a HARNESS
  // condition (the target is unreachable from the runner), distinct from a
  // behavioral finding. A genuine 5xx is captured by the response listener
  // above and gates as a smoke failure.
  let reachedAny = false;
  const play: PlaySeen = { status: null, hasHeading: false, isLinked: null };
  /** Opens one route; null when that failed. */
  const visit = async (route: string): Promise<PlayLook | null> => {
    currentRoute = route;
    try {
      const response = await page.goto(`${base}${route}`, {
        waitUntil: "domcontentloaded",
        timeout: 30_000,
      });
      await page.waitForTimeout(2_000);
      if (route === "/") {
        const links = page.locator(`a[href="${PLAY_ROUTE}"]`);
        play.isLinked = (await links.count()) > 0;
      }
      const hasHeading =
        route === PLAY_ROUTE &&
        (await page
          .getByRole("heading", { level: 1, name: PLAY_HEADING, exact: true })
          .isVisible());
      reachedAny = true;
      process.stderr.write(`[verify-deploy] ${route} ok\n`);
      return { status: response?.status() ?? null, hasHeading };
    } catch (e) {
      // A navigation throw on a single route is recorded but is not by itself a
      // behavioral finding (could be a transient timeout). The gate is console +
      // 5xx; total unreachability is the harness case.
      process.stderr.write(
        `[verify-deploy] ${route} NAV-FAIL: ${e instanceof Error ? e.message : String(e)}\n`
      );
      return null;
    }
  };
  for (const route of PUBLIC_ROUTES) {
    if (route === PLAY_ROUTE) {
      const look = async () =>
        (await visit(route)) ?? { status: null, hasHeading: false };
      Object.assign(play, await lookAtPlay(look));
    } else {
      await visit(route);
    }
  }

  await browser.close();

  if (!reachedAny) {
    process.stderr.write(
      "[verify-deploy] HARNESS: could not reach ANY public route on the new prod URL\n"
    );
    return 2;
  }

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

  const verdict = judgePlay(play);
  process.stderr.write(
    `[verify-deploy] ${PLAY_ROUTE} ${verdict.state.toUpperCase()}: ${verdict.why}\n`
  );

  const { code, outputs } = endOfSmoke(
    consoleErrors.length + serverErrors.length,
    verdict
  );
  if (outputs && process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, outputs);
  }
  const result = code === 0 ? "CLEAN" : "FAIL";
  process.stderr.write(
    `[verify-deploy] result: ${result} ` +
      `(${consoleErrors.length} console, ${serverErrors.length} same-origin 5xx across ` +
      `${PUBLIC_ROUTES.length} public routes)\n`
  );
  return code;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    // An unexpected throw in the harness itself is a HARNESS error (2), not a
    // behavioral finding — so it never triggers a rollback.
    process.stderr.write(
      `[verify-deploy] fatal harness error: ${err instanceof Error ? err.message : String(err)}\n`
    );
    process.exit(2);
  });
