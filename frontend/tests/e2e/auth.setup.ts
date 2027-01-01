/**
 * Authentication setup for Playwright tests.
 *
 * Two auth lanes, tried in order (mirrors the Spec-CI executor's
 * `seedAuth` in tests/spec-ci/run-spec-ci.ts so the two harnesses share ONE
 * canonical auth contract):
 *
 *   1. HERMETIC INJECTED TOKEN (preferred when present) — `QONTINUI_TEST_ID_TOKEN`
 *      carries a pre-minted id token signed by a RUN-LOCAL issuer
 *      (backend/scripts/spec_ci_local_idp.py); the run-local backend's Cognito
 *      verifier is pointed at that issuer (COGNITO_ISSUER) and JIT-provisions
 *      the ci-bot `auth.users` row on the token's first authenticated request.
 *      No real Cognito, no shared account, no network beyond localhost. This is
 *      what the style-gate workflow (.github/workflows/style-gate.yml) uses so
 *      the captured routes render the REAL authed app against the local stack —
 *      a real-Cognito token's `iss` would NOT be trusted by the local backend,
 *      so without this lane every authed route bounced to /login (the original
 *      "the gate audits the login page" P0).
 *
 *   2. REAL COGNITO (fallback) — mints a Cognito id token for the ci-bot
 *      account via the public USER_PASSWORD_AUTH InitiateAuth API. Used by the
 *      nightly Frontend-E2E suite when it runs against a backend that trusts
 *      real Cognito. Credentials come from the environment:
 *      - QONTINUI_TEST_AUTO_LOGIN_EMAIL / QONTINUI_TEST_AUTO_LOGIN_PASSWORD, or
 *      - PLAYWRIGHT_TEST_USERNAME / PLAYWRIGHT_TEST_PASSWORD.
 *
 * Both lanes seed the SAME browser state: the `access_token` cookie (the
 * backend's CookieOrBearer scheme routes it to the verifier by `iss`) + the
 * client-side `is_authenticated` flag the route guard reads, then storageState
 * is persisted for the authed projects. There is NO local-password form
 * fallback — the app no longer has a password form to drive (legacy-auth
 * teardown T3).
 */

import { test as setup, type BrowserContext, type Page } from "@playwright/test";
import { STORAGE_STATE_PATH } from "./auth.constants";

/**
 * Where the seeded session is hydrated. NOT a reload of `/`: an authenticated
 * load of `/` is soft-redirected by `SignedInRedirect` to the signed-in home,
 * and that soft navigation off a marketing entry path makes
 * `MarketingAnalytics` (its D5 exit guard) call `window.location.reload()`,
 * which races `page.reload()`'s wait for "load" and aborts it with
 * `net::ERR_ABORTED; maybe frame was detached?`. Entering the signed-in home
 * directly is a document entered on a non-marketing path, so nothing reloads
 * it. Any authenticated, non-marketing path works; this is the one `/` would
 * have forwarded to (`SIGNED_IN_HOME` in `src/app/_landing/signed-in-redirect.tsx`).
 */
const HYDRATE_PATH = "/admin/coord";

/**
 * Replaces the old `waitForTimeout(1000)` after the authenticated hydrate
 * (plan 2026-09-05-web-e2e-fixed-sleeps-red-main-one-test-at-a-time).
 */
const HYDRATE_TIMEOUT = 5000;

/**
 * Let HYDRATE_PATH's own fetches finish before storageState is captured. A 403
 * among them makes the http client clear the auth markers and hard-navigate to
 * /login (http-client.ts maybeHandleAuthRejection); capturing while they are in
 * flight would race that. Bounded and tolerated: a page that never goes idle
 * (polling, websockets) must not fail the setup project, which every browser
 * project depends on.
 */
async function settleHydration(page: Page): Promise<void> {
  await page
    .waitForLoadState("networkidle", { timeout: HYDRATE_TIMEOUT })
    .catch(() =>
      console.warn("[Auth Setup] network did not idle; capturing storageState anyway"),
    );
}

