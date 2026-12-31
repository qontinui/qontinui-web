import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isHarnessReprobe,
  REPROBE_HEADER,
  reprobeInPage,
} from "./server-error-policy";

describe("reprobeInPage", () => {
  afterEach(() => vi.unstubAllGlobals());

  const args = { url: "http://x/api", header: REPROBE_HEADER, timeoutMs: 20 };

  it("returns the status and marks the request as a re-probe", async () => {
    const fetchStub = vi.fn().mockResolvedValue({ status: 200 });
    vi.stubGlobal("fetch", fetchStub);
    expect(await reprobeInPage(args)).toBe(200);
    expect(fetchStub.mock.calls[0]?.[1]?.headers).toEqual({
      [REPROBE_HEADER]: "1",
    });
  });

  // page.evaluate ships the function's source to the browser, so a reference to
  // anything outside its parameter would make every re-probe return 0.
  it("works when rebuilt from its own source, as page.evaluate does", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ status: 204 }));
    const rebuilt = new Function(
      `return (${reprobeInPage.toString()})`
    )() as typeof reprobeInPage;
    expect(await rebuilt(args)).toBe(204);
  });

  it("gives up with 0 on an endpoint that never answers", async () => {
    vi.stubGlobal(
      "fetch",
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason)
          );
        })
    );
    expect(await reprobeInPage(args)).toBe(0);
  });
});

describe("isHarnessReprobe", () => {
  it("recognises the header the gateway re-probe sets", () => {
    expect(isHarnessReprobe({ [REPROBE_HEADER]: "1", accept: "*/*" })).toBe(
      true
    );
  });

  it("does not treat an app request as a re-probe", () => {
    // An app GET of the same URL the re-probe hits (Spec CI run 48795118014's
    // /api/v1/agent-registry/admin/registry) carries no such header, so a
    // real 502 from it is still captured.
    expect(isHarnessReprobe({ accept: "application/json" })).toBe(false);
    expect(isHarnessReprobe({})).toBe(false);
  });

  it("matches Playwright's lower-cased header name", () => {
    expect(REPROBE_HEADER).toBe(REPROBE_HEADER.toLowerCase());
  });
});
