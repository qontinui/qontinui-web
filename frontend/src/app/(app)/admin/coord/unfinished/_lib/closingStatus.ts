/**
 * Whether closing works on one computer, with the sentence behind it and what
 * is already being done about it.
 */

import {
  AUTHOR_RED,
  INERT,
  UNKNOWN_AMBER,
  WAITING_AMBER,
  type AttentionMap,
  type RowStatus,
  type StatusPalette,
} from "@/components/console";
import {
  FALSE_CLOSE,
  heldReason,
  MEMORY_UNREADABLE,
  NO_MEMORY,
  whoEnds,
} from "./heldReasons";
import { isSilent, type Computer, type LeftOpenSession } from "./leftOpenRead";
import { clockTime, isOverADay, sinceWhen } from "./words";

/**
 * More sessions than this left open on one computer are a pile. Coord's alarm
 * opens above the same number.
 */
export const PILE_OVER = 5;

/**
 * Everybody's sessions left open there, which is what coord's alarm counts.
 * `leftOpen` is only the reader's own organisation.
 */
export function allLeftOpen({
  leftOpen,
  otherOrganisations,
}: Computer): number {
  return (leftOpen ?? 0) + (otherOrganisations ?? 0);
}

/**
 * Whether so many are left open there that coord's alarm opens. Never on a
 * silent computer: nobody knows what is open there now.
 */
export function isPile(computer: Computer): boolean {
  return !isSilent(computer) && allLeftOpen(computer) > PILE_OVER;
}

/** How many of a pile belong to another organisation; 0 without a pile. */
export function othersInPile(computer: Computer): number {
  return isPile(computer) ? (computer.otherOrganisations ?? 0) : 0;
}

export type ClosingKind =
  /** Finished sessions close by themselves there. */
  | "works"
  /** A pile. Nothing shows that closing has stopped there. */
  | "piled_up"
  /** A pile, and no tab has closed there since they finished. */
  | "stopped"
  /** Stopped by the runner: a tab was closed with work left, or its memory is gone. */
  | "paused"
  /** Stopped because the runner cannot read its settings file. */
  | "settings_unreadable"
  /** Switched off by a person. */
  | "switched_off"
  /** Off, and nothing there says whether a person switched it off. */
  | "off"
  /** Left open there, and the runner has never reported about closing. */
  | "too_old"
  /** Nothing left open, and the runner has never reported about closing. */
  | "silent"
  /** Coord has not heard from the computer lately, or ever. */
  | "not_heard"
  /** Too much of coord's answer was not read to tell. */
  | "unread";

export const CLOSING_ATTENTION_BY_KIND = {
  works: "none",
  piled_up: "waiting",
  stopped: "waiting",
  paused: "waiting",
  settings_unreadable: "waiting",
  switched_off: "author",
  off: "waiting",
  too_old: "author",
  silent: "waiting",
  not_heard: "waiting",
  unread: "waiting",
} satisfies AttentionMap<ClosingKind>;

export const CLOSING_BADGE_CLASS: Record<ClosingKind, string> = {
  works: INERT,
  piled_up: WAITING_AMBER,
  stopped: WAITING_AMBER,
  paused: WAITING_AMBER,
  settings_unreadable: WAITING_AMBER,
  switched_off: AUTHOR_RED,
  off: WAITING_AMBER,
  too_old: AUTHOR_RED,
  silent: UNKNOWN_AMBER,
  not_heard: UNKNOWN_AMBER,
  unread: UNKNOWN_AMBER,
};

export const CLOSING_AUTHOR_GLYPH_KINDS: ReadonlySet<ClosingKind> =
  new Set<ClosingKind>(["switched_off", "too_old"]);

export const CLOSING_PALETTE: StatusPalette<ClosingKind> = {
  badgeClass: CLOSING_BADGE_CLASS,
  authorGlyphKinds: CLOSING_AUTHOR_GLYPH_KINDS,
  doneGlyphKinds: new Set<ClosingKind>(["works"]),
};

const CLOSING_LABEL: Readonly<Record<ClosingKind, string>> = {
  works: "closing works",
  piled_up: "tabs pile up",
  stopped: "closing has stopped",
  paused: "closing is paused",
  settings_unreadable: "closing has stopped",
  switched_off: "closing is switched off",
  off: "closing is off",
  too_old: "too old to close tabs",
  silent: "closing UNKNOWN",
  not_heard: "UNKNOWN",
  unread: "UNKNOWN",
};

/** Whether the runner there says what holds a tab. Unread counts as yes. */
export function runnerReports({ closing }: Computer): boolean {
  return closing !== "not_reported";
}

/** Off, by what the runner there names as the cause. */
function offKind({ closingSource }: Computer): ClosingKind {
  switch (closingSource) {
    case "setting":
    case "machine_switch":
      return "switched_off";
    case "settings_unreadable":
      return "settings_unreadable";
    default:
      return "off";
  }
}