/**
 * Read the app's origin off `/`, then leave the app before any auth is seeded.
 *
 * `/` must not still be loaded when the `access_token` cookie is added. Its
 * AuthProvider restores a session from the cookie alone (auth-context.tsx
 * `checkAuth`, "Cookie-based session restore"), so a probe that goes out after
 * the cookie lands signs `/` in. `SignedInRedirect` then soft-navigates it to
 * HYDRATE_PATH and `MarketingAnalytics` reloads that document, which can
 * interrupt our own `goto(HYDRATE_PATH)` ("interrupted by another navigation")
 * and skip every project that depends on this setup.
 */
async function resolveOriginAndLeave(page: Page): Promise<string> {
  await page.goto("/");
  const origin = new URL(page.url()).origin;
  await page.goto("about:blank");
  return origin;
}

// Cognito CI app client — see `frontend/tests/spec-ci/run-spec-ci.ts`. The id
// is a public app-client id (USER_PASSWORD_AUTH, no secret), not a secret.
const COGNITO_CI_CLIENT_ID =
  process.env.QONTINUI_COGNITO_CI_CLIENT_ID || "tb0epbojige1900ipu6q80j6b";
const COGNITO_REGION = process.env.QONTINUI_COGNITO_REGION || "us-east-1";

/**
 * Mint a Cognito id token via the public InitiateAuth API
 * (USER_PASSWORD_AUTH, no secret → unauthenticated POST). Returns null on any
 * failure.
 */
async function mintCognitoIdToken(
  username: string,
  password: string,
): Promise<string | null> {
  try {
    const resp = await fetch(`https://cognito-idp.${COGNITO_REGION}.amazonaws.com/`, {
      method: "POST",
      // Bound the call. A bare fetch has NO timeout (undici defaults to 300 s),
      // and this runs inside the `setup` project's own test budget — which every
      // browser project depends on, so an unbounded hang here does not fail one
      // test, it skips the suite. Bounded, not eliminated: on this lane the
      // serial worst case is 15 s here + ~40 s below = 55 s, still over the 45 s
      // production budget. CI takes the storage-state lane, not this one.
      signal: AbortSignal.timeout(15_000),
      headers: {
        "Content-Type": "application/x-amz-json-1.1",
        "X-Amz-Target": "AWSCognitoIdentityProviderService.InitiateAuth",
      },
      body: JSON.stringify({
        AuthFlow: "USER_PASSWORD_AUTH",
        ClientId: COGNITO_CI_CLIENT_ID,
        AuthParameters: { USERNAME: username, PASSWORD: password },
      }),
    });
    if (!resp.ok) {
      console.warn(`[Auth Setup] Cognito InitiateAuth http_${resp.status}`);
      return null;
    }
    const body = (await resp.json()) as {
      AuthenticationResult?: { IdToken?: string };
    };
    return body.AuthenticationResult?.IdToken ?? null;
  } catch (e) {
    console.warn(
      `[Auth Setup] Cognito InitiateAuth error: ${e instanceof Error ? e.message : String(e)}`,
    );
    return null;
  }
}

/**
 * Seed an id token as the browser's auth state and VERIFY it actually
 * authenticates before persisting storageState.
 *
 * Mirrors run-spec-ci.ts's seed+probe: the token goes on the `access_token`
 * cookie (backend's CookieOrBearer reads it and routes to the verifier by
 * `iss`); the `is_authenticated` localStorage flag is what the client route
 * guard reads to render a protected route instead of redirecting to /login. We
 * then probe a real authed endpoint — a rejected token (wrong issuer / not yet
 * provisioned) must FAIL here loudly, not silently produce an unauthenticated
 * storageState that makes every captured route render the /login screen (the P0
 * "the gate audits the login page" failure).
 *
 * Returns null on a verified-authed seed, or the probe's HTTP status when it
 * was not 2xx, so the caller can report what the backend actually answered.
 * Throws only on unexpected errors.
 */
