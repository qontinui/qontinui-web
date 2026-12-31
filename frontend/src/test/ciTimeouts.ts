/**
 * ciTimeouts — the suite's time limits, and whether a run gets CI's.
 *
 * A wall-clock limit measures the host as well as the code: on a loaded CI
 * host the same shard takes several times longer, and a limit sized for a
 * quiet one reds a test nobody touched. So under `CI` a test or hook gets 60 s
 * and Testing Library's async utilities 15 s; a local run keeps 20 s and 5 s,
 * so a hang is still found quickly (plan
 * `2026-12-18-web-vitest-20s-test-timeout-turns-host-load-into-a-red-and-no-ci-line-counts-it`).
 * `timeoutReporter.ts` counts what still runs past its limit.
 *
 * The vitest config bundles this module and `setup.ts` loads it in every test
 * file, so it imports nothing.
 */

/** The limits of one kind of run, in milliseconds. */
export interface TestTimeouts {
  /** vitest's `testTimeout` and `hookTimeout`. */
  readonly testMs: number;
  /** Testing Library's `asyncUtilTimeout`: `waitFor`, `findBy*`. */
  readonly asyncUtilMs: number;
}

export const LOCAL_TIMEOUTS: TestTimeouts = {
  testMs: 20_000,
  asyncUtilMs: 5_000,
};

export const CI_TIMEOUTS: TestTimeouts = {
  testMs: 60_000,
  asyncUtilMs: 15_000,
};

/** Whether `CI` is set to something other than an empty string, `false` or `0`. */
export function isCi(env: Readonly<Record<string, string | undefined>>) {
  const ci = env.CI;
  return ci !== undefined && ci !== "" && ci !== "false" && ci !== "0";
}

/** The limits a run in `env` gets. */
export function testTimeouts(
  env: Readonly<Record<string, string | undefined>>
): TestTimeouts {
  return isCi(env) ? CI_TIMEOUTS : LOCAL_TIMEOUTS;
}
