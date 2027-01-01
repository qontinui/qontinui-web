import {
  render,
  screen,
} from "@/components/overview/__fixtures__/renderInTeamView";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ fetchEstimateComparison: vi.fn() }));
vi.mock("../../_lib/effort-api", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...api,
}));

import type {
  ComparisonFigures,
  EstimateComparison as Comparison,
} from "../../_lib/effort-api";
import { EstimateComparison } from "./EstimateComparison";

const FIGURES: ComparisonFigures = {
  planned_person_days: "10.00",
  logged_person_days: "12.50",
  logged_hours: "100.00",
  difference_person_days: "2.50",
  planned_fee_micros: 5_000_000_000,
  logged_cost_micros: 6_250_000_000,
  difference_micros: 1_250_000_000,
  no_cost_reason: null,
};
const NONE = {
  logged_hours: "0",
  logged_person_days: "0",
  logged_cost_micros: null,
};
const COMPARISON: Comparison = {
  estimate_id: "e1",
  estimate_name: "Estimate v1",
  labour_billing: "day_rates",
  currency: "EUR",
  phases: [{ ...FIGURES, phase_id: "p1", code: "A1", name: "Discovery" }],
  no_phase: NONE,
  other_estimates: NONE,
  client_side_hours: "0",
  total: FIGURES,
};

async function show(over: Partial<Comparison>) {
  api.fetchEstimateComparison.mockResolvedValue({ ...COMPARISON, ...over });
  render(<EstimateComparison projectId="t1" hold={false} refreshToken={0} />);
}
const rows = async () => {
  await screen.findByRole("table");
  return screen
    .getAllByRole("row")
    .slice(1)
    .map((r) => [...r.children].map((c) => c.textContent));
};

describe("EstimateComparison", () => {
  beforeEach(() => vi.clearAllMocks());

  it("sets the logged work beside the planned, per phase and in all", async () => {
    await show({});
    expect(await rows()).toEqual([
      ["A1 Discovery", "10", "12.5", "+2.5", "€5,000", "€6,250", "+€1,250"],
      ["Total", "10", "12.5", "+2.5", "€5,000", "€6,250", "+€1,250"],
    ]);
  });

  it("keeps time on no planned phase in rows of its own", async () => {
    await show({
      no_phase: {
        logged_hours: "4",
        logged_person_days: "0.5",
        logged_cost_micros: null,
      },
    });
    expect((await rows())[1]).toEqual([
      "No phase",
      "—",
      "0.5",
      "—",
      "—",
      "—",
      "—",
    ]);
  });

  it("says why there is no cost to compare", async () => {
    await show({
      total: {
        ...FIGURES,
        logged_cost_micros: null,
        difference_micros: null,
        no_cost_reason: "time_not_priced",
      },
    });
    expect((await rows()).at(-1)!.slice(4)).toEqual(["€5,000", "—", "—"]);
    expect(
      screen.getByText(/Some of the logged time has no day rate/)
    ).toBeTruthy();
  });

  it("leaves the cost columns out where labour is not billed by day", async () => {
    await show({ labour_billing: "unbilled" });
    expect((await rows())[0]).toHaveLength(4);
  });

  it("says there is no baseline rather than comparing with nothing", async () => {
    await show({ estimate_id: null, estimate_name: null, total: null });
    expect(
      await screen.findByText(/No estimate is marked as the baseline yet/)
    ).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });
});
