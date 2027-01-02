"use client";

/**
 * The newest edition of each regular report, read by its fixed name, and the
 * dated ones before it, read only when asked for.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { httpClient } from "@/services/service-factory";
import type {
  WorkArtifactDetail,
  WorkArtifactListResponse,
  WorkArtifactSummary,
} from "../types";
import {
  REGULAR_REPORTS,
  type RegularReport,
} from "../_components/regularReports";

const API = "/api/v1/plan-library";
/** The list route's own maximum page. */
const EARLIER_LIMIT = 200;

export type LatestReading =
  | { state: "pending" }
  | { state: "failed" }
  /** The library answered: nothing has this name. */
  | { state: "none" }
  /** `body` is null while it is read, and `undefined` when it was not read.
   *  Without it the day the text was written is not known either. */
  | {
      state: "found";
      artifact: WorkArtifactSummary;
      body: string | null | undefined;
    };

async function readList(
  params: Record<string, string>
): Promise<WorkArtifactListResponse> {
  const data = await httpClient.get<WorkArtifactListResponse>(
    `${API}?${new URLSearchParams({ kind: "investigation_report", ...params })}`
  );
  // An answer without rows is not "none".
  if (!Array.isArray(data.items)) throw new Error("no list in the answer");
  return data;
}

function newestWritten(items: WorkArtifactSummary[]) {
  return [...items].sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
}

/**
 * When the text was written. `updated_at` also moves when somebody confirms or
 * corrects the type, which must not make a late report look new.
 */
function textWrittenAt(
  detail: WorkArtifactDetail,
  listed: WorkArtifactSummary
): string {
  return (
    detail.versions?.find((v) => v.version_number === detail.current_version)
      ?.created_at ?? listed.updated_at
  );
}

export function useLatestReports() {
  const [readings, setReadings] = useState<LatestReading[]>(() =>
    REGULAR_REPORTS.map(() => ({ state: "pending" }))
  );
  /** Newest read wins, one counter for each report. */
  const ticket = useRef<number[]>(REGULAR_REPORTS.map(() => 0));

  const read = useCallback(async (index: number) => {
    const report = REGULAR_REPORTS[index];
    if (report === undefined) return;
    const mine = (ticket.current[index] ?? 0) + 1;
    ticket.current[index] = mine;
    const put = (next: LatestReading) => {
      if (ticket.current[index] !== mine) return;
      setReadings((was) =>
        was.map((r, i) =>
          i !== index
            ? r
            : // Reading again must not close a document that is open, even one
              // whose kind was just corrected away from "report".
              next.state !== "found" && r.state === "found"
              ? r
              : next.state === "found" &&
                  typeof next.body !== "string" &&
                  r.state === "found" &&
                  r.artifact.content_sha256 === next.artifact.content_sha256
                ? // The same text: what is known of it still holds.
                  {
                    ...next,
                    artifact: {
                      ...next.artifact,
                      updated_at: r.artifact.updated_at,
                    },
                    body: r.body,
                  }
                : next
        )
      );
    };
    put({ state: "pending" });
    let artifact: WorkArtifactSummary | undefined;
    try {
      artifact = newestWritten((await readList({ slug: report.slug })).items);
    } catch {
      put({ state: "failed" });
      return;
    }
    if (artifact === undefined) {
      put({ state: "none" });
      return;
    }
    put({ state: "found", artifact, body: null });
    try {
      const detail = await httpClient.get<WorkArtifactDetail>(
        `${API}/${encodeURIComponent(artifact.id)}`
      );
      put({
        state: "found",
        artifact: { ...artifact, updated_at: textWrittenAt(detail, artifact) },
        body: detail.body,
      });
    } catch {
      put({ state: "found", artifact, body: undefined });
    }
  }, []);

  const readAll = useCallback(
    () => Promise.all(REGULAR_REPORTS.map((_, i) => read(i))),
    [read]
  );

  useEffect(() => {
    void readAll();
    const tickets = ticket.current;
    return () => tickets.forEach((n, i) => (tickets[i] = n + 1));
  }, [readAll]);

  return { readings, read, readAll };
}

export type EarlierReading =
  | { state: "pending" }
  | { state: "failed" }
  | {
      state: "loaded";
      items: WorkArtifactSummary[];
      /** More documents share the folder than one page holds. */
      truncated: boolean;
    };

/** The dated copies before `latest`, newest first. */
export function useEarlierReports(
  report: RegularReport,
  latest: WorkArtifactSummary
) {
  const [reading, setReading] = useState<EarlierReading>({ state: "pending" });
  const ticket = useRef(0);
  const { source_repo: folder, content_sha256: sha } = latest;

  const read = useCallback(async () => {
    const mine = ++ticket.current;
    setReading({ state: "pending" });
    try {
      const data = await readList({
        ...(folder ? { repo: folder } : {}),
        limit: String(EARLIER_LIMIT),
      });
      if (ticket.current !== mine) return;
      setReading({
        state: "loaded",
        // The fixed name holds a copy of the newest dated one.
        items: data.items
          .filter((a) => report.dated.test(a.slug) && a.content_sha256 !== sha)
          .sort((a, b) => b.slug.localeCompare(a.slug)),
        truncated: data.truncated !== false,
      });
    } catch {
      if (ticket.current === mine) setReading({ state: "failed" });
    }
  }, [report, folder, sha]);

  useEffect(() => {
    void read();
    return () => {
      ticket.current += 1;
    };
  }, [read]);

  return { reading, retry: read };
}
