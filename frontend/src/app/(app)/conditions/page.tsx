"use client";

/**
 * /conditions — regression tests as condition groups.
 *
 * The page keeps check results beside CI rather than repeating it: CI checks
 * the code, and this page keeps what ran, when and against which build. Each
 * group has a kind — `ingested-spec` (a product repo's acceptance criteria,
 * read from its CI job log), `deployed-watch` (checks of a deployed target)
 * or `judged` (natural-language conditions an AI agent judges, which are
 * uncalibrated and gate nothing). Judged groups are authored here; ingested
 * groups are read-only. Data is served by the backend proxy at
 * `/api/v1/conditions/*`. The page's audience derivation is
 * `frontend/specs/pages/conditions/notes.md` (plan
 * `2026-11-26-acceptance-results-are-not-kept-and-the-regression-tests-page-has-no-role-beside-ci`
 * Phase 14).
 *
 * A regular `(app)` page (not an admin/coord surface): it talks only to the
 * always-registered `httpClient`, so it mounts for any tenant member.
 */

import { ListChecks } from "lucide-react";
import { GroupList } from "./_components/GroupList";
import { useActiveProjectName } from "./_hooks/useActiveProjectName";

export default function ConditionsPage() {
  // Groups belong to ONE project (the sidebar selection), so the page says
  // which. No name is shown while it is unknown — never a raw id.
  const projectName = useActiveProjectName();
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-5xl space-y-6 p-6">
        <div className="flex items-start gap-3">
          <ListChecks className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
          <div>
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <h1 className="text-lg font-semibold">Regression Tests</h1>
              {projectName && (
                <span
                  className="inline-flex items-center rounded bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground"
                  data-testid="conditions-project"
                  title="Regression tests belong to the project selected in the sidebar"
                >
                  Project: {projectName}
                </span>
              )}
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              CI checks the code. This page keeps what ran, when and against
              which build: the product’s CI acceptance checks, checks of the
              deployed site, and judged checks an AI agent runs against a target
              URL. Judged checks are uncalibrated and gate nothing.
            </p>
          </div>
        </div>

        <GroupList />
      </div>
    </div>
  );
}
