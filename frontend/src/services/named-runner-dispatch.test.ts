/**
 * The three dashboard calls that send a workflow to a runner somebody named
 * ask the server AS the selected project (coord looks only at the runners
 * bound to it), and give back the server's own reason for a refusal.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ fetch: vi.fn() }));

vi.mock("@/services/service-factory", () => ({
  httpClient: { fetch: state.fetch },
}));

import { runScheduledRunNow } from "@/lib/api/scheduled_runs";
import { dispatchWorkflow } from "@/lib/api/workflow_dispatch";
import { ACTIVE_TENANT_STORAGE_KEY, type HttpClient } from "./http-client";
import { RunnerService } from "./runner-service";

const TENANT = "11111111-1111-4111-8111-111111111111";
const DRAINED =
  "device d1 is drained (an operator has taken it out of service)";

const service = new RunnerService({
  fetch: state.fetch,
} as unknown as HttpClient);

const CALLS = [
  ["the dialog", () => dispatchWorkflow("d1", { workflow_id: "w1" })],
  ["the button", () => service.dispatchToRunner("d1", { workflow_id: "w1" })],
  ["run now", () => runScheduledRunNow("s1")],
] as const;

beforeEach(() => {
  localStorage.clear();
  state.fetch.mockReset();
});

describe.each(CALLS)("%s", (_name, call) => {
  it("sends the selected project", async () => {
    localStorage.setItem(ACTIVE_TENANT_STORAGE_KEY, TENANT);
    state.fetch.mockResolvedValue(new Response("{}"));
    await call();
    expect(state.fetch.mock.calls[0]?.[1]).toMatchObject({
      method: "POST",
      headers: { "X-Qontinui-Active-Tenant": TENANT },
    });
  });

  it("sends no project when none is selected", async () => {
    state.fetch.mockResolvedValue(new Response("{}"));
    await call();
    expect(state.fetch.mock.calls[0]?.[1]).not.toHaveProperty("headers");
  });
});

describe.each(CALLS.slice(0, 2))("%s", (_name, call) => {
  // The shape the backend's error handler sends: `detail` is flattened.
  it("rejects with the reason the server gives", async () => {
    state.fetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          error: "SERVICE_UNAVAILABLE",
          code: "runner_ineligible",
          message: DRAINED,
        }),
        { status: 503 }
      )
    );
    await expect(call()).rejects.toThrow(DRAINED);
  });
});
