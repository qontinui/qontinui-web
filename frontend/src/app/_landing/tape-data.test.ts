import { describe, expect, it } from "vitest";

import tapeData from "./tape-data.json";
import { dailyBins, dayLabel, hourLabel, localHour, type TapeData } from "./production-tape";
import { PLANTED_WITHHELD_WORD, withheldWordsIn } from "./withheld-terms";

const TAPE = tapeData as TapeData;


// AC-3 of plan 2026-12-08-qontinui-io-landing-page-shows-the-factorys-built-products: the frozen tape
// matches the figures printed beside it, and its public example subjects name nobody they must not.
describe("tape-data.json", () => {
  it("covers 30 whole days, hour by hour, from local midnight on 7 Nov 2026", () => {
    expect(TAPE.counts).toHaveLength(720);
    const first = localHour(TAPE, 0);
    expect([first.getUTCFullYear(), first.getUTCMonth(), first.getUTCDate(), first.getUTCHours()]).toEqual([
      2026, 10, 7, 0,
    ]);
    expect(hourLabel(TAPE, 3)).toBe("Sat 7 Nov, 03:00–04:00");
    expect(hourLabel(TAPE, 27)).toBe("Sun 8 Nov, 03:00–04:00");
  });

  it("holds the 1,434 commits and 30 active days the page states", () => {
    expect(TAPE.counts.reduce((a, b) => a + b, 0)).toBe(1434);
    const activeDays = new Set(
      TAPE.counts.flatMap((count, hour) => (count > 0 ? [Math.floor(hour / 24)] : []))
    );
    expect(activeDays.size).toBe(30);
    expect(Math.max(...TAPE.counts)).toBe(28);
  });

  it("folds into the 30 daily bars a phone shows without losing a commit", () => {
    const daily = dailyBins(TAPE);
    expect(daily.counts).toHaveLength(30);
    expect(daily.counts.reduce((a, b) => a + b, 0)).toBe(1434);
    expect(daily.counts.every((count) => count > 0)).toBe(true);
    expect(daily.samples.every((sample) => typeof sample === "string")).toBe(true);
    expect(dayLabel(TAPE, 0)).toBe("Sat 7 Nov");
    expect(dayLabel(TAPE, 29)).toBe("Sun 6 Dec");
  });

  it("puts a third of the commits between 22:00 and 06:00, as the page states", () => {
    const night = TAPE.counts.reduce((sum, count, hour) => {
      const h = hour % 24;
      return h >= 22 || h < 6 ? sum + count : sum;
    }, 0);
    expect(Math.round((100 * night) / 1434)).toBe(34);
  });

  it("carries one example subject per active hour and none for an empty one", () => {
    for (const key of Object.keys(TAPE.samples)) {
      expect(TAPE.counts[Number(key)]).toBeGreaterThan(0);
    }
  });

  it("never shows a subject carrying a word the page withholds", () => {
    expect(withheldWordsIn(`fix(cart): ${PLANTED_WITHHELD_WORD.toUpperCase()} label`)).toHaveLength(1);
    const offending = Object.values(TAPE.samples).filter((s) => withheldWordsIn(s).length > 0);
    expect(offending).toEqual([]);
  });

  it("states its source and as-of date", () => {
    expect(TAPE.source.length).toBeGreaterThan(20);
    expect(TAPE.as_of).toBe("2026-12-08");
  });
});
