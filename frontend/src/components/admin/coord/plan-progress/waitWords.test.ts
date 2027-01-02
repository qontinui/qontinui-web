import { describe, expect, it } from "vitest";
import { readPlanProgress } from "./readPlanProgress";
import {
  answer,
  daysAgo,
  gate,
  gatesOf,
  inDays,
  input,
  landing,
  NOW,
  STARTS,
} from "./testData";
import {
  NOT_READ,
  read,
  READING,
  valueOf,
  type GateRow,
  type PlanProgressInput,
} from "./types";
import {
  followsSentence,
  followsWords,
  sinceVerb,
  timesOfWait,
  waitsHeading,
} from "./waitWords";

/** The words around each wait of a plan with these gates. */
const words = (gates: GateRow[], more: Partial<PlanProgressInput> = {}) => {
  const waits = valueOf(
    readPlanProgress(input({ gates: read(gatesOf(gates)), ...more })).waits
  );
  return (waits?.waits ?? []).map((w) => ({
    line: followsWords(w, waits?.starts ?? []),
    sentence: followsSentence(w, waits?.starts ?? []),
    verb: sinceVerb(w),
    times: timesOfWait(w, NOW),
  }));
};

describe("the words around a wait", () => {
  it("say that a session starts, and for which phase", () => {
    const [wait] = words([
      gate({
        ...STARTS,
        predicate: landing(4760),
        phase_name: "Phase 10 start",
      }),
    ]);
    expect(wait?.line).toBe("then a session starts · phase 10");
    expect(wait?.sentence).toBe(
      "After it, a session for phase 10 is set to start."
    );
  });

  it("name only the phases whose session follows, and count the sessions", () => {
    const two = (second: Partial<GateRow>) =>
      words([
        gate({ ...STARTS, phase_name: "Phase 2" }),
        gate({ ...second, phase_name: "Phase 3" }),
      ])[0];
    expect(two({})?.sentence).toBe(
      "After it, a session for phase 2 is set to start."
    );
    expect(two({})?.line).toBe("then a session starts · phase 2");
    expect(two(STARTS)?.sentence).toBe(
      "After it, 2 sessions are set to start, for phases 2 and 3."
    );
    expect(two(STARTS)?.line).toBe("then 2 sessions start · phases 2 and 3");
  });

  it("say that a session needs others as well", () => {
    const both = (needs: string[]) =>
      answer({
        starts: {
          state: "read",
          items: [{ gate_id: "a", ended_at: null, needs_gate_ids: needs }],
        },
      });
    const gates = ["a", "b", "c"].map((gate_id, i) =>
      gate({
        predicate: landing(i + 1),
        gate_id,
        phase_name: gate_id === "a" ? "Phase 2" : null,
      })
    );
    const lines = (needs: string[]) =>
      words(gates, { answer: read(both(needs)) }).map((w) => w.line);
    expect(lines(["b", "c"])).toEqual([
      "starts a session together with 2 others · phase 2",
      "starts a session together with 2 others",
      "starts a session together with 2 others",
    ]);
    expect(lines(["b"])).toEqual([
      "starts a session together with 1 other · phase 2",
      "starts a session together with 1 other",
      "no session starts after it",
    ]);
    const [first] = words(gates, { answer: read(both(["b"])) });
    expect(first?.sentence).toBe(
      "After it and 1 other wait, a session for phase 2 is set to start."
    );
  });

  it("do not guess whether others are needed", () => {
    const label = { ...STARTS, phase_name: "Phase 2" };
    const [wait] = words([
      gate({ ...label, predicate: landing(1) }),
      gate({ ...label, predicate: landing(2) }),
    ]);
    expect(wait?.line).toBe("what starts after it is not known · phase 2");
    expect(wait?.sentence).toBe(
      "Whether a session starts after it is not known."
    );
  });

  it("say that nothing starts after it", () => {
    const [wait] = words([gate({ predicate: landing(7), phase_name: null })]);
    expect(wait?.line).toBe("no session starts after it");
    expect(wait?.sentence).toBe("No session is set to start after it.");
  });

  it("say since when it stands there, until when it is paused, and when it was looked at", () => {
    const [wait] = words([
      gate({
        ...STARTS,
        predicate: landing(7),
        created_at: daysAgo(12),
        snoozed_until: inDays(3),
        evaluated_at: daysAgo(0),
      }),
    ]);
    expect(wait?.verb).toBe("set");
    expect(wait?.times).toEqual([
      "Set on 21 December.",
      "It is paused until 5 January 2027, 12:00.",
      "Last checked today at 12:00.",
    ]);
  });

  it("do not name a pause that is over, and count the fewest others", () => {
    const [wait] = words([
      gate({ predicate: landing(7), snoozed_until: daysAgo(1) }),
    ]);
    expect(wait?.times.join(" ")).not.toContain("paused");

    const gates = ["a", "b", "c"].map((gate_id, i) =>
      gate({ predicate: landing(i + 1), gate_id, phase_name: null })
    );
    const start = (...needs_gate_ids: string[]) => ({
      gate_id: "a",
      ended_at: null,
      needs_gate_ids,
    });
    const [first] = words(gates, {
      answer: read(
        answer({
          starts: { state: "read", items: [start("b", "c"), start("b")] },
        })
      ),
    });
    expect(first?.line).toBe("starts a session together with 1 other");
  });

  it("call the time of a question or an approval the time it was asked", () => {
    const [wait] = words([
      gate({
        ...STARTS,
        predicate: { kind: "operator_approval", prompt: "May it go live?" },
        clearance_audience: "operator",
        created_at: daysAgo(12),
        snoozed_until: null,
        evaluated_at: null,
      }),
    ]);
    expect(wait?.verb).toBe("asked");
    expect(wait?.times).toEqual(["Asked on 21 December."]);
  });
});

describe("the heading over the waits", () => {
  const heading = (more: Partial<PlanProgressInput>) =>
    waitsHeading(readPlanProgress(input(more)).waits);
  const one = gate({ predicate: landing(7) });

  it.each<[string, Partial<PlanProgressInput>]>([
    ["Waits for nothing", { gates: read(gatesOf([])) }],
    ["Waits for 1", { gates: read(gatesOf([one])) }],
    ["What it waits for", { gates: READING }],
    ["What it waits for", { gates: NOT_READ }],
    ["What it waits for", { gates: read(gatesOf([], false)) }],
    ["Waits for at least 1", { gates: read(gatesOf([one], false)) }],
  ])("is “%s”", (words, more) => {
    expect(heading(more)).toBe(words);
  });
});
