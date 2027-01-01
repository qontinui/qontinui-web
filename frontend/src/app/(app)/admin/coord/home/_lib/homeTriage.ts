/**
 * What `/admin/coord/home` puts first for the operator, and what it folds.
 *
 * Measured 2027-01-01 on production: the page was 21 screens tall, 162
 * degradation rows carried 12 different headlines, and the 20 decisions coord
 * lists (the oldest) were all approvals while 286 agent questions waited,
 * most of them one automatic report repeated. Everything here orders, groups
 * or words what coord served; no count is invented and nothing unknown
 * becomes a zero. Operator mode only: the presented page is unchanged.
 */

import {
  needsDisplayCount,
  remediationClass,
  type AttributedUnits,
  type DegradationView,
  type HomeStrip,
  type InitiativeItem,
  type NamedUnit,
  type ProjectStateView,
  type RemediationClass,
  type RepoGroup,
} from "@/components/admin/coord/coordHomeStatus";

/** How much of a list shows before "Show N more". */
export const HOME_FOLD = {
  questions: 5,
  waitingLongest: 5,
  degrading: 8,
  repositories: 6,
  standingStill: 5,
  initiative: 4,
} as const;

// ---------------------------------------------------------------------------
// Approvals: what is asked, and what it is for
// ---------------------------------------------------------------------------

export interface ApprovalTitle {
  /** What the operator is asked to approve. */
  ask: string;
  /** What it is for: "plan `x`, phase `y`", or coord's own anchor words. */
  subject: string;
}

const APPROVAL_MARK = " — operator approval: ";

