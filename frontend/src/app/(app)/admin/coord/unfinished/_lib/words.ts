/** Small wording helpers for the Unfinished page (no fetching, no React). */

const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

/** "1 session", "3 sessions". */
export function counted(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
}

/**
 * A time as this page writes it: "14:31" for today, "22 Dec, 14:31" for any
 * other day. Null when there is no readable time, so that every caller has to
 * say what the missing time means.
 */
export function clockTime(
  at: string | number | null | undefined,
  now: number
): string | null {
  if (at === null || at === undefined || at === "") return null;
  const then = new Date(at);
  if (Number.isNaN(then.getTime())) return null;
  const today = new Date(now);
  const clock = then.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });
  if (then.toDateString() === today.toDateString()) return clock;
  const day = then.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    ...(then.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
  });
  return `${day}, ${clock}`;
}

/** "since 14:31", also when the time itself is missing. */
export function sinceWhen(at: string | null | undefined, now: number): string {
  return `since ${clockTime(at, now) ?? "an unknown time"}`;
}

/** Whether `at` is more than a day old. A time that is not readable is not. */
export function isOverADay(
  at: string | null | undefined,
  now: number
): boolean {
  if (at === null || at === undefined) return false;
  return now - new Date(at).getTime() > DAY_MS;
}
