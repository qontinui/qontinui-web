import { expect, it } from "vitest";
import { withComment } from "./place";

it("names one comment in the address, or none, and keeps what else it says", () => {
  expect(withComment("", "one")).toBe("?comment=one");
  expect(withComment("?tab=2&comment=one", "a b")).toBe("?tab=2&comment=a+b");
  expect(withComment("?tab=2&comment=one", null)).toBe("?tab=2");
  expect(withComment("?comment=one", null)).toBe("");
});
