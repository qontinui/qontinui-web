"use client";

/**
 * PrRowItem — one pull request on `/admin/coord/prs`, and the row it opens.
 *
 * Open: number · repository · branch | why it is not in main | open for | last
 * activity | one action. Merged: the same identity | live? | merged.
 *
 * A row is a CSS grid, not a `<table>` row: under 1280 px its cells stack in
 * two columns, so nothing scrolls sideways at 320 px. What is not needed to
 * pick a row (check result, GitHub's merge state, the full branch, who holds
 * it) is in the `<RecordDetail>` under it.
 */

import Link from "next/link";
import { ChevronDown, ChevronRight, Copy } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { PrDeployState } from "@/services/admin-dev-service";
import {
  formatContextNames,
  proposalIsActive,
  unstableHasFailure,
} from "@/components/operations/prPipeline";
import {
  handoverItemOf,
  handoverText,
} from "@/components/operations/agentHandover";
import {
  NextStepCell,
  NextStepDetail,
} from "@/components/operations/NextStepView";
import { branchTitle, repoShortName } from "@/components/operations/prNames";
import { PrHoldControl } from "@/components/operations/PrHoldControl";
import { holdViewOf } from "@/components/operations/prHold";
import {
  alsoWords,
  landingOf,
  landingWords,
  stepReason,
} from "@/components/operations/prLanding";
import {
  NAVIGATION_ONLY_PROPS,
  RecordDetail,
  StatusBadge,
  absoluteTime,
  relativeTime,
  rowAccentProps,
} from "@/components/console";
import { mergeStatusLabel, PR_STATUS_PALETTE } from "../prStatus";
import {
  activitySecs,
  isDeployTracked,
  normalizeMergeState,
  openForSecs,
  prGithubUrl,
  prGroupOf,
  prRowStatus,
  prRowAttention,
  rowReason,
  rowStep,
  shortDuration,
  type PrListRow,
} from "../prsView";

// ---- the grid, shared with the column headings ---------------------------

const GRID =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3";

/** Stacked in two columns below 1280 px; one line from there. */
export function rowGridClass(merged: boolean): string {
  return merged
    ? `${GRID} xl:grid-cols-[minmax(0,1fr)_18rem_6rem]`
    : `${GRID} xl:grid-cols-[minmax(0,1fr)_minmax(0,0.85fr)_4rem_5rem_8.5rem]`;
}

// ---- GitHub's merge state, in words --------------------------------------

/**
 * GitHub's merge_state_status. coord passes it on verbatim from two GitHub
 * APIs, one UPPERCASE and one lowercase, so it is uppercased before the lookup.
 */
const MERGE_STATE_HINT: Record<string, string | undefined> = {
  CLEAN: "Mergeable and all required checks pass.",
  // UNSTABLE is derived per row by `mergeStateHint`: it has two meanings.
  BEHIND: "Head is behind the base branch.",
  BLOCKED:
    "Blocked by ruleset/branch-protection requirements (required review or required check not satisfied).",
  DIRTY: "Merge conflict with the base branch.",
  HAS_HOOKS: "Mergeable, with pre-receive hooks configured.",
  DRAFT: "PR is a draft — not mergeable until marked ready.",
  UNKNOWN:
    "GitHub is still working out whether it can merge; this resolves on its own.",
};

const UNSTABLE_FAILED_HINT =
  "Mergeable, but a non-required check failed; it does not block the merge.";
const UNSTABLE_PENDING_HINT =
  "Mergeable; non-required checks still running — no action needed.";

function mergeStateHint(pr: PrListRow): string {
  const state = normalizeMergeState(pr.merge_state_status);
  if (state === "UNSTABLE") {
    return unstableHasFailure(pr)
      ? UNSTABLE_FAILED_HINT
      : UNSTABLE_PENDING_HINT;
  }
  return MERGE_STATE_HINT[state] ?? `GitHub reports ${state}.`;
}

// ---- deploy state (merged tab) -------------------------------------------

