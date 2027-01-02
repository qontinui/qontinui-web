/**
 * What the page of a session group says first: its name, its plans with the
 * most urgent first, what it asks the operator, and one line about all of it.
 *
 * How a plan stands comes from `readPlanRow` and from nowhere else. Where that
 * is not served, a plan has only the word of the group's own answer, and the
 * page says what it cannot say.
 */

import { planTitle } from "@/app/(app)/admin/coord/plans/planList";
import {
  asksOf,
  namedLine,
  planLine,
  type PlanLine,
} from "@/components/admin/coord/plan-progress/planLine";
import type { NamedPlans } from "@/components/admin/coord/plan-progress/planRows";
import { statusKindOf } from "@/components/admin/coord/plan-progress/statusWords";
import {
  lookOf,
  type PlanStateKind,
  type Tone,
} from "@/components/admin/coord/plan-progress/planState";
import type {
  Ask,
  PlanRow,
} from "@/components/admin/coord/plan-progress/types";
import {
  agoWords,
  counted,
  dayWords,
  msOf,
  withoutMarks,
} from "@/components/admin/coord/plan-progress/words";
import type {
  SubprojectDetailResponse,
  SubprojectMemberUnit,
} from "@/lib/api/operations/coordSubprojects";
import { manySessions, partReadWords } from "./groupMembers";
import { asksInVerdict, failedCheck, reasonSentence } from "./groupReasons";
import { headlineKindOf, phasesRemainingWords } from "./subprojectStatus";

/** What is known of coord's list by name. */
export type PlansReading = NamedPlans | "reading";

export interface GroupPlan {
  /** Null for a plan that is not in the group. */
  unit: SubprojectMemberUnit | null;
  line: PlanLine;
  /** What coord's list says of it; null when it says nothing. */
  row: PlanRow | null;
  kind: PlanStateKind;
}

export interface GroupAsk {
  key: string;
  /** The plan that asks it; null when that is not known. */
  plan: string | null;
  title: string | null;
  ask: Ask;
  /** How many more things the same plan asks. */
  more: number;
}

export interface GroupLine {
  tone: Tone;
  headline: string;
  detail: string[];
}

