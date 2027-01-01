import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { CostSummary } from "../../_lib/costs-api";
import { CostHeadline } from "./CostHeadline";

const SUMMARY: CostSummary = {
  today: "2026-11-02",
  base_currency: "EUR",
  currencies: [],
  categories: [],
  months: [],
  periods: [],
  awaiting_delivery_count: 0,
  awaiting_amount_count: 0,
};
const LABOUR: NonNullable<CostSummary["labour"]> = {
  billing: "day_rates",
  hours: "12.50",
  person_days: "1.5625",
  costs: [{ currency: "EUR", amount_micros: 800_000_000 }],
  unpriced_entries: 0,
};
const BASE: NonNullable<CostSummary["base"]> = {
  spent_to_date_micros: 92_000_000,
  this_month_micros: 0,
  labour_micros: 0,
  total_micros: 92_000_000,
  partial: false,
  rates: [],
};
const USD = {
  currency: "USD",
  rate: "0.92",
  as_of: "2026-03-31",
  original_micros: 100_000_000,
  base_micros: 92_000_000,
};

function show(over: Partial<CostSummary>) {
  render(<CostHeadline summary={{ ...SUMMARY, ...over }} />);
  const text = (id: string) =>
    document
      .querySelector(`[data-ui-bridge-id="overview.costs.header.${id}"]`)
      ?.textContent?.replace(/\u00a0/g, " ") ?? null;
  return { converted: text("converted"), time: text("time") };
}

describe("the total in the base currency", () => {
  it("names the rates it used", () => {
    expect(show({ base: { ...BASE, rates: [USD] } }).converted).toBe(
      "€92 in all, at your exchange rates: 1 USD = 0.92 EUR (31 Mar 2026)."
    );
  });

  it("names each currency it leaves out", () => {
    const missing_rates = ["CHF", "GBP"].map((currency) => ({
      currency,
      reason: "no_rate" as const,
      original_micros: 1,
    }));
    expect(
      show({ base: { ...BASE, rates: [USD], partial: true }, missing_rates })
        .converted
    ).toContain("Leaves out CHF, GBP: there is no exchange rate for CHF, GBP");
    document.body.innerHTML = "";
    expect(show({ base: null, missing_rates }).converted).toBe(
      "There is no exchange rate for CHF, GBP yet, so there is no total in EUR."
    );
  });

  it("says a rate that is there and can't be read, not that there is none", () => {
    const missing_rates = [
      { currency: "CHF", reason: "no_rate" as const, original_micros: 1 },
      {
        currency: "GBP",
        reason: "unreadable_rate" as const,
        original_micros: 1,
      },
    ];
    expect(show({ base: null, missing_rates }).converted).toBe(
      "There is no exchange rate for CHF yet and the exchange rate for GBP can’t be read, so there is no total in EUR."
    );
  });

  it("is absent where it would repeat the figure above it", () => {
    expect(show({ base: BASE, missing_rates: [] }).converted).toBeNull();
  });

  it("adds logged time that is billed", () => {
    expect(
      show({
        labour: LABOUR,
        base: {
          ...BASE,
          labour_micros: 800_000_000,
          total_micros: 892_000_000,
        },
      }).converted
    ).toBe("€892 in all, with logged time.");
  });
});

describe("logged time in the headline", () => {
  it("says the hours, the days and the cost", () => {
    expect(show({ labour: LABOUR }).time).toBe(
      "Time logged: 12.5 hours, 1.6 days of one person, costing €800."
    );
  });

  it("says what has no cost instead of counting it as none", () => {
    expect(
      show({ labour: { ...LABOUR, costs: [], unpriced_entries: 2 } }).time
    ).toBe(
      "Time logged: 12.5 hours, 1.6 days of one person. Leaves out the cost of 2 entries with no day rate."
    );
  });

  it("is absent when none is logged, and from an older backend", () => {
    expect(
      show({ labour: { ...LABOUR, hours: "0.00", person_days: "0" } }).time
    ).toBeNull();
    document.body.innerHTML = "";
    expect(show({})).toEqual({ converted: null, time: null });
  });
});
