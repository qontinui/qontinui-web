/**
 * The sessions coord has promised for a plan: what each one waits for, which
 * one is due, and which one failed to start.
 */

import { planWaitCondition, reachesWords } from "./conditionWords";
import {
  hasEnded,
  isAlarm,
  isFailedGate,
  isForSession,
  isOpenGate,
  leaderId,
  promisesSession,
  roleOf,
  startedAt,
  startIsDue,
  successorOf,
  whyStartWasLost,
} from "./gateRoles";
import {
  servedPart,
  valueOf,
  type GateRow,
  type PlanProgressInput,
  type ServedStart,
} from "./types";
import { later, WaitBook, type Wait } from "./waits";
import { msOf } from "./words";

export interface Start {
  /** What must still happen before this session starts. */
  waits: Wait[];
  /** All of them, or one? Null when that is not known. */
  together: boolean | null;
  /** Can everything it needs still happen? */
  possible: boolean;
  /** When it starts; only when nothing but dates stands before it. */
  dueAt: number | null;
  /** Not before then, when other things must happen as well. */
  notBefore: number | null;
}

/** A session whose turn has come and that has not started. */
export interface DueStart {
  since: number;
  /** Why not yet; null while it only waits until a computer has room. */
  reason: string | null;
}

export interface FailedStart {
  at: number;
  reason: string;
}

export interface WaitReading {
  waits: Wait[];
  starts: Start[];
  due: DueStart | null;
  /** The newest start that failed, when none was made after it. */
  failed: FailedStart | null;
  /** What starts once the plan itself has moved on. Not waits. */
  afterwards: string[];
  /** Plans named as coming first whose state is not known. */
  unreadDependencies: number | null;
  /** False when coord holds more gates than it returned. */
  complete: boolean;
}

/** `gates` are those that must end before it starts: only their own pauses
 *  count, not those of other gates that wait for the same thing. */
function startOf(
  waits: readonly Wait[],
  gates: readonly GateRow[],
  together: boolean | null
): Start {
  const distinct = [...new Set(waits)];
  const all = together !== null || distinct.length < 2;
  const last = [
    ...distinct.map((w) => w.dueAt),
    ...gates.map((g) => msOf(g.snoozed_until)),
  ].reduce<number | null>(later, null);
  const onlyDates = distinct.every((w) => w.dueAt !== null);
  return {
    waits: distinct,
    together: distinct.length < 2 ? true : together,
    possible: all
      ? distinct.every((w) => w.impossible === null)
      : distinct.some((w) => w.impossible === null),
    dueAt: all && onlyDates ? last : null,
    notBefore: all && !onlyDates ? last : null,
  };
}

interface PromisedStarts {
  starts: Start[];
  due: DueStart | null;
  /** Gates on the plan's own status that hold back such a start. */
  afterOwn?: GateRow[];
}

/** A start whose turn has come; the one that waits longest counts. */
function dueOf(
  known: DueStart | null,
  g: GateRow | undefined,
  endedAt: number
): DueStart {
  const since = msOf(g?.continuation_dispatched_at) ?? endedAt;
  return known !== null && known.since <= since
    ? known
    : { since, reason: g ? notYet(g) : null };
}

/** It calls for help, or starts only after the plan itself has moved on. */
function comesLater(g: GateRow, ended: boolean, book: WaitBook): boolean {
  const role = roleOf(g, book.byId);
  return role === "not_a_wait" || (role === "own_status" && !ended);
}

/** It can still hold a start back: nobody ended it or put it away. */
const isStillThere = (g: GateRow): boolean => isOpenGate(g) || isFailedGate(g);

/** As coord itself lists them, with the gates that must end together. */
function startsOfAnswer(
  served: readonly ServedStart[],
  book: WaitBook,
  now: number
): PromisedStarts {
  const found: Required<PromisedStarts> = {
    starts: [],
    due: null,
    afterOwn: [],
  };
  for (const s of served) {
    const own = book.byId.get(s.gate_id);
    // The gate itself knows better that its session started, or that it was
    // called off.
    if (own && !isStillThere(own) && !(hasEnded(own) && promisesSession(own)))
      continue;
    const ended = s.ended_at !== null || (own !== undefined && hasEnded(own));
    if (own && (comesLater(own, ended, book) || whyStartWasLost(own, now)))
      continue;
    // The gates can be newer than coord's answer.
    const needs = [
      ...(ended ? [] : [s.gate_id]),
      ...s.needs_gate_ids
        .filter((id) => id !== s.gate_id)
        .flatMap((id) => {
          const g = book.byId.get(id);
          const now = g && successorOf(g, book.byId);
          return !now ? [id] : isStillThere(now) ? [now.gate_id] : [];
        }),
    ];
    const ofThePlan = needs.flatMap((id) => {
      const g = book.byId.get(id);
      return g && roleOf(g, book.byId) === "own_status" ? [g] : [];
    });
    if (ofThePlan.length > 0) {
      found.afterOwn.push(...ofThePlan.slice(0, 1));
      continue;
    }
    if (needs.length === 0)
      found.due = dueOf(
        found.due,
        own,
        msOf(s.ended_at) ?? msOf(own?.cleared_at) ?? now
      );
    else
      found.starts.push(
        startOf(
          needs.flatMap((id) => book.ofId(id)),
          needs.flatMap((id) => book.byId.get(id) ?? []),
          true
        )
      );
  }
  return found;
}

