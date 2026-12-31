import React from "react";
import {
  differenceInCalendarDays,
  format,
  isSameDay,
  isSameYear,
  subDays,
} from "date-fns";
import { MousePointer2, Keyboard, Move, Eye, AlertCircle } from "lucide-react";
import type { components } from "@/lib/api-client/generated-types";
import type { TestRunStatus } from "@/services/testing-service";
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

/** Said in place of a page's runs while no project is known. */
export const CHOOSE_PROJECT = "Choose a project to see its runs.";

export type RunType = components["schemas"]["RunType"];

export const RUN_STATUS_WORDS: Record<TestRunStatus, string> = {
  completed: "Completed",
  failed: "Failed",
  timeout: "Timed out",
  cancelled: "Cancelled",
  running: "Running",
  paused: "Paused",
  pending: "Pending",
};

export const RUN_TYPE_WORDS: Record<RunType, string> = {
  live_automation: "Automation",
  qa_test: "QA test",
  integration_test: "Integration test",
  recording: "Recording",
  debug: "Trial run",
};

/** A run that has not ended is not judged, and its page follows it. */
export const isGoing = (status: TestRunStatus) =>
  status === "running" || status === "paused" || status === "pending";

/** Nothing was done on the real application. */
export const isSimulated = (execution_mode: string | null | undefined) =>
  execution_mode === "mock" || execution_mode === "screenshot";

/** What the API or its steps say of a run. */
export interface RunFacts {
  status: TestRunStatus;
  /** Null while nobody has counted them. */
  failed_steps: number | null;
  run_type?: RunType;
  execution_mode?: string | null;
}

export interface RunVerdict {
  status: TestRunStatus;
  /**
   * - `done`: the run did its job. It ended as completed, and no step failed.
   * - `not_done`, `cancelled`: it ended in any other way, so it did not.
   * - `going`: it has not ended.
   * - `not_judged`: a trial run, a recording or a simulated run.
   * - `unknown`: it completed, and its failed steps are not counted yet.
   */
  kind: "done" | "not_done" | "cancelled" | "going" | "not_judged" | "unknown";
  /** The run or one of its steps failed, whether or not it is judged. */
  hasFailed: boolean;
}

/**
 * Whether a run did its job. Every page that judges a run asks here, so no two
 * of them can say different things about it.
 */
export function runVerdict({
  status,
  failed_steps,
  run_type,
  execution_mode,
}: RunFacts): RunVerdict {
  const hasFailed =
    status === "failed" || status === "timeout" || (failed_steps ?? 0) > 0;
  const kind = (): RunVerdict["kind"] => {
    if (isGoing(status)) return "going";
    if (
      run_type === "debug" ||
      run_type === "recording" ||
      isSimulated(execution_mode)
    )
      return "not_judged";
    if (status === "cancelled") return "cancelled";
    if (hasFailed) return "not_done";
    return failed_steps === null ? "unknown" : "done";
  };
  return { status, kind: kind(), hasFailed };
}

/** "1 step", "2 steps" */
export const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** "1 failed of 12" */
export function formatStepCount(steps: {
  total: number;
  failed: number;
}): string {
  return steps.total === 0
    ? "no steps"
    : `${steps.failed} failed of ${steps.total}`;
}

type Clock = "HH:mm" | "HH:mm:ss";

/** "28 Dec 22:10", with the year when it is another one. */
export function formatRunTime(
  time: string | number | Date,
  now: number = Date.now(),
  clock: Clock = "HH:mm"
): string {
  const date = new Date(time);
  return format(
    date,
    isSameYear(date, now) ? `d MMM ${clock}` : `d MMM yyyy ${clock}`
  );
}

