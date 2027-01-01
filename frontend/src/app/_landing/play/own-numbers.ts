import { FIGURES, type FigureRow } from "./figures";

/** "With your own figures": what somebody typed, as a number. */

/** The rows that a visitor can change. */
export type OwnRow = FigureRow & { value: number; least: number; most: number };
export const OWN_ROWS: readonly OwnRow[] = FIGURES.filter(
  (row): row is OwnRow => row.least !== undefined
);

/** What is typed, by the id of its row; a row that nobody has touched is not in it. */
export type Typed = Readonly<Record<string, string>>;

/** As many decimals as the page shows, so that it calculates with the number it shows. */
const inShown = (value: number) => Number(value.toFixed(4));

/**
 * The comma or the point is the decimal sign, except when exactly three digits follow and the number
 * before it is not 0: then it parts the thousands, as spaces and apostrophes do. Null when it is not a
 * number.
 */
export function numberIn(text: string): number | null {
  const [, sign = "", digits = ""] =
    /^([-−+]?)\s*[€$]?\s*(.*?)\s*[€$%]?$/s.exec(text.trim()) ?? [];
  const valueOf = (whole: string, decimals = "") => {
    const value = inShown(Number(`${whole.replace(/\D/g, "")}.${decimals}0`));
    if (!Number.isFinite(value)) return null;
    return sign && sign !== "+" && value > 0 ? -value : value;
  };
  if (/^\d+[.,]?$/.test(digits)) return valueOf(digits);
  const [, before = "", after = ""] = /^(\d*)[.,](\d+)$/.exec(digits) ?? [];
  if (after) {
    return after.length === 3 && Number(before) !== 0
      ? valueOf(before + after)
      : valueOf(before || "0", after);
  }
  const [, thousands, , decimals] =
    /^([1-9]\d{0,2}([.,'’\s])\d{3}(?:\2\d{3})*)(?:(?!\2)[.,](\d+))?$/.exec(
      digits
    ) ?? [];
  return thousands ? valueOf(thousands, decimals) : null;
}

/** What the page makes of a field. */
export type Understood =
  | { kind: "ours" }
  | { kind: "own"; value: number }
  | { kind: "unreadable" }
  | { kind: "outside"; value: number }
  /** The game counts in whole days. */
  | { kind: "parts"; value: number };
export function understood(
  { least, most, unit }: OwnRow,
  text: string | undefined
): Understood {
  if (!text?.trim()) return { kind: "ours" };
  const value = numberIn(text);
  if (value === null) return { kind: "unreadable" };
  if (value < least || value > most) return { kind: "outside", value };
  if (unit === "days" && !Number.isInteger(value)) {
    return { kind: "parts", value };
  }
  return { kind: "own", value };
}

/** The visitor's numbers that count, by the id of their row; without those that are ours anyway. */
export const ownValues = (typed: Typed): Record<string, number> =>
  Object.fromEntries(
    OWN_ROWS.flatMap((row) => {
      const read = understood(row, typed[row.id]);
      return read.kind === "own" && read.value !== row.value
        ? [[row.id, read.value] as const]
        : [];
    })
  );
