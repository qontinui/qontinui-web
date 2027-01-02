"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useGuardedPoll,
  type ReadGuard,
} from "@/components/admin/coord/useGuardedPoll";
import { NOT_READ, READING, read, type Part } from "./types";

/** One read: its last good answer, and whether the newest try failed. */
export interface Slot<T> {
  value: T | null;
  at: number | null;
  failed: boolean;
}

export const WAITING: Slot<never> = { value: null, at: null, failed: false };

export function partOf<T>(slot: Slot<T>): Part<T> {
  if (slot.value !== null) return read(slot.value);
  return slot.failed ? NOT_READ : READING;
}

/** How often a slot looks whether it is time to read again. */
export const SLOT_TICK_MS = 30_000;

export interface SlotReading<T> extends Slot<T> {
  refresh(): Promise<unknown>;
}

/**
 * Keeps one read fresh, at its own pace. A refresh that fails keeps the last
 * good answer and is tried again at the next tick.
 *
 * `readOne` must be stable. Another one is another question: it is asked at
 * once, and the last answer stays until it is answered. Null asks nothing for
 * now: the last answer stays, and so does one that is still on its way.
 */
export function useSlot<T>(
  readOne: (() => Promise<T>) | null,
  everyMs: number,
  /** True when the answer says that more is known a moment later. */
  again?: (value: T) => boolean
): SlotReading<T> {
  const [slot, setSlot] = useState<Slot<T>>(WAITING);
  const last = useRef<Slot<T>>(WAITING);
  const running = useRef<Promise<void> | null>(null);
  const asked = useRef<(() => Promise<T>) | null>(null);
  const startedAt = useRef(0);

  const readNow = useCallback(
    ({ trigger }: Pick<ReadGuard, "trigger">): Promise<void> => {
      if (readOne === null) return Promise.resolve();
      // Nobody looks. It is read when somebody does again, see below.
      if (trigger === "poll" && document.visibilityState === "hidden")
        return Promise.resolve();
      if (trigger !== "refresh" && asked.current === readOne) {
        if (running.current !== null) return running.current;
        const { value, at, failed } = last.current;
        const due =
          at === null ||
          failed ||
          // From the start of the last read: a slow one would else miss a tick.
          Date.now() - startedAt.current >= everyMs ||
          (value !== null && again?.(value) === true);
        if (!due) return Promise.resolve();
      }
      asked.current = readOne;
      startedAt.current = Date.now();
      const settle = (next: Slot<T>) => {
        // A press on refresh, or another question, can overtake a slow read.
        if (running.current !== mine) return;
        running.current = null;
        last.current = next;
        setSlot(next);
      };
      const mine: Promise<void> = readOne().then(
        (value) => settle({ value, at: Date.now(), failed: false }),
        () => settle({ ...last.current, failed: true })
      );
      running.current = mine;
      return mine;
    },
    [readOne, everyMs, again]
  );

  useEffect(() => {
    const onShown = () => void readNow({ trigger: "poll" });
    document.addEventListener("visibilitychange", onShown);
    return () => document.removeEventListener("visibilitychange", onShown);
  }, [readNow]);

  const { refresh } = useGuardedPoll({
    read: readNow,
    intervalMs: SLOT_TICK_MS,
  });
  return useMemo(() => ({ ...slot, refresh }), [slot, refresh]);
}
