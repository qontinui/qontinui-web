/**
 * `/operations/plans/progress` and `/operations/plans/{slug}/progress` — how
 * far plans got, and whether anything starts them again.
 *
 * Part of the typed `/operations` client. Both are passthrough proxies
 * (`backend/app/api/v1/endpoints/plan_progress.py`) of coord's
 * `GET /coord/work-units/progress` and `GET /coord/work-units/{slug}/progress`
 * (plan `2027-01-02-coord-lists-every-stopped-plan-with-its-progress`, section
 * "The two answers, field by field"). The proxy adds one word of its own to
 * the lists: the status that the plan library holds for a plan's text.
 *
 * A coord that does not serve them yet answers 404. `null` in an answer means
 * "not known" wherever it can stand; it is never a zero or a "none".
 */

import type { HttpOptions } from "@/services/http-client";
import { httpClient } from "@/services/service-factory";
import { OPERATIONS_BASE, readJson } from "./base";

/** The last thing that happened to a plan. Both are null when nothing is
 *  recorded. */
export interface LastChange {
  at: string | null;
  kind: string | null;
}

/** Something that only the operator can settle. */
export interface Ask {
  kind: "approval" | "question";
  text: string;
  gate_id: string | null;
  question_id: string | null;
  phase_name: string | null;
  since: string | null;
}

// ---------------------------------------------------------------------------
// One plan
// ---------------------------------------------------------------------------

/** One part of the answer: read, or not read with coord's reason. */
export type ServedPart<T> =
  | ({ state: "read" } & T)
  | { state: "could_not_read"; reason?: string };

/** A gate after which a session starts. */
export interface ServedStart {
  gate_id: string;
  /** When the gate ended; null while it is open. */
  ended_at: string | null;
  /** The open gates that must end as well. None: an open gate is enough by
   *  itself, and an ended one is due now. */
  needs_gate_ids: string[];
}

export interface ServedPlanWait {
  /** Null for a plan that this one names as coming first, without a gate. */
  gate_id: string | null;
  /** Null when the plan is gone or belongs to another tenant. */
  slug: string | null;
  title: string | null;
  /** Null when coord knows no plan of that name. */
  status: string | null;
  class: string | null;
  wanted: string;
}

export interface PullRequestRef {
  repo: string;
  number: number;
}

export type PullRequestState = "open" | "landed" | "closed";

export interface ServedPullRequest extends PullRequestRef {
  title: string | null;
  /** Null when coord does not know it. */
  state: PullRequestState | null;
  landed_at: string | null;
  /** The phases it says it delivers; null when that is not known. */
  phases: string[] | null;
  /** It says that it delivers the whole plan. */
  whole_plan: boolean | null;
  /** False for one that only a gate waits for. */
  cited: boolean;
  replaced_by: PullRequestRef | null;
}

/** Coord forgets a session some days after it ended. Of one that a gate
 *  started, its start, its computer and its end stay known. */
export interface ServedSession {
  session_id: string | null;
  name: string | null;
  computer: string | null;
  /** How it belongs to the plan: the first of these that applies. */
  via: "gate" | "worktree" | "pull_request" | "declared";
  gate_id: string | null;
  phase_name: string | null;
  started_at: string | null;
  last_report_at: string | null;
  ended_at: string | null;
  /** Null when coord does not know it any more. */
  end: "finished" | "gave_up" | "closed" | "never_reported" | "open" | null;
  closing_line: string | null;
}

export interface WorkingNow {
  session_id: string | null;
  name: string | null;
  reported_at: string;
}

export interface PlanProgressAnswer {
  generated_at: string;
  slug: string;
  class: ServedPart<{ class: string; rule: string }>;
  last_change: ServedPart<LastChange>;
  decisions: ServedPart<{ items: Ask[] }>;
  starts: ServedPart<{ items: ServedStart[] }>;
  waits_for_plans: ServedPart<{ items: ServedPlanWait[] }>;
  pull_requests: ServedPart<{ items: ServedPullRequest[] }>;
  sessions: ServedPart<{
    total: number;
    /** Sessions that coord cannot place in this project. Not in `total`. */
    unresolved: number;
    items: ServedSession[];
  }>;
  working_now: ServedPart<{ items: WorkingNow[] }>;
}

