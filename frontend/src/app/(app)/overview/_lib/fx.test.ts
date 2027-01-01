import { describe, expect, it } from "vitest";
import {
  rateProblem,
  rateRows,
  rateText,
  ratesToStore,
  rebaseRates,
  sameRates,
  type RateRow,
} from "./fx";

const row = (over: Partial<RateRow>): RateRow => ({
  currency: "USD",
  rate: "0.92",
  asOf: "",
  ...over,
});

describe("stored exchange rates as rows", () => {
  it("reads every stored shape, and leaves one it can't read empty", () => {
    expect(
      rateRows({
        USD: { rate: "0.92", as_of: "2026-03-31", note: "bank" },
        CHF: "1.05",
        GBP: 1.2,
        JPY: { rate: null },
      })
    ).toEqual([
      { currency: "CHF", rate: "1.05", asOf: "" },
      { currency: "GBP", rate: "1.2", asOf: "" },
      { currency: "JPY", rate: "", asOf: "" },
      { currency: "USD", rate: "0.92", asOf: "2026-03-31" },
    ]);
  });

  it("stores an untouched rate exactly as read, and keeps a changed one's note", () => {
    const stored = {
      CHF: "1.05",
      USD: { rate: "0.92", as_of: "2026-03-31", note: "bank" },
    };
    const rows = rateRows(stored);
    expect(
      ratesToStore([rows[0]!, { ...rows[1]!, rate: " 0.95 " }], stored)
    ).toStrictEqual({
      CHF: "1.05",
      USD: { rate: "0.95", as_of: "2026-03-31", note: "bank" },
    });
  });

  it("drops a removed rate, and a row left blank", () => {
    expect(
      ratesToStore([row({ currency: "", rate: "" })], { USD: "0.92" })
    ).toEqual({});
  });
});

describe("rateProblem", () => {
  it.each([
    [[row({})], null],
    [[row({ currency: "", rate: "" })], null],
    [[row({ currency: "usd" }), row({ currency: "CHF" })], null],
    [[row({ currency: "US" })], /not a currency/],
    [[row({ currency: "eur" })], /base currency, so it needs no rate/],
    [[row({}), row({ currency: "usd" })], /listed twice/],
    [[row({ rate: "" })], /how much EUR one USD/],
    [[row({ rate: "0" })], /how much EUR one USD/],
    [[row({ rate: "0.000" })], /how much EUR one USD/],
    [[row({ rate: "-1" })], /how much EUR one USD/],
    [[row({ rate: "0,92" })], /how much EUR one USD/],
    [[row({ rate: "0.123456789" })], /how much EUR one USD/],
    [[row({ asOf: "2026-13-01" })], /must be a date/],
  ])("%j", (rows, expected) => {
    const problem = rateProblem(rows, "EUR");
    if (expected === null) expect(problem).toBeNull();
    else expect(problem).toMatch(expected);
  });
});

describe("rebaseRates", () => {
  const opened = { CHF: { rate: "1.05" }, USD: { rate: "0.92" } };
  const chf = row({ currency: "CHF", rate: "1.05" });

  it("keeps what somebody else changed where I changed nothing", () => {
    const now = { CHF: { rate: "1.07" }, GBP: { rate: "1.15" } };
    // They changed CHF, removed USD and added GBP; I added SEK.
    const mine = [chf, row({}), row({ currency: "SEK", rate: "0.09" })];
    expect(rebaseRates(mine, opened, now)).toEqual({
      rates: { ...now, SEK: { rate: "0.09" } },
      undone: [],
    });
  });

  it("names what of theirs saving mine would undo", () => {
    const now = { CHF: { rate: "1.07" } };
    const mine = [row({ rate: "0.95" })]; // USD changed, CHF removed
    expect(rebaseRates(mine, opened, now)).toEqual({
      rates: { USD: { rate: "0.95" } },
      undone: [
        { currency: "CHF", theirs: row({ currency: "CHF", rate: "1.07" }) },
        { currency: "USD", theirs: null },
      ],
    });
  });

  it("finds nothing undone where we agree", () => {
    const now = { ...opened, USD: { rate: "0.950" } };
    expect(
      rebaseRates([chf, row({ rate: "0.95" })], opened, now).undone
    ).toEqual([]);
  });
});

it("compares rates by what they say, not how they are written", () => {
  expect(sameRates({ USD: "0.920" }, { USD: { rate: "0.92" } })).toBe(true);
  expect(sameRates({ USD: "0.92" }, { USD: "0.93" })).toBe(false);
  expect(
    sameRates({ USD: "0.92" }, { USD: { rate: "0.92", as_of: "2026-03-31" } })
  ).toBe(false);
  expect(sameRates({ USD: "0.92" }, {})).toBe(false);
});

it("writes a rate as what one unit is worth", () => {
  const day = () => "31 Mar 2026";
  expect(rateText(row({}), "EUR", day)).toBe("1 USD = 0.92 EUR");
  expect(rateText(row({ asOf: "2026-03-31" }), "EUR", day)).toBe(
    "1 USD = 0.92 EUR (31 Mar 2026)"
  );
});
