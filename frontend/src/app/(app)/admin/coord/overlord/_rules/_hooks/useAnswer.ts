"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ProjectPin } from "@/services/http-client";
import { readFailure } from "../../_shared/readFailure";
import { useProject } from "../../_shared/useProject";

type Settled<T> =
  | { state: "idle" | "loading"; value: null; error: null }
  | { state: "failed"; value: null; error: string }
  | { state: "ready"; value: T; error: null };

export type Answer<T> = Settled<T> & {
  /** Asks the same once more; what is known stays until the next answer is there. */
  again: () => Promise<void>;
};

/**
 * One question to coord in the page's project. It is asked when `key` changes,
 * and an answer that comes after that is dropped. `key` null asks nothing.
 */
export function useAnswer<T>(
  key: string | null,
  ask: (pin: ProjectPin) => Promise<T>
): Answer<T> {
  const { pin } = useProject();
  const [latest, setLatest] = useState<{ to: string; answer: Settled<T> }>();
  const question = key === null || !pin ? null : `${pin.tenant} ${key}`;
  const current = useRef({ ask, pin });
  current.current = { ask, pin };
  const tickets = useRef(0);

  const again = useCallback(async () => {
    const { ask, pin } = current.current;
    if (question === null || pin === undefined) return;
    const ticket = (tickets.current += 1);
    const answer = await ask(pin).then(
      (value): Settled<T> => ({ state: "ready", value, error: null }),
      (err): Settled<T> => ({
        state: "failed",
        value: null,
        error: readFailure(err).error,
      })
    );
    if (ticket === tickets.current) setLatest({ to: question, answer });
  }, [question]);

  useEffect(() => void again(), [again]);

  if (latest !== undefined && latest.to === question) {
    return { ...latest.answer, again };
  }
  return {
    state: question === null ? "idle" : "loading",
    value: null,
    error: null,
    again,
  };
}
