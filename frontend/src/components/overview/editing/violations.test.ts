import { describe, expect, it } from "vitest";
import { ResourceError, describeWriteFailure } from "./api";
import { describeViolations, readViolations } from "./violations";

describe("a refused write's broken rules", () => {
  it("are said one sentence each, naming the field", () => {
    expect(
      describeViolations([
        { slot: "title", kind: "confidential_term" },
        { slot: "body_md", kind: "withheld_marker" },
      ])
    ).toBe(
      "The title names something this project keeps confidential. The text contains the placeholder shown in place of withheld text, not the real words."
    );
  });

  it("keep the code of a rule or a field with no words of its own", () => {
    expect(describeViolations([{ slot: "tables[0].id", kind: "odd" }])).toBe(
      'The field "tables[0].id" breaks a rule (odd).'
    );
  });

  it("are read from a refusal body, skipping what is not one", () => {
    expect(readViolations(undefined)).toEqual([]);
    expect(readViolations([{ slot: "title", kind: "email" }, 3, {}])).toEqual([
      { slot: "title", kind: "email" },
    ]);
  });

  it("stand in for the server's own count of them", () => {
    expect(
      describeWriteFailure(
        new ResourceError(422, "report_rejected", "breaks in 1 place(s)", [
          { slot: "body_md", kind: "ip_address" },
        ])
      )
    ).toBe("It wasn't saved. The text contains an IP address.");
    expect(describeWriteFailure(new ResourceError(422, "x", "As sent."))).toBe(
      "As sent."
    );
  });
});
