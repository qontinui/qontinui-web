/** What the strip says of each reading, and the facts a row is built from. */

import { describe, expect, it } from "vitest";
import {
  byTimeInFix,
  daysInState,
  deriveFollowupHealth,
  formatAnchor,
  groupByOrigin,
  isStuck,
  parseSize,
  parseView,
  type FollowupOverview,
  type OpenFollowup,
  type OpenFollowupResponse,
} from "./followupStatus";

const NOW = new Date("2027-01-02T00:00:00Z");
const daysAgo = (n: number) =>
  new Date(NOW.getTime() - n * 86_400_000).toISOString();

const row = (over: Partial<OpenFollowup> = {}): OpenFollowup => ({
  edge_id: "e1",
  from_id: "a1",
  from_kind: "plan",
  from_slug: "2026-09-20-a-plan",
  from_title: "A plan",
  note: "a finding",
  created_at: daysAgo(40),
  age_days: 40,
  state: "open",
  ...over,
});
const fixing = (days: number | null, id = `f${days}`) =>
  row({
    edge_id: id,
    state: "fixing",
    resolved_at: days === null ? null : daysAgo(days),
  });
const page = (
  items: OpenFollowup[],
  total: number | null = items.length,
  ordering: string | undefined = "oldest_first"
): OpenFollowupResponse => ({ items, total, ordering });

const health = (
  over: Partial<FollowupOverview>,
  read: { loaded?: boolean; failed?: boolean } = {}
) =>
  deriveFollowupHealth(
    { open: page([]), fixing: page([]), resolved: page([]), ...over },
    { loaded: true, failed: false, now: NOW, ...read }
  );

describe("deriveFollowupHealth", () => {
  it("says how many wait, how long the oldest has, and how many are being fixed", () => {
    const h = health({
      open: page([row({ age_days: 12 })], 2030),
      fixing: page([fixing(1)]),
    });
    expect(h.headline).toBe("2,030 follow-ups nobody has picked up");
    expect(h.detail).toBe(
      "The oldest has waited 12 days. 1 being fixed. No schedule picks them up; a session that changes the same file may fix a small one."
    );
    // Deferred work that moves is information, not "all is well".
    expect(h.level).toBe("neutral");
  });

  it("is amber, never red, when the oldest has waited over a month", () => {
    expect(health({ open: page([row({ age_days: 133 })], 2030) }).level).toBe(
      "amber"
    );
  });

  it("counts the fixes that are not landing, and turns amber for them", () => {
    const h = health({ fixing: page([fixing(55), fixing(8), fixing(2)]) });
    expect(h.level).toBe("amber");
    expect(h.detail).toContain("3 being fixed, 2 of them for over a week.");
  });

  it("calls that count a minimum when not every fix was read", () => {
    expect(health({ fixing: page([fixing(55)], 140) }).detail).toContain(
      "140 being fixed, at least 1 of them"
    );
  });

  it("does not take the first row for the oldest under another order", () => {
    const h = health({
      open: page([row({ age_days: 133 })], 9, "newest_first"),
    });
    expect(h.detail).not.toContain("oldest");
  });

  it("is green only when nothing waits too long and all of it was read", () => {
    expect(health({}).level).toBe("green");
    expect(health({}).headline).toBe("No follow-up is waiting to be picked up");
  });

  it("never turns a count that was not read into a number", () => {
    const unread = health({ open: null, fixing: null }, { failed: true });
    expect(unread.headline).toBe(
      "How many follow-ups are waiting could not be read"
    );
    expect(unread.detail).toBe("How many are being fixed is unknown.");
    expect(unread.level).toBe("amber");
    // A page of rows with no total is not a total either.
    expect(health({ open: page([row()], null) }).level).toBe("amber");
  });

  it("keeps the last good counts after a failed refresh, and says so", () => {
    const h = health({ open: page([row()], 9) }, { failed: true });
    expect(h.headline).toContain("9 follow-ups");
    expect(h.detail).toContain("The last refresh failed");
    expect(h.level).toBe("amber");
  });

  it("claims nothing before the first read", () => {
    expect(health({}, { loaded: false }).headline).toBe(
      "Reading the follow-ups…"
    );
  });
});

describe("groupByOrigin", () => {
  it("puts what one plan left together, where its first one stood", () => {
    const groups = groupByOrigin([
      row({ edge_id: "1", from_id: "a" }),
      row({ edge_id: "2", from_id: "b" }),
      row({ edge_id: "3", from_id: "a" }),
    ]);
    expect(groups.map((g) => g.items.map((f) => f.edge_id))).toEqual([
      ["1", "3"],
      ["2"],
    ]);
  });

  it("moves no row when the order matters, and joins neighbours only", () => {
    const groups = groupByOrigin(
      ["a", "a", "b", "a"].map((from_id, i) =>
        row({ edge_id: String(i), from_id })
      ),
      true
    );
    expect(groups.map((g) => g.items.map((f) => f.edge_id))).toEqual([
      ["0", "1"],
      ["2"],
      ["3"],
    ]);
  });
});

describe("a fix in a pull request", () => {
  it("is stuck after a week; an unknown time is not stuck", () => {
    expect(isStuck(fixing(7), NOW)).toBe(true);
    expect(isStuck(fixing(6), NOW)).toBe(false);
    expect(isStuck(fixing(null), NOW)).toBe(false);
    expect(isStuck(row({ resolved_at: daysAgo(90) }), NOW)).toBe(false);
  });

  it("sorts longest first, an unknown time last", () => {
    const sorted = [fixing(null), fixing(2), fixing(55)].sort(byTimeInFix);
    expect(sorted.map((f) => f.edge_id)).toEqual(["f55", "f2", "fnull"]);
  });

  it("reads the time from resolved_at, and is unknown without it", () => {
    expect(daysInState(fixing(3), NOW)).toBe(3);
    expect(daysInState(fixing(null), NOW)).toBeNull();
    expect(daysInState(row({ resolved_at: "not a date" }), NOW)).toBeNull();
  });
});

describe("formatAnchor", () => {
  it("is repo:path, with its line or line range", () => {
    const at = { repo: "acme/widgets", path: "a.py" };
    expect(formatAnchor(at)).toBe("acme/widgets:a.py");
    expect(formatAnchor({ ...at, line_start: 17 })).toBe(
      "acme/widgets:a.py:17"
    );
    expect(formatAnchor({ ...at, line_start: 17, line_end: 20 })).toBe(
      "acme/widgets:a.py:17-20"
    );
  });
});

describe("the address", () => {
  it("falls back to what is waiting, at any size, for a value it does not know", () => {
    expect(parseView("fixing")).toBe("fixing");
    expect(parseView("nonsense")).toBe("open");
    expect(parseView(null)).toBe("open");
    expect(parseSize("plan_sized")).toBe("plan_sized");
    expect(parseSize("huge")).toBeNull();
  });
});
