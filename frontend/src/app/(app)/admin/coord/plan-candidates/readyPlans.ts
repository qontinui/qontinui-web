/**
 * Which plan to start next, and why: coord's checked, unstarted plans, put in
 * order by facts each row already carries. Pure (R8).
 *
 * The order is a stated rule, not a score: a plan that serves a goal of the
 * current initiative first, then the one most ready plans wait for, then the
 * newest. A plan with something to look at first (`caution`) stands below the
 * clean ones of its group. The reason is written on each row.
 */

import {
  difficultyCell,
  matchesDifficulty,
} from "@/components/admin/coord/planDifficulty";
import type {
  DifficultyFilter,
  DifficultyIndex,
} from "@/components/admin/coord/planDifficulty";
import { planInstructions } from "@/components/admin/coord/spawnModel";
import {
  isTerminalPlanStatus,
  planAuthoredAt,
} from "@/components/admin/coord/planStatus";
import {
  isPlanUnit,
  itemOfUnit,
  readWork,
  type LivePlanRow,
  type PlanListItem,
} from "../plans/planList";

/** coord's two words for "checked and not started". */
export const READY_STATUSES = ["vetted", "ready"] as const;

/** coord's list row, with the fields only this page reads. */
export interface ReadyPlanRow extends LivePlanRow {
  first_in_progress_at?: string | null;
  /** coord's re-check of the facts the vet rested on; null = not re-checked. */
  vet_state?: string | null;
}

export interface ReadyPlan {
  item: PlanListItem;
  /** The initiative's goal the plan names, in words; null when it names none. */
  goal: string | null;
  area: string | null;
  /** Short repository names. */
  repos: string[];
  steps: number;
  /** The plans this one names as its prerequisites. */
  dependsOn: string[];
  /** How many plans in this list name this one as their prerequisite. */
  waitedOnBy: number;
  startedBefore: boolean;
  codeMoved: boolean;
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string" && v !== "")
    : [];
}

