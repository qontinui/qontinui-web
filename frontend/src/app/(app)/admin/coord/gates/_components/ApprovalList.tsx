"use client";

/**
 * ApprovalList — the approvals that wait for the operator, one question a row.
 *
 * The row leads with the question, because that is what the operator came to
 * answer; what it belongs to and how long it waited stand under it, and
 * Approve / Reject are in the row. It is a list and not a table: on a phone a
 * row stacks, so the buttons never sit off screen to the right.
 */

import type { ReactNode } from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { githubPrUrl } from "@/components/admin/coord/subprojects/subprojectStatus";
import { StatusBadge } from "@/components/console";
import type { GateOverviewRow } from "@/services/admin-dev-service";
import {
  approvalKindOf,
  approvalQuestion,
  branchCleanupOf,
  followUpOnApproval,
  shownQuestion,
  type FollowUp,
} from "../approvals";
import { jobLinks, jobReason, SHOWN_CHARS } from "../byHand";
import { deriveGateStatus, GATE_STATUS_PALETTE } from "../gateStatus";
import { GateActions } from "./GateActions";

/** What approving sets off, said in the row when it is more than unblocking. */
const FOLLOW_UP_NOTE: Readonly<Record<FollowUp, string | null>> = {
  none: null,
  agent: "Approving lets an agent start the follow-up",
  merge: "Approving can send a pull request to be merged",
  deploy: "Approving can start a deploy",
  migrate: "Approving can start a database migration",
  unknown: null,
};

/** The same for a job done by hand, where approving reports it done. */
const FOLLOW_UP_AFTER_JOB: Readonly<Record<FollowUp, string | null>> = {
  none: null,
  agent: "Marking it done lets an agent start the follow-up",
  merge: "Marking it done can send a pull request to be merged",
  deploy: "Marking it done can start a deploy",
  migrate: "Marking it done can start a database migration",
  unknown: null,
};

