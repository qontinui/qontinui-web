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
