/**
 * The fields of a project configuration: what a save sends, what a load
 * replaces, and what counts as an edit. One list, so the three cannot differ.
 */

import { DEFAULT_PROJECT_SETTINGS } from "@/types/project-settings";
import type { AutomationStore, Category } from "./types";

export const CONFIGURATION_FIELDS = [
  "workflows",
  "states",
  "transitions",
  "images",
  "screenshots",
  "schedules",
  "settings",
  "categories",
  "contexts",
] as const;

export type ConfigurationField = (typeof CONFIGURATION_FIELDS)[number];

export const DEFAULT_PROJECT_NAME = "Untitled Project";

export const DEFAULT_CATEGORIES: Category[] = [
  { name: "Main", automationEnabled: true },
  { name: "Incoming Transitions", automationEnabled: false },
  { name: "Outgoing Transitions", automationEnabled: false },
];

/** What each field holds when a project does not have it. */
export function defaultConfigurationFields(): Pick<
  AutomationStore,
  ConfigurationField
> {
  return {
    workflows: [],
    states: [],
    transitions: [],
    images: [],
    screenshots: [],
    schedules: [],
    settings: DEFAULT_PROJECT_SETTINGS,
    categories: [...DEFAULT_CATEGORIES],
    contexts: [],
  };
}

/**
 * The other top-level fields of a configuration. The server keeps data there
 * that this editor does not show, such as `rag_config`. A save replaces the
 * whole configuration, so it has to send them back.
 */
export function otherConfigurationFields(
  configuration: Record<string, unknown> | null
): Record<string, unknown> {
  const own: readonly string[] = [...CONFIGURATION_FIELDS, "name", "version"];
  return Object.fromEntries(
    Object.entries(configuration ?? {}).filter(
      ([field]) => !own.includes(field)
    )
  );
}
