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
import type { PipelineRow } from "./prPipeline";
import {
  agentHandoverText,
  hasKnownOwner,
  STUCK_REASON_LABEL,
  type StuckReason,
} from "./repoBacklog";

export function StuckToolbar({
  reasons,
  reason,
  onReason,
  rows,
}: {
  reasons: Array<{ reason: StuckReason; count: number }>;
  reason: StuckReason | null;
  onReason: (reason: StuckReason | null) => void;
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
    reason === null || reasons.some((r) => r.reason === reason)
      ? reasons
      : [...reasons, { reason, count: 0 }];
  if (options.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <FilterChips<StuckReason>
        label="Why"
        options={options.map((r) => ({
          value: r.reason,
          label: STUCK_REASON_LABEL[r.reason],
          count: r.count,
        }))}
        selected={reason === null ? [] : [reason]}
        onToggle={(next) => onReason(next === reason ? null : next)}
        onClear={() => onReason(null)}
        testIdPrefix="stuck-reason"
      />
      {rows.length > 0 && (
        <span className="ml-auto flex flex-wrap items-center gap-2">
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
