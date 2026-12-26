"use client";

/**
 * RedMainBanner — persistent, repo-scoped "main is RED" banner.
 *
 * Plan `2026-07-06-coord-red-main-auto-remediation-and-dashboard-alert.md`
 * Phase 1 (D2). A red main is a whole-repo condition: PRs evaluated while it
 * holds read `block_reason_code: main-red`, and candidates rebased onto the
 * red base generally fail CI until the fix lands. It is NOT a land freeze —
 * coord still enqueues a main-red PR, and a candidate whose own CI is green
 * can still land once its merge gate clears (plan
 * 2026-09-12-red-main-fix-pr-opened-after-the-red-never-gets-a-probe-candidate
 * D4). This banner is the loud surface for that state on every coord console
 * page.
 *
 * Driven SOLELY by the coord `red_main:<repo>` and `deploy_red:<repo>`
 * alert rows (single source of truth): coord's `stuck_pr_watcher`
 * detector 6 upserts one live `coord.alerts` row per (repo, red-episode)
 * and self-resolves it when the red clears, so the banner can never
 * disagree with coord. Fetched in ONE poll over
 * `/api/v1/operations/alerts?kind=red_main&kind=deploy_red`, a raw
 * pass-through of coord's `/coord/alerts` read API.
 *
 * Deliberately NOT dismissable and NOT a toast — it clears only when the
 * alert row resolves.
 *
 * ## It also carries `deploy_red:<repo>` rows, scoped to what they block
 *
 * Plan
 * `2026-09-13-a-push-only-deploy-workflow-reds-main-and-no-pr-can-clear-it`
 * Phase 2 (Option A) moved one class of red OFF coord's merge verdict: in a
 * repo with no readable required checks, a failing workflow that no pull
 * request can run (push-only, deploy-side) no longer reds main. Coord raises
 * a `deploy_red:<repo>` alert INSTEAD of `red_main:<repo>` for it — critical
 * and paged exactly like `red_main`. Such a repo would otherwise lose its
 * banner the moment it stopped being a red main, so the same poll asks for
 * both kinds and this banner renders each with its own wording: a red main
 * says what it holds; a red deploy says what coord's live
 * `detail.blocks_merging` says — still counted toward main-red (coord has
 * not yet re-proved the workflow push-only, e.g. right after a land or a
 * restart), which IS the red main's state and so is worded in the red main's
 * terms, never as a land freeze, naming WHICH workflows
 * (`detail.blocking_workflows`, which need not be the failing ones); THIS
 * deploy failure does not block merges; or (an older coord)
 * nothing about merges at all. It never defaults to "does not block". A repo
 * can carry both at once. Each is its own row, and the deploy row then
 * POINTS at the red main above it without restating what that red main does,
 * so the two rows can never contradict each other. How it points depends on
 * whether the two are one cause or two:
 *
 * - **two causes** — main red for `CI` and the deploy red for `Deploy
 *   backend` opens both alerts; a deploy row still counted toward main-red
 *   says the red main above counts too ("as does the red main above");
 * - **one cause** — when coord's push-only proof has been unavailable for a
 *   whole proof lifetime, `red_main` fires naming exactly the unproven deploy
 *   workflows, which are also the deploy row's `blocking_workflows`. When
 *   every workflow the red main names is one the deploy row still counts,
 *   the deploy row says it is what the red main above is red for, and never
 *   "as does", which would count one failure twice.
 *
 * Either way a red main whose every red baseline is contradicted reads
 * UNKNOWN, so the deploy row calls it "the main-red alert above", never "the
 * red main".
 *
 * ## It reports who is fixing it; it does not offer to fix it
 *
 * Plan `2026-09-18-notifications-are-agent-actions-and-alerts-are-agent-work`
 * Phase 8 deleted the "Spawn fix session" button this banner used to carry:
 * spawning a fix is operational work, and operational work is agents' work
 * (`decision_record/operational-work-is-autonomous`). What the operator needs
 * from a red main is to SEE it and to see whether an agent has it, so each
 * row shows the alert's claim — coord's `claimed` / `claim` fields — as one
 * of three states:
 *
 *   - **claimed** — `claimed: true`: an agent holds a LIVE lease, and the row
 *     names which one (in presentation mode, which KIND — see below);
 *   - **unclaimed** — `claimed: false`: coord read the lease columns and found
 *     no live lease (an expired lease reads as unclaimed, coord's own rule);
 *   - **unknown** — anything else, for two different reasons the chip's
 *     tooltip names: coord sent `claimed: null` (or `claims_scrape_up: false`
 *     on the body) because it could not READ the lease columns or decode a
 *     row's claim (`fleet_health.rs` `alert_row_claim`), or the coord build
 *     predates alert claims and sends no `claimed` at all. Neither is
 *     "unclaimed": a claim nobody could read says nothing about who is
 *     working on it
 *     (`verification-and-evidence` `unknown-must-not-render-as-a-default`).
 *
 * Coord's own remediation state (`detail.fix_session`) is still shown, read
 * only, when one is active — an auto-rerun or a spawned fix session is a fact
 * about the episode an operator should not have to go looking for.
 *
 * ## In presentation mode the row is rebuilt, field by field
 *
 * The banner is layout chrome, so it renders on every console page — every
 * lens surface — in presentation mode too (plan
 * `2026-10-23-console-presentation-spaces`). A red main is a true fact an
 * evaluator may see; WHOSE repository it is may not be, when it is not the
 * tenant's own, and neither may a machine's or an agent's internal id (D3.3,
 * "no foreign identity").
 *
 * So a presentation-mode row is not the parsed row with a few fields blanked —
 * a blocklist leaks every field it forgets — but a view rebuilt from an
 * allowlist by {@link redMainRowView}, deciding each rendered field on its own:
 *
 * - the repository, the failing workflows and the stale-baseline workflows
 *   render only when `redactionVerdict` clears ALL of them against the
 *   tenant's presentation scope; otherwise the row says
 *   {@link WITHHELD_REPOSITORY}, lists no workflow, and COUNTS its stale
 *   baselines instead of naming them. The verdict fails closed while the
 *   scope is unknown;
 * - a claimant is named by its kind, and a machine by its session alias
 *   ("Machine A") — never by a device, agent or session id, in the text or in
 *   the tooltip;
 * - coord's remediation is its state alone, in plain words, without the run
 *   reference or the fix session's agent id.
 *
 * And it is written for an evaluator, not the operator. The operator's
 * headline speaks the merge train's own vocabulary (`main-red`, candidates,
 * rebased CI, push baselines); the presentation headline is its own plain
 * sentence ({@link presentationHeadline}) — the main branch is failing its
 * checks, how many open pull requests are affected, and that the merge train
 * can still land one whose own checks pass — with each product term rendered
 * through `GlossaryTerm`, and a `Provenance` chip saying where it came from
 * and when coord last confirmed it. "Can still land", not "still lands":
 * passing checks are necessary, not sufficient (an escalate-path or operator
 * hold keeps a green pull request open), which is why the onboarding page and
 * coord's PR-body notice both say a PR lands when its merge gate clears.
 *
 * A deploy row is decided the same way: its own plain sentence
 * ({@link presentationDeployHeadline}), the blocking workflows named only on a
 * row the scope clears, and coord's machine reason (`blocking_reason`) never
 * shown to an evaluator.
 *
 * A field added to the parsed row later renders nothing in presentation mode
 * until someone decides here how it may.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { fetchOpenAlertsOfKinds } from "@/lib/api/operations/alerts";
import { COORD_DASHBOARD_POLL_OPTIONS } from "@/components/operations/coordPollError";
import { RED_MAIN_CANDIDATE_LANDS } from "@/components/operations/ciVerdictStatus";
import { UNKNOWN_AMBER } from "@/components/console/statusRow";
import { clockTime } from "@/components/operations/utils";
import {
  CaptionCopy,
  Provenance,
  redactionVerdict,
  term,
  useMachineAliaser,
  usePresentationMode,
  usePresentationScopeState,
  type CaptionSegment,
  type CaptionText,
  type PresentationScopeState,
} from "@/components/presentation";

/**
 * An agent's lease on one alert, as coord serves it on `/coord/alerts` rows
 * (plan `2026-09-18-notifications-are-agent-actions-and-alerts-are-agent-work`
 * Phase 2). `claimed_by` is the claimant's principal label: `agent:<id>`,
 * `device:<id>`, `device:<id>:session:<id>` or `operator:<id>`
 * (qontinui-coord `alert_queue.rs`); older builds also sent `session:<id>`.
 */
