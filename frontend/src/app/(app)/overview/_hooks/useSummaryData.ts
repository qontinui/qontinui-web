"use client";

/**
 * Everything the Summary page reads and writes:
 *
 * - the project's intent documents, through the overview's `intent-documents`
 *   resource (plan `2026-09-20-overview-authoring-layer`) — readable by any
 *   member, writable by whoever the server says may, with version checks and
 *   a change log on every save;
 * - its progress: the counts from coord's project-state door
 *   (`/api/v1/operations/project-state`, `on_track.totals` — the one
 *   definition of the count the operator's console shares), and the recently
 *   finished list from a read of shipped work units
 *   (`/api/v1/operations/plans?status=shipped`).
 *
 * Each source reports `loading`, `error` or data on its own, so one failing
 * never blanks the other, and neither failure is shown as an empty project.
 */

import { useCallback, useEffect, useMemo } from "react";
import { fetchPlans, planRowsOf } from "@/lib/api/operations/coordPlans";
import {
  PROJECT_STATE_ONE_SHOT_OPTIONS,
  fetchProjectState,
} from "@/lib/api/operations/projectState";
import { SHEPHERD_SLUG_PREFIX } from "@/app/(app)/admin/coord/work-units/plansHealth";
import type { RequestOptions } from "@/components/overview/editing/api";
import {
  useResourceList,
  type SaveResult,
} from "@/components/overview/editing/useResource";
import {
  useOverviewPin,
  usePinnedState,
} from "@/components/overview/view-context";
import { pinned } from "@/services/http-client";
import {
  SUMMARY_INTENT_KINDS,
  positionsAfterMove,
  sortIntentEntries,
  toIntentEntry,
  type IntentDocument,
  type IntentEntry,
  type SummaryIntentKind,
  type Visibility,
} from "../_lib/intent";
import {
  parseProjectState,
  type ProjectStateView,
} from "@/components/admin/coord/coordHomeStatus";
import {
  progressFromOnTrack,
  recentlyFinishedFrom,
  type ProgressReading,
  type RecentlyFinished,
} from "../_lib/progress";

export const INTENT_RESOURCE = "intent_documents";
const INTENT_PATH = "intent-documents";

/**
 * Page size of the shipped-units read behind "Recently finished". A full page
 * marks the list partial; it no longer bounds any count.
 */
export const FINISHED_FETCH_LIMIT = 500;

export type Loadable<T> =
  | { state: "loading" }
  | { state: "error"; message: string }
  | ({ state: "ready" } & T);

