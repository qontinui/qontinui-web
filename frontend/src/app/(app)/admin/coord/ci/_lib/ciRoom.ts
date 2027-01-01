/**
 * `ci_room`: does finished work wait for room in CI?
 *
 * Plan `2026-12-29-pull-requests-open-only-as-fast-as-ci-lands-them` Phase 6.
 * Coord serves the block inside `GET /coord/ci/overview`. Finished plans
 * collect in lanes, and a repository that paces its pull requests opens the
 * next one only when CI has room for it. This module parses the block and
 * derives every word the page shows from it: the health line's badges and
 * alarms, and the figures of a Repos row.
 *
 * ## The rules it holds
 *
 * 1. **No badge means nothing waits, so an unknown always gets a badge.** A
 *    missing block, a missing key, an unknown value and a value of the wrong
 *    shape are each UNKNOWN with a reason, never "nothing waits".
 * 2. **Red is "nobody opens it"**: a pull request could have opened for more
 *    than three hours and no session took the place. It needs a CURRENT read;
 *    on an old one the badge stays, says so, and is amber.
 * 3. **An alarm is shown by its text**, so a kind this build does not know is
 *    shown like any other.
 *
 * The page shows neither the backlog in days, nor cores, nor single plans;
 * the wire type lists those fields, and nothing here reads them.
 */

import type { HealthBadge } from "@/components/console";
import type { CellReading } from "./ciDashboardStatus";

// ---------------------------------------------------------------------------
// Wire
// ---------------------------------------------------------------------------

/** Coord's form for a value that may refuse to answer. */
export type KnownWire<T> =
  | { state: "known"; value: T }
  | { state: "unknown"; reason: string };

export interface CiRoomNextWire {
  state: "nothing_waits" | "now" | "at" | "after_landing";
  /** For `at`: the earliest time. */
  at: string | null;
  waits_for:
    | "nothing"
    | "more_plans_or_time"
    | "ci"
    | "landing"
    | "older_batch";
  /** Only with `now`: since when one could have opened and nobody took the place. */
  could_open_since: string | null;
}

export interface CiRoomDayWire {
  day: string;
  opened_in_turn: number;
  opened_without: number;
  landed_prs: number;
  changes_arrived: number;
  changes_landed: number;
}

export interface CiRoomAlarmWire {
  kind: string;
  since: string;
  text: string;
}

export interface CiRoomRepoWire {
  repo: string;
  /** `null` when coord never read this repository. */
  read_at: string | null;
  heads_in_ci: KnownWire<number>;
  finished_per_hour: KnownWire<number>;
  wait_hours: KnownWire<number>;
  places: KnownWire<{
    taken: number;
    limit: number;
    prs: number[];
    unopened_groups: string[];
  }>;
  next: KnownWire<CiRoomNextWire>;
  waiting: KnownWire<{ plans: number; oldest_at: string | null }>;
  fit: KnownWire<{
    fits: number;
    conflicts: number;
    not_checked: number;
    main_sha: string;
    worked_out_at: string;
  }>;
  /** Seven UTC days, oldest first. */
  days: KnownWire<CiRoomDayWire[]>;
  changes_not_on_main: KnownWire<number>;
  alarms: KnownWire<CiRoomAlarmWire[]>;
}

export interface CiRoomWire {
  as_of: string;
  stale_after_secs: number;
  /** Only the repositories that pace their pull requests. */
  repos: CiRoomRepoWire[];
  servers: KnownWire<unknown[]>;
}

// ---------------------------------------------------------------------------
// Parsing: a value, or the reason there is none
// ---------------------------------------------------------------------------

type Known<T> = { known: true; value: T } | { known: false; reason: string };

interface NextReading {
  state: CiRoomNextWire["state"];
  atMs: number | null;
  waitsFor: string;
  couldOpenSinceMs: number | null;
}

const NEXT_STATES: ReadonlySet<unknown> = new Set<CiRoomNextWire["state"]>([
  "nothing_waits",
  "now",
  "at",
  "after_landing",
]);

const DAYS_SHOWN = 7;
/** How long a free place may stay untaken before it is red. */
export const PLACE_UNUSED_AFTER_MS = 3 * 3_600_000;

const ROOM_DASH = "–";