/**
 * As the gates alone let us see them. Coord lets some gates with the same
 * label start one session together, and only its own answer says which.
 */
function startsOfGates(
  waiting: readonly GateRow[],
  rows: readonly GateRow[],
  book: WaitBook,
  now: number
): PromisedStarts {
  const found: PromisedStarts = { starts: [], due: null };
  const counted = new Set<GateRow>();
  for (const g of waiting.filter(promisesSession)) {
    if (counted.has(g)) continue;
    const sameLabel = g.phase_name
      ? waiting.filter((o) => o !== g && o.phase_name === g.phase_name)
      : [];
    for (const o of sameLabel) counted.add(o);
    const group = [g, ...sameLabel];
    found.starts.push(
      startOf(
        group.flatMap((o) => book.of(o) ?? []),
        group,
        sameLabel.length === 0 ? true : null
      )
    );
  }
  addEnded(waiting, rows, book, found, now);
  return found;
}

/** Why a session whose turn has come has not started; null for a computer
 *  without room. That is the usual case, and no fault. */
const NOT_YET: readonly (readonly [RegExp, string | null])[] = [
  [/^$|paced|at_cap|_pressure|rerouted_from/, null],
  [/out_of_focus/, "this project does other work first"],
  [
    /focus_membership_unknown/,
    "coord could not read whether its turn has come",
  ],
  [/superseded_by/, "coord set another session in its place"],
  [/unit_plan_held/, "another session holds this plan"],
  [/duplicate_anchor/, "a session for the same work is still there"],
  [/no_device_online|no runner online/, "no computer is online"],
  [/no_capable_device/, "no computer that is online can do this work"],
  [
    /no_eligible_device|role_closed|all_online_drained/,
    "no computer takes new work at the moment",
  ],
  [
    /device_state_unreadable/,
    "coord could not read which computers are online",
  ],
  [
    /pin_|lane_|device_drain/,
    "the computer it needs takes no work at the moment",
  ],
  [/registry_veto|spawn_authorization/, "this kind of agent is switched off"],
];

function notYet(g: GateRow): string | null {
  if (/^spawn_failed/.test(g.continuation_state ?? ""))
    return "the last try failed, and coord tries again";
  if (g.dispatch_held_by?.length)
    return "coord holds it back until another wait ends";
  const reason = g.continuation_deferred_reason ?? "";
  const known = NOT_YET.find(([pattern]) => pattern.test(reason));
  return known ? known[1] : "coord holds it back, and this page cannot say why";
}

const EXPIRED: Readonly<Record<string, string>> = {
  ttl_7d_elapsed: "no computer took it within 7 days",
  never_dispatched_at_clearance: "coord never sent it to a computer",
  refused_role_closes_agent_lane: "its computer takes no such work",
};

/** Why a start failed for good; null when it did not. */
function whyItDidNotStart(g: GateRow, now: number): string | null {
  if (!isForSession(g) || isAlarm(g)) return null;
  const lost = whyStartWasLost(g, now);
  if (lost !== null) return lost;
  if (promisesSession(g) && (isOpenGate(g) || hasEnded(g))) return null;
  switch (g.continuation_state) {
    case "expired":
    case "expired_pending_sweep":
      return EXPIRED[g.continuation_expired_reason ?? ""] ?? "coord gave it up";
    case "spawn_failed":
      return /no authenticated Claude account/.test(
        g.continuation_consumed_outcome ?? ""
      )
        ? "nobody was signed in on that computer"
        : "the computer could not start it";
    default:
      return null;
  }
}

function failedStart(
  rows: readonly GateRow[],
  lastStart: number | null,
  now: number
): FailedStart | null {
  let newest: FailedStart | null = null;
  for (const g of rows) {
    const reason = whyItDidNotStart(g, now);
    if (reason === null) continue;
    const at = msOf(g.continuation_dispatched_at) ?? msOf(g.cleared_at);
    if (at !== null && (newest === null || at > newest.at))
      newest = { at, reason };
  }
  return newest !== null && (lastStart === null || lastStart < newest.at)
    ? newest
    : null;
}

/** The gate at the head of a chain: the one that waits for no other. */
function firstOf(
  g: GateRow,
  byId: WaitBook["byId"],
  seen: ReadonlySet<GateRow> = new Set()
): GateRow {
  const leader = byId.get(leaderId(g) ?? "");
  return leader && !seen.has(leader)
    ? firstOf(successorOf(leader, byId), byId, new Set([...seen, g, leader]))
    : g;
}

