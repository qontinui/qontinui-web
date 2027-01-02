/**
 * The dates the two documents hold: a day, `YYYY-MM-DD`, without a time. Pure.
 */

import { HALF_A_YEAR } from "../../_lib/words";

const DAY_OF_YEAR = { day: "numeric", month: "long", timeZone: "UTC" } as const;
const NEAR = new Intl.DateTimeFormat("en-GB", DAY_OF_YEAR);
const FAR = new Intl.DateTimeFormat("en-GB", {
  ...DAY_OF_YEAR,
  year: "numeric",
});

/** The day of `moment` in the operator's own time zone. */
export function dateOf(moment: Date): string {
  return moment.toLocaleDateString("en-CA");
}

/** "17 October", with the year when it is more than half a year away. */
export function dateInWords(date: string, now: Date): string {
  const day = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(day)) return date;
  const far = Math.abs(now.getTime() - day) > HALF_A_YEAR;
  return (far ? FAR : NEAR).format(day);
}

/** "4 January at 14:02" for an ISO time, "4 January" for a day. */
export function momentInWords(moment: string, now: Date): string {
  const at = new Date(moment);
  if (!moment.includes("T") || Number.isNaN(at.getTime())) {
    return dateInWords(moment, now);
  }
  const time = at.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });
  return `${dateInWords(dateOf(at), now)} at ${time}`;
}
