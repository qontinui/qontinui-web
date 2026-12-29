import { describe, expect, it } from "vitest";
import { applyPhaseOverride, hasPhaseOverrides } from "./phaseOverrides";

const SETUP = { provider: "claude_cli", model: "opus" };

describe("applyPhaseOverride", () => {
  it("sets a field and leaves the other phases and its input alone", () => {
    const before = Object.freeze({
      setup: Object.freeze({ ...SETUP }),
      agentic: Object.freeze({ provider: "gemini_cli" }),
    });
    expect(applyPhaseOverride(before, "agentic", "model", "flash")).toEqual({
      setup: SETUP,
      agentic: { provider: "gemini_cli", model: "flash" },
    });
    expect(before.agentic).toEqual({ provider: "gemini_cli" });
  });

  it("clears one field and keeps the phase", () => {
    expect(applyPhaseOverride({ setup: SETUP }, "setup", "model", "")).toEqual({
      setup: { provider: "claude_cli" },
    });
  });

  it("drops the model when the provider changes", () => {
    expect(
      applyPhaseOverride({ setup: SETUP }, "setup", "provider", "gemini_cli")
    ).toEqual({ setup: { provider: "gemini_cli" } });
  });

  it("removes a phase with neither field", () => {
    expect(
      applyPhaseOverride({ setup: SETUP }, "setup", "provider", "")
    ).toEqual({});
  });
});

describe("hasPhaseOverrides", () => {
  it.each([
    [{}, false],
    [{ agentic: {} }, false],
    [{ agentic: { model: "opus" } }, true],
    [{ setup: { provider: "claude_cli" } }, true],
  ])("%j: %s", (overrides, expected) => {
    expect(hasPhaseOverrides(overrides)).toBe(expected);
  });
});