/** "09:12", with the date when it is another day. */
export function formatSince(
  time: string | number | Date,
  now: number = Date.now(),
  clock: Clock = "HH:mm"
): string {
  return isSameDay(new Date(time), now)
    ? format(new Date(time), clock)
    : formatRunTime(time, now, clock);
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** With fewer runs nobody can say what is usual. */
const FEWEST_RUNS = 5;

/** A long pause of the last weeks, in the API's words. */
export type LongPause = components["schemas"]["Pause"];

/**
 * The usual pause between the starts of an automation's last runs (newest
 * first): their median. A longer one that begins on the weekday of the last run
 * takes its place, so an automation that rests at the weekend is not missed on
 * Sunday. It must have done so in both of the last two weeks: once can be an
 * outage. For one whose first run is not that old, once is enough. The last
 * runs of one that runs several times a day reach back to no weekend, so
 * `longPauses` count for this, too. Null when there are too few runs to tell.
 *
 * A week without a run on that weekday, as with a holiday, does not say how long
 * a rest after it is: the day lies in a long pause that began earlier. The other
 * week then decides alone, unless it had no run on that weekday either, or the
 * same pause began on it. Then a week's rest is what was left of its pause on
 * that weekday, from the time of the last run on, and the shorter rest decides.
 * After two free Fridays, or a closed week, that is still "until Monday".
 *
 * A pause that lies over both days is no habit. Nor is one that lies over the day
 * a week ago and began with the first run of an automation younger than two
 * weeks: that run was a try. Two separate outages, one that began two weeks ago
 * and one that lies over the day a week ago, do pass for a habit.
 */
export function usualPause(
  starts: number[],
  longPauses: LongPause[] = [],
  firstStart: number | undefined = starts.at(-1)
): number | null {
  const [last] = starts;
  if (last === undefined || starts.length < FEWEST_RUNS) return null;
  const pauses = starts
    .slice(1)
    .map((start, index) => ({ start, length: starts[index]! - start }));
  const lengths = pauses.map(({ length }) => length).sort((a, b) => a - b);
  const middle = (lengths.length - 1) / 2;
  const median =
    (lengths[Math.floor(middle)]! + lengths[Math.ceil(middle)]!) / 2;

  // Weekdays are those of the reader.
  const daysBefore = (start: number) => differenceInCalendarDays(last, start);
  const all = longPauses
    .map(({ began_at, seconds }) => ({
      start: Date.parse(began_at),
      length: seconds * 1000,
    }))
    .concat(pauses);
  const isOlder = firstStart !== undefined && daysBefore(firstStart) >= 14;
  const week = (days: number) => {
    /** The pause in which the whole day lies. */
    const around = all.find(
      ({ start, length }) =>
        daysBefore(start) > days &&
        daysBefore(start + length) < days &&
        (isOlder || start !== firstStart)
    );
    const begun = all.filter(({ start }) => daysBefore(start) === days);
    return {
      around,
      rest: around
        ? around.start + around.length - subDays(last, days).getTime()
        : Math.max(0, ...begun.map(({ length }) => length)),
    };
  };

  const aWeekAgo = week(7);
  if (!isOlder) return Math.max(median, aWeekAgo.rest);
  const twoWeeksAgo = week(14);
  const [later, earlier] = [aWeekAgo.around, twoWeeksAgo.around];
  let rest = Math.min(aWeekAgo.rest, twoWeeksAgo.rest);
  if (later && later.start === earlier?.start) rest = 0;
  else if (earlier && !later) rest = aWeekAgo.rest;
  else if (later && !earlier && daysBefore(later.start) < 14)
    rest = twoWeeksAgo.rest;
  return Math.max(median, rest);
}

/** Whether an automation has not run for longer than usual. */
export function isLate(
  starts: number[],
  now: number,
  longPauses?: LongPause[],
  firstStart?: number
): boolean {
  const usual = usualPause(starts, longPauses, firstStart);
  if (usual === null) return false;
  const silence = now - starts[0]!;
  return silence > DAY && silence > usual * 1.1 && silence >= usual + 2 * HOUR;
}

/** Whether an automation was given up: it would ask for someone for ever. */
export function isUnused(
  lastRunAt: number,
  starts: number[],
  now: number,
  longPauses?: LongPause[],
  firstStart?: number
): boolean {
  const silence = now - lastRunAt;
  const usual = usualPause(starts, longPauses, firstStart) ?? 0;
  return silence > 30 * DAY && silence > 3 * usual;
}

/** "every day", "every 5 hours" */
export function describePause(pause: number): string {
  const every = (count: number, unit: string) =>
    count === 1 ? `every ${unit}` : `every ${count} ${unit}s`;
  const days = Math.round(pause / DAY);
  if (days === 7) return "every week";
  if (pause >= 20 * HOUR) return every(days, "day");
  const hours = Math.round(pause / HOUR);
  if (hours >= 1) return every(hours, "hour");
  return every(Math.max(1, Math.round(pause / 60_000)), "minute");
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

/** The kind of a step as a reader sees it: "go_to_state" is "Go to state". */
export function formatStepKind(kind: string): string {
  const words = kind.replaceAll("_", " ").replace(/^ai /, "AI ");
  return words.charAt(0).toUpperCase() + words.slice(1);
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
