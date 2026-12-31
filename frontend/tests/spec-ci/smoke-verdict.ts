/**
 * How the post-deploy smokes (verify-deploy-smoke.ts,
 * verify-deploy-authed-smoke.ts) load a route and state their verdict.
 *
 * A finding rolls production back, so it has to be something the smoke SAW. A
 * route it never loaded is not a finding, and not a pass either: it is
 * `harness`, "the smoke could not say".
 */
import type { Page } from "@playwright/test";

export type Verdict = "clean" | "finding" | "harness";

/**
 * The last line a smoke writes to stdout is this marker and its verdict.
 * scripts/post-deploy-smoke.sh believes an exit code only when the marker agrees
 * with it: node exits 1, a finding's code, when a script fails to import.
 */
export const RESULT_MARKER = "SMOKE-RESULT";

const EXIT_CODES: Record<Verdict, number> = {
  clean: 0,
  finding: 1,
  harness: 2,
};

export type RouteLoad =
  | { kind: "loaded" }
  | { kind: "not-found" }
  | { kind: "not-loaded"; reason: string };

async function loadOnce(
  page: Pick<Page, "goto">,
  url: string
): Promise<RouteLoad> {
  let status: number | undefined;
  try {
    const response = await page.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    });
    status = response?.status();
  } catch (e) {
    return {
      kind: "not-loaded",
      reason: e instanceof Error ? e.message : String(e),
    };
  }
  if (status === 404) return { kind: "not-found" };
  // A refusal, such as an edge challenge or a rate limit, is not the app's page.
  // A 5xx is loaded: the smoke's response listener has recorded it.
  if (status === undefined || (status >= 400 && status < 500))
    return { kind: "not-loaded", reason: `HTTP ${status ?? "no response"}` };
  return { kind: "loaded" };
}

/**
 * Load a route, trying once more when it did not load. `beforeRetry` drops what
 * the failed attempt recorded, so a page cut short is not read as a broken one.
 */
export async function loadRoute(
  page: Pick<Page, "goto">,
  url: string,
  beforeRetry: () => void
): Promise<RouteLoad> {
  const first = await loadOnce(page, url);
  if (first.kind !== "not-loaded") return first;
  beforeRetry();
  return loadOnce(page, url);
}

/** What was seen decides first; a route never checked can only withhold a pass. */
export function verdictOf(findings: number, uncheckedRoutes: number): Verdict {
  if (findings > 0) return "finding";
  return uncheckedRoutes > 0 ? "harness" : "clean";
}

/** Run a smoke, print its marker, and exit with its code. A throw is `harness`. */
export function runSmoke(tag: string, smoke: () => Promise<Verdict>): void {
  smoke()
    .catch((err): Verdict => {
      process.stderr.write(
        `[${tag}] fatal harness error: ${err instanceof Error ? err.message : String(err)}\n`
      );
      return "harness";
    })
    .then((verdict) => {
      process.stdout.write(`${RESULT_MARKER} ${verdict}\n`, () =>
        process.exit(EXIT_CODES[verdict])
      );
    });
}