export interface GroupReading {
  title: string;
  /** What other pages call it, when its title here is another one. */
  alsoCalled: string | null;
  /** "66 sessions since 26 November." */
  size: string;
  line: GroupLine;
  asks: GroupAsk[];
  plans: GroupPlan[];
  /** The plan that the first session is named after, when it is not in here. */
  outside: GroupPlan | null;
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

const PLAN_NAME = /(?<![\w-])\d{4}-\d{2}-\d{2}(?:-+[a-z0-9]+)+/;

function firstSession(detail: SubprojectDetailResponse) {
  const id = detail.subproject.root_agent_session_id;
  return id === null
    ? undefined
    : detail.sessions?.find((s) => s.agent_session_id === id);
}

/** The plan that the first session is named after. */
function planInItsName(detail: SubprojectDetailResponse): string | null {
  const name = firstSession(detail)?.name ?? detail.subproject.title;
  const found = PLAN_NAME.exec(name)?.[0] ?? null;
  // A name that was cut holds only the start of the plan's.
  return found !== null && name.includes(`${found}…`) ? null : found;
}

/** The names of the plans whose state the page shows. */
export function namesOfPlans(detail: SubprojectDetailResponse): string[] {
  const own = (detail.work_units ?? []).map((u) => u.slug);
  const named = planInItsName(detail);
  return named === null || own.includes(named) ? own : [...own, named];
}

const titleOf = (unit: SubprojectMemberUnit) =>
  withoutMarks(planTitle(unit.title, unit.slug));

/** The plan that the group was made for: the one its first session names, else
 *  the oldest. A name without a date is no plan of a day, so it comes last. */
function mainPlan(
  detail: SubprojectDetailResponse
): SubprojectMemberUnit | undefined {
  const units = detail.work_units ?? [];
  const named = planInItsName(detail);
  const day = (u: SubprojectMemberUnit) =>
    /^\d{4}-\d{2}-\d{2}/.exec(u.slug)?.[0] ?? "9999";
  return (
    units.find((u) => u.slug === named) ??
    [...units].sort((a, b) => day(a).localeCompare(day(b)))[0]
  );
}

function storedName(detail: SubprojectDetailResponse): string {
  const { title, slug } = detail.subproject;
  const cut = /^(.+?)…$/.exec(title.trim())?.[1];
  const full = firstSession(detail)?.name;
  return cut && full?.startsWith(cut) ? full : title || slug;
}

/** A name without what two writers of the same name add differently. */
function bareName(name: string): string {
  return withoutMarks(name)
    .replace(/^plan:/i, "")
    .replace(/…$|\(\d{4}-\d\d-\d\d\)\s*$/, "")
    .trim()
    .toLowerCase();
}

/** Whether one name only begins the other: then it says nothing new. */
function sayTheSame(one: string, other: string): boolean {
  const [a, b] = [bareName(one), bareName(other)];
  return a.startsWith(b) || b.startsWith(a);
}

function nameOf(
  detail: SubprojectDetailResponse
): Pick<GroupReading, "title" | "alsoCalled"> {
  const { title, title_source } = detail.subproject;
  const main = mainPlan(detail);
  if ((title_source === "explicit" && title) || !main)
    return { title: storedName(detail), alsoCalled: null };
  const others = detail.work_units.length - 1;
  const plan = titleOf(main);
  return {
    title: `“${plan}”${others > 0 ? ` and ${counted(others, "more plan")}` : ""}`,
    alsoCalled: sayTheSame(plan, title) ? null : title,
  };
}

function sizeOf(detail: SubprojectDetailResponse, now: number): string {
  const since = msOf(detail.subproject.created_at);
  const many = manySessions(detail);
  return since === null ? `${many}.` : `${many} since ${dayWords(since, now)}.`;
}

// ---------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------

/** The most urgent first: what only a person can move, then what moves by
 *  itself or is not known, then what is calm. */
const URGENCY: readonly PlanStateKind[] = [
  "needs_you",
  "did_not_start",
  "cannot_go_on",
  "stopped",
  "blocked",
  "not_known",
  "waits_then_stops",
  "pull_request_open",
  "in_progress",
  "waiting",
  "marked_shipped",
  "unknown_status",
  "start_due",
  "working",
  "reading",
  "needs_closing",
  "says_finished",
  "put_back",
  "not_started",
  "shipped",
  "closed",
];

/** After a number: "1 waits", "4 wait". */
const COUNTED: Record<PlanStateKind, readonly [one: string, many: string]> = {
  needs_you: ["needs you", "need you"],
  did_not_start: ["did not start again", "did not start again"],
  cannot_go_on: ["cannot go on", "cannot go on"],
  stopped: ["has stopped", "have stopped"],
  blocked: ["is blocked", "are blocked"],
  not_known: ["could not be read", "could not be read"],
  unknown_status: ["has no known status", "have no known status"],
  waits_then_stops: ["waits and then stops", "wait and then stop"],
  pull_request_open: ["has an open pull request", "have an open pull request"],
  in_progress: ["is in progress", "are in progress"],
  waiting: ["waits", "wait"],
  marked_shipped: [
    "is marked as shipped without proof",
    "are marked as shipped without proof",
  ],
  start_due: ["is due to start", "are due to start"],
  working: ["is being worked on", "are being worked on"],
  reading: ["is still being read", "are still being read"],
  needs_closing: ["only needs closing", "only need closing"],
  says_finished: [
    "says it is finished or replaced",
    "say they are finished or replaced",
  ],
  put_back: ["was put back", "were put back"],
  not_started: ["has not started", "have not started"],
  shipped: ["is shipped", "are shipped"],
  closed: ["is closed", "are closed"],
};

/** How the group's own answer classes a plan, as the nearest state. */
const KIND_OF_CLASS: Readonly<Record<string, PlanStateKind | undefined>> = {
  stalled: "stopped",
  waiting_on_gate: "waiting",
  blocked_on_dependency: "waiting",
  in_flight: "in_progress",
  not_started: "not_started",
  shipped: "shipped",
  closed_other: "closed",
};

const UNREAD_REASON = {
  reading: "Reading how far it got…",
  not_known: "How far it got could not be read",
} as const;

function unreadPlan(
  unit: SubprojectMemberUnit,
  kind: keyof typeof UNREAD_REASON
): GroupPlan {
  const reason = UNREAD_REASON[kind];
  return {
    unit,
    row: null,
    kind,
    line: { ...namedLine(unit.slug, titleOf(unit)), reason, says: [reason] },
  };
}

/** Of these only a word and the phases that are left are known. */
function planByClass(unit: SubprojectMemberUnit): GroupPlan {
  // Coord's class says "waits for another plan" of these too.
  const kind =
    statusKindOf(unit.status) === "blocked"
      ? "blocked"
      : (KIND_OF_CLASS[unit.project_state_class ?? ""] ?? "unknown_status");
  const { badge } = lookOf(kind);
  const left = phasesRemainingWords(unit.phases_remaining);
  return {
    unit,
    row: null,
    kind,
    line: {
      ...namedLine(unit.slug, titleOf(unit)),
      reason: `${badge} · ${left}`,
      says: [`${badge}, ${left}.`],
    },
  };
}

function planByRow(
  unit: SubprojectMemberUnit | null,
  row: PlanRow,
  now: number
): GroupPlan {
  const line = planLine("found", row, now);
  return { unit, row, kind: line.badge?.kind ?? "not_known", line };
}

function planOf(
  unit: SubprojectMemberUnit,
  reading: PlansReading,
  now: number
): GroupPlan {
  if (reading === "reading") return unreadPlan(unit, "reading");
  const named = reading.plans.get(unit.slug);
  if (named?.state === "read") return planByRow(unit, named.row, now);
  if (!reading.served || named?.state === "no_such_plan")
    return planByClass(unit);
  // One that the answer does not name joined after it was asked for.
  return unreadPlan(unit, named === undefined ? "reading" : "not_known");
}

/** The longest wait for the operator first, else the newest change first. */
function byUrgency(a: GroupPlan, b: GroupPlan): number {
  const rank = URGENCY.indexOf(a.kind) - URGENCY.indexOf(b.kind);
  if (rank !== 0) return rank;
  const asked = (p: GroupPlan) =>
    p.row === null ? null : msOf(asksOf(p.row)?.first.since);
  const changed = (p: GroupPlan) => msOf(p.line.time?.at) ?? 0;
  return a.kind === "needs_you"
    ? (asked(a) ?? Infinity) - (asked(b) ?? Infinity) || 0
    : changed(b) - changed(a);
}

// ---------------------------------------------------------------------------
// The line
// ---------------------------------------------------------------------------

interface KindCount {
  kind: PlanStateKind;
  n: number;
}

function countKinds(plans: readonly GroupPlan[]): KindCount[] {
  return URGENCY.flatMap((kind) => {
    const n = plans.filter((p) => p.kind === kind).length;
    return n === 0 ? [] : [{ kind, n }];
  });
}

const wordsFor = (kind: PlanStateKind, n: number) =>
  COUNTED[kind][n === 1 ? 0 : 1];

const plansWords = (n: number) => (n === 1 ? "its plan" : `its ${n} plans`);

function headlineOf({ kind, n }: KindCount, all: number): string {
  if (kind === "not_known")
    return all === 1
      ? "Not known whether its plan needs you: it could not be read."
      : `Not known whether a plan here needs you: ${
          n === all
            ? `none of its ${all} plans could be read`
            : `${n} of its ${all} plans could not be read`
        }.`;
  const words = wordsFor(kind, n);
  if (all === 1) return `Its one plan ${words}.`;
  return n === all
    ? `All its ${all} plans ${words}.`
    : `${n} of its ${all} plans ${words}.`;
}

/** "1 waits and then stops, 4 wait, 1 is shipped." */
function countsWords(counts: readonly KindCount[]): string | null {
  const known = counts.filter((c) => c.kind !== "not_known");
  return known.length === 0
    ? null
    : `${known.map((c) => `${c.n} ${wordsFor(c.kind, c.n)}`).join(", ")}.`;
}

const ASKS_ONE = {
  question: "A question waits for you.",
  approval: "An approval waits for you.",
} as const;

function lineOfPlans(
  plans: readonly GroupPlan[],
  reading: PlansReading,
  loose: readonly GroupAsk[]
): GroupLine {
  const all = plans.length;
  const [only] = loose;
  const asksYou =
    only === undefined
      ? null
      : loose.length === 1
        ? ASKS_ONE[only.ask.kind]
        : `${loose.length} things wait for you.`;
  const first = (rest: string[], tone: Tone, line: string): GroupLine =>
    asksYou === null
      ? { tone, headline: line, detail: rest }
      : { tone: "red", headline: asksYou, detail: [line, ...rest] };

  if (reading === "reading")
    return first([], "grey", `Reading how far ${plansWords(all)} got…`);

  const counts = countKinds(plans);
  const [top, ...others] = counts;
  if (top === undefined) return first([], "grey", "It has no plan.");
  const unread = others.find((c) => c.kind === "not_known")?.n ?? 0;
  const open = plans.some((p) => p.kind !== "shipped" && p.kind !== "closed");
  const rest = [
    unread > 0 &&
      (unread === 1
        ? "Whether 1 other needs you could not be read."
        : `Whether ${unread} others need you could not be read.`),
    reading.reading && "Coord is still reading how far some of them got.",
    !reading.served &&
      open &&
      (all === 1
        ? "Whether it needs you, or will not start, is not known here. Open it to see."
        : "Whether one of them needs you, or will not start, is not known here. Open a plan to see."),
    top.kind === "not_known" && "The page asks again every minute.",
  ].filter((s): s is string => !!s);

  if (top.kind !== "needs_you" && asksYou !== null)
    return {
      tone: "red",
      headline: asksYou,
      detail: [
        all === 1 || top.kind === "not_known"
          ? headlineOf(top, all)
          : `Of its ${all} plans ${countsWords(counts)}`,
        ...rest,
      ],
    };
  const also =
    loose.length === 0
      ? "."
      : `, and ${loose.length === 1 ? "1 more thing waits" : `${loose.length} more things wait`} for you.`;
  return {
    tone: lookOf(top.kind).tone,
    headline: headlineOf(top, all).replace(/\.$/, also),
    detail: [
      ...(all === 1
        ? plans[0]?.row
          ? plans[0].line.says
          : []
        : [countsWords(others)]),
      ...rest,
    ].filter((s): s is string => s !== null),
  };
}

const ALL_CLEAR = {
  done: ["grey", "Nothing is open in it any more."],
  working: ["grey", "A session is working on it."],
  waiting: ["amber", "It waits for something that can still happen."],
} as const;

function lineWithoutPlan(
  detail: SubprojectDetailResponse,
  asks: readonly GroupAsk[],
  now: number
): GroupLine {
  const part = partReadWords(detail);
  const last = msOf(detail.subproject.last_activity_at);
  const rest = [
    last !== null && `The last activity was ${agoWords(last, now)}.`,
    Array.isArray(detail.work_units)
      ? "It belongs to no plan."
      : "Whether it has a plan could not be read.",
    part && `Only the gates of ${part} were read.`,
  ].filter((s): s is string => !!s);
  const line = (tone: Tone, headline: string): GroupLine => ({
    tone,
    headline,
    detail: rest,
  });

  const [ask] = asks;
  if (ask !== undefined)
    return line(
      "red",
      asks.length === 1
        ? ASKS_ONE[ask.ask.kind]
        : `${asks.length} things wait for you.`
    );
  const headline = headlineKindOf(detail.verdict?.headline);
  if (headline === "needs_you") return line("red", "It waits for you.");
  if (headline === "stalled") {
    const reason = detail.verdict.reasons.find((r) => !failedCheck(r));
    if (reason) return line("red", reasonSentence(reason));
  }
  if (headline === "done" || headline === "working" || headline === "waiting") {
    const [tone, words] = ALL_CLEAR[headline];
    return line(tone, words);
  }
  return line("amber", "Whether anything moves it is not known.");
}

// ---------------------------------------------------------------------------

function asksOfPlans(plans: readonly GroupPlan[]): GroupAsk[] {
  return plans.flatMap(({ row, line }) => {
    const asks = row === null ? null : asksOf(row);
    return asks === null
      ? []
      : [
          {
            key: line.slug,
            plan: line.slug,
            title: line.title,
            ask: asks.first,
            more: asks.more,
          },
        ];
  });
}

export function readGroup(
  detail: SubprojectDetailResponse,
  reading: PlansReading,
  now: number
): GroupReading {
  const plans = (detail.work_units ?? [])
    .map((unit) => planOf(unit, reading, now))
    .sort(byUrgency);
  const asked = new Set(
    plans.flatMap(({ row }) =>
      (row?.asks ?? []).flatMap((a) => [a.question_id, a.gate_id])
    )
  );
  // The plans say what they ask themselves. The rest is the group's own.
  const loose = asksInVerdict(detail)
    .filter((a) => !asked.has(a.question_id ?? a.gate_id))
    .map((ask) => ({
      key: ask.question_id ?? ask.gate_id ?? ask.text,
      plan: null,
      title: null,
      ask,
      more: 0,
    }));
  const named = planInItsName(detail);
  const other =
    named !== null &&
    typeof reading === "object" &&
    !plans.some((p) => p.line.slug === named)
      ? reading.plans.get(named)
      : undefined;
  return {
    ...nameOf(detail),
    size: sizeOf(detail, now),
    line:
      plans.length > 0
        ? lineOfPlans(plans, reading, loose)
        : lineWithoutPlan(detail, loose, now),
    asks: [...asksOfPlans(plans), ...loose],
    plans,
    outside: other?.state === "read" ? planByRow(null, other.row, now) : null,
  };
}