/** The pages a job names and why it matters, when its own text says so. */
function JobFacts({ text, expanded }: { text: string; expanded: boolean }) {
  const links = jobLinks(text);
  // Not when the text above already shows it.
  const why = expanded ? null : jobReason(text);
  const wideShowsIt = jobReason(text, SHOWN_CHARS.wide) === null;
  const linkClass = "break-all text-primary underline-offset-4 hover:underline";
  return (
    <>
      {why && (
        <p
          className={`line-clamp-2 break-words text-xs text-muted-foreground ${wideShowsIt ? "sm:hidden" : ""}`}
          data-testid="gates-job-why"
        >
          Why: {why}
        </p>
      )}
      {links.length > 0 && (
        <p
          className="text-xs text-muted-foreground"
          data-testid="gates-job-links"
        >
          {links.length === 1 ? "Page it names: " : "Pages it names: "}
          {links.map(({ href, internal }, i) => (
            <span key={href}>
              {i > 0 && ", "}
              {internal ? (
                <Link href={href} className={linkClass}>
                  {href}
                </Link>
              ) : (
                <a
                  href={href}
                  target="_blank"
                  rel="noreferrer"
                  className={linkClass}
                >
                  {href.replace(/^https?:\/\//, "")}
                </a>
              )}
            </span>
          ))}
        </p>
      )}
    </>
  );
}

/** What the approval belongs to: its plan or work unit, else its claim. */
function belongsTo(g: GateOverviewRow): string {
  const name =
    g.plan_slug ?? g.work_unit_slug ?? g.work_unit_id ?? g.resource_key;
  const part = g.phase_name ?? g.claim_kind;
  return [name, part].filter(Boolean).join(" · ") || "Not linked to any work";
}

export function ApprovalList({
  gates,
  openGate,
  onToggle,
  onActed,
  withheldReason,
  waited,
  snoozeBadge,
  renderDetail,
  empty,
}: {
  gates: GateOverviewRow[];
  openGate: string | null;
  onToggle: (gateId: string) => void;
  onActed: (gateId: string) => void;
  /** Why this row's decisions are withheld, when they are. */
  withheldReason: (gateId: string) => string | undefined;
  waited: (ageSecs: number) => string;
  snoozeBadge: (gate: GateOverviewRow) => ReactNode;
  renderDetail: (gate: GateOverviewRow) => ReactNode;
  /** Shown when `gates` is empty. */
  empty: ReactNode;
}) {
  if (gates.length === 0)
    return (
      <div
        className="rounded-md border border-border px-3 py-6 text-center text-sm text-muted-foreground"
        data-testid="gates-table-empty-row"
      >
        {empty}
      </div>
    );
  return (
    <ul
      className="divide-y divide-border rounded-md border border-border"
      data-testid="gates-approval-list"
    >
      {gates.map((g) => {
        const expanded = openGate === g.gate_id;
        const question = approvalQuestion(g);
        const cleanup = branchCleanupOf(g);
        const prUrl =
          cleanup?.prNumber != null
            ? githubPrUrl(`${cleanup.repo}#${cleanup.prNumber}`)
            : null;
        const byHand = approvalKindOf(g) === "by-hand";
        const followUp = (byHand ? FOLLOW_UP_AFTER_JOB : FOLLOW_UP_NOTE)[
          followUpOnApproval(g)
        ];
        const withheld = withheldReason(g.gate_id);
        const Chevron = expanded ? ChevronDown : ChevronRight;
        return (
          <li
            key={g.gate_id}
            data-testid="gates-table-row"
            data-expanded={expanded ? "true" : "false"}
          >
            <div className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-start sm:gap-4">
              <div className="min-w-0 flex-1 space-y-1">
                <p
                  className={`break-words text-sm font-medium ${expanded ? "whitespace-pre-line" : "line-clamp-4"}`}
                  data-testid="gates-question"
                >
                  {cleanup ? (
                    <>
                      Is branch{" "}
                      <span className="break-all font-mono text-xs">
                        {cleanup.branch}
                      </span>{" "}
                      in {cleanup.repo} finished with?
                    </>
                  ) : (
                    shownQuestion(g)
                  )}
                </p>
                {byHand && question && (
                  <JobFacts text={question} expanded={expanded} />
                )}
                <p className="break-words text-xs text-muted-foreground">
                  <span
                    className="whitespace-nowrap tabular-nums text-foreground"
                    data-testid="gates-cell-waiting"
                  >
                    Waiting {waited(g.age_secs)}
                  </span>
                  {cleanup ? (
                    <>
                      {cleanup.why && <> · {cleanup.why}</>}
                      {prUrl && (
                        <>
                          {" · "}
                          <a
                            href={prUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="text-primary underline-offset-4 hover:underline"
                          >
                            Pull request #{cleanup.prNumber}
                          </a>
                        </>
                      )}
                    </>
                  ) : (
                    <>
                      {byHand ? " · Waits for it: " : " · "}
                      <span data-testid="gates-cell-blocks">
                        {belongsTo(g)}
                      </span>
                      {question === null && <> · No question was recorded</>}
                      {followUp && <> · {followUp}</>}
                    </>
                  )}
                </p>
                {(g.muted || g.archived_at || g.snoozed_until) && (
                  <div className="flex flex-wrap gap-1">
                    {g.archived_at && <Badge variant="outline">archived</Badge>}
                    {g.muted && <Badge variant="secondary">muted</Badge>}
                    {snoozeBadge(g)}
                  </div>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {g.verdict.trim().toLowerCase() !== "open" && (
                  // Answered a moment ago, here or elsewhere: say so where
                  // the buttons were.
                  <StatusBadge
                    status={deriveGateStatus(g)}
                    palette={GATE_STATUS_PALETTE}
                  />
                )}
                {withheld ? (
                  <span
                    className="text-xs text-muted-foreground"
                    data-testid="gates-actions-withheld"
                  >
                    {withheld}
                  </span>
                ) : (
                  <GateActions
                    gate={g}
                    onActed={() => onActed(g.gate_id)}
                    inline
                  />
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  aria-expanded={expanded}
                  aria-label={`Details of: ${shownQuestion(g)}`}
                  onClick={() => onToggle(g.gate_id)}
                  data-testid="gates-row-toggle"
                >
                  <Chevron className="h-4 w-4" aria-hidden />
                </Button>
              </div>
            </div>
            {expanded && (
              <div data-testid="gates-table-row-detail">{renderDetail(g)}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
