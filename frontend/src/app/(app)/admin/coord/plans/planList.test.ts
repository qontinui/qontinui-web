import { describe, expect, it } from "vitest";
import type { WorkArtifactSummary } from "../plan-library/types";
import {
  countWork,
  deriveLiveWork,
  describeWorkHeadline,
  libraryIsStale,
  itemOfArtifact,
  planText,
  planTitle,
  readWork,
  sessionLabel,
  workFor,
  type LivePlanRow,
} from "./planList";

const row = (slug: string, over: Partial<LivePlanRow> = {}): LivePlanRow => ({
  slug,
  status: "in_progress",
  has_body: true,
  live_sessions: [],
  ...over,
});
const live = (rows: LivePlanRow[], complete = true) => ({
  state: "loaded" as const,
  work: deriveLiveWork({ rows, complete }),
  readAt: 0,
  refreshFailed: false,
});

describe("who works on a plan", () => {
  it.each([
    [{ state: "sole", session_name: "a" }, "a"],
    [{ state: "sole", session_name: null }, "unnamed session"],
    [
      { state: "ambiguous", live_session_count: 3 },
      "one of 3 sessions on a computer",
    ],
    [{ state: "ambiguous" }, "one of several sessions on a computer"],
    [{ state: "unresolved" }, "a session, name unknown"],
    [null, "a session, name unknown"],
  ] as const)("reads %j as %s", (custody, name) => {
    const work = readWork(
      row("x", { live_sessions: [{ device_id: "d", custody }] })
    );
    expect(sessionLabel(work)).toBe(name);
  });

  it("names the most recent of several sessions", () => {
    const at = (updated_at: string, session_name: string) => ({
      device_id: "d",
      updated_at,
      custody: { state: "sole" as const, session_name },
    });
    const work = readWork(
      row("x", {
        live_sessions: [
          at("2027-01-01T01:00:00Z", "old"),
          at("2027-01-01T02:00:00Z", "new"),
        ],
      })
    );
    expect(sessionLabel(work)).toBe("new +1");
  });

  it("does not say 'not in progress' from a list that was cut off", () => {
    expect(workFor(live([row("a")]), "b").kind).toBe("not_in_progress");
    expect(workFor(live([row("a")], false), "b").kind).toBe("unknown");
  });

  it("knows an undated unit it does not count as a plan", () => {
    const state = live([row("undated", { has_body: "unknown" })]);
    expect(state.work.plans).toHaveLength(0);
    expect(workFor(state, "undated").kind).toBe("no_session");
  });
});

describe("the counts", () => {
  it("are a minimum when the list was cut off", () => {
    const state = live([row("a")], false);
    expect(countWork(state.work).floor).toBe(true);
    expect(describeWorkHeadline(state).headline).toMatch(/^At least 0 plans/);
    expect(describeWorkHeadline(state).detail).toMatch(/^at least 1 /);
  });

  it("are a real zero when nothing is in progress", () => {
    expect(describeWorkHeadline(live([]))).toMatchObject({
      level: "green",
      headline: "No session has reported working on a plan",
    });
  });
});

it("drops the word Plan from a title, and falls back to the name", () => {
  expect(planTitle("Plan: the gate", "s")).toBe("The gate");
  expect(planTitle("Plan — the gate", "s")).toBe("The gate");
  expect(planTitle("Planning", "s")).toBe("Planning");
  expect(planTitle(" ", "s")).toBe("s");
});

it("calls the library stale only from a readable, old time", () => {
  const now = Date.parse("2027-01-01T12:00:00Z");
  expect(libraryIsStale("2027-01-01T01:00:00Z", now)).toBe(true);
  expect(libraryIsStale("2027-01-01T11:00:00Z", now)).toBe(false);
  expect(libraryIsStale(null, now)).toBe(false);
});

it("drops an opening heading only when it repeats the title", () => {
  expect(planText("# Plan: x\n\nWhy.\n\n# More", "X")).toBe("\nWhy.\n\n# More");
  expect(planText("# On hold: do not start\nWhy.", "X")).toBe(
    "# On hold: do not start\nWhy."
  );
  expect(planText("Why.\n\n# X", "X")).toBe("Why.\n\n# X");
  expect(planText("## X\nWhy.", "X")).toBe("## X\nWhy.");
});

it.each(["IN PROGRESS", "in-progress", "in_progress"])(
  "reads the document status %s as in progress",
  (status) => {
    const artifact = {
      id: "i",
      slug: "a",
      work_unit_slug: "a",
      title: "A",
      status,
      authored_at: null,
    } as WorkArtifactSummary;
    const item = itemOfArtifact(artifact, live([row("a")]));
    expect(item.status).toBe("in_progress");
    expect(item.documentStatus).toBeNull();
  }
);
