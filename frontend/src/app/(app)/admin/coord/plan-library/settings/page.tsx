"use client";

/**
 * /admin/coord/plan-library/settings — the plan library's policy dials and
 * its model routing.
 *
 * Plan `2026-09-19-plan-library-cannot-answer-what-to-work-on-next` Phase 1
 * and Design decision 4b. Split from the browsing page by MUTATION FREQUENCY,
 * not by feature: these are the only controls over the plan corpus that
 * change what the fleet does, they are touched rarely, and they are
 * tenant-admin-gated on the backend (`require_coord_tenant_admin`, reflected
 * in the UI via `can_edit`). A stable, linkable URL of their own keeps them
 * out of the page an operator opens constantly just to find a plan
 * (`/admin/coord/plans`).
 *
 * Order: most likely to be changed first. Two scopes, and each says whose it
 * is: `ModelRoutingPanel` belongs to the operator's own plan library
 * (per personal organization); `CapturePolicyPanel` (`plan_capture`) and
 * `CitationBackfillPolicyPanel` (`citation_scope_backfill_write`) belong to
 * the project selected in the sidebar, which is named here because that is
 * where a change is written.
 *
 * R9: no page-level card and no `<h1>` — the coord layout owns both.
 */

import Link from "next/link";
import { RedactedText } from "@/components/presentation/RedactedText";
import { PROJECT_NAME_DESCRIPTOR } from "@/components/presentation/redaction";
import { useOptionalTenant } from "@/contexts/tenant-context";
import { CapturePolicyPanel } from "../_components/CapturePolicyPanel";
import { CitationBackfillPolicyPanel } from "../_components/CitationBackfillPolicyPanel";
import { ModelRoutingPanel } from "../_components/ModelRoutingPanel";

export default function PlanLibrarySettingsPage() {
  const tenant = useOptionalTenant();
  const projectId = tenant?.activeTenantId ?? null;
  const project = tenant?.tenants.find((t) => t.id === projectId)?.name;
  return (
    <div
      className="max-w-5xl space-y-6 p-3 sm:p-6"
      data-testid="plan-library-settings-page"
    >
      <div className="space-y-3">
        <div>
          <h2 className="text-sm font-semibold">
            For your own plan library, whichever project is selected
          </h2>
          <p className="text-xs text-muted-foreground">
            See the library itself:{" "}
            <Link
              href="/admin/coord/plans"
              className="underline"
              data-testid="plan-library-settings-plans-link"
            >
              Plans
            </Link>
            ,{" "}
            <Link
              href="/admin/coord/plan-library/artifacts"
              className="underline"
              data-testid="plan-library-settings-artifacts-link"
            >
              Artifact library
            </Link>
          </p>
        </div>
        <ModelRoutingPanel />
      </div>

      <div className="space-y-3">
        <h2
          className="text-sm font-semibold [overflow-wrap:anywhere]"
          data-testid="plan-library-settings-project"
        >
          {project ? (
            <>
              For the project{" "}
              <RedactedText
                text={project}
                repo={null}
                descriptor={PROJECT_NAME_DESCRIPTOR}
              />
            </>
          ) : (
            "For the selected project"
          )}
        </h2>
        {/* Keyed: another project is another setting, never a carried-over value. */}
        <CapturePolicyPanel
          key={`capture-${projectId}`}
          projectId={projectId}
        />
        <CitationBackfillPolicyPanel
          key={`records-${projectId}`}
          projectId={projectId}
        />
      </div>
    </div>
  );
}