/** One pair of surrounding backticks; a cut title may have lost its last. */
function unquote(text: string): string {
  const t = text.trim();
  return t.startsWith("`") ? t.slice(1).replace(/`$/, "").trim() : t;
}

/**
 * Coord titles an approval `Plan \`slug\` — phase \`p\` — operator approval:
 * \`text\``, so a row cut to its width ends before the text that says what to
 * approve. Null for any other title: it is shown as served.
 */
export function splitApprovalTitle(title: string): ApprovalTitle | null {
  const at = title.indexOf(APPROVAL_MARK);
  if (at < 0) return null;
  const ask = unquote(title.slice(at + APPROVAL_MARK.length));
  const anchor = title.slice(0, at).trim();
  if (ask === "" || anchor === "") return null;
  const plan = /^plan:?\s+`?([^`]+?)`?(?:\s+—\s+phase\s+`([\s\S]+)`)?$/i.exec(
    anchor
  );
  return {
    ask,
    subject: plan
      ? `plan ${plan[1]}${plan[2] ? `, phase ${plan[2]}` : ""}`
      : anchor,
  };
}

// ---------------------------------------------------------------------------
// Agent questions
// ---------------------------------------------------------------------------

export interface WaitingQuestion {
  id: string;
  text: string;
  askedAt: string | null;
  phase: string | null;
  context: string | null;
}

/** One kind of automatic report, and how many of it wait. */
export interface RepeatedReport {
  /** Its text, with "…" for the ids. */
  sample: string;
  count: number;
}

export interface WaitingQuestions {
  /** Questions a person wrote for the operator, newest first. */
  single: WaitingQuestion[];
  repeated: RepeatedReport[];
  /** Rows with no id or no text: something waits that cannot be shown. */
  unreadable: number;
  /** Rows looked at, and how many coord says wait in all (null: not said). */
  read: number;
  total: number | null;
}

/**
 * The texts coord writes by itself. Only these are counted instead of listed:
 * likeness is no proof, since three agents can open with the same words.
 */
const AUTOMATIC_REPORTS = [
  {
    pattern: /^finished session \S+ still owes gate \S+/i,
    sample: "finished session … still owes gate …",
  },
];

const text = (v: unknown): string | null =>
  typeof v === "string" && v.trim() !== "" ? v : null;

/**
 * The pending questions read (`/agent-questions/pending`, newest first) as
 * the page shows it. Null for a body with no question list: not a reading.
 * A row that mirrors an approval gate is left out, since coord counts and
 * lists it as the approval.
 */
export function parseWaitingQuestions(body: unknown): WaitingQuestions | null {
  const env =
    body !== null && typeof body === "object"
      ? (body as Record<string, unknown>)
      : {};
  const rows = Array.isArray(body) ? body : env.questions;
  if (!Array.isArray(rows)) return null;
  let unreadable = 0;
  const all = rows.flatMap((raw): WaitingQuestion[] => {
    const r = (raw !== null && typeof raw === "object" ? raw : {}) as Record<
      string,
      unknown
    >;
    if (r.effect_kind === "gate") return [];
    const id = text(r.question_id);
    const question = text(r.question);
    if (id === null || question === null) {
      unreadable += 1;
      return [];
    }
    return [
      {
        id,
        text: question,
        askedAt: text(r.created_at),
        phase: text(r.plan_phase),
        context: text(r.context),
      },
    ];
  });
  all.sort((a, b) => (b.askedAt ?? "").localeCompare(a.askedAt ?? ""));
  const single = all.filter(
    (q) => !AUTOMATIC_REPORTS.some((r) => r.pattern.test(q.text))
  );
  const repeated = AUTOMATIC_REPORTS.map((r) => ({
    sample: r.sample,
    count: all.filter((q) => r.pattern.test(q.text)).length,
  })).filter((r) => r.count > 0);
  return {
    single,
    repeated,
    unreadable,
    read: rows.length,
    total:
      typeof env.total === "number" && Number.isFinite(env.total)
        ? env.total
        : null,
  };
}

/**
 * What stands in the list's place when there is no question to list. "None"
 * only when coord's own total does not say otherwise and every row was read.
 *
 * `counted` is coord's newer count of questions, null when it gave no figure to
 * trust: it can already hold some that came after this read.
 */
export function noQuestionSentence(
  q: WaitingQuestions,
  counted: number | null
): string {
  const more =
    (q.total === null ? q.read > 0 : q.total > q.read) ||
    counted === null ||
    counted > repeatedCount(q);
  if (q.unreadable > 0 || more) {
    return "No question could be listed here. Open All questions to see what waits.";
  }
  return repeatedCount(q) > 0
    ? "Only automatic reports are waiting."
    : "No agent question is waiting.";
}

/** How many of the questions read are automatic repeats. */
export function repeatedCount(q: WaitingQuestions): number {
  return q.repeated.reduce((sum, r) => sum + r.count, 0);
}

// ---------------------------------------------------------------------------
// Degradations
// ---------------------------------------------------------------------------

export interface DegradationGroup {
  key: string;
  /** In coord's order. Never empty. */
  rows: DegradationView[];
}

/** Fewer alike stay rows of their own, so each still names its subject. */
const GROUPED_AT_LEAST = 3;

/** Who acts, most in need of the operator first. */
const RANK: Readonly<Record<RemediationClass, number>> = {
  operator: 0,
  none: 1,
  unknown: 2,
  setting: 3,
  bound: 4,
  declared: 5,
};

/**
 * Rows with the same area and headline as one group, the ones nobody handles
 * first. Order is otherwise coord's own (oldest first).
 */
export function groupDegradations(
  rows: readonly DegradationView[]
): DegradationGroup[] {
  const groups = new Map<string, DegradationGroup>();
  rows.forEach((d, i) => {
    const key =
      d.headline === null ? `row:${i}` : `${d.plane ?? ""}|${d.headline}`;
    const group = groups.get(key);
    if (group) group.rows.push(d);
    else groups.set(key, { key, rows: [d] });
  });
  const rank = (g: DegradationGroup) =>
    Math.min(...g.rows.map((d) => RANK[remediationClass(d)]));
  return [...groups.values()]
    .flatMap((g) =>
      g.rows.length >= GROUPED_AT_LEAST
        ? [g]
        : g.rows.map((d, i) => ({ key: `${g.key}|${i}`, rows: [d] }))
    )
    .sort((a, b) => rank(a) - rank(b));
}

const HANDLING_ORDER: readonly RemediationClass[] = [
  "operator",
  "none",
  "unknown",
  "setting",
  "bound",
  "declared",
];

const HANDLING_WORDS: Readonly<Record<RemediationClass, string>> = {
  operator: "waiting on you",
  none: "nobody on it",
  unknown: "not known who handles it",
  setting: "caused by a setting",
  bound: "handled by an agent",
  declared: "declared",
};

/** "88 not known who handles it, 2 handled by an agent". */
export function handlingText(rows: readonly DegradationView[]): string {
  const counts = new Map<RemediationClass, number>();
  for (const d of rows) {
    const c = remediationClass(d);
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  const parts = HANDLING_ORDER.flatMap((c) => {
    const n = counts.get(c);
    return n === undefined ? [] : [{ n, words: HANDLING_WORDS[c] }];
  });
  return parts.length === 1 && parts[0]
    ? parts[0].words
    : parts.map((p) => `${p.n} ${p.words}`).join(", ");
}

/** The oldest onset coord served; null when it served none. */
export function oldestOnset(rows: readonly DegradationView[]): string | null {
  const known = rows.flatMap((d) =>
    d.onsetObservedAt === null || Number.isNaN(Date.parse(d.onsetObservedAt))
      ? []
      : [d.onsetObservedAt]
  );
  return known.length === 0
    ? null
    : known.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a));
}

// ---------------------------------------------------------------------------
// Work by state
// ---------------------------------------------------------------------------

/** Repositories where work stands still first, then where most is in flight. */
export function orderRepositories(groups: readonly RepoGroup[]): RepoGroup[] {
  // A count coord did not serve is unknown, so it is not sent to the end.
  const n = (v: number | null) => v ?? Number.MAX_SAFE_INTEGER;
  return [...groups].sort(
    (a, b) =>
      n(b.classes.stalled) - n(a.classes.stalled) ||
      n(b.classes.in_flight) - n(a.classes.in_flight)
  );
}

/** Every named unit with no recorded change, once, longest first. */
export function longestWithoutChange(
  groups: readonly RepoGroup[]
): NamedUnit[] {
  const bySlug = new Map<string, NamedUnit>();
  for (const g of groups) {
    for (const u of g.named.stalled?.units ?? []) {
      if (!bySlug.has(u.slug)) bySlug.set(u.slug, u);
    }
  }
  return [...bySlug.values()].sort(
    (a, b) => (b.ageSecs ?? -1) - (a.ageSecs ?? -1)
  );
}

const hasWork = (u: AttributedUnits | null): boolean =>
  u !== null && (u.total !== 0 || u.inFlight !== 0 || u.shipped !== 0);

/** Initiative items with work first (most in flight first), then the rest. */
export function orderInitiative(
  items: readonly InitiativeItem[]
): InitiativeItem[] {
  const score = (i: InitiativeItem) =>
    hasWork(i.units) ? 1 + (i.units?.inFlight ?? 0) : 0;
  return [...items].sort((a, b) => score(b) - score(a));
}

// ---------------------------------------------------------------------------
// The strip
// ---------------------------------------------------------------------------

/** The strip's own sentences stay open when they are this short. */
const SHORT_DETAIL_CHARS = 160;

/**
 * The headline's count split the way the operator has to treat it: approvals,
 * questions a person wrote, and automatic reports. Coord's own headline when
 * the whole queue was not read or the figures do not add up, so no figure is
 * ever a guess. `split` is coord's own (`needsKindSplit`).
 */
export function operatorHeadline(
  strip: HomeStrip,
  split: { approvals: number; questions: number } | null,
  questions: WaitingQuestions | null,
  stale: boolean
): string {
  if (stale || split === null || questions === null) return strip.headline;
  const repeated = repeatedCount(questions);
  if (
    repeated === 0 ||
    questions.total === null ||
    questions.read < questions.total ||
    questions.single.length + repeated !== split.questions
  ) {
    return strip.headline;
  }
  const n = (count: number, noun: string) =>
    `${count} ${noun}${count === 1 ? "" : "s"}`;
  return `${split.approvals + split.questions} waiting on you — ${n(questions.single.length, "agent question")}, ${n(split.approvals, "approval")}, ${n(repeated, "automatic report")}`;
}

/**
 * The strip's one short line for the operator: who handles what is degraded
 * and what could not be read. Null when the strip's own sentences are to be
 * shown as they are: short ones, or no list of decisions. Otherwise they go
 * behind "Details".
 */
export function stripShortLine(
  view: ProjectStateView | null,
  strip: HomeStrip
): string | null {
  if (view === null || (strip.detail ?? "").length <= SHORT_DETAIL_CHARS)
    return null;
  // Without coord's own list of decisions the headline is a lower bound or no
  // figure at all: what limits it stays in sight.
  if (view.needsMe.state !== "read") return null;
  const parts: string[] = [];
  const open = view.degradations.open?.filter((d) => !d.declared) ?? [];
  if (open.length > 0) {
    parts.push(`Degraded: ${handlingText(open)}.`);
  }
  const unread: string[] = [];
  const sources = view.doesNotKnow;
  if (sources === null) unread.push("coord did not list its sources");
  else {
    const n = sources.filter((s) => s.state !== "read").length;
    if (n > 0) unread.push(`${n} of ${sources.length} sources`);
  }
  if (view.needsMe.state !== "read") unread.push("the decisions list");
  if (view.degradations.state !== "read") unread.push("the degradations list");
  if (view.onTrack.state !== "read") unread.push("work by state");
  if (view.correctness.state !== "read") unread.push("correctness");
  if (unread.length > 0) parts.push(`Not fully read: ${unread.join(", ")}.`);
  return parts.length > 0 ? parts.join(" ") : null;
}

/**
 * The strip's badges for the operator: a degradation list that is real but
 * incomplete is "at least N" instead of a dash, and what moves stands beside
 * what stands still. A count the headline or the short line already says is
 * not said again (`folded`: the short line is showing).
 */
export function operatorBadges(
  view: ProjectStateView | null,
  strip: HomeStrip,
  folded: boolean
): HomeStrip["badges"] {
  if (view === null) return strip.badges;
  const open = view.degradations.open?.filter((d) => !d.declared) ?? null;
  const inFlight = view.onTrack.totals?.in_flight ?? null;
  // The headline gives the count only when coord served a usable one.
  const needsCount = needsDisplayCount(view.needsMe);
  const needsSaid = needsCount !== null && needsCount > 0;
  return strip.badges.flatMap((b) => {
    if (folded && (b.key === "needs" ? needsSaid : b.key === "unknown")) {
      return [];
    }
    if (b.key === "degraded" && view.degradations.state === "stale") {
      return open !== null && open.length > 0
        ? [
            {
              ...b,
              label: `degraded at least ${open.length}`,
              tone: "default" as const,
            },
          ]
        : [b];
    }
    if (b.key === "no-change" && inFlight !== null) {
      return [
        {
          key: "in-flight",
          label: `in flight ${inFlight}`,
          tone: "default" as const,
          testId: "coord-home.strip.in-flight",
        },
        // Short enough for a phone's width.
        {
          ...b,
          label: b.label.replace("no recorded change", "no change"),
        },
      ];
    }
    return [b];
  });
}

/**
 * What the list of the longest unchanged units cannot rank: units coord
 * counted and did not name, lists it did not serve, ages it did not say.
 * Null when it names them all with an age. `total` is coord's count over all
 * repositories, where each unit counts once, so what it leaves is the
 * figure when it is served.
 */
export function longestGapSentence(
  groups: readonly RepoGroup[],
  total: number | null
): string | null {
  // The larger of what coord says it left out and what its own count leaves
  // over. A unit that names two repositories is in both, hence "up to".
  const perRepository = groups.reduce((n, { named, classes }) => {
    const l = named.stalled;
    if (l === null) return n;
    const over = (classes.stalled ?? 0) - l.units.length;
    return n + Math.max(0, l.omitted ?? 0, over);
  }, 0);
  const named = longestWithoutChange(groups);
  const left = total === null ? null : total - named.length;
  // A total smaller than what is named contradicts the lists: not used.
  const omitted = left === null || left < 0 ? perRepository : left;
  const unread = groups.filter((g) => {
    const l = g.named.stalled;
    return l === null
      ? g.classes.stalled !== 0
      : l.omitted === null || g.classes.stalled === null;
  }).length;
  const ageless = named.filter((u) => u.ageSecs === null).length;
  const parts = [
    omitted > 0 ? `up to ${omitted} more that coord did not name` : null,
    unread > 0
      ? `an unknown number in ${unread} ${unread === 1 ? "repository" : "repositories"} with no full list`
      : null,
    ageless > 0 ? `${ageless} whose age is not known` : null,
  ].filter((p) => p !== null);
  return parts.length === 0 ? null : `Not ranked here: ${parts.join(", ")}.`;
}
