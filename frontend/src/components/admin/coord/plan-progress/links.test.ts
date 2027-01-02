import { describe, expect, it } from "vitest";
import { askHref, gateHref, planHref, planSearchHref, unitHref } from "./links";

describe("the address", () => {
  it("of a plan, its record and its place in Plans survives special letters", () => {
    const name = "2027-01-02-a plan/with?odd&letters#1";
    const kept = "2027-01-02-a%20plan%2Fwith%3Fodd%26letters%231";
    expect(planHref(name)).toBe(`/admin/coord/subprojects/${kept}`);
    expect(unitHref(name)).toBe(`/admin/coord/work-units/${kept}`);
    expect(planSearchHref(name)).toBe(`/admin/coord/plans?q=${kept}`);
  });

  it("of what the operator is asked is the question, or else the approval", () => {
    expect(askHref({ question_id: "q-1", gate_id: "g-1" })).toBe(
      "/admin/coord/questions/q-1"
    );
    expect(askHref({ question_id: null, gate_id: "g-1" })).toBe(
      "/admin/coord/gates?gate=g-1"
    );
    expect(gateHref("g-1")).toBe("/admin/coord/gates?gate=g-1");
  });
});
