/**
 * Reads coord's answer about the finished sessions whose tab is still open
 * (`GET /coord/sessions/fleet?left_open=true&computers=true`).
 *
 * "Left open" is coord's definition, and the alarm counts the same set: the
 * tab is open, and the session reported finished more than three hours ago, or
 * took that finish back and has been held for as long.
 *
 * In the shapes below `undefined` means that the answer did not carry the
 * field, or carried something else than expected: it was not read. `null` is
 * an answer, and each field says what it means there.
 */

export type Heard = "fresh" | "stale" | "never";
export type Closing = "works" | "paused" | "off" | "not_reported";

/** A session that waits for the operator's answer. Not counted as left open. */
export interface WaitingSession {
  sessionId: string;
  name: string;
  questionId: string | null;
  since: string | null;
}

export interface Alarm {
  /** Since when it is open; null = not known. */
  openSince: string | null;
  /**
   * Since when somebody is on it; null = nobody is now. Whoever takes it up
   * has to say so again within two hours, so null does not mean that nobody
   * ever was.
   */
  claimedAt: string | null | undefined;
  claimedBy: string | null;
}

export interface Computer {
  deviceId: string;
  hostname: string;
  heard: Heard | undefined;
  /** Null when coord has never heard from it. */
  heardAt: string | null | undefined;
  leftOpen: number | undefined;
  waitingForAnswer: WaitingSession[] | undefined;
  /** Finished three hours ago or less, with the tab still open. */
  finishedRecently: number | undefined;
  /**
   * Left open there by another organisation, which coord gives as a number;
   * null = coord does not say it to the reader's own.
   */
  otherOrganisations: number | null | undefined;
  /** The last tab that ended after a finish; null = coord knows of none. */
  lastClosedAt: string | null | undefined;
  closing: Closing | undefined;
  /**
   * What switched closing off or paused it, in its runner's own word; null =
   * neither is the case, or its runner named nothing.
   */
  closingSource: string | null | undefined;
  /** Since when closing is paused or off; null while it is neither. */
  closingSince: string | null | undefined;
  overADay: number | undefined;
  /** The most common reason word among `overADay`; null = none reported. */
  overADayTopReason: string | null | undefined;
  /** Null = no alarm is open for this computer. */
  alarm: Alarm | null | undefined;
}

/**
 * Whether coord does not hear from it now. All it says of such a computer is
 * how things stood when it last did.
 */
export function isSilent({ heard }: Computer): boolean {
  return heard === "stale" || heard === "never";
}

export interface Held {
  /** Every reason that holds the tab, the deciding one first. Never empty. */
  reasons: string[];
  since: string | null;
}

/** Where the tab sits in the runner window. */
export interface RunnerPage {
  name: string;
  /** False when coord's last look at that computer is old. */
  current: boolean;
}

export interface LeftOpenSession {
  sessionId: string;
  deviceId: string;
  hostname: string;
  name: string;
  page: RunnerPage | null;
  /** Whether it still reads finished; false when it took its finish back. */
  finished: boolean | undefined;
  /**
   * Since when it reads that: for a finished one, the time of its finish. Null
   * when not known. It moves whenever the session says how its work stands.
   */
  statusSince: string | null;
  /** Null = no computer reported a reason. */
  held: Held | null | undefined;
}

/** Whether the session has said nothing new between these two reads of it. */
export function sameStatus(a: LeftOpenSession, b: LeftOpenSession): boolean {
  return a.finished === b.finished && a.statusSince === b.statusSince;
}

/** What closing did in the last thirty days, on all the computers together. */
export interface Last30Days {
  /** Tabs that closed by themselves. */
  closed: number;
  /**
   * Those that have been looked at twice since. The second look comes after
   * twenty hours, so what closed since yesterday cannot be among them.
   */
  lookedAt: number;
  /** Those where a look found work that ended with the tab. */
  workLeft: number;
}

