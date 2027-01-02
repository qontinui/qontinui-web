/**
 * The work-unit list on `/admin/coord/work-units` — its tabs, and how one of
 * coord's units is put into words. Pure (R8).
 *
 * The Plans page lists what has a plan document. This page is for the rest of
 * coord's record: what coord itself holds as blocked and the reason it wrote
 * down, the pull requests that could not merge and were handed to an agent,
 * and what is under way with no plan.
 */

import {
  planAuthoredAt,
  type CoordPlanRow,
} from "@/components/admin/coord/planStatus";
import type {
  PlanHistoryEntry,
  WorkUnitOverview,
} from "@/lib/api/operations/coordPlans";
import { planTitle, readWork, type LivePlanRow } from "../plans/planList";
import {
  APPROVAL,
  blockWords,
  copiedFromPlan,
  questionNamed,
} from "./blockReason";
import { overviewTotalFor } from "./planWalk";
import { SHEPHERD_SLUG_PREFIX } from "./plansHealth";

/** coord's status for a stuck pull request it has handed to an agent. */
export const HANDED_OVER = "tier3_dispatched";

export type UnitGroup = "blocked" | "prs" | "noplan";
export type UnitTab = "overview" | UnitGroup | "all";

export const UNIT_TABS: readonly {
  id: UnitTab;
  label: string;
  title: string;
}[] = [
  {
    id: "overview",
    label: "Overview",
    title: "What is blocked, handed over, or under way without a plan.",
  },
  {
    id: "blocked",
    label: "Blocked",
    title: "Work that coord records as blocked, with the reason it holds.",
  },
  {
    id: "prs",
    label: "Pull requests handed over",
    title:
      "Pull requests that could not merge. Coord asked an agent to split or close each of them.",
  },
  {
    id: "noplan",
    label: "In progress, no plan",
    title: "Work in progress that has no plan document.",
  },
  {
    id: "all",
    label: "All",
    title: "Every work unit, finished ones too.",
  },
];

export function parseUnitTab(raw: string | null | undefined): UnitTab {
  return UNIT_TABS.find((t) => t.id === raw)?.id ?? "overview";
}

const SESSIONS = {
  include_live_sessions: "true",
  resolve_session_names: "true",
};

/** What each group asks coord for. Text, so a read is keyed on its question. */
export const GROUP_QUERY: Record<UnitGroup, string> = {
  blocked: new URLSearchParams({ status: "blocked", ...SESSIONS }).toString(),
  prs: new URLSearchParams({
    status: HANDED_OVER,
    slug_prefix: SHEPHERD_SLUG_PREFIX,
    ...SESSIONS,
  }).toString(),
  noplan: new URLSearchParams({
    status: "in_progress",
    exclude_slug_prefix: SHEPHERD_SLUG_PREFIX,
    ...SESSIONS,
  }).toString(),
};

/** One unit with its sessions. It is a prefix: other units may come along. */
export function sessionsQuery(slug: string): URLSearchParams {
  return new URLSearchParams({
    slug_prefix: slug,
    limit: "500",
    ...SESSIONS,
  });
}

function at(value: string | null | undefined): number {
  const ms = Date.parse(value ?? "");
  return Number.isNaN(ms) ? 0 : ms;
}

/** The rows of a group, last changed (or handed over) first. */
export function groupRows(
  group: UnitGroup,
  rows: readonly CoordPlanRow[]
): CoordPlanRow[] {
  const key = (r: CoordPlanRow) =>
    at(group === "prs" ? r.created_at : r.updated_at);
  return rows
    .filter((r) => group !== "noplan" || r.has_body === false)
    .sort((a, b) => key(b) - key(a) || a.slug.localeCompare(b.slug));
}

/** Units for which it is not known whether a plan document exists. */
export function planUnknownCount(rows: readonly CoordPlanRow[]): number {
  return rows.filter((r) => typeof r.has_body !== "boolean").length;
}

// ---------------------------------------------------------------------------
// One unit in words
// ---------------------------------------------------------------------------

export interface HandedOverPr {
  /** `owner/name` */
  repo: string;
  number: number;
  /** Why it could not merge when it was handed over, in words. */
  why: string;
  url: string;
  /** When coord last looked whether it landed or was closed. */
  checkedAt: string | null;
}

