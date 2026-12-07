/**
 * Unit rules of `gatesList.ts` that the page-level tests cannot reach
 * precisely: coord's microsecond ordering, the by-id "not found" claim, and
 * which Linked readings the poll re-reads.
 */

import { describe, expect, it } from "vitest";
import type {
  DevOverview,
  GateOverviewRow,
} from "@/services/admin-dev-service";
import {
  linkedNeedsReread,
  parseTimestamp,
  readLinked,
  sortsStrictlyAfter,
} from "./gatesList";

const row = (gate_id: string, created_at: string, age_secs = 60) =>
  ({ gate_id, created_at, age_secs }) as GateOverviewRow;

describe("sortsStrictlyAfter (coord's (created_at, gate_id) DESC order)", () => {
  it("orders two gates inside one millisecond by their microseconds, not their ids", () => {
    // Break: compare Date.parse milliseconds (equal here), then gate_id.
    const last = row(
      "00000001-0000-4000-8000-000000000000",
      "2026-12-07T12:00:00.123457Z"
    );
    // Older by one microsecond, with a LARGER id: coord puts it after `last`.
    const next = row(
      "ffffffff-0000-4000-8000-000000000000",
      "2026-12-07T12:00:00.123456Z"
    );
    expect(sortsStrictlyAfter(last, next)).toBe(true);
    expect(sortsStrictlyAfter(next, last)).toBe(false);
  });

  it("reads a short fraction as its exact value and ties on gate_id", () => {
    // chrono writes 0, 3, 6 or 9 digits: ".5" is 500 ms.
    expect(parseTimestamp("2026-12-07T12:00:00.5Z")).toEqual(
      parseTimestamp("2026-12-07T12:00:00.500000Z")
    );
    expect(parseTimestamp("2026-12-07T12:00:00+0000")).toEqual(
      parseTimestamp("2026-12-07T12:00:00Z")
    );
    const t = "2026-12-07T12:00:00.123456Z";
    expect(
      sortsStrictlyAfter(
        row("bbbbbbbb-0000-4000-8000-000000000000", t),
        row("aaaaaaaa-0000-4000-8000-000000000000", t)
      )
    ).toBe(true);
    const same = row("aaaaaaaa-0000-4000-8000-000000000000", t);
    expect(sortsStrictlyAfter(same, same)).toBe(false);
  });

  it("falls back to the row age when a timestamp does not parse", () => {
    expect(sortsStrictlyAfter(row("b", "nope", 10), row("a", "nope", 20))).toBe(
      true
    );
    expect(parseTimestamp("nope")).toBeNull();
  });
});

describe("readLinked: 'not found' is a claim", () => {
  const id = "14b35d13-6764-46f4-98be-fbd1cf6108cb";
  const echoed = {
    verdict: null,
    audience: null,
    predicate_kind: null,
    muted: null,
    q: null,
    gate_id: id,
    archived_excluded: false,
    would_reap: false,
  };
  const base = {
    generated_at: "2026-12-07T12:00:00Z",
    gates: [],
    counts: {},
    rollouts: {},
  } as unknown as DevOverview;

  it("an echo with no `available` and no paging keys is UNKNOWN, not 'not found'", () => {
    // Break: answer not-found whenever `available` is not false.
    expect(readLinked(id, { ...base, filters_applied: echoed }).kind).toBe(
      "unsupported"
    );
    expect(
      readLinked(id, { ...base, filters_applied: echoed, available: true }).kind
    ).toBe("unsupported");
  });

  it("paging keys, the echo and available === true make it 'not found'", () => {
    expect(
      readLinked(id, {
        ...base,
        filters_applied: echoed,
        available: true,
        matching_total: 0,
      }).kind
    ).toBe("not-found");
  });
});

describe("linkedNeedsReread", () => {
  it("re-reads only readings the last read could not confirm", () => {
    expect(linkedNeedsReread(null)).toBe(false);
    expect(linkedNeedsReread({ kind: "found", rows: [], stale: true })).toBe(
      true
    );
    expect(linkedNeedsReread({ kind: "found", rows: [], stale: false })).toBe(
      false
    );
    expect(linkedNeedsReread({ kind: "coord-unavailable" })).toBe(true);
    expect(linkedNeedsReread({ kind: "timeout" })).toBe(true);
    expect(linkedNeedsReread({ kind: "failed" })).toBe(true);
    expect(linkedNeedsReread({ kind: "not-found" })).toBe(false);
    expect(linkedNeedsReread({ kind: "loading" })).toBe(false);
  });
});
