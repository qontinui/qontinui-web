import { describe, expect, it } from "vitest";
import { activityLine } from "../__fixtures__/activity";
import { commentEntry } from "../__fixtures__/comment";
import { rewritesSentences } from "./commentWrite";

describe("rewritesSentences", () => {
  const line = activityLine(1);
  const comment = commentEntry({ title: "Mine.", right: "Mine, too." });

  it("shows your sentences before another answer replaces them", () => {
    expect(rewritesSentences(line, comment, "needs_you")).toBe(
      "With this answer your comment gets new sentences. Until now it says: “Mine. Mine, too.”"
    );
  });

  it("says nothing while the answer stays", () => {
    expect(rewritesSentences(line, comment, "work_left")).toBeNull();
  });
});