export type LeftOpenRead =
  /** Coord does not know the question, so nothing it listed is used. */
  | { kind: "too_old" }
  | {
      kind: "ok";
      /** Worst first, in coord's order. */
      computers: Computer[];
      sessions: LeftOpenSession[];
      /** False when there are more sessions than this page reads. */
      complete: boolean;
      /** Null = not read. */
      last30Days: Last30Days | null;
    };

/** The session as this read has it; undefined when it does not list it. */
export function sessionIn(
  read: LeftOpenRead | null,
  sessionId: string
): LeftOpenSession | undefined {
  return read?.kind === "ok"
    ? read.sessions.find((session) => session.sessionId === sessionId)
    : undefined;
}

/** How many pages one read follows. */
export const MAX_PAGES = 4;

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** A string or null as served; anything else was not read. */
function textOrNull(value: unknown): string | null | undefined {
  return value === null ? null : (text(value) ?? undefined);
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : undefined;
}

/** A count or null as served; anything else was not read. */
function countOrNull(value: unknown): number | null | undefined {
  return value === null ? null : count(value);
}

function oneOf<T extends string>(
  value: unknown,
  words: readonly T[]
): T | undefined {
  return words.find((word) => word === value);
}

function malformed(what: string): Error {
  return new Error(`coord's answer was not in the expected shape: ${what}`);
}

/** The first eight characters: how the console writes an id for people. */
function shortId(id: string): string {
  return id.slice(0, 8);
}

function readAlarm(value: unknown): Alarm | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  return {
    openSince: text(value.openSince),
    claimedAt: textOrNull(value.claimedAt),
    claimedBy: text(value.claimedBy),
  };
}

function readWaiting(value: unknown): WaitingSession[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rows: WaitingSession[] = [];
  for (const row of value) {
    const sessionId = isRecord(row) ? text(row.sessionId) : null;
    // One row that cannot be read leaves the number unknown.
    if (!isRecord(row) || sessionId === null) return undefined;
    rows.push({
      sessionId,
      name: text(row.name) ?? shortId(sessionId),
      questionId: text(row.questionId),
      since: text(row.since),
    });
  }
  return rows;
}

function readComputer(value: unknown): Computer {
  const deviceId = isRecord(value) ? text(value.deviceId) : null;
  if (!isRecord(value) || deviceId === null) {
    throw malformed("a computer without an id");
  }
  return {
    deviceId,
    hostname: text(value.hostname) ?? shortId(deviceId),
    heard: oneOf(value.heard, ["fresh", "stale", "never"]),
    heardAt: textOrNull(value.heardAt),
    leftOpen: count(value.leftOpen),
    waitingForAnswer: readWaiting(value.waitingForAnswer),
    finishedRecently: count(value.finishedRecently),
    otherOrganisations: countOrNull(value.otherOrganisations),
    lastClosedAt: textOrNull(value.lastClosedAt),
    closing: oneOf(value.closing, ["works", "paused", "off", "not_reported"]),
    closingSource: textOrNull(value.closingSource),
    closingSince: textOrNull(value.closingSince),
    overADay: count(value.overADay),
    overADayTopReason: textOrNull(value.overADayTopReason),
    alarm: readAlarm(value.alarm),
  };
}

function readLast30Days(value: unknown): Last30Days | null {
  if (!isRecord(value)) return null;
  const closed = count(value.closed);
  const lookedAt = count(value.lookedAt);
  const workLeft = count(value.workLeft);
  if (
    closed === undefined ||
    lookedAt === undefined ||
    workLeft === undefined
  ) {
    return null;
  }
  return { closed, lookedAt, workLeft };
}

function readHeld(value: unknown): Held | null | undefined {
  if (value === null) return null;
  if (!isRecord(value) || !Array.isArray(value.reasons)) return undefined;
  if (value.reasons.length === 0) return null;
  const reasons: string[] = [];
  for (const word of value.reasons) {
    const reason = text(word);
    // Dropping one would hide something that holds the tab.
    if (reason === null) return undefined;
    reasons.push(reason);
  }
  return { reasons, since: text(value.since) };
}