/** "When this plan ships, one more session starts." */
function afterwardsLine(
  starting: readonly GateRow[],
  byId: WaitBook["byId"]
): string[] {
  if (starting.length === 0) return [];
  const wanted = new Set(
    starting.map((g) => {
      const { status, ready_status } = firstOf(g, byId).predicate;
      return reachesWords(String(status ?? ready_status ?? "shipped"));
    })
  );
  const [reaches] = wanted;
  return [
    `When this plan ${wanted.size === 1 ? reaches : "has moved on"}, ${
      starting.length === 1
        ? "one more session starts"
        : `${starting.length} more sessions start`
    }.`,
  ];
}

/** How many plans stand there; null for a shape this page does not know. */
function howManyNamed(named: unknown): number | null {
  if (named === undefined || named === null || named === "") return 0;
  if (typeof named === "string") return 1;
  return Array.isArray(named) ? named.length : null;
}

/** Adds the plans that must ship first. Returns how many were not read, or null
 *  when nobody knows whether there are any. No session follows them: coord
 *  starts one only for a plan that carries a start of its own. */
function addDependencies(
  input: PlanProgressInput,
  book: WaitBook
): number | null {
  const served = servedPart(input.answer, "waits_for_plans");
  if (!served) {
    const record = valueOf(input.record);
    if (record === null) return null;
    return howManyNamed(record.unit.metadata?.depends_on);
  }
  served.items.forEach((p, i) => {
    if (p.gate_id === null)
      book.add(planWaitCondition(p, p.title ?? `gone:${i}`, p.wanted));
  });
  return 0;
}

/** Gates that ended, and whose session is still to start. */
function addEnded(
  waiting: readonly GateRow[],
  rows: readonly GateRow[],
  book: WaitBook,
  found: PromisedStarts,
  now: number
): void {
  const { starts } = found;
  for (const g of rows.filter((r) => startIsDue(r, now))) {
    const heldBy = g.dispatch_held_by ?? [];
    const holders = heldBy.flatMap((id) => {
      const holder = book.byId.get(id);
      return holder && waiting.includes(holder) ? [holder] : [];
    });
    // A holder that is no wait of this plan, or that was not read, has no line.
    if (holders.length > 0 && holders.length === heldBy.length) {
      const waits = holders.flatMap((h) => book.of(h) ?? []);
      // The held gate proves that these need each other.
      const same = starts.findIndex(
        (s) => s.together === null && s.waits.every((w) => waits.includes(w))
      );
      if (same >= 0) starts.splice(same, 1);
      starts.push(startOf(waits, holders, true));
    } else {
      found.due = dueOf(found.due, g, msOf(g.cleared_at) ?? now);
    }
  }
}

/** Tells each wait what follows it. */
function linkStarts(starts: readonly Start[]): void {
  for (const s of starts.filter((x) => x.possible))
    for (const w of s.waits.filter((x) => x.impossible === null)) {
      const next =
        s.together === null
          ? "not_known"
          : s.waits.length > 1
            ? "session_with_others"
            : "session";
      if (w.follows === "nothing" || next === "session") w.follows = next;
    }
}

/** Everything the plan waits for, or null when its gates were not read. */
export function readWaits(input: PlanProgressInput): WaitReading | null {
  const gates = valueOf(input.gates);
  if (!gates) return null;
  const { rows } = gates;
  const book = new WaitBook(rows, input);
  const role = new Map(rows.map((g) => [g, roleOf(g, book.byId)]));
  const open = rows.filter(isOpenGate);
  const waiting = open.filter((g) => role.get(g) === "wait");
  for (const g of waiting) book.of(g);

  // A session that an alarm started did not go on with the plan.
  const lastStart = [
    ...rows.filter((g) => !isAlarm(g)).map(startedAt),
    ...(servedPart(input.answer, "sessions")?.items ?? [])
      .filter((s) => {
        const own = book.byId.get(s.gate_id ?? "");
        return !own || !isAlarm(own);
      })
      .map((s) => msOf(s.started_at)),
  ].reduce<number | null>(later, null);
  // A gate that failed is only worth a line when a session was to follow it,
  // none has started since, and no open gate waits for the same thing.
  const failed = rows.filter(
    (g) =>
      isFailedGate(g) &&
      promisesSession(g) &&
      role.get(g) === "wait" &&
      (lastStart === null || (msOf(g.evaluated_at) ?? 0) > lastStart) &&
      !book.hasThingOf(g)
  );

  const served = servedPart(input.answer, "starts");
  const { starts, due, afterOwn } = served
    ? startsOfAnswer(served.items, book, input.now)
    : startsOfGates(waiting, rows, book, input.now);
  for (const g of failed) {
    const wait = book.of(g);
    if (wait) starts.push(startOf([wait], [g], true));
  }
  const unreadDependencies = addDependencies(input, book);
  linkStarts(starts);
  return {
    waits: book.sorted(),
    starts,
    due,
    failed: failedStart(rows, lastStart, input.now),
    afterwards: afterwardsLine(
      [
        ...new Set([
          ...open.filter(
            (g) => role.get(g) === "own_status" && promisesSession(g)
          ),
          ...(afterOwn ?? []),
        ]),
      ],
      book.byId
    ),
    unreadDependencies,
    complete: gates.complete,
  };
}
