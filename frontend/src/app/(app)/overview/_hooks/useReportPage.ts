"use client";

/**
 * One report for its page: found by slug, then read with its served version
 * (so the narrative's save names the version it was built on), and its view
 * (the stops, in time order) read beside it for the blocks.
 *
 * "No such report" and "could not be read" are different answers: a missing
 * report is a 404 or a list the store answered whole, a failure is anything
 * else, and neither is ever shown as the other.
 */

import { useCallback, useEffect, useState } from "react";
import { fetchReportView } from "@/components/overview/editing/api";
import {
  useResourceList,
  useResourceRecord,
} from "@/components/overview/editing/useResource";
import { slugify } from "@/components/overview/wiki-links";
import type { ReportView } from "@/components/overview/blocks/ReportContext";
import type { ReportRecord } from "../_lib/reports";

export type ReportPageState =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "missing" }
  /** The report exists but is not shared with this reader. */
  | { state: "not-shared" }
  | { state: "ready"; report: ReportRecord };

export function useReportPage(
  slug: string,
  { hold, reloadKey }: { hold: boolean; reloadKey: unknown }
) {
  const wanted = slugify(slug);
  // Never ask for the unfiltered list: an empty slug filter would read as all.
  const found = useResourceList<ReportRecord>("reports", {
    params: { slug: wanted || "-" },
    hold: hold || !wanted,
    reloadKey,
  });
  const match =
    found.list.state === "ready"
      ? (found.list.items.find((r) => r.slug === wanted) ?? null)
      : null;
  const record = useResourceRecord<ReportRecord>("reports", match?.id ?? null, {
    hold,
    reloadKey,
  });

  let state: ReportPageState;
  if (!wanted) state = { state: "missing" };
  else if (found.list.state === "loading") state = { state: "loading" };
  else if (found.list.state === "error")
    state = { state: "error", message: found.list.message };
  else if (!match) {
    // The store answered but could not see its data: "none" would be a guess.
    // And a report withheld from this reader exists: it is not "no such".
    if (found.list.degraded)
      state = { state: "error", message: found.list.degraded };
    else if (found.list.withheld) state = { state: "not-shared" };
    else state = { state: "missing" };
  } else if (
    record.record.state === "loading" ||
    (record.record.state === "ready" && record.record.item.id !== match.id)
  ) {
    // Still the previous report's record for one render after a slug change.
    state = { state: "loading" };
  } else if (record.record.state === "error") {
    state =
      record.record.status === 404
        ? { state: "missing" }
        : { state: "error", message: record.record.message };
  } else state = { state: "ready", report: record.record.item };

  const reloadList = found.reload;
  const reloadRecord = record.reload;
  const reload = useCallback(() => {
    reloadList();
    reloadRecord();
  }, [reloadList, reloadRecord]);

  return { state, update: record.update, replace: record.replace, reload };
}

export type ReportViewState =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; view: ReportView };

/**
 * The report's view for the blocks, as the page owns it. A refresh keeps the
 * last view until the new one lands (so the page does not flash); a refresh
 * that FAILS is an error, never the last view, which would show a stop
 * somebody has since withdrawn. `retry` reads again and settles once it has.
 */
export function useReportView(
  reportId: string | null,
  { hold, refreshKey }: { hold: boolean; refreshKey: unknown }
) {
  const [held, setHeld] = useState<{
    id: string;
    result: ReportViewState;
  } | null>(null);
  useEffect(() => {
    if (hold || reportId === null) return;
    let live = true;
    fetchReportView<ReportView>(reportId).then(
      (view) =>
        live && setHeld({ id: reportId, result: { state: "ready", view } }),
      (err: unknown) =>
        live &&
        setHeld({
          id: reportId,
          result: {
            state: "error",
            message: err instanceof Error ? err.message : String(err),
          },
        })
    );
    return () => {
      live = false;
    };
  }, [reportId, hold, refreshKey]);
  const retry = useCallback(async () => {
    if (reportId === null) return;
    try {
      const view = await fetchReportView<ReportView>(reportId);
      setHeld({ id: reportId, result: { state: "ready", view } });
    } catch (err) {
      setHeld({
        id: reportId,
        result: {
          state: "error",
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }, [reportId]);
  const state: ReportViewState =
    held && held.id === reportId ? held.result : { state: "loading" };
  return { state, retry };
}