function word(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** "trust-instruments" reads as "Trust instruments". */
export function inWords(key: string): string {
  const text = key.replace(/[-_]+/g, " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The other plans this one names as coming first, each once. */
function prerequisitesOf(row: ReadyPlanRow): string[] {
  const named = new Set(strings(row.metadata?.depends_on));
  named.delete(row.slug);
  return [...named];
}

function authoredMs(row: ReadyPlanRow): number {
  const ms = Date.parse(planAuthoredAt(row) ?? row.created_at ?? "");
  return Number.isNaN(ms) ? 0 : ms;
}

export interface ReadyPlans {
  /** Serves a goal, or other ready plans wait for it. In the stated order. */
  first: ReadyPlan[];
  /** The other ready plans, newest first. */
  rest: ReadyPlan[];
  /** Names a plan that must come first. */
  waiting: ReadyPlan[];
  /** A session already reports working on it. */
  taken: ReadyPlan[];
}

export function deriveReadyPlans(rows: readonly ReadyPlanRow[]): ReadyPlans {
  const units = [...new Map(rows.map((r) => [r.slug, r])).values()].filter(
    isPlanUnit
  );
  const waitedOn = new Map<string, number>();
  for (const row of units) {
    for (const slug of prerequisitesOf(row)) {
      waitedOn.set(slug, (waitedOn.get(slug) ?? 0) + 1);
    }
  }

  const out: ReadyPlans = { first: [], rest: [], waiting: [], taken: [] };
  const newest = [...units].sort((a, b) => authoredMs(b) - authoredMs(a));
  for (const row of newest) {
    const work = readWork(row);
    const meta = row.metadata ?? {};
    const goal = word(meta.initiative_item);
    const plan: ReadyPlan = {
      // The plan is not started, so "no session" is the normal case. An unread
      // session list stays unknown.
      item: itemOfUnit(
        row,
        work.kind === "no_session" ? { kind: "not_in_progress" } : work
      ),
      goal: goal === null ? null : inWords(goal),
      area: word(meta.area),
      repos: [
        ...new Set(strings(meta.repos).map((r) => r.split("/").pop() ?? r)),
      ],
      steps: Array.isArray(meta.phases) ? meta.phases.length : 0,
      dependsOn: prerequisitesOf(row),
      waitedOnBy: waitedOn.get(row.slug) ?? 0,
      startedBefore: word(row.first_in_progress_at) !== null,
      codeMoved: row.vet_state === "moved" || row.vet_state === "gone",
    };
    if (work.kind === "working") out.taken.push(plan);
    else if (plan.dependsOn.length > 0) out.waiting.push(plan);
    else if (plan.goal !== null || plan.waitedOnBy > 0) out.first.push(plan);
    else out.rest.push(plan);
  }
  // `sort` is stable: equal plans stay newest first.
  const careful = (plan: ReadyPlan) => Number(caution(plan) !== null);
  out.rest.sort((a, b) => careful(a) - careful(b));
  out.first.sort(
    (a, b) =>
      careful(a) - careful(b) ||
      Number(b.goal !== null) - Number(a.goal !== null) ||
      b.waitedOnBy - a.waitedOnBy
  );
  return out;
}

/** Why the plan stands where it does; null when only its date put it there. */
export function whyFirst(plan: ReadyPlan): string | null {
  const parts: string[] = [];
  if (plan.goal !== null) parts.push(`Goal: ${plan.goal}`);
  if (plan.waitedOnBy > 0) {
    parts.push(
      plan.waitedOnBy === 1
        ? "1 plan waits for it"
        : `${plan.waitedOnBy} plans wait for it`
    );
  }
  return parts.length === 0 ? null : parts.join(" · ");
}

/** What to look at before starting it; null when nothing is known against it. */
export function caution(plan: ReadyPlan): string | null {
  if (plan.codeMoved) return "Code changed since it was checked";
  if (plan.item.work.kind === "unknown") return "Sessions not read";
  if (plan.startedBefore) return "Started before, no session now";
  return null;
}

/** Starting instructions: the plan, and what its row says to look at first. */
export function readyInstructions(plan: ReadyPlan): string {
  const { slug, title, status } = plan.item;
  const first = [
    plan.codeMoved
      ? "The code this plan was checked against has changed. Check the plan again before you build."
      : null,
    plan.startedBefore
      ? "A session started this plan before. Find out first what is already built."
      : null,
    plan.item.work.kind === "unknown"
      ? "Whether another session works on this plan now is not known. Check that first."
      : null,
    plan.dependsOn.length > 0
      ? `The plan says these come first. Check that they are done: ${plan.dependsOn.join(", ")}.`
      : null,
  ].filter((line) => line !== null);
  return [
    planInstructions({ slug, title, status }),
    ...(first.length > 0 ? ["", ...first] : []),
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

export interface ReadyFilter {
  q: string;
  repo: string | null;
  difficulty: DifficultyFilter;
}

export const NO_FILTER: ReadyFilter = { q: "", repo: null, difficulty: "any" };

export function filterPlans(
  plans: readonly ReadyPlan[],
  filter: ReadyFilter,
  index: DifficultyIndex
): ReadyPlan[] {
  const words = filter.q.toLowerCase().split(/\s+/).filter(Boolean);
  return plans.filter((plan) => {
    if (filter.repo !== null && !plan.repos.includes(filter.repo)) return false;
    if (
      !matchesDifficulty(
        difficultyCell(index, plan.item.slug),
        filter.difficulty
      )
    ) {
      return false;
    }
    const text = [plan.item.title, plan.item.slug, plan.area, plan.goal]
      .join(" ")
      .toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** The repositories the plans name, the most named first. */
export function repoOptions(
  plans: readonly ReadyPlan[]
): { repo: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const repo of plans.flatMap((p) => p.repos)) {
    counts.set(repo, (counts.get(repo) ?? 0) + 1);
  }
  return [...counts]
    .map(([repo, count]) => ({ repo, count }))
    .sort((a, b) => b.count - a.count || a.repo.localeCompare(b.repo));
}

// ---------------------------------------------------------------------------
// What must come first
// ---------------------------------------------------------------------------

/** A prerequisite's status in coord; null = coord could not be asked. */
export type PrerequisiteStatus = { status: string } | null;
export type PrerequisiteIndex = ReadonlyMap<string, PrerequisiteStatus>;

export type PrerequisiteReading =
  | { kind: "pending" }
  /** Every one is closed: nothing holds the plan any more. */
  | { kind: "free" }
  | { kind: "waiting"; open: number }
  | { kind: "unknown" };

export function readPrerequisites(
  plan: ReadyPlan,
  index: PrerequisiteIndex
): PrerequisiteReading {
  const got = plan.dependsOn.map((slug) => index.get(slug));
  const open = got.filter(
    (s) => s !== undefined && s !== null && !isTerminalPlanStatus(s.status)
  ).length;
  // One open prerequisite settles it, whatever the others say.
  if (open > 0) return { kind: "waiting", open };
  if (got.includes(undefined)) return { kind: "pending" };
  if (got.includes(null)) return { kind: "unknown" };
  return { kind: "free" };
}

export function describePrerequisites(reading: PrerequisiteReading): string {
  switch (reading.kind) {
    case "pending":
      return "Checking what comes first…";
    case "free":
      return "Nothing in the way any more";
    case "waiting":
      return reading.open === 1
        ? "Waits for 1 plan"
        : `Waits for ${reading.open} plans`;
    case "unknown":
      return "What comes first was not read";
  }
}
