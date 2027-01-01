/**
 * Where the operator was in the list when he opened a question.
 *
 * The answer page comes back with a plain `push` to the list, which would
 * start at the first tab and the first row for every one of 83 questions. The
 * place is written when a question is opened. It is used only when the answer
 * page of that same question says that it goes back to the list
 * (`useReturnToQuestions`): its own way back, or the browser's Back. Any other
 * visit to the list drops it and starts fresh.
 */

import { useCallback, useEffect } from "react";
import { useRouter } from "next/navigation";

export const QUESTIONS_PATH = "/admin/coord/questions";

const KEY = "coord-questions-return";

export interface ReturnPlace {
  tab: string;
  oldestFirst: boolean;
  query: string;
  offset: number;
  audience: "operator" | "agent" | null;
  questionId: string;
  /** Position of the row on the page, for when the question has gone. */
  index: number;
  /** The report group the row was in. */
  reportKind: string | null;
}

export function saveReturnPlace(place: ReturnPlace): void {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(place));
  } catch {
    // Storage is off: the list opens at its start, as it always did.
  }
}

type StoredPlace = ReturnPlace & { returning?: boolean };

function readStored(): StoredPlace | null {
  const raw = window.sessionStorage.getItem(KEY);
  return raw ? (JSON.parse(raw) as StoredPlace | null) : null;
}

/** The answer page of `questionId` is on its way back to the list. */
function markReturning(questionId: string): void {
  try {
    const place = readStored();
    if (place?.questionId !== questionId) return;
    window.sessionStorage.setItem(
      KEY,
      JSON.stringify({ ...place, returning: true })
    );
  } catch {
    // As above: the list opens at its start.
  }
}

/** The place to go back to, or null on an ordinary visit. Either way it is
 *  gone afterwards. */
export function takeReturnPlace(): ReturnPlace | null {
  try {
    const place = readStored();
    window.sessionStorage.removeItem(KEY);
    return place?.returning === true ? place : null;
  } catch {
    return null;
  }
}

/**
 * For the answer page: the way back to the list at the place it was left. The
 * browser's Back is the same return, so it is marked too.
 */
export function useReturnToQuestions(questionId: string | undefined) {
  const router = useRouter();
  useEffect(() => {
    if (!questionId) return;
    const onPopState = () => {
      if (window.location.pathname.replace(/\/$/, "") === QUESTIONS_PATH) {
        markReturning(questionId);
      }
    };
    // Capture: before Next's own listener, which may show the list at once.
    window.addEventListener("popstate", onPopState, true);
    return () => window.removeEventListener("popstate", onPopState, true);
  }, [questionId]);
  return useCallback(() => {
    if (questionId) markReturning(questionId);
    router.push(QUESTIONS_PATH);
  }, [questionId, router]);
}

const rows = () =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-row-key]"));

export function rowIndex(questionId: string): number {
  return rows().findIndex((r) => r.dataset.rowKey === questionId);
}

/** Bring the row back into view, or the one that took its place. */
export function scrollToPlace({ questionId, index }: ReturnPlace): void {
  const all = rows();
  const row =
    all.find((r) => r.dataset.rowKey === questionId) ??
    all[Math.min(Math.max(index, 0), all.length - 1)];
  row?.scrollIntoView?.({ block: "center" });
}
