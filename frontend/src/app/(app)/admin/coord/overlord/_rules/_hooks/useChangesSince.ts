"use client";

/** What changed in a document since a given time, entry by entry. */

import { changesSince } from "../_lib/changesSince";
import type { Changes } from "../_lib/changesSince";
import type { OverlordDocument } from "../_lib/ruleModel";
import { useAnswer } from "./useAnswer";
import type { DocumentView } from "./useOverlordDocument";

/** `changes` is empty also as long as `state` is not `ready`. */
export interface ChangesSince extends Changes {
  /** `idle`: no time was given, or the document is not read yet. */
  state: "idle" | "loading" | "failed" | "ready";
  error: string | null;
  again: () => Promise<void>;
}

/**
 * The entries of `document` that read differently than at `since` (ISO 8601;
 * null asks nothing).
 */
export function useChangesSince(
  name: OverlordDocument,
  document: Pick<DocumentView, "entries" | "version">,
  since: string | null
): ChangesSince {
  const { entries, version } = document;
  const { value, ...answer } = useAnswer(
    since === null || version === null ? null : `${name} ${version} ${since}`,
    (pin) =>
      changesSince(name, since ?? "", { entries, version: version ?? 0 }, pin)
  );
  return { ...answer, ...(value ?? { changes: [], writtenDown: null }) };
}
