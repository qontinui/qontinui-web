import { describe, expect, it } from "vitest";
import { WRITTEN_CODES, WRITTEN_STATES } from "../__fixtures__/codes";
import {
  reasonSentences,
  stateCounts,
  stateWords,
  withoutWords,
} from "./tabWords";

describe("the words for a tab", () => {
  it.each(WRITTEN_STATES)("has words for the state %s", (state) => {
    expect(withoutWords(state, [])).toEqual([]);
    expect(stateWords(state)).toMatch(/^[a-z, ]+$/);
  });

  it.each(WRITTEN_CODES)("has one sentence or two for %s", (code) => {
    expect(withoutWords("BUSY", [code])).toEqual([]);
    expect(reasonSentences([code]).join()).toMatch(/^[A-Z][a-zA-Z,:' ]+\./);
  });

  it("says what two codes mean alike only once", () => {
    expect(
      reasonSentences(["held.coord_finished", "held.runner_finished"])
    ).toEqual(["It is marked finished."]);
  });

  it("keeps what it has no words for out of the row, as it was recorded", () => {
    const codes = ["busy.tool_shell", "busy.new_reason"];
    expect(stateWords("PARKED")).toBe("in another state");
    expect(reasonSentences(codes)).toEqual(["A command is running in it."]);
    expect(withoutWords("PARKED", codes)).toEqual([
      "PARKED",
      "busy.new_reason",
    ]);
  });
});

describe("stateCounts", () => {
  it("starts with the largest and adds up states that read the same", () => {
    expect(
      stateCounts({ CLOSEOUT: 1, PARKED: 1, "FOOTER-FINISHED": 2, BUSY: 33 })
    ).toEqual([
      ["counted as working", 33],
      ["finished by its own word only", 3],
      ["in another state", 1],
    ]);
  });
});
