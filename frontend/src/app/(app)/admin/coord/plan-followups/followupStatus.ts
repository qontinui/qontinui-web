/**
 * `GET /api/v1/plan-library/followups`: work a plan left undone, by state.
 *
 * Each row is `open` (nobody owns it and nothing closed it), `fixing` (a pull
 * request that fixes it is open) or resolved: `fixed` (coord saw it land),
 * `already_fixed` (an earlier commit did it) or `dismissed` (closed with a
 * reason). One that a plan took over is in none of these views.
 *
 * `note` is the only copy of the finding: the list shows its first sentence,
 * the opened row always shows all of it.
 */

import type { BoundedReadMeta } from "@/components/admin/coord/cursorPager";

// ---------------------------------------------------------------------------
// The wire shape. Mirrors `backend/app/schemas/plan_library_followups.py`
// (`OpenFollowupResponse` / `OpenFollowup` / `FollowupFacts`).
// ---------------------------------------------------------------------------

/** What a follow-up IS right now (`FollowupState`). */
export type FollowupState =
  | "open"
  | "fixing"
  | "fixed"
  | "already_fixed"
  | "dismissed"
  | "claimed";

/** One file a follow-up is about. `repo` + `path` are the match key; the
 *  line hints drift and are never part of a match. */
export interface FollowupAnchor {
  repo: string;
  path: string;
  line_start?: number | null;
  line_end?: number | null;
  symbol?: string | null;
}

/** One transition, as `resolution_history` records it. */
export interface FollowupHistoryEntry {
  from: string;
  to: string;
  at: string;
  by?: string | null;
  pr?: string | null;
  commit?: string | null;
  note?: string | null;
}

export interface OpenFollowup {
  edge_id: string;
  /** The artifact that surfaced this — normally the plan that moved on. */
  from_id: string;
  from_kind: string;
  from_slug: string;
  from_title: string;
  /** The finding. Non-blank by construction, and the whole payload. */
  note: string;
  created_by?: string | null;
  created_at: string;
  age_days?: number;
  /** Absent only from a backend that predates closure states — then the row
   *  is `open` by the only definition that backend had. */
  state?: FollowupState;
  anchors?: FollowupAnchor[];
  /** `null` is UNCLASSIFIED — nobody has sized it, not "small". */
  size_class?: "trivial" | "small" | "plan_sized" | null;
  size_class_source?: "declared" | "sweep" | null;
  unanchored_reason?: string | null;
  resolution?: "fixing" | "fixed" | "already_fixed" | "dismissed" | null;
  /** `owner/name#n`. */
  resolution_pr?: string | null;
  resolution_commit?: string | null;
  resolution_note?: string | null;
  resolved_by?: string | null;
  /** When the current state was entered — a `fixing` row's age reads here. */
  resolved_at?: string | null;
  resolution_history?: FollowupHistoryEntry[];
}

/**
 * A keyset walk: the shared bounded-read keys describe `items`, `total`
 * counts from THIS page's start, and `next_cursor` is passed back as
 * `cursor`. There is no `offset`.
 */
export interface OpenFollowupResponse extends Partial<
  Omit<BoundedReadMeta, "total">
> {
  items?: OpenFollowup[];
  total?: number | null;
  /** Declared by the route: `"oldest_first"`. */
  ordering?: string;
  /** The filters the page was read under, echoed by the route. */
  filters?: { state?: string | null } | null;
}

// ---------------------------------------------------------------------------
// The views the page offers. Each is one `?state=` value of the route.
// ---------------------------------------------------------------------------

export type FollowupView = "open" | "fixing" | "resolved";

export const FOLLOWUP_VIEWS: readonly FollowupView[] = [
  "open",
  "fixing",
  "resolved",
];

export const FOLLOWUP_VIEW_LABELS: Record<FollowupView, string> = {
  open: "Not picked up",
  fixing: "Being fixed",
  resolved: "Closed",
};

export function parseView(value: string | null): FollowupView {
  return FOLLOWUP_VIEWS.find((v) => v === value) ?? "open";
}

/** The route's `?size_class=` values. */
export type FollowupSize = "plan_sized" | "small" | "trivial" | "unclassified";

export const FOLLOWUP_SIZES: readonly FollowupSize[] = [
  "plan_sized",
  "small",
  "trivial",
  "unclassified",
];

export const FOLLOWUP_SIZE_LABELS: Record<FollowupSize, string> = {
  plan_sized: "Needs its own plan",
  small: "Small job",
  trivial: "Tiny fix",
  unclassified: "Size not known",
};

export function parseSize(value: string | null): FollowupSize | null {
  return FOLLOWUP_SIZES.find((s) => s === value) ?? null;
}

/** `repo:path`, with `:line` (or `:start-end`) when the anchor names lines. */
export function formatAnchor(anchor: FollowupAnchor): string {
  const base = `${anchor.repo}:${anchor.path}`;
  const start = anchor.line_start;
  if (typeof start !== "number") return base;
  const end = anchor.line_end;
  return typeof end === "number" && end > start
    ? `${base}:${start}-${end}`
    : `${base}:${start}`;
}

/**
 * Days since a row entered its current state (`resolved_at`), or `null` when
 * the row carries no such time — UNKNOWN, never "0 days".
 */
export function daysInState(
  followup: OpenFollowup,
  now: Date = new Date()
): number | null {
  if (!followup.resolved_at) return null;
  const entered = Date.parse(followup.resolved_at);
  if (Number.isNaN(entered)) return null;
  return Math.max(0, (now.getTime() - entered) / 86_400_000);
}

