"use client";

/**
 * One file of a product's style, fetched with the reader's own credential. The
 * first reader of a new file may have to wait while the server collects it;
 * that is asked again by itself.
 */

import { useCallback, useEffect, useState } from "react";
import { useOverviewPin } from "@/components/overview/view-context";
import { fileReason, isStillLoading } from "../_lib/style";
import { fetchStyleFile } from "../_lib/style-api";

/** One wait is up to 20 s on the server and up to a minute here, so this is
 *  some minutes. */
export const MOST_WAITS = 12;
const LONGEST_WAIT_SECONDS = 60;

export type StyleFileState =
  /** `late`: the server has said that it is still collecting the file. */
  | { state: "loading"; late: boolean }
  | { state: "ready"; blob: Blob }
  /** `reason` is a word for `whyNotShown`. */
  | { state: "failed"; reason: string | null };

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });

/** `wanted` false asks for nothing yet: a picture out of sight, a video nobody
 *  has started. */
export function useStyleFile(
  appId: string,
  sha256: string,
  wanted: boolean
): StyleFileState & { retry: () => void } {
  const pin = useOverviewPin();
  const [attempt, setAttempt] = useState(0);
  const key = `${pin?.tenant}:${appId}:${sha256}:${attempt}`;
  const [held, setHeld] = useState<{ key: string; file: StyleFileState }>();

  useEffect(() => {
    if (!wanted) return;
    const stop = new AbortController();
    const settle = (file: StyleFileState) => {
      if (!stop.signal.aborted) setHeld({ key, file });
    };
    const load = async () => {
      for (let waits = 0; !stop.signal.aborted; waits += 1) {
        // A signal of its own for each request, as `httpClient` asks.
        const request = new AbortController();
        const abort = () => request.abort();
        stop.signal.addEventListener("abort", abort, { once: true });
        try {
          const blob = await fetchStyleFile(appId, sha256, {
            pin,
            signal: request.signal,
          });
          return settle({ state: "ready", blob });
        } catch (err) {
          if (!isStillLoading(err))
            return settle({ state: "failed", reason: fileReason(err) });
          if (waits >= MOST_WAITS)
            return settle({ state: "failed", reason: "too_slow" });
          settle({ state: "loading", late: true });
          const seconds = Math.min(
            err.retryAfterSeconds ?? 3,
            LONGEST_WAIT_SECONDS
          );
          await pause(seconds * 1000, stop.signal);
        } finally {
          stop.signal.removeEventListener("abort", abort);
        }
      }
    };
    void load();
    return () => stop.abort();
  }, [appId, sha256, wanted, pin, key]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const file: StyleFileState =
    held?.key === key ? held.file : { state: "loading", late: false };
  return { ...file, retry };
}
