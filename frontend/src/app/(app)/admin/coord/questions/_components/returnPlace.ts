/**
 * Where the operator was in the list when he opened a question.
 *
 * The answer page comes back with a plain `push` to the list, which would
 * start at the first tab and the first row for every one of 83 questions. The
 * place is written only when a question is opened and is used once, so an
 * ordinary visit never starts with an old search.
 */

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

export function takeReturnPlace(): ReturnPlace | null {
  try {
    const raw = window.sessionStorage.getItem(KEY);
    window.sessionStorage.removeItem(KEY);
    return raw ? (JSON.parse(raw) as ReturnPlace) : null;
  } catch {
    return null;
  }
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