function closingKind(
  computer: Computer,
  sessions: readonly LeftOpenSession[]
): ClosingKind {
  const { heard, closing, leftOpen, lastClosedAt } = computer;
  if (isSilent(computer)) return "not_heard";
  if (heard === undefined || closing === undefined) return "unread";
  if (closing === "paused") return "paused";
  if (closing === "off") return offKind(computer);
  if (closing === "not_reported") {
    return (leftOpen ?? 0) > 0 ? "too_old" : "silent";
  }
  // Its runner says that closing works. Only the count can show otherwise.
  if (leftOpen === undefined) return "unread";
  if (!isPile(computer)) return "works";
  // It takes others' tabs to make the pile, and coord does not say when one of
  // those last closed.
  if (leftOpen <= PILE_OVER) return "piled_up";
  if (lastClosedAt === null) return "stopped";
  if (lastClosedAt === undefined) return "piled_up";
  const last = new Date(lastClosedAt).getTime();
  const finishedAfter = sessions.filter(
    ({ finished, statusSince }) =>
      finished && statusSince !== null && new Date(statusSince).getTime() > last
  ).length;
  return finishedAfter > PILE_OVER ? "stopped" : "piled_up";
}

/** Why the runner on `computer` has paused closing. */
export function whyPaused({ closingSource }: Computer): string {
  switch (closingSource) {
    case MEMORY_UNREADABLE:
      return NO_MEMORY;
    case FALSE_CLOSE:
      return "a tab was closed there with work left";
    case null:
    case undefined:
      return "of something that is not known here";
    default:
      return `of “${closingSource}”`;
  }
}

/** The sentence behind the badge: why, and who ends it. */
function closingReason(
  kind: ClosingKind,
  computer: Computer,
  own: boolean | null,
  now: number
): string {
  const since = sinceWhen(computer.closingSince, now);
  switch (kind) {
    case "works":
      return "Finished sessions close by themselves there.";
    case "piled_up":
      return `More than ${PILE_OVER} sessions that finished more than three hours ago are still open there.`;
    case "stopped":
      return "Sessions finish there, and no tab closes any more.";
    case "paused":
      return `Paused ${since}, because ${whyPaused(computer)}. The hourly job lifts the pause once it has the cause.`;
    case "settings_unreadable":
      return `Stopped ${since}: the settings file there cannot be read. The hourly job ends this.`;
    case "switched_off":
      return `Switched off ${since}. Only ${own === true ? "you" : "its owner"} can switch it on again.`;
    case "off":
      return `Off ${since}. ${whoEnds(heldReason("closing_off"), own)}`;
    case "too_old":
      return own === true
        ? "The runner there is too old to close tabs. Restart it when it suits you."
        : "The runner there is too old to close tabs. Its owner can restart it.";
    case "silent":
      return "Its runner has not reported about closing yet, so whether closing works there is not known.";
    case "not_heard":
      return "What is open there now is not known.";
    case "unread":
      return "Whether closing works there could not be read.";
  }
}

/**
 * Whether closing works on `computer`. `sessions` are the ones left open
 * there, `own` whether it is the reader's computer (null = not read).
 */
export function closingStatus(
  computer: Computer,
  sessions: readonly LeftOpenSession[],
  own: boolean | null,
  now: number
): RowStatus<ClosingKind> {
  const kind = closingKind(computer, sessions);
  return {
    kind,
    label: CLOSING_LABEL[kind],
    reason: closingReason(kind, computer, own, now),
    attention: CLOSING_ATTENTION_BY_KIND[kind],
  };
}

/** The badge says these well enough; the others need their sentence shown. */
const SAID_BY_THE_BADGE: ReadonlySet<ClosingKind> = new Set<ClosingKind>([
  "works",
  "piled_up",
  "stopped",
]);

/** The sentence under a computer's line, when its badge does not say it all. */
export function closingNote(closing: RowStatus<ClosingKind>): string | null {
  return SAID_BY_THE_BADGE.has(closing.kind) ? null : (closing.reason ?? null);
}

/**
 * Whether the alarm of a pile has been open for more than a day. Only its own
 * age tells: the time beside whoever is on it starts anew with every hour's
 * work.
 */
export function isOldAlarm(computer: Computer, now: number): boolean {
  return isPile(computer) && isOverADay(computer.alarm?.openSince, now);
}

/**
 * Since when somebody has been on what is left open there, or that nobody is.
 * Null while nobody is and nothing asks for it: no pile, or a silent computer,
 * of which nobody knows what is open there now.
 */
export function repairNote(computer: Computer, now: number): string | null {
  const { heard, alarm } = computer;
  const old = isOldAlarm(computer, now);
  const claimed = clockTime(alarm?.claimedAt, now);
  if (claimed !== null) {
    const who = alarm?.claimedBy?.startsWith("operator:")
      ? "Somebody"
      : "The hourly job";
    const age = old ? ", and the alarm is more than a day old" : "";
    return `${who} has been on it since ${claimed}${age}.`;
  }
  if (heard !== "fresh" || !isPile(computer)) return null;
  // No alarm yet, or nobody on it. Anything else was not read.
  if (alarm !== null && alarm?.claimedAt !== null) {
    return "Whether the hourly job is on it could not be read.";
  }
  return old
    ? "The alarm is more than a day old, and the hourly job is not on it right now."
    : "The hourly job is not on it right now.";
}

/** Which session is on it, by the short id the console writes for people. */
export function takenUpBy({ alarm }: Computer): string | null {
  const found = /(agent|session):([0-9a-f]{8})/.exec(alarm?.claimedBy ?? "");
  return found && `Taken up by ${found[1]} ${found[2]}.`;
}
