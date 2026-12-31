import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { summary, vendor } from "../../_lib/spend-fixtures";
import type { SpendSummary, SpendVendor } from "../../_lib/spend-api";
import { AlertsList } from "./AlertsAndRenewals";
import { SpendFigures } from "./SpendFigures";

/**
 * The ceiling meter reads what the ceiling is measured against, never calls
 * a known amount "not available" just because its share of the ceiling was
 * not reported, and never draws a meter over an unknown month to date.
 */

afterEach(cleanup);

function render1(v: SpendVendor) {
  render(
    <SpendFigures summary={summary({ vendors: [v], unattributed: null })} />
  );
  return document.querySelector(
    '[data-ui-bridge-id="overview.costs.meter.gh"]'
  ) as HTMLElement;
}

describe("the ceiling meter", () => {
  it("says a charge under a cent is one, against a zero ceiling", () => {
    const meter = render1(
      vendor({
        ceiling_micros: 0,
        ceiling_basis_micros: 4_283,
        ceiling_pct: 100,
      })
    );
    expect(meter.textContent).toContain(
      "GitHub: less than $0.01 counted against the $0 ceiling this month"
    );
    expect(meter.textContent).toContain("At or over the ceiling");
  });

  it("shows the ceiling basis against the ceiling", () => {
    const meter = render1(vendor({ ceiling_basis_micros: 900_000_000 }));
    expect(meter.textContent).toContain(
      "GitHub: $900 counted against the $750 ceiling this month"
    );
    expect(meter.querySelector('[role="meter"]')).not.toBeNull();
  });

  it("does not call a known amount 'not available' when the share is missing", () => {
    const meter = render1(
      vendor({ ceiling_pct: null, ceiling_basis_micros: null })
    );
    expect(meter.textContent).toContain("GitHub: $997.79 this month");
    expect(meter.textContent).not.toContain("Not available");
    expect(meter.querySelector('[role="meter"]')).toBeNull();
  });

  it("says not available, and draws no meter, when the month to date is unknown", () => {
    const meter = render1(
      vendor({
        ceiling_basis_micros: null,
        ceiling_pct: null,
        month_to_date_micros: null,
        status: "failed",
        status_reason: "the import failed",
      })
    );
    expect(meter.textContent).toContain("Not available");
    expect(meter.textContent).not.toContain("$0");
    expect(meter.querySelector('[role="meter"]')).toBeNull();
  });
});

describe("the figures", () => {
  it("hold only dt/dd inside each group", () => {
    render1(vendor({}));
    const groups = document.querySelectorAll("dl > div");
    expect(groups.length).toBe(4);
    for (const group of groups) {
      for (const child of group.children) {
        expect(["DT", "DD"]).toContain(child.tagName);
      }
    }
  });

  it("read 'Not available', never $0, when no owner knows the figure", () => {
    render(
      <SpendFigures
        summary={summary({
          vendors: [vendor({ yesterday_micros: null, status: "stale" })],
          unattributed: null,
        })}
      />
    );
    const value = document.querySelector(
      '[data-ui-bridge-id="overview.costs.spend.figure.yesterday.value"]'
    );
    expect(value?.textContent).toBe("Not available");
  });

  it("count the Costs-page money that names no vendor, and say when it is unknown", () => {
    render(
      <SpendFigures
        summary={summary({
          vendors: [vendor({})],
          unattributed: {
            status_reason: null,
            awaiting_amount_days: ["2026-10-02"],
            foreign_currency_days: [],
            month_to_date_micros: null,
            today_micros: 0,
            yesterday_micros: 0,
            last_month_micros: 0,
          },
        })}
      />
    );
    const mtd = document.querySelector(
      '[data-ui-bridge-id="overview.costs.spend.figure.mtd"]'
    ) as HTMLElement;
    expect(mtd.textContent).toContain(
      "at least $997.79 (Unattributed costs not available)"
    );
    expect(mtd.textContent).toContain(
      "Unattributed costs: a bill awaiting its amount on the Costs page"
    );
  });
});

describe("the alert list", () => {
  it("says a charge under a cent is one, against a zero limit", () => {
    const { container } = render(
      <AlertsList
        summary={summary({
          alerts: [
            {
              id: "a1",
              vendor_id: "gh",
              rule: "daily_abs",
              scope_key: "org",
              period_key: "2026-10-02",
              observed_micros: 4_283,
              threshold_micros: 0,
              fired_at: "2026-10-03T07:00:00Z",
              resolved_at: null,
              push_status: "accepted",
              coord_status: "sent",
            } as SpendSummary["alerts"][number],
          ],
        })}
      />
    );
    expect(container.textContent).toContain("less than $0.01 against $0");
  });

  it("does not show a stale alert's internal key", () => {
    const { container } = render(
      <AlertsList
        summary={summary({
          alerts: [
            {
              id: "a2",
              vendor_id: "gh",
              rule: "stale",
              scope_key: "org",
              period_key: "never/again:2026-10-03T08:00:00.123456+00:00",
              observed_micros: null,
              threshold_micros: null,
              fired_at: "2026-10-03T08:00:00Z",
              resolved_at: null,
              push_status: "accepted",
              coord_status: "sent",
            } as SpendSummary["alerts"][number],
          ],
        })}
      />
    );
    expect(container.textContent).not.toContain("never");
    expect(container.textContent).toContain("Fired ");
  });
});
