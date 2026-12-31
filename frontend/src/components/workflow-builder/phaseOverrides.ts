import type {
  ModelOverrideConfig,
  ModelOverrides,
} from "@/types/unified-workflow";
import { MODEL_OVERRIDE_PHASES } from "@qontinui/workflow-utils";

/**
 * Set one field of a phase's override; an empty `value` clears it. A model belongs
 * to its provider, so changing the provider drops the model. A phase with neither is
 * removed.
 */
export function applyPhaseOverride(
  overrides: ModelOverrides,
  phaseKey: string,
  field: "provider" | "model",
  value: string
): ModelOverrides {
  const next: Record<string, ModelOverrideConfig | undefined> = {
    ...overrides,
  };
  const phase: ModelOverrideConfig = { ...next[phaseKey] };
  if (value) {
    phase[field] = value;
  } else {
    delete phase[field];
  }
  if (field === "provider") delete phase.model;
  if (phase.provider || phase.model) {
    next[phaseKey] = phase;
  } else {
    delete next[phaseKey];
  }
  return next as ModelOverrides;
}

/** Whether any phase shown in the UI has an override. */
export function hasPhaseOverrides(overrides: ModelOverrides): boolean {
  return MODEL_OVERRIDE_PHASES.some((phase) => {
    const cfg = overrides[phase.key as keyof ModelOverrides];
    return Boolean(cfg?.provider || cfg?.model);
  });
}
