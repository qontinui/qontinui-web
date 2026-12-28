import { describe, expect, it } from "vitest";
import { ConfigExporter } from "./config-exporter";
import type { Workflow } from "@/lib/action-schema/action-types";
import {
  getRetryCount,
  withRetryCount,
} from "@/lib/action-schema/shared/retry-count";

const CLICK = {
  id: "a",
  type: "CLICK",
  config: {},
  position: [0, 0],
};

async function exportedAction(settings: Record<string, unknown>) {
  const workflow = {
    id: "w",
    name: "W",
    version: "1.0.0",
    format: "graph",
    actions: [{ ...CLICK, ...settings }],
    connections: {},
  } as unknown as Workflow;
  const exported = await new ConfigExporter().exportConfiguration(
    [],
    [workflow],
    [],
    [],
    []
  );
  return exported.workflows[0]!.actions[0]!;
}

describe("ConfigExporter: how an action is run", () => {
  it("exports the retry count set in the editor", async () => {
    const edited = withRetryCount({}, 2);
    expect((await exportedAction(edited)).execution).toEqual({ retryCount: 2 });
  });

  it("moves a retry count saved in the old places", async () => {
    const old = { max_retries: 3, retry_delay_ms: 500 };
    expect(await exportedAction({ expectations: old })).toEqual({
      ...CLICK,
      execution: { retryCount: 3 },
    });
    expect(await exportedAction({ retryCount: "1" })).toEqual({
      ...CLICK,
      execution: { retryCount: 1 },
    });
  });

  it("keeps the values of execution over the old places", async () => {
    expect(
      await exportedAction({
        execution: { retryCount: 0, continueOnError: false, timeout: 10.4 },
        expectations: { max_retries: 3 },
        retryCount: 2,
        continueOnError: true,
        timeout: 5,
      })
    ).toEqual({
      ...CLICK,
      execution: { retryCount: 0, continueOnError: false, timeout: 10 },
    });
  });

  it("exports no execution settings when none is set", async () => {
    const nothing = {
      execution: { retryCount: Number.NaN },
      expectations: { is_terminal_on_failure: true },
    };
    expect(await exportedAction(nothing)).toEqual(CLICK);
    expect(await exportedAction({})).not.toHaveProperty("execution");
  });
});

describe("withRetryCount", () => {
  const saved = {
    execution: { timeout: 10, retryCount: 1 },
    expectations: {
      max_retries: 3,
      retry_delay_ms: 500,
      is_terminal_on_failure: true,
    },
    retryCount: 4,
  };

  it("clears the count in every place, and keeps the other settings", () => {
    const cleared = withRetryCount(saved, undefined);
    expect(getRetryCount(cleared)).toBeUndefined();
    expect(cleared).toEqual({
      execution: { timeout: 10 },
      expectations: { is_terminal_on_failure: true },
    });
  });

  it("moves a count from the old place", () => {
    const { expectations } = saved;
    expect(getRetryCount({ expectations })).toBe(3);
    expect(withRetryCount({ expectations }, 5)).toEqual({
      execution: { retryCount: 5 },
      expectations: { is_terminal_on_failure: true },
    });
  });
});
