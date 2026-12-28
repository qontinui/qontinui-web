/**
 * BilledFigure: a billed amount over its limit, UNKNOWN never $0, no
 * "not your bill" label (it IS the bill), and nothing at all in presentation
 * mode.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BilledFigure } from "./BilledFigure";
import { COST_EQUIVALENT_LABEL, COST_WITHHELD_TEXT } from "./CostFigure";
import { FixedPresentationMode } from "./PresentationModeProvider";

function figure(
  amountMicros: number | null,
  limitMicros: number | null,
  presenting = false
) {
  const { container } = render(
    <FixedPresentationMode presenting={presenting}>
      <BilledFigure
        amountMicros={amountMicros}
        limitMicros={limitMicros}
        currency="USD"
        data-testid="billed"
      />
    </FixedPresentationMode>
  );
  return { el: screen.getByTestId("billed"), html: container.innerHTML };
}

describe("BilledFigure", () => {
  it.each<[string, number | null, number | null, string]>([
    ["over its limit", 412_500_000, 750_000_000, "$412.50 / $750.00"],
    ["with no limit", 412_500_000, null, "$412.50"],
    ["a sub-cent amount", 4_281, 750_000_000, "$0.0043 / $750.00"],
    ["an amount too small to state", 40, null, "<$0.0001"],
    ["a credit too small to state", -40, null, ">-$0.0001"],
    ["the smallest stated amount", 100, null, "$0.0001"],
    ["a reported zero", 0, 750_000_000, "$0.00 / $750.00"],
    ["credits over usage", -5_000_000, 750_000_000, "-$5.00 / $750.00"],
    ["an unknown amount", null, 750_000_000, "UNKNOWN / $750.00"],
    ["nothing known", null, null, "UNKNOWN"],
    ["an unreadable amount", Number.NaN, null, "UNKNOWN"],
  ])("renders %s", (_name, amount, limit, text) => {
    const { el } = figure(amount, limit);
    expect(el.textContent).toBe(text);
    expect(el).toHaveAttribute("data-cost-figure", "figure");
    expect(el).not.toHaveTextContent(COST_EQUIVALENT_LABEL);
  });

  it("puts no figure in the DOM in presentation mode, not even an attribute", () => {
    const { el, html } = figure(412_500_000, 750_000_000, true);
    expect(el.textContent).toBe(COST_WITHHELD_TEXT);
    expect(el).toHaveAttribute("data-cost-figure", "withheld");
    expect(html).not.toMatch(/412|750|\$/);
  });
});