export interface CoordAlertClaim {
  claimed_by?: string | null;
  claimed_at?: string | null;
  claim_expires_at?: string | null;
}

/**
 * The shape of one `coord.alerts` row as the web proxy serves it. Lives here
 * because this banner is the operator UI's one remaining reader of the raw
 * alert rows — the alerts page that used to own it is deleted.
 *
 * `alert_key` is present because it is the row's DEDUP IDENTITY (the React key,
 * the thing coord upserts on) — it is deliberately NOT a display string.
 *
 * `claimed` and `claim` are OPTIONAL and NULLABLE on purpose: a coord build
 * that predates alert claims sends neither, and a current one sends
 * `claimed: null, claim: null` when it could not read the lease. Both must
 * read as "claim state unknown", never as "unclaimed".
 */
export interface CoordAlertRow {
  id?: number | string;
  alert_key: string;
  severity?: string;
  /** Coord's raw `coord.alerts.kind` — a machine vocabulary, never displayed. */
  kind?: string;
  device_id?: string | null;
  summary?: string;
  first_seen_at?: string;
  last_seen_at?: string;
  occurrences?: number;
  resolved_at?: string | null;
  detail?: Record<string, unknown>;
  /**
   * Whether a live (unexpired) lease is held. `null` = coord could not read or
   * decode the lease (UNKNOWN); absent = an older coord (UNKNOWN too).
   */
  claimed?: boolean | null;
  /** The live lease while `claimed` is `true`; `null` otherwise. */
  claim?: CoordAlertClaim | null;
}

/** The banner's poll cadence. */
const POLL_INTERVAL_MS = 10_000;

const RED_MAIN_KEY_PREFIX = "red_main:";
const DEPLOY_RED_KEY_PREFIX = "deploy_red:";
/** The `coord.alerts.kind` values the server-side filter narrows on. */
const RED_MAIN_KIND = "red_main";
const DEPLOY_RED_KIND = "deploy_red";
/**
 * Both kinds, asked for in ONE poll. `kind` is repeatable and OR-ed on coord's
 * side, and a coord that predates `deploy_red` REPORTS the kind in
 * `unknown_kinds` rather than rejecting the request (`fleet_health.rs`), so
 * asking for both cannot cost the red-main row.
 */
const BANNER_KINDS = [RED_MAIN_KIND, DEPLOY_RED_KIND] as const;

/** Which banner kind an alert row is. */
export type BannerAlertKind = (typeof BANNER_KINDS)[number];

/**
 * How many CONSECUTIVE empty polls it takes to clear the banner.
 *
 * 3 × 10s ≈ 30s of sustained emptiness. Low enough that a genuinely-fixed main
 * clears the banner promptly, high enough that a single evicted row (or an
 * un-upgraded coord dropping the `kind` filter on a churning 500-row window)
 * cannot. Measured 2026-08-14: the row survived 1 of 5 samples, so a
 * clear-on-first-empty banner was blind ~80% of the time.
 */
const EMPTY_POLLS_BEFORE_CLEAR = 3;

/**
 * How long a banner may go unconfirmed before it says so.
 *
 * Two intervals: one missed poll is ordinary jitter, two is a read path that
 * is not answering. Keeping the banner up is still right (a failed read is not
 * evidence main went green) — but an operator reading "main is RED" deserves
 * to know the claim is not being re-confirmed.
 */
const STALE_AFTER_MS = 2 * POLL_INTERVAL_MS;

/**
 * How many readings in a row may be missed before a banner WITHOUT a red row
 * says that it does not know. The same two intervals as {@link STALE_AFTER_MS}.
 */
const MISSED_POLLS_BEFORE_NOTE = 2;

const RUNNING_LABEL = "fix session running";
const SELF_HEAL_LABEL = "auto-rerun in flight";

/** Coord's remediation, in an evaluator's words (presentation mode). */
const PRESENTED_REMEDIATION: Readonly<
  Record<Exclude<FixSessionState["kind"], "none">, string>
> = {
  self_heal: "re-running its failed checks",
  running: "an agent is fixing it",
  stalled: "an agent's fix has stalled",
  failed: "an agent's fix failed",
};

/** Where the banner's facts come from, for the presentation chip. */
export const RED_MAIN_PROVENANCE_SOURCE = "coord red-main alerts";
/** Where a deploy row's facts come from, for the presentation chip. */
export const DEPLOY_RED_PROVENANCE_SOURCE = "coord deploy-red alerts";

/** A row's repository in presentation mode when the scope does not clear it. */
export const WITHHELD_REPOSITORY = "A repository";

/**
 * Normalized view of a red-main episode's remediation, parsed from the
 * alert row's `detail.fix_session`. That field is one of:
 *   - the string `"none"` — no remediation active;
 *   - an object `{state:"running"|"stalled"|"failed", agent_id, spawned_at}`
 *     — a spawned fix session in that state;
 *   - a self-heal string like `"auto-rerun-failed-jobs:<run_id>"` — coord's
 *     own infra-cancel re-run is in flight (any non-`"none"` string).
 * Anything missing or malformed normalizes to `{kind:"none"}`: the banner
 * then shows no remediation note, which is the absence of a claim about
 * remediation rather than a claim that none is running.
 */
export interface FixSessionState {
  kind: "none" | "self_heal" | "running" | "stalled" | "failed";
  /** Spawned-session agent id (object form only). */
  agentId?: string;
  /** Spawn timestamp (object form only). */
  spawnedAt?: string;
  /** Raw self-heal reference, e.g. `auto-rerun-failed-jobs:<run_id>`. */
  raw?: string;
}

/**
 * Who holds an agent's claim on a red-main episode — see the module doc for
 * why `unknown` is its own state.
 */
export type AlertClaimState =
  | {
      kind: "unknown";
      /**
       * `unreadable` — coord answered but could not read the lease
       * (`claimed: null`, or `claims_scrape_up: false` on the body);
       * `not-reported` — the coord build sends no claim fields at all.
       */
      cause: "unreadable" | "not-reported";
    }
  | { kind: "unclaimed" }
  | {
      kind: "claimed";
      /** Claimant principal label; absent when coord said `claimed` without naming one. */
      claimedBy?: string;
      claimedAt?: string;
      expiresAt?: string;
    };

/** One red-main (or red-deploy) episode, parsed from its `coord.alerts` row. */
export interface RedMainAlert {
  alertKey: string;
  /**
   * `red_main` — main is red and PRs read `main-red`; `deploy_red` — a
   * deploy workflow is red; whether it still counts toward main-red is
   * {@link RedMainAlert.blocksMerging}, never assumed.
   */
  kind: BannerAlertKind;
  repo: string;
  /** Failing workflow names (alert `detail.workflows`). */
  workflows: string[];
  /** Open PRs whose latest predicate evaluation read `main-red`. */
  blockedPrCount: number;
  /**
   * The repo's in-flight merge proposals (alert `detail.queued_proposal_count`).
   * `null` = UNREAD: coord could not count them, or it predates the field.
   * Never defaulted to 0 — an unread queue must not render as an empty one.
   */
  queuedProposalCount: number | null;
  /** Episode start — the alert row's own `first_seen_at`. */
  since?: string;
  /** Remediation state (alert `detail.fix_session`). */
  fixSession: FixSessionState;
  /** Whether an agent holds the alert's claim, and who. */
  claim: AlertClaimState;
  /** Whether newer main runs contradict the red push baseline — see {@link parseBaselineFreshness}. */
  baselineFreshness: BaselineFreshness;
  /** Failing workflows whose red push baseline a newer passing main run contradicts. */
  staleWorkflows: string[];
  /**
   * `deploy_red` only — coord's LIVE answer to "does this deploy still count
   * toward main-red right now" (alert `detail.blocks_merging`). It is `true`
   * while coord cannot yet prove the workflow push-only (right after a land or
   * a restart it keeps counting it red), which is the red main's own state —
   * PRs read main-red, not a land freeze. `null` = absent or not a boolean (an
   * older coord): UNKNOWN, and the banner then makes no merge claim at all.
   * Always `null` on a `red_main` row.
   */
  blocksMerging: boolean | null;
  /**
   * `detail.blocking_reason` — a machine token such as
   * `push_only_proof_pending`; shown only in the operator's tooltip (R8).
   */
  blockingReason?: string;
  /** `detail.blocking_since` — when the current blocking state began. */
  blockingSince?: string;
  /**
   * `detail.blocking_workflows` — the deploy-side workflows that still count
   * toward main-red RIGHT NOW. Not necessarily {@link RedMainAlert.workflows}:
   * a proven workflow A can fire the row while an unproven B is what counts.
   * Non-strings are dropped; `[]` when absent.
   */
  blockingWorkflows: string[];
}