async function seedAndVerifyToken(
  page: Page,
  context: BrowserContext,
  idToken: string,
  lane: string,
): Promise<number | null> {
  const origin = await resolveOriginAndLeave(page);

  await context.addCookies([
    { name: "access_token", value: idToken, url: origin },
  ]);

  // Verify the token authenticates against a real authed endpoint via the
  // same-origin proxy (the cookie lives on the frontend origin; every API call
  // goes through the Next /api proxy). `/api/v1/auth/users/me` JIT-provisions
  // the user on first call in the hermetic lane, so this probe both verifies
  // AND triggers provisioning.
  // Explicit timeout. APIRequestContext defaults to 30 s, which used to sit
  // comfortably inside a 60 s test budget and no longer does: the
  // production-build budget is 45 s (playwright.config.ts TEST_TIMEOUT_MS). An
  // inherited 30 s would leave this probe's own diagnostic competing with the
  // test deadline instead of reporting the failure.
  const probe = await context.request.get(`${origin}/api/v1/auth/users/me`, {
    timeout: 10_000,
  });
  if (!probe.ok()) {
    console.warn(
      `[Auth Setup] ${lane} token failed the probe ` +
        `GET /api/v1/auth/users/me -> http_${probe.status()}.`,
    );
    // Clear the bad cookie so the next lane (or the storageState) is clean.
    await context.clearCookies();
    return probe.status();
  }

  // Seed the client-side auth markers the route guard reads. CRITICAL: both
  // are required for the browser app session to render (not just the API).
  //   - `is_authenticated` — AuthProvider.checkAuth's fast-path flag
  //     (token-storage.ts `isAuthenticated()`).
  //   - `token_expiry` (FUTURE) — without it `isAccessTokenExpired()` returns
  //     true, so checkAuth tries `refreshAccessToken()`; in same-origin local
  //     mode there is no refresh cookie (we only seeded `access_token`), so the
  //     refresh fails -> logout -> AppAuthGate redirects to /login (the exact
  //     bounce that made the capture audit the login page). With a future
  //     expiry, checkAuth skips refresh and calls `getCurrentUser()` directly,
  //     which authenticates via the `access_token` cookie. Mirrors the proven
  //     recipe in tests/spec-ci/run-spec-ci.ts.
  await page.addInitScript(() => {
    try {
      window.localStorage.setItem("is_authenticated", "true");
      window.localStorage.setItem(
        "token_expiry",
        (Date.now() + 3600 * 1000).toString(),
      );
    } catch {
      // localStorage unavailable — best effort.
    }
  });
  // Loading HYDRATE_PATH hydrates authenticated: checkAuth's `getCurrentUser()`
  // round-trip (GET /api/v1/auth/users/me) is what the state used to be given a
  // fixed second for. Register the wait before navigating so it cannot be
  // missed; tolerated, since the probe above already verified the token.
  const meRoundTrip = page
    .waitForResponse((r) => r.url().includes("/api/v1/auth/users/me"), {
      timeout: HYDRATE_TIMEOUT,
    })
    .catch(() => null);
  await page.goto(HYDRATE_PATH);
  await page.waitForLoadState("domcontentloaded");
  await meRoundTrip;
  await settleHydration(page);

  await page.context().storageState({ path: STORAGE_STATE_PATH });
  console.log(
    `[Auth Setup] Authentication state (${lane}) saved to ${STORAGE_STATE_PATH}`,
  );
  return null;
}

/** Where to look for the cause of a non-2xx probe, by HTTP status. */
function probeFailureAdvice(status: number): string {
  if (status === 401) {
    return (
      "The backend refused the token: check that COGNITO_ISSUER points at the " +
      "run-local JWKS server, COGNITO_ALLOWED_AUDIENCES matches the token's " +
      "`aud`, and the JWKS server is serving .well-known/jwks.json. If those " +
      "are right, read the backend log for why the claims were refused."
    );
  }
  if (status >= 500) {
    return (
      "The backend, or the Next proxy in front of it, failed, which says " +
      "nothing about the token: check that the backend is up and BACKEND_URL " +
      "is set, then read the backend log for a traceback."
    );
  }
  return "Read the backend log for this request.";
}