/** "Has my PR deployed yet?" The stuck states are red, "not yet" is amber. */
const DEPLOY_STATE_META: Record<
  PrDeployState,
  {
    tone: "success" | "warning" | "destructive" | "secondary";
    label: string;
  }
> = {
  deployed: { tone: "success", label: "Live" },
  "in-flight": { tone: "warning", label: "Not live yet" },
  stale: { tone: "destructive", label: "Deploy stale" },
  "rolled-back": { tone: "destructive", label: "Rolled back" },
  unknown: { tone: "secondary", label: "Not known" },
};

function DeployCell({ pr }: { pr: PrListRow }) {
  const state = pr.deploy_state;
  if (!state) {
    const tracked = isDeployTracked(pr.repo);
    return (
      <span
        className="text-xs text-muted-foreground"
        title={
          tracked
            ? "coord follows this repository's deployments and has no report for this change"
            : "coord does not follow this repository's deployments"
        }
      >
        {tracked ? "No deployment reported" : "Deployment not tracked"}
      </span>
    );
  }
  const meta = DEPLOY_STATE_META[state] ?? DEPLOY_STATE_META.unknown;
  const behind =
    state === "in-flight" ? shortDuration(pr.deploy_lag_secs) : null;
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Badge variant={meta.tone} data-testid="deploy-badge">
        {meta.label}
      </Badge>
      <span className="truncate text-xs text-muted-foreground">
        {[pr.deployed_surface, behind && `${behind} behind`]
          .filter(Boolean)
          .join(" · ")}
      </span>
    </span>
  );
}

// ---- actions -------------------------------------------------------------

function HoldControl({ pr, onActed }: { pr: PrListRow; onActed?: () => void }) {
  return (
    <PrHoldControl
      repo={pr.repo}
      prNumber={pr.pr_number}
      prState={pr.pr_state}
      hold={pr}
      hasActiveProposal={proposalIsActive(pr.proposal_status)}
      onActed={onActed}
    />
  );
}

function CopyForAgent({ pr }: { pr: PrListRow }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(handoverText([handoverItemOf(pr)]));
      toast.success(
        `#${pr.pr_number} copied — paste it into an agent session.`
      );
    } catch {
      toast.error("The browser did not allow copying.");
    }
  };
  return (
    <Button
      {...NAVIGATION_ONLY_PROPS}
      size="sm"
      variant="outline"
      onClick={() => void copy()}
      title="Copy the PR, its link and what is wrong, to give to an agent"
      data-testid="pr-copy-for-agent"
    >
      <Copy className="h-3.5 w-3.5" aria-hidden />
      Copy for agent
    </Button>
  );
}

// ---- the row -------------------------------------------------------------

