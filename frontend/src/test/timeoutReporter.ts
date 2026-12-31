/**
 * timeoutReporter — counts the tests and hooks a run lost to their time limit.
 *
 * Frontend CI prints the counts on each shard's `unit-shard:` line
 * (`scripts/verify-unit-shards.mjs`), so a red that ran out of its limit shows
 * without reading the job log. A `findBy*`, `waitFor` or `vi.waitFor` that
 * expires fails its test with an error of its own and is NOT counted, so 0
 * does not rule out host load.
 *
 * vitest's JSON report cannot supply the counts: a timeout's `stack` is the
 * placeholder `Error: STACK_TRACE_ERROR`, which the report writes in place of
 * the message, and a nested suite's hook error reaches no message field of it
 * at all. So this reads each error's `message`, never its `stack`.
 *
 * {@link timeoutRecord} is a vitest plugin (`vitest.config.ts`). As
 * `presentationReadiness()` does, it adds its reporter after the command
 * line's are resolved, so a `--reporter` flag cannot drop it. The reporter
 * writes nothing unless `VITEST_TIMEOUT_RECORD` names a file, and nothing for
 * an interrupted run, whose counts would be partial: the shard line reads an
 * absent record as `unknown`, never as 0.
 *
 * The vitest config bundles this module, so it imports only Node, types and
 * relative modules — no `@/` alias.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import type {
  Reporter,
  TestModule,
  TestRunEndReason,
  Vitest,
} from "vitest/node";
import type { VitestPlugin } from "./readinessReporter";

/** Where to write the run's {@link TimeoutRecord}; unset or empty writes none. */
export const TIMEOUT_RECORD_ENV = "VITEST_TIMEOUT_RECORD";

/** What a run writes to {@link TIMEOUT_RECORD_ENV}. */
export interface TimeoutRecord {
  /** The tests that ran past their own limit. */
  readonly test_timeouts: number;
  /** The tests, suites and files that lost a hook to its limit, each once. */
  readonly hook_timeouts: number;
  /** The files that hold them, vitest-root-relative, `/`-separated, sorted. */
  readonly files: readonly string[];
}

/** The opening of vitest's timeout message (`@vitest/runner`, `makeTimeoutError`). */
const TIMED_OUT = /^(Test|Hook) timed out in (\d+)ms/;

/** The kinds of timeout among one task's errors, each once. */
function timeoutKinds(
  errors: ReadonlyArray<{ readonly message?: string }> | undefined
): Set<string> {
  const kinds = new Set<string>();
  for (const error of errors ?? []) {
    const kind = TIMED_OUT.exec(error.message ?? "")?.[1];
    if (kind !== undefined) kinds.add(kind);
  }
  return kinds;
}

/** The run's timeouts, from its test modules. */
export function timeoutRecordOf(
  root: string,
  modules: ReadonlyArray<TestModule>
): TimeoutRecord {
  let tests = 0;
  let hooks = 0;
  const files = new Set<string>();
  for (const testModule of modules) {
    const tasks = [timeoutKinds(testModule.errors())];
    for (const suite of testModule.children.allSuites()) {
      tasks.push(timeoutKinds(suite.errors()));
    }
    for (const test of testModule.children.allTests()) {
      tasks.push(timeoutKinds(test.result().errors));
    }
    for (const kinds of tasks) {
      if (kinds.has("Test")) tests += 1;
      if (kinds.has("Hook")) hooks += 1;
      if (kinds.size > 0) {
        files.add(relative(root, testModule.moduleId).split(sep).join("/"));
      }
    }
  }
  return {
    test_timeouts: tests,
    hook_timeouts: hooks,
    files: [...files].sort(),
  };
}

export class TimeoutReporter implements Reporter {
  private root = "";

  constructor(
    private readonly env: Readonly<
      Record<string, string | undefined>
    > = process.env
  ) {}

  onInit(vitest: Vitest): void {
    this.root = vitest.config.root;
  }

  onTestRunEnd(
    testModules: ReadonlyArray<TestModule>,
    _unhandledErrors: ReadonlyArray<unknown>,
    reason: TestRunEndReason
  ): void {
    const path = this.env[TIMEOUT_RECORD_ENV];
    if (path === undefined || path === "" || reason === "interrupted") return;
    const target = resolve(path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(
      target,
      `${JSON.stringify(timeoutRecordOf(this.root, testModules))}\n`
    );
  }
}

/** The vitest plugin that adds the timeout reporter to every run of this config. */
export function timeoutRecord(): VitestPlugin {
  return {
    name: "qontinui:timeout-record",
    configureVitest({ vitest }) {
      vitest.config.reporters.push(new TimeoutReporter());
    },
  };
}