setup("authenticate", async ({ page, context }) => {
  // ── Lane 1: hermetic injected token (preferred when present) ──────────────
  // The style-gate + Spec-CI workflows mint a run-local RS256 id token
  // (backend/scripts/spec_ci_local_idp.py) and export it here. The run-local
  // backend trusts that issuer (COGNITO_ISSUER) and JIT-provisions the user on
  // the probe below — no real Cognito, no create_admin.py seed step.
  const injected = process.env.QONTINUI_TEST_ID_TOKEN;
  if (injected) {
    console.log("[Auth Setup] Using hermetic injected id token");
    const failedStatus = await seedAndVerifyToken(
      page,
      context,
      injected,
      "injected",
    );
    if (failedStatus === null) {
      return;
    }
    // A failed INJECTED token means the hermetic stack is broken — falling
    // through to real Cognito would only mask it. Fail loudly.
    throw new Error(
      "[Auth Setup] QONTINUI_TEST_ID_TOKEN was set but the probe GET " +
        `/api/v1/auth/users/me answered http_${failedStatus}. ` +
        `${probeFailureAdvice(failedStatus)} NOT falling back to real ` +
        "Cognito — that would mask a broken hermetic auth wiring.",
    );
  }

  // ── Lane 2: real Cognito (fallback) ───────────────────────────────────────
  const username =
    process.env.QONTINUI_TEST_AUTO_LOGIN_EMAIL ||
    process.env.PLAYWRIGHT_TEST_USERNAME;
  const password =
    process.env.QONTINUI_TEST_AUTO_LOGIN_PASSWORD ||
    process.env.PLAYWRIGHT_TEST_PASSWORD;

  if (!username || !password) {
    throw new Error(
      "[Auth Setup] No auth lane available. Set QONTINUI_TEST_ID_TOKEN (hermetic " +
        "injected lane) OR QONTINUI_TEST_AUTO_LOGIN_EMAIL/_PASSWORD " +
        "(or PLAYWRIGHT_TEST_USERNAME/_PASSWORD) for the real-Cognito lane. Local " +
        "password login was removed in the Cognito legacy-auth teardown — there " +
        "is no UI-form fallback.",
    );
  }

  const idToken = await mintCognitoIdToken(username, password);
  if (!idToken) {
    throw new Error(
      "[Auth Setup] Cognito InitiateAuth failed — cannot authenticate. There is no " +
        "local-password fallback after the legacy-auth teardown. Check the CI client id, " +
        "region, and that the credentials are a valid Cognito user.",
    );
  }

  console.log(`[Auth Setup] Cognito login as: ${username}`);
  const origin = await resolveOriginAndLeave(page);
  // Seed the access_token cookie (backend routes it to the Cognito verifier by
  // `iss`) + the client-side `is_authenticated` flag the route guard reads,
  // then load HYDRATE_PATH so the app hydrates authenticated.
  await context.addCookies([
    { name: "access_token", value: idToken, url: origin },
  ]);
  // `token_expiry` too, for the reason `seedAndVerifyToken` gives: without it
  // checkAuth takes the refresh path, which fails with no refresh cookie.
  await page.addInitScript(() => {
    window.localStorage.setItem("is_authenticated", "true");
    window.localStorage.setItem(
      "token_expiry",
      (Date.now() + 3600 * 1000).toString(),
    );
  });
  // Same hydration round-trip as `seedAndVerifyToken`, tolerated.
  const meRoundTrip = page
    .waitForResponse((r) => r.url().includes("/api/v1/auth/users/me"), {
      timeout: HYDRATE_TIMEOUT,
    })
    .catch(() => null);
  await page.goto(HYDRATE_PATH);
  await page.waitForLoadState("domcontentloaded");
  await meRoundTrip;
  await settleHydration(page);

  await page.context().storageState({ path: STORAGE_STATE_PATH });
  console.log(
    `[Auth Setup] Authentication state (Cognito) saved to ${STORAGE_STATE_PATH}`,
  );
});
