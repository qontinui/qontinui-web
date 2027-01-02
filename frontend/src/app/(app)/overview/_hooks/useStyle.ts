"use client";

/**
 * The Style page's two reads (`_lib/style-api.ts`), asked again every minute:
 * the page promises that what could not be read "is tried again by itself".
 *
 * A later read that fails keeps what was read, with the failure beside it. A
 * refusal (a 4xx: not shared, no such product) drops it: that answer is about
 * the reader or the product, not about the network.
 */

import { useCallback, useState } from "react";
import { useSingleFlightPoll } from "@/components/operations/useSingleFlightPoll";
import type { RequestOptions } from "@/components/overview/editing/api";
import { useOverviewPin } from "@/components/overview/view-context";
import {
  StyleRequestError,
  fetchStyle,
  fetchStyles,
  type StyleList,
  type StyleProduct,
} from "../_lib/style-api";

export const STYLE_POLL_MS = 60_000;

export interface StyleRead<T> {
  data: T | null;
  /** When `data` was read. */
  readAt: Date | null;
  error: Error | null;
  refresh: () => Promise<void>;
}

function useStyleRead<T>(
  key: string,
  read: (options: RequestOptions) => Promise<T>,
  hold: boolean
): StyleRead<T> {
  const pin = useOverviewPin();
  type Held = { key: string } & Pick<StyleRead<T>, "data" | "readAt" | "error">;
  const [held, setHeld] = useState<Held | null>(null);

  const poll = useCallback(
    async (isCurrent: () => boolean) => {
      if (hold) return;
      try {
        const data = await read({ pin });
        if (isCurrent())
          setHeld({ key, data, readAt: new Date(), error: null });
      } catch (err) {
        if (!isCurrent()) return;
        const error = err instanceof Error ? err : new Error(String(err));
        const refused =
          error instanceof StyleRequestError && error.status < 500;
        setHeld((before) =>
          before?.key === key && !refused
            ? { ...before, error }
            : { key, data: null, readAt: null, error }
        );
      }
    },
    [key, read, hold, pin]
  );
  const { refresh } = useSingleFlightPoll(poll, STYLE_POLL_MS, {
    supersedeOnChange: true,
  });

  // One project's products never stand under another's name.
  const own = held?.key === key ? held : null;
  return {
    data: own?.data ?? null,
    readAt: own?.readAt ?? null,
    error: own?.error ?? null,
    refresh,
  };
}

export function useStyles(projectId: string | null, hold: boolean) {
  return useStyleRead<StyleList>(`${projectId}`, fetchStyles, hold);
}

export function useStyleProduct(
  appId: string,
  projectId: string | null,
  hold: boolean
) {
  const read = useCallback(
    (options: RequestOptions) => fetchStyle(appId, options),
    [appId]
  );
  return useStyleRead<StyleProduct>(`${projectId}:${appId}`, read, hold);
}
