/** What a new session of a group would be told, in the texts coord writes. */
import { describe, expect, it } from "vitest";
import type { SubprojectNextStep } from "@/lib/api/operations/coordSubprojects";
import { nextStepsOf, noStepsWords } from "./nextSteps";
import { because, gateOfGroup, group, unit, unreadPart } from "./testGroup";

const GATE = gateOfGroup().gate_id;
const PLAN = "2026-11-26-a-plan";

const step = (more: Partial<SubprojectNextStep>): SubprojectNextStep => ({
  source: "gate",
  text: "",
  refs: [{ type: "gate", id: GATE, label: "raw" }],
  remedy_kind: null,
  ...more,
});
const one = (
  more: Partial<SubprojectNextStep>,
  parts: Parameters<typeof group>[0] = { gates: [gateOfGroup()] }
) => nextStepsOf(group({ ...parts, next_steps: [step(more)] })).steps?.[0];

describe("a next step from a gate", () => {
  it.each([
    [
      "when qontinui/qontinui-coord#12 lands → run /implement-plan at effort max",
      "Waits until #12 in qontinui-coord lands. A session is set to start after it.",
    ],
    [
      "when gate 1a2b3c4d clears → nothing runs (no continuation) at the default effort",
      "Waits until a pull request lands. Nothing starts by itself after it.",
    ],
    [
      "when its condition holds → its continuation runs at the default effort",
      "Waits until a pull request lands. A session is set to start after it.",
    ],
  ])("is a sentence, with coord's text behind it: %s", (text, words) => {
    expect(one({ text })).toEqual({
      kind: "From a gate",
      words,
      links: [
        { words: "Phase 5 resume", href: `/admin/coord/gates?gate=${GATE}` },
      ],
      raw: text,
    });
  });

  it("promises no session that was called off", () => {
    const gates = [gateOfGroup({ continuation_state: "cancelled" })];
    const text = "when its condition holds → run /x at the default effort";
    expect(one({ text }, { gates })?.words).toBe(
      "Waits until a pull request lands. The session that should follow will not start."
    );
  });

  it("does without the gate itself", () => {
    const text = (when: string) =>
      `when ${when} → run /x at the default effort`;
    expect(
      one({ text: text("its pr_merged condition holds") }, {})?.words
    ).toBe(
      "Waits until a pull request lands. A session is set to start after it."
    );
    expect(one({ text: text("its condition holds") }, {})?.words).toBe(
      "Waits until something has happened. A session is set to start after it."
    );
  });
});

describe("a next step from a plan", () => {
  const parts = { work_units: [unit(PLAN, { title: "Plan: **One**" })] };
  const refs = [{ type: "work_unit", id: `unit-of-${PLAN}`, label: PLAN }];

  it("names the plan and the phases that nothing confirms", () => {
    const words = (text: string) =>
      one({ source: "unit_phase", text, refs }, parts);
    expect(words(`unit ${PLAN}: phases 3, 4 remain`)).toMatchObject({
      kind: "From a plan",
      words: "Nothing confirms phases 3 and 4 of “One” yet.",
    });
    expect(words(`unit ${PLAN}: remaining phases unknown`)?.words).toBe(
      "Which phases of “One” are left is not known."
    );
  });
});

describe("other next steps", () => {
  it("say what would get it going, and why", () => {
    const reason = because("abandoned", "unit x has no session");
    expect(
      one(
        {
          source: "remedy",
          text: reason.summary,
          refs: [],
          remedy_kind: "spawn_to_resume_unit",
        },
        { verdict: { reasons: [reason] } }
      )
    ).toEqual({
      kind: "Start a session that goes on with the plan",
      words: "Its work is not finished, and no session is on it.",
      links: [],
      raw: "unit x has no session",
    });
  });

  it("stay as somebody wrote them", () => {
    expect(one({ source: "note", text: "Repair `it`.", refs: [] })).toEqual({
      kind: "From the note",
      words: "Repair it.",
      links: [],
      raw: null,
    });
    expect(one({ source: "odd", text: "Go on.", refs: [] })).toMatchObject({
      kind: "From coord",
      words: "Go on.",
      raw: null,
    });
  });
});

describe("the next steps of a group", () => {
  it("are none only when all that they come from was read", () => {
    const empty = (parts: Parameters<typeof group>[0]) =>
      noStepsWords(nextStepsOf(group(parts)));
    const UNKNOWN =
      "None is known. Not everything they come from could be read.";
    expect(empty({})).toBe("Coord has none.");
    for (const source of ["gates", "work_units"])
      expect(empty({ verdict: { sources: [unreadPart(source)] } })).toBe(
        UNKNOWN
      );
    expect(empty({ members_read: 25, members_total: 64 })).toBe(UNKNOWN);
    expect(nextStepsOf(group({ next_steps: undefined })).steps).toBeNull();
  });
});

describe("a step that names one thing twice", () => {
  it("has one link for it", () => {
    const ref = { type: "gate", id: GATE, label: "raw" };
    const text = "when its condition holds → nothing runs";
    expect(one({ text, refs: [ref, ref] })?.links).toHaveLength(1);
  });
});

describe("a note with an id or a brace in it", () => {
  const note = (text: string) => one({ source: "odd", text, refs: [] });

  it("is still shown", () => {
    const route = "Rename the route /plans/{slug} and run the tests.";
    expect(note(route)?.words).toContain(route);
    const text = `Land #4790, then start Phase 3. Resume id ${GATE}`;
    const step = note(text);
    expect(step?.words).toContain("Land #4790, then start Phase 3.");
    expect(step?.words).not.toContain(GATE);
    expect(step?.raw).toBe(text);
  });
});

describe("a step that only programs read", () => {
  it("keeps its text for a press", () => {
    const text = '{"error": "deadline"}';
    expect(one({ source: "odd", text, refs: [] })).toMatchObject({
      words: "Coord's note on it has no plain words.",
      raw: text,
    });
  });
});
