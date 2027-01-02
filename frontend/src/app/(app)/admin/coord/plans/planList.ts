/**
 * The plan list on `/admin/coord/plans` — what a row is, which question each
 * tab asks, and how coord's live sessions are read onto a row. Pure (R8).
 *
 * Two stores answer two halves of the operator's question, and each tab takes
 * its rows from the store that owns its half:
 *
 * - **The plan library** (`GET /plan-library?kind=plan`) lists every plan that
 *   has a document, newest first, and filters by the document's status and by
 *   search over the WHOLE library before paging. It answers "what is new",
 *   "what is blocked / vetted / a draft / shipped" and "where is plan X".
 * - **coord** (`GET /operations/plans?status=in_progress`) lists the units in
 *   progress with their live sessions. It answers "what is being worked on,
 *   by whom" and "what is in progress with no session reported". The library cannot.
 *
 * Absence is never a zero here: a plan coord did not list is "not in
 * progress" only when coord's list was read whole, and a unit whose session
 * list is missing is unknown, not idle.
 */

import type { SpawnBodySubject } from "@/components/admin/coord/planBodySignal";
import type { ReconciliationLiveSession } from "@/components/admin/coord/planReconciliationStatus";
import {
  planAuthoredAt,
  type CoordPlanRow,
} from "@/components/admin/coord/planStatus";
import { capitalised } from "@/components/admin/coord/plan-progress/words";
import type { WorkArtifactSummary } from "../plan-library/types";

export type DocumentTab = "all" | "blocked" | "vetted" | "draft" | "shipped";
export type SessionTab = "working" | "idle";
export type PlanTab = DocumentTab | SessionTab;

export const PLAN_TABS: readonly {
  id: PlanTab;
  label: string;
  title: string;
}[] = [
  {
    id: "all",
    label: "All",
    title: "Every plan, the most recently added first.",
  },
  {
    id: "working",
    label: "Session working",
    title: "Plans in progress that a session reports it is working on now.",
  },
  {
    id: "idle",
    label: "In progress, no session reported",
    title:
      "Plans in progress that no session has reported working on. A session that did not name its plan is not seen.",
  },
  {
    id: "blocked",
    label: "Blocked",
    title: "Plans whose document says blocked.",
  },
  {
    id: "vetted",
    label: "Vetted",
    title: "Plans whose document says vetted: checked and ready to build.",
  },
  {
    id: "draft",
    label: "Draft",
    title: "Plans whose document says draft.",
  },
  {
    id: "shipped",
    label: "Shipped",
    title:
      "Plans whose document says shipped. Whether the result was checked independently is not shown here.",
  },
];

const TAB_IDS: ReadonlySet<string> = new Set(PLAN_TABS.map((t) => t.id));

/** The tabs, and before them a few plans of each group. */
export type PlanPageTab = "overview" | PlanTab;

/** An address without a tab is the overview; with a search it is every plan. */
export function parsePageTab(
  raw: string | null | undefined,
  q: string
): PlanPageTab {
  if (raw && TAB_IDS.has(raw)) return raw as PlanTab;
  return q === "" ? "overview" : "all";
}

export function isSessionTab(tab: PlanTab): tab is SessionTab {
  return tab === "working" || tab === "idle";
}

/** The tabs the library answers, in the order their counts are read. */
export const DOCUMENT_TABS: readonly DocumentTab[] = [
  "all",
  "blocked",
  "vetted",
  "draft",
  "shipped",
];

/** The library query for one tab. */
export function libraryQuery({
  tab,
  q = "",
  cursor = null,
  limit,
}: {
  tab: DocumentTab;
  q?: string;
  cursor?: string | null;
  limit: number;
}): URLSearchParams {
  const qs = new URLSearchParams({ kind: "plan" });
  if (tab !== "all") qs.set("status", tab);
  if (q !== "") qs.set("q", q);
  if (cursor !== null) qs.set("cursor", cursor);
  qs.set("limit", String(limit));
  return qs;
}

// ---------------------------------------------------------------------------
// Who is working on it
// ---------------------------------------------------------------------------

export interface WorkingSession {
  /** Never a guess: an ambiguous or unresolved session says so. */
  name: string;
  /** Set only when coord named the session exactly. */
  id: string | null;
  lastSeen: string | null;
}

export type WorkReading =
  | { kind: "working"; sessions: WorkingSession[] }
  | { kind: "no_session" }
  | { kind: "not_in_progress" }
  /** The session list has not arrived yet. */
  | { kind: "pending" }
  | { kind: "unknown" };

/** What coord's pages of in-progress units add up to. */
export interface LiveRead {
  rows: LivePlanRow[];
  /** Did the walk reach the end of the list? */
  complete: boolean;
}

/** coord's list row, with the live sessions this read asks for. */
export interface LivePlanRow extends CoordPlanRow {
  live_sessions?: ReconciliationLiveSession[] | null;
}

