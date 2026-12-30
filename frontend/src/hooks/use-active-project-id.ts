import { useSearchParams } from "next/navigation";

import { useAutomation } from "@/contexts/automation-context";

/**
 * The project a page is about: that of its address (`?project=`), else the one
 * chosen last, else `null`. The address wins, because a link must show what it
 * names. `RequireProject` goes by the same rule, so a page behind it that asks
 * here shows the project the gate let through.
 */
export function useActiveProjectId(): string | null {
  // `null` while the server renders.
  const searchParams = useSearchParams();
  const { projectId: chosenLast } = useAutomation();
  return searchParams?.get("project") || chosenLast || null;
}

/** An address without a query, for the same project as the page it stands on. */
export function withProject(path: string, projectId: string | null): string {
  return projectId === null
    ? path
    : `${path}?project=${encodeURIComponent(projectId)}`;
}
