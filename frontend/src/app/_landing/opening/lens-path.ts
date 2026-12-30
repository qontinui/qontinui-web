/**
 * The path the Q takes while it writes the opening statement: along every line at a steady pace, with a
 * quick return to the next. A word is written once the middle of the glass has passed the middle of the
 * word. Pure geometry, so the pace can be tested without a browser.
 */

export interface MeasuredWord {
  left: number;
  width: number;
  /** The middle of the word's line. */
  y: number;
  /** Letters, the space after it included: what the time it gets goes by. */
  letters: number;
  /** Radius of the glass over this word. */
  glass: number;
}

export interface Row {
  y: number;
  from: number;
  to: number;
  glass: number;
  /** Seconds: when the glass begins this line and how long it takes. */
  start: number;
  sweep: number;
}

export interface SweepPlan {
  rows: readonly Row[];
  /** The line each word stands on, in the order of the words. */
  lines: readonly number[];
  total: number;
}

/**
 * Words written in a minute, the returns included. People read about 240 a minute silently (Brysbaert
 * 2019); this stays a little ahead of them (operator, 2026-12-26).
 */
export const PACE = 275;
/** Seconds for the return to the next line, and the most all of them may take of the whole. */
const BACK = 0.22;
const MOST_BACK = 0.25;

const easeInOut = (t: number) =>
  t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
const between = (from: number, to: number, share: number) =>
  from + (to - from) * share;

/** The words come in reading order; a new line begins where the next word stands further to the left or lower. */
export function planSweeps(words: readonly MeasuredWord[]): SweepPlan {
  const rows: (Row & { letters: number })[] = [];
  const lines = words.map(({ left, width, y, letters, glass }) => {
    const row = rows.at(-1);
    if (row && Math.abs(y - row.y) < glass * 0.3 && left >= row.to - 1) {
      row.to = left + width;
      row.letters += letters;
    } else {
      rows.push({
        y,
        from: left,
        to: left + width,
        glass,
        letters,
        start: 0,
        sweep: 0,
      });
    }
    return rows.length - 1;
  });
  const total = (words.length / PACE) * 60;
  const back =
    rows.length > 1
      ? Math.min(BACK, (total * MOST_BACK) / (rows.length - 1))
      : 0;
  const letters = rows.reduce((sum, row) => sum + row.letters, 0);
  const writing = total - back * Math.max(0, rows.length - 1);
  let start = 0;
  for (const row of rows) {
    row.start = start;
    row.sweep = (row.letters / letters) * writing;
    start += row.sweep + back;
  }
  return { rows, lines, total };
}

export interface SweepState {
  x: number;
  y: number;
  glass: number;
  row: number;
  /** True while the glass is on its way to the next line. */
  returning: boolean;
}

export function sweepAt(
  { rows, total }: SweepPlan,
  seconds: number
): SweepState {
  const t = Math.min(total, Math.max(0, seconds));
  const next = rows.findIndex(({ start }) => start > t);
  const index = (next < 0 ? rows.length : next) - 1;
  const row = rows[index];
  if (!row) return { x: 0, y: 0, glass: 0, row: 0, returning: false };
  const after = rows[index + 1];
  const within = t - row.start;
  if (within <= row.sweep || !after) {
    const x = between(row.from, row.to, Math.min(1, within / row.sweep));
    return { x, y: row.y, glass: row.glass, row: index, returning: false };
  }
  const share = easeInOut(
    (within - row.sweep) / (after.start - row.start - row.sweep)
  );
  return {
    x: between(row.to, after.from, share),
    y: between(row.y, after.y, share),
    glass: between(row.glass, after.glass, share),
    row: index,
    returning: true,
  };
}

/** Whether the word on `line` whose middle is at `x` has been written. */
export function isWritten(state: SweepState, line: number, x: number): boolean {
  if (line !== state.row) return line < state.row;
  return state.returning || x <= state.x;
}
