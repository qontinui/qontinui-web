import { describe, expect, it } from "vitest";
import { session } from "../__tests__/leftOpen";
import type { LeftOpenSession } from "../_lib/leftOpenRead";
import { attemptFor, type CloseAttempt } from "./useCloseAnyway";

const TAB = session("nawa", "one", ["unsent_text"]);

function closed(of: LeftOpenSession): Map<string, CloseAttempt> {
  const state = { kind: "closed" as const, text: "Closed 14:31." };
  return new Map([[of.sessionId, { session: of, checked: undefined, state }]]);
}

describe("the order that speaks about a session", () => {
  it("is the one given for it", () => {
    expect(attemptFor(closed(TAB), TAB)?.state.kind).toBe("closed");
  });

  it("is none once the session is on another computer", () => {
    const moved = { ...TAB, deviceId: "id-of-nilan" };
    expect(attemptFor(closed(TAB), moved)).toBeUndefined();
  });

  it("says on the new computer's line why nothing was closed", () => {
    const moved = { ...TAB, deviceId: "id-of-nilan" };
    const state = { kind: "not_closed" as const, text: "Not closed: moved." };
    const attempts = new Map<string, CloseAttempt>([
      [TAB.sessionId, { session: TAB, checked: moved, state }],
    ]);
    expect(attemptFor(attempts, moved)?.state).toBe(state);
    const again = { ...moved, statusSince: "2026-12-24T23:00:00Z" };
    expect(attemptFor(attempts, again)).toBeUndefined();
  });
});