/**
 * Normalize `detail.fix_session` into a {@link FixSessionState}. Pure —
 * exported for the vitest suite.
 */
export function parseFixSession(raw: unknown): FixSessionState {
  if (typeof raw === "string") {
    // Any non-"none" string is an active self-heal (auto-rerun reference).
    return raw === "none" ? { kind: "none" } : { kind: "self_heal", raw };
  }
  if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    if (
      o.state === "running" ||
      o.state === "stalled" ||
      o.state === "failed"
    ) {
      return {
        kind: o.state,
        agentId: typeof o.agent_id === "string" ? o.agent_id : undefined,
        spawnedAt: typeof o.spawned_at === "string" ? o.spawned_at : undefined,
      };
    }
  }
  // Missing / malformed → no active remediation to report.
  return { kind: "none" };
}

function nonEmptyString(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

/**
 * Read an alert row's claim. Pure — exported for the vitest suite.
 *
 * `claimed` is coord's own verdict — it compares `claim_expires_at` with its
 * clock — so it is the ONLY thing that decides claimed vs unclaimed:
 * `true` → claimed, `false` → unclaimed. `null` is coord saying it could not
 * read the lease, and `claimsScrapeUp === false` (the response body's flag)
 * is the same statement for every row at once; both are UNKNOWN. A row with
 * no `claimed` at all comes from a coord that predates claims: UNKNOWN too.
 * Nothing here infers a verdict from `claim` alone — no coord build produces
 * a lease without a verdict, and guessing at one would be the default this
 * banner is not allowed to render.
 */
export function parseAlertClaim(
  row: Pick<CoordAlertRow, "claimed" | "claim">,
  claimsScrapeUp?: boolean | null
): AlertClaimState {
  if (claimsScrapeUp === false || row.claimed === null) {
    return { kind: "unknown", cause: "unreadable" };
  }
  if (row.claimed === true) {
    const claim =
      row.claim && typeof row.claim === "object" ? row.claim : undefined;
    return {
      kind: "claimed",
      claimedBy: nonEmptyString(claim?.claimed_by),
      claimedAt: nonEmptyString(claim?.claimed_at),
      expiresAt: nonEmptyString(claim?.claim_expires_at),
    };
  }
  if (row.claimed === false) return { kind: "unclaimed" };
  return { kind: "unknown", cause: "not-reported" };
}

/** Compact display form of a fix-session agent id. */
export function truncateAgentId(id: string): string {
  return id.length <= 12 ? id : `${id.slice(0, 8)}…`;
}

/**
 * Compact display form of a principal label: the `agent:` / `session:` /
 * `device:` prefix is kept, since it says what KIND of claimant this is, and
 * only the id after it is shortened. Pure — exported for the vitest suite.
 */
export function compactPrincipal(label: string): string {
  const colon = label.indexOf(":");
  if (colon < 0) return truncateAgentId(label);
  return `${label.slice(0, colon + 1)}${truncateAgentId(label.slice(colon + 1))}`;
}

/**
 * The banner kind an `alert_key` belongs to, and its prefix — or `null` for a
 * row this banner does not render. Keyed on the KEY rather than `kind`
 * because the key is the row's identity, and an older coord that ignores the
 * `kind` filter returns rows of every kind.
 */
function bannerKindOf(
  alertKey: string
): { kind: BannerAlertKind; prefix: string } | null {
  if (alertKey.startsWith(RED_MAIN_KEY_PREFIX)) {
    return { kind: RED_MAIN_KIND, prefix: RED_MAIN_KEY_PREFIX };
  }
  if (alertKey.startsWith(DEPLOY_RED_KEY_PREFIX)) {
    return { kind: DEPLOY_RED_KIND, prefix: DEPLOY_RED_KEY_PREFIX };
  }
  return null;
}

/**
 * The fields only a `deploy_red` row carries. Read off a deploy row alone: a
 * `red_main` row's stray `blocks_merging` or `blocking_*` must never feed a
 * deploy wording or the repo's shared redaction verdict, so
 * {@link parseRedMainAlerts} calls this for a deploy row and gives a red-main
 * row `blocksMerging: null` and no blocking workflows. Only a real boolean
 * counts as `blocks_merging`: anything else is UNKNOWN (`null`), never "does
 * not block".
 */
function parseDeployFields(
  detail: Record<string, unknown>
): Pick<
  RedMainAlert,
  "blocksMerging" | "blockingReason" | "blockingSince" | "blockingWorkflows"
> {
  return {
    blocksMerging:
      typeof detail.blocks_merging === "boolean" ? detail.blocks_merging : null,
    blockingReason: nonEmptyString(detail.blocking_reason),
    blockingSince: nonEmptyString(detail.blocking_since),
    blockingWorkflows: Array.isArray(detail.blocking_workflows)
      ? detail.blocking_workflows.filter(
          (w): w is string => typeof w === "string" && w.length > 0
        )
      : [],
  };
}

/**
 * Extract the live red-main and red-deploy episodes from a `coord.alerts`
 * slice: rows whose `alert_key` starts with `red_main:` or `deploy_red:` and
 * are unresolved. Repo falls back to the alert-key suffix when the detail is
 * missing, so a malformed detail payload can never hide an episode. Pure —
 * exported for the vitest suite.
 */
export function parseRedMainAlerts(
  alerts: unknown,
  /** The response body's `claims_scrape_up`; `false` makes every claim UNKNOWN. */
  claimsScrapeUp?: boolean | null
): RedMainAlert[] {
  if (!Array.isArray(alerts)) return [];
  const out: RedMainAlert[] = [];
  for (const a of alerts as CoordAlertRow[]) {
    if (!a || typeof a.alert_key !== "string") continue;
    const bannerKind = bannerKindOf(a.alert_key);
    if (!bannerKind) continue;
    if (a.resolved_at) continue;
    const detail = (a.detail ?? {}) as Record<string, unknown>;
    const repo =
      typeof detail.repo === "string" && detail.repo.length > 0
        ? detail.repo
        : a.alert_key.slice(bannerKind.prefix.length);
    const workflows = Array.isArray(detail.workflows)
      ? detail.workflows.filter((w): w is string => typeof w === "string")
      : [];
    const rawCount = detail.blocked_pr_count;
    const blockedPrCount =
      typeof rawCount === "number" && Number.isFinite(rawCount) ? rawCount : 0;
    // Deliberately NOT the `0` default above: absent or malformed means UNREAD.
    const rawQueued = detail.queued_proposal_count;
    const queuedProposalCount =
      typeof rawQueued === "number" &&
      Number.isInteger(rawQueued) &&
      rawQueued >= 0
        ? rawQueued
        : null;
    out.push({
      alertKey: a.alert_key,
      kind: bannerKind.kind,
      repo,
      workflows,
      blockedPrCount,
      queuedProposalCount,
      since: a.first_seen_at,
      fixSession: parseFixSession(detail.fix_session),
      claim: parseAlertClaim(a, claimsScrapeUp),
      // A red-main field only. A deploy row's headline does not word
      // freshness, so reading it there would let the row's `failing:` line
      // disagree with its headline; on a deploy row it is unread by
      // construction.
      ...(bannerKind.kind === RED_MAIN_KIND
        ? parseBaselineFreshness(detail.baseline_freshness)
        : { baselineFreshness: "unread" as const, staleWorkflows: [] }),
      // Deploy-row fields, never read off a red main: see parseDeployFields.
      ...(bannerKind.kind === DEPLOY_RED_KIND
        ? parseDeployFields(detail)
        : { blocksMerging: null, blockingWorkflows: [] }),
    });
  }
  out.sort(compareRedMainRows);
  return out;
}

/**
 * The banner's row order: by repo, so the stack never reshuffles between
 * polls, and within one repo the red main (which PRs read as main-red) above
 * its deploy row, which points "above" at it. Exported for the vitest suite;
 * {@link redMainRowViews} sorts by it too, so "above" never rests on the
 * caller's order.
 */
export function compareRedMainRows(x: RedMainAlert, y: RedMainAlert): number {
  return (
    x.repo.localeCompare(y.repo) ||
    (x.kind === y.kind ? 0 : x.kind === RED_MAIN_KIND ? -1 : 1)
  );
}

/**
 * Compact "how long has this been red" label from the row's
 * `first_seen_at`. Pure (injectable `nowMs`) — exported for the vitest
 * suite. Unparseable input echoes back verbatim rather than hiding the
 * episode start entirely.
 */
export function sinceLabel(iso: string | undefined, nowMs: number): string {
  if (!iso) return "unknown";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const mins = Math.max(0, Math.floor((nowMs - t) / 60_000));
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours}h ${mins % 60}m`;
  return `${Math.floor(hours / 24)}d`;
}

/**
 * Coord's verdict on whether the red push baseline is still current
 * (`detail.baseline_freshness`, qontinui-coord `stuck_pr_watcher.rs`
 * `baseline_freshness_detail`):
 *
 * - `all_contradicted` — every failing workflow's newest main run PASSED, so
 *   the red rests only on stale push baselines and main's status is UNKNOWN.
 * - `partial` — some, not all, are contradicted: main is still red on the rest.
 * - `not_contradicted` — the evidence was read and contradicts none of them.
 * - `unread` — coord could not read the evidence, predates the field, or sent
 *   something malformed. Never rendered as contradicted.
 */
export type BaselineFreshness =
  | "all_contradicted"
  | "partial"
  | "not_contradicted"
  | "unread";

/**
 * Parse `detail.baseline_freshness` —
 * `{"read":"unread"}` or `{"read":"ok","all_contradicted":bool,"workflows":[{workflow,verdict,…}]}`.
 * Contradiction must be POSITIVELY evidenced: an absent, unread or malformed
 * payload (including any malformed workflow row, or an `all_contradicted` flag
 * the rows do not bear out) is `unread`, never contradicted. Pure — exported
 * for the vitest suite.
 */
export function parseBaselineFreshness(raw: unknown): {
  baselineFreshness: BaselineFreshness;
  staleWorkflows: string[];
} {
  const unread = { baselineFreshness: "unread" as const, staleWorkflows: [] };
  if (!raw || typeof raw !== "object") return unread;
  const o = raw as Record<string, unknown>;
  if (o.read !== "ok" || !Array.isArray(o.workflows)) return unread;
  const stale: string[] = [];
  for (const row of o.workflows as unknown[]) {
    if (!row || typeof row !== "object") return unread;
    const r = row as Record<string, unknown>;
    if (typeof r.workflow !== "string" || r.workflow.length === 0)
      return unread;
    if (r.verdict === "contradicted") stale.push(r.workflow);
    else if (r.verdict !== "corroborated" && r.verdict !== "unobserved") {
      return unread;
    }
  }
  const all = stale.length > 0 && stale.length === o.workflows.length;
  // Coord's own flag and its rows must agree; a disagreement is malformed.
  if (o.all_contradicted !== all) return unread;
  if (all)
    return { baselineFreshness: "all_contradicted", staleWorkflows: stale };
  if (stale.length > 0)
    return { baselineFreshness: "partial", staleWorkflows: stale };
  return { baselineFreshness: "not_contradicted", staleWorkflows: [] };
}

/** Everything the operator's headline states. */
interface HeadlineFacts {
  readonly repo: string;
  readonly since?: string;
  readonly blockedPrCount: number;
  readonly queuedProposalCount: number | null;
  readonly baselineFreshness: BaselineFreshness;
  /** The partial-baseline note, or `""` when there is none. */
  readonly staleNote: string;
}

function headlineFrom(f: HeadlineFacts, nowMs: number): string {
  const prs = f.blockedPrCount === 1 ? "PR" : "PRs";
  const label = sinceLabel(f.since, nowMs);
  const since = f.since && label !== f.since ? ` since ${label} ago` : "";
  const queue =
    f.queuedProposalCount === null
      ? "merge-train depth unknown"
      : `${f.queuedProposalCount} ${f.queuedProposalCount === 1 ? "proposal" : "proposals"} in line for the merge train`;
  const tail = `${f.blockedPrCount} ${prs} read main-red, ${queue}; ${RED_MAIN_CANDIDATE_LANDS}`;
  if (f.baselineFreshness === "all_contradicted") {
    // Plan 2026-10-03 D3: never "main is RED", and never "main is green" —
    // a newer run's job set may differ from the push run's.
    return (
      `⚠️ ${f.repo} main status UNKNOWN — red push baseline contradicted by ` +
      `newer passing runs, awaiting a push run — ${tail}` +
      (since ? ` (alert open${since})` : "")
    );
  }
  return `🔴 ${f.repo} main is RED${since} — ${tail}${f.staleNote}`;
}

/** The partial-baseline note, naming the stale workflows. */
function namedStaleNote(a: RedMainAlert): string {
  return a.baselineFreshness === "partial"
    ? ` (stale push baseline, contradicted by newer passing runs: ${a.staleWorkflows.join(", ")})`
    : "";
}

/**
 * The banner headline (D2 wording), as the operator reads it. Pure — exported
 * for the vitest suite.
 */
export function redMainHeadline(a: RedMainAlert, nowMs: number): string {
  return headlineFrom(
    {
      repo: a.repo,
      since: a.since,
      blockedPrCount: a.blockedPrCount,
      queuedProposalCount: a.queuedProposalCount,
      baselineFreshness: a.baselineFreshness,
      staleNote: namedStaleNote(a),
    },
    nowMs
  );
}

/**
 * Whether the same repo also has a live `red_main` row in this answer, and how
 * that row reads, so a deploy row can point at it truthfully: `red` (its red
 * push baseline stands), `unknown` (every red baseline is contradicted by a
 * newer passing run, so that row says main status UNKNOWN and must not be
 * called a red main), or `false` (no such row).
 */
export type RedMainBeside = false | "red" | "unknown";

/** How a `red_main` row reads, for the deploy row beside it. */
function redMainBeside(r: RedMainAlert): RedMainBeside {
  return r.baselineFreshness === "all_contradicted" ? "unknown" : "red";
}

/**
 * Whether the red main beside a deploy row is red for that row's own cause
 * and nothing else: the deploy row still counts toward main-red, and every
 * workflow the red main names is one it counts (`blockingWorkflows`). Coord
 * raises exactly that pair when its push-only proof has been unavailable for
 * a whole proof lifetime. The deploy row then says it is what the red main is
 * red for, rather than "as does the red main above", which would count one
 * failure as two. A red main that names no workflow is never this. Pure —
 * exported for the vitest suite.
 */
export function redMainIsThisDeploy(
  redMainWorkflows: readonly string[],
  deploy: RedMainAlert
): boolean {
  return (
    deploy.blocksMerging === true &&
    redMainWorkflows.length > 0 &&
    redMainWorkflows.every((w) => deploy.blockingWorkflows.includes(w))
  );
}

/**
 * The operator's headline for a `deploy_red` row. Pure — exported for the
 * vitest suite.
 *
 * What it says about merges follows coord's live `detail.blocks_merging`
 * ({@link RedMainAlert.blocksMerging}) and nothing else:
 *
 *   - `true`  — the workflow still counts toward main-red, which IS the red
 *     main's state, so it is worded in the red main's terms: PRs read
 *     main-red, and a candidate lands only if its own rebased CI is green.
 *     Never "merges are blocked", which would state the land freeze a red
 *     main is not. The counted workflows are named HERE and nowhere else on
 *     the row, since they can differ from the failing ones the row's
 *     `failing:` chip lists. "Until coord re-proves it push-only" is said only
 *     when that IS the reason (`push_only_proof_pending`, or no reason sent);
 *     any other reason is worded in the tooltip. Beside a red main
 *     (`mainAlsoRed`) it leaves what main-red means to that row rather than
 *     restating it: it says the red main above counts too, or, when that red
 *     main is red for these workflows alone ({@link redMainIsThisDeploy}),
 *     that this is what the red main above is red for. Beside one whose
 *     baseline is all contradicted (`"unknown"`) it says "the main-red alert
 *     above", never "the red main", since that row says main is UNKNOWN.
 *   - `false` — scoped to the alert: THIS deploy failure does not block
 *     merges. Never "merges are open", because the same repo can carry a
 *     `red_main` at the same time; `mainAlsoRed` is that case, and the row
 *     then points at the red main above as why PRs read main-red, without
 *     restating what that row says.
 *   - `null`  — an older coord that does not say: NO merge claim either way.
 *
 * It must not claim main is green. Only the `true` arm says THIS deploy
 * counts toward main-red (and, alone, what that means: "a candidate lands
 * only if…"); the `false` arm names main-red only as the red main's doing,
 * and the `null` arm not at all.
 */
export function deployRedHeadline(
  a: RedMainAlert,
  nowMs: number,
  mainAlsoRed: RedMainBeside = false,
  /** {@link redMainIsThisDeploy}: the red main above is this row's cause. */
  sameCause = false
): string {
  const label = sinceLabel(a.since, nowMs);
  // What a deploy row calls the red-main row above it.
  const above =
    mainAlsoRed === "unknown"
      ? "the main-red alert above"
      : "the red main above";
  const since = a.since && label !== a.since ? ` for ${label}` : "";
  const head = `Deploy is red on ${a.repo}${since}`;
  if (a.blocksMerging === true) {
    const n = a.blockingWorkflows.length;
    const counted = n > 0 ? a.blockingWorkflows.join(", ") : "it";
    // Another reason than the proof: no "until", and the tooltip says why.
    const until = awaitsPushOnlyProof(a)
      ? ` until coord re-proves ${n > 1 ? "them" : "it"} push-only`
      : "";
    const counts = `${head} — ${counted} still ${n > 1 ? "count" : "counts"} toward main-red${until}`;
    // Beside a red main, point at it rather than restate what main-red means:
    // as the same failure, or as a second cause.
    if (mainAlsoRed && sameCause) {
      const what = mainAlsoRed === "unknown" ? "about" : "red for";
      return `${counts}; ${n > 1 ? "they are" : "it is"} what ${above} is ${what}`;
    }
    return mainAlsoRed
      ? `${counts}, as does ${above}`
      : `${counts} (PRs read main-red; ${RED_MAIN_CANDIDATE_LANDS})`;
  }
  if (a.blocksMerging === false) {
    const scope = mainAlsoRed
      ? `this deploy failure does not block merges; ${above} is why PRs read main-red, and the deploy fix`
      : "this deploy failure does not block merges; the fix";
    return `${head} — ${scope} may be outside this repo`;
  }
  return head;
}

/**
 * `detail.blocking_since`, aged the way {@link sinceLabel} ages an episode.
 * Coord writes it two ways — chrono on the fire path (`…Z`) and Postgres on
 * the mark path (`….123456+00:00`) — and both parse to the same age, so they
 * display alike. An unparseable value is shown verbatim rather than hidden.
 * Pure — exported for the vitest suite.
 */
export function blockingSinceLabel(iso: string, nowMs: number): string {
  const label = sinceLabel(iso, nowMs);
  return label === iso
    ? `counted toward main-red since ${iso}`
    : `counted toward main-red for ${label}`;
}

/** coord's `detail.blocking_reason` while it re-proves a workflow push-only. */
const PUSH_ONLY_PROOF_PENDING = "push_only_proof_pending";

/**
 * Whether a blocking deploy row still counts toward main-red for want of
 * coord's push-only proof: the reason says so, or (an older coord) sends no
 * reason at all.
 */
function awaitsPushOnlyProof(a: RedMainAlert): boolean {
  return (
    a.blockingReason === undefined ||
    a.blockingReason === PUSH_ONLY_PROOF_PENDING
  );
}

/**
 * coord's `detail.blocking_reason` tokens, in words (R8). A token not here is
 * shown raw as `reason: <token>` rather than dropped: coord said something,
 * and this build cannot word it.
 */
const BLOCKING_REASON_TEXT: Readonly<Record<string, string>> = {
  [PUSH_ONLY_PROOF_PENDING]:
    "coord has not yet re-proved the workflow push-only",
};

/** `detail.blocking_reason` in words, or the raw token when it has none. */
export function blockingReasonText(reason: string): string {
  const text = Object.hasOwn(BLOCKING_REASON_TEXT, reason)
    ? BLOCKING_REASON_TEXT[reason]
    : undefined;
  return text ?? `reason: ${reason}`;
}

/**
 * The operator's tooltip on a BLOCKING deploy row: why coord still counts it
 * toward main-red, and for how long. Kept off the headline, which already
 * says what counts.
 */
function blockingTitle(a: RedMainAlert, nowMs: number): string | undefined {
  if (a.kind !== DEPLOY_RED_KIND || a.blocksMerging !== true) return undefined;
  const parts = [
    a.blockingReason ? blockingReasonText(a.blockingReason) : null,
    a.blockingSince ? blockingSinceLabel(a.blockingSince, nowMs) : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : undefined;
}

/**
 * The operator's headline for one banner row, by its kind. `mainAlsoRed` says
 * whether the same repo also has a live `red_main` row in this answer, and how
 * it reads ({@link RedMainBeside}); `sameCause`, whether that red main is red
 * for this deploy row alone ({@link redMainIsThisDeploy}). Pure — exported
 * for the vitest suite.
 */
export function bannerHeadline(
  a: RedMainAlert,
  nowMs: number,
  mainAlsoRed: RedMainBeside = false,
  sameCause = false
): string {
  return a.kind === DEPLOY_RED_KIND
    ? deployRedHeadline(a, nowMs, mainAlsoRed, sameCause)
    : redMainHeadline(a, nowMs);
}

function plural(n: number, one: string): string {
  return `${n} ${n === 1 ? one : `${one}s`}`;
}

/**
 * How long a main has been failing, in an evaluator's words — `" for 3
 * hours"` — or `""` when the episode's start is unknown or unreadable (the
 * presentation headline then states no duration rather than a raw timestamp).
 * Pure — exported for the vitest suite.
 */
