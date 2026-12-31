/**
 * Tells the sync about every edit of the open project
 *
 * One subscription on the automation store, for the life of the page. An edit
 * is any `set` that replaces a field of the project's configuration, whichever
 * action made it; the store writes immutably, so comparing references finds
 * them all. Writes that are not edits (a load, a reset, a screenshot sync) are
 * wrapped in `withoutTracking` where they are made.
 */

import { useAutomationStore } from "@/stores/automation";
import {
  CONFIGURATION_FIELDS,
  type ConfigurationField,
} from "@/stores/automation/configuration";
import type { EntityType } from "./change-tracker";
import { syncCoordinator } from "./sync-coordinator";
import { isTrackingSuppressed } from "./tracking-suppression";

const ENTITY_TYPES: Record<ConfigurationField, EntityType> = {
  workflows: "workflow",
  states: "state",
  transitions: "transition",
  images: "image",
  screenshots: "screenshot",
  schedules: "schedule",
  settings: "settings",
  categories: "category",
  contexts: "context",
};

let started = false;

/** Start tracking. Calling it again does nothing. */
export function startAutomationEditTracking(): void {
  if (started) return;
  started = true;
  useAutomationStore.subscribe((state, previous) => {
    if (isTrackingSuppressed()) return;
    const field = CONFIGURATION_FIELDS.find(
      (name) => state[name] !== previous[name]
    );
    if (field === undefined) return;
    syncCoordinator.trackChange({
      entityType: ENTITY_TYPES[field],
      entityId: field,
      changeType: "update",
      timestamp: Date.now(),
    });
  });
}
