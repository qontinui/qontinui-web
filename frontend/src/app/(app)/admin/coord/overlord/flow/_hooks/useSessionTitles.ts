"use client";

import { useCallback } from "react";
import { useSubprojectsBySessions } from "@/components/admin/coord/subprojects/SubprojectChip";
import { fetchSubprojectsBySessions } from "@/lib/api/operations/coordSubprojects";
import { pinned, type HttpOptions } from "@/services/http-client";
import { useProject } from "../../_shared/useProject";

/**
 * The titles that the Activity page shows for sessions, too, by their ids; null
 * for a session that has none, or whose title is not read. Every new array is a
 * read: memoize it.
 */
export function useSessionTitles(
  sessionIds: ReadonlyArray<string | null>
): (sessionId: string | null) => string | null {
  const { pin } = useProject();
  const inProject = useCallback(
    (ids: readonly string[], options?: HttpOptions) =>
      fetchSubprojectsBySessions(ids, { ...options, ...pinned(pin) }),
    [pin]
  );
  const { chipOf } = useSubprojectsBySessions(sessionIds, inProject);
  return useCallback(
    (sessionId) => {
      const known = chipOf(sessionId);
      return known.kind === "member" ? known.title : null;
    },
    [chipOf]
  );
}