export function plainDuration(iso: string | undefined, nowMs: number): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const mins = Math.max(0, Math.floor((nowMs - t) / 60_000));
  if (mins < 1) return " for under a minute";
  if (mins < 60) return ` for ${plural(mins, "minute")}`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return ` for ${plural(hours, "hour")}`;
  return ` for ${plural(Math.floor(hours / 24), "day")}`;
}

/** What the presentation headline states, every name already decided. */
interface PresentationFacts {
  /** The repository's name, or {@link WITHHELD_REPOSITORY}. */
  readonly repo: string;
  readonly since?: string;
  readonly blockedPrCount: number;
  readonly baselineFreshness: BaselineFreshness;
  /** The failing checks a newer run passed, NAMED only on a cleared row. */
  readonly staleWorkflows: readonly string[];
  readonly named: boolean;
}

/**
 * The banner headline in presentation mode: one plain sentence, with the
 * merge train's vocabulary translated and its product terms through
 * `GlossaryTerm` (`term(...)`). Pure — exported for the vitest suite.
 */
export function presentationHeadline(
  f: PresentationFacts,
  nowMs: number
): CaptionText {
  const branch = `${f.repo}'s main branch`;
  const affected =
    f.blockedPrCount === 1
      ? "1 open pull request is affected"
      : `${f.blockedPrCount} open pull requests are affected`;
  const lands: CaptionSegment[] = [
    `${affected}; the `,
    term("merge_train", "merge train"),
    " can still land a pull request whose own checks pass.",
  ];
  if (f.baselineFreshness === "all_contradicted") {
    return [
      `${branch}: status `,
      term("unknown", "UNKNOWN"),
      " — the checks that failed have since passed on a newer run, and the next push will settle it. ",
      ...lands,
    ];
  }
  const n = f.staleWorkflows.length;
  const recovered =
    f.baselineFreshness === "partial" && n > 0
      ? ` ${plural(n, "failing check")} ${n === 1 ? "has" : "have"} since passed on a newer run${
          f.named ? ` (${f.staleWorkflows.join(", ")})` : ""
        }.`
      : "";
  return [
    `${branch} is failing its checks${plainDuration(f.since, nowMs)}. `,
    ...lands,
    recovered,
  ].filter((segment) => segment !== "");
}

