/**
 * How a report block shows a number and its change since the compared stop
 * (plan `2026-11-07-interactive-stakeholder-reports-in-the-project-overview`
 * D3, D5).
 *
 * A change is a SHAPE plus a WORD — ↑ up, ↓ down, = no change, + new,
 * ? unknown — and never colour alone: the mark is drawn in one neutral tone,
 * and whether a move is better or worse is said in words (the scale says
 * which way is better; the mark's tooltip and screen-reader text say it of
 * this move).
 */

import { DELTA, improvement, type DeltaKind } from "./vocabulary";

const FEWEST_DECIMALS = 2;
const MOST_DECIMALS = 10;

/** Two numbers this close are one number written by two sums. */
const SAME = 1e-9;

const formats = new Map<number, Intl.NumberFormat>();

function toDecimals(value: number, decimals: number): string {
  let format = formats.get(decimals);
  if (!format) {
    format = new Intl.NumberFormat("en-US", {
      maximumFractionDigits: decimals,
    });
    formats.set(decimals, format);
  }
  return format.format(value);
}

const TINY = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 3 });

/**
 * A snapshot number as the overview writes it: two decimals, or as many more
 * as it takes to stay true. A value that is not a whole number never reads as
 * one (0.004 is not "0", 99.996 is not "100"), and it never reads the same as
 * a different number shown `beside` it (the target it missed, the value it
 * moved from).
 */
export function formatValue(
  value: number,
  ...beside: readonly (number | null | undefined)[]
): string {
  const others = beside.filter(
    (n): n is number =>
      n !== null && n !== undefined && Math.abs(n - value) > SAME
  );
  for (let d = FEWEST_DECIMALS; d <= MOST_DECIMALS; d += 1) {
    const rounded = Number(value.toFixed(d));
    const readsWhole =
      Number.isInteger(rounded) && Math.abs(rounded - value) > SAME;
    const vanished = rounded === 0 && value !== 0;
    if (readsWhole || vanished) continue;
    const text = toDecimals(value, d);
    if (others.every((n) => toDecimals(n, d) !== text)) return text;
  }
  return TINY.format(value);
}

/** The change in a sentence: "up from 2 to 3 since Baseline review (better)". */
export function deltaSentence(
  kind: DeltaKind,
  previous: number | null | undefined,
  current: number | null,
  comparedLabel: string,
  better?: "higher" | "lower"
): string {
  switch (kind) {
    case "new":
      return `new since ${comparedLabel}`;
    case "same":
      return `no change since ${comparedLabel}`;
    case "unknown":
      return current === null
        ? previous === null || previous === undefined
          ? `not measured here or at ${comparedLabel}`
          : `not measured now; it was ${formatValue(previous)} at ${comparedLabel}`
        : `not measured at ${comparedLabel}, so it can't be compared`;
    case "up":
    case "down": {
      const way = better ? improvement(kind, better) : null;
      return `${DELTA[kind].word} from ${formatValue(previous as number, current)} to ${formatValue(current as number, previous)} since ${comparedLabel}${way ? ` (${way})` : ""}`;
    }
  }
}

export function DeltaMark({
  kind,
  previous,
  current,
  comparedLabel,
  better,
}: {
  kind: DeltaKind;
  previous: number | null | undefined;
  current: number | null;
  comparedLabel: string;
  better?: "higher" | "lower";
}) {
  const { shape, word } = DELTA[kind];
  const sentence = deltaSentence(
    kind,
    previous,
    current,
    comparedLabel,
    better
  );
  return (
    <span
      className="ml-2 inline-flex items-baseline gap-0.5 text-xs text-muted-foreground"
      title={sentence}
      data-delta={kind}
    >
      <span aria-hidden>{shape}</span>
      <span>{word}</span>
      <span className="sr-only">: {sentence}</span>
    </span>
  );
}
