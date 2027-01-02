import { afterEach, describe, expect, it, vi } from "vitest";

import { executeSpecCiAction } from "./spec-ci-execute-action";

/** Answer the next request with `body`, and return the stub that records it. */
function answer(status: number, body: string) {
  const fetchStub = vi.fn(
    async (_url: string, _init: RequestInit) => new Response(body, { status })
  );
  vi.stubGlobal("fetch", fetchStub);
  return fetchStub;
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

describe("executeSpecCiAction", () => {
  it("sends the action to the element, with an id holding a slash kept as one segment", async () => {
    const fetchStub = answer(200, '{"success":true}');
    await executeSpecCiAction("nav-/admin/coord/ci", "type", { text: "x" });
    expect(fetchStub).toHaveBeenCalledTimes(1);
    const [url, init] = fetchStub.mock.calls[0]!;
    expect(url).toBe(
      "/api/ui-bridge/control/element/nav-%2Fadmin%2Fcoord%2Fci/action"
    );
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      action: "type",
      params: { text: "x" },
    });
  });

  it("names the tab it runs in, so no other open page gets the action", async () => {
    window.sessionStorage.setItem("__uiBridge_tabId", "own/tab");
    const fetchStub = answer(200, '{"success":true}');
    await executeSpecCiAction("save", "click");
    expect(fetchStub.mock.calls[0]![0]).toBe(
      "/api/ui-bridge/control/element/save/action?tabId=own%2Ftab"
    );
  });

  it("throws with the code and message of an action the page refused over HTTP 200", async () => {
    answer(
      200,
      '{"success":false,"code":"UB-ELEM-BLOCKED","error":"save is covered by banner"}'
    );
    await expect(executeSpecCiAction("save", "click")).rejects.toThrow(
      "UB-ELEM-BLOCKED: save is covered by banner"
    );
  });

  it("throws on HTTP 500, with the reason when the body carries one", async () => {
    answer(500, '{"success":false,"error":"relay down"}');
    await expect(executeSpecCiAction("save", "click")).rejects.toThrow(
      /HTTP 500 .*relay down/
    );
  });

  it("throws with the message of this app's own route refusal", async () => {
    answer(
      429,
      '{"success":false,"code":"RATE_LIMITED","message":"Too many requests"}'
    );
    await expect(executeSpecCiAction("save", "click")).rejects.toThrow(
      "RATE_LIMITED: Too many requests"
    );
  });

  it("throws on HTTP 500 even when the body claims success", async () => {
    answer(500, '{"success":true}');
    await expect(executeSpecCiAction("save", "click")).rejects.toThrow(
      "HTTP 500"
    );
  });

  it("throws on HTTP 500 without a JSON body", async () => {
    answer(500, "<html>");
    await expect(executeSpecCiAction("save", "click")).rejects.toThrow(
      "HTTP 500"
    );
  });

  it.each(["<html>", "{}", "null"])(
    "does not count HTTP 200 with body %s as done",
    async (body) => {
      answer(200, body);
      await expect(executeSpecCiAction("save", "click")).rejects.toThrow(
        "no success"
      );
    }
  );
});
