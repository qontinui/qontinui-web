/**
 * The run's timeout record (`timeoutReporter.ts`), read back from the
 * INSTALLED vitest run over a scratch suite whose tests and hooks overrun a
 * 50 ms limit: the matcher keys on vitest's own message, so an upgrade that
 * rewords it reds this test instead of leaving every CI shard line at 0.
 */

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TestModule, Vitest, VitestPluginContext } from "vitest/node";
import {
  TIMEOUT_RECORD_ENV,
  TimeoutReporter,
  timeoutRecord,
} from "./timeoutReporter";

const FRONTEND = join(__dirname, "..", "..");
const VITEST = join(FRONTEND, "node_modules", "vitest", "vitest.mjs");

/**
 * A body and its 50 ms limit: it overruns that, and ends by itself. The limit
 * is on these alone, so a stalled host cannot time out the scratch suite's
 * other tests.
 */
const OVERRUN = "() => new Promise((done) => setTimeout(done, 400)), 50";

/** Each scratch run starts a whole vitest, which is slow on a loaded host. */
const SPAWN_LIMIT_MS = 120_000;

const SUITE: Readonly<Record<string, string>> = {
  "tests/test-and-each.test.js": `
    it("overruns", ${OVERRUN});
    it("fails an assertion", () => { expect(1).toBe(2); });
    it("passes", () => {});
    describe("before each", () => {
      beforeEach(${OVERRUN});
      it("loses its hook", () => {});
    });
  `,
  "tests/file-hook.test.js": `
    beforeAll(${OVERRUN});
    it("never runs", () => {});
  `,
  "tests/nested-hook.test.js": `
    describe("outer", () => {
      describe("inner", () => {
        beforeAll(${OVERRUN});
        it("never runs", () => {});
      });
    });
  `,
  "tests/clean.test.js": `it("passes", () => {});`,
};

let dir = "";

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "timeout-reporter-")));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Run the scratch suite's `files` in the installed vitest, with `env` added. */
function runSuite(
  files: readonly string[],
  env: Readonly<Record<string, string>>
) {
  mkdirSync(join(dir, "tests"));
  for (const file of files) writeFileSync(join(dir, file), SUITE[file] ?? "");
  const reporter = JSON.stringify(join(__dirname, "timeoutReporter.ts"));
  writeFileSync(
    join(dir, "vitest.config.mjs"),
    `import { timeoutRecord } from ${reporter};
    export default {
      plugins: [timeoutRecord()],
      test: { globals: true, maxWorkers: 1 },
    };`
  );
  // This worker's own vitest variables, and in CI the shard's record path,
  // must not reach the inner run.
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("VITEST"))
  );
  // `--reporter` replaces the configured list, as CI's command line does.
  return spawnSync(
    process.execPath,
    [VITEST, "run", "--root", dir, "--reporter=json"],
    {
      cwd: dir,
      env: { ...inherited, ...env },
      encoding: "utf8",
      // spawnSync blocks this worker, so the test's own limit cannot fire.
      timeout: SPAWN_LIMIT_MS - 10_000,
      killSignal: "SIGKILL",
    }
  );
}

describe("timeoutRecord(), in the installed vitest", () => {
  it(
    "counts a test's timeout and each hook's, and no other failure",
    () => {
      const path = join(dir, "out", "timeouts.json");
      const run = runSuite(Object.keys(SUITE), { [TIMEOUT_RECORD_ENV]: path });
      expect(run.status, run.error?.message ?? run.stderr).toBe(1);
      expect(existsSync(path), `${run.stdout}\n${run.stderr}`).toBe(true);
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
        test_timeouts: 1,
        hook_timeouts: 3,
        files: [
          "tests/file-hook.test.js",
          "tests/nested-hook.test.js",
          "tests/test-and-each.test.js",
        ],
      });
    },
    SPAWN_LIMIT_MS
  );

  it(
    "records zeros for a run that lost nothing",
    () => {
      const path = join(dir, "timeouts.json");
      const run = runSuite(["tests/clean.test.js"], {
        [TIMEOUT_RECORD_ENV]: path,
      });
      expect(run.status, run.error?.message ?? run.stderr).toBe(0);
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
        test_timeouts: 0,
        hook_timeouts: 0,
        files: [],
      });
    },
    SPAWN_LIMIT_MS
  );
});

describe("TimeoutReporter", () => {
  /** A module of one test that failed with `messages`. */
  const moduleOf = (...messages: string[]) =>
    ({
      moduleId: join("/root", "src", "a.test.ts"),
      errors: () => [],
      children: {
        *allSuites() {},
        *allTests() {
          yield {
            result: () => ({
              state: "failed",
              errors: messages.map((message) => ({
                message,
                stack: "Error: STACK_TRACE_ERROR",
              })),
            }),
          };
        },
      },
    }) as unknown as TestModule;

  const reporterFor = (env: Record<string, string>) => {
    const reporter = new TimeoutReporter(env);
    reporter.onInit({ config: { root: "/root" } } as unknown as Vitest);
    return reporter;
  };

  it("counts a test once per kind, however many errors it carries", () => {
    const path = join(dir, "timeouts.json");
    reporterFor({ [TIMEOUT_RECORD_ENV]: path }).onTestRunEnd(
      [
        moduleOf(
          "Test timed out in 50ms.\nIf this is a long-running test",
          "Test timed out in 50ms.",
          "Hook timed out in 50ms.",
          "expected 'Test timed out in 50ms' to be ''"
        ),
      ],
      [],
      "failed"
    );
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      test_timeouts: 1,
      hook_timeouts: 1,
      files: ["src/a.test.ts"],
    });
  });

  it("writes nothing for an interrupted run, whose counts would be partial", () => {
    const path = join(dir, "timeouts.json");
    reporterFor({ [TIMEOUT_RECORD_ENV]: path }).onTestRunEnd(
      [moduleOf("Test timed out in 50ms.")],
      [],
      "interrupted"
    );
    expect(existsSync(path)).toBe(false);
  });

  it.each([{}, { [TIMEOUT_RECORD_ENV]: "" }])(
    "writes nothing when no record is asked for: %j",
    (env) => {
      const errors = vi.fn(() => []);
      reporterFor(env).onTestRunEnd(
        [{ ...moduleOf(), errors } as unknown as TestModule],
        [],
        "passed"
      );
      expect(errors).not.toHaveBeenCalled();
    }
  );

  it("is added after the command line's reporters are resolved", () => {
    const reporters: unknown[] = ["json"];
    timeoutRecord().configureVitest({
      vitest: { config: { reporters } },
    } as unknown as VitestPluginContext);
    expect(reporters).toEqual(["json", expect.any(TimeoutReporter)]);
  });
});
