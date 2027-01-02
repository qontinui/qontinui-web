/**
 * What the page of a session group says first: its name, its plans with the
 * most urgent first, what it asks the operator, and one line about all of it.
 *
 * How a plan stands comes from `readPlanRow` and from nowhere else. Where that
 * is not served, a plan has only the word of the group's own answer, and the
 * page says what it cannot say.
 */

import { describePlanStatus } from "@/components/admin/coord/planStatus";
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
  listWords,
  msOf,
  onDayWords,
  sessionName,
  withoutMarks,
} from "@/components/admin/coord/plan-progress/words";
import type {
  SubprojectDetailResponse,
  SubprojectMemberUnit,
} from "@/lib/api/operations/coordSubprojects";
import {
  gateName,
  groupGates,
  groupSessions,
  manySessions,
  partReadWords,
  rowsOf,
  wasRead,
} from "./groupMembers";
import {
  asksInVerdict,
  asksMayBeMissing,
  failedCheck,
  reasonAlone,
  reasonSentence,
} from "./groupReasons";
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
  /** Nothing is known of it because a read failed. */
  unread?: boolean;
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
  /** The name that coord made out of ids, for the last line. */
  nameOfIds: string | null;
  /** "66 sessions since 26 November."; empty when nothing is known of it. */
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
  const own = (rowsOf(detail, "work_units") ?? []).map((u) => u.slug);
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

const CONTINUES_A_GATE = /^continuation of gate ([0-9a-f]{8})/i;
const ONLY_AN_ID = /^[0-9a-f]{8}(?:-[0-9a-f-]{27})?$/i;

/** Coord makes some names out of ids. Those become words, or null. */
function nameInWords(
  stored: string,
  detail: SubprojectDetailResponse
): string | null {
  const id = CONTINUES_A_GATE.exec(stored)?.[1]?.toLowerCase();
  if (id !== undefined) {
    const gate = detail.gates?.find((g) => g.gate_id.startsWith(id));
    return gate ? `Work after “${gateName(gate)}”` : null;
  }
  return ONLY_AN_ID.test(stored) ? null : sessionName(stored);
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
): Pick<GroupReading, "title" | "alsoCalled" | "nameOfIds"> {
  const { title, title_source } = detail.subproject;
  const main = mainPlan(detail);
  if (title_source === "explicit" && title)
    return { title, alsoCalled: null, nameOfIds: null };
  if (!main) {
    const stored = storedName(detail);
    const words = nameInWords(stored, detail) ?? "A group without a name";
    return {
      title: words,
      alsoCalled: null,
      nameOfIds: words === stored ? null : stored,
    };
  }
  const others = detail.work_units.length - 1;
  const plan = titleOf(main);
  const other = nameInWords(title, detail);
  return {
    title: `“${plan}”${others > 0 ? ` and ${counted(others, "more plan")}` : ""}`,
    alsoCalled: other === null || sayTheSame(plan, other) ? null : other,
    nameOfIds: other === title ? null : title,
  };
}

function sizeOf(detail: SubprojectDetailResponse, now: number): string {
  const since = msOf(detail.subproject.created_at);
  const day = since === null ? null : dayWords(since, now);
  const many = manySessions(detail);
  if (many === null) return day === null ? "" : `Made on ${day}.`;
  return day === null ? `${many}.` : `${many} since ${day}.`;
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
  // That every phase is confirmed is not known here, so it is no green.
  shipped: "marked_shipped",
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
    unread: kind === "not_known",
    line: { ...namedLine(unit.slug, titleOf(unit)), reason, says: [reason] },
  };
}

/** Of these only a word and the phases that are left are known. */
function planByClass(unit: SubprojectMemberUnit): GroupPlan {
  // Coord's class says "waits for another plan" of these too.
  const known =
    statusKindOf(unit.status) === "blocked"
      ? "blocked"
      : KIND_OF_CLASS[unit.project_state_class ?? ""];
  // Without a class only the word that somebody gave it is known.
  const kind = known ?? "not_known";
  const badge =
    known === undefined
      ? describePlanStatus(unit.status).label
      : lookOf(known).badge;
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
  /** What follows the number. */
  words: string;
}

/** Whether a plan is marked as shipped, and nothing says whether the proof is
 *  missing: that stands only in coord's list. */
const proofNotKnown = (p: GroupPlan) =>
  p.kind === "marked_shipped" && p.row === null;

