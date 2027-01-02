/**
 * Does the plan go on by itself, and when? Worked out from its starts.
 */

import type { DueStart, FailedStart, Start, WaitReading } from "./starts";
import type { Wait } from "./waits";
import { afterWhen, HOUR, onDayWords, sinceWords } from "./words";

export type Outlook =
  /** A session's turn has come, and it has not started. */
  | { kind: "due"; start: DueStart }
  /** A session starts once something has happened. */
  | { kind: "will_start"; sentence: string }
  /** It waits, and nothing starts afterwards. `lost` says why a session that
   *  was promised can no longer start. */
  | { kind: "waits_only"; sentence: string; lost: string | null }
  /** What it waits for can no longer happen. */
  | { kind: "cannot"; sentence: string }
  | { kind: "none" };

/** "when #4760 lands in qontinui-coord", "3 days after #4760 lands in …". */
function whenWords(w: Wait): string {
  return w.kind === "date" ? afterWhen(w.line) : `when ${afterWhen(w.line)}`;
}

/** When a start that hangs on dates alone takes place. */
function startsOn(dueAt: number, orEarlier: boolean, now: number): string {
  const late = now - dueAt;
  if (late > HOUR)
    return `The next session was due ${onDayWords(dueAt, now)} and has not started.`;
  if (late >= 0) return "The next session is due now.";
  return `The next session is set to start ${onDayWords(dueAt, now)}${orEarlier ? ", or earlier" : ""}.`;
}

function afterAll(start: Start, now: number): string {
  const { waits, notBefore } = start;
  const [only] = waits;
  const notEarlier =
    notBefore !== null && notBefore > now
      ? `, and not before ${onDayWords(notBefore, now).replace(/^on /, "")}`
      : "";
  if (waits.length === 1 && only)
    return `The next session is set to start ${whenWords(only)}${notEarlier}.`;
  const things = waits.every((w) => w.kind === "repository")
    ? "repositories below have room for new work"
    : "things below have happened";
  return `The next session is set to start when ${waits.length === 2 ? "both" : `all ${waits.length}`} ${things}${notEarlier}.`;
}

function whenItStarts(starts: readonly Start[], now: number): string {
  // One that waits for nothing else can still be paused.
  if (starts.some((s) => s.waits.length === 0 && (s.dueAt ?? 0) <= now))
    return "The next session is due now.";
  const dates = starts.flatMap((s) => (s.dueAt === null ? [] : [s.dueAt]));
  const others = starts.filter((s) => s.dueAt === null);
  if (dates.length > 0)
    return startsOn(Math.min(...dates), others.length > 0, now);
  const waits = new Set(others.flatMap((s) => s.waits));
  const [start] = others;
  const [thing] = waits;
  if (others.length === 1 && start && start.together !== null)
    return afterAll(start, now);
  if (waits.size === 1 && thing)
    return `The next session is set to start ${whenWords(thing)}.`;
  if (others.length === 1)
    return `A session starts after one or all of the ${waits.size} things below. Which is not known yet.`;
  return `The next session is set to start after ${
    others.every((s) => s.waits.length === 1) ? "any one" : "some"
  } of the ${waits.size} things below. No date is known.`;
}

/** "It waits until #4760 lands in qontinui-coord, but it was closed …". */
function whyNot(waits: readonly Wait[]): string {
  const [first] = waits;
  if (!first) return "";
  const thing = afterWhen(first.line);
  if (first.gaveUp)
    return `Coord stopped checking whether ${thing}, so nothing starts.`;
  const only = `It waits until ${thing}, but ${first.impossible}.`;
  return waits.length === 1
    ? only
    : `${only} The other ${
        waits.length === 2 ? "thing" : `${waits.length - 1} things`
      } it waits for cannot happen either.`;
}

function waitsOnly(open: readonly Wait[], now: number): string {
  const [only] = open;
  const what =
    open.length > 1 || !only
      ? `It waits for ${open.length} things.`
      : only.dueAt !== null
        ? only.dueAt < now
          ? `It waits for a date that has passed: ${only.line}.`
          : `It waits for a date: ${only.line}.`
        : `It waits until ${afterWhen(only.line)}.`;
  return `${what} After ${open.length > 1 ? "them" : "that"}, nothing is set to start.`;
}

export function outlookOf(w: WaitReading, now: number): Outlook {
  if (w.due) return { kind: "due", start: w.due };
  const possible = w.starts.filter((s) => s.possible);
  if (possible.length > 0)
    return { kind: "will_start", sentence: whenItStarts(possible, now) };
  const open = w.waits.filter((x) => x.impossible === null);
  const dead = w.waits.filter((x) => x.impossible !== null);
  if (open.length > 0)
    return {
      kind: "waits_only",
      sentence: waitsOnly(open, now),
      // Every start that is left hangs on one of these.
      lost:
        w.starts.length > 0 && dead.length > 0
          ? `A session was to follow. ${whyNot(dead)}`
          : null,
    };
  return dead.length > 0
    ? { kind: "cannot", sentence: whyNot(dead) }
    : { kind: "none" };
}

/** "A session was due on 3 December, but it did not start: …". */
export function didNotStartWords(failed: FailedStart, now: number): string {
  return `A session was due ${onDayWords(failed.at, now)}, but it did not start: ${failed.reason}.`;
}

/** "A session has been due since 17:58. Coord starts it when …". */
export function dueWords(due: DueStart, now: number): string {
  const next = due.reason
    ? `It has not started yet: ${due.reason}.`
    : "Coord starts it when a computer has room.";
  return `A session has been due ${sinceWords(due.since, now)}. ${next}`;
}
