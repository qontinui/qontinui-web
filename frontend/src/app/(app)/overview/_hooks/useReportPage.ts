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
    state = found.list.degraded
      ? { state: "error", message: found.list.degraded }
      : { state: "missing" };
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

/**
 * The report's view for the blocks. A refresh keeps the last view until the
 * new one lands (so the page does not flash), and drops it when the new read
 * fails: a stale view would show a stop somebody has since withdrawn.
 * `null` hands the blocks to the provider's own load, which says what failed.
 */
export function useReportView(
  reportId: string | null,
  { hold, refreshKey }: { hold: boolean; refreshKey: unknown }
): ReportView | null {
  const [view, setView] = useState<{ id: string; view: ReportView } | null>(
    null
  );
  useEffect(() => {
    if (hold || reportId === null) return;
    let live = true;
    fetchReportView<ReportView>(reportId).then(
      (next) => live && setView({ id: reportId, view: next }),
      () => live && setView(null)
    );
    return () => {
      live = false;
    };
  }, [reportId, hold, refreshKey]);
  return view && view.id === reportId ? view.view : null;
}