/** What a deploy row's presentation headline states, every name decided. */
export interface DeployPresentationFacts {
  /** The repository's name, or {@link WITHHELD_REPOSITORY}. */
  readonly repo: string;
  readonly since?: string;
  readonly blocksMerging: boolean | null;
  /** The workflows still counted against main, NAMED only on a cleared row. */
  readonly blockingWorkflows: readonly string[];
  /**
   * The row counts against main for want of coord's push-only proof. A
   * boolean, not coord's reason token, so no machine vocabulary reaches an
   * evaluator.
   */
  readonly awaitingPushOnlyProof: boolean;
  readonly named: boolean;
  /**
   * The same repository also has a failing main branch in this answer, and
   * how its row reads ({@link RedMainBeside}).
   */
  readonly mainAlsoRed: RedMainBeside;
  /**
   * That failing main branch fails for this deploy row's workflows alone
   * ({@link redMainIsThisDeploy}). A boolean, so no name reaches it.
   */
  readonly sameCause: boolean;
}

/**
 * A deploy row's headline in presentation mode: the same three merge claims
 * as {@link deployRedHeadline} — counted against the main branch (and, like
 * the red main's own sentence, the merge train can still land a pull request
 * whose own checks pass; beside a failing main branch, "as do the failing
 * checks above" instead of restating it, or, when that main branch fails for
 * this deploy alone, "it is what the main branch alert above is about"), not
 * held, or none at all — in plain words, with the merge train through
 * `GlossaryTerm`. It never says the main branch is fine. Pure — exported for
 * the vitest suite.
 */
