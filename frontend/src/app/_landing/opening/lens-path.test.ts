import { describe, expect, it } from "vitest";

import { STATEMENT } from "../statement";
import { isWritten, planSweeps, sweepAt, type MeasuredWord } from "./lens-path";

const FRAME = 1 / 60;
/** The statement laid out as a browser would: the headline's lines, then the text's, at this letter width. */
function laidOut(
  width: number,
  headline: number,
  text: number
): MeasuredWord[] {
  let top = 80;
  return STATEMENT.map(({ text: words }) => words)
    .reduce<string[]>(
      (blocks, sentence, i) =>
        i < 2
          ? [...blocks, sentence]
          : [blocks[0] ?? "", `${blocks[1]} ${sentence}`],
      []
    )
    .flatMap((block, i) => {
      const size = i === 0 ? headline : text;
      let x = 40;
      const words = block.split(" ").map((word) => {
        const wide = word.length * size * 0.5;
        if (x + wide > 40 + width) {
          x = 40;
          top += size * 1.3;
        }
        const left = x;
        x += wide + size * 0.25;
        return {
          left,
          width: wide,
          y: top,
          letters: word.length + 1,
          glass: Math.max(30, size),
        };
      });
      top += size * 3;
      return words;
    });
}
const LAYOUTS = [
  { name: "1920 px", words: laidOut(1700, 116, 30) },
  { name: "1280 px", words: laidOut(1160, 82, 22) },
  { name: "390 px", words: laidOut(350, 36, 17) },
];

describe.each(LAYOUTS)(
  "the Q's path over the statement at $name",
  ({ words }) => {
    const plan = planSweeps(words);
    const writtenAt = (seconds: number) => {
      const state = sweepAt(plan, seconds);
      return words.map(({ left, width }, i) =>
        isWritten(state, plan.lines[i] ?? -1, left + width / 2)
      );
    };

    it("has written no word at the start and every word at the end", () => {
      expect(writtenAt(0)).not.toContain(true);
      expect(writtenAt(plan.total)).not.toContain(false);
    });

    it("writes the words in reading order and never takes one back", () => {
      for (let t = 0; t <= plan.total; t += FRAME * 3) {
        const now = writtenAt(t);
        const first = now.indexOf(false);
        expect(first < 0 || !now.slice(first).includes(true)).toBe(true);
      }
    });

    it("stays a little ahead of a reader, everywhere in the text", () => {
      const pace = (words.length / plan.total) * 60;
      expect(pace).toBeGreaterThan(245);
      expect(pace).toBeLessThan(300);
      // No quarter of the text rushes past: letters written in each stretch, against the whole's average.
      const letters = words.reduce((sum, word) => sum + word.letters, 0);
      const done = (t: number) =>
        writtenAt(t).reduce(
          (sum, yes, i) => sum + (yes ? (words[i]?.letters ?? 0) : 0),
          0
        );
      for (let part = 0; part < 4; part += 1) {
        const share =
          (done(((part + 1) / 4) * plan.total) -
            done((part / 4) * plan.total)) /
          letters;
        expect(share).toBeGreaterThan(0.17);
        expect(share).toBeLessThan(0.33);
      }
    });

    it("moves without a jump and stays on the last word when it is over", () => {
      let before = sweepAt(plan, 0);
      for (let t = FRAME; t <= plan.total + 1; t += FRAME) {
        const now = sweepAt(plan, t);
        expect(Math.hypot(now.x - before.x, now.y - before.y)).toBeLessThan(
          260
        );
        expect(now.row).toBeGreaterThanOrEqual(before.row);
        before = now;
      }
      expect(before).toEqual(sweepAt(plan, plan.total));
    });
  }
);

it("has nothing to do where there is nothing to write", () => {
  const plan = planSweeps([]);
  expect(plan.total).toBe(0);
  expect(sweepAt(plan, 1)).toEqual({
    x: 0,
    y: 0,
    glass: 0,
    row: 0,
    returning: false,
  });
});
