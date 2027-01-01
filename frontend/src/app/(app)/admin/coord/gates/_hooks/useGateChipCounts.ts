/**
 * useGateChipCounts — how many approvals wait on an operator, and how many of
 * those are muted: two one-row reads, independent of the search and the
 * filters.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { adminDevService } from "@/services/admin-dev-service";
import {
  MUTED_APPROVALS_FILTERS,
  NEEDS_OPERATOR_FILTERS,
  queryFor,
  readChipCount,
  type ChipCount,
  type ListFilters,
} from "../gatesList";

const UNKNOWN_COUNT: ChipCount = { count: null, stale: false };

export function useGateChipCounts() {
  const [chip, setChip] = useState<ChipCount>(UNKNOWN_COUNT);
  const [mutedChip, setMutedChip] = useState<ChipCount>(UNKNOWN_COUNT);
  const chipSeq = useRef(0);
  const load = useCallback(async (refresh: boolean) => {
    const seq = ++chipSeq.current;
    const read = async (f: ListFilters): Promise<ChipCount> => {
      try {
        const o = await adminDevService.getOverview(
          queryFor(f, { limit: 1, refresh: refresh || undefined })
        );
        return readChipCount(f, o);
      } catch {
        return UNKNOWN_COUNT;
      }
    };
    const [a, b] = await Promise.all([
      read(NEEDS_OPERATOR_FILTERS),
      read(MUTED_APPROVALS_FILTERS),
    ]);
    if (seq !== chipSeq.current) return;
    setChip(a);
    setMutedChip(b);
  }, []);
  useEffect(() => {
    void load(false);
  }, [load]);

  return {
    /** The Needs-operator set. */
    chip,
    /** The same set, muted. */
    mutedChip,
    /** Read both counts; `true` bypasses the backend cache. */
    load,
  };
}
