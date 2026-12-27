/**
 * The Inspector's element action, from `runnerApi.uiBridgeElementAction` down to
 * `fetch`. The runner answers a refused action as HTTP 200 with
 * `success: false`, which must not read as done.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/services/service-factory", () => ({
  httpClient: { fetch: vi.fn() },
  tokenManager: { getAccessToken: () => "operator-bearer" },
}));
vi.mock("@/services/api-config", () => ({
  ApiConfig: { API_BASE_URL: "https://api.test" },
}));

import { createRunnerApi } from "./runner-api-object";

function answer(body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }))
  );
}

const click = () =>
  createRunnerApi({ kind: "default_local" }).uiBridgeElementAction(
    "save",
    "click"
  );

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("runnerApi.uiBridgeElementAction", () => {
  it("rejects a refusal that carries its payload under data", async () => {
    answer({
      success: false,
      code: "UB-ELEM-BLOCKED",
      error: "save is covered by banner",
      data: { success: false },
    });
    await expect(click()).rejects.toThrow(
      "UB-ELEM-BLOCKED: save is covered by banner"
    );
  });

  it("resolves when the app reports the action done", async () => {
    answer({ success: true, data: { elementState: {} } });
    await expect(click()).resolves.toBeUndefined();
  });
});

describe("runnerApi navigation, discovery, connect and switch", () => {
  const api = () => createRunnerApi({ kind: "default_local" });

  // A refusal with no `data` is handed back whole, so it used to resolve.
  it.each([
    ["navigation", () => api().uiBridgePageNavigate("/settings")],
    ["discovery", () => api().uiBridgeDiscover({})],
    ["connect", () => api().uiBridgeConnect({ url: "http://localhost:3000" })],
    ["switch", () => api().uiBridgeSwitch("http://localhost:3000")],
  ])("rejects a refused %s", async (_name, call) => {
    answer({ success: false, error: "no app is connected" });
    await expect(call()).rejects.toThrow("no app is connected");
  });

  it("resolves an answer that carries no success at all", async () => {
    answer({ elements: [] });
    await expect(api().uiBridgeDiscover({})).resolves.toEqual({
      elements: [],
    });
  });
});
