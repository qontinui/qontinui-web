import type {
  ModelOverrideConfig,
  ModelOverrides,
} from "@/types/unified-workflow";
import {
  detectPreset,
  MODEL_OVERRIDE_PHASES,
  MODELS_BY_PROVIDER,
  PROVIDER_OPTIONS,
} from "@qontinui/workflow-utils";

type OverrideMap = Record<string, ModelOverrideConfig | null | undefined>;

const FIELD_LABELS: Record<string, string> = {
  provider: "provider",
  model: "model",
  fallbackProvider: "fallback provider",
  fallbackModel: "fallback model",
  temperature: "temperature",
  maxTokens: "max tokens",
};

/** Whether a field holds a value. 0 and false are values; an empty list is not. */
export function isSet(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return false;
  return !(Array.isArray(value) && value.length === 0);
}

function isPhaseSet(phase: ModelOverrideConfig | null | undefined): boolean {
  return Object.values(phase ?? {}).some(isSet);
}

/** The keys of the phases with any field set, including phases a form does not list. */
export function overriddenPhases(
  overrides: ModelOverrides | null | undefined
): string[] {
  const map = (overrides ?? {}) as OverrideMap;
  return Object.keys(map).filter((key) => isPhaseSet(map[key]));
}

/** Whether any field of any phase is set. */
export function hasPhaseOverrides(
  overrides: ModelOverrides | null | undefined
): boolean {
  return overriddenPhases(overrides).length > 0;
}

/**
 * Set one field of a phase's override; an empty `value` clears it. A model belongs
 * to its provider, so changing the provider drops the model. Every other field stays,
 * and the phase is removed only when nothing in it is set.
 */
export function applyPhaseOverride(
  overrides: ModelOverrides,
  phaseKey: string,
  field: "provider" | "model",
  value: string
): ModelOverrides {
  const next: OverrideMap = { ...overrides };
  const phase: ModelOverrideConfig = { ...next[phaseKey] };
  if (value) {
    phase[field] = value;
  } else {
    delete phase[field];
  }
  if (field === "provider") delete phase.model;
  if (isPhaseSet(phase)) {
    next[phaseKey] = phase;
  } else {
    delete next[phaseKey];
  }
  return next as ModelOverrides;
}

/**
 * Take provider and model of the phases in `phaseKeys` from `source`, clearing them
 * where `source` has none. Every other field, and every other phase, stays.
 */
export function replaceProviderAndModel(
  overrides: ModelOverrides,
  source: ModelOverrides,
  phaseKeys: string[]
): ModelOverrides {
  const next: OverrideMap = { ...overrides };
  for (const key of phaseKeys) {
    const { provider, model } = (source as OverrideMap)[key] ?? {};
    const phase: ModelOverrideConfig = { ...next[key] };
    delete phase.provider;
    delete phase.model;
    if (provider) phase.provider = provider;
    if (model) phase.model = model;
    if (isPhaseSet(phase)) {
      next[key] = phase;
    } else {
      delete next[key];
    }
  }
  return next as ModelOverrides;
}

/** Apply a preset, which is one choice of provider and model for every phase. */
export function applyPreset(
  overrides: ModelOverrides,
  preset: ModelOverrides
): ModelOverrides {
  return replaceProviderAndModel(overrides, preset, [
    ...Object.keys(overrides),
    ...Object.keys(preset),
  ]);
}

export function phaseLabel(key: string): string {
  return MODEL_OVERRIDE_PHASES.find((phase) => phase.key === key)?.label ?? key;
}

export function providerLabel(provider: string): string {
  return (
    PROVIDER_OPTIONS.find((option) => option.value === provider)?.label ??
    provider
  );
}

export function modelLabel(model: string): string {
  return (
    Object.values(MODELS_BY_PROVIDER)
      .flat()
      .find((option) => option.value === model)?.label ?? model
  );
}

function describeField(key: string, value: unknown): string {
  if (key === "routingRules" && Array.isArray(value)) {
    return `${value.length} routing ${value.length === 1 ? "rule" : "rules"}`;
  }
  let text = typeof value === "object" ? JSON.stringify(value) : String(value);
  if (key === "provider" || key === "fallbackProvider") {
    text = providerLabel(text);
  } else if (key === "model" || key === "fallbackModel") {
    text = modelLabel(text);
  }
  return `${FIELD_LABELS[key] ?? key} ${text}`;
}

function describeFields(
  phase: ModelOverrideConfig,
  include: (key: string) => boolean
): string[] {
  const known = Object.keys(FIELD_LABELS);
  const rank = (key: string) =>
    known.includes(key) ? known.indexOf(key) : known.length;
  return Object.entries(phase)
    .filter(([key, value]) => isSet(value) && include(key))
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([key, value]) => describeField(key, value));
}

/**
 * What is set for a phase that its row's provider and model controls do not show.
 * A model without a provider is not listed: the row shows it in the model's place.
 */
export function hiddenFields(
  phase: ModelOverrideConfig | null | undefined
): string[] {
  if (!phase) return [];
  const { provider, model } = phase;
  const models = provider ? MODELS_BY_PROVIDER[provider] : undefined;
  return describeFields(phase, (key) => {
    if (key === "provider") {
      return !PROVIDER_OPTIONS.some((option) => option.value === provider);
    }
    if (key === "model") {
      return (
        Boolean(provider) && !models?.some((option) => option.value === model)
      );
    }
    return true;
  });
}

/**
 * What a form that lists `phaseKeys` could not set again after a reset, one line per
 * phase: fields without a control, everything of a phase it does not list, and a model
 * without a provider, unless a preset brings that back.
 */
export function unrecoverableOverrides(
  overrides: ModelOverrides,
  phaseKeys: string[]
): string[] {
  const isPreset = detectPreset(overrides) !== "custom";
  return overriddenPhases(overrides).flatMap((key) => {
    const phase = (overrides as OverrideMap)[key]!;
    let fields = hiddenFields(phase);
    if (!phaseKeys.includes(key)) {
      fields = describeFields(phase, () => true);
    } else if (phase.model && !phase.provider && !isPreset) {
      fields = [describeField("model", phase.model), ...fields];
    }
    return fields.length > 0
      ? [`${phaseLabel(key)}: ${fields.join(", ")}`]
      : [];
  });
}

/** Everything set in an override map, one line per phase. */
export function describeOverrides(
  overrides: ModelOverrides | null | undefined
): string[] {
  return overriddenPhases(overrides).map((key) => {
    const phase = (overrides as OverrideMap)[key]!;
    return `${phaseLabel(key)}: ${describeFields(phase, () => true).join(", ")}`;
  });
}
