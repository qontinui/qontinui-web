import { describe, expect, it } from "vitest";
import { phaseLeftOf, readPlanRow } from "./readPlanRow";
import { ask, daysAgo, NOW, row } from "./testData";
import type { PlanRow } from "./types";

const stateOf = (more: Partial<PlanRow> = {}) =>
  readPlanRow(row(more), NOW).state;

const phases = (more: Partial<NonNullable<PlanRow["phases"]>>) => ({
  read_at: daysAgo(0),
  declared: 4,
  confirmed: 1,
  left_count: 3,
  left: [],
  partial: false,
  ...more,
});

describe("the state of a plan in a list", () => {
  it("is stopped with what is missing", () => {
    expect(readPlanRow(row(), NOW)).toMatchObject({
      title: "A plan with four phases",
      state: {
        kind: "stopped",
        tone: "red",
        sentence:
          "Nothing has changed for 28 days, and nothing is set to start it.",
        detail: [
          "1 of 4 phases is confirmed.",
          "The last change was a new status.",
        ],
      },
    });
    const left = [{ number: 4, label: null, name: "Phase 4 — The last part" }];
    expect(
      stateOf({ phases: phases({ confirmed: 3, left_count: 1, left }) })
        .detail[0]
    ).toBe("3 of 4 phases are confirmed. Missing: phase 4, The last part.");
  });

  it.each<[string, Partial<PlanRow>, string, string | null]>([
    [
      "asked",
      { asks: [ask()], class: "blocked_on_gate" },
      "needs_you",
      "It waits for your approval: “May the old table be deleted?”",
    ],
    ["at work", { working_now: true }, "working", null],
    [
      "waiting with a start",
      { starts_next: true, waits_count: 2, class: "blocked_on_gate" },
      "waiting",
      "A session is set to start. It waits for 2 things.",
    ],
    [
      "waiting without one",
      { waits_count: 1, class: "blocked_on_gate" },
      "waits_then_stops",
      "It waits for one thing. After that, nothing is set to start.",
    ],
    [
      "waiting for another plan",
      { class: "blocked_on_dependency" },
      "waits_then_stops",
      "It waits for another plan. After that, nothing is set to start.",
    ],
    [
      "over by its own text",
      { document_status: "shipped" },
      "says_finished",
      "Its own text says it is finished, but 3 of 4 phases are not confirmed.",
    ],
    [
      "only to be closed",
      { phases: phases({ confirmed: 4, left_count: 0 }) },
      "needs_closing",
      "All 4 phases are confirmed, but nobody marked the plan as shipped.",
    ],
    [
      "with a pull request on its way",
      { pull_request_open: true, class: "in_progress" },
      "pull_request_open",
      "A pull request has not landed. Nothing is set to start afterwards.",
    ],
    ["blocked", { status: "blocked", class: "blocked" }, "blocked", null],
  ])("is %s", (_name, more, kind, sentence) => {
    const state = stateOf(more);
    expect(state.kind).toBe(kind);
    if (sentence !== null) expect(state.sentence).toBe(sentence);
  });

  it("keeps a plan coord still reads apart from one it could not read", () => {
    const unread = { phases: null, pull_requests_landed: null };
    expect(stateOf({ ...unread, progress: "not_read_yet" })).toMatchObject({
      kind: "reading",
      tone: "grey",
      sentence: "Coord is still reading how far this plan got.",
    });
    expect(stateOf({ ...unread, progress: "could_not_read" })).toMatchObject({
      kind: "not_known",
      tone: "amber",
      sentence:
        "Cannot tell how this plan stands. Whether its phases are confirmed could not be read.",
    });
  });

  it("is not stopped while nobody knows whether a session works on it", () => {
    expect(stateOf({ working_now: null }).kind).toBe("not_known");
  });

  it("is not known when nobody knows what it asks", () => {
    expect(stateOf({ asks: null }).kind).toBe("not_known");
  });

  it("names a plan without phases as such", () => {
    expect(
      stateOf({
        group: "no_phases",
        phases: phases({ declared: 0, confirmed: 0, left_count: 0 }),
      }).detail[0]
    ).toBe("It names no phases.");
  });
});

describe("a phase that is left", () => {
  it.each([
    [{ number: 3, label: null, name: "Phase 3 — The rest" }, "3", "The rest"],
    [{ number: null, label: "C1", name: "Phase C1: cutover" }, "C1", "Cutover"],
    [{ number: 7, label: null, name: null }, "7", ""],
  ])("%j", (left, number, name) => {
    expect(phaseLeftOf(left)).toEqual({ number, name });
  });
});
