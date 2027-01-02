/**
 * The first line of the Activity page: does anything need the operator, does the
 * overlord work, and how old is what the page shows.
 *
 * Red means that something waits for the operator, and only that. Amber means that
 * the page cannot know. The first sentence gives the reason for the colour.
 */

import type { HealthStripLevel } from "@/components/console";
import type {
  ActivityGroup,
  ActivityHours,
  ActivityPart,
  ActivityPartName,
  OverlordActivity,
} from "@/lib/api/operations/overlordActivity";
import { DAY, ago, clock, counted, day, timeOf, upperFirst } from "./words";

export interface StateLine {
  level: HealthStripLevel;
  headline: string;
  /** Whole sentences. */
  detail: string[];
  /** "As of 14:02.": apart from the rest, because it changes without any news. */
  read: string | null;
}

/** The parts of the overlord, as they are called inside a sentence. */
export const PART_NAMES: Record<ActivityPartName, string> = {
  open_tabs: "round over the open tabs",
  closed_sessions: "half-hourly check of closed sessions",
  follow_ups: "follow-ups that did not start",
  daily_check: "daily check of finishes",
  single_runs: "one session at a time (/next-move)",
};

/** The parts that look at sessions. The daily check looks at finishes only. */
const LOOKING: readonly ActivityPartName[] = [
  "open_tabs",
  "closed_sessions",
  "follow_ups",
  "single_runs",
];

export const WINDOW_WORDS: Record<ActivityHours, string> = {
  24: "24 hours",
  168: "7 days",
  720: "30 days",
};

interface LastLook {
  at: string;
  /** Known when the newest look is one of the lines. */
  computer: string | null;
}

function isRecent(look: LastLook, now: number): boolean {
  return now - (timeOf(look.at) ?? 0) <= DAY;
}

export function lastLook(activity: OverlordActivity): LastLook | null {
  const looks: LastLook[] = activity.parts
    .filter((p) => LOOKING.includes(p.part))
    .flatMap((p) => (p.last_at ? [{ at: p.last_at, computer: null }] : []));
  for (const line of activity.lines) {
    looks.push({ at: line.at, computer: line.computer });
  }
  const time = (look: LastLook) => timeOf(look.at) ?? 0;
  return looks.reduce<LastLook | null>(
    (newest, look) =>
      newest === null ||
      time(look) > time(newest) ||
      (time(look) === time(newest) && newest.computer === null)
        ? look
        : newest,
    null
  );
}

/** "at least " while a part of the window could not be read. */
export function atLeast(activity: OverlordActivity): string {
  return activity.complete ? "" : "at least ";
}

/** What needs you, and what may: the same in every window, but for the follow-ups. */
function needs(activity: OverlordActivity, then: boolean): string {
  const waiting = activity.counts.needs_you;
  const may = activity.may_need_you.length;
  const asking = activity.follow_ups_asking;
  const left = `${counted(asking, "follow-up", "follow-ups")} left a question for you.`;
  if (waiting > 0) {
    const sure = `${atLeast(activity)}${counted(waiting, "session needs", "sessions need")} you`;
    return `${upperFirst(sure)}${may > 0 ? `, and ${may} more may` : ""}.${asking > 0 ? ` ${left}` : ""}`;
  }
  const nothing = then ? "Nothing needed you then" : "Nothing needs you";
  const known = activity.complete ? "" : " in what could be read";
  const older = may > 0 ? ` ${counted(may, "session", "sessions")} may.` : "";
  return asking > 0 ? `${left}${older}` : `${nothing}${known}.${older}`;
}

/** Why it cannot be said that the overlord works; empty while it does. */
function doubts(
  activity: OverlordActivity,
  look: LastLook | null,
  now: number
): string[] {
  const named = (state: ActivityPart["state"]) =>
    activity.parts
      .filter((p) => p.state === state)
      .map((p) => PART_NAMES[p.part]);
  const late = named("late");
  const unknown = named("unknown");
  const found: string[] = [];
  if (look === null && unknown.length === 0) {
    found.push(`No look in the last ${WINDOW_WORDS[activity.hours]}.`);
  } else if (look !== null && !isRecent(look, now)) {
    found.push(`No look since ${clock(look.at, now)}.`);
  }
  if (late.length > 0) {
    const verb = late.length === 1 ? "is" : "are";
    found.push(`The ${late.join(" and the ")} ${verb} late.`);
  }
  if (unknown.length > 0) {
    found.push(`Last run not known: ${unknown.join(", ")}.`);
  }
  return found;
}

/** The runs that judged nothing because they could not read their rules. */
function couldNotStart(activity: OverlordActivity, now: number): string | null {
  const held = activity.could_not_start;
  if (held === null) return "How many runs could not start is not known.";
  if (held.count === 0) return null;
  const later = (timeOf(held.since) ?? 0) > (timeOf(activity.since) ?? 0);
  const since = later ? ` since ${day(held.since, now)}` : "";
  return `${counted(held.count, "run", "runs")} could not start${since}.`;
}

export function stateLine(
  activity: OverlordActivity | null,
  /** The newest read failed; `activity` is then the one before it. */
  failed: boolean,
  now: number
): StateLine {
  if (activity === null) {
    return {
      level: "amber",
      headline: failed
        ? "Not known: the records could not be read."
        : "Reading the records…",
      detail: [],
      read: null,
    };
  }

  const look = lastLook(activity);
  const doubt = doubts(activity, look, now);
  const readAt = clock(activity.read_at, now);
  const where = look?.computer ? ` (${look.computer})` : "";
  const detail = [
    failed && `The last refresh failed: this is how it stood at ${readAt}.`,
    look && isRecent(look, now) && `Last look ${ago(look.at, now)}${where}.`,
    couldNotStart(activity, now),
    !activity.complete &&
      (activity.gap ?? "Some of the records could not be read."),
  ].filter((words) => typeof words === "string");
  const say = (level: HealthStripLevel, ...sentences: string[]): StateLine => ({
    level,
    headline: sentences.join(" "),
    detail,
    read: `As of ${readAt}.`,
  });

  if (activity.counts.needs_you > 0 || activity.follow_ups_asking > 0) {
    return say("red", needs(activity, false), ...doubt);
  }
  if (failed) {
    const since = `Not known since ${readAt}.`;
    return say("amber", since, needs(activity, true), ...doubt);
  }
  if (doubt.length > 0 || !activity.complete) {
    return say("amber", ...doubt, needs(activity, false));
  }
  return say("green", "Working.", needs(activity, false));
}

/** What a phone shows in place of the badges. Null: no look in the window. */
export function countsSentence(activity: OverlordActivity): string | null {
  const count = (group: ActivityGroup, one: string, many = one) => {
    const n = activity.counts[group];
    return n > 0 ? [counted(n, one, many)] : [];
  };
  const counts = [
    ...count("finished", "finished"),
    ...count("work_left", "with work left"),
    ...count("messages", "told to go on"),
    ...count("went_on", "went on by itself", "went on by themselves"),
    ...count("unreadable", "could not be read"),
    ...count("follow_ups", "follow-up", "follow-ups"),
  ];
  const time = `Last ${WINDOW_WORDS[activity.hours]}`;
  const sure = activity.complete ? "" : ", at least";
  return counts.length > 0 ? `${time}${sure}: ${counts.join(", ")}.` : null;
}
