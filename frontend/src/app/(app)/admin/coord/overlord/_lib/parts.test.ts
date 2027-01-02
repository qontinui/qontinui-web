import { describe, expect, it } from "vitest";
import type { ActivityPart } from "@/lib/api/operations/overlordActivity";
import { NOW, minutesAgo } from "../__fixtures__/activity";
import { lastRunWords } from "./parts";

const run = (over: Partial<ActivityPart>) =>
  lastRunWords(
    { part: "daily_check", last_at: minutesAgo(20), state: "fine", ...over },
    168,
    NOW
  );

describe("lastRunWords", () => {
  it("says when a part last ran, and whether that is late", () => {
    expect(run({})).toBe("Last run 20 minutes ago.");
    expect(run({ last_at: minutesAgo(3 * 24 * 60), state: "late" })).toBe(
      "Last run 3 days ago: it is late."
    );
  });

  it("tells no run from a record that could not be read", () => {
    expect(run({ part: "follow_ups", last_at: null, state: "none" })).toBe(
      "No run in the last 7 days."
    );
    expect(run({ last_at: null, state: "unknown" })).toBe(
      "Last run: not known."
    );
    expect(run({ state: "unknown" })).toBe("Last run: not known.");
  });

  it("says that a part is late also when no run is known", () => {
    expect(run({ part: "closed_sessions", last_at: null, state: "late" })).toBe(
      "No run in the last 7 days: it is late."
    );
    expect(run({ last_at: null, state: "late" })).toBe(
      "It has not run yet: it is late."
    );
  });
});