export interface LiveWork {
  /** Did coord's list end inside one read? If not, absence says nothing. */
  complete: boolean;
  /** Plans in progress, newest authored first. */
  plans: { row: LivePlanRow; work: WorkReading }[];
  bySlug: ReadonlyMap<string, WorkReading>;
}

/** Who works, as coord's list of plans tells it. */
export function workingSession(
  session: ReconciliationLiveSession
): WorkingSession {
  const lastSeen = session.updated_at ?? null;
  const custody = session.custody;
  switch (custody?.state) {
    case "sole":
    case "declared":
      return {
        name: custody.session_name || "unnamed session",
        id: custody.session_id ?? null,
        lastSeen,
      };
    case "ambiguous":
      return {
        name:
          typeof custody.live_session_count === "number"
            ? `one of ${custody.live_session_count} sessions on a computer`
            : "one of several sessions on a computer",
        id: null,
        lastSeen,
      };
    default:
      return { name: "a session, name unknown", id: null, lastSeen };
  }
}

export function readWork(row: LivePlanRow): WorkReading {
  const live = row.live_sessions;
  if (!Array.isArray(live)) return { kind: "unknown" };
  if (live.length === 0) return { kind: "no_session" };
  const sessions = live
    .map(workingSession)
    .sort((a, b) => (b.lastSeen ?? "").localeCompare(a.lastSeen ?? ""));
  return { kind: "working", sessions };
}

/**
 * coord's list holds more than plans (merge escalations, claims). A plan is a
 * unit with a document in the library, or one whose name starts with a date.
 */
export function isPlanUnit(row: CoordPlanRow): boolean {
  return row.has_body === true || /^\d{4}-\d{2}-\d{2}-/.test(row.slug);
}

function authoredMs(row: CoordPlanRow): number {
  const ms = Date.parse(planAuthoredAt(row) ?? row.created_at ?? "");
  return Number.isNaN(ms) ? 0 : ms;
}

export function deriveLiveWork({ rows: all, complete }: LiveRead): LiveWork {
  const plans = all
    .filter(isPlanUnit)
    .map((row) => ({ row, work: readWork(row) }))
    .sort((a, b) => authoredMs(b.row) - authoredMs(a.row));
  return {
    complete,
    plans,
    // Every unit, not only the plans: an undated unit that turns out to have a
    // document must not read as "not in progress" on its library row.
    bySlug: new Map(all.map((row) => [row.slug, readWork(row)])),
  };
}

export type LiveState =
  | { state: "pending" }
  | { state: "failed" }
  | { state: "loaded"; work: LiveWork; readAt: number; refreshFailed: boolean };

/** Who works on this plan, for a library row. */
export function workFor(live: LiveState, slug: string): WorkReading {
  if (live.state === "pending") return { kind: "pending" };
  if (live.state === "failed") return { kind: "unknown" };
  return (
    live.work.bySlug.get(slug) ??
    (live.work.complete ? { kind: "not_in_progress" } : { kind: "unknown" })
  );
}

export interface WorkCounts {
  working: number;
  noSession: number;
  /** In progress, but its sessions were not served. */
  unknown: number;
  /** More plans may belong to either count than were counted. */
  floor: boolean;
  /** No plan's sessions were served: there is nothing to count. */
  unread: boolean;
}

export function countWork(work: LiveWork): WorkCounts {
  const counts = { working: 0, noSession: 0, unknown: 0 };
  for (const { work: w } of work.plans) {
    if (w.kind === "working") counts.working += 1;
    else if (w.kind === "no_session") counts.noSession += 1;
    else counts.unknown += 1;
  }
  return {
    ...counts,
    floor: !work.complete || counts.unknown > 0,
    unread: counts.unknown > 0 && counts.unknown === work.plans.length,
  };
}

/** The sessions a row names, in one short string; null when none is known. */
export function sessionLabel(work: WorkReading): string | null {
  if (work.kind !== "working") return null;
  const [first, ...rest] = work.sessions;
  return rest.length === 0
    ? (first?.name ?? null)
    : `${first?.name} +${rest.length}`;
}

// ---------------------------------------------------------------------------
// The row
// ---------------------------------------------------------------------------

export interface PlanListItem {
  key: string;
  slug: string;
  title: string;
  status: string | null;
  /** The document's own status where coord says the plan is in progress. */
  documentStatus: string | null;
  /** The library document, or null: look it up by slug when the row opens. */
  artifactId: string | null;
  /** What coord's row says about its document; null for a library row. */
  body: SpawnBodySubject | null;
  authoredAt: string | null;
  work: WorkReading;
}

/** "Plan: X" reads as "X" in a list where every row is a plan. */
export function planTitle(
  title: string | null | undefined,
  slug: string
): string {
  const bare = (title ?? "").replace(/^\s*plan\s*[:—–]\s*/i, "").trim();
  return bare === "" ? slug : capitalised(bare);
}

