/** Unit tests for `capture-readiness.ts`. No Playwright: a fake clock drives the waits. */

import { afterEach, describe, expect, it } from "vitest";
import {
  assertOnRoute,
  countWithIds,
  Deadline,
  describePageRegistryTimeout,
  isOnRoute,
  isSnapshotOfRoute,
  pageRegistryCount,
  registeredIdsInside,
  relayPageCount,
  waitForQuietCount,
  within,
  type Clock,
  type RelayPageState,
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

describe("waitForQuietCount on a relay page", () => {
  const whole: RelayPageState = {
    attached: true,
    onRoute: true,
    sidebarElements: 49,
    snapshotElements: 69,
  };

  /** Wait on snapshots that follow `at(ms since start)`. */
  function waitOnRelay(at: (ms: number) => RelayPageState) {
    const clock = fakeClock();
    return waitForQuietCount({
      read: async () => at(clock.time),
      countOf: relayPageCount,
      describe: (last) => `last: ${JSON.stringify(last)}`,
      deadline: new Deadline(10_000, clock),
      clock,
    });
  }

  it("waits for sidebar elements that register after the page went quiet", async () => {
    const ready = await waitOnRelay((ms) =>
      ms < 2_500
        ? { ...whole, sidebarElements: 0, snapshotElements: 20 }
        : whole
    );
    expect(ready).toEqual(whole);
  });

  it.each([
    ["no tab answered for", { attached: false }],
    ["of another route", { onRoute: false }],
    ["without a sidebar element", { sidebarElements: 0 }],
  ])("refuses a snapshot %s", async (_, lack) => {
    await expect(waitOnRelay(() => ({ ...whole, ...lack }))).rejects.toThrow(
      /^last: /
    );
  });
});

describe("what a relay snapshot shows", () => {
  const REGISTRY = Symbol.for("@qontinui/ui-bridge/globalRegistry");
  const globals = globalThis as unknown as Record<symbol, unknown>;

  afterEach(() => {
    delete globals[REGISTRY];
    document.body.innerHTML = "";
  });

  it("does not count a sidebar the page registered after the snapshot", () => {
    document.body.innerHTML =
      '<aside data-sidebar="true"><button id="in"></button><button></button></aside><button id="out"></button>';
    const inside = () => registeredIdsInside('[data-sidebar="true"]');
    expect(inside()).toEqual([]);
    globals[REGISTRY] = {
      getAllElements: () =>
        ["in", "out"].map((id) => ({
          id,
          element: document.getElementById(id),
        })),
    };
    expect(inside()).toEqual(["in"]);
    expect(countWithIds([{ id: "out" }], inside())).toBe(0);
    expect(countWithIds([{ id: "out" }, { id: "in" }], inside())).toBe(1);
  });

  it("knows a snapshot of another page, or of none it names", () => {
    const at = (url?: string) => isSnapshotOfRoute(url, "/library");
    expect(at("http://localhost:3001/library?tab=1")).toBe(true);
    expect(at("http://localhost:3001/build/workflows")).toBe(false);
    expect(at("")).toBe(false);
    expect(at(undefined)).toBe(false);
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
