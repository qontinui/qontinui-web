import { describe, expect, it } from "vitest";
import {
  UNATTRIBUTED_ID,
  breakdownRows,
  combineFigure,
  combinedText,
  dailyBars,
  daysBetween,
  meterTone,
  ownerKey,
  spendOwners,
  unavailableSentence,
  vendorOwner,
} from "./spend";
import type { SpendAlert, SpendSeriesRow, SpendVendor } from "./spend-api";
import { bucket, summary, vendor, workspace } from "./spend-fixtures";

/**
 * The page's two promises, as pure rules: an UNKNOWN figure is never added
 * as 0 (a total over it is a floor that names who is missing), and a day
 * whose amount is not known is a gap, not a $0 day.
 */

const owners = (...vs: SpendVendor[]) => vs.map(vendorOwner);

describe("the owners of money", () => {
  it("are the vendors, then the unattributed Costs-page bucket", () => {
    expect(spendOwners(summary()).map((o) => o.name)).toEqual([
      "GitHub",
      "Google Workspace",
      "Unattributed costs",
    ]);
  });

  it("leave the bucket out when the read carries none (filtered to a vendor)", () => {
    expect(
      spendOwners(summary({ unattributed: null })).map((o) => o.id)
    ).toEqual(["gh", "gw"]);
  });

  it("key a series row with no vendor to the bucket", () => {
    expect(ownerKey({ vendor_id: null })).toBe(UNATTRIBUTED_ID);
    expect(ownerKey({ vendor_id: "gh" })).toBe("gh");
  });
});

describe("a figure added across owners", () => {
  it("is a plain total when every owner reported", () => {
    const combined = combineFigure(
      spendOwners(summary()),
      "month_to_date_micros"
    );
    expect(combined.knownMicros).toBe(1_038_790_000);
    expect(combinedText(combined, "USD")).toEqual({
      text: "$1,038.79",
      partial: false,
    });
  });

  it("is a floor naming the provider that is not available — never a bare total", () => {
    const aws = vendor({
      id: "aws",
      name: "AWS",
      status: "failed",
      status_reason: "Cost Explorer refused the request",
      month_to_date_micros: null,
    });
    const combined = combineFigure(
      owners(vendor(), aws),
      "month_to_date_micros"
    );
    expect(combined.missing.map((v) => v.name)).toEqual(["AWS"]);
    expect(combinedText(combined, "USD")).toEqual({
      text: "at least $997.79 (AWS not available)",
      partial: true,
    });
  });

  it("never says $0 for a charge under a cent, whole or partial", () => {
    const gh = vendor({ id: "gh", month_to_date_micros: 4_283 });
    const aws = vendor({
      id: "aws",
      name: "AWS",
      status: "failed",
      month_to_date_micros: null,
    });
    const text = (vendors: SpendVendor[]) =>
      combinedText(
        combineFigure(
          spendOwners(summary({ vendors, unattributed: null })),
          "month_to_date_micros"
        ),
        "USD"
      ).text;
    expect(text([gh])).toBe("less than $0.01");
    expect(text([gh, aws])).toBe("more than $0 (AWS not available)");
  });

  it("is a floor when the bucket awaits a bill's amount", () => {
    const s = summary({
      vendors: [workspace],
      unattributed: bucket({
        month_to_date_micros: null,
        awaiting_amount_days: ["2026-10-02"],
      }),
    });
    const { text } = combinedText(
      combineFigure(spendOwners(s), "month_to_date_micros"),
      "USD"
    );
    expect(text).toBe("at least $36 (Unattributed costs not available)");
  });

  it("does not count an unknown figure as zero", () => {
    const unknown = vendor({ yesterday_micros: null, status: "stale" });
    const combined = combineFigure(owners(unknown), "yesterday_micros");
    expect(combined.knownMicros).toBeNull();
    expect(combinedText(combined, "USD").text).toBeNull();
  });

  it("keeps a real $0 as $0", () => {
    const play = vendor({ connector: null, status: "manual", today_micros: 0 });
    expect(
      combinedText(combineFigure(owners(play), "today_micros"), "USD")
    ).toEqual({ text: "$0", partial: false });
  });

  it("marks a stale provider's figure as possibly incomplete", () => {
    const stale = vendor({ status: "stale" });
    const { text } = combinedText(
      combineFigure(owners(stale, workspace), "month_to_date_micros"),
      "USD"
    );
    expect(text).toBe("at least $1,033.79 (GitHub may be incomplete)");
  });
});