/** The plan's text, without an opening heading that repeats the row's title. */
export function planText(body: string, title: string): string {
  const heading = /^\s*# ([^\n]*)(?:\n|$)/.exec(body);
  return heading && planTitle(heading[1], "") === title
    ? body.slice(heading[0].length)
    : body;
}

/** Statuses that say the same thing as coord's `in_progress`. */
function saysInProgress(status: string | null): boolean {
  return (
    (status ?? "")
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_") === "in_progress"
  );
}

/**
 * A library row. The document's status is what the tabs filter and count, so
 * it stays the row's badge; where coord lists the same plan as in progress and
 * the document says otherwise, the row carries both.
 */
export function itemOfArtifact(
  artifact: WorkArtifactSummary,
  live: LiveState
): PlanListItem {
  const slug = artifact.work_unit_slug ?? artifact.slug;
  const work = workFor(live, slug);
  // Documents spell it "IN PROGRESS", "in-progress", …: one spelling here.
  const status = saysInProgress(artifact.status)
    ? "in_progress"
    : artifact.status || null;
  const inProgress = work.kind === "working" || work.kind === "no_session";
  const differs = inProgress && !saysInProgress(status);
  return {
    key: artifact.id,
    slug,
    title: planTitle(artifact.title, slug),
    status: differs ? "in_progress" : status,
    documentStatus: differs ? (status ?? "no status") : null,
    artifactId: artifact.id,
    body: null,
    authoredAt: artifact.authored_at,
    work,
  };
}

export function itemOfUnit(row: LivePlanRow, work: WorkReading): PlanListItem {
  return {
    key: row.slug,
    slug: row.slug,
    title: planTitle(row.title, row.slug),
    status: row.status ?? null,
    documentStatus: null,
    artifactId: null,
    body: {
      status: row.status,
      has_body: row.has_body,
      body_provenance: row.body_provenance,
      body_unknown_reason: row.body_unknown_reason,
    },
    authoredAt: row.authored_at ?? null,
    work,
  };
}

/** The rows of a session tab. Search matches the title and the name only. */
export function sessionTabItems(
  live: LiveState,
  tab: SessionTab,
  q = ""
): PlanListItem[] {
  if (live.state !== "loaded") return [];
  const needle = q.toLowerCase();
  const want = tab === "working" ? "working" : "no_session";
  return live.work.plans
    .filter(({ work }) => work.kind === want)
    .map(({ row, work }) => itemOfUnit(row, work))
    .filter(
      (item) =>
        needle === "" ||
        item.title.toLowerCase().includes(needle) ||
        item.slug.toLowerCase().includes(needle)
    );
}

// ---------------------------------------------------------------------------
// The line on top
// ---------------------------------------------------------------------------

/** A library whose newest write is older than this may be missing plans. */
export const LIBRARY_STALE_MS = 6 * 60 * 60 * 1000;

export function libraryIsStale(
  newestUpdatedAt: string | null | undefined,
  now: number
): boolean {
  const ms = Date.parse(newestUpdatedAt ?? "");
  return !Number.isNaN(ms) && now - ms > LIBRARY_STALE_MS;
}

/**
 * `library.blocked` is the number of plans whose document says blocked: null
 * when it could not be read, undefined while it is read.
 */
export function describeWorkHeadline(
  live: LiveState,
  library: { blocked: number | null | undefined; failed: boolean }
): {
  level: "green" | "amber" | "neutral";
  headline: string;
  detail?: string;
} {
  if (live.state === "pending") {
    return {
      level: "neutral",
      headline: "Checking which plans have a session…",
    };
  }
  const c = live.state === "loaded" ? countWork(live.work) : null;
  if (live.state === "failed" || c === null || c.unread) {
    return {
      level: "amber",
      headline: "Unknown which plans are being worked on",
      detail: "The session list could not be read. Press refresh.",
    };
  }
  const atLeast = c.floor ? "At least " : "";
  const working =
    c.working === 0 && !c.floor
      ? "No session has reported working on a plan"
      : `${atLeast}${c.working} plan${c.working === 1 ? " has" : "s have"} a session reported`;
  const still = `${atLeast}${c.noSession} in progress with no session reported`;
  // What stands still is what the colour is about, so it is said first.
  const [headline, second] =
    c.noSession > 0 ? [still, working] : [working, still];
  const parts = [second];
  const { blocked } = library;
  const unread = library.failed || blocked === null;
  // A plan in progress that nobody works on stands still, as a blocked one.
  const calm =
    c.noSession === 0 &&
    c.unknown === 0 &&
    !c.floor &&
    !live.refreshFailed &&
    !unread &&
    !blocked;
  if (blocked) parts.push(`${blocked} blocked`);
  if (unread) parts.push("part of the library could not be read");
  if (c.unknown > 0) parts.push(`${c.unknown} with sessions not read`);
  if (live.refreshFailed) parts.push("the last refresh failed");
  return {
    level: !calm ? "amber" : blocked === undefined ? "neutral" : "green",
    headline,
    detail: parts.join(" · "),
  };
}
