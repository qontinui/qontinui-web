import { describe, expect, it } from "vitest";
import { summaryOf } from "./summaryLine";

describe("the summary line of a plan", () => {
  it("is found in the record at the top, over several lines", () => {
    expect(
      summaryOf(
        [
          "# Plan: The page shows more",
          "",
          "> **Status: DRAFT 2027-01-02.**",
          "> **Summary:** The page says how far",
          "> the plan got, and `why`.",
          "> Checks: read today.",
        ].join("\n")
      )
    ).toBe("The page says how far the plan got, and why.");
  });

  it("can stand outside the record", () => {
    expect(
      summaryOf("# A plan\n\n**Summary:** It moves a file.\n\n## Why\n")
    ).toBe("It moves a file.");
    expect(summaryOf("> Summary: It moves a file.\n")).toBe("It moves a file.");
  });

  it("is not a word in the text, a heading or an empty line", () => {
    expect(
      summaryOf("# A plan\n\nIn Summary: nothing.\n## Summary\nText\n")
    ).toBe(null);
    expect(summaryOf("> **Summary:**\n> Status: DRAFT\n")).toBe(null);
  });

  it("is not looked for far down in the text", () => {
    expect(summaryOf(`${"text\n".repeat(200)}Summary: of a test run\n`)).toBe(
      null
    );
  });
});