describe("an unavailable provider says since when and why", () => {
  it("names the last complete day and the reason", () => {
    expect(
      unavailableSentence(
        vendorOwner(
          vendor({
            status: "stale",
            newest_complete_day: "2026-10-01",
            status_reason: "no day newer than Oct 1 has been imported",
          })
        )
      )
    ).toBe(
      "Not available since 1 Oct 2026 — no day newer than Oct 1 has been imported"
    );
  });

  it("has no date for a provider never fetched", () => {
    expect(
      unavailableSentence(
        vendorOwner(
          vendor({
            status: "never",
            newest_complete_day: null,
            last_ok_at: null,
            status_reason: null,
          })
        )
      )
    ).toBe("Not available — nothing has been fetched from this provider yet");
  });
});

function row(over: Partial<SpendSeriesRow>): SpendSeriesRow {
  return {
    key: "2026-10-01",
    vendor_id: "gh",
    net_micros: 0,
    gross_micros: null,
    discount_micros: null,
    source: "connector",
    ...over,
  };
}

describe("the daily bars", () => {
  const series = [
    row({ key: "2026-10-01", net_micros: 389_220_000 }),
    row({ key: "2026-10-03", net_micros: 0 }),
    row({
      key: "2026-10-03",
      vendor_id: "gw",
      net_micros: 1_200_000,
      source: "recurring",
    }),
  ];
  const bars = dailyBars(
    series,
    owners(vendor(), workspace),
    "2026-10-01",
    "2026-10-03"
  );

  it("has one entry per day in the window", () => {
    expect(bars.map((b) => b.day)).toEqual([
      "2026-10-01",
      "2026-10-02",
      "2026-10-03",
    ]);
  });

  it("leaves a day nobody reported as a gap, not zeros", () => {
    expect(bars[1]!.hasData).toBe(false);
    expect(bars[1]!.values).toEqual({ gh: null, gw: null });
    expect(bars[1]!.gaps).toEqual({ gh: "no_data", gw: "no_data" });
  });

  it("leaves an owner that did not report a day as null beside one that did", () => {
    expect(bars[0]!.values).toEqual({ gh: 389.22, gw: null });
  });

  it("keeps a reported zero as zero", () => {
    expect(bars[2]!.values).toEqual({ gh: 0, gw: 1.2 });
  });

  it("puts Costs-page money that names no vendor under the bucket", () => {
    const s = summary({
      series: [
        row({ vendor_id: null, net_micros: 5_000_000, source: "manual" }),
      ],
    });
    const b = dailyBars(s.series, spendOwners(s), "2026-10-01", "2026-10-01");
    expect(b[0]!.values[UNATTRIBUTED_ID]).toBe(5);
  });

  it("refuses a reversed window rather than inventing days", () => {
    expect(daysBetween("2026-10-03", "2026-10-01")).toEqual([]);
  });
});

describe("a connector's covered days", () => {
  const covered = vendor({
    oldest_covered_day: "2026-10-02",
    newest_complete_day: "2026-10-03",
    uncovered_days: [],
  });

  it("reads a covered day with no line as a reported $0", () => {
    const bars = dailyBars([], owners(covered), "2026-10-01", "2026-10-04");
    expect(bars.map((b) => b.values.gh)).toEqual([null, 0, 0, null]);
    expect(bars.map((b) => b.hasData)).toEqual([false, true, true, false]);
  });

  it("assumes nothing when the server does not say what it covers", () => {
    const unknownCoverage = vendor({ newest_complete_day: "2026-10-03" });
    const bars = dailyBars(
      [],
      owners(unknownCoverage),
      "2026-10-02",
      "2026-10-03"
    );
    expect(bars.map((b) => b.values.gh)).toEqual([null, null]);
  });

  it("keeps a hole in the covered span as a gap", () => {
    const holed = vendor({
      oldest_covered_day: "2026-10-01",
      newest_complete_day: "2026-10-03",
      uncovered_days: ["2026-10-02"],
    });
    const bars = dailyBars([], owners(holed), "2026-10-01", "2026-10-03");
    expect(bars.map((b) => b.values.gh)).toEqual([0, null, 0]);
  });

  it("never fills a vendor with no connector", () => {
    const manual = vendor({
      connector: null,
      status: "manual",
      oldest_covered_day: "2026-10-01",
      newest_complete_day: "2026-10-03",
      uncovered_days: [],
    });
    const bars = dailyBars([], owners(manual), "2026-10-01", "2026-10-02");
    expect(bars.map((b) => b.values.gh)).toEqual([null, null]);
  });

  it("never reads a covered day awaiting a bill's amount as $0 — nor its rows as the total", () => {
    const awaiting = vendor({
      oldest_covered_day: "2026-10-01",
      newest_complete_day: "2026-10-03",
      uncovered_days: [],
      awaiting_amount_days: ["2026-10-02", "2026-10-03"],
    });
    const bars = dailyBars(
      [row({ key: "2026-10-03", net_micros: 7_000_000 })],
      owners(awaiting),
      "2026-10-01",
      "2026-10-03"
    );
    expect(bars.map((b) => b.values.gh)).toEqual([0, null, null]);
    expect(bars[1]!.gaps.gh).toBe("awaiting_amount");
    expect(bars[2]!.gaps.gh).toBe("awaiting_amount");
  });

  it("never reads a covered day holding money in another currency as $0", () => {
    const foreign = vendor({
      oldest_covered_day: "2026-10-01",
      newest_complete_day: "2026-10-03",
      uncovered_days: [],
      foreign_currency_days: ["2026-10-02"],
    });
    const bars = dailyBars([], owners(foreign), "2026-10-01", "2026-10-03");
    expect(bars.map((b) => b.values.gh)).toEqual([0, null, 0]);
    expect(bars[1]!.gaps.gh).toBe("other_currency");
  });
});

