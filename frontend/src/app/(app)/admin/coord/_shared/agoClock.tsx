"use client";

import { useEffect, useState } from "react";

// How often an "Xs ago" label re-reads the clock, and how often a page redraws
// its rows, whose relative times are read as they render.
export const LABEL_TICK_MS = 1000;
export const ROWS_TICK_MS = 30_000;

/** Bare "Xs ago" phrasing shared by the page stamps and the reconnecting hints. */
export function agoPhrase(secs: number): string {
  if (secs < 5) return "just now";
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  if (mins < 60) return rem ? `${mins}m ${rem}s ago` : `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m ago`;
}

/**
 * "Xs ago" for an ISO-8601 timestamp, empty for one that is absent or cannot be
 * read. The reconnecting hints use it on the last-known-good `generated_at`, so
 * they say how old the data is rather than when the last poll ran.
 */
export function isoAgoLabel(
  iso: string | null | undefined,
  now: number
): string {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  return agoPhrase(Math.max(0, Math.round((now - t) / 1000)));
}

function relativeAgoLabel(at: number, now: number): string {
  const secs = Math.max(0, Math.round((now - at) / 1000));
  return `updated ${agoPhrase(secs)}`;
}

/**
 * The wall clock, re-read every `intervalMs`. A 1 s reader belongs in a leaf:
 * its owner re-renders on every tick, and re-rendering the page redraws every
 * loaded row. On a slow machine that takes longer than the second, so the
 * page never goes idle.
 */
export function useClock(intervalMs: number): number {
  const [now, setNow] = useState<number>(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

/** A ticking "updated Xs ago". */
export function UpdatedAgo({ at }: { at: number }) {
  return <>{relativeAgoLabel(at, useClock(LABEL_TICK_MS))}</>;
}
