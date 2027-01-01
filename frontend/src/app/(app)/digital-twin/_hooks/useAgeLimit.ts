"use client";

import { FIDELITY_SUBSPACE, ageLimitOf } from "../_lib/twin-fidelity";
import { useSubspaceRaw } from "./useSubspaceRaw";

/**
 * The age past which a reading is marked as old (`ageLimitOf`), from the one
 * self-check query the page already makes.
 */
export function useAgeLimit(): number | null {
  return ageLimitOf(useSubspaceRaw(FIDELITY_SUBSPACE, true));
}
