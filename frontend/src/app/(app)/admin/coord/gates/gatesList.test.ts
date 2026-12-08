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
  filtersForView,
  hasPagingKeys,
  isCursorMalformed,
  isIdShaped,
  linkedNeedsReread,
  mergeQuietLinked,
  overlayConfirmed,
  parseTimestamp,
  qApplied,
  readAt,
  readLinked,
  sortsStrictlyAfter,
  unappliedFilters,
  walkStaleness,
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
        cursor_applied: false,
      }).kind
    ).toBe("not-found");
  });

  it("a failed count (matching_total null) does not turn 'not found' into UNKNOWN", () => {
    // Break: require a numeric matching_total for the paging keys.
    expect(
      readLinked(id, {
        ...base,
        filters_applied: echoed,
        available: true,
        matching_total: null,
        cursor_applied: false,
      }).kind
    ).toBe("not-found");
  });

  it("the coord-down envelope is a timeout only when it says 504", () => {
    // Break: read every coord-down envelope as coord-unavailable (the backend
    // turns a coord timeout into that envelope, never a thrown 504).
    const down = { ...base, coord_error: "coord timed out" };
    expect(readLinked(id, { ...down, coord_error_status: 504 }).kind).toBe(
      "timeout"
    );
    expect(readLinked(id, { ...down, coord_error_status: 502 }).kind).toBe(
      "coord-unavailable"
    );
    // An older backend says no status: UNKNOWN which, so not a timeout.
    expect(readLinked(id, down).kind).toBe("coord-unavailable");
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

describe("hasPagingKeys", () => {
  const base = {
    generated_at: "2026-12-07T12:00:00Z",
    gates: [],
    counts: {},
    rollouts: {},
  } as unknown as DevOverview;
  const fa = { verdict: "open" } as DevOverview["filters_applied"];

  it("is decided by the echoes coord writes together, not by matching_total", () => {
    expect(hasPagingKeys(base)).toBe(false);
    expect(hasPagingKeys({ ...base, filters_applied: fa })).toBe(false);
    expect(
      hasPagingKeys({
        ...base,
        filters_applied: fa,
        cursor_applied: false,
        matching_total: null,
      })
    ).toBe(true);
  });
});

describe("overlayConfirmed (a row confirmed after an action)", () => {
  const g = (verdict: string) =>
    ({
      gate_id: "g1",
      verdict,
      created_at: "x",
      age_secs: 1,
    }) as unknown as GateOverviewRow;
  const confirmed = new Map([
    ["g1", { row: g("cleared"), at: "2026-12-07T12:00:10.000001Z" }],
  ]);

  it("keeps the confirmed row over an answer read before it", () => {
    const r = overlayConfirmed([g("open")], "2026-12-07T12:00:10Z", confirmed);
    expect(r.rows[0]?.verdict).toBe("cleared");
    expect(r.expired).toEqual([]);
  });

  it("lets an answer read at or after it take over, without ending the overlay", () => {
    // One caught-up answer (a by-id re-read) says nothing about another read
    // path, which may still be served a cached pre-action page.
    const r = overlayConfirmed(
      [g("failed")],
      "2026-12-07T12:00:10.000001Z",
      confirmed
    );
    expect(r.rows[0]?.verdict).toBe("failed");
    expect(r.expired).toEqual([]);
    expect(
      overlayConfirmed([g("open")], "2026-12-07T12:00:09Z", confirmed).rows[0]
        ?.verdict
    ).toBe("cleared");
  });

  it("forgets a confirmation only once no backend cache can hold the old row", () => {
    // 600 s last-known-good ceiling + 60 s margin.
    expect(
      overlayConfirmed([], "2026-12-07T12:11:10Z", confirmed).expired
    ).toEqual([]);
    expect(
      overlayConfirmed([], "2026-12-07T12:11:12Z", confirmed).expired
    ).toEqual(["g1"]);
    expect(overlayConfirmed([], null, confirmed).expired).toEqual([]);
  });

  it("treats an answer with no readable time as older", () => {
    expect(
      overlayConfirmed([g("open")], null, confirmed).rows[0]?.verdict
    ).toBe("cleared");
  });

  it("dates a reconnecting copy by the data it kept, not the poll", () => {
    const o = {
      generated_at: "2026-12-07T12:05:00Z",
      coord_reconnecting: true,
      last_good_generated_at: "2026-12-07T12:00:00Z",
    } as unknown as DevOverview;
    expect(readAt(o)).toBe("2026-12-07T12:00:00Z");
  });
});

describe("mergeQuietLinked (the poll's re-read of a Linked gate)", () => {
  const found = { kind: "found" as const, rows: [], stale: false };
  it("keeps a shown gate, stale, when the re-read confirms nothing", () => {
    for (const next of [
      { kind: "timeout" as const },
      { kind: "failed" as const },
      { kind: "coord-unavailable" as const },
      { kind: "unsupported" as const },
    ])
      expect(mergeQuietLinked(found, next)).toEqual({ ...found, stale: true });
  });
  it("takes any answer that says something", () => {
    expect(mergeQuietLinked(found, { kind: "not-found" })).toEqual({
      kind: "not-found",
    });
    expect(mergeQuietLinked(null, { kind: "failed" })).toEqual({
      kind: "failed",
    });
  });
});

describe("filtersForView: the chip views search their loaded set", () => {
  const opts = {
    verdict: "open" as const,
    q: "gates page",
    includeArchived: false,
    wouldReap: false,
  };
  it("sends q in the All view only", () => {
    expect(filtersForView("all", opts).q).toBe("gates page");
    expect(filtersForView("needs-operator", opts).q).toBeUndefined();
    expect(filtersForView("muted-approvals", opts).q).toBeUndefined();
  });
  it("cuts q to the backend's 200-character bound", () => {
    const q = filtersForView("all", { ...opts, q: `  ${"x".repeat(250)} ` }).q;
    expect(q).toBe("x".repeat(200));
  });
  it("keeps the chip views coord's needs_me set: no Archived, no Would-reap", () => {
    const toggles = { ...opts, includeArchived: true, wouldReap: true };
    expect(filtersForView("needs-operator", toggles)).toEqual({
      verdict: "open",
      audience: "operator",
      predicateKind: "operator_approval",
      muted: false,
    });
    expect(filtersForView("muted-approvals", toggles)).toEqual({
      verdict: "open",
      audience: "operator",
      predicateKind: "operator_approval",
      muted: true,
    });
    expect(filtersForView("all", toggles)).toMatchObject({
      includeArchived: true,
      wouldReap: true,
    });
  });
});

describe("isCursorMalformed", () => {
  it("reads the status from httpClient's `failed: <status>`, not from the URL", () => {
    // Break: match a bare 400 anywhere in the message.
    expect(
      isCursorMalformed(
        new Error(
          'GET /api/v1/admin-dev/overview?cursor=cursor_malformed&limit=400 failed: 502 - {"detail":"bad gateway"}'
        )
      )
    ).toBe(false);
    expect(
      isCursorMalformed(
        new Error(
          'GET /api/v1/admin-dev/overview failed: 400 - {"detail":"{\\"error\\":\\"cursor_malformed\\"}"}'
        )
      )
    ).toBe(true);
  });
});

describe("isIdShaped: coord's gate-id grammar", () => {
  it("takes 8 to 32 hex digits, hyphens dropped, and nothing longer", () => {
    // Break: drop the 32-digit ceiling (coord refuses 33 to 36 hex digits as
    // gate_id_malformed, so the page would read and re-read a value it cannot
    // find).
    const full = "14b35d13-0000-4000-8000-000000000000";
    expect(isIdShaped(full)).toBe(true);
    expect(isIdShaped(full.replace(/-/g, ""))).toBe(true);
    expect(isIdShaped("14b35d13")).toBe(true);
    expect(isIdShaped(" 14b35d13 ")).toBe(true);
    expect(isIdShaped("14b35d1")).toBe(false);
    expect(isIdShaped("1".repeat(33))).toBe(false);
    expect(isIdShaped("1".repeat(36))).toBe(false);
  });
});

describe("qApplied: whether coord confirmed the search", () => {
  const withEcho = (fa: unknown) =>
    ({ gates: [], filters_applied: fa }) as unknown as DevOverview;
  it("is true with no search, and only for an exact echo of one", () => {
    // Break: read the echo loosely (any echo, or a missing echo, as applied).
    expect(qApplied({}, withEcho(undefined))).toBe(true);
    expect(qApplied({ q: "phase 2" }, withEcho({ q: "phase 2" }))).toBe(true);
    expect(qApplied({ q: "phase 2" }, withEcho({ q: "phase" }))).toBe(false);
    expect(qApplied({ q: "phase 2" }, withEcho({}))).toBe(false);
    expect(qApplied({ q: "phase 2" }, withEcho(undefined))).toBe(false);
    expect(qApplied({ q: "phase 2" }, withEcho(null))).toBe(false);
  });
  it("is the rule unappliedFilters names q= by", () => {
    expect(unappliedFilters({ q: "x" }, withEcho({}))).toEqual(["q=x"]);
    expect(unappliedFilters({ q: "x" }, withEcho({ q: "x" }))).toEqual([]);
  });
});

describe("walkStaleness", () => {
  const fresh = { generated_at: "2026-12-07T10:00:00Z" };
  const kept = (at: string) => ({
    generated_at: "2026-12-07T10:30:00Z",
    coord_reconnecting: true,
    last_good_generated_at: at,
  });
  it("is empty when no page was kept", () => {
    expect(walkStaleness(fresh, fresh)).toEqual({});
  });
  it("stamps the oldest kept read by time, not text order", () => {
    // Break: compare as text ("." sorts before "Z", so 10:00:05.5Z would
    // read as older than 10:00:05Z).
    expect(
      walkStaleness(
        kept("2026-12-07T10:00:05.5Z"),
        kept("2026-12-07T10:00:05Z")
      ).last_good_generated_at
    ).toBe("2026-12-07T10:00:05Z");
    expect(
      walkStaleness(
        kept("2026-12-07T10:00:05Z"),
        kept("2026-12-07T10:00:05.5Z")
      ).last_good_generated_at
    ).toBe("2026-12-07T10:00:05Z");
  });
  it("makes the walk's age unknown when a kept stamp does not parse", () => {
    // Break: date the walk by the readable stamps alone, so a kept page of
    // unknown (maybe older) age reads as the younger page's age (review 24
    // A2), or let the unparseable stamp through.
    expect(
      walkStaleness(kept("not a time"), kept("2026-12-07T10:00:05Z"))
    ).toStrictEqual({
      coord_reconnecting: true,
      last_good_generated_at: undefined,
    });
    // The unknown carries through: a merged envelope of unknown age, then a
    // kept page with a readable stamp.
    expect(
      walkStaleness(
        { coord_reconnecting: true, generated_at: "2026-12-07T10:30:00Z" },
        kept("2026-12-07T10:00:05Z")
      ).last_good_generated_at
    ).toBeUndefined();
    expect(walkStaleness(kept("not a time"), fresh)).toStrictEqual({
      coord_reconnecting: true,
      last_good_generated_at: undefined,
    });
  });
  it("never dates a kept walk by a page's generated_at", () => {
    // Break: fall back to `generated_at` when a kept stamp is absent, so a
    // walk's merged envelope (the newest page's read) dates a three-page walk
    // as fresh (review 23 A1).
    const merged = {
      generated_at: "2026-12-07T10:30:00Z",
      coord_reconnecting: true,
      last_good_generated_at: undefined,
    };
    expect(walkStaleness(merged, fresh)).toStrictEqual({
      coord_reconnecting: true,
      last_good_generated_at: undefined,
    });
  });
  it("clears a page's own stamp when no stamp parses", () => {
    // Break: leave the stamp out of the no-stamp answer, so spreading it over
    // a page keeps that page's unparseable stamp (review 22 A1).
    const page = kept("not a time");
    expect({ ...page, ...walkStaleness(page, fresh) }).toMatchObject({
      coord_reconnecting: true,
    });
    expect(
      { ...page, ...walkStaleness(page, fresh) }.last_good_generated_at
    ).toBeUndefined();
  });
});
