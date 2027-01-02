"use client";

import { useEffect, useState } from "react";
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
  | { state: "loaded"; detail: WorkArtifactDetail };

/** The document of a plan: by its id where that is known, else by the name. */
export function usePlanDocument({
  artifactId,
  slug,
}: {
  artifactId: string | null;
  slug: string;
}): DocumentReading {
  const [reading, setReading] = useState<DocumentReading>({ state: "pending" });
  useEffect(() => {
    let live = true;
    setReading({ state: "pending" });
    void (async () => {
      try {
        let id = artifactId;
        // A document is tied to its unit by `work_unit_slug`, which may differ
        // from the document's own name; only then by the name.
        for (const key of ["work_unit_slug", "slug"]) {
          if (id !== null) break;
          const qs = new URLSearchParams({
            kind: "plan",
            [key]: slug,
            limit: "1",
          });
          const found = await httpClient.get<WorkArtifactListResponse>(
            `${LIBRARY_API}?${qs}`
          );
          id = found.items[0]?.id ?? null;
        }
        if (id === null) {
          if (live) setReading({ state: "none" });
          return;
        }
        const detail = await httpClient.get<WorkArtifactDetail>(
          `/api/v1/plan-library/${encodeURIComponent(id)}`
        );
        if (live) setReading({ state: "loaded", detail });
      } catch {
        if (live) setReading({ state: "failed" });
      }
    })();
    return () => {
      live = false;
    };
  }, [artifactId, slug]);
  return reading;
}
