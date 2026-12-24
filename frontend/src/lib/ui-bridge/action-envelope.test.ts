import { describe, expect, it } from "vitest";

import { actionFailureReason } from "./action-envelope";

describe("actionFailureReason", () => {
  it("is null only for an answer that says the action happened", () => {
    expect(actionFailureReason({ success: true })).toBeNull();
    expect(
      actionFailureReason({ success: true, data: { success: true } })
    ).toBeNull();
  });

  it("reads a failure nested under data", () => {
    expect(
      actionFailureReason({
        success: true,
        data: { success: false, errorCode: "NOT_FOUND", error: "no save" },
      })
    ).toBe("NOT_FOUND: no save");
  });

  it.each([undefined, null, "ok", {}, { success: "true" }])(
    "does not count %j as done",
    (answer) => {
      expect(actionFailureReason(answer)).toContain("no success");
    }
  );
});