export function presentationDeployHeadline(
  f: DeployPresentationFacts,
  nowMs: number
): CaptionText {
  const lead = `${f.repo}'s deploy workflow is failing${plainDuration(f.since, nowMs)}.`;
  if (f.blocksMerging === true) {
    // Named only on a cleared row. A withheld (or empty) list says "the
    // failing workflow", singular whatever the count, so "them" never leaks
    // how many workflows the scope withheld.
    const n = f.named ? f.blockingWorkflows.length : 0;
    const counted =
      n > 0 ? f.blockingWorkflows.join(", ") : "The failing workflow";
    const until = f.awaitingPushOnlyProof
      ? ` until it is confirmed that no pull request can run ${n > 1 ? "them" : "it"}`
      : "";
    const counts = `${lead} ${counted} ${n > 1 ? "count" : "counts"} against the main branch${until}`;
    if (f.mainAlsoRed && f.sameCause)
      return `${counts}; ${n > 1 ? "they are" : "it is"} what the main branch alert above is about.`;
    if (f.mainAlsoRed === "unknown")
      return `${counts}, as does the main branch alert above.`;
    if (f.mainAlsoRed) return `${counts}, as do the failing checks above.`;
    return [
      `${counts}; the `,
      term("merge_train", "merge train"),
      " can still land a pull request whose own checks pass.",
    ];
  }
  if (f.blocksMerging === false) {
    return [
      `${lead} This failure does not hold up the `,
      term("merge_train", "merge train"),
      f.mainAlsoRed
        ? `; the ${f.mainAlsoRed === "unknown" ? "main branch alert" : "failing main branch"} above is a separate problem, and the deploy fix may lie outside the repository.`
        : "; the fix may lie outside the repository.",
    ];
  }
  return lead;
}

/** The claim chip as it renders. */
export interface ClaimChip {
  readonly state: AlertClaimState["kind"];
  readonly text: string;
  readonly title: string;
  /** Set when `state` is `unknown`. */
  readonly unknownCause?: "unreadable" | "not-reported";
}

/**
 * How presentation mode names a claimant: by its KIND, never by its id (D3.3).
 * A device is its session machine alias, so it reads the same here as on every
 * other lens panel; agent, session and operator ids are internal identifiers
 * and are dropped. A label of no kind this knows returns `null` — the caller
 * then says the claimant is withheld rather than guessing what it is. Pure —
 * exported for the vitest suite.
 *
 * Coord's labels (`alert_queue.rs`): `agent:<id>`, `device:<id>`,
 * `device:<id>:session:<id>` and `operator:<id>`; older builds also sent
 * `session:<id>`.
 */
export function presentableClaimant(
  label: string,
  aliasDevice: (deviceId: string) => string
): string | null {
  const parts = label.split(":").map((part) => part.trim());
  const kind = (parts[0] ?? "").toLowerCase();
  const id = parts[1] ?? "";
  switch (kind) {
    case "device": {
      if (!id) return "a machine";
      const machine = aliasDevice(id);
      return (parts[2] ?? "").toLowerCase() === "session"
        ? `an agent on ${machine}`
        : machine;
    }
    case "agent":
      return "an agent";
    case "session":
      return "an agent session";
    case "operator":
      return "the operator";
    default:
      return null;
  }
}

/**
 * The claim chip for one row. `presentation` is `null` in operator mode, which
 * names the claimant in full; in presentation mode the claimant is
 * {@link presentableClaimant}'s phrase, in the text and in the tooltip alike.
 * Pure — exported for the vitest suite.
 */
export function claimChip(
  claim: AlertClaimState,
  presentation: { readonly aliasDevice: (deviceId: string) => string } | null,
  alertKind: BannerAlertKind = RED_MAIN_KIND
): ClaimChip {
  if (claim.kind === "claimed") {
    const by = claim.claimedBy;
    const when = [
      claim.claimedAt ? `since ${claim.claimedAt}` : null,
      claim.expiresAt ? `lease expires ${claim.expiresAt}` : null,
    ];
    if (presentation === null) {
      return {
        state: "claimed",
        text: by
          ? `claimed by ${compactPrincipal(by)}`
          : "claimed (claimant not named)",
        title: [
          by ? `Claimed by ${by}` : "Claimed — coord did not name the claimant",
          ...when,
        ]
          .filter(Boolean)
          .join(", "),
      };
    }
    const phrase = by
      ? presentableClaimant(by, presentation.aliasDevice)
      : null;
    return {
      state: "claimed",
      text: phrase
        ? `claimed by ${phrase}`
        : by
          ? "claimed (claimant withheld)"
          : "claimed (claimant not named)",
      title: [
        phrase
          ? `Claimed by ${phrase}`
          : by
            ? "Claimed — who holds it is withheld in presentation mode"
            : "Claimed — coord did not name the claimant",
        ...when,
      ]
        .filter(Boolean)
        .join(", "),
    };
  }
  if (claim.kind === "unclaimed") {
    return {
      state: "unclaimed",
      text: "no agent has claimed it",
      title:
        alertKind === DEPLOY_RED_KIND
          ? "No agent holds a claim on this deploy alert yet."
          : "No agent holds a claim on this red main yet.",
    };
  }
  return {
    state: "unknown",
    unknownCause: claim.cause,
    text: "claim unknown",
    title:
      claim.cause === "unreadable"
        ? "Coord could not read this alert's claim state (the lease could not be read or decoded), so whether an agent is working on it is unknown — not that nobody is."
        : "This coord build does not report alert claims, so whether an agent is working on it is unknown — not that nobody is.",
  };
}

/** Coord's own remediation as it renders, or `null` when none is active. */
export interface RemediationText {
  readonly text: string;
  readonly title?: string;
}

/**
 * Coord's own remediation for one row. In presentation mode it is the state
 * alone: the self-heal run reference and the fix session's agent id are
 * internal identifiers. Pure — exported for the vitest suite.
 */
export function remediationText(
  fixSession: FixSessionState,
  presenting: boolean
): RemediationText | null {
  if (fixSession.kind === "none") return null;
  if (presenting) return { text: PRESENTED_REMEDIATION[fixSession.kind] };
  const agent = fixSession.agentId
    ? ` · ${truncateAgentId(fixSession.agentId)}`
    : "";
  switch (fixSession.kind) {
    case "self_heal":
      return { text: SELF_HEAL_LABEL, title: fixSession.raw };
    case "running":
      return { text: `${RUNNING_LABEL}${agent}` };
    case "stalled":
    case "failed":
      return { text: `fix session ${fixSession.kind}${agent}` };
  }
}

/** The workflows line, or `null` when there is no workflow to name. */
function workflowsLine(
  freshness: BaselineFreshness,
  workflows: readonly string[],
  presenting: boolean
): string | null {
  if (workflows.length === 0) return null;
  // When newer passing runs contradict every red push baseline, coord's
  // evidence says these workflows are NOT currently failing — label them as
  // the stale baseline, never "failing".
  const label =
    freshness === "all_contradicted"
      ? presenting
        ? "checks that failed"
        : "red push baseline"
      : presenting
        ? "failing checks"
        : "failing";
  return `${label}: ${workflows.join(", ")}`;
}