/** Nothing of it is open, as far as the page knows. */
export const isOver = (p: GroupPlan): boolean =>
  p.kind === "shipped" || p.kind === "closed" || proofNotKnown(p);

function countKinds(plans: readonly GroupPlan[]): KindCount[] {
  return URGENCY.flatMap((kind) => {
    const some = plans.filter((p) => p.kind === kind);
    const n = some.length;
    if (n === 0) return [];
    const words = some.every(proofNotKnown)
      ? `${n === 1 ? "is" : "are"} marked as shipped`
      : COUNTED[kind][n === 1 ? 0 : 1];
    return [{ kind, n, words }];
  });
}

const plansWords = (n: number) => (n === 1 ? "its plan" : `its ${n} plans`);

function headlineOf(
  { kind, n, words }: KindCount,
  all: number,
  /** How many of them could not be read. */
  unread: number
): string {
  // These were read, and the answer does not tell how far they are.
  if (kind === "not_known" && unread === 0)
    return all === 1
      ? "How far its plan got is not known."
      : `How far ${n === all ? `its ${all} plans` : `${n} of its ${all} plans`} got is not known.`;
  if (kind === "not_known")
    return all === 1
      ? "Not known whether its plan needs you: it could not be read."
      : `Not known whether a plan here needs you: ${
          unread === all
            ? `none of its ${all} plans could be read`
            : `${unread} of its ${all} plans could not be read`
        }.`;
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
    : `${known.map((c) => `${c.n} ${c.words}`).join(", ")}.`;
}

/** What the answer by name does not hold. Null when nothing is missing. */
function notServedWords(plans: readonly GroupPlan[]): string | null {
  const one = plans.length === 1;
  const look = one ? "Open it to see." : "Open a plan to see.";
  if (plans.some((p) => !isOver(p)))
    return `Whether ${one ? "it" : "one of them"} needs you, or will not start, is not known here. ${look}`;
  const n = plans.filter(proofNotKnown).length;
  return n === 0
    ? null
    : `Whether ${n === 1 ? "its" : "their"} work is confirmed is not known here. ${look}`;
}

const MAY_ASK = "Whether something here waits for you could not be read.";
const MAY_ASK_MORE =
  "Whether something else here waits for you could not be read.";

const waits = (n: number) =>
  `${counted(n, "gate")} still ${n === 1 ? "waits" : "wait"}`;

/** Green says that nothing is owed. A gate that stands still is owed, and what
 *  was not read can be. */
function inTheEnd(
  line: GroupLine,
  detail: SubprojectDetailResponse
): GroupLine {
  if (line.tone !== "green") return line;
  const stuck = (groupGates(detail) ?? []).filter((g) => g.stuck).length;
  if (stuck > 0)
    return {
      ...line,
      tone: "amber",
      headline: line.headline.replace(
        /\.$/,
        `, but ${waits(stuck)} and nothing is known to move ${stuck === 1 ? "it" : "them"}.`
      ),
    };
  if (!wasRead(detail, "work_units")) return { ...line, tone: "amber" };
  const { headline, reasons } = detail.verdict ?? {};
  const [reason] = (reasons ?? []).filter((r) => !failedCheck(r));
  if (headline === "needs_you")
    return {
      tone: "red",
      headline: line.headline.replace(
        /\.$/,
        ", but something in the group waits for you."
      ),
      detail: [
        ...line.detail,
        ...(reason ? [reasonAlone(reason, detail)] : []),
      ],
    };
  if (headline === "stalled")
    return {
      ...line,
      tone: "amber",
      detail: [
        ...line.detail,
        reason
          ? `But coord found this: ${reasonAlone(reason, detail)}`
          : "But coord's own check says that something in it stands still.",
      ],
    };
  return asksMayBeMissing(detail) ||
    !wasRead(detail, "sessions") ||
    !headline ||
    headline === "unknown"
    ? { ...line, tone: "grey" }
    : line;
}

const ASKS_ONE = {
  question: "A question waits for you.",
  approval: "An approval waits for you.",
} as const;

