import { clock } from "../_lib/words";

/** "at 14:02" for today, else "on 31 December, 14:02". */
export function atTime(iso: string | null, now: number): string {
  const time = clock(iso, now);
  return `${time.includes(",") ? "on" : "at"} ${time}`;
}
