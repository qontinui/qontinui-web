"use client";

/** Which changes of a document no run has followed yet. */

import { readVersion } from "../_lib/documentRead";
import { notReadYet } from "../_lib/readByRuns";
import type { OverlordDocument } from "../_lib/ruleModel";
import { useAnswer } from "./useAnswer";
import type { DocumentView } from "./useOverlordDocument";

export interface NotReadYet {
  /** `none`: no run has recorded which version it read, so nothing is known. */
  state: "idle" | "loading" | "failed" | "none" | "ready";
  error: string | null;
  /**
   * Entries that no run knows as they stand now, also those that are no longer in
   * force. Empty as long as `state` is not `ready`.
   */
  ids: ReadonlySet<string>;
  again: () => Promise<void>;
}

const NONE: ReadonlySet<string> = new Set();

export function useNotReadYet(
  name: OverlordDocument,
  document: Pick<DocumentView, "entries" | "version">,
  /** `lastVersionRead` of the runs; undefined as long as they are not known. */
  lastRead: number | null | undefined
): NotReadYet {
  const { entries, version } = document;
  const known = version !== null && lastRead !== undefined;
  const behind = known && lastRead !== null && lastRead < version;
  const { state, value, error, again } = useAnswer(
    behind ? `${name} as read ${lastRead}` : null,
    (pin) => readVersion(name, lastRead ?? 0, pin)
  );
  return {
    state: !known
      ? "idle"
      : lastRead === null
        ? "none"
        : behind
          ? state
          : "ready",
    error,
    ids: value ? notReadYet(entries, value.entries) : NONE,
    again,
  };
}