/** One banner row as it renders — every field already decided for the mode. */
export interface RedMainRowView {
  readonly alertKey: string;
  readonly kind: BannerAlertKind;
  /** {@link RedMainAlert.blocksMerging} — a fact in both modes. */
  readonly blocksMerging: boolean | null;
  /** Whether the presentation lens withheld the row; `null` in operator mode. */
  readonly withheld: boolean | null;
  readonly baselineFreshness: BaselineFreshness;
  /** The operator's sentence, or the presentation lens's (with glossary terms). */
  readonly headline: CaptionText;
  /** The headline's tooltip — coord's blocking reason and age, operator only. */
  readonly headlineTitle?: string;
  /** `"failing: CI, release"`, or `null` when there is none to name. */
  readonly workflows: string | null;
  readonly remediation: RemediationText | null;
  readonly claim: ClaimChip;
  /** Where the row's facts come from, for the presentation chip. */
  readonly provenanceSource: string;
}

/** Which rendering a row is for: the operator's, or the presentation lens's. */
export type RedMainLens =
  | { readonly presenting: false }
  | {
      readonly presenting: true;
      readonly scope: PresentationScopeState;
      /** The session machine alias of a coord device id. */
      readonly aliasDevice: (deviceId: string) => string;
    };

/**
 * Whether presentation mode may NAME a repository, judged over every name its
 * rows could print: the repo, and each row's failing, stale and blocking
 * workflows. The stale ones are included though coord sends them as a subset
 * of `workflows`: the parser does not enforce that, and the verdict must not
 * rest on it.
 */
function repoNamed(
  repo: string,
  rows: readonly RedMainAlert[],
  scope: PresentationScopeState
): boolean {
  const names = rows.flatMap((a) => [
    ...a.workflows,
    ...a.staleWorkflows,
    ...a.blockingWorkflows,
  ]);
  return redactionVerdict({ text: [repo, ...names].join(" "), repo }, scope)
    .show;
}

/**
 * Every row of one answer as the banner renders it — the component's only
 * door to {@link redMainRowView}. Pure — exported for the vitest suite.
 *
 * A repository's rows share ONE presentation verdict, judged over the union
 * of the names they could print. Judged row by row, a confidential workflow
 * on a red main would withhold that row while the same repo's deploy row
 * stayed named, and the deploy row's "the failing main branch above" would
 * then tie the withheld row to the named repository (and the reverse leaks
 * the same way).
 */
export function redMainRowViews(
  rows: readonly RedMainAlert[],
  nowMs: number,
  lens: RedMainLens
): RedMainRowView[] {
  // A deploy row says "the red main above": sorted here, so that holds
  // whatever order the caller passed.
  const sorted = [...rows].sort(compareRedMainRows);
  // Repos with a live red main in this answer, how it reads, and what it is
  // red for: their deploy row must not read as if merges were open, nor call a
  // contradicted red main (its own row says main status UNKNOWN) "the red
  // main", nor count the red main as a second cause when it is red for that
  // deploy row's own workflows.
  const redMainByRepo = new Map<
    string,
    { readonly reads: RedMainBeside; readonly workflows: readonly string[] }
  >(
    sorted
      .filter((r) => r.kind === RED_MAIN_KIND)
      .map((r) => [r.repo, { reads: redMainBeside(r), workflows: r.workflows }])
  );
  const namedByRepo = new Map<string, boolean>();
  if (lens.presenting) {
    const byRepo = new Map<string, RedMainAlert[]>();
    for (const r of sorted)
      byRepo.set(r.repo, [...(byRepo.get(r.repo) ?? []), r]);
    for (const [repo, group] of byRepo) {
      namedByRepo.set(repo, repoNamed(repo, group, lens.scope));
    }
  }
  return sorted.map((r) => {
    const redMain = redMainByRepo.get(r.repo);
    return redMainRowView(
      r,
      nowMs,
      lens,
      redMain?.reads ?? false,
      namedByRepo.get(r.repo),
      redMain?.workflows ?? []
    );
  });
}

/**
 * One row as the banner renders it (see the module doc). The operator view is
 * the parsed row verbatim; the presentation view is built field by field, so
 * nothing reaches it that was not decided here. Pure — exported for the vitest
 * suite.
 */
export function redMainRowView(
  a: RedMainAlert,
  nowMs: number,
  lens: RedMainLens,
  /** The same repo's live `red_main` row in this answer, and how it reads. */
  mainAlsoRed: RedMainBeside = false,
  /**
   * Presentation mode: the verdict shared by every row of this repo in the
   * answer ({@link redMainRowViews} computes it). Absent, the row is judged
   * alone, which is the same verdict only when it is the repo's sole row.
   */
  sharedNamed?: boolean,
  /**
   * The workflows that same `red_main` row names, for
   * {@link redMainIsThisDeploy}.
   */
  redMainWorkflows: readonly string[] = []
): RedMainRowView {
  const deploy = a.kind === DEPLOY_RED_KIND;
  const sameCause =
    mainAlsoRed !== false && redMainIsThisDeploy(redMainWorkflows, a);
  const common = {
    alertKey: a.alertKey,
    kind: a.kind,
    blocksMerging: a.blocksMerging,
    baselineFreshness: a.baselineFreshness,
    provenanceSource: deploy
      ? DEPLOY_RED_PROVENANCE_SOURCE
      : RED_MAIN_PROVENANCE_SOURCE,
  };
  if (!lens.presenting) {
    return {
      ...common,
      withheld: null,
      headline: bannerHeadline(a, nowMs, mainAlsoRed, sameCause),
      headlineTitle: blockingTitle(a, nowMs),
      workflows: workflowsLine(a.baselineFreshness, a.workflows, false),
      remediation: remediationText(a.fixSession, false),
      claim: claimChip(a.claim, null, a.kind),
    };
  }
  const named = sharedNamed ?? repoNamed(a.repo, [a], lens.scope);
  const repo = named ? a.repo : WITHHELD_REPOSITORY;
  return {
    ...common,
    withheld: !named,
    headline: deploy
      ? presentationDeployHeadline(
          {
            repo,
            since: a.since,
            blocksMerging: a.blocksMerging,
            blockingWorkflows: a.blockingWorkflows,
            awaitingPushOnlyProof: awaitsPushOnlyProof(a),
            named,
            mainAlsoRed,
            sameCause,
          },
          nowMs
        )
      : presentationHeadline(
          {
            repo,
            since: a.since,
            blockedPrCount: a.blockedPrCount,
            baselineFreshness: a.baselineFreshness,
            staleWorkflows: a.staleWorkflows,
            named,
          },
          nowMs
        ),
    workflows: named
      ? workflowsLine(a.baselineFreshness, a.workflows, true)
      : null,
    remediation: remediationText(a.fixSession, true),
    claim: claimChip(a.claim, { aliasDevice: lens.aliasDevice }, a.kind),
  };
}

/** The claim chip on one banner row. Pure render of {@link ClaimChip}. */
function ClaimBadge({ chip }: { chip: ClaimChip }) {
  const variant =
    chip.state === "claimed"
      ? "badge-info"
      : chip.state === "unclaimed"
        ? "badge-warning"
        : "badge-secondary";
  return (
    <span
      className={`badge ${variant}`}
      data-testid="red-main-claim"
      data-claim-state={chip.state}
      data-claim-unknown-cause={chip.unknownCause}
      title={chip.title}
    >
      {chip.text}
    </span>
  );
}

/** Coord's own remediation, when one is active. Read only. */
function RemediationNote({ note }: { note: RemediationText | null }) {
  if (note === null) return null;
  return (
    <span
      className="text-xs text-red-100"
      data-testid="red-main-remediation"
      title={note.title}
    >
      {note.text}
    </span>
  );
}

