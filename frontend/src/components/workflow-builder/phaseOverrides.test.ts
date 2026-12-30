import { describe, expect, it } from "vitest";
import { detectPreset, MODEL_PRESETS } from "@qontinui/workflow-utils";
import {
  applyPhaseOverride,
  applyPreset,
  hasPhaseOverrides,
  hiddenFields,
  replaceProviderAndModel,
} from "./phaseOverrides";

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

  it.each(["provider", "model"] as const)(
    "keeps the temperature when the %s is cleared",
    (field) => {
      const phase = { [field]: "x", temperature: 0 };
      expect(
        applyPhaseOverride({ agentic: phase }, "agentic", field, "")
      ).toEqual({ agentic: { temperature: 0 } });
    }
  );
});

describe("hasPhaseOverrides", () => {
  it.each([
    [{}, false],
    [{ agentic: {} }, false],
    [{ agentic: { model: "opus" } }, true],
    [{ setup: { provider: "claude_cli" } }, true],
    [{ agentic: { temperature: 0 } }, true],
    [{ agentic: { maxTokens: 0 } }, true],
    [{ agentic: { model: null, fallbackModel: "", routingRules: [] } }, false],
  ])("%j: %s", (overrides, expected) => {
    expect(hasPhaseOverrides(overrides)).toBe(expected);
  });
});

describe("replaceProviderAndModel", () => {
  it("changes only provider and model of the named phases, not its inputs", () => {
    const before = Object.freeze({
      setup: Object.freeze({ ...SETUP, temperature: 0.2 }),
      agentic: Object.freeze({ ...SETUP }),
    });
    const source = Object.freeze({
      setup: Object.freeze({ model: "sonnet", temperature: 1 }),
    });
    expect(replaceProviderAndModel(before, source, ["setup"])).toEqual({
      setup: { model: "sonnet", temperature: 0.2 },
      agentic: SETUP,
    });
    expect(before.setup).toEqual({ ...SETUP, temperature: 0.2 });
  });
});

describe("applyPreset", () => {
  it("keeps other fields and clears provider and model in unnamed phases", () => {
    const preset = MODEL_PRESETS[0]!;
    const result = applyPreset(
      {
        agentic: { ...SETUP, temperature: 0.2 },
        verification: { ...SETUP, maxTokens: 5 },
        summary: SETUP,
      },
      preset.overrides
    );
    expect(result).toEqual({
      ...preset.overrides,
      agentic: { ...preset.overrides.agentic, temperature: 0.2 },
      verification: { maxTokens: 5 },
    });
    expect(detectPreset(result)).toBe(preset.id);
  });
});

describe("hiddenFields", () => {
  it.each([
    [{ provider: "openai_api", model: "gpt-4o" }, []],
    [{ model: "__smart__" }, []],
    [
      {
        routingRules: [{}, {}],
        temperature: 0.2,
        fallbackModel: "gpt-4o",
        fallbackProvider: "openai_api",
        maxTokens: 0,
        newField: "n",
      },
      [
        "fallback provider OpenAI API",
        "fallback model GPT-4o",
        "temperature 0.2",
        "max tokens 0",
        "2 routing rules",
        "newField n",
      ],
    ],
    [
      { provider: "gemini_cli", model: "flash" },
      ["provider gemini_cli", "model flash"],
    ],
    [{ provider: "claude_cli", model: "old" }, ["model old"]],
    [
      { fallbackModel: "__smart__" },
      ["fallback model Smart (auto-route by complexity)"],
    ],
  ])("%j: %j", (phase, expected) => {
    expect(hiddenFields(phase as never)).toEqual(expected);
  });
});