export function PrRowItem({
  pr,
  merged,
  expanded,
  readAt,
  onToggle,
  onActed,
}: {
  pr: PrListRow;
  merged: boolean;
  /** When the rows were last read (ms). */
  readAt?: number | null;
  expanded: boolean;
  onToggle: () => void;
  /** FORCED refetch after a hold or release succeeds. */
  onActed?: () => void;
}) {
  const status = prRowStatus(pr);
  const step = rowStep(pr);
  const group = prGroupOf(pr);
  const reason = rowReason(pr);
  const openFor = shortDuration(openForSecs(pr));
  const quiet = shortDuration(activitySecs(pr, readAt));
  const also = alsoWords(landingOf(pr));
  const held = holdViewOf(pr).state === "held";
  // A hold stops a landing. A stuck PR cannot land, so its row offers the way
  // to get it fixed instead; its hold is in the opened row.
  const holdInRow =
    !held && group !== "stuck" && group !== "draft" && group !== "landed";
  const Chevron = expanded ? ChevronDown : ChevronRight;

  return (
    <li
      data-testid={`pr-row-${pr.repo}-${pr.pr_number}`}
      data-expanded={expanded ? "true" : "false"}
      // On the merged tab every row is done: no accent.
      {...(merged ? {} : rowAccentProps({ attention: prRowAttention(pr) }))}
    >
      <div
        className={`cursor-pointer py-1.5 hover:bg-accent/60 xl:min-h-10 xl:py-0.5 ${rowGridClass(merged)}`}
        onClick={onToggle}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 xl:flex-nowrap">
          <button
            {...NAVIGATION_ONLY_PROPS}
            type="button"
            // The line around it toggles too; both together would cancel out.
            onClick={(e) => {
              e.stopPropagation();
              onToggle();
            }}
            aria-expanded={expanded}
            aria-label={`Details of ${pr.repo}#${pr.pr_number}`}
            className="-ml-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
            data-testid="pr-row-toggle"
          >
            <Chevron className="h-3.5 w-3.5" aria-hidden />
          </button>
          <Link
            href={prGithubUrl(pr)}
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0 text-sm font-medium text-primary hover:underline"
            title={`Open ${pr.repo}#${pr.pr_number} on GitHub`}
            onClick={(e) => e.stopPropagation()}
          >
            #{pr.pr_number}
          </Link>
          <span
            className="shrink-0 text-xs text-muted-foreground"
            title={pr.repo}
          >
            {repoShortName(pr.repo)}
          </span>
          <span
            className="min-w-0 basis-full truncate text-sm text-foreground xl:basis-auto"
            title={`${pr.branch} → ${pr.base_branch}`}
            data-testid="pr-row-title"
          >
            {branchTitle(pr.branch)}
          </span>
        </div>

        {merged ? (
          <>
            <div className="order-last col-span-2 min-w-0 xl:order-none xl:col-span-1">
              <DeployCell pr={pr} />
            </div>
            <span
              className="self-start pt-1 text-xs text-muted-foreground tabular-nums xl:self-center xl:pt-0"
              title={absoluteTime(pr.merged_at)}
            >
              {relativeTime(pr.merged_at, { absent: "time unknown" })}
            </span>
          </>
        ) : (
          <>
            <div
              className={`order-last flex min-w-0 items-center gap-2 ${step ? "flex-wrap" : ""} max-sm:col-span-2 xl:order-none`}
            >
              <span data-testid="blocking-badge" className="contents">
                {step ? (
                  <NextStepCell step={step} />
                ) : (
                  <StatusBadge status={status} palette={PR_STATUS_PALETTE} />
                )}
              </span>
              {also && (
                <Badge
                  variant="outline"
                  className="shrink-0"
                  data-testid="row-also"
                >
                  {also}
                </Badge>
              )}
              {held && (
                <Badge variant="outline" data-testid="pr-row-held">
                  Held
                </Badge>
              )}
              {reason && (
                <span
                  className="min-w-0 truncate text-xs text-muted-foreground"
                  title={reason}
                >
                  {reason}
                </span>
              )}
            </div>
            <span
              className="self-start pt-1 text-xs text-muted-foreground tabular-nums xl:self-center xl:pt-0"
              title={
                openFor
                  ? `Opened ${absoluteTime(pr.opened_at)}`
                  : "coord does not know when it was opened"
              }
              data-testid="pr-row-open-for"
            >
              <span className="xl:hidden">open </span>
              {openFor ?? "–"}
            </span>
            <span
              className="hidden text-xs text-muted-foreground tabular-nums xl:block"
              title={quiet ? undefined : "coord has seen no activity on it"}
              data-testid="pr-row-activity"
            >
              {quiet ? `${quiet} ago` : "–"}
            </span>
            <div
              className="order-last hidden justify-self-end sm:block xl:order-none"
              // The action's own clicks, and those of its dialog, must not
              // toggle the row.
              onClick={(e) => e.stopPropagation()}
            >
              {group === "stuck" && <CopyForAgent pr={pr} />}
              {holdInRow && <HoldControl pr={pr} onActed={onActed} />}
            </div>
          </>
        )}
      </div>
      {expanded && (
        <PrDetail
          pr={pr}
          merged={merged}
          holdInRow={holdInRow}
          readAt={readAt}
          onActed={onActed}
        />
      )}
    </li>
  );
}

