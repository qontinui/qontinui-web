/**
 * The Actions spend tile's derivation (plan
 * `2026-10-04-ci-dashboard-in-the-dev-ops-console` Phase 5b): the server's
 * figure over the server's ceiling, and UNKNOWN — never $0 — for anything the
 * collector could not establish.
 */

import { describe, expect, it } from "vitest";
import {
  summary,
  vendor,
  workspace,
} from "@/app/(app)/overview/_lib/spend-fixtures";
import type { SpendSummary } from "@/app/(app)/overview/_lib/spend-api";
import { deriveActionsBilling } from "./actionsBilling";

const ready = (s: SpendSummary) =>
  deriveActionsBilling({ state: "ready", summary: s });

const line = (over: Partial<SpendSummary["series"][number]> = {}) => ({
  key: "Actions Linux",
  vendor_id: "gh",
  net_micros: 0,
  gross_micros: 1_000_000,
  discount_micros: 1_000_000,
  source: "connector",
  ...over,
});

/** GitHub as `over` says, with one Actions line that comes to its basis. */
const github = (over: Parameters<typeof vendor>[0]) => {
  const gh = vendor(over);
  return summary({
    vendors: [gh, workspace],
    series: [line({ net_micros: gh.ceiling_basis_micros ?? 0 })],
  });
};

