import { describe, expect, it } from "vitest";
import {
  missingWords,
  phaseLeftOf,
  phaseWords,
  phasesMark,
  readPlanRow,
} from "./readPlanRow";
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
    [
      "blocked, which coord's class calls waiting for another plan",
      { status: "blocked", class: "blocked_on_dependency" },
      "blocked",
      "Marked as blocked, and nothing is set to start it.",
    ],
    [
      "waiting for another plan",
      { class: "blocked_on_dependency" },
      "waits_then_stops",
      "It waits for another plan. After that, nothing is set to start.",
    ],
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

  it("claims no number of phases when coord could read only a part of them", () => {
    const state = stateOf({
      group: "could_not_read",
      phases: phases({ partial: true }),
    });
    expect(state.kind).toBe("not_known");
    expect(JSON.stringify(state)).not.toContain("1 of 4");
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

  it("stands there with its name alone when it has no number", () => {
    expect(phaseWords({ number: "", name: "The proof" })).toBe("The proof");
    expect(phaseWords({ number: "", name: "" })).toBe("a phase without a name");
    expect(phaseWords({ number: "4", name: "The rest" })).toBe(
      "Phase 4: The rest"
    );
  });
});

describe("what a plan in a list is missing", () => {
  const four = { number: 4, label: null, name: "Phase 4 — The last part" };
  const two = { number: 2, label: null, name: "Phase 2 — The second part" };

  it.each<[string, Partial<PlanRow>, string | null, string]>([
    [
      "one phase",
      { phases: phases({ confirmed: 3, left_count: 1, left: [four] }) },
      "3 of 4 phases",
      "Phase 4: The last part",
    ],
    [
      "several phases",
      { phases: phases({ left_count: 3, left: [two, four] }) },
      "1 of 4 phases",
      "Phase 2: The second part, and 2 more",
    ],
    [
      "a phase without a name",
      {
        phases: phases({
          confirmed: 3,
          left_count: 1,
          left: [{ number: 4, label: null, name: null }],
        }),
      },
      "3 of 4 phases",
      "Phase 4",
    ],
    [
      "phases that coord does not name",
      { phases: phases({ left_count: 3, left: [] }) },
      "1 of 4 phases",
      "3 phases",
    ],
    [
      "nothing",
      { phases: phases({ confirmed: 4, left_count: 0 }) },
      "4 of 4 phases",
      "Every phase is confirmed",
    ],
    [
      "the only phase",
      {
        phases: phases({
          declared: 1,
          confirmed: 0,
          left_count: 1,
          left: [{ number: 1, label: null, name: "Phase 1: All of it" }],
        }),
      },
      "0 of 1 phase",
      "Phase 1: All of it",
    ],
    [
      "a phase that is named only by its number",
      {
        phases: phases({
          declared: 2,
          confirmed: 1,
          left_count: 1,
          left: [{ number: 2, label: null, name: "Phase 2" }],
        }),
      },
      "1 of 2 phases",
      "Phase 2",
    ],
  ])("%s", (_name, more, mark, words) => {
    expect(phasesMark(row(more))).toBe(mark);
    expect(missingWords(row(more))).toBe(words);
  });

  it.each<[number | null, string]>([
    [0, "Names no phases. No pull request landed"],
    [1, "Names no phases. 1 pull request landed"],
    [3, "Names no phases. 3 pull requests landed"],
  ])("a plan without phases and %s landed", (pull_requests_landed, words) => {
    const none = row({
      group: "no_phases",
      phases: phases({ declared: 0, confirmed: 0, left_count: 0 }),
      pull_requests_landed,
    });
    expect(phasesMark(none)).toBeNull();
    expect(missingWords(none)).toBe(words);
  });

  it.each<[Partial<PlanRow>, string]>([
    [
      { progress: "not_read_yet", phases: null },
      "Coord is still reading how far it got",
    ],
    [
      { progress: "could_not_read", phases: null },
      "How far it got could not be read",
    ],
    [
      { progress: "could_not_read", phases: phases({ partial: true }) },
      "How far it got could not be read",
    ],
  ])("is not known: %j", (more, words) => {
    expect(phasesMark(row(more))).toBeNull();
    expect(missingWords(row(more))).toBe(words);
  });
});