// ---- the opened row ------------------------------------------------------

function checksSentence(pr: PrListRow): string {
  const pending = pr.pending_contexts ?? [];
  if (pending.length > 0) {
    return `Checks still running: ${formatContextNames(pending)}.`;
  }
  if (pr.ci_lifecycle === "pending") return "Checks still running.";
  if (pr.ci_conclusion === "success") return "Checks passed.";
  if (pr.ci_conclusion === "failure") return "Checks failed.";
  return pr.ci_conclusion
    ? `Checks ended: ${pr.ci_conclusion}.`
    : "No check result.";
}

/** Why, what failed, what to do, then the ids, in the shared slot order. */
function PrDetail({
  pr,
  merged,
  holdInRow,
  readAt,
  onActed,
}: {
  pr: PrListRow;
  merged: boolean;
  readAt?: number | null;
  holdInRow: boolean;
  onActed?: () => void;
}) {
  const status = prRowStatus(pr);
  const step = rowStep(pr);
  const failing = pr.failing_contexts ?? [];
  const quiet = shortDuration(activitySecs(pr, readAt));
  return (
    <RecordDetail
      className="rounded-none border-x-0 border-b-0"
      data-testid="pr-row-detail"
      why={
        <div className="space-y-1 text-xs text-muted-foreground">
          {!merged && (
            <>
              {step && (
                <NextStepDetail
                  step={step}
                  countedAs={landingWords(landingOf(pr), pr)}
                />
              )}
              {!step?.summary && (
                <p className="text-foreground">
                  {(step ? stepReason(step, pr) : status.reason) ||
                    `coord reports this PR as “${mergeStatusLabel(pr.merge_status)}”.`}
                </p>
              )}
              <p data-testid="pr-detail-github">
                {checksSentence(pr)} {mergeStateHint(pr)}
                {pr.review_decision &&
                  ` Review: ${pr.review_decision.replace(/_/g, " ").toLowerCase()}.`}
              </p>
            </>
          )}
          <p className="break-all">
            {pr.branch} → {pr.base_branch}
          </p>
          {!merged && (
            <p>
              Last activity {quiet ? `${quiet} ago` : "not known"} · status read{" "}
              {relativeTime(pr.last_refreshed_at, { absent: "never" })}
            </p>
          )}
        </div>
      }
      problems={
        !merged && failing.length > 0 ? (
          <div>
            <p className="mb-1 text-xs text-muted-foreground">
              Failing checks:
            </p>
            <p className="break-words text-xs text-red-200">
              {failing.join(", ")}
            </p>
          </div>
        ) : undefined
      }
      actions={
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <Link
            href={prGithubUrl(pr)}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-primary hover:underline"
          >
            Open on GitHub ↗
          </Link>
          {!merged && (
            <>
              {prGroupOf(pr) === "stuck" && (
                <span className="sm:hidden">
                  <CopyForAgent pr={pr} />
                </span>
              )}
              {/* A phone has no room for the action in the row. */}
              {prGroupOf(pr) !== "landed" && (
                <span
                  className={holdInRow ? "sm:hidden" : "min-w-0 max-w-full"}
                >
                  <HoldControl pr={pr} onActed={onActed} />
                </span>
              )}
            </>
          )}
        </div>
      }
      raw={
        <div className="break-all font-mono text-[10px] text-muted-foreground/60">
          head {pr.head_sha.slice(0, 8)} · merge_status:{" "}
          {pr.merge_status ?? status.kind} · merge_state_status:{" "}
          {normalizeMergeState(pr.merge_state_status)} · mergeable:{" "}
          {String(pr.mergeable)}
          {pr.escalation_alert_id != null
            ? ` · escalation: ${pr.escalation_alert_id}`
            : ""}
        </div>
      }
    />
  );
}
