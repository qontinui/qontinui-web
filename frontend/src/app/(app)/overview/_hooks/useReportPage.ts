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

import { useCallback, useEffect, useRef } from "react";
import { fetchReportView } from "@/components/overview/editing/api";
import {
  useResourceList,
  useResourceRecord,
} from "@/components/overview/editing/useResource";
import {
  useOverviewPin,
  usePinnedState,
} from "@/components/overview/view-context";
import { slugify } from "@/components/overview/wiki-links";
import {
  failureOf,
  type ReportFailure,
  type ReportView,
} from "@/components/overview/blocks/ReportContext";
import type { ReportRecord } from "../_lib/reports";

export type ReportPageState =
  | { state: "loading" }
  | { state: "error"; message: string; status: number | null }
  | { state: "missing" }
  /** The list says it left something out for this reader: whether that is a
   *  report at this address is not known, so neither answer is given. */
  | { state: "not-shared" }
  /** The project's reports are refused to this reader as a whole, before any
   *  one is looked up: whether this one exists is not said. */
  | { state: "none-shared" }
  | { state: "ready"; report: ReportRecord };

/** The server's reason when a project's reports are not shared with the
 *  caller (`NOT_SHARED_WITH_YOU` in `backend/app/overview/permissions.py`). */
export const NOT_SHARED = "not_shared_with_you";

/** The route's slug as text: `useParams` hands it percent-encoded. Decoded
 *  defensively, since a slug never contains `%`. */
function segment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** A failed read of the record itself. */
function failedRead(failure: {
  message: string;
  status: number | null;
  code: string | null;
}): ReportPageState {
  if (failure.code === NOT_SHARED) return { state: "none-shared" };
  if (failure.status === 404) return { state: "missing" };
  return { state: "error", message: failure.message, status: failure.status };
}

export function useReportPage(
  slug: string,
  { hold, reloadKey }: { hold: boolean; reloadKey: unknown }
) {
  const wanted = slugify(segment(slug));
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
    state =
      found.list.code === NOT_SHARED
        ? { state: "none-shared" }
        : {
            state: "error",
            message: found.list.message,
            status: found.list.status,
          };
  else if (!match) {
    // The store answered but could not see its data: "none" would be a guess.
    // And a list with something withheld can't say there is "no such" report.
    if (found.list.degraded)
      state = { state: "error", message: found.list.degraded, status: null };
    else if (found.list.withheld) state = { state: "not-shared" };
    else state = { state: "missing" };
  } else if (
    record.record.state === "loading" ||
    (record.record.state === "ready" && record.record.item.id !== match.id)
  ) {
    // Still the previous report's record for one render after a slug change.
    state = { state: "loading" };
  } else if (record.record.state === "error") {
    state = failedRead(record.record);
  } else state = { state: "ready", report: record.record.item };

  return { state, update: record.update, replace: record.replace };
}

export type ReportViewState =
  | { state: "loading" }
  | ReportFailure
  | { state: "ready"; view: ReportView };

/**
 * The report's view for the blocks, as the page owns it. A refresh keeps the
 * last view until the new one lands (so the page does not flash); a refresh
 * that FAILS is an error, never the last view, which would show a stop
 * somebody has since withdrawn. `retry` reads again and settles once it has.
 * Read from the project the view pins; a new pin starts over.
 */
export function useReportView(
  reportId: string | null,
  { hold, refreshKey }: { hold: boolean; refreshKey: unknown }
) {
  const pin = useOverviewPin();
  const [held, setHeld] = usePinnedState<{
    id: string;
    result: ReportViewState;
  } | null>(pin, null);
  // Which read is the latest: an answer to an earlier one, however late it
  // lands, never replaces what a later read showed.
  const latest = useRef(0);
  const read = useCallback(
    async (id: string) => {
      const request = (latest.current += 1);
      let result: ReportViewState;
      try {
        const view = await fetchReportView<ReportView>(id, { pin });
        result = { state: "ready", view };
      } catch (err) {
        result = failureOf(err);
      }
      if (request === latest.current) setHeld({ id, result });
    },
    [pin, setHeld]
  );
  useEffect(() => {
    if (hold || reportId === null) return;
    void read(reportId);
  }, [reportId, hold, refreshKey, read]);
  const retry = useCallback(async () => {
    if (reportId !== null) await read(reportId);
  }, [reportId, read]);
  const state: ReportViewState =
    held && held.id === reportId ? held.result : { state: "loading" };
  return { state, retry };
}