describe("deriveActionsBilling", () => {
  it("shows the Actions lines, not the vendor's whole month to date", () => {
    const m = ready(
      github({
        month_to_date_micros: 500_000_000,
        ceiling_basis_micros: 412_500_000,
        ceiling_pct: 55,
      })
    );
    expect(m).toMatchObject({
      amountMicros: 412_500_000,
      limitMicros: 750_000_000,
      currency: "USD",
      tone: "default",
      fetchedAt: "2026-10-03T06:10:00Z",
    });
    expect(m.title).toContain("Complete through 2026-10-02");
  });

  it("takes the ceiling from the rule, not a constant", () => {
    expect(ready(github({ ceiling_micros: 200_000_000 })).limitMicros).toBe(
      200_000_000
    );
  });

  it("is red at the ceiling and amber once a threshold alert fired this month", () => {
    const at = { ceiling_micros: 750_000_000, ceiling_pct: 100 };
    const full = ready(github({ ...at, ceiling_basis_micros: 750_000_000 }));
    expect(full.tone).toBe("attention");
    expect(full.title).toContain("At or over the ceiling");
    // 99.95% arrives rounded to 100: close to it, not at it.
    const close = ready(github({ ...at, ceiling_basis_micros: 749_630_000 }));
    expect(close.tone).toBe("warning");
    expect(close.title).not.toContain("At or over");
    const alert = {
      id: "a",
      rule: "mtd_threshold",
      scope_key: "",
      period_key: "2026-10",
      observed_micros: null,
      threshold_micros: null,
      fired_at: "2026-10-03T00:00:00Z",
      push_status: "pending",
      resolved_at: null,
      vendor_id: "gh",
      coord_status: "pending",
      detail: {},
    };
    const under = vendor({
      ceiling_basis_micros: 450_000_000,
      ceiling_micros: 750_000_000,
      ceiling_pct: 60,
    });
    const near = summary({
      vendors: [under],
      alerts: [alert],
      series: [line({ net_micros: 450_000_000 })],
    });
    expect(ready(near).tone).toBe("warning");
  });

  it("a zero is a zero only when GitHub reported an Actions line this month", () => {
    const zero = vendor({ ceiling_basis_micros: 0, ceiling_pct: 0 });
    const reported = ready(summary({ vendors: [zero], series: [line()] }));
    expect(reported).toMatchObject({ known: true, amountMicros: 0 });
    const keyed = summary({
      vendors: [zero],
      series: [line({ key: "actions_linux" })],
    });
    expect(ready(keyed)).toMatchObject({ known: true, amountMicros: 0 });
    for (const series of [
      [],
      [line({ key: "Packages storage" })],
      [line({ vendor_id: "other" })],
      [line({ source: "recurring" })],
    ]) {
      const m = ready(summary({ vendors: [zero], series }));
      expect(m).toMatchObject({
        amountMicros: null,
        limitMicros: 750_000_000,
      });
      expect(m.title).toContain("unknown, not zero");
    }
  });

  it.each([
    ["a stale import", { status: "stale" }],
    ["a failed import", { status: "failed" }],
    [
      "a null month to date",
      {
        month_to_date_micros: null,
        ceiling_basis_micros: null,
        ceiling_pct: null,
      },
    ],
  ])("%s is UNKNOWN beside the ceiling", (_name, over) => {
    expect(ready(github(over))).toMatchObject({
      amountMicros: null,
      limitMicros: 750_000_000,
      tone: "warning",
    });
  });

  it("under a zero ceiling, any Actions spend is over and none is not", () => {
    const zero = { ceiling_micros: 0, ceiling_product_filter: null };
    const spent = ready(
      github({ ...zero, ceiling_basis_micros: 4_283, ceiling_pct: 100 })
    );
    expect(spent).toMatchObject({
      known: true,
      amountMicros: 4_283,
      limitMicros: 0,
      tone: "attention",
    });
    const none = ready(
      github({ ...zero, ceiling_basis_micros: 0, ceiling_pct: 0 })
    );
    expect(none).toMatchObject({
      known: true,
      amountMicros: 0,
      limitMicros: 0,
      tone: "default",
    });
  });

  it.each([
    ["every product", null],
    ["an empty list", []],
    ["more than Actions", ["actions", "packages"]],
  ])("a ceiling over %s still shows the Actions share", (_name, filter) => {
    const gh = vendor({
      ceiling_micros: 0,
      ceiling_pct: 100,
      ceiling_basis_micros: 5_000_000,
      ceiling_product_filter: filter,
    });
    const m = ready(
      summary({
        vendors: [gh],
        series: [line(), line({ key: "Packages storage", net_micros: 5e6 })],
      })
    );
    // GitHub is over its ceiling, and not because of Actions.
    expect(m).toMatchObject({
      known: true,
      amountMicros: 0,
      limitMicros: 0,
      tone: "warning",
    });
    expect(m.title).toContain("also counts other GitHub products");
    expect(m.title).toContain("Actions alone is not");
  });

  it.each<[string, Parameters<typeof vendor>[0]]>([
    [
      "is not set",
      {
        ceiling_micros: null,
        ceiling_pct: null,
        ceiling_product_filter: null,
      },
    ],
    ["leaves Actions out", { ceiling_product_filter: ["packages"] }],
    [
      "is from a server that does not say what it counts",
      { ceiling_product_filter: undefined as unknown as null },
    ],
  ])("a ceiling that %s is not shown beside the spend", (_name, over) => {
    const m = ready(
      summary({ vendors: [vendor(over)], series: [line({ net_micros: 7e6 })] })
    );
    expect(m).toMatchObject({
      known: true,
      amountMicros: 7_000_000,
      limitMicros: null,
      tone: "default",
    });
    expect(m.title).toContain("No monthly ceiling is known to cover it");
  });

  it("an answer reaching into another month is UNKNOWN", () => {
    const m = ready(summary({ from: "2026-09-01" }));
    expect(m).toMatchObject({ known: false, amountMicros: null });
  });

  it("a month with an uncovered day says so, not that the import is ok", () => {
    const m = ready(github({ month_to_date_micros: null }));
    expect(m.title).toContain("do not cover every day");
  });

  it("Actions lines that do not come to an Actions-only ceiling's count are UNKNOWN", () => {
    const zero = vendor({ ceiling_basis_micros: 0, ceiling_pct: 0 });
    const m = ready(
      summary({
        vendors: [zero],
        series: [line(), line({ net_micros: 300_000_000 })],
      })
    );
    expect(m).toMatchObject({ known: false, amountMicros: null });
    expect(m.title).toContain("do not come to");
  });

  it("a charge a credit cancels is a known zero", () => {
    const zero = vendor({ ceiling_basis_micros: 0, ceiling_pct: 0 });
    const series = [
      line({ net_micros: 5_000_000 }),
      line({ key: "Actions Windows", net_micros: -5_000_000 }),
    ];
    expect(ready(summary({ vendors: [zero], series }))).toMatchObject({
      known: true,
      amountMicros: 0,
    });
  });

  it("several GitHub billing sources are UNKNOWN, not the first one", () => {
    const m = ready(
      summary({ vendors: [vendor(), vendor({ id: "gh2", name: "GitHub 2" })] })
    );
    expect(m).toMatchObject({ known: false, amountMicros: null });
    expect(m.title).toContain("several GitHub billing sources");
  });

  it("a charge awaiting its amount says so, not that a day is uncovered", () => {
    const m = ready(
      github({
        month_to_date_micros: null,
        awaiting_amount_days: ["2026-10-02"],
      })
    );
    expect(m.known).toBe(false);
    expect(m.title).toContain("awaiting its amount");
  });

  it("credits over usage are a known, negative amount", () => {
    expect(ready(github({ ceiling_basis_micros: -5_000_000 }))).toMatchObject({
      known: true,
      amountMicros: -5_000_000,
    });
  });

  it("no GitHub source, a failed read and no read yet are UNKNOWN", () => {
    expect(ready(summary({ vendors: [workspace] })).title).toContain(
      "no GitHub billing source"
    );
    expect(
      deriveActionsBilling({ state: "error", message: "403" })
    ).toMatchObject({ amountMicros: null, limitMicros: null, fetchedAt: null });
    expect(deriveActionsBilling({ state: "loading" })).toMatchObject({
      amountMicros: null,
      limitMicros: null,
      tone: "muted",
    });
  });
});