export interface IntentData {
  entries: IntentEntry[];
  /**
   * Coord answered but cannot see its document store yet. An empty list
   * then means "cannot see", not "nothing written".
   */
  degraded: string | null;
  /**
   * The server left out documents that are not shared with this reader (a
   * member without a team role). The page says so, with no count and no
   * titles, so a shorter list is never read as "that is all there is".
   */
  withheld: boolean;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function loadRecentlyFinished({
  pin,
}: RequestOptions): Promise<RecentlyFinished | null> {
  const qs = new URLSearchParams({
    status: "shipped",
    order: "updated_desc",
    limit: String(FINISHED_FETCH_LIMIT),
    exclude_slug_prefix: SHEPHERD_SLUG_PREFIX,
  });
  try {
    const body = await fetchPlans(qs, pinned(pin));
    // `planRowsOf` reads a body that carries neither row key as no rows, but
    // this list must tell "could not be read" from "nothing finished": a body
    // with no row key is the first, never the second.
    if ((body.work_units ?? body.plans ?? null) === null) return null;
    return recentlyFinishedFrom(planRowsOf(body), {
      fetchLimit: FINISHED_FETCH_LIMIT,
    });
  } catch {
    // The list is secondary: its failure must not take the counts down with
    // it, and is shown as "could not be loaded", never as "nothing finished".
    return null;
  }
}

/**
 * The counts come from the project-state door. A door that answers with a
 * body that is not a project state is an error, not an empty project.
 *
 * One-shot options: the door can take up to coord's 25 s budget, so a `504`
 * here is never retried — `httpClient`'s default would ask a coord that is
 * already slow up to four more times (see `projectState.ts`).
 */
async function readProjectState({
  pin,
}: RequestOptions): Promise<ProjectStateView> {
  const view = parseProjectState(
    await fetchProjectState({
      ...PROJECT_STATE_ONE_SHOT_OPTIONS,
      ...pinned(pin),
    })
  );
  if (!view) throw new Error("the progress answer was not readable");
  return view;
}

async function loadProgress(opts: RequestOptions): Promise<ProgressReading> {
  const [view, finished] = await Promise.all([
    readProjectState(opts),
    loadRecentlyFinished(opts),
  ]);
  return progressFromOnTrack(view.onTrack, finished);
}

/**
 * The work counts alone — the same read, the same buckets — with when coord
 * produced them. The `overview-kpi` work figures read through this, so a
 * figure on a document and the Summary's panel can never count differently
 * (plan `2026-11-07-interactive-stakeholder-reports-in-the-project-overview`
 * D3).
 */
export async function loadWorkCounts(opts: RequestOptions = {}): Promise<{
  reading: ProgressReading;
  asOf: string | null;
}> {
  const view = await readProjectState(opts);
  return {
    reading: progressFromOnTrack(view.onTrack, null),
    asOf: view.generatedAt,
  };
}

/** Kind order is the page's section order; within a kind, reading order.
 *  Two passes, and the second must not disturb the first: Array#sort has
 *  been stable since ES2019, which keeps the reading order intact while the
 *  kinds are grouped. */
function arrange(docs: IntentDocument[]): IntentEntry[] {
  const order = (k: string) =>
    SUMMARY_INTENT_KINDS.indexOf(k as SummaryIntentKind);
  return sortIntentEntries(docs.map(toIntentEntry)).sort(
    (a, b) => order(a.kind) - order(b.kind)
  );
}

const INTENT_PARAMS = { kind: SUMMARY_INTENT_KINDS };

/**
 * `tenantId` is the active project. Nothing is read while `hold` is true:
 * the caller holds until the project list has resolved (the
 * `X-Qontinui-Active-Tenant` header comes from the same selection, so an
 * earlier read could name a stale project) and while it has failed (the
 * server would answer for a project the page cannot name). Reads re-run when
 * the project changes.
 */
export function useSummaryData(tenantId: string | null, hold: boolean) {
  const documents = useResourceList<IntentDocument>(INTENT_PATH, {
    params: INTENT_PARAMS,
    hold,
    reloadKey: tenantId,
  });
  const pin = useOverviewPin();
  const [progress, setProgress] = usePinnedState<
    Loadable<{ reading: ProgressReading }>
  >(pin, {
    state: "loading",
  });

  useEffect(() => {
    if (hold) return;
    let live = true;
    setProgress({ state: "loading" });
    loadProgress({ pin }).then(
      (reading) => live && setProgress({ state: "ready", reading }),
      (err) =>
        live && setProgress({ state: "error", message: errorMessage(err) })
    );
    return () => {
      live = false;
    };
  }, [tenantId, hold, pin, setProgress]);

  const intent: Loadable<IntentData> = useMemo(() => {
    const list = documents.list;
    if (list.state !== "ready") return list;
    return {
      state: "ready",
      entries: arrange(list.items),
      degraded: list.degraded,
      withheld: list.withheld === true,
    };
  }, [documents.list]);

  const { update, create } = documents;
  const findDoc = useCallback(
    (id: string): IntentDocument | null =>
      documents.list.state === "ready"
        ? (documents.list.items.find((d) => d.id === id) ?? null)
        : null,
    [documents.list]
  );

  /** Save a document's prose. The editor edits the prose as stored, opening
   *  heading included; the frontmatter never leaves the server. */
  const saveBody = useCallback(
    async (
      id: string,
      text: string,
      version: number
    ): Promise<SaveResult<IntentDocument>> => {
      const current = findDoc(id);
      if (!current)
        return { ok: false, error: "This document is no longer here." };
      return update(
        { ...current, version },
        { body: text },
        {
          optimistic: (doc) => ({
            ...doc,
            body: text,
            state: doc.state === "skeleton" ? "authored" : doc.state,
          }),
        }
      );
    },
    [findDoc, update]
  );

  /** Move a document within its section: one position write per document
   *  whose position changes. Stops at the first failure and says so; the
   *  writes already made stand, and the list shows the server's copy. */
  const move = useCallback(
    async (
      section: readonly IntentEntry[],
      from: number,
      to: number
    ): Promise<string | null> => {
      for (const { entry, order } of positionsAfterMove(section, from, to)) {
        const current = findDoc(entry.id);
        if (!current) continue;
        const result = await update(
          current,
          { overview_order: order },
          { optimistic: (doc) => ({ ...doc, overview_order: order }) }
        );
        if (!result.ok) {
          return "conflict" in result
            ? "Somebody else changed this section just now. Try again."
            : result.error;
        }
      }
      return null;
    },
    [findDoc, update]
  );

  /** Set who may read a document: the server splices the one frontmatter
   *  key and leaves the rest of the block as stored. Answers a sentence the
   *  reader can act on, or null once saved. */
  const setVisibility = useCallback(
    async (id: string, visibility: Visibility): Promise<string | null> => {
      const current = findDoc(id);
      if (!current) return "This document is no longer here.";
      const result = await update(
        current,
        { visibility },
        { optimistic: (doc) => ({ ...doc, visibility }) }
      );
      if (result.ok) return null;
      return "conflict" in result
        ? "Somebody else changed this document just now. Try again."
        : result.error;
    },
    [findDoc, update]
  );

  const createDocument = useCallback(
    (kind: SummaryIntentKind, name: string, body: string) =>
      create({ kind, name, body }),
    [create]
  );

  return { intent, progress, saveBody, move, setVisibility, createDocument };
}
