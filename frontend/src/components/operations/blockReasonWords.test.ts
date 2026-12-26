import { describe, expect, it } from "vitest";
import { blockReasonCounts, blockReasonWords } from "./blockReasonWords";

describe("blockReasonWords", () => {
  it("words a known code and keeps an unknown one as it is", () => {
    expect(blockReasonWords("main-red")).toBe("main is red");
    expect(blockReasonWords("a-new-rule")).toBe("a-new-rule");
    // A key every object has is still an unknown code.
    expect(blockReasonWords("constructor")).toBe("constructor");
  });

  it("names nothing when coord named no block", () => {
    for (const code of [undefined, null, "", "none"]) {
      expect(blockReasonWords(code)).toBeNull();
    }
  });

  it("counts per reason, most frequent first, and adds up to the group", () => {
    expect(
      blockReasonCounts([
        { block_reason_code: "held" },
        { block_reason_code: "main-red" },
        {},
        { block_reason_code: "main-red" },
      ])
    ).toBe("main is red 2, on hold 1, reason not read 1");
  });
});
