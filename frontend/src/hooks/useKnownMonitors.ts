"use client";

import { useRunnerMonitors } from "@/hooks/useRunnerMonitors";
import type { RunnerMonitor } from "@/lib/schemas/geometry";

const NONE: RunnerMonitor[] = [];

/**
 * The monitors whose place on the desktop is known: those of the connected
 * runner. Without one there are none, and not the default that
 * useRunnerMonitors gives for display.
 */
export function useKnownMonitors(options?: {
  enabled?: boolean;
}): RunnerMonitor[] {
  const { monitors, isRunnerConnected } = useRunnerMonitors(options);
  return isRunnerConnected ? monitors : NONE;
}
