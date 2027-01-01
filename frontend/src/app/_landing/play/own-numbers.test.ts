// @vitest-environment node
import { describe, expect, it } from "vitest";

import { withOwnFigures } from "./figures";
import { OWN_ROWS, numberIn, ownValues, understood } from "./own-numbers";
import { numberText } from "./words";

const rowOf = (id: string) => {
  const row = OWN_ROWS.find((one) => one.id === id);
  if (!row) throw new Error(`${id} cannot be changed`);
  return row;
};

describe("a number that somebody types", () => {
  it.each<[string, number]>([
    ["12", 12],
    ["  12 ", 12],
    ["2,5", 2.5],
    ["2.5", 2.5],
    ["2,50", 2.5],
    ["1,1234", 1.1234],
    ["5.", 5],
    [",5", 0.5],
    [".125", 0.125],
    // Exactly three digits follow: thousands, unless the number before them is 0.
    ["1.500", 1_500],
    ["1,500", 1_500],
    ["75.250", 75_250],
    ["0.125", 0.125],
    ["0,125", 0.125],
    ["00,125", 0.125],
    ["1,234,567", 1_234_567],
    ["1.234.567", 1_234_567],
    ["1.234,5", 1_234.5],
    ["1,234.5", 1_234.5],
    ["1.234,567", 1_234.567],
    ["75 250", 75_250],
    ["75\u00a0250,50", 75_250.5],
    ["75'250", 75_250],
    ["€ 75.250", 75_250],
    ["75.250 €", 75_250],
    ["$1,500", 1_500],
    ["12,5 %", 12.5],
    ["-5", -5],
    ["−5", -5],
    ["+5", 5],
    ["0", 0],
    ["-0", 0],
    // As many decimals as the page shows.
    ["1.00004", 1],
  ])("%s is %d", (text, value) => {
    expect(numberIn(text)).toBe(value);
  });
  it.each([
    "",
    " ",
    "abc",
    "1e3",
    "0x10",
    "1,2,3",
    "1,23,456",
    "1.234.56",
    "1 2",
    "12 km",
    "..",
    ",",
    "-",
    "--5",
    "0,500,000",
    "1,234.567,8",
    "9".repeat(400),
  ])("“%s” is none", (text) => {
    expect(numberIn(text)).toBeNull();
  });
});

describe("a field", () => {
  it("begins with our figure, which it reads back as the same number", () => {
    expect(OWN_ROWS).toHaveLength(39);
    for (const row of OWN_ROWS) {
      expect(numberIn(numberText(row.value)), row.id).toBe(row.value);
    }
  });
  it("takes the smallest and the largest value of each row, and nothing beyond them", () => {
    for (const row of OWN_ROWS) {
      const read = (value: number) => understood(row, numberText(value));
      for (const value of [row.least, row.most]) {
        expect(read(value), row.id).toEqual({ kind: "own", value });
        expect(() => withOwnFigures({ [row.id]: value })).not.toThrow();
      }
      for (const value of [row.least - 1, row.most + 1]) {
        expect(read(value), row.id).toEqual({ kind: "outside", value });
      }
    }
  });
  it("is ours while it is empty or untouched, and asks for whole days where the game counts them", () => {
    const row = rowOf("settle");
    expect(understood(row, undefined)).toEqual({ kind: "ours" });
    expect(understood(row, "  ")).toEqual({ kind: "ours" });
    expect(understood(row, "two")).toEqual({ kind: "unreadable" });
    expect(understood(row, "10,5")).toEqual({ kind: "parts", value: 10.5 });
    expect(understood(rowOf("setup"), "10,5")).toEqual({
      kind: "own",
      value: 10.5,
    });
  });
  it("counts only when it is right, and is not ours anyway", () => {
    expect(
      ownValues({
        talk: "7,5",
        settle: "abc",
        "on-top": "101",
        "pay-developer": "75.250",
        office: "",
        "speed-large": "5",
      })
    ).toEqual({ talk: 7.5, "speed-large": 5 });
  });
});
