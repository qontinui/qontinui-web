import { describe, expect, it } from "vitest";
import { joinNames } from "./join-names";

describe("joinNames", () => {
  it("joins them as in a sentence", () => {
    expect(joinNames([])).toBe("");
    expect(joinNames(["a"])).toBe("a");
    expect(joinNames(["a", "b"])).toBe("a and b");
    expect(joinNames(["a", "b", "c"])).toBe("a, b and c");
  });
});
