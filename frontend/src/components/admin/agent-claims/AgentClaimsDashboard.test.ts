import { describe, expect, it } from "vitest";
import {
  ANCHOR_READ_SPACING_MS,
  anchorGateUnknownReason,
  anchorPollMs,
  formatPredicate,
} from "./AgentClaimsDashboard";

describe("formatPredicate time_elapsed", () => {
  // Finding 150f64a6: this table falls back to the raw JSON, which for a
  // since_gate soak would put coord's parked `since` on screen.
  it("never shows the parked since of a since_gate soak", () => {
    const out = formatPredicate({
      kind: "time_elapsed",
      duration_secs: 3_600,
      since: "9999-12-31T23:59:59Z",
      since_gate: "0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9",
    });
    expect(out).toBe("time_elapsed: 1h after gate 0a1b2c3d clears");
  });

  it("leaves a gate with a real since on the raw JSON fallback", () => {
    const pred = {
      kind: "time_elapsed",
      duration_secs: 3_600,
      since: "2026-06-05T00:00:00Z",
    };
    expect(formatPredicate(pred)).toBe(JSON.stringify(pred));
  });
});

describe("anchorGateUnknownReason", () => {
  const env = (
    o: Partial<{
      shown: number;
      total: number | null;
      truncated: boolean | null;
    }>
  ) => ({
    state: "read" as const,
    envelope: { rows: [], shown: 0, total: null, truncated: null, ...o },
  });
  it("names pending, failed and an answer that does not say it is complete apart", () => {
    expect(anchorGateUnknownReason(undefined)).toMatch(/not been read/);
    expect(anchorGateUnknownReason({ state: "pending" })).toMatch(
      /not been read/
    );
    expect(anchorGateUnknownReason({ state: "failed" })).toMatch(/failed/);
    expect(anchorGateUnknownReason(env({ shown: 3 }))).toMatch(
      /did not say whether/
    );
  });
  it("is null when the cell shows a count", () => {
    expect(
      anchorGateUnknownReason(env({ shown: 2, truncated: false }))
    ).toBeNull();
    expect(anchorGateUnknownReason(env({ shown: 2, total: 9 }))).toBeNull();
  });
});

describe("anchorPollMs", () => {
  // Review A10: the per-anchor gate reads must not grow with the fleet. One
  // tab sends at most one read per second on average however many anchors.
  // Break: return a fixed 30 s.
  it("keeps 30 s for a few anchors and stretches with many", () => {
    expect(anchorPollMs(0)).toBe(30_000);
    expect(anchorPollMs(10)).toBe(30_000);
    expect(anchorPollMs(300)).toBe(300 * ANCHOR_READ_SPACING_MS);
    for (const n of [1, 30, 31, 300, 5_000])
      expect(n / (anchorPollMs(n) / 1000)).toBeLessThanOrEqual(1);
  });
});
