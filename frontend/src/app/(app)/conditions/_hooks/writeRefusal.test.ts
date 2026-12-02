/**
 * A refused condition write names its reason (plan
 * `2026-11-26-acceptance-results-are-not-kept-and-the-regression-tests-page-has-no-role-beside-ci`
 * Phase 14, step 8).
 */

import { describe, expect, it } from "vitest";
import { describeWriteFailure } from "./writeRefusal";

function refused(status: number, body: unknown): Error {
  return new Error(
    `POST /api/v1/conditions/groups/g1/conditions failed: ${status} - ` +
      JSON.stringify(body)
  );
}

describe("describeWriteFailure", () => {
  it("names a role refusal and the role it needs", () => {
    const text = describeWriteFailure(
      refused(403, {
        error: "forbidden",
        message: JSON.stringify({
          error: "insufficient role",
          required: "operator",
          held: ["helper"],
        }),
      }),
      "Failed to add condition"
    );
    expect(text).toBe(
      "Not allowed: your role does not allow this (it needs operator)."
    );
  });

  it("names the web backend's own 403 reason", () => {
    expect(
      describeWriteFailure(
        refused(403, { detail: "tenant_not_resolved" }),
        "Failed to add condition"
      )
    ).toBe("Not allowed: tenant_not_resolved.");
  });

  it("says an ingested group is read-only, in coord's words", () => {
    const text = describeWriteFailure(
      refused(409, {
        error: "conflict",
        message: JSON.stringify({
          error: "group_is_ingested",
          detail:
            "add condition: this group's results are read from its registered source",
        }),
      }),
      "Failed to add condition"
    );
    expect(text).toContain("Read-only: add condition: this group's results");
  });

  it("does not quote a non-JSON 403 body as a reason", () => {
    const err = new Error(
      "PATCH x failed: 403 - <!DOCTYPE html><html>Forbidden</html>"
    );
    expect(describeWriteFailure(err, "Failed to update group")).toBe(
      "Not allowed: the server refused this change without saying why."
    );
  });

  it("leaves any other failure as its own message", () => {
    const err = new Error("POST x failed: 500 - boom");
    expect(describeWriteFailure(err, "Failed to add condition")).toBe(
      err.message
    );
  });
});
