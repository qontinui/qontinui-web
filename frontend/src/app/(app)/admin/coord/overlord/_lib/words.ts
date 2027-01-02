/**
 * Numbers and times in the words of the Activity page. Each function takes the
 * present as an argument, so that a line reads the same in a test.
 */

const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** From here on a date needs its year to be understood. */
export const HALF_A_YEAR = 183 * DAY;

export const NOT_KNOWN = "not known";

/** "1 session", "12 sessions", "1,164 sessions". */
export function counted(n: number, one: string, many: string): string {
  return `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
}

export function upperFirst(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** `text` in at most `max` characters, cut at a word. */
export function shortened(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const atWord = text[max] === " " ? cut : cut.replace(/\s+\S*$/, "");
  return `${atWord.trimEnd()}…`;
}

/** Milliseconds of an ISO time; null when there is none or it cannot be read. */
export function timeOf(iso: string | null | undefined): number | null {
  const at = iso ? Date.parse(iso) : Number.NaN;
  return Number.isNaN(at) ? null : at;
}

function format(at: number, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-GB", options).format(at);
}

function hoursAndMinutes(at: number): string {
  return format(at, { hour: "2-digit", minute: "2-digit" });
}

function dayAndMonth(at: number, now: number): string {
  const far = Math.abs(now - at) > HALF_A_YEAR;
  return format(at, {
    day: "numeric",
    month: "long",
    ...(far ? { year: "numeric" } : {}),
  });
}

function midnight(at: number): number {
  return new Date(at).setHours(0, 0, 0, 0);
}

/** Days on the calendar between `at` and `now`: 0 today, 1 yesterday. */
function daysAgo(at: number, now: number): number {
  return Math.round((midnight(now) - midnight(at)) / DAY);
}

/** "less than a minute ago", "4 minutes ago", "3 hours ago", "2 days ago". */
export function ago(iso: string | null, now: number): string {
  const at = timeOf(iso);
  if (at === null) return NOT_KNOWN;
  const passed = now - at;
  if (passed < MINUTE) return "less than a minute ago";
  if (passed < HOUR) {
    return `${counted(Math.floor(passed / MINUTE), "minute", "minutes")} ago`;
  }
  if (passed < 2 * DAY) {
    return `${counted(Math.floor(passed / HOUR), "hour", "hours")} ago`;
  }
  return `${counted(Math.floor(passed / DAY), "day", "days")} ago`;
}

/** "14:02" for today, else "31 December, 14:02". */
export function clock(iso: string | null, now: number): string {
  const at = timeOf(iso);
  if (at === null) return NOT_KNOWN;
  return daysAgo(at, now) === 0
    ? hoursAndMinutes(at)
    : `${dayAndMonth(at, now)}, ${hoursAndMinutes(at)}`;
}

function nearDay(at: number, now: number): string | null {
  const days = daysAgo(at, now);
  if (days === 0) return "today";
  return days === 1 ? "yesterday" : null;
}

/** "today", "yesterday", else "25 December". */
export function day(iso: string | null, now: number): string {
  const at = timeOf(iso);
  if (at === null) return NOT_KNOWN;
  return nearDay(at, now) ?? dayAndMonth(at, now);
}

/** The same in the middle of a sentence: "today", "yesterday", else "on 25 December". */
export function onDay(iso: string | null, now: number): string {
  const at = timeOf(iso);
  if (at === null) return NOT_KNOWN;
  return nearDay(at, now) ?? `on ${dayAndMonth(at, now)}`;
}

/** "14:02" for today, "Friday 18:40" within a week, else "25 December, 18:40". */
export function sinceWords(iso: string | null, now: number): string {
  const at = timeOf(iso);
  if (at === null) return NOT_KNOWN;
  const days = daysAgo(at, now);
  return days > 0 && days < 7
    ? `${format(at, { weekday: "long" })} ${hoursAndMinutes(at)}`
    : clock(iso, now);
}

/** The time of a line: "14:02", "Fri 18:40", "25 Dec". */
export function shortTime(iso: string | null, now: number): string {
  const at = timeOf(iso);
  if (at === null) return NOT_KNOWN;
  const days = daysAgo(at, now);
  if (days === 0) return hoursAndMinutes(at);
  return days > 0 && days < 7
    ? `${format(at, { weekday: "short" })} ${hoursAndMinutes(at)}`
    : format(at, { day: "numeric", month: "short" });
}
