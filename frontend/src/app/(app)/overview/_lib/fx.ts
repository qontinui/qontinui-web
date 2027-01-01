/**
 * The project's exchange rates as the Costs page edits them: what is stored in
 * `settings.fx_rates`, as rows, and back.
 *
 * A rate is **units of the base currency per one unit of the other**: with a
 * base of EUR, `{"USD": {"rate": "0.92"}}` makes 1 USD = 0.92 EUR. Every rate
 * is entered by hand; there is no live feed, and a currency with no rate is
 * left out of a converted figure, which says so. Pure: no React, no network.
 */

import { isIsoDay } from "@/components/overview/editing/fields";

export interface RateRow {
  currency: string;
  rate: string;
  /** The day the rate was taken, or empty. */
  asOf: string;
}

type StoredRates = Record<string, unknown>;

/** One stored rate as a row. A rate saved as a bare number reads as its rate;
 *  one that is neither leaves the field empty to be filled in. */
function rowOf(currency: string, value: unknown): RateRow {
  const fields =
    value !== null && typeof value === "object"
      ? (value as Record<string, unknown>)
      : { rate: value };
  const { rate, as_of } = fields;
  return {
    currency,
    rate: typeof rate === "string" || typeof rate === "number" ? `${rate}` : "",
    asOf: typeof as_of === "string" ? as_of : "",
  };
}

export function rateRows(stored: StoredRates): RateRow[] {
  return Object.keys(stored)
    .sort()
    .map((code) => rowOf(code, stored[code]));
}

/** Up to ten digits before the point and eight after: the stored column. */
const RATE = /^(?=.*[1-9])\d{0,10}(\.\d{1,8})?$/;

/** Why the rows cannot be saved, or null. An entirely blank row is ignored. */
export function rateProblem(rows: RateRow[], base: string): string | null {
  const seen = new Set<string>();
  for (const row of rows) {
    const code = row.currency.trim().toUpperCase();
    const rate = row.rate.trim();
    if (code === "" && rate === "") continue;
    if (!/^[A-Za-z]{3}$/.test(row.currency.trim()))
      return `“${row.currency.trim()}” is not a currency. Use a code such as USD or EUR.`;
    if (code === base)
      return `${code} is the base currency, so it needs no rate.`;
    if (seen.has(code)) return `${code} is listed twice.`;
    seen.add(code);
    if (!RATE.test(rate))
      return `Enter how much ${base} one ${code} is worth, as a number such as 0.92.`;
    if (row.asOf !== "" && !isIsoDay(row.asOf))
      return `The day for ${code} must be a date, e.g. 2026-03-31.`;
  }
  return null;
}

/** The rates to store. A row nobody changed goes back exactly as it was read,
 *  and a changed one keeps the stored note. */
export function ratesToStore(
  rows: RateRow[],
  stored: StoredRates
): StoredRates {
  const out: StoredRates = {};
  for (const row of rows) {
    const code = row.currency.trim().toUpperCase();
    if (code === "") continue;
    const was = code in stored ? rowOf(code, stored[code]) : null;
    if (was && was.rate === row.rate.trim() && was.asOf === row.asOf) {
      out[code] = stored[code];
      continue;
    }
    const note = (stored[code] as { note?: unknown } | null | undefined)?.note;
    out[code] = {
      rate: row.rate.trim(),
      ...(row.asOf ? { as_of: row.asOf } : {}),
      ...(typeof note === "string" && note ? { note } : {}),
    };
  }
  return out;
}

/** Whether two sets of rates say the same. The server stores a rate in its
 *  shortest form, so `0.920` reads back as `0.92`. */
export function sameRates(a: StoredRates, b: StoredRates): boolean {
  const key = (stored: StoredRates) =>
    JSON.stringify(
      rateRows(stored).map((r) => [r.currency, Number(r.rate), r.asOf])
    );
  return key(a) === key(b);
}

/** The rates being typed, and the stored ones they were started from. */
export interface RatesDraft {
  base: string;
  opened: StoredRates;
  rows: RateRow[];
}

/** Somebody else's change that saving mine would undo; `theirs` is null where
 *  they removed the rate. */
export interface Undone {
  currency: string;
  theirs: RateRow | null;
}

/**
 * My rates on top of what is stored now: a currency I left as it was `opened`
 * takes the stored rate, and one I changed keeps mine. `undone` names each
 * that somebody else changed differently meanwhile.
 */
export function rebaseRates(
  rows: RateRow[],
  opened: StoredRates,
  now: StoredRates
): { rates: StoredRates; undone: Undone[] } {
  const mine = ratesToStore(rows, opened);
  const one = (from: StoredRates, code: string): StoredRates =>
    code in from ? { [code]: from[code] } : {};
  const rates: StoredRates = {};
  const undone: Undone[] = [];
  const codes = new Set([opened, mine, now].flatMap(Object.keys));
  for (const code of [...codes].sort()) {
    const [was, my, their] = [opened, mine, now].map((r) => one(r, code)) as [
      StoredRates,
      StoredRates,
      StoredRates,
    ];
    const changed = !sameRates(was, my);
    Object.assign(rates, changed ? my : their);
    if (changed && !sameRates(was, their) && !sameRates(my, their))
      undone.push({ currency: code, theirs: rateRows(their)[0] ?? null });
  }
  return { rates, undone };
}

/** "1 USD = 0.92 EUR (31 Mar 2026)". */
export function rateText(
  row: { currency: string; rate: string; asOf?: string | null },
  base: string,
  day: (iso: string) => string | null
): string {
  const taken = row.asOf ? day(row.asOf) : null;
  return `1 ${row.currency} = ${row.rate} ${base}${taken ? ` (${taken})` : ""}`;
}
