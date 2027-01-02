"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { httpClient } from "@/services/service-factory";
import type {
  WorkArtifactDetail,
  WorkArtifactListResponse,
} from "../plan-library/types";
import { LIBRARY_API } from "./usePlanList";

export type DocumentReading =
  | { state: "pending" }
  | { state: "failed" }
  | { state: "none" }
  | {
      state: "loaded";
      detail: WorkArtifactDetail;
      /** The newest try failed: this is the text that was read before. */
      late: boolean;
    };

/** The document of a plan: by its id where that is known, else by the name.
 *  A refresh that fails keeps the text that was read before. */
export function usePlanDocument({
  artifactId,
  slug,
}: {
  artifactId: string | null;
  slug: string;
}): DocumentReading & { refresh(): Promise<void> } {
  const [reading, setReading] = useState<DocumentReading>({ state: "pending" });
  const readNow = useCallback(
    async (isWanted: () => boolean) => {
      const settle = (next: DocumentReading) => {
        if (!isWanted()) return;
        setReading((last) =>
          next.state === "failed" && last.state === "loaded"
            ? { ...last, late: true }
            : next
        );
      };
      try {
        let id = artifactId;
        // A document is tied to its unit by `work_unit_slug`, which may differ
        // from the document's own name; only then by the name.
        for (const key of ["work_unit_slug", "slug"]) {
          if (id !== null) break;
          const qs = new URLSearchParams({
            kind: "plan",
            [key]: slug,
            limit: key === "slug" ? "20" : "1",
          });
          const found = await httpClient.get<WorkArtifactListResponse>(
            `${LIBRARY_API}?${qs}`
          );
          // Nobody waits for the rest once the page was left.
          if (!isWanted()) return;
          // A document that only has the name can belong to another plan.
          const own = found.items.find(
            (d) =>
              key === "work_unit_slug" || (d.work_unit_slug ?? slug) === slug
          );
          id = own?.id ?? null;
        }
        if (id === null) return settle({ state: "none" });
        const detail = await httpClient.get<WorkArtifactDetail>(
          `/api/v1/plan-library/${encodeURIComponent(id)}`
        );
        settle({ state: "loaded", detail, late: false });
      } catch {
        settle({ state: "failed" });
      }
    },
    [artifactId, slug]
  );
  const live = useRef<symbol | null>(null);
  const start = useCallback(() => {
    const mine = Symbol("read");
    live.current = mine;
    return readNow(() => live.current === mine);
  }, [readNow]);
  useEffect(() => {
    setReading({ state: "pending" });
    void start();
    return () => {
      live.current = null;
    };
  }, [start]);
  return { ...reading, refresh: start };
}
