/**
 * Pins the Testing Library async-util bound that src/test/setup.ts sets.
 *
 * Without the setup.ts call, every waitFor / findBy* that does not pass its
 * own timeout gives up after the library's 1000 ms default, which a debounced
 * search plus its fetch and re-render can outlast on a contended CI runner.
 * Dropping the call from setup.ts fails this test instead of bringing that
 * flake back.
 */
import { getConfig } from "@testing-library/react";
import { describe, expect, it } from "vitest";

describe("Testing Library async-util bound (src/test/setup.ts)", () => {
  it("gives waitFor and findBy* 5 s instead of the 1 s default", () => {
    expect(getConfig().asyncUtilTimeout).toBe(5000);
  });
});
