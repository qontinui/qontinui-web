/**
 * nextStepStatus — the pure reading of coord's per-PR `next_step` (D1) and of
 * its `GET /pr-merge/plan-of-attack` work list (D2), for the pipeline page.
 *
 * Plan `2026-12-21-coord-derives-each-prs-next-step-and-a-plan-of-attack`
 * Phase 3. coord derives the step server-side in ONE place
 * (`pr_merge::next_step::derive`); this module only READS it. It never
 * re-derives a step: when a row carries no `next_step` (an older coord), the
 * caller shows the page's existing `prPipeline` status unchanged, and that is
 * the whole fallback. Absence is UNKNOWN, never "no action needed"
 * (`verification-and-evidence` `unknown-must-not-render-as-a-default`).
 *
 * ## Colour (style guide R3)
 *
 * The badge colour keys on the ACTOR, because R3 is "colour encodes who must
 * act" and the actor is exactly that field:
 *
 * - `author`, `agent_session`, `operator` — someone must do work → red.
 *   The three share the red family (R3 has one red); WHICH of them is named in
 *   words by the actor chip beside the badge, so the operator's own asks are
 *   told apart from an agent's without minting a fourth hue (§4.1).
 * - `coord` — coord will do it (close, freshen, retarget, re-evaluate):
 *   waiting on something that clears itself → amber.
 * - `coord_train` — landing: in motion, the pipeline's landing blue.
 * - `ci` — work running → CI yellow.
 * - `nobody` — parked, inert.
 * - anything this build does not know → the ignorance floor's amber
 *   (`attentionOf`'s default), never calm.
 *
 * No JSX here (R8): labels are derived in this module and unit-tested.
 */

import {
  attentionOf,
  type Attention,
  type AttentionMap,
} from "@/components/console/attention";
import { redactSecrets } from "./mergeTypes";
import { repoShortName } from "./prNames";
// TYPE-ONLY: this module has no runtime dependency on the React primitives,
// so `prPipeline` (pure, no JSX) can read a row's next step through it. The
// actor → badge-class table lives beside the badge, in `NextStepView.tsx`.
import type { RowStatus } from "@/components/console/statusRow";
import type {
  NextStep,
  NextStepActor,
  NextStepBlocker,
  NextStepOwnerSession,
  PlanOfAttack,
  PlanOfAttackFleetBlocker,
  PlanOfAttackPrRef,
  PlanOfAttackWorkItem,
} from "./mergeTypes";

/** The actor kinds this surface paints, plus the floor for an unknown one. */
export type NextStepActorKind = NextStepActor | "unknown";

/** The audited actor → attention table (R3, §4.2). Total over the kinds. */
export const NEXT_STEP_ATTENTION_BY_ACTOR: AttentionMap<NextStepActorKind> = {
  author: "author",
  agent_session: "author",
  operator: "author",
  coord: "waiting",
  coord_train: "none",
  ci: "none",
  nobody: "none",
  // We cannot say whose move this is: the ignorance floor, never calm.
  unknown: "waiting",
};

/** Actors whose badge carries the colourblind-safe `✕` — exactly the red ones. */
export const NEXT_STEP_AUTHOR_GLYPH_ACTORS: ReadonlySet<NextStepActorKind> =
  new Set<NextStepActorKind>(["author", "agent_session", "operator"]);

const KNOWN_ACTORS = new Set<string>(
  Object.keys(NEXT_STEP_ATTENTION_BY_ACTOR).filter((k) => k !== "unknown")
);

/** The actor as a palette kind; an actor this build does not know floors. */
export function actorKindOf(actor: string): NextStepActorKind {
  return KNOWN_ACTORS.has(actor) ? (actor as NextStepActorKind) : "unknown";
}

/** Plain-language action labels (R8 — no coord enum reaches the row). */
const ACTION_LABEL: Readonly<Record<string, string>> = {
  close_superseded: "Close — successor landed",
  park_superseded: "Parked — superseded",
  park_draft: "Draft",
  retarget: "Retarget base",
  hold: "Held",
  escalate_review: "Escalate review",
  land_in_train: "Landing in train",
  wait_ci: "Waiting on CI",
  freshen: "Coord updating branch",
  wait_dependency: "Waiting on dependency",
  resolve_conflict: "Resolve conflict",
  rebase_stale_base: "Rebase onto base",
  fix_red: "Fix failing checks",
  rerun_infra: "Re-run infra failure",
  refresh_verdict: "Coord re-evaluating",
  diagnose: "Diagnose",
};

