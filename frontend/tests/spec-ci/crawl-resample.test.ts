import { describe, expect, it } from "vitest";
import {
  MAX_RESAMPLED_ROUTES,
  RESAMPLE_MAX_TOTAL_MS,
  RESAMPLE_MIN_SEPARATION_MS,
  budgetRemainingMs,
  classifyNavError,
  foldResample,
  healthGateMessage,
  isGatewayClass,
  isResampleEligible,
  routeFindings,
  runResamplePass,
  selectForResample,
  separationWaitMs,
  stallRun,
  summarizeResample,
  type ResampleVisit,
} from "./crawl-resample";

/**
 * The re-sample decides whether a crawl navigation timeout gates, so every
 * rule is tested in the direction that would let a real failure through: a
 * route that fails twice still gates, ineligible failures gate on the first
 * visit, the cap and the budget hold, and the separation is never skipped.
 */

const T0 = Date.parse("2026-12-04T22:30:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

function visit(
  route: string,
  over: Partial<ResampleVisit> = {}
): ResampleVisit {
  return {
    route,
    navErrorKind: null,
    sessionLost: false,
    navFailWaived: false,
    healthFail: false,
    consoleErrors: [],
    serverErrors: [],
    unwaivedConsoleErrors: [],
    unwaivedServerErrors: [],
    error: null,
    durationMs: 2_300,
    startedAt: iso(T0),
    endedAt: iso(T0 + 2_300),
    ...over,
  };
}

/** A first-pass navigation timeout, as visitCrawlRoute records one. */
function timeout(route: string, endedAtMs = T0 + 60_000): ResampleVisit {
  return visit(route, {
    navErrorKind: "timeout",
    healthFail: true,
    error: "page.goto: Timeout 60000ms exceeded.",
    durationMs: 60_000,
    startedAt: iso(endedAtMs - 60_000),
    endedAt: iso(endedAtMs),
  });
}

/** A fake clock + sleep + revisit, so the pass runs synchronously in time. */
function harness(
  second: (first: ResampleVisit) => ResampleVisit,
  revisitCostMs = 2_000,
  startAt = T0 + 600_000
) {
  let clock = startAt;
  const sleeps: number[] = [];
  const revisited: string[] = [];
  return {
    sleeps,
    revisited,
    deps: {
      now: () => clock,
      sleep: async (ms: number) => {
        sleeps.push(ms);
        clock += ms;
      },
      revisit: async (first: ResampleVisit) => {
        revisited.push(first.route);
        const startedAt = clock;
        clock += revisitCostMs;
        return {
          ...second(first),
          startedAt: iso(startedAt),
          endedAt: iso(clock),
        };
      },
    },
  };
}

const gatingFindings = (r: ResampleVisit) => routeFindings(r).total;

const loads = (first: ResampleVisit) => visit(first.route);
const timesOutAgain = (first: ResampleVisit) => timeout(first.route);

describe("constants", () => {
  it("are the plan's literal values", () => {
    expect(RESAMPLE_MIN_SEPARATION_MS).toBe(180_000);
    expect(MAX_RESAMPLED_ROUTES).toBe(10);
    expect(RESAMPLE_MAX_TOTAL_MS).toBe(600_000);
  });
});

describe("fold (D3)", () => {
  it("a route that times out twice still fails health and counts as gating", async () => {
    const h = harness(timesOutAgain);
    const { results } = await runResamplePass([timeout("/plans")], h.deps);
    const r = results[0]!;
    expect(r.resampled).toBe(true);
    expect(r.healthFail).toBe(true);
    expect(gatingFindings(r)).toBe(1);
    expect(r.attempts).toHaveLength(2);
    expect(healthGateMessage(r)).toMatch(
      /^navigation failed on both attempts \(/
    );
  });

  it("a route that times out once and then loads is cleared, with both attempts recorded", async () => {
    const h = harness(loads);
    const first = timeout("/plan-library");
    const { results } = await runResamplePass([first], h.deps);
    const r = results[0]!;
    expect(r.resampled).toBe(true);
    expect(r.healthFail).toBe(false);
    expect(gatingFindings(r)).toBe(0);
    expect(r.attempts).toHaveLength(2);
    expect(r.attempts![0]).toEqual(first);
    expect(r.attempts![1]!.navErrorKind).toBeNull();
  });

  it("a re-visit that loads but logs an unwaived console error gates on that error", () => {
    const consoleError = { level: "error", text: "TypeError: x is undefined" };
    const r = foldResample(
      timeout("/admin/coord/releases"),
      visit("/admin/coord/releases", { unwaivedConsoleErrors: [consoleError] })
    );
    expect(r.healthFail).toBe(false);
    expect(r.unwaivedConsoleErrors).toEqual([consoleError]);
    expect(gatingFindings(r)).toBe(1);
  });

  it("a first visit that caught an unwaived console error and timed out still gates when the re-visit is clean", async () => {
    const consoleError = { level: "error", text: "TypeError: x is undefined" };
    const first = {
      ...timeout("/plans"),
      consoleErrors: [consoleError],
      unwaivedConsoleErrors: [consoleError],
    };
    const h = harness(loads);
    const { results } = await runResamplePass([first], h.deps);
    const r = results[0]!;
    expect(r.resampled).toBe(true);
    expect(r.healthFail).toBe(false);
    expect(r.unwaivedConsoleErrors).toEqual([consoleError]);
    expect(gatingFindings(r)).toBe(1);
  });

  it("keeps both attempts' server findings, raw and unwaived, each exactly once", () => {
    const s1 = { method: "GET", status: 500, url: "/api/a" };
    const s2 = { method: "GET", status: 503, url: "/api/b" };
    const waivedOnly = { method: "GET", status: 500, url: "/coord-api/x" };
    const r = foldResample(
      {
        ...timeout("/plans"),
        serverErrors: [s1, waivedOnly],
        unwaivedServerErrors: [s1],
      },
      visit("/plans", { serverErrors: [s2], unwaivedServerErrors: [s2] })
    );
    expect(r.serverErrors).toEqual([s1, waivedOnly, s2]);
    expect(r.unwaivedServerErrors).toEqual([s1, s2]);
    expect(routeFindings(r)).toEqual({
      console: 0,
      server: 2,
      health: 0,
      total: 2,
    });
  });

  it("keeps both attempts' console findings, raw and unwaived, each exactly once", () => {
    const c1 = { level: "error", text: "TypeError: a" };
    const c2 = { level: "error", text: "TypeError: b" };
    const waivedOnly = { level: "error", text: "waived noise" };
    const r = foldResample(
      {
        ...timeout("/plans"),
        consoleErrors: [c1, waivedOnly],
        unwaivedConsoleErrors: [c1],
      },
      visit("/plans", { consoleErrors: [c2], unwaivedConsoleErrors: [c2] })
    );
    expect(r.consoleErrors).toEqual([c1, waivedOnly, c2]);
    expect(r.unwaivedConsoleErrors).toEqual([c1, c2]);
  });

  it("a first-attempt confirmed gateway 504 does not gate a cleared route, but its non-gateway 500 does", async () => {
    const gateway504 = { method: "GET", status: 504, url: "/api/slow" };
    const app500 = { method: "GET", status: 500, url: "/api/broken" };
    const first = {
      ...timeout("/plans"),
      serverErrors: [gateway504, app500],
      unwaivedServerErrors: [gateway504, app500],
    };
    const h = harness(loads);
    const { results } = await runResamplePass([first], h.deps);
    const r = results[0]!;
    expect(r.healthFail).toBe(false);
    expect(r.unwaivedServerErrors).toEqual([app500]);
    expect(gatingFindings(r)).toBe(1);
    expect(r.attempts![0]!.unwaivedServerErrors).toContainEqual(gateway504);
    expect(r.serverErrors).toContainEqual(gateway504);
  });

  it("isGatewayClass is exactly a GET 502/503/504", () => {
    expect(isGatewayClass({ method: "GET", status: 502 })).toBe(true);
    expect(isGatewayClass({ method: "GET", status: 503 })).toBe(true);
    expect(isGatewayClass({ method: "GET", status: 504 })).toBe(true);
    expect(isGatewayClass({ method: "GET", status: 500 })).toBe(false);
    expect(isGatewayClass({ method: "POST", status: 504 })).toBe(false);
  });

  it("a re-visit that bounces to /login is session-lost, not a per-route finding", () => {
    const r = foldResample(
      timeout("/plans"),
      visit("/plans", { navErrorKind: "session_lost", sessionLost: true })
    );
    expect(r.sessionLost).toBe(true);
    expect(r.healthFail).toBe(false);
  });
});

describe("classifyNavError", () => {
  it("a navigation that did not throw has no error kind", () => {
    expect(
      classifyNavError({
        threw: false,
        isTimeoutError: false,
        landedOnLogin: false,
      })
    ).toBeNull();
  });

  it("a TimeoutError is a timeout", () => {
    expect(
      classifyNavError({
        threw: true,
        isTimeoutError: true,
        landedOnLogin: false,
      })
    ).toBe("timeout");
  });

  it("any other thrown error is other", () => {
    expect(
      classifyNavError({
        threw: true,
        isTimeoutError: false,
        landedOnLogin: false,
      })
    ).toBe("other");
  });

  it("a /login bounce that also timed out is session_lost, not timeout", () => {
    expect(
      classifyNavError({
        threw: true,
        isTimeoutError: true,
        landedOnLogin: true,
      })
    ).toBe("session_lost");
  });
});

describe("routeFindings (the crawl rollup per route)", () => {
  it("counts unwaived console, server and health findings", () => {
    expect(
      routeFindings({
        sessionLost: false,
        healthFail: true,
        unwaivedConsoleErrors: [1, 2],
        unwaivedServerErrors: [3],
      })
    ).toEqual({ console: 2, server: 1, health: 1, total: 4 });
  });

  it("a session-lost route contributes nothing (run-level auth signal)", () => {
    expect(
      routeFindings({
        sessionLost: true,
        healthFail: false,
        unwaivedConsoleErrors: [1],
        unwaivedServerErrors: [2],
      })
    ).toEqual({ console: 0, server: 0, health: 0, total: 0 });
  });
});

describe("eligibility (D2)", () => {
  it("a timeout is eligible", () => {
    expect(isResampleEligible(timeout("/a"))).toBe(true);
  });

  it("a non-timeout navigation error is not eligible and gates on the first visit", async () => {
    const crash = visit("/crash", {
      navErrorKind: "other",
      healthFail: true,
      error: "page.goto: net::ERR_CONNECTION_REFUSED",
    });
    expect(isResampleEligible(crash)).toBe(false);
    const h = harness(loads);
    const { results } = await runResamplePass([crash], h.deps);
    expect(h.revisited).toEqual([]);
    expect(results[0]!.resampled).toBe(false);
    expect(results[0]!.healthFail).toBe(true);
  });

  it("a session-lost first visit is not eligible", () => {
    // Even when the class reads timeout, a session-lost visit is the
    // run-level auth signal.
    expect(isResampleEligible({ ...timeout("/a"), sessionLost: true })).toBe(
      false
    );
    expect(
      isResampleEligible(
        visit("/a", { navErrorKind: "session_lost", sessionLost: true })
      )
    ).toBe(false);
  });

  it("an allowNavFail route is not eligible", () => {
    expect(
      isResampleEligible({
        ...timeout("/a"),
        navFailWaived: true,
        healthFail: false,
      })
    ).toBe(false);
  });

  it("a visit that did not throw is not eligible", () => {
    expect(isResampleEligible(visit("/ok"))).toBe(false);
  });
});

describe("cap and budget (D4)", () => {
  it("with 12 eligible routes, 10 are selected and 2 gate on their first visit with reason cap", async () => {
    const firstPass = Array.from({ length: 12 }, (_, i) => timeout(`/r${i}`));
    const sel = selectForResample(firstPass);
    expect(sel.selected).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(sel.skipped).toEqual([
      { index: 10, reason: "cap" },
      { index: 11, reason: "cap" },
    ]);

    const h = harness(loads);
    const { results } = await runResamplePass(firstPass, h.deps);
    expect(h.revisited).toHaveLength(10);
    for (const r of results.slice(10)) {
      expect(r.resampled).toBe(false);
      expect(r.resampleSkippedReason).toBe("cap");
      expect(r.healthFail).toBe(true);
    }
    expect(summarizeResample(results, stallRun(firstPass)).cappedRoutes).toBe(
      2
    );
  });

  it("with the budget spent after 3 of 5 selected routes, the remaining 2 gate with reason budget", async () => {
    const firstPass = Array.from({ length: 5 }, (_, i) => timeout(`/r${i}`));
    // Each re-visit costs a third of the budget: after 3, none is left.
    const h = harness(loads, RESAMPLE_MAX_TOTAL_MS / 3);
    const { results } = await runResamplePass(firstPass, h.deps);
    expect(h.revisited).toEqual(["/r0", "/r1", "/r2"]);
    expect(results.slice(0, 3).every((r) => r.resampled && !r.healthFail)).toBe(
      true
    );
    for (const r of results.slice(3)) {
      expect(r.resampled).toBe(false);
      expect(r.resampleSkippedReason).toBe("budget");
      expect(r.healthFail).toBe(true);
    }
    expect(
      summarizeResample(results, stallRun(firstPass)).budgetSkippedRoutes
    ).toBe(2);
  });

  it("budgetRemainingMs counts down from the pass start", () => {
    expect(budgetRemainingMs(T0, T0)).toBe(RESAMPLE_MAX_TOTAL_MS);
    expect(budgetRemainingMs(T0, T0 + RESAMPLE_MAX_TOTAL_MS)).toBe(0);
  });
});

describe("separation (D1)", () => {
  it("a failure that ended 30 s ago waits 150 s; one that ended 200 s ago waits 0", () => {
    expect(separationWaitMs(T0, T0 + 30_000)).toBe(150_000);
    expect(separationWaitMs(T0, T0 + 200_000)).toBe(0);
  });

  it("the pass sleeps once, from the LAST selected route's first-attempt end", async () => {
    const lastEnd = T0 + 300_000;
    const firstPass = [timeout("/a", T0 + 60_000), timeout("/b", lastEnd)];
    // The pass starts 20 s after the last timeout ended.
    const h = harness(loads, 2_000, lastEnd + 20_000);
    const { sleptMs } = await runResamplePass(firstPass, h.deps);
    expect(h.sleeps).toEqual([160_000]);
    expect(sleptMs).toBe(160_000);
    expect(h.revisited).toEqual(["/a", "/b"]);
  });

  it("does not sleep or revisit when nothing timed out", async () => {
    const h = harness(loads);
    const { results, sleptMs } = await runResamplePass([visit("/a")], h.deps);
    expect(sleptMs).toBe(0);
    expect(h.sleeps).toEqual([]);
    expect(results[0]!.resampled).toBe(false);
  });
});

describe("stallRun (D5)", () => {
  it("[ok, T, T, T, ok, T] gives 4 timeouts and a maximum run of 3", () => {
    const seq = [
      visit("/0"),
      timeout("/1", T0 + 100_000),
      timeout("/2", T0 + 160_000),
      timeout("/3", T0 + 220_000),
      visit("/4"),
      timeout("/5", T0 + 400_000),
    ];
    const s = stallRun(seq);
    expect(s.firstPassTimeouts).toBe(4);
    expect(s.maxConsecutiveTimeouts).toBe(3);
    expect(s.runStartedAt).toBe(seq[1]!.startedAt);
    expect(s.runEndedAt).toBe(seq[3]!.endedAt);
  });

  it("reports no stall as zeros with null timestamps", () => {
    expect(stallRun([visit("/a"), visit("/b")])).toEqual({
      firstPassTimeouts: 0,
      maxConsecutiveTimeouts: 0,
      runStartedAt: null,
      runEndedAt: null,
    });
  });
});

describe("summarizeResample", () => {
  it("counts cleared and failed-twice routes separately", async () => {
    const firstPass = [timeout("/cleared"), timeout("/broken"), visit("/ok")];
    const h = harness((first) =>
      first.route === "/broken" ? timeout(first.route) : loads(first)
    );
    const { results } = await runResamplePass(firstPass, h.deps);
    const s = summarizeResample(results, stallRun(firstPass));
    expect(s).toMatchObject({
      resampledRoutes: 2,
      clearedOnResample: 1,
      failedBothAttempts: 1,
      cappedRoutes: 0,
      budgetSkippedRoutes: 0,
      firstPassTimeouts: 2,
      maxConsecutiveTimeouts: 2,
    });
  });
});

describe("healthGateMessage", () => {
  it("names one attempt for a route that was not re-sampled", () => {
    const r = {
      ...visit("/x", { healthFail: true, error: "boom" }),
      resampled: false,
    };
    expect(healthGateMessage(r)).toBe("navigation failed (boom)");
  });
});
