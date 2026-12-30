"use client";

import { useRef, useState } from "react";
import { Settings2 } from "lucide-react";
import { Input } from "@/components/ui/input";
import type { ModelOverrides } from "@/types/unified-workflow";
import {
  PROVIDER_OPTIONS,
  MODELS_BY_PROVIDER,
  MODEL_PRESETS,
  detectPreset,
} from "@qontinui/workflow-utils";
import { useStagePhaseOverrides } from "../_hooks/useStagePhaseOverrides";
import { applyPreset } from "../phaseOverrides";
import { PhaseOverrideRows, ResetOverridesButton } from "./PhaseOverrideRows";

/** The phases a stage always lists. */
const STAGE_PHASES = ["setup", "agentic", "completion", "verification"];

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface StageSettingsProps {
  // Accept the WorkflowStage shape (nullable provider/model/max_iterations)
  // directly so the caller doesn't need to re-map.
  stage: {
    id?: string;
    description?: string;
    /** `null` = unlimited; a positive value caps the verification-agentic loop. */
    maxIterations?: number | null;
    provider?: string | null;
    model?: string | null;
    modelOverrides?: ModelOverrides;
  };
  onUpdate: (updates: Record<string, unknown>) => void;
}

// ---------------------------------------------------------------------------
// Shared style
// ---------------------------------------------------------------------------

const selectClass =
  "h-7 w-full px-2 text-xs rounded bg-zinc-800/50 border border-zinc-700 text-zinc-200 focus:outline-none focus:ring-1 focus:ring-zinc-600";

// ---------------------------------------------------------------------------
// StageSettings
// ---------------------------------------------------------------------------