export const EXPECTED_ORDERING = "oldest_first";

/** Only the order the route declares makes the first row the oldest. An
 *  absent declaration is not a changed one. */
export function isOldestFirst(res: OpenFollowupResponse): boolean {
  return res.ordering === undefined || res.ordering === EXPECTED_ORDERING;
}

/** A fix this old has a pull request that is not landing. */
const STUCK_FIX_DAYS = 7;
/** Past this, waiting is no longer normal turnover. */
const LONG_WAIT_DAYS = 30;
/** Rows of one page of the list. */
export const PAGE_SIZE = 25;
/** How many of the big ones the first screen names before "See all". */
export const BIG_SHOWN = 3;
/** Read whole, in one page: the route allows 200, and there are about 25. */
export const FIXING_LIMIT = 100;

export function isStuck(f: OpenFollowup, now: Date = new Date()): boolean {
  return f.state === "fixing" && (daysInState(f, now) ?? 0) >= STUCK_FIX_DAYS;
}

/** Longest in its pull request first; an unknown time goes last. */
export function byTimeInFix(a: OpenFollowup, b: OpenFollowup): number {
  return (daysInState(b) ?? -1) - (daysInState(a) ?? -1);
}

/** Follow-ups one plan left behind, in the order of the list. */
export interface FollowupGroup {
  /** Stays when a row leaves, so that a form open in another row stays too. */
  key: string;
  /** The plan, or other record, they come from. */
  from: Pick<
    OpenFollowup,
    "from_id" | "from_kind" | "from_slug" | "from_title"
  >;
  items: OpenFollowup[];
}

/** What one plan left stands together, where its first one stood. `keepOrder`
 *  joins only neighbours, so a plan may come twice and no row moves. */
export function groupByOrigin(
  items: readonly OpenFollowup[],
  keepOrder = false
): FollowupGroup[] {
  const groups: FollowupGroup[] = [];
  for (const f of items) {
    const group = (keepOrder ? groups.slice(-1) : groups).find(
      (g) => g.from.from_id === f.from_id
    );
    if (group) group.items.push(f);
    else {
      const nth = groups.filter((g) => g.from.from_id === f.from_id).length;
      groups.push({ key: `${f.from_id}:${nth}`, from: f, items: [f] });
    }
  }
  return groups;
}

/** The unfiltered first page of each view; `null` where none was ever read. */
export type FollowupOverview = Record<
  FollowupView,
  OpenFollowupResponse | null
>;

export interface FollowupHealth {
  level: "green" | "neutral" | "amber";
  headline: string;
  detail?: string;
}

/** The route's own count, or `null`: never the number of rows on a page. */
export function totalOf(res: OpenFollowupResponse | null): number | null {
  return typeof res?.total === "number" ? res.total : null;
}

export const formatCount = (n: number) => n.toLocaleString("en-US");

/**
 * The strip: how much is left, how long it has waited, and whether the fixes
 * that were started are landing. Never red: a follow-up is deferred work, not
 * an incident. A figure that was not read is said to be unknown, never zero.
 */
export function deriveFollowupHealth(
  { open, fixing }: FollowupOverview,
  {
    loaded,
    failed,
    now = new Date(),
  }: { loaded: boolean; failed: boolean; now?: Date }
): FollowupHealth {
  if (!loaded) return { level: "neutral", headline: "Reading the follow-ups…" };
  const waiting = totalOf(open);
  const details: string[] = [];
  let late = false;

  const oldest =
    open !== null && isOldestFirst(open) ? open.items?.[0]?.age_days : null;
  if (typeof oldest === "number") {
    late = oldest >= LONG_WAIT_DAYS;
    const days = Math.floor(oldest);
    details.push(
      `The oldest has waited ${formatCount(days)} ${days === 1 ? "day" : "days"}.`
    );
  }

  const inFix = totalOf(fixing);
  if (inFix === null) {
    details.push("How many are being fixed is unknown.");
  } else if (inFix === 0) {
    details.push("None is being fixed.");
  } else {
    const rows = fixing?.items ?? [];
    const stuck = rows.filter((f) => isStuck(f, now)).length;
    if (stuck > 0) late = true;
    // A page that is not the whole view counts only what it holds.
    const floor = rows.length < inFix ? "at least " : "";
    details.push(
      stuck > 0
        ? `${formatCount(inFix)} being fixed, ${floor}${stuck} of them for over a week.`
        : `${formatCount(inFix)} being fixed.`
    );
  }
  if (waiting !== null && waiting > 0) {
    // No schedule works through the list (plan
    // 2026-10-10-small-followups-are-recorded-but-nothing-burns-them-down,
    // Phase 9 is not built); a session folds in small ones on files it changes.
    details.push(
      "No schedule picks them up; a session that changes the same file may fix a small one."
    );
  }
  if (failed && (open !== null || fixing !== null)) {
    details.push("The last refresh failed: this may be out of date.");
  }

  return {
    level:
      failed || late || waiting === null
        ? "amber"
        : waiting > 0
          ? "neutral"
          : "green",
    headline:
      waiting === null
        ? "How many follow-ups are waiting could not be read"
        : waiting === 0
          ? "No follow-up is waiting to be picked up"
          : `${formatCount(waiting)} ${waiting === 1 ? "follow-up" : "follow-ups"} nobody has picked up`,
    detail: details.join(" "),
  };
}
