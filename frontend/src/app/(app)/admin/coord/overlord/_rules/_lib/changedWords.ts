/** Two texts side by side: the words that went, and the words that came. Pure. */

import { diffLines } from "@/components/console/diff";

export interface Piece {
  text: string;
  /** `gone`: only the earlier text has it. `new`: only the later one. */
  mark: "gone" | "new" | null;
}

/**
 * The places in `changed`, which are in rising order, and with them every word or
 * two that stayed between two changes: alone they would only break the text up.
 */
function joined(changed: ReadonlySet<number>): ReadonlySet<number> {
  const all = new Set(changed);
  let last = -Infinity;
  for (const place of changed) {
    if (place - last <= 3) {
      for (let between = last + 1; between < place; between += 1) {
        all.add(between);
      }
    }
    last = place;
  }
  return all;
}

/** `text` in pieces, with `mark` on the words whose place is in `marked`. */
function pieces(
  text: string,
  marked: ReadonlySet<number>,
  mark: "gone" | "new"
): Piece[] {
  const out: Piece[] = [];
  // Words stand at the even places, the space between two of them at the odd ones.
  text.split(/(\s+)/).forEach((part, place) => {
    const word = Math.floor(place / 2);
    const on =
      marked.has(word) && (place % 2 === 0 || marked.has(word + 1))
        ? mark
        : null;
    const last = out[out.length - 1];
    if (last?.mark === on) last.text += part;
    else out.push({ text: part, mark: on });
  });
  return out;
}

/**
 * Where more than half of the earlier text went and something else came, the marks
 * would leave a few small words in odd places, and nobody could read the earlier
 * text. Both are then shown without marks. Of the 14 such pairs that the suggestions
 * of January 2027 make with their rules, 10 lost at least 0.60 and 4 at most 0.36.
 */
export function changedWords(
  before: string,
  now: string
): { before: Piece[]; now: Piece[] } {
  const was = before.split(/\s+/);
  const is = now.split(/\s+/);
  const gone = new Set<number>();
  const came = new Set<number>();
  for (const line of diffLines(was.join("\n"), is.join("\n")).lines) {
    if (line.type === "removed") gone.add((line.oldNumber ?? 0) - 1);
    if (line.type === "added") came.add((line.newNumber ?? 0) - 1);
  }
  const rewritten = came.size > 0 && gone.size > was.length / 2;
  if (before.trim() && now.trim() && rewritten) {
    gone.clear();
    came.clear();
  }
  return {
    before: pieces(before, joined(gone), "gone"),
    now: pieces(now, joined(came), "new"),
  };
}
