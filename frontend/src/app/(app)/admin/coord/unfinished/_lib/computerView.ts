/**
 * One line per computer: its figures in words, and its sessions in order.
 *
 * Everything here comes from one answer of coord ({@link readLeftOpen}). A
 * figure that was not read is said to be unknown, never left out or shown as
 * zero.
 */

import type { RowStatus } from "@/components/console";
import { closingStatus, othersInPile, type ClosingKind } from "./closingStatus";
import { whatHolds } from "./heldReasons";
import { isSilent, type Computer, type LeftOpenSession } from "./leftOpenRead";
import { clockTime, counted, sinceWhen } from "./words";

export interface ComputerView {
  computer: Computer;
  /** In {@link sessionOrder}. */
  sessions: LeftOpenSession[];
  /** How many more coord counts there than it lists. */
  unlisted: number;
  closing: RowStatus<ClosingKind>;
  /** Whether the computer is the reader's own; null = could not be read. */
  own: boolean | null;
}

/** Whether a person has to end what holds this session, in the tab. */
export function needsPerson(session: LeftOpenSession): boolean {
  return whatHolds(session.held, true).some((reason) => reason.needsPerson);
}

/**
 * Whether a tab there can ask something of the reader. Not on somebody else's
 * computer, and not on a silent one: nobody knows what is open there now.
 */
export function canAskReader({ own, computer }: ComputerView): boolean {
  return own !== false && !isSilent(computer);
}

/** Whether coord hears nothing from it and has kept no numbers of it either. */
export function nothingIsKnown(computer: Computer): boolean {
  return isSilent(computer) && computer.leftOpen === undefined;
}

/** Whether some of its figures were not read, besides the number left open. */
export function isPartlyRead({
  finishedRecently,
  otherOrganisations,
  lastClosedAt,
  overADay,
}: Computer): boolean {
  return [finishedRecently, otherOrganisations, lastClosedAt, overADay].some(
    (figure) => figure === undefined
  );
}

export type FactKey =
  | "heard"
  | "left_open"
  | "others"
  | "waiting"
  | "recent"
  | "closed";

export interface Fact {
  key: FactKey;
  text: string;
}

function heardFact(computer: Computer, now: number): string | null {
  if (computer.heard === "never") return "never heard from";
  if (computer.heard !== "stale") return null;
  return `not heard from ${sinceWhen(computer.heardAt, now)}`;
}

function leftOpenFact({ heard, leftOpen }: Computer): string {
  // Coord leaves the number out for a computer it has never heard from. A zero
  // would not be a count of its tabs either.
  if (leftOpen === undefined || heard === "never") {
    return "how many are left open there is not known";
  }
  const n = leftOpen.toLocaleString("en-GB");
  return heard === "stale" ? `${n} left open then` : `${n} left open`;
}

/**
 * With them a pile adds up to what coord's alarm counts. Elsewhere the end of
 * the page counts them.
 */
function othersFact(computer: Computer): string | null {
  const others = othersInPile(computer);
  return others === 0 ? null : `${others} more in another organisation`;
}

function waitingFact(computer: Computer): string | null {
  const { waitingForAnswer } = computer;
  if (waitingForAnswer === undefined) {
    return nothingIsKnown(computer)
      ? null
      : "whether any waits for your answer is not known";
  }
  if (waitingForAnswer.length === 0) return null;
  return counted(
    waitingForAnswer.length,
    "waits for your answer",
    "wait for your answer"
  );
}

function recentFact(computer: Computer): string | null {
  if (isSilent(computer)) return null;
  const { finishedRecently } = computer;
  if (finishedRecently === undefined) {
    return "how many finished less than three hours ago is not known";
  }
  return finishedRecently === 0
    ? null
    : `${finishedRecently.toLocaleString("en-GB")} finished less than three hours ago`;
}

function closedFact({ lastClosedAt }: Computer, now: number): string {
  if (lastClosedAt === null) return "no closed tab known there";
  const at = clockTime(lastClosedAt, now);
  return at === null
    ? "when a tab last closed there is not known"
    : `last tab closed ${at}`;
}

/** What a computer's line says, in order. Every number carries its unit. */
export function computerFacts(computer: Computer, now: number): Fact[] {
  const facts: { key: FactKey; text: string | null }[] = [
    { key: "heard", text: heardFact(computer, now) },
    { key: "left_open", text: leftOpenFact(computer) },
    { key: "others", text: othersFact(computer) },
    { key: "waiting", text: waitingFact(computer) },
    { key: "recent", text: recentFact(computer) },
    { key: "closed", text: closedFact(computer, now) },
  ];
  return facts.filter((fact): fact is Fact => fact.text !== null);
}

/** A computer that sessions name and coord's list of computers does not. */
function unlistedComputer(session: LeftOpenSession): Computer {
  return {
    deviceId: session.deviceId,
    hostname: session.hostname,
    heard: undefined,
    heardAt: undefined,
    leftOpen: undefined,
    waitingForAnswer: undefined,
    finishedRecently: undefined,
    otherOrganisations: undefined,
    lastClosedAt: undefined,
    closing: undefined,
    closingSource: undefined,
    closingSince: undefined,
    overADay: undefined,
    overADayTopReason: undefined,
    alarm: undefined,
  };
}

/**
 * Since when nothing goes on in the tab: its finish, or the hold when it took
 * the finish back. For sorting: later than all others when not known.
 */
function doneSince({ finished, statusSince, held }: LeftOpenSession): number {
  const since = (finished ? statusSince : null) ?? held?.since ?? null;
  const time = since === null ? NaN : new Date(since).getTime();
  return Number.isNaN(time) ? Number.MAX_SAFE_INTEGER : time;
}

/**
 * Those that need a person first, then the one that has been done for longest.
 * The id settles a tie, so that no line changes its place between two reads.
 */
export function sessionOrder(a: LeftOpenSession, b: LeftOpenSession): number {
  return (
    Number(needsPerson(b)) - Number(needsPerson(a)) ||
    doneSince(a) - doneSince(b) ||
    a.sessionId.localeCompare(b.sessionId)
  );
}

/**
 * Every computer with its sessions, in coord's order. `owned` holds the ids of
 * the reader's own computers; null = that list could not be read.
 */
export function viewComputers(
  read: {
    computers: readonly Computer[];
    sessions: readonly LeftOpenSession[];
  },
  owned: ReadonlySet<string> | null,
  now: number
): ComputerView[] {
  const byComputer = new Map<
    string,
    { computer: Computer; sessions: LeftOpenSession[] }
  >(
    read.computers.map((computer) => [
      computer.deviceId,
      { computer, sessions: [] },
    ])
  );
  for (const session of read.sessions) {
    const known = byComputer.get(session.deviceId);
    if (known) {
      // One name per computer, whichever row it is read from.
      known.sessions.push({ ...session, hostname: known.computer.hostname });
    } else {
      byComputer.set(session.deviceId, {
        computer: unlistedComputer(session),
        sessions: [session],
      });
    }
  }
  return [...byComputer.values()].map(({ computer, sessions }) => {
    const own = owned === null ? null : owned.has(computer.deviceId);
    return {
      computer,
      sessions: sessions.sort(sessionOrder),
      unlisted: Math.max(0, (computer.leftOpen ?? 0) - sessions.length),
      closing: closingStatus(computer, sessions, own, now),
      own,
    };
  });
}
