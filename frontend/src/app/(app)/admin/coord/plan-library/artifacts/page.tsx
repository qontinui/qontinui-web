"use client";

/**
 * /admin/coord/plan-library/artifacts — every captured artifact KIND.
 *
 * Plan `2026-09-19-plan-library-cannot-answer-what-to-work-on-next` folded the
 * plan-library browsing page into `/admin/coord/plans`, which reads
 * `kind = 'plan'` only. Prompts, findings reports, handoffs and the other
 * kinds the fleet captures into `agent.work_artifacts` would then have had no
 * browsable surface at all; this page is that surface — the all-kinds list
 * with its kind / status / repo facets and full-text search, opening each
 * document in place (`PlanLibraryList`).
 *
 * This store is a captured index, **not a backup**: nothing here restores a
 * file, and a document deleted on disk keeps its history here.
 *
 * R9: no page-level card and no `<h1>` — the coord layout owns both.
 */

import Link from "next/link";
import { HealthStrip } from "@/components/console";
import { PlanLibraryList } from "../_components/PlanLibraryList";
import { LatestReports } from "../_components/LatestReports";
import { describeReports } from "../_components/regularReports";
import { useLatestReports } from "../_hooks/useLatestReports";

export default function PlanLibraryArtifactsPage() {
  const reports = useLatestReports();
  const health = describeReports(reports.readings, Date.now());
  return (
    <div
      className="p-3 sm:p-6 space-y-4"
      data-testid="plan-library-artifacts-page"
    >
      <HealthStrip
        level={health.level}
        headline={health.headline}
        detail={
          <>
            Plans are on{" "}
            <Link
              href="/admin/coord/plans"
              className="underline"
              data-testid="plan-library-artifacts-plans-link"
            >
              Plans
            </Link>
            ; what is collected is set in{" "}
            <Link
              href="/admin/coord/plan-library/settings"
              className="underline"
              data-testid="plan-library-artifacts-settings-link"
            >
              Plan library settings
            </Link>
            .
          </>
        }
        data-testid="plan-library-artifacts-health"
      />
      <PlanLibraryList between={<LatestReports reports={reports} />} />
    </div>
  );
}
