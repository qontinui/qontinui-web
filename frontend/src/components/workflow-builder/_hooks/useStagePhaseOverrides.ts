import { useCallback, useMemo } from "react";
import type { ModelOverrides } from "@/types/unified-workflow";
import { applyPhaseOverride, hasPhaseOverrides } from "../phaseOverrides";

/** Reads and writes a stage's per-phase model overrides. An empty map is not sent. */
export function useStagePhaseOverrides(
  stageOverridesRaw: ModelOverrides | undefined,
  onUpdate: (updates: Record<string, unknown>) => void
) {
  const stageOverrides: ModelOverrides = useMemo(
    () => (stageOverridesRaw as ModelOverrides) ?? {},
    [stageOverridesRaw]
  );

  const setOverrides = useCallback(
    (next: ModelOverrides) => {
      onUpdate({
        modelOverrides: Object.keys(next).length > 0 ? next : undefined,
      });
    },
    [onUpdate]
  );

  const updatePhaseOverride = useCallback(
    (phaseKey: string, field: "provider" | "model", value: string) =>
      setOverrides(applyPhaseOverride(stageOverrides, phaseKey, field, value)),
    [stageOverrides, setOverrides]
  );

  return {
    stageOverrides,
    hasPhaseOverrides: hasPhaseOverrides(stageOverrides),
    setOverrides,
    updatePhaseOverride,
  };
}