/**
 * The action's label. An action this build has no label for is shown as a
 * readable form of coord's token, prefixed so it reads as unfamiliar rather
 * than as a deliberate status.
 */
export function actionLabel(action: string): string {
  return ACTION_LABEL[action] ?? `Next step: ${action.replace(/_/g, " ")}`;
}

const ACTOR_LABEL: Readonly<Record<string, string>> = {
  coord_train: "merge train",
  coord: "coord",
  agent_session: "agent session",
  operator: "operator",
  author: "author",
  ci: "CI",
  nobody: "nobody",
};

/** Who acts, in words — the chip that tells the three reds apart. */
export function actorLabel(actor: string): string {
  return ACTOR_LABEL[actor] ?? `unknown actor (${actor})`;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * The row's `next_step`, or `null` when it is absent OR malformed. `null` is
 * the caller's cue to fall back to its own derivation; it is never read as
 * "no action". `action` and `actor` are the two fields the badge cannot be
 * drawn without, so an object missing either is treated as absent rather than
 * half-rendered.
 */
export function parseNextStep(raw: unknown): NextStep | null {
  if (!isObject(raw)) return null;
  if (typeof raw.action !== "string" || raw.action === "") return null;
  if (typeof raw.actor !== "string" || raw.actor === "") return null;
  const step = raw as unknown as NextStep;
  if (typeof step.summary !== "string") return step;
  // Free text from coord, and every reader shows it.
  const summary = redactSecrets(step.summary);
  return summary === step.summary ? step : { ...step, summary };
}

/** The badge's status for a step: actor-keyed colour, action-keyed label. */
export function nextStepRowStatus(
  step: NextStep
): RowStatus<NextStepActorKind> {
  const kind = actorKindOf(step.actor);
  return {
    kind,
    label: actionLabel(step.action),
    reason: step.summary ?? undefined,
    attention: attentionOf(NEXT_STEP_ATTENTION_BY_ACTOR, kind),
  };
}

/** The attention a row with this step carries (drives the R4 accent). */
export function nextStepAttention(step: NextStep): Attention {
  return attentionOf(NEXT_STEP_ATTENTION_BY_ACTOR, actorKindOf(step.actor));
}

/**
 * Who holds the PR, read the D1 way: an object with `unknown: true`, or an
 * ABSENT key, is UNKNOWN; `null` means coord read it and nobody holds it.
 */
export type OwnerReading =
  | { state: "held"; owner: NextStepOwnerSession }
  | { state: "none" }
  | { state: "unknown" };

export function ownerReading(step: NextStep): OwnerReading {
  if (!("owner_session" in step) || step.owner_session === undefined) {
    return { state: "unknown" };
  }
  const o = step.owner_session;
  if (o === null) return { state: "none" };
  if (isObject(o) && o.unknown === true) return { state: "unknown" };
  if (isObject(o) && typeof o.session_id === "string") {
    return { state: "held", owner: o as unknown as NextStepOwnerSession };
  }
  return { state: "unknown" };
}

/** A short session id for a chip: the first 8 characters. */
export function shortSessionId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}

function formatAge(secs: number): string {
  if (secs < 90) return `${Math.round(secs)}s`;
  if (secs < 90 * 60) return `${Math.round(secs / 60)}m`;
  if (secs < 36 * 3600) return `${Math.round(secs / 3600)}h`;
  return `${Math.round(secs / 86400)}d`;
}

/**
 * The evidence label, or `null` when the step was derived from a fresh
 * verdict (nothing to say). `last_known_same_head` is a diagnosis input coord
 * labels as such; `unknown`, and any value this build does not know, says so.
 */
export function evidenceLabel(step: NextStep): string | null {
  const ev = step.evidence;
  if (ev === "fresh") return null;
  const age =
    typeof step.evidence_age_secs === "number" && step.evidence_age_secs >= 0
      ? `, ${formatAge(step.evidence_age_secs)} old`
      : "";
  if (ev === "last_known_same_head")
    return `last known verdict (same head${age})`;
  if (ev === "unknown" || ev === null || ev === undefined) {
    return "evidence unknown";
  }
  return `evidence: ${ev}`;
}

