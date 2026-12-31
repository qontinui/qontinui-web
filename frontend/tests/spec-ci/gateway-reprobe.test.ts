import { errors, type Page } from "@playwright/test";
import { describe, expect, it, vi } from "vitest";

import { DiagnosticsCollector } from "./diagnostics";
import { confirmGatewayPersistence, liveEvaluate } from "./gateway-reprobe";
import { LivePage } from "./live-page";
import type { ServerErrorEntry } from "./server-error-policy";

const entry = (url: string, status = 502): ServerErrorEntry => ({
  specId: "s",
  transitionId: null,
  url,
  status,
  method: "GET",
  ts: 0,
});

/** A page whose re-probes answer `statuses[url]`. */
function fakePage(statuses: Record<string, number>) {
  const evaluate = vi.fn(
    async (_fn: unknown, { url }: { url: string }) => statuses[url]
  );
  return { evaluate, page: { evaluate } as unknown as Pick<Page, "evaluate"> };
}

describe("liveEvaluate", () => {
  it("pays for an unloadable document once", async () => {
    const goto = vi.fn(() =>
      Promise.reject(new errors.TimeoutError("Timeout"))
    );
    const page = {
      url: () => "about:blank",
      goto,
      on: () => {},
      close: async () => {},
    } as unknown as Page;
    const live = new LivePage<Page>(
      async () => page,
      () => {}
    );
    const { kept } = await confirmGatewayPersistence(
      liveEvaluate(live, "http://localhost:3001"),
      [entry("/a", 502), entry("/b", 502), entry("/c", 502)]
    );
    expect(kept).toHaveLength(3);
    expect(goto).toHaveBeenCalledTimes(1);
  });

  it("repeats a re-probe whose renderer crashed", async () => {
    let opened = 0;
    const live = new LivePage<Page>(
      async () => {
        const first = opened++ === 0;
        let crash = (): void => {};
        return {
          url: () => "http://localhost:3001/x",
          on: (_event: string, listener: () => void) => (crash = listener),
          close: async () => {},
          evaluate: async () => {
            if (first) crash();
            return 200;
          },
        } as unknown as Page;
      },
      () => {}
    );
    const { dropped } = await confirmGatewayPersistence(
      liveEvaluate(live, "http://localhost:3001"),
      [entry("/a", 502)]
    );
    expect(dropped).toHaveLength(1);
    expect(opened).toBe(2);
  });
});

describe("confirmGatewayPersistence", () => {
  it("drops a recovered URL and keeps a persisting one", async () => {
    const { page } = fakePage({ "/ok": 200, "/bad": 502 });
    const { kept, dropped } = await confirmGatewayPersistence(page, [
      entry("/ok"),
      entry("/bad"),
    ]);
    expect(dropped.map((e) => e.url)).toEqual(["/ok"]);
    expect(kept.map((e) => e.url)).toEqual(["/bad"]);
  });

  it("keeps an unanswered URL and probes it only once", async () => {
    const { page, evaluate } = fakePage({ "/hung": 0 });
    const { kept, dropped } = await confirmGatewayPersistence(page, [
      entry("/hung"),
      entry("/hung"),
    ]);
    expect(kept).toHaveLength(2);
    expect(dropped).toEqual([]);
    expect(evaluate).toHaveBeenCalledTimes(1);
  });

  it("does not probe a 500", async () => {
    const { page, evaluate } = fakePage({});
    const { kept } = await confirmGatewayPersistence(page, [entry("/x", 500)]);
    expect(kept).toHaveLength(1);
    expect(evaluate).not.toHaveBeenCalled();
  });
});

describe("DiagnosticsCollector attribution", () => {
  it("stamps a response with the context of its request", async () => {
    let onResponse: (response: unknown) => void = () => {};
    const page = {
      on: (_event: string, handler: typeof onResponse) => {
        onResponse = handler;
      },
    } as unknown as Page;
    const issuing = { specId: "issuer", transitionId: "crawl" };
    const request = { method: () => "GET" };
    const ctxFor = vi.fn(() => issuing);
    const diag = new DiagnosticsCollector("http://app");
    diag.attach(page, ctxFor);
    onResponse({
      url: () => "http://app/api/x",
      status: () => 502,
      request: () => request,
      headers: () => ({}),
      text: async () => "",
    });
    expect(ctxFor).toHaveBeenCalledWith(request);
    const report = await diag.finalize({
      startedAt: new Date(0).toISOString(),
      startedMs: 0,
      concurrencyAtStart: { available: false, reason: "test" },
      crawlSessionLost: false,
      crawlSessionLostRoutes: 0,
    });
    expect(report.notableResponses[0]?.specId).toBe("issuer");
  });
});
