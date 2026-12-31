/**
 * Pins the Testing Library async-util bound that src/test/setup.ts sets, and
 * the test and hook limits vitest.config.ts sets, locally and under CI.
 *
 * Without the setup.ts call, every waitFor / findBy* that does not pass its
 * own timeout gives up after the library's 1000 ms default, which a debounced
 * search plus its fetch and re-render can outlast on a contended CI runner.
 * Dropping the call from setup.ts fails this test instead of bringing that
 * flake back.
 */
import { getConfig } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { testTimeouts } from "./ciTimeouts";

describe("Testing Library async-util bound (src/test/setup.ts)", () => {
  it("gives waitFor and findBy* this run's bound instead of the 1 s default", () => {
    expect(getConfig().asyncUtilTimeout).toBe(
      testTimeouts(process.env).asyncUtilMs
    );
  });

  it("runs under the limits vitest.config.ts takes from ciTimeouts.ts", () => {
    // The config vitest resolved for this worker, command line included.
    const { config } = (
      globalThis as unknown as {
        __vitest_worker__: {
          config: { testTimeout: number; hookTimeout: number };
        };
      }
    ).__vitest_worker__;
    const { testMs } = testTimeouts(process.env);
    expect(config.testTimeout).toBe(testMs);
    expect(config.hookTimeout).toBe(testMs);
  });

  it.each([undefined, "", "false", "0"])(
    "is 5 s, and a test's limit 20 s, when CI is %j",
    (CI) => {
      expect(testTimeouts({ CI })).toEqual({
        testMs: 20_000,
        asyncUtilMs: 5_000,
      });
    }
  );

  it.each(["true", "1"])(
    "is 15 s, and a test's limit 60 s, when CI is %j",
    (CI) => {
      expect(testTimeouts({ CI })).toEqual({
        testMs: 60_000,
        asyncUtilMs: 15_000,
      });
    }
  );
});
