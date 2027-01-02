"use client";

import { useRequiredPageWriteGuard } from "../../prompt-documents/_hooks/usePageWriteGuardContext";

/** Why a page that has no project shows nothing. */
export const NO_PROJECT =
  "This page does not know which project to read. Select a project, or reload the page.";

/** The project that the page reads, and whether it is known who reads. */
export function useProject() {
  const { pin, tenantContext } = useRequiredPageWriteGuard();
  const loading = tenantContext?.loading ?? false;
  return {
    /** Undefined while the page has no project. */
    pin,
    /** There is none, and none is on its way. */
    noProject: pin === undefined && !loading,
    /**
     * Whether you may change something is known once your projects are read. Lines
     * shown before that would show a member buttons for an instant.
     */
    readerKnown: !loading || (tenantContext?.tenants.length ?? 0) > 0,
  };
}
