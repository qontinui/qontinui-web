/** Unit tests for `capture-readiness.ts`. No Playwright: a fake clock drives the waits. */

import { describe, expect, it } from "vitest";
import {
  assertOnRoute,
  Deadline,
  describePageRegistryTimeout,
  isOnRoute,
  pageRegistryCount,
  waitForQuietCount,
  within,
  type Clock,
  type RegistryReading,
} from "./capture-readiness";

function fakeClock(): Clock & { time: number } {
  return {
    time: 0,
    now() {
      return this.time;
    },
    async sleep(ms) {
      this.time += ms;
    },
  };
}

/** Wait on a page whose registries follow `at(ms since start)`. */
function waitOn(at: (ms: number) => RegistryReading, budgetMs = 10_000) {
  const clock = fakeClock();
  const result = waitForQuietCount({
    read: async () => at(clock.time),
    countOf: pageRegistryCount,
    describe: (reading) => describePageRegistryTimeout("login", reading),
    deadline: new Deadline(budgetMs, clock),
    quietMs: 1_000,
    clock,
  });
  return { clock, result };
}

const injectedOnly: RegistryReading = {
  pageRegistryIsGlobal: false,
  globalCount: 44,
  injectedCount: 23,
};
const page = (globalCount: number): RegistryReading => ({
  pageRegistryIsGlobal: true,
  globalCount,
  injectedCount: 23,
});

describe("waitForQuietCount on the page's registry", () => {
  it("waits through the injected registry and the empty page registry", async () => {
    const { clock, result } = waitOn((ms) =>
      ms < 2_000 ? injectedOnly : ms < 3_000 ? page(0) : page(44)
    );
    expect(await result).toEqual(page(44));
    expect(clock.time).toBeGreaterThanOrEqual(4_000);
  });

  it("refuses a page registry that stays empty", async () => {
    const { result } = waitOn(() => page(0));
    await expect(result).rejects.toThrow(
      /own registry was global.*global registry 0, injected registry 23/
    );
  });

  it("never falls back to the injected registry", async () => {
    const { result } = waitOn(() => injectedOnly);
    await expect(result).rejects.toThrow(/never became global/);
  });

  it("restarts the quiet window when the count changes", async () => {
    const { clock, result } = waitOn((ms) => page(ms < 750 ? 17 : 63));
    expect((await result).globalCount).toBe(63);
    expect(clock.time).toBeGreaterThanOrEqual(1_750);
  });

  it("refuses a count that never stops changing", async () => {
    const { result } = waitOn((ms) => page(1 + ms));
    await expect(result).rejects.toThrow(/stable, non-zero/);
  });

  it("reports its own error when a read never answers", async () => {
    const result = waitForQuietCount<RegistryReading>({
      read: () => new Promise(() => {}),
      countOf: pageRegistryCount,
      describe: (reading) => describePageRegistryTimeout("login", reading),
      deadline: new Deadline(20),
    });
    await expect(result).rejects.toThrow(/could not be read/);
  });

  it("names the last state it read, not the read the deadline cut off", async () => {
    const result = waitForQuietCount<RegistryReading>({
      read: () =>
        new Promise((resolve) => setTimeout(() => resolve(injectedOnly), 20)),
      countOf: pageRegistryCount,
      describe: (reading) => describePageRegistryTimeout("login", reading),
      deadline: new Deadline(300),
    });
    await expect(result).rejects.toThrow(/never became global/);
  });

  it("reads again after a navigation tore the page down", async () => {
    const clock = fakeClock();
    const reading = await waitForQuietCount<RegistryReading>({
      read: async () => (clock.time < 500 ? null : page(44)),
      countOf: pageRegistryCount,
      describe: (last) => describePageRegistryTimeout("login", last),
      deadline: new Deadline(10_000, clock),
      clock,
    });
    expect(reading).toEqual(page(44));
  });
});

describe("within", () => {
  it("returns the result, or null when it takes too long", async () => {
    expect(await within(Promise.resolve(7), 1_000)).toBe(7);
    expect(await within(new Promise(() => {}), 10)).toBeNull();
  });
});

describe("Deadline", () => {
  it("never reports 0 ms left", () => {
    const clock = fakeClock();
    const deadline = new Deadline(100, clock);
    clock.time = 500;
    expect(deadline.remaining()).toBe(1);
    expect(deadline.expired()).toBe(true);
  });
});

describe("the route check", () => {
  const login = { id: "login", path: "/login" };

  it("refuses a capture that landed on another path", () => {
    expect(() =>
      assertOnRoute(
        login,
        "http://localhost:3001/admin/coord",
        "after the frame"
      )
    ).toThrow(/"login" \(\/login\) was on \/admin\/coord after the frame/);
  });

  it("refuses a path that only ends with the route's path", () => {
    expect(isOnRoute("http://localhost:3001/admin/login", "/login")).toBe(
      false
    );
  });

  it("accepts the route with a query, a hash or a trailing slash", () => {
    for (const url of ["/login", "/login/", "/login?next=%2Flibrary#top"]) {
      expect(isOnRoute(`http://localhost:3001${url}`, "/login")).toBe(true);
    }
  });
});