const WHY_STUCK: Record<string, string> = {
  conflicted: "Conflicts with main",
  "ci-not-green": "Its checks are not green",
  "ci-not-green-stale-base": "Its checks are not green on an old main",
  "main-red": "The checks on main itself were red",
  "has-cross-repo-dependency": "Waits for a pull request in another repository",
  "behind-main-or-unstable": "Behind main, or its checks are not settled",
  "escalate-path-matched": "Changes files that need a review first",
  "already-landed-at-head": "Its change seems to be on main already",
  "already-landed-by-content": "Its change seems to be on main already",
  "removes-referenced-export": "Removes code that is still used",
};

/** The pull request a `shepherd-*` unit is about, or null for other units. */
export function handedOverPr(row: CoordPlanRow): HandedOverPr | null {
  if (!row.slug.startsWith(SHEPHERD_SLUG_PREFIX)) return null;
  const { repo, pr_number: n, reason_code: code } = row.metadata ?? {};
  const checked = row.metadata?.reconcile_checked_at;
  if (
    typeof repo !== "string" ||
    !/^[\w.-]+\/[\w.-]+$/.test(repo) ||
    typeof n !== "number"
  ) {
    return null;
  }
  return {
    repo,
    number: n,
    why:
      typeof code === "string" && code !== ""
        ? (WHY_STUCK[code] ?? code)
        : "No reason recorded",
    url: `https://github.com/${repo}/pull/${n}`,
    checkedAt: typeof checked === "string" ? checked : null,
  };
}

export function shortRepo(repo: string): string {
  return repo.split("/").pop() ?? repo;
}

export function unitTitle(row: CoordPlanRow): string {
  const pr = handedOverPr(row);
  return pr
    ? `${shortRepo(pr.repo)} #${pr.number}`
    : planTitle(row.title, row.slug);
}

/** The day the work was written down, or else the day coord first saw it. */
export function unitDay(row: CoordPlanRow): string {
  const authored = planAuthoredAt(row);
  if (authored) return `Written ${authored.slice(0, 10)}.`;
  const day = (row.created_at ?? "").slice(0, 10);
  return day
    ? `Recorded by coord on ${day}; no other date is known.`
    : "Coord holds no date for it.";
}

