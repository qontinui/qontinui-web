/** Computers and sessions for the tests of this page. */

import type {
  Alarm,
  Computer,
  Last30Days,
  LeftOpenSession,
} from "../_lib/leftOpenRead";

const HOUR = 3_600_000;
const MINUTE = 60_000;

/** 24 December 2026, 14:31 where the test runs. */
export const NOW = new Date(2026, 11, 24, 14, 31).getTime();

export function at(hour: number, minute = 0, day = 24): string {
  return new Date(2026, 11, day, hour, minute).toISOString();
}

export function hoursAgo(hours: number): string {
  return new Date(NOW - hours * HOUR).toISOString();
}

/** A computer on which closing works and nothing is left open. */
export function computer(
  hostname: string,
  over: Partial<Computer> = {}
): Computer {
  return {
    deviceId: `id-of-${hostname}`,
    hostname,
    heard: "fresh",
    heardAt: new Date(NOW - MINUTE).toISOString(),
    leftOpen: 0,
    waitingForAnswer: [],
    finishedRecently: 0,
    otherOrganisations: 0,
    lastClosedAt: at(14),
    closing: "works",
    closingSource: null,
    closingSince: null,
    overADay: 0,
    overADayTopReason: null,
    alarm: null,
    ...over,
  };
}

/** Coord's alarm about a pile, an hour old and with nobody on it. */
export function alarm(over: Partial<Alarm> = {}): Alarm {
  return { openSince: hoursAgo(1), claimedAt: null, claimedBy: null, ...over };
}

/** A session left open on `hostname`, held by `reasons`. */
export function session(
  hostname: string,
  name: string,
  reasons: string[] | null | undefined,
  over: Partial<LeftOpenSession> = {}
): LeftOpenSession {
  return {
    sessionId: `${hostname}/${name}`,
    deviceId: `id-of-${hostname}`,
    hostname,
    name,
    page: { name: "web", current: true },
    finished: true,
    statusSince: hoursAgo(5),
    held: reasons && { reasons, since: hoursAgo(4) },
    ...over,
  };
}

/** `n` sessions that differ only in their name. */
export function sessions(
  n: number,
  hostname: string,
  reasons: string[] | null | undefined,
  over: Partial<LeftOpenSession> = {}
): LeftOpenSession[] {
  return Array.from({ length: n }, (_, index) =>
    session(hostname, `${reasons?.[0] ?? "none"} ${index + 1}`, reasons, over)
  );
}

export function waitingSession(name: string, since: string) {
  return { sessionId: name, name, questionId: `question-of-${name}`, since };
}

function statusWord(finished: boolean | undefined): string | null {
  if (finished === undefined) return null;
  return finished ? "finished" : "working";
}

/**
 * The same as coord sends it. A field that is `undefined` here is one that the
 * answer does not carry.
 */
export function fleetAnswer({
  computers,
  sessions: rows = [],
  last30Days = { closed: 412, lookedAt: 409, workLeft: 0 },
}: {
  computers: Computer[];
  sessions?: LeftOpenSession[];
  last30Days?: Last30Days | null;
}) {
  return {
    computers,
    last30Days,
    sessions: rows.map(({ hostname, name, page, ...row }) => ({
      sessionId: row.sessionId,
      deviceId: row.deviceId,
      deviceHostname: hostname,
      sessionStatus: statusWord(row.finished),
      sessionStatusSince: row.statusSince,
      held: row.held,
      census: {
        names: { window: name },
        runner_page: page && { name: page.name, fresh: page.current },
      },
      censusOnly: false,
    })),
    holdsPresent: true,
    nextCursor: null,
  };
}
