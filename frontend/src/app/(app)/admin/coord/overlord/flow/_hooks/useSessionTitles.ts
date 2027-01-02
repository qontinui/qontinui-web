"use client";

import { useCallback } from "react";
import { useSubprojectsBySessions } from "@/components/admin/coord/subprojects/SubprojectChip";

/**
 * The titles that the Activity page shows for sessions, too, by their ids; null
 * for a session that has none, or whose title is not read. Every new array is a
 * read: memoize it.
 */
export function useSessionTitles(
  sessionIds: ReadonlyArray<string | null>
): (sessionId: string | null) => string | null {
  const { chipOf } = useSubprojectsBySessions(sessionIds);
  return useCallback(
    (sessionId) => {
      const known = chipOf(sessionId);
      return known.kind === "member" ? known.title : null;
    },
    [chipOf]
  );
}
