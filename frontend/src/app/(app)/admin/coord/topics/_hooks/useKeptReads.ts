/**
 * Long reads, kept while the page is open. One subproject is often behind
 * twenty topics, and its check takes coord up to half a minute: opening the
 * next of those topics must not ask again.
 */

import { useCallback, useState } from "react";

const KEEP_MS = 5 * 60_000;

/** The answer to `key`, asked with `read` unless a recent one is at hand. A
 *  failed read is not kept: opening the row again asks again. */
export type KeptRead = <T>(key: string, read: () => Promise<T>) => Promise<T>;

export interface KeptReads {
  keep: KeptRead;
  /** The operator asked for new answers. */
  forget: () => void;
}

/** With `round`, which each `forget` moves on: an open row reads again. */
export type KeptReadsInUse = KeptReads & { round: number };

export function createKeptReads(now: () => number = Date.now): KeptReads {
  const kept = new Map<string, { at: number; answer: Promise<unknown> }>();
  const keep: KeptRead = <T>(key: string, read: () => Promise<T>) => {
    const found = kept.get(key);
    if (found && now() - found.at < KEEP_MS) return found.answer as Promise<T>;
    const answer = read();
    const entry = { at: now(), answer };
    kept.set(key, entry);
    answer.catch(() => {
      if (kept.get(key) === entry) kept.delete(key);
    });
    return answer;
  };
  return { keep, forget: () => kept.clear() };
}

export function useKeptReads(): KeptReadsInUse {
  const [reads] = useState(() => createKeptReads());
  const [round, setRound] = useState(0);
  const forget = useCallback(() => {
    reads.forget();
    setRound((was) => was + 1);
  }, [reads]);
  return { keep: reads.keep, forget, round };
}
