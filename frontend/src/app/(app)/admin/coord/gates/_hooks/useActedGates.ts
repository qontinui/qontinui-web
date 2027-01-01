/**
 * useActedGates — a gate acted on stays withheld until a fresh read.
 *
 * After Approve / Reject / …: the acted gate is re-read by id and patched in
 * place, keeping the loaded depth and the scroll position. Until a re-read
 * answers fresh the gate is AWAITING (a reconnecting last-known-good copy
 * predates the action, coord was down, the read failed): its decisions are
 * withheld (a second click would send a duplicate decision against a row that
 * still reads open) and it is re-read every ~5 s, whether or not the list poll
 * is running, at most {@link ACTED_REREAD_CAP} times before the page stops and
 * asks for a Refresh. Once it answers fresh, that row is CONFIRMED
 * (`useConfirmedRows`).
 *
 * This hook is the LAST of the page's hooks: it writes to the reads the hooks
 * before it own, only through the functions it is given.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  adminDevService,
  type DevOverview,
  type GateOverviewRow,
} from "@/services/admin-dev-service";
import {
  RECONNECT_REFRESH_MS,
  linkedNeedsReread,
  readAt,
  readLinked,
  readLinkedError,
  type LinkedReading,
} from "../gatesList";
import type { ConfirmedRows } from "./useConfirmedRows";

/** The cadence of the re-reads of a gate whose by-id read was not fresh. */
export const ACTED_REREAD_MS = RECONNECT_REFRESH_MS;
/** Re-reads (about two minutes of them) before the page gives up. */
export const ACTED_REREAD_CAP = 24;
export const AWAITING_REASON = "Waiting for a fresh read";
export const AWAITING_GAVE_UP_REASON = "No fresh read yet; Refresh to retry";

/** A gate acted on whose re-read has not yet answered fresh. */
interface AwaitingRead {
  /** The list's newest request number when the action was taken: a manual
   *  Refresh started after it speaks for the gate's new state too. */
  sinceSeq: number;
  /** Re-reads that did not come back fresh. */
  tries: number;
}

export interface ActedGatesInput {
  confirm: ConfirmedRows["confirm"];
  /** The number of the newest list request. */
  newestSeq: () => number;
  /** The number of the newest manual Refresh that answered fresh. It bypassed
   *  the backend cache, so it holds the new state of every gate acted on
   *  before it started. `null` until there is one. */
  freshRefreshSeq: number | null;
  /** Put a fresh row, and the counts read with it, in the list. */
  patchList: (
    row: GateOverviewRow,
    counts: DevOverview["counts"] | null
  ) => void;
  /** Put a row in the Linked gate, when that is the gate it names. */
  patchLinked: (row: GateOverviewRow, stale: boolean) => void;
  /** Re-read everything the page shows, bypassing the backend cache. */
  refreshReads: () => void;
}

export interface ActedGates {
  /** Withhold `gateId`'s decisions and re-read it. */
  act: (gateId: string) => Promise<void>;
  /** Why `gateId`'s decisions are withheld; `undefined` when they are not. */
  disabledReason: (gateId: string) => string | undefined;
  /** Restart the re-reads the page had given up on (a manual Refresh). */
  retryGivenUp: () => void;
}

export function useActedGates({
  confirm,
  newestSeq,
  freshRefreshSeq,
  patchList,
  patchLinked,
  refreshReads,
}: ActedGatesInput): ActedGates {
  const [acted, setActed] = useState<ReadonlyMap<string, AwaitingRead>>(
    () => new Map()
  );
  // An entry older than the newest fresh Refresh is answered: that read holds
  // the gate's new state.
  const awaiting = useMemo<ReadonlyMap<string, AwaitingRead>>(
    () =>
      freshRefreshSeq === null
        ? acted
        : new Map([...acted].filter(([, a]) => a.sinceSeq >= freshRefreshSeq)),
    [acted, freshRefreshSeq]
  );
  const awaitingRef = useRef(awaiting);
  awaitingRef.current = awaiting;
  const rereading = useRef(new Set<string>());

  const retryGivenUp = useCallback(() => {
    setActed((cur) =>
      [...cur.values()].some((a) => a.tries > 0)
        ? new Map([...cur].map(([id, a]) => [id, { ...a, tries: 0 }]))
        : cur
    );
  }, []);

  const reread = useCallback(
    async (gateId: string) => {
      if (rereading.current.has(gateId)) return;
      rereading.current.add(gateId);
      let reading: LinkedReading;
      let o: DevOverview | null = null;
      try {
        o = await adminDevService.getOverview({
          gateId,
          includeArchived: true,
          refresh: true,
        });
        reading = readLinked(gateId, o);
      } catch (e) {
        reading = readLinkedError(e);
      } finally {
        rereading.current.delete(gateId);
      }
      const settle = () =>
        setActed((cur) => {
          if (!cur.has(gateId)) return cur;
          const next = new Map(cur);
          next.delete(gateId);
          return next;
        });
      const fresh =
        reading.kind === "found"
          ? reading.rows.find((g) => g.gate_id === gateId)
          : undefined;
      // A last-good (`coord_reconnecting`) answer predates the action, and a
      // down coord, a timeout or a failure says nothing: keep waiting.
      const stale = reading.kind === "found" && reading.stale;
      if (linkedNeedsReread(reading) || (fresh && stale)) {
        setActed((cur) => {
          const a = cur.get(gateId);
          if (!a) return cur;
          return new Map(cur).set(gateId, { ...a, tries: a.tries + 1 });
        });
      } else if (!fresh || !o || o.filters_applied?.gate_id == null) {
        // An older coord cannot read one gate (or the gate is gone): fall
        // back to a full reload, which speaks for it.
        settle();
        retryGivenUp();
        refreshReads();
        return;
      } else {
        settle();
        const at = readAt(o);
        if (at) confirm(gateId, fresh, at);
        patchList(fresh, o.coord_error ? null : o.counts);
      }
      if (!fresh) return;
      // The re-read speaks only for the gate acted on: a Linked gate that is
      // a different gate keeps its own staleness (and its withheld or offered
      // decisions) until its own re-read answers.
      patchLinked(fresh, stale);
    },
    [confirm, patchList, patchLinked, refreshReads, retryGivenUp]
  );

  const act = useCallback(
    async (gateId: string) => {
      const sinceSeq = newestSeq();
      setActed((cur) => new Map(cur).set(gateId, { sinceSeq, tries: 0 }));
      await reread(gateId);
    },
    [newestSeq, reread]
  );

  const anyAwaiting = awaiting.size > 0;
  useEffect(() => {
    if (!anyAwaiting) return;
    const id = setInterval(() => {
      for (const [gateId, a] of awaitingRef.current)
        if (a.tries < ACTED_REREAD_CAP) void reread(gateId);
    }, ACTED_REREAD_MS);
    return () => clearInterval(id);
  }, [anyAwaiting, reread]);

  const disabledReason = useCallback(
    (gateId: string): string | undefined => {
      const a = awaiting.get(gateId);
      if (!a) return undefined;
      return a.tries >= ACTED_REREAD_CAP
        ? AWAITING_GAVE_UP_REASON
        : AWAITING_REASON;
    },
    [awaiting]
  );

  return { act, disabledReason, retryGivenUp };
}
