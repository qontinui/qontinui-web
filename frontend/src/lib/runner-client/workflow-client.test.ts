/**
 * What `runWorkflow` makes of the runner's answer: only an answer that says the
 * run succeeded is a success.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RunnerTarget } from "@/lib/runner/target";
import { BaseClient } from "./base-client";
import { WorkflowClient } from "./workflow-client";

const TARGET: RunnerTarget = {
  kind: "runner",
  runner: { id: "runner-local", port: 9877, name: "Local" },
  locality: "local",
};

const UNSAID = "The runner did not say whether the workflow succeeded.";

function run(body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify(body), { status: 200 }))
  );
  return new WorkflowClient(new BaseClient(TARGET)).runWorkflow("wf");
}

describe("WorkflowClient.runWorkflow", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["wrapped", { success: true, data: { success: true } }],
    ["bare", { success: true }],
  ])("a %s answer that says success is one", async (_, body) => {
    const result = await run(body);
    expect(result.success).toBe(true);
    expect(result.error).toBeUndefined();
  });

  it.each([
    ["an empty answer", {}],
    ["a wrapped answer", { data: { execution_time_ms: 5 } }],
    [
      "an envelope that only says the request was carried out",
      { success: true, data: { execution_time_ms: 5 } },
    ],
  ])("%s without the run's success is no success", async (_, body) => {
    expect(await run(body)).toMatchObject({ success: false, error: UNSAID });
  });

  it("a failed run keeps the runner's reason", async () => {
    const result = await run({
      success: true,
      data: { success: false, error: "Step 2 failed." },
    });
    expect(result).toMatchObject({ success: false, error: "Step 2 failed." });
  });
});