export function RedMainBanner() {
  const { presenting } = usePresentationMode();
  const presentationScope = usePresentationScopeState();
  const aliasMachine = useMachineAliaser();
  const [reds, setReds] = useState<RedMainAlert[]>([]);
  /**
   * Consecutive polls that came back with no `red_main` or `deploy_red` row
   * (one streak for both kinds, since they arrive in one answer). See
   * {@link EMPTY_POLLS_BEFORE_CLEAR} — the banner clears only once this
   * crosses the threshold, so one evicted or dropped answer cannot blank it.
   */
  const emptyPolls = useRef(0);
  /**
   * Guards against overlapping polls. A read that outlives the 10s interval
   * would otherwise have a second one launched on top of it, and two answers
   * landing out of order double-count (or reset) the empty streak — the state
   * the streak protects would then turn on request latency.
   */
  const inFlight = useRef(false);
  /**
   * When coord last CONFIRMED the banner's content, and the clock that ages
   * it. A failed poll deliberately does not advance the streak (a read outage
   * is not evidence main went green), which is right — but it also means the
   * banner can keep asserting "main is RED" off an hour-old answer with
   * nothing on screen saying so. `nowMs` ticks only while the banner is up.
   */
  const [lastSuccessAt, setLastSuccessAt] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  /** Readings missed in a row: a failed read, or an answer without alerts. */
  const [missedPolls, setMissedPolls] = useState(0);

  const fetchData = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      // TARGETED, not the whole rollup. Measured 2026-08-14: coord orders the
      // unfiltered rollup by `last_seen_at DESC` under a hard 500-row cap, and
      // every watcher re-stamps `last_seen_at` on its own tick — so the served
      // window spanned as little as 7.2s and the single `red_main` row
      // survived only 1 of 5 consecutive samples. A `kind`-filtered query
      // cannot be evicted by another watcher's tick. An un-upgraded coord
      // ignores the unknown param and returns the old unfiltered rollup, which
      // `parseRedMainAlerts` already filters — so this degrades to exactly the
      // previous behaviour rather than to an empty banner.
      // No client retries (plan
      // `2026-09-25-fleet-worktree-slots-hang-mechanism-and-safe-reland` D5):
      // this banner is mounted by the coord layout on every page, and the
      // next tick is the retry. `inFlight` above is its single-flight.
      const body = await fetchOpenAlertsOfKinds(
        BANNER_KINDS,
        COORD_DASHBOARD_POLL_OPTIONS
      );
      // Tolerate both `{alerts: [...]}` and bare-list shapes (two coord
      // vintages).
      const envelope = Array.isArray(body)
        ? undefined
        : (body as {
            alerts?: CoordAlertRow[];
            claims_scrape_up?: boolean | null;
          });
      const alerts = Array.isArray(body) ? body : envelope?.alerts;
      if (!Array.isArray(alerts)) {
        // Coord could not be asked: no list is not an empty list.
        setMissedPolls((n) => n + 1);
        return;
      }
      setMissedPolls(0);
      // The answer arrived, so what the banner shows is confirmed as of NOW —
      // whether it confirmed a red main or an empty result.
      const at = Date.now();
      const parsed = parseRedMainAlerts(alerts, envelope?.claims_scrape_up);
      setLastSuccessAt(at);
      setNowMs(at);
      if (parsed.length > 0) {
        emptyPolls.current = 0;
        setReds(parsed);
        return;
      }
      // KEEP-LAST-KNOWN. An empty answer is ambiguous: main went green, OR the
      // row was evicted / the filter was dropped by an older coord. Clearing a
      // red-main banner on that ambiguity is the M2 defect —
      // require the emptiness to persist before believing it.
      emptyPolls.current += 1;
      if (emptyPolls.current >= EMPTY_POLLS_BEFORE_CLEAR) setReds([]);
    } catch {
      setMissedPolls((n) => n + 1);
      // Best-effort: keep the last known state on a transient fetch error
      // — a flaky poll must neither flash the banner away during a real
      // outage nor surface its own error UI here (the staleness note below
      // is how a failing read shows). The next poll retries. A failed poll is NOT an empty one, so
      // the streak is left untouched — and `lastSuccessAt` is NOT advanced,
      // which is what makes the staleness note appear.
    } finally {
      inFlight.current = false;
    }
  }, []);

  useEffect(() => {
    fetchData();
    const id = setInterval(() => {
      // Skip the tick while nobody is looking; catch up on the way back.
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }
      fetchData();
    }, POLL_INTERVAL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") fetchData();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [fetchData]);

  // Age the "as of" clock while the banner is up, so a stalled read path shows
  // as stale instead of quietly freezing at its last confirmed value.
  const banner = reds.length > 0;
  useEffect(() => {
    if (!banner) return;
    const id = setInterval(() => setNowMs(Date.now()), POLL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [banner]);

  if (reds.length === 0) {
    if (missedPolls < MISSED_POLLS_BEFORE_NOTE) return null;
    return (
      <div
        role="status"
        data-testid="red-main-unread"
        className={`shrink-0 border-b px-4 py-2 text-sm ${UNKNOWN_AMBER}`}
      >
        {lastSuccessAt === null
          ? "Whether main works has not been read yet"
          : `Whether main works could not be read since ${clockTime(lastSuccessAt)}`}
      </div>
    );
  }

  const staleMs =
    lastSuccessAt === null ? 0 : Math.max(0, nowMs - lastSuccessAt);
  const stale = staleMs > STALE_AFTER_MS;
  const lens: RedMainLens = presenting
    ? {
        presenting: true,
        scope: presentationScope,
        aliasDevice: (deviceId) => aliasMachine({ deviceId }),
      }
    : { presenting: false };
  return (
    <div data-testid="red-main-banner" className="shrink-0">
      {redMainRowViews(reds, nowMs, lens).map((a) => {
        return (
          <div
            key={a.alertKey}
            role="alert"
            data-testid="red-main-banner-row"
            data-alert-kind={a.kind}
            data-blocks-merging={
              a.kind === DEPLOY_RED_KIND
                ? a.blocksMerging === null
                  ? "unknown"
                  : String(a.blocksMerging)
                : undefined
            }
            data-baseline-freshness={a.baselineFreshness}
            data-redacted={a.withheld === null ? undefined : String(a.withheld)}
            // Deep-red bar + white text (~10:1, passes WCAG AAA), NOT
            // `bg-destructive text-destructive-foreground`: this app's theme
            // has no `--destructive-foreground` token (see globals.css — the
            // design system dropped it, which is why shadcn's own Badge
            // destructive variant hardcodes `text-white`), so that class
            // resolved to nothing and the headline fell back to whatever it
            // inherited — unreadable against the red fill. White on the raw
            // `--destructive` (#e5534b) is only 3.7:1 and fails AA for 14px
            // text anyway, so the surface is darkened rather than just
            // re-colouring the text. The bright border + icon keep it loud.
            //
            // A `deploy_red` row takes the red main's treatment whatever
            // coord's `blocks_merging` says (R3: nothing clears it but a fix,
            // and coord pages it like a red main). Only its words differ. No
            // dashed edge for "does not block merges": §4.1 gives dashed to
            // the calm `none` family and §3.12 to "provisional", and a red
            // deploy is neither (style guide §3.18).
            className={[
              "flex flex-wrap items-center gap-x-3 gap-y-1 px-3 sm:px-6 py-2",
              "text-white border-b-2 border-red-500 bg-red-900",
            ].join(" ")}
          >
            <AlertTriangle
              className="h-4 w-4 shrink-0 text-red-300"
              aria-hidden
            />
            <span className="text-sm font-semibold" title={a.headlineTitle}>
              <CaptionCopy text={a.headline} />
            </span>
            {a.workflows !== null && (
              <span
                className="text-xs font-mono text-red-100"
                data-testid="red-main-workflows"
              >
                {a.workflows}
              </span>
            )}
            {/* Presentation mode: where this came from, and when coord last
                confirmed it — the age says how old the claim is, so the
                operator's staleness note below is not needed beside it. */}
            <Provenance
              source={a.provenanceSource}
              asOf={lastSuccessAt}
              // The row's own light-on-red text: the chip's muted grey is
              // unreadable on this bar. Always the KNOWN style here — a row
              // renders only after a read coord answered.
              className="border-red-300/40 text-red-100"
              data-testid="red-main-provenance"
            />
            {!presenting && stale && lastSuccessAt !== null && (
              // The banner stays up on a read outage BY DESIGN, but it must not
              // pass an unconfirmed claim off as a live one.
              <span
                className="text-xs text-red-200 italic"
                data-testid="red-main-stale"
                title="coord has not confirmed this alert since then — the read path is failing, so the banner is showing its last known state"
              >
                (as of{" "}
                {sinceLabel(new Date(lastSuccessAt).toISOString(), nowMs)} ago)
              </span>
            )}
            <RemediationNote note={a.remediation} />
            <span className="ml-auto">
              <ClaimBadge chip={a.claim} />
            </span>
          </div>
        );
      })}
    </div>
  );
}

export default RedMainBanner;