function lineOfPlans(
  detail: SubprojectDetailResponse,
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
  const unreadOnes = plans.filter((p) => p.unread).length;
  const unread = top.kind === "not_known" ? 0 : unreadOnes;
  const unsaid =
    top.kind === "not_known" && unreadOnes === 0
      ? 0
      : plans.filter((p) => p.kind === "not_known" && !p.unread).length;
  const rest = [
    unsaid > 0 &&
      `How far ${unsaid === 1 ? "1 other" : `${unsaid} others`} got is not known.`,
    unread > 0 &&
      (unread === 1
        ? "Whether 1 other needs you could not be read."
        : `Whether ${unread} others need you could not be read.`),
    reading.reading && "Coord is still reading how far some of them got.",
    !reading.served && notServedWords(plans),
    reading.textsUnread &&
      plans.some((p) => !isOver(p)) &&
      (all === 1
        ? "Whether its own text says that it is finished could not be read."
        : "Whether their own texts say that they are finished could not be read."),
    !wasRead(detail, "work_units") && "Not all of its plans could be read.",
    asksMayBeMissing(detail) &&
      (loose.length > 0 || top.kind === "needs_you" ? MAY_ASK_MORE : MAY_ASK),
    top.kind === "not_known" &&
      unreadOnes > 0 &&
      "The page asks again every minute.",
  ].filter((s): s is string => !!s);

  if (top.kind !== "needs_you" && asksYou !== null)
    return {
      tone: "red",
      headline: asksYou,
      detail: [
        all === 1 || top.kind === "not_known"
          ? headlineOf(top, all, unreadOnes)
          : `Of its ${all} plans ${countsWords(counts)}`,
        ...rest,
      ],
    };
  const also =
    loose.length === 0
      ? "."
      : `, and ${loose.length === 1 ? "1 more thing waits" : `${loose.length} more things wait`} for you.`;
  // Marked as shipped with no phase left: nothing tells that work is owed.
  const calm = plans.every(
    (p) => isOver(p) && (p.row !== null || !p.unit?.phases_remaining?.length)
  );
  const tone = lookOf(top.kind).tone;
  return inTheEnd(
    {
      tone: calm && tone === "amber" ? "grey" : tone,
      headline: headlineOf(top, all, unreadOnes).replace(/\.$/, also),
      detail: [
        ...(all === 1
          ? plans[0]?.row
            ? // The first line said this word already.
              plans[0].line.says.filter((s) => s !== "Shipped.")
            : []
          : [countsWords(others)]),
        ...rest,
      ].filter((s): s is string => s !== null),
    },
    detail
  );
}

const CLOSED_AS: Readonly<Record<string, string | undefined>> = {
  done: "It was marked as done",
  archived: "It was archived",
};

/** What a person closed, and what is open in it all the same. */
function closedByHand(
  detail: SubprojectDetailResponse,
  now: number
): Pick<GroupLine, "tone" | "headline"> | null {
  const { status, closed_at } = detail.subproject;
  const words = CLOSED_AS[status];
  if (words === undefined) return null;
  const at = msOf(closed_at);
  const gates = (groupGates(detail) ?? []).filter(
    (g) => g.open === true
  ).length;
  const sessions = (groupSessions(detail, now) ?? []).filter(
    (s) => s.over === false && s.id !== null
  ).length;
  const open = [
    gates > 0 && waits(gates),
    sessions > 0 &&
      `${counted(sessions, "session")} ${sessions === 1 ? "has" : "have"} not ended`,
  ].filter((s): s is string => s !== false);
  return {
    tone: open.length > 0 ? "amber" : "grey",
    headline: `${words}${at === null ? "" : ` ${onDayWords(at, now)}`}.${
      open.length > 0 ? ` ${listWords(open)}.` : ""
    }`,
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
    rowsOf(detail, "work_units") !== null
      ? "It belongs to no plan."
      : "Whether it has a plan could not be read.",
    part && `Only the gates of ${part} were read.`,
    asksMayBeMissing(detail) && (asks.length > 0 ? MAY_ASK_MORE : MAY_ASK),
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
  const closed = closedByHand(detail, now);
  if (closed !== null) return line(closed.tone, closed.headline);
  const reason = detail.verdict?.reasons?.find((r) => !failedCheck(r));
  if (headline === "stalled" && reason)
    return line("red", reasonSentence(reason, detail));
  if (headline === "done" || headline === "working" || headline === "waiting") {
    const [tone, words] = ALL_CLEAR[headline];
    return line(tone, words);
  }
  return line(
    "amber",
    reason && headline !== "stalled"
      ? reasonAlone(reason, detail)
      : "Whether anything moves it is not known."
  );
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
  const plans = (rowsOf(detail, "work_units") ?? [])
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
        ? lineOfPlans(detail, plans, reading, loose)
        : lineWithoutPlan(detail, loose, now),
    asks: [...asksOfPlans(plans), ...loose],
    plans,
    outside: other?.state === "read" ? planByRow(null, other.row, now) : null,
  };
}