/** Does the title, the name or the pull request hold every word typed? */
export function matchesSearch(row: CoordPlanRow, q: string): boolean {
  const text = `${unitTitle(row)} ${row.title ?? ""} ${row.slug}`.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

/** A search coord can answer at once: the start of a unit's own name. */
export function looksLikeName(q: string): boolean {
  return q.length >= 6 && /^[\w.-]+$/.test(q) && q.includes("-");
}

// ---------------------------------------------------------------------------
// Why it is blocked
// ---------------------------------------------------------------------------

export interface BlockReading {
  /** One sentence; coord's own text where its shape is not known. */
  why: string;
  /** coord's text, when `why` puts it in other words. */
  raw: string | null;
  /** What is set up to end it, when the text says so. */
  ends: string | null;
  /** The operator question it waits for: the first part of its id. */
  question: string | null;
  /** False when coord holds the status and no reason. */
  recorded: boolean;
  since: string | null;
}

/** What the unit's own row says about its block. */
export function blockedOn(row: CoordPlanRow): string | null {
  const text = row.metadata?.blocked_on;
  return typeof text === "string" && text.trim() !== "" ? text.trim() : null;
}

/** The step into `blocked` that the unit is in now, read for its reason. */
export function readBlock(
  row: CoordPlanRow,
  history: readonly PlanHistoryEntry[]
): BlockReading {
  const step = history
    .filter((h) => h.to_status === "blocked")
    .sort((a, b) => at(b.transitioned_at) - at(a.transitioned_at))[0];
  const since = step?.transitioned_at ?? null;
  const written = blockedOn(row) ?? step?.reason?.trim();
  const copied = !!written && copiedFromPlan(written);
  if (written && !copied) return { ...inWords(written), recorded: true, since };
  return {
    // The plan scanner copied the word from the document, so a reason can only
    // be there.
    why:
      copied || step?.by_actor?.includes("markdown")
        ? "Its plan says blocked. Coord holds no reason; look in the plan."
        : "Coord holds no reason.",
    raw: null,
    ends: null,
    question: null,
    recorded: false,
    since,
  };
}

/**
 * Blocks that wait for an approval, or name the operator and no question that
 * can be looked up: how many, in words, since the line on top does not count them as waiting.
 */
export function notedForYou(
  blocks: readonly Pick<BlockReading, "why" | "raw" | "question">[]
): string[] {
  // An approval is owed beside a question too.
  const approvals = blocks.filter((b) => b.why === APPROVAL).length;
  const named = blocks.filter(
    (b) =>
      b.question === null &&
      b.raw === null &&
      /operator|\bapprov|\byour (?:answer|decision)\b/i.test(b.why)
  ).length;
  return [
    approvals > 0 ? `${approvals} noted as waiting for your approval` : null,
    named > 0
      ? `${named} more ${named === 1 ? "note names" : "notes name"} the operator`
      : null,
  ].filter((part) => part !== null);
}

/** coord's text as one sentence, or as it is when its shape is not known. */
export function inWords(
  written: string
): Pick<BlockReading, "why" | "raw" | "ends" | "question"> {
  const words = blockWords(written);
  return words
    ? {
        why: words.says,
        raw: written,
        ends: words.ends,
        question: words.question,
      }
    : {
        why: `Coord's note: ${written}`,
        raw: null,
        ends: null,
        // Looked up like any other: only one that is still open is counted.
        question: questionNamed(written),
      };
}

// ---------------------------------------------------------------------------
// Counts and the line on top
// ---------------------------------------------------------------------------

export type Tally =
  | { state: "pending" }
  | { state: "failed" }
  | { state: "loaded"; overview: WorkUnitOverview };

/** coord's own count for a status (`any` for all), or null when not known. */
export function tallyOf(tally: Tally, status: string): number | null {
  if (tally.state !== "loaded") return null;
  const total = overviewTotalFor(tally.overview, status, false);
  return total.kind === "total" ? total.total : null;
}

export interface UnitCount {
  n: number | null;
  /** There may be more than `n`. */
  floor: boolean;
}

export function describeUnitsHeadline({
  blocked,
  prs,
  noplan,
  pending,
  stale,
  yours,
}: {
  /** Blocked units whose question to the operator is still open. */
  yours: UnitCount;
  blocked: UnitCount;
  prs: UnitCount;
  noplan: UnitCount;
  /** No answer about the blocked work has arrived yet. */
  pending: boolean;
  stale: boolean;
}): {
  level: "green" | "amber" | "red" | "neutral";
  headline: string;
  detail?: string;
} {
  const say = (c: UnitCount) => `${c.floor ? "at least " : ""}${c.n}`;
  const parts = [
    prs.n !== null
      ? `${say(prs)} pull request${prs.n === 1 && !prs.floor ? "" : "s"} handed over`
      : null,
    noplan.n !== null ? `${say(noplan)} in progress without a plan` : null,
    stale ? "the last refresh failed" : null,
  ].filter((p): p is string => p !== null);
  const detail = parts.length > 0 ? parts.join(" · ") : undefined;
  // None found in a part of the list answers nothing.
  if (blocked.n === null || (blocked.n === 0 && blocked.floor)) {
    return {
      // Loading is no fault.
      level: pending ? "neutral" : "amber",
      headline: pending
        ? "Checking what is blocked…"
        : "Unknown what is blocked",
      detail,
    };
  }
  if (blocked.n === 0) {
    return {
      level: stale ? "amber" : "green",
      headline: "No work unit is blocked",
      detail,
    };
  }
  const all =
    blocked.n === 1 && !blocked.floor
      ? "1 work unit is blocked"
      : `${blocked.floor ? "At least " : ""}${blocked.n} work units are blocked`;
  return {
    level: (yours.n ?? 0) > 0 ? "red" : "amber",
    headline:
      (yours.n ?? 0) > 0
        ? `${yours.floor ? "At least " : ""}${yours.n} work unit${yours.n === 1 ? " waits" : "s wait"} for your answer · ${all}`
        : all,
    detail,
  };
}

/** Who works on this unit, as coord served it with the row. */
export function unitWork(row: CoordPlanRow) {
  return readWork(row as LivePlanRow);
}
