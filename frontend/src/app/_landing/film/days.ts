import { chapterById } from "./chapters";
import { NIGHT } from "./project";

/** Which day (and, during the first night, which hour) the film is on at a moment. */

/** Seconds into "Next day" at which the page turns to each day; the last chapter begins with the last turn. */
export const FLIPS: ReadonlyArray<readonly [at: number, day: number]> = [
  [0, 1],
  [5.6, 2],
  [6.4, 3],
  [7.1, 5],
  [7.8, 7],
  [8.5, 9],
  [9.2, 11],
  [9.9, 14],
];
const TURN = 0.55;

/** The day, moving smoothly from one page to the next; `t` is seconds into "Next day". */
export function dayInMorning(t: number): number {
  let day = 1;
  FLIPS.forEach(([at, to], i) => {
    const from = FLIPS[i - 1]?.[1] ?? 1;
    const share = Math.min(1, Math.max(0, (t - at) / TURN));
    if (share > 0) day = from + (to - from) * share;
  });
  return day;
}

/** Seconds into "It builds" at which each line of the night's log appears. */
export const NIGHT_AT = [1.9, 2.6, 3.4, 4.5, 5.6, 6.8, 7.7, 9.3] as const;
const minutes = (clock: string) => {
  const [h = 0, m = 0] = clock.split(":").map(Number);
  return (h < 12 ? h + 24 : h) * 60 + m;
};

/** The hour during the first night, as "22:48"; `t` is seconds into "It builds". */
export function hourAtNight(t: number): string {
  let now = minutes(NIGHT[0]?.time ?? "18:02");
  NIGHT.forEach((entry, i) => {
    const before = NIGHT[i - 1];
    const from = NIGHT_AT[i - 1];
    const to = NIGHT_AT[i];
    if (!before || from === undefined || to === undefined || t <= from) return;
    const share = Math.min(1, (t - from) / (to - from));
    now =
      minutes(before.time) +
      (minutes(entry.time) - minutes(before.time)) * share;
  });
  const total = Math.floor(now) % (24 * 60);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

/** The day at a moment of the whole film. */
export function dayAt(seconds: number): number {
  const morning = chapterById("morning");
  return seconds < morning.from ? 0 : dayInMorning(seconds - morning.from);
}
/** What the film's clock says: the first night runs past midnight, so it has a name instead of a number. */
export function clockAt(seconds: number): string {
  const night = chapterById("build");
  return seconds >= night.from && seconds < night.from + night.seconds
    ? night.day
    : `Day ${Math.round(dayAt(seconds))}`;
}

/** How dark it is, 0 to 1: the first night falls over "It builds" and lifts at its end. */
export function duskAt(seconds: number): number {
  const build = chapterById("build");
  const t = seconds - build.from;
  const ease = (x: number) => x * x * (3 - 2 * x);
  const falling = ease(Math.min(1, Math.max(0, (t + 0.5) / 1.7)));
  const lifting = ease(
    Math.min(1, Math.max(0, (t - (build.seconds - 1.7)) / 1.7))
  );
  return falling * (1 - lifting);
}
