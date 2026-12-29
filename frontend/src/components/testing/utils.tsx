import React from "react";
import { MousePointer2, Keyboard, Move, Eye, AlertCircle } from "lucide-react";
import type {
  ExecutionStep,
  ActionStep,
  PlaybackFrame,
  ActionAnimation,
} from "@/types/integration-testing";

export function resolveName(id: string, nameMap?: Map<string, string>): string {
  return nameMap?.get(id) ?? id;
}

export function formatDuration(ms: number): string {
  if (ms === 0) return "0ms (virtual)";
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60000)}m ${((ms % 60000) / 1000).toFixed(0)}s`;
}

/**
 * How long a run took. A run gets its duration when it ends. Its start comes
 * from the server's clock and its end from the runner's, so a runner that is
 * behind can give a negative number, which says nothing.
 */
export function formatRunDuration(seconds: number | null): string {
  if (seconds === null) return "not finished";
  if (seconds < 0) return "unknown";
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** Stands at the head of a coverage list: what its numbers count. */
export const STATE_EXPLANATION =
  "A state is a part of your application's screen that the automation recognises.";

/** What the list of states counts, and why it can be shorter than the head says. */
export const STATE_LIST_EXPLANATION =
  "How many steps ended in each state. A state can be missing here: the one the run began in, or one that was on the screen at the same time as another.";

/** Stands in place of a list of states without a row. */
export const NO_STATE = "No step recorded the state it ended in.";

/**
 * The coverage of a run in words. Without a recorded total there is no
 * percentage: nobody knows what the visited states are a share of.
 */
export function formatCoverage({
  coverage_percentage,
  states_covered,
  total_states,
}: {
  coverage_percentage: number | null;
  states_covered: number;
  total_states: number | null;
}): { percentage: string | null; states: string } {
  if (coverage_percentage === null || total_states === null) {
    return {
      percentage: null,
      states: `States visited: ${states_covered} (total not recorded)`,
    };
  }
  return {
    percentage: `${coverage_percentage.toFixed(1)}%`,
    states: `${states_covered} / ${total_states} ${total_states === 1 ? "state" : "states"}`,
  };
}

export function getActionIcon(step: ActionStep): React.ReactNode {
  switch (step.action_type) {
    case "click":
      return <MousePointer2 className="w-16 h-16 text-green-400" />;
    case "type":
      return <Keyboard className="w-16 h-16 text-yellow-400" />;
    case "drag":
      return <Move className="w-16 h-16 text-orange-400" />;
    case "find":
      return <Eye className="w-16 h-16 text-blue-400" />;
    default:
      return <AlertCircle className="w-16 h-16 text-text-muted" />;
  }
}

export function generatePlaybackFrame(
  step: ExecutionStep,
  index: number
): PlaybackFrame {
  const frame: PlaybackFrame = {
    step_index: index,
    step_type: step.type,
    screenshot_url: null,
    active_states: [],
    timestamp: step.timestamp,
    highlight_regions: [],
  };

  switch (step.type) {
    case "state_discovery":
      frame.active_states = step.active_states;
      break;
    case "path_calculation":
      frame.active_states = step.current_states;
      break;
    case "action":
      frame.screenshot_url = step.screenshot_url || null;
      frame.active_states = step.from_states;
      if (step.match_location) {
        frame.highlight_regions.push({
          x: step.match_location.x,
          y: step.match_location.y,
          width: step.match_location.width,
          height: step.match_location.height,
          label: step.pattern_name,
          color: step.result.success ? "#22C55E" : "#EF4444",
          style: "solid",
        });
      }
      break;
    case "state_update":
      frame.active_states = step.new_active_states;
      break;
  }

  return frame;
}

export function getAnimationForAction(
  step: ActionStep
): ActionAnimation | null {
  const location = step.match_location;

  switch (step.action_type) {
    case "click":
      return location
        ? {
            animation_type: "click_ripple",
            start_position: {
              x: location.x + location.width / 2,
              y: location.y + location.height / 2,
            },
            duration_ms: 500,
          }
        : null;

    case "type":
      return location
        ? {
            animation_type: "type_indicator",
            start_position: { x: location.x, y: location.y },
            text: step.input_data?.text || "...",
            duration_ms: 1000,
          }
        : null;

    case "drag":
      return step.input_data?.from && step.input_data?.to
        ? {
            animation_type: "drag_path",
            start_position: step.input_data.from,
            end_position: step.input_data.to,
            duration_ms: 800,
          }
        : null;

    case "scroll":
      return location
        ? {
            animation_type: "scroll_indicator",
            start_position: {
              x: location.x + location.width / 2,
              y: location.y + location.height / 2,
            },
            duration_ms: 600,
          }
        : null;

    default:
      return null;
  }
}