/** `#4 of 15` (+ ETA basis) for a step landing in the train, else `null`. */
export function queueLabel(
  step: NextStep,
  now: number = Date.now()
): string | null {
  if (step.action !== "land_in_train") return null;
  const eta = step.eta;
  if (!isObject(eta)) return "queue position unknown";
  const pos =
    typeof eta.queue_position === "number" ? eta.queue_position : null;
  const depth = typeof eta.queue_depth === "number" ? eta.queue_depth : null;
  if (pos === null) return "queue position unknown";
  const place =
    depth !== null ? `#${pos} of ${depth} in queue` : `#${pos} in queue`;
  const when = etaLabel(step, now);
  return when ? `${place} · ${when}` : place;
}

/**
 * "lands in ~40m" from `eta.expected_land_at`, relative to `now`; `null` when
 * coord served no parseable time. A time already past reads "due now".
 */
export function etaLabel(
  step: NextStep,
  now: number = Date.now()
): string | null {
  const at = step.eta?.expected_land_at;
  if (typeof at !== "string") return null;
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return null;
  const secs = (ms - now) / 1000;
  return secs <= 0 ? "due now" : `lands in ~${formatAge(secs)}`;
}

/** coord's ETA basis in words; an unknown basis is shown as-is. */
export function etaBasisLabel(basis: unknown): string | null {
  if (typeof basis !== "string" || basis === "") return null;
  if (basis === "p90_candidate_ci")
    return "from the 90th-percentile candidate CI time";
  return `basis: ${basis.replace(/_/g, " ")}`;
}

/** The attempts count when coord read one, else `null` (not shown). */
export function attemptsCount(step: NextStep): number | null {
  const a = step.attempts;
  return isObject(a) && typeof a.count === "number" ? a.count : null;
}

/** The session-kind chip text: kind, plus the skill that runs it. */
export function sessionKindLabel(step: NextStep): string | null {
  const kind = step.session_kind;
  if (typeof kind !== "string" || kind === "") return null;
  return typeof step.skill === "string" && step.skill !== ""
    ? `${kind} · ${step.skill}`
    : kind;
}

// ----------------------------------------------------------------------------
// PR references
// ----------------------------------------------------------------------------

export interface ParsedPrRef {
  repo: string;
  prNumber: number;
  /** `repo-short#n`, the scan-friendly display form. */
  label: string;
  href: string;
}

