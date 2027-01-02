"use client";

/**
 * How one entry read earlier: before its last change, before the changes before
 * that one, and in a given version of its document.
 */

import { useState } from "react";
import { readVersion } from "../_lib/documentRead";
import { findEdit, textKey } from "../_lib/entryHistory";
import type { EntryEdit } from "../_lib/entryHistory";
import type { ChangeKind } from "../_lib/ruleCompare";
import type { Entry, OverlordDocument } from "../_lib/ruleModel";
import { useAnswer } from "./useAnswer";

/** The change that is shown. What belongs to it is null until `state` is `ready`. */
export interface EntryHistory {
  /**
   * `idle`: no entry was given. `none`: there is no such change, the entry has
   * read like this since the document exists. `ready` with `before` null: the
   * change added the entry.
   */
  state: "idle" | "loading" | "failed" | "none" | "ready";
  error: string | null;
  what: ChangeKind | null;
  /** How it read before the change, and from then on. */
  before: Entry | null;
  after: Entry | null;
  /** ISO 8601. */
  changedAt: string | null;
  /** "the operator", "an agent" or a name; null when nobody wrote it down. */
  by: string | null;
  /** The reason; null when nobody wrote it down. */
  note: string | null;
  /** The version of the document that brought the change. */
  version: number | null;
  /**
   * You made this change, and every one after it, on a page: so no program was
   * changed together with the text. False as long as that is not known.
   */
  onlyOnPage: boolean;
  /** Goes on to the change before this one. */
  older: () => void;
  again: () => Promise<void>;
}

const NO_EDIT = {
  what: null,
  before: null,
  after: null,
  changedAt: null,
  by: null,
  note: null,
  version: null,
  onlyOnPage: false,
};

/**
 * The last change of `entry`. Pass null until somebody asks for it: a search
 * reads several whole versions of the document.
 */
export function useEntryHistory(
  name: OverlordDocument,
  entry: Entry | null
): EntryHistory {
  const text = entry && `${entry.id} ${textKey(entry)}`;
  const [asked, setAsked] = useState({ text, steps: 1 });
  // A new text is a new last change: the search starts again from there.
  const steps = asked.text === text ? asked.steps : 1;
  const answer = useAnswer<EntryEdit | null>(
    entry && `${name} ${steps} ${text}`,
    (pin) => findEdit(name, entry?.id ?? "", steps, pin)
  );
  return {
    ...(answer.value ?? NO_EDIT),
    state:
      answer.state === "ready" && answer.value === null ? "none" : answer.state,
    error: answer.error,
    older: () => setAsked({ text, steps: steps + 1 }),
    again: answer.again,
  };
}

export interface EntryAtVersion {
  state: "idle" | "loading" | "failed" | "ready";
  error: string | null;
  /** Null when `ready`: that version did not hold the entry. */
  entry: Entry | null;
  /** When that version was written, ISO 8601. */
  writtenAt: string | null;
  again: () => Promise<void>;
}

/** How entry `id` read in `version`. Either of them null asks nothing. */
export function useEntryAtVersion(
  name: OverlordDocument,
  id: string | null,
  version: number | null
): EntryAtVersion {
  const answer = useAnswer(
    id === null || version === null ? null : `${name} at ${version}`,
    (pin) => readVersion(name, version ?? 0, pin)
  );
  return {
    state: answer.state,
    error: answer.error,
    entry: answer.value?.entries.find((e) => e.id === id) ?? null,
    writtenAt: answer.value?.writtenAt ?? null,
    again: answer.again,
  };
}
