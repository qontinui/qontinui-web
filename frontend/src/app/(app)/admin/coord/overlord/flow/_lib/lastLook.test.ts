import { describe, expect, it } from "vitest";
import type {
  FlowLastIntervention,
  FlowUnchangedSession,
} from "@/lib/api/operations/overlordFlow";
import { FULL_FLOW } from "../__fixtures__/flow";
import { lastLookWords } from "./lastLook";

const NOW = new Date(2026, 9, 23, 20, 0).getTime();

const LOOK: FlowLastIntervention = {
  intervention_id: "i",
  stop_class: "A",
  verb: "nudge",
  mode: "live",
  executed: true,
  outcome: null,
  observed_at: new Date(2026, 9, 23, 14, 2).toISOString(),
};

function words(
  look: Partial<FlowLastIntervention> | null | undefined,
  row: Partial<FlowUnchangedSession> = {}
): string | null {
  const last_intervention = look && { ...LOOK, ...look };
  return lastLookWords(
    { ...FULL_FLOW.unchanged[0]!, ...row, last_intervention },
    NOW
  );
}

describe("lastLookWords", () => {
  it("says what the look found, did and led to", () => {
    expect(words({ outcome: "did_work" })).toBe(
      "Last look by /next-move at 14:02: work left, and it told the session to go on. The session went on."
    );
    expect(words({ stop_class: "B", verb: "leave" })).toBe(
      "Last look by /next-move at 14:02: needed you."
    );
    expect(words({ stop_class: "E", verb: "finish+close" })).toBe(
      "Last look by /next-move at 14:02: nothing left, and it marked the session finished."
    );
  });

  it("claims a message only when one was sent", () => {
    const nothing = "work left, but it sent no message.";
    expect(words({ executed: false })).toContain(nothing);
    // In shadow mode it only writes down what it would have done.
    expect(words({ mode: "shadow" })).toContain(nothing);
    expect(words({ executed: null })).toContain(
      "work left. Whether it sent a message is not recorded."
    );
  });

  it("names no answer that it does not know", () => {
    expect(words({ stop_class: "F" })).toBe(
      "Last look by /next-move at 14:02."
    );
  });

  it("tells a session without a look from one that it knows nothing about", () => {
    expect(words(null)).toBe(
      "No look by /next-move is recorded for this session."
    );
    expect(words(undefined)).toBeNull();
    expect(words(null, { claude_session_id: null })).toBeNull();
  });
});