/** `owner/repo#123` (or `{repo, pr_number}`) → a link, or `null`. */
export function parsePrRef(
  ref: PlanOfAttackPrRef | unknown
): ParsedPrRef | null {
  let repo: string | null = null;
  let n: number | null = null;
  if (typeof ref === "string") {
    const m = /^([^\s#]+\/[^\s#]+)#(\d+)$/.exec(ref.trim());
    if (!m) return null;
    repo = m[1] ?? null;
    n = Number(m[2]);
  } else if (isObject(ref) && typeof ref.repo === "string") {
    repo = ref.repo;
    const candidate = ref.pr_number ?? ref.pr ?? ref.number;
    n = typeof candidate === "number" ? candidate : null;
  }
  if (!repo || n === null || !Number.isFinite(n)) return null;
  const short = repoShortName(repo);
  return {
    repo,
    prNumber: n,
    label: `${short}#${n}`,
    href: `https://github.com/${repo}/pull/${n}`,
  };
}

// ----------------------------------------------------------------------------
// The plan of attack (D2)
// ----------------------------------------------------------------------------

/** Plain-language fleet-blocker labels. */
const BLOCKER_LABEL: Readonly<Record<string, string>> = {
  repair_dispatch_halted: "Repair dispatch is halted",
  verdicts_stale: "Merge verdicts are stale",
};

/** Plain-language fleet-blocker REASON labels; unknown ones stay in a title. */
const BLOCKER_REASON_LABEL: Readonly<Record<string, string>> = {
  pass_key_halted: "the repair pass is halted",
  device_halted_this_pass: "the device was halted this pass",
};

export function fleetBlockerReasonLabel(reason: unknown): string | null {
  if (typeof reason !== "string" || reason === "") return null;
  return BLOCKER_REASON_LABEL[reason] ?? null;
}

export function fleetBlockerLabel(kind: unknown): string {
  if (typeof kind !== "string" || kind === "") return "Unnamed fleet blocker";
  return BLOCKER_LABEL[kind] ?? `Fleet blocker: ${kind.replace(/_/g, " ")}`;
}

/** The served blockers that are objects; `null` when coord served no list. */
export function fleetBlockers(
  plan: PlanOfAttack
): PlanOfAttackFleetBlocker[] | null {
  if (!Array.isArray(plan.fleet_blockers)) return null;
  return plan.fleet_blockers.filter(isObject) as PlanOfAttackFleetBlocker[];
}

/** A step's `blocked_by` entries that are objects (malformed ones dropped). */
export function stepBlockers(step: NextStep): NextStepBlocker[] {
  return Array.isArray(step.blocked_by)
    ? (step.blocked_by.filter(isObject) as NextStepBlocker[])
    : [];
}

/** A blocker kind in words (a `pr` blocker renders as its link instead). */
export function blockerKindLabel(kind: unknown): string {
  return typeof kind === "string" && kind !== ""
    ? kind.replace(/_/g, " ")
    : "unknown blocker";
}

/** Plain-language labels for the no-action tallies. */
const NO_ACTION_LABEL: Readonly<Record<string, string>> = {
  land_in_train: "landing in train",
  wait_ci: "waiting on CI",
  park_superseded: "superseded",
  park_draft: "draft",
  hold: "held",
};

export function noActionLabel(action: string): string {
  return NO_ACTION_LABEL[action] ?? actionLabel(action).toLowerCase();
}

/** A work item's one-line label. */
export function workItemLabel(item: PlanOfAttackWorkItem): string {
  if (item.kind === "check_cluster") {
    const rawChecks = item.signature?.checks;
    const checks = Array.isArray(rawChecks)
      ? rawChecks.filter((c): c is string => typeof c === "string" && c !== "")
      : [];
    const what =
      checks.length > 0 ? checks.join(", ") : "a shared failing check";
    // coord's tenant-wide count wins over the listed PRs, which a server may
    // truncate; the list length is only the fallback.
    const n =
      typeof item.signature?.cluster_size === "number"
        ? item.signature.cluster_size
        : Array.isArray(item.prs)
          ? item.prs.length
          : null;
    const repo =
      typeof item.repo === "string" && item.repo
        ? ` in ${repoShortName(item.repo)}`
        : "";
    const count = n !== null ? ` · ${n} PR${n === 1 ? "" : "s"}` : "";
    return `${what}${repo}${count}`;
  }
  if (item.kind === "pr") {
    const ref = parsePrRef(item.pr);
    const step = parseNextStep(item.next_step);
    const action = step ? ` · ${actionLabel(step.action)}` : "";
    return `${ref ? ref.label : (item.pr ?? "PR")}${action}`;
  }
  if (item.why) return item.why;
  return typeof item.kind === "string" && item.kind !== ""
    ? `Work item: ${item.kind.replace(/_/g, " ")}`
    : "Work item";
}

/** A stable key for a work item. */
export function workItemKey(item: PlanOfAttackWorkItem, index: number): string {
  if (item.kind === "check_cluster" && item.signature?.key) {
    return `cluster:${item.repo ?? ""}:${item.signature.key}`;
  }
  if (item.kind === "pr" && item.pr) return `pr:${item.pr}`;
  return `item:${index}`;
}

/** Ranked ascending; items with no numeric rank keep their served order last. */
export function rankedWorkItems(
  items: PlanOfAttackWorkItem[] | null | undefined
): PlanOfAttackWorkItem[] {
  if (!Array.isArray(items)) return [];
  return items
    .filter(isObject)
    .map((item, i) => ({ item: item as unknown as PlanOfAttackWorkItem, i }))
    .sort((a, b) => {
      const ra = typeof a.item.rank === "number" ? a.item.rank : Infinity;
      const rb = typeof b.item.rank === "number" ? b.item.rank : Infinity;
      return ra === rb ? a.i - b.i : ra - rb;
    })
    .map(({ item }) => item);
}

/** The no-action tallies as `[action, count]`, largest first. */
export function noActionTallies(plan: PlanOfAttack): Array<[string, number]> {
  const t = plan.no_action;
  if (!isObject(t)) return [];
  return Object.entries(t)
    .filter((e): e is [string, number] => typeof e[1] === "number")
    .sort((a, b) => b[1] - a[1]);
}
