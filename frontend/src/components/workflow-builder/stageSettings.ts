import type { UnifiedWorkflow, WorkflowStage } from "@/types/unified-workflow";
import {
  describeOverrides,
  isSet,
  modelLabel,
  overriddenPhases,
  phaseLabel,
  providerLabel,
} from "./phaseOverrides";

type Settings = Record<string, unknown>;
type StepLists = Partial<
  Pick<
    WorkflowStage,
    "setupSteps" | "verificationSteps" | "agenticSteps" | "completionSteps"
  >
>;

const NOT_SETTINGS = [
  "id",
  "name",
  "setupSteps",
  "verificationSteps",
  "agenticSteps",
  "completionSteps",
];

const LABELS: Record<string, string> = {
  description: "Description",
  maxIterations: "Max iterations",
  timeoutSeconds: "Timeout (seconds)",
  provider: "Provider",
  model: "Model",
  modelOverrides: "Phase overrides",
  approvalGate: "Approval gate",
  completionPromptsFirst: "Completion prompts first",
  condition: "Condition",
  inputs: "Inputs",
  outputs: "Outputs",
  retryPolicy: "Retry policy",
};

/** The runner does not pass these from the workflow to a stage that lacks them. */
const NOT_INHERITED = [
  "maxIterations",
  "timeoutSeconds",
  "provider",
  "model",
  "modelOverrides",
];

export function countSteps(holder: StepLists): number {
  return (
    (holder.setupSteps?.length ?? 0) +
    (holder.verificationSteps?.length ?? 0) +
    (holder.agenticSteps?.length ?? 0) +
    (holder.completionSteps?.length ?? 0)
  );
}

export function stepCountText(count: number): string {
  return `${count} ${count === 1 ? "step" : "steps"}`;
}

/** Drops what is not set at any depth and sorts keys, so equal settings compare equal. */
function normalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.length > 0 ? value.map((item) => normalize(item)) : undefined;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value)
      .map(([key, item]) => [key, normalize(item)] as const)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
  }
  return isSet(value) ? value : undefined;
}

function describe(key: string, value: unknown): string {
  if (key === "maxIterations" && !isSet(value)) return "no limit";
  if (value === true) return "on";
  if (value === false) return "off";
  if (normalize(value) === undefined) return "not set";
  if (key === "provider") return providerLabel(String(value));
  if (key === "model") return modelLabel(String(value));
  if (key === "modelOverrides") {
    return describeOverrides(value as WorkflowStage["modelOverrides"]).join(
      "; "
    );
  }
  return typeof value === "object"
    ? JSON.stringify(normalize(value))
    : String(value);
}

function settingKeys(stage: WorkflowStage): string[] {
  return Object.keys(stage).filter((key) => !NOT_SETTINGS.includes(key));
}

/** Every setting a stage has, as "label: value". */
export function describeStageSettings(stage: WorkflowStage): string[] {
  const settings = stage as unknown as Settings;
  return settingKeys(stage)
    .filter((key) => {
      const value = settings[key];
      if (key === "maxIterations" && value === null) return true;
      return value !== false && normalize(value) !== undefined;
    })
    .map((key) => `${LABELS[key] ?? key}: ${describe(key, settings[key])}`);
}

/**
 * The settings of a stage that change when the workflow's own settings take over.
 * Includes the `NOT_INHERITED` ones that only the workflow has, because they start to
 * apply: a stage without `maxIterations`, for example, has no limit.
 */
export function describeLostSettings(
  stage: WorkflowStage,
  workflow: UnifiedWorkflow
): string[] {
  const settings = stage as unknown as Settings;
  const own = workflow as unknown as Settings;
  return [...new Set([...settingKeys(stage), ...NOT_INHERITED])]
    .filter((key) => {
      const value = settings[key];
      if (value === false) return own[key] === true;
      const normal = normalize(value);
      if (normal === undefined && !NOT_INHERITED.includes(key)) return false;
      return JSON.stringify(normal) !== JSON.stringify(normalize(own[key]));
    })
    .map(
      (key) =>
        `${LABELS[key] ?? key}: ${describe(key, settings[key])} (workflow: ${describe(key, own[key])})`
    );
}

/** What a stage runs with instead of the workflow's model settings, or undefined. */
export function describeStageModels(
  stage: WorkflowStage,
  workflow: UnifiedWorkflow
): string | undefined {
  const parts: string[] = [];
  if (stage.provider && stage.provider !== workflow.provider) {
    parts.push(`provider ${providerLabel(stage.provider)}`);
  }
  if (stage.model && stage.model !== workflow.model) {
    parts.push(`model ${modelLabel(stage.model)}`);
  }
  const phases = overriddenPhases(stage.modelOverrides).map(phaseLabel);
  if (phases.length > 0) parts.push(`overrides for ${phases.join(", ")}`);
  return parts.length > 0 ? `This stage sets: ${parts.join("; ")}` : undefined;
}
