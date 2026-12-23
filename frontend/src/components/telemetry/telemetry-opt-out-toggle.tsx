"use client";

/**
 * The control a person uses to stop this browser reporting errors and speed.
 *
 * Plan 2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry,
 * Phase 7. No page renders it yet: the privacy notice does, in Phase 8.
 *
 * It shows what holds, never the last click. The browser's own signal outranks
 * the setting, and a browser may refuse to keep the setting at all.
 */

import { useId, useSyncExternalStore } from "react";

import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  installBeacon,
  isReportingActive,
  optOutReason,
  setReporting,
} from "@/lib/telemetry/beacon";

const STATE_TEXT = {
  on: "On",
  local_setting: "Off: you switched it off in this browser",
  browser_signal:
    "Off: your browser asks sites not to track you (Global Privacy Control or Do Not Track)",
  not_saved:
    "Off until the page is loaded again: your browser did not save the setting",
  inactive: "Error reporting is not active on this site",
} as const;

type ReportingState = keyof typeof STATE_TEXT;

const listeners = new Set<() => void>();

function read(): ReportingState {
  if (!isReportingActive()) return "inactive";
  return optOutReason() ?? "on";
}

/**
 * Follow the setting, and make "On" true: a page that loaded opted out has no
 * beacon, and another tab may have switched it back on since. Installing does
 * nothing while anything opts this browser out.
 */
function subscribe(onChange: () => void): () => void {
  // Another tab changing the setting. A browser does not tell the tab that did.
  const onStorage = () => {
    installBeacon();
    onChange();
  };
  installBeacon();
  listeners.add(onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onStorage);
  };
}

/** The server cannot know what this browser holds, so it claims nothing. */
function readOnServer(): null {
  return null;
}

function onSwitched(on: boolean): void {
  setReporting(on);
  for (const listener of listeners) listener();
}

export function TelemetryOptOutToggle() {
  const id = useId();
  const state = useSyncExternalStore<ReportingState | null>(
    subscribe,
    read,
    readOnServer
  );
  const decidedHere =
    state === "on" || state === "local_setting" || state === "not_saved";

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3">
        <Switch
          id={id}
          data-testid="privacy-telemetry-opt-out"
          checked={state === "on"}
          disabled={!decidedHere}
          onCheckedChange={onSwitched}
          aria-describedby={`${id}-state`}
        />
        <Label htmlFor={id}>
          Send error and speed reports from this browser
        </Label>
      </div>
      <p
        id={`${id}-state`}
        role="status"
        data-testid="privacy-telemetry-opt-out-state"
        className="text-sm text-muted-foreground"
      >
        {state && STATE_TEXT[state]}
      </p>
    </div>
  );
}
