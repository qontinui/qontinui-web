"use client";

/**
 * Project Overview — Summary. What the project is, what it is working
 * towards, how success is measured, who it is for, and how its work is
 * progressing (plan `2026-09-19-project-overview-for-business-leaders`,
 * Phase 1).
 *
 * The prose comes from the project's intent documents; the progress column
 * from its work units, and — under it — "Can I trust 'done'?" from coord's
 * independent-verification metrics (plan
 * `2026-09-20-trust-calibration-and-independent-verification-coverage-are-measured-continuously`,
 * Phase 5). The prose is editable in place, through the overview's
 * authoring contract (plan `2026-09-20-overview-authoring-layer`, Phase 1),
 * by whoever the server says may edit it for THIS project.
 */

import { Skeleton } from "@/components/ui/skeleton";
import { LoadFailure } from "@/components/overview/LoadFailure";
import { useCanEdit } from "@/components/overview/editing/permissions";
import { useAuth } from "@/contexts/auth-context";
import { useTenant } from "@/contexts/tenant-context";
import { DomainCostSection } from "./_components/DomainCostSection";
import { IntentSection } from "./_components/IntentSection";
import { useDomainCost } from "./_hooks/useDomainCost";
import { ProgressPanel } from "./_components/ProgressPanel";
import { TrustTile } from "./_components/TrustTile";
import { INTENT_RESOURCE, useSummaryData } from "./_hooks/useSummaryData";
import { SUMMARY_INTENT_KINDS } from "./_lib/intent";
import { summaryMetricsOf, useObjectives } from "./_hooks/useObjectives";

function ProseSkeleton() {
  return (
    <div className="space-y-3" aria-hidden>
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-11/12" />
      <Skeleton className="h-4 w-4/5" />
    </div>
  );
}

export default function OverviewSummaryPage() {
  const { user } = useAuth();
  // The served permission for the project on screen — not `isCoordAdmin`,
  // which is a union across every project the viewer belongs to.
  const canEdit = useCanEdit(INTENT_RESOURCE);
  const {
    activeTenantId,
    loading: tenantsLoading,
    error: tenantsError,
  } = useTenant();
  const { intent, progress, saveBody, move, setVisibility, createDocument } =
    useSummaryData(activeTenantId, tenantsLoading || tenantsError !== null);
  // The domain cost ledger — the measurement of the direction the Intent
  // sections state (plan
  // `2026-09-20-the-second-ratchet-domain-is-operations-and-its-cost-is-compared-to-the-first`
  // Phase 8). Its own read, held on the same project gate as the intent read.
  const domainCost = useDomainCost(
    activeTenantId,
    tenantsLoading || tenantsError !== null,
    tenantsError
  );
  const actions = {
    canEdit,
    projectId: activeTenantId,
    viewerId: user?.id != null ? String(user.id) : null,
    saveBody,
    move,
    setVisibility,
    createDocument,
  };
  // Read beside the Summary's own: the compact metric list's tallies and
  // which documents are void (plan `2026-10-06-overview-objectives-view` D1).
  const { objectives } = useObjectives(
    activeTenantId,
    tenantsLoading || tenantsError !== null
  );

  // Without the project list the page cannot say whose figures it would be
  // showing, so it shows none rather than an unnamed project's.
  if (tenantsError) {
    return (
      <div className="max-w-[42rem]" data-ui-bridge-id="overview.summary">
        <LoadFailure
          what="the list of projects"
          message={tenantsError}
          uiBridgeId="overview.summary.tenants.error"
        />
      </div>
    );
  }

  return (
    <div
      className="grid gap-x-16 gap-y-12 lg:grid-cols-[minmax(0,42rem)_18rem]"
      data-ui-bridge-id="overview.summary"
    >
      <div
        className="min-w-0 space-y-12"
        aria-busy={intent.state === "loading"}
      >
        {intent.state === "loading" && (
          <>
            <ProseSkeleton />
            <ProseSkeleton />
          </>
        )}
        {intent.state === "error" && (
          <LoadFailure
            what="the project's description"
            message={intent.message}
            uiBridgeId="overview.summary.intent.error"
          />
        )}
        {intent.state === "ready" && (
          <>
            {intent.degraded ? (
              // Coord answered but cannot see its document store: an empty
              // list here means "cannot see", so no section may claim that
              // nothing has been written.
              <div
                role="status"
                className="border-l-2 border-border pl-4"
                data-ui-bridge-id="overview.summary.degraded"
              >
                <p className="text-[15px] leading-relaxed text-foreground">
                  The project&rsquo;s description can&rsquo;t be read right now.
                </p>
                <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                  It may well exist; the service that stores it isn&rsquo;t
                  ready yet. Try again later.
                </p>
                <details className="mt-2 text-xs text-muted-foreground">
                  <summary className="inline-block cursor-pointer select-none rounded-sm py-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    Technical details
                  </summary>
                  <p className="mt-1 break-all font-mono">{intent.degraded}</p>
                </details>
              </div>
            ) : (
              <>
                {intent.withheld && (
                  // The server left out documents not shared with this
                  // reader. Said once, with no count and no titles, so the
                  // shorter page is not read as everything there is.
                  <p
                    role="status"
                    className="border-l-2 border-border pl-4 text-[15px] leading-relaxed text-muted-foreground"
                    data-ui-bridge-id="overview.summary.withheld"
                  >
                    Some documents are not shared with you.
                  </p>
                )}
                {SUMMARY_INTENT_KINDS.map((kind) => (
                  <IntentSection
                    key={kind}
                    kind={kind}
                    entries={intent.entries.filter((e) => e.kind === kind)}
                    actions={actions}
                    withheld={intent.withheld}
                    metricStatus={
                      kind === "success_metric"
                        ? summaryMetricsOf(objectives)
                        : undefined
                    }
                  />
                ))}
              </>
            )}
          </>
        )}
        {/* Outside the intent read's states on purpose: the ledger is its
            own read, and neither may hide the other. */}
        <DomainCostSection read={domainCost} />
      </div>

      <aside
        aria-labelledby="overview-progress-heading"
        className="lg:border-l lg:border-border lg:pl-10"
        aria-busy={progress.state === "loading"}
      >
        <h2
          id="overview-progress-heading"
          className="mb-5 font-[family-name:var(--font-overview-serif)] text-[1.625rem] leading-snug text-foreground"
        >
          Progress
        </h2>
        {progress.state === "loading" && (
          <div className="space-y-3" aria-hidden>
            <Skeleton className="h-12 w-28" />
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        )}
        {progress.state === "error" && (
          <LoadFailure
            what="the project's progress"
            message={progress.message}
            uiBridgeId="overview.summary.progress.error"
          />
        )}
        {progress.state === "ready" && (
          <ProgressPanel reading={progress.reading} />
        )}
        <TrustTile
          tenantId={activeTenantId}
          hold={tenantsLoading}
          tenantError={tenantsError}
        />
      </aside>
    </div>
  );
}
