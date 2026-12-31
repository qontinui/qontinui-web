import { useCallback, useMemo } from "react";
import type { ModelOverrides } from "@/types/unified-workflow";
import { applyPhaseOverride, hasPhaseOverrides } from "../phaseOverrides";

/**
 * Manages per-phase model override state for a stage.
 * Encapsulates the logic for detecting, updating, and resetting phase-level overrides.
 */
export function useStagePhaseOverrides(
  stageOverridesRaw: ModelOverrides | undefined,
  onUpdate: (updates: Record<string, unknown>) => void
) {
  const stageOverrides: ModelOverrides = useMemo(
    () => (stageOverridesRaw as ModelOverrides) ?? {},
    [stageOverridesRaw]
  );

  const hasOverrides = useMemo(
    () => hasPhaseOverrides(stageOverrides),
    [stageOverrides]
  );

  const updatePhaseOverride = useCallback(
    (phaseKey: string, field: "provider" | "model", value: string) => {
      const next = applyPhaseOverride(stageOverrides, phaseKey, field, value);
      onUpdate({
        modelOverrides: Object.keys(next).length > 0 ? next : undefined,
      });
    },
    [stageOverrides, onUpdate]
  );

  const resetOverrides = useCallback(() => {
    onUpdate({ modelOverrides: undefined });
  }, [onUpdate]);

  return {
    stageOverrides,
    hasPhaseOverrides: hasOverrides,
    updatePhaseOverride,
    resetOverrides,
  };
}
