/**
 * useLinkedGate — the two reads of a gate by its id, whatever the filters: the
 * gate `?gate=` names (a full id, or 8 or more hex digits of one), and the
 * lookup of an id typed in the search.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  adminDevService,
  type GateOverviewRow,
} from "@/services/admin-dev-service";
import {
  isIdShaped,
  mergeQuietLinked,
  patchRow,
  readLinked,
  readLinkedError,
  type LinkedReading,
} from "../gatesList";
import type { OverlayRows } from "./useConfirmedRows";

export interface LinkedGateState {
  /** `null`: nothing is linked. */
  linked: LinkedReading | null;
  /** The lookup of the id in the search; `null` when the search is no id, or
   *  its lookup has not answered. */
  idHits: LinkedReading | null;
  /** Re-read both, bypassing the backend cache. */
  refresh: () => void;
  /** Re-read the Linked gate quietly. */
  poll: () => void;
  /** Put `row` in the Linked gate, when that is the gate it names. */
  patch: (row: GateOverviewRow, stale: boolean) => void;
}

export function useLinkedGate({
  linkedId,
  debouncedQ,
  overlay,
}: {
  linkedId: string | null;
  debouncedQ: string;
  overlay: OverlayRows;
}): LinkedGateState {
  const [linked, setLinked] = useState<LinkedReading | null>(null);
  const linkedRef = useRef(linked);
  linkedRef.current = linked;
  const linkedSeq = useRef(0);
  const readById = useCallback(
    async (id: string, refresh = false): Promise<LinkedReading> => {
      try {
        const o = await adminDevService.getOverview({
          gateId: id,
          includeArchived: true,
          refresh: refresh || undefined,
        });
        const reading = readLinked(id, o);
        return reading.kind === "found"
          ? { ...reading, rows: overlay(reading.rows, o) }
          : reading;
      } catch (e) {
        return readLinkedError(e);
      }
    },
    [overlay]
  );
  const loadLinked = useCallback(
    async (raw: string | null, refresh = false, quiet = false) => {
      const seq = ++linkedSeq.current;
      if (!raw) {
        setLinked(null);
        return;
      }
      // The link arrives trimmed (its `+`/`%20` padding is not part of the
      // id) and row clicks pass ids. The guard judges the value the read
      // sends: padding it would refuse is malformed here too.
      const id = raw;
      // A link whose value is not id-shaped can never be found: say so and
      // send no read (the poll and Refresh come back here, and stop here too).
      if (id !== id.trim() || !isIdShaped(id)) {
        setLinked((cur) =>
          cur?.kind === "malformed" ? cur : { kind: "malformed" }
        );
        return;
      }
      // A quiet re-read (the poll's) keeps what is shown until it answers.
      if (!quiet) setLinked({ kind: "loading" });
      const reading = await readById(id, refresh);
      if (seq !== linkedSeq.current) return;
      // A quiet re-read that confirms nothing keeps the gate on screen, stale.
      if (quiet) setLinked((cur) => mergeQuietLinked(cur, reading));
      else setLinked(reading);
    },
    [readById]
  );
  useEffect(() => {
    void loadLinked(linkedId);
  }, [linkedId, loadLinked]);

  // The by-id reading, tagged with the search it answers: a reading for an
  // earlier search is never shown under a new one while its lookup runs.
  const [idHitsFor, setIdHitsFor] = useState<{
    q: string;
    reading: LinkedReading;
  } | null>(null);
  const idHits: LinkedReading | null =
    idHitsFor !== null && idHitsFor.q === debouncedQ ? idHitsFor.reading : null;
  const idHitSeq = useRef(0);
  // Set by Refresh, which re-runs the current id lookup, whatever its last
  // answer (one that timed out or failed included), bypassing the backend
  // cache: the run count and the search it was made for. Only that search
  // bypasses the cache: another id is read through it, and typing back to
  // the id the Refresh ran for bypasses it again (until the next Refresh
  // names another search).
  const [idLookupRun, setIdLookupRun] = useState({ n: 0, q: "" });
  useEffect(() => {
    const seq = ++idHitSeq.current;
    if (!isIdShaped(debouncedQ)) {
      setIdHitsFor(null);
      return;
    }
    const refresh = idLookupRun.n > 0 && idLookupRun.q === debouncedQ;
    void readById(debouncedQ, refresh).then((r) => {
      if (seq === idHitSeq.current) setIdHitsFor({ q: debouncedQ, reading: r });
    });
  }, [debouncedQ, readById, idLookupRun]);

  const refresh = useCallback(() => {
    // A Linked gate already on screen is re-read quietly, as the poll does:
    // a loading state would remount the pinned table, whose arrival focus
    // would then pull the operator back to it on every Refresh. One that is
    // not on screen (loading, failed, timed out) shows its re-read.
    if (linkedId)
      void loadLinked(linkedId, true, linkedRef.current?.kind === "found");
    setIdLookupRun((r) => ({ n: r.n + 1, q: debouncedQ }));
  }, [loadLinked, linkedId, debouncedQ]);
  const poll = useCallback(() => {
    if (linkedId && linkedRef.current?.kind !== "loading")
      void loadLinked(linkedId, false, true);
  }, [loadLinked, linkedId]);
  const patch = useCallback(
    (row: GateOverviewRow, stale: boolean) =>
      setLinked((cur) =>
        cur &&
        cur.kind === "found" &&
        cur.rows.some((g) => g.gate_id === row.gate_id)
          ? { ...cur, rows: patchRow(cur.rows, row), stale }
          : cur
      ),
    []
  );

  return { linked, idHits, refresh, poll, patch };
}
