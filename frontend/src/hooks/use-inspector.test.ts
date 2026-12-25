/**
 * The Inspector's API tab (`sendCommand`). The runner refuses some UI Bridge
 * requests as HTTP 200 with `success: false`, which must not read as success.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const runnerRequest = vi.hoisted(() => vi.fn());
vi.mock("@/lib/runner/api-client", () => ({ runnerRequest }));
vi.mock("@/lib/runner/runner-api-object", () => ({
  useRunnerApi: () => ({}),
}));
vi.mock("@/contexts/active-runner-context", () => ({
  useRunnerTarget: () => ({ kind: "default_local" }),
}));
vi.mock("@/hooks/useAppBrowser", () => ({
  useAppBrowser: () => ({ activeConnection: null }),
}));

import { useInspector } from "./use-inspector";

async function send(body: unknown) {
  runnerRequest.mockResolvedValue(
    new Response(JSON.stringify(body), { status: 200 })
  );
  const { result } = renderHook(() => useInspector());
  await act(async () => {
    await result.current.sendCommand("discover");
  });
  return result.current.lastCommandResult;
}

afterEach(() => {
  runnerRequest.mockReset();
});

describe("useInspector sendCommand", () => {
  it("shows a refusal over HTTP 200 as an error with its reason", async () => {
    const body = { success: false, error: "no app is connected" };
    await expect(send(body)).resolves.toMatchObject({
      success: false,
      error: "no app is connected",
      data: body,
    });
  });

  it("shows an accepted command as success", async () => {
    await expect(send({ success: true, data: {} })).resolves.toMatchObject({
      success: true,
      error: undefined,
    });
  });
});
