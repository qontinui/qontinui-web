/**
 * The executor `tests/spec-ci/run-spec-ci.ts` picks up from the page, reached
 * the way it reaches it: `window.__qontinuiSpecCi__.getActionExecutor()`.
 */
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

interface SpecCiGlobal {
  getActionExecutor: () => {
    executeAction: (id: string, action: string) => Promise<void>;
  };
}

const w = window as unknown as { __qontinuiSpecCi__?: SpecCiGlobal };

afterEach(() => {
  cleanup();
  delete w.__qontinuiSpecCi__;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("SpecCiInit", () => {
  it("exposes an executor that throws when the page refuses the action over HTTP 200", async () => {
    // The flag is read when the module loads, so set it before importing.
    vi.stubEnv("NEXT_PUBLIC_ENABLE_SPEC_CI", "1");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            '{"success":false,"code":"UB-ELEM-BLOCKED","error":"save is covered by banner"}'
          )
      )
    );
    const { SpecCiInit } = await import("./spec-ci-init");
    render(<SpecCiInit />);
    await waitFor(() => expect(w.__qontinuiSpecCi__).toBeDefined(), {
      timeout: 15_000,
    });

    const executor = w.__qontinuiSpecCi__!.getActionExecutor();
    await expect(executor.executeAction("save", "click")).rejects.toThrow(
      "UB-ELEM-BLOCKED: save is covered by banner"
    );
  });
});
