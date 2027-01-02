"use client";

import { useAnswer } from "../_rules/_hooks/useAnswer";
import { readLooks, sessionQuery, type Look } from "../_lib/decisionRecord";
import type { Line } from "../_lib/lists";

interface RecordView {
  /** `none`: the decision names no session, so there is nothing to read. */
  state: "loading" | "failed" | "none" | "ready";
  error: string | null;
  /** The look that made this decision; null when it was not read or not found. */
  look: Look | null;
  /** The looks at this session before it, newest first. */
  earlier: Look[];
  again: () => Promise<void>;
}

/** The full record behind one line. It is read when the line is opened. */
export function useRecord(line: Line): RecordView {
  const { state, value, error, again } = useAnswer(
    sessionQuery(line.session) && `looks ${line.id}`,
    (pin) => readLooks(line.session, pin)
  );
  const looks = value ?? [];
  const at = looks.findIndex((look) => look.id === line.id);
  return {
    state: state === "idle" ? "none" : state,
    error,
    look: looks[at] ?? null,
    earlier: at === -1 ? [] : looks.slice(at + 1),
    again,
  };
}
