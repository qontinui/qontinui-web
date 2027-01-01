/**
 * The page's one line of chrome: the sentence on orphaned gates, the freshness
 * label, the toggles, Maintenance and Refresh, and the two dialogs it opens.
 *
 * ## What WAS lost, said out loud: the `exclude_orphans` filter
 *
 * `GatesPanel`, the second gates UI this page replaced, had one control this
 * page does not: a "Show orphaned gates" toggle that flipped
 * `?exclude_orphans=1` on `GET /operations/gates/list`. It is **unportable**,
 * not merely unported: coord's `/coord/dev-overview` has no such parameter
 * (`DevOverviewQuery`), which exists only on `ListGatesQuery`, the door behind
 * the retired read. Nor can it be reconstructed client-side: the filter hides a
 * `pr_merged` gate on a known-closed PR and a `commit_live` gate on a dead SHA,
 * and `GateOverviewRow` carries neither piece of repo state.
 *
 * So orphaned gate residue is VISIBLE here, and the page says so where the
 * toggle used to be (`gates-orphans-note`). Keeping a whole duplicate panel
 * alive to preserve one filter was the alternative, and dropping the filter
 * silently was the other; both are worse than a sentence.
 */

import { useState } from "react";
import {
  Archive,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Skull,
  Wrench,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import type { DevOverview } from "@/services/admin-dev-service";
import { UpdatedAgo } from "../../_shared/agoClock";
import { RegisterDecisionGateDialog } from "./RegisterDecisionGateDialog";
import { RunSweepDialog } from "./RunSweepDialog";

// The Archived and Would-reap toggles do not apply in the chip views, which
// are coord's `needs_me` set exactly (`gatesList.ts` `filtersForView`).
const NOT_IN_DECISION_VIEW =
  "Not applied in this view: it is coord's needs_me set (open, unarchived operator approvals), the same set as Home's “Needs you”";

function generatedAtLabel(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString();
}

export function GatesToolbar({
  overview,
  updatedAt,
  decisionView,
  includeArchived,
  onToggleArchived,
  autoRefresh,
  onToggleAutoRefresh,
  wouldReap,
  onToggleWouldReap,
  refreshing,
  refreshDisabled,
  onRefresh,
}: {
  overview: DevOverview | null;
  /** When the newest list answer landed. */
  updatedAt: number | null;
  /** A chip view is shown, where Archived and Would-reap do not apply. */
  decisionView: boolean;
  includeArchived: boolean;
  onToggleArchived: () => void;
  autoRefresh: boolean;
  onToggleAutoRefresh: () => void;
  wouldReap: boolean;
  onToggleWouldReap: () => void;
  refreshing: boolean;
  refreshDisabled: boolean;
  onRefresh: () => void;
}) {
  const [maintenanceOpen, setMaintenanceOpen] = useState(false);
  // Controls the "Run land-backfill sweep" dialog (dry-run-first, operator-only).
  const [sweepOpen, setSweepOpen] = useState(false);
  // Controls the "Register decision gate" dialog (project Overview, Phase 8).
  const [registerOpen, setRegisterOpen] = useState(false);
  return (
    <>
      {/* ---- R9: page chrome is ONE line. The console shell
           (`coord/layout.tsx`) already supplies the title bar and nav crumb. ---- */}
      <div className="flex items-center gap-3 flex-wrap">
        {/* R9 deletes the DUPLICATED VISIBLE title but NOT the content-registry
            anchor the deleted `GatesPanel` owned (`heading-gates`), kept at
            zero vertical cost with `sr-only`. */}
        <h2
          className="sr-only"
          data-content-role="heading"
          data-content-id="heading-gates"
        >
          Gates &amp; rollout
        </h2>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2 sm:gap-3">
          {/* Exactly where the deleted panel's "Show orphaned gates" checkbox
              sat, in the filter-control row — a capability that goes away is
              stated, not quietly dropped. Pinned as a SIBLING of the Archived
              toggle by `page.consolidation.test.tsx`; never `hidden`. */}
          <span
            className="text-xs text-muted-foreground max-w-[22rem] basis-full sm:basis-auto"
            data-ui-bridge-id="coord.gates-orphans-note"
            data-testid="gates-orphans-note"
            title="coord's /coord/dev-overview read has no exclude_orphans param (it pages, searches and filters by verdict, audience, predicate kind, muted, archived and would-reap), and the filter needs repo state this page does not have."
          >
            Orphaned gates are shown. The <code>exclude_orphans</code> filter is
            gone with the old gates panel and cannot be rebuilt here — gates on
            a closed PR or a dead SHA stay in this list.
          </span>
          {updatedAt !== null && overview?.coord_reconnecting !== true && (
            <span
              className="text-xs text-muted-foreground tabular-nums"
              data-testid="gates-updated-ago"
              title={
                overview
                  ? `coord generated_at ${generatedAtLabel(overview.generated_at)}`
                  : undefined
              }
            >
              <UpdatedAgo at={updatedAt} />
            </span>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={onToggleArchived}
            data-testid="gates-archived-toggle"
            aria-pressed={includeArchived}
            disabled={decisionView}
            title={
              decisionView
                ? NOT_IN_DECISION_VIEW
                : includeArchived
                  ? "Showing archived gates — click to hide"
                  : "Show reaper-archived gates"
            }
          >
            <Archive className="h-3.5 w-3.5 mr-1" />
            {includeArchived
              ? decisionView
                ? "Archived: on (not in this view)"
                : "Archived: on"
              : "Archived"}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={onToggleAutoRefresh}
            data-testid="gates-autorefresh-toggle"
            aria-pressed={autoRefresh}
            title={
              autoRefresh
                ? "Auto-refresh on (~45s) — click to pause"
                : "Auto-refresh paused — click to resume"
            }
          >
            {autoRefresh ? (
              <Pause className="h-3.5 w-3.5 mr-1" />
            ) : (
              <Play className="h-3.5 w-3.5 mr-1" />
            )}
            {autoRefresh ? "Auto" : "Paused"}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setRegisterOpen(true)}
            data-testid="gates-register-decision"
            data-ui-bridge-id="coord.gates-register-decision"
            title="Register a gate that waits for a person's decision on a work unit's phase"
          >
            <Plus className="h-3.5 w-3.5 mr-1" />
            Register decision gate
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setMaintenanceOpen((v) => !v)}
            data-testid="gates-maintenance"
            aria-expanded={maintenanceOpen}
            title="Maintenance: the land-backfill sweep and the shadow would-reap audit"
          >
            <Wrench className="h-3.5 w-3.5 mr-1" />
            Maintenance
          </Button>
          {(maintenanceOpen || wouldReap) && (
            <span
              className="flex items-center gap-2"
              data-testid="gates-maintenance-menu"
            >
              {/* Kept visible while ON, so an active filter can always be
                  turned off from where it shows. */}
              <Button
                variant="ghost"
                size="sm"
                onClick={onToggleWouldReap}
                data-testid="gates-would-reap-toggle"
                aria-pressed={wouldReap}
                disabled={decisionView}
                title={
                  decisionView
                    ? NOT_IN_DECISION_VIEW
                    : wouldReap
                      ? "Showing the SHADOW would-reap set — click to show all"
                      : "Show only the Tier-4 SHADOW would-be-reaped gates"
                }
              >
                <Skull className="h-3.5 w-3.5 mr-1" />
                {wouldReap
                  ? decisionView
                    ? "Would-reap: on (not in this view)"
                    : "Would-reap: on"
                  : "Would-reap"}
              </Button>
              {maintenanceOpen && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setSweepOpen(true)}
                  data-testid="gates-run-sweep"
                  title="Run the land-backfill gate-doctor sweep (dry-run first)"
                >
                  Run land-backfill sweep
                </Button>
              )}
            </span>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={onRefresh}
            disabled={refreshDisabled}
            data-testid="gates-refresh"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 mr-1 ${refreshing ? "animate-spin" : ""}`}
            />
            Refresh
          </Button>
        </div>
      </div>
      <RegisterDecisionGateDialog
        open={registerOpen}
        onOpenChange={setRegisterOpen}
        onRegistered={onRefresh}
      />
      <RunSweepDialog
        open={sweepOpen}
        onOpenChange={setSweepOpen}
        onCleared={onRefresh}
      />
    </>
  );
}