describe("the breakdown rows", () => {
  it("keeps gross and discount unreported rather than zero, and sorts by net", () => {
    const rows = breakdownRows([
      row({
        key: "qontinui-web",
        net_micros: 10_000_000,
        gross_micros: 12_000_000,
        discount_micros: 2_000_000,
      }),
      row({
        key: "Workspace",
        vendor_id: "gw",
        net_micros: 36_000_000,
        source: "recurring",
      }),
    ]);
    expect(rows.map((r) => r.key)).toEqual(["Workspace", "qontinui-web"]);
    expect(rows[0]).toMatchObject({
      gross: null,
      discount: null,
      net: 36_000_000,
    });
    expect(rows[1]).toMatchObject({ gross: 12_000_000, discount: 2_000_000 });
  });

  it("makes a gross unknown when any line under it did not report one", () => {
    const rows = breakdownRows([
      row({ key: "a", net_micros: 1, gross_micros: 5, discount_micros: 0 }),
      row({ key: "a", net_micros: 2, source: "manual" }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ net: 3, gross: null, discount: null });
    expect(rows[0]!.sources).toEqual(["connector", "manual"]);
  });
});

describe("the month-to-date meter", () => {
  const alert: SpendAlert = {
    id: "a1",
    rule: "mtd_threshold",
    scope_key: "org",
    period_key: "2026-10",
    observed_micros: 400_000_000,
    threshold_micros: 375_000_000,
    fired_at: "2026-10-02T06:00:00Z",
    push_status: "delivered",
    resolved_at: null,
    vendor_id: "gh",
    coord_status: "pending",
    detail: {},
  };

  it("is over at or past the ceiling", () => {
    expect(meterTone(vendor(), [], "2026-10")).toBe("over");
  });

  it("turns warning once a threshold alert fired this month", () => {
    const under = vendor({ ceiling_pct: 53 });
    expect(meterTone(under, [], "2026-10")).toBe("normal");
    expect(meterTone(under, [alert], "2026-10")).toBe("warning");
    expect(meterTone(under, [alert], "2026-11")).toBe("normal");
  });
});

describe("a connector day its imports do not cover", () => {
  it("shows its rows only as a floor, never as the day's total", () => {
    const gh = vendor({
      oldest_covered_day: "2026-10-01",
      newest_complete_day: "2026-10-02",
      uncovered_days: ["2026-10-02"],
    });
    const bars = dailyBars(
      [
        row({ key: "2026-10-02", net_micros: 5_000_000, source: "manual" }),
        row({ key: "2026-10-03", net_micros: 2_000_000 }),
      ],
      owners(gh),
      "2026-10-01",
      "2026-10-03"
    );
    expect(bars.map((b) => b.values.gh)).toEqual([0, 5, 2]);
    expect(bars[0]!.gaps.gh).toBeUndefined();
    expect(bars[1]!.gaps.gh).toBe("not_complete");
    expect(bars[2]!.gaps.gh).toBe("not_complete");
  });

  it("leaves a manual vendor's rows as its day's amount", () => {
    const bars = dailyBars(
      [row({ vendor_id: "gw", net_micros: 1_200_000, source: "recurring" })],
      owners(workspace),
      "2026-10-01",
      "2026-10-01"
    );
    expect(bars[0]!.values.gw).toBe(1.2);
    expect(bars[0]!.gaps.gw).toBeUndefined();
  });
});