/**
 * What to call the session. The name of its tab comes first, because that is
 * what the operator sees in the runner window.
 */
function sessionName(row: Json, sessionId: string): string {
  const census = isRecord(row.census) ? row.census : {};
  const names = isRecord(census.names) ? census.names : {};
  return (
    text(names.window) ??
    text(row.intent) ??
    text(row.workUnitSlug) ??
    text(names.coord_derived) ??
    shortId(sessionId)
  );
}

function readFinished(value: unknown): boolean | undefined {
  const status = text(value);
  // "done" is an older spelling of the same status.
  return status === null ? undefined : ["finished", "done"].includes(status);
}

function readRunnerPage(row: Json): RunnerPage | null {
  const census = isRecord(row.census) ? row.census : {};
  const page = isRecord(census.runner_page) ? census.runner_page : {};
  const name = text(page.name);
  return name === null ? null : { name, current: page.fresh === true };
}

function readSession(
  value: unknown,
  holdsRead: boolean
): LeftOpenSession | null {
  if (!isRecord(value)) throw malformed("a session that is not an object");
  // A row without a coord session behind it: a live process coord only sees.
  // It never reported a finish, so it cannot have been left open.
  if (value.censusOnly === true) return null;
  const sessionId = text(value.sessionId);
  const deviceId = text(value.deviceId);
  if (sessionId === null) throw malformed("a session without an id");
  if (deviceId === null) throw malformed("a session without a computer");
  return {
    sessionId,
    deviceId,
    hostname: text(value.deviceHostname) ?? shortId(deviceId),
    name: sessionName(value, sessionId),
    page: readRunnerPage(value),
    finished: readFinished(value.sessionStatus),
    statusSince: text(value.sessionStatusSince),
    held: holdsRead ? readHeld(value.held) : undefined,
  };
}

interface Page {
  computers: Computer[];
  sessions: LeftOpenSession[];
  last30Days: Last30Days | null;
  nextCursor: string | null;
}

/**
 * One answer. A coord that does not know `left_open` ignores it and answers
 * with every session, working ones included. `computers` in the same
 * answer is what shows that it knew the question; without it no row may be
 * shown or acted on.
 */
function readPage(body: unknown): Page | "too_old" {
  if (!isRecord(body) || !Array.isArray(body.sessions)) {
    throw malformed("no list of sessions");
  }
  if (body.computers === undefined) return "too_old";
  if (!Array.isArray(body.computers)) {
    throw malformed("no list of computers");
  }
  // Coord could not read what holds the sessions. Every `held` is null then,
  // which otherwise says that no reason was reported.
  const holdsRead = body.holdsPresent !== false;
  return {
    computers: body.computers.map(readComputer),
    sessions: body.sessions
      .map((row) => readSession(row, holdsRead))
      .filter((session): session is LeftOpenSession => session !== null),
    last30Days: readLast30Days(body.last30Days),
    nextCursor: text(body.nextCursor),
  };
}

/** Reads the whole answer, page by page. Throws when a page cannot be read. */
export async function readLeftOpen(
  fetchPage: (cursor: string | null) => Promise<unknown>
): Promise<LeftOpenRead> {
  let computers: Computer[] = [];
  let last30Days: Last30Days | null = null;
  const sessions = new Map<string, LeftOpenSession>();
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const answer = readPage(await fetchPage(cursor));
    if (answer === "too_old") return { kind: "too_old" };
    if (page === 0) ({ computers, last30Days } = answer);
    for (const session of answer.sessions) {
      sessions.set(session.sessionId, session);
    }
    cursor = answer.nextCursor;
    if (cursor === null) break;
  }
  return {
    kind: "ok",
    computers,
    sessions: [...sessions.values()],
    complete: cursor === null,
    last30Days,
  };
}