/** `GET /plans/{slug}/progress` — one plan. */
export async function fetchPlanProgress(
  slug: string,
  options: HttpOptions = {}
): Promise<PlanProgressAnswer> {
  const url = `${OPERATIONS_BASE}/plans/${encodeURIComponent(slug)}/progress`;
  const res = await httpClient.fetch(url, {
    ...options,
    method: "GET",
    idempotent: true,
  });
  return readJson<PlanProgressAnswer>(res, `GET ${url}`);
}

// ---------------------------------------------------------------------------
// Many plans
// ---------------------------------------------------------------------------

/** Where coord files a stopped plan, by what it is missing. */
export type StoppedGroup =
  | "not_read_yet"
  | "could_not_read"
  | "no_phases"
  | "only_needs_closing"
  | "nothing_confirmed"
  | "one_phase_left"
  | "several_phases_left";

export interface PhaseLeft {
  number: number | null;
  /** A lettered phase has this and no number. */
  label: string | null;
  /** As the plan wrote it, with its "Phase 3 — ". */
  name: string | null;
}

export interface PlanRow {
  /** The status that the library holds for the plan's own text. Null when it
   *  has no text of that name, and for every plan when it could not be read,
   *  which `document_status_read` says. It never means "not finished". */
  document_status?: string | null;
  slug: string;
  title: string | null;
  /** Empty when none was ever set. */
  status: string;
  class: string;
  /** Without the owner: "qontinui-coord". */
  repos: string[];
  started_at: string | null;
  last_change: LastChange;
  /** Filled for a stopped plan. */
  group: StoppedGroup | null;
  /** Whether coord has read how far it is. Only then are `phases` and
   *  `pull_requests_landed` filled. */
  progress: "read" | "not_read_yet" | "could_not_read";
  phases: {
    read_at: string | null;
    declared: number;
    confirmed: number;
    left_count: number;
    /** The first three. */
    left: PhaseLeft[];
    partial: boolean;
  } | null;
  pull_requests_landed: number | null;
  waits_count: number;
  starts_next: boolean;
  working_now: boolean | null;
  pull_request_open: boolean | null;
  asks: Ask[] | null;
}

/** Which plans: coord's three views of plans that need a look. */
export type PlansView = "stopped" | "ends_without_restart" | "needs_operator";

export interface PlansProgressAnswer {
  generated_at: string;
  view: PlansView | null;
  /** How many plans each view holds; null for one that was not counted. */
  counts: Record<PlansView, number | null>;
  /** How many stopped plans each group holds. */
  groups: Partial<Record<StoppedGroup, number>> | null;
  /** In coord's words, what puts a plan into the view. */
  rule: string | null;
  /** For how many of these plans coord knows how far they are. While it is
   *  still reading others, the same request gets more a little later. */
  progress_known: { plans: number; known: number; reading: boolean };
  /** Plans that are missing from the view only because nobody knows whether one
   *  of their pull requests is open; null where that cannot happen. */
  left_out: number | null;
  total: number | null;
  shown: number;
  truncated: boolean;
  /** Names that were asked for and that coord does not know. */
  not_found: string[] | null;
  plans: PlanRow[];
  document_status_read?: boolean;
}

/** Either a view, or plans by name; coord refuses both together. */
export type PlansProgressQuery =
  | { view: PlansView; limit?: number }
  | { slugs: readonly string[] };

/** The most names coord takes in one read: the web server on the way accepts at
 *  most 16 KB for the address and all headers together. */
export const MOST_SLUGS = 100;

/** `GET /plans/progress` — the plans of one view, or plans by name. */
export async function fetchPlansProgress(
  query: PlansProgressQuery,
  options: HttpOptions = {}
): Promise<PlansProgressAnswer> {
  const params = new URLSearchParams();
  if ("slugs" in query) params.set("slugs", query.slugs.join(","));
  else {
    params.set("view", query.view);
    if (query.limit !== undefined) params.set("limit", String(query.limit));
  }
  const url = `${OPERATIONS_BASE}/plans/progress?${params.toString()}`;
  const res = await httpClient.fetch(url, {
    ...options,
    method: "GET",
    idempotent: true,
  });
  const answer = await readJson<Partial<PlansProgressAnswer>>(
    res,
    `GET ${url}`
  );
  // The proxy hands on whatever coord sent. Without these there is no list.
  if (!Array.isArray(answer?.plans) || !answer.counts || !answer.progress_known)
    throw new Error(`GET ${url}: the answer holds no list of plans`);
  return answer as PlansProgressAnswer;
}