function record(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function words(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function amount(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

function count(v: unknown): number | null {
  const n = amount(v);
  return n !== null && Number.isInteger(n) ? n : null;
}

function timeMs(v: unknown): number | null {
  const ms = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(ms) ? ms : null;
}

/** An optional time: `null` when there is none, `undefined` when it is unreadable. */
function optionalTimeMs(v: unknown): number | null | undefined {
  return v === null || v === undefined ? null : (timeMs(v) ?? undefined);
}

/** `read` answers `null` for a value this page cannot read. */
function parseKnown<T>(
  raw: unknown,
  what: string,
  read: (v: unknown) => T | null
): Known<T> {
  const r = record(raw);
  if (r === null) return { known: false, reason: `coord did not send ${what}` };
  if (r.state === "known") {
    const value = read(r.value);
    return value === null
      ? {
          known: false,
          reason: `coord sent ${what} in a form this page cannot read`,
        }
      : { known: true, value };
  }
  return {
    known: false,
    reason: words(r.reason) ?? `coord does not know ${what} and gave no reason`,
  };
}

function readWaiting(v: unknown) {
  const r = record(v);
  const plans = count(r?.plans);
  const oldestMs = optionalTimeMs(r?.oldest_at);
  return plans === null || oldestMs === undefined ? null : { plans, oldestMs };
}

function readNext(v: unknown): NextReading | null {
  const r = record(v);
  const atMs = optionalTimeMs(r?.at);
  const couldOpenSinceMs = optionalTimeMs(r?.could_open_since);
  if (r === null || atMs === undefined || couldOpenSinceMs === undefined)
    return null;
  if (!NEXT_STATES.has(r.state)) return null;
  if (r.state === "at" && atMs === null) return null;
  return {
    state: r.state as NextReading["state"],
    atMs,
    waitsFor: words(r.waits_for) ?? "",
    couldOpenSinceMs,
  };
}

function readPlaces(v: unknown) {
  const r = record(v);
  const taken = count(r?.taken);
  const limit = count(r?.limit);
  if (taken === null || limit === null) return null;
  // Groups that are made and have no pull request; `null` when coord did not
  // say, which is not "none".
  const unopened = Array.isArray(r?.unopened_groups)
    ? r.unopened_groups.map((g) => words(g) ?? "without a name")
    : null;
  return { taken, limit, unopened };
}

function readFit(v: unknown) {
  const r = record(v);
  const conflicts = count(r?.conflicts);
  const notChecked = count(r?.not_checked);
  return conflicts === null || notChecked === null
    ? null
    : { conflicts, notChecked, workedOutAt: words(r?.worked_out_at) };
}

/** The three sums over seven days. Fewer days are not a seven-day figure. */
function readDays(v: unknown) {
  if (!Array.isArray(v) || v.length !== DAYS_SHOWN) return null;
  const sum = { inTurn: 0, without: 0, landed: 0 };
  for (const entry of v) {
    const d = record(entry);
    const inTurn = count(d?.opened_in_turn);
    const without = count(d?.opened_without);
    const landed = count(d?.landed_prs);
    if (inTurn === null || without === null || landed === null) return null;
    sum.inTurn += inTurn;
    sum.without += without;
    sum.landed += landed;
  }
  return sum;
}

/** An entry this page cannot read is still an alarm: it is never dropped. */
function readAlarms(v: unknown) {
  if (!Array.isArray(v)) return null;
  return v.map((entry) => {
    const a = record(entry);
    const kind = words(a?.kind) ?? "unknown";
    return {
      kind,
      text: words(a?.text) ?? `an alarm without a description (${kind})`,
      sinceMs: timeMs(a?.since),
    };
  });
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

/** `qontinui/qontinui-coord` → `coord`; `acme/shop` → `shop`. */
export function shortRepoName(repo: string): string {
  const [owner, ...rest] = repo.split("/");
  const name = rest.join("/");
  if (!owner || !name) return repo;
  const prefix = `${owner}-`;
  return name.startsWith(prefix) && name.length > prefix.length
    ? name.slice(prefix.length)
    : name;
}

/** `12-26`, the UTC day, as coord counts its days. */
function dayText(ms: number | null): string {
  return ms === null ? ROOM_DASH : new Date(ms).toISOString().slice(5, 10);
}

/** `12-26 14:05 UTC`. */
function momentText(ms: number | null): string {
  return ms === null
    ? "a time coord did not send"
    : `${new Date(ms).toISOString().slice(5, 16).replace("T", " ")} UTC`;
}

function plansText(n: number): string {
  return `${n} plan${n === 1 ? "" : "s"}`;
}

/** `1 group made, pull request not open yet`. */
function groupsMadeText(n: number): string {
  return n === 1
    ? "1 group made, pull request not open yet"
    : `${n} groups made, pull requests not open yet`;
}

/**
 * `under 30 min`, `under 1 h`, `about 3 h`, `about 3 days`.
 *
 * Coarse on purpose: the health line is a live region, so a text that changed
 * every minute would be read out every minute.
 */
function aboutText(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 30) return "under 30 min";
  if (minutes < 60) return "under 1 h";
  const hours = Math.round(minutes / 60);
  return hours < 48
    ? `about ${hours} h`
    : `about ${Math.round(hours / 24)} days`;
}

function isOverdue(next: NextReading, now: number): boolean {
  return (
    next.state === "now" &&
    next.couldOpenSinceMs !== null &&
    now - next.couldOpenSinceMs > PLACE_UNUSED_AFTER_MS
  );
}

/** When the next pull request may open, to follow "next pull request". */
function nextText(next: NextReading, now: number): string {
  switch (next.state) {
    case "nothing_waits":
      return "nothing waits";
    case "after_landing":
      return "after the next landing";
    case "now":
      return next.couldOpenSinceMs === null
        ? `can open now, since ${ROOM_DASH}`
        : "can open now";
    case "at": {
      const left = (next.atMs ?? now) - now;
      return left > 0 ? `in ${aboutText(left)}` : "due now";
    }
  }
}

/** What the next pull request does, or `null` when it waits for nothing. */
function waitsForText({ state, waitsFor }: NextReading): string | null {
  // The landing is already in the text.
  if (state === "after_landing") return null;
  switch (waitsFor) {
    case "nothing":
    case "":
      return null;
    case "more_plans_or_time":
      return "waits for more plans, or for time to pass";
    case "ci":
      return "waits for CI to catch up";
    case "landing":
      return "waits for a pull request to land";
    case "older_batch":
      // "now" means that the older group itself may open.
      return state === "now"
        ? "is for an older group of plans"
        : "waits for an older group of plans to open first";
    default:
      return `waits for something this page does not know (${waitsFor})`;
  }
}

function rateText(n: number): string {
  if (n > 0 && n < 0.1) return "under 0.1";
  return n >= 10 ? String(Math.round(n)) : String(Math.round(n * 10) / 10);
}

// ---------------------------------------------------------------------------
// What the page shows
// ---------------------------------------------------------------------------

/** One paced repository's figures in the Repos panel. */
export interface RoomCells {
  repo: string;
  /** When coord read the repository; `null` when it never did. */
  readAt: string | null;
  /** `16 since 12-26`. */
  waiting: CellReading;
  /** When the next pull request opens; `null` when known that nothing waits. */
  next: CellReading | null;
  /** The same with what it waits for, for the opened row. */
  nextDetail: CellReading;
  finishedPerHour: CellReading;
  openedInTurn: CellReading;
  openedWithout: CellReading;
  landed: CellReading;
  places: CellReading;
  conflicts: CellReading;
  conflictsWorkedOutAt: string | null;
}

export interface RoomAlarm {
  repo: string;
  kind: string;
  /** Repository, alarm and since when, in one sentence. */
  text: string;
  /** `false` when it comes from a read that is no longer current. */
  current: boolean;
}

export interface CiRoomView {
  /** Why the whole block is unknown, or `null` when coord sent it. */
  unknownReason: string | null;
  badges: HealthBadge[];
  alarms: RoomAlarm[];
  cells: RoomCells[];
}

function dash(reason: string): CellReading {
  return { text: ROOM_DASH, known: false, reason };
}

function known(text: string, note?: string | null): CellReading {
  return { text, known: true, reason: null, note: note ?? null };
}

function toCell<T>(
  reading: Known<T>,
  show: (value: T) => CellReading
): CellReading {
  return reading.known ? show(reading.value) : dash(reading.reason);
}

/** The badge for everything this page cannot say about room in CI. */
function unknownBadge(reason: string): HealthBadge {
  return {
    key: "room",
    label: `room in CI ${ROOM_DASH}`,
    tone: "waiting",
    title: `Whether finished work waits for room in CI is unknown: ${reason}.`,
    "data-testid": "ci-health-badge-room",
  };
}

const NOT_CURRENT = "From the last good read, which is not current.";

interface RepoView {
  /** Since when something waits; `null` sorts behind every dated one. */
  sinceMs: number | null;
  badges: HealthBadge[];
  alarms: RoomAlarm[];
  cells: RoomCells;
}

function deriveRepo(
  raw: Record<string, unknown>,
  repo: string,
  now: number,
  stale: boolean
): RepoView {
  const waiting = parseKnown(
    raw.waiting,
    "how many finished plans wait",
    readWaiting
  );
  const plansWait = waiting.known && waiting.value.plans > 0;
  const noPlanWaits = waiting.known && waiting.value.plans === 0;
  const places = parseKnown(
    raw.places,
    "how many places are taken",
    readPlaces
  );
  /**
   * The groups that are made and have no pull request yet. An ordinary state:
   * each has its place, and the session that made it is opening it. `next`
   * speaks of the place after those.
   */
  const unopened: Known<string[]> = !places.known
    ? places
    : places.value.unopened === null
      ? {
          known: false,
          reason: "coord did not say which groups have no pull request yet",
        }
      : { known: true, value: places.value.unopened };
  const groups = unopened.known ? unopened.value : [];
  let next = parseKnown(
    raw.next,
    "when the next pull request can open",
    readNext
  );
  if (plansWait && next.known && next.value.state === "nothing_waits") {
    next = {
      known: false,
      reason:
        "coord says both that plans wait and that nothing waits for the next pull request",
    };
  }
  const alarms = parseKnown(raw.alarms, "its alarms", readAlarms);
  const overdue = next.known && !stale && isOverdue(next.value, now);
  const opensNow = next.known && next.value.state === "now" ? next.value : null;
  // "now" with no plan waiting is the group that its session let lie. Its plans
  // no longer count as waiting.
  const groupWaits = noPlanWaits && opensNow !== null;
  // Otherwise a group that is made is on its way, whatever `next` says.
  const groupsMade = opensNow === null && groups.length > 0;
  const onlyGroupsMade = noPlanWaits && groupsMade;
  // "nothing waits" does not settle it either: it is about the place after.
  const groupUnknown = !plansWait && opensNow === null && !unopened.known;
  const plansUndated =
    waiting.known && plansWait && waiting.value.oldestMs === null;
  const openUndated = opensNow !== null && opensNow.couldOpenSinceMs === null;

  // The waiting group IS the older group, so it does not wait for one.
  const waitsFor = next.known && !groupWaits ? waitsForText(next.value) : null;
  const groupNames = `group${groups.length === 1 ? "" : "s"} ${groups.join(", ")}`;
  const openSince = opensNow
    ? `A pull request could have opened since ${momentText(opensNow.couldOpenSinceMs)}`
    : null;
  const notes = [
    groupsMade &&
      (groups.length === 1
        ? `Made, with no pull request yet: ${groupNames}. The session that made it opens it.`
        : `Made, with no pull requests yet: ${groupNames}. The sessions that made them open them.`),
    // One of them may be the one its session let lie; coord does not say which.
    opensNow !== null &&
      groups.length > 0 &&
      `Without a pull request: ${groupNames}.`,
    openSince &&
      `${openSince}${overdue ? ", and no session has taken the place" : ""}.`,
    waitsFor &&
      `The ${groupsMade ? "pull request after that" : "next pull request"} ${waitsFor}.`,
    stale && NOT_CURRENT,
  ];

  // ---- The health line ----------------------------------------------------
  const badges: HealthBadge[] = [];
  const name = shortRepoName(repo);
  const unknowns = [waiting, next, ...(groupUnknown ? [unopened] : [])]
    .flatMap((r) => (r.known ? [] : [r.reason]))
    .map((r) => `Unknown: ${r}.`);
  if (plansUndated) {
    unknowns.push("Unknown: coord did not say since when the oldest waits.");
  }
  if (openUndated) {
    unknowns.push(
      "Unknown: coord did not say since when a pull request could have opened."
    );
  }
  const opens = !next.known
    ? `next pull request ${ROOM_DASH}`
    : `next pull request ${nextText(next.value, now)}${overdue ? ", nobody opens it" : ""}`;
  const nothingNext = next.known && next.value.state === "nothing_waits";
  if (!waiting.known || plansWait || groupWaits || groupsMade || groupUnknown) {
    let label: string;
    if (groupWaits) {
      label = `${name}: a finished group waits, ${opens}`;
    } else if (onlyGroupsMade) {
      label = `${name}: ${groupsMadeText(groups.length)}${next.known ? "" : `, the one after it ${ROOM_DASH}`}`;
    } else if (groupUnknown && noPlanWaits) {
      label = `${name}: groups not open yet ${ROOM_DASH}${nothingNext ? "" : `, ${opens}`}`;
    } else if (waiting.known) {
      label = `${name}: ${plansText(waiting.value.plans)} since ${dayText(waiting.value.oldestMs)}, ${opens}`;
    } else {
      // A free place or a group that is made is worth saying even when the plans
      // are unread.
      label = [
        `${name}: plans waiting ${ROOM_DASH}`,
        groupsMade && groupsMadeText(groups.length),
        opensNow && opens,
      ]
        .filter(Boolean)
        .join(", ");
    }
    badges.push({
      key: `room-${repo}`,
      label: stale ? `${label} (last read)` : label,
      tone: overdue
        ? "attention"
        : unknowns.length > 0 || stale
          ? "waiting"
          : "default",
      title: [
        groupWaits
          ? `${repo}: a finished group of plans has no pull request yet.`
          : groupUnknown && noPlanWaits
            ? `${repo}: no finished plan waits, but whether a group without a pull request does is unknown.`
            : plansWait && waiting.known
              ? `${repo}: the oldest finished plan waits since ${momentText(waiting.value.oldestMs)}.`
              : `${repo}:`,
        ...unknowns,
        ...notes,
      ]
        .filter(Boolean)
        .join(" "),
      "data-testid": `ci-health-badge-room-${repo}`,
    });
  }
  if (!alarms.known) {
    badges.push({
      key: `room-alarms-${repo}`,
      label: `${name}: alarms ${ROOM_DASH}`,
      tone: "waiting",
      title: `Whether an alarm stands for ${repo} is unknown: ${alarms.reason}.`,
      "data-testid": `ci-health-badge-room-alarms-${repo}`,
    });
  }

  // ---- The Repos row ------------------------------------------------------
  const staleNote = stale ? NOT_CURRENT : null;
  const nextCell = (withWaitsFor: boolean): CellReading => {
    const title = [
      ...[next, ...(groupUnknown ? [unopened] : [])].flatMap((r) =>
        r.known ? [] : [`Unknown: ${r.reason}.`]
      ),
      ...notes,
    ]
      .filter(Boolean)
      .join(" ");
    // A group on its way is named even when `next` is unread. Beside plans
    // that wait it is in the title, as on the health line.
    const namesGroups = groupsMade && !plansWait;
    if (!next.known && !namesGroups) {
      return dash(groupsMade || groupUnknown ? title : next.reason);
    }
    const when = next.known ? nextText(next.value, now) : ROOM_DASH;
    const opening = namesGroups
      ? [
          `${groupNames} ${groups.length === 1 ? "opens" : "open"} next`,
          // `next` is about the one after it: only the opened row has room
          // for that, unless it is unknown.
          !next.known || (withWaitsFor && !nothingNext)
            ? `the one after it ${when}`
            : null,
        ]
      : [groupUnknown && nothingNext ? null : when];
    const text = [
      ...opening,
      groupWaits ? "a finished group waits" : null,
      groupUnknown ? `groups not open yet ${ROOM_DASH}` : null,
      overdue ? "nobody opens it" : null,
      withWaitsFor ? waitsFor : null,
    ];
    return {
      ...known(text.filter(Boolean).join(", "), title),
      ...(overdue
        ? { tone: "attention" as const }
        : openUndated || groupUnknown || !next.known
          ? { tone: "infra" as const }
          : {}),
    };
  };
  const days = parseKnown(
    raw.days,
    "the pull requests of the last seven days",
    readDays
  );
  const fit = parseKnown(
    raw.fit,
    "how many waiting plans conflict with main",
    readFit
  );
  return {
    sinceMs:
      (waiting.known ? waiting.value.oldestMs : null) ??
      opensNow?.couldOpenSinceMs ??
      null,
    badges,
    alarms: alarms.known
      ? alarms.value.map((a) => ({
          repo,
          kind: a.kind,
          current: !stale,
          text: `${stale ? "Last read: " : ""}${repo}: ${a.text.replace(/\.$/, "")} (since ${momentText(a.sinceMs)}).`,
        }))
      : [],
    cells: {
      repo,
      readAt: words(raw.read_at),
      waiting: toCell(waiting, (w) => ({
        ...known(
          w.plans === 0 ? "0" : `${w.plans} since ${dayText(w.oldestMs)}`,
          staleNote
        ),
        ...(plansUndated ? { tone: "infra" as const } : {}),
      })),
      next:
        noPlanWaits && !groupWaits && !groupsMade && !groupUnknown
          ? null
          : nextCell(false),
      nextDetail: nextCell(true),
      finishedPerHour: toCell(
        parseKnown(
          raw.finished_per_hour,
          "how many pull requests CI finishes per hour of work",
          amount
        ),
        (n) => known(rateText(n), staleNote)
      ),
      openedInTurn: toCell(days, (d) => known(String(d.inTurn), staleNote)),
      openedWithout: toCell(days, (d) => known(String(d.without), staleNote)),
      landed: toCell(days, (d) => known(String(d.landed), staleNote)),
      places: toCell(places, (p) =>
        known(`${p.taken} of ${p.limit} taken`, staleNote)
      ),
      conflicts: toCell(fit, (f) =>
        known(
          `${f.conflicts}${f.notChecked > 0 ? `, ${f.notChecked} not checked` : ""}`,
          staleNote
        )
      ),
      conflictsWorkedOutAt: fit.known ? fit.value.workedOutAt : null,
    },
  };
}

/** A view that knows nothing, with the reason. */
export function unknownRoom(reason: string): CiRoomView {
  return {
    unknownReason: reason,
    badges: [unknownBadge(reason)],
    alarms: [],
    cells: [],
  };
}

/**
 * Everything the page shows of `ci_room`.
 *
 * `raw` is the key as it came; `undefined` is a coord that predates it, `null`
 * one that could not read which repositories are this organisation's. `now`
 * is the page clock, which the page's other readings age by too. `stale` says
 * that the overview it came in is an old one.
 */
export function deriveCiRoom(
  raw: unknown,
  now: number,
  stale: boolean
): CiRoomView {
  if (raw === undefined) {
    return unknownRoom("this coord does not serve it yet");
  }
  if (raw === null) {
    return unknownRoom("coord could not read which repositories are yours");
  }
  const room = record(raw);
  if (room === null || !Array.isArray(room.repos)) {
    return unknownRoom(
      words(room?.reason) ?? "coord sent it in a form this page cannot read"
    );
  }
  const views: RepoView[] = [];
  let unnamed = 0;
  for (const entry of room.repos) {
    const r = record(entry);
    const repo = words(r?.repo);
    if (r === null || repo === null) unnamed++;
    else views.push(deriveRepo(r, repo, now, stale));
  }
  // The longest wait first; what has no date comes after what has one.
  views.sort(
    (a, b) =>
      (a.sinceMs ?? Infinity) - (b.sinceMs ?? Infinity) ||
      a.cells.repo.localeCompare(b.cells.repo)
  );
  const badges = views.flatMap((v) => v.badges);
  if (unnamed > 0) {
    badges.push(
      unknownBadge("coord sent a repository without a name this page can read")
    );
  } else if (stale) {
    // Without it, a repository with no badge would read as "nothing waits".
    badges.push(unknownBadge("the last good read is not current"));
  }
  return {
    unknownReason: null,
    badges,
    alarms: views.flatMap((v) => v.alarms),
    cells: views.map((v) => v.cells),
  };
}