export function StageSettings({ stage, onUpdate }: StageSettingsProps) {
  const [expanded, setExpanded] = useState(false);

  const { stageOverrides, hasPhaseOverrides } = useStagePhaseOverrides(
    stage.modelOverrides,
    onUpdate
  );

  return (
    <div className="px-3 pb-1.5">
      <button
        className="flex items-center gap-1 text-[10px] text-zinc-500 hover:text-zinc-400"
        onClick={() => setExpanded(!expanded)}
      >
        <Settings2 className="size-2.5" />
        Stage settings
        {hasPhaseOverrides && (
          <span className="px-1 py-0.5 text-[8px] font-medium bg-purple-500/20 text-purple-400 rounded">
            Overrides
          </span>
        )}
      </button>
      {expanded && (
        <div className="mt-1.5 space-y-2">
          <StageBasicFields stage={stage} onUpdate={onUpdate} />
          <StagePhaseOverridesPanel
            stageId={stage.id}
            stageOverrides={stageOverrides}
            hasPhaseOverrides={hasPhaseOverrides}
            onUpdate={onUpdate}
          />
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// StageBasicFields — description, max iterations, provider, model
// ---------------------------------------------------------------------------

function StageBasicFields({
  stage,
  onUpdate,
}: {
  stage: StageSettingsProps["stage"];
  onUpdate: StageSettingsProps["onUpdate"];
}) {
  return (
    <div className="grid grid-cols-2 gap-2">
      <div className="col-span-2">
        <Input
          value={stage.description ?? ""}
          onChange={(e) => onUpdate({ description: e.target.value })}
          placeholder="Stage description"
          className="h-7 text-xs bg-zinc-800/50 border-zinc-700"
        />
      </div>
      <div>
        <label
          htmlFor="ss-max-iterations"
          className="text-[10px] text-zinc-500"
        >
          Max iterations
        </label>
        <Input
          id="ss-max-iterations"
          type="number"
          value={stage.maxIterations ?? ""}
          placeholder="No limit"
          onChange={(e) =>
            onUpdate({ maxIterations: parseInt(e.target.value) || null })
          }
          className="h-7 text-xs bg-zinc-800/50 border-zinc-700"
          min={1}
          max={100}
        />
      </div>
      <div>
        <label htmlFor="ss-provider" className="text-[10px] text-zinc-500">
          Provider override
        </label>
        <select
          id="ss-provider"
          value={stage.provider ?? ""}
          onChange={(e) => onUpdate({ provider: e.target.value || undefined })}
          className={selectClass}
        >
          <option value="">Inherit from workflow</option>
          {PROVIDER_OPTIONS.filter((p) => p.value !== "").map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor="ss-model" className="text-[10px] text-zinc-500">
          Model override
        </label>
        {stage.provider && MODELS_BY_PROVIDER[stage.provider] ? (
          <select
            id="ss-model"
            value={stage.model ?? ""}
            onChange={(e) => onUpdate({ model: e.target.value || undefined })}
            className={selectClass}
          >
            <option value="">Inherit from workflow</option>
            {MODELS_BY_PROVIDER[stage.provider]!.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        ) : (
          <Input
            id="ss-model"
            value={stage.model ?? ""}
            onChange={(e) => onUpdate({ model: e.target.value || undefined })}
            placeholder="(inherit)"
            className="h-7 text-xs bg-zinc-800/50 border-zinc-700"
          />
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// StagePhaseOverridesPanel — per-phase model overrides section
// ---------------------------------------------------------------------------

function StagePhaseOverridesPanel({
  stageId,
  stageOverrides,
  hasPhaseOverrides,
  onUpdate,
}: {
  stageId: string | undefined;
  stageOverrides: ModelOverrides;
  hasPhaseOverrides: boolean;
  onUpdate: (updates: Record<string, unknown>) => void;
}) {
  const [overridesExpanded, setOverridesExpanded] = useState(false);
  const presetSelect = useRef<HTMLSelectElement>(null);

  const { setOverrides, updatePhaseOverride } = useStagePhaseOverrides(
    stageOverrides,
    onUpdate
  );

  return (
    <div className="bg-zinc-800/30 rounded-md overflow-hidden">
      <button
        type="button"
        onClick={() => setOverridesExpanded(!overridesExpanded)}
        className="w-full flex items-center gap-1.5 px-2 py-1.5 text-[10px] text-zinc-500 hover:text-zinc-400"
      >
        <Settings2 className="size-2.5" />
        Stage Per-Phase Overrides
        {hasPhaseOverrides && (
          <span className="px-1 py-0.5 text-[8px] font-medium bg-purple-500/20 text-purple-400 rounded">
            Active
          </span>
        )}
      </button>
      {overridesExpanded && (
        <div className="px-2 pb-2 space-y-1.5">
          <p className="text-[9px] text-zinc-600">
            Override provider/model per phase within this stage. Empty = inherit
            from stage or workflow level.
          </p>
          <div className="flex items-center gap-1.5">
            <select
              ref={presetSelect}
              aria-label="Preset"
              value={detectPreset(stageOverrides)}
              onChange={(e) => {
                if (e.target.value === "custom") return;
                const preset = MODEL_PRESETS.find(
                  (p) => p.id === e.target.value
                );
                if (preset)
                  setOverrides(applyPreset(stageOverrides, preset.overrides));
              }}
              className="flex-1 h-6 px-1.5 text-[10px] bg-zinc-800 border border-zinc-700 rounded text-zinc-200 focus:outline-none focus:ring-1 focus:ring-zinc-600"
            >
              <option value="custom">Custom</option>
              {MODEL_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.name}
                </option>
              ))}
            </select>
            {hasPhaseOverrides && (
              <ResetOverridesButton
                overrides={stageOverrides}
                phaseKeys={STAGE_PHASES}
                onReset={() => setOverrides({})}
                nextFocus={presetSelect}
                className="h-6 px-1.5 text-[10px] text-zinc-400 hover:text-red-400 border border-zinc-700 rounded"
              />
            )}
          </div>
          <PhaseOverrideRows
            key={stageId}
            overrides={stageOverrides}
            phaseKeys={STAGE_PHASES}
            size="compact"
            onChange={updatePhaseOverride}
          />
        </div>
      )}
    </div>
  );
}
