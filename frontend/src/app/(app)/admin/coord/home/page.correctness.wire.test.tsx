/**
 * The Correct? row over coord's body written out by hand: no shared fixture,
 * so the row is held to the wire's own names. Plan
 * `2026-12-09-project-state-reports-the-verification-door-absent-while-it-answers`
 * Phase 2.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { fullBody } from "./__fixtures__/presentationFixture";
import { resetSupplements } from "./__fixtures__/supplementReads";

const httpFetch = vi.fn();
vi.mock("@/services/service-factory", async () => {
  const s = await import("./__fixtures__/supplementReads");
  return {
    httpClient: s.homeTransport(
      (...args: unknown[]) => httpFetch(...args) as Promise<Response>
    ),
  };
});

vi.mock("@/contexts/tenant-context", async () => {
  const f = await import("./__fixtures__/presentationFixture");
  return {
    useTenant: () => ({
      tenants: [{ id: f.TENANT_ID, name: f.TENANT_NAME }],
      activeTenantId: f.TENANT_ID,
      loading: false,
      error: null,
    }),
  };
});

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  usePathname: () => "/admin/coord/home",
}));

import CoordHomePage from "./page";

async function renderPage(correctness: unknown) {
  httpFetch.mockImplementation(
    async () => new Response(JSON.stringify(fullBody({ correctness })))
  );
  render(<CoordHomePage />);
  await waitFor(() =>
    expect(screen.queryByTestId("coord-home.unread")).not.toBeInTheDocument()
  );
}

const row = () => screen.getByTestId("coord-home.correct.row");
const line = (id: string) => screen.getByTestId(`coord-home.correct.${id}`);

describe("/admin/coord/home — the Correct? row over coord's wire body", () => {
  beforeEach(() => {
    httpFetch.mockReset();
    resetSupplements();
  });

  it("reads the block exactly as coord serializes it", async () => {
    await renderPage({
      state: "read",
      reason: null,
      inputs: {
        windows: {
          "28d": {
            window: {
              days: 28,
              from: "2026-11-29T14:39:00+00:00",
              to: "2026-12-27T14:39:00+00:00",
            },
            generated_at: "2026-12-27T14:39:00+00:00",
            population: 420,
            trust_calibration: {
              value: null,
              ci95_low: null,
              ci95_high: null,
              survived: 0,
              refuted: 0,
              n: 0,
              population: 420,
              method: "wilson+fpc",
              reason: "no verdicts in window",
              counts:
                "standing INDEPENDENT verdicts on RANDOM draws (selection sampled|surge): author-disjoint by lineage, or by time (verifier_postdates_land: a proven lane verifier coord first observed after every land the verdict judged); unverifiable excluded; requested/recheck verdicts are in non_random, outside the interval",
              non_random: { survived: 0, refuted: 0 },
            },
            independent_verification_coverage: {
              value: 0,
              verified_disjoint: 0,
              population: 420,
              reason: null,
            },
          },
          "84d": {
            window: {
              days: 84,
              from: "2026-10-04T14:39:00+00:00",
              to: "2026-12-27T14:39:00+00:00",
            },
            generated_at: "2026-12-27T14:39:00+00:00",
            population: 1264,
            trust_calibration: {
              value: 0.8272727272727273,
              ci95_low: 0.77729,
              ci95_high: 0.86795,
              survived: 182,
              refuted: 38,
              n: 220,
              population: 1264,
              method: "wilson+fpc",
              reason: null,
              counts:
                "standing INDEPENDENT verdicts on RANDOM draws (selection sampled|surge): author-disjoint by lineage, or by time (verifier_postdates_land: a proven lane verifier coord first observed after every land the verdict judged); unverifiable excluded; requested/recheck verdicts are in non_random, outside the interval",
              non_random: { survived: 4, refuted: 1 },
            },
            independent_verification_coverage: {
              value: 0.17958860759493672,
              verified_disjoint: 227,
              population: 1264,
              reason: null,
            },
          },
        },
        series_28d: [
          {
            week_start: "2026-12-20T14:39:00+00:00",
            week_end: "2026-12-27T14:39:00+00:00",
            throughput: 0,
            trust_calibration: {
              value: null,
              ci95_low: null,
              ci95_high: null,
              survived: 0,
              refuted: 0,
              n: 0,
              population: 0,
              method: "wilson+fpc",
              reason: "no verdicts in window",
            },
            independent_verification_coverage: {
              value: null,
              verified_disjoint: 0,
              population: 0,
              reason: "no shipped units in window",
            },
            n: 0,
            non_random: { survived: 0, refuted: 0 },
          },
        ],
        newest_verdict_at: "2026-12-26T09:00:00.123456+00:00",
      },
    });
    expect(row()).toHaveTextContent(
      "Not independently checked: 1037 of 1264 shipped in 84 days"
    );
    expect(line("84d")).toHaveTextContent(/182 of 220 held \(83%/);
    expect(line("did-not-hold")).toHaveTextContent(
      "Shipped in 84 days: 38 of 220 final verdicts did not hold; 1 requested or rechecked check did not hold"
    );
    // A verdict from yesterday, on work shipped before the 28-day window.
    expect(line("28d")).toHaveTextContent(
      /^Shipped in the last 28 days, checked so far: 0 of 420, /
    );
    expect(line("newest").querySelector("time")).toHaveAttribute(
      "datetime",
      "2026-12-26T09:00:00.123456+00:00"
    );
  });
});
