/**
 * useConfirmedRows — rows a fresh by-id re-read confirmed after an action, laid
 * over answers that were read before it.
 *
 * A list or by-id answer read BEFORE the confirming read (the backend's ~30 s
 * cache replays the pre-action page; a poll may have been in flight at the
 * click) keeps the confirmed row; an answer read after it speaks for itself.
 * One caught-up answer never ends the overlay for the other read paths (another
 * tab may have written the cached list page): it ends by time only, once no
 * backend cache can still hold the pre-action row. The rule itself is
 * `overlayConfirmed` in `../gatesList.ts`; this hook only holds the rows.
 */

import { useCallback, useRef } from "react";
import type {
  DevOverview,
  GateOverviewRow,
} from "@/services/admin-dev-service";
import { overlayConfirmed, readAt, type ConfirmedRow } from "../gatesList";

/** Lay the confirmed rows over the rows of answer `o`. */
export type OverlayRows = (
  rows: readonly GateOverviewRow[],
  o: DevOverview
) => GateOverviewRow[];

export interface ConfirmedRows {
  /** Stable for the life of the page. */
  overlay: OverlayRows;
  /** Record the row a fresh by-id read made at `at` returned. Stable. */
  confirm: (gateId: string, row: GateOverviewRow, at: string) => void;
}

export function useConfirmedRows(): ConfirmedRows {
  const confirmedRef = useRef(new Map<string, ConfirmedRow>());
  const overlay = useCallback<OverlayRows>((rows, o) => {
    const { rows: out, expired } = overlayConfirmed(
      rows,
      readAt(o),
      confirmedRef.current
    );
    for (const id of expired) confirmedRef.current.delete(id);
    return out;
  }, []);
  const confirm = useCallback(
    (gateId: string, row: GateOverviewRow, at: string) => {
      confirmedRef.current.set(gateId, { row, at });
    },
    []
  );
  return { overlay, confirm };
}
