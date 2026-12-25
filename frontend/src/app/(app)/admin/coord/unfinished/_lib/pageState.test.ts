import { describe, expect, it } from "vitest";
import { computer, NOW, sessions } from "../__tests__/leftOpen";
import { firstSentence } from "./firstSentence";
import type { LeftOpenRead } from "./leftOpenRead";
import {
  closedWorkState,
  leftOpenState,
  readSince,
  resumingState,
  withoutClosed,
} from "./pageState";

const OK: LeftOpenRead = {
  kind: "ok",
  computers: [computer("nawa")],
  sessions: [],
  complete: true,
  last30Days: { closed: 3, lookedAt: 2, workLeft: 0 },
};

describe("the open tabs", () => {
  const state = (
    read: LeftOpenRead | null,
    error: string | null,
    readAt: number | null = read && NOW
  ) => leftOpenState({ read, readAt, error }, new Set(), NOW);

  it("keeps reading, failed and too old apart", () => {
    expect(state(null, null)).toEqual({ kind: "reading" });
    expect(state(null, "502")).toEqual({ kind: "failed" });
    expect(state({ kind: "too_old" }, null)).toEqual({ kind: "too_old" });
    expect(state({ kind: "too_old" }, "502")).toEqual({ kind: "failed" });
  });

  it("keeps the last good answer when a later read fails, with its age", () => {
    expect(state(OK, null)).toMatchObject({ kind: "read", staleSince: null });
    expect(state(OK, "502")).toMatchObject({
      kind: "read",
      staleSince: NOW,
      computers: [{ computer: { hostname: "nawa" } }],
      last30Days: { closed: 3 },
    });
  });
});

describe("the open tabs without those that were closed from here", () => {
  it("are fewer by those, and the ones coord does not list stay counted", () => {
    const read: LeftOpenRead = {
      ...OK,
      computers: [computer("nawa", { leftOpen: 3 })],
      sessions: sessions(2, "nawa", ["unsent_text"]),
    };
    const state = leftOpenState(
      { read, readAt: NOW, error: null },
      new Set(),
      NOW
    );
    const left = withoutClosed(state, ({ name }) => name === "unsent_text 1");
    expect(left).toMatchObject({
      kind: "read",
      computers: [
        { computer: { leftOpen: 2 }, sessions: [{ name: "unsent_text 2" }] },
      ],
    });
  });

  it("leave a pile as coord counted it", () => {
    const read: LeftOpenRead = {
      ...OK,
      computers: [computer("nawa", { leftOpen: 6, overADay: 6 })],
      sessions: sessions(6, "nawa", ["unsent_text"]),
    };
    const state = leftOpenState(
      { read, readAt: NOW, error: null },
      new Set(),
      NOW
    );
    const left = withoutClosed(state, ({ name }) => name === "unsent_text 1");
    if (left.kind !== "read") throw new Error("not read");
    const [view] = left.computers;
    expect(view?.computer.leftOpen).toBe(6);
    expect(view?.sessions).toHaveLength(5);
    const said = firstSentence({
      leftOpen: left,
      closedWork: { kind: "reading" },
      resuming: "on",
      ownership: "read",
      now: NOW,
    });
    expect(said.headline).toContain("6 sessions");
  });

  it("are as unread as they were", () => {
    expect(withoutClosed({ kind: "failed" }, () => true)).toEqual({
      kind: "failed",
    });
  });
});

describe("the closed sessions", () => {
  const view = (over = {}) => ({
    state: "ok" as const,
    reason: null,
    sessions: [],
    truncated: false,
    ...over,
  });
  const state = (seen: ReturnType<typeof view> | null, error: string | null) =>
    closedWorkState({ view: seen, readAt: NOW, error });

  it("counts them only when coord could tell", () => {
    expect(state(view(), null)).toEqual({
      kind: "read",
      count: 0,
      atLeast: false,
      staleSince: null,
    });
    expect(
      state(view({ state: "unknown", sessions: null, reason: "x" }), null)
    ).toEqual({ kind: "unknown" });
    expect(state(view({ sessions: null }), null)).toEqual({ kind: "unknown" });
  });

  it("keeps reading, failed and old apart", () => {
    expect(state(null, null)).toEqual({ kind: "reading" });
    expect(state(null, "502")).toEqual({ kind: "unknown" });
    expect(state(view(), "502")).toMatchObject({
      kind: "read",
      staleSince: NOW,
    });
  });

  it("knows that a cut-off list is a lower bound", () => {
    expect(state(view({ truncated: true }), null)).toMatchObject({
      atLeast: true,
    });
  });
});

describe("whether they are resumed automatically", () => {
  const policy = (resume_unfinished_enabled: boolean | null) => ({
    resume_unfinished_enabled,
    can_edit: true,
  });

  const resuming = (read: {
    policy: ReturnType<typeof policy> | null;
    error: string | null;
    readbackError?: string;
  }) => resumingState({ readbackError: null, ...read });

  it("is on or off only when it was read", () => {
    expect(resuming({ policy: policy(true), error: null })).toBe("on");
    expect(resuming({ policy: policy(false), error: null })).toBe("off");
    expect(resuming({ policy: policy(null), error: null })).toBe("unknown");
    expect(resuming({ policy: null, error: "502" })).toBe("unknown");
    // What it was then is not what it is now.
    expect(resuming({ policy: policy(true), error: "502" })).toBe("unknown");
    expect(resuming({ policy: null, error: null })).toBe("reading");
    // A change that coord may or may not have taken.
    expect(
      resuming({ policy: policy(false), error: null, readbackError: "504" })
    ).toBe("unknown");
  });
});

describe("the time the page was read", () => {
  it("is the older of the reads that have ended", () => {
    expect(readSince(20, 10)).toBe(10);
    expect(readSince(null, 10)).toBe(10);
    expect(readSince(null, null)).toBeNull();
  });
});
