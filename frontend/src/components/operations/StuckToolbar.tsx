"use client";

/**
 * StuckToolbar — above the list of pull requests that need somebody: why they
 * are stuck, as a filter, and the one step that gets them moving, which is
 * giving the list to an agent.
 */

import { Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { FilterChips, NAVIGATION_ONLY_PROPS } from "@/components/console";
import { rowLanding, type PipelineRow } from "./prPipeline";
import { LANDING_PROBLEM_LABEL, type LandingProblem } from "./prLanding";
import { agentHandoverText, hasKnownOwner } from "./repoBacklog";

export function StuckToolbar({
  reasons,
  reason,
  onReason,
  rows,
}: {
  reasons: Array<{ problem: LandingProblem; count: number }>;
  reason: LandingProblem | null;
  onReason: (reason: LandingProblem | null) => void;
  /** Everything the filters leave, also what is not drawn yet. */
  rows: PipelineRow[];
}) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(agentHandoverText(rows));
      toast.success(
        `Copied ${rows.length} change${rows.length === 1 ? "" : "s"}. Paste it into an agent session.`
      );
    } catch {
      toast.error("The browser did not allow copying. Nothing was copied.");
    }
  };

  // A chosen reason keeps its chip when its last row goes, or the filter would
  // stay on with nothing to switch it off.
  const options =
    reason === null || reasons.some((r) => r.problem === reason)
      ? reasons
      : [...reasons, { problem: reason, count: 0 }];
  if (options.length === 0) return null;
  const conflictAndChecks = rows.filter((row) => {
    const landing = rowLanding(row);
    return landing?.problem === "conflict" && landing.also.includes("checks");
  }).length;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <FilterChips<LandingProblem>
        label="Why"
        options={options.map((r) => ({
          value: r.problem,
          label: LANDING_PROBLEM_LABEL[r.problem],
          count: r.count,
        }))}
        selected={reason === null ? [] : [reason]}
        onToggle={(next) => onReason(next === reason ? null : next)}
        onClear={() => onReason(null)}
        testIdPrefix="stuck-reason"
      />
      {rows.length > 0 && (
        <span className="ml-auto flex flex-wrap items-center gap-2">
          {conflictAndChecks > 0 && (
            <span
              className="text-xs text-muted-foreground"
              data-testid="stuck-conflict-and-checks"
            >
              {conflictAndChecks} of the conflicts also{" "}
              {conflictAndChecks === 1 ? "has" : "have"} failed checks
            </span>
          )}
          {!rows.some(hasKnownOwner) && (
            <span className="text-xs text-muted-foreground">
              Not known here: who already works on them
            </span>
          )}
          <Button
            {...NAVIGATION_ONLY_PROPS}
            type="button"
            size="sm"
            variant="outline"
            onClick={copy}
            data-testid="stuck-copy"
          >
            <Copy className="h-3.5 w-3.5" />
            Copy {rows.length} for an agent
          </Button>
        </span>
      )}
    </div>
  );
}
